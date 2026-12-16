// tenant-audit: reviewed — the invoice email automation's server
// half. It runs only inside the cron-authenticated tick route or
// the role-checked send function; every invoice it touches is one
// it selected itself (issued, with a customer email on the invoice's
// own snapshot) or one whose company the caller was verified
// against. All writes are keyed to the invoice's own company id,
// read from the invoice row. No caller supplies a company, customer
// or recipient: recipients come only from the invoice snapshot.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { missingSmtpConfig, sendSmtpMessage } from "./smtp.server";
import {
  composeInvoiceEmail,
  reminderStagesDue,
  type InvoiceEmailKind,
  type ReminderKind,
} from "./invoice-email";
import { loadCompanyIdentity, type CompanyIdentityDb } from "./company-identity";

/**
 * Sending, reminders and receipts (payment build, phase 3).
 *
 * - Sending: an issued invoice can be emailed by the CRM itself
 *   (sendInvoiceNow, behind the role-checked server function). When
 *   the server's SMTP isn't configured the outcome is a plain
 *   "not configured" value — never an exception — and the CRM keeps
 *   its mailto-draft behavior.
 * - Reminders: the tick sends the due-date / +7 / +14 stages. Each
 *   stage is attempted exactly once (migration 0104's unique
 *   constraint + the event log): an invoice first seen at +14 gets
 *   the +14 reminder only, with the earlier stages recorded as
 *   superseded, so nobody is ever triple-emailed.
 * - Receipts: the tick receipts payments from the last two days
 *   that have no receipt row yet — the automation never re-receipts
 *   older history.
 * - When SMTP is missing, due items are recorded 'skipped' instead
 *   of sent. That is deliberate: the 0104 gate then goes quiet, so
 *   an unconfigured server costs one tick, not a per-minute burn
 *   (the 0093 lesson). Owners can always resend manually once email
 *   is switched on.
 */

const admin = supabaseAdmin as unknown as SupabaseClient;

/** Max real sends per tick across both sweeps — a bound, not a target. */
export const EMAIL_TICK_SEND_CAP = 25;
/** Max skipped/failed records written per tick when SMTP is off. */
const RECORD_CAP = 200;

export type InvoiceEmailOutcome =
  | { outcome: "sent" }
  | { outcome: "not-configured" }
  | { outcome: "failed"; detail: string }
  | { outcome: "unavailable" };

interface InvoiceRow {
  id: string;
  company_id: string | null;
  number: number;
  title: string;
  customer_name: string;
  customer_email: string;
  total_cents: number;
  paid_cents: number;
  due_date: string;
  status: string;
  token: string;
  language?: string | null;
}

async function loadInvoice(invoiceId: string): Promise<InvoiceRow | null> {
  const { data, error } = await admin
    .from("crm_invoices")
    .select(
      "id,company_id,number,title,customer_name,customer_email,total_cents,paid_cents,due_date,status,token,language",
    )
    .eq("id", invoiceId)
    .maybeSingle();
  if (error || !data) return null;
  return data as InvoiceRow;
}

async function recordEvent(input: {
  companyId: string;
  invoiceId: string;
  kind: InvoiceEmailKind;
  reference: string;
  recipient: string;
  status: "sent" | "failed" | "skipped";
  detail: string;
}): Promise<void> {
  const { error } = await admin.from("crm_invoice_email_events").insert({
    company_id: input.companyId,
    invoice_id: input.invoiceId,
    kind: input.kind,
    reference: input.reference,
    recipient: input.recipient,
    status: input.status,
    detail: input.detail.slice(0, 500),
  });
  // A unique violation means another path already recorded this
  // exact email — the dedupe working as designed, not an error.
  if (error && !/duplicate|unique/i.test(error.message)) throw error;
}

export async function sendInvoiceEmailNow(input: {
  invoiceId: string;
  kind: InvoiceEmailKind;
  reference: string;
  origin: string;
  amountCents?: number;
  recordSkippedWhenUnconfigured?: boolean;
}): Promise<InvoiceEmailOutcome> {
  const invoice = await loadInvoice(input.invoiceId);
  if (!invoice?.company_id || !invoice.customer_email) return { outcome: "unavailable" };
  const missing = missingSmtpConfig();
  if (missing.length) {
    if (input.recordSkippedWhenUnconfigured) {
      await recordEvent({
        companyId: invoice.company_id,
        invoiceId: invoice.id,
        kind: input.kind,
        reference: input.reference,
        recipient: invoice.customer_email,
        status: "skipped",
        detail: "Email is not configured on the server",
      });
    }
    return { outcome: "not-configured" };
  }
  // The email carries the INVOICE'S company's identity (white-label
  // sweep): its own name and profile phone, loaded from its records.
  const company = await loadCompanyIdentity(
    admin as unknown as CompanyIdentityDb,
    invoice.company_id,
  );
  const composed = composeInvoiceEmail({
    kind: input.kind,
    invoice,
    company,
    link: `${input.origin}/invoice/${invoice.token}`,
    ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
  });
  try {
    await sendSmtpMessage({
      to: invoice.customer_email,
      subject: composed.subject,
      message: composed.message,
      attachments: [],
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Email send failed";
    await recordEvent({
      companyId: invoice.company_id,
      invoiceId: invoice.id,
      kind: input.kind,
      reference: input.reference,
      recipient: invoice.customer_email,
      status: "failed",
      detail,
    });
    return { outcome: "failed", detail };
  }
  await recordEvent({
    companyId: invoice.company_id,
    invoiceId: invoice.id,
    kind: input.kind,
    reference: input.reference,
    recipient: invoice.customer_email,
    status: "sent",
    detail: "",
  });
  return { outcome: "sent" };
}

function todayInMiami(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export interface InvoiceEmailTickSummary {
  smtpConfigured: boolean;
  remindersSent: number;
  remindersRecorded: number;
  receiptsSent: number;
  receiptsRecorded: number;
}

export async function runInvoiceEmailTick(origin: string): Promise<InvoiceEmailTickSummary> {
  const smtpConfigured = missingSmtpConfig().length === 0;
  const summary: InvoiceEmailTickSummary = {
    smtpConfigured,
    remindersSent: 0,
    remindersRecorded: 0,
    receiptsSent: 0,
    receiptsRecorded: 0,
  };
  let sends = 0;
  let records = 0;
  const today = todayInMiami();

  // --- Reminders -------------------------------------------------
  const { data: dueInvoices } = await admin
    .from("crm_invoices")
    .select("id,due_date,paid_cents,total_cents,status")
    .eq("status", "issued")
    .neq("customer_email", "")
    .lte("due_date", today)
    .order("due_date", { ascending: true })
    .limit(100);
  for (const row of (dueInvoices ?? []) as {
    id: string;
    due_date: string;
    paid_cents: number;
    total_cents: number;
    status: string;
  }[]) {
    if (smtpConfigured ? sends >= EMAIL_TICK_SEND_CAP : records >= RECORD_CAP) break;
    const stages = reminderStagesDue(row, today);
    if (!stages.length) continue;
    const { data: existing } = await admin
      .from("crm_invoice_email_events")
      .select("kind")
      .eq("invoice_id", row.id)
      .in("kind", stages);
    const attempted = new Set((existing ?? []).map((event: { kind: string }) => event.kind));
    const pending = stages.filter((stage) => !attempted.has(stage));
    if (!pending.length) continue;
    const latest = pending[pending.length - 1] as ReminderKind;
    const invoice = await loadInvoice(row.id);
    if (!invoice?.company_id) continue;
    // Earlier pending stages are superseded by the latest one —
    // recorded, never sent, so the customer gets one reminder.
    for (const stage of pending.slice(0, -1)) {
      await recordEvent({
        companyId: invoice.company_id,
        invoiceId: invoice.id,
        kind: stage,
        reference: "",
        recipient: invoice.customer_email,
        status: "skipped",
        detail: "Superseded by a later reminder stage",
      });
      summary.remindersRecorded += 1;
      records += 1;
    }
    const result = await sendInvoiceEmailNow({
      invoiceId: invoice.id,
      kind: latest,
      reference: "",
      origin,
      recordSkippedWhenUnconfigured: true,
    });
    if (result.outcome === "sent") {
      summary.remindersSent += 1;
      sends += 1;
    } else {
      summary.remindersRecorded += 1;
      records += 1;
    }
  }

  // --- Receipts --------------------------------------------------
  const since = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const { data: payments } = await admin
    .from("invoice_payments")
    .select("id,invoice_id,amount_cents")
    .gte("received_at", since)
    .order("received_at", { ascending: true })
    .limit(100);
  for (const payment of (payments ?? []) as {
    id: string;
    invoice_id: string;
    amount_cents: number;
  }[]) {
    if (smtpConfigured ? sends >= EMAIL_TICK_SEND_CAP : records >= RECORD_CAP) break;
    const { data: existing } = await admin
      .from("crm_invoice_email_events")
      .select("id")
      .eq("invoice_id", payment.invoice_id)
      .eq("kind", "receipt")
      .eq("reference", payment.id)
      .maybeSingle();
    if (existing) continue;
    const invoice = await loadInvoice(payment.invoice_id);
    if (!invoice?.company_id || !invoice.customer_email) continue;
    const result = await sendInvoiceEmailNow({
      invoiceId: invoice.id,
      kind: "receipt",
      reference: payment.id,
      origin,
      amountCents: payment.amount_cents,
      recordSkippedWhenUnconfigured: true,
    });
    if (result.outcome === "sent") {
      summary.receiptsSent += 1;
      sends += 1;
    } else if (result.outcome !== "unavailable") {
      summary.receiptsRecorded += 1;
      records += 1;
    }
  }

  return summary;
}

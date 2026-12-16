import { docText, formatDocumentDate, parseDocumentLanguage } from "./document-language";
import { money } from "./crm-schema";

/**
 * Automated invoice email (payment build, phase 3): the CRM sends
 * an issued invoice itself, reminds at the due date / +7 / +14, and
 * receipts every payment — through its own SMTP transport, in the
 * invoice's own language (the PR #400 per-document toggle), and
 * only when the server's email is actually configured. This module
 * is the pure half: which reminder stages are due, and the exact
 * text of every email. The sending half is invoice-email.server.ts.
 *
 * Copy rules: everything generated here comes from the
 * document-language string table (which the test suite pins free of
 * banned claims in both languages) plus the invoice's own numbers,
 * dates and title — the title is the roofer's own wording and, like
 * everywhere else in the CRM, prints exactly as written.
 */

export type InvoiceEmailKind =
  | "invoice_sent"
  | "reminder_due"
  | "reminder_7"
  | "reminder_14"
  | "receipt";

export const REMINDER_KINDS = ["reminder_due", "reminder_7", "reminder_14"] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

export interface InvoiceEmailInvoice {
  number: number;
  title: string;
  customer_name: string;
  customer_email: string;
  total_cents: number;
  paid_cents: number;
  due_date: string;
  language?: string | null;
}

/** Days after the due date at which each reminder stage fires. */
export const REMINDER_STAGE_DAYS: Record<ReminderKind, number> = {
  reminder_due: 0,
  reminder_7: 7,
  reminder_14: 14,
};

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * The reminder stages whose day has arrived for an issued invoice
 * with money still owed, in firing order. The tick sends only the
 * latest of these (an invoice first seen at +14 gets the +14
 * reminder, not three emails) and records the earlier ones as
 * superseded — see invoice-email.server.ts.
 */
export function reminderStagesDue(
  invoice: { due_date: string; paid_cents: number; total_cents: number; status: string },
  today: string,
): ReminderKind[] {
  if (invoice.status !== "issued") return [];
  if (invoice.paid_cents >= invoice.total_cents) return [];
  return REMINDER_KINDS.filter(
    (kind) => addDays(invoice.due_date, REMINDER_STAGE_DAYS[kind]) <= today,
  );
}

export function composeInvoiceEmail(input: {
  kind: InvoiceEmailKind;
  invoice: InvoiceEmailInvoice;
  link: string;
  /**
   * The sending company's own identity (white-label sweep, Dec 14
   * 2026): the subject suffix and the sign-off footer are the
   * company's name and phone from its own records — never the
   * platform operator's. An unset phone drops out of the footer; an
   * unset name drops the subject suffix.
   */
  company: { name: string; phone?: string | null };
  /** Receipts only: the payment amount that just landed. */
  amountCents?: number;
}): { subject: string; message: string } {
  const { invoice, link } = input;
  const lang = parseDocumentLanguage(invoice.language);
  const balance = invoice.total_cents - invoice.paid_cents;
  const subjectWord = docText(lang, "invoiceSubjectWord");
  const companyName = input.company.name.trim();
  const companyPhone = (input.company.phone ?? "").trim();
  const subjectSuffix = companyName ? ` | ${companyName}` : "";
  const footer = companyPhone ? `${companyName} · ${companyPhone}` : companyName;
  const balanceBlock = [
    `${docText(lang, "invoiceTotal")}: ${money(invoice.total_cents)}`,
    `${docText(lang, "paymentsRecorded")}: ${money(invoice.paid_cents)}`,
    `${docText(lang, "balanceDue")}: ${money(balance)}`,
    `${docText(lang, "due")}: ${formatDocumentDate(invoice.due_date, lang)}`,
  ];
  switch (input.kind) {
    case "invoice_sent":
      return {
        subject: `${subjectWord} RM-${invoice.number}${subjectSuffix}`,
        message: [
          `${docText(lang, "emailGreeting")} ${invoice.customer_name},`,
          "",
          docText(lang, "invoiceReadyLine"),
          link,
          "",
          invoice.title,
          ...balanceBlock,
          "",
          footer,
        ].join("\n"),
      };
    case "receipt":
      return {
        subject: `${docText(lang, "receiptSubjectStart")} — ${subjectWord} RM-${invoice.number}${subjectSuffix}`,
        message: [
          `${docText(lang, "emailGreeting")} ${invoice.customer_name},`,
          "",
          docText(lang, "receiptBodyLine"),
          link,
          "",
          `${docText(lang, "amountReceived")}: ${money(input.amountCents ?? 0)}`,
          ...balanceBlock,
          "",
          footer,
        ].join("\n"),
      };
    default:
      return {
        subject: `${docText(lang, "reminderSubjectStart")} — ${subjectWord} RM-${invoice.number}${subjectSuffix}`,
        message: [
          `${docText(lang, "emailGreeting")} ${invoice.customer_name},`,
          "",
          docText(lang, "reminderBodyLine"),
          link,
          "",
          invoice.title,
          ...balanceBlock,
          "",
          footer,
        ].join("\n"),
      };
  }
}

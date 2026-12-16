// tenant-audit: reviewed — the Storm Mode bulk check-in's server
// half. It runs only inside the role-checked server function
// (storm-email.functions.ts), which verifies the caller's
// membership in the storm event's company before any work. Every
// row it touches is selected by the storm event itself; recipients
// come only from the flagged customer/lead rows, never from caller
// input. All writes are keyed to the event's own company id.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { missingSmtpConfig, sendSmtpMessage } from "./smtp.server";
import {
  buildStormCheckInMessage,
  stormFollowupActivityBody,
  STORM_FOLLOWUP_ACTIVITY_KIND,
} from "./storm-followups";
import { loadCompanyIdentity } from "./company-identity";

/**
 * Bulk storm check-in email (Storm Mode, migration 0110), gated
 * exactly like invoice email (0104):
 *
 * - When the server's SMTP isn't configured, every attempt is
 *   recorded in crm_storm_email_events as 'skipped' with that
 *   reason, the follow-up STAYS 'pending', and the summary reports
 *   the skips plainly — no delivery is claimed, no error is thrown.
 *   The owner can run the bulk action again once email is on.
 * - When SMTP is configured, each pending follow-up with an email
 *   address gets the composed check-in (storm-followups.ts, banned-
 *   claim checked). Only a genuinely sent email moves its follow-up
 *   to 'sent' (sent_at stamped, channel 'email') and writes the
 *   lead activity line; a failed send is recorded 'failed' and the
 *   follow-up stays pending.
 * - Follow-ups without an email address are never attempted; the
 *   summary counts them so the UI can say so.
 */

const admin = supabaseAdmin as unknown as SupabaseClient;

/** Max bulk check-ins per tap — a bound, not a target. */
export const STORM_BULK_SEND_CAP = 100;

export interface StormBulkCheckInSummary {
  smtpConfigured: boolean;
  sent: number;
  skipped: number;
  failed: number;
  noEmail: number;
}

interface FollowupRow {
  id: string;
  company_id: string;
  storm_event_id: string;
  customer_id: string | null;
  lead_id: string | null;
  status: string;
}

async function recordEvent(input: {
  companyId: string;
  stormEventId: string;
  followupId: string;
  recipient: string;
  status: "sent" | "failed" | "skipped";
  detail: string;
}): Promise<void> {
  const { error } = await admin.from("crm_storm_email_events").insert({
    company_id: input.companyId,
    storm_event_id: input.stormEventId,
    followup_id: input.followupId,
    recipient: input.recipient,
    status: input.status,
    detail: input.detail.slice(0, 500),
  });
  if (error) throw error;
}

async function recipientFor(
  followup: FollowupRow,
): Promise<{ name: string; email: string } | null> {
  if (followup.customer_id) {
    const { data } = await admin
      .from("crm_customers")
      .select("name,email")
      .eq("id", followup.customer_id)
      .maybeSingle();
    if (data)
      return {
        name: (data as { name: string }).name,
        email: (data as { email: string }).email ?? "",
      };
  }
  if (followup.lead_id) {
    const { data } = await admin
      .from("leads")
      .select("name,email")
      .eq("id", followup.lead_id)
      .maybeSingle();
    if (data)
      return {
        name: (data as { name: string }).name,
        email: (data as { email: string | null }).email ?? "",
      };
  }
  return null;
}

export async function runStormBulkCheckIn(stormEventId: string): Promise<StormBulkCheckInSummary> {
  const { data: event, error: eventError } = await admin
    .from("crm_storm_events")
    .select("id,company_id,name")
    .eq("id", stormEventId)
    .maybeSingle();
  if (eventError || !event) throw new Error("Could not load the storm");
  const storm = event as { id: string; company_id: string; name: string };

  const identity = await loadCompanyIdentity(admin as never, storm.company_id);

  const { data: followups, error: followupsError } = await admin
    .from("crm_storm_followups")
    .select("id,company_id,storm_event_id,customer_id,lead_id,status")
    .eq("storm_event_id", stormEventId)
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(STORM_BULK_SEND_CAP);
  if (followupsError) throw new Error("Could not load the storm follow-ups");

  const smtpConfigured = missingSmtpConfig().length === 0;
  const summary: StormBulkCheckInSummary = {
    smtpConfigured,
    sent: 0,
    skipped: 0,
    failed: 0,
    noEmail: 0,
  };

  for (const row of (followups ?? []) as FollowupRow[]) {
    const recipient = await recipientFor(row);
    const email = (recipient?.email ?? "").trim();
    if (!email) {
      summary.noEmail += 1;
      continue;
    }
    if (!smtpConfigured) {
      await recordEvent({
        companyId: storm.company_id,
        stormEventId: storm.id,
        followupId: row.id,
        recipient: email,
        status: "skipped",
        detail: "Email is not configured on the server",
      });
      summary.skipped += 1;
      continue;
    }
    let message: ReturnType<typeof buildStormCheckInMessage>;
    try {
      message = buildStormCheckInMessage({
        customerName: recipient?.name,
        stormName: storm.name,
        ...(identity.name ? { companyName: identity.name } : {}),
        ...(identity.phone ? { companyPhone: identity.phone } : {}),
      });
    } catch (error) {
      await recordEvent({
        companyId: storm.company_id,
        stormEventId: storm.id,
        followupId: row.id,
        recipient: email,
        status: "failed",
        detail: error instanceof Error ? error.message : "Check-in copy could not be composed",
      });
      summary.failed += 1;
      continue;
    }
    try {
      await sendSmtpMessage({
        to: email,
        subject: message.subject,
        message: message.body,
        attachments: [],
      });
    } catch (error) {
      await recordEvent({
        companyId: storm.company_id,
        stormEventId: storm.id,
        followupId: row.id,
        recipient: email,
        status: "failed",
        detail: error instanceof Error ? error.message : "Email send failed",
      });
      summary.failed += 1;
      continue;
    }
    await recordEvent({
      companyId: storm.company_id,
      stormEventId: storm.id,
      followupId: row.id,
      recipient: email,
      status: "sent",
      detail: "",
    });
    // Only a genuinely sent email moves the follow-up to 'sent'.
    await admin
      .from("crm_storm_followups")
      .update({ status: "sent", sent_at: new Date().toISOString(), channel: "email" })
      .eq("id", row.id)
      .eq("status", "pending");
    if (row.lead_id) {
      try {
        await admin.from("crm_activity").insert({
          lead_id: row.lead_id,
          company_id: storm.company_id,
          kind: STORM_FOLLOWUP_ACTIVITY_KIND,
          body: stormFollowupActivityBody(storm.name, recipient?.name ?? ""),
        });
      } catch {
        // Best-effort — the follow-up stamp above is the record.
      }
    }
    summary.sent += 1;
  }

  return summary;
}

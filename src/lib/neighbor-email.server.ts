// tenant-audit: reviewed — the Neighbor Marketing campaign's
// server half. It runs only inside the role-checked server
// functions (neighbor-marketing.functions.ts), which verify the
// caller's membership in the campaign's company before any work.
// Recipients are derived here from the company's own customer/lead
// rows (neighbor-marketing.ts), never from caller input. All
// writes are keyed to the campaign's own company id.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { missingSmtpConfig, sendSmtpMessage } from "./smtp.server";
import { loadCompanyIdentity } from "./company-identity";
import {
  buildNeighborMessage,
  neighborCampaignActivityBody,
  neighborCampaignCanSend,
  selectNeighborRecipients,
  streetLabelOfAddress,
  cityOfAddress,
  NEIGHBOR_CAMPAIGN_ACTIVITY_KIND,
  NEIGHBOR_CAMPAIGN_SEND_CAP,
  type NeighborCustomer,
  type NeighborLead,
  type NeighborProperty,
  type NeighborRecipient,
} from "./neighbor-marketing";

/**
 * Neighbor campaign email (migration 0111), gated exactly like
 * storm mode (0110) and invoice email (0104), plus the approval
 * gate that is this feature's hard rule:
 *
 * - NOTHING sends from an unapproved campaign: the run refuses any
 *   campaign whose status is not 'approved' with its approval
 *   stamp present (neighborCampaignCanSend) — a draft the owner
 *   merely previewed sends nothing, ever.
 * - When the server's SMTP isn't configured, every attempt is
 *   recorded in crm_neighbor_email_events as 'skipped' with that
 *   reason, the campaign STAYS 'approved', and the summary reports
 *   the skips plainly — no delivery is claimed, no error thrown.
 *   The owner can run the campaign again once email is switched on.
 * - When SMTP is configured, each derived recipient (capped per
 *   tap) gets the composed message (banned-claim checked). Only a
 *   genuinely sent email records 'sent' and writes the lead
 *   activity line; a failed send records 'failed'.
 * - Recipients already recorded 'sent' for this campaign are never
 *   emailed twice, so a re-run after a partial failure is safe.
 * - Only a run with at least one genuinely sent email moves the
 *   campaign to 'completed'.
 */

const admin = supabaseAdmin as unknown as SupabaseClient;

export interface NeighborCampaignSendSummary {
  smtpConfigured: boolean;
  sent: number;
  skipped: number;
  failed: number;
  /** Recipients derived for this run (after the per-tap cap). */
  total: number;
}

interface CampaignRow {
  id: string;
  company_id: string;
  job_id: string;
  street: string;
  city: string;
  status: string;
  approved_at: string | null;
}

export interface NeighborSendDeps {
  /** Override for tests; defaults to the real SMTP configuration check. */
  smtpConfigured?: boolean;
  /** Override for tests; defaults to the real SMTP transport. */
  sendMessage?: (input: {
    to: string;
    subject: string;
    message: string;
    attachments: never[];
  }) => Promise<void>;
}

/** The completed job's address: the job's lead address (the CRM's record of the house). */
async function jobAddressFor(db: SupabaseClient, campaign: CampaignRow): Promise<string> {
  const { data: job } = await db
    .from("roof_jobs")
    .select("id,lead_id")
    .eq("id", campaign.job_id)
    .maybeSingle();
  const leadId = (job as { lead_id?: string | null } | null)?.lead_id;
  if (!leadId) throw new Error("The completed job has no lead address on file");
  const { data: lead } = await db.from("leads").select("address").eq("id", leadId).maybeSingle();
  const address = ((lead as { address?: string | null } | null)?.address ?? "").trim();
  if (!address) throw new Error("The completed job has no address on file");
  return address;
}

/**
 * Derive the campaign's recipients from the company's own records
 * (the rule in neighbor-marketing.ts). Used by campaign creation
 * (for the preview count) and by the send run itself, so what the
 * owner approved is what the server derives again at send time.
 */
export async function loadNeighborRecipients(
  db: SupabaseClient,
  campaign: Pick<CampaignRow, "company_id" | "job_id">,
): Promise<{ jobAddress: string; jobLeadId: string | null; recipients: NeighborRecipient[] }> {
  const { data: job } = await db
    .from("roof_jobs")
    .select("id,lead_id")
    .eq("id", campaign.job_id)
    .maybeSingle();
  const jobLeadId = (job as { lead_id?: string | null } | null)?.lead_id ?? null;
  const jobAddress = await jobAddressFor(db, campaign as CampaignRow);

  const [{ data: customers }, { data: properties }, { data: leads }, { data: sentEvents }] =
    await Promise.all([
      db
        .from("crm_customers")
        .select("id,company_id,name,email,source_lead_id")
        .eq("company_id", campaign.company_id),
      db
        .from("crm_properties")
        .select("id,company_id,customer_id,address")
        .eq("company_id", campaign.company_id),
      db
        .from("leads")
        .select("id,company_id,name,email,address,status,customer_id")
        .eq("company_id", campaign.company_id),
      db
        .from("crm_neighbor_email_events")
        .select("customer_id,lead_id,recipient")
        .eq("campaign_id", (campaign as CampaignRow).id ?? "")
        .eq("status", "sent"),
    ]);

  const { recipients } = selectNeighborRecipients({
    companyId: campaign.company_id,
    jobAddress,
    jobLeadId,
    customers: (customers ?? []) as NeighborCustomer[],
    properties: (properties ?? []) as NeighborProperty[],
    leads: (leads ?? []) as NeighborLead[],
  });

  // Never email the same person twice for one campaign: a recipient
  // with a 'sent' event already got the message.
  const sentCustomerIds = new Set(
    ((sentEvents ?? []) as { customer_id: string | null }[])
      .map((e) => e.customer_id)
      .filter(Boolean) as string[],
  );
  const sentLeadIds = new Set(
    ((sentEvents ?? []) as { lead_id: string | null }[])
      .map((e) => e.lead_id)
      .filter(Boolean) as string[],
  );
  const sentEmails = new Set(
    ((sentEvents ?? []) as { recipient: string }[]).map((e) => e.recipient.trim().toLowerCase()),
  );
  const fresh = recipients.filter(
    (r) =>
      !(r.customerId && sentCustomerIds.has(r.customerId)) &&
      !(r.leadId && sentLeadIds.has(r.leadId)) &&
      !sentEmails.has(r.email.trim().toLowerCase()),
  );
  return { jobAddress, jobLeadId, recipients: fresh };
}

async function recordEvent(
  db: SupabaseClient,
  input: {
    companyId: string;
    campaignId: string;
    recipient: NeighborRecipient;
    status: "sent" | "failed" | "skipped";
    detail: string;
  },
): Promise<void> {
  const { error } = await db.from("crm_neighbor_email_events").insert({
    company_id: input.companyId,
    campaign_id: input.campaignId,
    customer_id: input.recipient.customerId,
    lead_id: input.recipient.leadId,
    recipient: input.recipient.email,
    status: input.status,
    detail: input.detail.slice(0, 500),
  });
  if (error) throw error;
}

export async function runNeighborCampaignSend(
  campaignId: string,
  deps: NeighborSendDeps = {},
  db: SupabaseClient = admin,
): Promise<NeighborCampaignSendSummary> {
  const { data: campaignData, error: campaignError } = await db
    .from("crm_neighbor_campaigns")
    .select("id,company_id,job_id,street,city,status,approved_at")
    .eq("id", campaignId)
    .maybeSingle();
  if (campaignError || !campaignData) throw new Error("Could not load the campaign");
  const campaign = campaignData as CampaignRow;

  // THE APPROVAL GATE: an unapproved campaign sends nothing, ever.
  if (!neighborCampaignCanSend(campaign)) {
    throw new Error("This campaign has not been approved — nothing was sent");
  }

  const identity = await loadCompanyIdentity(db as never, campaign.company_id);

  const { jobAddress, recipients: derived } = await loadNeighborRecipients(db, campaign);
  const recipients = derived.slice(0, NEIGHBOR_CAMPAIGN_SEND_CAP);
  const street = campaign.street || streetLabelOfAddress(jobAddress);
  const city = campaign.city || cityOfAddress(jobAddress);

  const smtpConfigured = deps.smtpConfigured ?? missingSmtpConfig().length === 0;
  const sendMessage = deps.sendMessage ?? sendSmtpMessage;
  const summary: NeighborCampaignSendSummary = {
    smtpConfigured,
    sent: 0,
    skipped: 0,
    failed: 0,
    total: recipients.length,
  };

  for (const recipient of recipients) {
    if (!smtpConfigured) {
      await recordEvent(db, {
        companyId: campaign.company_id,
        campaignId: campaign.id,
        recipient,
        status: "skipped",
        detail: "Email is not configured on the server",
      });
      summary.skipped += 1;
      continue;
    }
    let message: ReturnType<typeof buildNeighborMessage>;
    try {
      message = buildNeighborMessage({
        neighborName: recipient.name,
        streetLabel: street,
        city,
        ...(identity.name ? { companyName: identity.name } : {}),
        ...(identity.phone ? { companyPhone: identity.phone } : {}),
      });
    } catch (error) {
      await recordEvent(db, {
        companyId: campaign.company_id,
        campaignId: campaign.id,
        recipient,
        status: "failed",
        detail: error instanceof Error ? error.message : "Campaign copy could not be composed",
      });
      summary.failed += 1;
      continue;
    }
    try {
      await sendMessage({
        to: recipient.email,
        subject: message.subject,
        message: message.body,
        attachments: [],
      });
    } catch (error) {
      await recordEvent(db, {
        companyId: campaign.company_id,
        campaignId: campaign.id,
        recipient,
        status: "failed",
        detail: error instanceof Error ? error.message : "Email send failed",
      });
      summary.failed += 1;
      continue;
    }
    await recordEvent(db, {
      companyId: campaign.company_id,
      campaignId: campaign.id,
      recipient,
      status: "sent",
      detail: "",
    });
    if (recipient.leadId) {
      try {
        await db.from("crm_activity").insert({
          lead_id: recipient.leadId,
          company_id: campaign.company_id,
          kind: NEIGHBOR_CAMPAIGN_ACTIVITY_KIND,
          body: neighborCampaignActivityBody(street, recipient.name),
        });
      } catch {
        // Best-effort — the event row above is the record.
      }
    }
    summary.sent += 1;
  }

  // Only a genuinely sent email completes the campaign; a fully
  // skipped run leaves it 'approved' so the owner can run it again
  // once email is configured.
  if (summary.sent > 0) {
    await db
      .from("crm_neighbor_campaigns")
      .update({ status: "completed" })
      .eq("id", campaign.id)
      .eq("status", "approved");
  }

  return summary;
}

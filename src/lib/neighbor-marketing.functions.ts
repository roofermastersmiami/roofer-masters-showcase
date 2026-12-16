// tenant-audit: reviewed — the owner-initiated Neighbor Marketing
// campaign actions. Every function verifies the caller's membership
// in the relevant company (the job's company for creation, the
// campaign's own company for approval and sending) before any work;
// recipients are derived on the server from the company's own
// customer/lead rows (neighbor-email.server.ts), never from caller
// input. Approval is an explicit owner action: creating a campaign
// only drafts it, and the send run refuses anything unapproved.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const MEMBER_ROLES = ["owner", "admin", "office", "sales"] as const;

async function requireMembership(
  context: { supabase: import("@supabase/supabase-js").SupabaseClient; userId: string },
  companyId: string,
): Promise<void> {
  const { data: membership, error } = await context.supabase
    .from("crm_company_memberships")
    .select("role")
    .eq("company_id", companyId)
    .eq("user_id", context.userId)
    .in("role", [...MEMBER_ROLES])
    .maybeSingle();
  if (error) throw new Error("Could not verify your company access");
  if (!membership) throw new Error("You do not have access to this company");
}

/**
 * Draft the campaign for a completed job (or return the existing
 * one): the server derives the same-street recipients and stores
 * the message preview + recipient count. Creating sends NOTHING —
 * the campaign sits in 'draft' until the owner approves it.
 */
export const createNeighborCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ job_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
    const { data: job, error: jobError } = await admin
      .from("roof_jobs")
      .select("id,company_id,status,lead_id")
      .eq("id", data.job_id)
      .maybeSingle();
    if (jobError || !job?.company_id) throw new Error("Could not verify the job's company");
    const jobRow = job as { company_id: string; status: string };
    await requireMembership(context, jobRow.company_id);
    if (jobRow.status !== "completed")
      throw new Error("Neighbor campaigns start from a completed job");

    const { data: existing } = await admin
      .from("crm_neighbor_campaigns")
      .select("id,company_id,job_id,street,city,subject,body,recipient_count,status,approved_at")
      .eq("job_id", data.job_id)
      .maybeSingle();
    if (existing) return existing;

    const { loadNeighborRecipients } = await import("./neighbor-email.server");
    const { buildNeighborMessage, streetLabelOfAddress, cityOfAddress } =
      await import("./neighbor-marketing");
    const { jobAddress, recipients } = await loadNeighborRecipients(admin, {
      company_id: jobRow.company_id,
      job_id: data.job_id,
    } as never);
    const { loadCompanyIdentity } = await import("./company-identity");
    const identity = await loadCompanyIdentity(
      admin as never,
      jobRow.company_id,
    );
    const street = streetLabelOfAddress(jobAddress);
    const city = cityOfAddress(jobAddress);
    const message = buildNeighborMessage({
      streetLabel: street,
      city,
      ...(identity.name ? { companyName: identity.name } : {}),
      ...(identity.phone ? { companyPhone: identity.phone } : {}),
    });
    const { data: created, error: createError } = await admin
      .from("crm_neighbor_campaigns")
      .insert({
        company_id: jobRow.company_id,
        job_id: data.job_id,
        street,
        city,
        subject: message.subject,
        body: message.body,
        recipient_count: recipients.length,
        status: "draft",
      })
      .select("id,company_id,job_id,street,city,subject,body,recipient_count,status,approved_at")
      .single();
    if (createError || !created) throw new Error("Could not create the campaign");
    return created;
  });

/**
 * The owner's explicit approval — the ONLY way a campaign becomes
 * sendable. Stamps approved_at and moves 'draft' → 'approved'.
 */
export const approveNeighborCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ campaign_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
    const { data: campaign, error } = await admin
      .from("crm_neighbor_campaigns")
      .select("id,company_id,status")
      .eq("id", data.campaign_id)
      .maybeSingle();
    if (error || !campaign?.company_id) throw new Error("Could not verify the campaign's company");
    await requireMembership(context, campaign.company_id as string);
    if ((campaign as { status: string }).status !== "draft")
      throw new Error("Only a draft campaign can be approved");
    const { data: updated, error: updateError } = await admin
      .from("crm_neighbor_campaigns")
      .update({ status: "approved", approved_at: new Date().toISOString() })
      .eq("id", data.campaign_id)
      .eq("status", "draft")
      .select("id,company_id,job_id,street,city,subject,body,recipient_count,status,approved_at")
      .single();
    if (updateError || !updated) throw new Error("Could not approve the campaign");
    return updated;
  });

/**
 * Run an APPROVED campaign. The server run re-checks the approval
 * gate itself (runNeighborCampaignSend refuses unapproved
 * campaigns) and applies the SMTP gate: with email not configured
 * the summary comes back sent 0 / skipped N and nothing claims a
 * delivery.
 */
export const sendNeighborCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ campaign_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
    const { data: campaign, error } = await admin
      .from("crm_neighbor_campaigns")
      .select("id,company_id")
      .eq("id", data.campaign_id)
      .maybeSingle();
    if (error || !campaign?.company_id) throw new Error("Could not verify the campaign's company");
    await requireMembership(context, campaign.company_id as string);
    const { runNeighborCampaignSend } = await import("./neighbor-email.server");
    return runNeighborCampaignSend(data.campaign_id);
  });

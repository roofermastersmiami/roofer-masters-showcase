// tenant-audit: reviewed — share creation/revocation require same-company membership and writes carry company_id; public read/sign endpoints intentionally use expiring, revocable, single-use capability tokens and expose only proposal document/signature data. A verified signature also ensures the proposal lead's CRM customer record server-side, scoped to the share's company.
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { shareIsActive, signatureSchema } from "./proposal-schema";
import { applyCustomerEnsure, createSupabaseEnsureStore } from "./customer-ensure.server";

export const createProposalShare = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ proposalId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { data: proposal, error: proposalError } = await context.supabase
      .from("proposals")
      .select("id, file_path, is_template, company_id")
      .eq("id", data.proposalId)
      .maybeSingle();
    if (proposalError) throw new Error("Could not verify proposal");
    if (!proposal?.file_path || proposal.is_template || !proposal.company_id)
      throw new Error("Save a proposal PDF before sharing");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", proposal.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "office", "sales"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's proposals");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: share, error } = await supabaseAdmin
      .from("proposal_shares")
      .insert({ proposal_id: proposal.id, company_id: proposal.company_id })
      .select("id, token, expires_at, revoked_at")
      .single();
    if (error || !share) throw new Error("Could not create sharing link");
    return share;
  });

export const revokeProposalShare = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: share, error: shareError } = await supabaseAdmin
      .from("proposal_shares")
      .select("id, company_id")
      .eq("id", data.id)
      .maybeSingle();
    if (shareError || !share?.company_id) throw new Error("Could not verify proposal share");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", share.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "office", "sales"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's proposals");
    const { data: revoked, error: updateError } = await supabaseAdmin
      .from("proposal_shares")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("company_id", share.company_id)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (updateError || !revoked) throw new Error("Could not revoke link");
    return { ok: true };
  });

// Public capability endpoint: a high-entropy, unexpired, nonrevoked token is the authorization.
// Returns only the document title and a short-lived PDF URL, never the lead or library.
export const getSharedProposal = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ token: z.string().uuid() }).parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: share, error: shareError } = await supabaseAdmin
      .from("proposal_shares")
      .select("proposal_id, company_id, expires_at, revoked_at, signed_name, signed_at")
      .eq("token", data.token)
      .maybeSingle();
    if (shareError) throw new Error("Could not verify proposal link");
    if (!share || !shareIsActive(share)) return null;
    const { data: proposal, error: proposalError } = await supabaseAdmin
      .from("proposals")
      .select("title, file_path, is_template")
      .eq("id", share.proposal_id)
      .eq("company_id", share.company_id)
      .maybeSingle();
    if (proposalError) throw new Error("Could not load shared proposal");
    if (!proposal?.file_path || proposal.is_template) return null;
    // The proposal's customer-document language (migration 0098) rides
    // in a separate tolerant read: the generated types predate the
    // column, and the share page must keep working (in English) until
    // the migration is applied.
    let language: string | null = null;
    try {
      const langResult = await (supabaseAdmin as any)
        .from("proposals")
        .select("language")
        .eq("id", share.proposal_id)
        .eq("company_id", share.company_id)
        .maybeSingle();
      if (!langResult.error) language = langResult.data?.language ?? null;
    } catch {
      language = null;
    }
    const { data: signed, error: signedError } = await supabaseAdmin.storage
      .from("roofing-proposals")
      .createSignedUrl(proposal.file_path, 60);
    if (signedError || !signed?.signedUrl) throw new Error("Could not prepare proposal document");
    return {
      title: proposal.title,
      url: signed.signedUrl,
      signedName: share.signed_name,
      signedAt: share.signed_at,
      // So the share/sign page renders in the customer's language.
      language,
    };
  });

// Public capability endpoint: the same unexpired, nonrevoked token authorizes one customer sign-off.
// Records only the signer's name, drawn signature and timestamp on that share; a signed link cannot be re-signed.
export const signSharedProposal = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => signatureSchema.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: share, error: shareError } = await supabaseAdmin
      .from("proposal_shares")
      .select("id, proposal_id, company_id, expires_at, revoked_at, signed_at")
      .eq("token", data.token)
      .maybeSingle();
    if (shareError) throw new Error("Could not verify proposal link");
    if (!share || !shareIsActive(share))
      throw new Error("This proposal link is no longer available");
    if (share.signed_at) throw new Error("This proposal was already signed");
    const signedAt = new Date().toISOString();
    const { data: updated, error } = await supabaseAdmin
      .from("proposal_shares")
      .update({ signed_name: data.name, signed_at: signedAt, signature_data: data.signature })
      .eq("id", share.id)
      .eq("company_id", share.company_id)
      .is("signed_at", null)
      .is("revoked_at", null)
      .gt("expires_at", signedAt)
      .select("id")
      .maybeSingle();
    if (error) throw new Error("Could not record your signature");
    if (!updated) throw new Error("This proposal was already signed");
    // The signature is recorded; from here the lead is a customer. Ensure
    // its CRM customer record exists and is linked — best-effort, so a
    // customer-sync hiccup can never undo or block a verified signature.
    try {
      const { data: proposal } = await supabaseAdmin
        .from("proposals")
        .select("lead_id")
        .eq("id", share.proposal_id)
        .eq("company_id", share.company_id)
        .maybeSingle();
      if (proposal?.lead_id)
        await applyCustomerEnsure(createSupabaseEnsureStore(supabaseAdmin), proposal.lead_id);
    } catch {
      // Customer records self-heal on the next ensure call; the signed
      // proposal stands either way.
    }
    return { signedAt };
  });

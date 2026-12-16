// tenant-audit: reviewed — share creation/revocation require same-company membership and writes carry company_id; public read/sign endpoints intentionally use expiring, revocable capability tokens and expose only the one proposal the token points to (every read/write is filtered by that share's own id + company_id, so a token for proposal A can never reach proposal B). View tracking records only the share resolved from the presented token. A verified signature also ensures the proposal lead's CRM customer record server-side, scoped to the share's company, moves that lead to the pipeline's existing contract_signed stage, and creates that stage's kanban follow-up task server-side (kanban-automation.server.ts) since no board drop happens on this path.
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { shareIsActive } from "./proposal-schema";
import { parseFinancingSettings, type FinancingSettings } from "./financing";
import {
  parseProposalOptions,
  proposalOptionsSchema,
  signProposalSchema,
} from "./proposal-signing";
import { applyCustomerEnsure, createSupabaseEnsureStore } from "./customer-ensure.server";
import {
  applyLeadStageAutomation,
  createSupabaseStageAutomationStore,
} from "./kanban-automation.server";

const STAFF_ROLES = ["owner", "admin", "office", "sales"];

/** One share's signing activity, as returned by getProposalSigningActivity. */
export interface SigningActivityShare {
  id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  signed_name: string | null;
  signed_at: string | null;
  signature_method: string | null;
  signed_option_id: string | null;
  signed_option_name: string | null;
  signed_option_total_cents: number | null;
  document_hash: string | null;
  signed_file_path: string | null;
  signature_voided_at: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  view_count: number;
  options: import("./proposal-signing").ProposalOption[];
  views: Array<{ share_id: string; viewed_at: string }>;
}

/** Signer IP / user agent where the platform exposes them (audit trail). */
function requestAudit(): { ip: string | null; userAgent: string | null } {
  try {
    const headers = getRequest().headers;
    const forwarded = headers.get("x-forwarded-for");
    const ip = (forwarded?.split(",")[0]?.trim() || headers.get("x-real-ip") || "").slice(0, 64);
    const userAgent = (headers.get("user-agent") ?? "").slice(0, 512);
    return { ip: ip || null, userAgent: userAgent || null };
  } catch {
    return { ip: null, userAgent: null };
  }
}

async function requireShareMembership(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  context: { supabase: any; userId: string },
  companyId: string,
) {
  const { data: membership, error } = await context.supabase
    .from("crm_company_memberships")
    .select("role")
    .eq("company_id", companyId)
    .eq("user_id", context.userId)
    .in("role", STAFF_ROLES)
    .maybeSingle();
  if (error) throw new Error("Could not verify company permissions");
  if (!membership) throw new Error("You do not have access to this company's proposals");
}

export const createProposalShare = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        proposalId: z.string().uuid(),
        options: proposalOptionsSchema.optional(),
      })
      .parse(input),
  )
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
    await requireShareMembership(context, proposal.company_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // The options snapshot column postdates the generated types
    // (migration 0108); insert through the tolerant admin handle.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;
    const { data: share, error } = await admin
      .from("proposal_shares")
      .insert({
        proposal_id: proposal.id,
        company_id: proposal.company_id,
        // Option tiers are snapshotted onto the share: what the
        // homeowner sees and signs is exactly what was sent.
        options: data.options ?? [],
      })
      .select("id, token, expires_at, revoked_at")
      .single();
    if (error || !share) throw new Error("Could not create sharing link");
    // Sharing is the proposal leaving the office: draft -> sent. A
    // signed proposal keeps its status (re-issuing a link after a
    // void already dropped it back to sent via the 0108 trigger).
    await admin
      .from("proposals")
      .update({ status: "sent" })
      .eq("id", proposal.id)
      .eq("company_id", proposal.company_id)
      .eq("status", "draft");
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
    await requireShareMembership(context, share.company_id);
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

/**
 * Owner-side signing activity for one proposal (share dialog +
 * Follow-ups strip): per-share state, chosen option, audit fields and
 * view counters, plus the individual view events. Company membership
 * is required; every service-role read is filtered by the proposal's
 * own company.
 */
export const getProposalSigningActivity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ proposalId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const { data: proposal, error: proposalError } = await context.supabase
      .from("proposals")
      .select("id, company_id")
      .eq("id", data.proposalId)
      .maybeSingle();
    if (proposalError) throw new Error("Could not load proposal");
    if (!proposal?.company_id) throw new Error("Proposal not found");
    await requireShareMembership(context, proposal.company_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // The signing columns postdate the generated types (migration
    // 0108); read tolerantly so the dialog still works pre-publish.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;
    let proposalStatus = "draft";
    try {
      const { data: statusRow } = await admin
        .from("proposals")
        .select("status")
        .eq("id", data.proposalId)
        .eq("company_id", proposal.company_id)
        .maybeSingle();
      if (statusRow?.status) proposalStatus = statusRow.status as string;
    } catch {
      proposalStatus = "draft";
    }
    const { data: shares, error: sharesError } = await admin
      .from("proposal_shares")
      .select(
        "id, created_at, expires_at, revoked_at, signed_name, signed_at, signature_method, signed_option_id, signed_option_name, signed_option_total_cents, document_hash, signed_file_path, signature_voided_at, first_viewed_at, last_viewed_at, view_count, options",
      )
      .eq("proposal_id", data.proposalId)
      .eq("company_id", proposal.company_id)
      .order("created_at", { ascending: false });
    if (sharesError) throw new Error("Could not load signing activity");
    const shareIds = (shares ?? []).map((s: { id: string }) => s.id);
    let views: Array<{ share_id: string; viewed_at: string }> = [];
    if (shareIds.length) {
      const { data: viewRows } = await admin
        .from("proposal_share_views")
        .select("share_id, viewed_at")
        .in("share_id", shareIds)
        .eq("company_id", proposal.company_id)
        .order("viewed_at", { ascending: false })
        .limit(50);
      views = viewRows ?? [];
    }
    return {
      status: proposalStatus,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      shares: (shares ?? []).map(
        (s: any): SigningActivityShare => ({
          ...(s as SigningActivityShare),
          options: parseProposalOptions(s.options),
          views: views.filter((v: { share_id: string }) => v.share_id === s.id),
        }),
      ),
    };
  });

// Public capability endpoint: a high-entropy, unexpired, nonrevoked token is the authorization.
// Returns only this proposal's title, a short-lived PDF URL, its option
// tiers and its signing state — never the lead or the library. Each
// call is one recorded view of this share (and only this share).
export const getSharedProposal = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ token: z.string().uuid() }).parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;
    const { data: share, error: shareError } = await admin
      .from("proposal_shares")
      .select(
        "id, proposal_id, company_id, expires_at, revoked_at, signed_name, signed_at, signed_option_name, signed_option_total_cents, signed_file_path, signature_voided_at, options",
      )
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
    // Record the view (best-effort: a tracking hiccup never blocks the
    // homeowner from seeing or signing the proposal).
    try {
      const audit = requestAudit();
      const nowIso = new Date().toISOString();
      await admin.from("proposal_share_views").insert({
        share_id: share.id,
        proposal_id: share.proposal_id,
        company_id: share.company_id,
        ip: audit.ip,
        user_agent: audit.userAgent,
      });
      const { data: counters } = await admin
        .from("proposal_shares")
        .select("view_count, first_viewed_at")
        .eq("id", share.id)
        .maybeSingle();
      await admin
        .from("proposal_shares")
        .update({
          view_count: (counters?.view_count ?? 0) + 1,
          first_viewed_at: counters?.first_viewed_at ?? nowIso,
          last_viewed_at: nowIso,
        })
        .eq("id", share.id)
        .eq("company_id", share.company_id);
    } catch {
      // View tracking is observability, not authorization.
    }
    // The proposal's customer-document language (migration 0098) rides
    // in a separate tolerant read: the generated types predate the
    // column, and the share page must keep working (in English) until
    // the migration is applied.
    let language: string | null = null;
    try {
      const langResult = await admin
        .from("proposals")
        .select("language")
        .eq("id", share.proposal_id)
        .eq("company_id", share.company_id)
        .maybeSingle();
      if (!langResult.error) language = langResult.data?.language ?? null;
    } catch {
      language = null;
    }
    // The company's financing display line (WS7, migration 0117) rides
    // in the same kind of tolerant read: until the migration is applied
    // — or until the company configures BOTH its lender name and its
    // own terms text — the slot stays inert and the page renders
    // exactly as before. The text is the company's own words, served
    // verbatim; nothing is computed or fetched from any lender.
    let financing: FinancingSettings | null = null;
    try {
      const finResult = await admin
        .from("crm_company_financing_settings")
        .select("lender_name, terms_text")
        .eq("company_id", share.company_id)
        .maybeSingle();
      if (!finResult.error) financing = parseFinancingSettings(finResult.data);
    } catch {
      financing = null;
    }
    const { data: signed, error: signedError } = await supabaseAdmin.storage
      .from("roofing-proposals")
      .createSignedUrl(proposal.file_path, 60);
    if (signedError || !signed?.signedUrl) throw new Error("Could not prepare proposal document");
    // Once signed, the homeowner's copy is the stamped signed PDF.
    let signedUrl: string | null = null;
    if (share.signed_at && share.signed_file_path) {
      const { data: signedCopy } = await supabaseAdmin.storage
        .from("roofing-proposals")
        .createSignedUrl(share.signed_file_path, 60);
      signedUrl = signedCopy?.signedUrl ?? null;
    }
    // The sending company's identity (white-label sweep, Dec 14
    // 2026): the share page's consent sentence, follow-up line and
    // footer carry the PROPOSAL'S company name and phone from its
    // own records — never the platform operator's. Tolerant like
    // the reads above.
    const { loadCompanyIdentity } = await import("./company-identity");
    const company = await loadCompanyIdentity(admin as never, share.company_id).catch(() => ({
      name: "",
      phone: null as string | null,
    }));
    return {
      title: proposal.title,
      url: signed.signedUrl,
      signedName: share.signed_name,
      signedAt: share.signed_at,
      signedOptionName: share.signed_option_name ?? null,
      signedOptionTotalCents: share.signed_option_total_cents ?? null,
      signedUrl,
      signatureVoidedAt: share.signature_voided_at ?? null,
      options: parseProposalOptions(share.options),
      // So the share/sign page renders in the customer's language.
      language,
      // The company's own financing line, or null while unconfigured.
      financing,
      // The page wears the ISSUING company's brand (name + uploaded
      // logo) and carries that company's own phone — both resolved
      // from the share's own company_id, never the platform's
      // (PR #495 branding + white-label sweep, Dec 2026).
      company: await (async () => {
        try {
          const { loadCompanyBranding } = await import("./company-branding.server");
          const branding = await loadCompanyBranding(supabaseAdmin, share.company_id as string);
          return {
            name: branding?.name || company.name,
            logoUrl: branding?.logoUrl ?? null,
            primaryColor: branding?.primaryColor ?? null,
            phone: company.phone,
          };
        } catch {
          return { name: company.name, logoUrl: null, primaryColor: null, phone: company.phone };
        }
      })(),
    };
  });

// Public capability endpoint: the same unexpired, nonrevoked token authorizes one customer sign-off.
// ESIGN/UETA: explicit consent (schema-enforced), printed name, typed
// or drawn signature, and a server-computed hash of the exact document
// version signed. Completion stamps the signed PDF, flips the
// proposal to 'signed' and moves the linked lead to the pipeline's
// existing contract_signed stage.
export const signSharedProposal = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => signProposalSchema.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;
    const { data: share, error: shareError } = await admin
      .from("proposal_shares")
      .select("id, proposal_id, company_id, expires_at, revoked_at, signed_at, options")
      .eq("token", data.token)
      .maybeSingle();
    if (shareError) throw new Error("Could not verify proposal link");
    if (!share || !shareIsActive(share))
      throw new Error("This proposal link is no longer available");
    if (share.signed_at) throw new Error("This proposal was already signed");
    const options = parseProposalOptions(share.options);
    let chosenOption = null;
    if (options.length > 0) {
      chosenOption = options.find((o) => o.id === data.optionId) ?? null;
      if (!chosenOption) throw new Error("Choose one of the proposal options to sign");
    } else if (data.optionId) {
      throw new Error("This proposal has a single option — no option choice is needed");
    }
    const { data: proposal, error: proposalError } = await supabaseAdmin
      .from("proposals")
      .select("id, title, category, scope, terms, amount, file_path, is_template, lead_id")
      .eq("id", share.proposal_id)
      .eq("company_id", share.company_id)
      .maybeSingle();
    if (proposalError) throw new Error("Could not load proposal");
    if (!proposal?.file_path || proposal.is_template)
      throw new Error("This proposal is no longer available");
    // Bind the signature to the exact document version: hash the
    // proposal fields + the PDF bytes + the chosen option.
    const { data: pdfBlob, error: downloadError } = await supabaseAdmin.storage
      .from("roofing-proposals")
      .download(proposal.file_path);
    if (downloadError || !pdfBlob) throw new Error("Could not load the proposal document");
    const pdfBytes = new Uint8Array(await pdfBlob.arrayBuffer());
    const { proposalDocumentHash, buildSignedProposalPdf } =
      await import("./proposal-signing.server");
    const documentHash = await proposalDocumentHash({
      proposalId: proposal.id,
      title: proposal.title,
      category: proposal.category,
      scope: proposal.scope,
      terms: proposal.terms,
      amount: proposal.amount,
      filePath: proposal.file_path,
      pdfBytes,
      option: chosenOption,
    });
    const signedAt = new Date().toISOString();
    const audit = requestAudit();
    // The stamped signed copy (signature + chosen option + audit
    // summary). Best-effort: the signature record stands even if PDF
    // stamping fails — the owner can regenerate from the stored audit.
    let signedFilePath: string | null = null;
    try {
      const signedBytes = await buildSignedProposalPdf({
        pdfBytes,
        signerName: data.name,
        signedAtIso: signedAt,
        method: data.method,
        signatureDataUrl: data.signature,
        option: chosenOption,
        documentHash,
      });
      signedFilePath = `${proposal.id}/signed/${share.id}.pdf`;
      const { error: uploadError } = await supabaseAdmin.storage
        .from("roofing-proposals")
        .upload(
          signedFilePath,
          new Blob([Uint8Array.from(signedBytes)], { type: "application/pdf" }),
          { contentType: "application/pdf", upsert: true },
        );
      if (uploadError) signedFilePath = null;
    } catch {
      signedFilePath = null;
    }
    const { data: updated, error } = await admin
      .from("proposal_shares")
      .update({
        signed_name: data.name,
        signed_at: signedAt,
        signature_data: data.signature,
        signature_method: data.method,
        consent_at: signedAt,
        signer_ip: audit.ip,
        signer_user_agent: audit.userAgent,
        signed_option_id: chosenOption?.id ?? null,
        signed_option_name: chosenOption?.name ?? null,
        signed_option_total_cents: chosenOption?.total_cents ?? null,
        document_hash: documentHash,
        signed_file_path: signedFilePath,
        signature_voided_at: null,
      })
      .eq("id", share.id)
      .eq("company_id", share.company_id)
      .is("signed_at", null)
      .is("revoked_at", null)
      .gt("expires_at", signedAt)
      .select("id")
      .maybeSingle();
    if (error) throw new Error("Could not record your signature");
    if (!updated) throw new Error("This proposal was already signed");
    // Status flow (existing conventions, no parallel system): the
    // proposal becomes 'signed'; its lead moves to contract_signed —
    // the stage whose kanban automation prepares scheduling — unless
    // the lead is already further along or closed.
    await admin
      .from("proposals")
      .update({ status: "signed" })
      .eq("id", share.proposal_id)
      .eq("company_id", share.company_id);
    if (proposal.lead_id) {
      try {
        const { data: lead } = await supabaseAdmin
          .from("leads")
          .select("pipeline_stage, status, name")
          .eq("id", proposal.lead_id)
          .eq("company_id", share.company_id)
          .maybeSingle();
        const stage = (lead as { pipeline_stage?: string } | null)?.pipeline_stage;
        const movable = [
          "new",
          "contacted",
          "appointment_scheduled",
          "inspection_completed",
          "estimate_sent",
          "follow_up",
          "approved",
        ];
        if (lead && stage && movable.includes(stage)) {
          const { data: moved } = await supabaseAdmin
            .from("leads")
            .update({ pipeline_stage: "contract_signed" })
            .eq("id", proposal.lead_id)
            .eq("company_id", share.company_id)
            .eq("pipeline_stage", stage)
            .select("id");
          // The board's stage automation ("Schedule project for …")
          // runs in the browser when a card is dropped by hand; a
          // signature moves the lead here, with no browser involved,
          // so the same task is created server-side — otherwise the
          // signed job never lands in Follow-ups. Best-effort, like
          // the stage move itself: the signature stands either way.
          if (moved?.length) {
            try {
              await applyLeadStageAutomation(
                createSupabaseStageAutomationStore(supabaseAdmin),
                share.company_id,
                {
                  id: proposal.lead_id,
                  name: (lead as { name?: string }).name ?? "",
                },
                "contract_signed",
              );
            } catch {
              // Follow-up task creation is follow-through; the
              // signature stands.
            }
          }
        }
      } catch {
        // Stage movement is follow-through; the signature stands.
      }
      // The signature is recorded; from here the lead is a customer.
      // Ensure its CRM customer record exists and is linked —
      // best-effort, so a customer-sync hiccup can never undo or
      // block a verified signature.
      try {
        await applyCustomerEnsure(createSupabaseEnsureStore(supabaseAdmin), proposal.lead_id);
      } catch {
        // Customer records self-heal on the next ensure call; the signed
        // proposal stands either way.
      }
    }
    return { signedAt, documentHash, signedCopyReady: Boolean(signedFilePath) };
  });

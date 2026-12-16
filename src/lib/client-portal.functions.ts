// tenant-audit: reviewed — portal issuance/revocation require same-company membership and company_id is inherited from the lead; public portal access is gated by an expiring/revocable capability token and every returned dataset is filtered to that lead.
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  portalInput,
  portalLinkIsActive,
  portalInvoiceVisible,
  portalSignatureVisible,
} from "./client-portal-schema";

export const createClientPortal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ leadId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: lead, error: leadError } = await context.supabase
      .from("leads")
      .select("id,company_id")
      .eq("id", data.leadId)
      .maybeSingle();
    if (leadError) throw new Error("Could not verify customer record");
    if (!lead?.company_id) throw new Error("Customer is not assigned to a company");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", lead.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "office", "sales"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's customer portal");
    const { data: link, error } = await context.supabase
      .from("client_portal_links")
      .insert({ lead_id: lead.id, company_id: lead.company_id })
      .select("id,token,expires_at,revoked_at")
      .single();
    if (error || !link) throw new Error("Could not create customer portal");
    return link;
  });

export const revokeClientPortal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: link, error: linkError } = await context.supabase
      .from("client_portal_links")
      .select("id,company_id")
      .eq("id", data.id)
      .maybeSingle();
    if (linkError || !link?.company_id) throw new Error("Could not verify customer portal");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", link.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "office", "sales"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's customer portal");
    const { data: revoked, error } = await context.supabase
      .from("client_portal_links")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("company_id", link.company_id)
      .select("id")
      .maybeSingle();
    if (error || !revoked) throw new Error("Could not revoke customer portal");
    return { ok: true };
  });

// The expiring, owner-issued capability is the authorization, never an email or lead ID.
export const getClientPortal = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => portalInput.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: link, error: linkError } = await supabaseAdmin
      .from("client_portal_links")
      .select("lead_id,company_id,expires_at,revoked_at")
      .eq("token", data.token)
      .maybeSingle();
    if (linkError) throw new Error("Could not load your portal");
    if (!link?.company_id || !portalLinkIsActive(link)) return null;
    const [customer, estimates, jobs, proposals, invoices] = await Promise.all([
      supabaseAdmin
        .from("leads")
        .select("name")
        .eq("id", link.lead_id)
        .eq("company_id", link.company_id)
        .maybeSingle(),
      supabaseAdmin
        .from("roof_estimates")
        .select("id,title,category,total_cents,created_at")
        .eq("lead_id", link.lead_id)
        .eq("company_id", link.company_id)
        .order("created_at", { ascending: false }),
      supabaseAdmin
        .from("roof_jobs")
        .select("id,title,status,start_date,inspection_at,permit_status,checklist")
        .eq("lead_id", link.lead_id)
        .eq("company_id", link.company_id)
        .order("created_at", { ascending: false }),
      supabaseAdmin
        .from("proposals")
        .select("id,title,category,file_path,amount")
        .eq("lead_id", link.lead_id)
        .eq("company_id", link.company_id)
        .eq("is_template", false)
        .order("created_at", { ascending: false }),
      supabaseAdmin
        .from("crm_invoices")
        .select(
          "id,number,title,total_cents,paid_cents,due_date,token,status,environment,expires_at",
        )
        .eq("lead_id", link.lead_id)
        .eq("company_id", link.company_id)
        .eq("status", "issued")
        .order("created_at", { ascending: false }),
    ]);
    if (
      [customer.error, estimates.error, jobs.error, proposals.error, invoices.error].some(Boolean)
    )
      throw new Error("Could not load your project records");
    if (!customer.data) return null;
    // The portal wears the ISSUING company's brand (name + uploaded
    // logo + brand colour) and carries that company's own phone for
    // its call button and footer — both resolved from the link's own
    // company_id, never the platform's.
    const { loadCompanyBranding } = await import("./company-branding.server");
    const { loadCompanyIdentity } = await import("./company-identity");
    const branding = await loadCompanyBranding(supabaseAdmin, link.company_id);
    const identity = await loadCompanyIdentity(supabaseAdmin as never, link.company_id).catch(
      () => ({ name: "", phone: null as string | null }),
    );
    const company = {
      name: branding?.name || identity.name,
      logoUrl: branding?.logoUrl ?? null,
      primaryColor: branding?.primaryColor ?? null,
      phone: identity.phone,
    };
    const proposalIds = (proposals.data ?? []).map((p) => p.id);
    const shares = proposalIds.length
      ? await supabaseAdmin
          .from("proposal_shares")
          .select("proposal_id,signed_name,signed_at,signature_data,expires_at,revoked_at")
          .in("proposal_id", proposalIds)
          .eq("company_id", link.company_id)
          .not("signed_at", "is", null)
          .order("signed_at", { ascending: false })
      : { data: [], error: null };
    if (shares.error) throw new Error("Could not load signed proposals");
    const signedProposals = await Promise.all(
      (proposals.data ?? []).flatMap((p) => {
        const share = shares.data?.find((s) => s.proposal_id === p.id && portalSignatureVisible(s));
        if (!share || !p.file_path) return [];
        const filePath = p.file_path;
        return [
          (async () => {
            const { data: pdf, error: pdfError } = await supabaseAdmin.storage
              .from("roofing-proposals")
              .createSignedUrl(filePath, 60);
            if (pdfError || !pdf?.signedUrl) {
              console.error("Client portal signed proposal URL failed", {
                proposalId: p.id,
                error: pdfError,
              });
              throw new Error("Could not load a signed proposal document");
            }
            return {
              id: p.id,
              title: p.title,
              category: p.category,
              amount: p.amount,
              signedName: share.signed_name,
              signedAt: share.signed_at,
              signature: share.signature_data,
              url: pdf.signedUrl,
            };
          })(),
        ];
      }),
    );
    return {
      name: customer.data.name,
      company,
      estimates: estimates.data ?? [],
      jobs: jobs.data ?? [],
      proposals: signedProposals,
      invoices: (invoices.data ?? [])
        .filter((i) => portalInvoiceVisible(i, data.environment))
        .map((i) => ({
          id: i.id,
          number: i.number,
          title: i.title,
          total_cents: i.total_cents,
          paid_cents: i.paid_cents,
          due_date: i.due_date,
          token: i.token,
        })),
    };
  });

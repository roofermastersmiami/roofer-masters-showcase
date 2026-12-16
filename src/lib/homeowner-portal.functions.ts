// tenant-audit: reviewed — portal link creation/revocation require same-company membership (roles owner/admin/office/sales) and company_id is inherited from the job row, never from client input; public portal access is gated by an expiring/revocable capability token and the token is the ONLY scope source: the server resolves it to exactly one job of one company and every returned dataset (job, photos, proposal, invoices) is filtered by that link's job_id + company_id. The public input schema carries no job/company/invoice id, so there is nothing for a caller to tamper with. Payments hand off to the existing invoice payment link; the portal writes nothing on the customer's behalf.
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  homeownerPortalInput,
  homeownerPortalLinkIsActive,
  portalJobInvoices,
  portalJobPhotos,
  portalJobProposal,
} from "./homeowner-portal";
import { parseDocumentLanguage } from "./document-language";

const STAFF_ROLES = ["owner", "admin", "office", "sales"];

async function requireJobMembership(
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
  if (!membership) throw new Error("You do not have access to this company's jobs");
}

export const createHomeownerPortalLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ jobId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: job, error: jobError } = await context.supabase
      .from("roof_jobs")
      .select("id,company_id")
      .eq("id", data.jobId)
      .maybeSingle();
    if (jobError) throw new Error("Could not verify job record");
    if (!job?.company_id) throw new Error("Job is not assigned to a company");
    await requireJobMembership(context, job.company_id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = context.supabase as any;
    const { data: link, error } = await db
      .from("homeowner_portal_links")
      .insert({ job_id: job.id, company_id: job.company_id })
      .select("id,token,expires_at,revoked_at,view_count,first_viewed_at,last_viewed_at")
      .single();
    if (error || !link) throw new Error("Could not create homeowner portal link");
    return link;
  });

export const revokeHomeownerPortalLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = context.supabase as any;
    const { data: link, error: linkError } = await db
      .from("homeowner_portal_links")
      .select("id,company_id")
      .eq("id", data.id)
      .maybeSingle();
    if (linkError || !link?.company_id) throw new Error("Could not verify homeowner portal link");
    await requireJobMembership(context, link.company_id);
    const { data: revoked, error } = await db
      .from("homeowner_portal_links")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", data.id)
      .eq("company_id", link.company_id)
      .select("id")
      .maybeSingle();
    if (error || !revoked) throw new Error("Could not revoke homeowner portal link");
    return { ok: true };
  });

/** Viewer IP / user agent where the platform exposes them (view tracking, mirroring 0108). */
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

// The expiring, owner-issued capability is the authorization, never a job or customer ID.
export const getHomeownerPortal = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => homeownerPortalInput.parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;
    const { data: link, error: linkError } = await admin
      .from("homeowner_portal_links")
      .select("id,job_id,company_id,expires_at,revoked_at,view_count,first_viewed_at")
      .eq("token", data.token)
      .maybeSingle();
    if (linkError) throw new Error("Could not load your portal");
    if (!link?.company_id || !homeownerPortalLinkIsActive(link)) return null;
    const scope = { jobId: link.job_id as string, companyId: link.company_id as string };

    const { data: job, error: jobError } = await admin
      .from("roof_jobs")
      .select(
        "id,lead_id,proposal_id,title,status,start_date,inspection_at,permit_status,checklist,photos",
      )
      .eq("id", scope.jobId)
      .eq("company_id", scope.companyId)
      .maybeSingle();
    if (jobError) throw new Error("Could not load your project records");
    if (!job) return null;
    const jobScope = { ...scope, proposalId: (job.proposal_id as string | null) ?? null };

    // Record the view (best-effort, mirroring proposal_share_views:
    // a tracking hiccup never blocks the homeowner's own page).
    try {
      const audit = requestAudit();
      const nowIso = new Date().toISOString();
      await admin.from("homeowner_portal_views").insert({
        link_id: link.id,
        job_id: scope.jobId,
        company_id: scope.companyId,
        ip: audit.ip,
        user_agent: audit.userAgent,
      });
      await admin
        .from("homeowner_portal_links")
        .update({
          view_count: (link.view_count ?? 0) + 1,
          first_viewed_at: link.first_viewed_at ?? nowIso,
          last_viewed_at: nowIso,
        })
        .eq("id", link.id)
        .eq("company_id", scope.companyId);
    } catch {
      // View tracking is observability, not authorization.
    }

    const [customer, proposals, projectLinks, invoices] = await Promise.all([
      job.lead_id
        ? admin
            .from("leads")
            .select("name")
            .eq("id", job.lead_id)
            .eq("company_id", scope.companyId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      jobScope.proposalId
        ? admin
            .from("proposals")
            .select("id,title,category,file_path,amount,language,company_id,is_template")
            .eq("id", jobScope.proposalId)
            .eq("company_id", scope.companyId)
        : Promise.resolve({ data: [], error: null }),
      // Project links carry no reliable company column on legacy rows;
      // the job_id is already token-resolved, and portalJobInvoices
      // additionally requires the invoice's own company_id to match.
      admin.from("invoice_project_links").select("invoice_id").eq("job_id", scope.jobId),
      admin
        .from("crm_invoices")
        .select(
          "id,number,title,total_cents,paid_cents,due_date,token,status,environment,expires_at,company_id,proposal_id,language",
        )
        .eq("company_id", scope.companyId)
        .eq("status", "issued")
        .order("created_at", { ascending: false }),
    ]);
    if ([customer.error, proposals.error, projectLinks.error, invoices.error].some(Boolean))
      throw new Error("Could not load your project records");

    const projectLinkedInvoiceIds = new Set<string>(
      ((projectLinks.data ?? []) as Array<{ invoice_id: string }>).map((row) => row.invoice_id),
    );
    const visibleInvoices = portalJobInvoices(
      (invoices.data ?? []) as Array<{
        id: string;
        company_id: string | null;
        proposal_id: string | null;
        status: string;
        environment: string;
        expires_at: string;
        number: number;
        title: string;
        total_cents: number;
        paid_cents: number;
        due_date: string;
        token: string;
        language: string | null;
      }>,
      projectLinkedInvoiceIds,
      jobScope,
      data.environment,
    );

    // The job's proposal/contract, with the WS1 signed copy where one exists.
    const proposal = portalJobProposal(
      (proposals.data ?? []) as Array<{
        id: string;
        company_id: string | null;
        is_template: boolean;
        title: string;
        category: string;
        file_path: string | null;
        amount: number | null;
        language: string | null;
      }>,
      jobScope,
    );
    let document: {
      title: string;
      category: string;
      amount: number | null;
      url: string | null;
      signedName: string | null;
      signedAt: string | null;
    } | null = null;
    if (proposal) {
      const { data: shares } = await admin
        .from("proposal_shares")
        .select("signed_name,signed_at,signed_file_path,expires_at,revoked_at")
        .eq("proposal_id", proposal.id)
        .eq("company_id", scope.companyId)
        .not("signed_at", "is", null)
        .order("signed_at", { ascending: false });
      const share = (
        (shares ?? []) as Array<{
          signed_name: string | null;
          signed_at: string | null;
          signed_file_path: string | null;
        }>
      )[0];
      let url: string | null = null;
      const signedPath = share?.signed_file_path ?? null;
      if (signedPath) {
        const { data: signedCopy } = await supabaseAdmin.storage
          .from("roofing-proposals")
          .createSignedUrl(signedPath, 60);
        url = signedCopy?.signedUrl ?? null;
      }
      if (!url && proposal.file_path) {
        const { data: original } = await supabaseAdmin.storage
          .from("roofing-proposals")
          .createSignedUrl(proposal.file_path, 60);
        url = original?.signedUrl ?? null;
      }
      document = {
        title: proposal.title,
        category: proposal.category,
        amount: proposal.amount,
        url,
        signedName: share?.signed_name ?? null,
        signedAt: share?.signed_at ?? null,
      };
    }

    // Photos: signed URLs for this job's auto-filed photos only —
    // portalJobPhotos drops any entry stored under another job's folder.
    const photos = await Promise.all(
      portalJobPhotos(job.photos, job.id as string).map(async (photo) => {
        const { data: signed } = await supabaseAdmin.storage
          .from("roof-job-photos")
          .createSignedUrl(photo.path, 3600);
        return signed?.signedUrl
          ? { url: signed.signedUrl, stage: photo.stage, captured_at: photo.captured_at }
          : null;
      }),
    );

    // Language follows the job's documents (PR #400 pattern): the
    // proposal's language first, then the newest visible invoice's,
    // else English. No UI-language framework (that is workstream 5).
    const language = parseDocumentLanguage(
      proposal?.language ?? visibleInvoices[0]?.language ?? "en",
    );

    // The portal wears the ISSUING company's brand (name + uploaded
    // logo + brand colour) and carries that company's own phone for
    // its call button and footer — both resolved from the token's own
    // company scope, never the platform's.
    const { loadCompanyBranding } = await import("./company-branding.server");
    const { loadCompanyIdentity } = await import("./company-identity");
    const branding = await loadCompanyBranding(supabaseAdmin, scope.companyId);
    const identity = await loadCompanyIdentity(supabaseAdmin as never, scope.companyId).catch(
      () => ({ name: "", phone: null as string | null }),
    );
    const company = {
      name: branding?.name || identity.name,
      logoUrl: branding?.logoUrl ?? null,
      primaryColor: branding?.primaryColor ?? null,
      phone: identity.phone,
    };

    return {
      name: (customer.data as { name: string } | null)?.name ?? "",
      company,
      language,
      job: {
        title: job.title as string,
        status: job.status as string,
        start_date: job.start_date as string | null,
        inspection_at: job.inspection_at as string | null,
        permit_status: job.permit_status as string,
        checklist: job.checklist,
      },
      photos: photos.filter(Boolean),
      document,
      invoices: visibleInvoices.map((i) => ({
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

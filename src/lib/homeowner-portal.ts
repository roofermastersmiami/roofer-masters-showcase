import { z } from "zod";
import { shareIsActive } from "./proposal-schema";
import { parseJobPhotos, sortJobPhotos, type JobPhoto } from "./job-photos";
import { portalInvoiceVisible } from "./client-portal-schema";
import type { DocumentStringKey } from "./document-language";

/**
 * Homeowner portal (migration 0109) — pure rules.
 *
 * One tokenized link per job. The token is the ONLY scope source:
 * the server resolves it to exactly one job of one company and every
 * read behind the portal is filtered by that job_id + company_id.
 * These helpers encode the scoping rules so they can be tested
 * without a database — including the cross-job and cross-company
 * isolation cases, which are the whole point of the feature.
 */

export const homeownerPortalInput = z.object({
  token: z.string().uuid(),
  environment: z.enum(["sandbox", "live"]).nullable(),
});

/** Same active-link rule as proposal shares and the client portal. */
export const homeownerPortalLinkIsActive = shareIsActive;

export type PortalJobScope = { jobId: string; companyId: string; proposalId: string | null };

/**
 * An invoice belongs to this portal only when it is explicitly tied
 * to the token-resolved job — through invoice_project_links (the
 * CRM's explicit invoice-to-job attribution) or by being issued
 * against the job's own proposal — AND it belongs to the job's
 * company. An invoice for the same customer (same lead) but a
 * different job is NOT this job's invoice and never surfaces here.
 */
export function invoiceBelongsToPortalJob(
  invoice: { id: string; company_id: string | null; proposal_id: string | null },
  projectLinkedInvoiceIds: ReadonlySet<string>,
  scope: PortalJobScope,
): boolean {
  if (invoice.company_id !== scope.companyId) return false;
  if (projectLinkedInvoiceIds.has(invoice.id)) return true;
  return scope.proposalId !== null && invoice.proposal_id === scope.proposalId;
}

/** Issued, unexpired, environment-matching invoices for this job only. */
export function portalJobInvoices<
  T extends {
    id: string;
    company_id: string | null;
    proposal_id: string | null;
    status: string;
    environment: string;
    expires_at: string;
  },
>(
  invoices: readonly T[],
  projectLinkedInvoiceIds: ReadonlySet<string>,
  scope: PortalJobScope,
  environment: string | null,
  now = Date.now(),
): T[] {
  return invoices.filter(
    (invoice) =>
      invoiceBelongsToPortalJob(invoice, projectLinkedInvoiceIds, scope) &&
      portalInvoiceVisible(invoice, environment, now),
  );
}

/**
 * The job's own document: only the proposal the job itself points at
 * (roof_jobs.proposal_id), in the job's own company. A proposal for
 * the same lead but attached to another job — or another company's
 * proposal that somehow carries the same id — is excluded.
 */
export function portalJobProposal<
  T extends { id: string; company_id: string | null; is_template: boolean },
>(proposals: readonly T[], scope: PortalJobScope): T | null {
  if (!scope.proposalId) return null;
  return (
    proposals.find(
      (p) => p.id === scope.proposalId && p.company_id === scope.companyId && !p.is_template,
    ) ?? null
  );
}

/** Portal photos: the job's auto-filed photos, newest first. Foreign-job paths are dropped by parseJobPhotos. */
export function portalJobPhotos(value: unknown, jobId: string): JobPhoto[] {
  return sortJobPhotos(parseJobPhotos(value, jobId)).reverse();
}

export type CustomerStageKey =
  | "scheduled"
  | "permit"
  | "underway"
  | "final_steps"
  | "completed"
  | "on_hold";

export const CUSTOMER_STAGE_TEXT: Record<CustomerStageKey, DocumentStringKey> = {
  scheduled: "portalStageScheduled",
  permit: "portalStagePermit",
  underway: "portalStageUnderway",
  final_steps: "portalStageFinalSteps",
  completed: "portalStageCompleted",
  on_hold: "portalStageOnHold",
};

/** Ordered customer-facing stages (on_hold is a state, not a step). */
export const CUSTOMER_STAGE_ORDER: CustomerStageKey[] = [
  "scheduled",
  "permit",
  "underway",
  "final_steps",
  "completed",
];

const checklistEntrySchema = z.object({ title: z.string(), done: z.boolean() });

/**
 * Map the CRM's internal job record to ONE plain-language stage.
 * Internal pipeline names never leak: the homeowner sees where their
 * roof is in words a neighbour would use. The checklist titles are
 * the CRM's own milestone names (CHECKLIST in crm-schema.ts).
 */
export function customerStageForJob(job: {
  status: string;
  permit_status: string;
  checklist: unknown;
}): CustomerStageKey {
  if (job.status === "on_hold") return "on_hold";
  if (job.status === "completed") return "completed";
  const entries = Array.isArray(job.checklist)
    ? job.checklist.flatMap((item) => {
        const parsed = checklistEntrySchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const done = new Set(entries.filter((e) => e.done).map((e) => e.title));
  if (done.has("Roof installation")) return "final_steps";
  if (job.status === "in_progress") return "underway";
  if (job.permit_status === "submitted") return "permit";
  return "scheduled";
}

/** Index into CUSTOMER_STAGE_ORDER for the progress display; on_hold keeps the underlying step. */
export function customerStageIndex(job: {
  status: string;
  permit_status: string;
  checklist: unknown;
}): number {
  const stage = customerStageForJob(job);
  if (stage === "on_hold") {
    return customerStageIndex({ ...job, status: "in_progress" });
  }
  return CUSTOMER_STAGE_ORDER.indexOf(stage);
}

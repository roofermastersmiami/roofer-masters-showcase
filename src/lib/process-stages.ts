import { stageOf } from "./crm-foundation";
import { money } from "./crm-schema";
import { formatAddressesInText, formatMeasurementAddress } from "./roof-address-display";

/**
 * The nine stages of the Roofer Masters process, top to bottom, as shown on
 * the dashboard home. The automation status of each stage is an honest label
 * for what the code does today — the evidence for each label lives in
 * PROCESS_STAGE_DEFS below and must be updated when a flow changes:
 *
 * - Lead arrives — Automated. Website callback, chat and instant-estimator
 *   submissions are written straight onto the pipeline by the server
 *   functions in `src/lib/leads.functions.ts`; the instant estimator also
 *   captures a preliminary range and an on-hold job atomically.
 * - Roof measurement — Automated. Once a report order exists, the
 *   auto-finish engine (`use-auto-finish` / `src/lib/auto-finish.ts`)
 *   measures from the address, saves the drawing and builds the PDF with no
 *   staff action, and the report-refresh planner re-measures stale reports.
 * - Estimate — Partly automated. The instant estimator prices a preliminary
 *   range at capture, and the estimate calculator derives squares, waste and
 *   material allowances from the measured drawing — but a person reviews the
 *   numbers and saves the estimate.
 * - Proposal — Partly automated. One click turns an estimate into a proposal
 *   with a generated PDF, share links record the online signature — but
 *   sharing opens an email draft or WhatsApp message; there is no verified
 *   automatic send.
 * - Job — Partly automated. The new-job form only offers signed proposals
 *   and pre-fills budget, property, drawing and checklist from the signed
 *   proposal — but a person creates and schedules the job.
 * - Permitting — Partly automated. The permit workspace prepares the
 *   application, jurisdiction checklists, documents and NOC tracking, and
 *   creates tasks for missing items — but staff submit through the official
 *   portal by hand; there is no portal integration.
 * - Production — Manual for now. Job status, checklist and photos are
 *   updated by hand; board moves only create reminder tasks.
 * - Invoice & payment — Partly automated. An invoice can be created
 *   pre-filled from a proposal and online payments settle and record
 *   themselves — but creating and issuing the invoice is a manual step.
 * - Follow-up — Partly automated. Pipeline and job board moves create dated
 *   follow-up tasks automatically and overdue alerts surface them — but the
 *   customer follow-up and the review request are done by a person.
 */

export type AutomationStatus = "automated" | "partly" | "manual";

export const AUTOMATION_LABELS: Record<AutomationStatus, string> = {
  automated: "Automated",
  partly: "Partly automated",
  manual: "Manual for now",
};

export type ProcessStageId =
  | "lead"
  | "measurement"
  | "estimate"
  | "proposal"
  | "job"
  | "permitting"
  | "production"
  | "invoice"
  | "followup";

export type ProcessStageDef = {
  id: ProcessStageId;
  name: string;
  /** Plain-language "what happens here", written for a roofer. */
  whatHappens: string;
  automation: AutomationStatus;
  /** CRM section id the stage card navigates to. */
  section: string;
  sectionLabel: string;
};

export const PROCESS_STAGE_DEFS: ProcessStageDef[] = [
  {
    id: "lead",
    name: "Lead arrives",
    whatHappens:
      "A new customer comes in from the website, Yelp, a referral, or you add them by hand. They land on the leads board right away — nobody has to type them in.",
    automation: "automated",
    section: "pipeline",
    sectionLabel: "Leads board",
  },
  {
    id: "measurement",
    name: "Roof measurement",
    whatHappens:
      "You put in the address and confirm the pin. The system measures the roof from aerial LiDAR, draws the sketch, and builds the report and PDF on its own.",
    automation: "automated",
    section: "measurements",
    sectionLabel: "Measurements",
  },
  {
    id: "estimate",
    name: "Estimate",
    whatHappens:
      "The measurement feeds your pricing: squares, waste, and materials are figured from the drawing and priced into an estimate for you to review.",
    automation: "partly",
    section: "estimates",
    sectionLabel: "Estimates",
  },
  {
    id: "proposal",
    name: "Proposal",
    whatHappens:
      "The estimate becomes a proposal in the customer's roof system — metal, shingle, tile, TPO, or flat. You send it, and you can see when the customer signs it online.",
    automation: "partly",
    section: "proposals",
    sectionLabel: "Proposals",
  },
  {
    id: "job",
    name: "Job",
    whatHappens:
      "Once the proposal is signed, it becomes a job with the price, property, and checklist already filled in from the proposal, ready to schedule.",
    automation: "partly",
    section: "jobs",
    sectionLabel: "Jobs board",
  },
  {
    id: "permitting",
    name: "Permitting",
    whatHappens:
      "The permit package is prepared and tracked here — application, jurisdiction checklists, documents, and inspections. Submitting to the city portal is still done by a person.",
    automation: "partly",
    section: "permitting",
    sectionLabel: "Permitting",
  },
  {
    id: "production",
    name: "Production",
    whatHappens:
      "The crew's work lives here: job status, checklist, and photos, updated by hand as the roof goes on.",
    automation: "manual",
    section: "jobs",
    sectionLabel: "Jobs board",
  },
  {
    id: "invoice",
    name: "Invoice & payment",
    whatHappens:
      "Invoices are built from the job and proposal numbers. Customers can pay online, and those payments record themselves against the invoice.",
    automation: "partly",
    section: "invoices",
    sectionLabel: "Invoices",
  },
  {
    id: "followup",
    name: "Follow-up",
    whatHappens:
      "Follow-up tasks are created for you as work moves along — estimate follow-ups, final walkthroughs, and review requests — so no customer falls through the cracks. Sending them is still up to you.",
    automation: "partly",
    section: "followups",
    sectionLabel: "Follow-ups",
  },
];

/** Minimal structural shapes — the dashboard queries already return these. */
export type ProcessLead = {
  id: string;
  name: string;
  address: string | null;
  created_at: string;
  status: string;
  pipeline_stage?: string | null;
};
export type ProcessOrder = { id: string; address: string; status: string; created_at: string };
export type ProcessEstimate = {
  id: string;
  title: string;
  total_cents: number;
  created_at: string;
};
export type ProcessProposal = {
  id: string;
  title: string;
  amount: number | null;
  is_template: boolean;
  updated_at: string;
};
export type ProcessShare = { proposal_id: string; signed_at: string | null };
export type ProcessJob = {
  id: string;
  title: string;
  status: string;
  created_at: string;
  inspection_at: string | null;
  start_date: string | null;
};
export type ProcessPermit = {
  id: string;
  permit_type: string;
  jurisdiction_name: string;
  application_status: string;
  updated_at: string;
};
export type ProcessInvoice = {
  id: string;
  number: number;
  customer_name: string;
  status: string;
  total_cents: number;
  paid_cents: number;
  created_at: string;
};
export type ProcessTask = {
  id: string;
  title: string;
  due_at: string;
  completed_at: string | null;
};

export type ProcessData = {
  leads: ProcessLead[];
  orders: ProcessOrder[];
  estimates: ProcessEstimate[];
  proposals: ProcessProposal[];
  shares: ProcessShare[];
  jobs: ProcessJob[];
  permits: ProcessPermit[];
  invoices: ProcessInvoice[];
  tasks: ProcessTask[];
};

export type ProcessRecentItem = { label: string; detail: string };
export type ProcessStageView = ProcessStageDef & {
  /** Items sitting in this stage right now. */
  count: number;
  /** Short phrase that says what the count means, e.g. "waiting for a first call". */
  countLabel: string;
  recent: ProcessRecentItem[];
};

const RECENT_LIMIT = 3;

function byNewest<T>(rows: T[], at: (row: T) => string): T[] {
  return [...rows].sort((a, b) => Date.parse(at(b)) - Date.parse(at(a)));
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  requested: "Measuring automatically",
  received: "Report ready",
  reviewed: "Reviewed",
  cancelled: "Cancelled",
};

const PERMIT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  ready_to_submit: "Ready to submit",
  submitted: "Submitted",
  issued: "Issued",
  rejected: "Rejected",
  expired: "Expired",
  cancelled: "Cancelled",
};

/** Permit applications that still need work before the permit is in hand. */
const ACTIVE_PERMIT_STATUSES = ["draft", "ready_to_submit", "submitted"];

export function buildProcessStages(data: ProcessData): ProcessStageView[] {
  const signedProposalIds = new Set(
    data.shares.filter((s) => s.signed_at).map((s) => s.proposal_id),
  );
  const views: Record<
    ProcessStageId,
    { count: number; countLabel: string; recent: ProcessRecentItem[] }
  > = {
    lead: (() => {
      const waiting = data.leads.filter((lead) => {
        const stage = stageOf(
          lead.pipeline_stage
            ? { status: lead.status, pipeline_stage: lead.pipeline_stage }
            : { status: lead.status },
        );
        return stage === "new" || stage === "contacted";
      });
      return {
        count: waiting.length,
        countLabel: waiting.length === 1 ? "new lead waiting" : "new leads waiting",
        recent: byNewest(data.leads, (l) => l.created_at)
          .slice(0, RECENT_LIMIT)
          // Address-first leads are named with the stored address itself,
          // and the address field keeps the geocoder's long form — both
          // render through the shared short-form formatter (PRs #374/#375
          // did the same for the report cards and the activity feed).
          .map((l) => ({
            label: formatAddressesInText(l.name),
            detail: l.address ? formatMeasurementAddress(l.address) : "No address yet",
          })),
      };
    })(),
    measurement: (() => {
      const measuring = data.orders.filter((o) => o.status === "requested");
      return {
        count: measuring.length,
        countLabel: measuring.length === 1 ? "roof being measured" : "roofs being measured",
        recent: byNewest(data.orders, (o) => o.created_at)
          .slice(0, RECENT_LIMIT)
          .map((o) => ({
            // Order addresses are stored in the geocoder's long form;
            // show the same short form as every other surface.
            label: formatMeasurementAddress(o.address),
            detail: ORDER_STATUS_LABELS[o.status] ?? o.status,
          })),
      };
    })(),
    estimate: {
      count: data.estimates.length,
      countLabel: data.estimates.length === 1 ? "saved estimate" : "saved estimates",
      recent: byNewest(data.estimates, (e) => e.created_at)
        .slice(0, RECENT_LIMIT)
        .map((e) => ({ label: e.title, detail: money(e.total_cents) })),
    },
    proposal: (() => {
      const live = data.proposals.filter((p) => !p.is_template);
      const unsigned = live.filter((p) => !signedProposalIds.has(p.id));
      return {
        count: unsigned.length,
        countLabel:
          unsigned.length === 1 ? "proposal awaiting signature" : "proposals awaiting signature",
        recent: byNewest(live, (p) => p.updated_at)
          .slice(0, RECENT_LIMIT)
          .map((p) => ({
            label: p.title,
            detail: signedProposalIds.has(p.id)
              ? "Signed"
              : p.amount != null
                ? `${money(Math.round(p.amount * 100))} · Not signed yet`
                : "Not signed yet",
          })),
      };
    })(),
    job: (() => {
      const scheduled = data.jobs.filter((j) => j.status === "scheduled");
      return {
        count: scheduled.length,
        countLabel: scheduled.length === 1 ? "job scheduled" : "jobs scheduled",
        recent: byNewest(scheduled, (j) => j.created_at)
          .slice(0, RECENT_LIMIT)
          .map((j) => ({
            label: j.title,
            detail: j.inspection_at
              ? `Inspection ${shortDate(j.inspection_at)}`
              : j.start_date
                ? `Starts ${shortDate(j.start_date)}`
                : "Scheduled",
          })),
      };
    })(),
    permitting: (() => {
      const active = data.permits.filter((p) =>
        ACTIVE_PERMIT_STATUSES.includes(p.application_status),
      );
      return {
        count: active.length,
        countLabel: active.length === 1 ? "permit in progress" : "permits in progress",
        recent: byNewest(data.permits, (p) => p.updated_at)
          .slice(0, RECENT_LIMIT)
          .map((p) => ({
            label: `${p.jurisdiction_name} — ${p.permit_type}`,
            detail: PERMIT_STATUS_LABELS[p.application_status] ?? p.application_status,
          })),
      };
    })(),
    production: (() => {
      const working = data.jobs.filter((j) => j.status === "in_progress" || j.status === "on_hold");
      return {
        count: working.filter((j) => j.status === "in_progress").length,
        countLabel: "jobs on the roof now",
        recent: byNewest(working, (j) => j.created_at)
          .slice(0, RECENT_LIMIT)
          .map((j) => ({
            label: j.title,
            detail: j.status === "on_hold" ? "On hold" : "In progress",
          })),
      };
    })(),
    invoice: (() => {
      const owed = data.invoices.filter(
        (i) => i.status === "issued" && i.paid_cents < i.total_cents,
      );
      return {
        count: owed.length,
        countLabel:
          owed.length === 1 ? "invoice waiting to be paid" : "invoices waiting to be paid",
        recent: byNewest(owed, (i) => i.created_at)
          .slice(0, RECENT_LIMIT)
          .map((i) => ({
            label: `#${i.number} · ${i.customer_name}`,
            detail: `${money(i.total_cents - i.paid_cents)} outstanding`,
          })),
      };
    })(),
    followup: (() => {
      const open = data.tasks.filter((t) => !t.completed_at);
      const next = [...open].sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
      return {
        count: open.length,
        countLabel: open.length === 1 ? "open follow-up" : "open follow-ups",
        recent: next.slice(0, RECENT_LIMIT).map((t) => ({
          label: t.title,
          detail:
            Date.parse(t.due_at) < Date.now()
              ? `Overdue · ${shortDate(t.due_at)}`
              : `Due ${shortDate(t.due_at)}`,
        })),
      };
    })(),
  };
  return PROCESS_STAGE_DEFS.map((def) => ({ ...def, ...views[def.id] }));
}

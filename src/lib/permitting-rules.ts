/**
 * Pure permitting rules shared by the CRM UI and tests.
 *
 * Jurisdiction thresholds are configuration, not legal advice. The caller must load
 * the threshold from a verified jurisdiction record; $5,000 is only the requested
 * initial default and must not be treated as universally applicable.
 */
export const DEFAULT_NOC_THRESHOLD_CENTS = 500_000;

/** Existing job creation stores 0 cents when no accepted proposal supplied a budget. */
export function getRecordedBudgetForNocScreening(
  budgetCents: number | null | undefined,
): number | null {
  return budgetCents == null || budgetCents === 0 ? null : budgetCents;
}

export type NoticeOfCommencementResult =
  | { required: true; reason: "value_exceeds_threshold"; thresholdCents: number }
  | { required: false; reason: "value_at_or_below_threshold"; thresholdCents: number }
  | { required: false; reason: "value_unknown"; thresholdCents: number };

export function requiresNoticeOfCommencement(
  contractValueCents: number | null | undefined,
  thresholdCents = DEFAULT_NOC_THRESHOLD_CENTS,
): NoticeOfCommencementResult {
  if (!Number.isSafeInteger(thresholdCents) || thresholdCents < 0) {
    throw new RangeError("NOC threshold must be a non-negative safe integer in cents");
  }
  if (contractValueCents == null) {
    return { required: false, reason: "value_unknown", thresholdCents };
  }
  if (!Number.isSafeInteger(contractValueCents) || contractValueCents < 0) {
    throw new RangeError("Contract value must be a non-negative safe integer in cents");
  }

  return contractValueCents > thresholdCents
    ? { required: true, reason: "value_exceeds_threshold", thresholdCents }
    : { required: false, reason: "value_at_or_below_threshold", thresholdCents };
}

export type PermitApplicationStatus =
  | "draft"
  | "ready_to_submit"
  | "submitted"
  | "under_review"
  | "corrections_needed"
  | "issued"
  | "dry_in_inspection"
  | "in_progress_inspection"
  | "final_inspection"
  | "closed"
  | "rejected"
  | "expired"
  | "cancelled";
export type PermitInspectionStatus = "requested" | "scheduled" | "passed" | "failed" | "cancelled";

/**
 * The ten-stage permit pipeline from the owner's spec, in order. The stored
 * values for Packet Ready and Approved remain `ready_to_submit` and `issued`
 * (the values the database constraints and issuance evidence checks were
 * built on); the labels below are what the UI shows.
 */
export const PERMIT_PIPELINE_STATUSES: readonly PermitApplicationStatus[] = [
  "draft",
  "ready_to_submit",
  "submitted",
  "under_review",
  "corrections_needed",
  "issued",
  "dry_in_inspection",
  "in_progress_inspection",
  "final_inspection",
  "closed",
] as const;

export const PERMIT_STATUS_LABELS: Record<PermitApplicationStatus, string> = {
  draft: "Draft",
  ready_to_submit: "Packet Ready",
  submitted: "Submitted",
  under_review: "Under Review",
  corrections_needed: "Corrections Needed",
  issued: "Approved",
  dry_in_inspection: "Dry-In Inspection",
  in_progress_inspection: "In-Progress Inspection",
  final_inspection: "Final Inspection",
  closed: "Closed",
  rejected: "Rejected",
  expired: "Expired",
  cancelled: "Cancelled",
};

/** The coarse permit flag stored on a roof job (the Jobs / Permitting views). */
export type JobPermitStatus = "not_started" | "submitted" | "approved" | "not_required";

/** Display labels for the job-level permit flag — one vocabulary for
 * every surface that prints it (Jobs, crew's My assigned jobs). */
export const JOB_PERMIT_STATUS_LABELS: Record<JobPermitStatus, string> = {
  not_started: "Not started",
  submitted: "Submitted",
  approved: "Approved",
  not_required: "Not required",
};

/**
 * Map one application status onto the job-level permit flag vocabulary.
 * The application record is the system of record; the job flag is only a
 * summary of it. `not_required` is never derived — it stays a manual
 * designation for jobs that have no application at all.
 */
export function jobPermitStatusForApplication(status: PermitApplicationStatus): JobPermitStatus {
  if ((ISSUED_FAMILY_STATUSES as readonly string[]).includes(status)) return "approved";
  if (status === "submitted" || status === "under_review" || status === "corrections_needed")
    return "submitted";
  return "not_started";
}

/**
 * The job-level flag for a job's whole set of applications: the strongest
 * live state wins, so closing one application never hides another that is
 * still submitted or approved. A job with no applications reads not_started.
 */
export function jobPermitStatusForApplications(
  statuses: readonly PermitApplicationStatus[],
): JobPermitStatus {
  let result: JobPermitStatus = "not_started";
  for (const status of statuses) {
    const mapped = jobPermitStatusForApplication(status);
    if (mapped === "approved") return "approved";
    if (mapped === "submitted") result = "submitted";
  }
  return result;
}

/** Statuses that only make sense after the permit has been issued. */
export const ISSUED_FAMILY_STATUSES: readonly PermitApplicationStatus[] = [
  "issued",
  "dry_in_inspection",
  "in_progress_inspection",
  "final_inspection",
  "closed",
] as const;

/** Statuses that only make sense after the application has been submitted. */
export const SUBMITTED_FAMILY_STATUSES: readonly PermitApplicationStatus[] = [
  "submitted",
  "under_review",
  "corrections_needed",
  "issued",
  "dry_in_inspection",
  "in_progress_inspection",
  "final_inspection",
  "closed",
  "expired",
] as const;

const permitTransitions: Record<PermitApplicationStatus, readonly PermitApplicationStatus[]> = {
  draft: ["ready_to_submit", "cancelled"],
  ready_to_submit: ["submitted", "draft", "cancelled"],
  submitted: ["under_review", "issued", "rejected", "cancelled"],
  under_review: ["corrections_needed", "issued", "rejected", "cancelled"],
  corrections_needed: ["submitted", "cancelled"],
  issued: ["dry_in_inspection", "closed", "expired"],
  dry_in_inspection: ["in_progress_inspection", "closed"],
  in_progress_inspection: ["final_inspection", "closed"],
  final_inspection: ["closed"],
  closed: [],
  rejected: [],
  expired: [],
  cancelled: [],
};

const inspectionTransitions: Record<PermitInspectionStatus, readonly PermitInspectionStatus[]> = {
  requested: ["scheduled", "cancelled"],
  scheduled: ["passed", "failed", "cancelled"],
  passed: [],
  failed: [],
  cancelled: [],
};

export function canTransitionPermitApplication(
  current: PermitApplicationStatus,
  next: PermitApplicationStatus,
): boolean {
  return current === next || permitTransitions[current].includes(next);
}

export function canTransitionPermitInspection(
  current: PermitInspectionStatus,
  next: PermitInspectionStatus,
): boolean {
  return current === next || inspectionTransitions[current].includes(next);
}

/** New permit applications must begin as clean drafts, without lifecycle evidence. */
export function canCreatePermitApplication(
  status: PermitApplicationStatus,
  details: {
    permit_number?: string | null;
    submitted_at?: string | null;
    issued_at?: string | null;
  } = {},
): boolean {
  return (
    status === "draft" &&
    !details.permit_number?.trim() &&
    !details.submitted_at &&
    !details.issued_at
  );
}

/** New inspections must begin as requested, without a confirmed appointment or outcome. */
export function canCreatePermitInspection(
  status: PermitInspectionStatus,
  details: { scheduled_at?: string | null; completed_at?: string | null } = {},
): boolean {
  return status === "requested" && !details.scheduled_at && !details.completed_at;
}

/**
 * Permit radar (CRM improvement #10).
 *
 * Fredy's wording: "Every open permit in one view, sorted by what
 * expires or needs an inspection next — so nothing ever lapses because
 * a date slipped by in a list."
 *
 * The radar is a pure computation over rows the CRM already holds —
 * permit applications, their inspections, and the jobs they belong to,
 * exactly as `getPermitWorkspace` returns them. There is no external
 * data, no jurisdiction feed, and no invented status: every flag below
 * derives from stored fields (`expires_at`, `scheduled_at`,
 * `scheduling_status`, `submitted_at`, `updated_at`), and the rules
 * live only in this file so the view and the tests share one source of
 * truth.
 *
 * Tenant isolation: the workspace query is already scoped to the
 * caller's company server-side (the company is derived from the
 * authenticated user's membership, never from input). As a second
 * guard, callers may pass `companyId` and every row is filtered to it,
 * so a stray row from another company can never reach the list.
 */
import { daysUntilExpiry, describePermit } from "./permit-notifications";
import { PERMIT_STATUS_LABELS, type PermitApplicationStatus } from "./permitting-rules";

/** An open permit with no recorded change for this many days is stuck. */
export const PERMIT_RADAR_STUCK_DAYS = 14;

/** An issued permit expiring within this many days is flagged. */
export const PERMIT_RADAR_EXPIRY_WARNING_DAYS = 14;

/** A scheduled inspection this many days out (or sooner) is flagged. */
export const PERMIT_RADAR_INSPECTION_UPCOMING_DAYS = 7;

const DAY_MS = 86_400_000;

/** Statuses where the permit's story is over — nothing can lapse. */
const TERMINAL_STATUSES: readonly string[] = ["closed", "rejected", "expired", "cancelled"];

/** Statuses where an expiration date is real (the permit was issued). */
const ISSUED_FAMILY_OPEN_STATUSES: readonly string[] = [
  "issued",
  "dry_in_inspection",
  "in_progress_inspection",
  "final_inspection",
];

/** Inspection results that close an inspection out. */
const INSPECTION_DONE_STATUSES: readonly string[] = ["passed", "failed", "cancelled"];

/** Application stages where the ball is in the city or county's court. */
const WAITING_ON_JURISDICTION_STATUSES: readonly string[] = ["submitted", "under_review"];

export type PermitRadarApplication = {
  id: string;
  company_id: string;
  application_status: string;
  permit_type: string;
  permit_number: string | null;
  jurisdiction_name: string;
  roof_job_id: string;
  submitted_at: string | null;
  expires_at: string | null;
  updated_at: string;
  created_at: string;
};

export type PermitRadarInspection = {
  id: string;
  company_id: string;
  application_id: string;
  inspection_type: string;
  scheduling_status: string;
  scheduled_at: string | null;
  completed_at: string | null;
};

export type PermitRadarJob = {
  id: string;
  company_id: string;
  title: string;
};

export type PermitRadarFlagKind =
  | "inspection_overdue"
  | "permit_expired"
  | "permit_expiring"
  | "inspection_needs_date"
  | "no_movement"
  | "inspection_upcoming";

export type PermitRadarSeverity = "urgent" | "warning" | "heads_up";

export type PermitRadarItem = {
  kind: PermitRadarFlagKind;
  severity: PermitRadarSeverity;
  applicationId: string;
  /** Set when the flag is about one inspection rather than the permit itself. */
  inspectionId: string | null;
  /** "Roof replacement permit 2026-123 (City of Hialeah)" — the shared permit vocabulary. */
  permitLabel: string;
  /** The job this permit belongs to, when the job row is in the input. */
  jobTitle: string | null;
  jurisdictionName: string;
  /** The application's pipeline stage, in display words. */
  statusLabel: string;
  /** Why the permit is flagged, in plain words, with the dates and day counts. */
  reason: string;
  /** The date the flag turns on (inspection date or expiration date), for sorting. */
  dueAt: string | null;
  /** Signed day count behind the flag (days overdue, days left, days sitting…). */
  days: number;
};

export type PermitRadarJurisdictionWait = {
  jurisdictionName: string;
  /** Open applications currently with this jurisdiction for review. */
  waitingCount: number;
  /** Days since the oldest of them was submitted. */
  longestWaitDays: number;
};

export type PermitRadarResult = {
  items: PermitRadarItem[];
  jurisdictionWaits: PermitRadarJurisdictionWait[];
  /** Open (non-terminal) applications in the input — the radar's whole universe. */
  openPermitCount: number;
};

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Whole calendar days from `fromKey` to `toKey` (both YYYY-MM-DD), or null. */
function calendarDaysBetween(fromKey: string, toKey: string): number | null {
  const from = Date.parse(`${fromKey}T00:00:00.000Z`);
  const to = Date.parse(`${toKey}T00:00:00.000Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.round((to - from) / DAY_MS);
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(date);
}

function dayWord(count: number): string {
  return count === 1 ? "day" : "days";
}

/** "today" / "tomorrow" / "in N days" for a signed day offset. */
function whenPhrase(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

function statusLabel(status: string): string {
  return status in PERMIT_STATUS_LABELS
    ? PERMIT_STATUS_LABELS[status as PermitApplicationStatus]
    : status;
}

const SEVERITY_RANK: Record<PermitRadarSeverity, number> = {
  urgent: 0,
  warning: 1,
  heads_up: 2,
};

function compareItems(a: PermitRadarItem, b: PermitRadarItem): number {
  const severity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (severity !== 0) return severity;
  // Dated flags first, soonest (or most overdue) first.
  if (a.dueAt && b.dueAt) {
    const byDate = a.dueAt.localeCompare(b.dueAt);
    if (byDate !== 0) return byDate;
  } else if (a.dueAt) {
    return -1;
  } else if (b.dueAt) {
    return 1;
  }
  // Undated flags (no movement): the longest-sitting permit first.
  return b.days - a.days;
}

/**
 * Build the radar from workspace rows. `now` is injected so the rules
 * are deterministic in tests; the view passes the current time.
 */
export function buildPermitRadar(
  input: {
    applications: readonly PermitRadarApplication[];
    inspections: readonly PermitRadarInspection[];
    jobs: readonly PermitRadarJob[];
  },
  options: { now: Date; companyId?: string },
): PermitRadarResult {
  const { now, companyId } = options;
  const inScope = <T extends { company_id: string }>(row: T) =>
    companyId === undefined || row.company_id === companyId;
  const applications = input.applications.filter(inScope);
  const inspections = input.inspections.filter(inScope);
  const jobTitleById = new Map(
    input.jobs.filter(inScope).map((job) => [job.id, job.title] as const),
  );

  const today = dayKey(now);
  const open = applications.filter((item) => !TERMINAL_STATUSES.includes(item.application_status));
  const openIds = new Set(open.map((item) => item.id));
  const inspectionsByApplication = new Map<string, PermitRadarInspection[]>();
  for (const inspection of inspections) {
    if (!openIds.has(inspection.application_id)) continue;
    const list = inspectionsByApplication.get(inspection.application_id) ?? [];
    list.push(inspection);
    inspectionsByApplication.set(inspection.application_id, list);
  }

  const items: PermitRadarItem[] = [];
  for (const application of open) {
    const label = describePermit(application);
    const base = {
      applicationId: application.id,
      permitLabel: label,
      jobTitle: jobTitleById.get(application.roof_job_id) ?? null,
      jurisdictionName: application.jurisdiction_name,
      statusLabel: statusLabel(application.application_status),
    };
    const itemsBefore = items.length;

    // Expiration — only once a permit is issued does its date mean anything.
    if (ISSUED_FAMILY_OPEN_STATUSES.includes(application.application_status)) {
      const daysLeft = application.expires_at
        ? daysUntilExpiry(application.expires_at, today)
        : null;
      if (daysLeft !== null && daysLeft < 0) {
        items.push({
          ...base,
          kind: "permit_expired",
          severity: "urgent",
          inspectionId: null,
          reason: `${label} passed its expiration date (${formatDate(application.expires_at!)}) ${-daysLeft} ${dayWord(-daysLeft)} ago and is still open — renew it or close it out before the work is left unpermitted.`,
          dueAt: application.expires_at,
          days: daysLeft,
        });
      } else if (daysLeft !== null && daysLeft <= PERMIT_RADAR_EXPIRY_WARNING_DAYS) {
        items.push({
          ...base,
          kind: "permit_expiring",
          severity: "warning",
          inspectionId: null,
          reason: `${label} expires ${whenPhrase(daysLeft)} (${formatDate(application.expires_at!)}) — ${daysLeft} ${dayWord(daysLeft)} left to finish, renew, or close it out.`,
          dueAt: application.expires_at,
          days: daysLeft,
        });
      }
    }

    // Inspections — a date that passed with no result, a date coming
    // up, or a request that was never given a date at all.
    for (const inspection of inspectionsByApplication.get(application.id) ?? []) {
      const type = (inspection.inspection_type ?? "").trim() || "Inspection";
      if (INSPECTION_DONE_STATUSES.includes(inspection.scheduling_status)) continue;
      if (inspection.completed_at) continue;
      if (!inspection.scheduled_at) {
        items.push({
          ...base,
          kind: "inspection_needs_date",
          severity: "warning",
          inspectionId: inspection.id,
          reason: `The ${type} inspection for ${label} was requested but has no date yet — it cannot happen until it is scheduled.`,
          dueAt: null,
          days: 0,
        });
        continue;
      }
      const scheduledKey = inspection.scheduled_at.slice(0, 10);
      const offset = calendarDaysBetween(today, scheduledKey);
      if (offset === null) continue;
      if (offset < 0) {
        items.push({
          ...base,
          kind: "inspection_overdue",
          severity: "urgent",
          inspectionId: inspection.id,
          reason: `The ${type} inspection for ${label} was scheduled for ${formatDate(inspection.scheduled_at)} — ${-offset} ${dayWord(-offset)} ago — and no result (passed, failed, or cancelled) is recorded.`,
          dueAt: inspection.scheduled_at,
          days: offset,
        });
      } else if (offset <= PERMIT_RADAR_INSPECTION_UPCOMING_DAYS) {
        items.push({
          ...base,
          kind: "inspection_upcoming",
          severity: "heads_up",
          inspectionId: inspection.id,
          reason: `The ${type} inspection for ${label} is ${whenPhrase(offset)} (${formatDate(inspection.scheduled_at)}).`,
          dueAt: inspection.scheduled_at,
          days: offset,
        });
      }
    }

    // No movement — only when nothing else on this permit explains the
    // silence, so a permit never appears twice for the same worry.
    if (items.length === itemsBefore) {
      const updatedMs = Date.parse(application.updated_at);
      if (!Number.isNaN(updatedMs)) {
        const sittingDays = Math.floor((now.getTime() - updatedMs) / DAY_MS);
        if (sittingDays >= PERMIT_RADAR_STUCK_DAYS) {
          items.push({
            ...base,
            kind: "no_movement",
            severity: "warning",
            inspectionId: null,
            reason: `${label} has had no movement in ${sittingDays} days — it has been sitting in ${base.statusLabel} since ${formatDate(application.updated_at)}.`,
            dueAt: null,
            days: sittingDays,
          });
        }
      }
    }
  }

  // Which jurisdictions are slow: open applications sitting with the
  // city or county, measured from the day they were submitted. Only
  // recorded submission dates count — no date, no claim.
  const waitsByJurisdiction = new Map<string, { count: number; longest: number }>();
  for (const application of open) {
    if (!WAITING_ON_JURISDICTION_STATUSES.includes(application.application_status)) continue;
    if (!application.submitted_at) continue;
    const waited = calendarDaysBetween(application.submitted_at.slice(0, 10), today);
    if (waited === null || waited < 0) continue;
    const entry = waitsByJurisdiction.get(application.jurisdiction_name) ?? {
      count: 0,
      longest: 0,
    };
    entry.count += 1;
    entry.longest = Math.max(entry.longest, waited);
    waitsByJurisdiction.set(application.jurisdiction_name, entry);
  }
  const jurisdictionWaits = [...waitsByJurisdiction.entries()]
    .map(([jurisdictionName, entry]) => ({
      jurisdictionName,
      waitingCount: entry.count,
      longestWaitDays: entry.longest,
    }))
    .sort((a, b) => b.longestWaitDays - a.longestWaitDays || b.waitingCount - a.waitingCount);

  return { items: items.sort(compareItems), jurisdictionWaits, openPermitCount: open.length };
}

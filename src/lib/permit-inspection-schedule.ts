export interface HvhzInspectionMilestone {
  inspectionType: string;
  scheduledAt: string;
  businessDaysAfterApproval: number;
}

export function addBusinessDays(from: Date, count: number): Date {
  if (!Number.isInteger(count) || count < 0)
    throw new RangeError("Business-day count must be a non-negative integer.");
  const result = new Date(from);
  if (Number.isNaN(result.getTime())) throw new RangeError("Approval date must be valid.");
  let added = 0;
  while (added < count) {
    result.setDate(result.getDate() + 1);
    const day = result.getDay();
    if (day !== 0 && day !== 6) added += 1;
  }
  return result;
}

export function getHvhzInspectionMilestones(approvedAt: Date): HvhzInspectionMilestone[] {
  return [
    { inspectionType: "Roof deck / nailing", businessDaysAfterApproval: 2 },
    { inspectionType: "Dry-In / Tin-Cap", businessDaysAfterApproval: 3 },
    { inspectionType: "In-Progress", businessDaysAfterApproval: 4 },
    { inspectionType: "Final roof inspection", businessDaysAfterApproval: 5 },
  ].map((milestone) => ({
    ...milestone,
    scheduledAt: addBusinessDays(approvedAt, milestone.businessDaysAfterApproval).toISOString(),
  }));
}

/**
 * The three inspections every approved roofing permit must track, per the
 * owner's spec. HVHZ jurisdictions get dated planning milestones above;
 * other jurisdictions get these as unscheduled records on approval and the
 * user schedules each one with the authority.
 */
export const REQUIRED_INSPECTION_TYPES: readonly string[] = [
  "Dry-In / Tin-Cap",
  "In-Progress",
  "Final roof inspection",
] as const;

/** HVHZ milestone automation applies to Miami-Dade and Broward AHJs, not Monroe County. */
export function isHvhzJurisdiction(
  jurisdictionName?: string | null,
  profileId?: string | null,
): boolean {
  const authority = `${jurisdictionName ?? ""} ${profileId ?? ""}`.toLowerCase();
  return /miami-dade|broward|hvhz|miami-city|city-of-miami|miami-gardens/.test(authority);
}

/** Anchor permit inspection planning to the municipality's recorded issue date. */
export function getHvhzInspectionMilestonesFromIssueDate(
  issuedAt: string | null | undefined,
): HvhzInspectionMilestone[] {
  if (!issuedAt) throw new RangeError("An issued permit must have a recorded issue date.");
  const approvalDate = new Date(issuedAt);
  if (Number.isNaN(approvalDate.getTime())) {
    throw new RangeError("The recorded permit issue date is invalid.");
  }
  return getHvhzInspectionMilestones(approvalDate);
}

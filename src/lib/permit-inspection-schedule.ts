export interface HvhzInspectionMilestone {
  inspectionType: string;
  scheduledAt: string;
  businessDaysAfterApproval: number;
}

export function addBusinessDays(from: Date, count: number): Date {
  if (!Number.isInteger(count) || count < 0) throw new RangeError("Business-day count must be a non-negative integer.");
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
    { inspectionType: "Final roof inspection", businessDaysAfterApproval: 5 },
  ].map((milestone) => ({
    ...milestone,
    scheduledAt: addBusinessDays(approvedAt, milestone.businessDaysAfterApproval).toISOString(),
  }));
}

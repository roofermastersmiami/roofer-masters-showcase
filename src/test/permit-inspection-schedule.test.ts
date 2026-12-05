import { describe, expect, it } from "vitest";
import {
  addBusinessDays,
  getHvhzInspectionMilestones,
  getHvhzInspectionMilestonesFromIssueDate,
  isHvhzJurisdiction,
} from "@/lib/permit-inspection-schedule";

describe("HVHZ inspection milestone scheduling", () => {
  it("skips weekends when adding business days", () => {
    const friday = new Date("2026-11-27T15:00:00.000Z");
    expect(addBusinessDays(friday, 1).toISOString()).toBe("2026-11-30T15:00:00.000Z");
    expect(addBusinessDays(friday, 3).toISOString()).toBe("2026-12-02T15:00:00.000Z");
  });

  it("creates the expected roof inspection planning milestones", () => {
    const result = getHvhzInspectionMilestones(new Date("2026-11-27T15:00:00.000Z"));
    expect(result.map((item) => item.inspectionType)).toEqual([
      "Roof deck / nailing",
      "Dry-In / Tin-Cap",
      "In-Progress",
      "Final roof inspection",
    ]);
    expect(result.map((item) => item.businessDaysAfterApproval)).toEqual([2, 3, 4, 5]);
    expect(result[1]?.scheduledAt).toBe("2026-12-02T15:00:00.000Z");
  });

  it("anchors milestones to the recorded permit issue date, not the current date", () => {
    const result = getHvhzInspectionMilestonesFromIssueDate("2026-11-27T15:00:00.000Z");
    expect(result.map((item) => item.scheduledAt)).toEqual([
      "2026-12-01T15:00:00.000Z",
      "2026-12-02T15:00:00.000Z",
      "2026-12-03T15:00:00.000Z",
      "2026-12-04T15:00:00.000Z",
    ]);
  });

  it("rejects a missing or invalid recorded issue date", () => {
    expect(() => getHvhzInspectionMilestonesFromIssueDate(null)).toThrow(RangeError);
    expect(() => getHvhzInspectionMilestonesFromIssueDate("not-a-date")).toThrow(RangeError);
  });

  it("rejects invalid business-day inputs", () => {
    expect(() => addBusinessDays(new Date("invalid"), 1)).toThrow(RangeError);
    expect(() => addBusinessDays(new Date(), -1)).toThrow(RangeError);
    expect(() => addBusinessDays(new Date(), 1.5)).toThrow(RangeError);
  });
});

describe("HVHZ jurisdiction routing", () => {
  it("enables automatic HVHZ milestones for Miami-Dade and Broward only", () => {
    expect(
      isHvhzJurisdiction("Miami-Dade County — unincorporated area", "miami-dade-unincorporated"),
    ).toBe(true);
    expect(
      isHvhzJurisdiction(
        "City of Coral Springs, Broward County",
        "broward-coral-springs-residential-reroof",
      ),
    ).toBe(true);
    expect(isHvhzJurisdiction("City of Miami", "city-of-miami-residential-roofing")).toBe(true);
    expect(
      isHvhzJurisdiction(
        "Monroe County — unincorporated area",
        "monroe-county-unincorporated-roofing",
      ),
    ).toBe(false);
    expect(isHvhzJurisdiction("City of Key West", null)).toBe(false);
  });
});

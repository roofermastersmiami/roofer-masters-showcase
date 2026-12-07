import { describe, expect, it } from "vitest";
import {
  buildPermitRadar,
  PERMIT_RADAR_EXPIRY_WARNING_DAYS,
  PERMIT_RADAR_INSPECTION_UPCOMING_DAYS,
  PERMIT_RADAR_STUCK_DAYS,
  type PermitRadarApplication,
  type PermitRadarInspection,
  type PermitRadarJob,
} from "@/lib/permit-radar";

// CRM improvement #10: the permit radar derives every flag from stored
// fields — inspection dates and results, the permit's expiration date,
// submission dates, and the last-change timestamp. These tests pin each
// rule on both sides of its boundary, the plain-language reasons, the
// sort order, tenant isolation, and the empty state.

const NOW = new Date("2026-12-06T12:00:00.000Z"); // today = 2026-12-06
const COMPANY = "11111111-1111-4111-8111-111111111111";
const OTHER_COMPANY = "22222222-2222-4222-8222-222222222222";

function application(overrides: Partial<PermitRadarApplication>): PermitRadarApplication {
  return {
    id: "app-1",
    company_id: COMPANY,
    application_status: "issued",
    permit_type: "Roof replacement",
    permit_number: "2026-100",
    jurisdiction_name: "City of Hialeah",
    roof_job_id: "job-1",
    submitted_at: "2026-11-01T09:00:00.000Z",
    expires_at: null,
    updated_at: "2026-12-05T09:00:00.000Z",
    created_at: "2026-10-20T09:00:00.000Z",
    ...overrides,
  };
}

function inspection(overrides: Partial<PermitRadarInspection>): PermitRadarInspection {
  return {
    id: "insp-1",
    company_id: COMPANY,
    application_id: "app-1",
    inspection_type: "Final",
    scheduling_status: "scheduled",
    scheduled_at: null,
    completed_at: null,
    ...overrides,
  };
}

const JOBS: PermitRadarJob[] = [{ id: "job-1", company_id: COMPANY, title: "Garcia re-roof" }];

function radar(
  applications: PermitRadarApplication[],
  inspections: PermitRadarInspection[] = [],
  options: { companyId?: string } = {},
) {
  return buildPermitRadar(
    { applications, inspections, jobs: JOBS },
    { now: NOW, ...(options.companyId !== undefined ? { companyId: options.companyId } : {}) },
  );
}

describe("permit radar — expiration flags", () => {
  it("flags an issued permit expiring exactly at the warning boundary", () => {
    const result = radar([application({ expires_at: "2026-12-20" })]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.kind).toBe("permit_expiring");
    expect(result.items[0]!.days).toBe(PERMIT_RADAR_EXPIRY_WARNING_DAYS);
    expect(result.items[0]!.reason).toContain("expires in 14 days");
    expect(result.items[0]!.reason).toContain("14 days left");
  });

  it("does not flag a permit expiring one day past the boundary", () => {
    const result = radar([application({ expires_at: "2026-12-21" })]);
    expect(result.items).toHaveLength(0);
  });

  it("flags a permit whose expiration date has passed as urgent", () => {
    const result = radar([application({ expires_at: "2026-12-03" })]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.kind).toBe("permit_expired");
    expect(result.items[0]!.severity).toBe("urgent");
    expect(result.items[0]!.reason).toContain("passed its expiration date");
    expect(result.items[0]!.reason).toContain("3 days ago");
  });

  it("never expiry-flags a permit that was never issued", () => {
    const result = radar([application({ application_status: "draft", expires_at: "2026-12-01" })]);
    expect(result.items.map((item) => item.kind)).not.toContain("permit_expired");
    expect(result.items.map((item) => item.kind)).not.toContain("permit_expiring");
  });
});

describe("permit radar — inspection flags", () => {
  it("flags a scheduled inspection whose date passed with no result", () => {
    const result = radar(
      [application({})],
      [inspection({ scheduled_at: "2026-12-04T15:00:00.000Z" })],
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.kind).toBe("inspection_overdue");
    expect(result.items[0]!.severity).toBe("urgent");
    expect(result.items[0]!.reason).toContain("Final inspection");
    expect(result.items[0]!.reason).toContain("2 days ago");
    expect(result.items[0]!.reason).toContain("no result");
  });

  it("does not flag an inspection that already has a result", () => {
    for (const scheduling_status of ["passed", "failed", "cancelled"]) {
      const result = radar(
        [application({})],
        [inspection({ scheduling_status, scheduled_at: "2026-12-04T15:00:00.000Z" })],
      );
      expect(result.items).toHaveLength(0);
    }
    const completed = radar(
      [application({})],
      [
        inspection({
          scheduled_at: "2026-12-04T15:00:00.000Z",
          completed_at: "2026-12-04T17:00:00.000Z",
        }),
      ],
    );
    expect(completed.items).toHaveLength(0);
  });

  it("flags an inspection at the upcoming boundary but not one day beyond", () => {
    const atBoundary = radar(
      [application({})],
      [inspection({ scheduled_at: "2026-12-13T15:00:00.000Z" })],
    );
    expect(atBoundary.items).toHaveLength(1);
    expect(atBoundary.items[0]!.kind).toBe("inspection_upcoming");
    expect(atBoundary.items[0]!.days).toBe(PERMIT_RADAR_INSPECTION_UPCOMING_DAYS);

    const beyond = radar(
      [application({})],
      [inspection({ scheduled_at: "2026-12-14T15:00:00.000Z" })],
    );
    expect(beyond.items).toHaveLength(0);
  });

  it("flags today's inspection as today", () => {
    const result = radar(
      [application({})],
      [inspection({ scheduled_at: "2026-12-06T08:00:00.000Z" })],
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.reason).toContain("is today");
  });

  it("flags a requested inspection that was never given a date", () => {
    const result = radar(
      [application({})],
      [inspection({ scheduling_status: "requested", scheduled_at: null })],
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.kind).toBe("inspection_needs_date");
    expect(result.items[0]!.reason).toContain("has no date yet");
  });
});

describe("permit radar — no movement", () => {
  it("flags a permit sitting exactly at the stuck boundary", () => {
    const result = radar([
      application({
        application_status: "under_review",
        updated_at: "2026-11-22T12:00:00.000Z",
      }),
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.kind).toBe("no_movement");
    expect(result.items[0]!.days).toBe(PERMIT_RADAR_STUCK_DAYS);
    expect(result.items[0]!.reason).toContain("no movement in 14 days");
    expect(result.items[0]!.reason).toContain("Under Review");
  });

  it("does not flag a permit that moved one day inside the boundary", () => {
    const result = radar([
      application({
        application_status: "under_review",
        updated_at: "2026-11-23T12:00:00.000Z",
      }),
    ]);
    expect(result.items).toHaveLength(0);
  });

  it("does not double-flag a stuck permit that already has another flag", () => {
    const result = radar([
      application({ expires_at: "2026-12-10", updated_at: "2026-10-01T09:00:00.000Z" }),
    ]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.kind).toBe("permit_expiring");
  });
});

describe("permit radar — terminal permits and sorting", () => {
  it("ignores closed, rejected, expired, and cancelled permits entirely", () => {
    for (const application_status of ["closed", "rejected", "expired", "cancelled"]) {
      const result = radar(
        [
          application({
            application_status,
            expires_at: "2026-12-01",
            updated_at: "2026-01-01T09:00:00.000Z",
          }),
        ],
        [inspection({ scheduled_at: "2026-11-01T15:00:00.000Z" })],
      );
      expect(result.items).toHaveLength(0);
      expect(result.openPermitCount).toBe(0);
    }
  });

  it("sorts urgent flags first, then warnings, then heads-ups", () => {
    const result = radar(
      [
        application({ id: "app-upcoming", roof_job_id: "job-1" }),
        application({
          id: "app-stuck",
          application_status: "under_review",
          updated_at: "2026-11-01T09:00:00.000Z",
        }),
        application({ id: "app-overdue", roof_job_id: "job-1" }),
      ],
      [
        inspection({
          id: "insp-upcoming",
          application_id: "app-upcoming",
          scheduled_at: "2026-12-09T15:00:00.000Z",
        }),
        inspection({
          id: "insp-overdue",
          application_id: "app-overdue",
          scheduled_at: "2026-12-02T15:00:00.000Z",
        }),
      ],
    );
    expect(result.items.map((item) => item.kind)).toEqual([
      "inspection_overdue",
      "no_movement",
      "inspection_upcoming",
    ]);
  });
});

describe("permit radar — jurisdiction waits", () => {
  it("groups permits waiting on the same jurisdiction by longest wait", () => {
    const result = radar([
      application({
        id: "app-a",
        application_status: "submitted",
        submitted_at: "2026-11-16T09:00:00.000Z",
      }),
      application({
        id: "app-b",
        application_status: "under_review",
        submitted_at: "2026-12-01T09:00:00.000Z",
      }),
      application({
        id: "app-c",
        application_status: "submitted",
        jurisdiction_name: "Miami-Dade County",
        submitted_at: "2026-12-04T09:00:00.000Z",
      }),
      // Issued permits are not waiting on review and never join the rollup.
      application({ id: "app-d", application_status: "issued" }),
    ]);
    expect(result.jurisdictionWaits).toEqual([
      { jurisdictionName: "City of Hialeah", waitingCount: 2, longestWaitDays: 20 },
      { jurisdictionName: "Miami-Dade County", waitingCount: 1, longestWaitDays: 2 },
    ]);
  });

  it("never claims a wait for a permit with no recorded submission date", () => {
    const result = radar([application({ application_status: "submitted", submitted_at: null })]);
    expect(result.jurisdictionWaits).toHaveLength(0);
  });
});

describe("permit radar — tenant isolation and empty state", () => {
  it("excludes another company's rows when a company is given", () => {
    const result = radar(
      [
        application({ id: "app-own", expires_at: "2026-12-08" }),
        application({
          id: "app-other",
          company_id: OTHER_COMPANY,
          expires_at: "2026-12-01",
          updated_at: "2026-01-01T09:00:00.000Z",
        }),
      ],
      [
        inspection({
          id: "insp-other",
          company_id: OTHER_COMPANY,
          application_id: "app-other",
          scheduled_at: "2026-12-01T15:00:00.000Z",
        }),
      ],
      { companyId: COMPANY },
    );
    expect(result.openPermitCount).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.applicationId).toBe("app-own");
  });

  it("carries the job title and permit label for the row", () => {
    const result = radar([application({ expires_at: "2026-12-08" })]);
    expect(result.items[0]!.jobTitle).toBe("Garcia re-roof");
    expect(result.items[0]!.permitLabel).toBe("Roof replacement permit 2026-100 (City of Hialeah)");
  });

  it("returns an empty radar for no permits at all", () => {
    const result = radar([]);
    expect(result.items).toEqual([]);
    expect(result.jurisdictionWaits).toEqual([]);
    expect(result.openPermitCount).toBe(0);
  });

  it("returns an empty list when every open permit is healthy", () => {
    const result = radar([application({ expires_at: "2027-06-01" })]);
    expect(result.items).toEqual([]);
    expect(result.openPermitCount).toBe(1);
  });
});

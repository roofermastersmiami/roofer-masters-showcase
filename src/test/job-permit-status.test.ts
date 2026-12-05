import { describe, expect, it } from "vitest";
import {
  jobPermitStatusForApplication,
  jobPermitStatusForApplications,
  type PermitApplicationStatus,
} from "@/lib/permitting-rules";

/**
 * The job-level permit flag (roof_jobs.permit_status) is a summary of the
 * job's permit applications. Before the sync, it stayed at "not_started"
 * forever — the 2026-12-04 walkthrough's test job read "Not started" while
 * its application went Approved → Closed. These mappings are what
 * syncJobPermitStatus writes back after every application change.
 */
describe("jobPermitStatusForApplication", () => {
  it("maps the issued family to approved", () => {
    for (const status of [
      "issued",
      "dry_in_inspection",
      "in_progress_inspection",
      "final_inspection",
      "closed",
    ] as PermitApplicationStatus[]) {
      expect(jobPermitStatusForApplication(status)).toBe("approved");
    }
  });

  it("maps the in-flight submission family to submitted", () => {
    for (const status of [
      "submitted",
      "under_review",
      "corrections_needed",
    ] as PermitApplicationStatus[]) {
      expect(jobPermitStatusForApplication(status)).toBe("submitted");
    }
  });

  it("maps pre-submission and dead-end statuses to not_started", () => {
    for (const status of [
      "draft",
      "ready_to_submit",
      "rejected",
      "expired",
      "cancelled",
    ] as PermitApplicationStatus[]) {
      expect(jobPermitStatusForApplication(status)).toBe("not_started");
    }
  });
});

describe("jobPermitStatusForApplications", () => {
  it("reads not_started for a job with no applications", () => {
    expect(jobPermitStatusForApplications([])).toBe("not_started");
  });

  it("reads approved once any application reaches the issued family (the walkthrough case)", () => {
    expect(jobPermitStatusForApplications(["closed"])).toBe("approved");
    expect(jobPermitStatusForApplications(["draft", "issued"])).toBe("approved");
  });

  it("lets the strongest live state win across multiple applications", () => {
    expect(jobPermitStatusForApplications(["cancelled", "submitted"])).toBe("submitted");
    expect(jobPermitStatusForApplications(["rejected", "draft"])).toBe("not_started");
    expect(jobPermitStatusForApplications(["submitted", "dry_in_inspection"])).toBe("approved");
  });
});

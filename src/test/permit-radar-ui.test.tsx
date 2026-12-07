import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PermitRadar } from "@/components/dashboard/PermitRadar";
import type {
  PermitRadarApplication,
  PermitRadarInspection,
  PermitRadarJob,
} from "@/lib/permit-radar";

// CRM improvement #10: the radar view renders the pure lib's flags with
// their plain-language reasons, the thresholds stated in the header
// copy, the jurisdiction wait rollup, and both empty states.

const NOW = new Date("2026-12-06T12:00:00.000Z");
const COMPANY = "11111111-1111-4111-8111-111111111111";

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

const JOBS: PermitRadarJob[] = [{ id: "job-1", company_id: COMPANY, title: "Garcia re-roof" }];

afterEach(() => cleanup());

describe("PermitRadar", () => {
  it("renders a flag with its reason, the job, and a link to Permit Records", () => {
    const inspections: PermitRadarInspection[] = [
      {
        id: "insp-1",
        company_id: COMPANY,
        application_id: "app-1",
        inspection_type: "Final",
        scheduling_status: "scheduled",
        scheduled_at: "2026-12-04T15:00:00.000Z",
        completed_at: null,
      },
    ];
    render(
      <PermitRadar
        applications={[application({})]}
        inspections={inspections}
        jobs={JOBS}
        now={NOW}
      />,
    );
    expect(screen.getByText("Permit radar")).toBeTruthy();
    expect(screen.getByText(/was scheduled for/)).toBeTruthy();
    expect(screen.getByText(/no result \(passed, failed, or cancelled\) is recorded/)).toBeTruthy();
    expect(screen.getByText(/Garcia re-roof/)).toBeTruthy();
    expect(screen.getByText("Needs attention now")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open in Permit Records" });
    expect(link.getAttribute("href")).toBe("#permit-records");
    // The header copy states the thresholds a roofer would ask about.
    expect(screen.getByText(/nothing has changed on it in 14 days/)).toBeTruthy();
  });

  it("shows the jurisdiction wait rollup", () => {
    render(
      <PermitRadar
        applications={[
          application({
            application_status: "submitted",
            submitted_at: "2026-11-16T09:00:00.000Z",
          }),
        ]}
        inspections={[]}
        jobs={JOBS}
        now={NOW}
      />,
    );
    expect(screen.getByText("Waiting on the city or county")).toBeTruthy();
    expect(screen.getByText(/the oldest was submitted 20 days ago/)).toBeTruthy();
  });

  it("shows the all-clear state when open permits are healthy", () => {
    render(
      <PermitRadar
        applications={[application({ expires_at: "2027-06-01" })]}
        inspections={[]}
        jobs={JOBS}
        now={NOW}
      />,
    );
    expect(screen.getByText("Nothing on the radar")).toBeTruthy();
  });

  it("shows the no-open-permits state when there are none", () => {
    render(<PermitRadar applications={[]} inspections={[]} jobs={[]} now={NOW} />);
    expect(screen.getByText("No open permits right now")).toBeTruthy();
  });
});

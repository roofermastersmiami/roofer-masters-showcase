import { describe, expect, it } from "vitest";
import {
  customerStageForJob,
  customerStageIndex,
  homeownerPortalInput,
  homeownerPortalLinkIsActive,
  invoiceBelongsToPortalJob,
  portalJobInvoices,
  portalJobPhotos,
  portalJobProposal,
  type PortalJobScope,
} from "@/lib/homeowner-portal";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";
const JOB_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROPOSAL_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const scope: PortalJobScope = { jobId: JOB_A, companyId: COMPANY_A, proposalId: PROPOSAL_A };

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    company_id: COMPANY_A,
    proposal_id: null as string | null,
    status: "issued",
    environment: "sandbox",
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    ...overrides,
  };
}

describe("homeowner portal token input", () => {
  it("accepts only a token plus environment — no ids a caller could tamper with", () => {
    const token = "123e4567-e89b-42d3-a456-426614174000";
    expect(homeownerPortalInput.parse({ token, environment: null }).token).toBe(token);
    const parsed = homeownerPortalInput.parse({
      token,
      environment: "sandbox",
      // Extra fields are stripped by zod, never honored as scope.
      jobId: JOB_A,
      companyId: COMPANY_B,
    } as never);
    expect(Object.keys(parsed).sort()).toEqual(["environment", "token"]);
    expect(homeownerPortalInput.safeParse({ token: "not-a-uuid", environment: null }).success).toBe(
      false,
    );
  });

  it("treats revoked or expired links as inactive", () => {
    const future = new Date(Date.now() + 1000).toISOString();
    const past = new Date(Date.now() - 1000).toISOString();
    expect(homeownerPortalLinkIsActive({ revoked_at: null, expires_at: future })).toBe(true);
    expect(homeownerPortalLinkIsActive({ revoked_at: future, expires_at: future })).toBe(false);
    expect(homeownerPortalLinkIsActive({ revoked_at: null, expires_at: past })).toBe(false);
  });
});

describe("homeowner portal invoice isolation", () => {
  it("includes invoices explicitly allocated to the job or issued against the job's proposal", () => {
    expect(invoiceBelongsToPortalJob(invoice(), new Set(["inv-1"]), scope)).toBe(true);
    expect(
      invoiceBelongsToPortalJob(invoice({ proposal_id: PROPOSAL_A }), new Set(), scope),
    ).toBe(true);
  });

  it("excludes another job's invoice even for the same customer and company", () => {
    // Same company, not allocated to this job, issued against a different proposal.
    expect(
      invoiceBelongsToPortalJob(
        invoice({ proposal_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }),
        new Set(["some-other-invoice"]),
        scope,
      ),
    ).toBe(false);
    expect(invoiceBelongsToPortalJob(invoice(), new Set(), scope)).toBe(false);
  });

  it("excludes another company's invoice even when ids collide", () => {
    expect(
      invoiceBelongsToPortalJob(invoice({ company_id: COMPANY_B }), new Set(["inv-1"]), scope),
    ).toBe(false);
    expect(
      invoiceBelongsToPortalJob(
        invoice({ company_id: COMPANY_B, proposal_id: PROPOSAL_A }),
        new Set(),
        scope,
      ),
    ).toBe(false);
  });

  it("filters drafts, void, expired and wrong-environment invoices out of the portal list", () => {
    const visible = portalJobInvoices(
      [
        invoice({ id: "ok" }),
        invoice({ id: "draft", status: "draft" }),
        invoice({ id: "void", status: "void" }),
        invoice({ id: "expired", expires_at: new Date(Date.now() - 1000).toISOString() }),
        invoice({ id: "live", environment: "live" }),
        invoice({ id: "other-job" }),
      ],
      new Set(["ok", "draft", "void", "expired", "live"]),
      scope,
      "sandbox",
    );
    expect(visible.map((i) => i.id)).toEqual(["ok"]);
  });
});

describe("homeowner portal proposal isolation", () => {
  it("returns only the job's own proposal, in the job's own company", () => {
    const mine = { id: PROPOSAL_A, company_id: COMPANY_A, is_template: false };
    expect(portalJobProposal([mine], scope)).toBe(mine);
    expect(
      portalJobProposal([{ id: PROPOSAL_A, company_id: COMPANY_B, is_template: false }], scope),
    ).toBeNull();
    expect(
      portalJobProposal([{ id: PROPOSAL_A, company_id: COMPANY_A, is_template: true }], scope),
    ).toBeNull();
    expect(portalJobProposal([mine], { ...scope, proposalId: null })).toBeNull();
    expect(
      portalJobProposal(
        [{ id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", company_id: COMPANY_A, is_template: false }],
        scope,
      ),
    ).toBeNull();
  });
});

describe("homeowner portal photos", () => {
  it("shows the job's photos newest first and drops photos filed under another job", () => {
    const photos = portalJobPhotos(
      [
        { path: `${JOB_A}/old.jpg`, name: "old.jpg", captured_at: "2026-12-01T10:00:00.000Z" },
        { path: `${JOB_A}/new.jpg`, name: "new.jpg", captured_at: "2026-12-05T10:00:00.000Z" },
        {
          path: "99999999-9999-4999-8999-999999999999/foreign.jpg",
          name: "foreign.jpg",
          captured_at: "2026-12-06T10:00:00.000Z",
        },
      ],
      JOB_A,
    );
    expect(photos.map((p) => p.name)).toEqual(["new.jpg", "old.jpg"]);
  });
});

describe("homeowner portal customer stages", () => {
  it("maps internal statuses to plain-language stages without leaking pipeline names", () => {
    expect(
      customerStageForJob({ status: "scheduled", permit_status: "not_started", checklist: [] }),
    ).toBe("scheduled");
    expect(
      customerStageForJob({ status: "scheduled", permit_status: "submitted", checklist: [] }),
    ).toBe("permit");
    expect(
      customerStageForJob({ status: "in_progress", permit_status: "approved", checklist: [] }),
    ).toBe("underway");
    expect(
      customerStageForJob({
        status: "in_progress",
        permit_status: "approved",
        checklist: [{ title: "Roof installation", done: true }],
      }),
    ).toBe("final_steps");
    expect(
      customerStageForJob({ status: "completed", permit_status: "approved", checklist: [] }),
    ).toBe("completed");
    expect(
      customerStageForJob({ status: "on_hold", permit_status: "approved", checklist: [] }),
    ).toBe("on_hold");
  });

  it("keeps the progress index monotonic and holds position while on hold", () => {
    const scheduled = customerStageIndex({
      status: "scheduled",
      permit_status: "not_started",
      checklist: [],
    });
    const underway = customerStageIndex({
      status: "in_progress",
      permit_status: "approved",
      checklist: [],
    });
    const held = customerStageIndex({
      status: "on_hold",
      permit_status: "approved",
      checklist: [],
    });
    expect(scheduled).toBeLessThan(underway);
    expect(held).toBe(underway);
  });
});

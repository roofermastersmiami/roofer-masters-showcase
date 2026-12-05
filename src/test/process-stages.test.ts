import { describe, expect, it } from "vitest";
import {
  AUTOMATION_LABELS,
  PROCESS_STAGE_DEFS,
  buildProcessStages,
  type ProcessData,
} from "@/lib/process-stages";

const empty: ProcessData = {
  leads: [],
  orders: [],
  estimates: [],
  proposals: [],
  shares: [],
  jobs: [],
  permits: [],
  invoices: [],
  tasks: [],
};

function stage(data: ProcessData, id: string) {
  const view = buildProcessStages(data).find((s) => s.id === id);
  if (!view) throw new Error(`stage ${id} missing`);
  return view;
}

describe("process stage definitions", () => {
  it("lists the nine stages top to bottom, each with a real CRM section", () => {
    expect(PROCESS_STAGE_DEFS.map((s) => s.id)).toEqual([
      "lead",
      "measurement",
      "estimate",
      "proposal",
      "job",
      "permitting",
      "production",
      "invoice",
      "followup",
    ]);
    expect(PROCESS_STAGE_DEFS.map((s) => s.section)).toEqual([
      "pipeline",
      "measurements",
      "estimates",
      "proposals",
      "jobs",
      "permitting",
      "jobs",
      "invoices",
      "followups",
    ]);
    for (const def of PROCESS_STAGE_DEFS) {
      expect(def.whatHappens.length).toBeGreaterThan(40);
      expect(AUTOMATION_LABELS[def.automation]).toBeTruthy();
    }
  });

  it("labels automation honestly: capture and measurement automated, production manual", () => {
    const byId = new Map(PROCESS_STAGE_DEFS.map((s) => [s.id, s.automation]));
    expect(byId.get("lead")).toBe("automated");
    expect(byId.get("measurement")).toBe("automated");
    expect(byId.get("production")).toBe("manual");
    expect(byId.get("estimate")).toBe("partly");
    expect(byId.get("proposal")).toBe("partly");
    expect(byId.get("permitting")).toBe("partly");
  });
});

describe("buildProcessStages counts", () => {
  it("returns zero counts and no recent items for an empty business", () => {
    for (const view of buildProcessStages(empty)) {
      expect(view.count).toBe(0);
      expect(view.recent).toEqual([]);
    }
  });

  it("counts only fresh leads (new / contacted) as waiting at stage 1", () => {
    const data: ProcessData = {
      ...empty,
      leads: [
        {
          id: "1",
          name: "Ana",
          address: "1 A St",
          created_at: "2026-12-01T10:00:00Z",
          status: "new",
          pipeline_stage: "new",
        },
        {
          id: "2",
          name: "Bob",
          address: "2 B St",
          created_at: "2026-12-02T10:00:00Z",
          status: "new",
          pipeline_stage: "contacted",
        },
        {
          id: "3",
          name: "Cid",
          address: "3 C St",
          created_at: "2026-12-03T10:00:00Z",
          status: "won",
          pipeline_stage: "approved",
        },
        {
          id: "4",
          name: "Dee",
          address: "4 D St",
          created_at: "2026-12-04T10:00:00Z",
          status: "lost",
          pipeline_stage: "lost",
        },
      ],
    };
    const view = stage(data, "lead");
    expect(view.count).toBe(2);
    // Recent shows the newest leads overall, newest first.
    expect(view.recent.map((r) => r.label)).toEqual(["Dee", "Cid", "Bob"]);
    expect(view.recent[0]!.detail).toBe("4 D St");
  });

  it("counts requested orders as being measured and labels report states", () => {
    const data: ProcessData = {
      ...empty,
      orders: [
        { id: "1", address: "10 Pine St", status: "requested", created_at: "2026-12-02T10:00:00Z" },
        { id: "2", address: "20 Oak St", status: "received", created_at: "2026-12-03T10:00:00Z" },
        { id: "3", address: "30 Elm St", status: "cancelled", created_at: "2026-12-01T10:00:00Z" },
      ],
    };
    const view = stage(data, "measurement");
    expect(view.count).toBe(1);
    expect(view.recent[0]!).toEqual({ label: "20 Oak St", detail: "Report ready" });
    expect(view.recent[1]!).toEqual({ label: "10 Pine St", detail: "Measuring automatically" });
  });

  it("counts estimates and prices their recent items", () => {
    const data: ProcessData = {
      ...empty,
      estimates: [
        {
          id: "1",
          title: "Metal roof — Ana",
          total_cents: 2500000,
          created_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "2",
          title: "Tile roof — Bob",
          total_cents: 3100000,
          created_at: "2026-12-02T10:00:00Z",
        },
      ],
    };
    const view = stage(data, "estimate");
    expect(view.count).toBe(2);
    expect(view.recent[0]!).toEqual({ label: "Tile roof — Bob", detail: "$31,000.00" });
  });

  it("counts unsigned proposals, excludes templates, and marks signed ones", () => {
    const data: ProcessData = {
      ...empty,
      proposals: [
        {
          id: "p1",
          title: "Ana — metal",
          amount: 25000,
          is_template: false,
          updated_at: "2026-12-02T10:00:00Z",
        },
        {
          id: "p2",
          title: "Bob — tile",
          amount: 31000,
          is_template: false,
          updated_at: "2026-12-03T10:00:00Z",
        },
        {
          id: "p3",
          title: "Template",
          amount: null,
          is_template: true,
          updated_at: "2026-12-04T10:00:00Z",
        },
      ],
      shares: [{ proposal_id: "p2", signed_at: "2026-12-03T12:00:00Z" }],
    };
    const view = stage(data, "proposal");
    expect(view.count).toBe(1);
    expect(view.recent.map((r) => r.label)).toEqual(["Bob — tile", "Ana — metal"]);
    expect(view.recent[0]!.detail).toBe("Signed");
    expect(view.recent[1]!.detail).toBe("$25,000.00 · Not signed yet");
  });

  it("splits jobs into scheduled (Job) and in-progress/on-hold (Production)", () => {
    const data: ProcessData = {
      ...empty,
      jobs: [
        {
          id: "j1",
          title: "Ana roof",
          status: "scheduled",
          created_at: "2026-12-01T10:00:00Z",
          inspection_at: "2026-12-10T15:00:00Z",
          start_date: null,
        },
        {
          id: "j2",
          title: "Bob roof",
          status: "in_progress",
          created_at: "2026-12-02T10:00:00Z",
          inspection_at: null,
          start_date: null,
        },
        {
          id: "j3",
          title: "Cid roof",
          status: "on_hold",
          created_at: "2026-12-03T10:00:00Z",
          inspection_at: null,
          start_date: null,
        },
        {
          id: "j4",
          title: "Dee roof",
          status: "completed",
          created_at: "2026-12-04T10:00:00Z",
          inspection_at: null,
          start_date: null,
        },
      ],
    };
    const jobView = stage(data, "job");
    expect(jobView.count).toBe(1);
    expect(jobView.recent[0]!.label).toBe("Ana roof");
    expect(jobView.recent[0]!.detail).toContain("Inspection");
    const production = stage(data, "production");
    expect(production.count).toBe(1);
    expect(production.recent.map((r) => r.detail)).toEqual(["On hold", "In progress"]);
  });

  it("counts only active permit applications", () => {
    const data: ProcessData = {
      ...empty,
      permits: [
        {
          id: "1",
          permit_type: "Roofing",
          jurisdiction_name: "Miami-Dade",
          application_status: "draft",
          updated_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "2",
          permit_type: "Roofing",
          jurisdiction_name: "Hialeah",
          application_status: "submitted",
          updated_at: "2026-12-02T10:00:00Z",
        },
        {
          id: "3",
          permit_type: "Roofing",
          jurisdiction_name: "Miami-Dade",
          application_status: "issued",
          updated_at: "2026-12-03T10:00:00Z",
        },
      ],
    };
    const view = stage(data, "permitting");
    expect(view.count).toBe(2);
    expect(view.recent[0]!).toEqual({ label: "Miami-Dade — Roofing", detail: "Issued" });
    expect(view.recent[1]!.detail).toBe("Submitted");
  });

  it("counts issued invoices with money still owed", () => {
    const data: ProcessData = {
      ...empty,
      invoices: [
        {
          id: "1",
          number: 101,
          customer_name: "Ana",
          status: "issued",
          total_cents: 100000,
          paid_cents: 25000,
          created_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "2",
          number: 102,
          customer_name: "Bob",
          status: "issued",
          total_cents: 50000,
          paid_cents: 50000,
          created_at: "2026-12-02T10:00:00Z",
        },
        {
          id: "3",
          number: 103,
          customer_name: "Cid",
          status: "draft",
          total_cents: 70000,
          paid_cents: 0,
          created_at: "2026-12-03T10:00:00Z",
        },
      ],
    };
    const view = stage(data, "invoice");
    expect(view.count).toBe(1);
    expect(view.recent[0]!).toEqual({ label: "#101 · Ana", detail: "$750.00 outstanding" });
  });

  it("counts open follow-ups and lists the soonest due first, flagging overdue", () => {
    const data: ProcessData = {
      ...empty,
      tasks: [
        { id: "1", title: "Later task", due_at: "2999-01-05T10:00:00Z", completed_at: null },
        { id: "2", title: "Old task", due_at: "2020-01-05T10:00:00Z", completed_at: null },
        {
          id: "3",
          title: "Done task",
          due_at: "2020-01-01T10:00:00Z",
          completed_at: "2020-01-02T10:00:00Z",
        },
      ],
    };
    const view = stage(data, "followup");
    expect(view.count).toBe(2);
    expect(view.recent[0]!.label).toBe("Old task");
    expect(view.recent[0]!.detail).toContain("Overdue");
    expect(view.recent[1]!.label).toBe("Later task");
  });
});

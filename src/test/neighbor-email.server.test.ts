import { describe, expect, it, vi } from "vitest";
import { runNeighborCampaignSend } from "@/lib/neighbor-email.server";

// The neighbor campaign send run, with the database faked and the
// SMTP transport injected: no test ever sends a real email. The
// pins are the feature's hard rules — an unapproved campaign sends
// NOTHING, and with SMTP off every attempt records 'skipped', the
// campaign stays approved, and no delivery is claimed.

type Row = Record<string, unknown>;

class FakeQuery {
  private filters: Array<(r: Row) => boolean> = [];
  private patch: Row | null = null;
  private mode: "select" | "insert" | "update" = "select";
  private inserted: Row | null = null;
  constructor(
    private store: FakeStore,
    private table: string,
  ) {}
  select(): this {
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] === val);
    return this;
  }
  insert(row: Row): this {
    this.mode = "insert";
    this.inserted = { id: `row-${Math.random().toString(36).slice(2)}`, ...row };
    (this.store.tables[this.table] ??= []).push(this.inserted);
    return this;
  }
  update(patch: Row): this {
    this.mode = "update";
    this.patch = patch;
    return this;
  }
  private execute(): { data: Row[]; error: null } {
    const rows = this.store.tables[this.table] ?? [];
    if (this.mode === "insert") return { data: [this.inserted as Row], error: null };
    const matched = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.mode === "update" && this.patch) {
      for (const row of matched) Object.assign(row, this.patch);
      return { data: matched, error: null };
    }
    return { data: matched, error: null };
  }
  async maybeSingle(): Promise<{ data: Row | null; error: null }> {
    const { data } = this.execute();
    return { data: data[0] ?? null, error: null };
  }
  then<T>(resolve: (value: { data: Row[]; error: null }) => T): Promise<T> {
    return Promise.resolve(resolve(this.execute()));
  }
}

class FakeStore {
  tables: Record<string, Row[]> = {};
  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }
}

const COMPANY = "company-1";
const CAMPAIGN = "campaign-1";
const JOB = "job-1";

function seedStore(campaignStatus: string, approvedAt: string | null): FakeStore {
  const store = new FakeStore();
  store.tables["crm_neighbor_campaigns"] = [
    {
      id: CAMPAIGN,
      company_id: COMPANY,
      job_id: JOB,
      street: "SW 139th Ct",
      city: "Miami",
      status: campaignStatus,
      approved_at: approvedAt,
    },
  ];
  store.tables["roof_jobs"] = [{ id: JOB, lead_id: "lead-job", company_id: COMPANY }];
  store.tables["leads"] = [
    {
      id: "lead-job",
      company_id: COMPANY,
      name: "Job Owner",
      email: "owner@example.com",
      address: "18100 SW 139th Ct, Miami, FL 33177",
      status: "won",
      customer_id: null,
    },
    {
      id: "lead-1",
      company_id: COMPANY,
      name: "Leo Park",
      email: "leo@example.com",
      address: "18150 SW 139th Ct, Miami, FL 33177",
      status: "new",
      customer_id: null,
    },
  ];
  store.tables["crm_companies"] = [{ id: COMPANY, name: "Roofer Masters" }];
  store.tables["crm_customers"] = [
    {
      id: "cust-1",
      company_id: COMPANY,
      name: "Ana Ruiz",
      email: "ana@example.com",
      source_lead_id: null,
    },
  ];
  store.tables["crm_properties"] = [
    {
      id: "prop-1",
      company_id: COMPANY,
      customer_id: "cust-1",
      address: "18124 SW 139th Ct, Miami, FL 33177",
    },
  ];
  store.tables["crm_neighbor_email_events"] = [];
  store.tables["crm_activity"] = [];
  return store;
}

describe("runNeighborCampaignSend", () => {
  it("refuses an unapproved campaign: nothing is sent and nothing is recorded", async () => {
    const store = seedStore("draft", null);
    const sendMessage = vi.fn(async () => {});
    await expect(
      runNeighborCampaignSend(CAMPAIGN, { smtpConfigured: true, sendMessage }, store as never),
    ).rejects.toThrow(/not been approved/);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(store.tables["crm_neighbor_email_events"]).toHaveLength(0);
  });

  it("with SMTP off, records every attempt skipped and leaves the campaign approved", async () => {
    const store = seedStore("approved", "2026-12-07T00:00:00Z");
    const sendMessage = vi.fn(async () => {});
    const summary = await runNeighborCampaignSend(
      CAMPAIGN,
      { smtpConfigured: false, sendMessage },
      store as never,
    );
    expect(summary).toMatchObject({
      smtpConfigured: false,
      sent: 0,
      skipped: 2,
      failed: 0,
      total: 2,
    });
    expect(sendMessage).not.toHaveBeenCalled();
    const events = store.tables["crm_neighbor_email_events"];
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.status === "skipped")).toBe(true);
    expect(events.every((e) => String(e.detail).includes("not configured"))).toBe(true);
    // No delivery claimed: the campaign stays approved for a re-run.
    expect(store.tables["crm_neighbor_campaigns"][0]!.status).toBe("approved");
  });

  it("with SMTP on, sends, records sent events, and completes the campaign", async () => {
    const store = seedStore("approved", "2026-12-07T00:00:00Z");
    const sent: string[] = [];
    const sendMessage = vi.fn(async (input: { to: string }) => {
      sent.push(input.to);
    });
    const summary = await runNeighborCampaignSend(
      CAMPAIGN,
      { smtpConfigured: true, sendMessage },
      store as never,
    );
    expect(summary).toMatchObject({ smtpConfigured: true, sent: 2, skipped: 0, failed: 0 });
    expect(sent.sort()).toEqual(["ana@example.com", "leo@example.com"]);
    expect(store.tables["crm_neighbor_email_events"].every((e) => e.status === "sent")).toBe(true);
    expect(store.tables["crm_neighbor_campaigns"][0]!.status).toBe("completed");
  });

  it("records a failed send as failed and keeps the campaign approved", async () => {
    const store = seedStore("approved", "2026-12-07T00:00:00Z");
    const sendMessage = vi.fn(async () => {
      throw new Error("SMTP connection refused");
    });
    const summary = await runNeighborCampaignSend(
      CAMPAIGN,
      { smtpConfigured: true, sendMessage },
      store as never,
    );
    expect(summary).toMatchObject({ sent: 0, failed: 2 });
    expect(store.tables["crm_neighbor_campaigns"][0]!.status).toBe("approved");
  });
});

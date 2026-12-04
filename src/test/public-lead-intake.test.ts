import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Public intake (submitLead / startChat / submitInstantEstimate) must work
 * against BOTH lead schemas:
 *
 *  - post-migration: leads.company_id exists (migration 0042) and every
 *    rate-limit count, insert and select uses it;
 *  - pre-migration (the live database while the company migration is
 *    parked): leads.company_id does not exist, so the company-scoped
 *    queries fail with a missing-column error and the handlers must retry
 *    once without the column — and ONLY for that exact error.
 *
 * The fake admin client below simulates each database honestly: any use of
 * company_id against the pre-migration fake fails the way PostgREST fails
 * (42703 for filters/selects, PGRST204 for insert payloads), so a handler
 * that still depended on the column could not pass these tests.
 */

const COMPANY_ID = "10000000-0000-4000-8000-000000000001";
const LEAD_ID = "20000000-0000-4000-8000-000000000002";
const CHAT_TOKEN = "30000000-0000-4000-8000-000000000003";

type FakeError = { code: string; message: string };
type FakeResult = { data: unknown; error: FakeError | null; count: number | null };
type RecordedFilter = { kind: string; column?: string; value?: unknown };
type RecordedCall = {
  table: string;
  op: "select" | "insert" | "delete" | "rpc";
  payload?: Record<string, unknown>;
  selectCols?: string;
  filters: RecordedFilter[];
  rpcName?: string;
  rpcArgs?: Record<string, unknown>;
};

const MISSING_ON_FILTER: FakeError = {
  code: "42703",
  message: "column leads.company_id does not exist",
};
const MISSING_ON_INSERT: FakeError = {
  code: "PGRST204",
  message: "Could not find the 'company_id' column of 'leads' in the schema cache",
};
const MISSING_ON_MESSAGE_INSERT: FakeError = {
  code: "PGRST204",
  message: "Could not find the 'company_id' column of 'lead_messages' in the schema cache",
};

const RATE_ROW = { category: "Shingle Roof", low_cents: 50000, high_cents: 70000, enabled: true };

const fakeAdmin = vi.hoisted(() => {
  type Responder = (call: RecordedCall) => FakeResult;

  class FakeBuilder implements PromiseLike<FakeResult> {
    private readonly call: RecordedCall;

    constructor(table: string) {
      this.call = { table, op: "select", filters: [] };
    }

    select(cols?: string) {
      if (cols !== undefined) this.call.selectCols = cols;
      return this;
    }

    insert(payload: Record<string, unknown>) {
      this.call.op = "insert";
      this.call.payload = payload;
      return this;
    }

    delete() {
      this.call.op = "delete";
      return this;
    }

    eq(column: string, value: unknown) {
      this.call.filters.push({ kind: "eq", column, value });
      return this;
    }

    gte(column: string, value: unknown) {
      this.call.filters.push({ kind: "gte", column, value });
      return this;
    }

    or(value: unknown) {
      this.call.filters.push({ kind: "or", value });
      return this;
    }

    order() {
      return this;
    }

    limit() {
      return this;
    }

    single() {
      return this;
    }

    maybeSingle() {
      return this;
    }

    then<TResult1 = FakeResult, TResult2 = never>(
      onFulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
      onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(state.settle(this.call)).then(onFulfilled, onRejected);
    }
  }

  const state = {
    calls: [] as RecordedCall[],
    recentCount: 0,
    responder: ((_call: RecordedCall) => ({
      data: null,
      error: null,
      count: 0,
    })) as Responder,
    settle(call: RecordedCall): FakeResult {
      this.calls.push(call);
      return this.responder(call);
    },
    reset(responder: Responder, recentCount = 0) {
      this.calls = [];
      this.responder = responder;
      this.recentCount = recentCount;
    },
  };

  const client = {
    from: (table: string) => new FakeBuilder(table),
    rpc: (name: string, args: Record<string, unknown>) =>
      Promise.resolve(
        state.settle({ table: "", op: "rpc", rpcName: name, rpcArgs: args, filters: [] }),
      ),
  };

  return { client, state };
});

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: fakeAdmin.client,
}));

// Invoke the real handlers (with their real zod validators) without a
// running TanStack Start server: the mock builder returns a callable that
// validates the input and calls the handler directly.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    inputValidator: (validate: (raw: unknown) => unknown) => ({
      handler:
        (handle: (ctx: { data: unknown }) => unknown) =>
        async ({ data }: { data: unknown }) =>
          handle({ data: validate(data) }),
    }),
  }),
}));

import { startChat, submitInstantEstimate, submitLead } from "@/lib/leads.functions";

const LEAD_FORM = {
  name: "Maria Test",
  phone: "305-555-0134",
  email: "maria@example.com",
  address: "608 Mendoza Ave, Miami, FL 33134",
  service: "Tile roof",
  message: "Need a quote",
  source: "quote" as const,
  page: "/quote",
};

const CHAT_START = {
  name: "Maria Test",
  phone: "305-555-0134",
  email: "",
  message: "Hello, I need a roofer",
};

const ESTIMATE = {
  lead: {
    name: "Maria Test",
    phone: "305-555-0134",
    email: "maria@example.com",
    address: "608 Mendoza Ave, Miami, FL 33134",
    source: "quote" as const,
  },
  input: {
    category: "Shingle Roof" as const,
    sqft: 2000,
    county: "Miami-Dade" as const,
    timeline: "Within 30 days" as const,
    owner: true,
    language: "en" as const,
  },
};

function usesCompanyId(call: RecordedCall): boolean {
  return (
    call.filters.some((f) => f.column === "company_id") ||
    (call.selectCols ?? "").includes("company_id") ||
    (call.payload !== undefined && "company_id" in call.payload)
  );
}

/** The parked-migration database: company_id exists nowhere yet. */
function preMigration(call: RecordedCall): FakeResult {
  if (call.op === "rpc") return { data: null, error: null, count: null };
  if (call.table === "instant_roof_rates") return { data: RATE_ROW, error: null, count: null };
  if (call.table === "leads") {
    if (usesCompanyId(call)) {
      return {
        data: null,
        error: call.payload ? MISSING_ON_INSERT : MISSING_ON_FILTER,
        count: null,
      };
    }
    if (call.payload)
      return { data: { id: LEAD_ID, chat_token: CHAT_TOKEN }, error: null, count: null };
    return { data: null, error: null, count: fakeAdmin.state.recentCount };
  }
  if (call.table === "lead_messages") {
    if (call.payload && "company_id" in call.payload) {
      return { data: null, error: MISSING_ON_MESSAGE_INSERT, count: null };
    }
    return { data: null, error: null, count: null };
  }
  return { data: null, error: null, count: null };
}

/** The migrated database: company_id exists and is returned on the lead. */
function postMigration(call: RecordedCall): FakeResult {
  if (call.op === "rpc") return { data: null, error: null, count: null };
  if (call.table === "instant_roof_rates") return { data: RATE_ROW, error: null, count: null };
  if (call.table === "leads" && call.payload) {
    return {
      data: { id: LEAD_ID, chat_token: CHAT_TOKEN, company_id: COMPANY_ID },
      error: null,
      count: null,
    };
  }
  if (call.table === "leads")
    return { data: null, error: null, count: fakeAdmin.state.recentCount };
  return { data: null, error: null, count: null };
}

function leadsCalls(op: RecordedCall["op"]) {
  return fakeAdmin.state.calls.filter((c) => c.table === "leads" && c.op === op);
}

beforeEach(() => {
  process.env["CRM_PUBLIC_COMPANY_ID"] = COMPANY_ID;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env["CRM_PUBLIC_COMPANY_ID"];
  vi.restoreAllMocks();
});

describe("submitLead schema tolerance", () => {
  it("retries the insert without company_id on the pre-migration schema", async () => {
    fakeAdmin.state.reset(preMigration);
    await expect(submitLead({ data: LEAD_FORM })).resolves.toEqual({ ok: true });

    const inserts = leadsCalls("insert");
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.payload).toMatchObject({ company_id: COMPANY_ID, name: LEAD_FORM.name });
    expect(inserts[1]?.payload).not.toHaveProperty("company_id");
    expect(inserts[1]?.payload).toMatchObject({
      name: LEAD_FORM.name,
      phone: LEAD_FORM.phone,
      email: LEAD_FORM.email,
      source: "quote",
    });
  });

  it("counts without the company filter when the column is missing", async () => {
    fakeAdmin.state.reset(preMigration);
    await submitLead({ data: LEAD_FORM });

    const counts = leadsCalls("select");
    expect(counts).toHaveLength(2);
    expect(counts[0]?.filters).toContainEqual({
      kind: "eq",
      column: "company_id",
      value: COMPANY_ID,
    });
    expect(counts[1]?.filters.some((f) => f.column === "company_id")).toBe(false);
    expect(counts[1]?.filters.some((f) => f.kind === "gte" && f.column === "created_at")).toBe(
      true,
    );
    expect(counts[1]?.filters.some((f) => f.kind === "or")).toBe(true);
  });

  it("still enforces the rate limit on the fallback count", async () => {
    fakeAdmin.state.reset(preMigration, 5);
    await expect(submitLead({ data: LEAD_FORM })).rejects.toThrow(/already received your request/i);
    expect(leadsCalls("insert")).toHaveLength(0);
  });

  it("uses company_id exactly once on the migrated schema", async () => {
    fakeAdmin.state.reset(postMigration);
    await expect(submitLead({ data: LEAD_FORM })).resolves.toEqual({ ok: true });

    const counts = leadsCalls("select");
    expect(counts).toHaveLength(1);
    expect(counts[0]?.filters).toContainEqual({
      kind: "eq",
      column: "company_id",
      value: COMPANY_ID,
    });
    const inserts = leadsCalls("insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.payload).toMatchObject({ company_id: COMPANY_ID });
  });

  it("does not retry on unrelated insert errors", async () => {
    fakeAdmin.state.reset((call) => {
      if (call.table === "leads" && call.payload) {
        return {
          data: null,
          error: { code: "23505", message: "duplicate key value violates unique constraint" },
          count: null,
        };
      }
      return postMigration(call);
    });
    await expect(submitLead({ data: LEAD_FORM })).rejects.toThrow(/something went wrong/i);
    expect(leadsCalls("insert")).toHaveLength(1);
  });

  it("does not fall back when a different column is missing", async () => {
    fakeAdmin.state.reset((call) => {
      if (call.table === "leads" && !call.payload) {
        return {
          data: null,
          error: { code: "42703", message: "column leads.legacy_region does not exist" },
          count: null,
        };
      }
      return postMigration(call);
    });
    await expect(submitLead({ data: LEAD_FORM })).rejects.toThrow(/could not verify your request/i);
    expect(leadsCalls("select")).toHaveLength(1);
    expect(leadsCalls("insert")).toHaveLength(0);
  });

  it("does not fall back for a schema-cache miss on a different column", async () => {
    fakeAdmin.state.reset((call) => {
      if (call.table === "leads" && call.payload) {
        return {
          data: null,
          error: {
            code: "PGRST204",
            message: "Could not find the 'region' column of 'leads' in the schema cache",
          },
          count: null,
        };
      }
      return postMigration(call);
    });
    await expect(submitLead({ data: LEAD_FORM })).rejects.toThrow(/something went wrong/i);
    expect(leadsCalls("insert")).toHaveLength(1);
  });
});

describe("startChat schema tolerance", () => {
  it("retries without company_id and omits it from the first message pre-migration", async () => {
    fakeAdmin.state.reset(preMigration);
    await expect(startChat({ data: CHAT_START })).resolves.toEqual({
      leadId: LEAD_ID,
      token: CHAT_TOKEN,
    });

    const inserts = leadsCalls("insert");
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.payload).toMatchObject({ company_id: COMPANY_ID, source: "chat" });
    expect(inserts[0]?.selectCols).toBe("id, chat_token, company_id");
    expect(inserts[1]?.payload).not.toHaveProperty("company_id");
    expect(inserts[1]?.selectCols).toBe("id, chat_token");

    const messages = fakeAdmin.state.calls.filter((c) => c.table === "lead_messages");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.payload).toMatchObject({ lead_id: LEAD_ID, sender: "customer" });
    expect(messages[0]?.payload).not.toHaveProperty("company_id");
  });

  it("keeps company_id everywhere on the migrated schema", async () => {
    fakeAdmin.state.reset(postMigration);
    await expect(startChat({ data: CHAT_START })).resolves.toEqual({
      leadId: LEAD_ID,
      token: CHAT_TOKEN,
    });

    const inserts = leadsCalls("insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.payload).toMatchObject({ company_id: COMPANY_ID });
    expect(inserts[0]?.selectCols).toBe("id, chat_token, company_id");

    const messages = fakeAdmin.state.calls.filter((c) => c.table === "lead_messages");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.payload).toMatchObject({ lead_id: LEAD_ID, company_id: COMPANY_ID });
  });

  it("does not retry on unrelated insert errors", async () => {
    fakeAdmin.state.reset((call) => {
      if (call.table === "leads" && call.payload) {
        return {
          data: null,
          error: { code: "42501", message: "new row violates row-level security policy" },
          count: null,
        };
      }
      return postMigration(call);
    });
    await expect(startChat({ data: CHAT_START })).rejects.toThrow(/chat is unavailable/i);
    expect(leadsCalls("insert")).toHaveLength(1);
    expect(fakeAdmin.state.calls.filter((c) => c.table === "lead_messages")).toHaveLength(0);
  });
});

describe("submitInstantEstimate schema tolerance", () => {
  it("works pre-migration through the rate-limit fallback alone", async () => {
    fakeAdmin.state.reset(preMigration);
    await expect(submitInstantEstimate({ data: ESTIMATE })).resolves.toEqual({
      range: { low: 1000000, high: 1400000 },
    });

    // The rate-limit count fell back (two leads selects, second unscoped)…
    const counts = leadsCalls("select");
    expect(counts).toHaveLength(2);
    expect(counts[1]?.filters.some((f) => f.column === "company_id")).toBe(false);
    // …and the capture RPC still receives company_id in p_lead, which the
    // live RPC ignores — no leads insert is attempted on this path.
    const rpc = fakeAdmin.state.calls.find((c) => c.op === "rpc");
    expect(rpc?.rpcName).toBe("capture_instant_roof_lead");
    expect((rpc?.rpcArgs?.["p_lead"] as Record<string, unknown>)?.["company_id"]).toBe(COMPANY_ID);
    expect(leadsCalls("insert")).toHaveLength(0);
  });
});

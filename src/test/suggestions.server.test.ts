import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createSuggestionRecord,
  isPlatformReviewer,
  listSuggestionBoard,
  setSuggestionStatus,
  toggleSuggestionVote,
} from "@/lib/suggestions.server";

// The suggestions board core, with the database faked. The pins are
// the feature's hard rules: the board is shared across companies
// (that visibility is the demand signal), a vote always records the
// VOTER's own company, nobody votes on their own suggestion, and
// status changes belong to the platform operator's owner/admin
// members only — a roofing company's own owner cannot set one.

type Row = Record<string, unknown>;

class FakeQuery {
  private filters: Array<(r: Row) => boolean> = [];
  private patch: Row | null = null;
  private mode: "select" | "insert" | "update" | "delete" = "select";
  private inserted: Row | null = null;
  private insertError: { code: string; message: string } | null = null;
  private sortSpec: { col: string; ascending: boolean } | null = null;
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
  order(col: string, opts?: { ascending?: boolean }): this {
    this.sortSpec = { col, ascending: opts?.ascending ?? true };
    return this;
  }
  insert(row: Row): this {
    this.mode = "insert";
    const rows = (this.store.tables[this.table] ??= []);
    if (
      this.table === "crm_suggestion_votes" &&
      rows.some(
        (r) => r["suggestion_id"] === row["suggestion_id"] && r["user_id"] === row["user_id"],
      )
    ) {
      this.insertError = { code: "23505", message: "duplicate key" };
      return this;
    }
    // Model the column defaults the real database applies on insert
    // (migration 0114: crm_suggestions.status defaults to 'new').
    const defaults: Row =
      this.table === "crm_suggestions" ? { status: "new", status_updated_at: null } : {};
    this.inserted = {
      id: `row-${Math.random().toString(36).slice(2)}`,
      created_at: "2026-12-07T12:00:00Z",
      ...defaults,
      ...row,
    };
    rows.push(this.inserted);
    return this;
  }
  update(patch: Row): this {
    this.mode = "update";
    this.patch = patch;
    return this;
  }
  delete(): this {
    this.mode = "delete";
    return this;
  }
  private execute(): { data: Row[]; error: { code: string; message: string } | null } {
    if (this.insertError) return { data: [], error: this.insertError };
    const rows = this.store.tables[this.table] ?? [];
    if (this.mode === "insert") return { data: [this.inserted as Row], error: null };
    const matched = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.mode === "update" && this.patch) {
      for (const row of matched) Object.assign(row, this.patch);
      return { data: matched, error: null };
    }
    if (this.mode === "delete") {
      this.store.tables[this.table] = rows.filter((r) => !matched.includes(r));
      return { data: [], error: null };
    }
    const sorted = this.sortSpec
      ? [...matched].sort((a, b) => {
          const av = String(a[this.sortSpec!.col]);
          const bv = String(b[this.sortSpec!.col]);
          return this.sortSpec!.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
        })
      : matched;
    return { data: sorted, error: null };
  }
  async maybeSingle(): Promise<{ data: Row | null; error: null }> {
    const { data } = this.execute();
    return { data: data[0] ?? null, error: null };
  }
  async single(): Promise<{ data: Row | null; error: { message: string } | null }> {
    const { data, error } = this.execute();
    if (error) return { data: null, error };
    return { data: data[0] ?? null, error: data[0] ? null : { message: "no rows" } };
  }
  then<T>(resolve: (value: { data: Row[]; error: null }) => T): Promise<T> {
    return Promise.resolve(resolve(this.execute() as { data: Row[]; error: null }));
  }
}

class FakeStore {
  tables: Record<string, Row[]> = {};
  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }
}

const PLATFORM = "co-platform";
const ACME = "co-acme";
const BETA = "co-beta";
const FREDY = "user-fredy";
const PLATFORM_OFFICE = "user-pdesk";
const ACME_OWNER = "user-acme";
const BETA_SALES = "user-beta";

function seededStore(): FakeStore {
  const store = new FakeStore();
  store.tables["crm_companies"] = [
    { id: PLATFORM, name: "Roofer Masters", slug: "roofer-masters" },
    { id: ACME, name: "Acme Roofing", slug: "acme-roofing" },
    { id: BETA, name: "Beta Roofing", slug: "beta-roofing" },
  ];
  store.tables["crm_company_memberships"] = [
    { company_id: PLATFORM, user_id: FREDY, role: "owner" },
    { company_id: PLATFORM, user_id: PLATFORM_OFFICE, role: "office" },
    { company_id: ACME, user_id: ACME_OWNER, role: "owner" },
    { company_id: BETA, user_id: BETA_SALES, role: "sales" },
  ];
  store.tables["crm_suggestions"] = [];
  store.tables["crm_suggestion_votes"] = [];
  return store;
}

function client(store: FakeStore): SupabaseClient {
  return store as unknown as SupabaseClient;
}

async function acmeSuggestion(store: FakeStore): Promise<string> {
  const row = await createSuggestionRecord(client(store), ACME_OWNER, {
    title: "Add a customer map",
    body: "Seeing every customer on one map would help route planning.",
    kind: "feature",
  });
  return row.id;
}

describe("createSuggestionRecord", () => {
  it("posts under the caller's own resolved company", async () => {
    const store = seededStore();
    const row = await createSuggestionRecord(client(store), ACME_OWNER, {
      title: "Add a customer map",
      body: "",
      kind: "feature",
    });
    expect(row.companyId).toBe(ACME);
    expect(row.companyName).toBe("Acme Roofing");
    expect(row.viewerOwns).toBe(true);
    expect(row.status).toBe("new");
    expect(store.tables["crm_suggestions"]).toHaveLength(1);
    expect(store.tables["crm_suggestions"]![0]).toMatchObject({
      company_id: ACME,
      author_user_id: ACME_OWNER,
    });
  });

  it("rejects an invalid suggestion before touching the database", async () => {
    const store = seededStore();
    await expect(
      createSuggestionRecord(client(store), ACME_OWNER, { title: "ab", body: "", kind: "feature" }),
    ).rejects.toThrow(/at least 3 characters/);
    expect(store.tables["crm_suggestions"]).toHaveLength(0);
  });

  it("refuses a caller with no company membership", async () => {
    const store = seededStore();
    await expect(
      createSuggestionRecord(client(store), "user-nobody", {
        title: "A fine title",
        body: "",
        kind: "feature",
      }),
    ).rejects.toThrow(/resolve your company/);
  });
});

describe("listSuggestionBoard — the shared board", () => {
  it("shows another company's suggestion to a member, with its company name and vote count", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    await toggleSuggestionVote(client(store), BETA_SALES, id);
    await toggleSuggestionVote(client(store), FREDY, id);

    const board = await listSuggestionBoard(client(store), BETA_SALES);
    expect(board.rows).toHaveLength(1);
    expect(board.rows[0]).toMatchObject({
      id,
      companyName: "Acme Roofing",
      voteCount: 2,
      viewerVoted: true,
      viewerOwns: false,
    });
    expect(board.isPlatformReviewer).toBe(false);
  });

  it("never exposes who voted — rows carry counts and flags, not voter lists", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    await toggleSuggestionVote(client(store), BETA_SALES, id);
    const board = await listSuggestionBoard(client(store), ACME_OWNER);
    const row = board.rows[0]!;
    expect(Object.keys(row).sort()).toEqual(
      [
        "authorUserId",
        "body",
        "companyId",
        "companyName",
        "createdAt",
        "id",
        "kind",
        "status",
        "title",
        "voteCount",
        "viewerOwns",
        "viewerVoted",
      ].sort(),
    );
    expect(JSON.stringify(row)).not.toContain(BETA_SALES);
  });

  it("flags the platform reviewer for the platform company's owner only", async () => {
    const store = seededStore();
    expect(await isPlatformReviewer(client(store), FREDY)).toBe(true);
    expect(await isPlatformReviewer(client(store), PLATFORM_OFFICE)).toBe(false);
    expect(await isPlatformReviewer(client(store), ACME_OWNER)).toBe(false);
    const board = await listSuggestionBoard(client(store), FREDY);
    expect(board.isPlatformReviewer).toBe(true);
  });

  it("refuses a signed-in user with no company at all", async () => {
    const store = seededStore();
    await expect(listSuggestionBoard(client(store), "user-nobody")).rejects.toThrow(
      /resolve your company/,
    );
  });
});

describe("toggleSuggestionVote", () => {
  it("records the vote under the VOTER's company and toggles back off", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    const first = await toggleSuggestionVote(client(store), BETA_SALES, id);
    expect(first).toEqual({ suggestionId: id, voted: true, voteCount: 1 });
    expect(store.tables["crm_suggestion_votes"]).toHaveLength(1);
    expect(store.tables["crm_suggestion_votes"]![0]).toMatchObject({
      suggestion_id: id,
      company_id: BETA,
      user_id: BETA_SALES,
    });
    const second = await toggleSuggestionVote(client(store), BETA_SALES, id);
    expect(second).toEqual({ suggestionId: id, voted: false, voteCount: 0 });
    expect(store.tables["crm_suggestion_votes"]).toHaveLength(0);
  });

  it("refuses a self-vote and records nothing", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    await expect(toggleSuggestionVote(client(store), ACME_OWNER, id)).rejects.toThrow(
      /your own suggestion/,
    );
    expect(store.tables["crm_suggestion_votes"]).toHaveLength(0);
  });
});

describe("setSuggestionStatus — platform owner only", () => {
  it("lets the platform company's owner set a status", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    const result = await setSuggestionStatus(client(store), FREDY, id, "planned");
    expect(result).toEqual({ suggestionId: id, status: "planned" });
    expect(store.tables["crm_suggestions"]![0]).toMatchObject({ status: "planned" });
    expect(store.tables["crm_suggestions"]![0]!["status_updated_at"]).toBeTruthy();
  });

  it("refuses a roofing company's own owner — they are not the platform", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    await expect(setSuggestionStatus(client(store), ACME_OWNER, id, "built")).rejects.toThrow(
      /Roofer Masters team/,
    );
    expect(store.tables["crm_suggestions"]![0]).toMatchObject({ status: "new" });
  });

  it("refuses a platform-company member who is not owner/admin", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    await expect(setSuggestionStatus(client(store), PLATFORM_OFFICE, id, "built")).rejects.toThrow(
      /Roofer Masters team/,
    );
  });

  it("rejects an unknown status before any gating", async () => {
    const store = seededStore();
    const id = await acmeSuggestion(store);
    await expect(setSuggestionStatus(client(store), FREDY, id, "shipped")).rejects.toThrow(
      /valid status/,
    );
  });
});

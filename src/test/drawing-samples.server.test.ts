import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deleteDrawingSample,
  listDrawingSamples,
  saveDrawingSample,
} from "@/lib/drawing-samples.server";
import type { DrawingSampleSaveInput, SampleStroke } from "@/lib/drawing-samples";

// The drawing-samples core, with the database faked. The pins are
// the feature's hard rules: a sample always records the SAVER's own
// company (resolved from membership, never from input), the
// property — and the report, when named — must belong to that
// company, writes require a drawing-edit role, and no code path
// here can touch another company's sample.

type Row = Record<string, unknown>;

class FakeQuery {
  private filters: Array<(r: Row) => boolean> = [];
  private mode: "select" | "insert" | "delete" = "select";
  private inserted: Row | null = null;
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
    this.inserted = {
      id: "sample-new",
      created_at: "2026-12-08T12:00:00Z",
      ...row,
    };
    (this.store.tables[this.table] ??= []).push(this.inserted);
    return this;
  }
  delete(): this {
    this.mode = "delete";
    return this;
  }
  private matching(): Row[] {
    let rows = [...((this.store.tables[this.table] ??= []) as Row[])];
    for (const filter of this.filters) rows = rows.filter(filter);
    if (this.sortSpec) {
      const { col, ascending } = this.sortSpec;
      rows.sort((a, b) =>
        ascending
          ? String(a[col]) < String(b[col])
            ? -1
            : 1
          : String(a[col]) > String(b[col])
            ? -1
            : 1,
      );
    }
    return rows;
  }
  maybeSingle(): Promise<{ data: Row | null; error: null }> {
    return Promise.resolve({ data: this.matching()[0] ?? null, error: null });
  }
  single(): Promise<{ data: Row | null; error: null }> {
    if (this.mode === "insert") return Promise.resolve({ data: this.inserted, error: null });
    return Promise.resolve({ data: this.matching()[0] ?? null, error: null });
  }
  then<TResult>(
    resolve: (value: { data: Row[] | null; error: null }) => TResult,
  ): Promise<TResult> {
    if (this.mode === "delete") {
      const doomed = new Set(this.matching());
      this.store.tables[this.table] = (this.store.tables[this.table] ?? []).filter(
        (r) => !doomed.has(r as Row),
      );
      return Promise.resolve(resolve({ data: null, error: null }));
    }
    return Promise.resolve(resolve({ data: this.matching(), error: null }));
  }
}

class FakeStore {
  tables: Record<string, Row[]> = {};
  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }
}

const COMPANY_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const COMPANY_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const USER = "user-1";
const PROPERTY_A = "11111111-0000-4000-8000-000000000001";
const PROPERTY_B = "22222222-0000-4000-8000-000000000002";
const REPORT_A = "33333333-0000-4000-8000-000000000003";
const DRAWING_A = "44444444-0000-4000-8000-000000000004";

const strokes: SampleStroke[] = [
  {
    id: "s1",
    type: "ridge",
    tool: "segment",
    points: [
      { x: 0, z: 15 },
      { x: 40, z: 15 },
    ],
  },
  {
    id: "s2",
    type: "step",
    tool: "freehand",
    points: [
      { x: 5, z: 5 },
      { x: 8, z: 9 },
    ],
  },
];

function makeStore(role = "owner"): FakeStore {
  const store = new FakeStore();
  store.tables["crm_company_memberships"] = [{ company_id: COMPANY_A, user_id: USER, role }];
  store.tables["crm_properties"] = [
    { id: PROPERTY_A, company_id: COMPANY_A },
    { id: PROPERTY_B, company_id: COMPANY_B },
  ];
  store.tables["roof_report_orders"] = [{ id: REPORT_A, property_id: PROPERTY_A }];
  store.tables["crm_drawing_samples"] = [];
  return store;
}

function client(store: FakeStore): SupabaseClient {
  return store as unknown as SupabaseClient;
}

const saveInput: DrawingSampleSaveInput = {
  property_id: PROPERTY_A,
  report_order_id: REPORT_A,
  source_drawing_id: DRAWING_A,
  name: "Sample — Dec 8, 2026, 7:45 AM",
  strokes,
};

describe("drawing samples server core", () => {
  it("saves a sample under the caller's own company and returns it parsed", async () => {
    const store = makeStore();
    const saved = await saveDrawingSample(client(store), USER, saveInput);
    expect(saved.name).toBe(saveInput.name);
    expect(saved.strokes).toEqual(strokes);
    const rows = store.tables["crm_drawing_samples"]!;
    expect(rows).toHaveLength(1);
    expect(rows[0]!["company_id"]).toBe(COMPANY_A);
    expect(rows[0]!["created_by"]).toBe(USER);
    expect(rows[0]!["report_order_id"]).toBe(REPORT_A);
  });

  it("refuses a property that belongs to another company", async () => {
    const store = makeStore();
    await expect(
      saveDrawingSample(client(store), USER, { ...saveInput, property_id: PROPERTY_B }),
    ).rejects.toThrow(/does not belong to your company/);
    expect(store.tables["crm_drawing_samples"]).toHaveLength(0);
  });

  it("refuses a report that sits on a different property", async () => {
    const store = makeStore();
    store.tables["roof_report_orders"] = [{ id: REPORT_A, property_id: PROPERTY_B }];
    // Property check runs first on PROPERTY_A (fine), then the
    // report's property mismatch must refuse the save.
    await expect(saveDrawingSample(client(store), USER, saveInput)).rejects.toThrow(
      /does not belong to this property/,
    );
  });

  it("refuses writes from a role that cannot edit drawings", async () => {
    const store = makeStore("crew");
    await expect(saveDrawingSample(client(store), USER, saveInput)).rejects.toThrow(
      /does not have permission/,
    );
    await expect(deleteDrawingSample(client(store), USER, "whatever")).rejects.toThrow(
      /does not have permission/,
    );
  });

  it("lists only the named measurement's samples, newest first", async () => {
    const store = makeStore();
    store.tables["crm_drawing_samples"] = [
      {
        id: "s-old",
        company_id: COMPANY_A,
        report_order_id: REPORT_A,
        name: "Older",
        strokes,
        created_at: "2026-12-07T10:00:00Z",
      },
      {
        id: "s-new",
        company_id: COMPANY_A,
        report_order_id: REPORT_A,
        name: "Newer",
        strokes,
        created_at: "2026-12-08T10:00:00Z",
      },
      {
        id: "s-other-report",
        company_id: COMPANY_A,
        report_order_id: "99999999-0000-4000-8000-000000000009",
        name: "Other measurement",
        strokes,
        created_at: "2026-12-08T11:00:00Z",
      },
    ];
    const listed = await listDrawingSamples(client(store), USER, REPORT_A);
    expect(listed.map((sample) => sample.id)).toEqual(["s-new", "s-old"]);
    expect(listed[0]!.strokes).toEqual(strokes);
  });

  it("refuses to list samples for another company's measurement", async () => {
    const store = makeStore();
    store.tables["roof_report_orders"] = [{ id: REPORT_A, property_id: PROPERTY_B }];
    await expect(listDrawingSamples(client(store), USER, REPORT_A)).rejects.toThrow(
      /does not belong to your company/,
    );
  });

  it("deletes its own company's sample and refuses another company's", async () => {
    const store = makeStore();
    store.tables["crm_drawing_samples"] = [
      {
        id: "mine",
        company_id: COMPANY_A,
        name: "Mine",
        strokes,
        created_at: "2026-12-08T10:00:00Z",
      },
      {
        id: "theirs",
        company_id: COMPANY_B,
        name: "Theirs",
        strokes,
        created_at: "2026-12-08T10:00:00Z",
      },
    ];
    await expect(deleteDrawingSample(client(store), USER, "theirs")).rejects.toThrow(
      /does not belong to your company/,
    );
    expect(store.tables["crm_drawing_samples"]).toHaveLength(2);
    await expect(deleteDrawingSample(client(store), USER, "mine")).resolves.toEqual({ ok: true });
    expect(store.tables["crm_drawing_samples"]!.map((r) => r["id"])).toEqual(["theirs"]);
  });
});

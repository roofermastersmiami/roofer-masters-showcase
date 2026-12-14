import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseFinishState, runFinisherTick, type FinisherOrderRow } from "@/lib/server-finisher";
import { convertAnalysisResult } from "@/lib/finish-core";
import { drawingSchema } from "@/lib/roof-geometry";

// The PDF generator is stubbed to fixed bytes (the real generator
// is covered by roof-drawing-pdf.test.ts); the aerial fetch is
// stubbed to "no aerial" so the server photo collector runs its
// no-imagery path without network.
vi.mock("@/lib/roof-drawing-pdf", () => ({
  roofDrawingPdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
}));
vi.mock("@/lib/report-aerial.server", () => ({
  fetchReportAerialImage: vi.fn(async () => ({ error: "no aerial", stage: "test" })),
}));

const FIXTURE = JSON.parse(
  readFileSync(resolve(process.cwd(), "src/test/fixtures/maria-post5j-payload.json"), "utf8"),
);

// The result half of a live production job envelope captured
// 2026-12-14: its scope_review carries an analysis-level item
// with facet_id: null — the payload shape behind the result-save
// defect (the completed job polled as "no job" and never saved).
const LIVE_NULL_FACET_RESULT = (
  JSON.parse(
    readFileSync(
      resolve(process.cwd(), "src/test/fixtures/completed-job-null-facet-scope-review.json"),
      "utf8",
    ),
  ) as { result: unknown }
).result;

const COMPANY_ID = "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1";
const PROPERTY_ID = "33333333-3333-4333-8333-333333333333";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const DRAWING_ID = "22222222-2222-4222-8222-222222222222";

/** This repo's jsdom Blob has no arrayBuffer()/text() — FileReader
 * is the way to read one here. Real browsers have arrayBuffer, so
 * production code is untouched; only the fake bridges the gap. */
async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Blob read failed"));
    reader.readAsArrayBuffer(blob);
  });
  return new Uint8Array(buf);
}

type Row = Record<string, unknown>;

/** A minimal in-memory Supabase client covering exactly the query
 * shapes the tick uses (chained filters, conditional updates,
 * inserts, deletes, storage). */
class FakeQuery {
  private filters: Array<(r: Row) => boolean> = [];
  private patch: Row | null = null;
  private isInsert = false;
  private insertRow: Row | null = null;
  private isDeleteOp = false;
  private orderSpec: { col: string; asc: boolean; nullsFirst: boolean | undefined } | null = null;
  private limitN: number | null = null;

  constructor(
    private store: FakeStore,
    private table: string,
  ) {}

  private get rows(): Row[] {
    return this.store.tables[this.table] ?? [];
  }

  select(): this {
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] === val);
    return this;
  }
  neq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] !== val);
    return this;
  }
  is(col: string, val: unknown): this {
    this.filters.push((r) => (val === null ? r[col] == null : r[col] === val));
    return this;
  }
  not(col: string, op: string, val: unknown): this {
    this.filters.push((r) => (op === "is" ? r[col] !== val : true));
    return this;
  }
  or(cond: string): this {
    const clauses = cond.split(",").map((clause) => {
      const m = clause.match(/^([\w]+)\.(is\.null|lte\.)(.*)$/);
      if (!m) return () => false;
      const [, col, op, rest] = m as [string, string, string, string];
      if (op === "is.null") return (r: Row) => r[col] == null;
      return (r: Row) => typeof r[col] === "string" && (r[col] as string) <= rest;
    });
    this.filters.push((r) => clauses.some((c) => c(r)));
    return this;
  }
  order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean }): this {
    this.orderSpec = { col, asc: opts.ascending ?? true, nullsFirst: opts.nullsFirst };
    return this;
  }
  limit(n: number): this {
    this.limitN = n;
    return this;
  }
  update(patch: Row): this {
    this.patch = patch;
    return this;
  }
  insert(row: Row): this {
    this.isInsert = true;
    this.insertRow = { ...row };
    return this;
  }
  delete(): this {
    this.isDeleteOp = true;
    return this;
  }

  private matched(): Row[] {
    let out = this.rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.orderSpec) {
      const { col, asc, nullsFirst } = this.orderSpec;
      out = [...out].sort((a, b) => {
        const av = a[col];
        const bv = b[col];
        if (av == null && bv == null) return 0;
        if (av == null) return nullsFirst ? -1 : 1;
        if (bv == null) return nullsFirst ? 1 : -1;
        if (av < bv) return asc ? -1 : 1;
        if (av > bv) return asc ? 1 : -1;
        return 0;
      });
    }
    if (this.limitN != null) out = out.slice(0, this.limitN);
    return out;
  }

  private isWrite(): boolean {
    return this.patch !== null || this.isInsert || this.isDeleteOp;
  }

  private applyWrite(): Row[] {
    if (this.isInsert && this.insertRow) {
      const row = { ...this.insertRow };
      // Production ids are UUIDs — the tick's PDF-path check
      // rejects anything else, so generate a UUID-shaped id.
      if (!row["id"])
        row["id"] = `10000000-0000-4000-8000-${String(++this.store.seq).padStart(12, "0")}`;
      this.rows.push(row);
      return [row];
    }
    const targets = this.matched();
    if (this.patch) for (const r of targets) Object.assign(r, this.patch);
    if (this.isDeleteOp) {
      this.store.tables[this.table] = this.rows.filter((r) => !targets.includes(r));
    }
    return targets;
  }

  async maybeSingle(): Promise<{ data: Row | null; error: null }> {
    const rows = this.isWrite() ? this.applyWrite() : this.matched();
    return { data: rows[0] ?? null, error: null };
  }

  async single(): Promise<{ data: Row | null; error: Error | null }> {
    const rows = this.isWrite() ? this.applyWrite() : this.matched();
    if (!rows[0]) return { data: null, error: new Error("No rows") };
    return { data: rows[0], error: null };
  }

  then(
    onFulfilled: (v: { data: Row[]; error: null }) => unknown,
    onRejected?: (e: unknown) => unknown,
  ): Promise<unknown> {
    const rows = this.isWrite() ? this.applyWrite() : this.matched();
    return Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected);
  }
}

class FakeStore {
  tables: Record<string, Row[]> = {};
  storageFiles = new Map<string, Uint8Array>();
  seq = 0;

  from(table: string): FakeQuery {
    if (!this.tables[table]) this.tables[table] = [];
    return new FakeQuery(this, table);
  }

  get storage() {
    return {
      from: (bucket: string) => ({
        download: async (path: string) => {
          const bytes = this.storageFiles.get(`${bucket}/${path}`);
          if (!bytes) return { data: null, error: new Error("not found") };
          const blob = new Blob([Uint8Array.from(bytes)]);
          if (typeof blob.arrayBuffer !== "function") {
            Object.defineProperty(blob, "arrayBuffer", {
              value: async () => (await blobToBytes(blob)).buffer as ArrayBuffer,
            });
          }
          return { data: blob, error: null };
        },
        list: async (folder: string, opts?: { search?: string }) => {
          const names = [...this.storageFiles.keys()]
            .filter((k) => k.startsWith(`${bucket}/${folder}/`))
            .map((k) => k.split("/").pop()!);
          const search = opts?.search;
          const filtered = search ? names.filter((n) => n.includes(search)) : names;
          return { data: filtered.map((name) => ({ name })), error: null };
        },
        upload: async (path: string, body: Blob | Uint8Array | ArrayBuffer) => {
          const bytes =
            body instanceof Uint8Array
              ? body
              : body instanceof ArrayBuffer
                ? new Uint8Array(body)
                : await blobToBytes(body);
          this.storageFiles.set(`${bucket}/${path}`, bytes);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) this.storageFiles.delete(`${bucket}/${p}`);
          return { data: [], error: null };
        },
      }),
    };
  }
}

function makeOrder(overrides: Partial<Row> = {}): Row {
  return {
    id: ORDER_ID,
    company_id: COMPANY_ID,
    property_id: PROPERTY_ID,
    customer_id: null,
    title: "Roof measurement report",
    address: "1 Test Way, Miami, FL 33101",
    notes: null,
    status: "requested",
    provider: "manual",
    provider_reference: null,
    drawing_id: null,
    file_path: null,
    customer_phone: null,
    customer_email: null,
    created_at: "2026-12-05T13:30:00.000Z",
    updated_at: "2026-12-05T13:30:00.000Z",
    finish_claimed_at: null,
    finish_state: {},
    refresh_state: "current",
    refresh_note: null,
    refresh_attempted_at: null,
    refresh_measurement_version: 3,
    refresh_claimed_at: null,
    refresh_generation: 2,
    ...overrides,
  };
}

function convertedFixtureDrawing() {
  const converted = convertAnalysisResult(FIXTURE);
  if (converted.kind !== "drawing") throw new Error("Fixture did not convert");
  return converted.drawing;
}

type JobState = {
  status: "queued" | "running" | "complete" | "failed";
  stage?: string | null;
  detail?: string | null;
  download_fraction?: number | null;
  result?: unknown;
  error?: string | null;
  error_status?: number | null;
  error_detail?: unknown;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("server-side finisher tick", () => {
  let store: FakeStore;
  let jobCounter: number;
  let jobStates: Record<string, JobState>;
  let fetchCalls: string[];

  beforeEach(() => {
    store = new FakeStore();
    jobCounter = 0;
    jobStates = {};
    fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: { method?: string }) => {
        const u = String(url);
        fetchCalls.push(`${init?.method ?? "GET"} ${u}`);
        if (u.endsWith("/v1/roof/analyze/jobs") && (init?.method ?? "GET") === "POST") {
          jobCounter += 1;
          const jobId = `job-${jobCounter}`;
          // A test may preset this job's scripted state before the
          // tick submits it; never clobber a preset.
          if (!jobStates[jobId]) jobStates[jobId] = { status: "queued", stage: "queued" };
          return jsonResponse(202, { job_id: jobId });
        }
        const m = u.match(/\/v1\/roof\/analyze\/jobs\/([^/?]+)/);
        if (m) {
          const job = jobStates[m[1]!];
          if (!job) return jsonResponse(404, { detail: "job_not_found" });
          return jsonResponse(200, { job_id: m[1], ...job });
        }
        return jsonResponse(404, {});
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function orderRow(id: string): Row {
    const row = store.tables["roof_report_orders"]?.find((r) => r["id"] === id);
    if (!row) throw new Error(`Order ${id} missing from the fake store`);
    return row;
  }

  it("submits an unsubmitted order on one tick and finishes it on the next, with no browser session", async () => {
    store.tables["roof_report_orders"] = [makeOrder()];
    jobStates["job-1"] = { status: "complete", result: FIXTURE };

    const first = await runFinisherTick({ db: store as never });
    expect(first.pending).toContain(ORDER_ID);
    expect(first.finished).toEqual([]);
    expect(orderRow(ORDER_ID)["provider_reference"]).toBe("job-1");
    expect(parseFinishState(orderRow(ORDER_ID)["finish_state"]).progress_key).toBe("queued");

    const second = await runFinisherTick({ db: store as never });
    expect(second.finished).toContain(ORDER_ID);
    const row = orderRow(ORDER_ID);
    expect(row["status"]).toBe("received");
    expect(typeof row["file_path"]).toBe("string");
    expect(String(row["file_path"])).toMatch(
      /^roof-report\/11111111-1111-4111-8111-111111111111\//,
    );
    expect(typeof row["drawing_id"]).toBe("string");
    const drawings = store.tables["roof_drawings"] ?? [];
    expect(drawings).toHaveLength(1);
    const saved = drawingSchema.parse(drawings[0]!["geometry"]);
    expect(saved.planes).toHaveLength(5);
    // The PDF the tick generated is on file in storage.
    const pdfPath = String(row["file_path"]);
    expect(store.storageFiles.has(`roofing-proposals/${pdfPath}`)).toBe(true);
  });

  it("finishes an order whose completed job carries an analysis-level scope-review item", async () => {
    // Regression (2026-12-14): the stored job already completed on
    // the service with a result whose scope_review includes a
    // facet_id: null item. Before the fix the poll's whole-envelope
    // parse failed on that one item, the tick read the job as
    // unparsable forever, and the finished measurement never
    // saved — reopening the report re-measured from 0%.
    store.tables["roof_report_orders"] = [makeOrder({ provider_reference: "job-1" })];
    jobStates["job-1"] = { status: "complete", result: LIVE_NULL_FACET_RESULT };

    const summary = await runFinisherTick({ db: store as never });
    expect(summary.finished).toContain(ORDER_ID);
    expect(summary.failed).toEqual([]);
    const row = orderRow(ORDER_ID);
    expect(row["status"]).toBe("received");
    expect(typeof row["file_path"]).toBe("string");
    const drawings = store.tables["roof_drawings"] ?? [];
    expect(drawings).toHaveLength(1);
    const saved = drawingSchema.parse(drawings[0]!["geometry"]);
    expect(saved.planes.length).toBeGreaterThan(0);
    // The advisory items survive the round trip, null facet and all.
    expect(saved.service_scope_review?.items).toHaveLength(2);
    expect(saved.service_scope_review?.items.some((item) => item.facet_id === null)).toBe(true);
  });

  it("stands down when another runner holds a fresh finish claim", async () => {
    store.tables["roof_report_orders"] = [
      makeOrder({ finish_claimed_at: new Date().toISOString() }),
    ];
    const summary = await runFinisherTick({ db: store as never });
    expect(summary.skipped).toContainEqual({ id: ORDER_ID, reason: "claimed" });
    expect(fetchCalls).toEqual([]);
    expect(orderRow(ORDER_ID)["provider_reference"]).toBeNull();
  });

  it("fails loudly after the retry budget and then stops auto-retrying", async () => {
    store.tables["roof_report_orders"] = [
      makeOrder({
        provider_reference: "job-1",
        finish_state: {
          failures: 2,
          progress_key: "queued",
          progress_at: new Date().toISOString(),
        },
      }),
    ];
    jobStates["job-1"] = {
      status: "failed",
      error: "USGS TNM product search failed: Server error '500'",
      error_status: 500,
    };
    const summary = await runFinisherTick({ db: store as never });
    expect(summary.failed).toHaveLength(1);
    const row = orderRow(ORDER_ID);
    expect(parseFinishState(row["finish_state"]).failures).toBe(3);
    expect(row["refresh_state"]).toBe("failed");
    expect(String(row["refresh_note"])).toContain("Automatic measurement stopped:");
    expect(String(row["refresh_note"])).toContain("government elevation service");

    // The next tick leaves the loud-failed order alone for the owner.
    const again = await runFinisherTick({ db: store as never });
    expect(again.failed).toEqual([]);
    expect(again.pending).not.toContain(ORDER_ID);
  });

  it("regenerates the PDF for an order whose drawing is saved but whose PDF is missing", async () => {
    const drawing = convertedFixtureDrawing();
    store.tables["roof_drawings"] = [
      {
        id: DRAWING_ID,
        property_id: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: drawing,
        revision: 1,
        parent_id: null,
        media: [],
        report_order_id: ORDER_ID,
      },
    ];
    store.tables["roof_report_orders"] = [makeOrder({ drawing_id: DRAWING_ID, file_path: null })];
    const summary = await runFinisherTick({ db: store as never });
    expect(summary.finished).toContain(ORDER_ID);
    expect(orderRow(ORDER_ID)["status"]).toBe("received");
    expect(orderRow(ORDER_ID)["file_path"]).toMatch(/\.pdf$/);
  });

  it("resubmits a job whose progress has been frozen past the stall window", async () => {
    const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    store.tables["roof_report_orders"] = [
      makeOrder({
        provider_reference: "job-1",
        finish_state: {
          progress_key: "Fitting roof planes|Fitting roof planes to the LiDAR points|0.5",
          progress_at: twentyMinutesAgo,
          job_started_at: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
        },
      }),
    ];
    jobStates["job-1"] = {
      status: "running",
      stage: "Fitting roof planes",
      detail: "Fitting roof planes to the LiDAR points",
      download_fraction: 0.5,
    };
    const summary = await runFinisherTick({ db: store as never });
    expect(summary.pending).toContain(ORDER_ID);
    // The stalled job was resubmitted as a fresh job: the resubmit
    // counter moved and a new submit went out. (The stub names
    // jobs sequentially per test, so this first POST in the test
    // is job-1 again — the resubmit is proven by the counter and
    // the POST, not by a different id.)
    expect(fetchCalls.some((c) => c.startsWith("POST"))).toBe(true);
    expect(parseFinishState(orderRow(ORDER_ID)["finish_state"]).resubmits).toBe(1);
  });

  it("runs a due refresh: starts it on one tick and completes it on the next", async () => {
    // A genuinely stale stored drawing: the pipeline stamp is
    // stripped (provenance falls back to the service-edge-lengths
    // branch — pipeline source, version 0), while the report
    // generation is already current so the planner picks a
    // re-measure instead of the cheap local redraw.
    const drawing = convertedFixtureDrawing();
    const staleDrawing = { ...drawing, pipeline: undefined };
    store.tables["roof_drawings"] = [
      {
        id: DRAWING_ID,
        property_id: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: staleDrawing,
        revision: 1,
        parent_id: null,
        media: [],
        report_order_id: ORDER_ID,
      },
    ];
    store.tables["roof_report_orders"] = [
      makeOrder({
        status: "received",
        drawing_id: DRAWING_ID,
        file_path: `roof-report/${ORDER_ID}/${DRAWING_ID}-old.pdf`,
        refresh_state: "current",
        refresh_measurement_version: 0,
        refresh_generation: 2,
      }),
    ];
    jobStates["job-1"] = { status: "complete", result: FIXTURE };

    const first = await runFinisherTick({ db: store as never });
    expect(first.pending).toContain(ORDER_ID);
    // The refresh lane cleared the stale finish job id and marked
    // its own lane before submitting. The clear is the column's
    // empty default — provider_reference is NOT NULL in the real
    // schema (migration 0019), so a NULL write throws there.
    expect(orderRow(ORDER_ID)["provider_reference"]).toBe("");
    expect(parseFinishState(orderRow(ORDER_ID)["finish_state"]).lane).toBe("refresh");

    const second = await runFinisherTick({ db: store as never });
    expect(second.pending).toContain(ORDER_ID);
    expect(orderRow(ORDER_ID)["provider_reference"]).toBe("job-1");

    const third = await runFinisherTick({ db: store as never });
    expect(third.refreshed).toContain(ORDER_ID);
    const row = orderRow(ORDER_ID);
    expect(row["refresh_state"]).toBe("current");
    expect(row["refresh_measurement_version"]).toBe(3);
  });

  it("resumes its own claimed refresh across ticks and completes it (the Miramar state)", async () => {
    // The exact state Miramar's report sat in on 2026-12-07: an
    // earlier tick claimed the refresh and reset the lane
    // (finish_state lane marker, provider_reference cleared),
    // then no attempt was ever recorded — refresh_attempted_at
    // still NULL under a fresh refresh claim. The tick must
    // resume its OWN refresh past its own claim instead of
    // standing down for the 6-hour claim window; in production
    // the pg_cron gate (migration 0101) is what keeps the ticks
    // coming while this state lasts.
    const drawing = convertedFixtureDrawing();
    const staleDrawing = { ...drawing, pipeline: undefined };
    store.tables["roof_drawings"] = [
      {
        id: DRAWING_ID,
        property_id: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: staleDrawing,
        revision: 1,
        parent_id: null,
        media: [],
        report_order_id: ORDER_ID,
      },
    ];
    store.tables["roof_report_orders"] = [
      makeOrder({
        status: "received",
        drawing_id: DRAWING_ID,
        file_path: `roof-report/${ORDER_ID}/${DRAWING_ID}-old.pdf`,
        refresh_state: "awaiting_pipeline",
        refresh_measurement_version: 2,
        refresh_generation: 2,
        refresh_attempted_at: null,
        refresh_claimed_at: new Date().toISOString(),
        provider_reference: "",
        finish_state: { lane: "refresh", resubmits: 0 },
      }),
    ];
    jobStates["job-1"] = { status: "complete", result: FIXTURE };

    const first = await runFinisherTick({ db: store as never });
    expect(first.pending).toContain(ORDER_ID);
    expect(first.skipped).not.toContainEqual({ id: ORDER_ID, reason: "no-refresh-due" });
    // The resumed refresh submitted its service job on this tick.
    expect(orderRow(ORDER_ID)["provider_reference"]).toBe("job-1");
    expect(parseFinishState(orderRow(ORDER_ID)["finish_state"]).progress_key).toBe("queued");

    const second = await runFinisherTick({ db: store as never });
    expect(second.refreshed).toContain(ORDER_ID);
    const row = orderRow(ORDER_ID);
    expect(row["refresh_state"]).toBe("current");
    expect(row["refresh_measurement_version"]).toBe(3);
    expect(row["refresh_attempted_at"]).not.toBeNull();
  });

  it("does not resume a refresh claimed by another session (no lane marker)", async () => {
    // A fresh claim WITHOUT the tick's lane marker belongs to
    // another session (the browser engine never writes
    // finish_state): the claim gate must keep applying, or two
    // runners would measure the same report at once.
    const drawing = convertedFixtureDrawing();
    const staleDrawing = { ...drawing, pipeline: undefined };
    store.tables["roof_drawings"] = [
      {
        id: DRAWING_ID,
        property_id: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: staleDrawing,
        revision: 1,
        parent_id: null,
        media: [],
        report_order_id: ORDER_ID,
      },
    ];
    store.tables["roof_report_orders"] = [
      makeOrder({
        status: "received",
        drawing_id: DRAWING_ID,
        file_path: `roof-report/${ORDER_ID}/${DRAWING_ID}-old.pdf`,
        refresh_state: "awaiting_pipeline",
        refresh_measurement_version: 2,
        refresh_generation: 2,
        refresh_attempted_at: null,
        refresh_claimed_at: new Date().toISOString(),
        provider_reference: "",
        finish_state: {},
      }),
    ];
    const summary = await runFinisherTick({ db: store as never });
    expect(summary.skipped).toContainEqual({ id: ORDER_ID, reason: "no-refresh-due" });
    expect(summary.pending).not.toContain(ORDER_ID);
    expect(fetchCalls).toEqual([]);
    expect(orderRow(ORDER_ID)["provider_reference"]).toBe("");
  });
});

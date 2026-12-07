import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  EXPORT_ENTITIES,
  EXPORT_RETENTION,
  isExportDue,
  planRetention,
  rowsToCsv,
} from "@/lib/data-export";
import {
  runCompanyExport,
  runNightlyExports,
  type ExportRecord,
  type ExportStore,
} from "@/lib/data-export.server";

// ----------------------------------------------------------------
// In-memory ExportStore over seeded table rows.
// ----------------------------------------------------------------

type Row = Record<string, unknown>;

class MemoryStore implements ExportStore {
  tables = new Map<string, Row[]>();
  exports: ExportRecord[] = [];
  bundles = new Map<string, Uint8Array>();
  private clock = Date.parse("2026-12-01T00:00:00.000Z");

  seed(table: string, rows: Row[]) {
    this.tables.set(table, [...(this.tables.get(table) ?? []), ...rows]);
  }

  async listCompanies() {
    return (this.tables.get("crm_companies") ?? []).map((row) => ({
      id: String(row.id),
      name: (row.name as string | null) ?? null,
      slug: (row.slug as string | null) ?? null,
    }));
  }

  async fetchEntityRows(
    entity: (typeof EXPORT_ENTITIES)[number],
    companyId: string,
    scopeIds: { leadIds: string[]; propertyIds: string[]; orderIds: string[]; memberIds: string[] },
  ): Promise<Row[]> {
    const rows = this.tables.get(entity.table) ?? [];
    switch (entity.scope.kind) {
      case "self":
        return rows.filter((row) => row.id === companyId);
      case "company":
        return rows.filter((row) => row.company_id === companyId);
      case "via-leads":
        return rows.filter((row) => scopeIds.leadIds.includes(String(row.lead_id)));
      case "via-members":
        return rows.filter((row) => scopeIds.memberIds.includes(String(row.created_by)));
      case "via-properties-or-orders":
        return rows.filter(
          (row) =>
            scopeIds.propertyIds.includes(String(row.property_id)) ||
            scopeIds.orderIds.includes(String(row.report_order_id)),
        );
    }
  }

  async lastReadyExport(companyId: string) {
    return (
      this.exports
        .filter((entry) => entry.company_id === companyId && entry.status === "ready")
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] ?? null
    );
  }

  async listReadyExports(companyId: string) {
    return this.exports.filter(
      (entry) => entry.company_id === companyId && entry.status === "ready",
    );
  }

  async insertExport(record: Omit<ExportRecord, "created_at"> & { error?: string | null }) {
    this.clock += 60_000;
    this.exports.push({
      ...record,
      created_at: new Date(this.clock).toISOString(),
      row_counts: record.row_counts ?? null,
    });
  }

  async deleteExport(id: string) {
    this.exports = this.exports.filter((entry) => entry.id !== id);
  }

  async uploadBundle(path: string, bytes: Uint8Array) {
    this.bundles.set(path, bytes);
  }

  async removeBundles(paths: string[]) {
    for (const path of paths) this.bundles.delete(path);
  }

  async signedDownloadUrl(path: string) {
    return `memory://${path}`;
  }
}

const COMPANY_A = "aaaaaaaa-0000-4000-8000-000000000001";
const COMPANY_B = "bbbbbbbb-0000-4000-8000-000000000002";
const T0 = "2026-11-20T12:00:00.000Z";

function seedCompany(store: MemoryStore, companyId: string, marker: string) {
  const leadId = `${marker}-lead`;
  const propertyId = `${marker}-property`;
  const orderId = `${marker}-order`;
  store.seed("crm_companies", [
    { id: companyId, name: `Company ${marker}`, slug: marker, created_at: T0 },
  ]);
  store.seed("crm_company_memberships", [
    {
      id: `${marker}-membership`,
      company_id: companyId,
      user_id: `${marker}-user`,
      role: "owner",
      created_at: T0,
    },
  ]);
  store.seed("crm_customers", [
    { id: `${marker}-customer`, company_id: companyId, name: `Customer ${marker}`, created_at: T0 },
  ]);
  store.seed("crm_properties", [
    { id: propertyId, company_id: companyId, address: `1 ${marker} Way`, created_at: T0 },
  ]);
  store.seed("leads", [
    { id: leadId, company_id: companyId, name: `Lead ${marker}`, created_at: T0, updated_at: T0 },
  ]);
  store.seed("lead_messages", [
    {
      id: `${marker}-message`,
      company_id: companyId,
      lead_id: leadId,
      body: "hello",
      created_at: T0,
    },
  ]);
  store.seed("roof_jobs", [
    {
      id: `${marker}-job`,
      company_id: companyId,
      lead_id: leadId,
      property_id: propertyId,
      title: `Job ${marker}`,
      photos: [`${companyId}/job-photo.jpg`],
      created_at: T0,
    },
  ]);
  store.seed("roof_report_orders", [
    {
      id: orderId,
      company_id: companyId,
      property_id: propertyId,
      address: `1 ${marker} Way`,
      file_path: `roof-report/${orderId}/report.pdf`,
      status: "ready",
      created_at: T0,
      updated_at: T0,
    },
  ]);
  store.seed("roof_drawings", [
    {
      id: `${marker}-drawing`,
      property_id: propertyId,
      report_order_id: orderId,
      revision: 1,
      geometry: { planes: [{ id: "p1", marker }] },
      created_at: T0,
    },
  ]);
  store.seed("appointments", [
    {
      id: `${marker}-appointment`,
      lead_id: leadId,
      start_time: T0,
      created_at: T0,
      updated_at: T0,
    },
  ]);
  store.seed("receptionist_logs", [
    { id: `${marker}-log`, lead_id: leadId, message: "call", created_at: T0 },
  ]);
  store.seed("pdf_sign_templates", [
    {
      id: `${marker}-template`,
      created_by: `${marker}-user`,
      name: "Signoff",
      created_at: T0,
      updated_at: T0,
    },
  ]);
  store.seed("proposal_shares", [
    {
      id: `${marker}-share`,
      company_id: companyId,
      proposal_id: `${marker}-proposal`,
      token: `${marker}-SECRET-TOKEN`,
      created_at: T0,
    },
  ]);
  store.seed("crm_invoices", [
    { id: `${marker}-invoice`, company_id: companyId, total_cents: 12345, created_at: T0 },
  ]);
  return { leadId, propertyId, orderId };
}

function unzipText(bytes: Uint8Array): Map<string, string> {
  const files = unzipSync(bytes);
  return new Map(Object.entries(files).map(([path, data]) => [path, strFromU8(data)]));
}

// ----------------------------------------------------------------

describe("nightly data export pipeline", () => {
  it("builds a complete bundle: every registry entity, JSON + CSV, manifest, references", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    const outcome = await runCompanyExport(store, COMPANY_A);
    expect(outcome.status).toBe("ready");
    if (outcome.status !== "ready") return;
    const files = unzipText(store.bundles.get(outcome.storagePath)!);
    for (const entity of EXPORT_ENTITIES) {
      expect(files.has(`data/${entity.key}.json`), entity.key).toBe(true);
      expect(files.has(`data/${entity.key}.csv`), entity.key).toBe(true);
    }
    expect(files.has("manifest.json")).toBe(true);
    expect(files.has("README.txt")).toBe(true);
    expect(files.has("files.json")).toBe(true);
    const manifest = JSON.parse(files.get("manifest.json")!);
    expect(manifest.company.id).toBe(COMPANY_A);
    expect(manifest.entities).toHaveLength(EXPORT_ENTITIES.length);
    expect(manifest.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.exclusions.length).toBeGreaterThan(0);
    // The drawing geometry — the restore-critical payload — is
    // carried verbatim.
    const drawings = JSON.parse(files.get("data/drawings.json")!);
    expect(drawings).toHaveLength(1);
    expect(drawings[0].geometry).toEqual({ planes: [{ id: "p1", marker: "alpha" }] });
    // Indirect scopes resolved: appointment + receptionist log via
    // the lead, sign template via the membership.
    expect(JSON.parse(files.get("data/appointments.json")!)).toHaveLength(1);
    expect(JSON.parse(files.get("data/receptionist_logs.json")!)).toHaveLength(1);
    expect(JSON.parse(files.get("data/sign_templates.json")!)).toHaveLength(1);
    // File references index the stored blobs the rows point at.
    const references = JSON.parse(files.get("files.json")!);
    expect(references).toContainEqual(
      expect.objectContaining({ entity: "report_orders", bucket: "roofing-proposals" }),
    );
    expect(references).toContainEqual(
      expect.objectContaining({ entity: "jobs", bucket: "roof-job-photos" }),
    );
    // Row counts in the manifest match the seeded rows.
    expect(outcome.rowCounts.customers).toBe(1);
    expect(outcome.rowCounts.invoices).toBe(1);
  });

  it("never lets company B's rows into company A's bundle (tenant isolation)", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    seedCompany(store, COMPANY_B, "bravo");
    const outcomeA = await runCompanyExport(store, COMPANY_A);
    const outcomeB = await runCompanyExport(store, COMPANY_B);
    expect(outcomeA.status).toBe("ready");
    expect(outcomeB.status).toBe("ready");
    if (outcomeA.status !== "ready" || outcomeB.status !== "ready") return;
    const textA = [...unzipText(store.bundles.get(outcomeA.storagePath)!).values()].join("\n");
    const textB = [...unzipText(store.bundles.get(outcomeB.storagePath)!).values()].join("\n");
    expect(textA).toContain("alpha");
    expect(textA).not.toContain("bravo");
    expect(textA).not.toContain(COMPANY_B);
    expect(textB).toContain("bravo");
    expect(textB).not.toContain("alpha");
    expect(textB).not.toContain(COMPANY_A);
  });

  it("gates on change: a second run with no changes builds nothing", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    const first = await runCompanyExport(store, COMPANY_A);
    expect(first.status).toBe("ready");
    const second = await runCompanyExport(store, COMPANY_A);
    expect(second).toEqual({ companyId: COMPANY_A, status: "skipped", reason: "no_changes" });
    expect(store.bundles.size).toBe(1);
    // A change moves the watermark and the next run exports again.
    const lead = store.tables.get("leads")![0]!;
    lead.updated_at = "2026-11-21T12:00:00.000Z";
    const third = await runCompanyExport(store, COMPANY_A);
    expect(third.status).toBe("ready");
    expect(store.bundles.size).toBe(2);
  });

  it("prunes to the retention count, deleting the oldest bundles and rows", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    // Seven ready exports already on file.
    for (let i = 0; i < EXPORT_RETENTION; i++) {
      const id = `00000000-0000-4000-8000-0000000000${10 + i}`;
      const path = `${COMPANY_A}/${id}.zip`;
      store.bundles.set(path, new Uint8Array([i]));
      await store.insertExport({
        id,
        company_id: COMPANY_A,
        status: "ready",
        watermark: T0,
        storage_path: path,
        byte_size: 1,
        sha256: "x",
        row_counts: {},
      });
    }
    const outcome = await runCompanyExport(store, COMPANY_A, { force: true });
    expect(outcome.status).toBe("ready");
    const ready = await store.listReadyExports(COMPANY_A);
    expect(ready).toHaveLength(EXPORT_RETENTION);
    expect(store.bundles.size).toBe(EXPORT_RETENTION);
    // The oldest seeded bundle is the one that went away.
    expect([...store.bundles.keys()].some((path) => path.includes("000000000010"))).toBe(false);
  });

  it("blanks live capability tokens inside the bundle", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    const outcome = await runCompanyExport(store, COMPANY_A);
    expect(outcome.status).toBe("ready");
    if (outcome.status !== "ready") return;
    const files = unzipText(store.bundles.get(outcome.storagePath)!);
    const allText = [...files.values()].join("\n");
    expect(allText).not.toContain("alpha-SECRET-TOKEN");
    const shares = JSON.parse(files.get("data/proposal_shares.json")!);
    expect(shares[0].token).toBeNull();
    expect(shares[0].id).toBe("alpha-share");
  });

  it("runs the nightly pass per company and reports each outcome", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    seedCompany(store, COMPANY_B, "bravo");
    const outcomes = await runNightlyExports(store);
    expect(outcomes.map((o) => o.status)).toEqual(["ready", "ready"]);
    const secondNight = await runNightlyExports(store);
    expect(secondNight.map((o) => o.status)).toEqual(["skipped", "skipped"]);
  });

  it("records a failed run instead of throwing when a table read fails", async () => {
    const store = new MemoryStore();
    seedCompany(store, COMPANY_A, "alpha");
    // Simulate a read failure on one table.
    const original = store.fetchEntityRows.bind(store);
    store.fetchEntityRows = async (entity, companyId, scopeIds) => {
      if (entity.table === "leads") throw new Error("boom");
      return original(entity, companyId, scopeIds);
    };
    const outcome = await runCompanyExport(store, COMPANY_A);
    expect(outcome.status).toBe("failed");
    expect(store.exports.some((entry) => entry.status === "failed")).toBe(true);
  });
});

describe("export core rules", () => {
  it("quotes CSV cells that need it and serializes nested values as JSON", () => {
    const csv = rowsToCsv([
      { id: "1", name: 'Doe, "John"', notes: "line\nbreak", meta: { a: 1 }, amount: 5 },
      { id: "2", name: "Plain", notes: "", meta: null, amount: 0 },
    ]);
    expect(csv.split("\n")[0]).toBe("id,name,notes,meta,amount");
    expect(csv).toContain('"Doe, ""John"""');
    expect(csv).toContain('"line\nbreak"');
    expect(csv).toContain('"{""a"":1}"');
    expect(csv.trimEnd().endsWith("2,Plain,,,0")).toBe(true);
  });

  it("decides due-ness from watermarks", () => {
    expect(isExportDue(null, null)).toBe(true);
    expect(isExportDue(null, T0)).toBe(true);
    expect(isExportDue(T0, T0)).toBe(false);
    expect(isExportDue(T0, "2026-11-21T00:00:00.000Z")).toBe(true);
    expect(isExportDue("2026-11-21T00:00:00.000Z", T0)).toBe(false);
    expect(isExportDue(T0, null)).toBe(false);
  });

  it("keeps the newest exports in retention planning regardless of input order", () => {
    const entries = [
      { id: "old", created_at: "2026-11-01T00:00:00.000Z" },
      { id: "new", created_at: "2026-11-03T00:00:00.000Z" },
      { id: "mid", created_at: "2026-11-02T00:00:00.000Z" },
    ];
    expect(planRetention(entries, 2)).toEqual(["old"]);
    expect(planRetention(entries, 3)).toEqual([]);
  });
});

describe("export registry completeness", () => {
  it("covers every company-scoped table in the generated database types", () => {
    const types = readFileSync(
      resolve(process.cwd(), "src/integrations/supabase/types.ts"),
      "utf8",
    );
    const tables = [
      ...types.matchAll(/^      (\w+): \{\n        Row: \{([\s\S]*?)\n        \}/gm),
    ].map(([, name, row]) => ({
      name,
      columns: [...row.matchAll(/^          (\w+):/gm)].map((m) => m[1]),
    }));
    // Platform tables that are deliberately NOT in a company
    // bundle, with the reason recorded in EXPORT_EXCLUSIONS.
    const excluded = new Set([
      "site_content",
      "user_roles",
      "roof_cost_catalog",
      "instant_roof_rates",
    ]);
    const exported = new Set(EXPORT_ENTITIES.map((entity) => entity.table));
    for (const table of tables) {
      if (excluded.has(table.name)) {
        expect(exported.has(table.name), table.name).toBe(false);
        continue;
      }
      expect(exported.has(table.name), `table ${table.name} must be exported or excluded`).toBe(
        true,
      );
      // The sharp pin: any table carrying a company_id column must
      // be in the bundle — no company data can be left behind.
      if (table.columns.includes("company_id")) {
        expect(
          exported.has(table.name),
          `company-scoped table ${table.name} must be exported`,
        ).toBe(true);
      }
    }
    // And the registry names no table the schema does not have.
    const known = new Set(tables.map((table) => table.name));
    for (const entity of EXPORT_ENTITIES) {
      expect(known.has(entity.table), entity.table).toBe(true);
    }
  });
});

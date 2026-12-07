// tenant-audit: reviewed — every read is scoped to one company id
// resolved by the caller (the nightly runner iterates crm_companies
// itself; the user-facing functions derive the company from the
// caller's own membership before reaching this module; the API
// route authenticates with the service-only export secret). All
// fetching goes through the registry's scope rules, so a bundle
// can only ever contain its own company's rows, and all writes
// land under that company's storage prefix and export rows.
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { strToU8, zipSync } from "fflate";
import {
  EXPORT_ENTITIES,
  EXPORT_RETENTION,
  buildBundleFiles,
  bundleHashInput,
  exportWatermark,
  isExportDue,
  planRetention,
  type ExportData,
  type ExportEntity,
  type ExportRow,
} from "@/lib/data-export";

export const EXPORT_BUCKET = "crm-data-exports";
const PAGE_SIZE = 1000;

export interface ExportRecord {
  id: string;
  company_id: string;
  created_at: string;
  status: string;
  watermark: string | null;
  storage_path: string | null;
  byte_size: number | null;
  sha256: string | null;
  row_counts: Record<string, number> | null;
}

/**
 * The store the export pipeline runs against. The production
 * implementation is the Supabase adapter below; tests drive the
 * same pipeline with an in-memory store.
 */
export interface ExportStore {
  listCompanies(): Promise<Array<{ id: string; name: string | null; slug: string | null }>>;
  fetchEntityRows(
    entity: ExportEntity,
    companyId: string,
    scopeIds: { leadIds: string[]; propertyIds: string[]; orderIds: string[]; memberIds: string[] },
  ): Promise<ExportRow[]>;
  lastReadyExport(companyId: string): Promise<ExportRecord | null>;
  listReadyExports(companyId: string): Promise<ExportRecord[]>;
  insertExport(record: Omit<ExportRecord, "created_at"> & { error?: string | null }): Promise<void>;
  deleteExport(id: string): Promise<void>;
  uploadBundle(path: string, bytes: Uint8Array): Promise<void>;
  removeBundles(paths: string[]): Promise<void>;
  signedDownloadUrl(path: string, expiresInSeconds: number): Promise<string>;
}

export type CompanyExportOutcome =
  | { companyId: string; status: "skipped"; reason: "no_changes" }
  | {
      companyId: string;
      status: "ready";
      exportId: string;
      storagePath: string;
      byteSize: number;
      rowCounts: Record<string, number>;
    }
  | { companyId: string; status: "failed"; error: string };

async function fetchCompanyData(
  store: ExportStore,
  companyId: string,
): Promise<{ data: ExportData; companyRow: ExportRow | null }> {
  const data = new Map<string, readonly ExportRow[]>();
  const scopeIds = {
    leadIds: [] as string[],
    propertyIds: [] as string[],
    orderIds: [] as string[],
    memberIds: [] as string[],
  };
  let companyRow: ExportRow | null = null;
  for (const entity of EXPORT_ENTITIES) {
    const rows = await store.fetchEntityRows(entity, companyId, scopeIds);
    data.set(entity.key, rows);
    const ids = rows.map((row) => String(row.id ?? "")).filter(Boolean);
    if (entity.key === "company") companyRow = rows[0] ?? null;
    if (entity.key === "leads") scopeIds.leadIds = ids;
    if (entity.key === "properties") scopeIds.propertyIds = ids;
    if (entity.key === "report_orders") scopeIds.orderIds = ids;
    if (entity.key === "company_memberships") {
      scopeIds.memberIds = rows.map((row) => String(row.user_id ?? "")).filter(Boolean);
    }
  }
  return { data, companyRow };
}

/**
 * Build (or skip) one company's bundle. The gate is the finisher
 * lesson applied at nightly scale: when the company's newest
 * exported timestamp has not moved since the last ready export,
 * nothing is built, uploaded or recorded.
 */
export async function runCompanyExport(
  store: ExportStore,
  companyId: string,
  options: { force?: boolean; now?: Date } = {},
): Promise<CompanyExportOutcome> {
  const now = options.now ?? new Date();
  try {
    const { data, companyRow } = await fetchCompanyData(store, companyId);
    const company = {
      id: companyId,
      name: (companyRow?.name as string | null) ?? null,
      slug: (companyRow?.slug as string | null) ?? null,
    };
    const watermark = exportWatermark(data);
    const last = await store.lastReadyExport(companyId);
    if (!options.force && !isExportDue(last?.watermark ?? null, watermark)) {
      return { companyId, status: "skipped", reason: "no_changes" };
    }
    // Two passes: hash the data files first, then rebuild with the
    // hash in the manifest (the manifest cannot hash itself).
    const draft = buildBundleFiles({
      company,
      exportedAt: now.toISOString(),
      data,
      contentHash: "",
    });
    const contentHash = createHash("sha256").update(bundleHashInput(draft.files)).digest("hex");
    const built = buildBundleFiles({
      company,
      exportedAt: now.toISOString(),
      data,
      contentHash,
    });
    const zipInput: Record<string, Uint8Array> = {};
    for (const [path, text] of built.files) zipInput[path] = strToU8(text);
    const zipBytes = zipSync(zipInput, { level: 6 });
    const sha256 = createHash("sha256").update(zipBytes).digest("hex");
    const exportId = randomUUID();
    const storagePath = `${companyId}/${exportId}.zip`;
    await store.uploadBundle(storagePath, zipBytes);
    await store.insertExport({
      id: exportId,
      company_id: companyId,
      status: "ready",
      watermark: built.watermark,
      storage_path: storagePath,
      byte_size: zipBytes.byteLength,
      sha256,
      row_counts: built.rowCounts,
    });
    // Retention: keep the newest EXPORT_RETENTION ready bundles.
    const ready = await store.listReadyExports(companyId);
    const pruneIds = planRetention(ready, EXPORT_RETENTION);
    if (pruneIds.length) {
      const byId = new Map(ready.map((entry) => [entry.id, entry]));
      await store.removeBundles(
        pruneIds
          .map((id) => byId.get(id)?.storage_path)
          .filter((path): path is string => typeof path === "string"),
      );
      for (const id of pruneIds) await store.deleteExport(id);
    }
    return {
      companyId,
      status: "ready",
      exportId,
      storagePath,
      byteSize: zipBytes.byteLength,
      rowCounts: built.rowCounts,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Export failed";
    try {
      await store.insertExport({
        id: randomUUID(),
        company_id: companyId,
        status: "failed",
        watermark: null,
        storage_path: null,
        byte_size: null,
        sha256: null,
        row_counts: null,
        error: message,
      });
    } catch {
      // The failure record is best-effort; the summary carries it.
    }
    return { companyId, status: "failed", error: message };
  }
}

/** One nightly run: every company, each gated on its own changes. */
export async function runNightlyExports(store: ExportStore): Promise<CompanyExportOutcome[]> {
  const companies = await store.listCompanies();
  const outcomes: CompanyExportOutcome[] = [];
  for (const company of companies) {
    outcomes.push(await runCompanyExport(store, company.id));
  }
  return outcomes;
}

/**
 * The one-tap download: make sure a current bundle exists (the
 * gate builds one when the data moved), then hand back a
 * short-lived signed URL for the newest ready bundle.
 */
export async function ensureCompanyDownload(
  store: ExportStore,
  companyId: string,
): Promise<{ url: string; fileName: string; exportId: string; created: boolean }> {
  const outcome = await runCompanyExport(store, companyId);
  if (outcome.status === "failed") throw new Error(outcome.error);
  const latest = await store.lastReadyExport(companyId);
  if (!latest?.storage_path) throw new Error("No export is available yet");
  const url = await store.signedDownloadUrl(latest.storage_path, 600);
  return {
    url,
    fileName: `crm-export-${companyId.slice(0, 8)}-${latest.created_at.slice(0, 10)}.zip`,
    exportId: latest.id,
    created: outcome.status === "ready",
  };
}

// ----------------------------------------------------------------
// Supabase adapter (service role; crm_data_exports predates the
// generated client types, so it is queried through an untyped
// client, the same pattern as roof_finisher_settings in 0091).
// ----------------------------------------------------------------

type UntypedClient = SupabaseClient;

async function fetchPaged(
  admin: UntypedClient,
  table: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  apply: (query: any) => any,
): Promise<ExportRow[]> {
  const rows: ExportRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let query: any = admin.from(table).select("*").order("id", { ascending: true });
    query = apply(query);
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read ${table} for export: ${error.message}`);
    const page = (data ?? []) as ExportRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

export function createSupabaseExportStore(admin: SupabaseClient): ExportStore {
  const client = admin as unknown as UntypedClient;
  return {
    async listCompanies() {
      const { data, error } = await client
        .from("crm_companies")
        .select("id, name, slug")
        .order("created_at", { ascending: true });
      if (error) throw new Error(`Could not list companies for export: ${error.message}`);
      return (data ?? []) as Array<{ id: string; name: string | null; slug: string | null }>;
    },
    async fetchEntityRows(entity, companyId, scopeIds) {
      switch (entity.scope.kind) {
        case "self":
          return fetchPaged(client, entity.table, (q) => q.eq("id", companyId));
        case "company":
          return fetchPaged(client, entity.table, (q) => q.eq("company_id", companyId));
        case "via-leads":
          if (!scopeIds.leadIds.length) return [];
          return fetchPaged(client, entity.table, (q) => q.in("lead_id", scopeIds.leadIds));
        case "via-members":
          if (!scopeIds.memberIds.length) return [];
          return fetchPaged(client, entity.table, (q) => q.in("created_by", scopeIds.memberIds));
        case "via-properties-or-orders": {
          const byId = new Map<string, ExportRow>();
          if (scopeIds.propertyIds.length) {
            const rows = await fetchPaged(client, entity.table, (q) =>
              q.in("property_id", scopeIds.propertyIds),
            );
            for (const row of rows) byId.set(String(row.id), row);
          }
          if (scopeIds.orderIds.length) {
            const rows = await fetchPaged(client, entity.table, (q) =>
              q.in("report_order_id", scopeIds.orderIds),
            );
            for (const row of rows) byId.set(String(row.id), row);
          }
          return [...byId.values()];
        }
      }
    },
    async lastReadyExport(companyId) {
      const { data, error } = await client
        .from("crm_data_exports")
        .select("*")
        .eq("company_id", companyId)
        .eq("status", "ready")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`Could not read export history: ${error.message}`);
      return (data as ExportRecord | null) ?? null;
    },
    async listReadyExports(companyId) {
      const { data, error } = await client
        .from("crm_data_exports")
        .select("*")
        .eq("company_id", companyId)
        .eq("status", "ready")
        .order("created_at", { ascending: false });
      if (error) throw new Error(`Could not read export history: ${error.message}`);
      return (data ?? []) as ExportRecord[];
    },
    async insertExport(record) {
      const { error } = await client.from("crm_data_exports").insert(record);
      if (error) throw new Error(`Could not record the export: ${error.message}`);
    },
    async deleteExport(id) {
      const { error } = await client.from("crm_data_exports").delete().eq("id", id);
      if (error) throw new Error(`Could not prune an old export: ${error.message}`);
    },
    async uploadBundle(path, bytes) {
      const { error } = await client.storage
        .from(EXPORT_BUCKET)
        .upload(path, new Blob([Uint8Array.from(bytes)], { type: "application/zip" }), {
          contentType: "application/zip",
          upsert: false,
        });
      if (error) throw new Error(`Could not store the export bundle: ${error.message}`);
    },
    async removeBundles(paths) {
      if (!paths.length) return;
      const { error } = await client.storage.from(EXPORT_BUCKET).remove(paths);
      if (error) throw new Error(`Could not prune old export bundles: ${error.message}`);
    },
    async signedDownloadUrl(path, expiresInSeconds) {
      const { data, error } = await client.storage
        .from(EXPORT_BUCKET)
        .createSignedUrl(path, expiresInSeconds, { download: true });
      if (error || !data?.signedUrl) throw new Error("Could not create the download link");
      return data.signedUrl;
    },
  };
}

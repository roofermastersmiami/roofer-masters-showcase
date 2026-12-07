/**
 * Nightly data export — pure core (CRM improvement #2, Fredy,
 * 2026-12-06: "Your data is never locked away from you").
 *
 * When Lovable's credits ran out on 2026-12-06 the CRM's data was
 * safe but unreachable: a platform pause locks the database, auth
 * and storage together. This module defines the portable bundle
 * that ends that lock-in: every company-scoped record the CRM
 * holds, assembled per company into one zip of JSON + CSV files
 * (plus a manifest and a file-reference index), small enough to
 * download in one tap and complete enough that a restore could
 * rebuild the company's records from it.
 *
 * This file is deliberately free of database and zip code: it
 * knows the entity registry, the CSV/JSON shaping, the change
 * gate and the retention rule. The fetching, zipping and storage
 * live in src/lib/data-export.server.ts behind a store interface,
 * so the whole pipeline is testable on seeded rows.
 *
 * Tenant rule: a bundle contains ONLY its own company's rows.
 * Entities scope three ways — directly by company_id, through the
 * company's leads (appointments, receptionist logs), through the
 * company's properties/report orders (roof drawings carry no
 * company_id of their own), through the company's members
 * (PDF sign templates are owned by their creator), or the company
 * row itself. The registry order matters: the fetcher resolves
 * the scope id sets from the entities listed earlier.
 */

export type ExportScope =
  | { kind: "self" }
  | { kind: "company" }
  | { kind: "via-leads" }
  | { kind: "via-properties-or-orders" }
  | { kind: "via-members" };

export interface ExportEntity {
  /** File base name inside the bundle: data/<key>.json + .csv. */
  key: string;
  table: string;
  scope: ExportScope;
  /** Column whose max value feeds the change-gate watermark. */
  timestampColumn: "created_at" | "updated_at";
  /** Columns blanked before export (live capability tokens). */
  redactColumns?: readonly string[];
}

const company = (
  key: string,
  table: string,
  timestampColumn: ExportEntity["timestampColumn"],
  redactColumns?: readonly string[],
): ExportEntity => ({
  key,
  table,
  scope: { kind: "company" },
  timestampColumn,
  redactColumns,
});

/**
 * Every company-scoped table in the CRM, in fetch order. The
 * completeness test pins this list against the generated database
 * types so a future company-scoped table cannot silently miss the
 * export.
 */
export const EXPORT_ENTITIES: readonly ExportEntity[] = [
  {
    key: "company",
    table: "crm_companies",
    scope: { kind: "self" },
    timestampColumn: "created_at",
  },
  company("company_branding", "crm_company_branding", "updated_at"),
  company("company_memberships", "crm_company_memberships", "created_at"),
  company("company_permit_settings", "crm_company_permit_settings", "updated_at"),
  company("customers", "crm_customers", "created_at"),
  company("properties", "crm_properties", "created_at"),
  company("leads", "leads", "updated_at"),
  company("lead_messages", "lead_messages", "created_at"),
  company("activity", "crm_activity", "created_at"),
  company("notifications", "crm_notifications", "created_at"),
  company("tasks", "crm_tasks", "created_at"),
  company("jobs", "roof_jobs", "created_at"),
  company("job_change_orders", "job_change_orders", "created_at"),
  company("estimates", "roof_estimates", "created_at"),
  company("report_orders", "roof_report_orders", "updated_at"),
  company("proposals", "proposals", "updated_at"),
  company("proposal_shares", "proposal_shares", "created_at", ["token"]),
  company("client_portal_links", "client_portal_links", "created_at", ["token"]),
  company("invoices", "crm_invoices", "created_at"),
  company("invoice_payments", "invoice_payments", "created_at"),
  company("invoice_checkouts", "invoice_checkouts", "created_at"),
  company("invoice_project_links", "invoice_project_links", "created_at"),
  company("expenses", "crm_expenses", "created_at"),
  company("permit_applications", "roof_permit_applications", "updated_at"),
  company("permit_inspections", "roof_permit_inspections", "updated_at"),
  company("permit_noc_tracking", "roof_permit_noc_tracking", "updated_at"),
  company("product_approvals", "roof_product_approvals", "updated_at"),
  company("signature_requests", "pdf_signature_requests", "updated_at"),
  {
    key: "drawings",
    table: "roof_drawings",
    scope: { kind: "via-properties-or-orders" },
    timestampColumn: "created_at",
  },
  {
    key: "appointments",
    table: "appointments",
    scope: { kind: "via-leads" },
    timestampColumn: "updated_at",
  },
  {
    key: "receptionist_logs",
    table: "receptionist_logs",
    scope: { kind: "via-leads" },
    timestampColumn: "created_at",
  },
  {
    key: "sign_templates",
    table: "pdf_sign_templates",
    scope: { kind: "via-members" },
    timestampColumn: "updated_at",
  },
];

/** How many ready bundles are kept per company; older ones are pruned. */
export const EXPORT_RETENTION = 7;

/**
 * What a bundle deliberately does NOT contain, named in every
 * manifest so the boundary is never a surprise at restore time.
 */
export const EXPORT_EXCLUSIONS: readonly string[] = [
  "File blobs in platform storage (report PDFs, signed contracts, job photos, signature documents, expense receipts, branding logos) are not embedded; files.json indexes every stored row's bucket/path reference so the files can be re-fetched while the platform is up, and the row payloads — including full drawing geometry — are in this bundle.",
  "Live capability tokens (proposal_shares.token, client_portal_links.token) are blanked: an export file must never become a working key to a customer's portal. Shares and portal links are re-issued after a restore; their records (who, when, expiry, revocation) are exported in full.",
  "Platform-wide reference data with no company scope (site_content, roof_cost_catalog, instant_roof_rates) is not company data and is not exported.",
  "Platform accounts and roles (auth users, user_roles, system settings tables and their secrets) are not exported; team structure is preserved through company_memberships.",
];

export type ExportRow = Record<string, unknown>;
export type ExportData = ReadonlyMap<string, readonly ExportRow[]>;

export function redactRow(entity: ExportEntity, row: ExportRow): ExportRow {
  if (!entity.redactColumns?.length) return row;
  const copy: ExportRow = { ...row };
  for (const column of entity.redactColumns) {
    if (column in copy) copy[column] = null;
  }
  return copy;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text =
    typeof value === "string"
      ? value
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** One CSV per entity: union of row keys, in first-seen order. */
export function rowsToCsv(rows: readonly ExportRow[]): string {
  if (!rows.length) return "";
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(","));
  return `${lines.join("\n")}\n`;
}

/**
 * The change gate's watermark: the newest timestamp any exported
 * entity carries for this company. If it has not moved since the
 * last ready export, there is nothing new to bundle.
 */
export function exportWatermark(data: ExportData): string | null {
  let latest: string | null = null;
  for (const entity of EXPORT_ENTITIES) {
    const rows = data.get(entity.key) ?? [];
    for (const row of rows) {
      const value = row[entity.timestampColumn];
      if (typeof value === "string" && (latest === null || value > latest)) latest = value;
    }
  }
  return latest;
}

export function isExportDue(
  lastWatermark: string | null,
  currentWatermark: string | null,
): boolean {
  if (lastWatermark === null) return true;
  if (currentWatermark === null) return false;
  return currentWatermark > lastWatermark;
}

export interface FileReference {
  entity: string;
  row_id: string;
  field: string;
  bucket: string | null;
  path: string;
}

const PATH_FIELDS: ReadonlyArray<{
  entity: string;
  field: string;
  bucket: string | null;
}> = [
  { entity: "company_branding", field: "logo_path", bucket: "crm-company-branding" },
  { entity: "report_orders", field: "file_path", bucket: "roofing-proposals" },
  { entity: "proposals", field: "file_path", bucket: "roofing-proposals" },
  { entity: "signature_requests", field: "document_path", bucket: "pdf-signature-documents" },
  { entity: "signature_requests", field: "signed_path", bucket: "pdf-signature-documents" },
  { entity: "expenses", field: "receipt_path", bucket: null },
  { entity: "sign_templates", field: "file_path", bucket: "pdf-signature-documents" },
];

function pathsFromJsonValue(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) pathsFromJsonValue(item, out);
    return;
  }
  if (value && typeof value === "object") {
    const record = value as ExportRow;
    if (typeof record.path === "string" && record.path.trim()) out.push(record.path);
  }
}

/**
 * Index every storage object the exported rows point at, so a
 * restore knows exactly which files belong to the company even
 * though the blobs themselves stay in platform storage.
 */
export function collectFileReferences(data: ExportData): FileReference[] {
  const references: FileReference[] = [];
  for (const { entity, field, bucket } of PATH_FIELDS) {
    for (const row of data.get(entity) ?? []) {
      const value = row[field];
      if (typeof value === "string" && value.trim()) {
        references.push({ entity, row_id: String(row.id ?? ""), field, bucket, path: value });
      }
    }
  }
  // Job photos and drawing media are jsonb lists of paths/objects.
  for (const [entity, field, bucket] of [
    ["jobs", "photos", "roof-job-photos"],
    ["drawings", "media", null],
  ] as const) {
    for (const row of data.get(entity) ?? []) {
      const paths: string[] = [];
      pathsFromJsonValue(row[field], paths);
      for (const path of paths) {
        references.push({ entity, row_id: String(row.id ?? ""), field, bucket, path });
      }
    }
  }
  return references;
}

export interface ExportManifest {
  format: "roofer-masters-crm-export";
  format_version: 1;
  exported_at: string;
  company: { id: string; name: string | null; slug: string | null };
  watermark: string | null;
  content_hash: string;
  entities: Array<{ key: string; table: string; rows: number; json: string; csv: string }>;
  file_references: number;
  exclusions: readonly string[];
}

export interface BundleBuild {
  /** path inside the zip -> text content */
  files: ReadonlyMap<string, string>;
  manifest: ExportManifest;
  rowCounts: Record<string, number>;
  watermark: string | null;
}

/** Canonical byte string the content hash is computed over. */
export function bundleHashInput(files: ReadonlyMap<string, string>): string {
  return [...files.keys()]
    .filter((path) => path !== "manifest.json")
    .sort()
    .map((path) => `${path}\n${files.get(path)}`)
    .join("\n");
}

export function buildBundleFiles(input: {
  company: { id: string; name: string | null; slug: string | null };
  exportedAt: string;
  data: ExportData;
  contentHash: string;
}): BundleBuild {
  const files = new Map<string, string>();
  const rowCounts: Record<string, number> = {};
  const entityEntries: ExportManifest["entities"] = [];
  for (const entity of EXPORT_ENTITIES) {
    const rows = (input.data.get(entity.key) ?? []).map((row) => redactRow(entity, row));
    rowCounts[entity.key] = rows.length;
    const jsonPath = `data/${entity.key}.json`;
    const csvPath = `data/${entity.key}.csv`;
    files.set(jsonPath, `${JSON.stringify(rows, null, 2)}\n`);
    files.set(csvPath, rowsToCsv(rows));
    entityEntries.push({
      key: entity.key,
      table: entity.table,
      rows: rows.length,
      json: jsonPath,
      csv: csvPath,
    });
  }
  const references = collectFileReferences(input.data);
  files.set("files.json", `${JSON.stringify(references, null, 2)}\n`);
  const watermark = exportWatermark(input.data);
  const manifest: ExportManifest = {
    format: "roofer-masters-crm-export",
    format_version: 1,
    exported_at: input.exportedAt,
    company: input.company,
    watermark,
    content_hash: input.contentHash,
    entities: entityEntries,
    file_references: references.length,
    exclusions: EXPORT_EXCLUSIONS,
  };
  files.set("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  files.set(
    "README.txt",
    [
      `CRM data export — ${input.company.name ?? input.company.id}`,
      `Exported: ${input.exportedAt}`,
      "",
      "Your data is never locked away from you. This file holds a full copy of",
      "this company's CRM records: customers, properties, leads and messages,",
      "jobs, estimates, measurement report orders and roof drawings (with the",
      "complete drawing geometry), proposals, invoices and payments, expenses,",
      "permits, tasks and team memberships.",
      "",
      "data/<name>.json and data/<name>.csv carry the same rows in two shapes.",
      "manifest.json lists every table, its row count, and what this export",
      "deliberately leaves out (file blobs stay in platform storage; files.json",
      "indexes every one of them by bucket and path).",
      "",
      "To restore: create the company, then load each data file's rows into the",
      "matching table in manifest order, keeping the exported ids so every",
      "cross-reference still resolves.",
      "",
    ].join("\n"),
  );
  return { files, manifest, rowCounts, watermark };
}

/**
 * Retention: given a company's ready exports newest-first or in
 * any order, the ids to delete so only the newest `keep` remain.
 */
export function planRetention(
  exports: readonly { id: string; created_at: string }[],
  keep: number = EXPORT_RETENTION,
): string[] {
  const sorted = [...exports].sort((a, b) =>
    a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1,
  );
  return sorted.slice(keep).map((entry) => entry.id);
}

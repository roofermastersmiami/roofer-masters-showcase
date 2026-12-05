/**
 * Product-approval references that already live in the materials catalog.
 *
 * Catalog descriptions carry verified approval numbers in plain text
 * (e.g. "Miami-Dade NOA 23-1115.06"). This module extracts those references
 * and matches them to a permit job so the packet's evidence section can show
 * them instead of "No product approval references attached" when the CRM
 * already holds the data.
 *
 * A catalog reference is NOT a verified register entry: it is the approval
 * number the catalog records for that product, labelled as unverified until
 * staff check it against the official search and add it to the register.
 * Nothing is extracted that is not literally in the description text.
 */

export interface CatalogApprovalRow {
  id: string;
  system: string;
  item: string;
  description: string | null;
}

export interface CatalogApprovalReference {
  catalogId: string;
  item: string;
  system: string;
  kind: "miami_dade_noa" | "florida_product_approval";
  number: string;
}

const NOA_PATTERN = /NOA\s*(?:No\.?\s*:?\s*)?(\d{2}-\d{4}\.\d{2})/g;
const FL_PATTERN = /\bFL\s?(\d{3,6}(?:\.\d+)?)\b/g;

/** Extract every approval reference literally present in a description. */
export function extractApprovalReferences(
  description: string | null | undefined,
): Array<{ kind: CatalogApprovalReference["kind"]; number: string }> {
  if (!description) return [];
  const found: Array<{ kind: CatalogApprovalReference["kind"]; number: string }> = [];
  const seen = new Set<string>();
  for (const match of description.matchAll(NOA_PATTERN)) {
    const number = match[1]!;
    const key = `noa:${number}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ kind: "miami_dade_noa", number });
    }
  }
  // "FL" numbers count only when the text ties them to a Florida approval,
  // so a stray "FL" token (e.g. a size or a state abbreviation) is ignored.
  if (
    /florida product approval|florida approval|\bFL\s?#|approval\s+(?:no\.?\s*)?FL/i.test(
      description,
    )
  ) {
    for (const match of description.matchAll(FL_PATTERN)) {
      const number = `FL${match[1]}`;
      const key = `fl:${number}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ kind: "florida_product_approval", number });
      }
    }
  }
  return found;
}

const CATALOG_SYSTEM_BY_DB_SYSTEM: Record<string, string> = {
  metal: "Metal Roof",
  tile: "Tile Roof",
  shingle: "Shingle Roof",
  tpo: "TPO",
  flat: "Flat Roof",
};

const GENERIC_TOKENS = new Set([
  "roof",
  "roofing",
  "underlayment",
  "membrane",
  "sheet",
  "roll",
  "squares",
  "square",
  "with",
  "plus",
  "inch",
  "ft",
  "the",
  "and",
  "for",
]);

function distinctiveTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 3 && !GENERIC_TOKENS.has(token)),
  );
}

/**
 * Catalog approval references for the products a job uses.
 *
 * Product selection, in order:
 * 1. Explicit catalog ids (e.g. from a roof assembly, when assemblies land).
 * 2. Rows in the job's roof system whose item name shares a distinctive
 *    token with the permit's recorded underlayment (e.g. "Polystick XFR").
 *
 * Rows without an approval reference in their description never appear.
 */
export function catalogApprovalsForJob(
  catalog: CatalogApprovalRow[],
  job: {
    roofSystem?: string | null;
    underlayment?: string | null;
    catalogIds?: string[] | null;
  },
): CatalogApprovalReference[] {
  const references: CatalogApprovalReference[] = [];
  const pushRow = (row: CatalogApprovalRow) => {
    for (const reference of extractApprovalReferences(row.description)) {
      references.push({
        catalogId: row.id,
        item: row.item,
        system: row.system,
        kind: reference.kind,
        number: reference.number,
      });
    }
  };

  if (job.catalogIds?.length) {
    const wanted = new Set(job.catalogIds);
    for (const row of catalog) if (wanted.has(row.id)) pushRow(row);
    return references;
  }

  const catalogSystem = job.roofSystem ? CATALOG_SYSTEM_BY_DB_SYSTEM[job.roofSystem] : undefined;
  if (!catalogSystem || !job.underlayment?.trim()) return references;
  const jobTokens = distinctiveTokens(job.underlayment);
  if (!jobTokens.size) return references;
  for (const row of catalog) {
    if (row.system !== catalogSystem) continue;
    const itemTokens = distinctiveTokens(row.item);
    const sharesToken = [...jobTokens].some((token) => itemTokens.has(token));
    if (sharesToken) pushRow(row);
  }
  return references;
}

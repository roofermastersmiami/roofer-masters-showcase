/**
 * Conservative address matching for the Miami-Dade County property layer.
 * A folio is only ever suggested; the user confirms it against the property
 * record. Nothing here is survey-grade or a legal determination.
 */
export const MIAMI_DADE_PARCEL_SOURCE =
  "Miami-Dade County GIS — MD_LandInformation, Property (PaGis) layer";
export const MIAMI_DADE_PARCEL_QUERY_URL =
  "https://gisweb.miamidade.gov/arcgis/rest/services/MD_LandInformation/MapServer/24/query";
export const MIAMI_DADE_PARCEL_FIELDS = [
  "FOLIO",
  "TRUE_SITE_ADDR",
  "TRUE_SITE_CITY",
  "TRUE_SITE_ZIP_CODE",
  "TRUE_OWNER1",
  "TRUE_OWNER2",
  "TRUE_OWNER3",
  "TRUE_MAILING_ADDR1",
  "TRUE_MAILING_ADDR2",
  "TRUE_MAILING_ADDR3",
  "TRUE_MAILING_CITY",
  "TRUE_MAILING_STATE",
  "TRUE_MAILING_ZIP_CODE",
  "CONDO_FLAG",
  "CANCEL_FLAG",
] as const;

/**
 * Join the county layer's owner lines (TRUE_OWNER1..3) into one name.
 * Blank lines are dropped; nothing is invented when the layer has none.
 */
export function joinParcelOwner(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * Join the county layer's mailing lines (TRUE_MAILING_ADDR1..3 + city,
 * state, ZIP) into one mailing address string.
 */
export function joinParcelMailingAddress(input: {
  lines: readonly (string | null | undefined)[];
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): string {
  const street = input.lines
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(" ");
  const cityState = [input.city?.trim() ?? "", input.state?.trim() ?? ""]
    .filter(Boolean)
    .join(", ");
  const locality = [cityState, input.zip?.trim() ?? ""].filter(Boolean).join(" ");
  return [street, locality].filter(Boolean).join(", ");
}

const WORDS: Record<string, string> = {
  NORTH: "N",
  SOUTH: "S",
  EAST: "E",
  WEST: "W",
  NORTHWEST: "NW",
  NORTHEAST: "NE",
  SOUTHWEST: "SW",
  SOUTHEAST: "SE",
  STREET: "ST",
  AVENUE: "AVE",
  AV: "AVE",
  ROAD: "RD",
  DRIVE: "DR",
  COURT: "CT",
  PLACE: "PL",
  TERRACE: "TER",
  TERR: "TER",
  BOULEVARD: "BLVD",
  LANE: "LN",
  CIRCLE: "CIR",
  HIGHWAY: "HWY",
  PARKWAY: "PKWY",
  STREETS: "ST",
};
const UNIT_WORDS = new Set(["APT", "UNIT", "STE", "SUITE", "BLDG", "LOT"]);

export type ParsedSiteAddress = { street: string; houseNumber: string; zip: string | null };

/** "2875 NW 4th Street, Miami, FL 33125" → { street: "2875 NW 4 ST", zip: "33125" }. */
export function parseSiteAddress(address: string): ParsedSiteAddress | null {
  const upper = address.toUpperCase();
  const zip = upper.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] ?? null;
  const line = (upper.split(",")[0] ?? "").replace(/#\s*\S+/g, " ").replace(/[^A-Z0-9 ]/g, " ");
  const tokens: string[] = [];
  for (const raw of line.split(/\s+/).filter(Boolean)) {
    if (UNIT_WORDS.has(raw)) break;
    const ordinal = raw.match(/^(\d+)(?:ST|ND|RD|TH)$/);
    tokens.push(ordinal?.[1] ?? WORDS[raw] ?? raw);
  }
  const houseNumber = tokens[0];
  if (!houseNumber || !/^\d+[A-Z]?$/.test(houseNumber) || tokens.length < 2) return null;
  return { street: tokens.join(" "), houseNumber, zip };
}

/** WHERE clause built only from letters, digits and spaces. */
export function buildParcelWhere(parsed: ParsedSiteAddress): string {
  const number = parsed.houseNumber.replace(/[^A-Z0-9]/g, "");
  const clauses = [`TRUE_SITE_ADDR LIKE '${number} %'`];
  if (parsed.zip) clauses.push(`TRUE_SITE_ZIP_CODE LIKE '${parsed.zip}%'`);
  else {
    const next = (parsed.street.split(" ")[1] ?? "").replace(/[^A-Z0-9]/g, "");
    if (next) clauses[0] = `TRUE_SITE_ADDR LIKE '${number} ${next}%'`;
  }
  return clauses.join(" AND ");
}

export type ParcelRecord = {
  folio: string;
  siteAddress: string;
  city: string;
  zip: string;
  /** Owner of record from the county layer (TRUE_OWNER1..3 joined); "" when absent. */
  ownerName: string;
  /** Mailing address from the county layer (TRUE_MAILING_* joined); "" when absent. */
  mailingAddress: string;
  condo: boolean;
  cancelled: boolean;
};
export type ParcelCandidate = ParcelRecord & { confidence: "high" | "medium" | "low" };
export type ParcelMatch = {
  /** "single" still needs the user's confirmation; it is never applied silently. */
  status: "single" | "ambiguous" | "none";
  candidates: ParcelCandidate[];
  message: string;
};

export function matchParcels(
  parsed: ParsedSiteAddress,
  records: readonly ParcelRecord[],
): ParcelMatch {
  const active = records.filter((record) => !record.cancelled && /^\d{13}$/.test(record.folio));
  const normalized = (record: ParcelRecord) => parseSiteAddress(record.siteAddress)?.street ?? "";
  const exact = active.filter((record) => normalized(record) === parsed.street);
  const zipMatches = (record: ParcelRecord) => !!parsed.zip && record.zip.startsWith(parsed.zip);
  if (exact.length === 1) {
    const [only] = exact;
    if (only && !only.condo)
      return {
        status: "single",
        candidates: [{ ...only, confidence: zipMatches(only) ? "high" : "medium" }],
        message: zipMatches(only)
          ? "One county property record matches this street address and ZIP code. Confirm it before using the folio."
          : "One county property record matches this street address, but the ZIP code could not be compared. Confirm it before using the folio.",
      };
  }
  if (exact.length)
    return {
      status: "ambiguous",
      candidates: exact.slice(0, 20).map((record) => ({ ...record, confidence: "low" as const })),
      message:
        "More than one county property record shares this address (for example condo units or the same street in different cities). Pick the right one from the property record — no folio was chosen for you.",
    };
  const near = active
    .filter((record) => {
      const tokens = normalized(record).split(" ");
      return parsed.street
        .split(" ")
        .slice(0, 3)
        .every((token, index) => tokens[index] === token);
    })
    .slice(0, 10);
  if (near.length)
    return {
      status: "ambiguous",
      candidates: near.map((record) => ({ ...record, confidence: "low" as const })),
      message:
        "No exact match. These county records start with the same number and street — check the address before using any of them.",
    };
  return {
    status: "none",
    candidates: [],
    message:
      "No Miami-Dade property record matched this address. Enter the folio by hand from the property appraiser's record.",
  };
}

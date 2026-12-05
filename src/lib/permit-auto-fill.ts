/**
 * Permit form auto-fill: option lists and per-field sourcing for the
 * permit application / inspection forms.
 *
 * Everything here is a suggestion engine, never an authority: values are
 * only ever filled into EMPTY form fields by the caller, each fill carries
 * a human-readable source note, and nothing is fabricated — a field with
 * no real source stays empty.
 */
import { parseSiteAddress } from "./permit-parcel";

/** Permit types offered by the application form. "Other" reveals a free-text field. */
export const PERMIT_TYPES = [
  "Roof replacement",
  "Roof repair",
  "New roof (new construction)",
  "Commercial roof replacement",
  "Multifamily/condominium roof replacement",
  "Other",
] as const;

/**
 * Inspection types offered by the inspection form. The first four are the
 * automation's exact labels (permit-inspection-schedule.ts); the next two
 * are the Town of Davie variants; "Other" reveals a free-text field.
 */
export const INSPECTION_TYPES = [
  "Roof deck / nailing",
  "Dry-In / Tin-Cap",
  "In-Progress",
  "Final roof inspection",
  "Tin-cap inspection before peel-and-stick",
  "Peel-and-stick inspection",
  "Other",
] as const;

/**
 * Options for a select whose stored value may predate the list: a legacy
 * value is preserved as its own option so editing an old record never
 * silently rewrites its type.
 */
export function selectOptionsWithLegacy(
  options: readonly string[],
  stored?: string | null,
): string[] {
  const value = stored?.trim() ?? "";
  if (!value || options.includes(value)) return [...options];
  return [value, ...options];
}

export interface PermitPropertyRecord {
  id: string;
  address: string;
  customer_id?: string | null;
}

export interface PermitCustomerRecord {
  id: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  billing_address?: string | null;
  source_lead_id?: string | null;
}

export interface PermitLeadRecord {
  id: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  customer_id?: string | null;
}

export interface PermitProposalRecord {
  id: string;
  lead_id?: string | null;
  property_id?: string | null;
  /** Proposal total in dollars (the proposals table stores dollars). */
  amount?: number | null;
  created_at?: string | null;
}

export interface PermitJobRecord {
  id: string;
  title?: string | null;
  property_id?: string | null;
  lead_id?: string | null;
  proposal_id?: string | null;
  budget_cents?: number | null;
  drawing_id?: string | null;
}

const normalizeText = (value?: string | null) =>
  (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

const STREET_WORDS: Record<string, string> = {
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
  BOULEVARD: "BLVD",
  LANE: "LN",
  CIRCLE: "CIR",
  HIGHWAY: "HWY",
  PARKWAY: "PKWY",
};

/**
 * First-four-token street key for an address in ANY stored format.
 * Saved property addresses include the geocoder's comma format
 * ("2602, West 71st Place, Hialeah, Miami-Dade County, Florida, 33016,
 * United States"), where the street line spans the first two comma
 * segments and parseSiteAddress cannot read it; the key normalizes both
 * spellings to "2602 W 71 PL".
 */
export function streetKey(address: string): string | null {
  const tokens = address
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const ordinal = token.match(/^(\d+)(?:ST|ND|RD|TH)$/);
      const base = ordinal?.[1] ?? token;
      return STREET_WORDS[base] ?? base;
    });
  const first = tokens[0];
  if (!first || !/^\d+[A-Z]?$/.test(first) || tokens.length < 3) return null;
  return tokens.slice(0, 4).join(" ");
}

/**
 * Match a typed/selected property address to a company property record.
 * Compares the normalized street line (house number + street, via
 * parseSiteAddress) so "2602 W 71st Place, Hialeah, FL 33012" matches the
 * stored "2602 W 71st Pl", with a street-key fallback for geocoder-format
 * stored addresses. Returns null when nothing matches — no guess.
 */
export function matchPropertyByAddress<T extends PermitPropertyRecord>(
  properties: readonly T[],
  address: string,
): T | null {
  const target = parseSiteAddress(address);
  if (target) {
    for (const property of properties) {
      const parsed = parseSiteAddress(property.address);
      if (parsed && parsed.street === target.street) return property;
    }
  }
  const key = streetKey(address);
  if (!key) return null;
  for (const property of properties) {
    if (streetKey(property.address) === key) return property;
  }
  return null;
}

/** The existing job for a property, if one was ever created. */
export function jobForProperty<T extends PermitJobRecord>(
  jobs: readonly T[],
  propertyId: string | null | undefined,
): T | null {
  if (!propertyId) return null;
  return jobs.find((job) => job.property_id === propertyId) ?? null;
}

/**
 * Placeholder-customer guard: intake sometimes creates a customer record
 * whose "name" is just the property address. Such a record must never be
 * used as the property owner's name — the county record is the source.
 */
export function isPlaceholderCustomerName(
  name?: string | null,
  propertyAddress?: string | null,
): boolean {
  const candidate = normalizeText(name);
  if (!candidate) return false;
  const address = normalizeText(propertyAddress);
  if (address && candidate === address) return true;
  const parsedName = parseSiteAddress(name ?? "");
  const parsedAddress = propertyAddress ? parseSiteAddress(propertyAddress) : null;
  if (!!parsedName && !!parsedAddress && parsedName.street === parsedAddress.street) return true;
  const nameKey = streetKey(name ?? "");
  const addressKey = propertyAddress ? streetKey(propertyAddress) : null;
  return !!nameKey && !!addressKey && nameKey === addressKey;
}

/** Latest proposal for a lead/property pair (either link is enough). */
export function latestProposalFor(
  proposals: readonly PermitProposalRecord[],
  match: { leadId?: string | null | undefined; propertyId?: string | null | undefined },
): PermitProposalRecord | null {
  const candidates = proposals.filter(
    (proposal) =>
      (match.leadId && proposal.lead_id === match.leadId) ||
      (match.propertyId && proposal.property_id === match.propertyId),
  );
  if (!candidates.length) return null;
  return [...candidates].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))[0]!;
}

export type AutoFillField = "ownerName" | "ownerEmail" | "ownerPhone" | "ownerMailingAddress";
export type SourcedValue = { value: string; source: string };

export interface PermitAutoFill {
  ownerName: SourcedValue | null;
  ownerEmail: SourcedValue | null;
  ownerPhone: SourcedValue | null;
  ownerMailingAddress: SourcedValue | null;
  contractValueCents: { value: number; source: string } | null;
}

/**
 * Per-job auto-fill extractor. Given the records linked to a job's
 * property (customer, lead, latest proposal, the job itself), decide what
 * can be filled and where each value came from. Priority: the customer
 * record for contact fields (guarded against placeholder names), then the
 * lead; the proposal total for the contract value, then the job budget.
 */
export function buildPermitAutoFill(input: {
  property?: PermitPropertyRecord | null;
  customer?: PermitCustomerRecord | null;
  lead?: PermitLeadRecord | null;
  proposal?: PermitProposalRecord | null;
  job?: PermitJobRecord | null;
}): PermitAutoFill {
  const { property, customer, lead, proposal, job } = input;
  const address = property?.address ?? lead?.address ?? null;

  const pickName = (): SourcedValue | null => {
    const customerName = customer?.name?.trim() ?? "";
    if (customerName && !isPlaceholderCustomerName(customerName, address))
      return { value: customerName, source: "from customer record" };
    const leadName = lead?.name?.trim() ?? "";
    if (leadName && !isPlaceholderCustomerName(leadName, address))
      return { value: leadName, source: "from lead record" };
    return null;
  };
  const pick = (customerValue?: string | null, leadValue?: string | null): SourcedValue | null => {
    const fromCustomer = customerValue?.trim() ?? "";
    if (fromCustomer) return { value: fromCustomer, source: "from customer record" };
    const fromLead = leadValue?.trim() ?? "";
    if (fromLead) return { value: fromLead, source: "from lead record" };
    return null;
  };

  let contractValueCents: PermitAutoFill["contractValueCents"] = null;
  if (proposal?.amount != null && Number.isFinite(proposal.amount) && proposal.amount > 0) {
    contractValueCents = {
      value: Math.round(proposal.amount * 100),
      source: "from proposal",
    };
  } else if (job?.budget_cents != null && job.budget_cents > 0) {
    contractValueCents = { value: job.budget_cents, source: "from job budget" };
  }

  return {
    ownerName: pickName(),
    ownerEmail: pick(customer?.email, lead?.email),
    ownerPhone: pick(customer?.phone, lead?.phone),
    ownerMailingAddress: pick(customer?.billing_address, null),
    contractValueCents,
  };
}

export interface JurisdictionRecordLike {
  id: string;
  municipality: string;
  county: string;
  portal_url?: string | null;
  /** Shared seed records use the linked checklist profile id as the code. */
  code?: string | null;
}

export interface JurisdictionSuggestion {
  /** The matched jurisdiction record, when the address city names one. */
  record: JurisdictionRecordLike | null;
  /** Display name to offer (record name, or the folio-clue authority). */
  label: string;
  /** Why this is suggested — shown to the human, who always confirms. */
  reason: string;
  /** What the suggestion rests on: the address city, or a folio prefix clue. */
  basis: "city" | "folio";
}

/** "2602 W 71st Pl, Hialeah, FL 33012" → "hialeah". */
export function cityFromAddress(address: string): string | null {
  const city = address.split(",")[1]?.trim().toLowerCase() ?? "";
  return city || null;
}

const plainMunicipality = (value: string) =>
  value
    .toLowerCase()
    .replace(/^(city|town|village) of /, "")
    .trim();

/**
 * Jurisdiction suggestion for an address/folio. A jurisdiction record
 * whose municipality matches the address city wins. Otherwise the folio
 * prefix is a clue only: 30… is unincorporated Miami-Dade, 01… is the
 * City of Miami. Always labeled a suggestion; the human confirms.
 */
export function suggestJurisdiction(input: {
  address: string;
  folio?: string | null;
  jurisdictions: readonly JurisdictionRecordLike[];
}): JurisdictionSuggestion | null {
  const city = cityFromAddress(input.address);
  if (city) {
    const record = input.jurisdictions.find(
      (item) => plainMunicipality(item.municipality) === city,
    );
    if (record)
      return {
        record,
        label: `${record.municipality}, ${record.county} County`,
        reason: `the address city matches this jurisdiction record`,
        basis: "city",
      };
  }
  const folio = (input.folio ?? "").replace(/\D/g, "");
  if (folio.startsWith("30"))
    return {
      record:
        input.jurisdictions.find((item) =>
          plainMunicipality(item.municipality).includes("unincorporated"),
        ) ?? null,
      label: "Miami-Dade County — unincorporated area",
      reason: `folio begins with 30, the unincorporated Miami-Dade prefix`,
      basis: "folio",
    };
  if (folio.startsWith("01"))
    return {
      record:
        input.jurisdictions.find((item) => plainMunicipality(item.municipality) === "miami") ??
        null,
      label: "City of Miami, Miami-Dade County",
      reason: `folio begins with 01, the City of Miami prefix`,
      basis: "folio",
    };
  return null;
}

/** True when a jurisdiction's municipality names an unincorporated county area. */
export function isUnincorporatedMunicipality(municipality?: string | null): boolean {
  return (municipality ?? "").toLowerCase().includes("unincorporated");
}

export interface ParcelConfirmationInput {
  /** Display name of the selected jurisdiction, e.g. "City of Hialeah, Miami-Dade County". */
  jurisdictionLabel: string;
  /** The selected jurisdiction record, when one is picked. */
  municipality?: string | null;
  county?: string | null;
  /** Unincorporated-county filing when NO jurisdiction record is picked. */
  profileUnincorporated?: boolean;
  /** Checklist profile in effect (its id names the unincorporated Miami-Dade profile). */
  profileId?: string | null;
}

export type ParcelConfirmationKind = "folio_prefix" | "unincorporated" | "city";

/**
 * Which confirmation the selected jurisdiction calls for. The
 * folio-prefix check is Miami-Dade's own published rule for its
 * unincorporated process, so it applies only there — a city folio (a
 * Hialeah folio starts with 04) must never be confirmed against it.
 */
export function parcelConfirmationKind(input: ParcelConfirmationInput): ParcelConfirmationKind {
  const unincorporated =
    input.municipality != null
      ? isUnincorporatedMunicipality(input.municipality)
      : !!input.profileUnincorporated;
  if (!unincorporated) return "city";
  const miamiDade =
    (input.county ?? "").trim().toLowerCase() === "miami-dade" ||
    input.profileId === "miami-dade-unincorporated";
  return miamiDade ? "folio_prefix" : "unincorporated";
}

/**
 * The parcel-confirmation checkbox text for the jurisdiction actually
 * selected, generated from the jurisdiction record — never hard-coded per
 * city. City jurisdictions confirm the folio against the county property
 * record and the address against the city's own boundaries.
 */
export function parcelConfirmationText(input: ParcelConfirmationInput): string {
  const kind = parcelConfirmationKind(input);
  if (kind === "folio_prefix")
    return "I checked the property record: the folio starts with 30 and this address is in unincorporated Miami-Dade (not inside a city). Checking this box is our own record — it is not County approval.";
  if (kind === "unincorporated")
    return `I checked the property record: the folio matches the county property record and this address is in ${input.jurisdictionLabel} (not inside a city). Checking this box is our own record — it is not County approval.`;
  return `I checked the property record: the folio matches the county property record and this address is inside ${input.jurisdictionLabel}. Checking this box is our own record — it is not the city's approval.`;
}

/**
 * Plain "no source on file" notes for auto-fill fields that stayed empty
 * after a property match: the field is blank because nothing is on file,
 * not because the form is broken. One note per unsourced field; a field
 * the extractor could fill never appears here.
 */
export function missingSourceNotes(fill: PermitAutoFill): {
  fields: Partial<Record<AutoFillField, string>>;
  contractValue: string | null;
} {
  const fields: Partial<Record<AutoFillField, string>> = {};
  if (!fill.ownerName) fields.ownerName = "No owner name on file for this property yet";
  if (!fill.ownerEmail) fields.ownerEmail = "No email on file for this property yet";
  if (!fill.ownerPhone) fields.ownerPhone = "No phone on file for this property yet";
  if (!fill.ownerMailingAddress)
    fields.ownerMailingAddress = "No mailing address on file for this property yet";
  return {
    fields,
    contractValue: fill.contractValueCents
      ? null
      : "No proposal or budget on file — enter the contract value",
  };
}

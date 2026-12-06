// One shared formatter for measurement addresses (Fredy, 2026-12-05).
//
// The same property is stored in several spellings — the CRM-entered
// short form ("18100 SW 139th Ct, Miami, FL 33177"), the geocoder's
// matched form ("18100 SW 139TH CT, MIAMI, FL, 33125"), and
// Nominatim's long form ("18100, Southwest 139th Court, Miami,
// Miami-Dade County") — and auto-created placeholder customers are
// named with the address itself. Every surface that printed those
// raw strings therefore showed the address two or three times, in
// its longest form. These helpers give every measurement surface one
// canonical display line — "street, city, ST ZIP" — and one test for
// whether a name is just the address again, so the address is shown
// exactly once, big and bold, and never as "Miami-Dade County".
// Nothing here invents data: a ZIP or state the stored form does
// not carry is simply omitted (the county name alone implies FL for
// the South Florida counties the business serves, and only those).

import { normalizeAddressForComparison } from "./roof-address-compare";

/** Street words, mapped to their canonical display form — full words
 * and the abbreviations themselves, so "SW" stays "SW". */
const STREET_WORD_DISPLAY: Record<string, string> = {
  n: "N",
  s: "S",
  e: "E",
  w: "W",
  ne: "NE",
  nw: "NW",
  se: "SE",
  sw: "SW",
  north: "N",
  south: "S",
  east: "E",
  west: "W",
  northeast: "NE",
  northwest: "NW",
  southeast: "SE",
  southwest: "SW",
  st: "St",
  street: "St",
  saint: "St",
  ave: "Ave",
  avenue: "Ave",
  dr: "Dr",
  drive: "Dr",
  rd: "Rd",
  road: "Rd",
  blvd: "Blvd",
  boulevard: "Blvd",
  ct: "Ct",
  court: "Ct",
  cir: "Cir",
  circle: "Cir",
  ln: "Ln",
  lane: "Ln",
  ter: "Ter",
  terrace: "Ter",
  pl: "Pl",
  place: "Pl",
  hwy: "Hwy",
  highway: "Hwy",
  pkwy: "Pkwy",
  parkway: "Pkwy",
};

/** US state names, mapped to their abbreviation. */
const US_STATE_NAMES: Record<string, string> = {
  alabama: "AL",
  alaska: "AK",
  arizona: "AZ",
  arkansas: "AR",
  california: "CA",
  colorado: "CO",
  connecticut: "CT",
  delaware: "DE",
  florida: "FL",
  georgia: "GA",
  hawaii: "HI",
  idaho: "ID",
  illinois: "IL",
  indiana: "IN",
  iowa: "IA",
  kansas: "KS",
  kentucky: "KY",
  louisiana: "LA",
  maine: "ME",
  maryland: "MD",
  massachusetts: "MA",
  michigan: "MI",
  minnesota: "MN",
  mississippi: "MS",
  missouri: "MO",
  montana: "MT",
  nebraska: "NE",
  nevada: "NV",
  "new hampshire": "NH",
  "new jersey": "NJ",
  "new mexico": "NM",
  "new york": "NY",
  "north carolina": "NC",
  "north dakota": "ND",
  ohio: "OH",
  oklahoma: "OK",
  oregon: "OR",
  pennsylvania: "PA",
  "rhode island": "RI",
  "south carolina": "SC",
  "south dakota": "SD",
  tennessee: "TN",
  texas: "TX",
  utah: "UT",
  vermont: "VT",
  virginia: "VA",
  washington: "WA",
  "west virginia": "WV",
  wisconsin: "WI",
  wyoming: "WY",
  "district of columbia": "DC",
};

/**
 * Florida counties whose name alone implies FL. Only these are
 * trusted: a "Cook County" segment must never imply a state.
 */
const FLORIDA_COUNTIES = new Set([
  "miami-dade",
  "broward",
  "palm beach",
  "monroe",
  "martin",
  "saint lucie",
  "st lucie",
  "collier",
  "lee",
  "hendry",
  "glades",
  "okeechobee",
  "highlands",
  "desoto",
  "hardee",
  "charlotte",
  "sarasota",
  "manatee",
  "hillsborough",
  "pinellas",
  "pasco",
  "hernando",
  "citrus",
  "sumter",
  "lake",
  "orange",
  "osceola",
  "seminole",
  "volusia",
  "flagler",
  "saint johns",
  "st johns",
  "brevard",
  "indian river",
  "putnam",
  "alachua",
]);

export interface ParsedMeasurementAddress {
  street: string;
  city: string;
  state: string;
  zip: string;
}

const EMPTY_ADDRESS: ParsedMeasurementAddress = { street: "", city: "", state: "", zip: "" };

function titleCaseWord(word: string): string {
  if (!word) return word;
  return word[0]!.toUpperCase() + word.slice(1).toLowerCase();
}

function titleCaseWords(value: string): string {
  return value.split(/\s+/).filter(Boolean).map(titleCaseWord).join(" ");
}

/** "139TH" -> "139th", "SOUTHWEST" -> "SW", "Court" -> "Ct". */
function canonicalStreet(raw: string): string {
  return raw
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const lower = token.toLowerCase();
      if (STREET_WORD_DISPLAY[lower]) return STREET_WORD_DISPLAY[lower];
      if (/^\d+(st|nd|rd|th)$/i.test(token)) return token.toLowerCase();
      if (/^\d+$/.test(token)) return token;
      return titleCaseWord(token);
    })
    .join(" ");
}

function renderParsed(parsed: ParsedMeasurementAddress): string {
  const tail = [parsed.state, parsed.zip].filter(Boolean).join(" ");
  return [parsed.street, parsed.city, tail].filter(Boolean).join(", ");
}

/**
 * Country names, as they appear in geocoder output. A trailing
 * country segment is display noise, never part of the address — a
 * country sitting last must never be read as the city.
 */
const COUNTRY_SEGMENTS = new Set(["united states", "united states of america", "usa", "us"]);

function normalizeCountrySegment(segment: string): string {
  return segment.toLowerCase().replace(/[.]/g, "").replace(/\s+/g, " ").trim();
}

/** Strip a country glued onto the end of a segment ("FL 33177 USA"). */
function stripTrailingCountry(segment: string): string {
  return segment
    .replace(/\s+(united states of america|united states|u\.?s\.?a\.?|u\.?s\.?|usa)$/i, "")
    .trim();
}

/**
 * Parse one comma-free chunk — "18100 SW 139th Ct Miami FL 33177":
 * peel ZIP and state off the end; a trailing non-street word is the
 * city. A chunk that does not start with a house number is not an
 * address at all: it parses to nothing so callers get the raw text
 * back instead of a re-cased street. A two-letter token that is also
 * a street suffix ("Ct", "NE") counts as a state only when enough
 * tokens remain for a city to exist after it — otherwise it is the
 * street's own suffix, not Connecticut or Nebraska.
 */
function parseInlineAddress(chunk: string): ParsedMeasurementAddress {
  const tokens = chunk.split(/\s+/).filter(Boolean);
  if (!tokens.length || !/^\d/.test(tokens[0]!)) return { ...EMPTY_ADDRESS };
  let zip = "";
  let state = "";
  if (tokens.length && /^\d{5}(-\d{4})?$/.test(tokens[tokens.length - 1]!)) {
    zip = tokens.pop()!;
  }
  if (tokens.length && /^[A-Za-z]{2}$/.test(tokens[tokens.length - 1]!)) {
    const maybeState = tokens[tokens.length - 1]!;
    if (!STREET_WORD_DISPLAY[maybeState.toLowerCase()] || tokens.length - 1 >= 4) {
      state = tokens.pop()!.toUpperCase();
    }
  } else if (tokens.length) {
    const abbr = US_STATE_NAMES[tokens[tokens.length - 1]!.toLowerCase()];
    if (abbr) {
      state = abbr;
      tokens.pop();
    }
  }
  let city = "";
  if (tokens.length >= 4) {
    const last = tokens[tokens.length - 1]!;
    const lastLower = last.toLowerCase();
    if (!STREET_WORD_DISPLAY[lastLower] && !/^\d/.test(last)) {
      city = titleCaseWord(tokens.pop()!);
    }
  }
  return { street: canonicalStreet(tokens.join(" ")), city, state, zip };
}

/**
 * Parse any stored spelling of a property address into its parts.
 * County segments are dropped (a South Florida county implies FL);
 * country segments are dropped the same way; "· Building N"
 * suffixes are dropped — that is structure info, not part of the
 * address.
 */
export function parseMeasurementAddress(raw: string): ParsedMeasurementAddress {
  const text = raw.split("·")[0]?.trim() ?? "";
  if (!text) return { ...EMPTY_ADDRESS };
  const segments = text
    .split(",")
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length === 0) return { ...EMPTY_ADDRESS };
  if (segments.length === 1) {
    // No commas: "18100 SW 139th Ct Miami FL 33177" — peel ZIP and
    // state off the end; a trailing non-street word is the city.
    // A segment that does not start with a house number is not an
    // address at all (e.g. a report title): leave it unparsed so
    // callers get the raw text back instead of a re-cased street.
    return parseInlineAddress(stripTrailingCountry(segments[0]!));
  }
  // Drop county segments first: the city is the last remaining
  // segment, and a county sitting last must never be read as one.
  let state = "";
  const kept: string[] = [];
  for (const segment of segments) {
    const cleaned = stripTrailingCountry(segment);
    if (/county/i.test(cleaned)) {
      const countyName = cleaned
        .toLowerCase()
        .replace(/\s*county\s*/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!state && FLORIDA_COUNTIES.has(countyName)) state = "FL";
      continue;
    }
    if (COUNTRY_SEGMENTS.has(normalizeCountrySegment(cleaned))) continue;
    if (cleaned) kept.push(cleaned);
  }
  let zip = "";
  // A trailing segment may carry state and ZIP together ("FL 33125"):
  // peel the ZIP off its end first, leaving the rest as a segment.
  if (kept.length) {
    const tail = kept[kept.length - 1]!;
    const zipMatch = tail.match(/^(.*?)\s+(\d{5}(-\d{4})?)$/);
    if (zipMatch && zipMatch[1]) {
      zip = zipMatch[2]!;
      kept[kept.length - 1] = zipMatch[1]!;
    } else if (/^\d{5}(-\d{4})?$/.test(tail)) {
      zip = kept.pop()!;
    }
  }
  if (kept.length) {
    const tail = kept[kept.length - 1]!;
    if (/^[A-Za-z]{2}$/.test(tail)) {
      if (!state) state = tail.toUpperCase();
      kept.pop();
    } else {
      const abbr = US_STATE_NAMES[tail.toLowerCase()];
      if (abbr) {
        if (!state) state = abbr;
        kept.pop();
      }
    }
  }
  // A last segment that still carries the whole address inline —
  // "18100 SW 139th Ct Miami Florida 33177", from a geocoder that
  // puts no comma between street, city and state — is not a city.
  // Parse it inline and merge: its street and city win, its state
  // and ZIP fill only what the segments above did not already set.
  if (kept.length && /^\d/.test(kept[kept.length - 1]!)) {
    const inline = parseInlineAddress(kept[kept.length - 1]!);
    if (inline.street) {
      kept.pop();
      return {
        street: inline.street,
        city: inline.city,
        state: state || inline.state,
        zip: zip || inline.zip,
      };
    }
  }
  const city = kept.length ? titleCaseWords(kept.pop()!) : "";
  return { street: canonicalStreet(kept.join(" ")), city, state, zip };
}

/**
 * The single display line for a measurement address:
 * "18100 SW 139th Ct, Miami, FL 33177". Parts the stored form does
 * not carry are omitted, never invented. Unparseable input comes
 * back trimmed, as-is.
 */
export function formatMeasurementAddress(raw: string): string {
  const parsed = parseMeasurementAddress(raw);
  if (!parsed.street) return raw.trim();
  return renderParsed(parsed);
}

/**
 * True when two strings name the same property — the long geocoded
 * form and the short CRM form, either direction. The house number
 * anchors the match, so a neighbour on the same street still fails;
 * a missing ZIP or state on one side does not break it.
 */
export function isSamePropertyAddress(a: string, b: string): boolean {
  const left = parseMeasurementAddress(a);
  const right = parseMeasurementAddress(b);
  if (!left.street || !right.street) return false;
  if (normalizeAddressForComparison(left.street) !== normalizeAddressForComparison(right.street)) {
    return false;
  }
  if (!left.city || !right.city) return true;
  return left.city.toLowerCase() === right.city.toLowerCase();
}

/**
 * Pick the fullest spelling among several stored forms of one
 * property (report address, property address, report title) and
 * format it once. The form carrying a ZIP wins over one without;
 * a title that is not an address at all loses to any real address.
 */
export function pickDisplayAddress(candidates: Array<string | null | undefined>): string {
  let best: ParsedMeasurementAddress | null = null;
  let bestScore = -1;
  let fallback = "";
  for (const candidate of candidates) {
    const value = candidate?.trim() ?? "";
    if (!value) continue;
    if (!fallback) fallback = value;
    const parsed = parseMeasurementAddress(value);
    if (!parsed.street) continue;
    const score = (parsed.zip ? 4 : 0) + (parsed.state ? 2 : 0) + (parsed.city ? 1 : 0);
    if (score > bestScore) {
      best = parsed;
      bestScore = score;
    }
  }
  return best ? renderParsed(best) : fallback;
}

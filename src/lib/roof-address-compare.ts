// Address comparison for display dedupe.
//
// A report's title and its address come from different writers: the
// title is the geocoder's matched address (e.g. "2875 NW 4TH ST,
// MIAMI, FL, 33125") while the address can be the CRM-entered one
// (e.g. "2875 NW 4th St, Miami, FL 33125"). Same property, different
// case and punctuation — so a plain substring check misses the match
// and the workspace prints the address twice (three times with the
// tab header). Normalizing both sides before comparing closes that
// gap: case, punctuation and whitespace are formatting, not content.
//
// Two writers also spell street words differently: Nominatim writes
// full words ("Southwest 16th Street") and inserts the county
// ("Coral Gables, Miami-Dade County, Florida"), while the CRM uses
// abbreviations ("SW 16th St"). The comparison therefore maps every
// token to a canonical short form and checks the address tokens
// appear in the title in order, allowing extra title tokens in
// between — so "SW 16th St" still matches "Southwest 16th Street"
// with "Miami-Dade County" in the middle.

/** Street-word aliases, mapped to their canonical short form. */
const ADDRESS_TOKEN_ALIASES: Record<string, string> = {
  north: "n",
  south: "s",
  east: "e",
  west: "w",
  northeast: "ne",
  northwest: "nw",
  southeast: "se",
  southwest: "sw",
  street: "st",
  saint: "st",
  avenue: "ave",
  drive: "dr",
  road: "rd",
  boulevard: "blvd",
  court: "ct",
  circle: "cir",
  lane: "ln",
  terrace: "ter",
  place: "pl",
  highway: "hwy",
  parkway: "pkwy",
  florida: "fl",
};

export function normalizeAddressForComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((token) => ADDRESS_TOKEN_ALIASES[token] ?? token)
    .join(" ");
}

/** True when the report title already carries the property address
 * (including "· Building N" titles, whose address is a prefix of
 * the title), so a header must not print the address again. */
export function titleCarriesAddress(title: string, address: string): boolean {
  const addressTokens = normalizeAddressForComparison(address).split(" ").filter(Boolean);
  if (addressTokens.length === 0) return false;
  const titleTokens = normalizeAddressForComparison(title).split(" ").filter(Boolean);
  // Subsequence match: every address token must appear in the title
  // in order, with extra title tokens (e.g. a county) allowed in
  // between. The house number anchors the match, so a neighbour's
  // address on the same street still fails.
  let cursor = 0;
  for (const token of addressTokens) {
    const found = titleTokens.indexOf(token, cursor);
    if (found === -1) return false;
    cursor = found + 1;
  }
  return true;
}

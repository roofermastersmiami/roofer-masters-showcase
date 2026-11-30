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

export function normalizeAddressForComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the report title already carries the property address
 * (including "· Building N" titles, whose address is a prefix of
 * the title), so a header must not print the address again. */
export function titleCarriesAddress(title: string, address: string): boolean {
  const normalizedAddress = normalizeAddressForComparison(address);
  if (normalizedAddress === "") return false;
  return normalizeAddressForComparison(title).includes(normalizedAddress);
}

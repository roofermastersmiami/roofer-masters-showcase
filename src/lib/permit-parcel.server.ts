import {
  MIAMI_DADE_PARCEL_FIELDS,
  MIAMI_DADE_PARCEL_QUERY_URL,
  MIAMI_DADE_PARCEL_SOURCE,
  buildParcelWhere,
  joinParcelMailingAddress,
  joinParcelOwner,
  matchParcels,
  parseSiteAddress,
  type ParcelMatch,
  type ParcelRecord,
} from "./permit-parcel";

export type ParcelLookupResult = (ParcelMatch & { source: string }) | { error: string };

/** Query the public county property layer. Free and keyless; no customer data is logged. */
export async function lookupMiamiDadeParcel(
  address: string,
  fetcher: typeof fetch = fetch,
): Promise<ParcelLookupResult> {
  const parsed = parseSiteAddress(address);
  if (!parsed)
    return {
      error: "This address needs a house number and street name before it can be looked up.",
    };
  const url = new URL(MIAMI_DADE_PARCEL_QUERY_URL);
  url.searchParams.set("where", buildParcelWhere(parsed));
  url.searchParams.set("outFields", MIAMI_DADE_PARCEL_FIELDS.join(","));
  url.searchParams.set("returnGeometry", "false");
  url.searchParams.set("resultRecordCount", "200");
  url.searchParams.set("f", "json");
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const body = (await response.json()) as {
      error?: unknown;
      features?: Array<{ attributes?: Record<string, unknown> }>;
    };
    if (body.error || !Array.isArray(body.features)) throw new Error("unexpected response");
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const records: ParcelRecord[] = body.features.map(({ attributes = {} }) => ({
      folio: text(attributes["FOLIO"]),
      siteAddress: text(attributes["TRUE_SITE_ADDR"]),
      city: text(attributes["TRUE_SITE_CITY"]),
      zip: text(attributes["TRUE_SITE_ZIP_CODE"]),
      ownerName: joinParcelOwner([
        text(attributes["TRUE_OWNER1"]),
        text(attributes["TRUE_OWNER2"]),
        text(attributes["TRUE_OWNER3"]),
      ]),
      mailingAddress: joinParcelMailingAddress({
        lines: [
          text(attributes["TRUE_MAILING_ADDR1"]),
          text(attributes["TRUE_MAILING_ADDR2"]),
          text(attributes["TRUE_MAILING_ADDR3"]),
        ],
        city: text(attributes["TRUE_MAILING_CITY"]),
        state: text(attributes["TRUE_MAILING_STATE"]),
        zip: text(attributes["TRUE_MAILING_ZIP_CODE"]),
      }),
      condo: text(attributes["CONDO_FLAG"]) === "Y",
      cancelled: text(attributes["CANCEL_FLAG"]) === "Y",
    }));
    return { ...matchParcels(parsed, records), source: MIAMI_DADE_PARCEL_SOURCE };
  } catch (cause) {
    console.error(
      "[permit parcel] County lookup failed:",
      cause instanceof Error ? cause.message : "unknown",
    );
    return {
      error:
        "The Miami-Dade property service did not answer. Try again later or enter the folio by hand.",
    };
  }
}

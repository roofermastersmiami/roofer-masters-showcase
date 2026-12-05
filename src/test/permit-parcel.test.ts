import { describe, expect, it, vi } from "vitest";
import {
  buildParcelWhere,
  matchParcels,
  parseSiteAddress,
  type ParcelRecord,
} from "@/lib/permit-parcel";
import { lookupMiamiDadeParcel } from "@/lib/permit-parcel.server";

const record = (overrides: Partial<ParcelRecord>): ParcelRecord => ({
  folio: "0141040110700",
  siteAddress: "2875 NW 4 ST",
  city: "MIAMI",
  zip: "33125-0000",
  ownerName: "",
  mailingAddress: "",
  condo: false,
  cancelled: false,
  ...overrides,
});
const parsed = parseSiteAddress("2875 NW 4TH ST, MIAMI, FL, 33125")!;

describe("site address parsing", () => {
  it("matches the county's format: no ordinals, short suffixes, no unit or city", () => {
    expect(parseSiteAddress("2875 Northwest 4th Street Apt 2, Miami, FL 33125")).toEqual({
      street: "2875 NW 4 ST",
      houseNumber: "2875",
      zip: "33125",
    });
  });

  it("refuses an address without a house number", () => {
    expect(parseSiteAddress("NW 4th Street, Miami")).toBeNull();
    expect(parseSiteAddress("2875")).toBeNull();
  });

  it("builds a query from letters and digits only", () => {
    const where = buildParcelWhere(parseSiteAddress("12 O'Brien; DROP-- Rd, Miami FL 33125")!);
    expect(where).toBe("TRUE_SITE_ADDR LIKE '12 %' AND TRUE_SITE_ZIP_CODE LIKE '33125%'");
    expect(buildParcelWhere(parseSiteAddress("2875 NW 4th St")!)).toBe(
      "TRUE_SITE_ADDR LIKE '2875 NW%'",
    );
  });
});

describe("parcel matching", () => {
  it("suggests one folio with high confidence when address and ZIP both match", () => {
    const match = matchParcels(parsed, [
      record({}),
      record({ folio: "3031290070100", siteAddress: "2875 NW 42 AVE", city: "UNINCORPORATED" }),
    ]);
    expect(match.status).toBe("single");
    expect(match.candidates).toEqual([
      expect.objectContaining({ folio: "0141040110700", confidence: "high" }),
    ]);
  });

  it("lowers confidence when the ZIP code cannot be compared", () => {
    const match = matchParcels(parseSiteAddress("2875 NW 4th St")!, [record({})]);
    expect(match.candidates[0]?.confidence).toBe("medium");
  });

  it("never picks a folio when several records share the address", () => {
    const match = matchParcels(parsed, [
      record({ folio: "0141040110701", condo: true }),
      record({ folio: "0141040110702", condo: true }),
    ]);
    expect(match.status).toBe("ambiguous");
    expect(match.candidates).toHaveLength(2);
    expect(match.candidates.every((candidate) => candidate.confidence === "low")).toBe(true);
  });

  it("treats a lone condo unit as ambiguous, not a match", () => {
    expect(matchParcels(parsed, [record({ condo: true })]).status).toBe("ambiguous");
  });

  it("offers near matches for review but calls them ambiguous", () => {
    const match = matchParcels(parsed, [record({ siteAddress: "2875 NW 4 TER" })]);
    expect(match.status).toBe("ambiguous");
    expect(match.message).toMatch(/No exact match/);
  });

  it("ignores cancelled folios and malformed folio numbers", () => {
    const match = matchParcels(parsed, [record({ cancelled: true }), record({ folio: "123" })]);
    expect(match).toMatchObject({ status: "none", candidates: [] });
  });
});

describe("county lookup", () => {
  const respond = (body: unknown, ok = true) =>
    vi.fn(async () => ({
      ok,
      status: ok ? 200 : 503,
      json: async () => body,
    })) as unknown as typeof fetch;

  it("queries the county property layer and returns the reviewed match with its source", async () => {
    const fetcher = respond({
      features: [
        {
          attributes: {
            FOLIO: "0141040110700",
            TRUE_SITE_ADDR: "2875 NW 4 ST",
            TRUE_SITE_CITY: "MIAMI",
            TRUE_SITE_ZIP_CODE: "33125-0000",
            CONDO_FLAG: "N",
            CANCEL_FLAG: "N",
          },
        },
      ],
    });
    const result = await lookupMiamiDadeParcel("2875 NW 4TH ST, MIAMI, FL, 33125", fetcher);
    expect(result).toMatchObject({
      status: "single",
      source: expect.stringContaining("Miami-Dade"),
    });
    const url = String(vi.mocked(fetcher).mock.calls[0]?.[0]);
    expect(url).toContain("gisweb.miamidade.gov");
    expect(url).toContain("returnGeometry=false");
  });

  it("carries the county owner and mailing fields through to the candidate", async () => {
    const fetcher = respond({
      features: [
        {
          attributes: {
            FOLIO: "0141040110700",
            TRUE_SITE_ADDR: "2875 NW 4 ST",
            TRUE_SITE_CITY: "MIAMI",
            TRUE_SITE_ZIP_CODE: "33125-0000",
            TRUE_OWNER1: "DOE JOHN",
            TRUE_OWNER2: "DOE JANE",
            TRUE_MAILING_ADDR1: "PO BOX 123",
            TRUE_MAILING_CITY: "MIAMI",
            TRUE_MAILING_STATE: "FL",
            TRUE_MAILING_ZIP_CODE: "33101",
            CONDO_FLAG: "N",
            CANCEL_FLAG: "N",
          },
        },
      ],
    });
    const result = await lookupMiamiDadeParcel("2875 NW 4TH ST, MIAMI, FL, 33125", fetcher);
    expect(result).toMatchObject({ status: "single" });
    if ("candidates" in result) {
      expect(result.candidates[0]?.ownerName).toBe("DOE JOHN DOE JANE");
      expect(result.candidates[0]?.mailingAddress).toBe("PO BOX 123, MIAMI, FL 33101");
    }
    const url = String(vi.mocked(fetcher).mock.calls[0]?.[0]);
    expect(url).toContain("TRUE_OWNER1");
    expect(url).toContain("TRUE_MAILING_ADDR1");
  });

  it("reports a service failure instead of guessing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await lookupMiamiDadeParcel("2875 NW 4TH ST", respond({}, false))).toEqual({
      error: expect.stringContaining("did not answer"),
    });
    expect(
      await lookupMiamiDadeParcel("2875 NW 4TH ST", respond({ error: { code: 400 } })),
    ).toHaveProperty("error");
  });

  it("does not call the county for an address it cannot parse", async () => {
    const fetcher = respond({ features: [] });
    expect(await lookupMiamiDadeParcel("Miami", fetcher)).toHaveProperty("error");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import { normalizeAddressForComparison, titleCarriesAddress } from "@/lib/roof-address-compare";

describe("roof address comparison", () => {
  it("treats geocoder and CRM formats of the same address as equal", () => {
    // Fredy's 2875 report: the title is the geocoder's matched
    // address, the address can be the CRM-entered one — same
    // property, different case and a comma before the ZIP.
    expect(
      titleCarriesAddress("2875 NW 4TH ST, MIAMI, FL, 33125", "2875 NW 4th St, Miami, FL 33125"),
    ).toBe(true);
    expect(
      titleCarriesAddress("2875 NW 4th St, Miami, FL 33125", "2875 NW 4TH ST, MIAMI, FL, 33125"),
    ).toBe(true);
  });

  it("matches Nominatim full-word titles against abbreviated CRM addresses", () => {
    // The geocoder writes "Southwest 16th Street" and inserts the
    // county; the CRM writes "SW 16th St". Same house — the subtitle
    // must still not repeat the address.
    expect(
      titleCarriesAddress(
        "608, Southwest 16th Street, Coral Gables, Miami-Dade County, Florida, 33134",
        "608 SW 16th St, Coral Gables, FL 33134",
      ),
    ).toBe(true);
    expect(
      titleCarriesAddress(
        "3062 Southwest 189th Avenue, Miramar, Broward County, Florida, 33029",
        "3062 SW 189th Ave, Miramar, FL 33029",
      ),
    ).toBe(true);
  });

  it("does not match a neighbour's address on the same street", () => {
    expect(
      titleCarriesAddress(
        "2831 Northwest 4th Street, Miami, Florida, 33125",
        "2875 NW 4th St, Miami, FL 33125",
      ),
    ).toBe(false);
  });

  it("still matches Building N titles, whose address is a prefix", () => {
    expect(
      titleCarriesAddress(
        "4311 SW 32nd Dr, West Park, FL 33023 · Building 2",
        "4311 SW 32nd Dr, West Park, FL 33023",
      ),
    ).toBe(true);
  });

  it("does not match a different address or an empty address", () => {
    expect(
      titleCarriesAddress(
        "2875 NW 4TH ST, MIAMI, FL, 33125",
        "4311 SW 32nd Dr, West Park, FL 33023",
      ),
    ).toBe(false);
    expect(titleCarriesAddress("2875 NW 4TH ST, MIAMI, FL, 33125", "")).toBe(false);
    expect(titleCarriesAddress("Roof measurement report", "2875 NW 4th St, Miami, FL 33125")).toBe(
      false,
    );
  });

  it("normalizes case, punctuation and whitespace", () => {
    expect(normalizeAddressForComparison("  2875 NW 4TH ST,  MIAMI, FL, 33125 ")).toBe(
      "2875 nw 4th st miami fl 33125",
    );
  });

  it("maps street words to their canonical short form", () => {
    expect(normalizeAddressForComparison("608 Southwest 16th Street, Florida")).toBe(
      "608 sw 16th st fl",
    );
    expect(normalizeAddressForComparison("3062 Southwest 189th Avenue")).toBe("3062 sw 189th ave");
  });
});

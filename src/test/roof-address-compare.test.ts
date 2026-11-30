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
});

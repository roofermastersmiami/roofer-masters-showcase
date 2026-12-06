import { describe, expect, it } from "vitest";
import {
  formatAddressesInText,
  formatMeasurementAddress,
  isSamePropertyAddress,
  parseMeasurementAddress,
  pickDisplayAddress,
} from "@/lib/roof-address-display";

describe("formatMeasurementAddress (Fredy, 2026-12-05)", () => {
  it("formats the stored short form as street, city, ST ZIP", () => {
    expect(formatMeasurementAddress("18100 SW 139TH CT, MIAMI, FL, 33177")).toBe(
      "18100 SW 139th Ct, Miami, FL 33177",
    );
    expect(formatMeasurementAddress("18100 SW 139th Ct, Miami, FL 33177")).toBe(
      "18100 SW 139th Ct, Miami, FL 33177",
    );
  });

  it("canonicalizes the long geocoded form with a country segment (live 18100 case)", () => {
    expect(
      formatMeasurementAddress("18100 SW 139th Ct Miami Florida 33177, United States, FL"),
    ).toBe("18100 SW 139th Ct, Miami, FL 33177");
  });

  it("canonicalizes the country segment in its other spellings", () => {
    for (const country of ["USA", "U.S.A.", "United States of America", "US"]) {
      expect(
        formatMeasurementAddress(`18100 SW 139th Ct Miami Florida 33177, ${country}, FL`),
      ).toBe("18100 SW 139th Ct, Miami, FL 33177");
    }
    // Country glued onto the ZIP segment, with no comma of its own.
    expect(formatMeasurementAddress("18100 SW 139th Ct, Miami, FL 33177 USA")).toBe(
      "18100 SW 139th Ct, Miami, FL 33177",
    );
  });

  it("canonicalizes the comma-free inline form with and without a ZIP", () => {
    expect(formatMeasurementAddress("18100 SW 139th Ct Miami Florida 33177")).toBe(
      "18100 SW 139th Ct, Miami, FL 33177",
    );
    expect(formatMeasurementAddress("18100 SW 139th Ct Miami Florida, United States, FL")).toBe(
      "18100 SW 139th Ct, Miami, FL",
    );
  });

  it("never reads a street suffix as a state", () => {
    expect(formatMeasurementAddress("18100 SW 139th Ct")).toBe("18100 SW 139th Ct");
    expect(parseMeasurementAddress("18100 SW 139th Ct").state).toBe("");
  });

  it("formats the long geocoded form to the same short line, minus the ZIP it never had", () => {
    expect(formatMeasurementAddress("18100, Southwest 139th Court, Miami, Miami-Dade County")).toBe(
      "18100 SW 139th Ct, Miami, FL",
    );
  });

  it("formats full Nominatim forms with Florida and ZIP", () => {
    expect(
      formatMeasurementAddress(
        "608, Southwest 16th Street, Coral Gables, Miami-Dade County, Florida, 33134",
      ),
    ).toBe("608 SW 16th St, Coral Gables, FL 33134");
    expect(
      formatMeasurementAddress(
        "3062 Southwest 189th Avenue, Miramar, Broward County, Florida, 33029",
      ),
    ).toBe("3062 SW 189th Ave, Miramar, FL 33029");
  });

  it("drops a Building suffix and keeps the address", () => {
    expect(formatMeasurementAddress("4311 SW 32nd Dr, West Park, FL 33023 · Building 2")).toBe(
      "4311 SW 32nd Dr, West Park, FL 33023",
    );
  });

  it("never prints a county name", () => {
    for (const input of [
      "18100, Southwest 139th Court, Miami, Miami-Dade County",
      "3062 Southwest 189th Avenue, Miramar, Broward County, Florida, 33029",
    ]) {
      expect(formatMeasurementAddress(input)).not.toMatch(/county/i);
    }
  });

  it("returns empty and unparseable input untouched", () => {
    expect(formatMeasurementAddress("")).toBe("");
    expect(formatMeasurementAddress("  ")).toBe("");
    expect(formatMeasurementAddress("Roof measurement report")).toBe("Roof measurement report");
  });
});

describe("parseMeasurementAddress", () => {
  it("splits the country form into its parts, ZIP preserved", () => {
    expect(
      parseMeasurementAddress("18100 SW 139th Ct Miami Florida 33177, United States, FL"),
    ).toEqual({
      street: "18100 SW 139th Ct",
      city: "Miami",
      state: "FL",
      zip: "33177",
    });
  });

  it("splits the short form into its parts", () => {
    expect(parseMeasurementAddress("18100 SW 139TH CT, MIAMI, FL, 33177")).toEqual({
      street: "18100 SW 139th Ct",
      city: "Miami",
      state: "FL",
      zip: "33177",
    });
  });

  it("infers FL from a South Florida county but never from another county", () => {
    expect(
      parseMeasurementAddress("18100, Southwest 139th Court, Miami, Miami-Dade County").state,
    ).toBe("FL");
    expect(parseMeasurementAddress("123 Main Street, Springfield, Cook County").state).toBe("");
  });
});

describe("isSamePropertyAddress", () => {
  it("matches the country form against the short form", () => {
    expect(
      isSamePropertyAddress(
        "18100 SW 139th Ct Miami Florida 33177, United States, FL",
        "18100 SW 139th Ct, Miami, FL 33177",
      ),
    ).toBe(true);
  });

  it("matches the long and short forms of one property, either direction", () => {
    expect(
      isSamePropertyAddress(
        "18100, Southwest 139th Court, Miami, Miami-Dade County",
        "18100 SW 139th Ct, Miami, FL 33177",
      ),
    ).toBe(true);
    expect(
      isSamePropertyAddress(
        "18100 SW 139th Ct, Miami, FL 33177",
        "18100, Southwest 139th Court, Miami, Miami-Dade County",
      ),
    ).toBe(true);
  });

  it("does not match a neighbour, another city, or a person's name", () => {
    expect(
      isSamePropertyAddress(
        "2831 Northwest 4th Street, Miami, Florida, 33125",
        "2875 NW 4th St, Miami, FL 33125",
      ),
    ).toBe(false);
    expect(
      isSamePropertyAddress(
        "18100 SW 139th Ct, Miami, FL 33177",
        "18100 SW 139th Ct, Hialeah, FL 33010",
      ),
    ).toBe(false);
    expect(isSamePropertyAddress("Maria Piega", "18100 SW 139th Ct, Miami, FL 33177")).toBe(false);
    expect(isSamePropertyAddress("", "18100 SW 139th Ct, Miami, FL 33177")).toBe(false);
  });
});

describe("pickDisplayAddress", () => {
  it("picks the country form and formats it short", () => {
    expect(pickDisplayAddress(["18100 SW 139th Ct Miami Florida 33177, United States, FL"])).toBe(
      "18100 SW 139th Ct, Miami, FL 33177",
    );
  });

  it("picks the fullest spelling — the one carrying the ZIP", () => {
    expect(
      pickDisplayAddress([
        "18100, Southwest 139th Court, Miami, Miami-Dade County",
        "18100 SW 139th Ct, Miami, FL 33177",
      ]),
    ).toBe("18100 SW 139th Ct, Miami, FL 33177");
  });

  it("falls back to the long form alone, formatted, when nothing carries a ZIP", () => {
    expect(pickDisplayAddress(["18100, Southwest 139th Court, Miami, Miami-Dade County"])).toBe(
      "18100 SW 139th Ct, Miami, FL",
    );
  });

  it("ignores a non-address title in favour of a real address", () => {
    expect(pickDisplayAddress(["Roof measurement report", "2875 NW 4th St, Miami, FL 33125"])).toBe(
      "2875 NW 4th St, Miami, FL 33125",
    );
  });

  it("returns empty when there is nothing to show", () => {
    expect(pickDisplayAddress([null, undefined, "  "])).toBe("");
  });
});

describe("formatAddressesInText (Dashboard activity feed, 2026-12-06)", () => {
  it("formats the exact long form seen in the Dashboard activity feed", () => {
    expect(
      formatAddressesInText(
        "18100, Southwest 139th Court, Miami, Miami-Dade County, Florida, 33177, United States",
      ),
    ).toBe("18100 SW 139th Ct, Miami, FL 33177");
  });

  it("formats the address inside a lead-received sentence and leaves the rest alone", () => {
    expect(
      formatAddressesInText(
        "New lead received: 18100, Southwest 139th Court, Miami, Miami-Dade County, Florida, 33177, United States",
      ),
    ).toBe("New lead received: 18100 SW 139th Ct, Miami, FL 33177");
  });

  it("formats the short all-caps form to the same title-cased line", () => {
    expect(formatAddressesInText("New lead received: 2602 W 71ST PL, HIALEAH, FL, 33016")).toBe(
      "New lead received: 2602 W 71st Pl, Hialeah, FL 33016",
    );
  });

  it("formats the long West 71st form", () => {
    expect(
      formatAddressesInText(
        "New lead received: 2602, West 71st Place, Hialeah, Miami-Dade County, Florida, 33016, United States",
      ),
    ).toBe("New lead received: 2602 W 71st Pl, Hialeah, FL 33016");
  });

  it("formats a street-only name", () => {
    expect(formatAddressesInText("New lead received: 3062 SW 189 AVE")).toBe(
      "New lead received: 3062 SW 189 Ave",
    );
  });

  it("formats both copies in the deletion-audit body and keeps the ids and date verbatim", () => {
    expect(
      formatAddressesInText(
        "18100, Southwest 139th Court, Miami, Miami-Dade County, Florida, 33177, United States (18100, Southwest 139th Court, Miami, Miami-Dade County, Florida, 33177, United States) — ca80cc8d-de3c-48ba-86ce-7f7f6718432e — deleted by 1c633ded-fb54-455c-939a-9af3321c6016 on 2026-12-06T01:56:00.330505Z",
      ),
    ).toBe(
      "18100 SW 139th Ct, Miami, FL 33177 (18100 SW 139th Ct, Miami, FL 33177) — ca80cc8d-de3c-48ba-86ce-7f7f6718432e — deleted by 1c633ded-fb54-455c-939a-9af3321c6016 on 2026-12-06T01:56:00.330505Z",
    );
  });

  it("leaves entries with no address untouched", () => {
    expect(formatAddressesInText("Sales stage manually recorded: estimate_sent")).toBe(
      "Sales stage manually recorded: estimate_sent",
    );
    expect(formatAddressesInText("")).toBe("");
  });

  it("does not mistake a date or a sentence starting with a house number for an address", () => {
    expect(formatAddressesInText("Report viewed on Dec 5, 2026")).toBe(
      "Report viewed on Dec 5, 2026",
    );
    expect(formatAddressesInText("18100 SW 139th Ct call me")).toBe("18100 SW 139th Ct call me");
  });
});

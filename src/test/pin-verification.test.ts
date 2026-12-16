import { describe, expect, it } from "vitest";
import {
  COUNTY_POINT_CORROBORATION_MAX_DISTANCE_M,
  evaluatePinVerification,
  type LocatedBuilding,
} from "@/lib/roof-analysis";

// The Stage BQ verification matrix. Every fixture is a measured
// case from the Dec 14 pin-placement audit or Stage BP's Dec 16
// live replay — no invented geometry.

function footprint(overrides: Partial<LocatedBuilding>): LocatedBuilding {
  return {
    lat: 25.5990956,
    lon: -80.4181262,
    candidateId: "candidate",
    inside: false,
    distanceM: null,
    sourceId: null,
    areaSqft: null,
    ...overrides,
  };
}

describe("evaluatePinVerification", () => {
  it("verifies Fredy's case: Miami-Dade county point inside footprint 423240", () => {
    // 18100 SW 139th Ct — Stage BP live replay: county ADDRESSID
    // 432136, footprint 423240, inside, 0.0 m.
    expect(
      evaluatePinVerification({
        geocodeSource: "Miami-Dade County Address Points",
        footprint: footprint({ inside: true, distanceM: 0, sourceId: 423240 }),
      }),
    ).toEqual({ verified: true, basis: "inside-footprint" });
  });

  it("verifies the NW60 case via corroboration: county point 1.58 m outside footprint 166603", () => {
    // 2280 NW 60th St — the county situs point sits 1.58 m outside
    // the (correctly selected) footprint 166603; point-in-polygon
    // alone read this as unverified even though the county record
    // is an exact address match for the parcel.
    expect(
      evaluatePinVerification({
        geocodeSource: "Miami-Dade County Address Points",
        footprint: footprint({ inside: false, distanceM: 1.58, sourceId: 166603 }),
      }),
    ).toEqual({ verified: true, basis: "county-point-corroborated" });
  });

  it("verifies a Broward county point inside its footprint (Miramar pattern)", () => {
    expect(
      evaluatePinVerification({
        geocodeSource: "Broward County Address Points",
        footprint: footprint({ inside: true, distanceM: 0, sourceId: 4758820 }),
      }),
    ).toEqual({ verified: true, basis: "inside-footprint" });
  });

  it("verifies a Broward county point at the corroboration bound, and not beyond it", () => {
    expect(
      evaluatePinVerification({
        geocodeSource: "Broward County Address Points",
        footprint: footprint({
          inside: false,
          distanceM: COUNTY_POINT_CORROBORATION_MAX_DISTANCE_M,
        }),
      }).verified,
    ).toBe(true);
    expect(
      evaluatePinVerification({
        geocodeSource: "Broward County Address Points",
        footprint: footprint({
          inside: false,
          distanceM: COUNTY_POINT_CORROBORATION_MAX_DISTANCE_M + 0.1,
        }),
      }),
    ).toEqual({ verified: false, basis: null });
  });

  it("does not corroborate a county point at the documented wrong-building distances", () => {
    // 8.0 m is the Miramar/West Park street-edge class and 8.67 m
    // is the 2875 neighbour distance — both beyond the bound.
    for (const distanceM of [8.0, 8.67]) {
      expect(
        evaluatePinVerification({
          geocodeSource: "Miami-Dade County Address Points",
          footprint: footprint({ inside: false, distanceM }),
        }).verified,
      ).toBe(false);
    }
  });

  it("never verifies a Census point — even inside a footprint", () => {
    // The 2875 mechanism: a TIGER interpolation can land inside
    // the WRONG building, so an inside hit from Census proves
    // nothing. (The live 2875 point in fact selected the
    // neighbour's footprint 8.67 m away; this pins the stronger
    // rule for the case where it lands inside one.)
    expect(
      evaluatePinVerification({
        geocodeSource: "US Census Geocoder",
        footprint: footprint({ inside: true, distanceM: 0, sourceId: 18468 }),
      }),
    ).toEqual({ verified: false, basis: null });
  });

  it("never verifies the 15020 SW 302nd Ter Census case (outside, 7.92 m)", () => {
    expect(
      evaluatePinVerification({
        geocodeSource: "US Census Geocoder",
        footprint: footprint({ inside: false, distanceM: 7.92, sourceId: 663015 }),
      }),
    ).toEqual({ verified: false, basis: null });
  });

  it("verifies a Nominatim point inside its footprint (the healthy validation path)", () => {
    expect(
      evaluatePinVerification({
        geocodeSource: "OpenStreetMap Nominatim",
        footprint: footprint({ inside: true, distanceM: 0, sourceId: 376065 }),
      }),
    ).toEqual({ verified: true, basis: "inside-footprint" });
  });

  it("does not verify a Nominatim point outside its footprint, however close the class", () => {
    // Miramar's Nominatim point sits 8.0 m outside the correct
    // footprint — unverified by design: with no PROP_ADDR/parcel
    // corroboration in the /locate response, distance alone must
    // not verify a street-edge point.
    expect(
      evaluatePinVerification({
        geocodeSource: "OpenStreetMap Nominatim",
        footprint: footprint({ inside: false, distanceM: 8.0, sourceId: 4758820 }),
      }),
    ).toEqual({ verified: false, basis: null });
  });

  it("keeps the pre-BP rule for absent provenance: inside verifies, outside does not", () => {
    expect(
      evaluatePinVerification({
        geocodeSource: null,
        footprint: footprint({ inside: true, distanceM: 0 }),
      }),
    ).toEqual({ verified: true, basis: "inside-footprint" });
    expect(
      evaluatePinVerification({
        geocodeSource: null,
        footprint: footprint({ inside: false, distanceM: 1.58 }),
      }),
    ).toEqual({ verified: false, basis: null });
  });

  it("never verifies without a selected footprint, whatever the provenance", () => {
    for (const geocodeSource of [
      "Miami-Dade County Address Points",
      "Broward County Address Points",
      "OpenStreetMap Nominatim",
      "US Census Geocoder",
      null,
    ]) {
      expect(evaluatePinVerification({ geocodeSource, footprint: null })).toEqual({
        verified: false,
        basis: null,
      });
    }
  });

  it("does not corroborate a county point when the service reported no distance", () => {
    expect(
      evaluatePinVerification({
        geocodeSource: "Miami-Dade County Address Points",
        footprint: footprint({ inside: false, distanceM: null }),
      }),
    ).toEqual({ verified: false, basis: null });
  });
});

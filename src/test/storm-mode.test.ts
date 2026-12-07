import { describe, expect, it } from "vitest";
import {
  coordinatesFromDrawingGeometry,
  haversineMeters,
  orderCanvassingList,
  planBulkCheckIn,
  stormCentroid,
  stormMapPins,
  type StormModePerson,
} from "@/lib/storm-mode";

function person(partial: Partial<StormModePerson>): StormModePerson {
  return {
    followupId: "fu",
    kind: "customer",
    name: "Person",
    email: "",
    address: "",
    zip: "33177",
    status: "pending",
    lat: null,
    lon: null,
    valueCents: 0,
    ...partial,
  };
}

describe("coordinatesFromDrawingGeometry", () => {
  it("reads the address pin from a drawing's geo_reference", () => {
    expect(
      coordinatesFromDrawingGeometry({
        geo_reference: { addressLatitude: 25.7617, addressLongitude: -80.1918 },
      }),
    ).toEqual({ lat: 25.7617, lon: -80.1918 });
  });

  it("returns null for anything else — coordinates are never invented", () => {
    expect(coordinatesFromDrawingGeometry(null)).toBeNull();
    expect(coordinatesFromDrawingGeometry({})).toBeNull();
    expect(coordinatesFromDrawingGeometry({ geo_reference: null })).toBeNull();
    expect(
      coordinatesFromDrawingGeometry({
        geo_reference: { addressLatitude: 0, addressLongitude: 0 },
      }),
    ).toBeNull();
    expect(
      coordinatesFromDrawingGeometry({
        geo_reference: { addressLatitude: "25.7", addressLongitude: -80.1 },
      }),
    ).toBeNull();
    expect(
      coordinatesFromDrawingGeometry({
        geo_reference: { addressLatitude: 125, addressLongitude: -80.1 },
      }),
    ).toBeNull();
  });
});

describe("haversineMeters + stormCentroid", () => {
  it("measures a known distance (Miami to Fort Lauderdale ≈ 40 km)", () => {
    const d = haversineMeters({ lat: 25.7617, lon: -80.1918 }, { lat: 26.1224, lon: -80.1373 });
    expect(d).toBeGreaterThan(38_000);
    expect(d).toBeLessThan(43_000);
  });

  it("centroid is the mean of plotted points only, null when none", () => {
    expect(stormCentroid([person({})])).toBeNull();
    expect(
      stormCentroid([person({ lat: 25, lon: -80 }), person({ lat: 27, lon: -82 }), person({})]),
    ).toEqual({ lat: 26, lon: -81 });
  });
});

describe("orderCanvassingList", () => {
  const near = person({
    followupId: "near",
    name: "Near",
    lat: 25.762,
    lon: -80.192,
    valueCents: 100,
  });
  const farRich = person({
    followupId: "far",
    name: "Far Rich",
    lat: 25.85,
    lon: -80.3,
    valueCents: 9_000_00,
  });
  const noCoordsCustomer = person({
    followupId: "zip-cust",
    name: "Zip Customer",
    zip: "33165",
    valueCents: 500_00,
  });
  const noCoordsLead = person({
    followupId: "zip-lead",
    name: "Zip Lead",
    kind: "lead",
    zip: "33165",
    valueCents: 0,
  });
  const noCoordsLaterZip = person({
    followupId: "zip-late",
    name: "Later Zip",
    zip: "33177",
  });

  it("orders by proximity first, then ZIP groups with customers before leads", () => {
    const ordered = orderCanvassingList(
      [noCoordsLaterZip, noCoordsLead, farRich, noCoordsCustomer, near],
      { lat: 25.762, lon: -80.192 },
    );
    expect(ordered.map((p) => p.followupId)).toEqual([
      "near",
      "far",
      "zip-cust",
      "zip-lead",
      "zip-late",
    ]);
    // Coordinated entries carry a real distance; ZIP-grouped ones carry null.
    expect(ordered[0]!.distanceMeters).not.toBeNull();
    expect(ordered[2]!.distanceMeters).toBeNull();
  });

  it("breaks distance ties by value, then name", () => {
    const a = person({ followupId: "a", name: "Beta", lat: 25.7, lon: -80.2, valueCents: 100 });
    const b = person({ followupId: "b", name: "Alpha", lat: 25.7, lon: -80.2, valueCents: 200 });
    const ordered = orderCanvassingList([a, b], { lat: 25.7, lon: -80.2 });
    expect(ordered.map((p) => p.followupId)).toEqual(["b", "a"]);
  });

  it("map pins include only people with coordinates", () => {
    expect(stormMapPins([near, noCoordsCustomer]).map((p) => p.followupId)).toEqual(["near"]);
  });
});

describe("planBulkCheckIn", () => {
  it("emails exactly the pending follow-ups that have an email address", () => {
    const plan = planBulkCheckIn([
      person({ followupId: "1", email: "a@example.com" }),
      person({ followupId: "2", email: "" }),
      person({ followupId: "3", email: "c@example.com", status: "sent" }),
      person({ followupId: "4", email: "d@example.com", status: "dismissed" }),
    ]);
    expect(plan.emailable.map((p) => p.followupId)).toEqual(["1"]);
    expect(plan.noEmail.map((p) => p.followupId)).toEqual(["2"]);
  });
});

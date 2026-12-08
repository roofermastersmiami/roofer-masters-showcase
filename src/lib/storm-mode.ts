/**
 * Storm Mode (built on the 0096 storm follow-ups): for one storm,
 * every flagged past customer + lead in the area as a list, a map,
 * a one-tap bulk email check-in, and a canvassing order for
 * door-knocking. The targeting rules stay in storm-followups.ts;
 * this module is the pure presentation/ordering half.
 *
 * Coordinates — honestly: crm_properties and leads carry NO stored
 * latitude/longitude. The only coordinates the CRM holds are in
 * roof drawings (roof_drawings.geometry.geo_reference, the address
 * pin of a measured roof, linked to a property). So a flagged
 * person is plotted only when one of their properties has a drawing
 * with a geo_reference; everyone else is listed regardless and, for
 * canvassing, grouped by ZIP. Nothing here invents a coordinate.
 *
 * Value: a customer's value is the total of their non-void
 * invoices (crm_invoices.total_cents) linked by their source lead
 * or by one of their properties — money the CRM actually recorded.
 * Leads have no invoices, so their value is 0.
 *
 * Canvassing order (the documented rule):
 *   1. People WITH coordinates first, nearest first — distance
 *      from the storm area's centroid (the mean of the plotted
 *      coordinates; or an explicit origin when one is supplied).
 *      Ties break by value (higher first), then name.
 *   2. People WITHOUT coordinates after them, grouped by ZIP
 *      (ZIP ascending); within a ZIP, customers before leads, then
 *      value (higher first), then name. Their distance is null —
 *      the UI says "ZIP order" for them rather than pretending a
 *      distance exists.
 *
 * The bulk check-in itself lives server-side
 * (storm-email.server.ts) behind the SMTP gate, mirroring invoice
 * email (0104): when the server's email isn't configured, attempts
 * are recorded 'skipped', follow-ups stay pending, and no delivery
 * is ever claimed. planBulkCheckIn below is the shared eligibility
 * rule both sides agree on: pending follow-ups with an email
 * address are emailable; pending ones without are not.
 */
import { zipOfAddress } from "./storm-followups";

export type StormModePerson = {
  followupId: string;
  kind: "customer" | "lead";
  name: string;
  email: string;
  address: string;
  zip: string;
  status: "pending" | "sent" | "dismissed";
  /** From a roof drawing's geo_reference for one of their properties, else null. */
  lat: number | null;
  lon: number | null;
  /** Recorded invoice total in cents (customers); 0 for leads / no invoices. */
  valueCents: number;
};

export type LatLonPoint = { lat: number; lon: number };

function isValidLatLon(lat: unknown, lon: unknown): lat is number {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0)
  );
}

/**
 * The address pin stored in a roof drawing's geometry, or null.
 * Accepts the geometry jsonb as stored (an object whose
 * geo_reference carries addressLatitude / addressLongitude);
 * anything else — no drawing, no geo_reference, junk — is null.
 */
export function coordinatesFromDrawingGeometry(geometry: unknown): LatLonPoint | null {
  if (!geometry || typeof geometry !== "object") return null;
  const ref = (geometry as { geo_reference?: unknown }).geo_reference;
  if (!ref || typeof ref !== "object") return null;
  const { addressLatitude, addressLongitude } = ref as {
    addressLatitude?: unknown;
    addressLongitude?: unknown;
  };
  if (!isValidLatLon(addressLatitude, addressLongitude)) return null;
  return { lat: addressLatitude as number, lon: addressLongitude as number };
}

/** Great-circle distance in meters between two points. */
export function haversineMeters(a: LatLonPoint, b: LatLonPoint): number {
  const earth = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * earth * Math.asin(Math.sqrt(s));
}

/** Mean of the plotted points — the storm area's working centroid. */
export function stormCentroid(people: readonly StormModePerson[]): LatLonPoint | null {
  const plotted = people.filter((p) => p.lat !== null && p.lon !== null);
  if (!plotted.length) return null;
  return {
    lat: plotted.reduce((sum, p) => sum + (p.lat ?? 0), 0) / plotted.length,
    lon: plotted.reduce((sum, p) => sum + (p.lon ?? 0), 0) / plotted.length,
  };
}

export type CanvassingEntry = StormModePerson & {
  /** Distance from the ordering origin in meters; null when the person has no coordinates. */
  distanceMeters: number | null;
};

export function orderCanvassingList(
  people: readonly StormModePerson[],
  origin?: LatLonPoint | null,
): CanvassingEntry[] {
  const center = origin ?? stormCentroid(people);
  const withCoords: CanvassingEntry[] = [];
  const withoutCoords: CanvassingEntry[] = [];
  for (const person of people) {
    if (person.lat !== null && person.lon !== null && center) {
      withCoords.push({
        ...person,
        distanceMeters: haversineMeters(center, { lat: person.lat, lon: person.lon }),
      });
    } else {
      withoutCoords.push({ ...person, distanceMeters: null });
    }
  }
  withCoords.sort(
    (a, b) =>
      (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0) ||
      b.valueCents - a.valueCents ||
      a.name.localeCompare(b.name),
  );
  withoutCoords.sort(
    (a, b) =>
      a.zip.localeCompare(b.zip) ||
      (a.kind === b.kind ? 0 : a.kind === "customer" ? -1 : 1) ||
      b.valueCents - a.valueCents ||
      a.name.localeCompare(b.name),
  );
  return [...withCoords, ...withoutCoords];
}

/** The pinned map points: only people with usable coordinates, in canvassing order. */
export function stormMapPins(people: readonly StormModePerson[]): StormModePerson[] {
  return orderCanvassingList(people).filter((p) => p.lat !== null && p.lon !== null);
}

export type BulkCheckInPlan = {
  /** Pending follow-ups with an email address — the bulk action sends to exactly these. */
  emailable: StormModePerson[];
  /** Pending follow-ups with no email address — counted and reported, never silently dropped. */
  noEmail: StormModePerson[];
};

export function planBulkCheckIn(people: readonly StormModePerson[]): BulkCheckInPlan {
  const pending = people.filter((p) => p.status === "pending");
  return {
    emailable: pending.filter((p) => p.email.trim() !== ""),
    noEmail: pending.filter((p) => p.email.trim() === ""),
  };
}

/** Re-exported so Storm Mode surfaces share the one ZIP rule with 0096. */
export { zipOfAddress };

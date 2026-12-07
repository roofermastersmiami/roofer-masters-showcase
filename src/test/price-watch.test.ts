import { describe, expect, it } from "vitest";
import {
  currentPriceCents,
  entriesForItem,
  isFlaggedMove,
  lastCheckedAt,
  latestMovement,
  latestPriceEntry,
  needsVerification,
  priceChangePct,
  priceMovements,
  priceWatchStatus,
  recentPriceMovements,
  summarizePriceWatch,
  PRICE_MOVE_THRESHOLD_PCT,
  type CatalogPriceEntry,
  type PriceWatchItem,
} from "@/lib/price-watch";

const itemA: PriceWatchItem = {
  id: "a",
  system: "Metal Roof",
  item: "Polystick underlayment",
  unit: "roll",
  unit_cents: 16500,
  price_verified_at: null,
};
const itemB: PriceWatchItem = {
  id: "b",
  system: "Metal Roof",
  item: "Standing seam panels",
  unit: "square",
  unit_cents: 45000,
  price_verified_at: "2026-06-01T00:00:00Z",
};

function entry(
  id: string,
  itemId: string,
  unitCents: number,
  recordedAt: string,
  source = "",
): CatalogPriceEntry {
  return {
    id,
    catalog_item_id: itemId,
    unit_cents: unitCents,
    source,
    entered_by: "owner-1",
    recorded_at: recordedAt,
  };
}

const entriesA: CatalogPriceEntry[] = [
  entry("a2", "a", 17820, "2026-02-01T00:00:00Z", "ABC Supply invoice"),
  entry("a1", "a", 16500, "2026-01-01T00:00:00Z", ""),
  entry("a3", "a", 17400, "2026-03-01T00:00:00Z", "ABC Supply"),
];
const entriesB: CatalogPriceEntry[] = [
  entry("b1", "b", 47500, "2026-05-01T00:00:00Z", ""),
  entry("b2", "b", 45000, "2026-06-15T00:00:00Z", "Metal Mart quote"),
];
const allEntries = [...entriesA, ...entriesB];

describe("price watch derivation", () => {
  it("keeps each item's entries separate and oldest-first", () => {
    expect(entriesForItem(allEntries, "a").map((e) => e.id)).toEqual(["a1", "a2", "a3"]);
    expect(entriesForItem(allEntries, "b").map((e) => e.id)).toEqual(["b1", "b2"]);
    expect(entriesForItem(allEntries, "missing")).toEqual([]);
  });

  it("derives the current price from the latest entry", () => {
    expect(latestPriceEntry(allEntries, "a")?.id).toBe("a3");
    expect(currentPriceCents(itemA, allEntries)).toBe(17400);
    expect(currentPriceCents(itemB, allEntries)).toBe(45000);
  });

  it("falls back to the catalog price when an item has no entries", () => {
    expect(latestPriceEntry([], "a")).toBeNull();
    expect(currentPriceCents(itemA, [])).toBe(16500);
    // Another item's entries never leak into this item's price.
    expect(currentPriceCents(itemA, entriesB)).toBe(16500);
  });
});

describe("price movements", () => {
  it("computes percent change, with a 0 base returning null", () => {
    expect(priceChangePct(10000, 10800)).toBeCloseTo(8);
    expect(priceChangePct(10000, 9800)).toBeCloseTo(-2);
    expect(priceChangePct(0, 5000)).toBeNull();
    expect(priceChangePct(5000, 5000)).toBe(0);
  });

  it("builds consecutive movements carrying the new entry's source", () => {
    const movements = priceMovements(allEntries, "a");
    expect(movements).toHaveLength(2);
    expect(movements[0]).toMatchObject({
      fromCents: 16500,
      toCents: 17820,
      source: "ABC Supply invoice",
    });
    expect(movements[0]?.pct).toBeCloseTo(8);
    expect(movements[1]).toMatchObject({ fromCents: 17820, toCents: 17400 });
    expect(latestMovement(allEntries, "a")?.entryId).toBe("a3");
    expect(latestMovement([], "a")).toBeNull();
  });

  it("flags moves at or beyond the threshold, in either direction", () => {
    expect(PRICE_MOVE_THRESHOLD_PCT).toBe(5);
    expect(isFlaggedMove({ fromCents: 10000, toCents: 10500, pct: 5 })).toBe(true);
    expect(isFlaggedMove({ fromCents: 10000, toCents: 9500, pct: -5 })).toBe(true);
    expect(isFlaggedMove({ fromCents: 10000, toCents: 10499, pct: 4.99 })).toBe(false);
    expect(isFlaggedMove({ fromCents: 10000, toCents: 10000, pct: 0 })).toBe(false);
    // A price recorded from a 0 placeholder is a real move even with no pct.
    expect(isFlaggedMove({ fromCents: 0, toCents: 5000, pct: null })).toBe(true);
    expect(isFlaggedMove({ fromCents: 0, toCents: 0, pct: null })).toBe(false);
  });

  it("collects flagged movements across items, newest first, with item context", () => {
    const recent = recentPriceMovements([itemA, itemB], allEntries);
    // A's +8% (Feb) and B's −5.3% (Jun) flag; A's −2.4% (Mar) does not.
    expect(recent.map((m) => m.entryId)).toEqual(["b2", "a2"]);
    expect(recent[0]).toMatchObject({
      itemId: "b",
      itemName: "Standing seam panels",
      system: "Metal Roof",
      unit: "square",
      source: "Metal Mart quote",
    });
    expect(recentPriceMovements([itemA, itemB], allEntries, 1)).toHaveLength(1);
  });
});

describe("verification and staleness", () => {
  it("needs verification only while the invoice check is missing", () => {
    expect(needsVerification(itemA)).toBe(true);
    expect(needsVerification(itemB)).toBe(false);
  });

  it("takes the last check from the newer of latest entry and verification", () => {
    expect(lastCheckedAt(itemA, allEntries)).toBe("2026-03-01T00:00:00Z");
    expect(lastCheckedAt(itemB, allEntries)).toBe("2026-06-15T00:00:00Z");
    expect(lastCheckedAt(itemA, [])).toBeNull();
    expect(lastCheckedAt(itemB, [])).toBe("2026-06-01T00:00:00Z");
  });

  it("reports never-checked, stale past 90 days, and current inside them", () => {
    const now = new Date("2026-06-20T00:00:00Z");
    expect(priceWatchStatus(itemA, [], now)).toBe("never-checked");
    // A's last check is Mar 1 — 111 days before Jun 20.
    expect(priceWatchStatus(itemA, allEntries, now)).toBe("stale");
    // B was checked Jun 15.
    expect(priceWatchStatus(itemB, allEntries, now)).toBe("current");
    // Exactly 90 days is not yet stale.
    const edge: PriceWatchItem = { ...itemA, price_verified_at: "2026-03-22T00:00:00Z" };
    expect(priceWatchStatus(edge, [], now)).toBe("current");
    const pastEdge: PriceWatchItem = { ...itemA, price_verified_at: "2026-03-21T00:00:00Z" };
    expect(priceWatchStatus(pastEdge, [], now)).toBe("stale");
  });

  it("summarizes counts for the watch panel", () => {
    const now = new Date("2026-06-20T00:00:00Z");
    expect(summarizePriceWatch([itemA, itemB], allEntries, now)).toEqual({
      total: 2,
      unverified: 1,
      stale: 1,
      // B's latest move (−5.3%) flags; A's latest (−2.4%) does not.
      moved: 1,
    });
  });
});

/**
 * Supplier price watch (CRM improvement #8).
 *
 * Fredy's wording: "Your materials catalog has prices you flagged as
 * 'check against the invoice' (11 of them). The CRM watches those
 * items and flags when a saved price looks stale or a cheaper source
 * appears, so estimates never quietly run on old numbers."
 *
 * How it works, honestly: there is no supplier integration, no
 * scraping and no live price feed. Every price in the history
 * (roof_cost_catalog_price_history, migration 0097) is one the owner
 * recorded from a real invoice or quote, with the supplier / source
 * noted. The watch is the bookkeeping on top of those entries:
 *
 *   - The current price of an item is its latest recorded entry when
 *     one exists, and the catalog row's own unit_cents otherwise.
 *     Recording an entry goes through record_catalog_price, which
 *     moves unit_cents in the same transaction, so the two never
 *     disagree and every existing flow (estimates read unit_cents)
 *     keeps working exactly as before.
 *   - A move between consecutive entries at or beyond
 *     PRICE_MOVE_THRESHOLD_PCT is flagged — up or down. A cheaper
 *     source "appears" the honest way: the owner records the cheaper
 *     supplier's price and the downward move is flagged here.
 *   - An item whose price was never checked against an invoice
 *     (price_verified_at is null) is "needs verification" — the
 *     planning-default state. Nothing is pre-marked: existing items
 *     start unverified and the owner clears them as he checks them.
 *   - A price not re-checked (new entry or verification) within
 *     PRICE_STALE_DAYS is "stale".
 *
 * Estimates and proposals snapshot their line prices at creation;
 * nothing here reprices them. The watch keeps the catalog's current
 * numbers honest so the NEXT estimate never runs on old numbers.
 */

/** A price move at or beyond this percent (up or down) is flagged. */
export const PRICE_MOVE_THRESHOLD_PCT = 5;

/** A price not re-checked within this many days is flagged stale. */
export const PRICE_STALE_DAYS = 90;

/** One dated supplier price entry for a catalog item (migration 0097). */
export type CatalogPriceEntry = {
  id: string;
  catalog_item_id: string;
  unit_cents: number;
  source: string;
  entered_by: string | null;
  recorded_at: string;
};

/** The catalog fields the watch reads. */
export type PriceWatchItem = {
  id: string;
  system: string;
  item: string;
  unit: string;
  unit_cents: number;
  price_verified_at: string | null;
};

export type PriceMovement = {
  entryId: string;
  fromCents: number;
  toCents: number;
  /** Percent change, or null when the previous price was 0. */
  pct: number | null;
  recorded_at: string;
  source: string;
};

/** Short label for a movement: "+8.0%", "-5.3%", or "from $0.00" when the base was 0. */
export function movementLabel(movement: Pick<PriceMovement, "fromCents" | "pct">): string {
  if (movement.pct === null) return `from $${(movement.fromCents / 100).toFixed(2)}`;
  const sign = movement.pct > 0 ? "+" : "";
  return `${sign}${movement.pct.toFixed(1)}%`;
}

export type PriceWatchStatus = "never-checked" | "stale" | "current";

/** Entries for one item, oldest first. Entries for other items are ignored. */
export function entriesForItem<T extends { catalog_item_id: string; recorded_at: string }>(
  entries: readonly T[],
  itemId: string,
): T[] {
  return entries
    .filter((entry) => entry.catalog_item_id === itemId)
    .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
}

/** The latest recorded entry for an item, or null when none exists. */
export function latestPriceEntry<T extends { catalog_item_id: string; recorded_at: string }>(
  entries: readonly T[],
  itemId: string,
): T | null {
  const own = entriesForItem(entries, itemId);
  return own.length ? (own[own.length - 1] ?? null) : null;
}

/**
 * The item's current price: the latest recorded entry when one
 * exists, otherwise the catalog row's stored price.
 */
export function currentPriceCents(
  item: Pick<PriceWatchItem, "id" | "unit_cents">,
  entries: readonly CatalogPriceEntry[],
): number {
  return latestPriceEntry(entries, item.id)?.unit_cents ?? item.unit_cents;
}

/** Percent change from one price to another; null when the base is 0. */
export function priceChangePct(fromCents: number, toCents: number): number | null {
  if (fromCents === 0) return null;
  return ((toCents - fromCents) / fromCents) * 100;
}

/** True when a move is big enough to flag (a 0-base move to a real price counts). */
export function isFlaggedMove(
  movement: Pick<PriceMovement, "fromCents" | "toCents" | "pct">,
): boolean {
  if (movement.fromCents === movement.toCents) return false;
  if (movement.pct === null) return movement.toCents > 0;
  return Math.abs(movement.pct) >= PRICE_MOVE_THRESHOLD_PCT;
}

/** Consecutive-entry price movements for one item, oldest first. */
export function priceMovements(
  entries: readonly CatalogPriceEntry[],
  itemId: string,
): PriceMovement[] {
  const own = entriesForItem(entries, itemId);
  const movements: PriceMovement[] = [];
  for (let i = 1; i < own.length; i += 1) {
    const previous = own[i - 1];
    const current = own[i];
    if (!previous || !current) continue;
    movements.push({
      entryId: current.id,
      fromCents: previous.unit_cents,
      toCents: current.unit_cents,
      pct: priceChangePct(previous.unit_cents, current.unit_cents),
      recorded_at: current.recorded_at,
      source: current.source,
    });
  }
  return movements;
}

/** The most recent movement for an item, or null with fewer than two entries. */
export function latestMovement(
  entries: readonly CatalogPriceEntry[],
  itemId: string,
): PriceMovement | null {
  const movements = priceMovements(entries, itemId);
  return movements.length ? (movements[movements.length - 1] ?? null) : null;
}

/** When the price was last checked: latest entry or verification, whichever is newer. */
export function lastCheckedAt(
  item: Pick<PriceWatchItem, "id" | "price_verified_at">,
  entries: readonly CatalogPriceEntry[],
): string | null {
  const latest = latestPriceEntry(entries, item.id)?.recorded_at ?? null;
  if (!item.price_verified_at) return latest;
  if (!latest) return item.price_verified_at;
  return latest > item.price_verified_at ? latest : item.price_verified_at;
}

/** True while the price has never been checked against an invoice. */
export function needsVerification(item: Pick<PriceWatchItem, "price_verified_at">): boolean {
  return !item.price_verified_at;
}

export function priceWatchStatus(
  item: PriceWatchItem,
  entries: readonly CatalogPriceEntry[],
  now: Date,
): PriceWatchStatus {
  const checked = lastCheckedAt(item, entries);
  if (!checked) return "never-checked";
  const ageDays = (now.getTime() - new Date(checked).getTime()) / 86_400_000;
  return ageDays > PRICE_STALE_DAYS ? "stale" : "current";
}

export type RecentPriceMovement = PriceMovement & {
  itemId: string;
  itemName: string;
  system: string;
  unit: string;
};

/** Flagged movements across the whole catalog, newest first. */
export function recentPriceMovements(
  items: readonly PriceWatchItem[],
  entries: readonly CatalogPriceEntry[],
  limit = 10,
): RecentPriceMovement[] {
  const flagged: RecentPriceMovement[] = [];
  for (const item of items) {
    for (const movement of priceMovements(entries, item.id)) {
      if (isFlaggedMove(movement)) {
        flagged.push({
          ...movement,
          itemId: item.id,
          itemName: item.item,
          system: item.system,
          unit: item.unit,
        });
      }
    }
  }
  return flagged.sort((a, b) => b.recorded_at.localeCompare(a.recorded_at)).slice(0, limit);
}

export type PriceWatchSummary = {
  total: number;
  /** Prices never checked against an invoice (planning defaults). */
  unverified: number;
  /** Prices not re-checked within PRICE_STALE_DAYS. */
  stale: number;
  /** Items whose latest recorded move was flagged. */
  moved: number;
};

export function summarizePriceWatch(
  items: readonly PriceWatchItem[],
  entries: readonly CatalogPriceEntry[],
  now: Date,
): PriceWatchSummary {
  let unverified = 0;
  let stale = 0;
  let moved = 0;
  for (const item of items) {
    if (needsVerification(item)) unverified += 1;
    if (priceWatchStatus(item, entries, now) === "stale") stale += 1;
    const latest = latestMovement(entries, item.id);
    if (latest && isFlaggedMove(latest)) moved += 1;
  }
  return { total: items.length, unverified, stale, moved };
}

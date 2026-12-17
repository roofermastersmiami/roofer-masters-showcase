import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, History, Save, TrendingDown, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money } from "@/lib/crm-schema";
import {
  isFlaggedMove,
  latestMovement,
  movementLabel,
  needsVerification,
  priceWatchStatus,
  recentPriceMovements,
  summarizePriceWatch,
  PRICE_MOVE_THRESHOLD_PCT,
  PRICE_STALE_DAYS,
  type CatalogPriceEntry,
} from "@/lib/price-watch";
import {
  recordCatalogPrice,
  setCatalogPriceVerified,
  type CatalogPriceHistoryRow,
  type CostCatalogRow,
} from "./cost-data";
import { Field } from "./CrmControls";
import { usePlatformOwner } from "./platform-owner-context";

const dateLabel = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/**
 * Record-a-price-check form (CRM improvement #8). Writes through the
 * record_catalog_price RPC, which appends the dated history entry and
 * moves the catalog's current price in one transaction.
 */
export function RecordPriceForm({ item, onDone }: { item: CostCatalogRow; onDone?: () => void }) {
  const qc = useQueryClient();
  const [price, setPrice] = useState(item.unit_cents / 100),
    [source, setSource] = useState(""),
    [markVerified, setMarkVerified] = useState(false),
    [busy, setBusy] = useState(false);
  async function submit() {
    if (!Number.isFinite(price) || price < 0) {
      toast.error("Enter a valid price");
      return;
    }
    setBusy(true);
    try {
      await recordCatalogPrice({
        itemId: item.id,
        unitCents: Math.round(price * 100),
        source: source.trim(),
        markVerified,
      });
      await qc.invalidateQueries({ queryKey: ["roof-cost-catalog"] });
      await qc.invalidateQueries({ queryKey: ["roof-cost-catalog-price-history"] });
      toast.success("Price recorded");
      onDone?.();
    } catch {
      toast.error("Could not record the price");
    }
    setBusy(false);
  }
  return (
    <form
      className="grid gap-3 sm:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label="Checked price ($)">
        <Input
          type="number"
          min={0}
          step="0.01"
          value={price}
          onChange={(e) => setPrice(Number(e.target.value))}
        />
      </Field>
      <Field label="Supplier / source">
        <Input
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="Supplier name, or “invoice 12/02”"
        />
      </Field>
      <label className="flex items-end gap-2 pb-2 text-sm">
        <input
          type="checkbox"
          checked={markVerified}
          onChange={(e) => setMarkVerified(e.target.checked)}
        />
        I checked this price against an invoice
      </label>
      <Button className="self-end" disabled={busy} type="submit">
        <Save /> Record price
      </Button>
    </form>
  );
}

/** Per-item watch badges for the catalog table: verification, staleness, last move. */
export function PriceWatchBadges({
  item,
  entries,
}: {
  item: CostCatalogRow;
  entries: CatalogPriceEntry[];
}) {
  const status = priceWatchStatus(item, entries, new Date());
  const latest = latestMovement(entries, item.id);
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {needsVerification(item) && (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
          Not verified
        </span>
      )}
      {status === "stale" && (
        <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[11px] font-semibold text-orange-900">
          Stale price
        </span>
      )}
      {latest && isFlaggedMove(latest) && (
        <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-900">
          {latest.toCents > latest.fromCents ? "↑" : "↓"} {movementLabel(latest)} on the last check
        </span>
      )}
    </span>
  );
}

/**
 * The price watch panel (CRM improvement #8): what moved, what went
 * stale, and which prices have never been checked against an invoice.
 * Every entry here was recorded by the owner from a real invoice or
 * quote — there is no supplier feed behind it.
 */
export function PriceWatchPanel({
  rows,
  entries,
}: {
  rows: CostCatalogRow[];
  entries: CatalogPriceHistoryRow[];
}) {
  const qc = useQueryClient();
  // Stage BV: recording and verifying prices writes the shared
  // platform catalog (migration 0127), so those actions show only to
  // the platform company; everyone else gets the read-only watch.
  const platformOwner = usePlatformOwner();
  const [recordingFor, setRecordingFor] = useState<string | null>(null);
  if (!rows.length) return null;
  const summary = summarizePriceWatch(rows, entries, new Date());
  const movements = recentPriceMovements(rows, entries);
  const unverified = rows.filter((row) => needsVerification(row));
  async function markVerified(item: CostCatalogRow) {
    try {
      await setCatalogPriceVerified(item.id, new Date().toISOString());
      await qc.invalidateQueries({ queryKey: ["roof-cost-catalog"] });
      toast.success("Marked as checked against an invoice");
    } catch {
      toast.error("Could not mark the price verified");
    }
  }
  return (
    <div className="mb-8 rounded-xl border border-border p-4">
      <h3 className="flex items-center gap-2 text-sm font-bold">
        <History className="size-4" /> Supplier price watch
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {summary.total} catalog prices · {summary.unverified} never checked against an invoice ·{" "}
        {summary.stale} stale (no check in {PRICE_STALE_DAYS}+ days) · {summary.moved} moved{" "}
        {PRICE_MOVE_THRESHOLD_PCT}%+ on the last check.{" "}
        {platformOwner
          ? "Prices here are the ones you record from invoices and quotes — there is no supplier feed, so a price only moves when you record it."
          : "Prices here are recorded by Roofer Masters from invoices and quotes — there is no supplier feed."}
      </p>
      {movements.length > 0 && (
        <div className="mt-4">
          <h4 className="text-xs font-bold tracking-wide text-muted-foreground uppercase">
            Price changes
          </h4>
          <ul className="mt-2 grid gap-1.5">
            {movements.map((movement) => (
              <li key={movement.entryId} className="flex items-center gap-2 text-sm">
                {movement.toCents > movement.fromCents ? (
                  <TrendingUp className="size-4 shrink-0 text-destructive" />
                ) : (
                  <TrendingDown className="size-4 shrink-0 text-emerald-600" />
                )}
                <span>
                  {movement.itemName} ({movement.system}): {money(movement.fromCents)} →{" "}
                  {money(movement.toCents)} per {movement.unit} · {movementLabel(movement)} ·{" "}
                  {dateLabel(movement.recorded_at)}
                  {movement.source ? ` · ${movement.source}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {unverified.length > 0 && (
        <div className="mt-4">
          <h4 className="text-xs font-bold tracking-wide text-muted-foreground uppercase">
            Needs verification — planning prices never checked against an invoice
          </h4>
          <ul className="mt-2 grid gap-2">
            {unverified.map((item) => (
              <li key={item.id} className="text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {item.item} — {item.system} · {money(item.unit_cents)} / {item.unit}
                  </span>
                  {platformOwner && (
                    <span className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => void markVerified(item)}>
                        <BadgeCheck /> Mark verified
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setRecordingFor(recordingFor === item.id ? null : item.id)}
                      >
                        Record price
                      </Button>
                    </span>
                  )}
                </div>
                {recordingFor === item.id && (
                  <div className="mt-2 rounded-lg bg-muted/50 p-3">
                    <RecordPriceForm item={item} onDone={() => setRecordingFor(null)} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

import { Fragment, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImageOff, Plus, Trash2, Save } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { COST_CATEGORIES } from "@/lib/advanced-estimate";
import { ROOF_TYPES } from "@/lib/instant-estimate-schema";
import { money } from "@/lib/crm-schema";
import { entriesForItem } from "@/lib/price-watch";
import { costCatalogQuery, priceHistoryQuery, recordCatalogPrice } from "./cost-data";
import { usePlatformOwner } from "./platform-owner-context";
import { PriceWatchBadges, PriceWatchPanel, RecordPriceForm } from "./PriceWatch";
import { Field, Choice, SectionHeading } from "./CrmControls";

/** Short tab label for a roof system: "Metal Roof" → "Metal", "TPO" → "TPO". */
const systemTabLabel = (system: string) => system.replace(/ Roof$/, "");

type RoofSystem = (typeof ROOF_TYPES)[number];

export function CostCatalog() {
  // Stage BV: the catalog is shared platform reference data and its
  // writes are gated to the platform company (migration 0127). Other
  // companies keep the full read view; the write affordances hide.
  const platformOwner = usePlatformOwner();
  const catalog = useQuery(costCatalogQuery),
    priceHistory = useQuery(priceHistoryQuery),
    qc = useQueryClient();
  const [activeSystem, setActiveSystem] = useState<RoofSystem>("Metal Roof");
  const [form, setForm] = useState({
      system: "Metal Roof",
      item: "",
      category: "materials",
      unit: "each",
      price: 0,
      description: "",
      photo_url: "",
    }),
    [id, setId] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  async function invalidateCatalog() {
    await qc.invalidateQueries({ queryKey: ["roof-cost-catalog"] });
    await qc.invalidateQueries({ queryKey: ["roof-material-templates"] });
    await qc.invalidateQueries({ queryKey: ["roof-cost-catalog-price-history"] });
  }
  async function save() {
    if (!form.item.trim() || !form.system.trim() || form.price < 0) {
      toast.error("Enter a system, item and valid price");
      return;
    }
    setBusy(true);
    const data = {
      system: form.system.trim(),
      item: form.item.trim(),
      category: form.category,
      unit: form.unit,
      unit_cents: Math.round(form.price * 100),
      description: form.description.trim(),
      photo_url: form.photo_url.trim() || null,
    };
    const previous = id ? rows.find((row) => row.id === id) : undefined;
    // description/photo_url are added by migration 0071; the generated
    // client types predate them, so cast to the generated shapes.
    const result = id
      ? await supabase
          .from("roof_cost_catalog")
          .update(data as unknown as Database["public"]["Tables"]["roof_cost_catalog"]["Update"])
          .eq("id", id)
      : await supabase
          .from("roof_cost_catalog")
          .insert(data as unknown as Database["public"]["Tables"]["roof_cost_catalog"]["Insert"])
          .select("id");
    setBusy(false);
    if (result.error) toast.error("Could not save price");
    else {
      // Supplier price watch (#8): a price changed through this form is
      // a price check too — record it in the history so the watch sees
      // every move, whichever door it came through. The RPC re-applies
      // the same unit_cents, so a history failure never undoes the save.
      const savedId = id ?? (result.data?.[0] as { id?: string } | undefined)?.id;
      if (savedId && (!previous || previous.unit_cents !== data.unit_cents)) {
        try {
          await recordCatalogPrice({
            itemId: savedId,
            unitCents: data.unit_cents,
            source: "",
            markVerified: false,
          });
        } catch {
          toast.warning("Price saved — the price-watch entry could not be recorded");
        }
      }
      await invalidateCatalog();
      setId(null);
      setForm({ ...form, item: "", price: 0, description: "", photo_url: "" });
      toast.success("Catalog price saved");
    }
  }
  const rows = catalog.data ?? [];
  const historyEntries = priceHistory.data ?? [];
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const visibleRows = rows.filter((c) => c.system === activeSystem);
  // Prices whose stored system matches no tab (a typo or different
  // spelling typed while the field was free text) are invisible in the
  // tabbed lists — surface them below so they can be found and fixed
  // instead of silently vanishing after a successful save.
  const orphanRows = rows.filter((c) => !(ROOF_TYPES as readonly string[]).includes(c.system));
  function editRow(c: (typeof rows)[number]) {
    setId(c.id);
    setForm({
      system: c.system,
      item: c.item,
      category: c.category,
      unit: c.unit,
      price: c.unit_cents / 100,
      description: c.description ?? "",
      photo_url: c.photo_url ?? "",
    });
  }
  return (
    <div>
      <SectionHeading title="Material & labor prices" />
      {!platformOwner && (
        <p className="mb-6 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          This is the shared platform price catalog, maintained by Roofer Masters. Your estimates
          price from it automatically; your own per-system pricing lives in Materials &amp;
          templates.
        </p>
      )}
      <PriceWatchPanel rows={rows} entries={historyEntries} />
      {platformOwner && (
        <form
          className="mb-8 grid gap-4 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Choice
            label="Roof system"
            value={form.system}
            onChange={(v) => setForm({ ...form, system: v })}
            options={[
              ...(form.system && !(ROOF_TYPES as readonly string[]).includes(form.system)
                ? [{ value: form.system, label: `${form.system} — not a standard system` }]
                : []),
              ...ROOF_TYPES.map((v) => ({ value: v, label: v })),
            ]}
          />
          <Field label="Item">
            <Input
              required
              value={form.item}
              onChange={(e) => setForm({ ...form, item: e.target.value })}
            />
          </Field>
          <Choice
            label="Cost category"
            value={form.category}
            onChange={(v) => setForm({ ...form, category: v })}
            options={COST_CATEGORIES.map((v) => ({ value: v, label: v.replaceAll("_", " ") }))}
          />
          <Field label="Unit">
            <Input
              required
              value={form.unit}
              onChange={(e) => setForm({ ...form, unit: e.target.value })}
            />
          </Field>
          <Field label="Price per unit ($)">
            <Input
              type="number"
              min={0}
              step="0.01"
              value={form.price}
              onChange={(e) => setForm({ ...form, price: Number(e.target.value) })}
            />
          </Field>
          <Field label="Description">
            <Textarea
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="What it is, specs, approvals, coverage."
            />
          </Field>
          <Field label="Photo URL">
            <Input
              value={form.photo_url}
              onChange={(e) => setForm({ ...form, photo_url: e.target.value })}
              placeholder="/materials/xfr-underlayment.jpg or https://…"
            />
          </Field>
          <Button className="self-end" disabled={busy} type="submit">
            <Save />
            {id ? "Update price" : "Save price"}
          </Button>
        </form>
      )}
      {catalog.error && <p className="text-destructive">Catalog unavailable.</p>}
      <Tabs
        value={activeSystem}
        onValueChange={(value) => setActiveSystem(value as RoofSystem)}
        className="mb-4"
      >
        <TabsList aria-label="Roof system prices" className="h-auto flex-wrap">
          {ROOF_TYPES.map((system) => {
            const count = rows.filter((c) => c.system === system).length;
            return (
              <TabsTrigger key={system} value={system} className="px-4 py-1.5">
                {systemTabLabel(system)}
                <span className="ml-1.5 text-xs font-medium text-muted-foreground">{count}</span>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-3">Photo</th>
              <th>System / item</th>
              <th>Category</th>
              <th>Unit price</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((c) => {
              const itemEntries = entriesForItem(historyEntries, c.id);
              const expanded = historyFor === c.id;
              return (
                <Fragment key={c.id}>
                  <tr className="border-t border-border">
                    <td className="py-4">
                      {c.photo_url ? (
                        <img
                          src={c.photo_url}
                          alt={c.item}
                          loading="lazy"
                          className="h-12 w-16 rounded object-cover"
                        />
                      ) : (
                        <div className="flex h-12 w-16 items-center justify-center rounded bg-muted text-muted-foreground">
                          <ImageOff className="size-5" />
                        </div>
                      )}
                    </td>
                    <td className="py-4">
                      <p className="font-semibold">{c.item}</p>
                      <p className="text-xs text-muted-foreground">{c.system}</p>
                      {c.description && (
                        <p className="mt-1 max-w-md text-xs text-muted-foreground">
                          {c.description}
                        </p>
                      )}
                    </td>
                    <td>{c.category.replaceAll("_", " ")}</td>
                    <td>
                      {money(c.unit_cents)} / {c.unit}
                      <PriceWatchBadges item={c} entries={historyEntries} />
                    </td>
                    <td className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Price history for ${c.item}`}
                        onClick={() => setHistoryFor(expanded ? null : c.id)}
                      >
                        History
                      </Button>
                      {platformOwner && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => editRow(c)}>
                            Edit
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            title="Delete catalog item"
                            aria-label="Delete catalog item"
                            onClick={async () => {
                              if (
                                !confirm(
                                  "Delete this catalog price? Saved estimates keep their prices.",
                                )
                              )
                                return;
                              const { error } = await supabase
                                .from("roof_cost_catalog")
                                .delete()
                                .eq("id", c.id);
                              if (error) toast.error("Could not delete item");
                              else await invalidateCatalog();
                            }}
                          >
                            <Trash2 />
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="border-t border-border bg-muted/30">
                      <td colSpan={5} className="px-4 py-4">
                        <p className="text-sm font-semibold">Price history</p>
                        {c.price_verified_at ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Checked against an invoice on{" "}
                            {new Date(c.price_verified_at).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })}
                            .
                          </p>
                        ) : (
                          <p className="mt-1 text-xs text-amber-700">
                            Never checked against an invoice — this is still a planning price.
                          </p>
                        )}
                        {itemEntries.length ? (
                          <ul className="mt-2 grid gap-1 text-sm">
                            {itemEntries
                              .slice()
                              .reverse()
                              .map((entry) => (
                                <li key={entry.id}>
                                  {money(entry.unit_cents)} / {c.unit} ·{" "}
                                  {new Date(entry.recorded_at).toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    year: "numeric",
                                  })}
                                  {entry.source ? ` · ${entry.source}` : ""}
                                </li>
                              ))}
                          </ul>
                        ) : (
                          <p className="mt-2 text-sm text-muted-foreground">
                            No prices recorded yet. Record the first one from a supplier invoice or
                            quote.
                          </p>
                        )}
                        {platformOwner && (
                          <div className="mt-3">
                            <RecordPriceForm item={c} />
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="py-8 text-sm text-muted-foreground">
          {platformOwner
            ? "No prices recorded. Add your supplier and labor prices."
            : "No prices recorded yet."}
        </p>
      )}
      {!!rows.length && !visibleRows.length && (
        <p className="py-8 text-sm text-muted-foreground">
          No prices recorded for {activeSystem} yet.
        </p>
      )}
      {orphanRows.length > 0 && (
        <div className="mt-8 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
          <h3 className="text-sm font-bold">Prices with an unrecognized roof system</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            These prices are recorded under a system name that matches no tab, so they don't appear
            in the lists above.
            {platformOwner &&
              " Edit one and choose its roof system from the list to file it where it belongs."}
          </p>
          <ul className="mt-3 grid gap-2">
            {orphanRows.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <span>
                  <span className="font-semibold">{c.item}</span>{" "}
                  <span className="text-muted-foreground">
                    — recorded as “{c.system}” · {money(c.unit_cents)} / {c.unit}
                  </span>
                </span>
                {platformOwner && (
                  <Button size="sm" variant="outline" onClick={() => editRow(c)}>
                    Edit
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {platformOwner && (
        <Button
          className="mt-4"
          variant="outline"
          onClick={() => {
            setId(null);
            setForm({
              ...form,
              system: activeSystem,
              item: "",
              price: 0,
              description: "",
              photo_url: "",
            });
          }}
        >
          <Plus /> New catalog item
        </Button>
      )}
    </div>
  );
}

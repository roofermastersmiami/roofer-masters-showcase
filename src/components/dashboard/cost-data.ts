import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

/**
 * description/photo_url were added to roof_cost_catalog by migration 0071
 * and price_verified_at by migration 0097; the generated client types
 * predate them, so widen the generated Row here (the same approach
 * MaterialsTemplates takes with its MaterialRow).
 */
export type CostCatalogRow = Database["public"]["Tables"]["roof_cost_catalog"]["Row"] & {
  description: string | null;
  photo_url: string | null;
  price_verified_at: string | null;
};

export const costCatalogQuery = queryOptions({
  queryKey: ["roof-cost-catalog"],
  queryFn: async () => {
    const { data, error } = await supabase.from("roof_cost_catalog").select("*").order("item");
    if (error) throw error;
    return (data ?? []) as unknown as CostCatalogRow[];
  },
});

// roof_cost_catalog_price_history arrives with migration 0097; the
// generated Supabase types pick it up when the migration is applied
// and types are regenerated. Until then these reads/writes go through
// the same scoped untyped handle the storm follow-ups use for their
// 0096 tables.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const priceDb = supabase as any;

/** One dated supplier price entry for a catalog item (migration 0097). */
export type CatalogPriceHistoryRow = {
  id: string;
  catalog_item_id: string;
  unit_cents: number;
  source: string;
  entered_by: string | null;
  recorded_at: string;
};

export const priceHistoryQuery = queryOptions({
  queryKey: ["roof-cost-catalog-price-history"],
  queryFn: async (): Promise<CatalogPriceHistoryRow[]> => {
    const { data, error } = await priceDb
      .from("roof_cost_catalog_price_history")
      .select("*")
      .order("recorded_at", { ascending: false });
    if (error) throw error;
    return (data ?? []) as CatalogPriceHistoryRow[];
  },
});

/**
 * Record a supplier price check through the record_catalog_price RPC
 * (migration 0097): the history entry and the catalog's current price
 * move in one transaction, so they can never drift apart.
 */
export async function recordCatalogPrice(input: {
  itemId: string;
  unitCents: number;
  source: string;
  markVerified: boolean;
}): Promise<void> {
  const { error } = await priceDb.rpc("record_catalog_price", {
    p_item_id: input.itemId,
    p_unit_cents: input.unitCents,
    p_source: input.source,
    p_mark_verified: input.markVerified,
  });
  if (error) throw error;
}

/** Stamp (or clear) the checked-against-an-invoice mark on a catalog item. */
export async function setCatalogPriceVerified(itemId: string, verifiedAt: string | null) {
  const { error } = await supabase
    .from("roof_cost_catalog")
    .update({
      price_verified_at: verifiedAt,
    } as unknown as Database["public"]["Tables"]["roof_cost_catalog"]["Update"])
    .eq("id", itemId);
  if (error) throw error;
}
export const invoiceProjectLinksQuery = queryOptions({
  queryKey: ["invoice-project-links"],
  queryFn: async () => {
    const { data, error } = await supabase.from("invoice_project_links").select("*");
    if (error) throw error;
    return data ?? [];
  },
});
export const expensesQuery = queryOptions({
  queryKey: ["crm-expenses"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("crm_expenses")
      .select("*")
      .order("incurred_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
  refetchInterval: 30000,
});

import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

/**
 * description/photo_url were added to roof_cost_catalog by migration 0071;
 * the generated client types predate them, so widen the generated Row here
 * (the same approach MaterialsTemplates takes with its MaterialRow).
 */
export type CostCatalogRow = Database["public"]["Tables"]["roof_cost_catalog"]["Row"] & {
  description: string | null;
  photo_url: string | null;
};

export const costCatalogQuery = queryOptions({
  queryKey: ["roof-cost-catalog"],
  queryFn: async () => {
    const { data, error } = await supabase.from("roof_cost_catalog").select("*").order("item");
    if (error) throw error;
    return (data ?? []) as unknown as CostCatalogRow[];
  },
});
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

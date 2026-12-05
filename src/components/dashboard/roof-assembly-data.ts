import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  roofAssemblyContentSchema,
  roofAssemblyItemsSchema,
  type AssemblyCatalogEntry,
  type RoofAssemblyContent,
  type RoofAssemblyRow,
} from "@/lib/roof-assemblies";

/**
 * Data access for roof_assemblies (migration 0084). The generated
 * Supabase types predate the table — the same lag as the 0071 catalog
 * columns — so rows are typed locally here and the table handle is cast,
 * exactly like proposal-template-data handles proposal_templates.
 * Nothing outside this module and the assemblies settings screen touches
 * the table from the browser; the permit workspace reads assemblies
 * through getPermitWorkspace instead.
 */
type AssembliesTable = {
  select: (columns: string) => {
    eq: (
      column: string,
      value: string,
    ) => {
      order: (
        column: string,
        options: { ascending: boolean },
      ) => {
        order: (
          column: string,
          options: { ascending: boolean },
        ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
      };
    };
  };
  insert: (
    payload: Record<string, unknown> | Record<string, unknown>[],
  ) => PromiseLike<{ error: { message: string } | null }>;
  update: (payload: Record<string, unknown>) => {
    eq: (
      column: string,
      value: string,
    ) => {
      eq: (column: string, value: string) => PromiseLike<{ error: { message: string } | null }>;
    };
  };
  delete: () => {
    eq: (
      column: string,
      value: string,
    ) => {
      eq: (column: string, value: string) => PromiseLike<{ error: { message: string } | null }>;
    };
  };
};

const assembliesTable = () =>
  (supabase as unknown as { from: (table: string) => AssembliesTable }).from("roof_assemblies");

type RawAssemblyRow = {
  id?: unknown;
  company_id?: unknown;
  name?: unknown;
  system?: unknown;
  description?: unknown;
  items?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
};

function toRow(raw: RawAssemblyRow): RoofAssemblyRow {
  const content = roofAssemblyContentSchema.parse({
    name: raw.name,
    system: raw.system,
    description: raw.description ?? "",
    items: roofAssemblyItemsSchema.parse(raw.items ?? []),
  });
  return {
    id: String(raw.id),
    company_id: String(raw.company_id),
    name: content.name,
    system: content.system,
    description: content.description,
    items: content.items,
    created_at: String(raw.created_at ?? ""),
    updated_at: String(raw.updated_at ?? ""),
  };
}

export const roofAssembliesQuery = (companyId: string | null) =>
  queryOptions({
    queryKey: ["roof-assemblies", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      if (!companyId) return [] as RoofAssemblyRow[];
      const { data, error } = await assembliesTable()
        .select("*")
        .eq("company_id", companyId)
        .order("system", { ascending: true })
        .order("name", { ascending: true });
      if (error) throw new Error(error.message);
      return ((data ?? []) as RawAssemblyRow[]).map(toRow);
    },
  });

export const assemblyCatalogQuery = queryOptions({
  queryKey: ["roof-assembly-catalog"],
  queryFn: async () => {
    const { data, error } = await supabase.from("roof_cost_catalog").select("*").order("item");
    if (error) throw error;
    return (data ?? []) as unknown as AssemblyCatalogEntry[];
  },
});

export async function saveRoofAssembly(
  companyId: string,
  content: RoofAssemblyContent,
  existingId?: string,
) {
  const payload: Record<string, unknown> = {
    company_id: companyId,
    name: content.name,
    system: content.system,
    description: content.description,
    items: content.items,
  };
  const result = existingId
    ? await assembliesTable().update(payload).eq("id", existingId).eq("company_id", companyId)
    : await assembliesTable().insert(payload);
  if (result.error) throw new Error(result.error.message);
}

export async function createStarterAssemblies(companyId: string, starters: RoofAssemblyContent[]) {
  if (!starters.length) return;
  const { error } = await assembliesTable().insert(
    starters.map((content) => ({
      company_id: companyId,
      name: content.name,
      system: content.system,
      description: content.description,
      items: content.items,
    })),
  );
  if (error) throw new Error(error.message);
}

export async function deleteRoofAssembly(companyId: string, id: string) {
  const { error } = await assembliesTable().delete().eq("id", id).eq("company_id", companyId);
  if (error) throw new Error(error.message);
}

/** The signed-in user's single company, resolved the same way the
 *  proposal templates screen resolves it: exactly one membership wins. */
export async function resolveAssemblyCompanyId(): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from("crm_company_memberships")
    .select("company_id, role")
    .eq("user_id", user.id);
  if (error || !data || data.length !== 1) return null;
  return (data[0]?.company_id as string) ?? null;
}

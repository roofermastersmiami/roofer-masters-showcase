import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import {
  proposalTemplateContentSchema,
  type ProposalSystem,
  type ProposalTemplateContent,
} from "@/lib/proposal-templates";

/**
 * Data access for proposal_templates (migration 0074). The generated
 * Supabase types predate the table — the same lag as the 0071 catalog
 * columns — so rows are typed locally here and payloads are cast to the
 * generated shapes, exactly like MaterialsTemplates handles
 * description/photo_url. Nothing outside this module touches the table.
 */
export type ProposalTemplateRow = {
  id: string;
  company_id: string;
  system: ProposalSystem;
  name: string;
  waste_pct: number;
  terms: string;
  sections: ProposalTemplateContent["sections"];
  /** The roof assembly this template takes its material stack from
   *  (migration 0087), or null when the template's own line items are
   *  the stack. The database guard trigger guarantees the assembly
   *  belongs to the same company. */
  assembly_id: string | null;
  created_at: string;
  updated_at: string;
};

type TemplatesTable = {
  select: (columns: string) => {
    eq: (
      column: string,
      value: string,
    ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };
  insert: (payload: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }>;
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

const templatesTable = () =>
  (supabase as unknown as { from: (table: string) => TemplatesTable }).from("proposal_templates");

function toRow(raw: Record<string, unknown>): ProposalTemplateRow {
  const content = proposalTemplateContentSchema.parse({
    name: raw["name"],
    waste_pct: Number(raw["waste_pct"]),
    terms: raw["terms"] ?? "",
    sections: raw["sections"] ?? [],
  });
  return {
    id: String(raw["id"]),
    company_id: String(raw["company_id"]),
    system: String(raw["system"]) as ProposalSystem,
    name: content.name,
    waste_pct: content.waste_pct,
    terms: content.terms,
    sections: content.sections,
    assembly_id: raw["assembly_id"] ? String(raw["assembly_id"]) : null,
    created_at: String(raw["created_at"] ?? ""),
    updated_at: String(raw["updated_at"] ?? ""),
  };
}

export const proposalTemplatesQuery = (companyId: string | null) =>
  queryOptions({
    queryKey: ["proposal-templates", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      if (!companyId) return [] as ProposalTemplateRow[];
      const { data, error } = await templatesTable().select("*").eq("company_id", companyId);
      if (error) throw new Error(error.message);
      return ((data ?? []) as Record<string, unknown>[]).map(toRow);
    },
  });

export async function saveProposalTemplate(
  companyId: string,
  system: ProposalSystem,
  content: ProposalTemplateContent,
  existingId?: string,
  /** The linked roof assembly (migration 0087); null unlinks. The
   *  picker only offers the company's own assemblies for this system,
   *  and the database guard trigger rejects any cross-company id. */
  assemblyId: string | null = null,
) {
  const payload: Record<string, unknown> = {
    company_id: companyId,
    system,
    name: content.name,
    waste_pct: content.waste_pct,
    terms: content.terms,
    sections: content.sections,
    assembly_id: assemblyId,
  };
  const result = existingId
    ? await templatesTable().update(payload).eq("id", existingId).eq("company_id", companyId)
    : await templatesTable().insert(payload);
  if (result.error) throw new Error(result.error.message);
}

export async function deleteProposalTemplate(companyId: string, id: string) {
  const { error } = await templatesTable().delete().eq("id", id).eq("company_id", companyId);
  if (error) throw new Error(error.message);
}

/** The signed-in user's single company, resolved the same way CrmShell
 *  resolves branding: exactly one membership wins; anything else is not
 *  a workspace this screen can act for. */
export async function resolveTemplateCompanyId(): Promise<string | null> {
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

export type InstantRateRow = Database["public"]["Tables"]["instant_roof_rates"]["Row"];

export const instantRatesQuery = queryOptions({
  queryKey: ["instant-roof-rates"],
  queryFn: async () => {
    const { data, error } = await supabase.from("instant_roof_rates").select("*");
    if (error) throw error;
    return (data ?? []) as InstantRateRow[];
  },
});

import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type { LeadStatus } from "@/lib/lead-schema";

export type Lead = Omit<Database["public"]["Tables"]["leads"]["Row"], "chat_token">;
export type LeadMessage = Database["public"]["Tables"]["lead_messages"]["Row"];

const LEAD_COLS =
  "id, created_at, updated_at, name, phone, email, address, service, message, source, status, notes, page, last_message_at, qualification, customer_id, pipeline_stage, company_id";

// Production has not yet received the coordinated company-ownership migration.
// Keep a legacy projection so the CRM remains usable until the approved cutover.
const LEGACY_LEAD_COLS =
  "id, created_at, updated_at, name, phone, email, address, service, message, source, status, notes, page, last_message_at, qualification, customer_id, pipeline_stage";

export const leadsQuery = queryOptions({
  queryKey: ["leads"],
  queryFn: async (): Promise<Lead[]> => {
    const primary = await supabase
      .from("leads")
      .select(LEAD_COLS)
      .order("created_at", { ascending: false })
      .limit(1000);
    if (!primary.error) return (primary.data ?? []) as Lead[];

    // The live pre-cutover schema has no leads.company_id. Retry only for
    // that specific schema-drift error; never mask permission/network failures.
    if (primary.error.code !== "42703" || !/company_id/i.test(primary.error.message)) {
      throw primary.error;
    }

    const legacy = await supabase
      .from("leads")
      .select(LEGACY_LEAD_COLS)
      .order("created_at", { ascending: false })
      .limit(1000);
    if (legacy.error) throw legacy.error;
    return (legacy.data ?? []).map((lead) => ({
      ...lead,
      company_id: null,
    })) as unknown as Lead[];
  },
  refetchInterval: 30_000,
});

export const messagesQuery = (leadId: string) =>
  queryOptions({
    queryKey: ["lead-messages", leadId],
    queryFn: async (): Promise<LeadMessage[]> => {
      const { data, error } = await supabase
        .from("lead_messages")
        .select("*")
        .eq("lead_id", leadId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    refetchInterval: 10_000,
  });

/**
 * The latest website-chat messages across conversations, feeding the
 * needs-reply indicator (sidebar badge + inbox rows) via
 * `chatLeadsAwaitingReply` in `@/lib/chat-attention`. Only the three
 * columns the attention check needs are read.
 */
export const chatAttentionQuery = queryOptions({
  queryKey: ["chat-attention"],
  queryFn: async (): Promise<{ lead_id: string; sender: string; created_at: string }[]> => {
    const { data, error } = await supabase
      .from("lead_messages")
      .select("lead_id, sender, created_at")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (error) throw error;
    return data ?? [];
  },
  refetchInterval: 30_000,
});

export type LeadContactPatch = {
  name?: string;
  phone?: string;
  email?: string;
  address?: string;
  service?: string;
};

export function useUpdateLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      vars: { id: string; status?: LeadStatus; notes?: string } & LeadContactPatch,
    ) => {
      const patch: { status?: LeadStatus; notes?: string } & LeadContactPatch = {};
      if (vars.status) patch.status = vars.status;
      if (vars.notes !== undefined) patch.notes = vars.notes;
      // Contact details are patchable in place from the lead sheet so a
      // lead that arrived with only an address (e.g. auto-created by a
      // measurement order) can be completed where the roofer reads it.
      if (vars.name !== undefined) patch.name = vars.name;
      if (vars.phone !== undefined) patch.phone = vars.phone;
      if (vars.email !== undefined) patch.email = vars.email;
      if (vars.address !== undefined) patch.address = vars.address;
      if (vars.service !== undefined) patch.service = vars.service;
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError || !auth.user) throw new Error("Sign in to update this customer");
      const { data: lead, error: leadError } = await supabase
        .from("leads")
        .select("id,company_id")
        .eq("id", vars.id)
        .maybeSingle();
      if (leadError || !lead?.company_id) throw new Error("Could not verify customer company");
      const { data: membership, error: membershipError } = await supabase
        .from("crm_company_memberships")
        .select("company_id")
        .eq("company_id", lead.company_id)
        .eq("user_id", auth.user.id)
        .in("role", ["owner", "admin", "office", "sales"])
        .maybeSingle();
      if (membershipError || !membership)
        throw new Error("You cannot update this company's customer");
      const { error } = await supabase
        .from("leads")
        .update(patch)
        .eq("id", vars.id)
        .eq("company_id", lead.company_id);
      if (error) throw error;
    },
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["leads"] });
      const prev = qc.getQueryData<Lead[]>(["leads"]);
      qc.setQueryData<Lead[]>(["leads"], (old) =>
        old?.map((l) =>
          l.id === vars.id ? { ...l, ...vars, status: vars.status ?? l.status } : l,
        ),
      );
      return { prev };
    },
    // The rollback alone is invisible: without a word here, a failed
    // save (e.g. the notes on a lead) looks exactly like a successful
    // one and the roofer trusts notes that were never stored.
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["leads"], ctx.prev);
      toast.error(
        "Could not save — your change was not stored. Check your connection and try again.",
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["leads"] }),
  });
}

export function formatWhen(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

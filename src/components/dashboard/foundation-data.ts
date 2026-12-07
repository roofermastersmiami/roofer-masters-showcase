import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { toast } from "sonner";
import type { JobStatus, PipelineStage } from "@/lib/crm-foundation";
import {
  automationDueAt,
  jobStatusAutomation,
  leadStageAutomation,
  type KanbanAutomationTask,
} from "@/lib/kanban-automation";

// NOTE (2026-11-30): `company_id` exists on leads, roof_jobs and crm_tasks in
// the LIVE database (verified via the Lovable connector) but not yet in the
// generated Supabase types. The queries below therefore use `.filter()` (plain
// string column) instead of `.eq()` for company scoping, `.overrideTypes()`
// for the selected rows, and one cast on the task insert. Do not hand-edit
// src/integrations/supabase/types.ts — regenerate it from the live database
// and these workarounds can be removed.
type CompanyLeadRow = { company_id: string | null; name: string | null };
type CompanyJobRow = {
  company_id: string | null;
  title: string | null;
  lead_id: string | null;
};

/**
 * Insert kanban drop-automation tasks, skipping any title that already has an
 * open task for the same lead — dragging a card back and forth must not pile
 * up duplicate follow-ups. Returns how many tasks were created.
 * Throws on a database error; callers treat that as a warning, never as a
 * reason to roll back the stage move that already saved.
 */
async function createAutomationTasks(
  companyId: string,
  tasks: KanbanAutomationTask[],
): Promise<number> {
  if (!tasks.length) return 0;
  const titles = [...new Set(tasks.map((t) => t.title))];
  const { data: existing, error: existingError } = await supabase
    .from("crm_tasks")
    .select("title, lead_id")
    .filter("company_id", "eq", companyId)
    .is("completed_at", null)
    .in("title", titles);
  if (existingError) throw existingError;
  const openTitles = new Set(
    (existing ?? [])
      .filter((t) => tasks.some((task) => task.leadId === t.lead_id))
      .map((t) => `${t.lead_id ?? ""}::${t.title}`),
  );
  const fresh = tasks.filter((t) => !openTitles.has(`${t.leadId ?? ""}::${t.title}`));
  if (!fresh.length) return 0;
  // `company_id` is in the live schema (see note above) but not in the
  // generated Insert type yet, so the rows are cast to it.
  const rows = fresh.map((t) => ({
    title: t.title,
    lead_id: t.leadId,
    company_id: companyId,
    due_at: automationDueAt(t.dueDays),
  })) as unknown as Database["public"]["Tables"]["crm_tasks"]["Insert"][];
  const { error } = await supabase.from("crm_tasks").insert(rows);
  if (error) throw error;
  return fresh.length;
}

export function useMoveStage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, stage }: { id: string; stage: PipelineStage }) => {
      const { data: auth } = await supabase.auth.getUser();
      const { data: leadRows, error: leadError } = await supabase
        .from("leads")
        .select("company_id, name")
        .eq("id", id)
        .overrideTypes<CompanyLeadRow[], { merge: false }>();
      // `id` is the primary key, so at most one row comes back.
      const lead = leadRows?.[0] ?? null;
      if (!auth.user || leadError || !lead?.company_id)
        throw new Error("Could not verify lead company");
      const { data: membership, error: membershipError } = await supabase
        .from("crm_company_memberships")
        .select("role")
        .eq("user_id", auth.user.id)
        .eq("company_id", lead.company_id)
        .in("role", ["owner", "admin", "office", "sales"])
        .maybeSingle();
      if (membershipError || !membership) throw new Error("You cannot update this lead");
      const { error } = await supabase
        .from("leads")
        .update({ pipeline_stage: stage })
        .eq("id", id)
        .filter("company_id", "eq", lead.company_id);
      if (error) throw error;
      return {
        companyId: lead.company_id,
        tasks: leadStageAutomation({ id, name: lead.name ?? "" }, stage),
      };
    },
    onSuccess: async (result) => {
      let created = 0;
      try {
        // The move already saved; a task failure must not undo it.
        created = await createAutomationTasks(result.companyId, result.tasks);
      } catch {
        toast.warning("Lead moved, but the follow-up task could not be created");
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["leads"] }),
        qc.invalidateQueries({ queryKey: ["crm-activity"] }),
        qc.invalidateQueries({ queryKey: ["crm-tasks"] }),
      ]);
      if (created > 0)
        toast.success(
          created === 1 ? "Follow-up task created" : `${created} follow-up tasks created`,
        );
    },
    onError: () => toast.error("Could not move this lead"),
  });
}

/**
 * Move a job between board stages. Mirrors useMoveStage, but the live RLS
 * policy for roof_jobs ("Company production roles manage jobs") only allows
 * company admins (owner/admin) and production_manager members to update a
 * job — office/sales can read jobs but not move them — so the membership
 * check here matches that policy instead of the lead one.
 */
export function useMoveJobStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, status }: { id: string; status: JobStatus }) => {
      const { data: auth } = await supabase.auth.getUser();
      const { data: jobRows, error: jobError } = await supabase
        .from("roof_jobs")
        .select("company_id, title, lead_id")
        .eq("id", id)
        .overrideTypes<CompanyJobRow[], { merge: false }>();
      // `id` is the primary key, so at most one row comes back.
      const job = jobRows?.[0] ?? null;
      if (!auth.user || jobError || !job?.company_id)
        throw new Error("Could not verify job company");
      const { data: membership, error: membershipError } = await supabase
        .from("crm_company_memberships")
        .select("role")
        .eq("user_id", auth.user.id)
        .eq("company_id", job.company_id)
        .in("role", ["owner", "admin", "production_manager"])
        .maybeSingle();
      if (membershipError || !membership) throw new Error("You cannot update this job");
      const { error } = await supabase
        .from("roof_jobs")
        .update({ status })
        .eq("id", id)
        .filter("company_id", "eq", job.company_id);
      if (error) throw error;
      return {
        companyId: job.company_id,
        tasks: jobStatusAutomation({ id, title: job.title ?? "", lead_id: job.lead_id }, status),
      };
    },
    onSuccess: async (result) => {
      let created = 0;
      try {
        created = await createAutomationTasks(result.companyId, result.tasks);
      } catch {
        toast.warning("Job moved, but the follow-up task could not be created");
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["roof-jobs"] }),
        qc.invalidateQueries({ queryKey: ["crm-tasks"] }),
      ]);
      if (created > 0)
        toast.success(
          created === 1 ? "Follow-up task created" : `${created} follow-up tasks created`,
        );
    },
    onError: () => toast.error("Could not move this job"),
  });
}
export const customersQuery = queryOptions({
  queryKey: ["crm-customers"],
  queryFn: async () => {
    const { data, error } = await supabase.from("crm_customers").select("*").order("name");
    if (error) throw error;
    return data ?? [];
  },
});
export const propertiesQuery = queryOptions({
  queryKey: ["crm-properties"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("crm_properties")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
});
export const activityQuery = queryOptions({
  queryKey: ["crm-activity"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("crm_activity")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    return data ?? [];
  },
  refetchInterval: 30000,
});
/**
 * One customer's full activity history. The shared activityQuery above
 * is the 100 newest rows across every customer (right for the
 * dashboard's recent-activity panel); filtering that window client-side
 * made a busy customer's older history silently disappear from their
 * own page. Keyed under ["crm-activity", leadId] so the existing
 * ["crm-activity"] invalidations still refresh it.
 */
export const leadActivityQuery = (leadId: string) =>
  queryOptions({
    queryKey: ["crm-activity", leadId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("crm_activity")
        .select("*")
        .eq("lead_id", leadId)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
  });

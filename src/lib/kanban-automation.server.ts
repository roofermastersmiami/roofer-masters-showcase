// tenant-audit: reviewed — the store runs on the service-role client and
// every read/write is filtered by the caller's company_id; task rows are
// created only for the lead being moved, inside that same company.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  automationDueAt,
  jobStatusAutomation,
  leadStageAutomation,
  type KanbanAutomationTask,
} from "./kanban-automation";
import type { JobStatus, PipelineStage } from "./crm-foundation";

/**
 * Server-side stage automation.
 *
 * The kanban boards create their follow-up tasks in the browser
 * (foundation-data.ts), but some stage changes never pass through a
 * board: a homeowner signing a proposal moves the lead to
 * contract_signed inside signSharedProposal, and before this module
 * existed the "Schedule project" task the board would have created
 * simply never appeared. Any server path that moves a lead or a job
 * must run the same automation through here so the follow-up exists
 * exactly once, whoever moved the card.
 */

export interface StageAutomationTaskRow {
  title: string;
  lead_id: string | null;
  company_id: string;
  due_at: string;
}

export interface StageAutomationStore {
  /** Open (not completed) tasks for one lead whose title is in `titles`. */
  openTasks(
    companyId: string,
    leadId: string | null,
    titles: string[],
  ): Promise<Array<{ title: string; lead_id: string | null }>>;
  insertTasks(rows: StageAutomationTaskRow[]): Promise<void>;
}

/** The production store, backed by a service-role Supabase client. */
export function createSupabaseStageAutomationStore(
  admin: SupabaseClient<Database>,
): StageAutomationStore {
  return {
    async openTasks(companyId, leadId, titles) {
      let query = admin
        .from("crm_tasks")
        .select("title, lead_id")
        .filter("company_id", "eq", companyId)
        .is("completed_at", null)
        .in("title", titles);
      query = leadId === null ? query.is("lead_id", null) : query.eq("lead_id", leadId);
      const { data, error } = await query;
      if (error) throw error;
      return data ?? [];
    },
    async insertTasks(rows) {
      if (!rows.length) return;
      // `company_id` is in the live schema but not in the generated
      // Insert type yet — the same cast foundation-data.ts uses.
      const { error } = await admin
        .from("crm_tasks")
        .insert(rows as unknown as Database["public"]["Tables"]["crm_tasks"]["Insert"][]);
      if (error) throw error;
    },
  };
}

/**
 * Create the follow-up tasks for a stage change, skipping any whose
 * title is already open for the same lead (the boards' de-duplication
 * rule). Returns how many tasks were created.
 */
export async function applyStageAutomation(
  store: StageAutomationStore,
  companyId: string,
  tasks: KanbanAutomationTask[],
  now: Date = new Date(),
): Promise<number> {
  if (!tasks.length) return 0;
  const titles = [...new Set(tasks.map((t) => t.title))];
  const leadIds = [...new Set(tasks.map((t) => t.leadId))];
  const open: Array<{ title: string; lead_id: string | null }> = [];
  for (const leadId of leadIds) {
    open.push(...(await store.openTasks(companyId, leadId, titles)));
  }
  const openKeys = new Set(open.map((t) => `${t.lead_id ?? ""}::${t.title}`));
  const fresh = tasks.filter((t) => !openKeys.has(`${t.leadId ?? ""}::${t.title}`));
  if (!fresh.length) return 0;
  await store.insertTasks(
    fresh.map((t) => ({
      title: t.title,
      lead_id: t.leadId,
      company_id: companyId,
      due_at: automationDueAt(t.dueDays, now),
    })),
  );
  return fresh.length;
}

/** The lead-board automation, run server-side for a lead that just moved. */
export async function applyLeadStageAutomation(
  store: StageAutomationStore,
  companyId: string,
  lead: { id: string; name: string },
  toStage: PipelineStage,
  now: Date = new Date(),
): Promise<number> {
  return applyStageAutomation(store, companyId, leadStageAutomation(lead, toStage), now);
}

/** The job-board automation, run server-side for a job that just moved. */
export async function applyJobStatusAutomation(
  store: StageAutomationStore,
  companyId: string,
  job: { id: string; title: string; lead_id: string | null },
  toStatus: JobStatus,
  now: Date = new Date(),
): Promise<number> {
  return applyStageAutomation(store, companyId, jobStatusAutomation(job, toStatus), now);
}

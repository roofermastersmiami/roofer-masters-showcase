import { describe, expect, it } from "vitest";
import {
  applyLeadStageAutomation,
  applyStageAutomation,
  type StageAutomationStore,
  type StageAutomationTaskRow,
} from "@/lib/kanban-automation.server";

/**
 * Server-side stage automation (QA sweep 2026-12-08): a stage change
 * that never passes through a kanban board — a homeowner signing a
 * proposal moves the lead to contract_signed inside a server function
 * — must create the same follow-up task the board creates, exactly
 * once. These tests drive applyStageAutomation against a fake store.
 */

function fakeStore(open: Array<{ title: string; lead_id: string | null }> = []) {
  const inserted: StageAutomationTaskRow[] = [];
  const store: StageAutomationStore = {
    async openTasks(_companyId, leadId, titles) {
      return open.filter((t) => t.lead_id === leadId && titles.includes(t.title));
    },
    async insertTasks(rows) {
      inserted.push(...rows);
    },
  };
  return { store, inserted };
}

const NOW = new Date("2026-12-08T12:00:00.000Z");

describe("applyLeadStageAutomation", () => {
  it("creates the Schedule project task when a lead lands on contract_signed", async () => {
    const { store, inserted } = fakeStore();
    const created = await applyLeadStageAutomation(
      store,
      "company-1",
      { id: "lead-1", name: "Maria Piega" },
      "contract_signed",
      NOW,
    );
    expect(created).toBe(1);
    expect(inserted).toEqual([
      {
        title: "Schedule project for Maria Piega",
        lead_id: "lead-1",
        company_id: "company-1",
        due_at: "2026-12-10T12:00:00.000Z",
      },
    ]);
  });

  it("creates the Prepare contract task on approved, like the board", async () => {
    const { store, inserted } = fakeStore();
    const created = await applyLeadStageAutomation(
      store,
      "company-1",
      { id: "lead-1", name: "Francisco" },
      "approved",
      NOW,
    );
    expect(created).toBe(1);
    expect(inserted[0]?.title).toBe("Prepare contract for Francisco");
    expect(inserted[0]?.due_at).toBe("2026-12-09T12:00:00.000Z");
  });

  it("does not duplicate a task that is already open for the lead", async () => {
    const { store, inserted } = fakeStore([
      { title: "Schedule project for Maria Piega", lead_id: "lead-1" },
    ]);
    const created = await applyLeadStageAutomation(
      store,
      "company-1",
      { id: "lead-1", name: "Maria Piega" },
      "contract_signed",
      NOW,
    );
    expect(created).toBe(0);
    expect(inserted).toEqual([]);
  });

  it("an open task for a DIFFERENT lead does not block creation", async () => {
    const { store, inserted } = fakeStore([
      { title: "Schedule project for Maria Piega", lead_id: "lead-2" },
    ]);
    const created = await applyLeadStageAutomation(
      store,
      "company-1",
      { id: "lead-1", name: "Maria Piega" },
      "contract_signed",
      NOW,
    );
    expect(created).toBe(1);
    expect(inserted).toHaveLength(1);
  });

  it("stages with no automation create nothing and never touch the store's insert", async () => {
    const { store, inserted } = fakeStore();
    const created = await applyStageAutomation(store, "company-1", [], NOW);
    expect(created).toBe(0);
    expect(inserted).toEqual([]);
  });
});

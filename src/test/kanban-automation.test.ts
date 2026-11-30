import { describe, expect, it } from "vitest";
import { automationDueAt, jobStatusAutomation, leadStageAutomation } from "@/lib/kanban-automation";
import { JOB_STATUSES, PIPELINE_STAGES } from "@/lib/crm-foundation";

const lead = { id: "lead-1", name: "Annel G." };

describe("lead stage-drop automation", () => {
  it("creates a follow-up task for every stage that needs one", () => {
    expect(leadStageAutomation(lead, "appointment_scheduled")).toEqual([
      { title: "Confirm appointment with Annel G.", dueDays: 1, leadId: "lead-1" },
    ]);
    expect(leadStageAutomation(lead, "inspection_completed")).toEqual([
      { title: "Send estimate to Annel G.", dueDays: 1, leadId: "lead-1" },
    ]);
    expect(leadStageAutomation(lead, "estimate_sent")).toEqual([
      { title: "Follow up estimate with Annel G.", dueDays: 3, leadId: "lead-1" },
    ]);
    expect(leadStageAutomation(lead, "follow_up")).toEqual([
      { title: "Follow up with Annel G.", dueDays: 2, leadId: "lead-1" },
    ]);
    expect(leadStageAutomation(lead, "approved")).toEqual([
      { title: "Prepare contract for Annel G.", dueDays: 1, leadId: "lead-1" },
    ]);
    expect(leadStageAutomation(lead, "contract_signed")).toEqual([
      { title: "Schedule project for Annel G.", dueDays: 2, leadId: "lead-1" },
    ]);
  });

  it("creates no task for the other stages — the move itself is already logged", () => {
    for (const stage of PIPELINE_STAGES) {
      if (
        [
          "appointment_scheduled",
          "inspection_completed",
          "estimate_sent",
          "follow_up",
          "approved",
          "contract_signed",
        ].includes(stage)
      )
        continue;
      expect(leadStageAutomation(lead, stage)).toEqual([]);
    }
  });

  it("never produces a customer-facing action", () => {
    for (const stage of PIPELINE_STAGES) {
      for (const task of leadStageAutomation(lead, stage)) {
        expect(task.title).not.toMatch(/email|whatsapp|send to|message/i);
      }
    }
  });
});

describe("job status-drop automation", () => {
  const job = { id: "job-1", title: "Metal roof — Coral Gables", lead_id: "lead-1" };

  it("creates a task when work starts, stalls, or finishes", () => {
    expect(jobStatusAutomation(job, "in_progress")).toEqual([
      { title: "Site check-in: Metal roof — Coral Gables", dueDays: 0, leadId: "lead-1" },
    ]);
    expect(jobStatusAutomation(job, "on_hold")).toEqual([
      { title: "Resolve hold on Metal roof — Coral Gables", dueDays: 1, leadId: "lead-1" },
    ]);
    expect(jobStatusAutomation(job, "completed")).toEqual([
      {
        title: "Final walkthrough and collect payment: Metal roof — Coral Gables",
        dueDays: 2,
        leadId: "lead-1",
      },
    ]);
  });

  it("creates nothing when a job moves back to Scheduled", () => {
    expect(jobStatusAutomation(job, "scheduled")).toEqual([]);
  });

  it("keeps the job's lead on the task so it shows in Follow-ups", () => {
    const tasks = jobStatusAutomation({ ...job, lead_id: null }, "completed");
    expect(tasks[0]?.leadId).toBeNull();
  });

  it("covers every job board stage", () => {
    expect(JOB_STATUSES).toEqual(["scheduled", "in_progress", "on_hold", "completed"]);
  });
});

describe("automationDueAt", () => {
  it("adds whole days to the drop time", () => {
    const now = new Date("2026-11-30T12:00:00.000Z");
    expect(automationDueAt(0, now)).toBe("2026-11-30T12:00:00.000Z");
    expect(automationDueAt(3, now)).toBe("2026-12-03T12:00:00.000Z");
  });
});

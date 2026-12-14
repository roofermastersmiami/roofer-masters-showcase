import { describe, expect, it } from "vitest";
import {
  appointmentWriteErrorMessage,
  draftForSlot,
  draftToTimes,
  entriesOnDay,
  formatTimeValue,
  monthCellItems,
  shiftedAppointmentTimes,
  shiftedEntryTimes,
  sortEntriesByTime,
  timeOptions,
  timeOptionsWithValue,
  validateAppointmentStart,
  validateEntryDraft,
  type CalendarEntry,
  type CalendarEntryDraft,
} from "@/lib/calendar-entries";

function entry(overrides: Partial<CalendarEntry>): CalendarEntry {
  return {
    id: "entry-1",
    company_id: "company-1",
    lead_id: null,
    title: "Entry",
    notes: "",
    due_at: new Date(2026, 11, 8, 9, 0).toISOString(),
    ends_at: new Date(2026, 11, 8, 10, 0).toISOString(),
    all_day: false,
    completed_at: null,
    created_at: new Date(2026, 11, 1).toISOString(),
    ...overrides,
  };
}

const DAY = new Date(2026, 11, 8); // Tuesday, Dec 8 2026 (local)

describe("multiple entries on one date", () => {
  // Fredy's clarification (2026-12-05): no one-entry-per-day limit. A 9 AM
  // inspection, a 12 PM lunch task and a 3 PM call all live on the same date,
  // each with its own start time.
  const inspection = entry({
    id: "e-inspection",
    title: "Inspect the Alvarez roof",
    due_at: new Date(2026, 11, 8, 9, 0).toISOString(),
    ends_at: new Date(2026, 11, 8, 10, 0).toISOString(),
  });
  const lunch = entry({
    id: "e-lunch",
    title: "Lunch — do the estimate paperwork",
    due_at: new Date(2026, 11, 8, 12, 0).toISOString(),
    ends_at: new Date(2026, 11, 8, 13, 0).toISOString(),
  });
  const call = entry({
    id: "e-call",
    title: "Call the supplier",
    due_at: new Date(2026, 11, 8, 15, 0).toISOString(),
    ends_at: new Date(2026, 11, 8, 15, 30).toISOString(),
  });
  const otherDay = entry({
    id: "e-other",
    title: "Tomorrow thing",
    due_at: new Date(2026, 11, 9, 9, 0).toISOString(),
    ends_at: new Date(2026, 11, 9, 10, 0).toISOString(),
  });

  it("keeps all three same-day entries and returns them in time order", () => {
    const result = entriesOnDay([call, otherDay, lunch, inspection], DAY);
    expect(result.map((e) => e.id)).toEqual(["e-inspection", "e-lunch", "e-call"]);
  });

  it("sorts out-of-order entries by start time", () => {
    expect(sortEntriesByTime([call, inspection, lunch]).map((e) => e.id)).toEqual([
      "e-inspection",
      "e-lunch",
      "e-call",
    ]);
  });

  it("puts all-day entries first without dropping timed ones", () => {
    const allDay = entry({ id: "e-allday", title: "Permit office run", all_day: true });
    const result = entriesOnDay([lunch, allDay, inspection], DAY);
    expect(result.map((e) => e.id)).toEqual(["e-allday", "e-inspection", "e-lunch"]);
  });

  it("includes an entry that spans into the day", () => {
    const spanning = entry({
      id: "e-span",
      title: "Overnight delivery watch",
      due_at: new Date(2026, 11, 7, 23, 0).toISOString(),
      ends_at: new Date(2026, 11, 8, 1, 0).toISOString(),
    });
    expect(entriesOnDay([spanning], DAY).map((e) => e.id)).toEqual(["e-span"]);
  });

  it("month cells show the first items and count the rest", () => {
    const items = entriesOnDay([inspection, lunch, call], DAY);
    const extra = entry({
      id: "e-extra",
      title: "Fourth thing",
      due_at: new Date(2026, 11, 8, 17, 0).toISOString(),
      ends_at: new Date(2026, 11, 8, 18, 0).toISOString(),
    });
    const { visible, overflow } = monthCellItems([...items, extra], 3);
    expect(visible).toHaveLength(3);
    expect(overflow).toBe(1);
  });
});

describe("entry drafts", () => {
  const base: CalendarEntryDraft = {
    title: "Lunch — call the supplier",
    date: "2026-12-08",
    allDay: false,
    startTime: "12:00",
    endTime: "13:00",
    notes: "",
    leadId: null,
  };

  it("accepts a timed entry with its own start and end", () => {
    expect(validateEntryDraft(base)).toEqual({ ok: true });
    const times = draftToTimes(base);
    expect(new Date(times.due_at).getHours()).toBe(12);
    expect(new Date(times.ends_at!).getHours()).toBe(13);
  });

  it("rejects an empty title", () => {
    expect(validateEntryDraft({ ...base, title: "  " }).ok).toBe(false);
  });

  it("rejects an end that is not after the start", () => {
    expect(validateEntryDraft({ ...base, endTime: "12:00" }).ok).toBe(false);
    expect(validateEntryDraft({ ...base, endTime: "11:00" }).ok).toBe(false);
  });

  it("accepts an all-day entry and spans it across the whole date", () => {
    const draft = { ...base, allDay: true };
    expect(validateEntryDraft(draft)).toEqual({ ok: true });
    const times = draftToTimes(draft);
    const start = new Date(times.due_at);
    const end = new Date(times.ends_at!);
    expect(start.getHours()).toBe(0);
    expect(end.getTime() - start.getTime()).toBe(24 * 3600000);
  });

  it("prefills a create draft from a tapped day and hour", () => {
    const draft = draftForSlot(DAY, 12);
    expect(draft.date).toBe("2026-12-08");
    expect(draft.startTime).toBe("12:00");
    expect(draft.endTime).toBe("13:00");
  });
});

describe("dragging an entry to another day", () => {
  it("keeps the time of day and the duration", () => {
    const timed = entry({
      due_at: new Date(2026, 11, 8, 9, 15).toISOString(),
      ends_at: new Date(2026, 11, 8, 10, 45).toISOString(),
    });
    const times = shiftedEntryTimes(timed, new Date(2026, 11, 11));
    const start = new Date(times.due_at);
    const end = new Date(times.ends_at!);
    expect([start.getDate(), start.getHours(), start.getMinutes()]).toEqual([11, 9, 15]);
    expect(end.getTime() - start.getTime()).toBe(90 * 60000);
  });

  it("crosses a month boundary in both directions", () => {
    const jan31 = entry({
      due_at: new Date(2027, 0, 31, 14, 0).toISOString(),
      ends_at: new Date(2027, 0, 31, 15, 0).toISOString(),
    });
    const forward = shiftedEntryTimes(jan31, new Date(2027, 1, 2));
    expect(new Date(forward.due_at).getMonth()).toBe(1);
    expect(new Date(forward.due_at).getDate()).toBe(2);
    const back = shiftedEntryTimes(jan31, new Date(2027, 0, 30));
    expect(new Date(back.due_at).getDate()).toBe(30);
    expect(new Date(back.due_at).getHours()).toBe(14);
  });

  it("moves an all-day entry as a whole-day span on the target day", () => {
    const allDay = entry({
      all_day: true,
      due_at: new Date(2026, 11, 8, 0, 0).toISOString(),
      ends_at: new Date(2026, 11, 9, 0, 0).toISOString(),
    });
    const times = shiftedEntryTimes(allDay, new Date(2026, 11, 14));
    const start = new Date(times.due_at);
    const end = new Date(times.ends_at!);
    expect([start.getDate(), start.getHours()]).toEqual([14, 0]);
    expect(end.getTime() - start.getTime()).toBe(24 * 3600000);
  });

  it("keeps a point-in-time entry end-less", () => {
    const point = entry({ ends_at: null });
    expect(shiftedEntryTimes(point, new Date(2026, 11, 9)).ends_at).toBeNull();
  });
});

describe("dragging an appointment to another day", () => {
  const visit = {
    start_time: new Date(2027, 0, 31, 10, 0).toISOString(),
    end_time: new Date(2027, 0, 31, 11, 30).toISOString(),
  };

  it("keeps the time of day and the booked duration across a month boundary", () => {
    const { start, end } = shiftedAppointmentTimes(visit, new Date(2027, 1, 2));
    expect([start.getMonth(), start.getDate(), start.getHours()]).toEqual([1, 2, 10]);
    expect(end.getTime() - start.getTime()).toBe(90 * 60000);
  });

  it("judges a dropped start with the editor's rule and message", () => {
    const now = new Date(2026, 11, 14, 9, 0);
    expect(validateAppointmentStart(new Date(2026, 11, 15, 10, 0), now)).toBeNull();
    // Off the hour, in the past, and not a date at all are all refused
    // with the exact words the reschedule editor shows.
    expect(validateAppointmentStart(new Date(2026, 11, 15, 10, 30), now)).toBe(
      "Choose a future appointment time on the hour",
    );
    expect(validateAppointmentStart(new Date(2026, 11, 14, 8, 0), now)).toBe(
      "Choose a future appointment time on the hour",
    );
    expect(validateAppointmentStart(new Date("not a date"), now)).toBe(
      "Choose a future appointment time on the hour",
    );
  });

  it("maps a database overlap refusal to the conflict message", () => {
    expect(
      appointmentWriteErrorMessage({ message: "duplicate key value violates exclusion: overlap" }),
    ).toBe("That time conflicts with another appointment");
    expect(appointmentWriteErrorMessage({ message: "outside business hours" })).toBe(
      "Could not save changes. Check business hours and availability.",
    );
    expect(appointmentWriteErrorMessage({})).toBe(
      "Could not save changes. Check business hours and availability.",
    );
  });
});

describe("time dropdown options", () => {
  it("labels times in 12-hour form across the AM/PM boundaries", () => {
    expect(formatTimeValue("00:00")).toBe("12:00 AM");
    expect(formatTimeValue("00:15")).toBe("12:15 AM");
    expect(formatTimeValue("09:00")).toBe("9:00 AM");
    expect(formatTimeValue("11:45")).toBe("11:45 AM");
    expect(formatTimeValue("12:00")).toBe("12:00 PM");
    expect(formatTimeValue("12:15")).toBe("12:15 PM");
    expect(formatTimeValue("13:00")).toBe("1:00 PM");
    expect(formatTimeValue("23:45")).toBe("11:45 PM");
  });

  it("lists every quarter hour of the day in order", () => {
    const options = timeOptions();
    expect(options).toHaveLength(96);
    expect(options[0]).toEqual({ value: "00:00", label: "12:00 AM" });
    expect(options[36]).toEqual({ value: "09:00", label: "9:00 AM" });
    expect(options[48]).toEqual({ value: "12:00", label: "12:00 PM" });
    expect(options[95]).toEqual({ value: "23:45", label: "11:45 PM" });
  });

  it("keeps an on-step value without duplicating it", () => {
    const options = timeOptionsWithValue("09:00");
    expect(options).toHaveLength(96);
    expect(options.filter((option) => option.value === "09:00")).toHaveLength(1);
  });

  it("inserts an off-step saved time in order instead of rounding it", () => {
    const options = timeOptionsWithValue("09:07");
    expect(options).toHaveLength(97);
    const at = options.findIndex((option) => option.value === "09:07");
    expect(options[at]).toEqual({ value: "09:07", label: "9:07 AM" });
    expect(options[at - 1]?.value).toBe("09:00");
    expect(options[at + 1]?.value).toBe("09:15");
  });
});

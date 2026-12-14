import { addDays, differenceInCalendarDays, format, isSameDay, startOfDay } from "date-fns";

/**
 * Manual calendar entries.
 *
 * A manual entry is a `crm_tasks` row flagged `calendar_event`. The owner
 * types it on the appointment calendar (a lunch-time task, a personal call,
 * an errand) and it renders next to the booked customer visits in
 * `appointments`. Because it is a task, the same entry also surfaces in
 * Follow-ups, the dashboard tasks panel, the overdue alert and the shell
 * notification center with no extra plumbing.
 *
 * There is deliberately no limit on how many entries share a date or a start
 * time: every entry carries its own start (and optional end), and the day
 * views list all of them in time order.
 */
export type CalendarEntry = {
  id: string;
  company_id: string;
  lead_id: string | null;
  title: string;
  notes: string;
  /** Start of the entry (the task's due_at). */
  due_at: string;
  /** End of the entry; null means point-in-time. */
  ends_at: string | null;
  all_day: boolean;
  completed_at: string | null;
  created_at: string;
};

export type CalendarEntryDraft = {
  title: string;
  /** Local calendar date, yyyy-MM-dd. */
  date: string;
  allDay: boolean;
  /** Local start time, HH:mm. Ignored when allDay. */
  startTime: string;
  /** Local end time, HH:mm. Ignored when allDay. */
  endTime: string;
  notes: string;
  leadId: string | null;
};

/** Default length used when an entry has no explicit end. */
export const DEFAULT_ENTRY_MINUTES = 60;

export function entryStart(entry: Pick<CalendarEntry, "due_at">): Date {
  return new Date(entry.due_at);
}

export function entryEnd(entry: Pick<CalendarEntry, "due_at" | "ends_at" | "all_day">): Date {
  if (entry.ends_at) return new Date(entry.ends_at);
  const start = entryStart(entry);
  if (entry.all_day) return addDays(startOfDay(start), 1);
  return new Date(start.getTime() + DEFAULT_ENTRY_MINUTES * 60000);
}

/** All-day entries first, then by start time, then by title for stability. */
export function sortEntriesByTime<T extends Pick<CalendarEntry, "due_at" | "all_day" | "title">>(
  entries: readonly T[],
): T[] {
  return [...entries].sort((a, b) => {
    if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
    const byTime = Date.parse(a.due_at) - Date.parse(b.due_at);
    if (byTime !== 0) return byTime;
    return a.title.localeCompare(b.title);
  });
}

/**
 * Every entry that touches `day`: entries starting that day, all-day entries
 * for that day, and timed entries spanning into it. Sorted by time.
 */
export function entriesOnDay<
  T extends Pick<CalendarEntry, "due_at" | "ends_at" | "all_day" | "title">,
>(entries: readonly T[], day: Date): T[] {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = dayStart + 24 * 3600000;
  return sortEntriesByTime(
    entries.filter((entry) => {
      const start = entryStart(entry).getTime();
      if (entry.all_day) return isSameDay(entryStart(entry), day);
      const end = entryEnd(entry).getTime();
      return start < dayEnd && end > dayStart;
    }),
  );
}

export function validateEntryDraft(
  draft: CalendarEntryDraft,
): { ok: true } | { ok: false; error: string } {
  if (!draft.title.trim()) return { ok: false, error: "Give the entry a title" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date))
    return { ok: false, error: "Pick a date for the entry" };
  if (!draft.allDay) {
    if (!/^\d{2}:\d{2}$/.test(draft.startTime) || !/^\d{2}:\d{2}$/.test(draft.endTime))
      return { ok: false, error: "Pick a start and end time" };
    const { due_at, ends_at } = draftToTimes(draft);
    if (!ends_at || Date.parse(ends_at) <= Date.parse(due_at))
      return { ok: false, error: "The end time must be after the start time" };
  }
  return { ok: true };
}

/** Convert a draft's local date/times into the stored timestamptz pair. */
export function draftToTimes(draft: CalendarEntryDraft): {
  due_at: string;
  ends_at: string | null;
} {
  if (draft.allDay) {
    const start = new Date(`${draft.date}T00:00:00`);
    return { due_at: start.toISOString(), ends_at: addDays(start, 1).toISOString() };
  }
  const start = new Date(`${draft.date}T${draft.startTime}:00`);
  const end = new Date(`${draft.date}T${draft.endTime}:00`);
  return { due_at: start.toISOString(), ends_at: end.toISOString() };
}

/** Prefill a draft from an existing entry (edit) or a tapped slot (create). */
export function draftFromEntry(entry: CalendarEntry): CalendarEntryDraft {
  const start = entryStart(entry);
  const end = entryEnd(entry);
  return {
    title: entry.title,
    date: format(start, "yyyy-MM-dd"),
    allDay: entry.all_day,
    startTime: format(start, "HH:mm"),
    endTime: format(end, "HH:mm"),
    notes: entry.notes ?? "",
    leadId: entry.lead_id,
  };
}

export function draftForSlot(day: Date, hour?: number): CalendarEntryDraft {
  const startHour = hour ?? Math.min(new Date().getHours() + 1, 22);
  const start = `${String(startHour).padStart(2, "0")}:00`;
  const end = `${String(Math.min(startHour + 1, 23)).padStart(2, "0")}:00`;
  return {
    title: "",
    date: format(day, "yyyy-MM-dd"),
    allDay: false,
    startTime: start,
    endTime: end,
    notes: "",
    leadId: null,
  };
}

/**
 * Times for a manual entry dragged to another day: the whole entry
 * shifts by the calendar-day delta between its start day and the
 * target day, so the time of day and the duration are preserved
 * exactly. An all-day entry's stored span is already midnight to
 * midnight, so it lands on the target day untouched in shape. An
 * entry with no stored end stays point-in-time.
 */
export function shiftedEntryTimes(
  entry: Pick<CalendarEntry, "due_at" | "ends_at">,
  targetDay: Date,
): { due_at: string; ends_at: string | null } {
  const delta = differenceInCalendarDays(targetDay, entryStart(entry));
  return {
    due_at: addDays(entryStart(entry), delta).toISOString(),
    ends_at: entry.ends_at ? addDays(new Date(entry.ends_at), delta).toISOString() : null,
  };
}

/**
 * The appointment start rule shared by the reschedule editor and by
 * drag-and-drop, so a drop is judged exactly like a typed reschedule:
 * a real time, on the hour, in the future. Returns the message to
 * show, or null when the start is acceptable.
 */
export function validateAppointmentStart(start: Date, now: Date = new Date()): string | null {
  if (Number.isNaN(start.getTime()) || start.getMinutes() !== 0 || start.getTime() <= now.getTime())
    return "Choose a future appointment time on the hour";
  return null;
}

/**
 * A booked visit dragged to another day: same calendar-day shift as
 * a manual entry, so the visit keeps its time of day and its booked
 * duration.
 */
export function shiftedAppointmentTimes(
  appointment: { start_time: string; end_time: string },
  targetDay: Date,
): { start: Date; end: Date } {
  const start = new Date(appointment.start_time);
  const end = new Date(appointment.end_time);
  const delta = differenceInCalendarDays(targetDay, start);
  return { start: addDays(start, delta), end: addDays(end, delta) };
}

/**
 * The message for a refused appointments write, shared by the
 * reschedule editor and drag-and-drop: the database's overlap refusal
 * is a scheduling conflict; anything else is the business-hours /
 * availability refusal.
 */
export function appointmentWriteErrorMessage(error: { message?: string | null }): string {
  return error.message?.toLowerCase().includes("overlap")
    ? "That time conflicts with another appointment"
    : "Could not save changes. Check business hours and availability.";
}

export function formatEntryTime(
  entry: Pick<CalendarEntry, "due_at" | "ends_at" | "all_day">,
): string {
  if (entry.all_day) return "All day";
  const start = entryStart(entry);
  if (!entry.ends_at) return format(start, "h:mm a");
  return `${format(start, "h:mm a")} – ${format(entryEnd(entry), "h:mm a")}`;
}

/** One choice in the entry form's time dropdowns. */
export type TimeOption = {
  /** The draft's stored form: "HH:mm" in 24-hour time. */
  value: string;
  /** What the roofer sees: "9:00 AM". */
  label: string;
};

/** "HH:mm" (24-hour) → its 12-hour label with AM/PM ("09:00" → "9:00 AM"). */
export function formatTimeValue(value: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const hour24 = Number(match[1]);
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${match[2]} ${hour24 < 12 ? "AM" : "PM"}`;
}

/** Every quarter hour of the day, in order — the dropdown's full list. */
export function timeOptions(): TimeOption[] {
  const options: TimeOption[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
    const value = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(
      minutes % 60,
    ).padStart(2, "0")}`;
    options.push({ value, label: formatTimeValue(value) });
  }
  return options;
}

/**
 * The dropdown list for a field holding `value`. A saved time can sit off
 * the quarter-hour steps (an entry stored at 9:07, say); it is inserted in
 * time order so the field shows and keeps it exactly — never rounded.
 */
export function timeOptionsWithValue(value: string): TimeOption[] {
  const options = timeOptions();
  if (!/^\d{2}:\d{2}$/.test(value) || options.some((option) => option.value === value)) {
    return options;
  }
  const at = options.findIndex((option) => option.value > value);
  const extra = { value, label: formatTimeValue(value) };
  if (at === -1) return [...options, extra];
  return [...options.slice(0, at), extra, ...options.slice(at)];
}

/** One row in a day listing: either a booked visit or a manual entry. */
export type DayItem = {
  key: string;
  kind: "appointment" | "manual";
  start: Date;
  allDay: boolean;
  title: string;
  timeLabel: string;
};

export function monthCellItems<T>(
  items: readonly T[],
  limit = 3,
): { visible: T[]; overflow: number } {
  return { visible: items.slice(0, limit), overflow: Math.max(0, items.length - limit) };
}

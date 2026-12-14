import { useMemo, useState } from "react";
import {
  addDays,
  addWeeks,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subWeeks,
} from "date-fns";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ExternalLink,
  Pencil,
  Phone,
  Mail,
  MapPin,
  Plus,
  Trash2,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { leadsQuery, type Lead } from "@/components/dashboard/data";
import {
  draftForSlot,
  draftFromEntry,
  draftToTimes,
  entriesOnDay,
  entryStart,
  formatEntryTime,
  monthCellItems,
  timeOptionsWithValue,
  validateEntryDraft,
  type CalendarEntry,
  type CalendarEntryDraft,
} from "@/lib/calendar-entries";

type Appointment = {
  id: string;
  lead_id: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  property_address: string;
  service_type: string;
  start_time: string;
  end_time: string;
  status: "Scheduled" | "Completed" | "Cancelled";
  notes: string;
  source: string;
};

/** One thing shown on a calendar day: a booked visit or a manual entry. */
type DayItem = {
  key: string;
  kind: "appointment" | "manual";
  start: Date;
  allDay: boolean;
  title: string;
  appointment?: Appointment;
  entry?: CalendarEntry;
};

const serviceColors: Record<string, string> = {
  "Roof Inspection": "border-sky-500 bg-sky-500/10",
  "Leak Repair": "border-rose-500 bg-rose-500/10",
  "Full Replacement Estimate": "border-violet-500 bg-violet-500/10",
  "Roof Repair": "border-orange-500 bg-orange-500/10",
  "Gutter Estimate": "border-emerald-500 bg-emerald-500/10",
  Other: "border-muted-foreground bg-muted",
};
const manualColor = "border-amber-500 bg-amber-500/10";
/** Week grid hours: wide enough for real work entries, not just bookings. */
const hours = Array.from({ length: 13 }, (_, index) => index + 7);
/** Day view lists every hour so no entry can hide outside the grid. */
const dayHours = Array.from({ length: 24 }, (_, index) => index);

/**
 * Resolve the company a new task/entry belongs to, mirroring FollowUps:
 * a linked lead's company wins; otherwise the caller's single office/sales
 * membership. RLS enforces the same boundary server-side.
 */
async function resolveTaskCompanyId(leadId: string | null): Promise<string> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Sign in to save a calendar entry");
  let companyId: string | null = null;
  if (leadId) {
    const { data: lead, error: leadError } = await supabase
      .from("leads")
      .select("company_id")
      .eq("id", leadId)
      .maybeSingle();
    if (leadError || !lead?.company_id) throw new Error("Could not verify customer company");
    companyId = lead.company_id;
  } else {
    const { data: memberships, error: membershipError } = await supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", auth.user.id)
      .in("role", ["owner", "admin", "office", "sales"]);
    if (membershipError || memberships?.length !== 1 || !memberships[0])
      throw new Error("A single office or sales company membership is required");
    companyId = memberships[0].company_id;
  }
  const { data: membership, error: membershipError } = await supabase
    .from("crm_company_memberships")
    .select("role")
    .eq("company_id", companyId)
    .eq("user_id", auth.user.id)
    .in("role", ["owner", "admin", "office", "sales"])
    .maybeSingle();
  if (membershipError || !membership)
    throw new Error("You cannot save calendar entries for this company");
  return companyId;
}

/**
 * One time field of the entry form: a scroll-down list of the day's
 * quarter hours, each written with AM/PM, instead of the browser's
 * type-it-in time box (which renders differently in every browser).
 * The draft keeps its "HH:mm" string, so saving is unchanged; a saved
 * time off the quarter-hour steps is added to the list as-is.
 */
function TimeSelect({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const options = useMemo(() => timeOptionsWithValue(value), [value]);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} aria-label={label} className="h-11">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function CalendarEntryDialog({
  entry,
  initial,
  leads,
  onClose,
  onSaved,
}: {
  /** Existing entry when editing; null when creating. */
  entry: CalendarEntry | null;
  initial: CalendarEntryDraft;
  leads: Lead[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<CalendarEntryDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const db = supabase as any;
  const set = (patch: Partial<CalendarEntryDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async () => {
    const check = validateEntryDraft(draft);
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    setSaving(true);
    try {
      const times = draftToTimes(draft);
      const payload = {
        title: draft.title.trim(),
        notes: draft.notes.trim(),
        lead_id: draft.leadId,
        due_at: times.due_at,
        ends_at: times.ends_at,
        all_day: draft.allDay,
      };
      if (entry) {
        const { error } = await db
          .from("crm_tasks")
          .update(payload)
          .eq("id", entry.id)
          .eq("company_id", entry.company_id);
        if (error) throw error;
        toast.success("Entry updated");
      } else {
        const companyId = await resolveTaskCompanyId(draft.leadId);
        const { error } = await db
          .from("crm_tasks")
          .insert({ ...payload, company_id: companyId, calendar_event: true });
        if (error) throw error;
        toast.success("Entry added to your calendar");
      }
      await onSaved();
      onClose();
    } catch {
      toast.error("Could not save the entry");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!entry) return;
    setSaving(true);
    try {
      const { error } = await db
        .from("crm_tasks")
        .delete()
        .eq("id", entry.id)
        .eq("company_id", entry.company_id);
      if (error) throw error;
      toast.success("Entry deleted");
      await onSaved();
      onClose();
    } catch {
      toast.error("Could not delete the entry");
    } finally {
      setSaving(false);
    }
  };

  const toggleComplete = async () => {
    if (!entry) return;
    setSaving(true);
    try {
      const { error } = await db
        .from("crm_tasks")
        .update({ completed_at: entry.completed_at ? null : new Date().toISOString() })
        .eq("id", entry.id)
        .eq("company_id", entry.company_id);
      if (error) throw error;
      toast.success(entry.completed_at ? "Entry reopened" : "Entry marked done");
      await onSaved();
      onClose();
    } catch {
      toast.error("Could not update the entry");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{entry ? "Edit calendar entry" : "Add to calendar"}</DialogTitle>
          <DialogDescription>
            Your own entry — a task, a call, anything you want to be reminded about. It also shows
            in Follow-ups when it comes due.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="entry-title" className="text-sm font-medium">
              What do you need to do?
            </label>
            <Input
              id="entry-title"
              className="h-11"
              maxLength={180}
              value={draft.title}
              onChange={(event) => set({ title: event.target.value })}
              placeholder="Lunch — call the supplier"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="entry-date" className="text-sm font-medium">
              Date
            </label>
            <Input
              id="entry-date"
              type="date"
              className="h-11"
              value={draft.date}
              onChange={(event) => set({ date: event.target.value })}
            />
          </div>
          <div className="flex min-h-11 items-center justify-between gap-3">
            <label htmlFor="entry-all-day" className="text-sm font-medium">
              All day
            </label>
            <Switch
              id="entry-all-day"
              checked={draft.allDay}
              onCheckedChange={(checked) => set({ allDay: checked })}
            />
          </div>
          {!draft.allDay && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="entry-start" className="text-sm font-medium">
                  Start time
                </label>
                <TimeSelect
                  id="entry-start"
                  label="Start time"
                  value={draft.startTime}
                  onChange={(value) => set({ startTime: value })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="entry-end" className="text-sm font-medium">
                  End time
                </label>
                <TimeSelect
                  id="entry-end"
                  label="End time"
                  value={draft.endTime}
                  onChange={(value) => set({ endTime: value })}
                />
              </div>
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor="entry-lead" className="text-sm font-medium">
              Link to a customer (optional)
            </label>
            <Select
              value={draft.leadId ?? "none"}
              onValueChange={(value) => set({ leadId: value === "none" ? null : value })}
            >
              <SelectTrigger id="entry-lead" className="h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No customer</SelectItem>
                {leads.map((lead) => (
                  <SelectItem key={lead.id} value={lead.id}>
                    {lead.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label htmlFor="entry-notes" className="text-sm font-medium">
              Notes
            </label>
            <Textarea
              id="entry-notes"
              rows={3}
              value={draft.notes}
              onChange={(event) => set({ notes: event.target.value })}
              placeholder="Anything worth remembering…"
            />
          </div>
        </div>
        <DialogFooter className="gap-2">
          {confirmingDelete ? (
            <>
              <span className="mr-auto self-center text-sm text-muted-foreground">
                Delete this entry?
              </span>
              <Button type="button" variant="outline" onClick={() => setConfirmingDelete(false)}>
                Keep it
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={saving}
                onClick={() => void remove()}
              >
                Delete entry
              </Button>
            </>
          ) : (
            <>
              {entry && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="mr-auto text-destructive hover:text-destructive"
                    disabled={saving}
                    onClick={() => setConfirmingDelete(true)}
                  >
                    <Trash2 className="mr-1 size-4" /> Delete
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void toggleComplete()}
                  >
                    <Check className="mr-1 size-4" />
                    {entry.completed_at ? "Reopen" : "Mark done"}
                  </Button>
                </>
              )}
              <Button type="button" onClick={() => void save()} disabled={saving}>
                {saving ? "Saving…" : entry ? "Save changes" : "Add entry"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CrmCalendar({
  onOpenRoofReport,
}: {
  onOpenRoofReport?: (reportId: string) => void;
}) {
  const [anchor, setAnchor] = useState(new Date());
  const [mode, setMode] = useState<"month" | "week" | "day">("week");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [editStart, setEditStart] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [savingAppointment, setSavingAppointment] = useState(false);
  const [entryForm, setEntryForm] = useState<{
    entry: CalendarEntry | null;
    initial: CalendarEntryDraft;
  } | null>(null);
  const qc = useQueryClient();
  const from =
    mode === "month"
      ? startOfWeek(startOfMonth(anchor), { weekStartsOn: 1 })
      : mode === "week"
        ? startOfWeek(anchor, { weekStartsOn: 1 })
        : anchor;
  const to =
    mode === "month"
      ? endOfWeek(endOfMonth(anchor), { weekStartsOn: 1 })
      : mode === "week"
        ? endOfWeek(anchor, { weekStartsOn: 1 })
        : anchor;
  const db = supabase as any;
  const {
    data: appointments = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ["crm-appointments", format(from, "yyyy-MM-dd"), format(to, "yyyy-MM-dd")],
    queryFn: async () => {
      const { data, error } = await db
        .from("appointments")
        .select("*")
        .gte("start_time", new Date(new Date(from).setHours(0, 0, 0, 0)).toISOString())
        .lte("start_time", new Date(new Date(to).setHours(23, 59, 59, 999)).toISOString())
        .order("start_time");
      if (error) throw error;
      return (data ?? []) as Appointment[];
    },
  });
  const { data: entries = [] } = useQuery({
    queryKey: ["crm-calendar-entries", format(from, "yyyy-MM-dd"), format(to, "yyyy-MM-dd")],
    queryFn: async () => {
      const { data, error } = await db
        .from("crm_tasks")
        .select(
          "id, company_id, lead_id, title, notes, due_at, ends_at, all_day, completed_at, created_at",
        )
        .eq("calendar_event", true)
        .gte("due_at", new Date(new Date(from).setHours(0, 0, 0, 0)).toISOString())
        .lte("due_at", new Date(new Date(to).setHours(23, 59, 59, 999)).toISOString())
        .order("due_at");
      if (error) throw error;
      return (data ?? []) as CalendarEntry[];
    },
  });
  const { data: leads = [] } = useQuery(leadsQuery);
  const days = useMemo(
    () =>
      mode === "day"
        ? [anchor]
        : mode === "month"
          ? eachDayOfInterval({ start: from, end: to })
          : Array.from({ length: 7 }, (_, i) =>
              addDays(startOfWeek(anchor, { weekStartsOn: 1 }), i),
            ),
    [anchor, mode, from, to],
  );

  /** Booked visits + manual entries for one day, all-day first, then by time. */
  const itemsForDay = (day: Date): DayItem[] => {
    const visits: DayItem[] = appointments
      .filter((appointment) => isSameDay(new Date(appointment.start_time), day))
      .map((appointment) => ({
        key: `appointment-${appointment.id}`,
        kind: "appointment" as const,
        start: new Date(appointment.start_time),
        allDay: false,
        title: appointment.customer_name,
        appointment,
      }));
    const manual: DayItem[] = entriesOnDay(entries, day).map((entry) => ({
      key: `entry-${entry.id}`,
      kind: "manual" as const,
      start: entryStart(entry),
      allDay: entry.all_day,
      title: entry.title,
      entry,
    }));
    return [...visits, ...manual].sort((a, b) => {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      const byTime = a.start.getTime() - b.start.getTime();
      return byTime !== 0 ? byTime : a.title.localeCompare(b.title);
    });
  };

  const openDay = (day: Date) => {
    setAnchor(day);
    setMode("day");
  };
  const openCreate = (day: Date, hour?: number) =>
    setEntryForm({ entry: null, initial: draftForSlot(day, hour) });
  const openEntry = (entry: CalendarEntry) =>
    setEntryForm({ entry, initial: draftFromEntry(entry) });
  const refreshEntries = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["crm-calendar-entries"] }),
      qc.invalidateQueries({ queryKey: ["crm-tasks"] }),
    ]);
  };

  const openAppointment = (appointment: Appointment) => {
    setSelectedAppointment(appointment);
    setEditStart(format(new Date(appointment.start_time), "yyyy-MM-dd'T'HH:mm"));
    setEditNotes(appointment.notes ?? "");
  };
  const saveAppointment = async () => {
    if (!selectedAppointment || !editStart) return;
    const start = new Date(editStart);
    if (
      Number.isNaN(start.getTime()) ||
      start.getMinutes() !== 0 ||
      start.getTime() <= Date.now()
    ) {
      toast.error("Choose a future appointment time on the hour");
      return;
    }
    setSavingAppointment(true);
    const { error } = await db
      .from("appointments")
      .update({
        start_time: start.toISOString(),
        end_time: new Date(start.getTime() + 3600000).toISOString(),
        notes: editNotes.trim(),
      })
      .eq("id", selectedAppointment.id);
    setSavingAppointment(false);
    if (error) {
      toast.error(
        error.message?.toLowerCase().includes("overlap")
          ? "That time conflicts with another appointment"
          : "Could not save changes. Check business hours and availability.",
      );
      return;
    }
    toast.success("Appointment updated");
    setSelectedAppointment(null);
    await qc.invalidateQueries({ queryKey: ["crm-appointments"] });
  };
  const changeStatus = async (id: string, status: Appointment["status"]) => {
    setBusyId(id);
    const { error } = await db.from("appointments").update({ status }).eq("id", id);
    setBusyId(null);
    if (error) {
      toast.error("Could not update appointment");
      return;
    }
    toast.success(`Appointment marked ${status.toLowerCase()}`);
    setSelectedAppointment((current) => (current?.id === id ? { ...current, status } : current));
    await qc.invalidateQueries({ queryKey: ["crm-appointments"] });
  };
  const openReport = async (appointment: Appointment) => {
    if (!onOpenRoofReport) return;
    const customerResult = await supabase
      .from("crm_customers")
      .select("id")
      .eq("source_lead_id", appointment.lead_id)
      .maybeSingle();
    if (customerResult.error || !customerResult.data) {
      toast.error("No customer record is linked to this appointment");
      return;
    }
    const { data, error } = await supabase
      .from("roof_report_orders")
      .select("id")
      .eq("customer_id", customerResult.data.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) {
      toast.error("No roof measurement report is linked to this customer yet");
      return;
    }
    onOpenRoofReport(data.id);
  };

  const entryChip = (entry: CalendarEntry, compact = false) => (
    <button
      key={entry.id}
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        openEntry(entry);
      }}
      className={cn(
        "block w-full truncate rounded border-l-2 px-1.5 py-1 text-left hover:ring-1 hover:ring-amber-500",
        compact ? "text-[10px]" : "text-xs",
        manualColor,
        entry.completed_at && "opacity-50 line-through",
      )}
    >
      <span className="font-semibold">
        {entry.all_day ? "All day" : format(entryStart(entry), "h:mm a")}
      </span>{" "}
      {entry.title} <span className="font-medium text-amber-700 dark:text-amber-400">· Manual</span>
    </button>
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold">
            <CalendarDays className="size-5 text-primary" /> Appointment Calendar
          </h2>
          <p className="text-sm text-muted-foreground">
            Customer visits and your own entries · tap a day to open it, tap a time to add something
            · Eastern Time
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button className="h-11" onClick={() => openCreate(anchor)}>
            <Plus className="size-4" /> Add entry
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Previous period"
            onClick={() =>
              setAnchor(
                mode === "month"
                  ? new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1)
                  : mode === "week"
                    ? subWeeks(anchor, 1)
                    : addDays(anchor, -1),
              )
            }
          >
            <ArrowLeft className="size-4" />
          </Button>
          <Button variant="outline" className="h-11" onClick={() => setAnchor(new Date())}>
            Today
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Next period"
            onClick={() =>
              setAnchor(
                mode === "month"
                  ? new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1)
                  : mode === "week"
                    ? addWeeks(anchor, 1)
                    : addDays(anchor, 1),
              )
            }
          >
            <ArrowRight className="size-4" />
          </Button>
          <Select
            value={mode}
            onValueChange={(value) => setMode(value as "month" | "week" | "day")}
          >
            <SelectTrigger className="h-11 w-28" aria-label="Calendar view">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="month">Month</SelectItem>
              <SelectItem value="week">Week</SelectItem>
              <SelectItem value="day">Day</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-sm font-medium">
        {mode === "month"
          ? format(anchor, "MMMM yyyy")
          : mode === "day"
            ? format(anchor, "EEEE, MMMM d, yyyy")
            : `${format(from, "MMM d")} – ${format(to, "MMM d, yyyy")}`}
      </p>
      <div className="flex flex-wrap gap-2 text-xs">
        {Object.entries(serviceColors).map(([service, color]) => (
          <span key={service} className={cn("rounded border-l-4 px-2 py-1", color)}>
            {service}
          </span>
        ))}
        <span className={cn("rounded border-l-4 px-2 py-1", manualColor)}>Manual entry</span>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          Appointments could not be loaded.
        </p>
      )}
      {isLoading ? (
        <p className="p-8 text-center text-sm text-muted-foreground">Loading calendar…</p>
      ) : mode === "month" ? (
        <div className="overflow-hidden rounded-xl border">
          <div className="grid grid-cols-7 border-b bg-muted/40">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
              <div
                key={label}
                className="p-2 text-center text-xs font-semibold text-muted-foreground"
              >
                {label}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {days.map((day) => {
              const items = itemsForDay(day);
              const { visible, overflow } = monthCellItems(items, 3);
              return (
                <div
                  key={day.toISOString()}
                  onClick={() => openDay(day)}
                  className={cn(
                    "min-h-32 cursor-pointer border-b border-r p-1.5 hover:bg-primary/5",
                    !isSameMonth(day, anchor) && "bg-muted/20 text-muted-foreground",
                    isSameDay(day, new Date()) && "bg-primary/5",
                  )}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <button
                      type="button"
                      aria-label={`Open ${format(day, "MMMM d, yyyy")}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        openDay(day);
                      }}
                      className={cn(
                        "flex min-h-11 min-w-11 items-center justify-center rounded-full text-xs font-semibold",
                        isSameDay(day, new Date()) && "bg-primary text-primary-foreground",
                      )}
                    >
                      {format(day, "d")}
                    </button>
                    <span className="text-[10px] text-muted-foreground">{items.length || ""}</span>
                  </div>
                  <div className="space-y-1">
                    {visible.map((item) =>
                      item.kind === "manual" && item.entry ? (
                        entryChip(item.entry, true)
                      ) : item.appointment ? (
                        <button
                          key={item.key}
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            openAppointment(item.appointment!);
                          }}
                          className={cn(
                            "block w-full truncate rounded border-l-2 px-1.5 py-1 text-left text-[10px] hover:ring-1 hover:ring-primary",
                            serviceColors[item.appointment.service_type] ?? serviceColors["Other"],
                            item.appointment.status === "Cancelled" && "opacity-50 line-through",
                          )}
                        >
                          <span className="font-semibold">
                            {format(new Date(item.appointment.start_time), "h:mm a")}
                          </span>{" "}
                          {item.appointment.customer_name}
                        </button>
                      ) : null,
                    )}
                    {overflow > 0 && (
                      <p className="px-1 text-[10px] text-muted-foreground">+{overflow} more</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : mode === "day" ? (
        <div className="overflow-hidden rounded-xl border">
          {itemsForDay(anchor)
            .filter((item) => item.allDay)
            .map((item) => (
              <div
                key={item.key}
                className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2"
              >
                <span className="w-16 shrink-0 text-xs text-muted-foreground">All day</span>
                {item.kind === "manual" && item.entry ? (
                  entryChip(item.entry)
                ) : (
                  <span className="text-sm font-medium">{item.title}</span>
                )}
              </div>
            ))}
          {dayHours.map((hour) => {
            const hourItems = itemsForDay(anchor).filter(
              (item) => !item.allDay && item.start.getHours() === hour,
            );
            return (
              <div
                key={hour}
                onClick={() => openCreate(anchor, hour)}
                className="flex min-h-11 cursor-pointer items-start gap-2 border-b px-3 py-1.5 last:border-b-0 hover:bg-primary/5"
              >
                <span className="w-16 shrink-0 pt-1 text-xs text-muted-foreground">
                  {format(new Date(2026, 0, 1, hour), "h a")}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  {hourItems.map((item) =>
                    item.kind === "manual" && item.entry ? (
                      entryChip(item.entry)
                    ) : item.appointment ? (
                      <button
                        key={item.key}
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          openAppointment(item.appointment!);
                        }}
                        className={cn(
                          "block w-full truncate rounded border-l-2 px-1.5 py-1 text-left text-xs hover:ring-1 hover:ring-primary",
                          serviceColors[item.appointment.service_type] ?? serviceColors["Other"],
                          item.appointment.status === "Cancelled" && "opacity-50 line-through",
                        )}
                      >
                        <span className="font-semibold">
                          {format(new Date(item.appointment.start_time), "h:mm a")}
                        </span>{" "}
                        {item.appointment.customer_name} · {item.appointment.service_type}
                      </button>
                    ) : null,
                  )}
                </div>
              </div>
            );
          })}
          <p className="bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Tap any time row to add an entry at that hour.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <div className="grid min-w-[720px] grid-cols-[64px_repeat(7,minmax(130px,1fr))]">
            <div className="border-b bg-muted/40 p-2 text-xs text-muted-foreground">Time</div>
            {days.map((day) => (
              <button
                key={day.toISOString()}
                type="button"
                onClick={() => openDay(day)}
                className={cn(
                  "min-h-11 border-b border-l bg-muted/40 p-2 text-center hover:bg-primary/10",
                  isSameDay(day, new Date()) && "bg-primary/10",
                )}
              >
                <p className="text-xs text-muted-foreground">{format(day, "EEE")}</p>
                <p className="font-semibold">{format(day, "MMM d")}</p>
              </button>
            ))}
            <div className="border-b p-2 text-xs text-muted-foreground">All day</div>
            {days.map((day) => {
              const allDayEntries = entriesOnDay(entries, day).filter((entry) => entry.all_day);
              return (
                <div key={day.toISOString()} className="space-y-1 border-b border-l p-1">
                  {allDayEntries.map((entry) => entryChip(entry, true))}
                </div>
              );
            })}
            {hours.map((hour) => (
              <div key={hour} className="contents">
                <div className="h-24 border-b p-2 text-xs text-muted-foreground">
                  {format(new Date(2026, 0, 1, hour), "h a")}
                </div>
                {days.map((day) => {
                  const matches = appointments.filter((appointment) => {
                    const start = new Date(appointment.start_time);
                    return isSameDay(start, day) && start.getHours() === hour;
                  });
                  const cellEntries = entriesOnDay(entries, day).filter(
                    (entry) => !entry.all_day && entryStart(entry).getHours() === hour,
                  );
                  return (
                    <div
                      key={day.toISOString() + hour}
                      onClick={() => openCreate(day, hour)}
                      className="min-h-24 cursor-pointer border-b border-l p-1 hover:bg-primary/5"
                    >
                      {matches.map((appointment) => (
                        <article
                          key={appointment.id}
                          onClick={(event) => event.stopPropagation()}
                          className={cn(
                            "mb-1 rounded-md border-l-4 p-2 text-xs",
                            serviceColors[appointment.service_type] ?? serviceColors["Other"],
                            appointment.status === "Cancelled" && "opacity-50 line-through",
                          )}
                        >
                          <button
                            type="button"
                            className="text-left font-semibold hover:underline"
                            onClick={() => openAppointment(appointment)}
                          >
                            {format(new Date(appointment.start_time), "h:mm a")} ·{" "}
                            {appointment.customer_name}
                          </button>
                          <p className="mt-1 line-clamp-2">{appointment.service_type}</p>
                          <p className="mt-1 line-clamp-2 text-muted-foreground">
                            {appointment.property_address}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {appointment.source === "manual" ? "Manual" : "AI receptionist"} ·{" "}
                            {appointment.status}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-1">
                            <Select
                              value={appointment.status}
                              onValueChange={(value) =>
                                void changeStatus(appointment.id, value as Appointment["status"])
                              }
                              disabled={busyId === appointment.id}
                            >
                              <SelectTrigger className="h-7 w-28 bg-background text-[11px]">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="Scheduled">Scheduled</SelectItem>
                                <SelectItem value="Completed">Completed</SelectItem>
                                <SelectItem value="Cancelled">Cancelled</SelectItem>
                              </SelectContent>
                            </Select>
                            <Button
                              size="icon"
                              variant="outline"
                              className="size-7"
                              title="Appointment details"
                              onClick={() => openAppointment(appointment)}
                            >
                              <Pencil className="size-3" />
                            </Button>
                            {onOpenRoofReport && (
                              <Button
                                size="icon"
                                variant="outline"
                                className="size-7"
                                title="Open roof report"
                                onClick={() => void openReport(appointment)}
                              >
                                <ExternalLink className="size-3" />
                              </Button>
                            )}
                          </div>
                        </article>
                      ))}
                      {cellEntries.map((entry) => (
                        <div key={entry.id} onClick={(event) => event.stopPropagation()}>
                          {entryChip(entry, true)}
                          <p className="px-1 text-[10px] text-muted-foreground">
                            {formatEntryTime(entry)}
                            {entry.completed_at ? " · Done" : ""}
                          </p>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      <Dialog
        open={Boolean(selectedAppointment)}
        onOpenChange={(open) => !open && setSelectedAppointment(null)}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          {selectedAppointment && (
            <>
              <DialogHeader>
                <DialogTitle>Appointment details</DialogTitle>
                <DialogDescription>
                  Review customer information, update notes, or reschedule this one-hour visit.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 text-sm">
                <div>
                  <p className="font-semibold">{selectedAppointment.customer_name}</p>
                  <p className="text-muted-foreground">{selectedAppointment.service_type}</p>
                </div>
                <div className="grid gap-2 rounded-lg bg-muted/40 p-3">
                  <a
                    className="flex items-center gap-2 hover:underline"
                    href={"tel:" + selectedAppointment.customer_phone}
                  >
                    <Phone className="size-4" />
                    {selectedAppointment.customer_phone}
                  </a>
                  {selectedAppointment.customer_email && (
                    <a
                      className="flex items-center gap-2 break-all hover:underline"
                      href={"mailto:" + selectedAppointment.customer_email}
                    >
                      <Mail className="size-4" />
                      {selectedAppointment.customer_email}
                    </a>
                  )}
                  <p className="flex items-start gap-2">
                    <MapPin className="mt-0.5 size-4 shrink-0" />
                    {selectedAppointment.property_address}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Booked by{" "}
                    {selectedAppointment.source === "manual"
                      ? "office staff"
                      : selectedAppointment.source.replaceAll("_", " ")}{" "}
                    · {selectedAppointment.status}
                  </p>
                </div>
                <div className="space-y-1">
                  <label htmlFor="appointment-start" className="text-sm font-medium">
                    Reschedule date and time
                  </label>
                  <Input
                    id="appointment-start"
                    type="datetime-local"
                    step={3600}
                    value={editStart}
                    onChange={(event) => setEditStart(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    One-hour appointments, Monday–Saturday, 8 AM–6 PM Eastern. Time is entered using
                    this device's local timezone.
                  </p>
                </div>
                <div className="space-y-1">
                  <label htmlFor="appointment-notes" className="text-sm font-medium">
                    Appointment notes
                  </label>
                  <Textarea
                    id="appointment-notes"
                    rows={3}
                    value={editNotes}
                    onChange={(event) => setEditNotes(event.target.value)}
                    placeholder="Access instructions, customer requests, or job details…"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === selectedAppointment.id}
                    onClick={() => void changeStatus(selectedAppointment.id, "Scheduled")}
                  >
                    Mark scheduled
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === selectedAppointment.id}
                    onClick={() => void changeStatus(selectedAppointment.id, "Completed")}
                  >
                    Mark completed
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === selectedAppointment.id}
                    onClick={() => void changeStatus(selectedAppointment.id, "Cancelled")}
                  >
                    Cancel appointment
                  </Button>
                </div>
              </div>
              <DialogFooter className="gap-2">
                {onOpenRoofReport && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void openReport(selectedAppointment)}
                  >
                    <ExternalLink className="mr-2 size-4" />
                    Open roof report
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={() => void saveAppointment()}
                  disabled={savingAppointment}
                >
                  {savingAppointment ? "Saving…" : "Save changes"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
      {entryForm && (
        <CalendarEntryDialog
          key={
            entryForm.entry?.id ?? `new-${entryForm.initial.date}-${entryForm.initial.startTime}`
          }
          entry={entryForm.entry}
          initial={entryForm.initial}
          leads={leads}
          onClose={() => setEntryForm(null)}
          onSaved={refreshEntries}
        />
      )}
      {!isLoading && appointments.length === 0 && entries.length === 0 && (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          Nothing on the calendar for this period. Tap a day to open it, or use Add entry to put
          something on it.
        </p>
      )}
    </section>
  );
}
export default CrmCalendar;

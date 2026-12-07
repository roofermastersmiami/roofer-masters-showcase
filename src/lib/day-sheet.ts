import { formatMeasurementAddress } from "./roof-address-display";
import { JOB_PERMIT_STATUS_LABELS, type JobPermitStatus } from "./permitting-rules";
import { escapeMaterialOrderHtml, type MaterialLine } from "./material-order";

/**
 * Crew day sheet (CRM improvement #9): one phone-friendly page for a
 * day — the jobs starting that day, in order, each with its address
 * (short form, with a Google Maps link), the stored material list,
 * the permit status in words, and the inspection time when the
 * inspection falls on the chosen day.
 *
 * This module is pure: the component resolves the job's property
 * address and customer name from the caller's own RLS-scoped queries
 * and hands plain rows in, so tenant isolation is inherited from
 * those queries and nothing here touches the database.
 *
 * Known limits of the stored data, stated rather than papered over:
 * - A job has a start date but no end date, so a multi-day job shows
 *   on its start day only.
 * - There is no start-time field, so jobs are ordered by when the
 *   job was entered (created_at), then title.
 * - Grouping uses the job's free-text crew label; the assigned-user
 *   ids are not resolved to names here.
 */

/** One job row as the day sheet needs it, with lookups resolved. */
export type DaySheetJobInput = {
  id: string;
  title: string;
  status: string;
  start_date: string | null;
  inspection_at: string | null;
  permit_status: string;
  crew: string | null;
  notes: string | null;
  checklist: unknown;
  material_order: unknown;
  created_at: string;
  /** Raw stored address of the job's property, or null when unset. */
  address: string | null;
  /** Customer name resolved from the job's lead, or null. */
  customerName: string | null;
};

export type DaySheetEntry = {
  id: string;
  title: string;
  customerName: string | null;
  /** Short-form display address ("18100 SW 139th Ct, Miami, FL 33177"). */
  address: string | null;
  /** Google Maps search link built from the raw stored address. */
  mapsUrl: string | null;
  /** Permit status in words ("Approved"), or null when unset. */
  permitLabel: string | null;
  /** Inspection time on the chosen day ("9:30 AM"), else null. */
  inspectionTime: string | null;
  /** Next un-done checklist step, or null when none remain. */
  nextStep: string | null;
  checklistDone: number;
  checklistTotal: number;
  /** The job's stored material-order lines, read verbatim. */
  materials: MaterialLine[];
  notes: string | null;
};

export type DaySheetGroup = {
  /** Crew label, or null for jobs with no crew label. */
  crew: string | null;
  entries: DaySheetEntry[];
};

export type DaySheet = {
  /** The chosen day, "YYYY-MM-DD" (local). */
  day: string;
  groups: DaySheetGroup[];
  totalJobs: number;
};

/** "YYYY-MM-DD" for a Date in the viewer's local timezone. */
export function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Shift a "YYYY-MM-DD" day key by whole days, staying in local time. */
export function shiftDay(day: string, delta: number): string {
  const parsed = parseDayKey(day);
  if (!parsed) return day;
  parsed.setDate(parsed.getDate() + delta);
  return localDayKey(parsed);
}

/** Parse a "YYYY-MM-DD" key as a local Date (midnight), or null. */
export function parseDayKey(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Monday, December 7, 2026" for a day key. */
export function formatDayLabel(day: string): string {
  const date = parseDayKey(day);
  if (!date) return day;
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/** Google Maps search link for a raw stored address. */
export function googleMapsUrl(rawAddress: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(rawAddress)}`;
}

type ChecklistItem = { title: string; done: boolean };

function parseChecklist(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value)) return [];
  const items: ChecklistItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { title?: unknown; done?: unknown };
    if (typeof record.title !== "string" || !record.title) continue;
    items.push({ title: record.title, done: record.done === true });
  }
  return items;
}

/** The stored material-order lines, read verbatim; anything else → []. */
export function storedMaterialLines(materialOrder: unknown): MaterialLine[] {
  if (!materialOrder || typeof materialOrder !== "object") return [];
  const lines = (materialOrder as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return [];
  const result: MaterialLine[] = [];
  for (const entry of lines) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as {
      item?: unknown;
      qty?: unknown;
      unit?: unknown;
      code?: unknown;
      category?: unknown;
      notes?: unknown;
    };
    if (typeof record.item !== "string" || !record.item) continue;
    const line: MaterialLine = {
      item: record.item,
      qty: typeof record.qty === "number" ? record.qty : 0,
      unit: typeof record.unit === "string" ? record.unit : "",
    };
    if (typeof record.code === "string") line.code = record.code;
    if (typeof record.category === "string") line.category = record.category;
    if (typeof record.notes === "string") line.notes = record.notes;
    result.push(line);
  }
  return result;
}

function inspectionTimeOnDay(inspectionAt: string | null, day: string): string | null {
  if (!inspectionAt) return null;
  const when = new Date(inspectionAt);
  if (Number.isNaN(when.getTime())) return null;
  if (localDayKey(when) !== day) return null;
  return when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function toEntry(job: DaySheetJobInput, day: string): DaySheetEntry {
  const checklist = parseChecklist(job.checklist);
  const rawAddress = job.address?.trim() ? job.address : null;
  const permitLabel =
    JOB_PERMIT_STATUS_LABELS[job.permit_status as JobPermitStatus] ?? null;
  return {
    id: job.id,
    title: job.title,
    customerName: job.customerName,
    address: rawAddress ? formatMeasurementAddress(rawAddress) : null,
    mapsUrl: rawAddress ? googleMapsUrl(rawAddress) : null,
    permitLabel,
    inspectionTime: inspectionTimeOnDay(job.inspection_at, day),
    nextStep: checklist.find((item) => !item.done)?.title ?? null,
    checklistDone: checklist.filter((item) => item.done).length,
    checklistTotal: checklist.length,
    materials: storedMaterialLines(job.material_order),
    notes: job.notes?.trim() ? job.notes : null,
  };
}

/**
 * Build one day's sheet: jobs whose start_date is the chosen day and
 * whose status is not completed, grouped by crew label (named crews
 * alphabetical, unlabeled last) and ordered inside each group by
 * created_at, then title.
 */
export function buildDaySheet(jobs: readonly DaySheetJobInput[], day: string): DaySheet {
  const todays = jobs
    .filter((job) => job.start_date === day && job.status !== "completed")
    .slice()
    .sort((a, b) => {
      const byCreated = a.created_at.localeCompare(b.created_at);
      return byCreated !== 0 ? byCreated : a.title.localeCompare(b.title);
    });
  const byCrew = new Map<string | null, DaySheetEntry[]>();
  for (const job of todays) {
    const crew = job.crew?.trim() ? job.crew.trim() : null;
    const entries = byCrew.get(crew) ?? [];
    entries.push(toEntry(job, day));
    byCrew.set(crew, entries);
  }
  const named = [...byCrew.keys()]
    .filter((crew): crew is string => crew !== null)
    .sort((a, b) => a.localeCompare(b));
  const groups: DaySheetGroup[] = named.map((crew) => ({
    crew,
    entries: byCrew.get(crew) ?? [],
  }));
  const unlabeled = byCrew.get(null);
  if (unlabeled?.length) groups.push({ crew: null, entries: unlabeled });
  return { day, groups, totalJobs: todays.length };
}

/**
 * A clean, self-contained HTML document for printing the sheet —
 * the same new-window pattern the material order print uses, with
 * every stored value escaped.
 */
export function daySheetPrintHtml(sheet: DaySheet): string {
  const esc = escapeMaterialOrderHtml;
  const groupHtml = sheet.groups
    .map((group) => {
      const header =
        sheet.groups.length > 1 || group.crew
          ? `<h2>${esc(group.crew ?? "No crew assigned")}</h2>`
          : "";
      const entries = group.entries
        .map((entry) => {
          const meta = [
            entry.customerName ? esc(entry.customerName) : "",
            entry.permitLabel ? `Permit: ${esc(entry.permitLabel)}` : "",
            entry.inspectionTime ? `Inspection: ${esc(entry.inspectionTime)}` : "",
            entry.checklistTotal
              ? `Checklist: ${entry.checklistDone} of ${entry.checklistTotal} done`
              : "",
          ]
            .filter(Boolean)
            .join(" · ");
          const materials = entry.materials.length
            ? `<ul>${entry.materials
                .map(
                  (line) =>
                    `<li>${esc(line.item)} — ${esc(String(line.qty))} ${esc(line.unit)}</li>`,
                )
                .join("")}</ul>`
            : "";
          return [
            `<article>`,
            `<h3>${esc(entry.title)}</h3>`,
            entry.address ? `<p>${esc(entry.address)}</p>` : "",
            meta ? `<p>${meta}</p>` : "",
            entry.nextStep ? `<p>Next step: ${esc(entry.nextStep)}</p>` : "",
            materials,
            entry.notes ? `<p>Notes: ${esc(entry.notes)}</p>` : "",
            `</article>`,
          ].join("");
        })
        .join("");
      return header + entries;
    })
    .join("");
  const body = sheet.totalJobs
    ? groupHtml
    : `<p>No jobs scheduled for this day.</p>`;
  return [
    `<!doctype html><html><head><meta charset="utf-8">`,
    `<title>Crew day sheet — ${esc(formatDayLabel(sheet.day))}</title>`,
    `<style>body{font:14px sans-serif;margin:24px;color:#111}`,
    `h1{font-size:20px}h2{font-size:16px;margin-top:24px;border-bottom:2px solid #111;padding-bottom:4px}`,
    `h3{font-size:15px;margin:16px 0 4px}p{margin:2px 0}ul{margin:4px 0 8px;padding-left:20px}`,
    `article{border-bottom:1px solid #ccc;padding-bottom:8px}</style></head><body>`,
    `<h1>Crew day sheet — ${esc(formatDayLabel(sheet.day))}</h1>`,
    body,
    `</body></html>`,
  ].join("");
}

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, MapPin, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "./CrmControls";
import { jobsQuery, type Job } from "./operations-data";
import { propertiesQuery } from "./foundation-data";
import type { Lead } from "./data";
import {
  buildDaySheet,
  daySheetPrintHtml,
  formatDayLabel,
  localDayKey,
  shiftDay,
  type DaySheetJobInput,
} from "@/lib/day-sheet";

/**
 * Crew day sheet (CRM improvement #9): one phone-friendly page for a
 * day — jobs in order, addresses with map links, the material list
 * for each, and the permit/inspection times. Everything comes from
 * the same RLS-scoped jobs/properties queries the rest of the CRM
 * uses, so a signed-in teammate only ever sees their own company's
 * jobs. A job shows on its start day (jobs carry no end date), and
 * jobs are ordered by when they were entered (jobs carry no start
 * time) — the sheet says what it is rather than pretending otherwise.
 */
export function DaySheet({ leads }: { leads: Lead[] }) {
  const jobs = useQuery(jobsQuery);
  const properties = useQuery(propertiesQuery);
  const [day, setDay] = useState(() => localDayKey(new Date()));
  const today = localDayKey(new Date());

  const sheet = useMemo(() => {
    const addressByProperty = new Map(
      (properties.data ?? []).map((property) => [property.id, property.address]),
    );
    const nameByLead = new Map(leads.map((lead) => [lead.id, lead.name]));
    const inputs: DaySheetJobInput[] = (jobs.data ?? []).map((job: Job) => ({
      id: job.id,
      title: job.title,
      status: job.status,
      start_date: job.start_date,
      inspection_at: job.inspection_at,
      permit_status: job.permit_status,
      crew: job.crew,
      notes: job.notes,
      checklist: job.checklist,
      material_order: job.material_order,
      created_at: job.created_at,
      address: job.property_id ? (addressByProperty.get(job.property_id) ?? null) : null,
      customerName: job.lead_id ? (nameByLead.get(job.lead_id) ?? null) : null,
    }));
    return buildDaySheet(inputs, day);
  }, [jobs.data, properties.data, leads, day]);

  function print() {
    const w = window.open("", "_blank");
    if (!w) {
      toast.error(
        "Your browser blocked the print window — allow popups for this site and try again.",
      );
      return;
    }
    w.document.write(daySheetPrintHtml(sheet));
    w.document.close();
    w.print();
  }

  const loading = jobs.isPending || properties.isPending;
  const failed = jobs.error ?? properties.error;
  // A header per crew only earns its space when crews actually split
  // the day; a single unlabeled group reads as one plain list.
  const showHeaders = sheet.groups.length > 1 || sheet.groups.some((g) => g.crew !== null);

  return (
    <div className="mx-auto w-full max-w-2xl">
      <SectionHeading
        title="Crew day sheet"
        action={
          <Button variant="outline" onClick={print} disabled={loading || !!failed}>
            <Printer /> Print
          </Button>
        }
      />
      <p className="mb-5 max-w-2xl text-sm text-muted-foreground">
        Your crew's day on one page. Every job set to start on the date above appears here on its
        own — customer, address with a map link, permit and inspection status, the next checklist
        step, and the materials for the job, grouped by crew. Print it or open it on a phone and
        hand it to the crew before they roll out. To put a job on this sheet, open the job and set
        its start date.
      </p>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => setDay((d) => shiftDay(d, -1))}>
          <ChevronLeft /> Prev
        </Button>
        <Button variant={day === today ? "secondary" : "outline"} onClick={() => setDay(today)}>
          Today
        </Button>
        <Button variant="outline" onClick={() => setDay((d) => shiftDay(d, 1))}>
          Next <ChevronRight />
        </Button>
        <Input
          type="date"
          aria-label="Day"
          value={day}
          onChange={(event) => {
            if (event.target.value) setDay(event.target.value);
          }}
          className="w-auto"
        />
      </div>
      <h2 className="mb-3 text-lg font-bold">{formatDayLabel(day)}</h2>
      {loading ? (
        <p>Loading…</p>
      ) : failed ? (
        <p role="alert" className="text-destructive">
          The day sheet could not load.
        </p>
      ) : !sheet.totalJobs ? (
        <p className="text-muted-foreground">
          No jobs start on this day. A job lands here when its start date is set to this date —
          open Jobs, pick the job, set the start date, and it shows up here with its address,
          materials and permit status.
        </p>
      ) : (
        sheet.groups.map((group) => (
          <section key={group.crew ?? "__unassigned"} className="mb-6">
            {showHeaders && (
              <h3 className="mb-2 border-b-2 border-foreground pb-1 font-bold">
                {group.crew ?? "No crew assigned"}
              </h3>
            )}
            <div className="divide-y divide-border border-y border-border">
              {group.entries.map((entry) => (
                <article key={entry.id} className="py-4">
                  <h4 className="text-lg font-bold">{entry.title}</h4>
                  {entry.customerName && (
                    <p className="text-sm text-muted-foreground">{entry.customerName}</p>
                  )}
                  {entry.address && entry.mapsUrl ? (
                    <p className="mt-1">
                      <a
                        href={entry.mapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-primary underline"
                      >
                        <MapPin className="size-4" /> {entry.address}
                      </a>
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-muted-foreground">Address not set</p>
                  )}
                  <p className="mt-1 text-sm text-muted-foreground">
                    {[
                      entry.permitLabel ? `Permit: ${entry.permitLabel}` : "",
                      entry.inspectionTime ? `Inspection: ${entry.inspectionTime}` : "",
                      entry.checklistTotal
                        ? `Checklist: ${entry.checklistDone} of ${entry.checklistTotal} done`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {entry.nextStep && (
                    <p className="mt-1 text-sm">
                      Next step: <strong>{entry.nextStep}</strong>
                    </p>
                  )}
                  {entry.materials.length > 0 && (
                    <ul className="mt-2 list-disc pl-5 text-sm">
                      {entry.materials.map((line, i) => (
                        <li key={i}>
                          {line.item} — {line.qty} {line.unit}
                        </li>
                      ))}
                    </ul>
                  )}
                  {entry.notes && (
                    <p className="mt-2 text-sm text-muted-foreground">Notes: {entry.notes}</p>
                  )}
                </article>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

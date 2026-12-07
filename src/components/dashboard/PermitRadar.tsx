import { useMemo } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Hourglass, Radar } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  buildPermitRadar,
  PERMIT_RADAR_EXPIRY_WARNING_DAYS,
  PERMIT_RADAR_INSPECTION_UPCOMING_DAYS,
  PERMIT_RADAR_STUCK_DAYS,
  type PermitRadarApplication,
  type PermitRadarInspection,
  type PermitRadarJob,
  type PermitRadarSeverity,
} from "@/lib/permit-radar";

/**
 * Permit radar (CRM improvement #10): every open permit that needs
 * attention, in one list, sorted by what is due next. All flags are
 * computed by the pure rules in `src/lib/permit-radar.ts` from the same
 * company-scoped workspace rows the counts above use — no external
 * data and no invented statuses.
 */
export function PermitRadar({
  applications,
  inspections,
  jobs,
  now,
}: {
  applications: readonly PermitRadarApplication[];
  inspections: readonly PermitRadarInspection[];
  jobs: readonly PermitRadarJob[];
  /** Injected in tests; the live view uses the current time. */
  now?: Date;
}) {
  const radar = useMemo(
    () => buildPermitRadar({ applications, inspections, jobs }, { now: now ?? new Date() }),
    [applications, inspections, jobs, now],
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Radar className="size-4" />
          Permit radar
        </CardTitle>
        <CardDescription>
          Open permits that need attention, sorted by what is due next — so nothing lapses because a
          date slipped by in a list. A permit lands here when an inspection date passed with no
          result recorded, an inspection is coming up in the next{" "}
          {PERMIT_RADAR_INSPECTION_UPCOMING_DAYS} days, an inspection was requested but never given
          a date, the permit expires within {PERMIT_RADAR_EXPIRY_WARNING_DAYS} days (or already
          has), or nothing has changed on it in {PERMIT_RADAR_STUCK_DAYS} days. Every flag comes
          from the dates and stages already on the permit record.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {radar.openPermitCount === 0 ? (
          <div className="py-6 text-center">
            <Radar className="mx-auto mb-3 size-8 text-muted-foreground" />
            <p className="font-medium">No open permits right now</p>
            <p className="mt-1 text-sm text-muted-foreground">
              When a permit is open, anything on it that needs attention will show up here.
            </p>
          </div>
        ) : radar.items.length === 0 ? (
          <div className="py-6 text-center">
            <CheckCircle2 className="mx-auto mb-3 size-8 text-muted-foreground" />
            <p className="font-medium">Nothing on the radar</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Every open permit has a next step and a date — nothing is overdue, expiring, or
              sitting still.
            </p>
          </div>
        ) : (
          <ul className="divide-y">
            {radar.items.map((item) => (
              <li
                key={`${item.applicationId}:${item.kind}:${item.inspectionId ?? "permit"}`}
                className="flex flex-wrap items-start justify-between gap-3 py-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {item.severity === "urgent" ? (
                      <AlertTriangle className="size-4 shrink-0 text-destructive" />
                    ) : item.severity === "warning" ? (
                      <Hourglass className="size-4 shrink-0 text-amber-600" />
                    ) : (
                      <CalendarClock className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    {item.permitLabel}
                    <SeverityBadge severity={item.severity} />
                  </div>
                  <p className="text-sm text-muted-foreground">{item.reason}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.jobTitle ? `${item.jobTitle} · ` : ""}
                    {item.jurisdictionName} · {item.statusLabel}
                  </p>
                </div>
                <a
                  href="#permit-records"
                  className="shrink-0 text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  Open in Permit Records
                </a>
              </li>
            ))}
          </ul>
        )}

        {radar.jurisdictionWaits.length > 0 && (
          <div className="rounded-md border bg-muted/40 p-3">
            <p className="text-sm font-medium">Waiting on the city or county</p>
            <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
              {radar.jurisdictionWaits.map((wait) => (
                <li key={wait.jurisdictionName}>
                  {wait.jurisdictionName}: {wait.waitingCount}{" "}
                  {wait.waitingCount === 1 ? "permit" : "permits"} in review — the oldest was
                  submitted {wait.longestWaitDays} {wait.longestWaitDays === 1 ? "day" : "days"}{" "}
                  ago.
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SeverityBadge({ severity }: { severity: PermitRadarSeverity }) {
  if (severity === "urgent") return <Badge variant="destructive">Needs attention now</Badge>;
  if (severity === "warning") return <Badge variant="secondary">Don&apos;t let it slip</Badge>;
  return <Badge variant="outline">Coming up</Badge>;
}

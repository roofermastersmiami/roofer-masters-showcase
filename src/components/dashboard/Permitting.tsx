import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CalendarClock, ClipboardCheck, FileCheck2, MapPinned } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { jobsQuery } from "./operations-data";
import type { Lead } from "./data";
import { PermitRecords } from "./PermitRecords";
import { useRoles } from "./RolesContext";
import {
  getRecordedBudgetForNocScreening,
  requiresNoticeOfCommencement,
} from "@/lib/permitting-rules";

const permitStatuses = [
  { value: "not_started", label: "Not started" },
  { value: "submitted", label: "Submitted" },
  { value: "approved", label: "Approved" },
  { value: "not_required", label: "Not required" },
] as const;

const jobStatuses: Record<string, string> = {
  scheduled: "Scheduled",
  in_progress: "In progress",
  on_hold: "On hold",
  completed: "Completed",
};

function permitLabel(status: string) {
  return permitStatuses.find((item) => item.value === status)?.label ?? "Unknown";
}

function formatCurrency(cents: number | null | undefined) {
  if (cents == null || cents === 0) return "Budget not recorded";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function formatDate(value: string | null) {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Invalid date"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function PermitCount({
  title,
  value,
  description,
}: {
  title: string;
  value: number;
  description: string;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-3xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">{description}</CardContent>
    </Card>
  );
}

export function Permitting({ leads }: { leads: Lead[] }) {
  const roles = useRoles();
  const canManagePermitRecords = roles.includes("admin");
  const jobs = useQuery({ ...jobsQuery, refetchInterval: 30_000 });
  const [filter, setFilter] = useState("active");
  const records = jobs.data ?? [];
  const counts = useMemo(
    () => ({
      total: records.length,
      notStarted: records.filter((job) => job.permit_status === "not_started").length,
      submitted: records.filter((job) => job.permit_status === "submitted").length,
      approved: records.filter((job) => job.permit_status === "approved").length,
      inspections: records.filter((job) => !!job.inspection_at).length,
      nocReview: records.filter(
        (job) =>
          requiresNoticeOfCommencement(getRecordedBudgetForNocScreening(job.budget_cents)).required,
      ).length,
      nocValueMissing: records.filter(
        (job) =>
          requiresNoticeOfCommencement(getRecordedBudgetForNocScreening(job.budget_cents))
            .reason === "value_unknown",
      ).length,
    }),
    [records],
  );

  const visible = records.filter((job) => {
    if (filter === "active")
      return job.permit_status !== "approved" && job.permit_status !== "not_required";
    if (filter === "all") return true;
    return job.permit_status === filter;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Sales & production
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-foreground">Permitting</h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            Live permit-status overview from existing roofing jobs. Update a job's permit status and
            inspection date in Projects & production; this view reflects those saved records.
          </p>
        </div>
        <Badge variant="outline" className="gap-1.5">
          <ClipboardCheck className="size-3.5" />
          Existing job data
        </Badge>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <PermitCount
          title="Roofing jobs"
          value={counts.total}
          description="Jobs currently in the CRM"
        />
        <PermitCount
          title="Not started"
          value={counts.notStarted}
          description="Permit status needs review"
        />
        <PermitCount
          title="Submitted"
          value={counts.submitted}
          description="Marked submitted in job records"
        />
        <PermitCount
          title="Approved"
          value={counts.approved}
          description="Marked approved in job records"
        />
        <PermitCount
          title="NOC screening"
          value={counts.nocReview}
          description="Recorded budget exceeds the preliminary $5,000 screen; not a legal determination"
        />
        <PermitCount
          title="Budget missing"
          value={counts.nocValueMissing}
          description="Contract price must be checked manually"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Permit status pipeline</CardTitle>
          <CardDescription>
            This is a view of the existing job-level status only. It does not yet track permit IDs,
            jurisdiction application records, correction notices, or official portal responses. The
            NOC reminder compares the recorded job budget with a preliminary $5,000 threshold; job
            budget is not verified contract value. Missing budgets are flagged for review. A budget
            below the screen is not an NOC clearance. Confirm the actual contract price and current
            jurisdiction-specific requirement for every job.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <span className="font-medium">Show</span>
              <select
                aria-label="Filter permits"
                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="active">Needs action</option>
                <option value="all">All jobs</option>
                {permitStatuses.map((status) => (
                  <option key={status.value} value={status.value}>
                    {status.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <CalendarClock className="size-4" />
              {counts.inspections} inspection dates recorded
            </div>
          </div>

          {jobs.isLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Loading permit statuses…
            </p>
          ) : jobs.error ? (
            <div role="alert" className="flex items-center gap-2 py-6 text-sm text-destructive">
              <AlertCircle className="size-4" />
              Could not load job permit statuses. Check your access and try again.
            </div>
          ) : visible.length === 0 ? (
            <div className="py-10 text-center">
              <MapPinned className="mx-auto mb-3 size-8 text-muted-foreground" />
              <p className="font-medium">No jobs match this filter</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Create or update a roofing job in Projects & production to track its permit status
                here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="px-3 py-3 font-medium">Job / customer</th>
                    <th className="px-3 py-3 font-medium">Job status</th>
                    <th className="px-3 py-3 font-medium">Permit status</th>
                    <th className="px-3 py-3 font-medium">Recorded budget</th>
                    <th className="px-3 py-3 font-medium">Inspection</th>
                    <th className="px-3 py-3 font-medium">NOC review</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((job) => {
                    const noc = requiresNoticeOfCommencement(
                      getRecordedBudgetForNocScreening(job.budget_cents),
                    );
                    return (
                      <tr key={job.id} className="border-b last:border-0">
                        <td className="px-3 py-3">
                          <p className="font-medium">{job.title}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {leads.find((lead) => lead.id === job.lead_id)?.name ??
                              "Customer not linked"}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">
                          {jobStatuses[job.status] ?? job.status}
                        </td>
                        <td className="px-3 py-3">
                          <Badge
                            variant={job.permit_status === "approved" ? "default" : "secondary"}
                          >
                            {permitLabel(job.permit_status)}
                          </Badge>
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">
                          {formatCurrency(job.budget_cents)}
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">
                          {formatDate(job.inspection_at)}
                        </td>
                        <td className="px-3 py-3">
                          {noc.required ? (
                            <Badge variant="outline">Review NOC</Badge>
                          ) : noc.reason === "value_unknown" ? (
                            <Badge variant="secondary">Budget missing — review</Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              No budget flag — verify locally
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {canManagePermitRecords ? (
        <PermitRecords />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Permit record access</CardTitle>
            <CardDescription>
              You can view the company permit-status overview. Creating or editing permit
              applications, inspections, product approvals, NOC records, company qualifier settings,
              and permit documents remains restricted to company owners and administrators.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {canManagePermitRecords && (
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileCheck2 className="size-4" />
              Next permitting capabilities
            </CardTitle>
            <CardDescription className="leading-relaxed">
              Company-scoped permit applications, jurisdiction checklists, inspection milestones,
              private permit documents, product-approval evidence, NOC tracking, and permit-summary
              PDFs are available in Permit Records. The CRM prepares and tracks the filing package;
              staff must verify the authority, approve the documents, submit through the official
              portal, and record the authority's actual response. Portal submission and appointment
              confirmation are not automated without a supported official integration.
            </CardDescription>
          </CardHeader>
        </Card>
      )}
    </div>
  );
}

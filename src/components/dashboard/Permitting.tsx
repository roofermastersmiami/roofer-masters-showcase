import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CalendarClock, ClipboardCheck, FileCheck2, MapPinned } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { jobsQuery } from "./operations-data";
import type { Lead } from "./data";
import { PermitRecords } from "./PermitRecords";
import { PermitRadar } from "./PermitRadar";
import { useRoles } from "./RolesContext";
import {
  getRecordedBudgetForNocScreening,
  requiresNoticeOfCommencement,
} from "@/lib/permitting-rules";
import { getPermitWorkspace } from "@/lib/permitting.functions";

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
  // The overview counts come from the real permit application records — the
  // same workspace query PermitRecords uses — not from job-level flags.
  const permitWorkspace = useQuery({
    queryKey: ["permit-workspace"],
    queryFn: () => getPermitWorkspace(),
    enabled: canManagePermitRecords,
  });
  const [filter, setFilter] = useState("active");
  const records = jobs.data ?? [];
  // The server-function result type does not surface through the client
  // fetcher in this repo's tsc setup, so the workspace rows are read through
  // this structural view (same pattern PermitRecords uses for its widened
  // application rows).
  const permitData = permitWorkspace.data as
    | {
        applications: Array<{
          id: string;
          company_id: string;
          application_status: string;
          permit_type: string;
          permit_number: string | null;
          jurisdiction_name: string;
          roof_job_id: string;
          submitted_at: string | null;
          expires_at: string | null;
          updated_at: string;
          created_at: string;
        }>;
        inspections: Array<{
          id: string;
          company_id: string;
          application_id: string;
          inspection_type: string;
          scheduling_status: string;
          scheduled_at: string | null;
          completed_at: string | null;
        }>;
        jobs: Array<{ id: string; company_id: string; title: string }>;
        approvals: Array<{
          permit_application_id: string;
          approval_status: string;
          expires_on: string | null;
        }>;
        nocTracking: Array<{
          permit_application_id: string;
          assessment_status: string;
          recording_status: string;
        }>;
      }
    | undefined;
  const appCounts = useMemo(() => {
    const applications = permitData?.applications ?? [];
    const inspections = permitData?.inspections ?? [];
    const approvals = permitData?.approvals ?? [];
    const nocTracking = permitData?.nocTracking ?? [];
    const now = Date.now();
    const in14Days = now + 14 * 24 * 60 * 60 * 1000;
    const issuedFamily = [
      "issued",
      "dry_in_inspection",
      "in_progress_inspection",
      "final_inspection",
      "closed",
    ];
    const byStatus = (status: string) =>
      applications.filter((item) => item.application_status === status).length;
    const upcoming = inspections.filter((item) => {
      if (item.scheduling_status === "requested") return !item.scheduled_at;
      if (item.scheduling_status !== "scheduled" || !item.scheduled_at) return false;
      const at = new Date(item.scheduled_at).getTime();
      return at >= now && at <= in14Days;
    }).length;
    const overdue = inspections.filter((item) => {
      if (!item.scheduled_at) return false;
      if (["passed", "failed", "cancelled"].includes(item.scheduling_status)) return false;
      return new Date(item.scheduled_at).getTime() < now;
    }).length;
    const outstandingNocIds = new Set<string>();
    for (const application of applications) {
      const noc = nocTracking.find((item) => item.permit_application_id === application.id);
      if (noc?.assessment_status === "required" && noc.recording_status !== "recorded")
        outstandingNocIds.add(application.id);
      if (
        issuedFamily.includes(application.application_status) &&
        (!noc || noc.assessment_status === "not_assessed")
      )
        outstandingNocIds.add(application.id);
    }
    const today = new Date().toISOString().slice(0, 10);
    const missingApprovals = applications.filter((application) => {
      const own = approvals.filter((item) => item.permit_application_id === application.id);
      return (
        own.length === 0 ||
        own.some(
          (item) =>
            item.approval_status === "expired" || (!!item.expires_on && item.expires_on < today),
        )
      );
    }).length;
    return {
      total: applications.length,
      draft: byStatus("draft"),
      packetReady: byStatus("ready_to_submit"),
      submitted: byStatus("submitted"),
      underReview: byStatus("under_review"),
      correctionsNeeded: byStatus("corrections_needed"),
      approvedFamily: applications.filter((item) => issuedFamily.includes(item.application_status))
        .length,
      upcoming,
      overdue,
      outstandingNocs: outstandingNocIds.size,
      missingApprovals,
    };
  }, [permitData]);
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
            These counts come from your company's real permit applications — the same records you
            manage in Permit Records below. The job table further down is a different, simpler view:
            one permit flag per job, plus a budget check for the NOC.
          </p>
        </div>
        <Badge variant="outline" className="gap-1.5">
          <ClipboardCheck className="size-3.5" />
          Permit application records
        </Badge>
      </div>

      {canManagePermitRecords ? (
        permitWorkspace.isLoading ? (
          <p className="py-4 text-sm text-muted-foreground">Loading permit application counts…</p>
        ) : permitWorkspace.error ? (
          <div role="alert" className="flex items-center gap-2 py-4 text-sm text-destructive">
            <AlertCircle className="size-4" />
            Could not load permit application records for the overview counts.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <PermitCount
              title="Total permits"
              value={appCounts.total}
              description="Permit applications on record"
            />
            <PermitCount
              title="Draft"
              value={appCounts.draft}
              description="Applications still being prepared"
            />
            <PermitCount
              title="Packet Ready"
              value={appCounts.packetReady}
              description="Marked ready to submit"
            />
            <PermitCount
              title="Submitted"
              value={appCounts.submitted}
              description="Recorded as submitted to the city or county"
            />
            <PermitCount
              title="Under Review"
              value={appCounts.underReview}
              description="With the city or county for review"
            />
            <PermitCount
              title="Corrections Needed"
              value={appCounts.correctionsNeeded}
              description="The reviewer asked for fixes that are still open"
            />
            <PermitCount
              title="Approved and beyond"
              value={appCounts.approvedFamily}
              description="Permits approved (issued), in an inspection stage, or closed"
            />
            <PermitCount
              title="Upcoming inspections"
              value={appCounts.upcoming}
              description="Scheduled within the next 14 days, plus requested inspections with no date yet"
            />
            <PermitCount
              title="Overdue inspections"
              value={appCounts.overdue}
              description="The scheduled date passed and no result (passed, failed, or cancelled) was recorded"
            />
            <PermitCount
              title="Outstanding NOCs"
              value={appCounts.outstandingNocs}
              description="NOCs marked as required but not recorded yet, plus approved permits that were never checked for an NOC"
            />
            <PermitCount
              title="Missing product approvals"
              value={appCounts.missingApprovals}
              description="Applications with no product approval on file, or with an expired one"
            />
          </div>
        )
      ) : (
        <p className="py-2 text-sm text-muted-foreground">
          Only company owners and admins who manage permits can see these counts.
        </p>
      )}

      {canManagePermitRecords && permitData && (
        <PermitRadar
          applications={permitData.applications}
          inspections={permitData.inspections}
          jobs={permitData.jobs}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Job-level permit flags</CardTitle>
          <CardDescription>
            This table only shows the simple permit flag on each job. The real permit applications —
            with city and county records, correction notices, and inspection dates — are in the
            counts above and in Permit Records below. The NOC reminder here compares the job's
            recorded budget with a first-pass $5,000 threshold. A job budget is not the same as the
            signed contract price. Jobs with no budget are flagged for review. A budget under the
            threshold does not clear the job from needing an NOC. Check the real contract price and
            the current rule for that city or county on every job.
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
                              No budget flag — check the local rule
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
        <div id="permit-records" className="scroll-mt-6">
          <PermitRecords />
        </div>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Permit record access</CardTitle>
            <CardDescription>
              You can see the permit overview. Only company owners and admins can create or edit
              permit applications, inspections, product approvals, NOC records, qualifier settings,
              and permit documents.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {canManagePermitRecords && (
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileCheck2 className="size-4" />
              What the CRM does — and what you still do by hand
            </CardTitle>
            <CardDescription className="leading-relaxed">
              Permit Records (below) holds your company's permit applications, city and county
              checklists, inspection dates, private permit documents, product approvals, NOC
              tracking, and permit-summary PDFs. The CRM gets the whole package ready and keeps
              track of it. A person still has to check the city or county is right, approve the
              documents, submit them in the official portal, and record what the city or county
              answers. The CRM cannot submit the permit or confirm appointments for you — cities and
              counties do not let any software do that automatically.
            </CardDescription>
          </CardHeader>
        </Card>
      )}
    </div>
  );
}

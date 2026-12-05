import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  BellRing,
  Calculator,
  CalendarCheck2,
  FileCheck2,
  FileSignature,
  HardHat,
  Inbox,
  Receipt,
  Ruler,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AUTOMATION_LABELS,
  buildProcessStages,
  type AutomationStatus,
  type ProcessStageId,
} from "@/lib/process-stages";
import {
  allSharesQuery,
  estimatesQuery,
  invoicesQuery,
  jobsQuery,
  permitApplicationsQuery,
  tasksQuery,
} from "./operations-data";
import { proposalsQuery } from "./proposal-data";
import { roofOrdersQuery } from "./roof-orders-data";
import { useCrm } from "./CrmContext";

const STAGE_ICONS: Record<ProcessStageId, LucideIcon> = {
  lead: Inbox,
  measurement: Ruler,
  estimate: Calculator,
  proposal: FileSignature,
  job: CalendarCheck2,
  permitting: FileCheck2,
  production: HardHat,
  invoice: Receipt,
  followup: BellRing,
};

const AUTOMATION_STYLES: Record<AutomationStatus, string> = {
  automated: "bg-success/15 text-success",
  partly: "bg-warning/20 text-foreground",
  manual: "bg-muted text-muted-foreground",
};

type SourceState = "ready" | "loading" | "error";
const stateOf = (query: { isPending: boolean; isError: boolean }): SourceState =>
  query.isError ? "error" : query.isPending ? "loading" : "ready";

/**
 * The whole Roofer Masters process, top to bottom, on the dashboard home:
 * what the automation does at each stage, an honest label for how automated
 * that stage is today, and the live items sitting in it right now.
 * Read-only — the cards only navigate to the section that owns the stage.
 */
export function ProcessOverview() {
  const { leads, go } = useCrm();
  const orders = useQuery(roofOrdersQuery),
    estimates = useQuery(estimatesQuery),
    proposals = useQuery(proposalsQuery),
    shares = useQuery(allSharesQuery),
    jobs = useQuery(jobsQuery),
    permits = useQuery(permitApplicationsQuery),
    invoices = useQuery(invoicesQuery),
    tasks = useQuery(tasksQuery);

  const stages = buildProcessStages({
    leads,
    orders: orders.data ?? [],
    estimates: estimates.data ?? [],
    proposals: proposals.data ?? [],
    shares: shares.data ?? [],
    jobs: jobs.data ?? [],
    permits: permits.data ?? [],
    invoices: invoices.data ?? [],
    tasks: tasks.data ?? [],
  });

  const sourceState: Record<ProcessStageId, SourceState> = {
    lead: "ready",
    measurement: stateOf(orders),
    estimate: stateOf(estimates),
    proposal:
      proposals.isError || shares.isError
        ? "error"
        : proposals.isPending || shares.isPending
          ? "loading"
          : "ready",
    job: stateOf(jobs),
    permitting: stateOf(permits),
    production: stateOf(jobs),
    invoice: stateOf(invoices),
    followup: stateOf(tasks),
  };

  return (
    <section aria-label="How the process works" className="mb-8">
      <div className="mb-5">
        <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
          The process, top to bottom
        </p>
        <h2 className="text-2xl font-bold text-foreground">
          How a job flows through your business
        </h2>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Every customer moves through these nine steps, from the first call to the final follow-up.
          Each step says what the automation does there, how automated it honestly is today, and
          what is sitting in it right now.
        </p>
      </div>
      <ol className="space-y-4">
        {stages.map((stage, index) => {
          const Icon = STAGE_ICONS[stage.id];
          const state = sourceState[stage.id];
          const last = index === stages.length - 1;
          return (
            <li key={stage.id} className="relative flex gap-4">
              <div className="flex flex-col items-center">
                <span
                  aria-hidden="true"
                  className="z-10 flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground"
                >
                  {index + 1}
                </span>
                {!last && <span aria-hidden="true" className="mt-1 w-px flex-1 bg-border" />}
              </div>
              <article className="min-w-0 flex-1 rounded-lg border border-border bg-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">
                      <Icon className="size-5" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-foreground">{stage.name}</h3>
                      <span
                        className={`mt-1 inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${AUTOMATION_STYLES[stage.automation]}`}
                      >
                        {AUTOMATION_LABELS[stage.automation]}
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-3xl font-bold leading-none text-foreground">
                      {state === "ready" ? stage.count : state === "loading" ? "…" : "—"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {state === "error" ? "Could not load" : stage.countLabel}
                    </p>
                  </div>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                  {stage.whatHappens}
                </p>
                {state === "ready" &&
                  (stage.recent.length ? (
                    <ul className="mt-4 divide-y divide-border border-t border-border">
                      {stage.recent.map((item, i) => (
                        <li
                          key={`${stage.id}-${i}`}
                          className="flex items-baseline justify-between gap-3 py-2"
                        >
                          <span className="min-w-0 truncate text-sm font-medium text-foreground">
                            {item.label}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {item.detail}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
                      Nothing here right now.
                    </p>
                  ))}
                <div className="mt-4">
                  <Button variant="outline" size="sm" onClick={() => go(stage.section)}>
                    Open {stage.sectionLabel} <ArrowRight className="ml-1 size-4" />
                  </Button>
                </div>
              </article>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  deriveTrialState,
  trialMeasurementMeter,
  TRIAL_MEASUREMENT_LIMIT,
} from "@/lib/subscription";
import { trialStatusQuery } from "./trial-status-data";

/**
 * The workspace trial banner, mounted in the shell next to the other
 * notice bars. It renders only for a company inside a real, dated trial
 * window: while the trial runs it keeps the days left and the
 * measurement meter (of TRIAL_MEASUREMENT_LIMIT) in front of the team;
 * once the trial has ended it states plainly that creating new work is
 * paused while everything already in the workspace stays put. Companies
 * on a plan — and grandfathered companies whose trial record carries no
 * end date, Roofer Masters included — never see it.
 */
export function TrialBanner() {
  const trial = useQuery(trialStatusQuery);
  const navigate = useNavigate();
  if (!trial.data) return null;
  const state = deriveTrialState(trial.data.subscription);
  if (state.phase !== "active" && state.phase !== "expired") return null;
  const meter = trialMeasurementMeter(trial.data.measurementsUsed);
  const seePlans = () => {
    void navigate({ to: "/dashboard/$section", params: { section: "billing" } });
  };
  if (state.phase === "expired") {
    return (
      <p
        role="alert"
        className="border-b border-border bg-muted px-4 py-2 text-xs font-semibold text-destructive"
      >
        Your free trial has ended — creating new work is paused until you pick a plan. Everything
        already in your workspace is still here.{" "}
        <button type="button" className="underline" onClick={seePlans}>
          See the plans
        </button>
      </p>
    );
  }
  return (
    <p role="status" className="border-b border-border bg-muted px-4 py-2 text-xs text-foreground">
      Free trial: {state.daysLeft} {state.daysLeft === 1 ? "day" : "days"} left · {meter.used} of{" "}
      {TRIAL_MEASUREMENT_LIMIT} trial measurements used
      {meter.exhausted ? " — trial measurement limit reached" : ` · ${meter.remaining} left`}.{" "}
      <button type="button" className="font-semibold underline" onClick={seePlans}>
        See the plans
      </button>
    </p>
  );
}

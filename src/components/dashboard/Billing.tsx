import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { resolveCompanyContext } from "@/lib/company-context";
import {
  BILLING_NOT_LIVE_NOTICE,
  deriveTrialState,
  describeSubscription,
  formatMeasurementAllowance,
  formatPlanPrice,
  planDefinition,
  trialMeasurementMeter,
  type CompanySubscription,
  type SubscriptionPlan,
} from "@/lib/subscription";
import { PLATFORM_COMPANY_SLUG } from "@/lib/suggestions";
import {
  getMySubscriptionMandateStatus,
  refreshMySubscriptionMandateStatus,
  startMyPlanSwitch,
} from "@/lib/payments/gocardless-subscription.functions";
import { GOCARDLESS_REVENUE_SHARE_DISCLOSURE } from "@/lib/payments/gocardless";
import { PlanChecklist } from "@/components/PlanChecklist";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SectionHeading } from "./CrmControls";
import { PaymentSettings } from "./PaymentSettings";
import { FinancingSettings } from "./FinancingSettings";

// crm_subscription_plans / crm_company_subscriptions arrive with
// migration 0100; the generated Supabase types pick them up when the
// migration is applied and types are regenerated. Until then these
// reads go through the same scoped untyped handle the storm follow-ups
// use for their 0096 tables.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type PlanRow = {
  id: string;
  name: string;
  monthly_price_cents: number;
  blurb: string;
  sort_order: number;
  is_listed: boolean;
};

type SubscriptionRow = {
  company_id: string;
  plan_id: string;
  status: CompanySubscription["status"];
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  created_at: string | null;
};

/**
 * Plan & billing. Billing is NOT live: nothing here can start a real
 * charge, and the page says so in plain words. A company CAN pick a
 * plan and run the whole GoCardless flow in test (sandbox) mode —
 * pick, confirm, authorise a test bank mandate — and its recorded
 * plan flips when the test mandate completes, so the flow is proven
 * end to end before billing ever turns on. The platform's own
 * company is excluded server-side: it's carried on the owner plan.
 */
export function Billing() {
  const queryClient = useQueryClient();
  const getMandateStatus = useServerFn(getMySubscriptionMandateStatus);
  const refreshMandateStatus = useServerFn(refreshMySubscriptionMandateStatus);
  const startSwitch = useServerFn(startMyPlanSwitch);
  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlan | null>(null);
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [checkingSwitch, setCheckingSwitch] = useState(false);
  const billing = useQuery({
    queryKey: ["plan-and-billing"],
    queryFn: async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return null;
      const { data: memberships, error: membershipError } = await supabase
        .from("crm_company_memberships")
        .select("company_id, user_id, role")
        .eq("user_id", user.id);
      if (membershipError) throw membershipError;
      const resolved = resolveCompanyContext(
        user.id,
        (memberships ?? []).map((row) => ({
          company_id: row.company_id as string,
          user_id: row.user_id as string,
          role: row.role as string,
        })),
      );
      if (!resolved.ok) return null;
      const { data: companyRow, error: companyError } = await supabase
        .from("crm_companies")
        .select("slug")
        .eq("id", resolved.companyId)
        .maybeSingle();
      if (companyError) throw companyError;
      const [{ data: sub, error: subError }, { data: plans, error: plansError }] =
        await Promise.all([
          db
            .from("crm_company_subscriptions")
            .select(
              "company_id, plan_id, status, trial_ends_at, current_period_start, current_period_end, created_at",
            )
            .eq("company_id", resolved.companyId)
            .maybeSingle(),
          db
            .from("crm_subscription_plans")
            .select("id, name, monthly_price_cents, blurb, sort_order, is_listed")
            .eq("is_listed", true)
            .order("sort_order"),
        ]);
      if (subError) throw subError;
      if (plansError) throw plansError;
      const subscriptionRow = (sub as SubscriptionRow | null) ?? null;
      // The trial measurement meter: orders created since the trial
      // started — the same rows migration 0115's enforcement counts.
      let measurementsUsed = 0;
      if (
        subscriptionRow?.status === "trialing" &&
        subscriptionRow.trial_ends_at &&
        subscriptionRow.created_at
      ) {
        const { count, error: countError } = await supabase
          .from("roof_report_orders")
          .select("id", { count: "exact", head: true })
          .eq("company_id", resolved.companyId)
          .gte("created_at", subscriptionRow.created_at);
        if (countError) throw countError;
        measurementsUsed = count ?? 0;
      }
      return {
        subscription: subscriptionRow,
        companySlug: (companyRow?.slug as string | null) ?? null,
        measurementsUsed,
        plans: ((plans ?? []) as PlanRow[]).map((row) => ({
          id: row.id,
          name: row.name,
          monthlyPriceCents: row.monthly_price_cents,
          blurb: row.blurb,
        })) as SubscriptionPlan[],
      };
    },
  });

  const subscription: CompanySubscription | null = billing.data?.subscription
    ? {
        companyId: billing.data.subscription.company_id,
        planId: billing.data.subscription.plan_id,
        status: billing.data.subscription.status,
        trialEndsAt: billing.data.subscription.trial_ends_at,
        currentPeriodStart: billing.data.subscription.current_period_start,
        currentPeriodEnd: billing.data.subscription.current_period_end,
        createdAt: billing.data.subscription.created_at,
      }
    : null;
  const plans = billing.data?.plans ?? [];
  const currentPlan = plans.find((plan) => plan.id === subscription?.planId) ?? null;
  const currentDefinition = planDefinition(subscription?.planId);
  const platformOwner = billing.data?.companySlug === PLATFORM_COMPANY_SLUG;
  const summary = describeSubscription(subscription, currentPlan, new Date(), { platformOwner });
  const trialState = deriveTrialState(subscription);
  const trialMeter = trialMeasurementMeter(
    billing.data?.measurementsUsed ?? 0,
    subscription?.planId,
  );

  // The plan-switch state (test mode): whether a switch is in flight
  // and which plan it targets. The platform's own company never
  // switches, so it never needs this read.
  const mandateStatus = useQuery({
    queryKey: ["my-subscription-mandate-status"],
    queryFn: () => getMandateStatus(),
    enabled: billing.isSuccess && !platformOwner,
  });
  const pendingPlanId = platformOwner
    ? null
    : (mandateStatus.data?.sandbox.link?.pendingPlanId ?? null);
  const pendingDefinition = planDefinition(pendingPlanId);
  const switchInFlight = pendingPlanId !== null && pendingPlanId !== subscription?.planId;

  async function refreshBillingViews() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["plan-and-billing"] }),
      queryClient.invalidateQueries({ queryKey: ["my-subscription-mandate-status"] }),
    ]);
  }

  async function confirmSwitch() {
    if (!selectedPlan) return;
    setSwitchBusy(true);
    setSwitchError(null);
    try {
      const result = await startSwitch({
        data: {
          environment: "sandbox",
          planId: selectedPlan.id,
          origin: window.location.origin,
        },
      });
      if (result.url) {
        // Off to GoCardless to authorise the test mandate; the plan
        // flips when the mandate completes (on return or by webhook).
        window.location.assign(result.url);
        return;
      }
      const switchedName = selectedPlan.name;
      setSelectedPlan(null);
      await refreshBillingViews();
      toast.success(
        result.outcome === "switched"
          ? `You're on the ${switchedName} plan now (test mode — nothing was charged).`
          : "Your switch is completing — it finishes as soon as your test mandate is active.",
      );
    } catch (error) {
      // The plan never changes on a failed start — say so in place.
      setSwitchError(
        error instanceof Error
          ? error.message
          : "The switch couldn't start. Your plan hasn't changed — try again.",
      );
    } finally {
      setSwitchBusy(false);
    }
  }

  async function checkSwitchStatus() {
    setCheckingSwitch(true);
    try {
      await refreshMandateStatus({ data: { environment: "sandbox" } });
      await refreshBillingViews();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The status check failed. Try again.");
    } finally {
      setCheckingSwitch(false);
    }
  }

  return (
    <div>
      <SectionHeading title="Plan & billing" />
      <p
        role="note"
        className="mb-6 max-w-2xl rounded-xl bg-accent px-4 py-3 text-sm font-medium text-accent-foreground"
      >
        {BILLING_NOT_LIVE_NOTICE} There is no checkout and no card on file — this page just shows
        the plan recorded for your company.
      </p>

      {billing.isPending ? (
        <p>Loading your plan…</p>
      ) : billing.error ? (
        <p role="alert" className="text-destructive">
          Your plan could not be loaded. Reload to try again.
        </p>
      ) : (
        <>
          <div className="max-w-2xl rounded-2xl border border-border bg-card p-5">
            <p className="text-sm text-muted-foreground">Your plan</p>
            <p className="mt-1 text-2xl font-bold">{summary.headline}</p>
            <p className="mt-2 text-sm text-muted-foreground">{summary.detail}</p>
            {currentDefinition && (
              <p className="mt-3 text-sm text-foreground">
                {formatMeasurementAllowance(currentDefinition)} · {currentDefinition.seatsLabel} ·{" "}
                {currentDefinition.workspacesLabel}. Allowances and overage pricing are your plan's
                terms — they take effect when billing turns on, so nothing is capped or charged
                today.
              </p>
            )}
            <p className="mt-3 text-sm text-muted-foreground">
              {GOCARDLESS_REVENUE_SHARE_DISCLOSURE}
            </p>
            {subscription?.status === "active" && subscription.currentPeriodEnd && (
              <p className="mt-2 text-sm text-muted-foreground">
                Current period ends{" "}
                {new Date(subscription.currentPeriodEnd).toLocaleDateString("en-US", {
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}
                .
              </p>
            )}
          </div>

          {(trialState.phase === "active" || trialState.phase === "expired") && (
            <div className="mt-4 max-w-2xl rounded-2xl border border-border bg-card p-5">
              <p className="text-sm text-muted-foreground">Trial measurements</p>
              <p className="mt-1 text-2xl font-bold">
                {trialMeter.used} of {trialMeter.limit} used
              </p>
              {trialState.phase === "active" ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  {trialMeter.remaining} trial{" "}
                  {trialMeter.remaining === 1 ? "measurement" : "measurements"} left ·{" "}
                  {trialState.daysLeft} {trialState.daysLeft === 1 ? "day" : "days"} left in your
                  trial. Refreshing a report you already have never uses one up. When the trial
                  measurements run out — or the trial ends — subscribing keeps you measuring: Pro
                  includes 8 measurements every month, and extra measurements are $15 each.
                </p>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  Your trial has ended, so new measurements and other new work are paused. Your
                  workspace and all your records stay exactly as they are — pick a plan below to
                  pick up where you left off when billing turns on.
                </p>
              )}
            </div>
          )}

          {switchInFlight && (
            <div className="mt-4 max-w-2xl rounded-2xl border border-border bg-card p-5">
              <p className="text-sm text-muted-foreground">Plan switch in progress</p>
              <p className="mt-1 text-lg font-bold">
                Switching to {pendingDefinition?.name ?? pendingPlanId} — still completing
              </p>
              <p className="mt-2 text-sm text-muted-foreground">
                Your plan hasn't changed yet. The switch finishes as soon as your test bank mandate
                is active — if you closed the GoCardless tab, pick the plan again below to restart
                the authorisation.
              </p>
              <Button
                type="button"
                variant="outline"
                className="mt-3"
                disabled={checkingSwitch}
                onClick={() => void checkSwitchStatus()}
              >
                {checkingSwitch ? "Checking…" : "Check status"}
              </Button>
            </div>
          )}

          <h3 className="mb-3 mt-8 text-lg font-semibold">Plans</h3>
          <div className="grid max-w-6xl items-start gap-3 md:grid-cols-3">
            {plans.map((plan) => {
              const definition = planDefinition(plan.id);
              const isCurrent = plan.id === subscription?.planId;
              const cardClassName = `rounded-2xl border p-4 ${
                isCurrent ? "border-primary bg-card" : "border-border bg-card"
              }`;
              const cardBody = (
                <>
                  <p className="font-semibold">{plan.name}</p>
                  <p className="mt-1 text-xl font-bold">
                    {formatPlanPrice(plan.monthlyPriceCents)}
                  </p>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {definition ? definition.audience : plan.blurb}
                  </p>
                  {definition && (
                    <div className="mt-4">
                      <PlanChecklist plan={definition} />
                    </div>
                  )}
                  {isCurrent ? (
                    <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-primary">
                      Your plan
                    </p>
                  ) : !platformOwner ? (
                    <p className="mt-3 text-sm font-semibold text-primary">Switch to {plan.name}</p>
                  ) : null}
                </>
              );
              if (isCurrent || platformOwner) {
                return (
                  <div key={plan.id} className={cardClassName}>
                    {cardBody}
                  </div>
                );
              }
              return (
                <button
                  key={plan.id}
                  type="button"
                  className={`${cardClassName} w-full cursor-pointer text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                  onClick={() => {
                    setSwitchError(null);
                    setSelectedPlan(plan);
                  }}
                >
                  {cardBody}
                </button>
              );
            })}
          </div>
          {platformOwner ? (
            <p className="mt-4 max-w-2xl text-sm text-muted-foreground">
              Plan changes open when billing turns on. You'll always pick and confirm a plan before
              anything is ever charged.
            </p>
          ) : (
            <p className="mt-4 max-w-2xl text-sm text-muted-foreground">
              Plan changes run in test (sandbox) mode while billing isn't live: pick a plan, confirm
              it, and authorise a test bank mandate — no real money moves. You'll always pick and
              confirm a plan before anything is ever charged.
            </p>
          )}

          <Dialog
            open={selectedPlan !== null}
            onOpenChange={(next) => {
              if (!next && !switchBusy) {
                setSelectedPlan(null);
                setSwitchError(null);
              }
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  {selectedPlan ? `Switch to ${selectedPlan.name}?` : "Switch plan"}
                </DialogTitle>
                <DialogDescription>
                  This runs in TEST (sandbox) mode — plan billing isn't live yet, so you'll
                  authorise a test bank mandate with GoCardless and no real money moves. Nothing is
                  charged today.
                </DialogDescription>
              </DialogHeader>
              {selectedPlan && (
                <div className="grid gap-2 text-sm">
                  <p>
                    <span className="font-semibold">{selectedPlan.name}</span> ·{" "}
                    {formatPlanPrice(selectedPlan.monthlyPriceCents)}
                  </p>
                  {(() => {
                    const definition = planDefinition(selectedPlan.id);
                    if (!definition) return null;
                    return (
                      <>
                        <p className="text-muted-foreground">{definition.audience}</p>
                        <p>
                          {formatMeasurementAllowance(definition)} · {definition.seatsLabel} ·{" "}
                          {definition.workspacesLabel}
                        </p>
                      </>
                    );
                  })()}
                  {subscription?.status === "trialing" && (
                    <p className="text-muted-foreground">
                      Switching ends your free trial — the new plan starts as soon as the switch
                      completes.
                    </p>
                  )}
                  {switchError && (
                    <p role="alert" className="text-destructive">
                      {switchError} Your plan hasn't changed.
                    </p>
                  )}
                </div>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={switchBusy}
                  onClick={() => {
                    setSelectedPlan(null);
                    setSwitchError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button type="button" disabled={switchBusy} onClick={() => void confirmSwitch()}>
                  {switchBusy ? "Switching…" : "Confirm switch"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <PaymentSettings />
          <FinancingSettings />
        </>
      )}
    </div>
  );
}

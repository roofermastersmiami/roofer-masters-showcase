/**
 * Plan-switch decisions — the pure half of sandbox plan selection.
 *
 * A plan switch is asynchronous: the company picks a plan on Plan &
 * billing, authorises (or has already authorised) a GoCardless
 * mandate on the platform's account, and the flip lands when the
 * mandate is active. The picked plan waits on the platform billing
 * link as its pending plan (migration 0123); every trigger that can
 * move the switch forward — the return refresh, the partner webhook —
 * funnels into the same advance step, and this module decides what
 * that step may do from the recorded facts alone. Keeping the
 * decision pure is what lets every trigger agree: no trigger invents
 * its own idea of "ready".
 *
 * Nothing here talks to GoCardless or the database, and nothing here
 * knows about money movement beyond the plan catalog's prices — the
 * server layer (gocardless.server.ts) performs the decided action
 * and, while BILLING_LIVE is false, refuses every non-sandbox
 * environment before it starts.
 */

export type PlanSwitchAction =
  /** No pending plan — nothing was asked for. */
  | "none"
  /** The mandate isn't active yet — the switch waits for the payer. */
  | "wait"
  /** The mandate is dead (cancelled / failed / expired) — the switch
   * cannot complete on it; a fresh mandate authorisation is needed. */
  | "blocked"
  /** Create the GoCardless subscription for the pending plan. */
  | "create"
  /** Cancel the existing subscription and recreate it on the
   * pending plan (GoCardless subscriptions can't change amount). */
  | "replace"
  /** The GoCardless subscription already bills the pending plan —
   * only the local record still needs the flip (an earlier advance
   * was interrupted between the provider call and the write). */
  | "flip";

export interface PlanSwitchFacts {
  /** The plan the company's subscription row currently records. */
  currentPlanId: string | null;
  /** The plan the company picked, waiting on the billing link. */
  pendingPlanId: string | null;
  /** GoCardless's own word for the mandate's status, when known. */
  mandateStatus: string | null;
  /** A GoCardless subscription exists on the link and is not cancelled. */
  hasSubscription: boolean;
  /**
   * The plan the existing GoCardless subscription bills for, derived
   * from its amount — null when there is no live subscription or its
   * amount matches no catalog plan.
   */
  existingSubscriptionPlanId: string | null;
}

/** GoCardless mandate statuses from which no mandate can ever
 * collect again — the payer must authorise a new one. */
const DEAD_MANDATE_STATUSES: ReadonlySet<string> = new Set([
  "cancelled",
  "failed",
  "expired",
]);

export function decidePlanSwitchAction(facts: PlanSwitchFacts): PlanSwitchAction {
  if (!facts.pendingPlanId) return "none";
  if (facts.mandateStatus && DEAD_MANDATE_STATUSES.has(facts.mandateStatus)) return "blocked";
  if (facts.mandateStatus !== "active") return "wait";
  if (facts.hasSubscription) {
    return facts.existingSubscriptionPlanId === facts.pendingPlanId ? "flip" : "replace";
  }
  return "create";
}

/**
 * One calendar month after `from`, clamped to the target month's
 * last day (Jan 31 → Feb 28/29, Mar 31 → Apr 30) with the time of
 * day preserved. Subscription periods are monthly and GoCardless
 * bills monthly; the recorded period end must be the same day the
 * payer expects, even in short months.
 */
export function addOneMonthClamped(from: Date): Date {
  const result = new Date(from.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + 1);
  const lastDayOfTarget = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDayOfTarget));
  return result;
}

import { z } from "zod";

/**
 * Platform subscription billing — PLUMBING ONLY.
 *
 * Billing is not live: no company is charged, no checkout exists and no
 * payment method is ever collected for a subscription. The tables from
 * migration 0100 (crm_subscription_plans / crm_company_subscriptions) only
 * record which plan a company is on and its status, so the Plan & billing
 * page can show that state honestly. When Fredy turns billing on, this flag
 * and the copy below are the single place that changes first.
 */
export const BILLING_LIVE = false;

export const BILLING_NOT_LIVE_NOTICE = "Billing isn't turned on yet — you're not being charged.";

export const DEFAULT_TRIAL_PLAN_ID = "pro";
export const TRIAL_DAYS = 30;

/**
 * Roof measurements included in a free trial, in total across the whole
 * trial (Fredy, Dec 7 2026 — deliberately tight, so a trialist quickly
 * reaches the subscribe-or-pay-per-measurement choice). Enforced in the
 * database by migration 0115 (trigger on roof_report_orders counts the
 * same rows this file's meter counts); this constant drives the copy
 * and the used/remaining meter, and the trial-limits migration test
 * pins both sides to the same number.
 *
 * The cap is plan-aware since the Dec 8 2026 packaging update
 * (migration 0119): a company trialing the Starter plan gets a single
 * measurement — just enough to see how measurement works — while the
 * default (Pro) trial keeps the 3 above. The database gate reads the
 * subscription row's plan_id; every app meter and message goes through
 * trialMeasurementLimitForPlan so the two can never disagree.
 */
export const TRIAL_MEASUREMENT_LIMIT = 3;

/** Measurements included in a free trial of the Starter plan (Fredy, Dec 8 2026). */
export const STARTER_TRIAL_MEASUREMENT_LIMIT = 1;

/** The trial measurement cap for the plan a company is trialing. */
export function trialMeasurementLimitForPlan(planId: string | null | undefined): number {
  return planId === "starter" ? STARTER_TRIAL_MEASUREMENT_LIMIT : TRIAL_MEASUREMENT_LIMIT;
}

export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled";

export interface SubscriptionPlan {
  id: string;
  name: string;
  monthlyPriceCents: number;
  blurb: string;
}

export interface CompanySubscription {
  companyId: string;
  planId: string;
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  /** When the subscription record was created — for a trial, its start. */
  createdAt: string | null;
}

export function formatPlanPrice(monthlyPriceCents: number): string {
  if (!Number.isFinite(monthlyPriceCents) || monthlyPriceCents <= 0) return "Free";
  const dollars = monthlyPriceCents / 100;
  return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}/mo`;
}

function formatDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

export interface SubscriptionSummary {
  headline: string;
  detail: string;
  /** Always false while BILLING_LIVE is false — kept explicit so no UI can imply a charge. */
  charging: boolean;
}

export function describeSubscription(
  subscription: CompanySubscription | null,
  plan: SubscriptionPlan | null,
  now: Date = new Date(),
  options: { platformOwner?: boolean } = {},
): SubscriptionSummary {
  if (!subscription) {
    return {
      headline: "No plan on file",
      detail: `${BILLING_NOT_LIVE_NOTICE} When billing opens you'll pick a plan here first — nothing ever starts on its own.`,
      charging: false,
    };
  }
  // The platform owner's own company (Roofer Masters) is carried on the
  // full Scale plan as an owner comp: its subscription is the open-ended
  // 0100 backfill record (trialing, no end date), which must never read
  // as a "$149 free trial" — there is no trial running and no charge.
  if (options.platformOwner && deriveTrialState(subscription, now).phase === "open-ended") {
    return {
      headline: "Scale plan · $249/mo — Owner plan",
      detail: `This company is carried on the full Scale plan as an owner comp. There is no trial running and no charge. ${BILLING_NOT_LIVE_NOTICE}`,
      charging: false,
    };
  }
  const planName = plan?.name ?? "Pro";
  const price = plan ? ` · ${formatPlanPrice(plan.monthlyPriceCents)}` : "";
  switch (subscription.status) {
    case "trialing": {
      const ends = formatDate(subscription.trialEndsAt);
      if (deriveTrialState(subscription, now).phase === "expired") {
        return {
          headline: `${planName} plan${price} — free trial ended`,
          detail: ends
            ? `Your trial ended on ${ends}. Your workspace and all your records are still here — creating new work is paused until a plan is chosen. ${BILLING_NOT_LIVE_NOTICE}`
            : `Your trial has ended. Your workspace and all your records are still here — creating new work is paused until a plan is chosen. ${BILLING_NOT_LIVE_NOTICE}`,
          charging: false,
        };
      }
      const trialLimit = trialMeasurementLimitForPlan(subscription.planId);
      const trialAllowance = `${trialLimit} roof measurement${trialLimit === 1 ? "" : "s"} in total`;
      return {
        headline: `${planName} plan${price} — free trial`,
        detail: ends
          ? `Your trial runs until ${ends} and includes ${trialAllowance}. ${BILLING_NOT_LIVE_NOTICE} When the trial ends, nothing is charged — billing simply isn't on yet.`
          : `You're on a free trial, which includes ${trialAllowance}. ${BILLING_NOT_LIVE_NOTICE}`,
        charging: false,
      };
    }
    case "active":
      return {
        headline: `${planName} plan${price}`,
        detail: BILLING_NOT_LIVE_NOTICE,
        charging: false,
      };
    case "past_due":
      return {
        headline: `${planName} plan${price} — marked past due`,
        detail: `This is a record in our system only. ${BILLING_NOT_LIVE_NOTICE} No payment is being collected and no card is on file.`,
        charging: false,
      };
    case "canceled":
      return {
        headline: "Plan canceled",
        detail: `${BILLING_NOT_LIVE_NOTICE} Your workspace and records stay exactly as they are.`,
        charging: false,
      };
  }
}

// ---------------------------------------------------------------------------
// Plan catalog — the single source of truth for what each plan contains.
//
// Packaging model (Fredy, Dec 7 2026; numbers updated Dec 8 2026):
// small / medium / large. Every plan carries a monthly measurement
// allowance; past the allowance, extra measurements are a flat $15 each
// on Starter and Pro. Scale is the magnet tier — everything, with
// unlimited measurements. Permitting is a Pro-and-up feature, never part
// of Starter; PDF studio, supplier price watch and neighbor marketing
// are Scale-only (Dec 8 2026).
//
// These definitions are what both plan surfaces render — the public pricing
// cards and the in-CRM Plan & billing page — so the two can never drift.
// Names and prices mirror the crm_subscription_plans seed in migration 0100
// (a test pins them together). The gates and allowances are the plans'
// defined entitlements: while BILLING_LIVE is false nothing is charged and
// nothing is blocked — they take effect when billing turns on.
// ---------------------------------------------------------------------------

/** Flat price of one measurement past a plan's monthly allowance. */
export const MEASUREMENT_OVERAGE_CENTS = 1500;

export interface PlanDefinition {
  id: string;
  name: string;
  monthlyPriceCents: number;
  /** Who the plan is for — one line, shown under the price on both surfaces. */
  audience: string;
  /** Seat entitlement as displayed, e.g. "Up to 2 team seats". */
  seatsLabel: string;
  /** Workspace entitlement as displayed, e.g. "1 workspace". */
  workspacesLabel: string;
  /** Measurements included per month; null means unlimited (Scale). */
  includedMeasurementsPerMonth: number | null;
  /** What the plan includes. Upper tiers open with an "Everything in …" line. */
  includes: readonly string[];
  /** Headline items the plan does not include — the visible upgrade reasons. */
  notIncluded: readonly string[];
}

export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    id: "starter",
    name: "Starter",
    monthlyPriceCents: 7900,
    audience: "For a solo roofer: the core CRM to run your jobs end to end.",
    seatsLabel: "Up to 2 team seats",
    workspacesLabel: "1 workspace",
    includedMeasurementsPerMonth: 3,
    includes: [
      "Leads board, calendar, customers & jobs",
      "Automatic roof measurements from any address, cross-checked against Google",
      "Proposals your customer signs right in the browser",
      "Invoices with online card payments",
      "Proposals & invoices in English or Spanish",
      "Materials & pricing catalog powering your estimates",
    ],
    notIncluded: [
      "Permitting — 34 jurisdictions, packets filled from the job (Pro)",
      "Draw-schedule invoicing, $5 bank payments & Tap to Pay (Pro)",
      "Homeowner portal & storm mode (Pro)",
      "PDF studio, supplier price watch & neighbor marketing (Scale)",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    monthlyPriceCents: 14900,
    audience: "For a growing company: the full machine for one company.",
    seatsLabel: "Up to 10 team seats",
    workspacesLabel: "1 workspace",
    includedMeasurementsPerMonth: 8,
    includes: [
      "Everything in Starter, plus:",
      "Permitting for 34 jurisdictions — packets filled from the job, permit radar included",
      "Priority measurement queue",
      "Draw-schedule invoicing — deposit, materials, dry-in, final — with automatic reminders & receipts",
      "Bank payments (ACH) at $5 flat through your own GoCardless account",
      "Tap to Pay on iPhone & Android — record in-person card payments",
      "Homeowner portal — customers follow progress, photos, documents & payments",
      "Crew day sheet for every crew's day",
      "One-tap review requests when a job wraps up",
      "Storm mode — check-ins & canvassing where the storm hit",
    ],
    notIncluded: [
      "Unlimited measurements (Scale)",
      "Multiple workspaces & unlimited seats (Scale)",
      "PDF studio, supplier price watch & neighbor marketing (Scale)",
    ],
  },
  {
    id: "scale",
    name: "Scale",
    monthlyPriceCents: 24900,
    audience: "For multi-crew operations: everything the CRM does, with no measurement ceiling.",
    seatsLabel: "Unlimited team seats",
    workspacesLabel: "Multiple workspaces",
    includedMeasurementsPerMonth: null,
    includes: [
      "Everything in Pro, plus:",
      "Unlimited roof measurements — no allowance, no per-measurement charge",
      "Multiple workspaces — separate crews or brands under one account",
      "Unlimited team seats",
      "Nightly data export of your whole book of business",
      "PDF studio — edit, fill & sign PDFs",
      "Supplier price watch — flags material price moves",
      "Neighbor marketing — one-tap campaigns to the street you just roofed",
    ],
    notIncluded: [],
  },
];

export function planDefinition(planId: string | null | undefined): PlanDefinition | null {
  if (!planId) return null;
  return PLAN_CATALOG.find((plan) => plan.id === planId) ?? null;
}

/** The measurement allowance line shown on plan cards, e.g. for Starter:
 * "3 measurements a month included — $15 per measurement after that". */
export function formatMeasurementAllowance(plan: PlanDefinition): string {
  if (plan.includedMeasurementsPerMonth === null) {
    return "Unlimited measurements — no allowance, no per-measurement charge";
  }
  const count = plan.includedMeasurementsPerMonth;
  const overage = `$${(MEASUREMENT_OVERAGE_CENTS / 100).toFixed(0)}`;
  return `${count} measurement${count === 1 ? "" : "s"} a month included — ${overage} per measurement after that`;
}

// Trial state. One derivation, used by the billing page, the workspace
// banner, the measurements tab and the create-order server function, so
// every surface agrees on whether a company is trialing, how long is
// left, and what happens at the end. Enforcement itself lives in the
// database (migration 0115) — these helpers only describe and count.
// ---------------------------------------------------------------------------

/**
 * - "none": no subscription, or the company is on a real plan / canceled
 *   record — trial rules do not apply.
 * - "open-ended": status is trialing but the trial carries no end date.
 *   This is the 0100 backfill state of every company that existed before
 *   self-serve signup (Roofer Masters included): never capped, never
 *   expired, never gated.
 * - "active": a dated trial window that is still running.
 * - "expired": the window has passed with no plan chosen. Data stays
 *   fully readable; creating new work pauses (migration 0115).
 */
export type TrialPhase = "none" | "open-ended" | "active" | "expired";

export interface TrialState {
  phase: TrialPhase;
  /** Whole days left, ceiling-rounded; 0 once expired, null when not applicable. */
  daysLeft: number | null;
  endsAt: string | null;
}

export function deriveTrialState(
  subscription: CompanySubscription | null,
  now: Date = new Date(),
): TrialState {
  if (!subscription || subscription.status !== "trialing") {
    return { phase: "none", daysLeft: null, endsAt: null };
  }
  if (!subscription.trialEndsAt) {
    return { phase: "open-ended", daysLeft: null, endsAt: null };
  }
  const end = new Date(subscription.trialEndsAt);
  if (Number.isNaN(end.getTime())) {
    return { phase: "open-ended", daysLeft: null, endsAt: null };
  }
  if (end.getTime() <= now.getTime()) {
    return { phase: "expired", daysLeft: 0, endsAt: subscription.trialEndsAt };
  }
  return {
    phase: "active",
    daysLeft: Math.ceil((end.getTime() - now.getTime()) / 86_400_000),
    endsAt: subscription.trialEndsAt,
  };
}

export interface TrialMeasurementMeter {
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
}

/**
 * The trial measurement meter. `used` counts the company's
 * roof_report_orders created since its subscription (trial) started —
 * exactly the rows migration 0115's trigger counts. Refreshing or
 * re-finishing an existing report updates that report's row, so a
 * refresh never moves this meter. The limit follows the plan being
 * trialed (migration 0119): Starter trials cap at 1, every other plan
 * at TRIAL_MEASUREMENT_LIMIT.
 */
export function trialMeasurementMeter(used: number, planId?: string | null): TrialMeasurementMeter {
  const limit = trialMeasurementLimitForPlan(planId);
  const safeUsed = Number.isFinite(used) ? Math.max(0, Math.floor(used)) : 0;
  return {
    used: safeUsed,
    limit,
    remaining: Math.max(0, limit - safeUsed),
    exhausted: safeUsed >= limit,
  };
}

/**
 * Shown when a trial company tries to measure past the trial limit.
 * Fredy's two doors, stated the way the plan packaging defines them —
 * subscribe (Pro includes 8 measurements a month) or pay per
 * measurement ($15, the plan overage rate) — with the standing billing
 * honesty: neither door can be walked through until billing turns on,
 * and nothing is charged today. The count follows the trialed plan.
 */
export function trialMeasurementLimitMessage(planId?: string | null): string {
  const limit = trialMeasurementLimitForPlan(planId);
  return `You've used all ${limit} roof measurement${limit === 1 ? "" : "s"} in your free trial. Two ways to keep measuring: subscribe to a plan — Pro includes 8 measurements every month — or pay per measurement at $15 each. ${BILLING_NOT_LIVE_NOTICE} Subscriptions and per-measurement payment open when billing turns on.`;
}

/** The limit message for the default (Pro) trial. */
export const TRIAL_MEASUREMENT_LIMIT_MESSAGE = trialMeasurementLimitMessage();

/** Shown when a company whose trial has ended tries to create work. */
export const TRIAL_ENDED_MESSAGE = `Your free trial has ended. Your workspace and all your records are still here — creating new work is paused until you pick a plan. ${BILLING_NOT_LIVE_NOTICE} Plan choices open when billing turns on.`;

// ---------------------------------------------------------------------------
// Guided first-run checklist (CRM onboarding). Step keys mirror the CHECK
// constraint on crm_company_onboarding_steps in migration 0100.
// ---------------------------------------------------------------------------

export const ONBOARDING_STEP_KEYS = [
  "company_details",
  "logo_branding",
  "pricing",
  "first_measurement",
] as const;

export type OnboardingStepKey = (typeof ONBOARDING_STEP_KEYS)[number];

export interface OnboardingStepDef {
  key: OnboardingStepKey;
  title: string;
  description: string;
  /** CRM section the step's action opens, or null when the control lives elsewhere. */
  section: string | null;
  actionLabel: string;
}

export const ONBOARDING_STEPS: readonly OnboardingStepDef[] = [
  {
    key: "company_details",
    title: "Add your company details",
    description:
      "Your company name, phone and the areas you serve — they print on proposals, invoices and permit packets.",
    section: "team",
    actionLabel: "Open company details",
  },
  {
    key: "logo_branding",
    title: "Add your logo & branding",
    description:
      "Your logo and colors appear on the customer portal, proposals and PDFs. Use the logo control at the top of the sidebar, then mark this done.",
    section: null,
    actionLabel: "Mark done",
  },
  {
    key: "pricing",
    title: "Set your pricing",
    description:
      "Your installed rates and material prices power the instant estimator and your proposals.",
    section: "instant",
    actionLabel: "Open pricing & materials",
  },
  {
    key: "first_measurement",
    title: "Measure your first roof",
    description:
      "Type any address and get a full measurement report — drawing, sections and totals — before you ever visit the house.",
    section: "measurements",
    actionLabel: "Open roof measurements",
  },
];

export interface OnboardingChecklist {
  steps: (OnboardingStepDef & { done: boolean })[];
  /** Steps still to do, in order — the checklist card renders only these. */
  remainingSteps: (OnboardingStepDef & { done: boolean })[];
  completedCount: number;
  remainingCount: number;
  totalCount: number;
  allDone: boolean;
}

export function deriveOnboardingChecklist(
  completedKeys: readonly string[] | null | undefined,
): OnboardingChecklist {
  const done = new Set(
    (completedKeys ?? []).filter((key): key is OnboardingStepKey =>
      (ONBOARDING_STEP_KEYS as readonly string[]).includes(key),
    ),
  );
  const steps = ONBOARDING_STEPS.map((def) => ({ ...def, done: done.has(def.key) }));
  const remainingSteps = steps.filter((step) => !step.done);
  return {
    steps,
    remainingSteps,
    completedCount: steps.length - remainingSteps.length,
    remainingCount: remainingSteps.length,
    totalCount: steps.length,
    allDone: remainingSteps.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Signup form rules. These mirror create_crm_company_with_setup() in
// migration 0100 exactly, so the browser and the database reject the same
// input the same way.
// ---------------------------------------------------------------------------

export const companySetupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Company name must be at least 2 characters")
    .max(120, "Company name must be 120 characters or fewer"),
  phone: z.string().trim().max(40, "Company phone must be 40 characters or fewer"),
  serviceArea: z.string().trim().max(160, "Service area must be 160 characters or fewer"),
});

export type CompanySetupInput = z.infer<typeof companySetupSchema>;

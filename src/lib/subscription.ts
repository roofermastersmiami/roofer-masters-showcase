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
): SubscriptionSummary {
  if (!subscription) {
    return {
      headline: "No plan on file",
      detail: `${BILLING_NOT_LIVE_NOTICE} When billing opens you'll pick a plan here first — nothing ever starts on its own.`,
      charging: false,
    };
  }
  const planName = plan?.name ?? "Pro";
  const price = plan ? ` · ${formatPlanPrice(plan.monthlyPriceCents)}` : "";
  switch (subscription.status) {
    case "trialing": {
      const ends = formatDate(subscription.trialEndsAt);
      return {
        headline: `${planName} plan${price} — free trial`,
        detail: ends
          ? `Your trial runs until ${ends}. ${BILLING_NOT_LIVE_NOTICE} When the trial ends, nothing is charged — billing simply isn't on yet.`
          : `You're on a free trial. ${BILLING_NOT_LIVE_NOTICE}`,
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

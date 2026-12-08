import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BILLING_LIVE,
  BILLING_NOT_LIVE_NOTICE,
  companySetupSchema,
  deriveOnboardingChecklist,
  deriveTrialState,
  describeSubscription,
  formatMeasurementAllowance,
  formatPlanPrice,
  MEASUREMENT_OVERAGE_CENTS,
  ONBOARDING_STEPS,
  PLAN_CATALOG,
  planDefinition,
  STARTER_TRIAL_MEASUREMENT_LIMIT,
  trialMeasurementLimitForPlan,
  trialMeasurementLimitMessage,
  trialMeasurementMeter,
  TRIAL_ENDED_MESSAGE,
  TRIAL_MEASUREMENT_LIMIT,
  TRIAL_MEASUREMENT_LIMIT_MESSAGE,
  type CompanySubscription,
  type SubscriptionPlan,
} from "@/lib/subscription";

const proPlan: SubscriptionPlan = {
  id: "pro",
  name: "Pro",
  monthlyPriceCents: 14900,
  blurb: "",
};

function sub(overrides: Partial<CompanySubscription> = {}): CompanySubscription {
  return {
    companyId: "company-1",
    planId: "pro",
    status: "trialing",
    trialEndsAt: "2027-01-15T12:00:00.000Z",
    currentPeriodStart: null,
    currentPeriodEnd: null,
    createdAt: "2026-12-16T12:00:00.000Z",
    ...overrides,
  };
}

describe("subscription billing is plumbing only", () => {
  it("billing is not live and every summary says nobody is being charged", () => {
    expect(BILLING_LIVE).toBe(false);
    for (const status of ["trialing", "active", "past_due", "canceled"] as const) {
      const summary = describeSubscription(sub({ status }), proPlan);
      expect(summary.charging).toBe(false);
      expect(summary.detail).toContain("not being charged");
    }
    const none = describeSubscription(null, null);
    expect(none.charging).toBe(false);
    expect(none.detail).toContain(BILLING_NOT_LIVE_NOTICE);
  });

  it("describes the default signup state: Pro plan, free trial, trial end shown", () => {
    const summary = describeSubscription(sub(), proPlan);
    expect(summary.headline).toContain("Pro plan");
    expect(summary.headline).toContain("$149/mo");
    expect(summary.headline).toContain("free trial");
    expect(summary.detail).toContain("January 15, 2027");
    // The trial ending never starts a charge while billing is off.
    expect(summary.detail).toContain("nothing is charged");
  });

  it("formats plan prices from integer cents", () => {
    expect(formatPlanPrice(7900)).toBe("$79/mo");
    expect(formatPlanPrice(14900)).toBe("$149/mo");
    expect(formatPlanPrice(24950)).toBe("$249.50/mo");
    expect(formatPlanPrice(0)).toBe("Free");
  });
});

describe("plan catalog — the packaging both surfaces render", () => {
  const migration0100 = readFileSync(
    resolve(process.cwd(), "drizzle/migrations/0100_signup_onboarding_billing.sql"),
    "utf8",
  );

  it("carries the decided prices, pinned to the seeded catalog in migration 0100", () => {
    expect(PLAN_CATALOG.map((plan) => plan.id)).toEqual(["starter", "pro", "scale"]);
    for (const plan of PLAN_CATALOG) {
      expect(planDefinition(plan.id)).toBe(plan);
      // The code catalog and the database seed can never drift on price.
      expect(migration0100).toContain(`('${plan.id}', '${plan.name}', ${plan.monthlyPriceCents}`);
      expect(formatPlanPrice(plan.monthlyPriceCents)).toBe(`$${plan.monthlyPriceCents / 100}/mo`);
    }
    expect(planDefinition("bogus")).toBeNull();
    expect(planDefinition(null)).toBeNull();
  });

  it("gives every plan an audience, seat and workspace entitlement", () => {
    for (const plan of PLAN_CATALOG) {
      expect(plan.audience.length).toBeGreaterThan(10);
      expect(plan.seatsLabel.length).toBeGreaterThan(0);
      expect(plan.workspacesLabel.length).toBeGreaterThan(0);
      expect(plan.includes.length).toBeGreaterThanOrEqual(4);
    }
    expect(planDefinition("starter")?.seatsLabel).toContain("2");
    expect(planDefinition("pro")?.seatsLabel).toContain("10");
    expect(planDefinition("scale")?.seatsLabel).toMatch(/unlimited/i);
    expect(planDefinition("scale")?.workspacesLabel).toMatch(/multiple/i);
  });

  it("sets the measurement allowances and the one flat overage", () => {
    expect(MEASUREMENT_OVERAGE_CENTS).toBe(1500);
    expect(planDefinition("starter")?.includedMeasurementsPerMonth).toBe(3);
    expect(planDefinition("pro")?.includedMeasurementsPerMonth).toBe(8);
    expect(planDefinition("scale")?.includedMeasurementsPerMonth).toBeNull();
    expect(formatMeasurementAllowance(planDefinition("starter")!)).toBe(
      "3 measurements a month included — $15 per measurement after that",
    );
    expect(formatMeasurementAllowance(planDefinition("pro")!)).toContain("8 measurements");
    expect(formatMeasurementAllowance(planDefinition("scale")!)).toMatch(/unlimited/i);
  });

  it("gates permitting to Pro and up — Starter shows it as the upgrade reason", () => {
    const starter = planDefinition("starter")!;
    expect(starter.includes.some((item) => /permitting/i.test(item))).toBe(false);
    expect(starter.notIncluded.some((item) => /permitting/i.test(item))).toBe(true);
    expect(planDefinition("pro")!.includes.some((item) => /permitting/i.test(item))).toBe(true);
    // Scale inherits Pro's list through its "Everything in Pro" line.
    expect(planDefinition("scale")!.includes[0]).toContain("Everything in Pro");
    expect(planDefinition("pro")!.includes[0]).toContain("Everything in Starter");
    expect(planDefinition("pro")!.notIncluded.some((item) => /unlimited/i.test(item))).toBe(true);
    expect(planDefinition("scale")!.notIncluded).toEqual([]);
  });

  it("gates PDF studio, supplier price watch and neighbor marketing to Scale (Dec 8 2026)", () => {
    const scaleOnly = [/pdf studio/i, /supplier price watch/i, /neighbor marketing/i];
    for (const planId of ["starter", "pro"] as const) {
      const plan = planDefinition(planId)!;
      for (const feature of scaleOnly) {
        // Not in the included list at any lower tier…
        expect(plan.includes.some((item) => feature.test(item))).toBe(false);
        // …and named together as one Scale upgrade reason.
        expect(
          plan.notIncluded.some(
            (item) =>
              /pdf studio/i.test(item) &&
              /supplier price watch/i.test(item) &&
              /neighbor marketing/i.test(item) &&
              /\(Scale\)/.test(item),
          ),
        ).toBe(true);
      }
    }
    const scale = planDefinition("scale")!;
    for (const feature of scaleOnly) {
      expect(scale.includes.some((item) => feature.test(item))).toBe(true);
    }
  });

  it("keeps the copy inside the standing rules", () => {
    const allCopy = PLAN_CATALOG.flatMap((plan) => [
      plan.audience,
      plan.seatsLabel,
      plan.workspacesLabel,
      formatMeasurementAllowance(plan),
      ...plan.includes,
      ...plan.notIncluded,
    ])
      .join("\n")
      .toLowerCase();
    expect(allCopy).not.toContain("licensed");
    expect(allCopy).not.toContain("free inspection");
    expect(allCopy).not.toContain("free estimate");
    expect(allCopy).not.toContain("free quote");
    expect(allCopy).not.toContain("no per-report fees");
    // Platform billing surfaces never name the customer-payment provider
    // (the billing-no-charge guard's rule, kept here too).
    expect(allCopy).not.toContain("stripe");
  });
});

describe("trial state and the plan-aware trial measurement cap", () => {
  const now = new Date("2026-12-20T12:00:00.000Z");

  it("fixes the trial measurement limit at 3 (Fredy's number)", () => {
    expect(TRIAL_MEASUREMENT_LIMIT).toBe(3);
  });

  it("caps a Starter trial at a single measurement; every other plan keeps 3", () => {
    expect(STARTER_TRIAL_MEASUREMENT_LIMIT).toBe(1);
    expect(trialMeasurementLimitForPlan("starter")).toBe(1);
    expect(trialMeasurementLimitForPlan("pro")).toBe(3);
    expect(trialMeasurementLimitForPlan("scale")).toBe(3);
    expect(trialMeasurementLimitForPlan("bogus")).toBe(3);
    expect(trialMeasurementLimitForPlan(null)).toBe(3);
    expect(trialMeasurementLimitForPlan(undefined)).toBe(3);
  });

  it("derives no trial for missing or on-plan subscriptions", () => {
    expect(deriveTrialState(null, now).phase).toBe("none");
    expect(deriveTrialState(sub({ status: "active" }), now).phase).toBe("none");
    expect(deriveTrialState(sub({ status: "canceled" }), now).phase).toBe("none");
  });

  it("treats a trialing record with no end date as open-ended — never capped, never expired", () => {
    // The 0100 backfill state of pre-signup companies, Roofer Masters
    // itself included: this phase is what keeps the owner uncapped.
    const state = deriveTrialState(sub({ trialEndsAt: null }), now);
    expect(state.phase).toBe("open-ended");
    expect(state.daysLeft).toBeNull();
  });

  it("derives an active trial with ceiling-rounded days left", () => {
    const state = deriveTrialState(sub({ trialEndsAt: "2026-12-22T13:00:00.000Z" }), now);
    expect(state.phase).toBe("active");
    expect(state.daysLeft).toBe(3);
    expect(state.endsAt).toBe("2026-12-22T13:00:00.000Z");
  });

  it("derives an expired trial once the window passes with no plan chosen", () => {
    const state = deriveTrialState(sub({ trialEndsAt: "2026-12-19T12:00:00.000Z" }), now);
    expect(state.phase).toBe("expired");
    expect(state.daysLeft).toBe(0);
  });

  it("meters trial measurements: the 3rd still leaves the trial usable, the 4th is refused", () => {
    expect(trialMeasurementMeter(0)).toEqual({ used: 0, limit: 3, remaining: 3, exhausted: false });
    expect(trialMeasurementMeter(2)).toEqual({ used: 2, limit: 3, remaining: 1, exhausted: false });
    expect(trialMeasurementMeter(3)).toEqual({ used: 3, limit: 3, remaining: 0, exhausted: true });
    expect(trialMeasurementMeter(7).remaining).toBe(0);
    expect(trialMeasurementMeter(7).exhausted).toBe(true);
  });

  it("meters a Starter trial against its cap of 1", () => {
    expect(trialMeasurementMeter(0, "starter")).toEqual({
      used: 0,
      limit: 1,
      remaining: 1,
      exhausted: false,
    });
    expect(trialMeasurementMeter(1, "starter")).toEqual({
      used: 1,
      limit: 1,
      remaining: 0,
      exhausted: true,
    });
    expect(trialMeasurementMeter(1, "pro")).toEqual({
      used: 1,
      limit: 3,
      remaining: 2,
      exhausted: false,
    });
    expect(trialMeasurementMeter(1, null)).toEqual({
      used: 1,
      limit: 3,
      remaining: 2,
      exhausted: false,
    });
  });

  it("presents Fredy's two doors at the cap, with billing-off honesty", () => {
    expect(TRIAL_MEASUREMENT_LIMIT_MESSAGE).toContain("all 3 roof measurements");
    // Door one: subscribe — Pro's packaged allowance.
    expect(TRIAL_MEASUREMENT_LIMIT_MESSAGE).toContain("Pro includes 8 measurements every month");
    // Door two: pay per measurement at the packaged overage rate.
    expect(TRIAL_MEASUREMENT_LIMIT_MESSAGE).toContain("$15 each");
    // Neither door pretends a purchase can happen while billing is off.
    expect(TRIAL_MEASUREMENT_LIMIT_MESSAGE).toContain("not being charged");
    expect(TRIAL_MEASUREMENT_LIMIT_MESSAGE).toContain("open when billing turns on");
  });

  it("words the Starter-trial cap message for a single measurement", () => {
    const message = trialMeasurementLimitMessage("starter");
    expect(message).toContain("all 1 roof measurement in your free trial");
    expect(message).not.toContain("1 roof measurements");
    expect(message).toContain("Pro includes 8 measurements every month");
    // The default message is the Pro-trial message, byte for byte.
    expect(trialMeasurementLimitMessage("pro")).toBe(TRIAL_MEASUREMENT_LIMIT_MESSAGE);
    expect(trialMeasurementLimitMessage()).toBe(TRIAL_MEASUREMENT_LIMIT_MESSAGE);
  });

  it("promises an ended trial keeps every record and pauses only new work", () => {
    expect(TRIAL_ENDED_MESSAGE).toContain("still here");
    expect(TRIAL_ENDED_MESSAGE).toContain("creating new work is paused");
    expect(TRIAL_ENDED_MESSAGE).toContain("not being charged");
  });

  it("describes an expired trial as ended — not as still running", () => {
    const summary = describeSubscription(
      sub({ trialEndsAt: "2026-12-19T12:00:00.000Z" }),
      proPlan,
      now,
    );
    expect(summary.headline).toContain("free trial ended");
    expect(summary.detail).toContain("December 19, 2026");
    expect(summary.detail).toContain("creating new work is paused");
    expect(summary.charging).toBe(false);
  });

  it("describes a running trial with its measurement allowance", () => {
    const summary = describeSubscription(sub(), proPlan, now);
    expect(summary.headline).toContain("free trial");
    expect(summary.detail).toContain("includes 3 roof measurements in total");
  });

  it("describes a running Starter trial with its single-measurement allowance", () => {
    const starterPlan: SubscriptionPlan = {
      id: "starter",
      name: "Starter",
      monthlyPriceCents: 7900,
      blurb: "",
    };
    const summary = describeSubscription(sub({ planId: "starter" }), starterPlan, now);
    expect(summary.headline).toContain("Starter plan");
    expect(summary.headline).toContain("free trial");
    expect(summary.detail).toContain("includes 1 roof measurement in total");
    expect(summary.detail).not.toContain("1 roof measurements");
  });

  it("shows the platform owner as Scale owner-comp — never as a free trial", () => {
    const scalePlan: SubscriptionPlan = {
      id: "scale",
      name: "Scale",
      monthlyPriceCents: 24900,
      blurb: "",
    };
    // The owner's record is the open-ended 0100 backfill (trialing, no
    // end date) with plan_id flipped to Scale by migration 0119.
    const ownerSub = sub({ planId: "scale", trialEndsAt: null });
    const summary = describeSubscription(ownerSub, scalePlan, now, { platformOwner: true });
    expect(summary.headline).toBe("Scale plan · $249/mo — Owner plan");
    expect(summary.detail).toContain("owner comp");
    expect(summary.detail).toContain("no trial running");
    expect(summary.detail).toContain("not being charged");
    expect(summary.charging).toBe(false);
    // Without the platform-owner flag, the same open-ended record keeps
    // the long-standing summary — other companies are byte-identical.
    const plain = describeSubscription(ownerSub, scalePlan, now);
    expect(plain.headline).toBe("Scale plan · $249/mo — free trial");
    expect(plain.detail).toContain("includes 3 roof measurements in total");
    // And the flag changes nothing for a company inside a dated trial.
    const dated = describeSubscription(sub(), proPlan, now, { platformOwner: true });
    expect(dated.headline).toContain("free trial");
    expect(dated.headline).not.toContain("Owner plan");
  });
});

describe("onboarding checklist derivation", () => {
  it("starts empty: four steps, none done", () => {
    const checklist = deriveOnboardingChecklist([]);
    expect(checklist.totalCount).toBe(4);
    expect(checklist.completedCount).toBe(0);
    expect(checklist.allDone).toBe(false);
    expect(checklist.steps.map((s) => s.key)).toEqual([
      "company_details",
      "logo_branding",
      "pricing",
      "first_measurement",
    ]);
  });

  it("counts stored completions and ignores unknown keys", () => {
    const checklist = deriveOnboardingChecklist(["company_details", "pricing", "bogus_step"]);
    expect(checklist.completedCount).toBe(2);
    expect(checklist.allDone).toBe(false);
    expect(checklist.steps.find((s) => s.key === "company_details")?.done).toBe(true);
    expect(checklist.steps.find((s) => s.key === "logo_branding")?.done).toBe(false);
  });

  it("remaining steps list only the unfinished steps, in order", () => {
    const checklist = deriveOnboardingChecklist(["company_details", "pricing"]);
    expect(checklist.remainingCount).toBe(2);
    expect(checklist.remainingSteps.map((s) => s.key)).toEqual([
      "logo_branding",
      "first_measurement",
    ]);
    expect(checklist.remainingSteps.every((s) => !s.done)).toBe(true);
  });

  it("every step is remaining when nothing is stored", () => {
    const checklist = deriveOnboardingChecklist([]);
    expect(checklist.remainingCount).toBe(4);
    expect(checklist.remainingSteps.map((s) => s.key)).toEqual(checklist.steps.map((s) => s.key));
  });

  it("no steps remain when every step is stored", () => {
    const checklist = deriveOnboardingChecklist(ONBOARDING_STEPS.map((s) => s.key));
    expect(checklist.remainingCount).toBe(0);
    expect(checklist.remainingSteps).toEqual([]);
  });

  it("is all done only when every step key is stored", () => {
    const checklist = deriveOnboardingChecklist(ONBOARDING_STEPS.map((s) => s.key));
    expect(checklist.allDone).toBe(true);
    expect(checklist.completedCount).toBe(4);
  });

  it("every step points at a real CRM section or explains itself", () => {
    for (const step of ONBOARDING_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.description.length).toBeGreaterThan(0);
      if (step.section) expect(["team", "instant", "measurements"]).toContain(step.section);
    }
  });
});

describe("company setup form rules mirror the signup RPC", () => {
  it("accepts a full setup and trims whitespace", () => {
    const parsed = companySetupSchema.safeParse({
      name: "  Sunshine Roofing LLC ",
      phone: " 305-555-0100 ",
      serviceArea: " Miami-Dade and Broward ",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.name).toBe("Sunshine Roofing LLC");
      expect(parsed.data.phone).toBe("305-555-0100");
      expect(parsed.data.serviceArea).toBe("Miami-Dade and Broward");
    }
  });

  it("phone and service area are optional, name is not", () => {
    expect(
      companySetupSchema.safeParse({ name: "AB Roofing", phone: "", serviceArea: "" }).success,
    ).toBe(true);
    expect(companySetupSchema.safeParse({ name: "A", phone: "", serviceArea: "" }).success).toBe(
      false,
    );
    expect(
      companySetupSchema.safeParse({ name: "x".repeat(121), phone: "", serviceArea: "" }).success,
    ).toBe(false);
    expect(
      companySetupSchema.safeParse({ name: "AB Roofing", phone: "1".repeat(41), serviceArea: "" })
        .success,
    ).toBe(false);
    expect(
      companySetupSchema.safeParse({
        name: "AB Roofing",
        phone: "",
        serviceArea: "x".repeat(161),
      }).success,
    ).toBe(false);
  });
});

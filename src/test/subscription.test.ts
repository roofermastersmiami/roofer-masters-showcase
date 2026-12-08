import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BILLING_LIVE,
  BILLING_NOT_LIVE_NOTICE,
  companySetupSchema,
  deriveOnboardingChecklist,
  describeSubscription,
  formatMeasurementAllowance,
  formatPlanPrice,
  MEASUREMENT_OVERAGE_CENTS,
  ONBOARDING_STEPS,
  PLAN_CATALOG,
  planDefinition,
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
    expect(planDefinition("starter")?.seatsLabel).toContain("3");
    expect(planDefinition("pro")?.seatsLabel).toContain("10");
    expect(planDefinition("scale")?.seatsLabel).toMatch(/unlimited/i);
    expect(planDefinition("scale")?.workspacesLabel).toMatch(/multiple/i);
  });

  it("sets the measurement allowances and the one flat overage", () => {
    expect(MEASUREMENT_OVERAGE_CENTS).toBe(1500);
    expect(planDefinition("starter")?.includedMeasurementsPerMonth).toBe(5);
    expect(planDefinition("pro")?.includedMeasurementsPerMonth).toBe(15);
    expect(planDefinition("scale")?.includedMeasurementsPerMonth).toBeNull();
    expect(formatMeasurementAllowance(planDefinition("starter")!)).toBe(
      "5 measurements a month included — $15 per measurement after that",
    );
    expect(formatMeasurementAllowance(planDefinition("pro")!)).toContain("15 measurements");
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

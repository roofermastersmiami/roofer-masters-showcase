import { describe, expect, it } from "vitest";
import {
  addOneMonthClamped,
  decidePlanSwitchAction,
  type PlanSwitchFacts,
} from "@/lib/payments/plan-switch";

function facts(overrides: Partial<PlanSwitchFacts> = {}): PlanSwitchFacts {
  return {
    currentPlanId: "pro",
    pendingPlanId: "scale",
    mandateStatus: "active",
    hasSubscription: false,
    existingSubscriptionPlanId: null,
    ...overrides,
  };
}

describe("decidePlanSwitchAction", () => {
  it("does nothing when no plan is pending", () => {
    expect(decidePlanSwitchAction(facts({ pendingPlanId: null }))).toBe("none");
    expect(
      decidePlanSwitchAction(
        facts({ pendingPlanId: null, mandateStatus: "cancelled", hasSubscription: true }),
      ),
    ).toBe("none");
  });

  it("waits while the mandate is not active yet", () => {
    for (const mandateStatus of [null, "pending_submission", "submitted", "pending_customer_approval"]) {
      expect(decidePlanSwitchAction(facts({ mandateStatus }))).toBe("wait");
    }
  });

  it("is blocked on a dead mandate, whatever else is true", () => {
    for (const mandateStatus of ["cancelled", "failed", "expired"]) {
      expect(decidePlanSwitchAction(facts({ mandateStatus }))).toBe("blocked");
      expect(
        decidePlanSwitchAction(
          facts({ mandateStatus, hasSubscription: true, existingSubscriptionPlanId: "pro" }),
        ),
      ).toBe("blocked");
    }
  });

  it("creates when the mandate is active and no subscription exists", () => {
    expect(decidePlanSwitchAction(facts())).toBe("create");
    // Converting a trial onto the very plan being trialed is a create
    // too: pending === current, but nothing bills yet.
    expect(decidePlanSwitchAction(facts({ pendingPlanId: "pro" }))).toBe("create");
  });

  it("only records the flip when the subscription already bills the pending plan", () => {
    expect(
      decidePlanSwitchAction(
        facts({ hasSubscription: true, existingSubscriptionPlanId: "scale" }),
      ),
    ).toBe("flip");
  });

  it("replaces a subscription that bills a different plan", () => {
    expect(
      decidePlanSwitchAction(
        facts({ hasSubscription: true, existingSubscriptionPlanId: "pro" }),
      ),
    ).toBe("replace");
    // An amount no catalog plan matches is replaced too — never trusted.
    expect(
      decidePlanSwitchAction(facts({ hasSubscription: true, existingSubscriptionPlanId: null })),
    ).toBe("replace");
  });
});

describe("addOneMonthClamped", () => {
  it("adds a plain month, preserving the time of day", () => {
    expect(addOneMonthClamped(new Date("2026-12-14T10:30:00.000Z")).toISOString()).toBe(
      "2027-01-14T10:30:00.000Z",
    );
  });

  it("clamps Jan 31 to the last day of February", () => {
    expect(addOneMonthClamped(new Date("2027-01-31T00:00:00.000Z")).toISOString()).toBe(
      "2027-02-28T00:00:00.000Z",
    );
    // Leap year: Feb 29 exists.
    expect(addOneMonthClamped(new Date("2028-01-31T00:00:00.000Z")).toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
  });

  it("clamps Mar 31 to Apr 30 and rolls the year over in December", () => {
    expect(addOneMonthClamped(new Date("2026-03-31T00:00:00.000Z")).toISOString()).toBe(
      "2026-04-30T00:00:00.000Z",
    );
    expect(addOneMonthClamped(new Date("2026-12-31T00:00:00.000Z")).toISOString()).toBe(
      "2027-01-31T00:00:00.000Z",
    );
  });

  it("keeps mid-month and short-month dates exact", () => {
    expect(addOneMonthClamped(new Date("2027-02-28T00:00:00.000Z")).toISOString()).toBe(
      "2027-03-28T00:00:00.000Z",
    );
    expect(addOneMonthClamped(new Date("2027-04-30T00:00:00.000Z")).toISOString()).toBe(
      "2027-05-30T00:00:00.000Z",
    );
  });
});

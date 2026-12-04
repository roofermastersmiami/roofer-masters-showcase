import { describe, expect, it } from "vitest";
import { dashboardLayoutKey, moveItem, moveVisibleBy, restoreOrder } from "@/lib/dashboard-layout";

const PANELS = ["revenue", "sales", "tasks", "inspections", "activity"] as const;

describe("movable workspace order", () => {
  it("drops a dragged panel where it is released", () => {
    expect(moveItem(PANELS, "activity", "sales")).toEqual([
      "revenue",
      "activity",
      "sales",
      "tasks",
      "inspections",
    ]);
  });

  it("ignores a drop onto itself or an unknown target", () => {
    expect(moveItem(PANELS, "tasks", "tasks")).toEqual([...PANELS]);
    expect(moveItem<string>(PANELS, "tasks", "nope")).toEqual([...PANELS]);
  });

  it("moves up/down past hidden panels using the current order, not the default", () => {
    const reordered = ["activity", "revenue", "sales", "tasks", "inspections"];
    expect(moveVisibleBy(reordered, ["revenue"], "sales", -1)).toEqual([
      "sales",
      "activity",
      "revenue",
      "tasks",
      "inspections",
    ]);
  });

  it("does nothing at either end and never drops hidden panels", () => {
    expect(moveVisibleBy(PANELS, [], "revenue", -1)).toEqual([...PANELS]);
    expect(moveVisibleBy(PANELS, [], "activity", 1)).toEqual([...PANELS]);
    expect(moveVisibleBy(PANELS, ["sales"], "revenue", 1)).toHaveLength(5);
  });

  it("restores a saved order, discarding unknown or repeated ids and adding new panels", () => {
    expect(restoreOrder(["tasks", "bogus", "tasks", "revenue"], PANELS)).toEqual([
      "tasks",
      "revenue",
      "sales",
      "inspections",
      "activity",
    ]);
    expect(restoreOrder("corrupt", PANELS)).toEqual([...PANELS]);
  });

  it("keeps each account's layout under its own key", () => {
    expect(dashboardLayoutKey("user-a")).not.toBe(dashboardLayoutKey("user-b"));
    expect(dashboardLayoutKey(null)).toBe("crm-dashboard-layout");
  });
});

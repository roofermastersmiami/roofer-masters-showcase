import { describe, expect, it } from "vitest";
import {
  CHANGE_ORDER_APPROVED_ACTIVITY_KIND,
  canRecordChangeOrderApproval,
  changeOrderApprovalActivityBody,
} from "@/lib/change-orders";
import { changeOrderApprovalSchema } from "@/lib/instant-estimate-schema";

describe("change order approval recording", () => {
  it("only draft or pending orders can be approved", () => {
    expect(canRecordChangeOrderApproval("draft")).toBe(true);
    expect(canRecordChangeOrderApproval("pending")).toBe(true);
    expect(canRecordChangeOrderApproval("approved")).toBe(false);
    expect(canRecordChangeOrderApproval("rejected")).toBe(false);
    expect(canRecordChangeOrderApproval("")).toBe(false);
  });

  it("writes the audit entry under its own activity kind", () => {
    expect(CHANGE_ORDER_APPROVED_ACTIVITY_KIND).toBe("change_order_approved");
    expect(changeOrderApprovalActivityBody("Extra decking", 125000)).toBe(
      "Change order approved: Extra decking ($1,250.00)",
    );
    expect(changeOrderApprovalActivityBody("Credit for removed work", -50000)).toContain(
      "(-$500.00)",
    );
  });

  it("approval endpoint takes only the order id — who and when are server-stamped", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(changeOrderApprovalSchema.safeParse({ id }).success).toBe(true);
    expect(changeOrderApprovalSchema.safeParse({ id: "not-a-uuid" }).success).toBe(false);
    // A caller cannot smuggle in its own approver or timestamp.
    const parsed = changeOrderApprovalSchema.parse({
      id,
      approved_by: "customer@example.com",
      approved_at: "2026-01-01T00:00:00.000Z",
      status: "approved",
    } as Record<string, unknown>);
    expect(parsed).toEqual({ id });
  });
});

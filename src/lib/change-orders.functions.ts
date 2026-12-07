// tenant-audit: reviewed — change-order create and approval-recording.
// Both functions run on the caller's RLS-scoped client (no service
// role). Tenant ownership is never taken from client input: creation
// resolves company_id from the referenced job, approval resolves it
// from the stored order, and each verifies the caller's membership in
// that company with a money role (owner/admin/accounting) before any
// write. The approval update is additionally scoped by company_id and
// a draft/pending status guard, and the crm_activity entry inherits
// the order's company_id and the job's own lead_id.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { changeOrderApprovalSchema, changeOrderSchema } from "./instant-estimate-schema";
import {
  CHANGE_ORDER_APPROVED_ACTIVITY_KIND,
  canRecordChangeOrderApproval,
  changeOrderApprovalActivityBody,
} from "./change-orders";

export const createChangeOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => changeOrderSchema.parse(raw))
  .handler(async ({ data, context }) => {
    // Resolve tenant ownership from the referenced job, never from client input.
    const { data: job, error: jobError } = await context.supabase
      .from("roof_jobs")
      .select("company_id")
      .eq("id", data.job_id)
      .maybeSingle();
    if (jobError) throw new Error("Could not verify the job's company");
    if (!job?.company_id) throw new Error("Choose a job owned by your company");

    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", job.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "accounting"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's change orders");

    const { error } = await context.supabase.from("job_change_orders").insert({
      ...data,
      company_id: job.company_id,
      approved_by: null,
      approved_at: null,
    });
    if (error) throw new Error("Could not save change order");
    return { ok: true };
  });

/**
 * Record that the customer approved a change order. Approval is an
 * explicit, manually recorded act (project rule): this stamps the
 * order approved with who recorded it and when, and writes the
 * crm_activity audit entry. It never touches invoices — the job
 * screen's "Approved changes" total is the only figure that moves.
 */
export const recordChangeOrderApproval = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => changeOrderApprovalSchema.parse(raw))
  .handler(async ({ data, context }) => {
    const { data: order, error: orderError } = await context.supabase
      .from("job_change_orders")
      .select("id, job_id, company_id, status, title, amount_cents")
      .eq("id", data.id)
      .maybeSingle();
    if (orderError) throw new Error("Could not load the change order");
    if (!order) throw new Error("Change order not found");
    if (order.status === "approved") {
      throw new Error("Approval was already recorded for this change order");
    }
    if (!canRecordChangeOrderApproval(order.status)) {
      throw new Error("Only a draft or pending change order can be approved");
    }

    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", order.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "accounting"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's change orders");

    const claims = context.claims as { email?: unknown };
    const approvedBy =
      typeof claims.email === "string" && claims.email.trim()
        ? claims.email.trim()
        : context.userId;

    // The status guard rides along in the update so two people
    // recording at once can't double-stamp: the loser updates nothing.
    const { data: updated, error: updateError } = await context.supabase
      .from("job_change_orders")
      .update({
        status: "approved",
        approved_by: approvedBy,
        approved_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .eq("company_id", order.company_id)
      .in("status", ["draft", "pending"])
      .select("id");
    if (updateError) throw new Error("Could not record the approval");
    if (!updated?.length) {
      throw new Error("Approval was already recorded for this change order");
    }

    // The stamp on the order is the record; the activity feed is the
    // human audit trail on top of it, so a feed hiccup never
    // un-approves the order (same pattern as review requests).
    try {
      const { data: job } = await context.supabase
        .from("roof_jobs")
        .select("lead_id")
        .eq("id", order.job_id)
        .maybeSingle();
      await context.supabase.from("crm_activity").insert({
        lead_id: job?.lead_id ?? null,
        company_id: order.company_id,
        kind: CHANGE_ORDER_APPROVED_ACTIVITY_KIND,
        body: changeOrderApprovalActivityBody(order.title, order.amount_cents),
      });
    } catch {
      // Best-effort only — see above.
    }
    return { ok: true };
  });

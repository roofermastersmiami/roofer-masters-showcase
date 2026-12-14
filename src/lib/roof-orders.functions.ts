// tenant-audit: reviewed — report mutations are authorized through the authenticated Supabase client and company membership; the service-role operations are (a) inside deleteRoofOrder, the delete of the exact report row proven visible by the preceding RLS-scoped read (the live database carries no DELETE RLS policy on roof_report_orders — verified 2026-11-27, only the legacy SELECT policies exist — so an authenticated delete can never match a row) plus the post-authorization cleanups, which touch solely the drawing revisions, drawing_id references, and storage files collected through the tenant-scoped reads of the report being deleted; (b) inside attachRoofOrderPdf, the version-guarded update of the exact report row proven visible by the preceding RLS-scoped proof read in roof-order-write.server.ts (the live database likewise carries no UPDATE policy on roof_report_orders, so an authenticated attach update silently matched zero rows and every automatic finish failed as a false stale-version error); (c) inside updateRoofOrder, the version-guarded update of the exact report row its preceding RLS-scoped read just loaded, for the same missing-UPDATE-policy reason; and (d) inside recordReportRefresh, the version-guarded update of ONLY the refresh bookkeeping columns (migration 0072) on the exact report row its preceding RLS-scoped read just loaded, for the same missing-UPDATE-policy reason — it cannot touch status, files, drawings or any customer data; and (e) inside claimReportRefresh, the conditional update of ONLY the refresh_claimed_at column (migration 0087) on the exact report row its preceding RLS-scoped read just loaded, which lands only when no fresh claim exists — it cannot touch status, files, drawings or any customer data either; and (f) inside claimReportFinish, the conditional update of ONLY the finish_claimed_at column (migration 0091) on the exact report row its preceding RLS-scoped read just loaded, which lands only when no fresh claim exists — it cannot touch status, files, drawings or any customer data either; and (g) inside retryRoofOrder, the version-guarded reset of ONLY the finish/refresh failure bookkeeping (finish_state, finish_claimed_at, refresh_state, refresh_note, refresh_attempted_at) on the exact report row its preceding RLS-scoped read just loaded — it cannot touch status, files, drawings or any customer data either. The trial-gate pre-check inside createRoofOrder reads only through the caller's authenticated client (the caller's membership, the company's own subscription row, a count of its own report orders) and writes nothing; trial enforcement itself lives in the migration 0115 database triggers.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { FINISH_CLAIM_TTL_MS } from "./finish-core";
import {
  ownRoofReportSchema,
  updateRoofOrderSchema,
  assertReportStatus,
  reviewedReport,
  roofOrderTransferRoles,
} from "./roof-order-schema";
import { materialOrder } from "./material-order";
import { REFRESH_RETRY_INTERVAL_MS } from "./report-refresh";
import {
  deriveTrialState,
  TRIAL_ENDED_MESSAGE,
  trialMeasurementLimitForPlan,
  trialMeasurementLimitMessage,
  type CompanySubscription,
} from "./subscription";

export const createRoofOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => ownRoofReportSchema.parse(input))
  .handler(async ({ data, context }) => {
    // Trial gate pre-check (migration 0115 enforces the same rules in
    // the database, on every creation path; this read through the
    // caller's own authenticated client exists so the refusal reaches
    // the user as the honest trial message, not a raw database error).
    // Companies on a plan, without a subscription row, or in the
    // open-ended backfill state (trial_ends_at NULL — Roofer Masters
    // itself) skip both checks entirely.
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    // crm_company_subscriptions is not in the generated types yet
    // (migration 0100) — same scoped untyped handle Billing uses.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: subRow } = await (context.supabase as any)
      .from("crm_company_subscriptions")
      .select(
        "company_id, plan_id, status, trial_ends_at, current_period_start, current_period_end, created_at",
      )
      .eq("company_id", membership.company_id)
      .maybeSingle();
    if (subRow) {
      const subscription: CompanySubscription = {
        companyId: subRow.company_id,
        planId: subRow.plan_id,
        status: subRow.status,
        trialEndsAt: subRow.trial_ends_at,
        currentPeriodStart: subRow.current_period_start,
        currentPeriodEnd: subRow.current_period_end,
        createdAt: subRow.created_at,
      };
      const trialState = deriveTrialState(subscription);
      if (trialState.phase === "expired") throw new Error(TRIAL_ENDED_MESSAGE);
      if (trialState.phase === "active" && subRow.created_at) {
        const { count, error: countError } = await context.supabase
          .from("roof_report_orders")
          .select("id", { count: "exact", head: true })
          .eq("company_id", membership.company_id)
          .gte("created_at", subRow.created_at);
        if (countError) throw new Error("Could not check your trial measurement balance");
        if ((count ?? 0) >= trialMeasurementLimitForPlan(subscription.planId)) {
          throw new Error(trialMeasurementLimitMessage(subscription.planId));
        }
      }
    }
    // The four-argument overload on purpose: it never writes client
    // contact fields. The six-argument overload syncs its title/phone/
    // email onto the linked customer and lead records, which made the
    // order form's typed values overwrite the customer record (and
    // would stamp the address in as the customer's name now that the
    // form no longer collects a client name). This overload creates a
    // placeholder lead only when the address has no property yet and
    // otherwise leaves the customer record untouched; the order's
    // customer_phone/customer_email columns take their '' defaults.
    const { data: id, error } = await context.supabase.rpc("create_roof_report_request", {
      p_address: data.address,
      p_title: data.title,
      p_provider: data.provider,
      p_notes: data.notes,
    });
    if (error) {
      // The migration 0115 trial triggers refuse the insert inside the
      // RPC; translate their stable message prefixes into the same
      // honest copy the pre-check uses.
      if (error.message.includes("trial_measurement_limit")) {
        throw new Error(trialMeasurementLimitMessage(subRow?.plan_id));
      }
      if (error.message.includes("trial_expired")) {
        throw new Error(TRIAL_ENDED_MESSAGE);
      }
      // Preserve actionable Postgres/PostgREST diagnostics for the CRM toast.
      // Supabase error messages do not include the submitted customer address.
      if (error.message.includes("Access denied")) {
        throw new Error(
          "Your account does not have permission to create roof report requests. Ask the CRM owner to check your team role.",
        );
      }
      if (error.message.includes("Invalid report request")) {
        throw new Error(
          "The report details were rejected. Check the address, report title, provider, and notes.",
        );
      }
      throw new Error(
        `Could not save the customer report request: ${error.message} (${error.code ?? "database error"})`,
      );
    }
    if (!id)
      throw new Error(
        "Could not save the customer report request: the database did not return a report ID.",
      );
    return { id };
  });

export const updateRoofOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateRoofOrderSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    if (!["owner", "admin", "office", "sales", "production_manager"].includes(membership.role))
      throw new Error("You do not have access to this action");

    const { data: current, error: currentError } = await context.supabase
      .from("roof_report_orders")
      .select("*")
      .eq("id", data.id)
      .maybeSingle();
    if (currentError) throw new Error("Could not load report request");
    if (!current) throw new Error("Report request not found");
    assertReportStatus({ ...current, ...data });

    // Service-role write on purpose: authorization is already proven
    // by the membership/role gate and the RLS-scoped read of this
    // exact report above — the live database has no UPDATE RLS
    // policy on roof_report_orders (only the legacy SELECT
    // policies), so an authenticated update silently matches zero
    // rows and every save failed as a false "report changed" error.
    // The update re-checks the caller's version in its WHERE clause.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: saved, error } = await supabaseAdmin
      .from("roof_report_orders")
      .update({
        status: data.status,
        provider_reference: data.provider_reference,
        notes: data.notes,
        measurements: data.measurements,
        reviewed_at: data.status === "reviewed" ? new Date().toISOString() : null,
      })
      .eq("id", data.id)
      .eq("updated_at", data.updated_at)
      .select("id")
      .maybeSingle();
    if (error || !saved) throw new Error("This report changed. Reload it before saving again");
    return saved;
  });

export const attachRoofOrderPdf = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ id: z.string().uuid(), path: z.string().max(300), updated_at: z.string() })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { attachRoofOrderPdfGuarded } = await import("./roof-order-write.server");
    const auth = context.supabase;
    return attachRoofOrderPdfGuarded(
      {
        getMembership: async (userId) => {
          const { data: membership, error } = await auth
            .from("crm_company_memberships")
            .select("company_id,role")
            .eq("user_id", userId)
            .maybeSingle();
          if (error) throw new Error("A single company membership is required");
          return membership;
        },
        reportPdfExists: async (reportId, fileName) => {
          const { data: files, error } = await auth.storage
            .from("roofing-proposals")
            .list(`roof-report/${reportId}`, { search: fileName });
          return !error && !!files?.some((f) => f.name === fileName);
        },
        getReport: async (reportId) => {
          const { data: report, error } = await auth
            .from("roof_report_orders")
            .select("updated_at,status,file_path")
            .eq("id", reportId)
            .maybeSingle();
          if (error) throw new Error("Could not load report request");
          return report;
        },
        writeAttachedPdf: async ({ id, path, expectedUpdatedAt }) => {
          // Service-role on purpose: authorization is already proven
          // by the membership/role gate and the RLS-scoped proof read
          // above — another company's report is invisible there and
          // never reaches this point. The live database has no UPDATE
          // RLS policy on roof_report_orders, so an authenticated
          // update silently matches zero rows (see
          // roof-order-write.server.ts). The update targets the exact
          // proven report id and re-checks the proven version.
          const { data: saved, error } = await supabaseAdmin
            .from("roof_report_orders")
            .update({ file_path: path, status: "received", reviewed_at: null })
            .eq("id", id)
            .eq("updated_at", expectedUpdatedAt)
            .neq("status", "cancelled")
            .select("id")
            .maybeSingle();
          if (error) throw new Error("Could not attach the report PDF");
          return !!saved;
        },
      },
      { userId: context.userId, id: data.id, path: data.path, updated_at: data.updated_at },
    );
  });

export const transferRoofOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        target: z.enum(["estimate", "materials"]),
        job_id: z.string().uuid().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    // Material handoff updates roof_jobs, whose RLS policy is production-manager-only.
    // Estimate handoff is a sales workflow and remains available to office and sales.
    const allowedRoles = roofOrderTransferRoles(data.target);
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    if (
      !(allowedRoles as readonly string[]).includes(membership.role) &&
      membership.role !== "owner" &&
      membership.role !== "admin"
    )
      throw new Error("You do not have access to transfer this report to that destination");

    const { data: order, error: orderError } = await context.supabase
      .from("roof_report_orders")
      .select("*")
      .eq("id", data.id)
      .maybeSingle();
    if (orderError) throw new Error("Could not load report request");
    if (!order) throw new Error("Report request not found");
    if (order.company_id !== membership.company_id)
      throw new Error("Report request belongs to another company");
    const report = reviewedReport(order);

    const { data: customer, error: customerError } = await context.supabase
      .from("crm_customers")
      .select("source_lead_id")
      .eq("id", order.customer_id)
      .maybeSingle();
    if (customerError) throw new Error("Could not verify report customer");
    if (!customer?.source_lead_id) throw new Error("Link the report to a customer first");

    if (data.target === "materials") {
      if (!data.job_id) throw new Error("Choose a customer project");
      const { data: job, error: jobError } = await context.supabase
        .from("roof_jobs")
        .select("id,lead_id,property_id,company_id")
        .eq("id", data.job_id)
        .eq("company_id", membership.company_id)
        .maybeSingle();
      if (jobError) throw new Error("Could not verify customer project");
      if (
        !job ||
        job.lead_id !== customer.source_lead_id ||
        (job.property_id && job.property_id !== order.property_id)
      )
        throw new Error("Report and project must have the same customer and property");

      const { data: updatedJob, error } = await context.supabase
        .from("roof_jobs")
        .update({
          property_id: order.property_id,
          material_order: {
            report,
            lines: materialOrder(report),
            report_order_id: order.id,
            updated_at: new Date().toISOString(),
          },
        })
        .eq("id", job.id)
        .eq("company_id", membership.company_id)
        .select("id")
        .maybeSingle();
      if (error || !updatedJob) throw new Error("Could not transfer the material measurements");
      return { id: job.id };
    }

    const { data: existing, error: existingError } = await context.supabase
      .from("roof_estimates")
      .select("id")
      .eq("report_order_id", order.id)
      .eq("company_id", membership.company_id)
      .limit(1)
      .maybeSingle();
    if (existingError) throw new Error("Could not check for an existing estimate");
    if (existing) return existing;

    const { data: estimate, error } = await context.supabase
      .from("roof_estimates")
      .insert({
        title: `${order.title} — estimate`,
        category: report.roof_type,
        lead_id: customer.source_lead_id,
        property_id: order.property_id,
        report_order_id: order.id,
        company_id: membership.company_id,
        inputs: {
          sqft: report.area_sqft,
          waste: report.waste_pct,
          material: 0,
          labor: 0,
          permits: 0,
          other: 0,
          margin: 0,
        },
        total_cents: 0,
      })
      .select("id")
      .single();
    if (error || !estimate) throw new Error("Could not create the measurement-linked estimate");
    return estimate;
  });

/**
 * Permanently remove one company-owned roof report together with its
 * drawing revisions and stored files. The customer and property records
 * are preserved. All authorization and record reads run through the
 * authenticated client (RLS); the service-role client deletes the exact
 * report row those reads proved visible (no DELETE RLS policy exists on
 * roof_report_orders in the live database, so the row delete cannot run
 * under RLS) and cleans up the exact records and files collected from
 * those tenant-scoped reads.
 */
export const deleteRoofOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { deleteRoofReportCascade } = await import("./roof-report-delete.server");
    const auth = context.supabase;
    return deleteRoofReportCascade(
      {
        getMembership: async (userId) => {
          const { data: membership, error } = await auth
            .from("crm_company_memberships")
            .select("company_id,role")
            .eq("user_id", userId)
            .maybeSingle();
          if (error) throw new Error("A single company membership is required");
          return membership;
        },
        getReport: async (reportId) => {
          const { data: current, error } = await auth
            .from("roof_report_orders")
            .select("id,file_path,address,title")
            .eq("id", reportId)
            .maybeSingle();
          if (error) throw new Error("Could not load roof report");
          return current;
        },
        listReportDrawings: async (reportId) => {
          const { data: rows, error } = await auth
            .from("roof_drawings")
            .select("id,parent_id,media")
            .eq("report_order_id", reportId);
          if (error) throw new Error("Could not load the report's saved drawings");
          return rows ?? [];
        },
        deleteReportRow: async (reportId) => {
          // Service-role on purpose: authorization is already proven by the
          // membership/role gate and the RLS-scoped getReport read above —
          // another company's report is invisible there and never reaches
          // this point. The live database has no DELETE RLS policy on
          // roof_report_orders, so an authenticated delete silently matches
          // zero rows; the service-role delete targets the exact proven id.
          const { data: deleted, error } = await supabaseAdmin
            .from("roof_report_orders")
            .delete()
            .eq("id", reportId)
            .select("id")
            .maybeSingle();
          if (error)
            throw new Error("Could not delete the roof report. The report PDF was left untouched.");
          return !!deleted;
        },
        listReportPdfPaths: async (reportId) => {
          const { data: files, error } = await supabaseAdmin.storage
            .from("roofing-proposals")
            .list(`roof-report/${reportId}`);
          if (error || !files) return null;
          return files
            .filter((file) => !!file.name)
            .map((file) => `roof-report/${reportId}/${file.name}`);
        },
        removeStorageFiles: async (bucket, paths) => {
          if (!paths.length) return true;
          const { error } = await supabaseAdmin.storage.from(bucket).remove(paths);
          return !error;
        },
        clearDrawingReferences: async (drawingIds) => {
          let ok = true;
          for (const table of ["roof_estimates", "roof_jobs", "proposals"] as const) {
            const { error } = await supabaseAdmin
              .from(table)
              .update({ drawing_id: null })
              .in("drawing_id", drawingIds);
            if (error) ok = false;
          }
          return ok;
        },
        deleteDrawingRows: async (drawingIds) => {
          const { error } = await supabaseAdmin.from("roof_drawings").delete().in("id", drawingIds);
          return !error;
        },
        mediaStillReferenced: async (path) => {
          const { data: rows, error } = await supabaseAdmin
            .from("roof_drawings")
            .select("id")
            .contains("media", [{ path }])
            .limit(1);
          // Fail closed: when the check itself fails, keep the file.
          if (error) return true;
          return (rows?.length ?? 0) > 0;
        },
        recordDeletionAudit: async (entry) => {
          // Service-role on purpose: crm_activity is an audit trail,
          // and the delete is already authorized by the membership/
          // role gate and the RLS-scoped proof read above. The entry
          // records who deleted which report, when — Dec 5 an order
          // vanished with no trace, and the audit is what answers
          // that question next time.
          await supabaseAdmin.from("crm_activity").insert({
            company_id: entry.companyId,
            kind: "roof_report_deleted",
            lead_id: null,
            body: entry.body,
          });
        },
      },
      { userId: context.userId, reportId: data.id },
    );
  });

/**
 * Record the automatic-refresh bookkeeping for one report (the
 * refresh_* columns, migration 0072): which pipeline generation the
 * report was last brought current under, the sweep's state and note
 * for the report card, and when the last attempt ran. Written only
 * by the background refresh sweep — never by a user action — and
 * guarded exactly like updateRoofOrder: membership/role gate, an
 * RLS-scoped proof read of the exact row, then a service-role
 * update that re-checks the caller's version and touches nothing
 * but the refresh columns.
 */
export const recordReportRefresh = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        updated_at: z.string(),
        refresh_generation: z.number().int().min(0).max(100000),
        refresh_measurement_version: z.number().int().min(0).max(100000),
        refresh_state: z.enum(["current", "awaiting_pipeline", "kept_owner_edited", "failed"]),
        refresh_note: z.string().max(500).nullable(),
        refresh_attempted_at: z.string().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    if (!["owner", "admin", "office", "sales", "production_manager"].includes(membership.role))
      throw new Error("You do not have access to this action");

    const { data: current, error: currentError } = await context.supabase
      .from("roof_report_orders")
      .select("id")
      .eq("id", data.id)
      .maybeSingle();
    if (currentError) throw new Error("Could not load report request");
    if (!current) throw new Error("Report request not found");

    // Service-role write on purpose: authorization is already proven
    // by the membership/role gate and the RLS-scoped read of this
    // exact report above — the live database has no UPDATE RLS
    // policy on roof_report_orders (only the legacy SELECT
    // policies), so an authenticated update silently matches zero
    // rows. The update re-checks the caller's version in its WHERE
    // clause and touches only the refresh bookkeeping columns.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // The refresh_* columns are added by migration 0072; the
    // generated client types predate them, so cast to the
    // generated shape (the same pattern as 0071's catalog columns).
    const patch = {
      refresh_generation: data.refresh_generation,
      refresh_measurement_version: data.refresh_measurement_version,
      refresh_state: data.refresh_state,
      refresh_note: data.refresh_note,
      refresh_attempted_at: data.refresh_attempted_at,
    } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
    const { data: saved, error } = await supabaseAdmin
      .from("roof_report_orders")
      .update(patch)
      .eq("id", data.id)
      .eq("updated_at", data.updated_at)
      .select("id")
      .maybeSingle();
    if (error || !saved) throw new Error("This report changed. Reload it before saving again");
    return saved;
  });

/**
 * Claim one report for an automatic refresh (migration 0087). The
 * refresh sweep is serial inside a session, but two signed-in
 * sessions could sweep the same report at the same time and each
 * save its own copy of the same drawing revision (2875 NW 4th St,
 * 2026-12-04). The claim is a single conditional update — it sets
 * refresh_claimed_at only when the stored claim is absent or older
 * than the sweep's retry interval — so exactly one session wins it
 * and the other stands down before measuring anything. A claim
 * left by a crashed session expires on that same interval, so a
 * report can never be locked forever. Guarded like
 * recordReportRefresh: membership/role gate, an RLS-scoped proof
 * read of the exact row, then the service-role update (the live
 * database has no UPDATE RLS policy on roof_report_orders).
 * Returns only whether the caller holds the claim.
 */
export const claimReportRefresh = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    if (!["owner", "admin", "office", "sales", "production_manager"].includes(membership.role))
      throw new Error("You do not have access to this action");

    const { data: current, error: currentError } = await context.supabase
      .from("roof_report_orders")
      .select("id")
      .eq("id", data.id)
      .maybeSingle();
    if (currentError) throw new Error("Could not load report request");
    if (!current) throw new Error("Report request not found");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const now = new Date();
    const staleBefore = new Date(now.getTime() - REFRESH_RETRY_INTERVAL_MS).toISOString();
    // The refresh_claimed_at column is added by migration 0087; the
    // generated client types predate it, so cast to the generated
    // shape (the same pattern as 0072's bookkeeping columns).
    const patch = {
      refresh_claimed_at: now.toISOString(),
    } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
    const { data: claimed, error } = await supabaseAdmin
      .from("roof_report_orders")
      .update(patch)
      .eq("id", data.id)
      .or(`refresh_claimed_at.is.null,refresh_claimed_at.lte.${staleBefore}`)
      .select("id")
      .maybeSingle();
    if (error) throw new Error("Could not claim the report for its automatic update");
    return { claimed: !!claimed };
  });

/**
 * Claim one report for an automatic finish (migration 0091). The
 * browser engine and the server-side finisher tick share this
 * claim, first claim wins, the loser stands down as "superseded"
 * before submitting anything — so an order created on a wedged
 * phone (ca80cc8d, 2026-12-05: created, never submitted, provider
 * reference empty) is picked up by the tick exactly once, and a
 * browser session that later wakes up does not measure it a
 * second time. The claim is a single conditional update — it sets
 * finish_claimed_at only when the stored claim is absent or older
 * than FINISH_CLAIM_TTL_MS — so exactly one runner wins it. A
 * claim left by a crashed session expires on that same interval,
 * so a report can never be locked forever. Guarded like
 * claimReportRefresh: membership/role gate, an RLS-scoped proof
 * read of the exact row, then the service-role update (the live
 * database has no UPDATE RLS policy on roof_report_orders).
 * Returns only whether the caller holds the claim.
 */
export const claimReportFinish = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    if (!["owner", "admin", "office", "sales", "production_manager"].includes(membership.role))
      throw new Error("You do not have access to this action");

    const { data: current, error: currentError } = await context.supabase
      .from("roof_report_orders")
      .select("id")
      .eq("id", data.id)
      .maybeSingle();
    if (currentError) throw new Error("Could not load report request");
    if (!current) throw new Error("Report request not found");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const now = new Date();
    const staleBefore = new Date(now.getTime() - FINISH_CLAIM_TTL_MS).toISOString();
    // The finish_claimed_at column is added by migration 0091; the
    // generated client types predate it, so cast to the generated
    // shape (the same pattern as 0072's bookkeeping columns).
    const patch = {
      finish_claimed_at: now.toISOString(),
    } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
    const { data: claimed, error } = await supabaseAdmin
      .from("roof_report_orders")
      .update(patch)
      .eq("id", data.id)
      .or(`finish_claimed_at.is.null,finish_claimed_at.lte.${staleBefore}`)
      .select("id")
      .maybeSingle();
    if (error) throw new Error("Could not claim the report for its automatic measurement");
    return { claimed: !!claimed };
  });

/**
 * Retry a loud-failed report order (the card's Retry button). The
 * server-side finisher stops auto-retrying an order after
 * FINISH_MAX_FAILURES terminal failures and leaves it failed with
 * a plain-language note; this resets ONLY that failure
 * bookkeeping — the finish state (including its failure count),
 * the finish claim, and the refresh failure note — so the next
 * tick picks the order up again. The drawing, PDF, status and
 * every customer field are untouched. Guarded like the other
 * report mutations: membership/role gate, an RLS-scoped proof read
 * of the exact row, then the version-guarded service-role update
 * (the live database has no UPDATE RLS policy on
 * roof_report_orders).
 */
export const retryRoofOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("A single company membership is required");
    if (!["owner", "admin", "office", "sales", "production_manager"].includes(membership.role))
      throw new Error("You do not have access to this action");

    const { data: current, error: currentError } = await context.supabase
      .from("roof_report_orders")
      .select("id, updated_at")
      .eq("id", data.id)
      .maybeSingle();
    if (currentError) throw new Error("Could not load report request");
    if (!current) throw new Error("Report request not found");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // finish_state / finish_claimed_at are added by migration
    // 0091; the generated client types predate them, so cast to
    // the generated shape (the same pattern as 0072's columns).
    const patch = {
      finish_state: {},
      finish_claimed_at: null,
      refresh_state: "awaiting_pipeline",
      refresh_note: null,
      refresh_attempted_at: null,
    } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
    const { data: saved, error } = await supabaseAdmin
      .from("roof_report_orders")
      .update(patch)
      .eq("id", data.id)
      .eq("updated_at", current.updated_at)
      .select("id")
      .maybeSingle();
    if (error || !saved) throw new Error("This report changed. Reload it before retrying");
    return saved;
  });

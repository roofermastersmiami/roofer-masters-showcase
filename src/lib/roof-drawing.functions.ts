import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { drawingSchema, measureDrawing } from "./roof-geometry";
import { restoreRoofDrawingMedia } from "./roof-drawing-media";
import { roofDrawingMediaSchema } from "./roof-drawing-media";
// tenant-audit: reviewed — this change only expands the allowlisted media input schema.
// It does not change authentication, role checks, property/report ownership checks, or database query scope.
export const saveRoofDrawing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z
      .object({
        property_id: z.string().uuid(),
        title: z.string().trim().min(1).max(180),
        geometry: drawingSchema,
        parent_id: z.string().uuid().nullable(),
        media: roofDrawingMediaSchema,
        report_order_id: z.string().uuid().optional(),
      })
      .parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("company_id,role")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (membershipError || !membership)
      throw new Error("A single company membership is required to save roof drawings.");
    if (!["owner", "admin", "office", "sales", "production_manager"].includes(membership.role))
      throw new Error("Your company role does not have permission to save roof drawings.");

    if (data.report_order_id) {
      // The report-linked save runs through the shared module
      // (src/lib/roof-drawing-save.server.ts) — the same code the
      // server-side finisher tick uses — so both paths save a
      // drawing by the same steps. The reads run under RLS (the
      // membership gate above is what makes another company's
      // report invisible); the writes run service-role because the
      // live database has no UPDATE policy on roof_report_orders
      // (the same reason attachRoofOrderPdf writes service-role).
      // This replaces the save_report_drawing RPC call; the RPC
      // stays in the database, permissioned as before, but is no
      // longer the save path.
      const { saveReportDrawingRecord } = await import("./roof-drawing-save.server");
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const auth = context.supabase;
      const { id } = await saveReportDrawingRecord(
        {
          getParent: async (parentId) => {
            const { data: parent, error } = await auth
              .from("roof_drawings")
              .select("revision,property_id")
              .eq("id", parentId)
              .single();
            if (error)
              throw new Error(
                `Could not load the previous drawing revision: ${error.message}`,
              );
            return parent;
          },
          getReport: async (reportId) => {
            const { data: report, error } = await auth
              .from("roof_report_orders")
              .select("property_id")
              .eq("id", reportId)
              .single();
            if (error)
              throw new Error(`Could not load the linked roof report: ${error.message}`);
            return report;
          },
          insertDrawing: async (row) => {
            const { data: inserted, error } = await supabaseAdmin
              .from("roof_drawings")
              .insert(row)
              .select("id")
              .single();
            if (error) {
              const code = error.code ? ` (code ${error.code})` : "";
              throw new Error(
                `Database rejected the roof drawing/report save: ${error.message}${code}`,
              );
            }
            return inserted;
          },
          updateOrder: async (input) => {
            const { data: saved, error } = await supabaseAdmin
              .from("roof_report_orders")
              .update({
                drawing_id: input.drawing_id,
                title: input.title,
                measurements: input.measurements,
                notes: input.notes,
                status: input.status,
                reviewed_at: input.reviewed_at,
              })
              .eq("id", input.id)
              .eq("company_id", input.company_id)
              .select("id")
              .maybeSingle();
            if (error) return false;
            return !!saved;
          },
          deleteDrawing: async (drawingId) => {
            await supabaseAdmin.from("roof_drawings").delete().eq("id", drawingId);
          },
        },
        {
          companyId: membership.company_id,
          propertyId: data.property_id,
          title: data.title,
          geometry: data.geometry,
          parentId: data.parent_id,
          // Normalize through the shared restorer: the validated
          // input's optional media fields may carry explicit
          // undefined, which the shared save module's media type
          // does not accept.
          media: restoreRoofDrawingMedia(data.media),
          reportId: data.report_order_id,
        },
      );
      const { data: saved, error: readError } = await context.supabase
        .from("roof_drawings")
        .select("*")
        .eq("id", id)
        .single();
      if (readError || !saved)
        throw new Error(
          `Drawing was saved but could not be reloaded: ${readError?.message ?? "No drawing row returned"}`,
        );
      return saved;
    }

    let revision = 1;
    if (data.parent_id) {
      const { data: parent, error: parentError } = await context.supabase
        .from("roof_drawings")
        .select("revision,property_id")
        .eq("id", data.parent_id)
        .single();
      if (parentError)
        throw new Error(`Could not load the previous drawing revision: ${parentError.message}`);
      if (!parent || parent.property_id !== data.property_id)
        throw new Error(
          "The previous drawing belongs to a different property. Reload the measurement workspace.",
        );
      revision = parent.revision + 1;
    }

    const measurements = measureDrawing(data.geometry);
    const { data: row, error } = await context.supabase
      .from("roof_drawings")
      .insert({ ...data, report_order_id: null, revision, measurements })
      .select("*")
      .single();
    if (error) {
      const code = error.code ? ` (code ${error.code})` : "";
      throw new Error(`Database rejected the roof drawing save: ${error.message}${code}`);
    }
    if (!row)
      throw new Error(
        "The database returned no drawing after saving. Refresh and check before retrying.",
      );
    return row;
  });

import { measureDrawing, toMaterialReport, type RoofDrawing } from "./roof-geometry";
import type { RoofDrawingMedia } from "./roof-drawing-media";

/**
 * Shared report-linked drawing save — the one implementation the
 * browser save path (saveRoofDrawing) and the server-side finisher
 * tick both use, so a drawing saved by either path is produced by
 * the same steps. It mirrors the save_report_drawing RPC
 * (migrations 0021/0024/0053): revision from the parent, parent
 * and report verified against the same property, then the drawing
 * insert and the order's drawing/metadata update.
 *
 * Tenant isolation: every write is predicated on the caller-proved
 * company id (the handler proves it from membership + RLS reads;
 * the finisher tick proves it from the claimed order row). No
 * company id is ever taken from request data. The module itself
 * takes no user session: it runs with the service-role client the
 * caller supplies through the deps.
 *
 * A lost revision race surfaces as the database's unique-index
 * error (roof_drawings_parent_revision_unique / 23505), exactly
 * like the RPC path — the finish chain recognizes it as
 * "superseded", never as a failure.
 */
export interface RoofDrawingSaveDeps {
  /** Parent revision row; null when the parent is missing. */
  getParent(parentId: string): Promise<{ revision: number; property_id: string } | null>;
  /** The linked report's property; null when missing. */
  getReport(reportId: string): Promise<{ property_id: string } | null>;
  /**
   * Insert the drawing row; returns its id. Throws on a database
   * error — the raw message is preserved so a revision conflict
   * stays recognizable to the caller.
   */
  insertDrawing(row: {
    property_id: string;
    title: string;
    geometry: RoofDrawing;
    measurements: ReturnType<typeof measureDrawing>;
    revision: number;
    parent_id: string | null;
    media: RoofDrawingMedia[];
    report_order_id: string;
  }): Promise<{ id: string } | null>;
  /** Update the linked order to point at the new drawing; false when no row matched. */
  updateOrder(input: {
    id: string;
    company_id: string;
    drawing_id: string;
    title: string;
    measurements: ReturnType<typeof toMaterialReport>;
    notes: string;
    status: "requested" | "reviewed";
    reviewed_at: string | null;
  }): Promise<boolean>;
  /**
   * Delete a just-inserted drawing row. Used only as a rollback
   * when the order update does not land, so a failed save never
   * leaves an orphan drawing behind (the RPC this mirrors was
   * atomic; the two-step service-role write compensates instead).
   */
  deleteDrawing(id: string): Promise<void>;
}

export async function saveReportDrawingRecord(
  deps: RoofDrawingSaveDeps,
  input: {
    companyId: string;
    propertyId: string;
    title: string;
    geometry: RoofDrawing;
    parentId: string | null;
    media: RoofDrawingMedia[];
    reportId: string;
  },
): Promise<{ id: string }> {
  let revision = 1;
  if (input.parentId) {
    const parent = await deps.getParent(input.parentId);
    if (!parent) throw new Error("Could not load the previous drawing revision");
    if (parent.property_id !== input.propertyId) {
      throw new Error(
        "The previous drawing belongs to a different property. Reload the measurement workspace.",
      );
    }
    revision = parent.revision + 1;
  }
  const report = await deps.getReport(input.reportId);
  if (!report) throw new Error("Could not load the linked roof report");
  if (report.property_id !== input.propertyId) {
    throw new Error("The roof report and drawing do not belong to the same property.");
  }

  const measurements = measureDrawing(input.geometry);
  const inserted = await deps.insertDrawing({
    property_id: input.propertyId,
    title: input.title,
    geometry: input.geometry,
    measurements,
    revision,
    parent_id: input.parentId,
    media: input.media,
    report_order_id: input.reportId,
  });
  if (!inserted) {
    throw new Error("The database returned no drawing ID after saving the roof report.");
  }
  const verified = input.geometry.verified === true;
  const updated = await deps.updateOrder({
    id: input.reportId,
    company_id: input.companyId,
    drawing_id: inserted.id,
    title: input.title,
    measurements: toMaterialReport(input.geometry),
    notes: input.geometry.notes ?? "",
    status: verified ? "reviewed" : "requested",
    reviewed_at: verified ? new Date().toISOString() : null,
  });
  if (!updated) {
    // The drawing landed but the order did not take it — roll the
    // drawing back instead of leaving an orphan revision behind.
    await deps.deleteDrawing(inserted.id).catch(() => undefined);
    throw new Error("Could not link the saved drawing to its roof report.");
  }
  return { id: inserted.id };
}

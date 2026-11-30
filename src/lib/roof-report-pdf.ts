/**
 * Report PDFs are versioned to the drawing revision they were built
 * from — in the storage file name, not a new column.
 *
 * A generated PDF is stored as
 *   roof-report/<orderId>/<drawingId>-<uuid>.pdf
 * so the row's file_path alone says which drawing the on-file PDF
 * belongs to, and any reader can tell a current PDF from a stale
 * one without another query. The random suffix keeps every upload
 * on a unique object path (two chains PDF-ing the same drawing
 * never overwrite each other); the drawing id is only a prefix.
 *
 * Files generated before this versioning carry a bare uuid name
 * (roof-report/<orderId>/<uuid>.pdf) and parse as "unknown" — the
 * engine treats those as stale and regenerates them once from the
 * current drawing, so every pre-existing report self-heals.
 *
 * Why the file name and not updated_at: saving a drawing bumps the
 * order's updated_at through the save_report_drawing RPC (plus the
 * report_order_updated trigger), so a drawing saved after its PDF
 * is indistinguishable from one saved before it by timestamps
 * alone. The drawing id in the name is the only stored signal that
 * survives that.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A versioned file name is <drawingId>-<uuid>.pdf: 36 + 1 + 36 + 4 chars. */
const VERSIONED_NAME_LENGTH = 77;

/** File name for a PDF generated from this drawing (null drawing → legacy bare-uuid name). */
export function reportPdfFileName(drawingId: string | null): string {
  return drawingId ? `${drawingId}-${crypto.randomUUID()}.pdf` : `${crypto.randomUUID()}.pdf`;
}

/**
 * The drawing id the on-file PDF was built from, or null when the
 * file carries no version (legacy bare-uuid name, no file, or a
 * name that does not parse).
 */
export function reportPdfDrawingId(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const name = filePath.split("/").at(-1) ?? "";
  if (name.length !== VERSIONED_NAME_LENGTH) return null;
  const candidate = name.slice(0, 36);
  return UUID_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

/**
 * True when the report carries a PDF that was not built from its
 * current drawing — including a legacy unversioned PDF, which is
 * stale by definition and regenerates once from the current
 * drawing. A report with no PDF yet, or no drawing yet, is not
 * stale: there is nothing to supersede.
 */
export function isReportPdfStale(order: {
  file_path: string | null;
  drawing_id: string | null;
}): boolean {
  if (!order.file_path || !order.drawing_id) return false;
  return reportPdfDrawingId(order.file_path) !== order.drawing_id;
}

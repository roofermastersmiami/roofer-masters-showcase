import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Database } from "@/integrations/supabase/types";
import type { RoofOrder } from "./roof-orders-data";

type RoofDrawingRow = Database["public"]["Tables"]["roof_drawings"]["Row"];

/**
 * "Edit sketch" action for one measurement report, shown on the Roof
 * measurements cards. It takes the owner INTO that report's
 * measurement workspace with the sketch editor open on the report's
 * drawing (RoofMeasurements' startInSketchEditor) — the workspace
 * owns the editor and its save.
 *
 * It did not always work this way: the button used to mount the
 * sketch editor as a bare overlay over this list, so pressing it
 * never left the list at all. Fredy, 2026-12-04: "when i go to the
 * roof measurements and press edit sketch is not opening instead it
 * opens in the same tab and i cant do anything since is not a
 * workspace." The editor now opens inside the workspace he asked
 * for, and its Done saves through the workspace's save path
 * (saveRoofDrawing: a new immutable revision, marked unreviewed,
 * with the PDF-refresh hand-off to the one finisher) — the exact
 * behavior this button's own save used to perform, kept.
 *
 * A report with no saved drawing has nothing to edit yet, so the
 * action is not rendered for it. (The Roof reports rows offer only
 * View PDF, Open measurements and Delete, so sketch edits start
 * here, on the measurements tab.)
 */
export function EditSketchButton({
  report,
  drawingRow,
  onEditSketch,
}: {
  report: RoofOrder;
  drawingRow: RoofDrawingRow | null;
  onEditSketch: (report: RoofOrder) => void;
}) {
  if (!drawingRow) return null;
  return (
    <Button variant="outline" onClick={() => onEditSketch(report)}>
      <Pencil /> Edit sketch
    </Button>
  );
}

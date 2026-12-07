import { Badge } from "@/components/ui/badge";
import {
  assessDrawingConfidence,
  type AreaAgreementVote,
  type ReportConfidenceLevel,
} from "@/lib/report-confidence";
import type { RoofDrawing } from "@/lib/roof-geometry";
import type { RefreshState } from "@/lib/report-refresh";
import { cn } from "@/lib/utils";

const LEVEL_CLASSES: Record<ReportConfidenceLevel, string> = {
  high: "border-emerald-600/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-500",
  check: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-500",
  review: "border-destructive/40 bg-destructive/10 text-destructive",
};

/**
 * The confidence badge for one measurement report (CRM improvement
 * #3): how well the independent numbers behind the report agree,
 * computed at render time from the drawing's stored service check
 * and pipeline stamp — see src/lib/report-confidence.ts for the
 * rules. Display-only; it never changes the report it describes.
 * The plain-language explanation rides along as the title (hover /
 * long-press) and, with `showDetail`, as a line under the badge.
 */
export function ReportConfidenceBadge({
  drawing,
  refreshState = null,
  extraVotes,
  showDetail = false,
  className,
}: {
  drawing: RoofDrawing;
  refreshState?: RefreshState | null;
  /** Independent votes beyond the drawing's stored service check —
   * the Google referee's vote, when a fresh verdict exists for
   * this drawing (see src/lib/google-referee.ts). */
  extraVotes?: AreaAgreementVote[];
  showDetail?: boolean;
  className?: string;
}) {
  const confidence = assessDrawingConfidence(drawing, refreshState, extraVotes);
  return (
    <span className={cn("inline-flex flex-col items-start gap-1", className)}>
      <Badge
        variant="outline"
        className={LEVEL_CLASSES[confidence.level]}
        title={confidence.detail}
        aria-label={`Report confidence: ${confidence.label}. ${confidence.detail}`}
      >
        {confidence.label}
      </Badge>
      {showDetail && <span className="text-xs text-muted-foreground">{confidence.detail}</span>}
    </span>
  );
}

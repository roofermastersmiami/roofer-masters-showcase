import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, Eye, FileText, MapPin, RotateCcw, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { DeleteRoofReportButton } from "./DeleteRoofReport";
import { useAutoFinishReports } from "./use-auto-finish";
import { AutoFinishStatus } from "./AutoFinishStatus";
import { customersQuery } from "./foundation-data";
import { drawingsQuery, refereeChecksQuery } from "./roof-data";
import { roofOrdersQuery, type RoofOrder } from "./roof-orders-data";
import { Empty, SectionHeading } from "./CrmControls";
import { useCrm } from "./CrmContext";
import { isReportPdfStale } from "@/lib/roof-report-pdf";
import { drawingSchema, type RoofDrawing } from "@/lib/roof-geometry";
import { ReportConfidenceBadge } from "./ReportConfidenceBadge";
import {
  refereeCardNote,
  refereeExtraVotes,
  type GoogleRefereeCheckRow,
} from "@/lib/google-referee";
import { AWAITING_PIPELINE_NOTE, refreshFieldsOf } from "@/lib/report-refresh";
import { formatMeasurementAddress, isSamePropertyAddress } from "@/lib/roof-address-display";
import { retryRoofOrder } from "@/lib/roof-orders.functions";

export function RoofReports({
  onOpenMeasurement,
}: {
  onOpenMeasurement: (reportId: string) => void;
}) {
  const customers = useQuery(customersQuery);
  const orders = useQuery(roofOrdersQuery);
  const { openPdfStudio } = useCrm();
  const drawings = useQuery(drawingsQuery);
  const refereeChecks = useQuery(refereeChecksQuery);
  const qc = useQueryClient();
  const retryFn = useServerFn(retryRoofOrder);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  // Every report still awaiting its measurement finishes itself
  // while this list is open — no "Continue measurements" click.
  const autoFinish = useAutoFinishReports(orders.data, drawings.data, customers.data);
  const [search, setSearch] = useState("");
  const [swipedReportId, setSwipedReportId] = useState<string | null>(null);
  const touchStartX = useRef<number | null>(null);

  // View PDF opens the report PDF in PDF Studio — the same handoff
  // the old row signing action used, so the studio opens with the
  // document and its signature tools. Signing stays reachable from
  // inside the studio; the row itself no longer offers a separate
  // signing, download, or sketch action.
  async function openInPdfStudio(row: RoofOrder) {
    if (!row.file_path || openingId) return;
    setOpeningId(row.id);
    try {
      const { data, error } = await supabase.storage
        .from("roofing-proposals")
        .download(row.file_path);
      if (error || !data) throw error ?? new Error("PDF file not found");
      openPdfStudio({
        name: `${row.title || "Roof measurement report"}.pdf`,
        bytes: new Uint8Array(await data.arrayBuffer()),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open roof report PDF");
    } finally {
      setOpeningId(null);
    }
  }

  // Retry a loud-failed report: clears the failure bookkeeping so
  // the automatic measurement (or refresh) runs again — the
  // browser engine picks it up while this list is open, and the
  // server-side finisher tick picks it up within a minute even
  // with the app closed.
  async function retryReport(row: RoofOrder) {
    setRetryingId(row.id);
    try {
      await retryFn({ data: { id: row.id } });
      await qc.invalidateQueries({ queryKey: ["roof-report-orders"] });
      toast.success("Retrying the measurement — the report will update itself.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not retry this report");
    } finally {
      setRetryingId(null);
    }
  }

  const query = search.trim().toLocaleLowerCase();
  // Parsed drawings by id, for the confidence badge on each card
  // (CRM improvement #3): the badge reads the drawing's stored
  // service check and pipeline stamp, so a card whose drawing does
  // not parse simply shows no badge.
  const drawingById = useMemo(() => {
    const map = new Map<string, RoofDrawing>();
    for (const row of drawings.data ?? []) {
      const parsed = drawingSchema.safeParse(row.geometry);
      if (parsed.success) map.set(row.id, parsed.data);
    }
    return map;
  }, [drawings.data]);
  // Google referee verdicts by drawing id (migration 0099): the
  // badge takes the verdict as an extra vote, and a flag or stale
  // verdict also prints its plain-language explanation on the card
  // — see src/lib/google-referee.ts. A drawing with no verdict (or
  // one past Google's 30-day window) simply gets neither.
  const refereeByDrawingId = useMemo(() => {
    const map = new Map<string, GoogleRefereeCheckRow>();
    for (const row of refereeChecks.data ?? []) {
      if (!map.has(row.drawing_id)) map.set(row.drawing_id, row);
    }
    return map;
  }, [refereeChecks.data]);
  const rows = (orders.data ?? []).filter((row) => {
    const customerName =
      customers.data?.find((customer) => customer.id === row.customer_id)?.name ?? "";
    return `${customerName} ${row.address} ${row.title}`.toLocaleLowerCase().includes(query);
  });

  return (
    <div>
      <SectionHeading title="Roof reports" />
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <div className="relative w-full max-w-xl">
          <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            aria-label="Search roof reports by customer name or property address"
            placeholder="Search by customer name or property address…"
            className="pl-9"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <p className="text-sm text-muted-foreground">
          Roof reports and measurement PDFs · Measurements finish automatically — a report still
          measuring completes itself here, no need to open it · Use a card&apos;s Delete button to
          remove a report
        </p>
      </div>
      {orders.error && (
        <p role="alert" className="text-destructive">
          Roof reports could not load.
        </p>
      )}
      {orders.isPending ? (
        <p>Loading roof reports…</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((row) => {
            const customerName =
              customers.data?.find((customer) => customer.id === row.customer_id)?.name ??
              "Customer property";
            // The address is shown exactly once on the card, big and
            // bold, in its short form ("18100 SW 139th Ct, Miami,
            // FL 33177"). Auto-created placeholder customers are
            // named with the address itself, so when the customer
            // name IS the address the heading carries it and no
            // second address line is printed below it.
            const displayAddress = formatMeasurementAddress(row.address);
            const customerIsAddress = isSamePropertyAddress(customerName, row.address);
            const autoState = autoFinish.get(row.id);
            // In-progress states are dated by when the order was
            // created; a finished report is dated by when its
            // current PDF was attached (updated_at). created_at
            // never moves, so dating the PDF line by it made a
            // regenerated report keep showing its original date
            // even though the PDF itself was new (2875, Dec 2026).
            const orderDate = new Date(row.created_at).toLocaleDateString();
            const reportDate = new Date(row.updated_at).toLocaleDateString();
            // The automatic-refresh sweep's durable verdict for
            // this report (see src/lib/report-refresh.ts): shown
            // when no live run is in flight, so a report kept
            // because its drawing was hand-edited — or waiting on
            // a fuller measurement — says so on the card instead of
            // silently looking current.
            const refreshFields = refreshFieldsOf(row as unknown as Record<string, unknown>);
            const cardDrawing = row.drawing_id ? drawingById.get(row.drawing_id) : undefined;
            const refereeCheck = row.drawing_id
              ? refereeByDrawingId.get(row.drawing_id)
              : undefined;
            const refereeNote = !autoState ? refereeCardNote(refereeCheck) : null;
            const refreshNote =
              !autoState && refreshFields.refresh_state !== "current"
                ? (refreshFields.refresh_note ??
                  (refreshFields.refresh_state === "awaiting_pipeline"
                    ? AWAITING_PIPELINE_NOTE
                    : null))
                : null;
            // A PDF built from an older drawing revision is never
            // presented as the current report: the row says so
            // plainly, and the background engine regenerates it
            // from the current drawing (see use-auto-finish's
            // stale-PDF safety net). The old file stays on record
            // until its replacement attaches.
            const pdfStale = isReportPdfStale(row);
            return (
              <div
                key={row.id}
                className="relative min-w-0 overflow-hidden rounded-lg border border-border bg-destructive/10"
                onTouchStart={(event) => {
                  touchStartX.current = event.touches[0]?.clientX ?? null;
                }}
                onTouchEnd={(event) => {
                  const start = touchStartX.current;
                  touchStartX.current = null;
                  if (start === null) return;
                  const end = event.changedTouches[0]?.clientX;
                  if (end === undefined) return;
                  const delta = end - start;
                  if (delta < -55) setSwipedReportId(row.id);
                  else if (delta > 55) setSwipedReportId(null);
                }}
                onTouchCancel={() => {
                  touchStartX.current = null;
                }}
              >
                <div className="absolute inset-y-0 right-0 flex w-24 items-center justify-center">
                  <DeleteRoofReportButton
                    reportId={row.id}
                    address={displayAddress || row.address}
                    iconOnly
                    onDeleted={() => setSwipedReportId(null)}
                  />
                </div>
                <article
                  className="relative flex min-w-0 flex-col rounded-lg border border-border bg-card p-5 transition-transform duration-200 ease-out"
                  style={{
                    transform: swipedReportId === row.id ? "translateX(-6rem)" : "translateX(0)",
                  }}
                >
                  <div className="flex items-center gap-2 text-primary">
                    {row.file_path ? (
                      <FileText className="size-5" />
                    ) : (
                      <MapPin className="size-5" />
                    )}
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      {row.file_path ? "Measurement PDF" : "Measurement in progress"}
                    </span>
                  </div>
                  <h2 className="mt-3 break-words text-lg font-bold text-foreground">
                    {customerIsAddress ? displayAddress || row.address : customerName}
                  </h2>
                  {!customerIsAddress && displayAddress && (
                    <p className="mt-1 break-words text-sm text-muted-foreground">
                      {displayAddress}
                    </p>
                  )}
                  {autoState ? (
                    <AutoFinishStatus state={autoState} date={orderDate} />
                  ) : (
                    <p className="mt-3 text-xs text-muted-foreground">
                      {pdfStale
                        ? "PDF outdated — regenerating from the latest drawing"
                        : row.file_path
                          ? "PDF generated from the saved roof measurement drawing"
                          : row.drawing_id
                            ? "Drawing saved · PDF not generated yet"
                            : "Awaiting roof measurements"}
                      {" · "}
                      {reportDate}
                    </p>
                  )}
                  {cardDrawing && (
                    <div className="mt-3">
                      <ReportConfidenceBadge
                        drawing={cardDrawing}
                        refreshState={refreshFields.refresh_state}
                        extraVotes={refereeExtraVotes(refereeCheck)}
                      />
                    </div>
                  )}
                  {refereeNote && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Google cross-check: {refereeNote}
                    </p>
                  )}
                  {refreshNote && (
                    <p
                      className={`mt-2 text-xs ${
                        refreshFields.refresh_state === "kept_owner_edited"
                          ? "font-medium text-amber-600 dark:text-amber-500"
                          : "text-muted-foreground"
                      }`}
                    >
                      {refreshNote}
                    </p>
                  )}
                  <div className="mt-auto flex flex-wrap gap-2 pt-5">
                    {row.file_path && (
                      <Button
                        variant="outline"
                        disabled={openingId === row.id}
                        onClick={() => void openInPdfStudio(row)}
                      >
                        <Eye /> {openingId === row.id ? "Opening…" : "View PDF"}
                      </Button>
                    )}
                    {!autoState && refreshFields.refresh_state === "failed" && (
                      <Button
                        variant="outline"
                        disabled={retryingId === row.id}
                        onClick={() => void retryReport(row)}
                      >
                        <RotateCcw /> {retryingId === row.id ? "Retrying…" : "Retry"}
                      </Button>
                    )}
                    <Button variant="outline" onClick={() => onOpenMeasurement(row.id)}>
                      {row.file_path ? "Open measurements" : "Continue measurements"} <ArrowRight />
                    </Button>
                    <DeleteRoofReportButton
                      reportId={row.id}
                      address={displayAddress || row.address}
                    />
                  </div>
                </article>
              </div>
            );
          })}
        </div>
      )}
      {!orders.isPending && !orders.error && !rows.length && (
        <Empty>
          {query
            ? "No roof reports match that customer name or address."
            : "No roof measurement reports yet. Create one in Roof measurements."}
        </Empty>
      )}
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefAttributes,
} from "react";
import { useServerFn } from "@tanstack/react-start";
import SignatureCanvas, { type SignatureCanvasProps } from "react-signature-canvas";
import { toast } from "sonner";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  Eraser,
  Eye,
  FileOutput,
  FilePlus2,
  FileSignature,
  Files,
  ImagePlus,
  ListOrdered,
  Lock,
  Mail,
  MessageSquarePlus,
  PenLine,
  PenTool,
  RotateCw,
  ScanText,
  Square,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { StandardFonts } from "pdf-lib";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { trimCanvasCopy } from "@/lib/canvas-trim";
import { sendCrmEmail } from "@/lib/crm-email.functions";
import {
  addComments,
  combinePdfs,
  compressPdfLossless,
  createPdfFromImages,
  createPdfFromText,
  editPdfText,
  fillForm,
  isPdfEncrypted,
  listFormFields,
  organizePages,
  pdfPageCount,
  prepareForm,
  protectPdf,
  signPdf,
  type FormFieldInfo,
  type FormFieldSpec,
  type PdfComment,
  type PdfTextEdit,
  type SignaturePlacement,
} from "@/lib/pdf-tools";
import {
  exportPdfToImages,
  exportPdfToText,
  extractPdfTextLines,
  imageSamplesToPng,
  ocrPdfToSearchable,
  rasterizePdf,
  renderPagePreview,
  renderPdfPagePreviews,
  type PdfPagePreview,
  type PdfTextExtraction,
  type PdfTextLine,
  type RedactionRect,
} from "@/lib/pdf-tools-browser";
import {
  PDF_ZOOM_FIT,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  clampZoom,
  touchDistance,
  zoomIn,
  zoomOut,
} from "@/lib/pdf-zoom";
import { getPdfLineStyle, replacePdfTextLine, type PdfRgb } from "@/lib/pdf-text-replace";
import {
  addPdfImage,
  addPdfRect,
  detectPdfImages,
  extractPdfImage,
  movePdfImage,
  removePdfImage,
  type PdfImagePlacement,
} from "@/lib/pdf-elements";
import logoMark from "@/assets/logo-mark.webp";
import { useCrm } from "./CrmContext";
import { PdfSignatureStudio } from "./PdfSignatureStudio";

/**
 * PDF Studio: an Acrobat-style workspace. One document stays open in the
 * central viewer (thumbnails, page navigation, zoom, rotate) while the
 * tools in the left rail operate on it. Every operation runs locally in
 * the browser; results can be downloaded to the computer, emailed, or
 * opened back in the studio to keep working.
 */

// The library types its lifecycle methods as optional, which strict optional
// property checking rejects for JSX; the component itself is unchanged.
const SignaturePadCanvas = SignatureCanvas as unknown as ComponentType<
  SignatureCanvasProps & RefAttributes<SignatureCanvas>
>;

type ToolId =
  | "view"
  | "edittext"
  | "elements"
  | "export"
  | "edit"
  | "create"
  | "combine"
  | "organize"
  | "comments"
  | "esign"
  | "ocr"
  | "protect"
  | "redact"
  | "compress"
  | "form"
  | "sign";

const TOOLS: Array<{ id: ToolId; label: string; blurb: string; icon: typeof FileOutput }> = [
  {
    id: "view",
    label: "View",
    blurb: "Read, scroll and zoom — viewing never changes the file",
    icon: Eye,
  },
  {
    id: "edittext",
    label: "Edit text",
    blurb: "Change the words already in the file",
    icon: PenLine,
  },
  {
    id: "elements",
    label: "Elements",
    blurb: "Move or remove pictures, add logos, images and color boxes",
    icon: ImagePlus,
  },
  { id: "export", label: "Export a PDF", blurb: "Pages to images or text", icon: FileOutput },
  { id: "edit", label: "Add text", blurb: "Place new text on top of a page", icon: PenLine },
  { id: "create", label: "Create a PDF", blurb: "From text or photos", icon: FilePlus2 },
  { id: "combine", label: "Combine files", blurb: "Merge PDFs into one", icon: Files },
  {
    id: "organize",
    label: "Organize pages",
    blurb: "Reorder, delete, rotate, extract",
    icon: ListOrdered,
  },
  {
    id: "comments",
    label: "Add comments",
    blurb: "Numbered notes on pages",
    icon: MessageSquarePlus,
  },
  {
    id: "esign",
    label: "Request e-signatures",
    blurb: "Send documents to sign",
    icon: FileSignature,
  },
  { id: "ocr", label: "Scan & OCR", blurb: "Make scans searchable", icon: ScanText },
  { id: "protect", label: "Protect a PDF", blurb: "AES-256 password lock", icon: Lock },
  { id: "redact", label: "Redact a PDF", blurb: "Permanently remove content", icon: Eraser },
  { id: "compress", label: "Compress a PDF", blurb: "Shrink the file size", icon: Archive },
  { id: "form", label: "Prepare a form", blurb: "Add fillable fields", icon: ClipboardList },
  { id: "sign", label: "Fill & Sign", blurb: "Fill forms, add signature", icon: PenTool },
];

type StudioDoc = { bytes: Uint8Array; name: string };

/**
 * One queued annotation drawn over the viewer before it is applied to the
 * document — the preview that was missing until 2026-12-04, when a live
 * check found queued edits, redaction boxes, and the signature placement
 * point were all recorded in panel state but invisible on every page.
 * Coordinates are PDF points with y measured from the bottom of the page,
 * the same convention as PdfTextEdit / RedactionRect / SignaturePlacement,
 * so the preview sits exactly where the applied result will land.
 */
export type StudioOverlay = {
  page: number; // 0-based
  kind: "point" | "text" | "rect" | "signature" | "field" | "comment" | "line" | "image";
  x: number;
  y: number;
  width?: number; // points
  height?: number; // points
  label?: string;
  index?: number; // comment number
  selected?: boolean; // "line" overlays: the line being edited
};

type PagePoint = { x: number; y: number };

type Interaction = {
  onPoint?: (x: number, y: number, pageIndex: number) => void;
  onRect?: (
    rect: { x: number; y: number; width: number; height: number },
    pageIndex: number,
  ) => void;
  /**
   * A full drag (press → release) reported as start and end points in
   * PDF points. When a tool registers onDrag it receives every drag
   * and tap (a tap is a drag whose start and end coincide), instead
   * of onRect/onPoint — the Elements and Edit Text tools use it to
   * pick elements up and drop them somewhere else.
   */
  onDrag?: (start: PagePoint, end: PagePoint, pageIndex: number) => void;
  overlays?: StudioOverlay[];
};

type PanelProps = {
  doc: StudioDoc | null;
  pageCount: number;
  pageIndex: number;
  thumbs: string[];
  onResult: (result: StudioDoc) => void;
  openDoc: (doc: StudioDoc) => void;
  registerInteraction: (interaction: Interaction | null) => void;
  onSelectTool: (tool: ToolId) => void;
};

function downloadBytes(bytes: Uint8Array, filename: string, type = "application/pdf") {
  const blob = new Blob([bytes as BlobPart], { type });
  downloadBlob(blob, filename);
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function fileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function baseName(name: string): string {
  return name.replace(/\.pdf$/i, "");
}

function EmailComposer({ result, defaultSubject }: { result: StudioDoc; defaultSubject?: string }) {
  const sendEmail = useServerFn(sendCrmEmail);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState(defaultSubject ?? "");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  if (!open)
    return (
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <Mail className="mr-2 size-4" /> Email this PDF
      </Button>
    );
  return (
    <div className="grid w-full gap-2 rounded border p-3">
      <Label>
        Send to
        <Input
          type="email"
          value={to}
          onChange={(event) => setTo(event.target.value)}
          placeholder="customer@email.com"
        />
      </Label>
      <Label>
        Subject
        <Input
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          placeholder="Your document from Roofer Masters"
        />
      </Label>
      <Label>
        Message
        <Textarea
          rows={4}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Hi, attached is your document…"
        />
      </Label>
      <div className="flex gap-2">
        <Button
          type="button"
          disabled={sending || !to || !subject || !message}
          onClick={async () => {
            setSending(true);
            try {
              const response = await sendEmail({
                data: {
                  to: to.trim(),
                  subject: subject.trim(),
                  message: message.trim(),
                  attachments: [
                    {
                      filename: result.name,
                      contentBase64: toBase64(result.bytes),
                      contentType: "application/pdf",
                    },
                  ],
                },
              });
              if (!response.sent) throw new Error("Email was not sent");
              toast.success(`Email sent to ${to.trim()} with ${result.name} attached`);
              setOpen(false);
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Email failed");
            } finally {
              setSending(false);
            }
          }}
        >
          {sending ? "Sending…" : "Send email"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Sends from the Roofer Masters mailbox. If email is not configured yet, the error message
        names the missing server settings.
      </p>
    </div>
  );
}

function ResultBar({
  result,
  onOpenInStudio,
}: {
  result: StudioDoc;
  onOpenInStudio: (doc: StudioDoc) => void;
}) {
  return (
    <div className="grid gap-2 rounded border border-primary/30 bg-primary/5 p-3">
      <span className="text-sm font-medium">
        {result.name} — {(result.bytes.length / 1024).toFixed(0)} KB ready
      </span>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => downloadBytes(result.bytes, result.name)}>
          <Download className="mr-2 size-4" /> Download
        </Button>
        <Button type="button" variant="outline" onClick={() => onOpenInStudio(result)}>
          Open in studio
        </Button>
        <EmailComposer result={result} />
      </div>
    </div>
  );
}

function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function PanelShell({
  children,
  error,
  needsDoc,
  doc,
}: {
  children: ReactNode;
  error: string;
  needsDoc?: boolean;
  doc: StudioDoc | null;
}) {
  if (needsDoc && !doc)
    return (
      <p className="rounded border border-dashed p-4 text-sm text-muted-foreground">
        Open a PDF first — upload one from your computer or drag &amp; drop it anywhere on this page
        — then this tool works on it here in the studio.
      </p>
    );
  return (
    <div className="grid gap-3">
      {children}
      {error && (
        <p
          role="alert"
          className="rounded border border-destructive/40 bg-destructive/10 p-3 text-sm"
        >
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Central document viewer: thumbnail rail + a continuous, vertically
 * scrollable column of every page, with zoom and rotate.
 *
 * Fredy asked for this directly (2026-12-01): the old viewer showed one
 * page at a time and made him click Prev/Next through a multi-page
 * report, and the only zoom was a small dropdown. Now all pages render
 * in one scrollable column — scroll (or a thumbnail, or Prev/Next) to
 * move through the document — and zoom is Zoom in / Zoom out buttons
 * (25% steps) plus Ctrl + scroll (trackpad pinch sends the same
 * gesture) and a two-finger touch pinch that follows the fingers
 * continuously, Photos-app style (2026-12-04), with a Fit-width reset.
 * The pages column is sized explicitly from the measured container
 * width times the zoom — an earlier max-width cap made zoom a no-op
 * on phone-width screens. Zooming re-renders the pages at the new
 * resolution, so zoomed-in pages stay sharp instead of stretching
 * the old raster.
 *
 * Click/drag placement for the tools (Edit, Comments, Redact, Form,
 * Fill & Sign) works on every page in the column, in PDF points, the
 * same as before — only the page shown is no longer a single page.
 */
/**
 * Queued-annotation preview for one rendered page: absolutely-positioned
 * markers over the page image, in percentages of the page size so they
 * track zoom exactly. The layer is pointer-events-none — clicks pass
 * through to the image underneath, which owns placement. Only rendered
 * when the view is unrotated: placement is disabled while rotated, and
 * the point math assumes the unrotated frame.
 */
function PageOverlays({
  overlays,
  preview,
}: {
  overlays: StudioOverlay[];
  preview: PdfPagePreview;
}) {
  if (overlays.length === 0) return null;
  const pctX = (x: number) => `${(x / preview.widthPt) * 100}%`;
  const pctYFromBottom = (y: number) => `${(y / preview.heightPt) * 100}%`;
  const pctW = (w: number) => `${(w / preview.widthPt) * 100}%`;
  const pctH = (h: number) => `${(h / preview.heightPt) * 100}%`;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      {overlays.map((overlay, index) => {
        if (overlay.kind === "point") {
          return (
            <span
              key={index}
              data-testid="studio-overlay-point"
              className="absolute size-4 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-primary bg-primary/25"
              style={{ left: pctX(overlay.x), bottom: pctYFromBottom(overlay.y) }}
              title="Placement point"
            />
          );
        }
        if (overlay.kind === "comment") {
          return (
            <span
              key={index}
              data-testid="studio-overlay-comment"
              className="absolute grid place-items-center border border-yellow-700 bg-yellow-300 text-[10px] font-bold text-yellow-950"
              style={{
                left: pctX(overlay.x),
                bottom: pctYFromBottom(overlay.y),
                width: pctW(16),
                height: pctH(16),
              }}
            >
              {overlay.index ?? ""}
            </span>
          );
        }
        if (overlay.kind === "text") {
          const width = overlay.width ?? 100;
          const height = overlay.height ?? 18;
          return (
            <span
              key={index}
              data-testid="studio-overlay-text"
              className="absolute overflow-hidden border border-dashed border-primary bg-primary/10 px-0.5 text-[12px] leading-tight text-primary"
              style={{
                left: pctX(overlay.x - 2),
                bottom: pctYFromBottom(overlay.y - 2),
                width: pctW(width),
                height: pctH(height),
              }}
            >
              {overlay.label ?? ""}
            </span>
          );
        }
        if (overlay.kind === "signature") {
          return (
            <span
              key={index}
              data-testid="studio-overlay-signature"
              className="absolute grid place-items-center border-2 border-dashed border-blue-600 bg-blue-500/10 text-[11px] font-medium text-blue-700"
              style={{
                left: pctX(overlay.x),
                bottom: pctYFromBottom(overlay.y),
                width: pctW(overlay.width ?? 170),
                height: pctH(overlay.height ?? 60),
              }}
            >
              Signature
            </span>
          );
        }
        // "rect" (redaction) and "field" (form field): dashed boxes.
        // "line" (an editable text line) and "image" (a placed
        // picture) are solid boxes in the same frame math.
        const boxClass =
          overlay.kind === "rect"
            ? "border-2 border-dashed border-red-600 bg-red-500/10 text-red-700"
            : overlay.kind === "image"
              ? "border-2 border-blue-600 bg-blue-500/10 text-blue-700"
              : overlay.kind === "line"
                ? overlay.selected
                  ? "border-2 border-primary bg-primary/15 text-primary"
                  : "border border-primary/50 bg-primary/5 text-primary"
                : "border-2 border-dashed border-emerald-600 bg-emerald-500/10 text-emerald-700";
        return (
          <span
            key={index}
            data-testid={`studio-overlay-${overlay.kind}`}
            className={`absolute grid place-items-center overflow-hidden text-[11px] font-medium ${boxClass}`}
            style={{
              left: pctX(overlay.x),
              top: `${((preview.heightPt - overlay.y - (overlay.height ?? 0)) / preview.heightPt) * 100}%`,
              width: pctW(overlay.width ?? 0),
              height: pctH(overlay.height ?? 0),
            }}
          >
            {overlay.label ?? ""}
          </span>
        );
      })}
    </div>
  );
}

export function StudioViewer({
  doc,
  pageCount,
  pageIndex,
  onPageChange,
  thumbs,
  interaction,
  overlays = [],
}: {
  doc: StudioDoc | null;
  pageCount: number;
  pageIndex: number;
  onPageChange: (index: number) => void;
  thumbs: string[];
  interaction: Interaction | null;
  overlays?: StudioOverlay[];
}) {
  const [pages, setPages] = useState<PdfPagePreview[]>([]);
  const [renderError, setRenderError] = useState("");
  const [zoom, setZoom] = useState(PDF_ZOOM_FIT);
  const [rotation, setRotation] = useState(0);
  const dragStart = useRef<{ fx: number; fy: number; x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Array<HTMLDivElement | null>>([]);
  // The scroll container's measured width: the pages column is sized
  // from it explicitly (see the render below), because the old
  // max-width cap silently absorbed every zoom change on a phone —
  // the container is ~350px wide there, far under the 900px cap, so
  // zooming changed nothing on screen.
  const [baseWidth, setBaseWidth] = useState(0);
  // Touch devices get a floating zoom cluster pinned over the pages:
  // the toolbar scrolls away with the page, the cluster never does.
  const [coarsePointer, setCoarsePointer] = useState(false);
  // The scroll observer fires after renders; mirror the props in refs so
  // it always reports against the latest page and callback.
  const pageIndexRef = useRef(pageIndex);
  pageIndexRef.current = pageIndex;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;

  // A new document starts over: no stale pages, no leftover rotation.
  useEffect(() => {
    setRotation(0);
    setPages([]);
    setZoom(PDF_ZOOM_FIT);
  }, [doc]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(pointer: coarse)");
    setCoarsePointer(query.matches);
    const onChange = () => setCoarsePointer(query.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setBaseWidth(container.clientWidth));
    observer.observe(container);
    setBaseWidth(container.clientWidth);
    return () => observer.disconnect();
  }, [doc]);

  // Render every page, once per document/zoom, in a single pdf.js load.
  // On a zoom change the previous pages stay visible until the sharper
  // set is ready, so zooming never blanks the viewer mid-scroll.
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    setRenderError("");
    renderPdfPagePreviews(doc.bytes, {
      targetWidth: Math.round(Math.max(1000, baseWidth) * zoom),
    })
      .then((previews) => {
        if (!cancelled) setPages(previews);
      })
      .catch((caught) => {
        if (!cancelled) {
          setPages([]);
          setRenderError(
            caught instanceof Error ? caught.message : "These pages could not be rendered.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [doc, zoom, baseWidth]);

  // Ctrl + scroll (and trackpad pinch, which browsers report the same
  // way) zooms instead of scrolling. Plain scrolling moves through the
  // pages, as it should. The listener must be non-passive so the
  // browser lets us prevent the scroll while zooming.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !doc) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom((current) => (event.deltaY < 0 ? zoomIn(current) : zoomOut(current)));
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [doc]);

  // Two-finger pinch zoom, built to feel like the iPhone Photos app
  // (Fredy's acceptance standard, 2026-12-04): the pages follow the
  // fingers CONTINUOUSLY while pinching — a live transform on the
  // pages column, anchored at the pinch midpoint so the point between
  // the fingers stays put — and when the fingers lift, the zoom state
  // commits to wherever the gesture landed and the scroll position is
  // re-anchored, so there is no jump on release. The old handler set
  // the zoom state on every touchmove (re-rendering every page raster
  // per step, snapped to a 25% grid) and on a phone changed nothing
  // visible at all, because the column's width was capped by a
  // max-width the phone's container never reached.
  //
  // The killers this is written against: the scroll container keeps
  // `touch-action: pan-x pan-y` (one finger still scrolls natively;
  // the browser's own pinch-zoom is disallowed so the gesture stays
  // with the page), the touchmove listener is non-passive and calls
  // preventDefault (stops the container scrolling mid-pinch), and
  // iOS Safari's proprietary gesture events are both prevented (the
  // page itself must not zoom) and honoured as a pinch source when
  // touch events are not flowing.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  type PinchState = {
    startDistance: number;
    startZoom: number;
    startMid: { x: number; y: number };
    lastMid: { x: number; y: number };
    lastRatio: number;
    /** Scroll fractions of the anchor point when the pinch began. */
    fx: number;
    fy: number;
    source: "touch" | "gesture";
  };
  const pinchRef = useRef<PinchState | null>(null);
  const pendingAnchorRef = useRef<{
    fx: number;
    fy: number;
    mid: { x: number; y: number };
  } | null>(null);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !doc) return;

    const beginPinch = (mid: { x: number; y: number }, source: "touch" | "gesture") => {
      const column = columnRef.current;
      if (!column) return;
      const containerRect = container.getBoundingClientRect();
      const columnRect = column.getBoundingClientRect();
      pinchRef.current = {
        startDistance: 0,
        startZoom: zoomRef.current,
        startMid: mid,
        lastMid: mid,
        lastRatio: 1,
        fx:
          container.scrollWidth > 0
            ? (container.scrollLeft + (mid.x - containerRect.left)) / container.scrollWidth
            : 0,
        fy:
          container.scrollHeight > 0
            ? (container.scrollTop + (mid.y - containerRect.top)) / container.scrollHeight
            : 0,
        source,
      };
      column.style.transformOrigin = `${mid.x - columnRect.left}px ${mid.y - columnRect.top}px`;
    };
    const applyPinch = (mid: { x: number; y: number }, ratio: number) => {
      const pinch = pinchRef.current;
      const column = columnRef.current;
      if (!pinch || !column) return;
      pinch.lastMid = mid;
      pinch.lastRatio = ratio;
      const tx = mid.x - pinch.startMid.x;
      const ty = mid.y - pinch.startMid.y;
      column.style.transform = `translate(${tx}px, ${ty}px) scale(${ratio})`;
    };
    const endPinch = () => {
      const pinch = pinchRef.current;
      if (!pinch) return;
      pinchRef.current = null;
      const column = columnRef.current;
      if (column) column.style.transform = "";
      pendingAnchorRef.current = { fx: pinch.fx, fy: pinch.fy, mid: pinch.lastMid };
      setZoom(clampZoom(pinch.startZoom * pinch.lastRatio));
    };
    const midpointOf = (a: Touch, b: Touch) => ({
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
    });

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      beginPinch(midpointOf(a, b), "touch");
      if (pinchRef.current) pinchRef.current.startDistance = touchDistance(a, b);
    };
    const onTouchMove = (event: TouchEvent) => {
      const pinch = pinchRef.current;
      if (!pinch || pinch.source !== "touch" || event.touches.length !== 2) return;
      event.preventDefault();
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      const distance = touchDistance(a, b);
      applyPinch(midpointOf(a, b), pinch.startDistance > 0 ? distance / pinch.startDistance : 1);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (pinchRef.current?.source === "touch" && event.touches.length < 2) endPinch();
    };
    type GestureEventLike = Event & { scale?: number; clientX?: number; clientY?: number };
    const gestureMid = (event: GestureEventLike) => {
      const rect = container.getBoundingClientRect();
      return {
        x: typeof event.clientX === "number" ? event.clientX : rect.left + rect.width / 2,
        y: typeof event.clientY === "number" ? event.clientY : rect.top + rect.height / 2,
      };
    };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      if (!pinchRef.current) beginPinch(gestureMid(event as GestureEventLike), "gesture");
    };
    const onGestureChange = (event: Event) => {
      const pinch = pinchRef.current;
      if (!pinch || pinch.source !== "gesture") return;
      event.preventDefault();
      const gesture = event as GestureEventLike;
      const scale = typeof gesture.scale === "number" && gesture.scale > 0 ? gesture.scale : 1;
      applyPinch(gestureMid(gesture), scale);
    };
    const onGestureEnd = () => {
      if (pinchRef.current?.source === "gesture") endPinch();
    };
    container.addEventListener("touchstart", onTouchStart, { passive: true });
    container.addEventListener("touchmove", onTouchMove, { passive: false });
    container.addEventListener("touchend", onTouchEnd);
    container.addEventListener("touchcancel", onTouchEnd);
    container.addEventListener("gesturestart", onGestureStart);
    container.addEventListener("gesturechange", onGestureChange);
    container.addEventListener("gestureend", onGestureEnd);
    return () => {
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("touchend", onTouchEnd);
      container.removeEventListener("touchcancel", onTouchEnd);
      container.removeEventListener("gesturestart", onGestureStart);
      container.removeEventListener("gesturechange", onGestureChange);
      container.removeEventListener("gestureend", onGestureEnd);
    };
  }, [doc]);

  // After a pinch commits, put the anchor point back under the
  // fingers: the scroll fractions measured at pinch start, applied to
  // the new (zoomed) scroll size, minus where the fingers let go.
  useEffect(() => {
    const pending = pendingAnchorRef.current;
    const container = scrollRef.current;
    if (!pending || !container) return;
    pendingAnchorRef.current = null;
    const rect = container.getBoundingClientRect();
    container.scrollLeft = pending.fx * container.scrollWidth - (pending.mid.x - rect.left);
    container.scrollTop = pending.fy * container.scrollHeight - (pending.mid.y - rect.top);
  }, [zoom, pages]);

  // Follow the scroll: the page most visible in the column becomes the
  // current page, so the thumbnail rail, the "Page N of M" readout, and
  // the tools' "currently viewing page" all track where Fredy is.
  // Environments without IntersectionObserver (old browsers, jsdom)
  // simply skip this — thumbnails and Prev/Next still navigate.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        let best: { index: number; ratio: number } | null = null;
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset["pageIndex"]);
          if (entry.isIntersecting && (!best || entry.intersectionRatio > best.ratio)) {
            best = { index, ratio: entry.intersectionRatio };
          }
        }
        if (best && best.index !== pageIndexRef.current) onPageChangeRef.current(best.index);
      },
      { root: container, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    for (const element of pageRefs.current) {
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [pages]);

  if (!doc)
    return (
      <div className="grid min-h-[420px] place-items-center rounded border border-dashed bg-muted/30 p-8 text-center">
        <div className="max-w-sm">
          <Upload className="mx-auto mb-3 size-10 text-muted-foreground" />
          <p className="font-medium">Open a PDF to start</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Drag &amp; drop a PDF anywhere on this page, or use the Open button above. The document
            opens here and every tool works on it — nothing leaves your computer.
          </p>
        </div>
      </div>
    );

  const interactive = Boolean(
    interaction && (interaction.onPoint || interaction.onRect || interaction.onDrag),
  );
  const toPdf = (event: ReactMouseEvent<HTMLImageElement>, preview: PdfPagePreview) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fx = (event.clientX - rect.left) / rect.width;
    const fy = (event.clientY - rect.top) / rect.height;
    return {
      fx,
      fy,
      x: fx * preview.widthPt,
      y: preview.heightPt - fy * preview.heightPt,
    };
  };
  const scrollToPage = (index: number) => {
    const clamped = Math.min(Math.max(index, 0), Math.max(pageCount - 1, 0));
    pageRefs.current[clamped]?.scrollIntoView({ behavior: "smooth", block: "start" });
    onPageChange(clamped);
  };

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11 pointer-coarse:w-11"
          disabled={pageIndex === 0}
          onClick={() => scrollToPage(pageIndex - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft className="size-4" />
        </Button>
        <span className="text-sm" aria-live="polite">
          Page {pageCount === 0 ? 0 : pageIndex + 1} of {pageCount}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11 pointer-coarse:w-11"
          disabled={pageIndex >= pageCount - 1}
          onClick={() => scrollToPage(pageIndex + 1)}
          aria-label="Next page"
        >
          <ChevronRight className="size-4" />
        </Button>
        <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11 pointer-coarse:w-11"
          disabled={zoom <= PDF_ZOOM_MIN}
          onClick={() => setZoom((current) => zoomOut(current))}
          aria-label="Zoom out"
        >
          <ZoomOut className="size-4" />
        </Button>
        <span className="w-12 text-center text-sm" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11 pointer-coarse:w-11"
          disabled={zoom >= PDF_ZOOM_MAX}
          onClick={() => setZoom((current) => zoomIn(current))}
          aria-label="Zoom in"
        >
          <ZoomIn className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
          disabled={zoom === PDF_ZOOM_FIT}
          onClick={() => setZoom(PDF_ZOOM_FIT)}
        >
          Fit width
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
          onClick={() => setRotation((current) => (current + 90) % 360)}
        >
          <RotateCw className="mr-1 size-4" /> Rotate view
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
          onClick={() => downloadBytes(doc.bytes, doc.name)}
        >
          <Download className="mr-1 size-4" /> Download
        </Button>
        {interactive && (
          <span className="text-xs font-medium text-primary">
            Click or drag on the page — the open tool is listening
            {rotation !== 0 ? " (rotate the view back to 0° to place precisely)" : ""}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Scroll to move through the pages — pinch with two fingers (or Ctrl + scroll) to zoom in and
        out, just like zooming a photo.
      </p>
      <div className="relative flex gap-2">
        {pageCount > 1 && (
          <div className="grid max-h-[70vh] w-16 shrink-0 content-start gap-2 overflow-y-auto pr-1 sm:w-24">
            {thumbs.map((thumb, index) => (
              <button
                key={index}
                type="button"
                onClick={() => scrollToPage(index)}
                aria-label={`Go to page ${index + 1}`}
                aria-current={index === pageIndex}
                className={`rounded border p-1 ${
                  index === pageIndex ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                }`}
              >
                <img src={thumb} alt={`Page ${index + 1}`} className="w-full rounded-sm bg-white" />
                <span className="mt-1 block text-center text-[11px] text-muted-foreground">
                  {index + 1}
                </span>
              </button>
            ))}
          </div>
        )}
        <div
          ref={scrollRef}
          role="region"
          aria-label="PDF pages — scroll to move through the document"
          className="max-h-[70vh] flex-1 overflow-auto rounded border bg-muted/40 p-3"
          style={{ touchAction: "pan-x pan-y" }}
        >
          {pages.length > 0 ? (
            <div
              ref={columnRef}
              className="mx-auto grid gap-4"
              style={{
                width: Math.round(
                  Math.min(baseWidth > 0 ? Math.max(baseWidth - 24, 200) : 900, 900) * zoom,
                ),
              }}
            >
              {pages.map((preview, index) => (
                <div
                  key={index}
                  id={`pdf-studio-page-${index}`}
                  data-page-index={index}
                  ref={(element) => {
                    pageRefs.current[index] = element;
                  }}
                  className="grid gap-1"
                >
                  <span className="text-xs text-muted-foreground">
                    Page {index + 1} of {pageCount}
                  </span>
                  <div className="relative">
                    <img
                      src={preview.dataUrl}
                      alt={`Page ${index + 1} of ${doc.name}`}
                      className={`w-full rounded bg-white shadow ${
                        interactive && rotation === 0 ? "cursor-crosshair" : ""
                      }`}
                      style={{
                        transform: rotation ? `rotate(${rotation}deg)` : undefined,
                      }}
                      draggable={false}
                      onMouseDown={(event) => {
                        if (!interactive || rotation !== 0) return;
                        const point = toPdf(event, preview);
                        dragStart.current = { fx: point.fx, fy: point.fy, x: point.x, y: point.y };
                      }}
                      onMouseUp={(event) => {
                        if (!interactive || rotation !== 0) return;
                        const end = toPdf(event, preview);
                        const start = dragStart.current;
                        dragStart.current = null;
                        if (interaction?.onDrag && start) {
                          interaction.onDrag(
                            { x: start.x, y: start.y },
                            { x: end.x, y: end.y },
                            index,
                          );
                        } else if (
                          interaction?.onRect &&
                          start &&
                          (Math.abs(end.fx - start.fx) > 0.02 || Math.abs(end.fy - start.fy) > 0.02)
                        ) {
                          const x = Math.min(start.fx, end.fx) * preview.widthPt;
                          const topFy = Math.min(start.fy, end.fy);
                          const width = Math.abs(end.fx - start.fx) * preview.widthPt;
                          const height = Math.abs(end.fy - start.fy) * preview.heightPt;
                          interaction.onRect(
                            {
                              x,
                              y: preview.heightPt - topFy * preview.heightPt - height,
                              width,
                              height,
                            },
                            index,
                          );
                        } else if (interaction?.onPoint) {
                          interaction.onPoint(end.x, end.y, index);
                        }
                      }}
                    />
                    {rotation === 0 && (
                      <PageOverlays
                        overlays={overlays.filter((overlay) => overlay.page === index)}
                        preview={preview}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : renderError ? (
            <p
              role="alert"
              className="m-3 rounded border border-destructive/40 bg-destructive/10 p-3 text-sm"
            >
              Could not render this PDF: {renderError} — the file may be damaged or
              password-protected.
            </p>
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">Rendering pages…</p>
          )}
        </div>
        {coarsePointer && pages.length > 0 && (
          <div
            className="absolute right-3 bottom-3 z-10 flex items-center gap-1 rounded-full border bg-background/95 p-1 shadow"
            role="group"
            aria-label="Zoom controls (touch)"
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="size-10 rounded-full p-0"
              disabled={zoom <= PDF_ZOOM_MIN}
              onClick={() => setZoom((current) => zoomOut(current))}
              aria-label="Zoom out (touch)"
            >
              <ZoomOut className="size-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="size-10 rounded-full p-0"
              disabled={zoom >= PDF_ZOOM_MAX}
              onClick={() => setZoom((current) => zoomIn(current))}
              aria-label="Zoom in (touch)"
            >
              <ZoomIn className="size-4" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function ExportPanel({ doc }: PanelProps) {
  const { busy, error, run } = useRun();
  const [note, setNote] = useState("");
  const [text, setText] = useState("");
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={!doc || busy}
          onClick={() =>
            run(async () => {
              const images = await exportPdfToImages(doc!.bytes, "png");
              images.forEach((blob, index) =>
                downloadBlob(blob, `${baseName(doc!.name)}-page-${index + 1}.png`),
              );
              setNote(`Exported ${images.length} PNG image(s) — check your downloads.`);
            })
          }
        >
          Export pages as PNG
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!doc || busy}
          onClick={() =>
            run(async () => {
              const images = await exportPdfToImages(doc!.bytes, "jpeg");
              images.forEach((blob, index) =>
                downloadBlob(blob, `${baseName(doc!.name)}-page-${index + 1}.jpg`),
              );
              setNote(`Exported ${images.length} JPG image(s) — check your downloads.`);
            })
          }
        >
          Export pages as JPG
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!doc || busy}
          onClick={() =>
            run(async () => {
              const extracted = await exportPdfToText(doc!.bytes);
              setText(extracted);
              downloadBytes(
                new TextEncoder().encode(extracted),
                `${baseName(doc!.name)}.txt`,
                "text/plain",
              );
              setNote(
                "Exported the text already inside the PDF. For scanned pages with no text, use Scan & OCR.",
              );
            })
          }
        >
          Export text
        </Button>
      </div>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {text && (
        <Label>
          Extracted text (also downloaded as a .txt file)
          <Textarea rows={10} readOnly value={text} />
        </Label>
      )}
    </PanelShell>
  );
}

/** The fonts every PDF reader carries — the style pickers' choices. */
const STANDARD_FONT_OPTIONS: Array<{ value: StandardFonts; label: string }> = [
  { value: StandardFonts.Helvetica, label: "Helvetica" },
  { value: StandardFonts.HelveticaBold, label: "Helvetica Bold" },
  { value: StandardFonts.HelveticaOblique, label: "Helvetica Italic" },
  { value: StandardFonts.HelveticaBoldOblique, label: "Helvetica Bold Italic" },
  { value: StandardFonts.TimesRoman, label: "Times" },
  { value: StandardFonts.TimesRomanBold, label: "Times Bold" },
  { value: StandardFonts.TimesRomanItalic, label: "Times Italic" },
  { value: StandardFonts.TimesRomanBoldItalic, label: "Times Bold Italic" },
  { value: StandardFonts.Courier, label: "Courier" },
  { value: StandardFonts.CourierBold, label: "Courier Bold" },
  { value: StandardFonts.CourierOblique, label: "Courier Italic" },
  { value: StandardFonts.CourierBoldOblique, label: "Courier Bold Italic" },
];

function hexToRgb(hex: string): PdfRgb {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return { r: 0, g: 0, b: 0 };
  const value = parseInt(match[1]!, 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

function rgbToHex(color: PdfRgb): string {
  const part = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

/** Font / size / color pickers shared by Add text and Edit text. */
function TextStyleControls({
  font,
  onFontChange,
  size,
  onSizeChange,
  colorHex,
  onColorChange,
  matchLabel,
}: {
  font: StandardFonts | "";
  onFontChange: (font: StandardFonts | "") => void;
  size: string;
  onSizeChange: (size: string) => void;
  colorHex: string;
  onColorChange: (hex: string) => void;
  matchLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Label className="grow">
        Font
        <select
          className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
          value={font}
          onChange={(event) => onFontChange(event.target.value as StandardFonts | "")}
          aria-label="Font"
        >
          {matchLabel && <option value="">{matchLabel}</option>}
          {STANDARD_FONT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Label>
      <Label>
        Size
        <Input
          type="number"
          className="w-20"
          value={size}
          onChange={(event) => onSizeChange(event.target.value)}
          aria-label="Text size"
        />
      </Label>
      <Label>
        Color
        <Input
          type="color"
          className="w-14 p-1"
          value={colorHex}
          onChange={(event) => onColorChange(event.target.value)}
          aria-label="Text color"
        />
      </Label>
    </div>
  );
}

function EditPanel({ doc, pageIndex, onResult, registerInteraction }: PanelProps) {
  const { busy, error, run } = useRun();
  const [edits, setEdits] = useState<PdfTextEdit[]>([]);
  const [text, setText] = useState("");
  const [size, setSize] = useState("12");
  const [font, setFont] = useState<StandardFonts | "">("");
  const [colorHex, setColorHex] = useState("#1a1f24");
  const [cover, setCover] = useState(false);
  const [pending, setPending] = useState<{ x: number; y: number; page: number } | null>(null);
  const overlays = useMemo<StudioOverlay[]>(
    () => [
      ...edits.map((edit) => {
        const size = edit.size ?? 12;
        return {
          page: edit.page,
          kind: "text" as const,
          x: edit.x,
          y: edit.y,
          width: edit.whiteout?.width ?? edit.text.length * size * 0.55 + 6,
          height: edit.whiteout?.height ?? size * 1.5,
          label: edit.text,
        };
      }),
      ...(pending
        ? [{ page: pending.page, kind: "point" as const, x: pending.x, y: pending.y }]
        : []),
    ],
    [edits, pending],
  );
  useEffect(() => {
    registerInteraction({
      onPoint: (x, y, page) => setPending({ x, y, page }),
      overlays,
    });
    return () => registerInteraction(null);
  }, [registerInteraction, overlays]);
  useEffect(() => {
    setEdits([]);
    setPending(null);
  }, [doc]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        Click on the page in the viewer where the text should go, type it, then add it. Add text
        places NEW text on top of the page (with an optional white cover box) — it does not change
        the words already in the file. To change existing words, use <strong>Edit text</strong>; to
        remove content permanently, use <strong>Redact</strong>.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Label className="grow">
          Text to add
          {pending
            ? ` — page ${pending.page + 1} at (${pending.x.toFixed(0)}, ${pending.y.toFixed(0)})`
            : " — click the page first"}
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Click the page, then type…"
          />
        </Label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={cover}
            onChange={(event) => setCover(event.target.checked)}
          />
          Cover what's underneath
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={!pending || !text.trim()}
          onClick={() => {
            const fontSize = Math.min(48, Math.max(6, Number(size) || 12));
            const edit: PdfTextEdit = {
              page: pending!.page,
              x: pending!.x,
              y: pending!.y,
              text: text.trim(),
              size: fontSize,
              font: font || StandardFonts.Helvetica,
              color: hexToRgb(colorHex),
            };
            if (cover) {
              edit.whiteout = {
                width: text.trim().length * fontSize * 0.55 + 6,
                height: fontSize * 1.5,
              };
            }
            setEdits((current) => [...current, edit]);
            setText("");
          }}
        >
          Add text
        </Button>
      </div>
      <TextStyleControls
        font={font}
        onFontChange={setFont}
        size={size}
        onSizeChange={setSize}
        colorHex={colorHex}
        onColorChange={setColorHex}
        matchLabel="Helvetica (default)"
      />
      {edits.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {edits.length} edit(s) queued:{" "}
          {edits.map((edit) => `"${edit.text}" (p.${edit.page + 1})`).join(", ")}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          disabled={busy || edits.length === 0}
          onClick={() =>
            run(async () => {
              const bytes = await editPdfText(doc!.bytes, edits);
              onResult({ bytes, name: `${baseName(doc!.name)}-edited.pdf` });
            })
          }
        >
          Apply edits
        </Button>
        <span className="self-center text-xs text-muted-foreground">
          Currently viewing page {pageIndex + 1}
        </span>
      </div>
    </PanelShell>
  );
}

function ViewPanel({ doc, pageCount, onSelectTool }: PanelProps) {
  return (
    <PanelShell error="" needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        You're just looking. Scrolling, zooming and turning the view never change the file — the PDF
        only changes when you pick a tool below and save from it.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => onSelectTool("edittext")}>
          Edit text in this PDF
        </Button>
        <Button type="button" variant="outline" onClick={() => onSelectTool("sign")}>
          Fill in &amp; sign
        </Button>
        <Button type="button" variant="outline" onClick={() => onSelectTool("elements")}>
          Move &amp; add elements
        </Button>
        <Button type="button" variant="outline" onClick={() => onSelectTool("redact")}>
          Remove content for good
        </Button>
      </div>
      {doc && (
        <p className="text-xs text-muted-foreground">
          {doc.name} · {pageCount} page{pageCount === 1 ? "" : "s"} · Pinch with two fingers to
          zoom, or use the + / − buttons. Download (above the pages) saves a copy.
        </p>
      )}
    </PanelShell>
  );
}

/** Hit test: the last line whose box contains the point wins. */
function lineAtPoint(lines: PdfTextLine[], x: number, y: number): PdfTextLine | null {
  let best: PdfTextLine | null = null;
  for (const line of lines) {
    const top = line.y + line.size * 1.1;
    const bottom = line.y - line.size * 0.35;
    if (x >= line.x - 2 && x <= line.x + line.width + 2 && y >= bottom && y <= top) best = line;
  }
  return best;
}

function EditTextPanel({ doc, pageIndex, openDoc, registerInteraction, onSelectTool }: PanelProps) {
  const { busy, error, run } = useRun();
  const [extraction, setExtraction] = useState<PdfTextExtraction | null>(null);
  const [extractError, setExtractError] = useState("");
  const [selection, setSelection] = useState<{
    line: PdfTextLine;
    pageLines: PdfTextLine[];
  } | null>(null);
  const [draft, setDraft] = useState("");
  const [font, setFont] = useState<StandardFonts | "">("");
  const [size, setSize] = useState("12");
  const [colorHex, setColorHex] = useState("#000000");
  const [matchedFont, setMatchedFont] = useState<string | null>(null);
  const [coverWarning, setCoverWarning] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{ x: number; y: number } | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setSelection(null);
    setMoveTarget(null);
    setExtraction(null);
    setExtractError("");
    if (!doc) return;
    let cancelled = false;
    extractPdfTextLines(doc.bytes)
      .then((result) => {
        if (!cancelled) setExtraction(result);
      })
      .catch((caught) => {
        if (!cancelled) {
          setExtractError(
            caught instanceof Error ? caught.message : "The text in this PDF could not be read.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [doc]);

  const pageLines = useMemo(
    () => extraction?.lines.filter((line) => line.page === pageIndex) ?? [],
    [extraction, pageIndex],
  );
  const pageInfo = extraction?.pages[pageIndex];

  const selectLine = useCallback(
    (line: PdfTextLine | null) => {
      setMoveTarget(null);
      if (!line || !doc || !extraction) {
        setSelection(null);
        return;
      }
      const linesForPage = extraction.lines.filter((entry) => entry.page === line.page);
      setSelection({ line, pageLines: linesForPage });
      setDraft(line.text);
      setCoverWarning(false);
      setMatchedFont(null);
      void getPdfLineStyle(doc.bytes, line.page, line, linesForPage).then((style) => {
        if (!style) {
          setCoverWarning(true);
          return;
        }
        setMatchedFont(style.fontName);
        setFont(style.standardFont ?? "");
        setSize(String(Math.round(style.size)));
        setColorHex(rgbToHex(style.color));
      });
    },
    [doc, extraction],
  );

  const overlays = useMemo<StudioOverlay[]>(() => {
    const list: StudioOverlay[] = pageLines.map((line) => ({
      page: line.page,
      kind: "line" as const,
      x: line.x,
      y: line.y - line.size * 0.3,
      width: line.width,
      height: line.size * 1.35,
      selected: selection?.line.id === line.id,
    }));
    if (selection && selection.line.page !== pageIndex) {
      list.push({
        page: selection.line.page,
        kind: "line" as const,
        x: selection.line.x,
        y: selection.line.y - selection.line.size * 0.3,
        width: selection.line.width,
        height: selection.line.size * 1.35,
        selected: true,
      });
    }
    if (selection && moveTarget) {
      list.push({
        page: selection.line.page,
        kind: "text" as const,
        x: moveTarget.x,
        y: moveTarget.y,
        width: Math.max(selection.line.width, draft.length * (Number(size) || 12) * 0.55),
        height: (Number(size) || 12) * 1.5,
        label: draft,
      });
    }
    return list;
  }, [pageLines, selection, pageIndex, moveTarget, draft, size]);

  useEffect(() => {
    registerInteraction({
      onDrag: (start, end, page) => {
        if (!extraction) return;
        const linesForPage = extraction.lines.filter((line) => line.page === page);
        const moved = Math.hypot(end.x - start.x, end.y - start.y) > 4;
        const hit = lineAtPoint(linesForPage, start.x, start.y);
        if (selection && moved && hit?.id === selection.line.id) {
          setMoveTarget({
            x: Math.max(0, selection.line.x + (end.x - start.x)),
            y: Math.max(0, selection.line.y + (end.y - start.y)),
          });
          return;
        }
        if (hit) selectLine(hit);
      },
      overlays,
    });
    return () => registerInteraction(null);
  }, [registerInteraction, overlays, extraction, selection, selectLine]);

  const save = (text: string) => {
    if (!doc || !selection) return;
    run(async () => {
      const result = await replacePdfTextLine(
        doc.bytes,
        selection.line.page,
        selection.line,
        selection.pageLines,
        text,
        {
          // Omit unset overrides: the replacer defaults each one
          // (exactOptionalPropertyTypes rejects explicit undefined).
          ...(font ? { font } : {}),
          size: Math.min(72, Math.max(4, Number(size) || selection.line.size)),
          color: hexToRgb(colorHex),
          ...(moveTarget ? { x: moveTarget.x, y: moveTarget.y } : {}),
        },
      );
      openDoc({ bytes: result.bytes, name: doc.name });
      setSelection(null);
      setMoveTarget(null);
      setNotice(
        result.method === "stream"
          ? result.fontSubstituted
            ? "Saved into the file: the old words were removed and the new text drawn as real text in a close-matching standard font — the original font isn't one that can be reused."
            : "Saved into the file: the old words were removed and replaced with real text in the matching font, size and color."
          : "Saved — but this line could not be removed directly, so it was covered with a white box and the new text drawn over it. The old words may still sit hidden in the file's text layer under the box.",
      );
      toast.success("Text saved into the PDF");
    });
  };

  if (doc && !extraction && !extractError) {
    return (
      <PanelShell error={error} needsDoc doc={doc}>
        <p className="text-sm text-muted-foreground">Reading the words in this PDF…</p>
      </PanelShell>
    );
  }
  return (
    <PanelShell error={error || extractError} needsDoc doc={doc}>
      {extraction && extraction.lines.length === 0 ? (
        <div className="grid gap-2">
          <p className="text-sm">
            This PDF has no text layer — every page is a picture (a scan or a photo), so there are
            no words inside the file to edit.
          </p>
          <p className="text-sm text-muted-foreground">
            You can still type over the page with Add text, or run Scan &amp; OCR first to make a
            searchable copy.
          </p>
          <div>
            <Button type="button" variant="outline" onClick={() => onSelectTool("edit")}>
              Type over it with Add text
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Tap a line on the page — or pick it from the list — then change its words and save. The
            change is written into the file itself: the old words come out and the new words are
            real text, not a picture pasted on top. Drag a selected line on the page to move it.
          </p>
          {pageInfo && pageInfo.rotation !== 0 && (
            <p className="text-sm text-muted-foreground">
              This page is turned {pageInfo.rotation}°, so its text can't be edited in place yet —
              use Organize pages to turn it upright first.
            </p>
          )}
          {pageLines.length === 0 && extraction && (
            <p className="text-sm text-muted-foreground">
              Page {pageIndex + 1} has no editable text. Scroll to a page with words and its lines
              appear here.
            </p>
          )}
          {pageLines.length > 0 && (
            <div className="grid max-h-44 content-start gap-1 overflow-y-auto" role="list">
              {pageLines.map((line) => (
                <button
                  key={line.id}
                  type="button"
                  onClick={() => selectLine(line)}
                  aria-label={`Edit line: ${line.text}`}
                  aria-pressed={selection?.line.id === line.id}
                  className={`truncate rounded border px-2 py-1.5 text-left text-sm ${
                    selection?.line.id === line.id
                      ? "border-primary bg-primary/5"
                      : "hover:bg-muted/50"
                  }`}
                >
                  {line.text || "(blank line)"}
                </button>
              ))}
            </div>
          )}
          {selection && (
            <div className="grid gap-2 rounded border p-3">
              <Label>
                Line on page {selection.line.page + 1}
                <Input
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  aria-label="Line text"
                />
              </Label>
              <TextStyleControls
                font={font}
                onFontChange={setFont}
                size={size}
                onSizeChange={setSize}
                colorHex={colorHex}
                onColorChange={setColorHex}
                matchLabel={
                  matchedFont
                    ? `Keep the line's own font (${matchedFont})`
                    : "Keep the line's own font"
                }
              />
              {coverWarning && (
                <p className="text-sm text-muted-foreground">
                  This line's words are locked into the page in a way that can't be taken out
                  directly. Saving covers the line with a white box and types over it — the old
                  words stay hidden in the file underneath.
                </p>
              )}
              {moveTarget && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  The line will move to the spot you dragged it to when you save.
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setMoveTarget(null)}
                  >
                    Undo move
                  </Button>
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={busy} onClick={() => save(draft)}>
                  Save change into the PDF
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => save("")}>
                  Delete this line
                </Button>
              </div>
            </div>
          )}
          {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
        </>
      )}
    </PanelShell>
  );
}

/** Convert any picked image file into embeddable PNG/JPEG bytes. */
async function prepareImageFile(
  file: File,
): Promise<{ bytes: Uint8Array; kind: "png" | "jpg"; name: string; aspect: number }> {
  const lower = file.name.toLowerCase();
  const bitmap = await createImageBitmap(file);
  const aspect = bitmap.width / Math.max(1, bitmap.height);
  if (lower.endsWith(".png") || file.type === "image/png") {
    bitmap.close();
    return { bytes: await fileBytes(file), kind: "png", name: file.name, aspect };
  }
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg") || file.type === "image/jpeg") {
    bitmap.close();
    return { bytes: await fileBytes(file), kind: "jpg", name: file.name, aspect };
  }
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not read that image.");
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((result) => resolve(result), "image/png"),
  );
  if (!blob) throw new Error("This browser could not convert that image.");
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    kind: "png",
    name: file.name,
    aspect,
  };
}

/** The company logo bundled with the CRM, converted to PNG bytes. */
async function loadCompanyLogo(): Promise<{ bytes: Uint8Array; aspect: number }> {
  const response = await fetch(logoMark);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The company logo could not be prepared.");
  context.drawImage(bitmap, 0, 0);
  const aspect = bitmap.width / Math.max(1, bitmap.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((result) => resolve(result), "image/png"),
  );
  if (!blob) throw new Error("The company logo could not be prepared.");
  return { bytes: new Uint8Array(await blob.arrayBuffer()), aspect };
}

const BOX_COLORS = ["#ffffff", "#fde047", "#ef4444", "#3b82f6", "#22c55e", "#111111"];

function ElementsPanel({ doc, pageIndex, openDoc, registerInteraction }: PanelProps) {
  const { busy, error, run } = useRun();
  const [placements, setPlacements] = useState<PdfImagePlacement[]>([]);
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingAdd, setPendingAdd] = useState<{
    bytes: Uint8Array;
    kind: "png" | "jpg";
    name: string;
    aspect: number;
  } | null>(null);
  const [rectMode, setRectMode] = useState(false);
  const [boxColor, setBoxColor] = useState("#fde047");
  const [scalePct, setScalePct] = useState("100");
  const [notice, setNotice] = useState("");
  const imageInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSelectedId(null);
    setPendingAdd(null);
    setRectMode(false);
    if (!doc) {
      setPlacements([]);
      return;
    }
    let cancelled = false;
    detectPdfImages(doc.bytes, pageIndex)
      .then((found) => {
        if (!cancelled) setPlacements(found);
      })
      .catch(() => {
        if (!cancelled) setPlacements([]);
      });
    renderPagePreview(doc.bytes, pageIndex, 40)
      .then((preview) => {
        if (!cancelled) setPageSize({ width: preview.widthPt, height: preview.heightPt });
      })
      .catch(() => {
        if (!cancelled) setPageSize(null);
      });
    return () => {
      cancelled = true;
    };
  }, [doc, pageIndex]);

  const selected = placements.find((placement) => placement.id === selectedId) ?? null;

  // useRun hands back a fresh `run` on every render; routing it
  // through a ref keeps the interaction registration below from
  // re-registering (and re-rendering the studio) in a loop.
  const runRef = useRef(run);
  runRef.current = run;

  const moveImage = useCallback(
    (
      placement: PdfImagePlacement,
      rect: { x: number; y: number; width: number; height: number },
    ) => {
      if (!doc) return;
      runRef.current(async () => {
        const extracted = await extractPdfImage(doc.bytes, placement);
        if (!extracted) {
          setNotice(
            "That picture couldn't be lifted out of the file cleanly, so it can't be moved — you can still delete it, or cover it with a color box.",
          );
          return;
        }
        let image: { kind: "png" | "jpg"; bytes: Uint8Array };
        if (extracted.kind === "jpg") {
          image = { kind: "jpg", bytes: extracted.bytes };
        } else {
          const png = await imageSamplesToPng(
            extracted.samples,
            extracted.width,
            extracted.height,
            extracted.colorSpace,
          );
          if (!png) {
            setNotice(
              "That picture couldn't be lifted out of the file cleanly, so it can't be moved — you can still delete it, or cover it with a color box.",
            );
            return;
          }
          image = { kind: "png", bytes: png };
        }
        const bytes = await movePdfImage(doc.bytes, placement, image, rect);
        openDoc({ bytes, name: doc.name });
        setNotice("Picture moved and saved into the file.");
        toast.success("Picture moved");
      });
    },
    [doc, openDoc],
  );

  const overlays = useMemo<StudioOverlay[]>(
    () =>
      placements.map((placement) => ({
        page: placement.page,
        kind: "image" as const,
        x: placement.x,
        y: placement.y,
        width: placement.width,
        height: placement.height,
        label: placement.id === selectedId ? "Selected — drag to move" : "Picture",
      })),
    [placements, selectedId],
  );

  useEffect(() => {
    registerInteraction({
      onDrag: (start, end, page) => {
        if (!doc || page !== pageIndex) return;
        const rect = {
          x: Math.min(start.x, end.x),
          y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x),
          height: Math.abs(end.y - start.y),
        };
        const dragged = rect.width > 4 || rect.height > 4;
        if (pendingAdd) {
          const width = dragged ? Math.max(20, rect.width) : 170;
          const height = width / pendingAdd.aspect;
          const target = dragged
            ? { x: rect.x, y: rect.y + rect.height - height, width, height }
            : {
                x: Math.max(0, start.x - width / 2),
                y: Math.max(0, start.y - height / 2),
                width,
                height,
              };
          const adding = pendingAdd;
          runRef.current(async () => {
            const bytes = await addPdfImage(
              doc.bytes,
              page,
              { kind: adding.kind, bytes: adding.bytes },
              target,
            );
            openDoc({ bytes, name: doc.name });
            setPendingAdd(null);
            setNotice(`Added ${adding.name} on page ${page + 1} and saved it into the file.`);
            toast.success("Picture added");
          });
          return;
        }
        if (rectMode) {
          if (!dragged) return;
          runRef.current(async () => {
            const bytes = await addPdfRect(doc.bytes, page, rect, hexToRgb(boxColor));
            openDoc({ bytes, name: doc.name });
            setRectMode(false);
            setNotice("Color box drawn on the page and saved into the file.");
          });
          return;
        }
        const hit = [...placements]
          .reverse()
          .find(
            (placement) =>
              start.x >= placement.x &&
              start.x <= placement.x + placement.width &&
              start.y >= placement.y &&
              start.y <= placement.y + placement.height,
          );
        if (!hit) {
          setSelectedId(null);
          return;
        }
        if (dragged && selectedId === hit.id && !hit.rotated) {
          moveImage(hit, {
            x: hit.x + (end.x - start.x),
            y: hit.y + (end.y - start.y),
            width: hit.width,
            height: hit.height,
          });
          return;
        }
        setSelectedId(hit.id);
      },
      overlays,
    });
    return () => registerInteraction(null);
  }, [
    registerInteraction,
    overlays,
    doc,
    pageIndex,
    pendingAdd,
    rectMode,
    boxColor,
    placements,
    selectedId,
    moveImage,
    openDoc,
  ]);

  const fullPagePicture =
    selected &&
    pageSize &&
    selected.width >= pageSize.width * 0.9 &&
    selected.height >= pageSize.height * 0.9;

  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        Working on page {pageIndex + 1}. Tap a picture on the page to select it, then drag it to
        move it. Pictures placed inside the file's own building blocks (like a scanned page's
        background) can't be picked up here.
      </p>
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          run(async () => {
            const prepared = await prepareImageFile(file);
            setPendingAdd(prepared);
            setRectMode(false);
            setNotice(
              `Ready to place ${prepared.name} — drag a box on page ${pageIndex + 1}, or tap where it should go.`,
            );
          });
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => imageInput.current?.click()}
        >
          <ImagePlus className="mr-2 size-4" /> Add a picture
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const logo = await loadCompanyLogo();
              setPendingAdd({
                bytes: logo.bytes,
                kind: "png",
                name: "the company logo",
                aspect: logo.aspect,
              });
              setRectMode(false);
              setNotice(
                `Ready to place the company logo — drag a box on page ${pageIndex + 1}, or tap where it should go.`,
              );
            })
          }
        >
          Add company logo
        </Button>
        <Button
          type="button"
          variant={rectMode ? "default" : "outline"}
          disabled={busy}
          onClick={() => {
            setRectMode((current) => !current);
            setPendingAdd(null);
          }}
        >
          <Square className="mr-2 size-4" /> Add a color box
        </Button>
      </div>
      {rectMode && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">
            Box color — then drag a box on the page:
          </span>
          {BOX_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Box color ${color}`}
              aria-pressed={boxColor === color}
              onClick={() => setBoxColor(color)}
              className={`size-7 rounded-full border-2 ${boxColor === color ? "border-primary" : "border-border"}`}
              style={{ backgroundColor: color }}
            />
          ))}
          <Input
            type="color"
            className="w-14 p-1"
            value={boxColor}
            onChange={(event) => setBoxColor(event.target.value)}
            aria-label="Custom box color"
          />
        </div>
      )}
      {pendingAdd && (
        <p className="text-sm text-muted-foreground">
          Placing {pendingAdd.name}: drag on page {pageIndex + 1} to size it, or tap to drop it at a
          standard size.{" "}
          <Button type="button" variant="ghost" size="sm" onClick={() => setPendingAdd(null)}>
            Cancel
          </Button>
        </p>
      )}
      {placements.length > 0 && (
        <div className="grid gap-1">
          <span className="text-sm font-medium">Pictures on page {pageIndex + 1}</span>
          {placements.map((placement, index) => (
            <button
              key={placement.id}
              type="button"
              onClick={() => setSelectedId(placement.id)}
              aria-pressed={selectedId === placement.id}
              className={`rounded border px-2 py-1.5 text-left text-sm ${
                selectedId === placement.id ? "border-primary bg-primary/5" : "hover:bg-muted/50"
              }`}
            >
              Picture {index + 1} — {Math.round(placement.width)} × {Math.round(placement.height)}{" "}
              pt
              {placement.pixelWidth > 0
                ? ` (${placement.pixelWidth} × ${placement.pixelHeight} px)`
                : ""}
            </button>
          ))}
        </div>
      )}
      {placements.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No pictures sit directly on page {pageIndex + 1}.
        </p>
      )}
      {selected && (
        <div className="grid gap-2 rounded border p-3">
          <span className="text-sm font-medium">Selected picture</span>
          {fullPagePicture && (
            <p className="text-sm text-muted-foreground">
              This picture IS the whole page — the page is a scan or photo. Moving or deleting it
              moves or removes the page's entire picture; there is no separate text underneath to
              edit.
            </p>
          )}
          {selected.rotated ? (
            <p className="text-sm text-muted-foreground">
              This picture sits at an angle — it can be deleted here, but not moved or resized.
            </p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <Label>
                Size (%)
                <Input
                  type="number"
                  className="w-20"
                  value={scalePct}
                  onChange={(event) => setScalePct(event.target.value)}
                  aria-label="Picture size percent"
                />
              </Label>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  const factor = Math.min(4, Math.max(0.1, (Number(scalePct) || 100) / 100));
                  moveImage(selected, {
                    x: selected.x,
                    y: selected.y,
                    width: selected.width * factor,
                    height: selected.height * factor,
                  });
                }}
              >
                Resize picture
              </Button>
            </div>
          )}
          <div>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  try {
                    const bytes = await removePdfImage(doc!.bytes, selected);
                    openDoc({ bytes, name: doc!.name });
                    setNotice("Picture removed — it is out of the file, not just hidden.");
                    toast.success("Picture removed");
                  } catch {
                    const bytes = await addPdfRect(
                      doc!.bytes,
                      selected.page,
                      {
                        x: selected.x,
                        y: selected.y,
                        width: selected.width,
                        height: selected.height,
                      },
                      { r: 1, g: 1, b: 1 },
                    );
                    openDoc({ bytes, name: doc!.name });
                    setNotice(
                      "That picture's placement couldn't be taken out directly, so it was covered with a white box. It no longer shows, but its data stays in the file — Redact removes content permanently.",
                    );
                  }
                })
              }
            >
              Delete picture
            </Button>
          </div>
        </div>
      )}
      {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
    </PanelShell>
  );
}

function CreatePanel({ onResult }: PanelProps) {
  const { busy, error, run } = useRun();
  const [mode, setMode] = useState<"text" | "images">("text");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [images, setImages] = useState<
    Array<{ bytes: Uint8Array; kind: "png" | "jpg"; name: string }>
  >([]);
  return (
    <PanelShell error={error} doc={null}>
      <div className="flex gap-2">
        <Button
          type="button"
          variant={mode === "text" ? "default" : "outline"}
          onClick={() => setMode("text")}
        >
          From text
        </Button>
        <Button
          type="button"
          variant={mode === "images" ? "default" : "outline"}
          onClick={() => setMode("images")}
        >
          From photos / images
        </Button>
      </div>
      {mode === "text" ? (
        <div className="grid gap-2">
          <Label>
            Title
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Document title"
            />
          </Label>
          <Label>
            Text
            <Textarea
              rows={10}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Type or paste the document text…"
            />
          </Label>
          <Button
            type="button"
            disabled={busy || !body.trim()}
            onClick={() =>
              run(async () => {
                const bytes = await createPdfFromText(title, body);
                onResult({ bytes, name: `${title.trim() || "document"}.pdf` });
              })
            }
          >
            Create PDF
          </Button>
        </div>
      ) : (
        <div className="grid gap-2">
          <Input
            type="file"
            accept="image/png,image/jpeg"
            multiple
            className="max-w-sm"
            onChange={async (event) => {
              const files = [...(event.target.files ?? [])];
              const loaded = await Promise.all(
                files.map(async (file) => ({
                  bytes: await fileBytes(file),
                  kind: (file.type === "image/png" ? "png" : "jpg") as "png" | "jpg",
                  name: file.name,
                })),
              );
              setImages((current) => [...current, ...loaded]);
            }}
          />
          {images.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {images.length} image(s): {images.map((image) => image.name).join(", ")}
            </p>
          )}
          <Button
            type="button"
            disabled={busy || images.length === 0}
            onClick={() =>
              run(async () => {
                const bytes = await createPdfFromImages(images);
                onResult({ bytes, name: "images.pdf" });
              })
            }
          >
            Create PDF from images
          </Button>
        </div>
      )}
    </PanelShell>
  );
}

function CombinePanel({ onResult }: PanelProps) {
  const { busy, error, run } = useRun();
  const [files, setFiles] = useState<StudioDoc[]>([]);
  return (
    <PanelShell error={error} doc={null}>
      <Input
        type="file"
        accept="application/pdf"
        multiple
        className="max-w-sm"
        onChange={async (event) => {
          const selected = [...(event.target.files ?? [])];
          const loaded = await Promise.all(
            selected.map(async (file) => ({ bytes: await fileBytes(file), name: file.name })),
          );
          setFiles((current) => [...current, ...loaded]);
        }}
      />
      {files.length > 0 && (
        <ol className="grid gap-1 text-sm">
          {files.map((file, index) => (
            <li key={`${file.name}-${index}`} className="flex items-center gap-2">
              <span>
                {index + 1}. {file.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ol>
      )}
      <Button
        type="button"
        disabled={busy || files.length < 2}
        onClick={() =>
          run(async () => {
            const bytes = await combinePdfs(files.map((file) => file.bytes));
            onResult({ bytes, name: "combined.pdf" });
          })
        }
      >
        Combine into one PDF
      </Button>
    </PanelShell>
  );
}

function OrganizePanel({ doc, pageCount, thumbs, onResult }: PanelProps) {
  const { busy, error, run } = useRun();
  const [order, setOrder] = useState<number[]>([]);
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  useEffect(() => {
    setOrder(Array.from({ length: pageCount }, (_, i) => i));
    setRotations({});
  }, [doc, pageCount]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        Drag pages to reorder them. Use the buttons on a page to rotate it, pull it out as its own
        PDF, or delete it. Then apply the new order.
      </p>
      {doc && order.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {order.map((sourceIndex, position) => (
            <div
              key={`${sourceIndex}-${position}`}
              draggable
              onDragStart={() => setDragIndex(position)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (dragIndex === null || dragIndex === position) return;
                setOrder((current) => {
                  const next = [...current];
                  const [moved] = next.splice(dragIndex, 1);
                  next.splice(position, 0, moved!);
                  return next;
                });
                setDragIndex(null);
              }}
              className="grid gap-1 rounded border bg-background p-2"
            >
              {thumbs[sourceIndex] ? (
                <img
                  src={thumbs[sourceIndex]}
                  alt={`Page ${sourceIndex + 1}`}
                  className="w-full rounded-sm bg-white"
                  style={{
                    transform: rotations[sourceIndex]
                      ? `rotate(${rotations[sourceIndex]}deg)`
                      : undefined,
                  }}
                />
              ) : (
                <div className="grid aspect-[3/4] place-items-center rounded-sm bg-muted text-xs">
                  Page {sourceIndex + 1}
                </div>
              )}
              <span className="text-center text-xs text-muted-foreground">
                New p.{position + 1} · was p.{sourceIndex + 1}
                {rotations[sourceIndex] ? ` · ${rotations[sourceIndex]}°` : ""}
              </span>
              <div className="flex justify-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setRotations((current) => ({
                      ...current,
                      [sourceIndex]: ((current[sourceIndex] ?? 0) + 90) % 360,
                    }))
                  }
                >
                  Rotate
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    run(async () => {
                      const bytes = await organizePages(doc.bytes, [sourceIndex]);
                      downloadBytes(bytes, `${baseName(doc.name)}-page-${sourceIndex + 1}.pdf`);
                    })
                  }
                >
                  Extract
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={order.length <= 1}
                  onClick={() => setOrder((current) => current.filter((_, i) => i !== position))}
                >
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Button
        type="button"
        disabled={busy || !doc || order.length === 0}
        onClick={() =>
          run(async () => {
            const bytes = await organizePages(doc!.bytes, order, rotations);
            onResult({ bytes, name: `${baseName(doc!.name)}-organized.pdf` });
          })
        }
      >
        Apply page order
      </Button>
    </PanelShell>
  );
}

function CommentsPanel({ doc, onResult, registerInteraction }: PanelProps) {
  const { busy, error, run } = useRun();
  const [comments, setComments] = useState<PdfComment[]>([]);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<{ x: number; y: number; page: number } | null>(null);
  const overlays = useMemo<StudioOverlay[]>(
    () => [
      ...comments.map((comment, index) => ({
        page: comment.page,
        kind: "comment" as const,
        x: comment.x,
        y: comment.y,
        width: 16,
        height: 16,
        label: comment.text,
        index: index + 1,
      })),
      ...(pending
        ? [{ page: pending.page, kind: "point" as const, x: pending.x, y: pending.y }]
        : []),
    ],
    [comments, pending],
  );
  useEffect(() => {
    registerInteraction({
      onPoint: (x, y, page) => setPending({ x, y, page }),
      overlays,
    });
    return () => registerInteraction(null);
  }, [registerInteraction, overlays]);
  useEffect(() => {
    setComments([]);
    setPending(null);
  }, [doc]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        Click in the viewer where the note belongs, write the comment, and add it. Each comment
        becomes a numbered yellow marker on the page plus a comments page at the end, so the notes
        are visible in any PDF viewer.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Label className="grow">
          Comment{pending ? ` — page ${pending.page + 1}` : " — click the page first"}
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Click the page, then write the note…"
          />
        </Label>
        <Button
          type="button"
          variant="outline"
          disabled={!pending || !text.trim()}
          onClick={() => {
            setComments((current) => [
              ...current,
              {
                page: pending!.page,
                x: pending!.x,
                y: pending!.y,
                text: text.trim(),
                author: "Roofer Masters",
              },
            ]);
            setText("");
          }}
        >
          Add comment
        </Button>
      </div>
      {comments.length > 0 && (
        <ol className="grid gap-1 text-sm">
          {comments.map((comment, index) => (
            <li key={index}>
              {index + 1}. (page {comment.page + 1}) {comment.text}
            </li>
          ))}
        </ol>
      )}
      <Button
        type="button"
        disabled={busy || comments.length === 0}
        onClick={() =>
          run(async () => {
            const bytes = await addComments(doc!.bytes, comments);
            onResult({ bytes, name: `${baseName(doc!.name)}-commented.pdf` });
          })
        }
      >
        Add comments to PDF
      </Button>
    </PanelShell>
  );
}

function OcrPanel({ doc, onResult, openDoc }: PanelProps) {
  const { busy, error, run } = useRun();
  const [progress, setProgress] = useState("");
  const [text, setText] = useState("");
  return (
    <PanelShell error={error} doc={doc}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={busy || !doc}
          onClick={() =>
            run(async () => {
              const outcome = await ocrPdfToSearchable(doc!.bytes, {
                onProgress: (page, total) => setProgress(`Reading page ${page} of ${total}…`),
              });
              setProgress("");
              setText(outcome.text);
              onResult({ bytes: outcome.bytes, name: `${baseName(doc!.name)}-searchable.pdf` });
            })
          }
        >
          {busy ? progress || "Running OCR…" : "Run OCR on the open PDF"}
        </Button>
        <span className="text-sm text-muted-foreground">or start from a photo of a document:</span>
        <Input
          type="file"
          accept="image/png,image/jpeg"
          className="max-w-xs"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            const bytes = await fileBytes(file);
            const kind = file.name.toLowerCase().endsWith(".png") ? "png" : "jpg";
            const pdfBytes = await createPdfFromImages([{ bytes, kind }]);
            openDoc({ bytes: pdfBytes, name: `${baseName(file.name)}.pdf` });
            toast.success("Photo opened as a PDF — now run OCR on it.");
          }}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        Works on scanned PDFs and photos of documents. Recognition runs in your browser (free); the
        first run downloads the English language pack. The result keeps the page images and adds an
        invisible text layer, so the PDF becomes searchable and copyable.
      </p>
      {text && (
        <Label>
          Recognized text
          <Textarea rows={8} readOnly value={text} />
        </Label>
      )}
    </PanelShell>
  );
}

function ProtectPanel({ doc, onResult }: PanelProps) {
  const { busy, error, run } = useRun();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [encrypted, setEncrypted] = useState<boolean | null>(null);
  useEffect(() => {
    setEncrypted(null);
    if (!doc) return;
    let cancelled = false;
    isPdfEncrypted(doc.bytes)
      .then((value) => {
        if (!cancelled) setEncrypted(value);
      })
      .catch(() => {
        if (!cancelled) setEncrypted(null);
      });
    return () => {
      cancelled = true;
    };
  }, [doc]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      {encrypted !== null && (
        <p className="text-sm text-muted-foreground">
          The open PDF is {encrypted ? "already password-protected." : "not password-protected."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Label>
          Password to open
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Label>
        <Label>
          Confirm password
          <Input
            type="password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </Label>
      </div>
      <Button
        type="button"
        disabled={busy || !doc || !password || password !== confirm}
        onClick={() =>
          run(async () => {
            const bytes = await protectPdf(doc!.bytes, password);
            onResult({ bytes, name: `${baseName(doc!.name)}-protected.pdf` });
          })
        }
      >
        Protect with AES-256 password
      </Button>
      <p className="text-sm text-muted-foreground">
        Real AES-256 encryption: the file cannot be opened without the password, and copying and
        editing are disabled. Keep the password somewhere safe — it cannot be recovered from the
        file.
      </p>
    </PanelShell>
  );
}

function RedactPanel({ doc, onResult, registerInteraction }: PanelProps) {
  const { busy, error, run } = useRun();
  const [rects, setRects] = useState<RedactionRect[]>([]);
  const overlays = useMemo<StudioOverlay[]>(
    () =>
      rects.map((rect) => ({
        page: rect.page,
        kind: "rect" as const,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        label: "Redact",
      })),
    [rects],
  );
  useEffect(() => {
    registerInteraction({
      onRect: (rect, page) => setRects((current) => [...current, { page, ...rect }]),
      overlays,
    });
    return () => registerInteraction(null);
  }, [registerInteraction, overlays]);
  useEffect(() => {
    setRects([]);
  }, [doc]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        Drag a box in the viewer over anything that must be removed — a price, an address, a
        signature. Repeat on any page, then redact.
      </p>
      {rects.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            {rects.length} redaction box(es): {rects.map((rect) => `p.${rect.page + 1}`).join(", ")}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setRects([])}>
            Clear all
          </Button>
        </div>
      )}
      <Button
        type="button"
        disabled={busy || rects.length === 0}
        onClick={() =>
          run(async () => {
            const bytes = await rasterizePdf(doc!.bytes, {
              dpi: 200,
              quality: 0.9,
              redactions: rects,
            });
            onResult({ bytes, name: `${baseName(doc!.name)}-redacted.pdf` });
          })
        }
      >
        Redact permanently
      </Button>
      <p className="text-sm text-muted-foreground">
        Redaction rebuilds every page as an image with the boxes burned in — the covered content is
        gone from the file, not just hidden. Text in the result is no longer selectable.
      </p>
    </PanelShell>
  );
}

function CompressPanel({ doc, onResult }: PanelProps) {
  const { busy, error, run } = useRun();
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      {doc && (
        <p className="text-sm text-muted-foreground">
          Current size: {(doc.bytes.length / 1024).toFixed(0)} KB
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={busy || !doc}
          onClick={() =>
            run(async () => {
              const bytes = await rasterizePdf(doc!.bytes, { dpi: 150, quality: 0.8 });
              onResult({ bytes, name: `${baseName(doc!.name)}-compressed.pdf` });
            })
          }
        >
          Strong compression (150 dpi images)
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !doc}
          onClick={() =>
            run(async () => {
              const bytes = await rasterizePdf(doc!.bytes, { dpi: 100, quality: 0.7 });
              onResult({ bytes, name: `${baseName(doc!.name)}-smallest.pdf` });
            })
          }
        >
          Smallest size (100 dpi)
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !doc}
          onClick={() =>
            run(async () => {
              const bytes = await compressPdfLossless(doc!.bytes);
              onResult({ bytes, name: `${baseName(doc!.name)}-optimized.pdf` });
            })
          }
        >
          Lossless (keeps selectable text)
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Image modes rebuild pages as photos — best for scanned or photo-heavy PDFs, and the file
        usually gets much smaller. Lossless keeps the original text and vector content and only
        rebuilds the file structure, so the savings are smaller.
      </p>
    </PanelShell>
  );
}

function FormPanel({ doc, onResult, registerInteraction }: PanelProps) {
  const { busy, error, run } = useRun();
  const [fields, setFields] = useState<FormFieldSpec[]>([]);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<FormFieldSpec["kind"]>("text");
  const [pending, setPending] = useState<{ x: number; y: number; page: number } | null>(null);
  const overlays = useMemo<StudioOverlay[]>(
    () => [
      ...fields.map((field) => ({
        page: field.page,
        kind: "field" as const,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        label: `${field.name} (${field.kind})`,
      })),
      ...(pending
        ? [{ page: pending.page, kind: "point" as const, x: pending.x, y: pending.y }]
        : []),
    ],
    [fields, pending],
  );
  useEffect(() => {
    registerInteraction({
      onPoint: (x, y, page) => setPending({ x, y, page }),
      overlays,
    });
    return () => registerInteraction(null);
  }, [registerInteraction, overlays]);
  useEffect(() => {
    setFields([]);
    setPending(null);
  }, [doc]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      <p className="text-sm text-muted-foreground">
        Click in the viewer where a fillable field should start, name it, and add it.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Label>
          Field name
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Customer name"
          />
        </Label>
        <Label>
          Type
          <select
            className="h-9 rounded border bg-background px-2"
            value={kind}
            onChange={(event) => setKind(event.target.value as FormFieldSpec["kind"])}
          >
            <option value="text">Text</option>
            <option value="checkbox">Checkbox</option>
            <option value="dropdown">Dropdown</option>
          </select>
        </Label>
        <Button
          type="button"
          variant="outline"
          disabled={!pending || !name.trim()}
          onClick={() => {
            const spec: FormFieldSpec = {
              page: pending!.page,
              x: pending!.x,
              y: pending!.y,
              width: kind === "checkbox" ? 14 : 220,
              height: kind === "checkbox" ? 14 : 18,
              name: name.trim(),
              kind,
            };
            if (kind === "dropdown") spec.options = ["Yes", "No"];
            setFields((current) => [...current, spec]);
            setName("");
          }}
        >
          Add field{pending ? ` (page ${pending.page + 1})` : ""}
        </Button>
      </div>
      {fields.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Fields:{" "}
          {fields.map((field) => `${field.name} (${field.kind}, p.${field.page + 1})`).join(", ")}
        </p>
      )}
      <Button
        type="button"
        disabled={busy || fields.length === 0}
        onClick={() =>
          run(async () => {
            const bytes = await prepareForm(doc!.bytes, fields);
            onResult({ bytes, name: `${baseName(doc!.name)}-form.pdf` });
          })
        }
      >
        Prepare form
      </Button>
    </PanelShell>
  );
}

function SignPanel({ doc, onResult, registerInteraction }: PanelProps) {
  const { busy, error, run } = useRun();
  const [fields, setFields] = useState<FormFieldInfo[]>([]);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [printedName, setPrintedName] = useState("");
  const [signPoint, setSignPoint] = useState<{ x: number; y: number; page: number } | null>(null);
  const signaturePad = useRef<SignatureCanvas>(null);
  const overlays = useMemo<StudioOverlay[]>(
    () =>
      signPoint
        ? [
            {
              page: signPoint.page,
              kind: "signature" as const,
              x: signPoint.x,
              y: signPoint.y,
              width: 170,
              height: 60,
              label: "Signature",
            },
          ]
        : [],
    [signPoint],
  );
  useEffect(() => {
    registerInteraction({
      onPoint: (x, y, page) => setSignPoint({ x, y, page }),
      overlays,
    });
    return () => registerInteraction(null);
  }, [registerInteraction, overlays]);
  useEffect(() => {
    if (!doc) {
      setFields([]);
      return;
    }
    setSignPoint(null);
    setValues({});
    listFormFields(doc.bytes)
      .then(setFields)
      .catch(() => setFields([]));
  }, [doc]);
  return (
    <PanelShell error={error} needsDoc doc={doc}>
      {fields.length > 0 && (
        <div className="grid gap-2">
          <p className="text-sm font-medium">Fill the form fields</p>
          {fields.map((field) => (
            <Label key={field.name}>
              {field.name}
              {field.kind === "checkbox" ? (
                <input
                  type="checkbox"
                  className="ml-2"
                  checked={Boolean(values[field.name])}
                  onChange={(event) =>
                    setValues((current) => ({ ...current, [field.name]: event.target.checked }))
                  }
                />
              ) : (
                <Input
                  value={
                    typeof values[field.name] === "string" ? (values[field.name] as string) : ""
                  }
                  onChange={(event) =>
                    setValues((current) => ({ ...current, [field.name]: event.target.value }))
                  }
                />
              )}
            </Label>
          ))}
        </div>
      )}
      <div className="grid gap-2">
        <p className="text-sm font-medium">Draw your signature</p>
        <div className="w-fit rounded border bg-white">
          <SignaturePadCanvas ref={signaturePad} canvasProps={{ width: 340, height: 120 }} />
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => signaturePad.current?.clear()}
          >
            Clear signature
          </Button>
        </div>
        <Label>
          Printed name (optional)
          <Input
            value={printedName}
            onChange={(event) => setPrintedName(event.target.value)}
            className="max-w-sm"
          />
        </Label>
      </div>
      <p className="text-sm text-muted-foreground">
        Click in the viewer where the signature should be stamped
        {signPoint ? ` — page ${signPoint.page + 1} selected` : ""}.
      </p>
      <Button
        type="button"
        disabled={busy || !doc}
        onClick={() =>
          run(async () => {
            let bytes = doc!.bytes;
            const filledValues = Object.fromEntries(
              Object.entries(values).filter(([, value]) => value !== "" && value !== undefined),
            );
            if (fields.length && Object.keys(filledValues).length) {
              bytes = await fillForm(bytes, filledValues, false);
            }
            if (signPoint) {
              if (signaturePad.current?.isEmpty()) throw new Error("Draw your signature first.");
              // Never call getTrimmedCanvas(): its trim-canvas default
              // import throws "(0, Zw.default) is not a function" in the
              // production bundle (live, 2026-12-04) — the import works in
              // vitest and dev, so no unit test caught it. Trim the raw
              // canvas here instead; see src/lib/canvas-trim.ts.
              const rawCanvas = signaturePad.current?.getCanvas();
              const canvas = rawCanvas ? trimCanvasCopy(rawCanvas) : null;
              if (!canvas) throw new Error("Draw your signature first.");
              const signatureBlob = await new Promise<Blob>((resolve, reject) =>
                canvas.toBlob(
                  (blob) => (blob ? resolve(blob) : reject(new Error("Signature capture failed"))),
                  "image/png",
                ),
              );
              const signatureBytes = new Uint8Array(await signatureBlob.arrayBuffer());
              const placement: SignaturePlacement = {
                page: signPoint.page,
                x: signPoint.x,
                y: signPoint.y,
                width: 170,
                dateText: new Date().toLocaleDateString("en-US", {
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                }),
              };
              if (printedName.trim()) placement.printedName = printedName.trim();
              bytes = await signPdf(bytes, signatureBytes, placement);
            }
            if (bytes === doc!.bytes) throw new Error("Fill a field or place a signature first.");
            onResult({ bytes, name: `${baseName(doc!.name)}-signed.pdf` });
          })
        }
      >
        Fill &amp; sign
      </Button>
    </PanelShell>
  );
}

export function PdfStudio() {
  const { pdfStudioRequest, clearPdfStudioRequest } = useCrm();
  const [tool, setTool] = useState<ToolId>("view");
  const [doc, setDoc] = useState<StudioDoc | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [result, setResult] = useState<StudioDoc | null>(null);
  const [interaction, setInteraction] = useState<Interaction | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const registerInteraction = useCallback((next: Interaction | null) => {
    setInteraction(next);
  }, []);

  const openDoc = useCallback((next: StudioDoc) => {
    setDoc(next);
    setResult(null);
    setPageIndex(0);
  }, []);

  // Entry points elsewhere in the CRM (a roof report's View PDF button, a
  // proposal's Edit PDF button) hand their PDF to the studio through the CRM
  // context: open it here IN VIEW MODE. It used to land Fredy in the
  // e-signature flow unprompted (2026-12-04: "it opens directly to sign
  // instead of just let me view the pdf") — signing, filling and editing
  // are modes he now switches into deliberately.
  useEffect(() => {
    if (!pdfStudioRequest) return;
    if (pdfStudioRequest.doc) openDoc(pdfStudioRequest.doc);
    setTool("view");
    clearPdfStudioRequest();
  }, [pdfStudioRequest, openDoc, clearPdfStudioRequest]);

  // No parent-side clear of the interaction here: each panel that
  // listens for clicks registers itself on mount and unregisters on
  // unmount, which already leaves a clean state on every tool switch.
  // A `useEffect(() => setInteraction(null), [tool])` looks harmless but
  // is exactly what broke click-to-place (2026-12-04): React runs
  // passive effects children-first, so the newly-mounted panel registers
  // its handler and the parent's effect then wipes it in the same flush,
  // leaving the viewer non-interactive for every placement tool.

  useEffect(() => {
    let cancelled = false;
    if (!doc) {
      setPageCount(0);
      setThumbs([]);
      return;
    }
    pdfPageCount(doc.bytes)
      .then(async (count) => {
        if (cancelled) return;
        setPageCount(count);
        const rendered: string[] = [];
        for (let index = 0; index < count; index++) {
          const preview = await renderPagePreview(doc.bytes, index, 160);
          rendered.push(preview.dataUrl);
          if (cancelled) return;
        }
        setThumbs(rendered);
      })
      .catch(() => {
        if (!cancelled) {
          setPageCount(0);
          setThumbs([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [doc]);

  const active = TOOLS.find((item) => item.id === tool) ?? TOOLS[0]!;
  const panelProps: PanelProps = {
    doc,
    pageCount,
    pageIndex,
    thumbs,
    onResult: setResult,
    openDoc,
    registerInteraction,
    onSelectTool: setTool,
  };

  return (
    <div
      className={`grid gap-4 ${dragOver ? "rounded outline-2 outline-dashed outline-primary" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={async (event) => {
        event.preventDefault();
        setDragOver(false);
        const file = event.dataTransfer.files?.[0];
        if (file && file.name.toLowerCase().endsWith(".pdf")) {
          openDoc({ bytes: await fileBytes(file), name: file.name });
        } else if (file) {
          toast.error("Drop a PDF file to open it in the studio.");
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h2 className="text-lg font-semibold">PDF Studio</h2>
          <p className="text-sm text-muted-foreground">
            Every Acrobat-style tool, free — the work happens in your browser, so documents never
            leave your computer except when you email them.
          </p>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (file) openDoc({ bytes: await fileBytes(file), name: file.name });
            event.target.value = "";
          }}
        />
        <Button type="button" onClick={() => fileInput.current?.click()}>
          <Upload className="mr-2 size-4" /> Open a PDF
        </Button>
        {doc && (
          <span className="text-sm text-muted-foreground">
            {doc.name} · {(doc.bytes.length / 1024).toFixed(0)} KB · {pageCount} page
            {pageCount === 1 ? "" : "s"}
          </span>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
        <div className="grid content-start gap-1">
          {TOOLS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTool(item.id)}
              className={`grid gap-0.5 rounded border p-2.5 text-left transition-colors ${
                tool === item.id ? "border-primary bg-primary/5" : "hover:bg-muted/50"
              }`}
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <item.icon className="size-4 shrink-0 text-primary" /> {item.label}
              </span>
              <span className="pl-6 text-xs text-muted-foreground">{item.blurb}</span>
            </button>
          ))}
        </div>

        <div className="grid content-start gap-4">
          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label="PDF Studio mode"
          >
            {(
              [
                { id: "view", label: "View", ariaLabel: "View mode", icon: Eye },
                { id: "edittext", label: "Edit text", ariaLabel: "Edit text mode", icon: PenLine },
                { id: "sign", label: "Fill & Sign", ariaLabel: "Fill & sign mode", icon: PenTool },
                { id: "redact", label: "Redact", ariaLabel: "Redact mode", icon: Eraser },
              ] as const
            ).map((mode) => (
              <Button
                key={mode.id}
                type="button"
                size="sm"
                variant={tool === mode.id ? "default" : "outline"}
                aria-label={mode.ariaLabel}
                aria-pressed={tool === mode.id}
                onClick={() => setTool(mode.id)}
                className="pointer-coarse:h-11"
              >
                <mode.icon className="mr-1 size-4" /> {mode.label}
              </Button>
            ))}
            <span className="ml-1 text-xs text-muted-foreground">
              Viewing is the home mode — nothing changes the file until you switch modes and save.
            </span>
          </div>
          {tool !== "esign" && (
            <StudioViewer
              doc={doc}
              pageCount={pageCount}
              pageIndex={pageIndex}
              onPageChange={setPageIndex}
              thumbs={thumbs}
              interaction={interaction}
              overlays={interaction?.overlays ?? []}
            />
          )}
          <div className="rounded border p-4">
            <h3 className="mb-3 font-medium">{active.label}</h3>
            {result && (
              <div className="mb-3">
                <ResultBar result={result} onOpenInStudio={openDoc} />
              </div>
            )}
            {tool === "view" && <ViewPanel {...panelProps} />}
            {tool === "edittext" && <EditTextPanel {...panelProps} />}
            {tool === "elements" && <ElementsPanel {...panelProps} />}
            {tool === "export" && <ExportPanel {...panelProps} />}
            {tool === "edit" && <EditPanel {...panelProps} />}
            {tool === "create" && <CreatePanel {...panelProps} />}
            {tool === "combine" && <CombinePanel {...panelProps} />}
            {tool === "organize" && <OrganizePanel {...panelProps} />}
            {tool === "comments" && <CommentsPanel {...panelProps} />}
            {tool === "esign" && <PdfSignatureStudio doc={doc} />}
            {tool === "ocr" && <OcrPanel {...panelProps} />}
            {tool === "protect" && <ProtectPanel {...panelProps} />}
            {tool === "redact" && <RedactPanel {...panelProps} />}
            {tool === "compress" && <CompressPanel {...panelProps} />}
            {tool === "form" && <FormPanel {...panelProps} />}
            {tool === "sign" && <SignPanel {...panelProps} />}
          </div>
        </div>
      </div>
    </div>
  );
}

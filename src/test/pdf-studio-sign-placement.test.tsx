import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfStudio } from "@/components/dashboard/PdfStudio";
import { setTrimCanvasFactory, type TrimmableCanvas } from "@/lib/canvas-trim";
import {
  exportPdfToText,
  setPdfCanvasFactory,
  setPdfWorkerSource,
  type PdfCanvas,
} from "@/lib/pdf-tools-browser";

/**
 * Live browser verification (2026-12-04) found Fill & Sign broken in PDF
 * Studio: drawing a signature on the pad works, but clicking in the viewer
 * NEVER places it — 7 approaches tried, the action always answered
 * "Fill a field or place a signature first." The cause is the parent
 * PdfStudio's `useEffect(() => { setInteraction(null); }, [tool])`: React
 * runs passive effects children-first, so on every tool switch the
 * newly-mounted panel registers its click handler and the parent's effect
 * then wipes it in the same flush. The viewer is never interactive, so no
 * placement point is ever recorded — and the same line breaks Edit,
 * Comments, Redact, and Form, which share the registration pattern.
 *
 * These tests drive the whole flow through the real PdfStudio component:
 * open a 3-page report, pick the tool, click/drag on a page, and assert the
 * placement lands in the document state.
 */

// Server functions are not under test here; keep their server-only
// modules (SMTP, auth middleware) out of the jsdom import.
vi.mock("@/lib/crm-email.functions", () => ({ sendCrmEmail: vi.fn() }));
vi.mock("@/lib/pdf-signature.functions", () => ({
  createSignatureRequest: vi.fn(async () => ({ id: "req-1" })),
  listSignatureRequests: vi.fn(async () => []),
  getSignatureRequestDownload: vi.fn(async () => null),
  revokeSignatureRequest: vi.fn(async () => undefined),
  getPublicSignatureRequest: vi.fn(async () => null),
  completeSignatureRequest: vi.fn(async () => undefined),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => () => Promise.resolve({ sent: true }),
}));

// The CRM context hands the studio its document (a roof report's View PDF
// button does this in production). Keep one stable object so the studio's
// request effect runs exactly once per render.
const crmState = vi.hoisted(() => ({
  pdfStudioRequest: null as { doc: { bytes: Uint8Array; name: string } | null } | null,
  clearPdfStudioRequest: () => {},
}));
vi.mock("@/components/dashboard/CrmContext", () => ({
  useCrm: () => crmState,
}));

// jsdom canvases have no 2d context, so the real signature pad cannot
// mount here. The browser already verified the real pad draws fine —
// this stand-in keeps the pad's contract (drawn state, isEmpty,
// getCanvas, clear) so the test exercises the placement flow. The panel
// trims the raw canvas itself (src/lib/canvas-trim.ts) and must never
// call getTrimmedCanvas() — that method's trim-canvas import throws in
// the production bundle (live, 2026-12-04).
const padState = vi.hoisted(() => ({ drawn: false }));
const drawnCanvas = vi.hoisted(() => {
  let canvas: Canvas | null = null;
  return {
    get: () => {
      if (!canvas) {
        canvas = createCanvas(340, 120);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#000000";
        ctx.fillRect(60, 35, 180, 45);
      }
      return canvas;
    },
  };
});
function patchToBlob(canvas: Canvas): TrimmableCanvas {
  const patched = canvas as unknown as TrimmableCanvas;
  patched.toBlob = (callback) => {
    try {
      const buffer = canvas.toBuffer("image/png");
      const blob = new NodeBlob([new Uint8Array(buffer)], {
        type: "image/png",
      }) as unknown as Blob;
      (blob as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer = async () =>
        buffer.buffer.slice(
          buffer.byteOffset,
          buffer.byteOffset + buffer.byteLength,
        ) as ArrayBuffer;
      callback(blob);
    } catch {
      callback(null);
    }
  };
  return patched;
}
const PNG_1PX_BASE64 = vi.hoisted(
  () =>
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
);
const fakeCanvas = vi.hoisted(() => ({
  toBlob: (callback: (blob: Blob | null) => void) => {
    const bytes = Uint8Array.from(atob(PNG_1PX_BASE64), (ch) => ch.charCodeAt(0));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const blob = new Blob([buffer], { type: "image/png" });
    // jsdom's Blob lacks arrayBuffer(), which the panel calls on the
    // captured signature — real browsers have it.
    (blob as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer = async () =>
      buffer;
    callback(blob);
  },
}));
vi.mock("react-signature-canvas", async () => {
  const React = await import("react");
  const FakePad = React.forwardRef((_props: { canvasProps?: Record<string, unknown> }, ref) => {
    React.useImperativeHandle(ref, () => ({
      clear: () => {
        padState.drawn = false;
      },
      isEmpty: () => !padState.drawn,
      getCanvas: () => drawnCanvas.get(),
      getTrimmedCanvas: () => fakeCanvas,
    }));
    return <canvas data-testid="signature-pad" onMouseDown={() => (padState.drawn = true)} />;
  });
  return { default: FakePad };
});

// Record every real signPdf call (page + PDF-point placement) and keep the
// stamped bytes so the test can prove the stamp is in the document.
const signPdfCalls = vi.hoisted(
  () =>
    [] as Array<{
      placement: { page: number; x: number; y: number; width: number };
      bytes: Uint8Array;
    }>,
);
vi.mock("@/lib/pdf-tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pdf-tools")>();
  return {
    ...actual,
    signPdf: async (...args: Parameters<typeof actual.signPdf>) => {
      const out = await actual.signPdf(...args);
      signPdfCalls.push({ placement: args[2], bytes: out });
      return out;
    },
  };
});

setPdfWorkerSource(resolve(process.cwd(), "src/test/pdfjs-worker.mjs"));
setPdfCanvasFactory((width, height) => {
  const canvas: Canvas = createCanvas(width, height);
  return {
    width,
    height,
    getContext: (type: "2d") => canvas.getContext(type) as never,
    toBlob: (callback, type, quality) => {
      void (async () => {
        try {
          const mime = type ?? "image/png";
          const buffer =
            mime === "image/jpeg"
              ? await canvas.encode("jpeg", Math.round((quality ?? 0.92) * 100))
              : canvas.toBuffer("image/png");
          callback(new NodeBlob([new Uint8Array(buffer)], { type: mime }) as Blob);
        } catch {
          callback(null);
        }
      })();
    },
    toDataURL: (type) => canvas.toDataURL(type ?? "image/png"),
  } as PdfCanvas;
});

async function reportPdfFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 3; page++) {
    const sheet = doc.addPage([612, 792]);
    sheet.drawText(`Roof measurement report — page ${page}`, { x: 54, y: 720, size: 14, font });
  }
  return doc.save();
}

// jsdom has neither scrollIntoView nor IntersectionObserver; stub both.
const scrollIntoView = vi.fn();
type ObserverCallback = (
  entries: IntersectionObserverEntry[],
  observer: IntersectionObserver,
) => void;
let observerCallback: ObserverCallback | null = null;
class MockIntersectionObserver {
  constructor(callback: ObserverCallback) {
    observerCallback = callback;
  }
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

beforeEach(() => {
  Element.prototype.scrollIntoView =
    scrollIntoView as unknown as typeof Element.prototype.scrollIntoView;
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  padState.drawn = false;
  signPdfCalls.length = 0;
  crmState.pdfStudioRequest = null;
  setTrimCanvasFactory((width, height) => patchToBlob(createCanvas(width, height)));
});

afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
  observerCallback = null;
  setTrimCanvasFactory(null);
  vi.unstubAllGlobals();
});

/** Render the studio with a 3-page report open, pick a tool, wait for its pages. */
async function openStudioWithTool(toolLabel: RegExp) {
  const bytes = await reportPdfFixture();
  crmState.pdfStudioRequest = { doc: { bytes, name: "report.pdf" } };
  render(<PdfStudio />);
  fireEvent.click(screen.getByRole("button", { name: toolLabel }));
  const images = await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, {
    timeout: 60000,
  });
  expect(images).toHaveLength(3);
  return { bytes, images };
}

function mockPageRect(image: HTMLElement) {
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 600,
    height: 800,
    right: 600,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

describe("PDF Studio click-to-place wiring (live defect 2026-12-04)", () => {
  it("fill & sign: draw, click page 3, and the signature stamp lands on page 3", async () => {
    const { images } = await openStudioWithTool(/Fill & Sign/);
    const page3 = images[2]!;
    mockPageRect(page3);
    fireEvent.mouseDown(page3, { clientX: 60, clientY: 80 });
    fireEvent.mouseUp(page3, { clientX: 60, clientY: 80 });
    // The click must register a placement point on page 3.
    expect(screen.getByText(/page 3 selected/)).toBeInTheDocument();

    // Draw the signature on the pad, then stamp it.
    const pad = screen.getByTestId("signature-pad");
    fireEvent.mouseDown(pad);
    fireEvent.mouseMove(pad, { clientX: 40, clientY: 20 });
    fireEvent.mouseUp(pad);
    fireEvent.change(screen.getByLabelText(/Printed name/), { target: { value: "Fredy Ortez" } });
    fireEvent.click(screen.getByRole("button", { name: "Fill & sign" }));

    // The signed file opens on the canvas AND sits in the result bar,
    // so its name appears twice (studio header + result bar).
    await screen.findAllByText(/report-signed\.pdf/, undefined, { timeout: 30000 });
    expect(signPdfCalls).toHaveLength(1);
    const call = signPdfCalls[0]!;
    expect(call.placement.page).toBe(2);
    expect(call.placement.width).toBe(170);
    expect(call.placement.x).toBeCloseTo(61.2, 5);
    expect(call.placement.y).toBeCloseTo(712.8, 5);

    // The stamp is in the document: printed name + date in the text layer
    // and an image XObject on page 3.
    const text = await exportPdfToText(call.bytes);
    expect(text).toContain("Fredy Ortez");
    expect(text).toContain(
      new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
    );
    const signedDoc = await PDFDocument.load(call.bytes);
    const xobjects = signedDoc.getPage(2).node.Resources()?.lookup(PDFName.of("XObject"));
    expect(xobjects).toBeDefined();
    const entries = (xobjects as unknown as { keys: () => unknown[] }).keys();
    expect(entries.length).toBeGreaterThan(0);
    const first = (xobjects as unknown as { lookup: (key: unknown) => unknown }).lookup(entries[0]);
    expect(first).toBeInstanceOf(PDFRawStream);
  }, 180000);

  it("edit: clicking a page records the point for the text tool", async () => {
    const { images } = await openStudioWithTool(/Add text/);
    const page2 = images[1]!;
    mockPageRect(page2);
    fireEvent.mouseDown(page2, { clientX: 60, clientY: 80 });
    fireEvent.mouseUp(page2, { clientX: 60, clientY: 80 });
    expect(screen.getByText(/page 2 at \(61, 713\)/)).toBeInTheDocument();
  }, 180000);

  it("redact: dragging a box on a page records the redaction rect", async () => {
    const { images } = await openStudioWithTool(/Redact a PDF/);
    const page1 = images[0]!;
    mockPageRect(page1);
    fireEvent.mouseDown(page1, { clientX: 60, clientY: 80 });
    fireEvent.mouseUp(page1, { clientX: 300, clientY: 200 });
    expect(screen.getByText(/1 redaction box\(es\): p\.1/)).toBeInTheDocument();
  }, 180000);
});

import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfStudio } from "@/components/dashboard/PdfStudio";
import { setTrimCanvasFactory, trimCanvasCopy, type TrimmableCanvas } from "@/lib/canvas-trim";
import { setPdfCanvasFactory, setPdfWorkerSource, type PdfCanvas } from "@/lib/pdf-tools-browser";

/**
 * Production-only regressions found by the live browser re-check on
 * 2026-12-04, after PR #311's click-to-place fix shipped:
 *
 * 1. Fill & Sign still throws in the production bundle:
 *    "(0, Zw.default) is not a function". The click handler works now,
 *    but the apply step calls the pad's getTrimmedCanvas(), which calls
 *    trim-canvas — whose default import is broken in the Vite production
 *    build (esbuild's __toESM makes the imported default the exports
 *    object itself). The unit suite never saw it because the pad is
 *    mocked there and vitest resolves the import differently. The fix
 *    trims the raw canvas in our own code (src/lib/canvas-trim.ts) and
 *    never calls getTrimmedCanvas().
 *
 * 2. Queued annotations are recorded but never rendered: a queued text
 *    edit, a redaction box, a comment, a form field, and the signature
 *    placement point were all invisible in the viewer (and the
 *    thumbnails) before apply — there was no preview overlay at all.
 *    Panels now report overlays through their interaction registration
 *    and StudioViewer draws them over each page.
 *
 * These tests prove both fixes through the real PdfStudio component,
 * with the broken API made to throw, so a future regression fails here
 * instead of in production.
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

const crmState = vi.hoisted(() => ({
  pdfStudioRequest: null as { doc: { bytes: Uint8Array; name: string } | null } | null,
  clearPdfStudioRequest: () => {},
}));
vi.mock("@/components/dashboard/CrmContext", () => ({
  useCrm: () => crmState,
}));

// A real canvas with a drawn signature mark, standing in for the pad's
// raw canvas. getTrimmedCanvas deliberately throws exactly like the
// production bundle does, so the sign flow must succeed without it.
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
vi.mock("react-signature-canvas", async () => {
  const React = await import("react");
  const FakePad = React.forwardRef((_props: { canvasProps?: Record<string, unknown> }, ref) => {
    React.useImperativeHandle(ref, () => ({
      clear: () => {
        padState.drawn = false;
      },
      isEmpty: () => !padState.drawn,
      getCanvas: () => drawnCanvas.get(),
      getTrimmedCanvas: () => {
        throw new Error("(0, Zw.default) is not a function");
      },
    }));
    return <canvas data-testid="signature-pad" onMouseDown={() => (padState.drawn = true)} />;
  });
  return { default: FakePad };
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

// Trimming in tests runs on real @napi-rs canvases; give the trimmed
// copies a toBlob so the panel can capture PNG bytes from them.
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

function clickOn(image: HTMLElement, clientX: number, clientY: number) {
  mockPageRect(image);
  fireEvent.mouseDown(image, { clientX, clientY });
  fireEvent.mouseUp(image, { clientX, clientY });
}

describe("trimCanvasCopy", () => {
  it("trims transparent borders to the drawn content and leaves the source alone", () => {
    const raw = createCanvas(200, 100);
    const ctx = raw.getContext("2d");
    ctx.fillStyle = "#000000";
    ctx.fillRect(50, 20, 80, 40);
    const trimmed = trimCanvasCopy(patchToBlob(raw));
    expect(trimmed).not.toBeNull();
    expect(trimmed!.width).toBe(80);
    expect(trimmed!.height).toBe(40);
    expect(raw.width).toBe(200);
    expect(raw.height).toBe(100);
  });

  it("returns null for a blank canvas", () => {
    expect(trimCanvasCopy(patchToBlob(createCanvas(200, 100)))).toBeNull();
  });
});

describe("PDF Studio production regressions (live defects 2026-12-04)", () => {
  it("fill & sign: succeeds even when getTrimmedCanvas throws like the production bundle", async () => {
    const { images } = await openStudioWithTool(/Fill & Sign/);
    const page3 = images[2]!;
    clickOn(page3, 60, 80);
    expect(screen.getByText(/page 3 selected/)).toBeInTheDocument();
    // The signature placement preview is visible before applying.
    expect(screen.getByTestId("studio-overlay-signature")).toBeInTheDocument();

    const pad = screen.getByTestId("signature-pad");
    fireEvent.mouseDown(pad);
    fireEvent.mouseMove(pad, { clientX: 40, clientY: 20 });
    fireEvent.mouseUp(pad);
    fireEvent.change(screen.getByLabelText(/Printed name/), { target: { value: "Fredy Ortez" } });
    fireEvent.click(screen.getByRole("button", { name: "Fill & sign" }));

    // The signed file opens on the canvas AND sits in the result bar,
    // so its name appears twice (studio header + result bar).
    await screen.findAllByText(/report-signed\.pdf/, undefined, { timeout: 30000 });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  }, 180000);

  it("edit: the click point and the queued text are both visible on the page", async () => {
    const { images } = await openStudioWithTool(/Add text/);
    const page3 = images[2]!;
    clickOn(page3, 60, 80);
    const point = screen.getByTestId("studio-overlay-point");
    expect(point).toBeInTheDocument();
    expect(parseFloat(point.style.left)).toBeCloseTo(10, 5);
    expect(parseFloat(point.style.bottom)).toBeCloseTo(90, 5);

    fireEvent.change(screen.getByLabelText(/Text to add/), { target: { value: "TEST" } });
    fireEvent.click(screen.getByRole("button", { name: "Add text" }));
    const queued = screen.getByTestId("studio-overlay-text");
    expect(queued).toBeInTheDocument();
    expect(queued.textContent).toBe("TEST");
  }, 180000);

  it("redact: a dragged box is visible on the page before applying", async () => {
    const { images } = await openStudioWithTool(/Redact a PDF/);
    const page3 = images[2]!;
    mockPageRect(page3);
    fireEvent.mouseDown(page3, { clientX: 60, clientY: 80 });
    fireEvent.mouseUp(page3, { clientX: 300, clientY: 400 });
    const box = screen.getByTestId("studio-overlay-rect");
    expect(box).toBeInTheDocument();
    expect(box.style.left).toBe("10%");
    expect(box.style.width).toBe("40%");
    expect(box.textContent).toBe("Redact");
  }, 180000);

  it("comments: a queued comment shows its numbered marker on the page", async () => {
    const { images } = await openStudioWithTool(/Add comments/);
    const page3 = images[2]!;
    clickOn(page3, 60, 80);
    fireEvent.change(screen.getByLabelText(/Comment/), { target: { value: "Check this valley" } });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    const marker = screen.getByTestId("studio-overlay-comment");
    expect(marker).toBeInTheDocument();
    expect(marker.textContent).toBe("1");
  }, 180000);

  it("form: a queued field shows its named box on the page", async () => {
    const { images } = await openStudioWithTool(/Prepare a form/);
    const page3 = images[2]!;
    clickOn(page3, 60, 80);
    fireEvent.change(screen.getByLabelText(/Field name/), { target: { value: "Customer name" } });
    fireEvent.click(screen.getByRole("button", { name: /^Add field/ }));
    const field = screen.getByTestId("studio-overlay-field");
    expect(field).toBeInTheDocument();
    expect(field.textContent).toContain("Customer name");
  }, 180000);
});

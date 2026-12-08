import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, DOMMatrix, ImageData, Path2D, type Canvas } from "@napi-rs/canvas";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfStudio, StudioViewer } from "@/components/dashboard/PdfStudio";
import { setPdfCanvasFactory, setPdfWorkerSource, type PdfCanvas } from "@/lib/pdf-tools-browser";

/**
 * PDF Studio round 3 (2026-12-04): the studio opens in View mode (a
 * handed-over report PDF no longer lands Fredy in the sign flow),
 * pinch zoom follows the fingers continuously and commits without a
 * jump, the pages column is sized explicitly so zoom works at phone
 * widths, and Edit text rewrites a line end to end through the UI.
 */

// Server functions are not under test here; keep their server-only
// modules out of the jsdom import.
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
vi.mock("react-signature-canvas", async () => {
  const React = await import("react");
  const FakePad = React.forwardRef((_props: unknown, ref: React.Ref<unknown>) => {
    React.useImperativeHandle(ref, () => ({
      isEmpty: () => true,
      clear: () => {},
      getCanvas: () => createCanvas(10, 10),
    }));
    return React.createElement("canvas");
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
{
  const globals = globalThis as Record<string, unknown>;
  globals["DOMMatrix"] ??= DOMMatrix;
  globals["ImageData"] ??= ImageData;
  globals["Path2D"] ??= Path2D;
}

const scrollIntoView = vi.fn();
beforeEach(() => {
  Element.prototype.scrollIntoView =
    scrollIntoView as unknown as typeof Element.prototype.scrollIntoView;
  crmState.pdfStudioRequest = null;
});
afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
});

async function reportFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("TOTAL PRICE 44500", { x: 56, y: 660, size: 14, font });
  page.drawText("Some other line", { x: 56, y: 620, size: 12, font });
  return doc.save();
}

function dispatchTouch(
  target: HTMLElement,
  type: string,
  touches: Array<{ clientX: number; clientY: number }>,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: touches });
  Object.defineProperty(event, "changedTouches", { value: touches });
  act(() => {
    target.dispatchEvent(event);
  });
}

function dispatchGesture(target: HTMLElement, type: string, scale?: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  if (scale !== undefined) Object.defineProperty(event, "scale", { value: scale });
  act(() => {
    target.dispatchEvent(event);
  });
}

/** jsdom reports zero geometry; give the page image and its frame a
 * real 612x792 box so page taps land in PDF points (clientX = PDF x,
 * clientY = 792 - PDF y). */
function stubPageGeometry(img: HTMLElement) {
  const rect = {
    left: 0,
    top: 0,
    width: 612,
    height: 792,
    right: 612,
    bottom: 792,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
  vi.spyOn(img, "getBoundingClientRect").mockReturnValue(rect);
  const frame = img.closest("[data-pdf-page-frame]");
  if (frame) vi.spyOn(frame as HTMLElement, "getBoundingClientRect").mockReturnValue(rect);
}

function tapPage(img: HTMLElement, clientX: number, clientY: number) {
  fireEvent.mouseDown(img, { clientX, clientY });
  fireEvent.mouseUp(img, { clientX, clientY });
}

describe("PDF Studio round 3", () => {
  it("opens a handed-over report PDF in View mode, never in the sign flow", async () => {
    const bytes = await reportFixture();
    crmState.pdfStudioRequest = { doc: { bytes, name: "report.pdf" } };
    render(<PdfStudio />);
    // The viewer is on screen and the mode switcher sits on View.
    expect(await screen.findByRole("region", { name: /PDF pages/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View mode" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText(/You're just looking/)).toBeInTheDocument();
    // The e-signature studio is NOT what opened.
    expect(screen.queryByText(/Signature requests/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit text mode" })).toBeInTheDocument();
  }, 60000);

  it("edits a line end to end through the Edit text UI", async () => {
    const bytes = await reportFixture();
    crmState.pdfStudioRequest = { doc: { bytes, name: "report.pdf" } };
    render(<PdfStudio />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit text mode" }));
    // Extraction runs through the pdf.js worker; on a cold CI runner
    // that takes longer than the default 1s query timeout. The panel
    // is ready when its on-page guidance replaces the reading note.
    await screen.findByText(/Everything happens on the page/, undefined, { timeout: 30000 });
    // The old list flow is gone: no per-line buttons, no panel form.
    expect(screen.queryByRole("button", { name: /Edit line:/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Save change into the PDF")).not.toBeInTheDocument();
    // Tap the TOTAL PRICE line right on the page (baseline y=660pt →
    // clientY 792−660=132 with the stub) and the editor opens over
    // the line itself, pre-filled with its words. The page image is
    // re-queried on every retry: the viewer replaces the node when a
    // save reloads the document, and taps on a detached node are
    // silently lost.
    await waitFor(
      async () => {
        if (!screen.queryByTestId("studio-inline-editor-input")) {
          const imgNow = await screen.findByAltText("Page 1 of report.pdf", undefined, {
            timeout: 10000,
          });
          stubPageGeometry(imgNow);
          tapPage(imgNow, 100, 132);
        }
        expect(screen.getByTestId("studio-inline-editor-input")).toBeInTheDocument();
      },
      { timeout: 60000, interval: 400 },
    );
    const input = screen.getByTestId("studio-inline-editor-input");
    expect(input).toHaveValue("TOTAL PRICE 44500");
    fireEvent.change(input, { target: { value: "TOTAL PRICE 46500" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      await screen.findByText(/Saved into the file/, undefined, { timeout: 30000 }),
    ).toBeInTheDocument();
    // Reopen the line on the page: it now carries the new words.
    await waitFor(
      async () => {
        if (!screen.queryByTestId("studio-inline-editor-input")) {
          const imgNow = await screen.findByAltText("Page 1 of report.pdf", undefined, {
            timeout: 10000,
          });
          stubPageGeometry(imgNow);
          tapPage(imgNow, 100, 132);
        }
        expect(screen.getByTestId("studio-inline-editor-input")).toHaveValue("TOTAL PRICE 46500");
      },
      { timeout: 60000, interval: 400 },
    );
  }, 120000);

  it("deletes a logo through the Elements UI and the file no longer contains it", async () => {
    const canvas = createCanvas(40, 20);
    const context = canvas.getContext("2d");
    context.fillStyle = "#cc2222";
    context.fillRect(0, 0, 40, 20);
    const jpeg = new Uint8Array(await canvas.encode("jpeg", 90));
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const jpg = await doc.embedJpg(jpeg);
    const page = doc.addPage([612, 792]);
    page.drawText("INVOICE WITH LOGO", { x: 56, y: 720, size: 14, font });
    page.drawImage(jpg, { x: 100, y: 600, width: 120, height: 60 });
    const bytes = await doc.save();
    crmState.pdfStudioRequest = { doc: { bytes, name: "invoice.pdf" } };
    render(<PdfStudio />);
    fireEvent.click(await screen.findByRole("button", { name: /Elements/ }));
    // The old picture list is gone.
    expect(screen.queryByRole("button", { name: /Picture 1/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Delete picture")).not.toBeInTheDocument();
    // Tap the logo on the page (centre 160pt, 630pt → clientY 162)
    // and it picks up with a frame; Remove rides the frame. (The
    // page image is re-queried per retry — see the edit test.)
    await waitFor(
      async () => {
        if (!screen.queryByRole("button", { name: "Remove" })) {
          const imgNow = await screen.findByAltText("Page 1 of invoice.pdf", undefined, {
            timeout: 10000,
          });
          stubPageGeometry(imgNow);
          tapPage(imgNow, 160, 162);
        }
        expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
      },
      { timeout: 60000, interval: 400 },
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(
      await screen.findByText(/Picture removed — it is out of the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/No pictures sit directly on page 1/, undefined, { timeout: 30000 }),
    ).toBeInTheDocument();
  }, 120000);

  it("viewer: column width tracks zoom, pinch follows the fingers live and commits on release", async () => {
    const bytes = await reportFixture();
    render(
      <StudioViewer
        doc={{ bytes, name: "report.pdf" }}
        pageCount={1}
        pageIndex={0}
        onPageChange={() => {}}
        thumbs={[]}
        interaction={null}
      />,
    );
    await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, { timeout: 30000 });
    const region = screen.getByRole("region", { name: /PDF pages/ });
    const column = region.children[0] as HTMLElement;
    // jsdom measures no layout width, so the base falls back to 900:
    // zoom 100% → a 900px column; the Zoom in button steps it to 1125.
    expect(column.style.width).toBe("900px");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("125%")).toBeInTheDocument();
    expect(column.style.width).toBe("1125px");

    // Two fingers land 100px apart, spread to 150px: the column must
    // scale live by the gesture ratio (1.5), before any commit.
    dispatchTouch(region, "touchstart", [
      { clientX: 100, clientY: 100 },
      { clientX: 200, clientY: 100 },
    ]);
    dispatchTouch(region, "touchmove", [
      { clientX: 75, clientY: 100 },
      { clientX: 225, clientY: 100 },
    ]);
    expect(column.style.transform).toContain("scale(1.5)");
    // Still 125% while the fingers are down — the commit lands on release.
    expect(screen.getByText("125%")).toBeInTheDocument();
    dispatchTouch(region, "touchend", []);
    // 1.25 × 1.5 = 1.875 → 188%, and the live transform is gone.
    expect(await screen.findByText("188%")).toBeInTheDocument();
    expect(column.style.transform).toBe("");

    // The iOS gesture path drives the same machine.
    dispatchGesture(region, "gesturestart");
    dispatchGesture(region, "gesturechange", 0.5);
    expect(column.style.transform).toContain("scale(0.5)");
    dispatchGesture(region, "gestureend");
    expect(await screen.findByText("94%")).toBeInTheDocument();
    expect(column.style.transform).toBe("");
  }, 120000);
});

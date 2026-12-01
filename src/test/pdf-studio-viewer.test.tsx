import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, type Canvas } from "@napi-rs/canvas";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioViewer } from "@/components/dashboard/PdfStudio";
import { setPdfCanvasFactory, setPdfWorkerSource, type PdfCanvas } from "@/lib/pdf-tools-browser";

/**
 * The PDF Studio viewer Fredy actually clicks. It used to show one page
 * at a time behind Prev/Next buttons with a zoom dropdown — Fredy
 * reported (2026-12-01) he could not scroll through a multi-page PDF
 * and could not zoom in or out. These tests drive the replacement
 * through the real pdf.js render path: every page in one scrollable
 * column, Zoom in / Zoom out buttons (plus Fit width), thumbnail and
 * Prev/Next navigation that scrolls to the page, scroll position
 * tracking the current page, and click-to-place still landing on the
 * right page in PDF points (the Fill & Sign flow depends on it).
 */

// Server functions are not under test here; keep their server-only
// modules (SMTP, auth middleware) out of the jsdom import.
vi.mock("@/lib/crm-email.functions", () => ({ sendCrmEmail: vi.fn() }));
vi.mock("@/lib/pdf-signature.functions", () => ({
  createSignatureRequest: vi.fn(),
  listSignatureRequests: vi.fn(),
  getSignatureRequestDownload: vi.fn(),
  revokeSignatureRequest: vi.fn(),
  getPublicSignatureRequest: vi.fn(),
  completeSignatureRequest: vi.fn(),
}));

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

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

async function reportPdfFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 3; page++) {
    const sheet = doc.addPage([612, 792]);
    sheet.drawText(`Roof measurement report — page ${page}`, { x: 54, y: 720, size: 14, font });
  }
  return doc.save();
}

// jsdom has neither scrollIntoView nor IntersectionObserver; stub both
// so navigation and scroll tracking can be observed.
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
});

afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
  observerCallback = null;
  vi.unstubAllGlobals();
});

describe("PDF Studio viewer: continuous scroll + zoom", () => {
  it("renders every page in one scrollable column", async () => {
    const bytes = await reportPdfFixture();
    render(
      <StudioViewer
        doc={{ bytes, name: "report.pdf" }}
        pageCount={3}
        pageIndex={0}
        onPageChange={() => {}}
        thumbs={[PNG_1PX, PNG_1PX, PNG_1PX]}
        interaction={null}
      />,
    );
    const images = await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, {
      timeout: 30000,
    });
    expect(images).toHaveLength(3);
    const region = screen.getByRole("region", { name: /PDF pages/ });
    expect(region.className).toContain("overflow-auto");
    expect(region).toContainElement(images[0]!);
    expect(region).toContainElement(images[2]!);
    expect(screen.getAllByText("Page 1 of 3")).toHaveLength(2); // toolbar + page caption
  }, 120000);

  it("zoom buttons step 25% and Fit width resets to 100%", async () => {
    const bytes = await reportPdfFixture();
    render(
      <StudioViewer
        doc={{ bytes, name: "report.pdf" }}
        pageCount={3}
        pageIndex={0}
        onPageChange={() => {}}
        thumbs={[PNG_1PX, PNG_1PX, PNG_1PX]}
        interaction={null}
      />,
    );
    await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, { timeout: 30000 });
    expect(screen.getByText("100%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("125%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByText("75%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fit width" }));
    expect(screen.getByText("100%")).toBeInTheDocument();
    // Zoom out clamps at 50% and the button disables there.
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
  }, 120000);

  it("Prev/Next and thumbnails scroll to the page and report it", async () => {
    const bytes = await reportPdfFixture();
    const onPageChange = vi.fn();
    render(
      <StudioViewer
        doc={{ bytes, name: "report.pdf" }}
        pageCount={3}
        pageIndex={0}
        onPageChange={onPageChange}
        thumbs={[PNG_1PX, PNG_1PX, PNG_1PX]}
        interaction={null}
      />,
    );
    await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, { timeout: 30000 });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPageChange).toHaveBeenCalledWith(1);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById("pdf-studio-page-1"));
    fireEvent.click(screen.getByRole("button", { name: "Go to page 3" }));
    expect(onPageChange).toHaveBeenCalledWith(2);
    expect(scrollIntoView.mock.contexts[1]).toBe(document.getElementById("pdf-studio-page-2"));
  }, 120000);

  it("scroll position tracks the current page", async () => {
    const bytes = await reportPdfFixture();
    const onPageChange = vi.fn();
    render(
      <StudioViewer
        doc={{ bytes, name: "report.pdf" }}
        pageCount={3}
        pageIndex={0}
        onPageChange={onPageChange}
        thumbs={[PNG_1PX, PNG_1PX, PNG_1PX]}
        interaction={null}
      />,
    );
    await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, { timeout: 30000 });
    expect(observerCallback).not.toBeNull();
    const page3 = document.getElementById("pdf-studio-page-2")!;
    observerCallback!(
      [
        {
          target: page3,
          isIntersecting: true,
          intersectionRatio: 0.9,
        } as unknown as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
    expect(onPageChange).toHaveBeenCalledWith(2);
  }, 120000);

  it("click-to-place still lands on the right page in PDF points", async () => {
    const bytes = await reportPdfFixture();
    const onPoint = vi.fn();
    render(
      <StudioViewer
        doc={{ bytes, name: "report.pdf" }}
        pageCount={3}
        pageIndex={0}
        onPageChange={() => {}}
        thumbs={[PNG_1PX, PNG_1PX, PNG_1PX]}
        interaction={{ onPoint }}
      />,
    );
    const images = await screen.findAllByAltText(/Page \d of report\.pdf/, undefined, {
      timeout: 30000,
    });
    const firstPage = images[0]!;
    vi.spyOn(firstPage, "getBoundingClientRect").mockReturnValue({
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
    fireEvent.mouseDown(firstPage, { clientX: 60, clientY: 80 });
    fireEvent.mouseUp(firstPage, { clientX: 60, clientY: 80 });
    expect(onPoint).toHaveBeenCalledTimes(1);
    const [x, y, page] = onPoint.mock.calls[0]!;
    expect(x).toBeCloseTo(61.2, 5);
    expect(y).toBeCloseTo(712.8, 5);
    expect(page).toBe(0);
  }, 120000);

  it("shows the empty state with no document", () => {
    render(
      <StudioViewer
        doc={null}
        pageCount={0}
        pageIndex={0}
        onPageChange={() => {}}
        thumbs={[]}
        interaction={null}
      />,
    );
    expect(screen.getByText("Open a PDF to start")).toBeInTheDocument();
  });
});

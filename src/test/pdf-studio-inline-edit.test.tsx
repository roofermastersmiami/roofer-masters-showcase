import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, DOMMatrix, ImageData, Path2D, type Canvas } from "@napi-rs/canvas";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfStudio } from "@/components/dashboard/PdfStudio";
import { addPdfShape, detectPdfShapes } from "@/lib/pdf-shapes";
import {
  renderPagePreview,
  setPdfCanvasFactory,
  setPdfWorkerSource,
  type PdfCanvas,
} from "@/lib/pdf-tools-browser";

/**
 * PDF Studio direct-manipulation rework (2026-12-08): the Edit tool
 * edits text IN PLACE on the page (no line list, no panel form),
 * every item (text, picture, shape) is tap-selected and dragged on
 * the page, pictures can be replaced in their exact spot, shapes are
 * drawn with mainstream tools and marked-stream detection, creation
 * lands in the same full-screen studio, and the empty start area
 * itself opens the file picker.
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
const createdCanvases: Canvas[] = [];
setPdfCanvasFactory((width, height) => {
  const canvas: Canvas = createCanvas(width, height);
  createdCanvases.push(canvas);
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
  // jsdom has no pointer capture; the item frame uses it for drags.
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  crmState.pdfStudioRequest = null;
  createdCanvases.length = 0;
});
afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
  vi.unstubAllGlobals();
});

async function textFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("TOTAL PRICE 44500", { x: 56, y: 660, size: 14, font });
  page.drawText("Some other line", { x: 56, y: 620, size: 12, font });
  return doc.save();
}

async function imageFixture(): Promise<Uint8Array> {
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
  return doc.save();
}

/** jsdom reports zero geometry; give the page image and its frame a
 * real 612×792 box so page taps land in PDF points (clientX = PDF x,
 * clientY = 792 − PDF y). */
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

/** The CURRENT page-1 image element, freshly queried and stubbed —
 * the viewer replaces the node when a save reloads the document, so
 * tests never keep a reference across a save. */
async function pageImg(name: string) {
  const img = await screen.findByAltText(`Page 1 of ${name}`, undefined, { timeout: 30000 });
  stubPageGeometry(img);
  return img;
}

function tapPage(img: HTMLElement, clientX: number, clientY: number) {
  fireEvent.mouseDown(img, { clientX, clientY });
  fireEvent.mouseUp(img, { clientX, clientY });
}

function dragPage(img: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent.mouseDown(img, { clientX: from.x, clientY: from.y });
  fireEvent.mouseMove(img, { clientX: to.x, clientY: to.y });
  fireEvent.mouseUp(img, { clientX: to.x, clientY: to.y });
}

/** fireEvent's pointer events lose clientX/clientY in this jsdom
 * (no PointerEvent constructor), so dispatch them by hand — the
 * same pattern the production-regression suite uses for touches. */
function pointerGesture(
  target: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup",
  clientX: number,
  clientY: number,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientX", { value: clientX });
  Object.defineProperty(event, "clientY", { value: clientY });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => {
    target.dispatchEvent(event);
  });
}

async function settle(ms: number) {
  await act(async () => {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
  });
}

/** Wait until the Edit panel has (re-)read the document: while it
 * reads, the panel shows only a "Reading the words…" note, so the
 * guidance text is absent — this resolves once it is back. */
async function waitStudioReady() {
  await screen.findByText(/Everything happens on the page/, undefined, { timeout: 30000 });
}

/** Open a handed-over doc in the Edit tool, ready for gestures. */
async function openEditStudio(bytes: Uint8Array, name: string) {
  crmState.pdfStudioRequest = { doc: { bytes, name } };
  render(<PdfStudio />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit text mode" }));
  await waitStudioReady();
  return pageImg(name);
}

/** Tap the line at the client point until its inline editor opens. */
async function openLineEditor(name: string, clientX = 100, clientY = 132) {
  await waitFor(
    async () => {
      if (!screen.queryByTestId("studio-inline-editor-input")) {
        tapPage(await pageImg(name), clientX, clientY);
      }
      expect(screen.getByTestId("studio-inline-editor-input")).toBeInTheDocument();
    },
    { timeout: 60000, interval: 400 },
  );
  return screen.getByTestId("studio-inline-editor-input");
}

/** Tap until the picture at the point picks up with its frame. */
async function selectPicture(name: string, clientX: number, clientY: number) {
  await waitFor(
    async () => {
      if (!screen.queryByTestId("studio-item-frame")) {
        tapPage(await pageImg(name), clientX, clientY);
      }
      expect(screen.getByTestId("studio-item-frame")).toBeInTheDocument();
    },
    { timeout: 60000, interval: 400 },
  );
  return screen.getByTestId("studio-item-frame");
}

describe("PDF Studio inline editing", () => {
  it("Escape cancels an inline edit and nothing is saved", async () => {
    await openEditStudio(await textFixture(), "report.pdf");
    const input = await openLineEditor("report.pdf");
    expect(input).toHaveValue("TOTAL PRICE 44500");
    fireEvent.change(input, { target: { value: "TOTAL PRICE 99999" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("studio-inline-editor-input")).not.toBeInTheDocument();
    });
    expect(screen.queryByText(/Saved into the file/)).not.toBeInTheDocument();
    // The line still carries its original words.
    const reopened = await openLineEditor("report.pdf");
    expect(reopened).toHaveValue("TOTAL PRICE 44500");
  }, 120000);

  it("tapping away (blur) commits the inline edit", async () => {
    await openEditStudio(await textFixture(), "report.pdf");
    const input = await openLineEditor("report.pdf");
    fireEvent.change(input, { target: { value: "TOTAL PRICE 47000" } });
    fireEvent.blur(input);
    expect(
      await screen.findByText(/Saved into the file/, undefined, { timeout: 30000 }),
    ).toBeInTheDocument();
    await waitStudioReady();
    const reopened = await openLineEditor("report.pdf");
    expect(reopened).toHaveValue("TOTAL PRICE 47000");
  }, 120000);

  it("dragging a line moves it: found at the new spot, gone from the old", async () => {
    const img = await openEditStudio(await textFixture(), "report.pdf");
    // Drag the TOTAL PRICE line 40pt right and 40pt up the page
    // (client +40x, −40y).
    dragPage(img, { x: 100, y: 132 }, { x: 140, y: 92 });
    expect(
      await screen.findByText(/Saved into the file/, undefined, { timeout: 30000 }),
    ).toBeInTheDocument();
    await waitStudioReady();
    // The old spot is empty now.
    tapPage(await pageImg("report.pdf"), 100, 132);
    await settle(1200);
    expect(screen.queryByTestId("studio-inline-editor-input")).not.toBeInTheDocument();
    // The new spot opens the editor with the line's words.
    const moved = await openLineEditor("report.pdf", 140, 92);
    expect(moved).toHaveValue("TOTAL PRICE 44500");
  }, 120000);
});

describe("PDF Studio pictures on the page", () => {
  it("an image picks up with a frame and drags to a new spot", async () => {
    await openEditStudio(await imageFixture(), "invoice.pdf");
    const frame = await selectPicture("invoice.pdf", 160, 162);
    expect(screen.getByRole("button", { name: "Replace" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
    // Drag the frame 40pt right and 40pt up the page.
    pointerGesture(frame, "pointerdown", 160, 162);
    pointerGesture(frame, "pointermove", 200, 122);
    pointerGesture(frame, "pointerup", 200, 122);
    expect(
      await screen.findByText(/Picture moved and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    await waitStudioReady();
    // Gone from the old spot…
    tapPage(await pageImg("invoice.pdf"), 160, 162);
    await settle(1200);
    expect(screen.queryByTestId("studio-item-frame")).not.toBeInTheDocument();
    // …and picked up at the new one.
    await selectPicture("invoice.pdf", 200, 122);
  }, 120000);

  it("Replace swaps the picture in exactly the same spot", async () => {
    await openEditStudio(await imageFixture(), "invoice.pdf");
    await selectPicture("invoice.pdf", 160, 162);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 120, height: 60, close: () => {} })),
    );
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    const pngCanvas = createCanvas(24, 12);
    const pngContext = pngCanvas.getContext("2d");
    pngContext.fillStyle = "#2255cc";
    pngContext.fillRect(0, 0, 24, 12);
    const pngBytes = new Uint8Array(pngCanvas.toBuffer("image/png"));
    const input = screen.getByTestId("studio-replace-input") as HTMLInputElement;
    // jsdom's File has no arrayBuffer(); a Node Blob (with a name
    // attached) is what the panel's file reader expects.
    const file = new NodeBlob([pngBytes], { type: "image/png" }) as unknown as File;
    Object.defineProperty(file, "name", { value: "new-logo.png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
    expect(
      await screen.findByText(/Picture replaced and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    await waitStudioReady();
    // A picture still sits at the same spot and picks up there.
    await selectPicture("invoice.pdf", 160, 162);
  }, 120000);

  it("Remove takes the picture out of the file", async () => {
    await openEditStudio(await imageFixture(), "invoice.pdf");
    await selectPicture("invoice.pdf", 160, 162);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(
      await screen.findByText(/Picture removed — it is out of the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    await waitStudioReady();
    tapPage(await pageImg("invoice.pdf"), 160, 162);
    await settle(1200);
    expect(screen.queryByTestId("studio-item-frame")).not.toBeInTheDocument();
  }, 120000);
});

describe("PDF Studio shapes", () => {
  it("draws a rectangle and an ellipse with the shape tools; the rectangle removes from its frame", async () => {
    const img = await openEditStudio(await textFixture(), "report.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Rectangle tool" }));
    dragPage(img, { x: 100, y: 300 }, { x: 300, y: 500 });
    expect(
      await screen.findByText(/Rectangle drawn and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    // The new shape is selected, frame and all (selection lands when
    // the refreshed document has been re-read).
    await screen.findByTestId("studio-item-frame", undefined, { timeout: 30000 });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(
      await screen.findByText(/Shape removed — it is out of the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    await waitStudioReady();

    // The drag re-queries the page image on every retry (the viewer
    // replaces the node when a save reloads the document).
    await waitFor(
      async () => {
        if (!screen.queryByText(/Ellipse drawn and saved into the file/)) {
          fireEvent.click(screen.getByRole("button", { name: "Ellipse tool" }));
          dragPage(await pageImg("report.pdf"), { x: 150, y: 250 }, { x: 350, y: 450 });
        }
        expect(screen.getByText(/Ellipse drawn and saved into the file/)).toBeInTheDocument();
      },
      { timeout: 60000, interval: 600 },
    );
    await screen.findByTestId("studio-item-frame", undefined, { timeout: 30000 });
  }, 120000);

  it("recolors the selected shape from the properties strip", async () => {
    const img = await openEditStudio(await textFixture(), "report.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Rectangle tool" }));
    dragPage(img, { x: 100, y: 300 }, { x: 300, y: 500 });
    expect(
      await screen.findByText(/Rectangle drawn and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
    await screen.findByTestId("studio-item-frame", undefined, { timeout: 30000 });
    fireEvent.click(screen.getByRole("button", { name: "Fill color #ef4444" }));
    expect(
      await screen.findByText(/Shape colors saved into the file/, undefined, { timeout: 30000 }),
    ).toBeInTheDocument();
  }, 120000);

  it("a drawn shape's fill actually paints on the rendered page", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const blank = await doc.save();
    const withShape = await addPdfShape(blank, 0, {
      page: 0,
      kind: "rect",
      points: [100, 300, 200, 150],
      fill: { r: 220 / 255, g: 38 / 255, b: 38 / 255 },
      stroke: null,
      strokeWidth: 2,
    });
    // And it is detectable again after the save — exact, marker-gated.
    const found = await detectPdfShapes(withShape, 0);
    expect(found).toHaveLength(1);
    expect(found[0]!.fill).toEqual({ r: 220 / 255, g: 38 / 255, b: 38 / 255 });
    createdCanvases.length = 0;
    await renderPagePreview(withShape, 0, 306);
    const canvas = createdCanvases[createdCanvases.length - 1]!;
    const context = canvas.getContext("2d");
    // Shape centre: PDF (200, 375) → px (100, (792−375)/2 ≈ 208).
    const pixel = context.getImageData(100, 208, 1, 1).data;
    expect(pixel[0]).toBeGreaterThan(180);
    expect(pixel[1]).toBeLessThan(90);
    expect(pixel[2]).toBeLessThan(90);
  }, 120000);
});

describe("PDF Studio creation opens the same full-screen studio", () => {
  it("a blank page lands on the big canvas with the tool strip live, and a shape can be drawn and saved", async () => {
    render(<PdfStudio />);
    fireEvent.click(await screen.findByRole("button", { name: /Create a PDF/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Start with a blank page/ }));
    const img = await screen.findByAltText("Page 1 of untitled.pdf", undefined, {
      timeout: 30000,
    });
    // The full Edit tool strip is live from the first moment.
    expect(screen.getByRole("button", { name: "Rectangle tool" })).toBeInTheDocument();
    await waitStudioReady();
    stubPageGeometry(img);
    fireEvent.click(screen.getByRole("button", { name: "Rectangle tool" }));
    dragPage(img, { x: 120, y: 320 }, { x: 320, y: 520 });
    expect(
      await screen.findByText(/Rectangle drawn and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
  }, 120000);

  it("from-text creation opens in the studio with the strip live too", async () => {
    render(<PdfStudio />);
    fireEvent.click(await screen.findByRole("button", { name: /Create a PDF/ }));
    fireEvent.change(await screen.findByLabelText(/Title/), {
      target: { value: "Field Notes" },
    });
    fireEvent.change(screen.getByLabelText(/^Text/), {
      target: { value: "The ridge cap is on and the valleys are washed." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create PDF and open it here" }));
    await screen.findByAltText("Page 1 of Field Notes.pdf", undefined, { timeout: 30000 });
    expect(screen.getByRole("button", { name: "Rectangle tool" })).toBeInTheDocument();
    expect(screen.getByText(/Everything happens on the page/)).toBeInTheDocument();
  }, 120000);
});

describe("PDF Studio start area", () => {
  it("clicking the center start area opens the file picker", async () => {
    const { container } = render(<PdfStudio />);
    const startArea = await screen.findByTestId("studio-start-area");
    const fileInput = container.querySelector(
      'input[type="file"][accept*="pdf"]',
    ) as HTMLInputElement | null;
    expect(fileInput).not.toBeNull();
    const clickSpy = vi.spyOn(fileInput!, "click");
    fireEvent.click(startArea);
    expect(clickSpy).toHaveBeenCalled();
  }, 120000);
});

import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, DOMMatrix, ImageData, Path2D, type Canvas } from "@napi-rs/canvas";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfStudio } from "@/components/dashboard/PdfStudio";
import { setPdfCanvasFactory, setPdfWorkerSource, type PdfCanvas } from "@/lib/pdf-tools-browser";

/**
 * PDF Studio QA sweep (2026-12-08): regression tests for the defects
 * the full-CRM audit found in the shipped studio —
 *  1. a VERTICAL line could never be drawn (the size gate rejected
 *     any drag with ~zero width, so only slanted/horizontal lines
 *     survived);
 *  2. Protect / Fill & Sign / Add text returned their result only to
 *     the result bar instead of opening it on the canvas like every
 *     other tool (Fredy's full-unification law);
 *  3. panel state leaked across documents: a Protect password typed
 *     for one file stayed filled in for the next, and the Fill & Sign
 *     printed name survived a document switch.
 */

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
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  crmState.pdfStudioRequest = null;
});
afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
});

async function textFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("TOTAL PRICE 44500", { x: 56, y: 660, size: 14, font });
  page.drawText("Some other line", { x: 56, y: 620, size: 12, font });
  return doc.save();
}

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

async function pageImg(name: string) {
  const img = await screen.findByAltText(`Page 1 of ${name}`, undefined, { timeout: 30000 });
  stubPageGeometry(img);
  return img;
}

function dragPage(img: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent.mouseDown(img, { clientX: from.x, clientY: from.y });
  fireEvent.mouseMove(img, { clientX: to.x, clientY: to.y });
  fireEvent.mouseUp(img, { clientX: to.x, clientY: to.y });
}

async function openEditStudio(bytes: Uint8Array, name: string) {
  crmState.pdfStudioRequest = { doc: { bytes, name } };
  render(<PdfStudio />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit text mode" }));
  await screen.findByText(/Everything happens on the page/, undefined, { timeout: 30000 });
  return pageImg(name);
}

describe("PDF Studio QA fixes", () => {
  it("draws a vertical line with the Line tool (zero-width drag)", async () => {
    const img = await openEditStudio(await textFixture(), "report.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Line tool" }));
    // Straight down: clientX never changes, so the drag's width is 0 —
    // the old gate read that as "too small" and refused the line.
    dragPage(img, { x: 300, y: 200 }, { x: 300, y: 500 });
    expect(
      await screen.findByText(/Line drawn and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
  }, 120000);

  it("draws a horizontal line with the Line tool (zero-height drag)", async () => {
    const img = await openEditStudio(await textFixture(), "report.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Line tool" }));
    dragPage(img, { x: 100, y: 300 }, { x: 400, y: 300 });
    expect(
      await screen.findByText(/Line drawn and saved into the file/, undefined, {
        timeout: 30000,
      }),
    ).toBeInTheDocument();
  }, 120000);

  it("Protect opens the protected file in the studio and clears the password fields", async () => {
    crmState.pdfStudioRequest = { doc: { bytes: await textFixture(), name: "report.pdf" } };
    render(<PdfStudio />);
    fireEvent.click(await screen.findByRole("button", { name: /Protect a PDF/ }));
    const password = await screen.findByLabelText(/Password to open/);
    const confirm = screen.getByLabelText(/Confirm password/);
    fireEvent.change(password, { target: { value: "open-sesame" } });
    fireEvent.change(confirm, { target: { value: "open-sesame" } });
    fireEvent.click(screen.getByRole("button", { name: /Protect with AES-256 password/ }));
    // The protected file is now the open document on the canvas (the
    // studio header names it), like every other tool's result.
    expect(
      (await screen.findAllByText(/report-protected\.pdf/, undefined, { timeout: 30000 })).length,
    ).toBeGreaterThan(0);
    // And the password typed for it does not linger for the next file
    // (the panel's document-change reset lands a frame after the swap).
    await waitFor(() => expect(password).toHaveValue(""));
    expect(confirm).toHaveValue("");
  }, 120000);

  it("Fill & Sign clears the printed name after signing swaps in the signed document", async () => {
    // A form with one fillable field, so Fill & Sign can complete and
    // its result opens on the canvas (the document changes under the
    // still-mounted panel).
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const form = doc.getForm();
    const field = form.createTextField("customer_name");
    field.addToPage(page, { x: 56, y: 700, width: 220, height: 24 });
    const bytes = await doc.save();
    crmState.pdfStudioRequest = { doc: { bytes, name: "form.pdf" } };
    render(<PdfStudio />);
    fireEvent.click(await screen.findByRole("button", { name: /Fill & Sign/ }));
    const printedName = await screen.findByLabelText(/Printed name/);
    fireEvent.change(printedName, { target: { value: "Fredy Ortez" } });
    const fieldInput = await screen.findByLabelText(/customer_name/);
    fireEvent.change(fieldInput, { target: { value: "Maria" } });
    fireEvent.click(screen.getByRole("button", { name: "Fill & sign" }));
    // The signed file opened in the studio…
    expect(
      (await screen.findAllByText(/form-signed\.pdf/, undefined, { timeout: 30000 })).length,
    ).toBeGreaterThan(0);
    // …and the printed name from the signing did not stay staged.
    await waitFor(() => expect(screen.getByLabelText(/Printed name/)).toHaveValue(""), {
      timeout: 10000,
    });
  }, 120000);
});

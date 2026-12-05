import { Blob as NodeBlob } from "node:buffer";
import { resolve } from "node:path";
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  detectPdfImages,
  extractPdfImage,
  movePdfImage,
  removePdfImage,
  addPdfImage,
  addPdfRect,
} from "@/lib/pdf-elements";
import {
  extractPdfTextLines,
  exportPdfToText,
  imageSamplesToPng,
  renderPdfPages,
  setPdfCanvasFactory,
  setPdfWorkerSource,
  type PdfCanvas,
} from "@/lib/pdf-tools-browser";
import { buildTextLines, type PdfTextLine } from "@/lib/pdf-text-lines";
import {
  getPdfLineStyle,
  replacePdfTextLine,
  standardFontForBaseFont,
} from "@/lib/pdf-text-replace";

// ---------------------------------------------------------------------------
// Test-realm setup: this Node build lacks a few stage-4 APIs pdf.js 6 uses
// (standard in current browsers). Polyfill them in both realms.
// ---------------------------------------------------------------------------
{
  const patchMap = (MapCtor: typeof Map) => {
    const proto = MapCtor.prototype as unknown as {
      getOrInsert?: (key: unknown, value: unknown) => unknown;
      getOrInsertComputed?: (key: unknown, fn: (key: unknown) => unknown) => unknown;
    };
    if (typeof proto.getOrInsertComputed !== "function") {
      proto.getOrInsertComputed = function (this: Map<unknown, unknown>, key, fn) {
        if (!this.has(key)) this.set(key, fn(key));
        return this.get(key);
      };
      proto.getOrInsert = function (this: Map<unknown, unknown>, key, value) {
        if (!this.has(key)) this.set(key, value);
        return this.get(key);
      };
    }
  };
  const patchWeakMap = (WeakMapCtor: typeof WeakMap) => {
    const proto = WeakMapCtor.prototype as unknown as {
      getOrInsert?: (key: object, value: unknown) => unknown;
      getOrInsertComputed?: (key: object, fn: (key: object) => unknown) => unknown;
      has: (key: object) => boolean;
      set: (key: object, value: unknown) => unknown;
      get: (key: object) => unknown;
    };
    if (typeof proto.getOrInsertComputed !== "function") {
      proto.getOrInsertComputed = function (this: WeakMap<object, unknown>, key, fn) {
        if (!this.has(key)) this.set(key, fn(key));
        return this.get(key);
      };
      proto.getOrInsert = function (this: WeakMap<object, unknown>, key, value) {
        if (!this.has(key)) this.set(key, value);
        return this.get(key);
      };
    }
  };
  const patchUint8 = (Uint8Ctor: typeof Uint8Array) => {
    const proto = Object.getPrototypeOf(Uint8Ctor.prototype) as Record<string, unknown>;
    if (typeof (new Uint8Ctor(0) as unknown as Record<string, unknown>)["toHex"] !== "function") {
      proto["toHex"] = function (this: Uint8Array) {
        return [...this].map((b) => b.toString(16).padStart(2, "0")).join("");
      };
    }
    const ctor = Uint8Ctor as unknown as {
      fromBase64?: (base64: string) => Uint8Array;
      fromHex?: (hex: string) => Uint8Array;
    };
    if (typeof ctor.fromBase64 !== "function") {
      ctor.fromBase64 = (base64: string) => {
        const binary = atob(base64.replace(/\s/g, ""));
        return Uint8Ctor.from(binary, (ch) => ch.charCodeAt(0));
      };
      ctor.fromHex = (hex: string) => {
        const out = new Uint8Ctor(hex.length / 2);
        for (let i = 0; i < out.length; i++) {
          out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        }
        return out;
      };
    }
  };
  const patchPromise = (PromiseCtor: typeof Promise) => {
    const ctor = PromiseCtor as unknown as {
      try?: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => Promise<unknown>;
    };
    if (typeof ctor.try !== "function") {
      ctor.try = (fn, ...args) => new PromiseCtor((resolve) => resolve(fn(...args)));
    }
  };
  const patchMath = (MathObj: typeof Math) => {
    if (typeof (MathObj as { sumPrecise?: unknown }).sumPrecise !== "function") {
      Object.defineProperty(MathObj, "sumPrecise", {
        value: (items: Iterable<number>) => {
          let sum = 0;
          let compensation = 0;
          for (const value of items) {
            const next = sum + value;
            if (Math.abs(sum) >= Math.abs(value)) {
              compensation += sum - next + value;
            } else {
              compensation += value - next + sum;
            }
            sum = next;
          }
          return sum + compensation;
        },
      });
    }
  };
  patchMap(Map);
  patchWeakMap(WeakMap);
  patchUint8(Uint8Array);
  patchPromise(Promise);
  patchMath(Math);
  const win = globalThis as unknown as {
    window?: {
      Map: typeof Map;
      WeakMap: typeof WeakMap;
      Uint8Array: typeof Uint8Array;
      Promise: typeof Promise;
      Math: typeof Math;
    };
  };
  if (win.window) {
    patchMap(win.window.Map);
    patchWeakMap(win.window.WeakMap);
    patchUint8(win.window.Uint8Array);
    patchPromise(win.window.Promise);
    patchMath(win.window.Math);
  }
  (globalThis as Record<string, unknown>)["DOMMatrix"] ??= DOMMatrix;
  (globalThis as Record<string, unknown>)["ImageData"] ??= ImageData;
  (globalThis as Record<string, unknown>)["Path2D"] ??= Path2D;
}

// Canvas/worker seams backed by @napi-rs/canvas, mirroring
// pdf-studio.test.ts so the production code paths run headlessly.
setPdfWorkerSource(resolve(process.cwd(), "src/test/pdfjs-worker.mjs"));
setPdfCanvasFactory((width, height) => {
  const canvas = createCanvas(width, height);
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

async function fixturePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  page.drawText("ROOF MEASUREMENT REPORT", { x: 56, y: 720, size: 17, font: bold });
  page.drawText("TOTAL PRICE 44500", { x: 56, y: 660, size: 14, font: helvetica });
  const label = "Customer:";
  page.drawText(label, { x: 56, y: 620, size: 12, font: bold });
  page.drawText(" Fredy Ortez", {
    x: 56 + bold.widthOfTextAtSize(label, 12),
    y: 620,
    size: 12,
    font: helvetica,
  });
  page.drawText("ROOF  TYPE   METAL", { x: 56, y: 580, size: 12, font: helvetica });
  page.drawText("DELETE THIS LINE", { x: 56, y: 540, size: 12, font: helvetica });
  return doc.save();
}

function linesOf(bytes: Uint8Array) {
  return extractPdfTextLines(bytes);
}

async function pageLines(bytes: Uint8Array, page = 0): Promise<PdfTextLine[]> {
  const extraction = await linesOf(bytes);
  return extraction.lines.filter((line) => line.page === page);
}

function findLine(lines: PdfTextLine[], text: string): PdfTextLine {
  const line = lines.find((entry) => entry.text === text);
  if (!line)
    throw new Error(`Line not found: ${text} in ${JSON.stringify(lines.map((l) => l.text))}`);
  return line;
}

describe("line grouping", () => {
  it("groups items on one baseline and splits wide gaps and new baselines", () => {
    const lines = buildTextLines(0, [
      { text: "Hello", x: 10, y: 100, width: 30, size: 12 },
      { text: " world", x: 40, y: 100.5, width: 34, size: 12 },
      { text: "Far cell", x: 300, y: 100, width: 40, size: 12 },
      { text: "Next row", x: 10, y: 80, width: 45, size: 12 },
    ]);
    expect(lines.map((line) => line.text)).toEqual(["Hello world", "Far cell", "Next row"]);
    expect(lines[0]?.width).toBeCloseTo(64, 0);
  });

  it("maps base font names to standard fonts", () => {
    expect(standardFontForBaseFont("Helvetica-Bold")).toBe(StandardFonts.HelveticaBold);
    expect(standardFontForBaseFont("ABCDEE+TimesNewRomanPS-ItalicMT")).toBe(
      StandardFonts.TimesRomanItalic,
    );
    expect(standardFontForBaseFont("CourierNew")).toBe(StandardFonts.Courier);
    expect(standardFontForBaseFont("SomeCustomEmbeddedFont")).toBeNull();
  });
});

describe("Edit Text on a born-digital PDF", () => {
  it("extracts the fixture's lines", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    expect(lines.map((line) => line.text)).toEqual([
      "ROOF MEASUREMENT REPORT",
      "TOTAL PRICE 44500",
      "Customer: Fredy Ortez",
      "ROOF TYPE METAL",
      "DELETE THIS LINE",
    ]);
  }, 60000);

  it("replaces a line in the content stream: new text is real text, old text is gone", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    const target = findLine(lines, "TOTAL PRICE 44500");
    const result = await replacePdfTextLine(bytes, 0, target, lines, "TOTAL PRICE 46500");
    expect(result.method).toBe("stream");
    const after = await linesOf(result.bytes);
    const texts = after.lines.map((line) => line.text);
    expect(texts).toContain("TOTAL PRICE 46500");
    expect(texts).not.toContain("TOTAL PRICE 44500");
    expect(texts).toContain("ROOF MEASUREMENT REPORT");
    expect(texts).toContain("Customer: Fredy Ortez");
  }, 60000);

  it("keeps the matched bold font when editing a bold line", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    const target = findLine(lines, "ROOF MEASUREMENT REPORT");
    const styleBefore = await getPdfLineStyle(bytes, 0, target, lines);
    expect(styleBefore?.standardFont).toBe(StandardFonts.HelveticaBold);
    const result = await replacePdfTextLine(bytes, 0, target, lines, "ROOF REPORT — REVISED");
    expect(result.method).toBe("stream");
    expect(result.fontSubstituted).toBe(false);
    const afterLines = await pageLines(result.bytes);
    const redrawn = findLine(afterLines, "ROOF REPORT — REVISED");
    const styleAfter = await getPdfLineStyle(result.bytes, 0, redrawn, afterLines);
    expect(styleAfter?.standardFont).toBe(StandardFonts.HelveticaBold);
  }, 60000);

  it("edits a line drawn by two separate text runs as one line", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    const target = findLine(lines, "Customer: Fredy Ortez");
    const result = await replacePdfTextLine(bytes, 0, target, lines, "Customer: Maria Piega");
    expect(result.method).toBe("stream");
    const texts = (await pageLines(result.bytes)).map((line) => line.text);
    expect(texts).toContain("Customer: Maria Piega");
    expect(texts).not.toContain("Customer: Fredy Ortez");
  }, 60000);

  it("edits a line whose words are separated by wide space runs", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    // pdf.js reports the wide space runs as single spaces; the
    // content stream still carries the original spacing, and the
    // whitespace-stripped pairing is what joins them up.
    const target = findLine(lines, "ROOF TYPE METAL");
    const result = await replacePdfTextLine(bytes, 0, target, lines, "ROOF TYPE TILE");
    expect(result.method).toBe("stream");
    const texts = (await pageLines(result.bytes)).map((line) => line.text);
    expect(texts).toContain("ROOF TYPE TILE");
    expect(texts.some((text) => text.includes("METAL"))).toBe(false);
  }, 60000);

  it("deletes a line when the replacement is empty", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    const target = findLine(lines, "DELETE THIS LINE");
    const result = await replacePdfTextLine(bytes, 0, target, lines, "");
    expect(result.method).toBe("stream");
    const texts = (await pageLines(result.bytes)).map((line) => line.text);
    expect(texts).not.toContain("DELETE THIS LINE");
    expect(texts).toContain("TOTAL PRICE 44500");
  }, 60000);

  it("moves a line to a new position, leaving nothing at the old one", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    const target = findLine(lines, "TOTAL PRICE 44500");
    const result = await replacePdfTextLine(bytes, 0, target, lines, target.text, {
      x: 200,
      y: 300,
    });
    expect(result.method).toBe("stream");
    const moved = findLine(await pageLines(result.bytes), "TOTAL PRICE 44500");
    expect(moved.x).toBeCloseTo(200, 0);
    expect(moved.y).toBeCloseTo(300, 0);
  }, 60000);

  it("restyles a line with the chosen font, size and color", async () => {
    const bytes = await fixturePdf();
    const lines = await pageLines(bytes);
    const target = findLine(lines, "TOTAL PRICE 44500");
    const result = await replacePdfTextLine(bytes, 0, target, lines, "TOTAL PRICE 46500", {
      font: StandardFonts.TimesRomanBold,
      size: 20,
      color: { r: 1, g: 0, b: 0 },
    });
    expect(result.method).toBe("stream");
    const afterLines = await pageLines(result.bytes);
    const redrawn = findLine(afterLines, "TOTAL PRICE 46500");
    const style = await getPdfLineStyle(result.bytes, 0, redrawn, afterLines);
    expect(style?.standardFont).toBe(StandardFonts.TimesRomanBold);
    expect(style?.size).toBe(20);
    expect(style?.color.r).toBeCloseTo(1, 2);
    expect(style?.color.g).toBeCloseTo(0, 2);
  }, 60000);

  it("handles TJ arrays and literal strings in a hand-written content stream", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    page.drawText("ANCHOR LINE", { x: 56, y: 720, size: 12, font });
    const { getPageResources } = await import("@/lib/pdf-content-stream");
    const resources = getPageResources(doc.context, page);
    const fonts = doc.context.lookup(resources?.get(PDFName.of("Font")));
    const fontName = (fonts as PDFDict).entries()[0]![0].asString().replace("/", "");
    const ops = [
      "BT",
      `/${fontName} 12 Tf`,
      "0 0 0 rg",
      "1 0 0 1 56 500 Tm",
      "(Literal Text) Tj",
      "0 -24 Td",
      "[(TJ Ar) 30 (ray Text)] TJ",
      "ET",
    ].join("\n");
    const { latin1ToBytes } = await import("@/lib/pdf-content-stream");
    const extra = doc.context.flateStream(latin1ToBytes(ops));
    const extraRef = doc.context.register(extra);
    const contents = doc.context.lookup(page.node.get(PDFName.of("Contents")));
    if (contents instanceof PDFArray) {
      contents.push(extraRef);
    } else {
      const array = PDFArray.withContext(doc.context);
      const existing = page.node.get(PDFName.of("Contents"));
      if (existing) array.push(existing);
      array.push(extraRef);
      page.node.set(PDFName.of("Contents"), array);
    }
    const bytes = await doc.save();
    const lines = await pageLines(bytes);
    expect(lines.map((line) => line.text)).toContain("Literal Text");
    expect(lines.map((line) => line.text)).toContain("TJ Array Text");
    const literal = findLine(lines, "Literal Text");
    const result = await replacePdfTextLine(bytes, 0, literal, lines, "Literal Replaced");
    expect(result.method).toBe("stream");
    // Re-extract before the second edit: line ids belong to one
    // extraction and must never be mixed across documents.
    const freshLines = await pageLines(result.bytes);
    const tj = findLine(freshLines, "TJ Array Text");
    const result2 = await replacePdfTextLine(result.bytes, 0, tj, freshLines, "TJ Replaced");
    expect(result2.method).toBe("stream");
    const texts = (await pageLines(result2.bytes)).map((line) => line.text);
    expect(texts).toContain("Literal Replaced");
    expect(texts).toContain("TJ Replaced");
    expect(texts).not.toContain("Literal Text");
    expect(texts).not.toContain("TJ Array Text");
    expect(texts).toContain("ANCHOR LINE");
  }, 60000);

  it("falls back to cover on a rotated page, honestly", async () => {
    const bytes = await fixturePdf();
    const doc = await PDFDocument.load(bytes);
    doc.getPage(0).setRotation(degrees(90));
    const rotated = await doc.save();
    // Extraction reports no lines for rotated pages; synthesize the
    // line from the upright extraction to drive the replace call.
    const lines = await pageLines(bytes);
    const target = findLine(lines, "TOTAL PRICE 44500");
    const result = await replacePdfTextLine(rotated, 0, target, lines, "TOTAL PRICE 1");
    expect(result.method).toBe("cover");
    const text = await exportPdfToText(result.bytes);
    expect(text).toContain("TOTAL PRICE 1");
  }, 60000);

  it("falls back to cover when the text lives in a Form XObject — and the old text stays in the file", async () => {
    const source = await fixturePdf();
    const doc = await PDFDocument.create();
    const embedded = await doc.embedPdf(source);
    const page = doc.addPage([612, 792]);
    page.drawPage(embedded[0]!, { x: 0, y: 0 });
    const wrapped = await doc.save();
    const lines = await pageLines(wrapped);
    const target = findLine(lines, "TOTAL PRICE 44500");
    const result = await replacePdfTextLine(wrapped, 0, target, lines, "TOTAL PRICE 99999");
    expect(result.method).toBe("cover");
    const text = await exportPdfToText(result.bytes);
    // Honesty lock: cover draws the new text but cannot remove the
    // XObject's words from the text layer — the result must say so
    // via method, and the old text provably remains extractable.
    expect(text).toContain("TOTAL PRICE 99999");
    expect(text).toContain("TOTAL PRICE 44500");
  }, 60000);
});

describe("page elements: images and rectangles", () => {
  async function jpegBytes(): Promise<Uint8Array> {
    const canvas = createCanvas(40, 20);
    const context = canvas.getContext("2d");
    context.fillStyle = "#cc2222";
    context.fillRect(0, 0, 40, 20);
    return new Uint8Array(await canvas.encode("jpeg", 90));
  }

  async function pdfWithImage(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const jpg = await doc.embedJpg(await jpegBytes());
    const page = doc.addPage([612, 792]);
    page.drawText("INVOICE WITH LOGO", { x: 56, y: 720, size: 14, font: helvetica });
    page.drawImage(jpg, { x: 100, y: 600, width: 120, height: 60 });
    return doc.save();
  }

  it("detects a placed image with its rectangle and pixel size", async () => {
    const bytes = await pdfWithImage();
    const placements = await detectPdfImages(bytes, 0);
    expect(placements).toHaveLength(1);
    const placement = placements[0]!;
    expect(placement.x).toBeCloseTo(100, 0);
    expect(placement.y).toBeCloseTo(600, 0);
    expect(placement.width).toBeCloseTo(120, 0);
    expect(placement.height).toBeCloseTo(60, 0);
    expect(placement.pixelWidth).toBe(40);
    expect(placement.pixelHeight).toBe(20);
    expect(placement.rotated).toBe(false);
  }, 60000);

  it("extracts a JPEG image byte for byte and moves it", async () => {
    const bytes = await pdfWithImage();
    const [placement] = await detectPdfImages(bytes, 0);
    const extracted = await extractPdfImage(bytes, placement!);
    expect(extracted?.kind).toBe("jpg");
    const moved = await movePdfImage(
      bytes,
      placement!,
      { kind: "jpg", bytes: (extracted as { kind: "jpg"; bytes: Uint8Array }).bytes },
      { x: 300, y: 200, width: 120, height: 60 },
    );
    const after = await detectPdfImages(moved, 0);
    expect(after).toHaveLength(1);
    expect(after[0]?.x).toBeCloseTo(300, 0);
    expect(after[0]?.y).toBeCloseTo(200, 0);
  }, 60000);

  it("deletes an image so it is absent after reopen", async () => {
    const bytes = await pdfWithImage();
    const [placement] = await detectPdfImages(bytes, 0);
    const removed = await removePdfImage(bytes, placement!);
    expect(await detectPdfImages(removed, 0)).toHaveLength(0);
    const text = await exportPdfToText(removed);
    expect(text).toContain("INVOICE WITH LOGO");
  }, 60000);

  it("adds an image and a colored rectangle that are really in the file", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.drawText("BLANK PAGE", {
      x: 56,
      y: 720,
      size: 12,
      font: await doc.embedFont(StandardFonts.Helvetica),
    });
    const base = await doc.save();
    const withImage = await addPdfImage(
      base,
      0,
      { kind: "jpg", bytes: await jpegBytes() },
      {
        x: 50,
        y: 500,
        width: 80,
        height: 40,
      },
    );
    const placements = await detectPdfImages(withImage, 0);
    expect(placements).toHaveLength(1);
    expect(placements[0]?.x).toBeCloseTo(50, 0);

    const withRect = await addPdfRect(
      withImage,
      0,
      { x: 200, y: 500, width: 100, height: 50 },
      { r: 1, g: 0, b: 0 },
    );
    const rendered = await renderPdfPages(withRect, 72);
    const renderedPage = rendered[0]!;
    const context = renderedPage.canvas.getContext("2d") as unknown as {
      getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray };
    };
    const centerX = Math.round((250 / 612) * renderedPage.canvas.width);
    const centerY = Math.round(((792 - 525) / 792) * renderedPage.canvas.height);
    const pixel = context.getImageData(centerX, centerY, 1, 1).data;
    expect(pixel[0]).toBeGreaterThan(200);
    expect(pixel[1]).toBeLessThan(80);
    expect(pixel[2]).toBeLessThan(80);
  }, 60000);

  it("re-encodes raw extracted samples to PNG through the canvas seam", async () => {
    const samples = new Uint8Array(4 * 2 * 3);
    for (let index = 0; index < samples.length; index++) samples[index] = 120;
    const png = await imageSamplesToPng(samples, 4, 2, "rgb");
    expect(png).not.toBeNull();
    expect(png!.subarray(0, 4)).toEqual(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]));
  }, 60000);
});

/**
 * Page-element tools for PDF Studio: detect, remove, move and add
 * embedded images, and draw colored rectangles — all with pdf-lib
 * (MIT) and the shared content-stream machinery.
 *
 * Image detection reads the page's content streams and tracks the
 * transformation matrix, so each image placed directly on the page
 * (a `/Name Do` operator) is reported with the exact rectangle it
 * occupies and the byte range that places it. Removing an image
 * excises that placement from the stream — the picture is gone from
 * the saved file, not covered up. Moving re-embeds the extracted
 * picture at the new spot; extraction is only offered when it is
 * clean (a JPEG stream is copied byte for byte; raw samples are
 * re-encoded by the caller through the canvas seam). Anything the
 * parser cannot see — images inside Form XObjects, images with
 * transparency masks or exotic encodings — is reported as
 * not-extractable rather than faked, and the panel falls back to
 * covering, labelled as covering.
 */

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
  rgb,
  type PDFPage,
} from "pdf-lib";
import {
  bytesToLatin1,
  exciseRanges,
  getPageContentStreams,
  getPageResources,
  rewriteStreamContents,
  tokenizeContentStream,
  type ContentToken,
} from "./pdf-content-stream";
import type { PdfRgb } from "./pdf-text-replace";

export type PdfImagePlacement = {
  /** Stable id within one detection pass: `${page}:${name}:${n}`. */
  id: string;
  page: number;
  /** XObject resource name (without the slash). */
  name: string;
  /** Occupied rectangle in PDF points (y from the bottom). */
  x: number;
  y: number;
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
  /** Placed with rotation or skew — deletable, but not movable here. */
  rotated: boolean;
  streamIndex: number;
  /** Byte range of the placement inside that (decoded) stream. */
  start: number;
  end: number;
};

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Compose: apply `inner` first, then `outer`. */
function compose(outer: Matrix, inner: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function applyToPoint(matrix: Matrix, x: number, y: number): { x: number; y: number } {
  const [a, b, c, d, e, f] = matrix;
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

function nameOf(value: unknown): string {
  if (value && typeof value === "object" && "asString" in value) {
    return String((value as { asString: () => string }).asString());
  }
  return "";
}

function imageDicts(doc: PDFDocument, page: PDFPage): Map<string, PDFDict> {
  const context = doc.context;
  const images = new Map<string, PDFDict>();
  const resources = getPageResources(context, page);
  if (!resources) return images;
  const xobjects = context.lookup(resources.get(PDFName.of("XObject")));
  if (!(xobjects instanceof PDFDict)) return images;
  for (const [nameObject, refOrObject] of xobjects.entries()) {
    const candidate = context.lookup(refOrObject);
    // An image XObject is a stream; its dictionary rides on the stream.
    const candidateDict =
      candidate instanceof PDFRawStream
        ? candidate.dict
        : candidate instanceof PDFDict
          ? candidate
          : null;
    if (!candidateDict) continue;
    if (nameOf(context.lookup(candidateDict.get(PDFName.of("Subtype")))) === "/Image") {
      images.set(nameObject.asString().replace(/^\//, ""), candidateDict);
    }
  }
  return images;
}

function numberEntry(dict: PDFDict, doc: PDFDocument, key: string): number {
  const value = doc.context.lookup(dict.get(PDFName.of(key)));
  return value instanceof PDFNumber ? value.asNumber() : 0;
}

/**
 * Detect the images placed directly on one page, with their occupied
 * rectangles and the byte ranges that place them.
 */
export async function detectPdfImages(
  bytes: Uint8Array,
  pageIndex: number,
): Promise<PdfImagePlacement[]> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const images = imageDicts(doc, page);
  if (images.size === 0) return [];
  const streams = getPageContentStreams(doc, page);
  const placements: PdfImagePlacement[] = [];
  const occurrences = new Map<string, number>();

  streams.forEach((stream, streamIndex) => {
    let decoded: Uint8Array;
    try {
      decoded = decodePDFRawStream(stream).decode();
    } catch {
      return;
    }
    const tokens = tokenizeContentStream(bytesToLatin1(decoded));
    let ctm: Matrix = [...IDENTITY];
    const ctmStack: Matrix[] = [];
    let operands: ContentToken[] = [];
    // The operator just before the current one, for q/cm/Do patterns.
    let previousOp: { raw: string; start: number } | null = null;
    let pendingCm: { start: number; wrappedByQ: boolean; qStart: number } | null = null;

    for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
      const token = tokens[tokenIndex]!;
      if (token.kind !== "op") {
        operands.push(token);
        continue;
      }
      const operator = token.raw;
      if (operator === "q") {
        ctmStack.push(ctm);
        pendingCm = null;
      } else if (operator === "Q") {
        ctm = ctmStack.pop() ?? [...IDENTITY];
        pendingCm = null;
      } else if (operator === "cm") {
        const values = operands
          .filter((entry) => entry.kind === "number")
          .map((entry) => parseFloat(entry.raw));
        if (values.length >= 6) {
          const matrix = values.slice(0, 6) as Matrix;
          // cm concatenates: the new matrix applies inside the space
          // the current CTM establishes (translate-then-scale emits
          // the translation first, the scale second, and the scale
          // must act on the unit square before the translation).
          ctm = compose(ctm, matrix);
          pendingCm = {
            start: operands[0]?.start ?? token.start,
            wrappedByQ: previousOp?.raw === "q",
            qStart: previousOp?.start ?? 0,
          };
        }
      } else if (operator === "Do") {
        const nameToken = operands.find((entry) => entry.kind === "name");
        const image = nameToken ? images.get(nameToken.raw) : undefined;
        if (nameToken && image) {
          const corners = [
            applyToPoint(ctm, 0, 0),
            applyToPoint(ctm, 1, 0),
            applyToPoint(ctm, 0, 1),
            applyToPoint(ctm, 1, 1),
          ];
          const xs = corners.map((corner) => corner.x);
          const ys = corners.map((corner) => corner.y);
          const x = Math.min(...xs);
          const y = Math.min(...ys);
          let start = nameToken.start;
          let end = token.end;
          if (pendingCm) {
            start = pendingCm.start;
            // A dedicated q … cm … Do … Q wrapper goes with it.
            if (pendingCm.wrappedByQ) {
              const nextOp = tokens.slice(tokenIndex + 1).find((entry) => entry.kind === "op");
              if (nextOp && nextOp.raw === "Q") {
                start = pendingCm.qStart;
                end = nextOp.end;
              }
            }
          }
          const occurrence = occurrences.get(nameToken.raw) ?? 0;
          occurrences.set(nameToken.raw, occurrence + 1);
          placements.push({
            id: `${pageIndex}:${nameToken.raw}:${occurrence}`,
            page: pageIndex,
            name: nameToken.raw,
            x,
            y,
            width: Math.max(...xs) - x,
            height: Math.max(...ys) - y,
            pixelWidth: numberEntry(image, doc, "Width"),
            pixelHeight: numberEntry(image, doc, "Height"),
            rotated: Math.abs(ctm[1]) > 0.01 || Math.abs(ctm[2]) > 0.01,
            streamIndex,
            start,
            end,
          });
        }
        pendingCm = null;
      } else {
        pendingCm = null;
      }
      previousOp = { raw: operator, start: operands[0]?.start ?? token.start };
      operands = [];
    }
  });
  return placements;
}

/** Remove one detected image placement from the document. */
export async function removePdfImage(
  bytes: Uint8Array,
  placement: PdfImagePlacement,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(placement.page);
  const streams = getPageContentStreams(doc, page);
  const stream = streams[placement.streamIndex];
  if (!stream) throw new Error("That image's placement could not be found again.");
  const decoded = decodePDFRawStream(stream).decode();
  rewriteStreamContents(
    doc,
    stream,
    exciseRanges(decoded, [{ start: placement.start, end: placement.end }]),
  );
  return doc.save();
}

export type ExtractedPdfImage =
  | { kind: "jpg"; bytes: Uint8Array }
  | {
      kind: "raw";
      samples: Uint8Array;
      width: number;
      height: number;
      colorSpace: "rgb" | "gray";
    };

function filterNames(doc: PDFDocument, dict: PDFDict): string[] {
  const filter = doc.context.lookup(dict.get(PDFName.of("Filter")));
  if (filter instanceof PDFName) return [filter.asString().replace(/^\//, "")];
  if (filter instanceof PDFArray) {
    const names: string[] = [];
    for (let index = 0; index < filter.size(); index++) {
      const entry = doc.context.lookup(filter.get(index));
      if (entry instanceof PDFName) names.push(entry.asString().replace(/^\//, ""));
    }
    return names;
  }
  return [];
}

/**
 * Extract an embedded image's picture data when that can be done
 * cleanly: a JPEG stream is copied byte for byte; uncompressed/raw
 * 8-bit RGB or grayscale samples are returned for PNG re-encoding.
 * Anything else (transparency masks, predictors, JPX/JBIG2, CMYK…)
 * returns null — the caller reports it instead of faking the move.
 */
export async function extractPdfImage(
  bytes: Uint8Array,
  placement: PdfImagePlacement,
): Promise<ExtractedPdfImage | null> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(placement.page);
  const images = imageDicts(doc, page);
  const dict = images.get(placement.name);
  if (!dict) return null;
  // The XObject dict is the image stream itself.
  const resources = getPageResources(doc.context, page);
  if (!resources) return null;
  const xobjects = doc.context.lookup(resources.get(PDFName.of("XObject")));
  if (!(xobjects instanceof PDFDict)) return null;
  let stream: PDFRawStream | null = null;
  for (const [nameObject, refOrObject] of xobjects.entries()) {
    if (nameObject.asString().replace(/^\//, "") !== placement.name) continue;
    const resolved = doc.context.lookup(refOrObject);
    if (resolved instanceof PDFRawStream) stream = resolved;
  }
  if (!stream) return null;
  if (doc.context.lookup(dict.get(PDFName.of("SMask")))) return null;
  if (doc.context.lookup(dict.get(PDFName.of("Mask")))) return null;
  const filters = filterNames(doc, dict);
  if (filters.length === 1 && filters[0] === "DCTDecode") {
    return { kind: "jpg", bytes: stream.getContents().slice() };
  }
  if (filters.length > 1 || (filters.length === 1 && filters[0] !== "FlateDecode")) return null;
  const width = numberEntry(dict, doc, "Width");
  const height = numberEntry(dict, doc, "Height");
  if (!(width > 0) || !(height > 0)) return null;
  if (numberEntry(dict, doc, "BitsPerComponent") !== 8) return null;
  const decodeParms = doc.context.lookup(dict.get(PDFName.of("DecodeParms")));
  if (decodeParms instanceof PDFDict) {
    const predictor = decodeParms.get(PDFName.of("Predictor"));
    const predictorValue = predictor instanceof PDFNumber ? predictor.asNumber() : 1;
    if (predictorValue > 1) return null;
  }
  const colorSpace = doc.context.lookup(dict.get(PDFName.of("ColorSpace")));
  let components: 1 | 3;
  if (colorSpace instanceof PDFName) {
    if (colorSpace.asString() === "/DeviceRGB") components = 3;
    else if (colorSpace.asString() === "/DeviceGray") components = 1;
    else return null;
  } else if (colorSpace instanceof PDFArray) {
    // ICCBased: trust the alternate space's component count via N.
    const icc = doc.context.lookup(colorSpace.get(1));
    if (!(icc instanceof PDFDict)) return null;
    const n = numberEntry(icc, doc, "N");
    if (n === 3) components = 3;
    else if (n === 1) components = 1;
    else return null;
  } else return null;
  let samples: Uint8Array;
  try {
    samples = decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
  const expected = width * height * components;
  if (samples.length < expected) return null;
  return {
    kind: "raw",
    samples: samples.slice(0, expected),
    width,
    height,
    colorSpace: components === 3 ? "rgb" : "gray",
  };
}

/** Draw an image onto a page at an exact rectangle. */
export async function addPdfImage(
  bytes: Uint8Array,
  pageIndex: number,
  image: { kind: "png" | "jpg"; bytes: Uint8Array },
  rect: { x: number; y: number; width: number; height: number },
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const embedded =
    image.kind === "png" ? await doc.embedPng(image.bytes) : await doc.embedJpg(image.bytes);
  page.drawImage(embedded, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  return doc.save();
}

/** Move a detected image: remove its placement, re-embed at the new rectangle. */
export async function movePdfImage(
  bytes: Uint8Array,
  placement: PdfImagePlacement,
  image: { kind: "png" | "jpg"; bytes: Uint8Array },
  rect: { x: number; y: number; width: number; height: number },
): Promise<Uint8Array> {
  const removed = await removePdfImage(bytes, placement);
  return addPdfImage(removed, placement.page, image, rect);
}

/** Draw a filled rectangle (a real vector shape) onto a page. */
export async function addPdfRect(
  bytes: Uint8Array,
  pageIndex: number,
  rect: { x: number; y: number; width: number; height: number },
  color: PdfRgb,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    color: rgb(color.r, color.g, color.b),
  });
  return doc.save();
}

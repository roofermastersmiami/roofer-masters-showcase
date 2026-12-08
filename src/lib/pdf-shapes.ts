/**
 * Drawn shapes for PDF Studio's Edit tool: rectangles, ellipses,
 * triangles and lines a roofer draws on a page, with fill / outline
 * colors — the shape tools every graphics program since Photoshop
 * has taught people to expect.
 *
 * How a shape lives in the file: each shape is painted by its own
 * content stream, appended to the page's Contents by pdf-lib, whose
 * decoded text begins with a one-line marker comment carrying the
 * shape's kind, exact geometry and colors, followed by the ordinary
 * path-painting operators that render it:
 *
 *   %RM-SHAPE1 rect 100 600 150 80 ffd400 1a33e6 3
 *   q
 *   1 0.843 0 rg
 *   ...
 *   Q
 *
 * Detection is therefore exact, not a guess: a stream that starts
 * with the marker IS one of this editor's shapes, with its geometry
 * read back from the marker — never a heuristic scan over the file's
 * original vector art (the experiment behind this module showed
 * pdf-lib's own draw operators are parseable but kind classification
 * from raw paths is guesswork, and original artwork would
 * false-positive). Shapes drawn here stay selectable, movable,
 * resizable, recolorable and removable across save / reopen cycles;
 * shapes baked into a file by other programs are not claimed.
 *
 * Editing mirrors pdf-elements: remove excises the shape's stream
 * contents (the stream stays, empty — nothing else in the file is
 * touched), and move / resize / recolor regenerate the stream's
 * operators from the shape record.
 */

import { PDFDocument, decodePDFRawStream } from "pdf-lib";
import {
  bytesToLatin1,
  getPageContentStreams,
  latin1ToBytes,
  rewriteStreamContents,
} from "./pdf-content-stream";
import type { PdfRgb } from "./pdf-text-replace";

export type PdfShapeKind = "rect" | "ellipse" | "triangle" | "line";

/**
 * A shape drawn with the Edit tool. `points` carries the geometry in
 * PDF points (y from the bottom of the page), per kind:
 * rect [x, y, width, height] · ellipse [cx, cy, rx, ry] ·
 * triangle [x1, y1, x2, y2, x3, y3] · line [x1, y1, x2, y2].
 */
export type PdfShape = {
  /** Stable id within one detection pass: `${page}:${streamIndex}`. */
  id: string;
  page: number;
  kind: PdfShapeKind;
  points: number[];
  fill: PdfRgb | null;
  stroke: PdfRgb | null;
  strokeWidth: number;
  streamIndex: number;
};

export type NewPdfShape = Omit<PdfShape, "id" | "streamIndex">;

const MARKER = "%RM-SHAPE1";
const GEOMETRY_COUNT: Record<PdfShapeKind, number> = {
  rect: 4,
  ellipse: 4,
  triangle: 6,
  line: 4,
};

function fmt(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function colorToHex(color: PdfRgb | null): string {
  if (!color) return "-";
  const part = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `${part(color.r)}${part(color.g)}${part(color.b)}`;
}

function hexToColor(hex: string): PdfRgb | null {
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  const value = parseInt(hex, 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

function colorOps(color: PdfRgb): string {
  return `${fmt(color.r)} ${fmt(color.g)} ${fmt(color.b)}`;
}

const ELLIPSE_KAPPA = 0.5522847498307936;

function pathOps(shape: NewPdfShape): string {
  const p = shape.points;
  switch (shape.kind) {
    case "rect":
      return `${fmt(p[0]!)} ${fmt(p[1]!)} ${fmt(p[2]!)} ${fmt(p[3]!)} re`;
    case "ellipse": {
      const [cx, cy, rx, ry] = p as [number, number, number, number];
      const kx = ELLIPSE_KAPPA * rx;
      const ky = ELLIPSE_KAPPA * ry;
      return [
        `${fmt(cx + rx)} ${fmt(cy)} m`,
        `${fmt(cx + rx)} ${fmt(cy + ky)} ${fmt(cx + kx)} ${fmt(cy + ry)} ${fmt(cx)} ${fmt(cy + ry)} c`,
        `${fmt(cx - kx)} ${fmt(cy + ry)} ${fmt(cx - rx)} ${fmt(cy + ky)} ${fmt(cx - rx)} ${fmt(cy)} c`,
        `${fmt(cx - rx)} ${fmt(cy - ky)} ${fmt(cx - kx)} ${fmt(cy - ry)} ${fmt(cx)} ${fmt(cy - ry)} c`,
        `${fmt(cx + kx)} ${fmt(cy - ry)} ${fmt(cx + rx)} ${fmt(cy - ky)} ${fmt(cx + rx)} ${fmt(cy)} c`,
      ].join("\n");
    }
    case "triangle":
      return `${fmt(p[0]!)} ${fmt(p[1]!)} m\n${fmt(p[2]!)} ${fmt(p[3]!)} l\n${fmt(p[4]!)} ${fmt(p[5]!)} l\nh`;
    case "line":
      return `${fmt(p[0]!)} ${fmt(p[1]!)} m\n${fmt(p[2]!)} ${fmt(p[3]!)} l`;
  }
}

/** The full decoded content of a shape's stream: marker + paint ops. */
export function shapeStreamText(shape: NewPdfShape): string {
  const marker = [
    MARKER,
    shape.kind,
    shape.points.map(fmt).join(" "),
    colorToHex(shape.fill),
    colorToHex(shape.stroke),
    fmt(shape.strokeWidth),
  ].join(" ");
  const lines = [marker, "q"];
  if (shape.kind === "line") {
    const stroke = shape.stroke ?? shape.fill ?? { r: 0, g: 0, b: 0 };
    lines.push(`${colorOps(stroke)} RG`, `${fmt(shape.strokeWidth)} w`, pathOps(shape), "S", "Q");
    return lines.join("\n");
  }
  if (shape.fill) lines.push(`${colorOps(shape.fill)} rg`);
  if (shape.stroke) lines.push(`${colorOps(shape.stroke)} RG`, `${fmt(shape.strokeWidth)} w`);
  lines.push(pathOps(shape));
  lines.push(shape.fill && shape.stroke ? "B" : shape.stroke ? "S" : "f", "Q");
  return lines.join("\n");
}

/** Parse one stream's decoded text back into a shape, or null. */
export function parseShapeStream(text: string, page: number, streamIndex: number): PdfShape | null {
  const firstLine = text.slice(0, text.indexOf("\n") === -1 ? text.length : text.indexOf("\n"));
  const match =
    /^%RM-SHAPE1\s+(rect|ellipse|triangle|line)\s+([-\d.\s]+?)\s+([0-9a-f]{6}|-)\s+([0-9a-f]{6}|-)\s+([\d.]+)\s*$/i.exec(
      firstLine.trim(),
    );
  if (!match) return null;
  const kind = match[1]!.toLowerCase() as PdfShapeKind;
  const points = match[2]!.trim().split(/\s+/).map(Number);
  if (points.length !== GEOMETRY_COUNT[kind] || points.some((value) => !Number.isFinite(value))) {
    return null;
  }
  const strokeWidth = Number(match[5]);
  return {
    id: `${page}:${streamIndex}`,
    page,
    kind,
    points,
    fill: hexToColor(match[3]!),
    stroke: hexToColor(match[4]!),
    strokeWidth: Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth : 1,
    streamIndex,
  };
}

/** Every Edit-tool shape drawn on one page, in paint order. */
export async function detectPdfShapes(bytes: Uint8Array, pageIndex: number): Promise<PdfShape[]> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const streams = getPageContentStreams(doc, page);
  const shapes: PdfShape[] = [];
  streams.forEach((stream, streamIndex) => {
    let decoded: Uint8Array;
    try {
      decoded = decodePDFRawStream(stream).decode();
    } catch {
      return;
    }
    const text = bytesToLatin1(decoded);
    if (!text.startsWith(MARKER)) return;
    const shape = parseShapeStream(text, pageIndex, streamIndex);
    if (shape) shapes.push(shape);
  });
  return shapes;
}

/** Draw a new shape on a page; it lands in its own appended stream. */
export async function addPdfShape(
  bytes: Uint8Array,
  pageIndex: number,
  shape: NewPdfShape,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const stream = doc.context.flateStream(latin1ToBytes(shapeStreamText(shape)));
  const ref = doc.context.register(stream);
  page.node.addContentStream(ref);
  return doc.save();
}

/**
 * Regenerate a detected shape's stream from an updated record —
 * move, resize and recolor all ride on this.
 */
export async function updatePdfShape(bytes: Uint8Array, shape: PdfShape): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(shape.page);
  const streams = getPageContentStreams(doc, page);
  const stream = streams[shape.streamIndex];
  if (!stream) throw new Error("That shape could not be found again.");
  let current: PdfShape | null = null;
  try {
    current = parseShapeStream(
      bytesToLatin1(decodePDFRawStream(stream).decode()),
      shape.page,
      shape.streamIndex,
    );
  } catch {
    current = null;
  }
  if (!current || current.kind !== shape.kind) {
    throw new Error("That shape could not be found again.");
  }
  rewriteStreamContents(doc, stream, latin1ToBytes(shapeStreamText(shape)));
  return doc.save();
}

/** Remove a shape: its stream is emptied; the rest of the file is untouched. */
export async function removePdfShape(bytes: Uint8Array, shape: PdfShape): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(shape.page);
  const streams = getPageContentStreams(doc, page);
  const stream = streams[shape.streamIndex];
  if (!stream) throw new Error("That shape could not be found again.");
  rewriteStreamContents(doc, stream, new Uint8Array(0));
  return doc.save();
}

/** The rectangle a shape occupies, PDF points (y from the bottom). */
export function shapeBBox(shape: Pick<PdfShape, "kind" | "points">): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const p = shape.points;
  if (shape.kind === "rect") {
    return { x: p[0]!, y: p[1]!, width: p[2]!, height: p[3]! };
  }
  if (shape.kind === "ellipse") {
    return { x: p[0]! - p[2]!, y: p[1]! - p[3]!, width: p[2]! * 2, height: p[3]! * 2 };
  }
  const xs = [p[0]!, p[2]!, ...(shape.kind === "triangle" ? [p[4]!] : [])];
  const ys = [p[1]!, p[3]!, ...(shape.kind === "triangle" ? [p[5]!] : [])];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** A copy of the shape moved by (dx, dy). */
export function translateShape<T extends Pick<PdfShape, "kind" | "points">>(
  shape: T,
  dx: number,
  dy: number,
): T {
  const points = shape.points.map((value, index) => value + (index % 2 === 0 ? dx : dy));
  if (shape.kind === "rect") {
    points[2] = shape.points[2]!;
    points[3] = shape.points[3]!;
  }
  if (shape.kind === "ellipse") {
    points[2] = shape.points[2]!;
    points[3] = shape.points[3]!;
  }
  return { ...shape, points };
}

/** A copy of the shape rescaled so its bounding box becomes `bbox`. */
export function shapeWithBBox<T extends Pick<PdfShape, "kind" | "points">>(
  shape: T,
  bbox: { x: number; y: number; width: number; height: number },
): T {
  if (shape.kind === "rect") {
    return { ...shape, points: [bbox.x, bbox.y, bbox.width, bbox.height] };
  }
  if (shape.kind === "ellipse") {
    return {
      ...shape,
      points: [
        bbox.x + bbox.width / 2,
        bbox.y + bbox.height / 2,
        Math.max(1, bbox.width / 2),
        Math.max(1, bbox.height / 2),
      ],
    };
  }
  const old = shapeBBox(shape);
  const scaleX = old.width > 0 ? bbox.width / old.width : 1;
  const scaleY = old.height > 0 ? bbox.height / old.height : 1;
  const points = shape.points.map((value, index) =>
    index % 2 === 0 ? bbox.x + (value - old.x) * scaleX : bbox.y + (value - old.y) * scaleY,
  );
  return { ...shape, points };
}

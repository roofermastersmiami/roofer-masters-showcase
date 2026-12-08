import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  addPdfShape,
  detectPdfShapes,
  removePdfShape,
  shapeBBox,
  shapeStreamText,
  shapeWithBBox,
  translateShape,
  updatePdfShape,
  type NewPdfShape,
} from "@/lib/pdf-shapes";

/**
 * Drawn shapes (PDF Studio Edit tool): each shape lives in its own
 * marked appended stream, so detection after save / reload is exact —
 * kind, geometry and colors come back — and shapes baked into a file
 * by other programs are never claimed as the editor's own.
 */

async function baseDoc(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("Words on the page", { x: 56, y: 700, size: 12, font });
  return doc.save();
}

const RECT: NewPdfShape = {
  page: 0,
  kind: "rect",
  points: [100, 600, 150, 80],
  fill: { r: 1, g: 0.83, b: 0 },
  stroke: { r: 0.1, g: 0.2, b: 0.9 },
  strokeWidth: 3,
};

describe("pdf shapes", () => {
  it("round-trips a rectangle: kind, geometry, fill, stroke, width", async () => {
    const bytes = await addPdfShape(await baseDoc(), 0, RECT);
    const shapes = await detectPdfShapes(bytes, 0);
    expect(shapes).toHaveLength(1);
    const shape = shapes[0]!;
    expect(shape.kind).toBe("rect");
    expect(shape.points).toEqual([100, 600, 150, 80]);
    expect(shape.fill).toEqual({ r: 1, g: 212 / 255, b: 0 });
    expect(shape.stroke).toEqual({ r: 26 / 255, g: 51 / 255, b: 230 / 255 });
    expect(shape.strokeWidth).toBe(3);
    expect(shapeBBox(shape)).toEqual({ x: 100, y: 600, width: 150, height: 80 });
  });

  it("round-trips ellipse, triangle and line geometry", async () => {
    let bytes = await baseDoc();
    bytes = await addPdfShape(bytes, 0, {
      page: 0,
      kind: "ellipse",
      points: [350, 620, 60, 40],
      fill: { r: 0.2, g: 0.7, b: 0.3 },
      stroke: null,
      strokeWidth: 2,
    });
    bytes = await addPdfShape(bytes, 0, {
      page: 0,
      kind: "triangle",
      points: [100, 500, 220, 500, 160, 420],
      fill: null,
      stroke: { r: 0.9, g: 0.2, b: 0.2 },
      strokeWidth: 1.5,
    });
    bytes = await addPdfShape(bytes, 0, {
      page: 0,
      kind: "line",
      points: [300, 480, 480, 430],
      fill: null,
      stroke: { r: 0.1, g: 0.1, b: 0.6 },
      strokeWidth: 4,
    });
    const shapes = await detectPdfShapes(bytes, 0);
    expect(shapes.map((shape) => shape.kind)).toEqual(["ellipse", "triangle", "line"]);
    expect(shapes[0]!.points).toEqual([350, 620, 60, 40]);
    expect(shapes[0]!.fill).toEqual({ r: 51 / 255, g: 179 / 255, b: 77 / 255 });
    expect(shapes[0]!.stroke).toBeNull();
    expect(shapeBBox(shapes[0]!)).toEqual({ x: 290, y: 580, width: 120, height: 80 });
    expect(shapes[1]!.points).toEqual([100, 500, 220, 500, 160, 420]);
    expect(shapes[1]!.fill).toBeNull();
    expect(shapeBBox(shapes[1]!)).toEqual({ x: 100, y: 420, width: 120, height: 80 });
    expect(shapes[2]!.points).toEqual([300, 480, 480, 430]);
    expect(shapeBBox(shapes[2]!)).toEqual({ x: 300, y: 430, width: 180, height: 50 });
  });

  it("does not claim shapes drawn by other programs (pdf-lib draw calls)", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.drawRectangle({
      x: 100,
      y: 600,
      width: 150,
      height: 80,
      color: rgb(1, 0.84, 0),
      borderColor: rgb(0.1, 0.2, 0.9),
      borderWidth: 3,
    });
    page.drawEllipse({ x: 350, y: 620, xScale: 60, yScale: 40, color: rgb(0.2, 0.7, 0.3) });
    const bytes = await doc.save();
    expect(await detectPdfShapes(bytes, 0)).toEqual([]);
  });

  it("moves and recolors a shape through updatePdfShape", async () => {
    const bytes = await addPdfShape(await baseDoc(), 0, RECT);
    const [shape] = await detectPdfShapes(bytes, 0);
    const moved = {
      ...translateShape(shape!, 25, -40),
      fill: { r: 0, g: 0.5, b: 1 },
    };
    const updated = await updatePdfShape(bytes, moved);
    const [after] = await detectPdfShapes(updated, 0);
    expect(after!.points).toEqual([125, 560, 150, 80]);
    expect(after!.fill).toEqual({ r: 0, g: 128 / 255, b: 1 });
    expect(after!.id).toBe(shape!.id);
  });

  it("resizes a shape through shapeWithBBox + updatePdfShape", async () => {
    const bytes = await addPdfShape(await baseDoc(), 0, {
      page: 0,
      kind: "triangle",
      points: [100, 500, 220, 500, 160, 420],
      fill: { r: 1, g: 0, b: 0 },
      stroke: null,
      strokeWidth: 1,
    });
    const [shape] = await detectPdfShapes(bytes, 0);
    const resized = shapeWithBBox(shape!, { x: 100, y: 420, width: 240, height: 160 });
    const updated = await updatePdfShape(bytes, resized);
    const [after] = await detectPdfShapes(updated, 0);
    expect(after!.points).toEqual([100, 580, 340, 580, 220, 420]);
  });

  it("removes a shape and leaves the rest of the file detectable", async () => {
    let bytes = await addPdfShape(await baseDoc(), 0, RECT);
    bytes = await addPdfShape(bytes, 0, {
      page: 0,
      kind: "line",
      points: [10, 10, 200, 10],
      fill: null,
      stroke: { r: 0, g: 0, b: 0 },
      strokeWidth: 2,
    });
    const shapes = await detectPdfShapes(bytes, 0);
    expect(shapes).toHaveLength(2);
    const removed = await removePdfShape(bytes, shapes[0]!);
    const after = await detectPdfShapes(removed, 0);
    expect(after).toHaveLength(1);
    expect(after[0]!.kind).toBe("line");
  });

  it("stream text for a fill-only shape paints with f, a stroked line with S", () => {
    expect(shapeStreamText(RECT)).toContain("B");
    expect(
      shapeStreamText({
        page: 0,
        kind: "line",
        points: [0, 0, 10, 10],
        fill: null,
        stroke: { r: 0, g: 0, b: 0 },
        strokeWidth: 2,
      }),
    ).toContain("S");
    expect(
      shapeStreamText({
        page: 0,
        kind: "ellipse",
        points: [50, 50, 20, 10],
        fill: { r: 1, g: 0, b: 0 },
        stroke: null,
        strokeWidth: 1,
      }).endsWith("f\nQ"),
    ).toBe(true);
  });
});

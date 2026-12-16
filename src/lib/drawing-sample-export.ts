/**
 * Downloads for saved drawing samples (Draw-sample mode):
 *  - a PNG of the sample strokes over the satellite aerial,
 *  - a clean lines-only PNG on white,
 *  - a simple report-style PDF page carrying the lines drawing.
 *
 * All rendering is client-side from the sample's stored strokes —
 * the same strokes the editor shows — so a download can never
 * diverge from what the roofer saved. The PDF carries a logo only
 * when the caller supplies the company's own branding bytes
 * (white-label sweep, Dec 14 2026) — it previously embedded the
 * platform operator's canonical logo on every tenant's sample.
 * Samples are hand drawings, and every surface here says so:
 * nothing in this module presents a sample as a measured drawing.
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { RoofDrawing } from "@/lib/roof-geometry";
import { satelliteMapTiles, satelliteTileZoom, satelliteUpscale } from "@/lib/satellite-map";
import {
  SAMPLE_EDGE_STYLES,
  sampleBounds,
  strokeLengthFt,
  type DrawingSample,
  type SampleStroke,
} from "@/lib/drawing-samples";
import { drawingPointToLatLon, latLonToWorldPx } from "@/lib/sketch-editor";

export interface PlanViewTransform {
  scale: number;
  originX: number;
  originZ: number;
  width: number;
  height: number;
}

/**
 * Fit the union of the measured drawing and the sample strokes
 * into a width × height canvas (plan view, north up), with a
 * margin in feet. Pure — the PNG renderers and their tests share
 * this math.
 */
export function planViewTransform(
  drawing: RoofDrawing,
  strokes: SampleStroke[],
  width: number,
  height: number,
  marginFt = 8,
): PlanViewTransform {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const extend = (x: number, z: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (const plane of drawing.planes) for (const point of plane.points) extend(point.x, point.z);
  const bounds = sampleBounds(strokes);
  if (bounds) {
    extend(bounds.minX, bounds.minZ);
    extend(bounds.maxX, bounds.maxZ);
  }
  if (!Number.isFinite(minX)) {
    minX = -10;
    maxX = 10;
    minZ = -10;
    maxZ = 10;
  }
  minX -= marginFt;
  minZ -= marginFt;
  maxX += marginFt;
  maxZ += marginFt;
  const scale = Math.min(width / (maxX - minX), height / (maxZ - minZ));
  return { scale, originX: minX, originZ: minZ, width, height };
}

export function planProject(
  transform: PlanViewTransform,
  point: { x: number; z: number },
): { px: number; py: number } {
  return {
    px: (point.x - transform.originX) * transform.scale,
    py: (point.z - transform.originZ) * transform.scale,
  };
}

function drawStrokesOnCanvas(
  ctx: CanvasRenderingContext2D,
  strokes: SampleStroke[],
  project: (point: { x: number; z: number }) => { px: number; py: number },
  lineWidth: number,
  halo: boolean,
): void {
  for (const pass of halo ? [0, 1] : [1]) {
    for (const stroke of strokes) {
      const style = SAMPLE_EDGE_STYLES[stroke.type];
      ctx.beginPath();
      stroke.points.forEach((point, index) => {
        const { px, py } = project(point);
        if (index === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = pass === 0 ? "rgba(255,255,255,0.9)" : style.color;
      ctx.lineWidth = pass === 0 ? lineWidth + 3 : lineWidth;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke();
    }
  }
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The drawing image could not be rendered."));
    }, "image/png");
  });
}

function loadTileImage(src: string, fallbackSrc?: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => {
      if (fallbackSrc && img.src !== fallbackSrc) {
        img.src = fallbackSrc;
        return;
      }
      resolve(null);
    };
    img.src = src;
  });
}

/** Clean lines-only PNG on white: the sample strokes in class
 * colours, with the sample name captioned underneath the frame. */
export async function renderSampleLinesPng(
  sample: DrawingSample,
  drawing: RoofDrawing,
  width = 1600,
): Promise<Blob> {
  const height = Math.round(width * 0.78);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  const transform = planViewTransform(drawing, sample.strokes, width, height - 64);
  drawStrokesOnCanvas(ctx, sample.strokes, (point) => planProject(transform, point), 4, false);
  ctx.fillStyle = "#374151";
  ctx.font = "600 26px system-ui, sans-serif";
  ctx.fillText(sample.name, 28, height - 22);
  return canvasToBlob(canvas);
}

/**
 * PNG of the sample strokes over the satellite aerial at the
 * drawing's geo reference. Throws when the drawing has no geo
 * reference or the imagery cannot be composited (e.g. a tile
 * source without CORS) — callers fall back to the lines-only PNG.
 */
export async function renderSampleAerialPng(
  sample: DrawingSample,
  drawing: RoofDrawing,
  width = 1600,
): Promise<Blob> {
  const geoRef = drawing.geo_reference;
  if (!geoRef) throw new Error("This drawing has no satellite reference.");
  // Plan bounds (feet) → lat/lon bounds → pick the deepest view
  // zoom whose world-pixel span fits the requested image width.
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const extend = (x: number, z: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (const plane of drawing.planes) for (const point of plane.points) extend(point.x, point.z);
  const strokeBounds = sampleBounds(sample.strokes);
  if (strokeBounds) {
    extend(strokeBounds.minX, strokeBounds.minZ);
    extend(strokeBounds.maxX, strokeBounds.maxZ);
  }
  if (!Number.isFinite(minX)) throw new Error("Nothing to draw in this sample.");
  minX -= 8;
  minZ -= 8;
  maxX += 8;
  maxZ += 8;
  const cornerLatLons = [
    drawingPointToLatLon({ x: minX, z: minZ }, geoRef),
    drawingPointToLatLon({ x: maxX, z: maxZ }, geoRef),
  ];
  let viewZoom = 19;
  let origin = { x: 0, y: 0 };
  let spanX = 0;
  let spanY = 0;
  for (let zoom = 21; zoom >= 17; zoom--) {
    const a = latLonToWorldPx(cornerLatLons[0]!.lat, cornerLatLons[0]!.lon, zoom);
    const b = latLonToWorldPx(cornerLatLons[1]!.lat, cornerLatLons[1]!.lon, zoom);
    spanX = Math.abs(b.x - a.x);
    spanY = Math.abs(b.y - a.y);
    origin = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) };
    viewZoom = zoom;
    if (spanX <= width) break;
  }
  const height = Math.max(200, Math.round(spanY * (width / Math.max(1, spanX))));
  const scaleFactor = width / Math.max(1, spanX);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser.");
  ctx.fillStyle = "#111827";
  ctx.fillRect(0, 0, width, height);
  const centerLatLon = drawingPointToLatLon({ x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 }, geoRef);
  const tileZoom = satelliteTileZoom(viewZoom);
  const upscale = satelliteUpscale(viewZoom);
  // Request the tile mosaic for exactly the ground span this canvas
  // covers (spanX × spanY view-zoom px, i.e. span/upscale in tile
  // px), so a tile at (left, top) lands on the canvas at
  // (left × upscale × scaleFactor) with size 256 × upscale ×
  // scaleFactor — the editor's own tile math, rebased.
  const tiles = satelliteMapTiles(
    centerLatLon.lat,
    centerLatLon.lon,
    tileZoom,
    spanX / upscale,
    spanY / upscale,
  );
  await Promise.all(
    tiles.map(async (tile) => {
      const img = await loadTileImage(tile.src, tile.fallbackSrc);
      if (!img) return;
      ctx.drawImage(
        img,
        tile.left * upscale * scaleFactor,
        tile.top * upscale * scaleFactor,
        256 * upscale * scaleFactor,
        256 * upscale * scaleFactor,
      );
    }),
  );
  const project = (point: { x: number; z: number }) => {
    const latLon = drawingPointToLatLon(point, geoRef);
    const world = latLonToWorldPx(latLon.lat, latLon.lon, viewZoom);
    return { px: (world.x - origin.x) * scaleFactor, py: (world.y - origin.y) * scaleFactor };
  };
  drawStrokesOnCanvas(ctx, sample.strokes, project, 4.5, true);
  return canvasToBlob(canvas);
}

/**
 * Capture the current satellite viewport as pixels for Auto
 * trace: the same tile mosaic the editor displays (tile zoom +
 * upscale rules from satellite-map), composited onto a canvas of
 * exactly viewport size. Returns null when the imagery cannot be
 * read back (a tile source without CORS taints the canvas) — the
 * caller treats that as "trace unavailable", never as an empty
 * roof.
 */
export async function captureAerialViewport(
  center: { lat: number; lon: number },
  viewZoom: number,
  width: number,
  height: number,
): Promise<ImageData | null> {
  try {
    const tileZoom = satelliteTileZoom(viewZoom);
    const upscale = satelliteUpscale(viewZoom);
    const tiles = satelliteMapTiles(
      center.lat,
      center.lon,
      tileZoom,
      width / upscale,
      height / upscale,
    );
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, 0, width, height);
    await Promise.all(
      tiles.map(async (tile) => {
        const img = await loadTileImage(tile.src, tile.fallbackSrc);
        if (!img) return;
        ctx.drawImage(img, tile.left * upscale, tile.top * upscale, 256 * upscale, 256 * upscale);
      }),
    );
    return ctx.getImageData(0, 0, width, height);
  } catch {
    return null;
  }
}

/** Legend rows for the PDF: class label + total plan length. */
export function sampleLegendRows(
  sample: DrawingSample,
): Array<{ label: string; color: string; lengthFt: number }> {
  const totals = new Map<string, number>();
  for (const stroke of sample.strokes) {
    totals.set(stroke.type, (totals.get(stroke.type) ?? 0) + strokeLengthFt(stroke));
  }
  return [...totals.entries()].map(([type, lengthFt]) => ({
    label: SAMPLE_EDGE_STYLES[type as keyof typeof SAMPLE_EDGE_STYLES].label,
    color: SAMPLE_EDGE_STYLES[type as keyof typeof SAMPLE_EDGE_STYLES].color,
    lengthFt,
  }));
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = parseInt(hex.slice(1), 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

/**
 * Simple report-style PDF: the company's own logo when the caller
 * supplies its branding bytes, the measurement title, the sample's
 * lines drawing, a per-class length legend, and an explicit
 * "hand-drawn sample — not a measured drawing" footer.
 */
export async function renderSamplePdf(
  sample: DrawingSample,
  drawing: RoofDrawing,
  meta: { title: string },
  logoBytes?: Uint8Array,
): Promise<Blob> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]); // US Letter
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.07, 0.13, 0.29);
  const gray = rgb(0.32, 0.36, 0.42);

  if (logoBytes) {
    try {
      let logo;
      try {
        logo = await pdf.embedPng(logoBytes);
      } catch {
        logo = await pdf.embedJpg(logoBytes);
      }
      const fit = logo.scaleToFit(185, 118);
      page.drawImage(logo, {
        x: 48,
        y: 792 - 48 - fit.height,
        width: fit.width,
        height: fit.height,
      });
    } catch {
      // A logo that will not embed never blocks the sample PDF.
    }
  }

  let y = 640;
  page.drawText("Sample drawing", { x: 48, y, size: 20, font: fontBold, color: navy });
  y -= 24;
  page.drawText(meta.title, { x: 48, y, size: 12, font, color: gray });
  y -= 18;
  page.drawText(sample.name, { x: 48, y, size: 12, font, color: gray });
  y -= 26;

  const linesPng = await renderSampleLinesPng(sample, drawing, 1400);
  const linesImage = await pdf.embedPng(new Uint8Array(await linesPng.arrayBuffer()));
  const imageFit = linesImage.scaleToFit(516, 400);
  page.drawImage(linesImage, {
    x: 48,
    y: y - imageFit.height,
    width: imageFit.width,
    height: imageFit.height,
  });
  y -= imageFit.height + 24;

  page.drawText("Lines in this sample", { x: 48, y, size: 12, font: fontBold, color: navy });
  y -= 18;
  for (const row of sampleLegendRows(sample)) {
    const { r, g, b } = hexToRgb(row.color);
    page.drawRectangle({ x: 48, y: y - 1, width: 10, height: 10, color: rgb(r, g, b) });
    page.drawText(`${row.label} — ${row.lengthFt.toFixed(1)} ft`, {
      x: 66,
      y,
      size: 11,
      font,
      color: gray,
    });
    y -= 17;
  }

  page.drawText(
    "Hand-drawn sample sketch — drawn by hand over the aerial; not a measured drawing.",
    {
      x: 48,
      y: 54,
      size: 9,
      font,
      color: gray,
    },
  );
  const bytes = await pdf.save();
  return new Blob([bytes as BlobPart], { type: "application/pdf" });
}

/** Trigger a browser download for a rendered blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Filesystem-safe download filename stem from a sample name. */
export function sampleFileStem(name: string): string {
  const stem = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return stem || "sample-drawing";
}

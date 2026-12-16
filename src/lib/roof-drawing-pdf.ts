// The cover logo slot is 185x118pt and scaleToFit keeps the whole
// artwork inside it. The artwork itself is the SENDING company's own
// branding logo, supplied by the caller via options.logoPng
// (white-label sweep, Dec 14 2026) — this module bundles no logo.
import { PDFDocument, StandardFonts, degrees, rgb, type PDFPage } from "pdf-lib";
import polygonClipping from "polygon-clipping";
import {
  auditDrawingPlacement,
  measureDrawing,
  roofPlaneTakeoff,
  type DrawingPlacementFlag,
  type EdgeType,
  type RoofDrawing,
  toMaterialReport,
} from "./roof-geometry";
import { drawingLineRuns } from "./roof-line-runs";
import { materialOrder } from "./material-order";
import { formatMeasurementAddress, isSamePropertyAddress } from "./roof-address-display";

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 42;
const BLACK = rgb(0.05, 0.05, 0.06);
const NAVY = rgb(0.055, 0.16, 0.27);
const BLUE = rgb(0.08, 0.32, 0.52);
const FOOTER_BLUE = rgb(0.04, 0.27, 0.52);
const FOOTER_DARK = rgb(0.02, 0.18, 0.38);
const SILVER = rgb(0.88, 0.9, 0.92);
const LIGHT = rgb(0.96, 0.97, 0.98);
const FACET_FILL = rgb(0.87, 0.93, 0.98);
const INK = rgb(0.13, 0.17, 0.21);
const MUTED = rgb(0.4, 0.45, 0.5);
const WHITE = rgb(1, 1, 1);

/** RoofSnap-style edge colors, keyed by the drawing's edge types.
 * Step (blue) and Wall (cyan) are stored edge types since the
 * RoofSnap-workspace rebuild, so they live here with the rest —
 * the legend below reads them from this map. */
const EDGE_COLORS: Record<EdgeType, ReturnType<typeof rgb>> = {
  eave: rgb(0.85, 0.15, 0.15),
  rake: rgb(0.45, 0.45, 0.45),
  ridge: rgb(0.5, 0.2, 0.55),
  hip: rgb(0.45, 0.35, 0.15),
  valley: rgb(0.9, 0.35, 0.65),
  step: rgb(0.1, 0.3, 0.85),
  wall: rgb(0.2, 0.75, 0.85),
  pitch_change: rgb(0.06, 0.46, 0.43),
  other: rgb(0.85, 0.7, 0.1),
};

export type RoofReportThemeId = "roofsnap" | "navy" | "charcoal" | "emerald";

export type RoofReportTheme = {
  label: string;
  header: ReturnType<typeof rgb>;
  footer: ReturnType<typeof rgb>;
  footerDark: ReturnType<typeof rgb>;
  accent: ReturnType<typeof rgb>;
  facetFill: ReturnType<typeof rgb>;
};

/** Selectable sketch-report themes; "roofsnap" is the default. */
export const ROOF_REPORT_THEMES: Record<RoofReportThemeId, RoofReportTheme> = {
  roofsnap: {
    label: "RoofSnap Classic (black & blue)",
    header: rgb(0.05, 0.05, 0.06),
    footer: rgb(0.04, 0.27, 0.52),
    footerDark: rgb(0.02, 0.18, 0.38),
    accent: rgb(0.08, 0.32, 0.52),
    facetFill: rgb(0.87, 0.93, 0.98),
  },
  navy: {
    label: "Navy",
    header: rgb(0.055, 0.16, 0.27),
    footer: rgb(0.05, 0.22, 0.38),
    footerDark: rgb(0.03, 0.13, 0.24),
    accent: rgb(0.1, 0.38, 0.62),
    facetFill: rgb(0.88, 0.92, 0.97),
  },
  charcoal: {
    label: "Charcoal & Orange",
    header: rgb(0.13, 0.13, 0.14),
    footer: rgb(0.17, 0.17, 0.18),
    footerDark: rgb(0.08, 0.08, 0.09),
    accent: rgb(0.9, 0.45, 0.1),
    facetFill: rgb(0.93, 0.93, 0.92),
  },
  emerald: {
    label: "Emerald",
    header: rgb(0.04, 0.3, 0.22),
    footer: rgb(0.05, 0.36, 0.26),
    footerDark: rgb(0.03, 0.23, 0.16),
    accent: rgb(0.05, 0.45, 0.3),
    facetFill: rgb(0.89, 0.95, 0.91),
  },
};

export type RoofReportOptions = {
  theme?: RoofReportThemeId;
  /** Page-1 logo size multiplier (0.5–1.6). Default 1. */
  logoScale?: number;
  /** Logo image bytes of the SENDING company's own branding logo
   * (white-label sweep, Dec 14 2026). When present the logo is
   * embedded directly with pdf-lib (PNG tried first, then JPG).
   * There is no bundled fallback logo — the previous build drew the
   * platform operator's canonical logo on every company's report;
   * absent bytes, the cover falls back to the company-name text
   * header below. */
  logoPng?: Uint8Array;
  /** The sending company's identity for the metadata, the cover's
   * "Prepared by" block and the inner-page footer — from its own
   * records (src/lib/company-identity.ts). Unset parts are omitted. */
  company?: { name?: string | null; phone?: string | null; email?: string | null };
  /** Which structure of a multi-structure property this report
   * covers (e.g. "Detached structure 1", "All structures"). Drawn
   * on the cover so a printed report can never be mistaken for a
   * different structure's numbers. Absent = the main house, the
   * historical default, unlabeled. */
  structureLabel?: string;
};

type Photo = {
  bytes: Uint8Array;
  mime: string;
  category: string;
  name: string;
  source?: string;
  matchedAddress?: string;
  latitude?: number;
  longitude?: number;
  /** Half the side of the square aerial window, in ground metres —
   * the value roofCoverFraming sized the fetch with. Without it the
   * PDF cannot place the sketch on the photo (Fredy, 2026-11-30:
   * the sketch must sit in the same position as the aerial). */
  halfExtentMeters?: number;
};

const feetInches = (feet: number) => {
  const totalInches = Math.round(feet * 12);
  return `${Math.floor(totalInches / 12)}'${totalInches % 12}"`;
};

/** The cover photo's placed rectangle and geographic window, for the
 * sketch-over-aerial overlay (Fredy, 2026-11-30: the sketch must sit
 * in the SAME position as the aerial photo — same scale, position,
 * and rotation). The server aerial is a square, north-up image
 * centred on (latitude, longitude) with the given half-extent, so
 * the photo's lat/lon window is known exactly; the placed rectangle
 * is the same cover-fit rect the photo itself is drawn into, so the
 * overlay and the photo share one transform by construction. */
export type AerialOverlayFrame = {
  rect: { x: number; y: number; width: number; height: number };
  west: number;
  east: number;
  north: number;
  south: number;
};
export function aerialOverlayFrame(
  imageWidth: number,
  imageHeight: number,
  visualBox: { x: number; y: number; width: number; height: number },
  latitude: number,
  longitude: number,
  halfExtentMeters: number,
): AerialOverlayFrame | null {
  if (
    !Number.isFinite(imageWidth) ||
    imageWidth <= 0 ||
    !Number.isFinite(imageHeight) ||
    imageHeight <= 0 ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(halfExtentMeters) ||
    halfExtentMeters <= 0
  )
    return null;
  const scale = Math.max(visualBox.width / imageWidth, visualBox.height / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const rect = {
    x: visualBox.x + (visualBox.width - width) / 2,
    y: visualBox.y + (visualBox.height - height) / 2,
    width,
    height,
  };
  const dLat = halfExtentMeters / 110540;
  const dLon = halfExtentMeters / (111320 * Math.cos((latitude * Math.PI) / 180));
  return {
    rect,
    west: longitude - dLon,
    east: longitude + dLon,
    north: latitude + dLat,
    south: latitude - dLat,
  };
}
/** Map one drawing point (feet from the drawing's geo-reference
 * origin: +x east, +z south) onto the cover page through the
 * overlay frame. */
export function aerialOverlayPoint(
  frame: AerialOverlayFrame,
  origin: { originLatitude: number; originLongitude: number },
  point: { x: number; z: number },
): { x: number; y: number } {
  const lat = origin.originLatitude - (point.z * 0.3048) / 110540;
  const lon =
    origin.originLongitude +
    (point.x * 0.3048) / (111320 * Math.cos((origin.originLatitude * Math.PI) / 180));
  const px = (lon - frame.west) / (frame.east - frame.west);
  const py = (frame.north - lat) / (frame.north - frame.south);
  return {
    x: frame.rect.x + px * frame.rect.width,
    y: frame.rect.y + frame.rect.height - py * frame.rect.height,
  };
}

/**
 * The diagram pages' plan-view mapping (pitch, measurements, area
 * diagrams, and the no-photo cover): drawing feet into a PDF box.
 * North-up, matching the cover's sketch-over-aerial, the
 * SketchEditor and the 3D plan view: drawing x grows east (page
 * right) and drawing z grows south, so a south point maps to a
 * lower page y than a north point. See the makeMapPoint comment in
 * roofDrawingPdf for the 2026-12-01 sw139 finding this pins down.
 */
export function diagramPlanPoint(
  point: { x: number; z: number },
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  box: { x: number; y: number; width: number; height: number },
): { x: number; y: number } {
  const scale = Math.min(
    box.width / Math.max(1, bounds.maxX - bounds.minX),
    box.height / Math.max(1, bounds.maxZ - bounds.minZ),
  );
  return {
    x:
      box.x +
      (point.x - bounds.minX) * scale +
      (box.width - (bounds.maxX - bounds.minX) * scale) / 2,
    y:
      box.y +
      (bounds.maxZ - point.z) * scale +
      (box.height - (bounds.maxZ - bounds.minZ) * scale) / 2,
  };
}
const formatPitch = (pitch: number) => {
  const rounded = Math.round(pitch * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}/12`;
};
const pitchRise = (pitch: number) => {
  const rounded = Math.round(pitch * 10) / 10;
  return Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
};

/** Per-LF rates the suggested-waste note credits, in SF per LF —
 * the note's own numbers (valley 2.3, hip 0.7, rake 0.25, step
 * 0.25), plus the 5% handling allowance on area. The note and the
 * calculation must agree term for term: Stage AO (fix66) flagged
 * that the formula had no step term while the note credited
 * 0.25 SF per LF of step, so a roof with real step flashing
 * (Miramar: 34.3 ft) was suggested less extra material than the
 * report's own note promised. Stage BK adds the missing term;
 * the rates live with this one formula so the printed note and
 * the calculation cannot drift apart silently again. */
export const SUGGESTED_WASTE_STEP_SF_PER_LF = 0.25;

export function suggestedWasteExtraSqFt(
  areaSqFt: number,
  edges: { valley: number; hip: number; rake: number; step: number },
): number {
  return (
    areaSqFt * 0.05 +
    edges.valley * 2.3 +
    edges.hip * 0.7 +
    edges.rake * 0.25 +
    edges.step * SUGGESTED_WASTE_STEP_SF_PER_LF
  );
}

export async function roofDrawingPdf(
  title: string,
  d: RoofDrawing,
  customer: string,
  address: string,
  photos: Photo[] = [],
  clientContact: { phone?: string; email?: string } = {},
  options: RoofReportOptions = {},
) {
  const theme = ROOF_REPORT_THEMES[options.theme ?? "roofsnap"];
  const logoScale = Math.min(1.6, Math.max(0.5, options.logoScale ?? 1));
  const BLUE = theme.accent;
  const NAVY = theme.header;
  const FACET_FILL = theme.facetFill;
  const m = measureDrawing(d);
  // Double-verification (Fredy, 2026-11-30): every shared seam is
  // checked against the two facets' planes before the PDF is drawn,
  // and any line that does not sit on its real feature is flagged
  // on the diagram and listed in the details — not printed as if
  // correct. This is a placement check only; it does not restore
  // the "AUTOMATED REPORT QUALITY CHECK" block removed 2026-11-30.
  const placement = auditDrawingPlacement(d);
  const pdf = await PDFDocument.create();
  // Metadata carries the SENDING company's name (white-label sweep,
  // Dec 14 2026) — the report belongs to the company that ordered
  // it, never the platform operator. No company name, no suffix.
  const companyName = (options.company?.name ?? "").trim();
  pdf.setTitle(companyName ? `${title} - ${companyName}` : title);
  if (companyName) pdf.setAuthor(companyName);
  pdf.setSubject(
    options.structureLabel
      ? `Roof measurement and material report — ${options.structureLabel}`
      : "Roof measurement and material report",
  );

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const safe = (value: unknown) =>
    String(value ?? "")
      .replace(/[^\x20-\x7e]/g, " ")
      .trim();

  // The address prints in its one short form everywhere in this
  // report ("18100 SW 139th Ct, Miami, FL 33177") — never the long
  // geocoded form with "Miami-Dade County". A placeholder customer
  // named with the address itself is the same property, so its line
  // is dropped wherever the address also prints.
  const displayAddress = formatMeasurementAddress(address);
  const customerIsAddress = isSamePropertyAddress(customer, address);

  // The property address must appear exactly once per page (Fredy,
  // 2026-11-30). The report title is sometimes the address itself,
  // so drop any address-block line that repeats another line
  // (case-insensitive, either direction) instead of printing it twice.
  const dedupeLines = (lines: string[]) => {
    const kept: string[] = [];
    for (const line of lines) {
      const norm = line.trim().toLowerCase();
      if (!norm) continue;
      if (
        kept.some((other) => {
          const otherNorm = other.trim().toLowerCase();
          return otherNorm === norm || otherNorm.includes(norm) || norm.includes(otherNorm);
        })
      )
        continue;
      kept.push(line);
    }
    return kept;
  };

  // Shared plan-view mapping for every diagram so all pages draw the same
  // house the same way. North-up: the drawing's z axis grows southward
  // (converter frame), while PDF page y grows upward, so a south point
  // must map to a LOWER page y than a north point. The cover's
  // sketch-over-aerial, the SketchEditor and the 3D plan view are all
  // north-up; mapping z straight to page y here mirrored every diagram
  // north-south, so the front wing's valley and its two hips read as
  // missing on the front-left (Fredy, 2026-12-01, 18100 SW 139th Ct)
  // while drawn on the mirrored side instead.
  const planPoints = d.planes.flatMap((plane) => plane.points);
  const planMinX = planPoints.length ? Math.min(...planPoints.map((point) => point.x)) : 0;
  const planMaxX = planPoints.length ? Math.max(...planPoints.map((point) => point.x)) : 1;
  const planMinZ = planPoints.length ? Math.min(...planPoints.map((point) => point.z)) : 0;
  const planMaxZ = planPoints.length ? Math.max(...planPoints.map((point) => point.z)) : 1;
  const makeMapPoint =
    (box: { x: number; y: number; width: number; height: number }) =>
    (point: { x: number; z: number }) =>
      diagramPlanPoint(
        point,
        { minX: planMinX, maxX: planMaxX, minZ: planMinZ, maxZ: planMaxZ },
        box,
      );
  const facetPath = (pts: { x: number; y: number }[]) => {
    const center = pts.reduce(
      (acc, point) => ({ x: acc.x + point.x / pts.length, y: acc.y + point.y / pts.length }),
      { x: 0, y: 0 },
    );
    // pdf-lib draws SVG paths with the y axis pointing down; negate the y
    // offsets so fills align with the PDF-space outlines.
    const path =
      pts
        .map(
          (point, index) =>
            `${index === 0 ? "M" : "L"} ${(point.x - center.x).toFixed(2)} ${(-(point.y - center.y)).toFixed(2)}`,
        )
        .join(" ") + " Z";
    return { path, center };
  };
  const drawFacetOutlines = (
    p: PDFPage,
    mapPoint: (point: { x: number; z: number }) => { x: number; y: number },
    options: { fill: boolean; edgeWidth: number },
  ) => {
    if (options.fill) {
      // Hairline underlay: adjacent facet fills can stop a few
      // hundredths of a foot short of each other — and of the roof
      // outline — leaving paper-white slivers along seams and edges
      // that read as gaps in an otherwise exact tiling (Miramar's
      // top and right edges). Painting the facets' union in the
      // fill colour first, outer rings only so the union's interior
      // is solid, closes those slivers visually without adding
      // geometry or changing any measurement; the per-facet fills
      // and edge lines then draw over it exactly as before.
      try {
        const polygons = d.planes
          .filter((plane) => plane.points.length >= 3)
          .map((plane) => {
            const ring = plane.points.map((point) => [point.x, point.z] as [number, number]);
            ring.push([...ring[0]!] as [number, number]);
            return [ring];
          });
        if (polygons.length) {
          const union = polygonClipping.union(polygons[0]!, ...polygons.slice(1));
          for (const polygon of union) {
            const outer = polygon[0];
            if (!outer || outer.length < 4) continue;
            const pts = outer.slice(0, -1).map(([x, z]) => mapPoint({ x, z }));
            const { path, center } = facetPath(pts);
            p.drawSvgPath(path, {
              x: center.x,
              y: center.y,
              color: FACET_FILL,
              borderColor: FACET_FILL,
              borderWidth: 2.5,
            });
          }
        }
      } catch {
        // The underlay is cosmetic; the facet fills still draw
        // without it.
      }
    }
    d.planes.forEach((plane) => {
      const pts = plane.points.map((point) => mapPoint(point));
      if (options.fill) {
        const { path, center } = facetPath(pts);
        p.drawSvgPath(path, {
          x: center.x,
          y: center.y,
          color: FACET_FILL,
          borderColor: FACET_FILL,
          borderWidth: 0.5,
        });
      }
    });
    // One stroke per collinear run (Phase 5i, deliverable D): a
    // straight feature the boundary surgery split into fragments
    // draws as one clean line, in the run's class colour. Shared
    // seams draw once instead of once per facet. The fills above
    // still draw per facet; only the coloured edge strokes merge,
    // and the underlying drawing keeps every piece.
    for (const run of drawingLineRuns(d)) {
      p.drawLine({
        start: mapPoint(run.a),
        end: mapPoint(run.b),
        thickness: options.edgeWidth,
        color: EDGE_COLORS[run.type],
      });
    }
    // Standalone 2-point lines (Edit Sketch): drawn over the facets
    // in their own type colour, so a labelled ridge shows on the
    // report exactly as it shows in the editor. They are annotations
    // only — the edge totals below still come from the facet edges.
    for (const line of d.sketch_lines ?? []) {
      p.drawLine({
        start: mapPoint(line.a),
        end: mapPoint(line.b),
        thickness: options.edgeWidth + 1,
        color: EDGE_COLORS[line.type],
      });
    }
  };
  const facetCenter = (
    plane: RoofDrawing["planes"][number],
    mapPoint: (point: { x: number; z: number }) => { x: number; y: number },
  ) => {
    const pts = plane.points.map((point) => mapPoint(point));
    const centroid = pts.reduce(
      (acc, point) => ({ x: acc.x + point.x / pts.length, y: acc.y + point.y / pts.length }),
      { x: 0, y: 0 },
    );
    // Label anchor: the pole of inaccessibility (deepest interior
    // point), approximated on a grid. The vertex average of a concave
    // facet can land on a seam or inside a neighbouring facet —
    // Miramar's wrapper facets put their pitch labels on the wrong
    // face — while the pole always sits inside its own facet, as far
    // from every edge as the shape allows.
    if (pts.length < 3) return centroid;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const inside = (px: number, py: number) => {
      let isInside = false;
      for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
        const pa = pts[a]!;
        const pb = pts[b]!;
        if (pa.y > py !== pb.y > py && px < ((pb.x - pa.x) * (py - pa.y)) / (pb.y - pa.y) + pa.x)
          isInside = !isInside;
      }
      return isInside;
    };
    const clearance = (px: number, py: number) => {
      let best = Infinity;
      for (let a = 0; a < pts.length; a++) {
        const pa = pts[a]!;
        const pb = pts[(a + 1) % pts.length]!;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const lengthSq = dx * dx + dy * dy;
        const t =
          lengthSq <= 1e-12
            ? 0
            : Math.max(0, Math.min(1, ((px - pa.x) * dx + (py - pa.y) * dy) / lengthSq));
        best = Math.min(best, Math.hypot(px - (pa.x + t * dx), py - (pa.y + t * dy)));
      }
      return best;
    };
    const step = Math.max(maxX - minX, maxY - minY) / 24;
    if (!(step > 0)) return centroid;
    let bestPoint: { x: number; y: number } | null = null;
    let bestClearance = -1;
    for (let gx = minX + step / 2; gx < maxX; gx += step)
      for (let gy = minY + step / 2; gy < maxY; gy += step) {
        if (!inside(gx, gy)) continue;
        const c = clearance(gx, gy);
        if (c > bestClearance) {
          bestClearance = c;
          bestPoint = { x: gx, y: gy };
        }
      }
    return bestPoint ?? centroid;
  };

  const today = new Date();
  const projectShort = today.toLocaleDateString("en-US", {
    month: "numeric",
    day: "numeric",
    year: "2-digit",
  });
  const projectLong = today.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  let page!: PDFPage;
  let pageNumber = 0;
  const addPage = () => {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    pageNumber++;
    return page;
  };

  // RoofSnap chrome: black header bar on diagram/measurement pages.
  const drawBlackHeader = (p: PDFPage, heading: string) => {
    p.drawRectangle({ x: 0, y: PAGE_H - 52, width: PAGE_W, height: 52, color: theme.header });
    p.drawText(heading, { x: 30, y: PAGE_H - 34, size: 15, font: bold, color: WHITE });
  };
  // RoofSnap chrome: blue footer band with project/property/prepared-by.
  const drawBlueFooter = (p: PDFPage, heading: string, number: number) => {
    p.drawRectangle({ x: 0, y: 26, width: PAGE_W, height: 104, color: theme.footer });
    p.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: 26, color: theme.footerDark });
    p.drawText("Project from", { x: 30, y: 108, size: 11, font: bold, color: WHITE });
    p.drawText(projectShort, { x: 30, y: 92, size: 11, font: bold, color: WHITE });
    p.drawText(projectLong, { x: 30, y: 78, size: 7.5, font, color: SILVER });
    const block = (label: string, lines: string[], x: number) => {
      p.drawText(label, { x, y: 108, size: 8, font: bold, color: WHITE });
      lines.forEach((line, index) =>
        p.drawText(safe(line).slice(0, 44), {
          x,
          y: 94 - index * 11,
          size: 7.5,
          font,
          color: SILVER,
        }),
      );
    };
    block(
      "Property address",
      dedupeLines(
        [
          customerIsAddress ? "" : customer || "Not provided",
          displayAddress || "Not provided",
          clientContact.phone ?? "",
          clientContact.email ?? "",
        ].filter(Boolean),
      ),
      218,
    );
    block(
      "Prepared by",
      dedupeLines(
        [
          companyName,
          (options.company?.phone ?? "").trim(),
          (options.company?.email ?? "").trim(),
        ].filter(Boolean),
      ),
      428,
    );
    if (companyName)
      p.drawText(companyName.toUpperCase(), {
        x: 30,
        y: 10,
        size: 7,
        font: bold,
        color: SILVER,
      });
    const centerLabel = heading;
    p.drawText(centerLabel, {
      x: (PAGE_W - font.widthOfTextAtSize(centerLabel, 7.5)) / 2,
      y: 10,
      size: 7.5,
      font,
      color: SILVER,
    });
    p.drawRectangle({ x: PAGE_W - 46, y: 0, width: 46, height: 26, color: BLACK });
    const numLabel = String(number);
    p.drawText(numLabel, {
      x: PAGE_W - 23 - bold.widthOfTextAtSize(numLabel, 10) / 2,
      y: 9,
      size: 10,
      font: bold,
      color: WHITE,
    });
  };

  const embedLogo = async (p: PDFPage, maxW: number, maxH: number, yBottom: number) => {
    // Only the SENDING company's own branding logo embeds here
    // (options.logoPng, supplied by the caller from that company's
    // branding record). There is no bundled logo: the previous build
    // fetched the platform operator's canonical logo on every
    // company's report. PNG first, then JPG (the branding upload
    // accepts both).
    if (!options.logoPng) return false;
    try {
      let logo;
      try {
        logo = await pdf.embedPng(options.logoPng);
      } catch {
        logo = await pdf.embedJpg(options.logoPng);
      }
      const fit = logo.scaleToFit(maxW, maxH);
      p.drawImage(logo, {
        x: PAGE_W - MARGIN - fit.width,
        y: yBottom,
        width: fit.width,
        height: fit.height,
      });
      return true;
    } catch (error) {
      console.warn("Roof report logo could not be embedded; using text fallback.", error);
      return false;
    }
  };

  // ---------- Page 1: cover with aerial photo (or the sketch) ----------
  const firstPage = addPage();
  const coverPhoto =
    photos.find((photo) => /aerial|exterior|property/i.test(photo.category)) ?? photos[0];
  const visualBox = { x: 0, y: 348, width: PAGE_W, height: 444 };
  let drewPhoto = false;
  let coverFrame: AerialOverlayFrame | null = null;
  if (coverPhoto) {
    try {
      const image =
        coverPhoto.mime === "image/png"
          ? await pdf.embedPng(coverPhoto.bytes)
          : await pdf.embedJpg(coverPhoto.bytes);
      const scale = Math.max(visualBox.width / image.width, visualBox.height / image.height);
      const width = image.width * scale;
      const height = image.height * scale;
      firstPage.drawImage(image, {
        x: visualBox.x + (visualBox.width - width) / 2,
        y: visualBox.y + (visualBox.height - height) / 2,
        width,
        height,
      });
      drewPhoto = true;
      // The sketch-over-aerial overlay (Fredy, 2026-11-30): when
      // the cover photo is a georeferenced aerial, the sketch
      // outlines draw ON the photo through the photo's own
      // geographic frame, so the lines sit on the roof in the
      // picture — same scale, position, and rotation as the aerial.
      // A plain job photo (no centre/extent) keeps the old cover.
      if (
        /aerial/i.test(coverPhoto.category) &&
        typeof coverPhoto.latitude === "number" &&
        typeof coverPhoto.longitude === "number" &&
        typeof coverPhoto.halfExtentMeters === "number" &&
        d.geo_reference
      )
        coverFrame = aerialOverlayFrame(
          image.width,
          image.height,
          visualBox,
          coverPhoto.latitude,
          coverPhoto.longitude,
          coverPhoto.halfExtentMeters,
        );
    } catch {
      drewPhoto = false;
      coverFrame = null;
    }
  }
  if (drewPhoto && coverFrame && d.geo_reference) {
    const origin = d.geo_reference;
    const mapOverlay = (point: { x: number; z: number }) =>
      aerialOverlayPoint(coverFrame!, origin, point);
    // White halo under each line so the sketch reads on any roof
    // colour, then the edge colour on top — the same colours as
    // the measurements diagram, so the cover and the diagram agree.
    for (const pass of [
      { thickness: 2.8, color: WHITE },
      { thickness: 1.5, color: null as ReturnType<typeof rgb> | null },
    ] as const) {
      d.planes.forEach((plane) => {
        const pts = plane.points.map((point) => mapOverlay(point));
        pts.forEach((point, index) => {
          const next = pts[(index + 1) % pts.length];
          if (!next) return;
          firstPage.drawLine({
            start: point,
            end: next,
            thickness: pass.thickness,
            color: pass.color ?? EDGE_COLORS[plane.edges[index] ?? "other"],
          });
        });
      });
    }
  }
  if (!drewPhoto) {
    // No photo: the house sketch fills the visual area, RoofSnap-diagram style.
    const sketchMap = makeMapPoint({
      x: 26,
      y: visualBox.y + 14,
      width: PAGE_W - 52,
      height: visualBox.height - 28,
    });
    drawFacetOutlines(firstPage, sketchMap, { fill: true, edgeWidth: 1.4 });
    d.planes.forEach((plane) => {
      const measured = m.planes.find((item) => item.id === plane.id);
      const center = facetCenter(plane, sketchMap);
      const label = pitchRise(measured?.pitch ?? 0);
      firstPage.drawText(label, {
        x: center.x - bold.widthOfTextAtSize(label, 9) / 2,
        y: center.y - 3,
        size: 9,
        font: bold,
        color: INK,
      });
    });
  }
  if (drewPhoto && coverPhoto?.source) {
    // Imagery attribution (required by the aerial source's terms),
    // small and unobtrusive at the photo's top-left corner. It used
    // to sit at the bottom-left, which the caption band below now
    // covers (Fredy, 2026-11-30).
    const attribution = `Aerial imagery: ${coverPhoto.source}`;
    const attributionWidth = font.widthOfTextAtSize(attribution, 6.5);
    firstPage.drawRectangle({
      x: 0,
      y: PAGE_H - 14,
      width: attributionWidth + 12,
      height: 14,
      color: rgb(0, 0, 0),
      opacity: 0.55,
    });
    firstPage.drawText(attribution, {
      x: 6,
      y: PAGE_H - 9.5,
      size: 6.5,
      font,
      color: rgb(1, 1, 1),
    });
  }
  // Caption band across the bottom of the aerial picture (Fredy,
  // 2026-11-30): the sketch-report title, the project date, and the
  // property address live ON the picture, not below it. The address
  // appears here and nowhere else on page 1.
  const bandTop = visualBox.y + 92;
  firstPage.drawRectangle({
    x: 0,
    y: visualBox.y,
    width: PAGE_W,
    height: bandTop - visualBox.y,
    color: NAVY,
    opacity: 0.82,
  });
  firstPage.drawText("SKETCH REPORT", {
    x: 30,
    y: bandTop - 26,
    size: 21,
    font: bold,
    color: WHITE,
  });
  firstPage.drawText(`Project from ${projectShort}`, {
    x: 30,
    y: bandTop - 47,
    size: 11,
    font: bold,
    color: WHITE,
  });
  {
    // Customer + address, word-wrapped to the band width. A
    // placeholder customer named with the address itself is dropped
    // here — the address prints once, in its short form.
    const coverLines = dedupeLines(
      (customerIsAddress
        ? [displayAddress || "Not provided"]
        : [customer || "Not provided", displayAddress || "Not provided"]
      ).filter(Boolean),
    );
    const wrapped: string[] = [];
    for (const rawLine of coverLines) {
      let current = "";
      for (const word of safe(rawLine).split(/\s+/)) {
        const candidate = current ? `${current} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, 9) > PAGE_W - 60 && current) {
          wrapped.push(current);
          current = word;
        } else current = candidate;
      }
      if (current) wrapped.push(current);
    }
    wrapped.slice(0, 3).forEach((segment, index) => {
      firstPage.drawText(segment, {
        x: 30,
        y: bandTop - 65 - index * 12,
        size: 9,
        font,
        color: SILVER,
      });
    });
  }
  if (options.structureLabel) {
    firstPage.drawText(`Structure: ${safe(options.structureLabel)}`, {
      x: 30,
      y: 250,
      size: 11,
      font: bold,
      color: BLACK,
    });
  }
  const infoBlock = (label: string, lines: string[], x: number, width: number) => {
    firstPage.drawText(label, { x, y: 232, size: 8, font: bold, color: BLUE });
    let lineY = 216;
    for (const rawLine of lines) {
      // Word-wrap each line to the column width so long addresses never
      // run under the neighboring column.
      let current = "";
      const wrapped: string[] = [];
      for (const word of safe(rawLine).split(/\s+/)) {
        const candidate = current ? `${current} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, 8.5) > width && current) {
          wrapped.push(current);
          current = word;
        } else current = candidate;
      }
      if (current) wrapped.push(current);
      for (const segment of wrapped) {
        if (lineY < 130) break;
        firstPage.drawText(segment, { x, y: lineY, size: 8.5, font, color: MUTED });
        lineY -= 12;
      }
    }
  };
  // The property address lives in the caption band on the picture
  // now (Fredy, 2026-11-30), so the cover keeps only "Prepared by"
  // below the photo — the address appears exactly once on page 1.
  infoBlock(
    "Prepared by",
    [
      companyName,
      (options.company?.phone ?? "").trim(),
      (options.company?.email ?? "").trim(),
    ].filter(Boolean),
    30,
    150,
  );
  const logoDrawn = await embedLogo(firstPage, 185 * logoScale, 118 * logoScale, 120);
  if (!logoDrawn && companyName) {
    const brandText = companyName.toUpperCase();
    firstPage.drawText(brandText, {
      x: PAGE_W - MARGIN - bold.widthOfTextAtSize(brandText, 18 * logoScale),
      y: 196,
      size: 18 * logoScale,
      font: bold,
      color: NAVY,
    });
  }
  firstPage.drawText(
    companyName
      ? `${companyName.toUpperCase()}  |  PRELIMINARY - FIELD VERIFY`
      : "PRELIMINARY - FIELD VERIFY",
    {
      x: 30,
      y: 12,
      size: 6.5,
      font,
      color: MUTED,
    },
  );
  firstPage.drawRectangle({ x: PAGE_W - 46, y: 0, width: 46, height: 26, color: BLACK });
  firstPage.drawText("1", {
    x: PAGE_W - 23 - bold.widthOfTextAtSize("1", 10) / 2,
    y: 9,
    size: 10,
    font: bold,
    color: WHITE,
  });

  // ---------- Page 2: pitch diagram ----------
  const pitchPage = addPage();
  drawBlackHeader(pitchPage, "SKETCH REPORT  |  PITCH DIAGRAM");
  const pitchMap = makeMapPoint({ x: 36, y: 158, width: PAGE_W - 72, height: 540 });
  drawFacetOutlines(pitchPage, pitchMap, { fill: true, edgeWidth: 1.3 });
  d.planes.forEach((plane) => {
    const measured = m.planes.find((item) => item.id === plane.id);
    const center = facetCenter(plane, pitchMap);
    const label = pitchRise(measured?.pitch ?? 0);
    pitchPage.drawText(label, {
      x: center.x - bold.widthOfTextAtSize(label, 9) / 2,
      y: center.y - 3,
      size: 9,
      font: bold,
      color: INK,
    });
  });
  drawBlueFooter(pitchPage, "SKETCH REPORT  |  PITCH DIAGRAM", pageNumber);

  // ---------- Page 3: measurements diagram ----------
  const measurePage = addPage();
  drawBlackHeader(measurePage, "SKETCH REPORT  |  MEASUREMENTS DIAGRAM");
  const diagramMap = makeMapPoint({ x: 46, y: 196, width: PAGE_W - 92, height: 500 });
  drawFacetOutlines(measurePage, diagramMap, { fill: false, edgeWidth: 1.6 });
  // Edge labels in feet/inches, rotated along each edge, RoofSnap-style.
  // One label per collinear run (Phase 5i, deliverable D): a straight
  // feature split into fragments by the boundary surgery gets a
  // single label carrying the summed length, instead of one label
  // per fragment. The underlying drawing keeps every piece; only
  // what the report prints merges.
  const runs = drawingLineRuns(d);
  runs.forEach((run) => {
    // Junction slivers (runs under 2 ft where facets meet) get
    // no label: a dozen near-zero lengths pile up illegibly at every
    // junction. Their lengths still count in the report totals.
    if (run.lengthFt < 2) return;
    const a = diagramMap(run.a);
    const b = diagramMap(run.b);
    const label = feetInches(run.lengthFt);
    let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const width = font.widthOfTextAtSize(label, 7);
    measurePage.drawText(label, {
      x: mid.x - (Math.cos((angle * Math.PI) / 180) * width) / 2,
      y: mid.y - (Math.sin((angle * Math.PI) / 180) * width) / 2 + 2,
      size: 7,
      font,
      color: BLACK,
      rotate: degrees(angle),
    });
  });
  // Placement-check flags (Fredy, 2026-11-30): a red ring + CHECK
  // at each seam that sits more than ~0.3 m off its real feature,
  // so a wrong line is visible on the diagram instead of printing
  // as if correct. The ring is centred on the worst segment's
  // midpoint (flag.ringPoint), so it circles the offending line
  // itself — the worst point is the segment's endpoint where the
  // seam meets the eave, and a ring there reads as marking the
  // eave instead of the hip/valley that is off.
  const flagColor = rgb(0.85, 0.1, 0.1);
  for (const flag of placement.flags) {
    const at = diagramMap({ x: flag.ringPoint.x, z: flag.ringPoint.z });
    measurePage.drawCircle({
      x: at.x,
      y: at.y,
      size: 11,
      borderColor: flagColor,
      borderWidth: 1.6,
    });
    measurePage.drawText("CHECK", {
      x: at.x - 13,
      y: at.y + 12,
      size: 7,
      font: bold,
      color: flagColor,
    });
  }
  if (placement.flags.length)
    measurePage.drawText(
      "Red rings mark lines that do not sit on their real feature — see SKETCH PLACEMENT CHECK in Report Details.",
      { x: 46, y: 182, size: 7, font, color: flagColor },
    );
  // Legend, RoofSnap's nine categories.
  const legendItems: Array<{ label: string; color: ReturnType<typeof rgb> }> = [
    { label: "Eave", color: EDGE_COLORS.eave },
    { label: "Hip", color: EDGE_COLORS.hip },
    { label: "Wall", color: EDGE_COLORS.wall },
    { label: "Rake", color: EDGE_COLORS.rake },
    { label: "Valley", color: EDGE_COLORS.valley },
    { label: "Pitch Change", color: EDGE_COLORS.pitch_change },
    { label: "Ridge", color: EDGE_COLORS.ridge },
    { label: "Step", color: EDGE_COLORS.step },
    { label: "Unlabeled", color: EDGE_COLORS.other },
  ];
  legendItems.forEach((item, index) => {
    const col = index % 3;
    const rowIndex = Math.floor(index / 3);
    const x = 120 + col * 130;
    const y = 168 - rowIndex * 16;
    measurePage.drawRectangle({ x, y: y - 1, width: 18, height: 7, color: item.color });
    measurePage.drawText(item.label, { x: x + 24, y, size: 7.5, font, color: INK });
  });
  drawBlueFooter(measurePage, "SKETCH REPORT  |  MEASUREMENTS DIAGRAM", pageNumber);

  // ---------- Page 4: measurements ----------
  const numbersPage = addPage();
  drawBlackHeader(numbersPage, "SKETCH REPORT  |  MEASUREMENTS");
  numbersPage.drawText("Waste calculation", { x: 30, y: 706, size: 12, font: bold, color: BLACK });
  // Line measurements print the detection service's authoritative
  // totals when the drawing carries them: the drawing's own
  // classification of the partition seams diverges from the
  // service's fitted-facet classification (step-7 scoreboard:
  // Miramar valley 197 drawing vs 59.6 service). Manually drawn or
  // traced roofs have no service totals and keep the drawing's.
  const serviceEdges = d.service_edge_lengths_lf;
  const edges = serviceEdges
    ? {
        eave: serviceEdges.eave,
        rake: serviceEdges.rake,
        ridge: serviceEdges.ridge,
        hip: serviceEdges.hip,
        valley: serviceEdges.valley,
        // Step prints and counts from the service's D3 total when
        // it measured one. A pre-D3 drawing carries none (the
        // schema marks the key optional for exactly that case), so
        // the drawing's own seam classification — the same source
        // the diagrams draw — supplies it (Stage AO's approach).
        step: serviceEdges.step ?? m.edges.step,
        // Wall prints from the service's D3 total when it measured
        // one, with the same pre-D3 fallback as step (Stage BL).
        // Display only: wall carries no waste-note credit and no
        // term in the suggested-extra formula.
        wall: serviceEdges.wall ?? m.edges.wall,
      }
    : m.edges;
  const pitchChangeLf = serviceEdges ? serviceEdges.pitch_change : 0;
  // Cover junction: seams where a near-flat section dies into a
  // slope (patio-cover tie-ins). The service classifies them
  // separately from pitch_change (its drainage classifier), so a
  // report whose only such seam is a cover tie-in otherwise prints
  // "Pitch change 0.0 ft" and the seam appears nowhere in the
  // numbers (2602: 28.9 lf). The row prints only when the service
  // measured the class (> 0) — absent/pre-5j drawings and roofs
  // without a cover tie-in keep the exact legacy table.
  const coverJunctionLf = serviceEdges?.cover_junction ?? 0;
  const suggestedExtraSqFt = suggestedWasteExtraSqFt(m.area, edges);
  const suggestedPct = m.area > 0 ? (suggestedExtraSqFt / m.area) * 100 : 0;
  const wasteColumns = [
    { label: "Actual", factor: 1 },
    { label: "+5%", factor: 1.05 },
    { label: "+10%", factor: 1.1 },
    { label: `+${suggestedPct.toFixed(2)}%`, factor: 1 + suggestedPct / 100 },
    { label: "+15%", factor: 1.15 },
    { label: "+20%", factor: 1.2 },
  ];
  const wasteX = [118, 196, 274, 352, 430, 508];
  const wasteTableY = 684;
  // Suggested-waste flag over the suggested column. The pill is
  // sized to its label and centred on the column: the previous
  // fixed 104 pt pill was wider than the 78 pt column pitch, so
  // its corners crowded the neighbouring "+10%"/"+15%" headers,
  // and at wasteTableY + 16 its bottom edge sat only ~7 pt above
  // the header text. Sized to the text plus padding and raised,
  // it clears every header cleanly on all sides.
  const pillTextWidth = bold.widthOfTextAtSize("SUGGESTED WASTE", 7.5);
  const pillWidth = pillTextWidth + 24;
  numbersPage.drawRectangle({
    x: wasteX[3]! - pillWidth / 2,
    y: wasteTableY + 22,
    width: pillWidth,
    height: 15,
    color: BLACK,
  });
  numbersPage.drawText("SUGGESTED WASTE", {
    x: wasteX[3]! - pillTextWidth / 2,
    y: wasteTableY + 26.5,
    size: 7.5,
    font: bold,
    color: WHITE,
  });
  wasteColumns.forEach((col, index) => {
    numbersPage.drawText(col.label, {
      x: wasteX[index]! - bold.widthOfTextAtSize(col.label, 9.5) / 2,
      y: wasteTableY,
      size: 9.5,
      font: bold,
      color: BLACK,
    });
  });
  numbersPage.drawLine({
    start: { x: 30, y: wasteTableY - 6 },
    end: { x: PAGE_W - 30, y: wasteTableY - 6 },
    thickness: 0.6,
    color: SILVER,
  });
  const wasteRow = (label: string, values: string[], yPos: number) => {
    numbersPage.drawText(label, { x: 30, y: yPos, size: 9.5, font: bold, color: INK });
    values.forEach((value, index) =>
      numbersPage.drawText(value, {
        x: wasteX[index]! - font.widthOfTextAtSize(value, 9.5) / 2,
        y: yPos,
        size: 9.5,
        font,
        color: INK,
      }),
    );
    numbersPage.drawLine({
      start: { x: 30, y: yPos - 6 },
      end: { x: PAGE_W - 30, y: yPos - 6 },
      thickness: 0.6,
      color: SILVER,
    });
  };
  wasteRow(
    "Squares",
    wasteColumns.map((col) => ((m.area * col.factor) / 100).toFixed(2)),
    wasteTableY - 22,
  );
  wasteRow(
    "Area",
    wasteColumns.map((col) => `${Math.round(m.area * col.factor).toLocaleString("en-US")} ft.²`),
    wasteTableY - 40,
  );
  const wasteNote =
    "The suggested waste percentage applies when installing standard architectural shingles with a closed single-cut valley system. It includes 2.3 SF per LF of valley, 0.7 SF per LF of hip, 0.25 SF per LF of rake and 0.25 SF per LF of step, plus a 5% handling allowance. It covers field shingle waste only; ridge cap and starter bundles are accounted for separately.";
  {
    const words = wasteNote.split(/\s+/);
    let line = "";
    let noteY = wasteTableY - 58;
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, 6.5) > PAGE_W - 60 && line) {
        numbersPage.drawText(line, { x: 30, y: noteY, size: 6.5, font, color: MUTED });
        noteY -= 9;
        line = word;
      } else line = candidate;
    }
    if (line) numbersPage.drawText(line, { x: 30, y: noteY, size: 6.5, font, color: MUTED });
  }
  // Three measurement tables side by side.
  const tableSection = (
    heading: string,
    rows: Array<[string, string]>,
    x: number,
    width: number,
    yTop: number,
  ) => {
    numbersPage.drawText(heading, { x, y: yTop, size: 11, font: bold, color: BLACK });
    let rowY = yTop - 20;
    for (const [label, value] of rows) {
      numbersPage.drawText(label, { x, y: rowY, size: 8.5, font, color: INK });
      numbersPage.drawText(value, {
        x: x + width - font.widthOfTextAtSize(value, 8.5),
        y: rowY,
        size: 8.5,
        font,
        color: INK,
      });
      numbersPage.drawLine({
        start: { x, y: rowY - 5 },
        end: { x: x + width, y: rowY - 5 },
        thickness: 0.5,
        color: SILVER,
      });
      rowY -= 17;
    }
  };
  const ft = (value: number) => `${value.toFixed(1)} ft.`;
  const tableY = 596;
  tableSection(
    "Line measurements",
    [
      ["Eaves", ft(edges.eave)],
      ["Rakes", ft(edges.rake)],
      ["Ridges", ft(edges.ridge)],
      ["Hips", ft(edges.hip)],
      ["Valleys", ft(edges.valley)],
      ["Step", ft(edges.step)],
      ["Wall", ft(edges.wall)],
      ["Pitch change", ft(pitchChangeLf)],
      ...(coverJunctionLf > 0
        ? ([["Cover junction", ft(coverJunctionLf)]] as Array<[string, string]>)
        : []),
    ],
    30,
    158,
    tableY,
  );
  // "Category measurements" was nine hardcoded 0.0 ft rows
  // (Ice & water shield, Ridge vent, Rake edge, Eave edge, Step
  // flashing, ...): "Eave edge 0.0 ft" sat beside "Eaves 154.1 ft"
  // in Line measurements and read as a second, contradicting eave
  // number (Fredy, 2026-11-30). The table carried no measured
  // quantity, so it is gone; the quantities it named live in Line
  // measurements or are not computed.
  const pitchRows = new Map<string, number>();
  for (const plane of m.planes) {
    const key = formatPitch(plane.pitch);
    pitchRows.set(key, (pitchRows.get(key) ?? 0) + plane.area / 100);
  }
  tableSection(
    "Pitch measurements",
    [...pitchRows.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([pitch, squares]): [string, string] => [pitch, `${squares.toFixed(2)} sqs.`]),
    218,
    166,
    tableY,
  );
  if (serviceEdges)
    numbersPage.drawText(
      "Line measurements: detection service totals (fitted-facet classification).",
      {
        x: 30,
        y: 404,
        size: 7,
        font,
        color: MUTED,
      },
    );
  drawBlueFooter(numbersPage, "SKETCH REPORT  |  MEASUREMENTS", pageNumber);

  // ---------- Page 5: area diagram ----------
  const areaPage = addPage();
  drawBlackHeader(areaPage, "SKETCH REPORT  |  AREA DIAGRAM");
  const areaMap = makeMapPoint({ x: 36, y: 158, width: PAGE_W - 72, height: 540 });
  drawFacetOutlines(areaPage, areaMap, { fill: true, edgeWidth: 1.3 });
  d.planes.forEach((plane) => {
    const measured = m.planes.find((item) => item.id === plane.id);
    const center = facetCenter(plane, areaMap);
    const label = `${((measured?.area ?? 0) / 100).toFixed(1)} Sq`;
    areaPage.drawText(label, {
      x: center.x - font.widthOfTextAtSize(label, 8.5) / 2,
      y: center.y - 3,
      size: 8.5,
      font,
      color: INK,
    });
  });
  drawBlueFooter(areaPage, "SKETCH REPORT  |  AREA DIAGRAM", pageNumber);

  // ---------- Extra CRM pages: details, takeoff, materials, photos ----------
  let y = 0;
  const section = (heading: string) => {
    if (y - 35 < 150) {
      addPage();
      drawBlackHeader(page, "SKETCH REPORT  |  REPORT DETAILS");
      drawBlueFooter(page, "SKETCH REPORT  |  REPORT DETAILS", pageNumber);
      y = PAGE_H - 84;
    }
    page.drawRectangle({
      x: MARGIN,
      y: y - 20,
      width: PAGE_W - MARGIN * 2,
      height: 23,
      color: LIGHT,
    });
    page.drawRectangle({ x: MARGIN, y: y - 20, width: 4, height: 23, color: BLUE });
    page.drawText(safe(heading), { x: MARGIN + 12, y: y - 13, size: 10, font: bold, color: NAVY });
    y -= 34;
  };
  const paragraph = (value: string, size = 9, strong = false, color = INK, indent = 0) => {
    const selectedFont = strong ? bold : font;
    const maxWidth = PAGE_W - MARGIN * 2 - indent;
    const words = safe(value).split(/\s+/);
    let line = "";
    const flush = () => {
      if (!line) return;
      if (y - (size + 7) < 150) {
        addPage();
        drawBlackHeader(page, "SKETCH REPORT  |  REPORT DETAILS");
        drawBlueFooter(page, "SKETCH REPORT  |  REPORT DETAILS", pageNumber);
        y = PAGE_H - 84;
      }
      page.drawText(line, { x: MARGIN + indent, y, size, font: selectedFont, color });
      y -= size + 5;
      line = "";
    };
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (selectedFont.widthOfTextAtSize(candidate, size) > maxWidth && line) {
        flush();
        line = word;
      } else line = candidate;
    }
    flush();
  };
  const row = (label: string, value: string, alternate = false) => {
    if (y - 22 < 150) {
      addPage();
      drawBlackHeader(page, "SKETCH REPORT  |  REPORT DETAILS");
      drawBlueFooter(page, "SKETCH REPORT  |  REPORT DETAILS", pageNumber);
      y = PAGE_H - 84;
    }
    if (alternate)
      page.drawRectangle({
        x: MARGIN,
        y: y - 5,
        width: PAGE_W - MARGIN * 2,
        height: 19,
        color: LIGHT,
      });
    page.drawText(safe(label), { x: MARGIN + 8, y, size: 8.5, font, color: MUTED });
    const val = safe(value);
    const maxWidth = PAGE_W - MARGIN * 2 - 190;
    const shortened = bold.widthOfTextAtSize(val, 8.5) > maxWidth ? val.slice(0, 55) + "..." : val;
    page.drawText(shortened, { x: MARGIN + 180, y, size: 8.5, font: bold, color: INK });
    y -= 20;
  };
  const tableHeader = (columns: { label: string; x: number }[]) => {
    if (y - 27 < 150) {
      addPage();
      drawBlackHeader(page, "SKETCH REPORT  |  REPORT DETAILS");
      drawBlueFooter(page, "SKETCH REPORT  |  REPORT DETAILS", pageNumber);
      y = PAGE_H - 84;
    }
    page.drawRectangle({
      x: MARGIN,
      y: y - 6,
      width: PAGE_W - MARGIN * 2,
      height: 22,
      color: NAVY,
    });
    for (const col of columns)
      page.drawText(col.label, { x: col.x, y, size: 8, font: bold, color: WHITE });
    y -= 27;
  };
  const tableRow = (values: string[], columns: { x: number; width?: number }[], index: number) => {
    if (y - 21 < 150) {
      addPage();
      drawBlackHeader(page, "SKETCH REPORT  |  REPORT DETAILS");
      drawBlueFooter(page, "SKETCH REPORT  |  REPORT DETAILS", pageNumber);
      y = PAGE_H - 84;
    }
    if (index % 2 === 0)
      page.drawRectangle({
        x: MARGIN,
        y: y - 5,
        width: PAGE_W - MARGIN * 2,
        height: 19,
        color: LIGHT,
      });
    values.forEach((value, i) => {
      const col = columns[i];
      if (!col) return;
      const max = col.width ?? 120;
      let output = safe(value);
      while (font.widthOfTextAtSize(output, 8) > max && output.length > 4)
        output = output.slice(0, -4) + "...";
      page.drawText(output, { x: col.x, y, size: 8, font, color: INK });
    });
    y -= 20;
  };

  addPage();
  drawBlackHeader(page, "SKETCH REPORT  |  REPORT DETAILS");
  drawBlueFooter(page, "SKETCH REPORT  |  REPORT DETAILS", pageNumber);
  y = PAGE_H - 84;
  section("PROPERTY & MEASUREMENT SUMMARY");
  // No "Property address" row here: the blue footer on every page
  // already carries it, and the address must appear exactly once
  // per page (Fredy, 2026-11-30). The "Prepared for" row is skipped
  // too when the customer name IS the address (report titles are
  // sometimes the address), for the same reason.
  const customerName = safe(customer).toLowerCase();
  const customerAddsInfo = customerName !== "" && !customerIsAddress;
  if (customerAddsInfo) row("Prepared for", customer || "Not provided", true);
  row("Roofing system", d.roof_type);
  row(
    "Measurement status",
    d.verified ? "Owner-reviewed drawing" : "Preliminary / not owner-reviewed",
    true,
  );
  const accuracyLabels = {
    photo_estimate: "Estimated from photo / public aerial",
    public_lidar_estimate: "Preliminary estimate from public LiDAR elevation data",
    scaled: "Scaled from a known measured distance",
    site_verified: "Verified on site",
  } as const;
  row("Measurement basis", accuracyLabels[d.accuracy ?? "photo_estimate"]);
  row("Total roof area", `${m.area.toFixed(2)} sq ft`, true);
  row("Roofing squares", `${m.squares.toFixed(2)} squares`);
  row("Selected waste allowance", `${d.waste}%`, true);
  row("Area including selected waste", `${m.withWaste.toFixed(2)} sq ft`);
  row("Total perimeter", `${m.perimeter.toFixed(2)} ft`, true);
  if (d.geo_reference)
    row(
      "Geocoded address point",
      `${d.geo_reference.addressLatitude.toFixed(6)}, ${d.geo_reference.addressLongitude.toFixed(6)}`,
    );
  if (d.image_credit) paragraph(`Image credit: ${d.image_credit}`, 7, false, MUTED);
  // The "AUTOMATED REPORT QUALITY CHECK" block was removed at
  // Fredy's request (2026-11-30): no review-required /
  // unclassified-edges / not-site-verified section on page 6.
  section("ROOF PLANE TAKEOFF");
  const planeTakeoff = roofPlaneTakeoff(d);
  tableHeader([
    { label: "Roof plane", x: MARGIN + 8 },
    { label: "Area SF", x: 245 },
    { label: "SQ", x: 300 },
    { label: "Pitch", x: 345 },
    { label: "Eave LF", x: 390 },
    { label: "Rake LF", x: 445 },
    { label: "Ridge/Hip/Valley LF", x: 500 },
  ]);
  const planeTakeoffCols = [
    { x: MARGIN + 8, width: 165 },
    { x: 245, width: 48 },
    { x: 300, width: 38 },
    { x: 345, width: 38 },
    { x: 390, width: 48 },
    { x: 445, width: 48 },
    { x: 500, width: 70 },
  ];
  planeTakeoff.forEach((plane, index) => {
    const combined = plane.edges_lf.ridge + plane.edges_lf.hip + plane.edges_lf.valley;
    tableRow(
      [
        plane.name,
        plane.area_sqft.toFixed(1),
        plane.squares.toFixed(2),
        formatPitch(plane.pitch_rise_per_12),
        plane.edges_lf.eave.toFixed(1),
        plane.edges_lf.rake.toFixed(1),
        combined.toFixed(1),
      ],
      planeTakeoffCols,
      index,
    );
  });
  // TOTAL row: each physical edge counted ONCE. The per-plane rows
  // above list each plane's own edges, so a shared ridge, hip, or
  // valley appears on both planes that meet there — summing the
  // Ridge/Hip/Valley column double-counts every shared seam
  // (Maria: 281.7 ft summed vs 149.0 ft of real seam). The TOTAL
  // row is the number to order from: the detection service's totals
  // when the drawing carries them, else the drawing's own
  // once-counted totals (measureDrawing). This is the one eave
  // number for the job (Fredy, 2026-11-30); the diagram labels
  // each eave RUN once (see the one-line-per-feature merge).
  const totalEdges = serviceEdges
    ? {
        eave: serviceEdges.eave,
        rake: serviceEdges.rake,
        combined: serviceEdges.ridge + serviceEdges.hip + serviceEdges.valley,
      }
    : {
        eave: m.edges.eave,
        rake: m.edges.rake,
        combined: m.edges.ridge + m.edges.hip + m.edges.valley,
      };
  tableRow(
    [
      "TOTAL (each edge once)",
      m.area.toFixed(1),
      m.squares.toFixed(2),
      "—",
      totalEdges.eave.toFixed(1),
      totalEdges.rake.toFixed(1),
      totalEdges.combined.toFixed(1),
    ],
    planeTakeoffCols,
    planeTakeoff.length,
  );
  paragraph(
    "Per-plane rows list each plane's own edges — a shared ridge, hip, or valley appears on both planes that meet there. The TOTAL row counts each physical edge once (detection service totals when available).",
    7,
    false,
    MUTED,
  );
  // Sketch placement check (Fredy, 2026-11-30): the double-
  // verification step — every shared seam was checked against the
  // two facets' planes before this PDF was generated. A flagged
  // line does not sit on its real feature; it is marked CHECK on
  // the measurements diagram and listed here, not printed as if
  // correct. This replaces nothing and restores nothing: the
  // "AUTOMATED REPORT QUALITY CHECK" block stays removed.
  section("SKETCH PLACEMENT CHECK");
  if (placement.flags.length === 0) {
    paragraph(
      `No lines flagged — every drawn seam sits on its real feature within 0.3 m (${placement.checkedPairs} facet pairs checked).`,
      8,
      false,
      INK,
    );
  } else {
    paragraph(
      `${placement.flags.length} seam${placement.flags.length === 1 ? "" : "s"} flagged — the line does not sit on its real feature. Verify on site before ordering from these lines.`,
      8,
      true,
      INK,
    );
    for (const flag of placement.flags) {
      const devM = (flag.maxDevFt * 0.3048).toFixed(1);
      paragraph(
        `${flag.edgeType} — ${flag.planeA} / ${flag.planeB}: up to ${devM} m off its feature over ${flag.flaggedLengthFt.toFixed(1)} ft of seam (pair total ${flag.totalLengthFt.toFixed(1)} ft).`,
        8,
        false,
        INK,
      );
    }
  }
  // Service total check (Phase 5j, benchmark P10): the drawing's
  // measured area against the detection service's headline area
  // for the same measurement, recorded by the converter on every
  // service drawing. A breach of the 1% tolerance prints as a
  // flag here — the two numbers are shown, never silently merged.
  if (d.service_area_check) {
    section("SERVICE TOTAL CHECK");
    const check = d.service_area_check;
    if (check.within_tolerance) {
      paragraph(
        `Drawing area ${check.converted_area_sqft.toFixed(1)} sq ft matches the detection service total ${check.service_area_sqft.toFixed(1)} sq ft within 1% (${check.delta_pct.toFixed(2)}%).`,
        8,
        false,
        INK,
      );
    } else {
      paragraph(
        `FLAGGED — drawing area ${check.converted_area_sqft.toFixed(1)} sq ft differs from the detection service total ${check.service_area_sqft.toFixed(1)} sq ft by ${check.delta_pct.toFixed(2)}%, beyond the 1% tolerance. Verify the measurement before ordering from these numbers.`,
        8,
        true,
        INK,
      );
    }
  }
  section("ROOF DETAILS");
  row("Number of penetrations", String(d.penetrations.length));
  if (d.penetrations.length) {
    tableHeader([
      { label: "Type", x: MARGIN + 8 },
      { label: "Size (ft)", x: 235 },
      { label: "Location (x, z)", x: 365 },
    ]);
    const penetrationCols = [
      { x: MARGIN + 8, width: 160 },
      { x: 235, width: 100 },
      { x: 365, width: 145 },
    ];
    d.penetrations.forEach((p, i) => {
      tableRow([p.kind, `${p.width} x ${p.length}`, `${p.x}, ${p.z}`], penetrationCols, i);
    });
  }
  if (d.condition) {
    paragraph("Roof condition", 9, true, NAVY);
    paragraph(d.condition);
  }
  if (d.notes) {
    section("INSPECTION NOTES");
    for (const line of d.notes.split("\n")) paragraph(line || " ");
  }
  section("MATERIAL TAKEOFF");
  paragraph(
    "Calculated planning quantities. Confirm product specifications, actual field dimensions, manufacturer requirements, and supplier packaging before ordering.",
    8,
    false,
    MUTED,
  );
  tableHeader([
    { label: "Material / item", x: MARGIN + 8 },
    { label: "Quantity", x: 430 },
    { label: "Unit", x: 510 },
  ]);
  const materialCols = [
    { x: MARGIN + 8, width: 345 },
    { x: 430, width: 65 },
    { x: 510, width: 55 },
  ];
  let materials: ReturnType<typeof materialOrder> = [];
  try {
    materials = materialOrder(toMaterialReport(d));
  } catch (error) {
    if (d.roof_type !== "Metal Roof") throw error;
    paragraph(
      "Architectural metal takeoff omitted: add measured eave-to-ridge runs for every roof plane and the selected product coverage / fastening specifications in Material Order before generating an order-ready cut list.",
      8,
      true,
      BLUE,
    );
  }
  materials.forEach((item, i) => {
    tableRow([item.item, String(item.qty), item.unit], materialCols, i);
  });
  paragraph(
    "Material quantities are estimates, not purchase orders or guarantees. Final quantities must be confirmed by the roofing contractor and material supplier.",
    8,
    true,
    BLUE,
  );

  // No per-photo pages: the aerial already covers page 1, and the
  // trailing PROJECT PHOTO pages were removed at Fredy's request
  // (2026-11-30). `photos` still feeds the page-1 cover image above.

  return pdf.save();
}

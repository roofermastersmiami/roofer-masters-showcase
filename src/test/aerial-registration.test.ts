import { describe, expect, it } from "vitest";
import { AERIAL_SOURCE, aerialGroundPlaneSizeFt, aerialTilePlan } from "@/lib/aerial-photo";
import { photoFractionForLatLon } from "@/lib/photo-zoom";
import { aerialOverlayFrame } from "@/lib/roof-drawing-pdf";

/**
 * Stage BR alignment verification, pinned as tests.
 *
 * Fixtures are real validation houses from the Stage BJ batch
 * (pro-comparison-fix81/batches/bj-default): the county footprint
 * ring, the shipped drawing outline points with the largest
 * registration residuals, the drawing origin (payload location),
 * and the roofCoverFraming window the workspace fetches. The
 * service's own registration had already edge-matched each shipped
 * drawing onto the rendered imagery at emission (Miramar: −1.27 E /
 * +0.35 N m applied against Broward tiles; NW60: −1.09 / +0.98 m
 * against Esri World Imagery; Maria: −0.34 / +0.32 m against Esri;
 * every post-fit verification "aligned", residual estimate 0.0 m).
 * What these tests pin is the part the workspace swap owns: that
 * the transforms which place the drawing on the workspace photo
 * introduce no offset of their own —
 *  1. the workspace photo overlay (photoFractionForLatLon) and the
 *     report cover's sketch overlay (aerialOverlayFrame) are the
 *     same transform, so the drawing sits on the workspace photo
 *     exactly where it sits on the cover;
 *  2. both treat the photo as a linear window (centre ± half
 *     extent), while the Esri z19 stitch is a true Web-Mercator
 *     grid — the residual between the two, measured on the real
 *     outline/footprint points, stays sub-pixel (< 0.15 m, and
 *     below the ~0.27 m z19 pixel at these latitudes).
 */

type HouseFixture = {
  origin: [number, number];
  center: [number, number];
  halfExtentMeters: number;
  footprint: [number, number][];
  outlineWorst: [number, number][];
};

const HOUSES: Record<string, HouseFixture> = {
  miramar: {
    origin: [25.980228145338497, -80.39978205969983],
    center: [25.9802225, -80.3997941],
    halfExtentMeters: 24.403,
    footprint: [
      [25.98014, -80.399683],
      [25.980146, -80.399699],
      [25.980101, -80.399723],
      [25.980172, -80.399889],
      [25.98024, -80.399853],
      [25.980262, -80.399903],
      [25.980341, -80.399861],
      [25.980242, -80.399629],
      [25.98014, -80.399683],
    ],
    outlineWorst: [
      [25.9803457, -80.3998977],
      [25.9800993, -80.3997414],
      [25.9803451, -80.3998791],
      [25.9803453, -80.3998547],
      [25.9803445, -80.3998817],
      [25.9803446, -80.3998667],
      [25.9803438, -80.3998948],
      [25.9803439, -80.3998704],
      [25.9801035, -80.3997382],
      [25.9801058, -80.3997555],
      [25.980338, -80.3998984],
      [25.980338, -80.3998952],
    ],
  },
  nw60: {
    origin: [25.82934351534468, -80.23439294490025],
    center: [25.8293699, -80.2344619],
    halfExtentMeters: 24.0,
    footprint: [
      [25.8293006, -80.2344067],
      [25.8292971, -80.2345038],
      [25.8294604, -80.234511],
      [25.8294639, -80.2344139],
      [25.8293006, -80.2344067],
    ],
    outlineWorst: [
      [25.8292719, -80.2344899],
      [25.8294679, -80.2344773],
      [25.8292724, -80.2344326],
      [25.8292721, -80.2344607],
      [25.8294663, -80.2344507],
      [25.8292751, -80.2344682],
      [25.8294643, -80.2344321],
      [25.8292759, -80.2345021],
      [25.8292794, -80.2344162],
      [25.8294597, -80.2345118],
      [25.8294581, -80.2344199],
      [25.829281, -80.2344649],
    ],
  },
  maria: {
    origin: [25.756777274679152, -80.26751643754302],
    center: [25.756812, -80.2675758],
    halfExtentMeters: 24.0,
    footprint: [
      [25.7568486, -80.2675807],
      [25.7568524, -80.267472],
      [25.7567702, -80.2674685],
      [25.7567646, -80.2676308],
      [25.756876, -80.2676356],
      [25.7568779, -80.2675819],
      [25.7568486, -80.2675807],
    ],
    outlineWorst: [
      [25.7567532, -80.2676587],
      [25.7567533, -80.2676574],
      [25.7568708, -80.2676338],
      [25.7568705, -80.26763],
      [25.756869, -80.267625],
      [25.7568664, -80.2676353],
      [25.7567637, -80.2676648],
      [25.756762, -80.267645],
      [25.756765, -80.267671],
      [25.7567624, -80.2676266],
      [25.7567621, -80.2676071],
      [25.7567697, -80.2674679],
    ],
  },
};

const TILE_PX = 256;

/** Web-Mercator global pixel of a point — the same formula
 * aerial-photo.ts stitches with (the Esri tile grid itself). */
function globalPx(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const scale = 2 ** zoom * TILE_PX;
  const x = ((lon + 180) / 360) * scale;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;
  return { x, y };
}

/** Where a lat/lon truly falls inside the stitched Esri image, as
 * a fraction of the crop, from aerialTilePlan's own plan. */
function mercatorFraction(
  center: { latitude: number; longitude: number },
  halfExtentMeters: number,
  point: { latitude: number; longitude: number },
): { x: number; y: number } {
  const plan = aerialTilePlan(center.latitude, center.longitude, 19, halfExtentMeters);
  const tileMin = plan.tiles[0]!;
  const cropOrigin = {
    x: tileMin.x * TILE_PX + plan.crop.x,
    y: tileMin.y * TILE_PX + plan.crop.y,
  };
  const px = globalPx(point.longitude, point.latitude, plan.zoom);
  return {
    x: (px.x - cropOrigin.x) / plan.crop.size,
    y: (px.y - cropOrigin.y) / plan.crop.size,
  };
}

describe("workspace aerial source (Stage BR)", () => {
  it("stitches the client fallback from Esri World Imagery at zoom 19", () => {
    expect(AERIAL_SOURCE).toContain("Esri World Imagery");
    const plan = aerialTilePlan(25.9802225, -80.3997941);
    expect(plan.zoom).toBe(19);
    expect(plan.tiles.length).toBeGreaterThan(0);
  });

  it("sizes the scene ground plane to the photo's true window, not the legacy 120 m", () => {
    // 24 m half extent -> a 48 m window -> ~157.5 ft a side. The
    // legacy fixed plane (393.7 ft = 120 m) would render the same
    // photo at barely 40% scale under the house.
    expect(aerialGroundPlaneSizeFt(24)).toBeCloseTo(157.48, 2);
    expect(aerialGroundPlaneSizeFt(42)).toBeCloseTo(275.59, 2);
    expect(aerialGroundPlaneSizeFt(24)).not.toBeCloseTo(393.7, 0);
  });
});

describe("drawing placement on the workspace photo vs the report cover", () => {
  for (const [name, house] of Object.entries(HOUSES)) {
    it(`${name}: workspace overlay and cover overlay are the same transform`, () => {
      const center = { latitude: house.center[0], longitude: house.center[1] };
      const frame = aerialOverlayFrame(
        1000,
        1000,
        { x: 0, y: 0, width: 1000, height: 1000 },
        center.latitude,
        center.longitude,
        house.halfExtentMeters,
      );
      expect(frame).not.toBeNull();
      let maxResidualM = 0;
      for (const [lat, lon] of [...house.footprint, ...house.outlineWorst]) {
        const workspace = photoFractionForLatLon(center, house.halfExtentMeters, {
          latitude: lat,
          longitude: lon,
        });
        const cover = {
          x: (lon - frame!.west) / (frame!.east - frame!.west),
          y: (frame!.north - lat) / (frame!.north - frame!.south),
        };
        const residualM =
          Math.hypot(workspace.x - cover.x, workspace.y - cover.y) * 2 * house.halfExtentMeters;
        maxResidualM = Math.max(maxResidualM, residualM);
      }
      // Measured 0.0000 m on every point of all three houses: the
      // pin/framing the workspace draws is the cover's own
      // placement, so the swap cannot shift the drawing.
      expect(maxResidualM).toBeLessThan(0.001);
    });

    it(`${name}: the linear window stays sub-pixel against the Esri z19 grid`, () => {
      const center = { latitude: house.center[0], longitude: house.center[1] };
      const metersPerPixel = (156543.03392 * Math.cos((center.latitude * Math.PI) / 180)) / 2 ** 19;
      let maxResidualM = 0;
      for (const [lat, lon] of [...house.footprint, ...house.outlineWorst]) {
        const linear = photoFractionForLatLon(center, house.halfExtentMeters, {
          latitude: lat,
          longitude: lon,
        });
        const grid = mercatorFraction(center, house.halfExtentMeters, {
          latitude: lat,
          longitude: lon,
        });
        const residualM =
          Math.hypot(linear.x - grid.x, linear.y - grid.y) * 2 * house.halfExtentMeters;
        maxResidualM = Math.max(maxResidualM, residualM);
      }
      // Measured maxima: Miramar 0.084 m, NW60 0.114 m, Maria
      // 0.068 m — the crop's sub-pixel rounding, under one z19
      // pixel (~0.27 m) and far under the service's 2.5 m
      // registration bound. No correction is applied for it.
      expect(maxResidualM).toBeLessThan(0.15);
      expect(maxResidualM).toBeLessThan(metersPerPixel);
    });
  }
});

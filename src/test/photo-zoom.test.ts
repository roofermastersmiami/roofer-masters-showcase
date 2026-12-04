import { describe, expect, it } from "vitest";
import {
  MAX_PHOTO_SCALE,
  MIN_PHOTO_SCALE,
  clampPhotoOffset,
  clampPhotoScale,
  pinchPhotoOffset,
  pinchPhotoScale,
  pointDistance,
  stepPhotoScale,
} from "@/lib/photo-zoom";

describe("pointDistance", () => {
  it("measures the gap between two pointer points", () => {
    expect(pointDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(pointDistance({ x: 300, y: 300 }, { x: 300, y: 300 })).toBe(0);
  });
});

describe("clampPhotoScale", () => {
  it("keeps the scale inside 1..5 and rescues non-finite values", () => {
    expect(clampPhotoScale(0.5)).toBe(MIN_PHOTO_SCALE);
    expect(clampPhotoScale(9)).toBe(MAX_PHOTO_SCALE);
    expect(clampPhotoScale(2.5)).toBe(2.5);
    expect(clampPhotoScale(Number.NaN)).toBe(MIN_PHOTO_SCALE);
  });
});

describe("stepPhotoScale", () => {
  it("matches the toolbar buttons' original ×1.3 step behaviour", () => {
    expect(stepPhotoScale(1, "in")).toBeCloseTo(1.3);
    expect(stepPhotoScale(1.3, "in")).toBeCloseTo(1.69);
    expect(stepPhotoScale(1.3, "out")).toBeCloseTo(1);
    expect(stepPhotoScale(4.9, "in")).toBe(MAX_PHOTO_SCALE);
    expect(stepPhotoScale(1, "out")).toBe(MIN_PHOTO_SCALE);
  });
});

describe("pinchPhotoScale", () => {
  it("applies the gesture's distance ratio to the starting scale", () => {
    expect(pinchPhotoScale(1.5, 100, 200)).toBeCloseTo(3);
    expect(pinchPhotoScale(3, 200, 100)).toBeCloseTo(1.5);
    expect(pinchPhotoScale(2, 100, 100)).toBeCloseTo(2);
  });

  it("clamps to the same 1..5 range as the buttons", () => {
    expect(pinchPhotoScale(4, 100, 400)).toBe(MAX_PHOTO_SCALE);
    expect(pinchPhotoScale(1.2, 400, 100)).toBe(MIN_PHOTO_SCALE);
  });

  it("keeps the starting scale for degenerate distances", () => {
    expect(pinchPhotoScale(2.5, 0, 120)).toBe(2.5);
    expect(pinchPhotoScale(2.5, 120, 0)).toBe(2.5);
  });
});

describe("clampPhotoOffset", () => {
  it("limits the pan to 240px per unit of scale, as the drag always did", () => {
    expect(clampPhotoOffset({ x: 999, y: -999 }, 1)).toEqual({ x: 240, y: -240 });
    expect(clampPhotoOffset({ x: 999, y: -999 }, 2)).toEqual({ x: 480, y: -480 });
    expect(clampPhotoOffset({ x: 12, y: -30 }, 3)).toEqual({ x: 12, y: -30 });
  });
});

describe("pinchPhotoOffset", () => {
  const origin = { x: 400, y: 300 };

  /** Where a photo point lands on screen under translate+scale. */
  function renderPoint(
    q: { x: number; y: number },
    scale: number,
    offset: { x: number; y: number },
  ) {
    return {
      x: origin.x + scale * (q.x - origin.x) + offset.x,
      y: origin.y + scale * (q.y - origin.y) + offset.y,
    };
  }

  /** The photo point sitting under a screen point at a given scale/offset. */
  function photoPointAt(
    screen: { x: number; y: number },
    scale: number,
    offset: { x: number; y: number },
  ) {
    return {
      x: origin.x + (screen.x - origin.x - offset.x) / scale,
      y: origin.y + (screen.y - origin.y - offset.y) / scale,
    };
  }

  it("is the identity when neither scale nor midpoint moved", () => {
    const startOffset = { x: 30, y: -20 };
    expect(
      pinchPhotoOffset({
        startOffset,
        startScale: 2,
        nextScale: 2,
        startMidpoint: { x: 500, y: 350 },
        midpoint: { x: 500, y: 350 },
        origin,
      }),
    ).toEqual(startOffset);
  });

  it("keeps the photo point under the midpoint glued to it while zooming", () => {
    const startOffset = { x: 10, y: 20 };
    const startMidpoint = { x: 520, y: 310 };
    const nextScale = 4;
    const next = pinchPhotoOffset({
      startOffset,
      startScale: 2,
      nextScale,
      startMidpoint,
      midpoint: startMidpoint,
      origin,
    });
    const glued = photoPointAt(startMidpoint, 2, startOffset);
    const landed = renderPoint(glued, nextScale, next);
    expect(landed.x).toBeCloseTo(startMidpoint.x, 9);
    expect(landed.y).toBeCloseTo(startMidpoint.y, 9);
  });

  it("follows a moving midpoint: the anchored point tracks the fingers", () => {
    const startOffset = { x: -40, y: 15 };
    const startMidpoint = { x: 300, y: 300 };
    const midpoint = { x: 360, y: 330 };
    const nextScale = 3;
    const next = pinchPhotoOffset({
      startOffset,
      startScale: 2,
      nextScale,
      startMidpoint,
      midpoint,
      origin,
    });
    const glued = photoPointAt(startMidpoint, 2, startOffset);
    const landed = renderPoint(glued, nextScale, next);
    expect(landed.x).toBeCloseTo(midpoint.x, 9);
    expect(landed.y).toBeCloseTo(midpoint.y, 9);
  });

  it("centres the photo again when the pinch returns to fit scale", () => {
    expect(
      pinchPhotoOffset({
        startOffset: { x: 120, y: 80 },
        startScale: 3,
        nextScale: 1,
        startMidpoint: { x: 500, y: 300 },
        midpoint: { x: 450, y: 320 },
        origin,
      }),
    ).toEqual({ x: 0, y: 0 });
  });
});

import { describe, expect, it } from "vitest";
import { rulerStepFt, rulerTicks } from "@/lib/sketch-ruler";

// Fredy, 2026-12-08: "put a measurement ruler on it" — the ruler
// must read TRUE ground distance at the current view. These tests
// pin the scale contract at two zoom levels: a known pixel span
// reads its known feet, because feet = px / pxPerFoot by
// construction and the step ladder only chooses how the ticks are
// labelled.

describe("rulerStepFt", () => {
  it("picks the smallest ladder step that stays readable", () => {
    // 10 px/ft: a 5 ft step is 50 px (too tight), 10 ft is 100 px.
    expect(rulerStepFt(10)).toBe(10);
    // 2 px/ft (zoomed far out): 20 ft is 40 px, 50 ft is 100 px.
    expect(rulerStepFt(2)).toBe(50);
    // 100 px/ft (deep zoom): 1 ft is 100 px already.
    expect(rulerStepFt(100)).toBe(1);
  });
  it("falls back to the largest step for a degenerate scale", () => {
    expect(rulerStepFt(0)).toBe(500);
    expect(rulerStepFt(0.001)).toBe(500);
  });
});

describe("rulerTicks", () => {
  it("reads a known span in known feet at a close zoom (10 px/ft)", () => {
    const { stepFt, major } = rulerTicks(10, 960);
    expect(stepFt).toBe(10);
    // 960 px at 10 px/ft is exactly 96 ground feet across.
    expect(major[0]).toEqual({ px: 0, feet: 0 });
    expect(major[1]).toEqual({ px: 100, feet: 10 });
    expect(major[major.length - 1]!.feet).toBe(90);
    expect(major[major.length - 1]!.px).toBe(900);
    // Every tick honours the scale exactly.
    for (const tick of major) expect(tick.px).toBe(tick.feet * 10);
  });

  it("reads the same span in the same feet at a far zoom (2 px/ft)", () => {
    const { stepFt, major } = rulerTicks(2, 960);
    expect(stepFt).toBe(50);
    // 960 px at 2 px/ft is 480 ground feet across; the ladder only
    // changes the labelling, never the scale.
    expect(major[0]).toEqual({ px: 0, feet: 0 });
    expect(major[1]).toEqual({ px: 100, feet: 50 });
    expect(major[major.length - 1]!.feet).toBe(450);
    for (const tick of major) expect(tick.px).toBe(tick.feet * 2);
  });

  it("a fixed ground distance lands at the same feet at both zooms", () => {
    // 30 ground feet: 300 px at 10 px/ft, 60 px at 2 px/ft — the
    // tick FEET agree even though the pixels differ.
    const close = rulerTicks(10, 960);
    const far = rulerTicks(2, 960);
    const closeTick = close.major.find((tick) => tick.px === 300);
    expect(closeTick?.feet).toBe(30);
    expect(far.major.every((tick) => tick.feet % 50 === 0)).toBe(true);
  });

  it("minor ticks divide a major step into fifths when readable", () => {
    const { minor } = rulerTicks(10, 300);
    // Step 10 ft at 10 px/ft: minors every 2 ft = 20 px.
    expect(minor.length).toBeGreaterThan(0);
    expect(minor[0]!.px).toBe(20);
    // Zoomed out, fifths of 50 ft at 2 px/ft are 20 px — still on.
    expect(rulerTicks(2, 300).minor.length).toBeGreaterThan(0);
    // Minors never run past the span's edge.
    expect(rulerTicks(10, 15).minor).toEqual([]);
    expect(rulerTicks(0.5, 300).minor.every((tick) => tick.px <= 300)).toBe(true);
  });

  it("returns no ticks for a degenerate scale or span", () => {
    expect(rulerTicks(0, 960).major).toEqual([]);
    expect(rulerTicks(10, 0).major).toEqual([]);
  });
});

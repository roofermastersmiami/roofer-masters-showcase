import { describe, expect, it } from "vitest";
import { CRM_THEME_IDS, isCrmThemeId } from "@/lib/crm-theme";

describe("CRM theme preference validation", () => {
  it("accepts the original Roofer Masters default", () => {
    expect(isCrmThemeId("default")).toBe(true);
  });

  it("accepts all 15 named CRM palettes", () => {
    expect(CRM_THEME_IDS).toHaveLength(15);
    for (const theme of CRM_THEME_IDS) expect(isCrmThemeId(theme)).toBe(true);
  });

  it("rejects unknown, malformed, and non-string preferences", () => {
    for (const value of ["", "executive-berry-dark", "navy", null, undefined, 42, {}])
      expect(isCrmThemeId(value)).toBe(false);
  });
});

import {
  CRM_DEFAULT_APPEARANCE,
  CRM_SIDEBAR_APPEARANCES,
  CRM_THEME_CLASSNAMES,
  appearanceFromChoice,
  brandingSyncNotice,
  hasAccentOverride,
  isCrmSidebarAppearance,
  resolveAppearance,
} from "@/lib/crm-theme";
import { CRM_ACCENT_COLORS, isCrmAccentId } from "@/lib/crm-accent";

describe("Default theme reset", () => {
  it("restores the original brand with no palette and no accent override", () => {
    const reset = appearanceFromChoice("theme:default", "teal", isCrmAccentId);
    expect(reset).toEqual({ theme: "default", accent: "navy", choice: "theme:default" });
    expect(hasAccentOverride("default", "navy")).toBe(false);
  });

  it("keeps a chosen accent after reload, including Magenta", () => {
    expect(resolveAppearance("default", "magenta", isCrmAccentId)).toEqual({
      theme: "default",
      accent: "magenta",
      choice: "color:magenta",
    });
    expect(hasAccentOverride("default", "magenta")).toBe(true);
  });

  it("never lets an accent recolour a named palette", () => {
    const saved = resolveAppearance("plum-luxe", "teal", isCrmAccentId);
    expect(saved.choice).toBe("theme:plum-luxe");
    expect(hasAccentOverride(saved.theme, saved.accent)).toBe(false);
  });

  it("falls back to the original brand for unknown stored values", () => {
    expect(resolveAppearance("neon", "sparkle", isCrmAccentId)).toEqual(CRM_DEFAULT_APPEARANCE);
    expect(resolveAppearance(null, null, isCrmAccentId)).toEqual(CRM_DEFAULT_APPEARANCE);
    expect(appearanceFromChoice("theme:neon", "navy", isCrmAccentId)).toBeNull();
    expect(appearanceFromChoice("color:sparkle", "navy", isCrmAccentId)).toBeNull();
  });

  it("round-trips all 15 palettes and all 20 accents through the selector", () => {
    for (const id of CRM_THEME_IDS)
      expect(appearanceFromChoice(`theme:${id}`, "navy", isCrmAccentId)?.theme).toBe(id);
    expect(CRM_ACCENT_COLORS).toHaveLength(20);
    for (const { id } of CRM_ACCENT_COLORS)
      expect(appearanceFromChoice(`color:${id}`, "navy", isCrmAccentId)?.accent).toBe(id);
  });

  it("clears every palette class, and keeps exactly six sidebar appearances", () => {
    for (const id of CRM_THEME_IDS) expect(CRM_THEME_CLASSNAMES).toContain(`crm-theme-${id}`);
    expect(CRM_SIDEBAR_APPEARANCES).toHaveLength(6);
    expect(isCrmSidebarAppearance("steel")).toBe(true);
    expect(isCrmSidebarAppearance("neon")).toBe(false);
  });
});

describe("branding account sync notice", () => {
  it("stays quiet while loading and once synced", () => {
    expect(brandingSyncNotice("loading")).toBeNull();
    expect(brandingSyncNotice("synced")).toBeNull();
  });

  it("says the appearance is in this browser only when the account read or write fails", () => {
    expect(brandingSyncNotice("load-failed")).toMatch(/this browser only/);
    expect(brandingSyncNotice("save-failed")).toMatch(/this browser only/);
    expect(brandingSyncNotice("save-failed")).not.toMatch(/saved to your account\b(?! failed)/);
  });
});

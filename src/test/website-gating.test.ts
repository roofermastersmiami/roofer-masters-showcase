import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { PLATFORM_ONLY_NAV_IDS, visibleNavGroups } from "@/components/dashboard/CrmShell";
import { PLATFORM_COMPANY_SLUG } from "@/lib/suggestions";

/**
 * Website surfaces (Stage BM): "Website settings" edits the public
 * Roofer Masters site text and site_content writes are locked to
 * the platform company in the database (migration 0120), so the
 * shell shows that entry — and the "View website" entry, which
 * opens the same public site — only to the platform company.
 */
const navIds = (platformOwner: boolean, roles: readonly string[] = ["admin"]) =>
  visibleNavGroups(roles, platformOwner).flatMap((g) => g.items.map((i) => i.id));

describe("website-surface gating in the CRM shell", () => {
  it("hides Website settings from a non-platform company", () => {
    expect(PLATFORM_ONLY_NAV_IDS.has("content")).toBe(true);
    expect(navIds(false)).not.toContain("content");
  });

  it("shows Website settings to the platform company", () => {
    expect(navIds(true)).toContain("content");
  });

  it("keeps the rest of the owner's navigation intact for both", () => {
    for (const platformOwner of [true, false]) {
      const ids = navIds(platformOwner);
      expect(ids).toContain("pipeline");
      expect(ids).toContain("billing");
      expect(ids).toContain("team");
    }
  });

  it("still applies role access on top of the platform gate", () => {
    // Crew sees only its own sections either way; the platform gate
    // never widens role access.
    expect(navIds(true, ["crew"])).toEqual(["my-jobs"]);
    expect(navIds(false, ["crew"])).toEqual(["my-jobs"]);
  });

  it("gates the sidebar View website entry on the same platform check", () => {
    const shell = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/CrmShell.tsx"),
      "utf8",
    );
    // The platform identity is the codebase's one pattern: the
    // signed-in company's slug against PLATFORM_COMPANY_SLUG.
    expect(shell).toContain("companySlug === PLATFORM_COMPANY_SLUG");
    expect(PLATFORM_COMPANY_SLUG).toBe("roofer-masters");
    // The View website button renders only inside that check.
    expect(shell).toMatch(/\{platformOwner && \([\s\S]{0,600}?title=\{t\("viewWebsite"\)\}/);
  });
});

describe("public announcement default", () => {
  const compliant = "Roof inspections across Miami-Dade & Broward · Hablamos español";

  it("carries no free-offer wording", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/content.functions.ts"), "utf8");
    expect(source).toContain(`announcement: "${compliant}"`);
    expect(compliant.toLowerCase()).not.toContain("free");
  });

  it("appears nowhere in the app source in its old banned form", () => {
    const srcRoot = resolve(process.cwd(), "src");
    // Assembled so this test file itself does not match the walk.
    const banned = ["Free", "roof", "inspections"].join(" ");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = resolve(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(entry) && readFileSync(path, "utf8").includes(banned))
          offenders.push(path);
      }
    };
    walk(srcRoot);
    expect(offenders).toEqual([]);
  });
});

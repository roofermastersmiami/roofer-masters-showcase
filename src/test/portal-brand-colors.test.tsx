import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { companyBrandStyle } from "@/lib/company-branding";
import { loadCompanyBranding } from "@/lib/company-branding.server";
import { CRM_ACCENT_COLORS, CRM_THEME_COLORS } from "@/lib/crm-accent";
import { resolveBrandColor } from "@/lib/crm-theme";

const ROOT = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

afterEach(cleanup);

describe("resolveBrandColor — stored palette/accent to the one brand colour", () => {
  it("resolves every stored palette to that palette's primary colour", () => {
    for (const theme of CRM_THEME_COLORS)
      expect(resolveBrandColor(theme.id, "magenta")).toBe(theme.value);
  });
  it("resolves every accent override on the default palette to the accent colour", () => {
    for (const accent of CRM_ACCENT_COLORS) {
      if (accent.id === "navy") continue;
      expect(resolveBrandColor("default", accent.id)).toBe(accent.value);
    }
  });
  it("lets the palette win over the accent, exactly as the CRM shell layers them", () => {
    expect(resolveBrandColor("crimson-executive", "teal")).toBe("#a52a42");
  });
  it("returns null for the original brand: default palette + navy accent", () => {
    expect(resolveBrandColor("default", "navy")).toBeNull();
  });
  it("returns null for missing or unknown stored values instead of guessing", () => {
    expect(resolveBrandColor(null, null)).toBeNull();
    expect(resolveBrandColor(undefined, undefined)).toBeNull();
    expect(resolveBrandColor("not-a-palette", "not-an-accent")).toBeNull();
    expect(resolveBrandColor(42, {})).toBeNull();
  });
});

/** A fake service-role client over three companies' branding rows. */
function fakeAdmin() {
  const companies: Record<string, { name: string }> = {
    "11111111-1111-4111-8111-111111111111": { name: "Acme Roofing" },
    "22222222-2222-4222-8222-222222222222": { name: "Bayou Roof Co" },
    "33333333-3333-4333-8333-333333333333": { name: "Roofer Masters" },
    "44444444-4444-4444-8444-444444444444": { name: "No Branding LLC" },
  };
  const brandingRows: Record<
    string,
    { logo_path: string | null; theme_palette: string; theme_accent: string }
  > = {
    // Accent override on the default palette.
    "11111111-1111-4111-8111-111111111111": {
      logo_path: null,
      theme_palette: "default",
      theme_accent: "crimson",
    },
    // A full palette.
    "22222222-2222-4222-8222-222222222222": {
      logo_path: null,
      theme_palette: "ocean-slate",
      theme_accent: "magenta",
    },
    // The platform company's stored appearance: the original brand.
    "33333333-3333-4333-8333-333333333333": {
      logo_path: null,
      theme_palette: "default",
      theme_accent: "navy",
    },
  };
  return {
    from(table: string) {
      return {
        select: () => ({
          eq: (column: string, value: string) => ({
            maybeSingle: async () => {
              if (table === "crm_companies") return { data: companies[value] ?? null, error: null };
              if (table === "crm_company_branding")
                return { data: brandingRows[value] ?? null, error: null };
              return { data: null, error: new Error(`unexpected table ${table}`) };
            },
          }),
        }),
      };
    },
    storage: {
      from: () => ({
        createSignedUrl: async () => ({
          data: { signedUrl: "https://example.test/x" },
          error: null,
        }),
      }),
    },
  };
}

describe("loadCompanyBranding — the portal payload's colour source", () => {
  it("carries the issuing company's own accent colour", async () => {
    const branding = await loadCompanyBranding(
      fakeAdmin() as never,
      "11111111-1111-4111-8111-111111111111",
    );
    expect(branding?.primaryColor).toBe("#b91c1c");
  });
  it("carries the issuing company's palette colour, never another company's", async () => {
    const branding = await loadCompanyBranding(
      fakeAdmin() as never,
      "22222222-2222-4222-8222-222222222222",
    );
    expect(branding?.name).toBe("Bayou Roof Co");
    expect(branding?.primaryColor).toBe("#2878a5");
  });
  it("yields null for the platform company's stored original-brand appearance", async () => {
    const branding = await loadCompanyBranding(
      fakeAdmin() as never,
      "33333333-3333-4333-8333-333333333333",
    );
    expect(branding?.name).toBe("Roofer Masters");
    expect(branding?.primaryColor).toBeNull();
  });
  it("yields null when the company has no branding row — no substitute colour", async () => {
    const branding = await loadCompanyBranding(
      fakeAdmin() as never,
      "44444444-4444-4444-8444-444444444444",
    );
    expect(branding?.primaryColor).toBeNull();
  });
});

describe("companyBrandStyle — the portal root override", () => {
  it("sets the brand variables to the company's colour and leaves foregrounds untouched", () => {
    const style = companyBrandStyle({ primaryColor: "#E11D48" }) as Record<string, string>;
    expect(style["--primary"]).toBe("#E11D48");
    expect(style["--primary-glow"]).toBe("#E11D48");
    expect(style["--ring"]).toBe("#E11D48");
    expect(style["--accent-foreground"]).toBe("#E11D48");
    expect(style["--accent"]).toContain("#E11D48");
    // The accessible foreground pairings are NOT overridden.
    expect(style).not.toHaveProperty("--primary-foreground");
    expect(style).not.toHaveProperty("--foreground");
  });
  it("applies no override for a company with no colour set or an unknown company", () => {
    expect(companyBrandStyle({ primaryColor: null })).toBeUndefined();
    expect(companyBrandStyle(null)).toBeUndefined();
    expect(companyBrandStyle(undefined)).toBeUndefined();
  });
  it("renders the portal root in the company's colour, not the platform navy", () => {
    const { container } = render(
      <div style={companyBrandStyle({ primaryColor: "#E11D48" })}>
        <span className="text-primary">Acme Roofing</span>
      </div>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.getPropertyValue("--primary")).toBe("#E11D48");
    expect(root.style.getPropertyValue("--primary")).not.toBe("#1e3a8a");
  });
  it("renders the portal root with no colour override when the company set none", () => {
    const { container } = render(
      <div style={companyBrandStyle({ primaryColor: null })}>
        <span className="text-primary">Roofer Masters</span>
      </div>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.getPropertyValue("--primary")).toBe("");
  });
});

describe("portal surfaces wire the issuing company's colour — source pins", () => {
  const routes = ["src/routes/client-portal.$token.tsx", "src/routes/job-portal.$token.tsx"];
  it.each(routes)("%s scopes its root with the company's brand style", (route) => {
    expect(read(route)).toContain("companyBrandStyle(portal.company)");
  });
  const getters = ["src/lib/client-portal.functions.ts", "src/lib/homeowner-portal.functions.ts"];
  it.each(getters)("%s resolves the issuing company's colour into the payload", (file) => {
    expect(read(file)).toContain("primaryColor: branding?.primaryColor");
  });
  it("the single branding loader reads the stored palette/accent", () => {
    expect(read("src/lib/company-branding.server.ts")).toContain("theme_palette, theme_accent");
  });
});

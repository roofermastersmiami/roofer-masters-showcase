import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CompanyBrand } from "@/components/site/CompanyBrand";
import {
  brandedPageDescription,
  brandedPageTitle,
  type CompanyBranding,
} from "@/lib/company-branding";
import { loadCompanyBranding } from "@/lib/company-branding.server";

const ROOT = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";

afterEach(cleanup);

describe("branded page titles", () => {
  const branding: CompanyBranding = { name: "Acme Roofing", logoUrl: null, primaryColor: null };
  it("suffixes the issuing company's name", () => {
    expect(brandedPageTitle("Your Client Portal", branding)).toBe(
      "Your Client Portal | Acme Roofing",
    );
    expect(brandedPageDescription("View your private roofing proposal", branding)).toBe(
      "View your private roofing proposal from Acme Roofing.",
    );
  });
  it("never falls back to a platform name when the company is unknown", () => {
    expect(brandedPageTitle("Your Client Portal", null)).toBe("Your Client Portal");
    expect(brandedPageTitle("Your Client Portal", undefined)).toBe("Your Client Portal");
    expect(brandedPageDescription("View your private roofing proposal", null)).toBe(
      "View your private roofing proposal.",
    );
  });
});

describe("CompanyBrand", () => {
  it("renders the company's own logo when one is set", () => {
    render(
      <CompanyBrand
        branding={{
          name: "Acme Roofing",
          logoUrl: "https://example.test/acme-logo.png",
          primaryColor: null,
        }}
      />,
    );
    const img = screen.getByAltText("Acme Roofing");
    expect(img.getAttribute("src")).toBe("https://example.test/acme-logo.png");
  });
  it("falls back to the company name as text when no logo is set", () => {
    render(<CompanyBrand branding={{ name: "Acme Roofing", logoUrl: null, primaryColor: null }} />);
    expect(screen.getByText("Acme Roofing")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("renders nothing when the company is unknown — no platform substitute", () => {
    const { container } = render(<CompanyBrand branding={null} />);
    expect(container.firstChild).toBeNull();
  });
});

/** A fake service-role client over two companies' rows. */
function fakeAdmin() {
  const companies: Record<string, { name: string }> = {
    [COMPANY_A]: { name: "Acme Roofing" },
    [COMPANY_B]: { name: "Bayou Roof Co" },
  };
  const brandingRows: Record<
    string,
    { logo_path: string | null; theme_palette: string; theme_accent: string }
  > = {
    [COMPANY_A]: {
      logo_path: `${COMPANY_A}/logo.png`,
      theme_palette: "default",
      theme_accent: "navy",
    },
    [COMPANY_B]: { logo_path: null, theme_palette: "default", theme_accent: "navy" },
  };
  const signedFor: string[] = [];
  const client = {
    from(table: string) {
      return {
        select: () => ({
          eq: (column: string, value: string) => ({
            maybeSingle: async () => {
              if (column !== "id" && column !== "company_id")
                return { data: null, error: new Error(`unexpected filter ${column}`) };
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
      from: (bucket: string) => ({
        createSignedUrl: async (path: string) => {
          signedFor.push(`${bucket}:${path}`);
          return { data: { signedUrl: `https://example.test/signed/${path}` }, error: null };
        },
      }),
    },
  };
  return { client, signedFor };
}

describe("loadCompanyBranding", () => {
  it("returns the token's company branding — name plus its signed logo URL", async () => {
    const { client, signedFor } = fakeAdmin();
    const branding = await loadCompanyBranding(client as never, COMPANY_A);
    expect(branding).toEqual({
      name: "Acme Roofing",
      logoUrl: `https://example.test/signed/${COMPANY_A}/logo.png`,
      primaryColor: null,
    });
    // The logo comes from the private branding bucket, signed server-side.
    expect(signedFor).toEqual([`crm-company-branding:${COMPANY_A}/logo.png`]);
  });
  it("returns only the requested company's branding, never another company's", async () => {
    const { client, signedFor } = fakeAdmin();
    const branding = await loadCompanyBranding(client as never, COMPANY_B);
    expect(branding).toEqual({ name: "Bayou Roof Co", logoUrl: null, primaryColor: null });
    expect(signedFor).toEqual([]);
  });
  it("degrades to null for an unknown company instead of throwing", async () => {
    const { client } = fakeAdmin();
    await expect(
      loadCompanyBranding(client as never, "33333333-3333-4333-8333-333333333333"),
    ).resolves.toBeNull();
  });
});

describe("customer-facing pages wear the issuing company's brand — source pins", () => {
  const routes = [
    "src/routes/client-portal.$token.tsx",
    "src/routes/job-portal.$token.tsx",
    "src/routes/invoice.$token.tsx",
    "src/routes/proposal.$token.tsx",
    "src/routes/sign.$token.tsx",
  ];
  it.each(routes)("%s renders CompanyBrand, never the baked-in site Logo", (route) => {
    const source = read(route);
    expect(source).toContain("CompanyBrand");
    expect(source).not.toContain("components/site/Logo");
    expect(source).not.toMatch(/<Logo[\s>]/);
  });
  const getters = [
    "src/lib/client-portal.functions.ts",
    "src/lib/homeowner-portal.functions.ts",
    "src/lib/invoices.functions.ts",
    "src/lib/proposals.functions.ts",
    "src/lib/pdf-signature.functions.ts",
  ];
  it.each(getters)("%s resolves the issuing company's branding into the payload", (file) => {
    expect(read(file)).toContain("loadCompanyBranding");
  });
});

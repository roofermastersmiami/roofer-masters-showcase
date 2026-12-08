import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  financingSettingsInputSchema,
  parseFinancingSettings,
  FINANCING_LENDER_NAME_MAX,
  FINANCING_TERMS_MAX,
} from "@/lib/financing";

/**
 * WS7 — financing display slot rules. The slot is the company's own
 * words or nothing: configured only when BOTH the lender name and the
 * terms text are present, rendered verbatim, and completely inert in
 * every other state. Nothing here computes a rate or an amount.
 */

describe("financing display slot", () => {
  it("is inert without a row or with either field blank", () => {
    expect(parseFinancingSettings(null)).toBeNull();
    expect(parseFinancingSettings(undefined)).toBeNull();
    expect(parseFinancingSettings({})).toBeNull();
    expect(parseFinancingSettings({ lender_name: null, terms_text: null })).toBeNull();
    expect(
      parseFinancingSettings({ lender_name: "SunCoast Lending", terms_text: null }),
    ).toBeNull();
    expect(parseFinancingSettings({ lender_name: null, terms_text: "12 months" })).toBeNull();
    expect(parseFinancingSettings({ lender_name: "   ", terms_text: "12 months" })).toBeNull();
    expect(
      parseFinancingSettings({ lender_name: "SunCoast Lending", terms_text: "  " }),
    ).toBeNull();
  });

  it("returns the company's own words verbatim (trimmed) when configured", () => {
    expect(
      parseFinancingSettings({
        lender_name: "  SunCoast Lending ",
        terms_text: " from $210/mo for qualified buyers ",
      }),
    ).toEqual({ lenderName: "SunCoast Lending", termsText: "from $210/mo for qualified buyers" });
    // camelCase rows (the form view) parse the same way.
    expect(parseFinancingSettings({ lenderName: "Lender", termsText: "Terms" })).toEqual({
      lenderName: "Lender",
      termsText: "Terms",
    });
  });

  it("caps stored text at the migration's length limits", () => {
    const parsed = parseFinancingSettings({
      lender_name: "L".repeat(FINANCING_LENDER_NAME_MAX + 50),
      terms_text: "T".repeat(FINANCING_TERMS_MAX + 50),
    });
    expect(parsed?.lenderName).toHaveLength(FINANCING_LENDER_NAME_MAX);
    expect(parsed?.termsText).toHaveLength(FINANCING_TERMS_MAX);
  });

  it("validates the settings form input", () => {
    expect(
      financingSettingsInputSchema.parse({ lenderName: " Lender ", termsText: " Terms " }),
    ).toEqual({ lenderName: "Lender", termsText: "Terms" });
    // Blanks are valid input — they are how the slot is turned off.
    expect(financingSettingsInputSchema.parse({ lenderName: "", termsText: "" })).toEqual({
      lenderName: "",
      termsText: "",
    });
    expect(() =>
      financingSettingsInputSchema.parse({
        lenderName: "L".repeat(FINANCING_LENDER_NAME_MAX + 1),
        termsText: "x",
      }),
    ).toThrow();
  });

  it("wires the line into the public proposal page only when configured", () => {
    const page = readFileSync(resolve(process.cwd(), "src/routes/proposal.$token.tsx"), "utf8");
    expect(page).toContain("{data.financing && (");
    expect(page).toContain('docText(lang, "financingAvailable")');
    expect(page).toContain("data.financing.lenderName");
    expect(page).toContain("data.financing.termsText");
    const shared = readFileSync(resolve(process.cwd(), "src/lib/proposals.functions.ts"), "utf8");
    expect(shared).toContain("crm_company_financing_settings");
    expect(shared).toContain("parseFinancingSettings(finResult.data)");
  });

  it("mounts the settings form beside the payment settings", () => {
    const billing = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/Billing.tsx"),
      "utf8",
    );
    expect(billing).toContain("<FinancingSettings />");
    const form = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/FinancingSettings.tsx"),
      "utf8",
    );
    expect(form).toContain("updateMyFinancingSettings");
    // The form never suggests a rate or amount of its own.
    expect(form).not.toMatch(/\$\d/);
    expect(form.toLowerCase()).not.toContain("apr");
  });
});

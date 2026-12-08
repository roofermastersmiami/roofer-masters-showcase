import { z } from "zod";

/**
 * Financing display slot (Options program WS7, migration 0116).
 *
 * A company may name ITS OWN lender and write the terms it offers, in
 * its own words. When — and only when — both are configured, proposal
 * pages show one line: the CRM's lead-in, the lender name, and the
 * company's terms text verbatim. There is deliberately:
 *
 *  - NO lender integration and no third-party call of any kind;
 *  - NO rate, APR, or monthly amount computed, suggested, or invented
 *    here — if a monthly figure appears, it is because the company
 *    typed it into its own terms text;
 *  - NO presence at all when unconfigured: no row, a blank lender, or
 *    blank terms all mean the slot is inert and proposals render
 *    exactly as before.
 */

export const FINANCING_LENDER_NAME_MAX = 120;
export const FINANCING_TERMS_MAX = 500;

/** What the owner types into the settings form (already trimmed). */
export const financingSettingsInputSchema = z.object({
  lenderName: z.string().trim().max(FINANCING_LENDER_NAME_MAX),
  termsText: z.string().trim().max(FINANCING_TERMS_MAX),
});
export type FinancingSettingsInput = z.infer<typeof financingSettingsInputSchema>;

/** A fully configured financing offer, ready to display. */
export interface FinancingSettings {
  lenderName: string;
  termsText: string;
}

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Tolerant read of a stored settings row (or anything else) into a
 * displayable configuration. Returns null — slot inert — unless BOTH
 * the lender name and the terms text are non-blank: a lender with no
 * terms (or terms with no lender) is not an offer a homeowner can act
 * on, so nothing renders.
 */
export function parseFinancingSettings(raw: unknown): FinancingSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as {
    lender_name?: unknown;
    lenderName?: unknown;
    terms_text?: unknown;
    termsText?: unknown;
  };
  const lenderName = clean(row.lender_name ?? row.lenderName, FINANCING_LENDER_NAME_MAX);
  const termsText = clean(row.terms_text ?? row.termsText, FINANCING_TERMS_MAX);
  if (!lenderName || !termsText) return null;
  return { lenderName, termsText };
}

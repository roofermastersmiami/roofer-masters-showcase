import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Tax wording guard (CRM audit #8). Invoice and estimate math adds tax
 * ON TOP of the subtotal (invoiceTotals in crm-schema.ts and
 * estimateTotals in advanced-estimate.ts both compute
 * total = subtotal + tax), but four customer-facing surfaces called it
 * "Included tax" / "Tax included" — wording that tells the homeowner
 * the price already contains the tax. The labels now say plain "Tax".
 * This scan keeps the old wording from creeping back on any surface:
 * if a future surface genuinely prices tax-inclusively, it needs its
 * own wording review instead of reusing these labels.
 */
const FORBIDDEN = [/included tax/i, /tax included/i];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("tax labels match the math (added on top, never 'included')", () => {
  it("no source file outside the tests uses included-tax wording", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(resolve(process.cwd(), "src"))) {
      const text = readFileSync(file, "utf8");
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${file} matches ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the four relabeled surfaces say plain Tax", () => {
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
    expect(read("src/components/dashboard/Invoices.tsx")).toContain('label="Tax (%)"');
    // Since CRM improvement #7 the invoice PDF and the shared invoice
    // page render this label from the document-language string table;
    // the guard follows the indirection and pins the table's English
    // value instead of a literal in each surface.
    expect(read("src/lib/invoice-pdf.ts")).toContain('docText(lang, "includedTax")');
    expect(read("src/routes/invoice.$token.tsx")).toContain('{docText(lang, "includedTax")}');
    expect(read("src/lib/document-language.ts")).toContain('includedTax: "Tax"');
    expect(read("src/components/dashboard/AdvancedEstimator.tsx")).toContain(
      "Tax: ${money(totals.tax)}",
    );
  });
});

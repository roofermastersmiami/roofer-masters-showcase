import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GOCARDLESS_REVENUE_SHARE_DISCLOSURE } from "@/lib/payments/gocardless";

/**
 * The GoCardless revenue-share disclosure (Fredy's decision, Dec 14,
 * 2026): the platform earns 10% of the fees GoCardless charges on
 * payments collected through the partner integration, and companies
 * are told so with ONE exact sentence in exactly two places — the
 * billing terms on the Plan & billing page and the GoCardless
 * connect screen, seen before connecting. It does not go in the
 * user guide, and it must not drift or spread: both surfaces render
 * the single shared constant, so these pins fail if the sentence is
 * reworded, hardcoded somewhere else, or dropped from a surface.
 */
const DECIDED_SENTENCE =
  "Roofer Masters CRM may receive a share of GoCardless's fees on payments processed through this integration. This does not change what you pay.";

const billingSource = readFileSync(
  resolve(process.cwd(), "src/components/dashboard/Billing.tsx"),
  "utf8",
);
const paymentSettingsSource = readFileSync(
  resolve(process.cwd(), "src/components/dashboard/PaymentSettings.tsx"),
  "utf8",
);

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("GoCardless revenue-share disclosure", () => {
  it("the shared constant is the decided sentence, word for word", () => {
    expect(GOCARDLESS_REVENUE_SHARE_DISCLOSURE).toBe(DECIDED_SENTENCE);
  });

  it("the billing terms on the Plan & billing page carry the disclosure", () => {
    expect(billingSource).toContain("GOCARDLESS_REVENUE_SHARE_DISCLOSURE");
    // It stands in the "Your plan" card, after the paragraph that
    // states the plan's terms — the billing terms a company reads.
    const termsAt = billingSource.indexOf("Allowances and overage pricing are your plan's");
    const disclosureAt = billingSource.indexOf("{GOCARDLESS_REVENUE_SHARE_DISCLOSURE}");
    expect(termsAt).toBeGreaterThan(-1);
    expect(disclosureAt).toBeGreaterThan(termsAt);
  });

  it("the GoCardless connect screen shows it before the connect action", () => {
    expect(paymentSettingsSource).toContain("GOCARDLESS_REVENUE_SHARE_DISCLOSURE");
    // Rendered under the connect section's heading, ahead of where
    // the connect buttons render in the section body — seen before
    // connecting. (The button JSX itself is a const defined above
    // the section's return, so the pin compares against its first
    // render site, not its definition.)
    const headingAt = paymentSettingsSource.indexOf("Your own GoCardless account");
    const disclosureAt = paymentSettingsSource.indexOf("{GOCARDLESS_REVENUE_SHARE_DISCLOSURE}");
    const connectButtonsRenderAt = paymentSettingsSource.indexOf("{connectButtons}");
    expect(headingAt).toBeGreaterThan(-1);
    expect(disclosureAt).toBeGreaterThan(headingAt);
    expect(disclosureAt).toBeLessThan(connectButtonsRenderAt);
  });

  it("the sentence lives nowhere else: one definition, two surfaces", () => {
    const files = listSourceFiles(resolve(process.cwd(), "src")).filter(
      (path) => !path.endsWith("gocardless-disclosure.test.ts"),
    );
    const withSentence = files.filter((path) =>
      readFileSync(path, "utf8").includes(DECIDED_SENTENCE),
    );
    expect(withSentence.map((path) => path.split("/src/")[1])).toEqual([
      "lib/payments/gocardless.ts",
    ]);
    const withConstant = files
      .filter((path) => readFileSync(path, "utf8").includes("GOCARDLESS_REVENUE_SHARE_DISCLOSURE"))
      .map((path) => path.split("/src/")[1])
      .sort();
    expect(withConstant).toEqual([
      "components/dashboard/Billing.tsx",
      "components/dashboard/PaymentSettings.tsx",
      "lib/payments/gocardless.ts",
    ]);
  });
});

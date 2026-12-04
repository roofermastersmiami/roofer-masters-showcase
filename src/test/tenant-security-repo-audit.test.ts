import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hasPrivilegedPattern, isReviewed } from "../../scripts/tenant-security-audit-patterns.mjs";

const ROOT = resolve(__dirname, "../..");

/**
 * Privileged server files that existed before this audit and still need a
 * written tenant-isolation review. Review one, add its `tenant-audit: reviewed`
 * note, and remove it here. Never add a file to this list to make CI pass.
 */
const REVIEW_NEEDED = [
  "src/lib/building-footprint.functions.ts",
  "src/lib/customers.functions.ts",
  "src/lib/invoice-payments.server.ts",
  "src/lib/public-aerial.functions.ts",
  "src/lib/roof-address.functions.ts",
  "src/lib/roof-report.functions.ts",
  "src/lib/team.functions.ts",
  "src/routes/api/public/payments/webhook.ts",
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const isServerCode = (path: string) =>
  /\.(?:functions|server)\.[cm]?tsx?$/.test(path) || path.includes("/routes/api/");

const unreviewed = [...walk(join(ROOT, "src/lib")), ...walk(join(ROOT, "src/routes"))]
  .filter(isServerCode)
  .filter((path) => {
    const source = readFileSync(path, "utf8");
    return hasPrivilegedPattern(source) && !isReviewed(source);
  })
  .map((path) => relative(ROOT, path).replaceAll("\\", "/"))
  .sort();

describe("tenant security repository audit", () => {
  it("has no new privileged server code without a tenant-audit review note", () => {
    expect(unreviewed.filter((path) => !REVIEW_NEEDED.includes(path))).toEqual([]);
  });

  it("keeps the review-needed list honest: reviewed or removed files leave it", () => {
    expect(REVIEW_NEEDED.filter((path) => !unreviewed.includes(path))).toEqual([]);
  });
});

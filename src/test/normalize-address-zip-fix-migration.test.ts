import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0092_normalize_address_zip_fix.sql"),
  "utf8",
);
const previousMigration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0091_server_side_finisher.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);

describe("normalize-address ZIP fix migration 0092", () => {
  it("registers migration 0092 after 0091", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 92);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 91);
    expect(entry).toMatchObject({ idx: 92, tag: "0092_normalize_address_zip_fix" });
    expect(previous).toMatchObject({ idx: 91, tag: "0091_server_side_finisher" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(117);
  });

  it("anchors the ZIP strip to the end of the string so the house number survives", () => {
    // 0091's unanchored word-boundary pattern matched any
    // five-digit word — including "18100" — and deleted the
    // house number from the canonical key (live proof Dec 5).
    expect(previousMigration).toContain(String.raw`\m[0-9]{5}(-[0-9]{4})?\M`);
    // The live strip is the anchored form, not the old pattern.
    expect(migration).toContain("regexp_replace(v, '\\m[0-9]{5}(-[0-9]{4})?\\s*$', '', 'g')");
    // The rest of the function is unchanged from 0091.
    expect(migration).toContain(
      "CREATE OR REPLACE FUNCTION public.normalize_property_address(p_address text)",
    );
    expect(migration).toContain("18100 sw 139th ct miami");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0069_revoke_trigger_function_execute.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);

describe("trigger-only function privilege hardening", () => {
  it("registers migration 0069 after permit notifications", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 69);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 68);
    expect(entry).toMatchObject({ idx: 69, tag: "0069_revoke_trigger_function_execute" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("revokes API-role execute from every public trigger-returning function", () => {
    expect(migration).toContain("p.prorettype = 'trigger'::regtype");
    expect(migration).toMatch(
      /REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toContain("has_function_privilege('anon'");
    expect(migration).toContain("has_function_privilege('authenticated'");
    expect(migration).toContain("has_function_privilege('service_role'");
    expect(migration).toContain("Trigger-only function EXECUTE remains granted");
  });
});

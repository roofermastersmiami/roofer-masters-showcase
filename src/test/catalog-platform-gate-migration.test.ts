import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0127_catalog_write_platform_gate.sql"),
  "utf8",
);
// The migration's header comment narrates the history (including the
// policy names and role checks being replaced). Negative assertions
// run against the executable statements only, comments stripped.
const statements = migration
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

const PLATFORM_GATE =
  /EXISTS \(\s+SELECT 1 FROM public\.crm_companies c\s+WHERE c\.slug = 'roofer-masters'\s+AND public\.is_crm_company_admin\(c\.id\)\s+\)/;

describe("shared catalog write platform gate migration 0127", () => {
  it("registers migration 0127 after 0126 and bumps the replay counts to 127", () => {
    const entry = journal.entries.find((item) => item.idx === 126);
    const previous = journal.entries.find((item) => item.idx === 125);
    expect(entry).toMatchObject({ idx: 126, tag: "0127_catalog_write_platform_gate" });
    expect(previous).toMatchObject({ idx: 125, tag: "0126_tenant_isolation_sweep" });
    expect(entry!.when).toBeGreaterThan(previous!.when);
    expect(journal.entries).toHaveLength(127);
    expect(replayWorkflow).toContain("journal.entries.length !== 127");
    expect(replayWorkflow).toContain("Expected 127 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 127");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 127",
    );
    expect(replayWorkflow).toContain("Verify shared catalog platform write gate (0127)");
  });

  it("documents the design verdict: platform reference data, not a per-company price book", () => {
    expect(migration).toContain("platform reference data with no company_id");
    expect(migration).toContain("tenant-audit: reviewed");
    expect(migration).not.toMatch(/cron\.schedule/);
  });

  it("drops the legacy global-role write policies on all three tables", () => {
    for (const legacy of [
      '"Owner cost catalog" ON public.roof_cost_catalog',
      '"Accounting cost catalog" ON public.roof_cost_catalog',
      '"Owner catalog price history" ON public.roof_cost_catalog_price_history',
      '"Owner roof rates" ON public.instant_roof_rates',
    ]) {
      expect(statements).toContain(`DROP POLICY IF EXISTS ${legacy}`);
    }
    // The anon public read of enabled rates is the public estimator's
    // feed and is never dropped or recreated.
    expect(statements).not.toMatch(/"Public active roof rates"/);
    // No data statements outside the record_catalog_price body (the
    // one place INSERT/UPDATE belong) and no table grant changes:
    // policies and the function definition only.
    const fnStart = statements.indexOf("CREATE OR REPLACE FUNCTION public.record_catalog_price");
    const outsideFn =
      statements.slice(0, fnStart) + statements.slice(statements.indexOf("$$;", fnStart));
    expect(outsideFn).not.toMatch(/^\s*(INSERT INTO|UPDATE public\.|DELETE FROM)\s/m);
    expect(statements).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE)\s+ON/);
  });

  it("gates catalog writes to the platform company and preserves reads exactly", () => {
    expect(statements).toMatch(
      new RegExp(
        `CREATE POLICY "Platform admins add cost catalog items"\\s+ON public\\.roof_cost_catalog\\s+FOR INSERT TO authenticated\\s+WITH CHECK \\(${PLATFORM_GATE.source}\\)`,
      ),
    );
    expect(statements).toMatch(
      new RegExp(
        `CREATE POLICY "Platform admins edit cost catalog items"\\s+ON public\\.roof_cost_catalog\\s+FOR UPDATE TO authenticated\\s+USING \\(${PLATFORM_GATE.source}\\)\\s+WITH CHECK \\(${PLATFORM_GATE.source}\\)`,
      ),
    );
    expect(statements).toMatch(
      new RegExp(
        `CREATE POLICY "Platform admins delete cost catalog items"\\s+ON public\\.roof_cost_catalog\\s+FOR DELETE TO authenticated\\s+USING \\(${PLATFORM_GATE.source}\\)`,
      ),
    );
    // Reads: the union of the two legacy policies (global admin role
    // OR the accounting role) — every tenant who could read before
    // still can.
    expect(statements).toMatch(
      /CREATE POLICY "Admins and accounting read the cost catalog"\s+ON public\.roof_cost_catalog\s+FOR SELECT TO authenticated\s+USING \(\s+public\.has_role\(auth\.uid\(\), 'admin'\)\s+OR public\.has_any_role\(auth\.uid\(\), ARRAY\['accounting'\]::public\.app_role\[\]\)\s+\)/,
    );
  });

  it("gates price history writes the same way and preserves its reads", () => {
    expect(statements).toMatch(
      new RegExp(
        `CREATE POLICY "Platform admins add catalog price history"\\s+ON public\\.roof_cost_catalog_price_history\\s+FOR INSERT TO authenticated\\s+WITH CHECK \\(${PLATFORM_GATE.source}\\)`,
      ),
    );
    expect(statements).toMatch(
      /CREATE POLICY "Admins and accounting read catalog price history"\s+ON public\.roof_cost_catalog_price_history\s+FOR SELECT TO authenticated/,
    );
    expect(statements).toMatch(
      new RegExp(
        `CREATE POLICY "Platform admins delete catalog price history"\\s+ON public\\.roof_cost_catalog_price_history\\s+FOR DELETE TO authenticated\\s+USING \\(${PLATFORM_GATE.source}\\)`,
      ),
    );
  });

  it("gates instant roof rate writes and keeps the admin read (disabled rows included)", () => {
    expect(statements).toMatch(
      /CREATE POLICY "Admins read instant roof rates"\s+ON public\.instant_roof_rates\s+FOR SELECT TO authenticated\s+USING \(public\.has_role\(auth\.uid\(\), 'admin'\)\)/,
    );
    expect(statements).toMatch(
      new RegExp(
        `CREATE POLICY "Platform admins edit instant roof rates"\\s+ON public\\.instant_roof_rates\\s+FOR UPDATE TO authenticated\\s+USING \\(${PLATFORM_GATE.source}\\)\\s+WITH CHECK \\(${PLATFORM_GATE.source}\\)`,
      ),
    );
    // Re-application is safe: every new policy is dropped before it
    // is created, so the production runner can replay 0127 over a
    // database that already has it.
    for (const created of [
      '"Platform admins add cost catalog items" ON public.roof_cost_catalog',
      '"Admins read instant roof rates" ON public.instant_roof_rates',
      '"Admins and accounting read catalog price history" ON public.roof_cost_catalog_price_history',
    ]) {
      expect(statements).toContain(`DROP POLICY IF EXISTS ${created}`);
    }
  });

  it("redefines record_catalog_price with the platform gate instead of the global role", () => {
    const fnStart = statements.indexOf("CREATE OR REPLACE FUNCTION public.record_catalog_price");
    expect(fnStart).toBeGreaterThan(-1);
    const fn = statements.slice(fnStart, statements.indexOf("$$;", fnStart));
    expect(fn).toMatch(PLATFORM_GATE);
    expect(fn).toContain("RAISE EXCEPTION 'Platform owner access required'");
    // The old gate — the global admin role every tenant creator
    // holds — must not survive anywhere in the new definition.
    expect(fn).not.toMatch(/has_role\(auth\.uid\(\), 'admin'\)/);
    expect(fn).toContain("SECURITY DEFINER");
    expect(statements).toContain(
      "GRANT EXECUTE ON FUNCTION public.record_catalog_price(uuid, integer, text, boolean) TO authenticated, service_role",
    );
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0084_roof_assemblies.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);

describe("roof assemblies migration 0084", () => {
  it("is registered in the journal in order, after the net-coverage factors migration", () => {
    const index = journal.entries.findIndex(
      (entry: { tag: string }) => entry.tag === "0084_roof_assemblies",
    );
    expect(index).toBeGreaterThan(0);
    const entry = journal.entries[index];
    expect(entry.idx).toBe(index);
    expect(journal.entries[index - 1].tag).toBe("0083_catalog_round4");
    expect(entry.when).toBeGreaterThan(journal.entries[index - 1].when);
  });

  it("creates the company-scoped assemblies table with the template item vocabulary", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.roof_assemblies/);
    expect(migration).toMatch(/UNIQUE \(company_id, name\)/);
    expect(migration).toMatch(/'Metal Roof', 'Tile Roof', 'Shingle Roof', 'TPO', 'Flat Roof'/);
    expect(migration).toMatch(/items jsonb NOT NULL DEFAULT '\[\]'::jsonb/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("isolates rows by company and admin role", () => {
    expect(migration).toMatch(/FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/public\.is_crm_company_admin\(company_id\)/);
  });

  it("links permit applications to assemblies with SET NULL on delete", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.roof_permit_applications\s+ADD COLUMN IF NOT EXISTS assembly_id uuid REFERENCES public\.roof_assemblies\(id\) ON DELETE SET NULL/,
    );
  });

  it("seeds the eight assemblies for every existing company without touching the catalog", () => {
    for (const name of [
      "Metal — Polyglass XFR",
      "Metal — VersaShield + 30 lb felt",
      "Tile — Polystick",
      "Tile — Base sheet + cap sheet",
      "Shingle — Peel-and-stick (Polystick)",
      "Shingle — Synthetic",
      "TPO — Mechanically attached",
      "Flat — Torch",
    ]) {
      expect(migration).toContain(name);
    }
    expect(migration).toMatch(/FROM public\.crm_companies co/);
    expect(migration).toMatch(/ON CONFLICT \(company_id, name\) DO NOTHING/);
    expect(migration).not.toMatch(/INSERT INTO public\.roof_cost_catalog/);
    expect(migration).not.toMatch(/UPDATE public\.roof_cost_catalog/);
  });
});

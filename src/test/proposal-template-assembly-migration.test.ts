import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0088_proposal_template_assembly_link.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);

describe("proposal template assembly link migration 0088", () => {
  it("is registered in the journal in order, after the permit documents package", () => {
    const index = journal.entries.findIndex(
      (entry: { tag: string }) => entry.tag === "0088_proposal_template_assembly_link",
    );
    expect(index).toBeGreaterThan(0);
    const entry = journal.entries[index];
    expect(entry.idx).toBe(index);
    expect(journal.entries[index - 1].tag).toBe("0087_refresh_claim_and_drawing_revision_unique");
    expect(entry.when).toBeGreaterThan(journal.entries[index - 1].when);
  });

  it("adds the nullable assembly link with SET NULL on assembly delete", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.proposal_templates\s+ADD COLUMN IF NOT EXISTS assembly_id uuid\s+REFERENCES public\.roof_assemblies\(id\) ON DELETE SET NULL/,
    );
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS proposal_templates_assembly_idx/);
  });

  it("enforces the same-company rule with a guard trigger", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.proposal_template_assembly_company_guard\(\)/,
    );
    expect(migration).toMatch(/a\.company_id = NEW\.company_id/);
    expect(migration).toMatch(
      /CREATE TRIGGER proposal_templates_assembly_company_guard\s+BEFORE INSERT OR UPDATE OF assembly_id, company_id/,
    );
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("keeps the trigger function out of the API surface", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.proposal_template_assembly_company_guard\(\)\s+FROM PUBLIC, anon, authenticated, service_role/,
    );
  });

  it("rewrites no existing template content and seeds nothing", () => {
    expect(migration).not.toMatch(/UPDATE public\.proposal_templates\s+SET\s+sections/);
    expect(migration).not.toMatch(/INSERT INTO public\.proposal_templates/);
    expect(migration).not.toMatch(/UPDATE public\.proposal_templates\s+SET\s+assembly_id/);
  });
});

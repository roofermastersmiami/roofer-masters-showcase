import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0116_product_suggestions.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("product suggestions migration 0116", () => {
  it("registers migration 0116 after 0115 and bumps the replay counts to 116", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0116_product_suggestions",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0115_trial_limits",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(116);
    expect(replayWorkflow).toContain("journal.entries.length !== 116");
    expect(replayWorkflow).toContain("Expected 116 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 116");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 116",
    );
    expect(replayWorkflow).toContain("Verify product suggestions board (0116)");
  });

  it("creates the suggestions table with the board shape", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_suggestions/);
    expect(migration).toMatch(/company_id uuid NOT NULL\s+REFERENCES public\.crm_companies/);
    expect(migration).toMatch(/author_user_id uuid NOT NULL\s+REFERENCES auth\.users/);
    expect(migration).toMatch(/kind IN \('feature', 'question', 'other'\)/);
    expect(migration).toMatch(/status IN \('new', 'planned', 'built', 'not_planned'\)/);
    expect(migration).toMatch(/status text NOT NULL DEFAULT 'new'/);
  });

  it("creates the votes table with the one-vote-per-user cap", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_suggestion_votes/);
    expect(migration).toMatch(
      /suggestion_id uuid NOT NULL\s+REFERENCES public\.crm_suggestions\(id\) ON DELETE CASCADE/,
    );
    expect(migration).toMatch(/UNIQUE \(suggestion_id, user_id\)/);
  });

  it("shares the board with every company member and keeps votes own-row only", () => {
    expect(migration).toMatch(/ALTER TABLE public\.crm_suggestions ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_suggestions FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_suggestion_votes ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_suggestion_votes FORCE ROW LEVEL SECURITY/);
    // The board read is deliberately cross-company: any membership row
    // for the caller opens it. There is no per-company scoping here —
    // that IS the feature (see the migration header).
    expect(migration).toMatch(/"CRM members read product suggestions"/);
    expect(migration).toMatch(
      /SELECT 1 FROM public\.crm_company_memberships m\s+WHERE m\.user_id = auth\.uid\(\)/,
    );
    expect(migration).not.toMatch(
      /ON public\.crm_suggestions FOR SELECT TO authenticated\s+USING \(public\.is_crm_company_member/,
    );
    // Votes: a user can read only their own vote rows, so who voted
    // never leaks through RLS; counts are server-side aggregates.
    expect(migration).toMatch(/"Users read their own suggestion votes"/);
    expect(migration).toMatch(
      /ON public\.crm_suggestion_votes FOR SELECT TO authenticated\s+USING \(user_id = auth\.uid\(\)\)/,
    );
  });

  it("grants no writes to authenticated on either table — service_role only", () => {
    for (const table of ["crm_suggestions", "crm_suggestion_votes"]) {
      expect(migration).toMatch(new RegExp(`GRANT SELECT ON public\\.${table} TO authenticated`));
      expect(migration).toMatch(new RegExp(`GRANT ALL ON public\\.${table} TO service_role`));
      expect(migration).not.toMatch(
        new RegExp(`GRANT (INSERT|UPDATE|DELETE|ALL) ON public\\.${table} TO authenticated`),
      );
      expect(migration).toMatch(new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon`));
    }
  });
});

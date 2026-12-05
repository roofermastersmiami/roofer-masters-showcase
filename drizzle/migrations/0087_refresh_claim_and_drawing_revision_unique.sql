-- Refresh-engine concurrency guard (2026-12-04).
--
-- The report auto-refresh engine (migration 0072) processes one
-- report at a time WITHIN a signed-in session, but nothing stopped
-- two sessions (the owner on phone + desktop, say) from sweeping
-- the same report at the same time. On 2026-12-04 two sessions
-- refreshed order 0bf94edc (2875 NW 4TH ST) concurrently and each
-- saved a revision-3 child of drawing a6ee50cd — cb088256 (the
-- revision the order points to) and an identical orphan 1c86709b,
-- created 20 ms apart. A second pair from the same evening
-- (revision 2 of 8d6193b3: the referenced 58b2bfcb and the orphan
-- e8d55284) shows the race was not a one-off. Identical content
-- made both harmless, but two concurrent sweeps could eventually
-- race an accept/keep divergence, so the guard is two-layered:
--
--   1. refresh_claimed_at — an atomic claim on the order row. A
--      refresh claims the report with a conditional update that
--      only lands when no fresh claim exists (see
--      claimReportRefresh in src/lib/roof-orders.functions.ts);
--      the loser stands down. A claim left behind by a crashed
--      session expires on the sweep's existing 6 h retry interval,
--      so a report can never be locked forever.
--
--   2. A UNIQUE index on roof_drawings (parent_id, revision):
--      one parent can only ever gain one child per revision
--      number, so even if two saves race past every softer guard,
--      the database itself rejects the second revision and the
--      save path stands down.
--
-- The two historical orphan revisions are immutable history and
-- are deliberately NOT deleted; the index excludes exactly those
-- two rows by id so it can be created over them. Every other
-- existing row — and every future row — is covered.
ALTER TABLE public.roof_report_orders
  ADD COLUMN IF NOT EXISTS refresh_claimed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS roof_drawings_parent_revision_unique
  ON public.roof_drawings (parent_id, revision)
  WHERE parent_id IS NOT NULL
    AND id NOT IN (
      '1c86709b-bf19-453b-b043-b2a9be76e7f4',
      'e8d55284-ffe4-4a64-9ea9-e4d17b2a3ce2'
    );

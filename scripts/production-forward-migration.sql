-- RETIRED — DO NOT EXECUTE.
--
-- This historical forward-migration script describes the pre-cutover
-- production state and is no longer valid. Production already contains the
-- Permitting schema, company-scoped RLS/Storage policies, and the separate
-- production migration checkpoints for 0068 and 0069.
--
-- Replaying this script could collide with existing objects or overwrite
-- security policy state. Use the reviewed incremental runner for future
-- migrations only after a fresh read-only preflight, verified backup/PITR,
-- and explicit release approval:
--   bun run check:migrations
--   bun run db:migrate:production
--
-- The ordinary drizzle.__drizzle_migrations ledger intentionally remains
-- historical and must not be stamped or rewritten to mimic production.
DO $retired$
BEGIN
  RAISE EXCEPTION
    'RETIRED SCRIPT: production Permitting cutover is already present. Do not replay this file; see docs/production-forward-migration-runbook.md';
END
$retired$;

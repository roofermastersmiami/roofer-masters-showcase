# Production Drizzle baseline and future migration procedure

## Why production needs a separate checkpoint

The live CRM database is already company-scoped and contains the Permitting tables, RPCs, triggers, RLS, and private permit-document Storage policies. Its existing `drizzle.__drizzle_migrations` ledger has 30 rows, while the repository's clean-replay journal has 69 entries.

The live company foundation is intentionally different from historical migrations 0038/0039: production uses company-keyed branding and a text membership role with a CHECK constraint. Replaying the default journal against production is unsafe.

## One-time baseline

After reviewing `docs/production-permitting-live-audit-2026-11-30.md`, use the production database URL already configured for migrations. Do not paste it into chat or commit it.

Run:

```sh
CONFIRM_PRODUCTION_BASELINE=YES npm run db:baseline:production
```

The script:

- Requires explicit confirmation and `LOVABLE_DB_MIGRATION_URL`.
- Rechecks the reviewed 30-row original ledger, the company-keyed/text-role foundation, non-null company ownership, RLS/policies, RPC grants, triggers, Storage bucket/policies, and company relationship integrity.
- Creates only a separate `drizzle.__drizzle_migrations_production` metadata table and a single baseline checkpoint for journal entry 0068.
- Does not change application tables, data, RLS, Storage, or the original `drizzle.__drizzle_migrations` table.
- Runs all checks and the metadata write in one transaction. A failed check rolls the transaction back.

If the live schema has changed since the audit, the script stops. Re-audit rather than weakening its assertions.

## Future production migrations

Use only:

```sh
npm run db:migrate:production
```

This wrapper verifies the separate 0068 checkpoint before invoking Drizzle Kit with `drizzle.production.config.ts`. The production config reads the same migration journal but uses `__drizzle_migrations_production`, so it applies only migrations created after the reviewed production baseline.

The normal `drizzle.config.ts` and the clean PostgreSQL replay remain unchanged. Use them for clean development/CI replay, never as the production migration runner.

## Non-negotiable safeguards

- Never run plain `drizzle-kit migrate` or the default config against production.
- Never insert synthetic rows into the original 30-row Drizzle ledger.
- Future migrations must preserve production's company-keyed branding and text membership role model; do not assume `crm_company_role` exists.
- Test each future migration on both a clean 69-migration replay and a production-shaped clone before applying it to production.

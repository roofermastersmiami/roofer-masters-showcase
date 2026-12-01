# Production Permitting Migration & Verification Runbook

**Current status: PRODUCTION PERMITTING SCHEMA AND SECURITY CUTOVER ARE ALREADY PRESENT. Do not execute the retired historical forward-migration SQL.**

Last verified against the connected production project on 2026-12-01. The checks were read-only catalog and data queries; no production DDL, DML, migration-ledger edits, Storage mutations, or deployments were performed.

## Current production state

- The ordinary `drizzle.__drizzle_migrations` ledger contains 30 historical rows and ends at migration 0029. This is expected legacy history, not the production migration checkpoint.
- The separate `drizzle.__drizzle_migrations_production` checkpoint contains exactly the reviewed 0068 and 0069 entries:
  - 0068 `permit_notifications`: `795532fd4122b64650aa63888067bc0e4f44ee9a3671d097fc9717b2a7317bb3`
  - 0069 `revoke_trigger_function_execute`: `782cdf37b4bfa6d039aace28ddf7f14975358ea739f339f6520ad2c533a2319e`
- The six Permitting/notification tables exist: `crm_company_permit_settings`, `roof_permit_applications`, `roof_permit_inspections`, `roof_permit_noc_tracking`, `roof_product_approvals`, and `crm_notifications`. All six have RLS and FORCE RLS enabled.
- The private `permit-documents` bucket exists with a 25 MiB limit and PDF/JPEG/PNG allowlist. Four company-scoped Storage policies exist: member read, admin upload, admin update, and admin delete.
- Twelve public trigger-returning functions have EXECUTE restricted to the PostgreSQL owner; API roles cannot directly execute them.
- The existing live permit tables currently have no permit application, inspection, NOC, or product-approval records. This is why live CRUD/upload smoke tests have not yet been run against production records.

## Critical migration-history distinction

Do not compare the 30-row ordinary ledger to the 69-entry repository journal as if they must match. Production received several changes out-of-band and has a company/branding foundation that intentionally differs from historical migrations 0038/0039. The separate `__drizzle_migrations_production` table is the approved checkpoint for future incremental production migrations.

**Never:**

- Run `drizzle-kit migrate` using `drizzle.config.ts` against production.
- Replay migrations 0030–0069 or execute `scripts/production-forward-migration.sql`.
- Insert synthetic rows into the ordinary Drizzle ledger to make its count match the repository.
- Re-run the retired one-shot cutover script after the production schema is already present.

The historical script now fails closed with an explanatory error.

## Future incremental production migrations

Only when a new reviewed migration is actually pending:

1. Confirm a fresh read-only production preflight against the intended project and archive its output.
2. Confirm a verified backup/PITR restore point and an approved maintenance window.
3. Confirm the production migration connection secret is configured in GitHub Actions as `LOVABLE_DB_MIGRATION_URL`. Do not expose or paste the connection string into chat.
4. Review the new migration and its tenant/RLS/Storage effects; validate it on a production-shaped clone first.
5. Obtain explicit release approval before manually dispatching the guarded GitHub workflow with `APPLY_PRODUCTION_MIGRATIONS`.
6. The workflow must use `drizzle.production.config.ts`, validate the journal, verify the exact 0068 baseline, run pending migrations, and verify the exact 0069 trigger-function ACL checkpoint after migration.
7. Re-run the read-only preflight and the authenticated application smoke tests. Do not treat elevated database catalog queries as proof of authenticated RLS behavior.

If no migration is pending, do not dispatch the workflow.

## Remaining production certification

1. Run two-company adversarial tenant-isolation tests on a production-shaped clone; the live database has only one company and must not be populated with a fake second tenant for this purpose.
2. Exercise permit application creation, document upload/read/update/delete, product approval, NOC tracking, and inspection workflows in a sanitized clone.
3. Run authenticated live CRM smoke tests for the real Owner and Office roles. Office access is read-only; permit mutations remain Owner/Admin-only.
4. Verify permit approval generates three CRM inspection planning tasks. These are internal target dates, not municipal booking confirmations.
5. If a real permit is later created through normal business operations, verify its complete lifecycle in production without creating artificial customer/permit data.

## Release safety decision

The production Permitting schema, table RLS, private document bucket/policies, and 0068/0069 production checkpoints are present. Production migration execution is **not currently needed**. Remaining work is authenticated end-to-end workflow certification and production-shaped adversarial testing, not replaying the historical migration chain.

No production schema, data, permissions, migration ledgers, Storage objects, or deployments were changed by this verification.

# Isolated staging environment
Production migration code is separate. Never run scripts/migrate-production.mjs for staging or put production credentials in the staging GitHub Environment.
## Required GitHub setup
Create the GitHub Environment roofer-masters-staging manually and configure required reviewers before using the workflow. Store only staging credentials there.
Required environment values: SUPABASE_STAGING_PROJECT_REF and SUPABASE_PRODUCTION_PROJECT_REF (deny-list only), plus STAGING_ENVIRONMENT_PROTECTION_CONFIRMED=true. The project refs may be GitHub Environment variables or secrets; database/API credentials must be Environment secrets.
Required environment secrets: SUPABASE_STAGING_DATABASE_URL, SUPABASE_STAGING_ANON_KEY, SUPABASE_STAGING_SERVICE_ROLE_KEY.
The runner checks project ref, DB hostname or project-qualified pooler username, both JWT issuers, and a persistent staging marker before migrations. It uses a staging-only migration ledger. The bootstrap runner first replays journal entries 0000–0041, creates a deterministic staging-only Auth user and one company/owner membership (using the staging service-role key), then resumes the original complete journal from 0042. It refuses to claim an existing unrelated company or replay against ambiguous multi-company staging data. Production migration files and their ownership preflight are not weakened. For pooler connections, use the Supabase **session pooler on port 5432**; transaction pooler connections are rejected because the migration runner holds a session-level advisory lock across the full replay.
## Rollout
1. Create a separate staging Supabase project only after confirming eligible no-cost plan limits. It must be a Supabase project with its platform-managed `auth` and `storage` schemas/services available; a blank vanilla PostgreSQL database is not a valid replay target because the migration history references `auth.users`, `auth.uid()`, `storage.buckets`, `storage.objects`, and Supabase roles/helpers. Confirm the project is disposable and isolated from production.
2. Manually create the protected GitHub Environment and add only staging credentials.
3. Review this branch and CI before any remote migration.
4. Run the manual staging workflow only after confirming its target; type STAGING at the workflow prompt. The phased bootstrap is safe to retry after a partial run and will reuse only its marker Auth user/company.
5. Verify schema, tenant isolation, RPCs, triggers, Storage buckets and Storage RLS. A successful Drizzle replay alone is not proof that the production database matches the migrations or that tenant and Storage policies behave correctly.
Production migration, cutover, merge and deploy remain separate actions requiring explicit approval. Do not use supabase db reset --remote against a shared database; it is destructive.
## Authenticated two-company tenant isolation test
After staging migrations and the catalog verifier pass, provision two dedicated staging-only Auth users that are members of separate companies. Each company must have one known CRM customer, permit application, inspection, product approval, NOC tracking row, and one uploaded private permit document. Use only disposable staging fixtures; never use production customer data or credentials.

The read-only API harness uses the public anon key plus each user's email/password session (not the service-role key for data requests). Configure these GitHub Environment secrets for a later manually approved test run:
- STAGING_TENANT_A_COMPANY_ID, STAGING_TENANT_B_COMPANY_ID
- STAGING_TENANT_A_EMAIL, STAGING_TENANT_A_PASSWORD
- STAGING_TENANT_B_EMAIL, STAGING_TENANT_B_PASSWORD
- STAGING_TENANT_A_CUSTOMER_ID, STAGING_TENANT_B_CUSTOMER_ID
- STAGING_TENANT_A_PERMIT_ID, STAGING_TENANT_B_PERMIT_ID
- STAGING_TENANT_A_INSPECTION_ID, STAGING_TENANT_B_INSPECTION_ID
- STAGING_TENANT_A_PRODUCT_APPROVAL_ID, STAGING_TENANT_B_PRODUCT_APPROVAL_ID
- STAGING_TENANT_A_NOC_ID, STAGING_TENANT_B_NOC_ID
- STAGING_TENANT_A_PERMIT_FILE, STAGING_TENANT_B_PERMIT_FILE

The two company IDs must be different UUIDs, and the harness verifies that the two authenticated user IDs are also different. All fixture record IDs must be UUIDs. The permit file values are exact object paths in `permit-documents`, shaped as `{company_id}/{permit_application_id}/{filename}`. Run `bun scripts/staging/tenant-isolation.mjs` in the protected staging environment with the staging project ref, production deny-list ref, staging database URL, and staging anon key. The read-only API test does not require or use the service-role key. The harness verifies each authenticated tenant can read its own fixtures and cannot read the other company's fixtures or download its permit file. It deliberately performs no inserts, updates, or deletes. A successful run is required before declaring runtime tenant isolation verified. This harness does not replace role-matrix, Storage write-denial, RPC, or trigger runtime tests.

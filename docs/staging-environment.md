# Isolated staging environment
Production migration code is separate. Never run scripts/migrate-production.mjs for staging or put production credentials in the staging GitHub Environment.
## Required GitHub setup
Create the GitHub Environment roofer-masters-staging manually and configure required reviewers before using the workflow. Store only staging credentials there.
Required environment variables: SUPABASE_STAGING_PROJECT_REF and SUPABASE_PRODUCTION_PROJECT_REF (deny-list only).
Required environment secrets: SUPABASE_STAGING_DATABASE_URL, SUPABASE_STAGING_ANON_KEY, SUPABASE_STAGING_SERVICE_ROLE_KEY.
The runner checks project ref, DB hostname or project-qualified pooler username, both JWT issuers, and a persistent staging marker before Drizzle is invoked. It uses a staging-only migration ledger. For pooler connections, use the Supabase **session pooler on port 5432**; transaction pooler connections are rejected because the migration runner holds a session-level advisory lock across the full replay.
## Rollout
1. Create a separate staging Supabase project only after confirming eligible no-cost plan limits. It must be a Supabase project with its platform-managed `auth` and `storage` schemas/services available; a blank vanilla PostgreSQL database is not a valid replay target because the migration history references `auth.users`, `auth.uid()`, `storage.buckets`, `storage.objects`, and Supabase roles/helpers. Confirm the project is disposable and isolated from production.
2. Manually create the protected GitHub Environment and add only staging credentials.
3. Review this branch and CI before any remote migration.
4. Run the manual staging workflow only after confirming its target.
5. Verify schema, tenant isolation, RPCs, triggers, Storage buckets and Storage RLS. A successful Drizzle replay alone is not proof that the production database matches the migrations or that tenant and Storage policies behave correctly.
Production migration, cutover, merge and deploy remain separate actions requiring explicit approval. Do not use supabase db reset --remote against a shared database; it is destructive.
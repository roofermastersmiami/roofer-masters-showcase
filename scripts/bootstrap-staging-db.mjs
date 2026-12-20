/**
 * Staging database bootstrap for the Lovable-independence migration.
 *
 * Applies the repo's 121 migrations, in Drizzle journal order, to Fredy's
 * own Supabase project (staging), then creates the one storage bucket no
 * migration creates (roof-job-photos — audit §2.2 Exception B) and prints
 * the pg_cron recreation SQL with the staging app origin substituted.
 *
 * The application sequence mirrors .github/workflows/permitting-migration-replay.yml,
 * which proves this exact set on scratch Postgres in CI — including the
 * deterministic fixture company inserted after migration 42, which the
 * company-ownership migration's backfill requires to be exercised the
 * same way here.
 *
 * Usage:
 *   STAGING_SUPABASE_DB_URL=postgres://… node scripts/bootstrap-staging-db.mjs
 *   node scripts/bootstrap-staging-db.mjs --print-cron-sql   (no DB needed)
 *
 * Env:
 *   STAGING_SUPABASE_DB_URL  target Postgres URL (direct or session
 *                            pooler connection string from the Supabase
 *                            dashboard of Fredy's project)
 *   STAGING_APP_BASE_URL     public origin of the staging Worker, used
 *                            in the printed pg_cron SQL
 *                            (default https://roofer-masters-crm-staging.workers.dev)
 *
 * Re-runs are safe: applied migrations are recorded in
 * public.staging_migration_history and skipped. If a migration fails,
 * the script stops, names the migration by journal number and tag, and
 * exits non-zero — fix and re-run to resume where it stopped.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";

const baseUrl = (
  process.env.STAGING_APP_BASE_URL || "https://roofer-masters-crm-staging.roofermasters.workers.dev"
).replace(/\/+$/, "");

export function cronSql(origin) {
  return `-- pg_cron jobs for the staging app — applied by
-- scripts/bootstrap-staging-db.mjs against the staging database
-- (kept here verbatim for the record / manual re-use in the
-- Supabase SQL editor).
-- Source: the live-only steps documented in migrations 0091/0093
-- (roof-finisher-tick), 0104 (invoice-email-tick) and 0095
-- (crm-nightly-data-export), with the app origin repointed from
-- https://roofer-masters-crm.lovable.app to ${origin}.
-- The jobs read their shared secrets from the settings tables the
-- migrations create, and each tick is gated by an in-database
-- work-pending probe, so an idle minute costs one SQL query.

SELECT cron.schedule('roof-finisher-tick', '* * * * *', $$
  SELECT net.http_post(
    url := '${origin}/api/roof-finisher',
    headers := jsonb_build_object('x-finisher-secret',
      (SELECT secret::text FROM public.roof_finisher_settings
       WHERE id = 'default')),
    timeout_milliseconds := 120000
  )
  WHERE public.roof_finisher_work_pending();
$$);

SELECT cron.schedule('invoice-email-tick', '* * * * *', $$
  SELECT net.http_post(
    url := '${origin}/api/invoice-email',
    headers := jsonb_build_object('x-finisher-secret',
      (SELECT secret::text FROM public.roof_finisher_settings
       WHERE id = 'default')),
    timeout_milliseconds := 120000
  )
  WHERE public.invoice_email_work_pending();
$$);

SELECT cron.schedule('crm-nightly-data-export', '15 7 * * *', $$
  SELECT net.http_post(
    url := '${origin}/api/data-export',
    headers := jsonb_build_object('x-export-secret',
      (SELECT secret::text FROM public.crm_export_settings
       WHERE id = 'default')),
    timeout_milliseconds := 120000
  )
  WHERE public.crm_data_export_work_pending();
$$);
`;
}

if (process.argv.includes("--print-cron-sql")) {
  console.log(cronSql(baseUrl));
  process.exit(0);
}

const databaseUrl = process.env.STAGING_SUPABASE_DB_URL;
if (!databaseUrl) {
  console.error(
    "STAGING_SUPABASE_DB_URL is not set. Paste the Postgres connection string of Fredy's staging Supabase project (dashboard -> Connect -> direct or session pooler) as the STAGING_SUPABASE_DB_URL repository secret, or set it in the environment before running this script.",
  );
  process.exit(2);
}

const journal = JSON.parse(readFileSync(resolve("drizzle/migrations/meta/_journal.json"), "utf8"));
const entries = journal.entries;
console.log(`Bootstrap target has ${entries.length} journal migrations to consider.`);

const db = postgres(databaseUrl, { max: 1, prepare: false });

async function tryExtension(name) {
  try {
    await db.unsafe(`CREATE EXTENSION IF NOT EXISTS ${name}`);
    console.log(`extension ok: ${name}`);
  } catch (e) {
    console.warn(
      `extension WARNING: could not create ${name} (${e.message}). On Supabase, enable it under Database -> Extensions if the platform requires it; dependent steps will fail loudly if it is truly missing.`,
    );
  }
}

try {
  // pgcrypto ships preinstalled on Supabase; pg_cron / pg_net must exist
  // for the §2.4 jobs. Creating them here is idempotent where allowed.
  await tryExtension("pgcrypto");
  await tryExtension("pg_cron");
  await tryExtension("pg_net");

  await db.unsafe(`
    CREATE TABLE IF NOT EXISTS public.staging_migration_history (
      idx integer PRIMARY KEY,
      tag text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const appliedRows = await db`SELECT idx FROM public.staging_migration_history`;
  const applied = new Set(appliedRows.map((r) => r.idx));

  let appliedNow = 0;
  let fixtureSeeded = false;

  for (const [zeroIdx, entry] of entries.entries()) {
    const idx = zeroIdx + 1;
    if (applied.has(idx)) continue;

    // Mirror the CI replay: after the first 42 migrations, seed the
    // deterministic legacy company the ownership backfill expects.
    if (idx === 43 && !fixtureSeeded) {
      const [{ count }] = await db`SELECT count(*)::int AS count FROM public.crm_companies`;
      if (count === 0) {
        await db.unsafe(`
          INSERT INTO auth.users (
            id, aud, role, email, encrypted_password, email_confirmed_at,
            raw_app_meta_data, raw_user_meta_data, created_at, updated_at
          ) VALUES (
            '00000000-0000-4000-8000-000000000042',
            'authenticated', 'authenticated', 'migration-replay-owner@example.invalid',
            '', now(), '{"provider":"email","providers":["email"]}'::jsonb,
            '{"migration_replay_fixture":true}'::jsonb, now(), now()
          ) ON CONFLICT (id) DO NOTHING;
          INSERT INTO public.crm_companies (id, name, created_by)
          VALUES (
            '00000000-0000-4000-8000-000000000043',
            'Migration Replay Fixture', '00000000-0000-4000-8000-000000000042'
          ) ON CONFLICT (id) DO NOTHING;
          INSERT INTO public.crm_company_memberships (company_id, user_id, role)
          VALUES (
            '00000000-0000-4000-8000-000000000043',
            '00000000-0000-4000-8000-000000000042',
            'owner'
          ) ON CONFLICT (company_id, user_id) DO NOTHING;
        `);
        console.log("Seeded the deterministic fixture company (CI replay parity).");
      }
      fixtureSeeded = true;
    }

    const fileSql = readFileSync(resolve("drizzle/migrations", `${entry.tag}.sql`), "utf8");
    try {
      await db.unsafe(fileSql);
    } catch (e) {
      console.error(`MIGRATION FAILED at #${idx} (${entry.tag}): ${e.message}`);
      console.error(
        "Fix the cause, then re-run this script — it resumes from the first unapplied migration.",
      );
      process.exit(1);
    }
    await db`INSERT INTO public.staging_migration_history (idx, tag) VALUES (${idx}, ${entry.tag})`;
    appliedNow += 1;
    console.log(`applied #${idx}: ${entry.tag}`);
  }

  console.log(
    `Migrations done: ${appliedNow} applied this run, ${applied.size} already present, ${entries.length} total.`,
  );

  // The roof-job-photos bucket row exists in no migration (it was created
  // in the dashboard era; migration 0006 onward only carries its
  // policies). Create it with the same shape as the other private
  // buckets. NOTE: the live bucket's exact size limit is read at wake
  // time (Stage 3) and reconciled then; 50 MB covers phone/drone photos.
  try {
    await db.unsafe(`
      INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      VALUES ('roof-job-photos', 'roof-job-photos', false, 52428800,
              ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif'])
      ON CONFLICT (id) DO UPDATE SET
        public = false,
        file_size_limit = 52428800,
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif'];
    `);
    console.log("storage bucket ok: roof-job-photos (private, 50 MB, images)");
  } catch (e) {
    console.error(`storage bucket FAILED (roof-job-photos): ${e.message}`);
    process.exit(1);
  }

  // Schedule the three pg_cron jobs against the staging app origin.
  // cron.schedule replaces a job of the same name, so this is safe to
  // re-run; the jobs read their shared secrets from the settings tables
  // the migrations created. (Originally a manual SQL-editor step — the
  // editor automation proved unreliable, and this script already holds
  // the one connection that should make the change.)
  try {
    await db.unsafe(cronSql(baseUrl));
    console.log(
      `pg_cron jobs scheduled against ${baseUrl}: roof-finisher-tick, invoice-email-tick, crm-nightly-data-export`,
    );
  } catch (e) {
    console.error(`pg_cron scheduling FAILED: ${e.message}`);
    process.exit(1);
  }

  console.log("\n--- pg_cron recreation SQL (applied above; kept for the record) ---\n");
  console.log(cronSql(baseUrl));
} finally {
  await db.end({ timeout: 5 });
}

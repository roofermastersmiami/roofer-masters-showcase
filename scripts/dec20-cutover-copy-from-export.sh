#!/usr/bin/env bash
# Dec 20 cutover — data copy, EXPORT variant.
#
# The live-source route (dec20-cutover-copy.sh) needs the Lovable-managed
# project's Postgres connection string, which Lovable does not expose
# anywhere in Fredy's account (verified Dec 20: Supabase login contains only
# his own project; Lovable Database settings have no connection string).
# Lovable's official "Export data" produced a full pg_dump custom-format
# backup (database_export_20_12_26 bucket, exported Dec 20 10:33 AM ET).
# This variant restores from that export instead of a live source:
#
#   P0  download the export zip from Fredy's own Supabase Storage
#       (bucket cutover-tmp, temporary anon SELECT policy, publishable key —
#        both are public repo vars; the policy + bucket are deleted after)
#   P1  split the dump into public / auth / storage SQL with pg_restore 17
#       and count source rows from the COPY blocks
#   P2  target inventory BEFORE
#   P3  erase the throwaway staging user if still present (idempotent)
#   P4  replace target auth.users/auth.identities with the source rows
#   P5  drop + recreate target public schema from the export
#   P6  storage bucket/object metadata from the export (binaries move
#       separately through the dashboards)
#   P7  traps: extensions, pg_cron jobs at $APP_ORIGIN, announcement wording
#   P8  reconcile target counts vs export counts
#
# Secrets arrive as env vars from GitHub Actions (never printed):
#   DST_URL = STAGING_SUPABASE_DB_URL
# Public values (repo vars): DUMP_BASE (project URL), DUMP_KEY (publishable)
set -uo pipefail

DST_URL="${DST_URL:?DST_URL missing}"
DUMP_BASE="${DUMP_BASE:?DUMP_BASE missing}"
DUMP_KEY="${DUMP_KEY:?DUMP_KEY missing}"
APP_ORIGIN="${APP_ORIGIN:-https://roofer-masters-crm.roofermasters.workers.dev}"
DUMP_OBJECT="cutover-tmp/bucket-database_export_20_12_26-files.zip"
WORK="$(pwd)/cutover-work"
mkdir -p "$WORK"

psql_dst() { psql "$DST_URL" -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
psql_dst_file() { psql "$DST_URL" -X -q -v ON_ERROR_STOP=0 -f "$1"; }
step() { echo; echo "=== $* ==="; }

echo "DST_URL length: ${#DST_URL}  scheme: ${DST_URL%%://*}"
echo "APP_ORIGIN: $APP_ORIGIN"

step "P0 download export + split with pg_restore"
curl -fsS -H "apikey: $DUMP_KEY" -H "Authorization: Bearer $DUMP_KEY" \
  "$DUMP_BASE/storage/v1/object/authenticated/$DUMP_OBJECT" -o "$WORK/export.zip" \
  || { echo "ERROR: export download failed"; exit 1; }
ls -la "$WORK/export.zip"
cd "$WORK" && unzip -o export.zip >/dev/null && cd - >/dev/null
BACKUP="$(ls "$WORK"/*.backup | head -1)"
echo "backup file: $BACKUP ($(stat -c%s "$BACKUP") bytes)"
pg_restore --no-owner --no-privileges -n public -f "$WORK/public.sql" "$BACKUP" \
  || { echo "ERROR: pg_restore public failed"; exit 1; }
pg_restore --no-owner --no-privileges --data-only -n auth -t users -t identities -f "$WORK/auth.sql" "$BACKUP" \
  || { echo "ERROR: pg_restore auth failed"; exit 1; }
pg_restore --no-owner --no-privileges --data-only -n storage -t buckets -t objects -f "$WORK/storage.sql" "$BACKUP" \
  || { echo "ERROR: pg_restore storage failed"; exit 1; }
ls -la "$WORK"

count_copy() { # $1=file $2=qualified table
  awk -v t="COPY $2 " '$0 ~ "^" t {f=1; next} f && /^\\\./ {f=0} f {c++} END {print c+0}' "$1"
}
step "P1 source counts (from export COPY blocks)"
{
  echo "crm_companies|$(count_copy "$WORK/public.sql" public.crm_companies)"
  echo "crm_customers|$(count_copy "$WORK/public.sql" public.crm_customers)"
  echo "leads|$(count_copy "$WORK/public.sql" public.leads)"
  echo "roof_jobs|$(count_copy "$WORK/public.sql" public.roof_jobs)"
  echo "roof_report_orders|$(count_copy "$WORK/public.sql" public.roof_report_orders)"
  echo "crm_company_memberships|$(count_copy "$WORK/public.sql" public.crm_company_memberships)"
  echo "auth_users|$(count_copy "$WORK/auth.sql" auth.users)"
  echo "storage_objects|$(count_copy "$WORK/storage.sql" storage.objects)"
} | sort | tee "$WORK/source-counts.txt"

counts_sql="SELECT 'crm_companies', count(*) FROM public.crm_companies
UNION ALL SELECT 'crm_customers', count(*) FROM public.crm_customers
UNION ALL SELECT 'leads', count(*) FROM public.leads
UNION ALL SELECT 'roof_jobs', count(*) FROM public.roof_jobs
UNION ALL SELECT 'roof_report_orders', count(*) FROM public.roof_report_orders
UNION ALL SELECT 'crm_company_memberships', count(*) FROM public.crm_company_memberships
UNION ALL SELECT 'auth_users', count(*) FROM auth.users
UNION ALL SELECT 'storage_objects', count(*) FROM storage.objects
ORDER BY 1"

step "P2 target inventory BEFORE"
echo "target: $(psql_dst 'select version()')"
echo "-- target auth users --"
psql_dst "SELECT id::text || '  ' || coalesce(email,'(no email)') FROM auth.users ORDER BY email"
echo "-- target companies --"
psql_dst "SELECT id::text || '  ' || coalesce(name,'(unnamed)') FROM public.crm_companies ORDER BY name" || echo "(crm_companies not readable yet)"

step "P3 ERASE throwaway staging user + test company (target, if present)"
psql_dst "
DO \$\$
DECLARE
  v_user uuid;
  v_companies uuid[];
  r record;
BEGIN
  SELECT id INTO v_user FROM auth.users WHERE id::text LIKE 'be903c07%' LIMIT 1;
  IF v_user IS NULL THEN
    RAISE NOTICE 'throwaway user be903c07 not present — nothing to erase';
    RETURN;
  END IF;
  SELECT coalesce(array_agg(DISTINCT company_id), '{}') INTO v_companies
    FROM public.crm_company_memberships WHERE user_id = v_user;
  RAISE NOTICE 'erasing user % and companies %', v_user, v_companies;
  FOR r IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema='public' AND column_name='company_id'
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE company_id = ANY(\$1)', r.table_name)
      USING v_companies;
  END LOOP;
  DELETE FROM public.crm_company_memberships WHERE user_id = v_user;
  DELETE FROM public.crm_companies WHERE id = ANY(v_companies);
  DELETE FROM public.user_roles WHERE user_id = v_user;
  DELETE FROM auth.identities WHERE user_id = v_user;
  DELETE FROM auth.users WHERE id = v_user;
END \$\$;"
echo "throwaway users left: $(psql_dst "SELECT count(*) FROM auth.users WHERE id::text LIKE 'be903c07%'")"

step "P5a drop + recreate target public schema"
psql_dst "DROP SCHEMA public CASCADE;"
psql_dst "CREATE SCHEMA public;"
psql_dst "GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;"
psql_dst "GRANT ALL ON SCHEMA public TO postgres, service_role;"

step "P4 load source auth users into target (before public FKs validate)"
psql_dst "DELETE FROM auth.identities; DELETE FROM auth.users;"
psql_dst_file "$WORK/auth.sql" > "$WORK/load-auth.log" 2>&1 || true
echo "auth load ERROR lines: $(grep -c '^ERROR' "$WORK/load-auth.log" || true)"
grep "ERROR" "$WORK/load-auth.log" | head -10 || true
echo "target auth users: $(psql_dst 'SELECT count(*) FROM auth.users')"

step "P5b restore public schema+data"
psql_dst_file "$WORK/public.sql" > "$WORK/load-public.log" 2>&1 || true
echo "restore ERROR lines: $(grep -c 'ERROR' "$WORK/load-public.log" || true)"
grep "ERROR" "$WORK/load-public.log" | head -20 || true

step "P6 storage metadata"
psql_dst "DELETE FROM storage.objects; DELETE FROM storage.buckets;"
psql_dst_file "$WORK/storage.sql" > "$WORK/load-storage.log" 2>&1 || true
echo "storage load ERROR lines: $(grep -c 'ERROR' "$WORK/load-storage.log" || true)"
grep "ERROR" "$WORK/load-storage.log" | head -10 || true

step "P7 traps"
echo "-- extensions --"
psql_dst "CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_net; CREATE EXTENSION IF NOT EXISTS pg_cron;" || true
psql_dst "SELECT extname FROM pg_extension ORDER BY 1"
echo "-- buckets --"
psql_dst "SELECT id || ' public=' || public FROM storage.buckets ORDER BY id"
psql_dst "INSERT INTO storage.buckets (id, name, public) SELECT 'roof-job-photos','roof-job-photos', false WHERE NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='roof-job-photos');" || true
echo "-- pg_cron jobs -> $APP_ORIGIN --"
if [ -n "${CRON_SQL_FILE:-}" ] && [ -f "$CRON_SQL_FILE" ]; then
  cp "$CRON_SQL_FILE" "$WORK/cron.sql"
else
  STAGING_APP_BASE_URL="$APP_ORIGIN" node scripts/bootstrap-staging-db.mjs --print-cron-sql > "$WORK/cron.sql"
fi
cat "$WORK/cron.sql"
psql "$DST_URL" -X -q -v ON_ERROR_STOP=0 -f "$WORK/cron.sql" || true
psql_dst "SELECT jobname || '  ' || schedule FROM cron.job ORDER BY jobname" || echo "(cron.job not readable)"
echo "-- site_content announcement wording --"
psql_dst "UPDATE public.site_content SET value = 'Roofing across Miami-Dade & Broward · Hablamos español' WHERE key = 'announcement';"
psql_dst "SELECT key || ' = ' || value FROM public.site_content ORDER BY key"

step "P8 reconcile (target vs export)"
psql_dst "$counts_sql" | tee "$WORK/target-counts.txt"
echo "--- diff (empty = identical) ---"
diff "$WORK/source-counts.txt" "$WORK/target-counts.txt" && echo "COUNTS MATCH" || echo "COUNTS DIFFER — see above"

step "DONE"

#!/usr/bin/env bash
# Dec 20 cutover — Stage 3 data copy (Lovable-managed Supabase -> Fredy's own Supabase).
#
# Order (per Fredy's Dec 14 instruction + the Dec 20 cutover order):
#   P0 connectivity + versions
#   P1 source counts (the reconciliation target)
#   P2 target inventory BEFORE anything changes
#   P3 ERASE the throwaway Dec 14 staging user (be903c07-…) + its test company
#      from the TARGET, and verify both are gone — before any copy.
#   P4 replace target auth.users/auth.identities with the source rows
#   P5 restore the source public schema+data into the target (drop + restore)
#   P6 storage bucket/object metadata copy (binaries are NOT in Postgres —
#      they move separately; this preserves buckets, paths and references)
#   P7 traps: extensions, roof-job-photos bucket, pg_cron jobs repointed at
#      https://app.roofermasterscrm.com, site_content announcement wording
#   P8 reconcile target counts against P1 and print a PASS/FAIL summary
#
# Secrets arrive as env vars from GitHub Actions (never printed):
#   SRC_URL = LOVABLE_DB_MIGRATION_URL, DST_URL = STAGING_SUPABASE_DB_URL
# All Postgres tools run in the postgres:17 image so pg_dump matches the
# Supabase server major version.
set -uo pipefail

SRC_URL="${SRC_URL:?SRC_URL missing}"
DST_URL="${DST_URL:?DST_URL missing}"
PROD_ORIGIN="https://app.roofermasterscrm.com"
WORK="$(pwd)/cutover-work"
mkdir -p "$WORK"

pg() { # pg <SRC|DST> <tool> [args...]  — runs a postgres:17 tool against a URL
  local which="$1" tool="$2"; shift 2
  local url="$SRC_URL"; [ "$which" = "DST" ] && url="$DST_URL"
  docker run --rm -i -e PGURL="$url" postgres:17 \
    sh -c '"$0" "$@" "$PGURL"' "$tool" "$@"
}
psql_src() { pg SRC psql -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
psql_dst() { pg DST psql -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
psql_dst_file() { pg DST psql -X -q -v ON_ERROR_STOP=0 -f - < "$1"; }

step() { echo; echo "=== $* ==="; }

step "P0 connectivity"
echo "source: $(psql_src 'select version()')"
echo "target: $(psql_dst 'select version()')"

counts_sql="SELECT 'crm_companies', count(*) FROM public.crm_companies
UNION ALL SELECT 'crm_customers', count(*) FROM public.crm_customers
UNION ALL SELECT 'leads', count(*) FROM public.leads
UNION ALL SELECT 'roof_jobs', count(*) FROM public.roof_jobs
UNION ALL SELECT 'roof_report_orders', count(*) FROM public.roof_report_orders
UNION ALL SELECT 'crm_company_memberships', count(*) FROM public.crm_company_memberships
UNION ALL SELECT 'auth_users', count(*) FROM auth.users
UNION ALL SELECT 'storage_objects', count(*) FROM storage.objects
ORDER BY 1"

step "P1 source counts"
psql_src "$counts_sql" | tee "$WORK/source-counts.txt"

step "P2 target inventory BEFORE"
echo "-- target auth users --"
psql_dst "SELECT id::text || '  ' || coalesce(email,'(no email)') FROM auth.users ORDER BY email"
echo "-- target companies --"
psql_dst "SELECT id::text || '  ' || coalesce(name,'(unnamed)') FROM public.crm_companies ORDER BY name" || echo "(crm_companies not readable yet)"
echo "-- target memberships --"
psql_dst "SELECT company_id::text || '  user=' || user_id::text FROM public.crm_company_memberships ORDER BY 1" || true

step "P3 ERASE throwaway staging user + test company (target)"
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
  -- delete company-scoped rows wherever a company_id column exists
  FOR r IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema='public' AND column_name='company_id'
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE company_id = ANY($1)', r.table_name)
      USING v_companies;
  END LOOP;
  DELETE FROM public.crm_company_memberships WHERE user_id = v_user;
  DELETE FROM public.crm_companies WHERE id = ANY(v_companies);
  DELETE FROM public.user_roles WHERE user_id = v_user;
  DELETE FROM auth.identities WHERE user_id = v_user;
  DELETE FROM auth.users WHERE id = v_user;
END \$\$;"
echo "-- verify erased --"
echo "throwaway users left: $(psql_dst "SELECT count(*) FROM auth.users WHERE id::text LIKE 'be903c07%'")"
echo "target companies now: $(psql_dst 'SELECT count(*) FROM public.crm_companies')"
psql_dst "SELECT id::text || '  ' || coalesce(email,'(no email)') FROM auth.users ORDER BY email"

step "P4 dumps from source"
pg SRC pg_dump --no-owner --no-privileges -n public -f /dev/stdout > "$WORK/public.sql" 2>"$WORK/dump-public.log" \
  || { echo "ERROR: public dump failed"; tail -5 "$WORK/dump-public.log"; exit 1; }
pg SRC pg_dump --no-owner --no-privileges --data-only -t auth.users -t auth.identities -f /dev/stdout > "$WORK/auth.sql" 2>"$WORK/dump-auth.log" \
  || { echo "ERROR: auth dump failed"; tail -5 "$WORK/dump-auth.log"; exit 1; }
pg SRC pg_dump --no-owner --no-privileges --data-only -t storage.buckets -t storage.objects -f /dev/stdout > "$WORK/storage.sql" 2>"$WORK/dump-storage.log" \
  || { echo "ERROR: storage dump failed"; tail -5 "$WORK/dump-storage.log"; exit 1; }
ls -la "$WORK"

step "P5a drop target public schema"
psql_dst "DROP SCHEMA public CASCADE;"

step "P4b load source auth users into target (before public FKs validate)"
psql_dst "DELETE FROM auth.identities; DELETE FROM auth.users;"
psql_dst_file "$WORK/auth.sql" > "$WORK/load-auth.log" 2>&1 || true
grep -c "^ERROR" "$WORK/load-auth.log" || true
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
echo "-- roof-job-photos bucket --"
psql_dst "SELECT id || ' public=' || public FROM storage.buckets ORDER BY id"
psql_dst "INSERT INTO storage.buckets (id, name, public) SELECT 'roof-job-photos','roof-job-photos', false WHERE NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='roof-job-photos');" || true
echo "-- pg_cron jobs -> $PROD_ORIGIN --"
if [ -n "${CRON_SQL_FILE:-}" ] && [ -f "$CRON_SQL_FILE" ]; then
  cp "$CRON_SQL_FILE" "$WORK/cron.sql"
else
  STAGING_APP_BASE_URL="$PROD_ORIGIN" node scripts/bootstrap-staging-db.mjs --print-cron-sql > "$WORK/cron.sql"
fi
cat "$WORK/cron.sql"
pg DST psql -X -q -v ON_ERROR_STOP=0 -f - < "$WORK/cron.sql" || true
psql_dst "SELECT jobname || '  ' || schedule FROM cron.job ORDER BY jobname" || echo "(cron.job not readable)"
echo "-- site_content announcement wording --"
psql_dst "UPDATE public.site_content SET value = 'Roofing across Miami-Dade & Broward · Hablamos español' WHERE key = 'announcement';"
psql_dst "SELECT key || ' = ' || value FROM public.site_content ORDER BY key"

step "P8 reconcile (target vs source)"
psql_dst "$counts_sql" | tee "$WORK/target-counts.txt"
echo "--- diff (empty = identical) ---"
diff "$WORK/source-counts.txt" "$WORK/target-counts.txt" && echo "COUNTS MATCH" || echo "COUNTS DIFFER — see above"

step "DONE"

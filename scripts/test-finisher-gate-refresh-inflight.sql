-- Disposable PostgreSQL integration test for the finisher tick
-- gate (migrations 0093 + 0101): roof_finisher_work_pending()
-- must keep reading TRUE while the tick's own refresh is in
-- flight, or pg_cron stops POSTing and the refresh starves
-- (the 2026-12-07 Miramar stall).
-- Execute only in a disposable database:
-- createdb crm_finisher_gate_test && psql ... -f this file.
\set ON_ERROR_STOP on

-- Roles the migrations' REVOKE/GRANT statements name.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END
$roles$;

-- Minimal stubs of the two tables the gate reads, with every
-- column the function touches and its production type family.
CREATE TABLE public.roof_report_orders (
  id uuid PRIMARY KEY,
  provider text NOT NULL,
  status text NOT NULL,
  file_path text,
  drawing_id uuid,
  provider_reference text NOT NULL DEFAULT '',
  finish_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  refresh_state text,
  refresh_generation integer NOT NULL DEFAULT 0,
  refresh_measurement_version integer NOT NULL DEFAULT 0,
  refresh_attempted_at timestamptz,
  refresh_claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.roof_drawings (
  id uuid PRIMARY KEY,
  geometry jsonb NOT NULL
);

-- The gate as production ran it before this fix.
\ir ../drizzle/migrations/0093_finisher_lazy_tick_gate.sql

-- Scenario runner: reset both tables, seed via the caller's
-- statements is not possible in a helper, so each scenario is a
-- DO block that truncates, seeds, and asserts.

-- 1. Idle: no orders at all -> no work (credit protection).
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'idle: expected false, got %', got;
  END IF;
  RAISE NOTICE 'ok 1: idle system reads no work';
END
$s$;

-- 2. THE BUG (Miramar, 2026-12-07): the tick claimed a due
-- refresh and reset its lane; no attempt recorded yet. Under
-- 0093 the gate reads FALSE — the claim itself switches the
-- gate off for 6 hours and the follow-up ticks never fire.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/old.pdf', '20000000-0000-4000-8000-000000000001', '',
    '{"lane":"refresh","resubmits":0}'::jsonb, 'awaiting_pipeline', 2, 2,
    NULL, now()
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION '0093 regression seed: expected the old gate to read false (the stall), got %', got;
  END IF;
  RAISE NOTICE 'ok 2: under 0093 the claimed-but-unattempted refresh reads no work (the stall, reproduced)';
END
$s$;

-- The fix.
\ir ../drizzle/migrations/0101_finisher_gate_refresh_inflight.sql

-- 3. Same Miramar state under 0101: the tick's own in-flight
-- refresh counts as work, so pg_cron keeps POSTing and the
-- refresh can submit on the next tick.
DO $s$
DECLARE got boolean;
BEGIN
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'claimed-refresh-unattempted: expected true, got %', got;
  END IF;
  RAISE NOTICE 'ok 3: claimed refresh with no attempt yet reads as work';
END
$s$;

-- 4. In-flight polling: job submitted, progress fresh, claim
-- fresh, still no attempt outcome -> work.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/old.pdf', '20000000-0000-4000-8000-000000000001', 'job-1',
    jsonb_build_object(
      'lane', 'refresh', 'resubmits', 0,
      'progress_key', 'queued',
      'progress_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'job_started_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    'awaiting_pipeline', 2, 2, NULL, now()
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'in-flight polling: expected true, got %', got;
  END IF;
  RAISE NOTICE 'ok 4: in-flight refresh with fresh progress reads as work';
END
$s$;

-- 5. Another session's claim (the browser engine's: no lane
-- marker — it never writes finish_state) is still respected:
-- the claim gate keeps the tick out for the window.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/old.pdf', '20000000-0000-4000-8000-000000000001', '',
    '{}'::jsonb, 'awaiting_pipeline', 2, 2, NULL, now()
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'browser-claimed: expected false, got %', got;
  END IF;
  RAISE NOTICE 'ok 5: a claim without the tick lane marker still gates the tick out';
END
$s$;

-- 6. Claimed-and-failed inside the backoff: the attempt stamp
-- (after the claim) ends the in-flight read and the existing
-- 6-hour backoff governs — no early retry, no POST tail.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":2,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/old.pdf', '20000000-0000-4000-8000-000000000001', 'job-1',
    jsonb_build_object(
      'lane', 'refresh', 'failures', 1,
      'progress_key', 'queued',
      'progress_at', to_char(now() - interval '5 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    'failed', 2, 2, now() - interval '5 minutes', now() - interval '10 minutes'
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'claimed-and-failed in backoff: expected false, got %', got;
  END IF;
  RAISE NOTICE 'ok 6: a failed attempt inside the backoff reads no work';
END
$s$;

-- 7. The same failure after the backoff and claim have both
-- aged out: due again under the pre-existing rules.
DO $s$
DECLARE got boolean;
BEGIN
  UPDATE public.roof_report_orders
  SET refresh_attempted_at = now() - interval '7 hours',
      refresh_claimed_at = now() - interval '7 hours';
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'failed after backoff: expected true, got %', got;
  END IF;
  RAISE NOTICE 'ok 7: a failed refresh is due again once the backoff expires';
END
$s$;

-- 8. Completed refresh: current state with the attempt stamped
-- after the claim reads no work even while progress stamps are
-- still fresh — the gate goes quiet the moment a refresh lands.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/new.pdf', '20000000-0000-4000-8000-000000000001', 'job-9',
    jsonb_build_object(
      'lane', 'refresh',
      'progress_key', 'complete',
      'progress_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    'current', 2, 3, now(), now() - interval '2 minutes'
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'completed refresh: expected false, got %', got;
  END IF;
  RAISE NOTICE 'ok 8: a landed refresh reads no work (no POST tail)';
END
$s$;

-- 9. Deficient drawing, tick's refresh just claimed and reset:
-- the deficient branch takes the same in-flight exception.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":false}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/old.pdf', '20000000-0000-4000-8000-000000000001', '',
    '{"lane":"refresh","resubmits":0}'::jsonb, 'awaiting_pipeline', 2, 3,
    NULL, now()
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'deficient in-flight: expected true, got %', got;
  END IF;
  RAISE NOTICE 'ok 9: a deficient drawing mid-refresh reads as work';
END
$s$;

-- 10. Boundary: progress frozen past the claim TTL with a job
-- id recorded — the tick itself would also stand down
-- (isOwnRefreshInFlight is false), so the gate agrees: no work
-- until the claim ages out and the report is re-planned.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/old.pdf', '20000000-0000-4000-8000-000000000001', 'job-1',
    jsonb_build_object(
      'lane', 'refresh',
      'progress_key', 'Fitting roof planes|x|0.5',
      'progress_at', to_char(now() - interval '20 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'job_started_at', to_char(now() - interval '25 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    'awaiting_pipeline', 2, 2, NULL, now()
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'frozen progress boundary: expected false, got %', got;
  END IF;
  RAISE NOTICE 'ok 10: frozen progress past the claim TTL reads no work (matches the tick)';
END
$s$;

-- 11. The finish lane is untouched: a fresh requested order
-- still reads as work.
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'requested',
    NULL, NULL, '', '{}'::jsonb, 'current', 2, 3, NULL, NULL
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'finish lane: expected true, got %', got;
  END IF;
  RAISE NOTICE 'ok 11: a fresh finish order still reads as work';
END
$s$;

-- 12. Idle with data: a fully current finished report and
-- nothing else -> no work (the credit-burn protection itself).
DO $s$
DECLARE got boolean;
BEGIN
  TRUNCATE public.roof_report_orders, public.roof_drawings;
  INSERT INTO public.roof_drawings (id, geometry) VALUES (
    '20000000-0000-4000-8000-000000000001',
    '{"planes":[{}],"pipeline":{"origin":"pipeline","version":3,"drawing_ready":true}}'::jsonb
  );
  INSERT INTO public.roof_report_orders (
    id, provider, status, file_path, drawing_id, provider_reference,
    finish_state, refresh_state, refresh_generation,
    refresh_measurement_version, refresh_attempted_at, refresh_claimed_at
  ) VALUES (
    '10000000-0000-4000-8000-000000000001', 'manual', 'received',
    'roof-report/x/new.pdf', '20000000-0000-4000-8000-000000000001', '',
    '{}'::jsonb, 'current', 2, 3, now() - interval '1 hour', NULL
  );
  got := public.roof_finisher_work_pending();
  IF got IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'idle with data: expected false, got %', got;
  END IF;
  RAISE NOTICE 'ok 12: a current report on an idle system reads no work';
END
$s$;

DO $done$
BEGIN
  RAISE NOTICE 'finisher gate refresh in-flight scenarios: all passed';
END
$done$;

-- Lazy finisher tick (migration 0093).
--
-- Why: the pg_cron job `roof-finisher-tick` (0091, applied by
-- hand) POSTs the app's /api/roof-finisher route EVERY minute,
-- unconditionally. Production evidence, 2026-12-06: the job ran
-- 1,385 times in its first ~23 hours, and of the 359 ticks whose
-- summaries pg_net retained, 358 did zero work — their only
-- output was five "no-refresh-due" skips apiece (the refresh
-- lane probing the same five finished reports every minute).
-- Each idle tick still boots the app server (~0.74 s average),
-- reads the finisher settings and scans the orders. That
-- always-on invocation stream is the prime suspect for the
-- Lovable Cloud credit burn that emptied the workspace balance
-- on 2026-12-06 (239 CRM credits in 30 days; the balance hit 0
-- ~13 days ahead of the pre-finisher forecast, one day after
-- this job was created).
--
-- The fix keeps the mandate intact — a measurement still starts
-- within about a minute of the address being entered, because
-- the cron schedule does not change. What changes is WHERE the
-- "is there anything to do?" question is answered: in Postgres,
-- in cheap SQL, before any HTTP call exists.
-- roof_finisher_work_pending() below mirrors the tick's own due
-- rules:
--
--   * Finish lane: the tick's candidate selection (manual
--     provider, status 'requested', no PDF yet, 10 oldest) run
--     through finishDue (src/lib/server-finisher.ts): failures
--     below FINISH_MAX_FAILURES (3, src/lib/finish-core.ts),
--     not parked on an unexpired building pick (PICK_WAIT_MS,
--     1 hour; a missing/unparseable pick time counts as
--     unexpired, the tick's Date.parse NaN branch), and not
--     inside the terminal-failure backoff
--     (FINISH_RETRY_INTERVAL_MS, 10 minutes).
--   * Refresh lane: the tick's candidate selection (manual,
--     not cancelled, PDF + drawing present, 5 least recently
--     attempted) run through planReportRefresh
--     (src/lib/report-refresh.ts): drawing provenance from the
--     geometry stamp (pipeline vs owner, legacy service
--     signature), MEASUREMENT_PIPELINE_VERSION 3,
--     REPORT_PIPELINE_GENERATION 2, and the
--     REFRESH_RETRY_INTERVAL_MS (6 hours) backoff/claim gates.
--
-- The mirror is deliberately faithful, including the candidate
-- caps: it answers "would the next tick act?" — never broader,
-- so an idle system stays silent, and never narrower, so real
-- work is never gated away. If any of the mirrored constants or
-- rules change in the TypeScript, this function must change in
-- the same PR.
--
-- The pg_cron job itself is NOT altered here (the migration
-- replay runs on a scratch Postgres without pg_cron/pg_net,
-- the same reason 0091 kept the job out). After this merge the
-- live job's command is repointed by hand to:
--
--   SELECT net.http_post(
--     url := 'https://roofer-masters-crm.lovable.app/api/roof-finisher',
--     headers := jsonb_build_object('x-finisher-secret',
--       (SELECT secret::text FROM public.roof_finisher_settings
--        WHERE id = 'default')),
--     timeout_milliseconds := 120000
--   )
--   WHERE public.roof_finisher_work_pending();
--
-- With no row passing the WHERE, net.http_post is never invoked
-- and the minute costs one indexed SQL probe instead of an app
-- invocation.
--
-- tenant-audit: reviewed — the function takes no input, reads
-- only roof_report_orders and roof_drawings, and returns a
-- boolean; it exposes no row data. EXECUTE is granted only to
-- postgres (the pg_cron job owner), following the
-- normalize_property_address grant pattern of 0091.

CREATE OR REPLACE FUNCTION public.roof_finisher_work_pending()
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public
AS $$
  WITH
  -- Finish lane candidates: the tick's own selection, oldest
  -- first, capped at 10.
  finish_candidates AS (
    SELECT o.provider_reference, o.finish_state
    FROM public.roof_report_orders o
    WHERE o.provider = 'manual'
      AND o.status = 'requested'
      AND o.file_path IS NULL
    ORDER BY o.created_at ASC
    LIMIT 10
  ),
  finish_work AS (
    SELECT 1
    FROM finish_candidates c
    WHERE
      -- finishDue: orders at FINISH_MAX_FAILURES (3) loud
      -- failures wait for the owner's Retry.
      (CASE WHEN c.finish_state->>'failures' ~ '^[0-9]+$'
            THEN (c.finish_state->>'failures')::integer
            ELSE 0 END) < 3
      -- finishDue: parked on a human building pick whose wait
      -- (PICK_WAIT_MS, 1 hour) has not expired. A missing or
      -- unparseable pick time counts as unexpired.
      AND NOT (
        c.finish_state->'waiting_pick' = 'true'::jsonb
        AND c.provider_reference IS NOT DISTINCT FROM
            c.finish_state->>'pick_job_id'
        AND NOT (
          c.finish_state->>'pick_at' ~
            '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}'
          AND (c.finish_state->>'pick_at')::timestamptz
              <= now() - interval '1 hour'
        )
      )
      -- finishDue: a terminal failure inside
      -- FINISH_RETRY_INTERVAL_MS (10 minutes) is backing off.
      AND NOT (
        c.finish_state->>'failure_at' ~
          '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}'
        AND (c.finish_state->>'failure_at')::timestamptz
            > now() - interval '10 minutes'
      )
  ),
  -- Refresh lane candidates: the tick's own selection, least
  -- recently attempted first, capped at 5. The cap applies to
  -- orders before any drawing is read — an order whose drawing
  -- is missing or unreadable still consumes its slot, exactly
  -- as the tick's candidate loop sees it.
  refresh_orders AS (
    SELECT o.drawing_id, o.status, o.refresh_state,
           o.refresh_generation, o.refresh_measurement_version,
           o.refresh_attempted_at, o.refresh_claimed_at
    FROM public.roof_report_orders o
    WHERE o.provider = 'manual'
      AND o.status <> 'cancelled'
      AND o.file_path IS NOT NULL
      AND o.drawing_id IS NOT NULL
    ORDER BY o.refresh_attempted_at ASC NULLS FIRST
    LIMIT 5
  ),
  refresh_plans AS (
    SELECT
      ro.status,
      ro.refresh_state,
      ro.refresh_generation,
      ro.refresh_measurement_version,
      -- drawingProvenance: a verified drawing is owner work; a
      -- pipeline stamp decides by its origin; a legacy drawing
      -- is pipeline work only when it carries the service
      -- signature (service edge totals or the public-LiDAR
      -- accuracy marker).
      CASE
        WHEN (d.geometry->>'verified') = 'true' THEN 'owner'
        WHEN d.geometry->'pipeline' IS NOT NULL THEN
          CASE WHEN d.geometry->'pipeline'->>'origin'
                    IN ('owner_edit', 'manual')
               THEN 'owner' ELSE 'pipeline' END
        WHEN (d.geometry ? 'service_edge_lengths_lf')
          OR d.geometry->>'accuracy' = 'public_lidar_estimate'
          THEN 'pipeline'
        ELSE 'owner'
      END AS provenance_source,
      CASE
        WHEN (d.geometry->>'verified') = 'true' THEN 0
        WHEN jsonb_typeof(d.geometry->'pipeline'->'version') = 'number'
          THEN (d.geometry->'pipeline'->>'version')::integer
        ELSE 0
      END AS provenance_version,
      -- Deficient = the producing payload said the fit never
      -- covered the whole roof (the stamp's drawing_ready flag;
      -- legacy and verified drawings never read as deficient).
      (d.geometry->'pipeline' IS NOT NULL
        AND (d.geometry->>'verified') IS DISTINCT FROM 'true'
        AND d.geometry->'pipeline'->>'drawing_ready' = 'false'
      ) AS deficient,
      (ro.refresh_attempted_at IS NOT NULL
        AND ro.refresh_attempted_at > now() - interval '6 hours'
      ) AS backoff_active,
      (ro.refresh_claimed_at IS NOT NULL
        AND ro.refresh_claimed_at > now() - interval '6 hours'
      ) AS claim_active
    FROM refresh_orders ro
    JOIN public.roof_drawings d ON d.id = ro.drawing_id
    -- A geometry the drawing schema cannot parse (no planes) is
    -- one the tick skips unread; it never counts as work.
    WHERE d.geometry ? 'planes'
  ),
  refresh_work AS (
    SELECT 1
    FROM refresh_plans p
    WHERE
      CASE
        -- Owner-authoritative (reviewed report or owner
        -- drawing): the only refresh work is leaving the
        -- kept-owner note, once, when the pipeline has moved
        -- past the drawing.
        WHEN p.status = 'reviewed' OR p.provenance_source = 'owner' THEN
          (p.deficient
            OR greatest(p.provenance_version,
                        p.refresh_measurement_version) < 3
            OR p.refresh_generation < 2)
          AND p.refresh_state <> 'kept_owner_edited'
        -- Deficient drawings re-measure on the 6-hour backoff,
        -- never under another session's fresh claim.
        WHEN p.deficient THEN
          NOT p.backoff_active AND NOT p.claim_active
        WHEN p.refresh_state = 'awaiting_pipeline' THEN
          NOT p.backoff_active AND NOT p.claim_active
        -- Stale measurement version: a failed attempt inside
        -- the backoff waits; a stale generation redraws at
        -- once (the redraw lane is claim-free); otherwise the
        -- re-measure needs the claim gate clear.
        WHEN greatest(p.provenance_version,
                      p.refresh_measurement_version) < 3 THEN
          NOT (p.refresh_state = 'failed' AND p.backoff_active)
          AND (p.refresh_generation < 2 OR NOT p.claim_active)
        -- Only the report generation moved: the cheap redraw.
        WHEN p.refresh_generation < 2 THEN true
        ELSE false
      END
  )
  SELECT EXISTS (SELECT 1 FROM finish_work)
      OR EXISTS (SELECT 1 FROM refresh_work);
$$;

COMMENT ON FUNCTION public.roof_finisher_work_pending() IS
  'Cheap in-Postgres mirror of the finisher tick''s due rules (finishDue + planReportRefresh + the tick''s candidate caps). The roof-finisher-tick pg_cron job only POSTs the app when this returns true, so idle minutes never invoke the app. Mirrored constants: FINISH_MAX_FAILURES 3, FINISH_RETRY_INTERVAL_MS 10 min, PICK_WAIT_MS 1 h, MEASUREMENT_PIPELINE_VERSION 3, REPORT_PIPELINE_GENERATION 2, REFRESH_RETRY_INTERVAL_MS 6 h — change this function in the same PR as any of those.';

REVOKE ALL ON FUNCTION public.roof_finisher_work_pending() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.roof_finisher_work_pending() TO postgres;

-- Finisher gate: the tick's own in-flight refresh counts as
-- work (migration 0101).
--
-- Why: 0093 taught pg_cron to ask this function before POSTing
-- the finisher tick, and mirrored the tick's due rules — but
-- the mirror missed one rule. A refresh spans many ticks by
-- design: the first tick that picks one up claims it
-- (refresh_claimed_at) and resets the measurement lane
-- (provider_reference '', finish_state {lane: 'refresh'}), and
-- only LATER ticks submit the service job, poll it, convert and
-- save. The tick knows this and resumes its own refresh past
-- its own claim (isOwnRefreshInFlight +
-- planReportRefresh(ignoreClaim), src/lib/server-finisher.ts /
-- report-refresh.ts). The 0093 mirror never read finish_state,
-- so it had no way to tell the tick's own claim from another
-- session's: its deficient and awaiting-pipeline branches
-- require NOT claim_active, and the stale-measurement branch
-- requires the claim gate clear. The moment the tick claimed
-- a refresh, the gate read "no work" for the whole 6-hour
-- claim window (REFRESH_RETRY_INTERVAL_MS) and pg_cron stopped
-- POSTing — starving the very ticks that would have finished
-- the refresh. The credit-burn gate ate the completion step.
--
-- Production evidence, 2026-12-07: Miramar's report f3a16a87
-- became refresh-due ~02:53 UTC; the 02:54 UTC tick claimed it
-- (refresh_claimed_at 02:54:02 UTC, the order listed under the
-- tick summary's "pending" — exactly the lane-reset branch's
-- mark) and returned HTTP 200 in 549 ms (claim + lane reset
-- only; no service call, no failure write). Fifty-three
-- minutes later refresh_attempted_at was still NULL, there was
-- no failure record and no new drawing — and no later tick
-- POSTs at all in pg_net's log. Nothing crashed and nothing
-- failed: the follow-up ticks simply never fired. (The finish
-- lane never had this bug: neither finishDue nor its mirror
-- carries a claim predicate, so an in-flight finish keeps
-- reading as work.)
--
-- The fix completes the mirror: the refresh lane now also
-- computes own_refresh_in_flight — isOwnRefreshInFlight as SQL
-- (lane marker present, no attempt outcome stamped since the
-- claim, and fresh progress inside FINISH_CLAIM_TTL_MS or the
-- just-reset shape) — and the three re-measure branches accept
-- it in place of a clear claim gate, exactly as the planner
-- accepts it via ignoreClaim. The credit protection is
-- unchanged: an idle system still reads false (the predicate
-- needs the tick's own lane marker, which only a claimed
-- refresh carries); a BROWSER session's claim has no lane
-- marker and is still respected for the full window; and the
-- moment an attempt lands — completion, failure, candidates,
-- unmeasurable — refresh_attempted_at is stamped after the
-- claim, the in-flight read ends, and the existing backoff
-- rules govern again, so there is no POST tail after a refresh
-- finishes and no early retry after one fails.
--
-- The pg_cron job is NOT altered here (same as 0093: the
-- replay database has no pg_cron); the job already consults
-- this function by name, so applying this migration is the
-- whole change. The function is CREATE OR REPLACE, so
-- re-applying 0093's definition would restore the stall.
--
-- tenant-audit: reviewed — the function takes no input, reads
-- only roof_report_orders and roof_drawings, and returns a
-- boolean; it exposes no row data. EXECUTE is granted only to
-- postgres (the pg_cron job owner), following 0093.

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
  -- finishDue (src/lib/server-finisher.ts) as strict booleans:
  -- finish_state keys the tick has not written yet read as NULL
  -- in SQL but as absent/falsy in the tick's parser, so every
  -- leaf is coalesced — an un-coalesced NULL inside the NOT
  -- clauses below would silently read as "not due" forever.
  finish_due_flags AS (
    SELECT
      (CASE WHEN c.finish_state->>'failures' ~ '^[0-9]+$'
            THEN (c.finish_state->>'failures')::integer
            ELSE 0 END) AS failures,
      coalesce(c.finish_state->'waiting_pick' = 'true'::jsonb, false)
        AS waiting_pick,
      (c.provider_reference IS NOT DISTINCT FROM
        c.finish_state->>'pick_job_id') AS pick_ref_matches,
      -- The pick wait (PICK_WAIT_MS, 1 hour) has expired. A
      -- missing or unparseable pick time counts as unexpired,
      -- the tick's Date.parse NaN branch. The regex is strict
      -- enough (real months/days/hours) that the cast beside it
      -- can only ever see a valid timestamp.
      coalesce(
        c.finish_state->>'pick_at' ~
          '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]'
        AND (c.finish_state->>'pick_at')::timestamptz
            <= now() - interval '1 hour',
        false) AS pick_expired,
      -- A terminal failure inside FINISH_RETRY_INTERVAL_MS
      -- (10 minutes) is backing off.
      coalesce(
        c.finish_state->>'failure_at' ~
          '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]'
        AND (c.finish_state->>'failure_at')::timestamptz
            > now() - interval '10 minutes',
        false) AS failure_backoff
    FROM finish_candidates c
  ),
  finish_work AS (
    SELECT 1
    FROM finish_due_flags f
    WHERE
      -- Orders at FINISH_MAX_FAILURES (3) loud failures wait
      -- for the owner's Retry.
      f.failures < 3
      -- Parked on a human building pick whose wait has not
      -- expired.
      AND NOT (f.waiting_pick AND f.pick_ref_matches
               AND NOT f.pick_expired)
      AND NOT f.failure_backoff
  ),
  -- Refresh lane candidates: the tick's own selection, least
  -- recently attempted first, capped at 5. The cap applies to
  -- orders before any drawing is read — an order whose drawing
  -- is missing or unreadable still consumes its slot, exactly
  -- as the tick's candidate loop sees it.
  refresh_orders AS (
    SELECT o.drawing_id, o.status, o.refresh_state,
           o.refresh_generation, o.refresh_measurement_version,
           o.refresh_attempted_at, o.refresh_claimed_at,
           o.finish_state, o.provider_reference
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
        AND coalesce(
              d.geometry->'pipeline'->>'drawing_ready' = 'false',
              false)
      ) AS deficient,
      (ro.refresh_attempted_at IS NOT NULL
        AND ro.refresh_attempted_at > now() - interval '6 hours'
      ) AS backoff_active,
      (ro.refresh_claimed_at IS NOT NULL
        AND ro.refresh_claimed_at > now() - interval '6 hours'
      ) AS claim_active,
      -- The tick's own in-flight refresh (isOwnRefreshInFlight,
      -- src/lib/server-finisher.ts), the predicate 0093 missed:
      -- the refresh lane marker only the tick writes (the
      -- browser engine never writes finish_state), no attempt
      -- outcome recorded since the claim was taken
      -- (refresh_attempted_at is stamped at completion, failure,
      -- candidates and unmeasurable outcomes, always after the
      -- claim), and either fresh progress — inside
      -- FINISH_CLAIM_TTL_MS (10 minutes), with the finish lane's
      -- strict-timestamp handling, a missing or unparseable time
      -- counting as not fresh — or the just-reset shape (no
      -- progress key written and no service job id yet).
      (ro.finish_state->>'lane' = 'refresh'
        AND (ro.refresh_attempted_at IS NULL
             OR (ro.refresh_claimed_at IS NOT NULL
                 AND ro.refresh_attempted_at <= ro.refresh_claimed_at))
        AND (coalesce(
               ro.finish_state->>'progress_at' ~
                 '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]'
               AND (ro.finish_state->>'progress_at')::timestamptz
                   > now() - interval '10 minutes',
               false)
             OR ((ro.finish_state->>'progress_key') IS NULL
                 AND coalesce(ro.provider_reference, '') = ''))
      ) AS own_refresh_in_flight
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
        -- never under another session's fresh claim — except
        -- the tick's own in-flight refresh, which must keep the
        -- ticks coming until it lands (0101).
        WHEN p.deficient THEN
          p.own_refresh_in_flight
            OR (NOT p.backoff_active AND NOT p.claim_active)
        WHEN p.refresh_state = 'awaiting_pipeline' THEN
          p.own_refresh_in_flight
            OR (NOT p.backoff_active AND NOT p.claim_active)
        -- Stale measurement version: a failed attempt inside
        -- the backoff waits; a stale generation redraws at
        -- once (the redraw lane is claim-free); otherwise the
        -- re-measure needs the claim gate clear or the tick's
        -- own refresh already in flight under that claim.
        WHEN greatest(p.provenance_version,
                      p.refresh_measurement_version) < 3 THEN
          NOT (p.refresh_state = 'failed' AND p.backoff_active)
          AND (p.refresh_generation < 2 OR NOT p.claim_active
               OR p.own_refresh_in_flight)
        -- Only the report generation moved: the cheap redraw.
        WHEN p.refresh_generation < 2 THEN true
        ELSE false
      END
  )
  SELECT EXISTS (SELECT 1 FROM finish_work)
      OR EXISTS (SELECT 1 FROM refresh_work);
$$;

COMMENT ON FUNCTION public.roof_finisher_work_pending() IS
  'Cheap in-Postgres mirror of the finisher tick''s due rules (finishDue + planReportRefresh + isOwnRefreshInFlight + the tick''s candidate caps). The roof-finisher-tick pg_cron job only POSTs the app when this returns true, so idle minutes never invoke the app. Mirrored constants: FINISH_MAX_FAILURES 3, FINISH_RETRY_INTERVAL_MS 10 min, PICK_WAIT_MS 1 h, FINISH_CLAIM_TTL_MS 10 min, MEASUREMENT_PIPELINE_VERSION 3, REPORT_PIPELINE_GENERATION 2, REFRESH_RETRY_INTERVAL_MS 6 h — change this function in the same PR as any of those.';

REVOKE ALL ON FUNCTION public.roof_finisher_work_pending() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.roof_finisher_work_pending() TO postgres;

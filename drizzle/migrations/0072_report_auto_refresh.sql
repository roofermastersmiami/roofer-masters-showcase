-- Report auto-refresh bookkeeping (Fredy, 2026-12-04).
-- Standing rule: when the measurement/drawing pipeline is fixed or
-- improved, existing reports must update THEMSELVES — the owner never
-- reruns a measurement by hand to get a corrected drawing/PDF, and an
-- owner hand-edited or reviewed drawing is never overwritten by an
-- automatic refresh.
--
-- The background engine (src/lib/auto-finish.ts + use-auto-finish)
-- sweeps finished reports and plans a refresh per report from these
-- columns plus the pipeline stamp inside each drawing's geometry:
--   refresh_generation           — the REPORT_PIPELINE_GENERATION the
--                                  report (drawing + PDF) was last
--                                  brought fully current under.
--   refresh_measurement_version  — the MEASUREMENT_PIPELINE_VERSION
--                                  the current drawing was produced
--                                  under, or probe-verified against.
--   refresh_state                — current | awaiting_pipeline |
--                                  kept_owner_edited | failed.
--                                  awaiting_pipeline = a re-measure
--                                  ran and the service could not yet
--                                  produce a better drawing; the
--                                  sweep retries it later on its own.
--   refresh_note                 — plain-language note shown on the
--                                  report card (e.g. why a drawing was
--                                  kept because it was hand-edited).
--   refresh_attempted_at         — last refresh attempt time; the
--                                  sweep backs off between attempts
--                                  so a not-yet-fixed pipeline is
--                                  retried later, never in a hot loop.
-- All columns are additive with defaults, so every pre-existing
-- report starts as a legacy (generation 0) report the sweep probes
-- once under the current pipeline version.
ALTER TABLE public.roof_report_orders ADD COLUMN IF NOT EXISTS refresh_generation integer NOT NULL DEFAULT 0;
ALTER TABLE public.roof_report_orders ADD COLUMN IF NOT EXISTS refresh_measurement_version integer NOT NULL DEFAULT 0;
ALTER TABLE public.roof_report_orders ADD COLUMN IF NOT EXISTS refresh_state text NOT NULL DEFAULT 'current';
ALTER TABLE public.roof_report_orders ADD COLUMN IF NOT EXISTS refresh_note text;
ALTER TABLE public.roof_report_orders ADD COLUMN IF NOT EXISTS refresh_attempted_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'roof_report_orders_refresh_state_check'
  ) THEN
    ALTER TABLE public.roof_report_orders
      ADD CONSTRAINT roof_report_orders_refresh_state_check
      CHECK (refresh_state IN ('current', 'awaiting_pipeline', 'kept_owner_edited', 'failed'));
  END IF;
END $$;

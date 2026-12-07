-- Google referee verdicts (measurement cross-check, migration 0099).
--
-- The benchmark of 2026-12-06 (google-solar-benchmark-20261206.md)
-- earned Google Building Insights one role: an independent REFEREE
-- on the service total check — flag-and-explain, never a geometry
-- source and never a totals oracle. When a measurement completes,
-- the server-side finisher fetches Building Insights once, compares
-- LIKE-FOR-LIKE pitched scope (Google's pitched-segment area vs the
-- drawing's pitched-plane area, plus dominant pitch), and stores
-- the verdict here. The confidence badge reads the verdict back as
-- an extra vote (src/lib/google-referee.ts); report views never
-- call Google.
--
-- Two tables:
--
--   * roof_referee_checks — one verdict per drawing revision
--     (drawing_id unique). A re-measurement saves a new revision,
--     which is what refreshes the verdict. Only the verdict, the
--     comparison deltas and Google's imagery stamp are stored —
--     never Google's segment dataset — and the app stops using a
--     verdict 30 days after fetched_at, per Google's terms
--     (re-download for ongoing use). Google NEVER overwrites a
--     stored measurement number; this table is a cache of an
--     opinion about one, keyed to the exact drawing it judged.
--
--   * roof_referee_usage — the free-tier guard: one row per month
--     (UTC) counting every Google HTTP call the referee made. The
--     Solar API has no adjustable daily cap, so staying inside the
--     free monthly allowance (10,000 Building Insights calls) is
--     enforced here, app-side: the referee checks the counter
--     before every call and hard-stops for the month at its cap
--     (default 2,000) rather than ever risking a charge. There is
--     deliberately no paid upgrade path anywhere in this design.
--
-- The verdict cache is also deliberately NOT part of the nightly
-- company data export (improvement #2): it is Google-derived,
-- expires by design after 30 days, and is re-created by the next
-- measurement — exporting it would warehouse exactly what the
-- terms and this design say not to warehouse.
--
-- RLS: verdicts are company-scoped for READS (a company member —
-- is_crm_company_member — sees their own company's rows; the badge
-- renders from the browser session). Writes happen only through
-- the service role (the finisher tick); authenticated gets SELECT
-- only. The usage counter is service-role only: no browser access
-- at all.
--
-- tenant-audit: reviewed — every policy is scoped by
-- is_crm_company_member(company_id) on the row's own company, the
-- only writer is the service-role finisher writing rows keyed to
-- the order it completed (company/property/order/drawing ids read
-- from that order's own row), and the usage table carries no
-- company data and no API-role grants.

CREATE TABLE IF NOT EXISTS public.roof_referee_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  property_id uuid REFERENCES public.crm_properties(id),
  order_id uuid REFERENCES public.roof_report_orders(id),
  drawing_id uuid NOT NULL REFERENCES public.roof_drawings(id),
  verdict text NOT NULL
    CHECK (verdict IN ('backs', 'flag', 'stale', 'unavailable')),
  delta_pct numeric,
  pitched_delta_pct numeric,
  total_delta_pct numeric,
  google_pitched_sqft numeric,
  google_low_slope_sqft numeric,
  google_total_sqft numeric,
  drawing_pitched_sqft numeric,
  drawing_low_slope_sqft numeric,
  drawing_total_sqft numeric,
  google_dominant_pitch_x12 numeric,
  drawing_dominant_pitch_x12 numeric,
  vote_source_area_sqft numeric,
  vote_drawing_area_sqft numeric,
  imagery_date date,
  imagery_quality text,
  explanation text NOT NULL DEFAULT '',
  fetched_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roof_referee_checks_drawing_uniq UNIQUE (drawing_id)
);

CREATE INDEX IF NOT EXISTS roof_referee_checks_company_drawing_idx
  ON public.roof_referee_checks (company_id, drawing_id);

CREATE TABLE IF NOT EXISTS public.roof_referee_usage (
  month text PRIMARY KEY,
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.roof_referee_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roof_referee_checks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.roof_referee_checks TO authenticated;
GRANT ALL ON TABLE public.roof_referee_checks TO service_role;

DROP POLICY IF EXISTS "Company members read own referee checks" ON public.roof_referee_checks;
CREATE POLICY "Company members read own referee checks" ON public.roof_referee_checks
  FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

ALTER TABLE public.roof_referee_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roof_referee_usage FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.roof_referee_usage TO service_role;

COMMENT ON TABLE public.roof_referee_checks IS
  'Google referee verdicts (migration 0099): one flag-and-explain cross-check per drawing revision — verdict (backs/flag/stale/unavailable), the comparison deltas and Google''s imagery stamp, with fetched_at. Never a measurement source: no number here ever overwrites a drawing or a report total, and verdicts stop being used 30 days after fetched_at (Google re-download terms).';
COMMENT ON TABLE public.roof_referee_usage IS
  'Google referee free-tier guard (migration 0099): one row per UTC month counting every Solar/Geocoding HTTP call the referee made. The referee checks this counter before every call and hard-stops at its monthly cap (default 2,000, far below the 10,000-call free allowance) — there is no paid upgrade path.';
COMMENT ON COLUMN public.roof_referee_checks.delta_pct IS
  'The vote the verdict casts into the confidence badge: signed percent difference, drawing vs Google, on the vote''s basis (pitched scope, or whole-roof totals when the flag was raised on scope). Null when the referee abstained (stale/unavailable).';

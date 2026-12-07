-- Storm Mode (migration 0110): bulk storm check-in email, a storm
-- map, and a canvassing list, built on the 0096 storm follow-ups.
--
-- 0096 deliberately shipped no sending service: the owner defined
-- the storm, the CRM flagged past customers + old leads in its ZIPs,
-- and each check-in went out as a draft in the owner's own apps.
-- Storm Mode adds the one-tap bulk check-in on the CRM's existing
-- SMTP transport (src/lib/smtp.server.ts), gated exactly the way
-- migration 0104 gated invoice email:
--
--   * Every bulk attempt is recorded in crm_storm_email_events —
--     one row per person per attempt: the storm, the follow-up, the
--     recipient, and the outcome ('sent', 'failed', 'skipped').
--   * A 'skipped' row is a deliberate outcome, not an error: when
--     the server's email isn't configured (the live state today),
--     the attempt is recorded as skipped with that reason, the
--     follow-up row STAYS 'pending', and nothing anywhere claims a
--     delivery. The owner can run the bulk action again once email
--     is switched on; only a genuinely sent email moves a follow-up
--     to 'sent' (stamped by the server function, channel 'email').
--   * There is no pg_cron tick and no *_work_pending() gate here:
--     unlike invoice reminders, a storm check-in is a single
--     owner-initiated action, not a schedule — nothing runs when
--     nobody taps the button, so an idle system costs nothing by
--     construction.
--
-- The map and the canvassing list need no schema: they read the
-- 0096 tables plus coordinates the CRM already holds in roof
-- drawings (roof_drawings.geometry -> geo_reference, per property).
-- Records without a drawing have no stored coordinates — the app
-- groups those by ZIP for canvassing and never invents a position.
--
-- RLS: the event log is company-scoped like 0104's — company
-- members read only their own company's rows; rows are written
-- only by service_role (the role-checked bulk-send server
-- function). No other role gets anything.
--
-- tenant-audit: reviewed — the only policy is scoped by
-- is_crm_company_member(company_id) on the row's own company for
-- SELECT; all writes go through service_role from the server
-- function after it verifies the caller's membership in the storm
-- event's company, and recipients come only from the flagged
-- customer/lead rows themselves, never from caller input.

CREATE TABLE IF NOT EXISTS public.crm_storm_email_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  storm_event_id uuid NOT NULL
    REFERENCES public.crm_storm_events(id) ON DELETE CASCADE,
  followup_id uuid NOT NULL
    REFERENCES public.crm_storm_followups(id) ON DELETE CASCADE,
  recipient text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  detail text NOT NULL DEFAULT '' CHECK (char_length(detail) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_storm_email_events_followup_idx
  ON public.crm_storm_email_events (followup_id, created_at DESC);
CREATE INDEX IF NOT EXISTS crm_storm_email_events_company_event_idx
  ON public.crm_storm_email_events (company_id, storm_event_id);

ALTER TABLE public.crm_storm_email_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_storm_email_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_storm_email_events FROM PUBLIC, anon;
GRANT SELECT ON public.crm_storm_email_events TO authenticated;
GRANT ALL ON public.crm_storm_email_events TO service_role;

DROP POLICY IF EXISTS "Company members read storm email events"
  ON public.crm_storm_email_events;
CREATE POLICY "Company members read storm email events"
  ON public.crm_storm_email_events FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

COMMENT ON TABLE public.crm_storm_email_events IS
  'Log of bulk storm check-in email attempts (Storm Mode, migration 0110): one row per follow-up per attempt with outcome sent/failed/skipped. A skipped row means the server email was not configured — the follow-up stays pending and no delivery is claimed. Written only by service_role; company members read their own company''s rows.';

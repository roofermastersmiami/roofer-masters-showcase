-- Neighbor Marketing (migration 0111): a one-tap same-street
-- campaign offered to the owner when a roof job is completed, plus
-- a printable one-page flyer for the same street.
--
-- How it works, honestly:
--
--   * The campaign is created for ONE completed job (roof_jobs).
--     Its recipients are derived on the server from records the
--     company already holds — past customers (crm_customers via
--     crm_properties) and leads (leads) whose stored address parses
--     to the same street as the completed job's address (the repo's
--     address parser, house number dropped, city must also match),
--     who have an email address on file. No neighbor data is bought,
--     scraped or invented; a household the CRM has no record of is
--     never a recipient. The job's own household is excluded.
--   * NOTHING auto-sends, ever. A campaign starts as 'draft' (the
--     owner is shown the recipient list/count and the message
--     preview). Only the owner's explicit approval moves it to
--     'approved' (approved_at stamped by the server function). The
--     send run refuses any campaign that is not 'approved'.
--   * Sending rides the CRM's existing SMTP transport
--     (src/lib/smtp.server.ts), gated exactly like storm mode
--     (0110) and invoice email (0104): every attempt is recorded in
--     crm_neighbor_email_events — one row per recipient per attempt
--     with outcome 'sent', 'failed' or 'skipped'. When the server's
--     email isn't configured (the live state today), attempts are
--     recorded 'skipped' with that reason, the campaign STAYS
--     'approved' so the owner can run it again once email is on,
--     and nothing anywhere claims a delivery. Only a run with at
--     least one genuinely sent email moves the campaign to
--     'completed'.
--   * There is no pg_cron tick: the campaign is a single
--     owner-initiated action, so an idle system costs nothing by
--     construction.
--   * The flyer needs no schema and no email: it is generated in
--     the browser from the company's name and the job's street.
--
-- RLS: both tables are company-scoped like 0110's — company members
-- read only their own company's rows; rows are written only by
-- service_role (the role-checked server functions). No other role
-- gets anything.
--
-- tenant-audit: reviewed — the only policies are scoped by
-- is_crm_company_member(company_id) on each row's own company for
-- SELECT; all writes go through service_role from the server
-- functions after they verify the caller's membership in the
-- campaign's company, and recipients come only from the company's
-- own customer/lead rows, never from caller input.

CREATE TABLE IF NOT EXISTS public.crm_neighbor_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  job_id uuid NOT NULL
    REFERENCES public.roof_jobs(id) ON DELETE CASCADE,
  street text NOT NULL DEFAULT '' CHECK (char_length(street) <= 200),
  city text NOT NULL DEFAULT '' CHECK (char_length(city) <= 120),
  subject text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 300),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
  recipient_count integer NOT NULL DEFAULT 0 CHECK (recipient_count >= 0),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'completed')),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'draft' OR approved_at IS NOT NULL),
  UNIQUE (job_id)
);

CREATE INDEX IF NOT EXISTS crm_neighbor_campaigns_company_idx
  ON public.crm_neighbor_campaigns (company_id, created_at DESC);

ALTER TABLE public.crm_neighbor_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_neighbor_campaigns FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_neighbor_campaigns FROM PUBLIC, anon;
GRANT SELECT ON public.crm_neighbor_campaigns TO authenticated;
GRANT ALL ON public.crm_neighbor_campaigns TO service_role;

DROP POLICY IF EXISTS "Company members read neighbor campaigns"
  ON public.crm_neighbor_campaigns;
CREATE POLICY "Company members read neighbor campaigns"
  ON public.crm_neighbor_campaigns FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

COMMENT ON TABLE public.crm_neighbor_campaigns IS
  'Owner-approved same-street neighbor campaigns for completed jobs (migration 0111): draft until the owner explicitly approves (approved_at stamped), sendable only while approved, completed only after a run with a genuinely sent email. Written only by service_role; company members read their own company''s rows.';

CREATE TABLE IF NOT EXISTS public.crm_neighbor_email_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL
    REFERENCES public.crm_neighbor_campaigns(id) ON DELETE CASCADE,
  customer_id uuid
    REFERENCES public.crm_customers(id) ON DELETE SET NULL,
  lead_id uuid
    REFERENCES public.leads(id) ON DELETE SET NULL,
  recipient text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  detail text NOT NULL DEFAULT '' CHECK (char_length(detail) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_neighbor_email_events_campaign_idx
  ON public.crm_neighbor_email_events (campaign_id, created_at DESC);
CREATE INDEX IF NOT EXISTS crm_neighbor_email_events_company_idx
  ON public.crm_neighbor_email_events (company_id, campaign_id);

ALTER TABLE public.crm_neighbor_email_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_neighbor_email_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_neighbor_email_events FROM PUBLIC, anon;
GRANT SELECT ON public.crm_neighbor_email_events TO authenticated;
GRANT ALL ON public.crm_neighbor_email_events TO service_role;

DROP POLICY IF EXISTS "Company members read neighbor email events"
  ON public.crm_neighbor_email_events;
CREATE POLICY "Company members read neighbor email events"
  ON public.crm_neighbor_email_events FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

COMMENT ON TABLE public.crm_neighbor_email_events IS
  'Log of neighbor campaign email attempts (migration 0111): one row per recipient per attempt with outcome sent/failed/skipped. A skipped row means the server email was not configured — the campaign stays approved and no delivery is claimed. Written only by service_role; company members read their own company''s rows.';

-- Storm follow-ups that create themselves (CRM improvement #6, migration 0096).
--
-- Fredy's wording: "After a storm passes an area where you've already
-- done work, the CRM flags those past customers for a roof-check
-- follow-up. In South Florida, the week after a storm is when roofs
-- get replaced — and you'd be first in line with people who already
-- know your work."
--
-- There is deliberately NO weather feed and NO automatic storm
-- detection here: the owner defines the storm (name + the date it
-- passed + the ZIP codes it hit) and the CRM flags, from data it
-- already holds, the people in those ZIPs — past customers
-- (crm_customers) with a property (crm_properties) in the area, plus
-- old leads (leads) whose address is in the area. The targeting rules
-- live in src/lib/storm-followups.ts and are pinned by tests.
--
-- Two additive tables carry the feature:
--
--   * crm_storm_events — one owner-defined storm per row: name, the
--     date it passed, and the ZIP list it hit. zips is a text array
--     of 5-digit ZIPs, validated in the app (parseStormZips).
--
--   * crm_storm_followups — one flagged person per row: the storm,
--     and either the customer or the lead they were flagged as (at
--     least one of the two; a customer flag also keeps the customer's
--     source lead id so the activity feed and lead sheet stay one
--     click away). status walks pending → sent (with sent_at and the
--     channel the owner used) or pending → dismissed. The row is the
--     record of the ask.
--
-- Dedupe is enforced here, not just in the app: the two partial
-- unique indexes below make it impossible to flag the same customer
-- or the same lead twice for the same storm, whatever path writes
-- the row — so nobody ever gets the same storm check-in twice.
--
-- Sending follows the CRM's established honest pattern (proposal
-- sharing, review requests): the CRM has no verified sending
-- service, so the dashboard opens the owner's own text/email app
-- with the check-in prefilled and the owner marks it sent — nothing
-- in this schema claims a delivery the CRM did not make.
--
-- RLS: both tables are company-scoped. A company member (office,
-- sales, production, owner/admin — is_crm_company_member) reads and
-- writes only their own company's rows; service_role keeps full
-- access for server-side work. No other role gets anything.
--
-- tenant-audit: reviewed — every policy is scoped by
-- is_crm_company_member(company_id) on the row's own company, the
-- browser writes go through the caller's RLS-checked session (no
-- service-role path exists for these tables), and the unique
-- indexes only ever compare ids within one storm event of one
-- company.

CREATE TABLE IF NOT EXISTS public.crm_storm_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  name text NOT NULL,
  storm_date date NOT NULL,
  zips text[] NOT NULL DEFAULT '{}'::text[],
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_storm_events_company_created_idx
  ON public.crm_storm_events (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.crm_storm_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  storm_event_id uuid NOT NULL REFERENCES public.crm_storm_events(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES public.crm_customers(id),
  lead_id uuid REFERENCES public.leads(id),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'dismissed')),
  channel text NOT NULL DEFAULT '',
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_storm_followups_person_check
    CHECK (customer_id IS NOT NULL OR lead_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS crm_storm_followups_event_customer_uniq
  ON public.crm_storm_followups (storm_event_id, customer_id)
  WHERE customer_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS crm_storm_followups_event_lead_uniq
  ON public.crm_storm_followups (storm_event_id, lead_id)
  WHERE lead_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS crm_storm_followups_company_event_idx
  ON public.crm_storm_followups (company_id, storm_event_id, status);

ALTER TABLE public.crm_storm_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_storm_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.crm_storm_events TO authenticated;
GRANT ALL ON TABLE public.crm_storm_events TO service_role;

DROP POLICY IF EXISTS "Company members manage own storm events" ON public.crm_storm_events;
CREATE POLICY "Company members manage own storm events" ON public.crm_storm_events
  FOR ALL TO authenticated
  USING (public.is_crm_company_member(company_id))
  WITH CHECK (public.is_crm_company_member(company_id));

ALTER TABLE public.crm_storm_followups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_storm_followups FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.crm_storm_followups TO authenticated;
GRANT ALL ON TABLE public.crm_storm_followups TO service_role;

DROP POLICY IF EXISTS "Company members manage own storm followups" ON public.crm_storm_followups;
CREATE POLICY "Company members manage own storm followups" ON public.crm_storm_followups
  FOR ALL TO authenticated
  USING (public.is_crm_company_member(company_id))
  WITH CHECK (public.is_crm_company_member(company_id));

COMMENT ON TABLE public.crm_storm_events IS
  'Owner-defined storms (CRM improvement #6): name, the date the storm passed, and the ZIP codes it hit. The owner defines the storm — there is no weather feed or automatic storm detection.';
COMMENT ON TABLE public.crm_storm_followups IS
  'One flagged person per storm (CRM improvement #6): a past customer or an old lead in the storm''s ZIPs, with the check-in state. status: pending → sent (sent_at + channel recorded when the owner marks it sent) or dismissed. The partial unique indexes guarantee nobody is flagged twice for the same storm.';
COMMENT ON COLUMN public.crm_storm_followups.lead_id IS
  'For a customer flag, the customer''s source lead (activity feed + lead sheet link); for a lead flag, the lead itself. At least one of customer_id / lead_id is always set.';

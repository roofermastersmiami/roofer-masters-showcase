-- Homeowner portal (migration 0109) — one tokenized link per JOB.
--
-- Fredy approved the options program on Dec 7, 2026 ("build this
-- options and remove docusign"); this is workstream 2. The existing
-- client portal (migration 0012) is per-LEAD and shows every job the
-- customer has; this portal is deliberately narrower: one link
-- resolves to exactly ONE job of ONE company, and everything behind
-- it (progress, schedule, photos, the job's proposal/contract and the
-- job's invoices) is filtered by the token-resolved job_id +
-- company_id in server functions (src/lib/homeowner-portal.functions.ts).
-- Client-supplied ids are never a scope source.
--
-- Token discipline mirrors proposal_shares (0002/0108) and the
-- invoice payment link: an unguessable uuid capability token, a
-- 90-day default expiry (the client-portal convention), and
-- revocation via revoked_at. Delivery is copy-link by the owner,
-- exactly how invoice links are shared today — no email is sent by
-- this feature, so nothing here touches the SMTP gate.
--
-- View tracking mirrors proposal_share_views (0108): every public
-- open appends a row to homeowner_portal_views and maintains
-- first/last/count counters on the link, surfaced to the owner in
-- the job view.
--
-- Payments are NOT re-implemented: the portal hands the homeowner to
-- the existing invoice payment link (crm_invoices.token) for any
-- balance. No new payment rail, no portal-side customer input.
--
-- tenant-audit: reviewed — both new tables are company-scoped: RLS
-- on and forced, SELECT only for authenticated members of the owning
-- company (is_crm_company_member) on the views table, member-only
-- management on the links table, no grants to anon, and all public
-- (token) access only through service_role server functions that
-- resolve the link by its capability token first and then filter
-- every read by that link's own job_id + company_id.

CREATE TABLE IF NOT EXISTS public.homeowner_portal_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.roof_jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '90 days'),
  revoked_at timestamptz,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  view_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS homeowner_portal_links_job_idx
  ON public.homeowner_portal_links (job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS homeowner_portal_links_company_idx
  ON public.homeowner_portal_links (company_id, created_at DESC);

ALTER TABLE public.homeowner_portal_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.homeowner_portal_links FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.homeowner_portal_links FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.homeowner_portal_links TO authenticated;
GRANT ALL ON public.homeowner_portal_links TO service_role;

DROP POLICY IF EXISTS "Company members manage homeowner portal links"
  ON public.homeowner_portal_links;
CREATE POLICY "Company members manage homeowner portal links"
  ON public.homeowner_portal_links FOR ALL TO authenticated
  USING (public.is_crm_company_member(company_id))
  WITH CHECK (public.is_crm_company_member(company_id));

CREATE TABLE IF NOT EXISTS public.homeowner_portal_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL REFERENCES public.homeowner_portal_links(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.roof_jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text
);

CREATE INDEX IF NOT EXISTS homeowner_portal_views_link_idx
  ON public.homeowner_portal_views (link_id, viewed_at DESC);
CREATE INDEX IF NOT EXISTS homeowner_portal_views_company_idx
  ON public.homeowner_portal_views (company_id, viewed_at DESC);

ALTER TABLE public.homeowner_portal_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.homeowner_portal_views FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.homeowner_portal_views FROM PUBLIC, anon;
GRANT SELECT ON public.homeowner_portal_views TO authenticated;
GRANT ALL ON public.homeowner_portal_views TO service_role;

DROP POLICY IF EXISTS "Company members read homeowner portal views"
  ON public.homeowner_portal_views;
CREATE POLICY "Company members read homeowner portal views"
  ON public.homeowner_portal_views FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

COMMENT ON TABLE public.homeowner_portal_links IS
  'Per-job homeowner portal capability links (migration 0109): one token resolves to exactly one job of one company; expiry 90 days, revocable; view counters mirror proposal_shares (0108).';
COMMENT ON TABLE public.homeowner_portal_views IS
  'Homeowner portal view events (migration 0109), mirroring proposal_share_views: appended only by service_role server functions after resolving the portal token.';

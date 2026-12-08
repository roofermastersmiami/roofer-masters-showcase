-- Security fix (migration 0120): site_content writes were gated on the
-- legacy GLOBAL 'admin' user role (migration 0000). Since migration 0100,
-- every self-serve CRM signup receives that global role
-- (create_crm_company_with_setup inserts user_roles 'admin' so the legacy
-- dashboard gate keeps working), which silently turned the website-content
-- editor gate into "any CRM customer can rewrite the public website copy".
-- Migration 0054 removed the same legacy policies from the tenant tables
-- but missed site_content.
--
-- Fix: site_content writes now require owner/admin membership of the
-- PLATFORM company (crm_companies.slug = 'roofer-masters') — the same
-- platform-owner gate as the Suggestions status writes (0116). Public
-- reads are unchanged: site_content stays world-readable by design (it is
-- the public website's copy, rendered without a login). Fredy's own access
-- is preserved — his company is the platform company and he is its owner,
-- so ContentEditor keeps working unchanged. Grants are untouched (the
-- INSERT/UPDATE privilege stays with authenticated; RLS now gates it
-- correctly) and DELETE remains denied to all client roles.
--
-- The same legacy-role pattern is swept off lead_messages: the three
-- migration-0000 policies ("Owner can view messages", "Owner can send
-- replies", "Owner can delete messages") and the two migration-0024 team
-- policies were already removed by migration 0065's dynamic policy sweep,
-- which replaced them with the company-scoped policies ("Company office
-- sales read lead messages" / "Company office sales reply to lead
-- messages"). The explicit drops below are a safeguard so the end state
-- never again depends on that dynamic sweep: after this migration the
-- 0065 company-scoped policies are the ONLY client policies on
-- lead_messages. No company-scoped DELETE policy is created: the app has
-- no client-side message delete (the chat inbox only reads and replies;
-- public chat flows run through service_role server functions), so
-- message deletion stays denied to every client role.
--
-- tenant-audit: reviewed — site_content reads stay public by design;
-- site_content writes are platform-owner only; lead_messages stays
-- company-scoped per 0065 with no client delete; service_role retains
-- full access; crm_subscription_plans is untouched (catalog reads are
-- the intended design, and it has no client write policies at all).

DROP POLICY IF EXISTS "Owner can add site content" ON public.site_content;
DROP POLICY IF EXISTS "Owner can edit site content" ON public.site_content;
-- Dropped too so the migration is safe to re-apply (the production
-- migration runner replays post-baseline migrations idempotently).
DROP POLICY IF EXISTS "Platform owner can add site content" ON public.site_content;
DROP POLICY IF EXISTS "Platform owner can edit site content" ON public.site_content;

CREATE POLICY "Platform owner can add site content" ON public.site_content
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

CREATE POLICY "Platform owner can edit site content" ON public.site_content
  FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

-- Safeguard drops (see header): on an in-order replay these policies are
-- already gone since migration 0065; IF EXISTS keeps this a no-op there
-- and a hard guarantee everywhere else.
DROP POLICY IF EXISTS "Owner can view messages" ON public.lead_messages;
DROP POLICY IF EXISTS "Owner can send replies" ON public.lead_messages;
DROP POLICY IF EXISTS "Owner can delete messages" ON public.lead_messages;
DROP POLICY IF EXISTS "Team messages read" ON public.lead_messages;
DROP POLICY IF EXISTS "Team messages reply" ON public.lead_messages;

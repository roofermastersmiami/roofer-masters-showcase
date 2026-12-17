-- tenant-audit: reviewed
-- Tenant isolation sweep (migration 0126, Stage BU): four customer-data
-- surfaces were still gated on the legacy GLOBAL user_roles instead of
-- company membership — the same defect migration 0120 fixed for
-- site_content and lead_messages. Root cause, unchanged since 0120:
-- create_crm_company_with_setup (0100, current definition 0107) inserts
-- a user_roles 'admin' row for EVERY company creator ("a company owner
-- is the workspace admin there"), has_any_role treats 'admin' as
-- satisfying any role list, and the team admin tools
-- (src/lib/team.functions.ts) grant the global office/sales/
-- production_manager roles to any confirmed user by email. A policy
-- that checks only a global role therefore reads "any tenant owner, and
-- anyone any tenant owner grants a global role to" — not "staff of the
-- company that owns the row". Migrations 0054/0065 swept the core
-- tenant tables but missed the three tables below (created 0036/0037),
-- and the two storage policies below were never company-checked at all.
--
-- 1. public.appointments — "CRM staff manage appointments"
--    (0036, FOR ALL, has_any_role office/sales/
--    production_manager) exposed every company's appointment book —
--    customer names, phones, emails and addresses — to every tenant
--    owner for read AND write. Appointments always belong to a company
--    through their lead (lead_id is NOT NULL), and the app already
--    resolves the company from the lead (src/lib/calendar-entries.ts),
--    so the replacement scopes through the lead exactly like the leads
--    staff policies: company admins (is_crm_company_admin covers
--    owner/admin memberships) or members holding office/sales/
--    production_manager in the lead's company. Public booking writes
--    run through service_role server functions and are unaffected.
--
-- 2. public.receptionist_logs — "CRM staff read receptionist logs"
--    (0036, SELECT, same global roles) exposed every company's AI
--    receptionist call/message logs the same way. Replaced with the
--    same lead-scoped staff read. Rows with no lead (lead_id is
--    nullable) become invisible to client roles: no client code reads
--    this table (only the receptionist service and the service_role
--    data export do), and an unlinked log has no company to scope to.
--
-- 3. public.pdf_sign_templates — "CRM staff manage PDF signing
--    templates" (0037, FOR ALL, has_any_role admin/office/
--    sales/production_manager) exposed every company's PDF signing
--    templates (file paths, field layouts, branding) to every tenant
--    owner. Templates carry no company_id; the codebase's ownership
--    model for them is "via members" (src/lib/data-export.ts
--    EXPORT_ENTITIES): a template belongs to its creator and is shared
--    with the creator's company colleagues. The replacement policies
--    implement exactly that: visible/updatable/deletable when the
--    caller is the creator or shares a company membership with the
--    creator; inserts must set created_by to the caller. No client
--    code uses this table today (only the service_role data export),
--    so nothing in the app changes behaviour for legitimate users.
--
-- 4. storage.objects "CRM staff read/upload/update/delete PDF
--    templates" (0037) — bucket 'roofing-proposals', flat path prefix
--    'pdf-templates/', gated on the same global roles. The path
--    carries NO company key, so no policy on this prefix can ever be
--    company-scoped; no client code references 'pdf-templates' paths
--    (template files, if the dormant template UI is revived, must use
--    company-keyed paths or server-issued URLs like the rest of the
--    product). All four policies are dropped: client access to the
--    prefix becomes deny-all, service_role is unaffected.
--
-- 5. storage.objects "Production manager roof report files" (0031,
--    FOR ALL, bucket 'roof-report', path prefix 'roof-report/', gated
--    only on the global production_manager role) — 0031's own comment
--    says the intent was "only company-owned roof report PDFs", but
--    the company check was never implemented. The company-scoped
--    policies added later already cover the prefix ("Company staff
--    read roof report files", "Company staff upload roof report
--    files", "Company admins update roof report files", "Company
--    admins delete roof report files"), so the global policy is
--    dropped. One deliberate narrowing: a production_manager who is
--    not a company admin loses direct client DELETE on report files
--    (deletes stay available to company admins, and service_role
--    flows are unaffected).
--
-- Deliberately NOT changed here (reviewed, platform-shared by design —
-- see src/lib/data-export.ts EXPORT_EXCLUSIONS): instant_roof_rates,
-- roof_cost_catalog and roof_cost_catalog_price_history are
-- platform-wide reference data with no company scope, and
-- crm_suggestions is a shared product-suggestions board (0116). Their
-- write gates still use the legacy global roles; that is an integrity
-- question for platform data (any tenant owner can edit the shared
-- catalog every company prices from), not a cross-tenant data leak,
-- and tightening it is a product decision tracked separately from this
-- sweep. get_available_slots stays as is: it returns only free/busy
-- slot times for the public booking calendar, never tenant data.
--
-- Grants are untouched everywhere below; RLS now gates correctly.
-- Fredy's own access is preserved: he is owner/admin of his company,
-- so every replacement predicate admits him exactly as before.
--
-- tenant-audit: reviewed — appointments and receptionist_logs are
-- company-scoped through their lead; pdf_sign_templates follow the
-- creator/company-colleague ownership model; the 'pdf-templates'
-- storage prefix and the unscoped roof-report storage policy are
-- removed (company-scoped roof-report policies remain); platform-shared
-- reference tables are unchanged by design; service_role retains full
-- access everywhere.

-- ---------------------------------------------------------------------------
-- 1. appointments
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "CRM staff manage appointments" ON public.appointments;
-- Dropped too so the migration is safe to re-apply (the production
-- migration runner replays post-baseline migrations idempotently).
DROP POLICY IF EXISTS "Company staff manage appointments" ON public.appointments;

CREATE POLICY "Company staff manage appointments" ON public.appointments
  FOR ALL TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.leads l
    WHERE l.id = appointments.lead_id
      AND (
        public.is_crm_company_admin(l.company_id)
        OR EXISTS (
          SELECT 1 FROM public.crm_company_memberships m
          WHERE m.company_id = l.company_id
            AND m.user_id = auth.uid()
            AND m.role = ANY (ARRAY[
              'office'::public.crm_company_role,
              'sales'::public.crm_company_role,
              'production_manager'::public.crm_company_role
            ])
        )
      )
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.leads l
    WHERE l.id = appointments.lead_id
      AND (
        public.is_crm_company_admin(l.company_id)
        OR EXISTS (
          SELECT 1 FROM public.crm_company_memberships m
          WHERE m.company_id = l.company_id
            AND m.user_id = auth.uid()
            AND m.role = ANY (ARRAY[
              'office'::public.crm_company_role,
              'sales'::public.crm_company_role,
              'production_manager'::public.crm_company_role
            ])
        )
      )
  ));

-- ---------------------------------------------------------------------------
-- 2. receptionist_logs
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "CRM staff read receptionist logs" ON public.receptionist_logs;
DROP POLICY IF EXISTS "Company staff read receptionist logs" ON public.receptionist_logs;

CREATE POLICY "Company staff read receptionist logs" ON public.receptionist_logs
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.leads l
    WHERE l.id = receptionist_logs.lead_id
      AND (
        public.is_crm_company_admin(l.company_id)
        OR EXISTS (
          SELECT 1 FROM public.crm_company_memberships m
          WHERE m.company_id = l.company_id
            AND m.user_id = auth.uid()
            AND m.role = ANY (ARRAY[
              'office'::public.crm_company_role,
              'sales'::public.crm_company_role,
              'production_manager'::public.crm_company_role
            ])
        )
      )
  ));

-- ---------------------------------------------------------------------------
-- 3. pdf_sign_templates (ownership: creator + creator's company colleagues)
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "CRM staff manage PDF signing templates" ON public.pdf_sign_templates;
DROP POLICY IF EXISTS "Company members read PDF sign templates" ON public.pdf_sign_templates;
DROP POLICY IF EXISTS "Company members create PDF sign templates" ON public.pdf_sign_templates;
DROP POLICY IF EXISTS "Company members update PDF sign templates" ON public.pdf_sign_templates;
DROP POLICY IF EXISTS "Company members delete PDF sign templates" ON public.pdf_sign_templates;

CREATE POLICY "Company members read PDF sign templates" ON public.pdf_sign_templates
  FOR SELECT TO authenticated
  USING (
    pdf_sign_templates.created_by = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.crm_company_memberships mine
      JOIN public.crm_company_memberships theirs
        ON theirs.company_id = mine.company_id
      WHERE mine.user_id = auth.uid()
        AND theirs.user_id = pdf_sign_templates.created_by
    )
  );

CREATE POLICY "Company members create PDF sign templates" ON public.pdf_sign_templates
  FOR INSERT TO authenticated
  WITH CHECK (pdf_sign_templates.created_by = auth.uid());

CREATE POLICY "Company members update PDF sign templates" ON public.pdf_sign_templates
  FOR UPDATE TO authenticated
  USING (
    pdf_sign_templates.created_by = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.crm_company_memberships mine
      JOIN public.crm_company_memberships theirs
        ON theirs.company_id = mine.company_id
      WHERE mine.user_id = auth.uid()
        AND theirs.user_id = pdf_sign_templates.created_by
    )
  )
  WITH CHECK (
    pdf_sign_templates.created_by = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.crm_company_memberships mine
      JOIN public.crm_company_memberships theirs
        ON theirs.company_id = mine.company_id
      WHERE mine.user_id = auth.uid()
        AND theirs.user_id = pdf_sign_templates.created_by
    )
  );

CREATE POLICY "Company members delete PDF sign templates" ON public.pdf_sign_templates
  FOR DELETE TO authenticated
  USING (
    pdf_sign_templates.created_by = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.crm_company_memberships mine
      JOIN public.crm_company_memberships theirs
        ON theirs.company_id = mine.company_id
      WHERE mine.user_id = auth.uid()
        AND theirs.user_id = pdf_sign_templates.created_by
    )
  );

-- ---------------------------------------------------------------------------
-- 4. storage: 'pdf-templates/' prefix has no company key — deny-all clients
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "CRM staff read PDF templates" ON storage.objects;
DROP POLICY IF EXISTS "CRM staff upload PDF templates" ON storage.objects;
DROP POLICY IF EXISTS "CRM staff update PDF templates" ON storage.objects;
DROP POLICY IF EXISTS "CRM staff delete PDF templates" ON storage.objects;

-- ---------------------------------------------------------------------------
-- 5. storage: unscoped production-manager roof-report policy — the
--    company-scoped roof-report policies already cover the prefix
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Production manager roof report files" ON storage.objects;

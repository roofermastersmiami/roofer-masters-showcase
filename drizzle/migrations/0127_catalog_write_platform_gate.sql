-- 0127: Gate writes on the shared pricing catalog (roof_cost_catalog,
-- roof_cost_catalog_price_history, instant_roof_rates, and the
-- record_catalog_price RPC) to the platform company.
--
-- DESIGN VERDICT (Stage BV, from the schema and its history): these
-- tables are platform reference data, NOT a per-company price book.
-- None of them carries a company_id or any ownership path, and none
-- ever has (0009, 0017, 0097). instant_roof_rates is keyed by a fixed
-- five-value category primary key, so per-company rows are not even
-- representable. Migration 0097 says it in its own header:
-- roof_cost_catalog "is platform reference data with no company_id
-- (it is excluded from the per-company export for exactly that
-- reason)", and src/lib/data-export.ts lists all three tables beside
-- site_content as "Platform-wide reference data with no company
-- scope". Per-company price customization exists by design one layer
-- up instead: proposal_templates (0074) is company-scoped and its
-- line items REFERENCE catalog rows by id, taking prices live from
-- the shared catalog, and roof_assemblies is company-scoped the same
-- way. Every read path selects the whole catalog unfiltered
-- (dashboard cost data, materials templates, assemblies, permitting,
-- proposal templates), and instant_roof_rates additionally feeds the
-- platform's PUBLIC website estimator (anon SELECT on enabled rows),
-- so a tenant edit would rewrite the public site's prices too.
--
-- The write policies below were the last of the legacy global-role
-- gates of the same family 0120 (site_content) and 0126 (tenant
-- tables) closed: "Owner cost catalog" (0017) and "Owner roof rates"
-- (0009) require has_role(auth.uid(), 'admin'), "Accounting cost
-- catalog" (0024) requires has_any_role(['accounting']), and every
-- self-serve company creator holds the global 'admin' role (0100 /
-- 0107) while has_any_role treats 'admin' as satisfying any role
-- list. Any tenant owner could therefore rewrite the materials and
-- rates catalog every other company's estimates read. Migration
-- 0126's header deferred exactly this fix as a separate product
-- decision; the evidence above is that decision: the catalog is
-- global, so writes move behind the same platform-company gate 0120
-- established for site_content.
--
-- What changes, per table:
--   roof_cost_catalog: the 0017 'admin' FOR ALL policy and the 0024
--     'accounting' FOR ALL policy are replaced by a read policy that
--     preserves today's readership exactly (global 'admin' role OR
--     the 'accounting' role) plus platform-gated INSERT / UPDATE /
--     DELETE policies.
--   roof_cost_catalog_price_history: the 0097 'admin' FOR ALL policy
--     is replaced the same way (its readership today is 'admin'
--     only; the read policy also admits 'accounting', matching the
--     catalog readership the price-watch UI already assumes — no
--     tenant loses a read they have today).
--   instant_roof_rates: the 0009 'admin' FOR ALL policy is replaced
--     by an authenticated read policy preserving today's readership
--     (global 'admin' role — owners see disabled rows too) plus
--     platform-gated INSERT / UPDATE / DELETE policies. The anon
--     "Public active roof rates" policy is NOT touched: the public
--     estimator keeps reading enabled rows exactly as before.
--   record_catalog_price: redefined with its internal gate changed
--     from has_role(auth.uid(), 'admin') to the same platform
--     predicate; body, grants, and return contract are unchanged.
--
-- One deliberate narrowing, stated plainly: the 0024 policy also let
-- a holder of the global 'accounting' role WRITE the catalog. After
-- this migration, write access belongs to admin members of the
-- platform company (slug 'roofer-masters'), the same predicate 0120
-- uses. A bookkeeper who is an admin member of the platform company
-- keeps full write access; a tenant's accounting holder keeps reads
-- and loses writes, which is the point of the gate.
--
-- Reads are otherwise unchanged, no data statements are included,
-- and no grants change. Fredy's access is preserved: as owner of the
-- platform company he satisfies is_crm_company_admin and keeps full
-- write access, proven by the two-company isolation matrix
-- (scripts/test-company-isolation-matrix.sql, Stage BV probes).
--
-- tenant-audit: reviewed — roof_cost_catalog,
-- roof_cost_catalog_price_history, and instant_roof_rates audited as
-- platform reference data (no company scope by design); writes are
-- platform-gated here, reads preserved. The per-company layers
-- (proposal_templates, roof_assemblies) are company-scoped already
-- and are not touched.

-- ---------------------------------------------------------------------
-- roof_cost_catalog
-- ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Owner cost catalog" ON public.roof_cost_catalog;
DROP POLICY IF EXISTS "Accounting cost catalog" ON public.roof_cost_catalog;
DROP POLICY IF EXISTS "Admins and accounting read the cost catalog" ON public.roof_cost_catalog;
DROP POLICY IF EXISTS "Platform admins add cost catalog items" ON public.roof_cost_catalog;
DROP POLICY IF EXISTS "Platform admins edit cost catalog items" ON public.roof_cost_catalog;
DROP POLICY IF EXISTS "Platform admins delete cost catalog items" ON public.roof_cost_catalog;

-- Reads preserved exactly: the union of the two legacy policies.
CREATE POLICY "Admins and accounting read the cost catalog"
  ON public.roof_cost_catalog
  FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_any_role(auth.uid(), ARRAY['accounting']::public.app_role[])
  );

CREATE POLICY "Platform admins add cost catalog items"
  ON public.roof_cost_catalog
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

CREATE POLICY "Platform admins edit cost catalog items"
  ON public.roof_cost_catalog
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

CREATE POLICY "Platform admins delete cost catalog items"
  ON public.roof_cost_catalog
  FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

-- ---------------------------------------------------------------------
-- roof_cost_catalog_price_history
-- ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Owner catalog price history" ON public.roof_cost_catalog_price_history;
DROP POLICY IF EXISTS "Admins and accounting read catalog price history" ON public.roof_cost_catalog_price_history;
DROP POLICY IF EXISTS "Platform admins add catalog price history" ON public.roof_cost_catalog_price_history;
DROP POLICY IF EXISTS "Platform admins edit catalog price history" ON public.roof_cost_catalog_price_history;
DROP POLICY IF EXISTS "Platform admins delete catalog price history" ON public.roof_cost_catalog_price_history;

CREATE POLICY "Admins and accounting read catalog price history"
  ON public.roof_cost_catalog_price_history
  FOR SELECT TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_any_role(auth.uid(), ARRAY['accounting']::public.app_role[])
  );

CREATE POLICY "Platform admins add catalog price history"
  ON public.roof_cost_catalog_price_history
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

CREATE POLICY "Platform admins edit catalog price history"
  ON public.roof_cost_catalog_price_history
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

CREATE POLICY "Platform admins delete catalog price history"
  ON public.roof_cost_catalog_price_history
  FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

-- ---------------------------------------------------------------------
-- instant_roof_rates ("Public active roof rates" is NOT touched)
-- ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Owner roof rates" ON public.instant_roof_rates;
DROP POLICY IF EXISTS "Admins read instant roof rates" ON public.instant_roof_rates;
DROP POLICY IF EXISTS "Platform admins add instant roof rates" ON public.instant_roof_rates;
DROP POLICY IF EXISTS "Platform admins edit instant roof rates" ON public.instant_roof_rates;
DROP POLICY IF EXISTS "Platform admins delete instant roof rates" ON public.instant_roof_rates;

-- Reads preserved: today's authenticated readership is the global
-- 'admin' role (the legacy FOR ALL policy), which sees disabled
-- rows too; the anon policy below it stays as migration 0009 left it.
CREATE POLICY "Admins read instant roof rates"
  ON public.instant_roof_rates
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Platform admins add instant roof rates"
  ON public.instant_roof_rates
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

CREATE POLICY "Platform admins edit instant roof rates"
  ON public.instant_roof_rates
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

CREATE POLICY "Platform admins delete instant roof rates"
  ON public.instant_roof_rates
  FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ));

-- ---------------------------------------------------------------------
-- record_catalog_price: same body, platform gate (was: global
-- 'admin' role, which every tenant creator holds).
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_catalog_price(
  p_catalog_item_id uuid,
  p_unit_cents integer,
  p_source text DEFAULT '',
  p_mark_verified boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entry_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_companies c
    WHERE c.slug = 'roofer-masters'
      AND public.is_crm_company_admin(c.id)
  ) THEN
    RAISE EXCEPTION 'Platform owner access required';
  END IF;
  IF p_unit_cents IS NULL OR p_unit_cents < 0 THEN
    RAISE EXCEPTION 'A price of zero or more is required';
  END IF;

  INSERT INTO public.roof_cost_catalog_price_history
    (catalog_item_id, unit_cents, source, entered_by)
  VALUES
    (p_catalog_item_id, p_unit_cents, coalesce(p_source, ''), auth.uid())
  RETURNING id INTO v_entry_id;

  UPDATE public.roof_cost_catalog
  SET unit_cents = p_unit_cents,
      price_verified_at = CASE WHEN p_mark_verified THEN now() ELSE price_verified_at END
  WHERE id = p_catalog_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catalog item not found';
  END IF;

  RETURN v_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_catalog_price(uuid, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_catalog_price(uuid, integer, text, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.record_catalog_price(uuid, integer, text, boolean) IS
  'Records one supplier price check for a shared catalog item: appends the history row and moves the catalog price (optionally stamping it verified). Writes are gated to admin members of the platform company (0127).';

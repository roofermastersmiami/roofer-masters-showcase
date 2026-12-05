-- Proposal templates → roof assembly chaining (Fredy, 2026-12-04).
-- A proposal template may name ONE roof assembly (assembly_id). When it
-- does, the proposal's material stack comes FROM the assembly: the fill
-- contract (fillProposalFromTemplate in src/lib/proposal-templates.ts)
-- resolves the assembly's bill of materials as the template's materials
-- section, priced live from roof_cost_catalog, while the template keeps
-- its own scope/terms sections around the inherited stack. Editing the
-- assembly therefore updates every template that references it — permit,
-- proposal and material order keep deriving from the one stack
-- definition (0084) instead of three copies that can drift.
--
-- Templates without an assembly are untouched and fill exactly as
-- before. No existing template row is rewritten by this migration: the
-- column starts NULL for all 15 seeded templates, and linking is an
-- owner action in the Proposal templates editor. (A seed comparison at
-- build time found NO seeded template whose priced stack matches a
-- seeded assembly exactly — the assemblies were authored as permit
-- statements with deliberately different factors, e.g. sealant fixed-4
-- vs per-square — so none is auto-linked here.)
--
-- Same-company integrity: permit applications enforce it in
-- permitting.functions.ts (assertAssemblyBelongsToCompany) because they
-- are written through server functions. Proposal templates are written
-- from the browser under RLS (0074), so the same rule is enforced here
-- at the database with a guard trigger: assembly_id must reference an
-- assembly owned by the template's own company. The single-column FK
-- carries ON DELETE SET NULL, mirroring roof_permit_applications
-- .assembly_id (0084): deleting an assembly unlinks its templates
-- instead of deleting them.
--
-- tenant-audit: reviewed — the new column references company-owned
-- roof_assemblies; proposal_templates RLS (company admins via
-- is_crm_company_admin) is unchanged, and the guard trigger enforces
-- the cross-table same-company rule RLS cannot express.

-- Re-runnable like every post-baseline migration.
ALTER TABLE public.proposal_templates
  ADD COLUMN IF NOT EXISTS assembly_id uuid
    REFERENCES public.roof_assemblies(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS proposal_templates_assembly_idx
  ON public.proposal_templates(assembly_id);

CREATE OR REPLACE FUNCTION public.proposal_template_assembly_company_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.assembly_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.roof_assemblies a
    WHERE a.id = NEW.assembly_id
      AND a.company_id = NEW.company_id
  ) THEN
    RAISE EXCEPTION 'A proposal template can only use a roof assembly belonging to its own company.';
  END IF;
  RETURN NEW;
END;
$$;

-- Trigger-only function: not an RPC. Same hardening as 0069/0079.
REVOKE ALL ON FUNCTION public.proposal_template_assembly_company_guard()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS proposal_templates_assembly_company_guard
  ON public.proposal_templates;
CREATE TRIGGER proposal_templates_assembly_company_guard
  BEFORE INSERT OR UPDATE OF assembly_id, company_id
  ON public.proposal_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.proposal_template_assembly_company_guard();

COMMENT ON COLUMN public.proposal_templates.assembly_id IS
  'Optional roof assembly this template takes its material stack from. When set, fillProposalFromTemplate prices the assembly''s bill of materials as the proposal''s materials section and the template''s own sections supply scope wording and terms. NULL = the template''s own line items are the stack (the pre-0087 behaviour).';

-- tenant-audit: reviewed
-- Company-keyed branding (0124): crm_company_branding gains the
-- company_id every branding reader and writer already uses.
--
-- Migration 0038 keyed this table by owner_user_id ("the account
-- boundary until company membership/tenant relationships are
-- introduced"). The membership foundation landed in 0039, and the
-- code has keyed branding by company ever since: the CRM shell reads
-- crm_company_branding with .eq("company_id", ...) and upserts with
-- onConflict "company_id", the customer-facing loader
-- (company-branding.server.ts), the report finisher and the review
-- request all read on company_id, the nightly export fetches the
-- table by company_id, and logo objects live under a
-- <company_id>/ prefix in the crm-company-branding bucket. The
-- generated types describe the live database, where company_id was
-- added by hand as the primary key and owner_user_id no longer
-- exists (see scripts/establish-production-migration-baseline.mjs).
-- Only a database built from these migrations lacks the column, so
-- there the shell's branding read fails, the shell reports its
-- load-failed state, and no branding loads or saves.
--
-- This migration brings the schema to the code. It is safe on both
-- database shapes and loses no data:
--   * company_id / updated_by are added only when missing.
--   * The backfill only fills rows whose company_id is still NULL,
--     resolving the company from the row owner's memberships: the
--     company they own when they own exactly one, otherwise their
--     only membership. Rows that resolve ambiguously keep NULL and
--     stay dormant; no row is deleted and no value is overwritten.
--   * If two rows resolve to the same company, the most recently
--     updated one keeps the link and the older row's company_id
--     returns to NULL (its values are preserved), so the
--     one-row-per-company unique constraint the shell's upsert
--     relies on can always be added.
--   * Where owner_user_id still exists (the migration-built shape),
--     it gains DEFAULT auth.uid(): the shell's company-keyed upsert
--     never sends owner_user_id, and the default satisfies the
--     legacy primary key on insert with the acting user's id.
--   * Policies move to the membership boundary 0039 established:
--     company members read their company's branding; owner/admin
--     members write it. The legacy account-owner policies are
--     replaced, not widened — left in place they would let any
--     account holder write a row carrying another company's id,
--     because permissive policies are OR-ed and the owner check
--     would pass on the defaulted owner_user_id.
--   * Storage gains company-folder policies next to the legacy
--     owner-folder ones: members read their company's logos and
--     owner/admin members write them, matching the <company_id>/
--     paths the shell uploads to. Legacy <owner_user_id>/ objects
--     stay reachable by their owner exactly as before.

ALTER TABLE public.crm_company_branding
  ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES public.crm_companies(id) ON DELETE CASCADE;

ALTER TABLE public.crm_company_branding
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES auth.users(id);

DO $branding_backfill$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'crm_company_branding'
      AND column_name = 'owner_user_id'
  ) THEN
    -- The company the row's owner owns, when they own exactly one.
    UPDATE public.crm_company_branding b
    SET company_id = (
      SELECT m.company_id
      FROM public.crm_company_memberships m
      WHERE m.user_id = b.owner_user_id AND m.role = 'owner'
      LIMIT 1
    )
    WHERE b.company_id IS NULL
      AND b.owner_user_id IS NOT NULL
      AND (
        SELECT count(*)
        FROM public.crm_company_memberships m
        WHERE m.user_id = b.owner_user_id AND m.role = 'owner'
      ) = 1;

    -- Otherwise the owner's only membership, when they have just one.
    UPDATE public.crm_company_branding b
    SET company_id = (
      SELECT m.company_id
      FROM public.crm_company_memberships m
      WHERE m.user_id = b.owner_user_id
      LIMIT 1
    )
    WHERE b.company_id IS NULL
      AND b.owner_user_id IS NOT NULL
      AND (
        SELECT count(*)
        FROM public.crm_company_memberships m
        WHERE m.user_id = b.owner_user_id
      ) = 1;

    -- The legacy primary key must not block the company-keyed
    -- upsert: the acting user becomes the row's account owner.
    ALTER TABLE public.crm_company_branding
      ALTER COLUMN owner_user_id SET DEFAULT auth.uid();
  END IF;
END
$branding_backfill$;

-- One linked row per company: the newest update keeps the link.
UPDATE public.crm_company_branding b
SET company_id = NULL
WHERE b.company_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM public.crm_company_branding newer
    WHERE newer.company_id = b.company_id
      AND (
        newer.updated_at > b.updated_at
        OR (newer.updated_at = b.updated_at AND newer.ctid > b.ctid)
      )
  );

DO $branding_unique$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_attribute a
      ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    WHERE i.indrelid = 'public.crm_company_branding'::regclass
      AND i.indisunique
      AND i.indnatts = 1
      AND a.attname = 'company_id'
  ) THEN
    ALTER TABLE public.crm_company_branding
      ADD CONSTRAINT crm_company_branding_company_id_key UNIQUE (company_id);
  END IF;
END
$branding_unique$;

DROP POLICY IF EXISTS "Account owners read their company branding" ON public.crm_company_branding;
DROP POLICY IF EXISTS "Account owners create their company branding" ON public.crm_company_branding;
DROP POLICY IF EXISTS "Account owners update their company branding" ON public.crm_company_branding;
DROP POLICY IF EXISTS "Company members read company branding" ON public.crm_company_branding;
DROP POLICY IF EXISTS "Company admins create company branding" ON public.crm_company_branding;
DROP POLICY IF EXISTS "Company admins update company branding" ON public.crm_company_branding;

CREATE POLICY "Company members read company branding"
ON public.crm_company_branding FOR SELECT TO authenticated
USING (public.is_crm_company_member(company_id));

CREATE POLICY "Company admins create company branding"
ON public.crm_company_branding FOR INSERT TO authenticated
WITH CHECK (public.is_crm_company_admin(company_id));

CREATE POLICY "Company admins update company branding"
ON public.crm_company_branding FOR UPDATE TO authenticated
USING (public.is_crm_company_admin(company_id))
WITH CHECK (public.is_crm_company_admin(company_id));

DROP POLICY IF EXISTS "Company members read company logos" ON storage.objects;
DROP POLICY IF EXISTS "Company admins upload company logos" ON storage.objects;
DROP POLICY IF EXISTS "Company admins update company logos" ON storage.objects;
DROP POLICY IF EXISTS "Company admins delete company logos" ON storage.objects;

CREATE POLICY "Company members read company logos"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'crm-company-branding'
  AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.company_id::text = (storage.foldername(name))[1]
      AND m.user_id = auth.uid()
  )
);

CREATE POLICY "Company admins upload company logos"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'crm-company-branding'
  AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.company_id::text = (storage.foldername(name))[1]
      AND m.user_id = auth.uid()
      AND m.role IN ('owner', 'admin')
  )
);

CREATE POLICY "Company admins update company logos"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'crm-company-branding'
  AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.company_id::text = (storage.foldername(name))[1]
      AND m.user_id = auth.uid()
      AND m.role IN ('owner', 'admin')
  )
)
WITH CHECK (
  bucket_id = 'crm-company-branding'
  AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.company_id::text = (storage.foldername(name))[1]
      AND m.user_id = auth.uid()
      AND m.role IN ('owner', 'admin')
  )
);

CREATE POLICY "Company admins delete company logos"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'crm-company-branding'
  AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.company_id::text = (storage.foldername(name))[1]
      AND m.user_id = auth.uid()
      AND m.role IN ('owner', 'admin')
  )
);

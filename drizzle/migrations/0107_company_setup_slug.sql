-- Self-serve signup fix: create_crm_company_with_setup (0100) inserts into
-- crm_companies with only (name, created_by), but the live tenant schema —
-- which predates the drizzle sequence (Lovable-managed) — carries
-- crm_companies.slug as NOT NULL with no default and no trigger. Every fresh
-- signup therefore died at the company insert with
--   null value in column "slug" of relation "crm_companies"
-- and no new roofer could finish onboarding. Companies created before the
-- RPC existed (including the original business) already have slugs and are
-- untouched by everything below.
--
-- What this migration does:
--   * records the slug column in the drizzle sequence
--     (ADD COLUMN IF NOT EXISTS — a no-op on the live database, where the
--     column already exists) and backfills any company whose slug is
--     missing or blank, deriving it from the company name plus a suffix
--     taken from the company's own id;
--   * replaces create_crm_company_with_setup so it generates the slug
--     itself, from the company name plus a suffix taken from the new
--     company's own id — two signups with the same company name can never
--     collide, whether or not the live slug column carries a uniqueness
--     constraint. The signature, return shape and every other write
--     (owner membership, profile, Pro/trialing subscription, onboarding
--     step, legacy owner role) are exactly as 0100 defined them;
--   * belt-and-braces: a BEFORE INSERT trigger fills slug on any insert
--     path that omits it — the legacy create_crm_company RPC (0039) has
--     the same latent gap — and the column is set NOT NULL so the recorded
--     schema matches the live one. The trigger only ever fills a null or
--     blank slug; a supplied slug is never rewritten, and existing rows
--     are never touched by it.
--
-- Audit of every other NOT NULL column the RPC writes (0039/0100/0000
-- definitions, cross-checked against the generated client types): slug was
-- the only gap. crm_companies id/created_at/updated_at, memberships
-- id/created_at, profiles created_at/updated_at, subscriptions
-- created_at/updated_at (period columns are nullable), onboarding steps
-- completed_at and user_roles id all carry defaults, and every remaining
-- NOT NULL column is supplied by the function.
--
-- No uniqueness constraint is added on slug: the live column may already
-- carry one (unknowable from the repo), and an id-derived suffix makes
-- collisions impossible in practice without risking a publish-time failure
-- on pre-existing rows.
--
-- tenant-audit: reviewed — the one SECURITY DEFINER function here is the
-- 0100 signup RPC with an unchanged body apart from the company insert: it
-- still derives the actor only from auth.uid(), still refuses accounts
-- that already hold a membership, and still writes only rows keyed to the
-- company it creates in the same transaction for that same uid. The slug
-- helper is a pure IMMUTABLE function of (name, id) with no data access.
-- The trigger function is trigger-only and revoked from every API role,
-- same hardening as 0069/0088. EXECUTE on the RPC stays revoked from
-- PUBLIC/anon, as 0100 left it.

-- ---------------------------------------------------------------------------
-- Slug generator: lowercase name, non-alphanumeric runs collapsed to single
-- dashes, trimmed, capped at 48 chars, plus '-' and the first 8 hex chars
-- of the seed id. A name with no slug-able characters falls back to
-- 'company'. Deterministic in (name, seed); the seed is always the
-- company's own id, so generated slugs are unique per company.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_crm_company_slug(
  p_name text,
  p_seed uuid
)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN base = '' THEN 'company' ELSE base END
    || '-' || substr(replace(p_seed::text, '-', ''), 1, 8)
  FROM (
    SELECT btrim(
      substr(
        regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g'),
        1, 48
      ),
      '-'
    ) AS base
  ) AS slug_parts;
$$;

REVOKE ALL ON FUNCTION public.generate_crm_company_slug(text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_crm_company_slug(text, uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Record the live slug column in the drizzle sequence and backfill any
-- company that has no usable slug. On the live database the ADD COLUMN is
-- a no-op and the UPDATE touches only rows with a null/blank slug (none
-- are expected — every live company was created through the path that
-- required one); existing slugs are never rewritten.
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_companies ADD COLUMN IF NOT EXISTS slug text;

UPDATE public.crm_companies
SET slug = public.generate_crm_company_slug(name, id)
WHERE slug IS NULL OR btrim(slug) = '';

ALTER TABLE public.crm_companies ALTER COLUMN slug SET NOT NULL;

-- ---------------------------------------------------------------------------
-- Belt-and-braces: fill slug on ANY insert that omits it, so no present or
-- future insert path (the 0039 legacy RPC included) can recreate the
-- not-null failure. A supplied slug is left exactly as given.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crm_companies_fill_slug()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.slug IS NULL OR btrim(NEW.slug) = '' THEN
    NEW.slug := public.generate_crm_company_slug(
      NEW.name, coalesce(NEW.id, gen_random_uuid())
    );
  END IF;
  RETURN NEW;
END;
$$;

-- Trigger-only function: not an RPC. Same hardening as 0069/0088.
REVOKE ALL ON FUNCTION public.crm_companies_fill_slug()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS crm_companies_fill_slug ON public.crm_companies;
CREATE TRIGGER crm_companies_fill_slug
  BEFORE INSERT ON public.crm_companies
  FOR EACH ROW EXECUTE FUNCTION public.crm_companies_fill_slug();

-- ---------------------------------------------------------------------------
-- The signup RPC, identical to 0100 except that the company insert now
-- supplies the id it generated and the slug derived from it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_crm_company_with_setup(
  p_name text,
  p_phone text,
  p_service_area text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  company_uuid uuid;
  normalized_name text := btrim(coalesce(p_name, ''));
  normalized_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  normalized_area text := nullif(btrim(coalesce(p_service_area, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF char_length(normalized_name) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION 'Company name must be between 2 and 120 characters';
  END IF;
  IF normalized_phone IS NOT NULL AND char_length(normalized_phone) > 40 THEN
    RAISE EXCEPTION 'Company phone must be 40 characters or fewer';
  END IF;
  IF normalized_area IS NOT NULL AND char_length(normalized_area) > 160 THEN
    RAISE EXCEPTION 'Service area must be 160 characters or fewer';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.crm_company_memberships WHERE user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'This account already has a company workspace';
  END IF;

  company_uuid := gen_random_uuid();

  INSERT INTO public.crm_companies(id, name, slug, created_by)
  VALUES (
    company_uuid,
    normalized_name,
    public.generate_crm_company_slug(normalized_name, company_uuid),
    auth.uid()
  );

  INSERT INTO public.crm_company_memberships(company_id, user_id, role)
  VALUES (company_uuid, auth.uid(), 'owner');

  INSERT INTO public.crm_company_profiles(company_id, phone, service_area)
  VALUES (company_uuid, normalized_phone, normalized_area);

  -- Default trial: Pro plan, 30 days, and billing is not live — the trial
  -- ending never starts a charge; it only changes what the billing page says.
  INSERT INTO public.crm_company_subscriptions(
    company_id, plan_id, status, trial_ends_at
  )
  VALUES (company_uuid, 'pro', 'trialing', now() + interval '30 days');

  IF normalized_phone IS NOT NULL AND normalized_area IS NOT NULL THEN
    INSERT INTO public.crm_company_onboarding_steps(company_id, step_key)
    VALUES (company_uuid, 'company_details');
  END IF;

  -- The dashboard gate still reads the legacy role table; a company owner is
  -- the workspace admin there, exactly like the original business owner.
  INSERT INTO public.user_roles(user_id, role)
  VALUES (auth.uid(), 'admin')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN company_uuid;
END;
$$;

REVOKE ALL ON FUNCTION public.create_crm_company_with_setup(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_crm_company_with_setup(text, text, text)
  TO authenticated, service_role;

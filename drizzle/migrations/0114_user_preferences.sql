-- User Preferences (migration 0114): per-user CRM preferences,
-- starting with the interface language for the bilingual UI
-- (Options program WS5).
--
-- How it works, honestly:
--
--   * One row per signed-in user (user_id is the primary key and
--     references auth.users). The row holds the user's OWN choices
--     about how the CRM renders for them — today just ui_language
--     ('en' or 'es'); the column set can grow additively later.
--   * The preference is the user's alone: RLS lets a signed-in user
--     read and write ONLY their own row (user_id = auth.uid() on
--     every policy, WITH CHECK included, so a row can never be
--     written under someone else's id). No company scoping applies
--     because the preference follows the person, not a workspace —
--     the same person sees their chosen language in every company
--     they belong to.
--   * Switching language changes only how the interface renders.
--     It never touches business data, and it is fully independent
--     of the per-document language on proposals and invoices
--     (migration 0098): a user can run the CRM in Spanish while a
--     proposal prints in English, or the other way around.
--   * English is the default and the fallback: a user with no row
--     (or a row written before this migration) gets English,
--     byte-for-byte the interface the product has always shown.
--   * No pg_cron, no triggers, no server cost at idle: the row is
--     read once when the CRM shell loads and written only when the
--     user flips the toggle.
--
-- tenant-audit: reviewed — every policy is pinned to the caller's
-- own auth.uid(); there is no company or role surface to leak
-- across, and service_role keeps full access for support tooling.

CREATE TABLE IF NOT EXISTS public.crm_user_preferences (
  user_id uuid PRIMARY KEY
    REFERENCES auth.users(id) ON DELETE CASCADE,
  ui_language text NOT NULL DEFAULT 'en'
    CHECK (ui_language IN ('en', 'es')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crm_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_user_preferences FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_user_preferences FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.crm_user_preferences TO authenticated;
GRANT ALL ON public.crm_user_preferences TO service_role;

DROP POLICY IF EXISTS "Users read their own preferences"
  ON public.crm_user_preferences;
CREATE POLICY "Users read their own preferences"
  ON public.crm_user_preferences FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users create their own preferences"
  ON public.crm_user_preferences;
CREATE POLICY "Users create their own preferences"
  ON public.crm_user_preferences FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users update their own preferences"
  ON public.crm_user_preferences;
CREATE POLICY "Users update their own preferences"
  ON public.crm_user_preferences FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

COMMENT ON TABLE public.crm_user_preferences IS
  'Per-user CRM preferences (migration 0114): one row per auth user holding their own interface choices — ui_language en/es for the bilingual UI. Own-row RLS only (user_id = auth.uid()); independent of the per-document language (0098) and of all company data.';

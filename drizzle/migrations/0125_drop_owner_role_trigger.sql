-- tenant-audit: reviewed
-- Drop the bootstrap owner-role trigger (0125): migration 0000 installed
-- a trigger on auth.users that grants the global 'admin' role to any
-- account whose email is one hard-coded personal address once the email
-- is confirmed. That was a bootstrap shortcut for the original owner's
-- first sign-in, and it is wrong for the product this database now backs:
--
--   * The grant is keyed on an email string, so the address alone — on
--     any database built from these migrations, including every future
--     tenant's staging copy — silently mints a global admin.
--   * It is redundant. The supported signup path grants every role
--     itself: create_crm_company_with_setup (0100, current definition
--     0107) inserts the caller's crm_company_memberships row with role
--     'owner' and the legacy public.user_roles row with role 'admin'
--     ("a company owner is the workspace admin there"), so a new user
--     who signs up, confirms, and creates their company ends with
--     exactly the roles they should have, with no trigger involved.
--   * Nothing else calls grant_owner_role(): the only other reference
--     is 0022's REVOKE EXECUTE lockdown, which becomes a no-op history
--     entry once the function is gone.
--
-- This migration removes the trigger and its function only. It deletes
-- no rows and rewrites no data: every existing public.user_roles row —
-- including the original owner's — stays exactly as it is, and has_role
-- keeps reading the table the signup RPC maintains.

DROP TRIGGER IF EXISTS on_auth_user_owner_role ON auth.users;

DROP FUNCTION IF EXISTS public.grant_owner_role();

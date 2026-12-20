-- Dec 20 cutover, step 1: erase the throwaway Dec 14 staging user
-- (be903c07-…) and the test company it created, from the TARGET
-- (Fredy's own Supabase, ex-staging). Run BEFORE any data copy.
-- Idempotent: a second run finds nothing and reports 0.
DO $$
DECLARE
  v_user uuid;
  v_companies uuid[];
  r record;
BEGIN
  SELECT id INTO v_user FROM auth.users WHERE id::text LIKE 'be903c07%' LIMIT 1;
  IF v_user IS NULL THEN
    RAISE NOTICE 'throwaway user be903c07 not present - nothing to erase';
    RETURN;
  END IF;
  SELECT coalesce(array_agg(DISTINCT company_id), '{}') INTO v_companies
    FROM public.crm_company_memberships WHERE user_id = v_user;
  RAISE NOTICE 'erasing user % and companies %', v_user, v_companies;
  FOR r IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'company_id'
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE company_id = ANY($1)', r.table_name)
      USING v_companies;
  END LOOP;
  DELETE FROM public.crm_company_memberships WHERE user_id = v_user;
  DELETE FROM public.crm_companies WHERE id = ANY(v_companies);
  DELETE FROM public.user_roles WHERE user_id = v_user;
  DELETE FROM auth.identities WHERE user_id = v_user;
  DELETE FROM auth.users WHERE id = v_user;
  RAISE NOTICE 'erase complete';
END $$;
SELECT 'throwaway_users_left' AS check_name, count(*) AS n FROM auth.users WHERE id::text LIKE 'be903c07%'
UNION ALL
SELECT 'companies_left', count(*) FROM public.crm_companies
UNION ALL
SELECT 'auth_users_left', count(*) FROM auth.users;
SELECT id::text || '  ' || coalesce(email, '(no email)') AS remaining_users FROM auth.users ORDER BY email;
SELECT id::text || '  ' || coalesce(name, '(unnamed)') AS remaining_companies FROM public.crm_companies ORDER BY name;

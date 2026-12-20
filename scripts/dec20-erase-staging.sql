-- Dec 20 cutover, step 1: erase the throwaway Dec 14 staging user
-- (be903c07-…) and the test company it created, from the TARGET
-- (Fredy's own Supabase, ex-staging). Run BEFORE any data copy.
--
-- Method: mark every row that belongs to the user/company, propagate the
-- marks along every foreign key in the public schema until fixpoint, then
-- delete marked rows in repeated passes (FK order resolves itself across
-- passes). Idempotent: a second run finds nothing and reports 0.
DROP TABLE IF EXISTS _marks;
CREATE TEMP TABLE _marks (tbl text, row_ctid tid);

DO $$
DECLARE
  v_user uuid;
  v_companies uuid[];
  r record;
  changed int;
  total int;
  pass int;
BEGIN
  SELECT id INTO v_user FROM auth.users WHERE id::text LIKE 'be903c07%' LIMIT 1;
  IF v_user IS NULL THEN
    RAISE NOTICE 'throwaway user be903c07 not present - nothing to erase';
    RETURN;
  END IF;
  SELECT coalesce(array_agg(DISTINCT company_id), '{}') INTO v_companies
    FROM public.crm_company_memberships WHERE user_id = v_user;
  RAISE NOTICE 'erasing user % and companies %', v_user, v_companies;

  -- Seed: rows carrying company_id / user_id directly, plus the companies.
  FOR r IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name IN ('company_id', 'user_id')
  LOOP
    IF r.column_name = 'company_id' THEN
      EXECUTE format(
        'INSERT INTO _marks SELECT %L, ctid FROM public.%I WHERE company_id = ANY($1)',
        r.table_name, r.table_name)
        USING v_companies;
    ELSE
      EXECUTE format(
        'INSERT INTO _marks SELECT %L, ctid FROM public.%I WHERE user_id = $1',
        r.table_name, r.table_name)
        USING v_user;
    END IF;
  END LOOP;
  INSERT INTO _marks SELECT 'crm_companies', ctid FROM public.crm_companies WHERE id = ANY(v_companies);
  FOR r IN SELECT tbl, count(*) AS n FROM _marks GROUP BY tbl ORDER BY tbl LOOP
    RAISE NOTICE 'seed mark: % = %', r.tbl, r.n;
  END LOOP;
  SELECT count(*) INTO total FROM pg_constraint c
    JOIN pg_class pf ON pf.oid = c.confrelid
    JOIN pg_namespace np ON np.oid = pf.relnamespace AND np.nspname = 'public'
    JOIN pg_namespace n ON n.oid = c.connamespace AND n.nspname = 'public'
    WHERE c.contype = 'f';
  RAISE NOTICE 'public->public FK columns visible: %', total;
  total := 0;

  -- Propagate along FKs: child rows referencing a marked parent row.
  LOOP
    changed := 0;
    FOR r IN
      SELECT pf.relname AS parent_tbl, af.attname AS parent_col,
             cl.relname AS child_tbl, att.attname AS child_col
      FROM pg_constraint c
      JOIN pg_class cl ON cl.oid = c.conrelid
      JOIN pg_class pf ON pf.oid = c.confrelid
      JOIN pg_namespace n ON n.oid = c.connamespace AND n.nspname = 'public'
      JOIN pg_namespace np ON np.oid = pf.relnamespace AND np.nspname = 'public'
      JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
      JOIN LATERAL unnest(c.confkey) WITH ORDINALITY AS f(attnum, ord) ON f.ord = k.ord
      JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum
      JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = f.attnum
      WHERE c.contype = 'f'
    LOOP
      EXECUTE format(
        'INSERT INTO _marks SELECT %L, c.ctid FROM public.%I c
         WHERE c.%I IN (SELECT p.%I FROM public.%I p
                        JOIN _marks m ON m.tbl = %L AND m.row_ctid = p.ctid)
           AND NOT EXISTS (SELECT 1 FROM _marks m2 WHERE m2.tbl = %L AND m2.row_ctid = c.ctid)',
        r.child_tbl, r.child_tbl, r.child_col, r.parent_col, r.parent_tbl,
        r.parent_tbl, r.child_tbl);
      GET DIAGNOSTICS changed = ROW_COUNT;
      total := coalesce(total, 0) + changed;
    END LOOP;
    RAISE NOTICE 'propagation pass added % marks', total;
    EXIT WHEN total = 0;
    total := 0;
  END LOOP;

  -- Delete all marked rows in ONE statement (data-modifying CTE): RI checks
  -- fire at statement end, so FK cycles among marked rows resolve. If an
  -- unmarked referencer blocks the whole statement, fall back to per-table
  -- passes for partial progress and report what remains.
  DECLARE
    stmt text := '';
    n int := 0;
  BEGIN
    FOR r IN SELECT DISTINCT tbl FROM _marks LOOP
      n := n + 1;
      stmt := stmt || format('%s d%s AS (DELETE FROM public.%I WHERE ctid IN (SELECT row_ctid FROM _marks WHERE tbl = %L) RETURNING 1)',
        CASE WHEN n > 1 THEN ',' ELSE 'WITH' END, n, r.tbl, r.tbl);
    END LOOP;
    stmt := stmt || format(' SELECT count(*) FROM (%s) s',
      (SELECT string_agg(format('SELECT 1 FROM d%s', g), ' UNION ALL ') FROM generate_series(1, n) g));
    BEGIN
      EXECUTE stmt INTO total;
      RAISE NOTICE 'one-statement delete removed % marked rows across % tables', total, n;
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE NOTICE 'one-statement delete blocked (%); falling back to passes', SQLERRM;
      FOR pass IN 1..40 LOOP
        changed := 0;
        FOR r IN SELECT DISTINCT tbl FROM _marks LOOP
          BEGIN
            EXECUTE format(
              'DELETE FROM public.%I WHERE ctid IN (SELECT row_ctid FROM _marks WHERE tbl = %L)',
              r.tbl, r.tbl);
            GET DIAGNOSTICS total = ROW_COUNT;
            changed := changed + total;
          EXCEPTION WHEN foreign_key_violation THEN
            NULL;
          END;
        END LOOP;
        RAISE NOTICE 'delete pass % removed % rows', pass, changed;
        EXIT WHEN changed = 0;
      END LOOP;
    END;
  END;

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

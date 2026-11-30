-- PostgreSQL integration test for migration 0069.
-- Run only in a disposable PostgreSQL database with the permit migrations.
\\set ON_ERROR_STOP on
\\ir test-permit-notifications-rls.sql

-- A trigger must continue to execute after API roles lose direct EXECUTE.
CREATE TABLE public.trigger_acl_probe (id integer PRIMARY KEY, touched boolean NOT NULL DEFAULT false);
CREATE TABLE public.trigger_acl_probe_log (id integer NOT NULL);
CREATE OR REPLACE FUNCTION public.trigger_acl_probe_fn()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.trigger_acl_probe_log(id) VALUES (NEW.id);
  NEW.touched := true;
  RETURN NEW;
END
$$;
CREATE TRIGGER trigger_acl_probe_before_insert
BEFORE INSERT ON public.trigger_acl_probe
FOR EACH ROW EXECUTE FUNCTION public.trigger_acl_probe_fn();

\\ir ../drizzle/migrations/0069_revoke_trigger_function_execute.sql

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prorettype = 'trigger'::regtype
      AND (
        has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'API role retains EXECUTE on a trigger-only function';
  END IF;
END
$$;

-- The trigger owner/executor path remains functional without caller EXECUTE.
INSERT INTO public.trigger_acl_probe(id) VALUES (1);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.trigger_acl_probe WHERE id=1 AND touched) THEN
    RAISE EXCEPTION 'Trigger did not execute after API EXECUTE revocation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.trigger_acl_probe_log WHERE id=1) THEN
    RAISE EXCEPTION 'Trigger side effect did not persist after ACL hardening';
  END IF;
END
$$;

\\echo 'PASS: migration 0069 revokes API EXECUTE while triggers continue to fire'

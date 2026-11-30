-- Trigger functions are invoked by PostgreSQL's trigger executor, not as RPCs.
-- Remove inherited/default EXECUTE privileges from API roles. This does not
-- prevent a trigger from firing; the trigger's owner retains full control.
-- Keep the inventory dynamic so future trigger-only functions are covered.
DO $trigger_acl_hardening$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prorettype = 'trigger'::regtype
  LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role',
      item.signature
    );
  END LOOP;
END
$trigger_acl_hardening$;

DO $trigger_acl_assertions$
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
    RAISE EXCEPTION 'Trigger-only function EXECUTE remains granted to an API role';
  END IF;
END
$trigger_acl_assertions$;

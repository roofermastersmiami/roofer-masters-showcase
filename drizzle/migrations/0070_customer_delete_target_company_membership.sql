-- tenant-audit: reviewed
-- Security review: SECURITY DEFINER is constrained to a fixed public search_path.
-- The caller must be authenticated and hold an allowed role in the company
-- read from the target customer row; no client-supplied tenant ID is trusted.
-- Every dependent-row check, lead unlink, lock, and delete is scoped to that
-- same company. Cross-company callers and unsupported roles are denied.
-- Memberships and other companies' records are never modified.
-- Allow a user to act within the company that owns the target customer.
-- A user may legitimately belong to more than one company; authorization is
-- based on a matching membership for this customer's company, never on a
-- browser-supplied company ID or a global membership count.
CREATE OR REPLACE FUNCTION public.delete_crm_customer(p_customer_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  customer_company_id uuid;
  actor_role text;
  locked_customer_id uuid;
  deleted_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT company_id INTO customer_company_id
  FROM public.crm_customers
  WHERE id = p_customer_id;

  IF customer_company_id IS NULL THEN
    RAISE EXCEPTION 'Customer unavailable';
  END IF;

  SELECT role::text INTO actor_role
  FROM public.crm_company_memberships
  WHERE user_id = auth.uid()
    AND company_id = customer_company_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer unavailable';
  END IF;

  IF actor_role IS NULL OR actor_role NOT IN ('owner', 'admin', 'office', 'sales') THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT id INTO locked_customer_id
  FROM public.crm_customers
  WHERE id = p_customer_id
    AND company_id = customer_company_id
  FOR UPDATE;

  IF locked_customer_id IS NULL THEN
    RAISE EXCEPTION 'Customer unavailable';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.crm_properties
    WHERE customer_id = locked_customer_id
      AND company_id = customer_company_id
  ) THEN
    RAISE EXCEPTION 'This customer has linked properties. Reassign or remove the properties before deleting the customer.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.roof_report_orders
    WHERE customer_id = locked_customer_id
      AND company_id = customer_company_id
  ) THEN
    RAISE EXCEPTION 'This customer has roof measurement reports. Reassign or remove those reports before deleting the customer.';
  END IF;

  UPDATE public.leads
  SET customer_id = NULL
  WHERE customer_id = locked_customer_id
    AND company_id = customer_company_id;

  DELETE FROM public.crm_customers
  WHERE id = locked_customer_id
    AND company_id = customer_company_id
  RETURNING id INTO deleted_id;

  IF deleted_id IS NULL THEN
    RAISE EXCEPTION 'Customer unavailable';
  END IF;

  RETURN deleted_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_crm_customer(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.delete_crm_customer(uuid) TO authenticated;

COMMENT ON FUNCTION public.delete_crm_customer(uuid) IS
  'Company-scoped CRM customer delete; authorizes against the target customer company membership and supports multi-company users.';

-- Manual lead creation for the CRM dashboard (migration 0090).
-- Depends on company ownership (0042), company-aware lead sync (0043),
-- company-scoped customer save (0044), and company-scoped roof report RPCs
-- (0053). Until now the dashboard had no way to add a lead by hand: leads
-- arrived only through the public website forms, the Customers form created
-- a lead with no property address (so no measurement could ever start from
-- it), and the only address-first entry point was buried in Roof
-- Measurements and always forced a report order.
-- tenant-audit: reviewed — create_crm_lead derives the actor company only
-- from auth.uid() membership, validates the role, and scopes every read and
-- write to that company. The customer and property fan-out is performed by
-- the existing crm_sync_lead_customer trigger on the lead insert, never by
-- a parallel insert here, so a hand-added lead produces exactly one lead,
-- one customer, and one property (find-or-create by normalized address,
-- using the same normalization expression as create_roof_report_request).
-- Security review: EXECUTE is revoked from PUBLIC/anon/service_role and
-- granted only to authenticated.

-- Lead sources a person can pick when adding a lead by hand. The original
-- website values (callback/contact/quote/chat) stay untouched; the source
-- badge and the Submissions filter read this same enum, so the new values
-- render with their own labels.
ALTER TYPE public.lead_source ADD VALUE IF NOT EXISTS 'referral';
ALTER TYPE public.lead_source ADD VALUE IF NOT EXISTS 'door_knock';
ALTER TYPE public.lead_source ADD VALUE IF NOT EXISTS 'phone_call';
ALTER TYPE public.lead_source ADD VALUE IF NOT EXISTS 'website';
ALTER TYPE public.lead_source ADD VALUE IF NOT EXISTS 'other';

CREATE OR REPLACE FUNCTION public.create_crm_lead(
  p_name text, p_phone text, p_email text, p_address text,
  p_service text, p_source text, p_notes text, p_start_measurement boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  actor_company_id uuid;
  actor_role text;
  membership_count integer;
  v_name text := trim(coalesce(p_name, ''));
  v_phone text := trim(coalesce(p_phone, ''));
  v_email text := lower(trim(coalesce(p_email, '')));
  v_address text := trim(coalesce(p_address, ''));
  v_service text := trim(coalesce(p_service, ''));
  v_notes text := coalesce(p_notes, '');
  v_source public.lead_source;
  property_uuid uuid;
  property_address text;
  customer_uuid uuid;
  lead_uuid uuid;
  request_uuid uuid;
  created_flag boolean := false;
  cur_phone text;
  cur_email text;
  merged_phone text;
  merged_email text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT count(*) INTO membership_count FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF membership_count <> 1 THEN RAISE EXCEPTION 'A single company membership is required'; END IF;
  SELECT company_id, role INTO actor_company_id, actor_role
  FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF actor_company_id IS NULL OR actor_role NOT IN ('owner','admin','office','sales') THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  IF length(v_name) < 2 OR length(v_name) > 100
     OR length(v_address) < 8 OR length(v_address) > 250
     OR length(v_phone) > 30
     OR length(v_email) > 255
     OR (v_email <> '' AND v_email !~* '^[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}$')
     OR length(v_service) > 100
     OR length(v_notes) > 4000
     OR coalesce(p_source, '') NOT IN ('referral','door_knock','phone_call','website','other') THEN
    RAISE EXCEPTION 'Invalid lead details';
  END IF;
  v_source := p_source::public.lead_source;
  merged_phone := v_phone;
  merged_email := v_email;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    actor_company_id::text || ':' ||
    lower(regexp_replace(v_address, '\\s+', ' ', 'g')), 0
  ));

  SELECT id, customer_id, address INTO property_uuid, customer_uuid, property_address
  FROM public.crm_properties
  WHERE company_id = actor_company_id
    AND lower(regexp_replace(trim(address), '\\s+', ' ', 'g')) =
        lower(regexp_replace(v_address, '\\s+', ' ', 'g'))
  ORDER BY created_at LIMIT 1;

  IF property_uuid IS NULL THEN
    INSERT INTO public.leads(company_id, name, phone, email, address, service, source, page, notes)
    VALUES (actor_company_id, v_name, v_phone, nullif(v_email, ''), v_address,
            nullif(v_service, ''), v_source, 'owner-crm', nullif(v_notes, ''))
    RETURNING id INTO lead_uuid;
    SELECT id INTO customer_uuid FROM public.crm_customers
    WHERE source_lead_id = lead_uuid AND company_id = actor_company_id;
    SELECT id INTO property_uuid FROM public.crm_properties
    WHERE customer_id = customer_uuid AND company_id = actor_company_id
      AND lower(regexp_replace(trim(address), '\\s+', ' ', 'g')) =
          lower(regexp_replace(v_address, '\\s+', ' ', 'g'))
    LIMIT 1;
    created_flag := true;
  ELSE
    IF customer_uuid IS NULL THEN
      RAISE EXCEPTION 'Could not create or find the property record';
    END IF;
    SELECT source_lead_id, phone, email INTO lead_uuid, cur_phone, cur_email
    FROM public.crm_customers
    WHERE id = customer_uuid AND company_id = actor_company_id;
    merged_phone := CASE WHEN v_phone <> '' THEN v_phone ELSE coalesce(cur_phone, '') END;
    merged_email := CASE WHEN v_email <> '' THEN v_email ELSE coalesce(cur_email, '') END;
    UPDATE public.crm_customers
    SET name = v_name, phone = merged_phone, email = merged_email
    WHERE id = customer_uuid AND company_id = actor_company_id;
    IF lead_uuid IS NOT NULL THEN
      UPDATE public.leads
      SET name = v_name, phone = merged_phone, email = nullif(merged_email, ''),
          service = CASE WHEN v_service <> '' THEN v_service ELSE service END,
          notes = CASE WHEN v_notes <> '' THEN v_notes ELSE notes END
      WHERE id = lead_uuid AND company_id = actor_company_id;
    ELSE
      -- The property pre-exists without a linked lead (e.g. created for an
      -- existing customer from the measurements tab): attach the new lead
      -- to that customer. The trigger upserts the same customer and its
      -- property insert conflicts on (customer_id, address), so no second
      -- customer or property appears.
      INSERT INTO public.leads(company_id, customer_id, name, phone, email, address, service, source, page, notes)
      VALUES (actor_company_id, customer_uuid, v_name, merged_phone, nullif(merged_email, ''),
              property_address, nullif(v_service, ''), v_source, 'owner-crm', nullif(v_notes, ''))
      RETURNING id INTO lead_uuid;
    END IF;
  END IF;

  IF property_uuid IS NULL OR customer_uuid IS NULL OR lead_uuid IS NULL THEN
    RAISE EXCEPTION 'Could not create or find the property record';
  END IF;

  IF coalesce(p_start_measurement, false) THEN
    INSERT INTO public.roof_report_orders(
      company_id, customer_id, property_id, address, title, provider, notes,
      customer_phone, customer_email
    ) VALUES (
      actor_company_id, customer_uuid, property_uuid, v_address, v_name, 'manual',
      v_notes, merged_phone, merged_email
    ) RETURNING id INTO request_uuid;
  END IF;

  RETURN jsonb_build_object(
    'lead_id', lead_uuid,
    'customer_id', customer_uuid,
    'property_id', property_uuid,
    'order_id', request_uuid,
    'created', created_flag
  );
END;
$$;

-- save_crm_customer (0044) gains an optional property_address inside the
-- same jsonb payload: on create it rides the lead insert, so the
-- crm_sync_lead_customer trigger creates the property too; on edit it fills
-- the source lead's address only while that address is still blank, and the
-- trigger's UPDATE OF address arm creates the property then as well. A
-- customer saved without property_address behaves exactly as before.
CREATE OR REPLACE FUNCTION public.save_crm_customer(p_customer jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid;
  lid uuid;
  company_count integer;
  actor_company_id uuid;
  actor_role text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT count(*) INTO company_count
  FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF company_count <> 1 THEN
    RAISE EXCEPTION 'A single company membership is required';
  END IF;
  SELECT company_id, role INTO actor_company_id, actor_role
  FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF actor_company_id IS NULL THEN
    RAISE EXCEPTION 'A single company membership is required';
  END IF;
  IF actor_role NOT IN ('owner','admin','office','sales') THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  IF length(trim(coalesce(p_customer->>'name',''))) < 2
     OR length(p_customer->>'name') > 100
     OR length(coalesce(p_customer->>'phone','')) > 30
     OR length(coalesce(p_customer->>'email','')) > 255
     OR length(coalesce(p_customer->>'billing_address','')) > 250
     OR length(coalesce(p_customer->>'property_address','')) > 250
     OR length(coalesce(p_customer->>'notes','')) > 4000
     OR coalesce(p_customer->>'customer_type','') NOT IN
       ('residential','commercial','property_manager') THEN
    RAISE EXCEPTION 'Invalid customer';
  END IF;
  IF p_customer->>'id' IS NULL THEN
    INSERT INTO public.leads(company_id,name,phone,email,address,source,page)
    VALUES (actor_company_id,trim(p_customer->>'name'),
      coalesce(p_customer->>'phone',''),nullif(p_customer->>'email',''),
      nullif(trim(coalesce(p_customer->>'property_address','')),''),
      'contact','owner-crm')
    RETURNING id INTO cid;
  ELSE
    cid := (p_customer->>'id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.crm_customers
      WHERE id=cid AND company_id=actor_company_id) THEN
      RAISE EXCEPTION 'Customer unavailable';
    END IF;
  END IF;
  UPDATE public.crm_customers SET
    name=trim(p_customer->>'name'),
    phone=coalesce(p_customer->>'phone',''),
    email=coalesce(p_customer->>'email',''),
    billing_address=coalesce(p_customer->>'billing_address',''),
    customer_type=p_customer->>'customer_type',
    notes=coalesce(p_customer->>'notes','')
  WHERE id=cid AND company_id=actor_company_id
  RETURNING source_lead_id INTO lid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer unavailable'; END IF;
  IF lid IS NOT NULL THEN
    UPDATE public.leads SET name=trim(p_customer->>'name'),
      phone=coalesce(p_customer->>'phone',''),
      email=nullif(p_customer->>'email',''),
      address=CASE
        WHEN nullif(trim(coalesce(address,'')),'') IS NULL
         AND length(trim(coalesce(p_customer->>'property_address',''))) > 0
        THEN trim(p_customer->>'property_address')
        ELSE address END
    WHERE id=lid AND company_id=actor_company_id;
  END IF;
  RETURN cid;
END;
$$;

REVOKE ALL ON FUNCTION public.create_crm_lead(text,text,text,text,text,text,text,boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_crm_lead(text,text,text,text,text,text,text,boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.save_crm_customer(jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.save_crm_customer(jsonb) TO authenticated;

COMMENT ON FUNCTION public.create_crm_lead(text,text,text,text,text,text,text,boolean) IS
  'Adds a lead by hand inside the authenticated actor company: one lead, one trigger-created customer, one find-or-created property, and an optional roof report order.';
COMMENT ON FUNCTION public.save_crm_customer(jsonb) IS
  'Company-scoped CRM customer save; an optional property_address rides the source lead so the sync trigger creates the property. Supersedes 0044.';

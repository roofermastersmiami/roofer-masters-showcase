-- Server-side measurement finisher (migration 0091).
--
-- Three pieces, all forward-only:
--
-- 1. normalize_property_address(text): one canonical address key
--    shared by every property find-or-create. The old inline
--    expression only lowercased and collapsed whitespace, so a
--    geocoded long form ("18100, Southwest 139th Court, Miami,
--    Miami-Dade County") never matched the stored short form
--    ("18100 SW 139TH CT, MIAMI, FL, 33177") and the same house
--    got a second property, lead and customer (2026-12-05). The
--    canonical form is house number + street tokens (directionals
--    and suffixes folded to their postal abbreviations) + city:
--    county, state and ZIP are dropped because the geocoded form
--    carries neither state nor ZIP, so a match must not depend on
--    them. create_roof_report_request (all three overloads) and
--    create_crm_lead now look up and lock by this key.
-- 2. roof_finisher_settings: the shared secret the server-side
--    finisher tick authenticates with. One row, generated here by
--    gen_random_uuid() — no human ever sets or sees it. RLS is
--    enabled with NO policies, so only service_role (the app
--    server) and postgres (the pg_cron job) can read it.
-- 3. roof_report_orders gains finish_claimed_at (the cross-session
--    finish claim, 10-minute expiry — the browser engine and the
--    server tick share it, first claim wins) and finish_state
--    (jsonb: the tick's durable per-order state — resubmits,
--    last-seen progress key/time, failure count).
--
-- tenant-audit: reviewed — normalize_property_address is a pure
-- IMMUTABLE text function (no table access); the redefined RPCs
-- keep their 0053/0090 authorization (actor company from
-- auth.uid(), role gate, company-scoped reads/writes, EXECUTE
-- granted only to authenticated) and only swap the address-match
-- expression for the shared function; roof_finisher_settings is
-- readable only by service_role/postgres (RLS, no policies).
-- The pg_cron extension + job that calls the finisher route are
-- NOT created here: the migration replay runs on a scratch
-- Postgres without pg_cron, so the live-only scheduling step is
-- applied to the production database by hand after this merge
-- (see the PR description for the exact SQL).

CREATE OR REPLACE FUNCTION public.normalize_property_address(p_address text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE
  v text;
BEGIN
  v := lower(trim(coalesce(p_address, '')));
  IF v = '' THEN RETURN NULL; END IF;
  -- Punctuation and hyphens become spaces ("Miami-Dade" -> "miami dade").
  v := regexp_replace(v, '[-.,#''"]', ' ', 'g');
  v := regexp_replace(v, '\s+', ' ', 'g');
  v := trim(v);
  -- The county is never part of a postal address; drop it.
  v := regexp_replace(v, '\ymiami dade county\y', ' ', 'g');
  v := regexp_replace(v, '\ybroward county\y', ' ', 'g');
  v := regexp_replace(v, '\ycounty\y', ' ', 'g');
  -- The state and the ZIP: the geocoded long form carries neither,
  -- so a match must not depend on them.
  v := regexp_replace(v, '\yflorida\y', ' ', 'g');
  v := regexp_replace(v, '\yfl\y', ' ', 'g');
  v := regexp_replace(v, '\m[0-9]{5}(-[0-9]{4})?\M', ' ', 'g');
  -- Multi-word directionals first, then single words.
  v := regexp_replace(v, '\ysouth west\y', ' sw ', 'g');
  v := regexp_replace(v, '\ysouth east\y', ' se ', 'g');
  v := regexp_replace(v, '\ynorth west\y', ' nw ', 'g');
  v := regexp_replace(v, '\ynorth east\y', ' ne ', 'g');
  v := regexp_replace(v, '\ysouthwest\y', ' sw ', 'g');
  v := regexp_replace(v, '\ysoutheast\y', ' se ', 'g');
  v := regexp_replace(v, '\ynorthwest\y', ' nw ', 'g');
  v := regexp_replace(v, '\ynortheast\y', ' ne ', 'g');
  v := regexp_replace(v, '\ynorth\y', ' n ', 'g');
  v := regexp_replace(v, '\ysouth\y', ' s ', 'g');
  v := regexp_replace(v, '\yeast\y', ' e ', 'g');
  v := regexp_replace(v, '\ywest\y', ' w ', 'g');
  -- Street suffixes to their postal abbreviations.
  v := regexp_replace(v, '\ystreet\y', ' st ', 'g');
  v := regexp_replace(v, '\yavenue\y', ' ave ', 'g');
  v := regexp_replace(v, '\yboulevard\y', ' blvd ', 'g');
  v := regexp_replace(v, '\ydrive\y', ' dr ', 'g');
  v := regexp_replace(v, '\yroad\y', ' rd ', 'g');
  v := regexp_replace(v, '\ycourt\y', ' ct ', 'g');
  v := regexp_replace(v, '\yplace\y', ' pl ', 'g');
  v := regexp_replace(v, '\ylane\y', ' ln ', 'g');
  v := regexp_replace(v, '\yterrace\y', ' ter ', 'g');
  v := regexp_replace(v, '\ycircle\y', ' cir ', 'g');
  v := regexp_replace(v, '\yparkway\y', ' pkwy ', 'g');
  v := regexp_replace(v, '\yhighway\y', ' hwy ', 'g');
  v := regexp_replace(v, '\ytrail\y', ' trl ', 'g');
  v := regexp_replace(v, '\yplaza\y', ' plz ', 'g');
  v := regexp_replace(v, '\ysquare\y', ' sq ', 'g');
  v := regexp_replace(v, '\s+', ' ', 'g');
  v := trim(v);
  IF v = '' THEN RETURN NULL; END IF;
  RETURN v;
END;
$$;

COMMENT ON FUNCTION public.normalize_property_address(text) IS
  'Canonical property-address key: lowercased, punctuation-free, directionals and street suffixes folded to postal abbreviations, county/state/ZIP dropped. "18100, Southwest 139th Court, Miami, Miami-Dade County" and "18100 SW 139TH CT, MIAMI, FL, 33177" both normalize to "18100 sw 139th ct miami".';

CREATE TABLE IF NOT EXISTS public.roof_finisher_settings (
  id text PRIMARY KEY,
  secret uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.roof_finisher_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roof_finisher_settings FROM PUBLIC, anon, authenticated;
INSERT INTO public.roof_finisher_settings (id) VALUES ('default')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.roof_report_orders
  ADD COLUMN IF NOT EXISTS finish_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS finish_state jsonb NOT NULL DEFAULT '{}'::jsonb;

-- create_roof_report_request, all three overloads (0053 bodies with
-- the address match and advisory-lock key switched to
-- normalize_property_address; authorization and writes unchanged).
CREATE OR REPLACE FUNCTION public.create_roof_report_request(
  p_address text, p_title text, p_provider text, p_notes text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  actor_company_id uuid;
  actor_role text;
  property_uuid uuid;
  customer_uuid uuid;
  request_uuid uuid;
  lead_uuid uuid;
  membership_count integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT count(*) INTO membership_count FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF membership_count <> 1 THEN RAISE EXCEPTION 'A single company membership is required'; END IF;
  SELECT company_id, role INTO actor_company_id, actor_role
  FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF actor_company_id IS NULL OR actor_role NOT IN ('owner','admin','office','sales','production_manager') THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  IF length(trim(coalesce(p_address,''))) < 8 OR length(p_address) > 250
     OR length(trim(coalesce(p_title,''))) < 1 OR length(p_title) > 180
     OR p_provider NOT IN ('manual','eagleview','gaf','roofr','hover','other')
     OR length(coalesce(p_notes,'')) > 4000 THEN
    RAISE EXCEPTION 'Invalid report request';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    actor_company_id::text || ':' ||
    public.normalize_property_address(p_address), 0
  ));

  SELECT id, customer_id INTO property_uuid, customer_uuid
  FROM public.crm_properties
  WHERE company_id = actor_company_id
    AND public.normalize_property_address(address) =
        public.normalize_property_address(p_address)
  ORDER BY created_at LIMIT 1;

  IF property_uuid IS NULL THEN
    INSERT INTO public.leads(company_id,name,phone,email,address,source,page)
    VALUES(actor_company_id,'Property inquiry','',NULL,trim(p_address),'contact','roof-report')
    RETURNING id INTO lead_uuid;
    SELECT id INTO customer_uuid FROM public.crm_customers
    WHERE source_lead_id = lead_uuid AND company_id = actor_company_id;
    SELECT id INTO property_uuid FROM public.crm_properties
    WHERE customer_id = customer_uuid AND company_id = actor_company_id
      AND public.normalize_property_address(address) =
          public.normalize_property_address(p_address)
    LIMIT 1;
  END IF;

  IF property_uuid IS NULL OR customer_uuid IS NULL THEN
    RAISE EXCEPTION 'Could not create or find the property record';
  END IF;
  INSERT INTO public.roof_report_orders(company_id,customer_id,property_id,address,title,provider,notes)
  VALUES(actor_company_id,customer_uuid,property_uuid,trim(p_address),trim(p_title),p_provider,p_notes)
  RETURNING id INTO request_uuid;
  RETURN request_uuid;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_roof_report_request(
  p_address text, p_title text, p_provider text, p_notes text,
  p_customer_phone text, p_customer_email text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  actor_company_id uuid;
  actor_role text;
  property_uuid uuid;
  customer_uuid uuid;
  request_uuid uuid;
  lead_uuid uuid;
  client_name text := trim(coalesce(p_title,''));
  client_phone text := trim(coalesce(p_customer_phone,''));
  client_email text := lower(trim(coalesce(p_customer_email,'')));
  membership_count integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT count(*) INTO membership_count FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF membership_count <> 1 THEN RAISE EXCEPTION 'A single company membership is required'; END IF;
  SELECT company_id, role INTO actor_company_id, actor_role
  FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF actor_company_id IS NULL OR actor_role NOT IN ('owner','admin','office','sales','production_manager') THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  IF length(trim(coalesce(p_address,''))) < 8 OR length(p_address) > 250
     OR length(client_name) < 2 OR length(client_name) > 180
     OR length(client_phone) > 30 OR length(client_email) > 255
     OR (client_email <> '' AND client_email !~* '^[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}$')
     OR p_provider NOT IN ('manual','eagleview','gaf','roofr','hover','other')
     OR length(coalesce(p_notes,'')) > 4000 THEN
    RAISE EXCEPTION 'Invalid report request';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    actor_company_id::text || ':' ||
    public.normalize_property_address(p_address), 0
  ));
  SELECT id, customer_id INTO property_uuid, customer_uuid
  FROM public.crm_properties
  WHERE company_id = actor_company_id
    AND public.normalize_property_address(address) =
        public.normalize_property_address(p_address)
  ORDER BY created_at LIMIT 1;

  IF property_uuid IS NULL THEN
    INSERT INTO public.leads(company_id,name,phone,email,address,source,page)
    VALUES(actor_company_id,client_name,client_phone,nullif(client_email,''),trim(p_address),'contact','roof-report')
    RETURNING id INTO lead_uuid;
    SELECT id INTO customer_uuid FROM public.crm_customers
    WHERE source_lead_id = lead_uuid AND company_id = actor_company_id;
    SELECT id INTO property_uuid FROM public.crm_properties
    WHERE customer_id = customer_uuid AND company_id = actor_company_id
      AND public.normalize_property_address(address) =
          public.normalize_property_address(p_address)
    LIMIT 1;
  ELSE
    UPDATE public.crm_customers
    SET name=client_name, phone=client_phone, email=client_email
    WHERE id=customer_uuid AND company_id=actor_company_id
    RETURNING source_lead_id INTO lead_uuid;
    IF lead_uuid IS NOT NULL THEN
      UPDATE public.leads SET name=client_name, phone=client_phone,
        email=nullif(client_email,'')
      WHERE id=lead_uuid AND company_id=actor_company_id;
    END IF;
  END IF;
  IF property_uuid IS NULL OR customer_uuid IS NULL THEN
    RAISE EXCEPTION 'Could not create or find the property record';
  END IF;
  INSERT INTO public.roof_report_orders(
    company_id,customer_id,property_id,address,title,provider,notes,customer_phone,customer_email
  ) VALUES (
    actor_company_id,customer_uuid,property_uuid,trim(p_address),client_name,p_provider,p_notes,client_phone,client_email
  ) RETURNING id INTO request_uuid;
  RETURN request_uuid;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_roof_report_request(
  p_customer_id uuid, p_address text, p_title text, p_provider text, p_notes text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  actor_company_id uuid;
  actor_role text;
  property_uuid uuid;
  request_uuid uuid;
  membership_count integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT count(*) INTO membership_count FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF membership_count <> 1 THEN RAISE EXCEPTION 'A single company membership is required'; END IF;
  SELECT company_id, role INTO actor_company_id, actor_role
  FROM public.crm_company_memberships WHERE user_id = auth.uid();
  IF actor_company_id IS NULL OR actor_role NOT IN ('owner','admin','office','sales','production_manager') THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.crm_customers
    WHERE id=p_customer_id AND company_id=actor_company_id) THEN
    RAISE EXCEPTION 'Customer unavailable';
  END IF;
  IF length(trim(coalesce(p_address,'')))<8 OR length(p_address)>250
     OR length(trim(coalesce(p_title,'')))<1 OR length(p_title)>180
     OR p_provider <> 'manual' OR length(coalesce(p_notes,''))>4000 THEN
    RAISE EXCEPTION 'Invalid report request';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    actor_company_id::text || ':' || p_customer_id::text || ':' ||
    public.normalize_property_address(p_address),0));
  SELECT id INTO property_uuid FROM public.crm_properties
  WHERE customer_id=p_customer_id AND company_id=actor_company_id
    AND public.normalize_property_address(address) =
        public.normalize_property_address(p_address)
  LIMIT 1;
  IF property_uuid IS NULL THEN
    INSERT INTO public.crm_properties(company_id,customer_id,label,address,notes)
    VALUES(actor_company_id,p_customer_id,'Roof report property',trim(p_address),'')
    RETURNING id INTO property_uuid;
  END IF;
  INSERT INTO public.roof_report_orders(company_id,customer_id,property_id,address,title,provider,notes)
  VALUES(actor_company_id,p_customer_id,property_uuid,trim(p_address),trim(p_title),p_provider,p_notes)
  RETURNING id INTO request_uuid;
  RETURN request_uuid;
END;
$$;

-- create_crm_lead (0090 body with the same swap: the advisory lock
-- and both property lookups use normalize_property_address).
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
    public.normalize_property_address(v_address), 0
  ));

  SELECT id, customer_id, address INTO property_uuid, customer_uuid, property_address
  FROM public.crm_properties
  WHERE company_id = actor_company_id
    AND public.normalize_property_address(address) =
        public.normalize_property_address(v_address)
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
      AND public.normalize_property_address(address) =
          public.normalize_property_address(v_address)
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

REVOKE ALL ON FUNCTION public.create_roof_report_request(text,text,text,text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.create_roof_report_request(text,text,text,text,text,text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.create_roof_report_request(uuid,text,text,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_roof_report_request(text,text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_roof_report_request(text,text,text,text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_roof_report_request(uuid,text,text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.create_crm_lead(text,text,text,text,text,text,text,boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_crm_lead(text,text,text,text,text,text,text,boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.normalize_property_address(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.normalize_property_address(text) TO postgres;

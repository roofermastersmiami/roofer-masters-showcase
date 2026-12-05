-- Disposable PostgreSQL integration test for migration 0090 manual lead creation.
-- Execute only in a disposable database:
-- createdb crm_manual_lead_test && psql ... -f this file.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS auth;
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END
$roles$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

CREATE TYPE public.lead_source AS ENUM ('callback', 'contact', 'quote', 'chat');
CREATE TABLE public.crm_companies (
  id uuid PRIMARY KEY,
  name text NOT NULL
);
CREATE TABLE public.crm_company_memberships (
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  user_id uuid NOT NULL,
  role text NOT NULL,
  PRIMARY KEY (company_id, user_id)
);
CREATE TABLE public.leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  customer_id uuid,
  name text NOT NULL,
  phone text,
  email text,
  address text,
  service text,
  source public.lead_source NOT NULL DEFAULT 'contact',
  page text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.crm_customers (
  id uuid PRIMARY KEY,
  source_lead_id uuid UNIQUE REFERENCES public.leads(id) ON DELETE SET NULL,
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  billing_address text NOT NULL DEFAULT '',
  customer_type text NOT NULL DEFAULT 'residential',
  notes text NOT NULL DEFAULT ''
);
ALTER TABLE public.leads
  ADD CONSTRAINT leads_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.crm_customers(id);
CREATE TABLE public.crm_properties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.crm_customers(id),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  address text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, address)
);
CREATE TABLE public.roof_report_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  customer_id uuid NOT NULL REFERENCES public.crm_customers(id),
  property_id uuid NOT NULL REFERENCES public.crm_properties(id),
  address text NOT NULL,
  title text,
  provider text,
  notes text,
  customer_phone text,
  customer_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

\ir ../drizzle/migrations/0043_company_aware_lead_customer_sync.sql
CREATE TRIGGER crm_sync_lead_customer
AFTER INSERT OR UPDATE OF name, phone, email, address ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.sync_lead_customer();
\ir ../drizzle/migrations/0044_company_scoped_customer_save.sql
\ir ../drizzle/migrations/0090_manual_lead_creation.sql

INSERT INTO public.crm_companies VALUES
  ('10000000-0000-0000-0000-000000000001', 'Company One'),
  ('10000000-0000-0000-0000-000000000002', 'Company Two');
INSERT INTO public.crm_company_memberships VALUES
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'owner'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002', 'owner'),
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003', 'production_manager');

DO $tests$
DECLARE
  first_result jsonb;
  duplicate_result jsonb;
  measured_result jsonb;
  other_company_result jsonb;
  wendy_customer uuid;
  ned_customer uuid;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);

  -- Measurement off: exactly one lead, one trigger-created customer, and one
  -- property are created, and no report order exists yet.
  first_result := public.create_crm_lead(
    'Test Person', '3055550100', 'test@example.com',
    '123 Main Street, Miami, FL 33101', 'Metal Roofing', 'referral',
    'Gate code 1234', false
  );
  IF (first_result->>'created')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'First manual lead was not marked created';
  END IF;
  IF first_result->>'order_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Measurement-off lead unexpectedly created a report order';
  END IF;
  IF (SELECT count(*) FROM public.leads WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1
     OR (SELECT count(*) FROM public.crm_customers WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1
     OR (SELECT count(*) FROM public.crm_properties WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1
     OR (SELECT count(*) FROM public.roof_report_orders WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'Measurement-off lead did not create exactly one lead/customer/property and no order';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = (first_result->>'lead_id')::uuid
      AND customer_id = (first_result->>'customer_id')::uuid
      AND source = 'referral' AND page = 'owner-crm'
      AND service = 'Metal Roofing' AND notes = 'Gate code 1234'
      AND address = '123 Main Street, Miami, FL 33101'
  ) THEN
    RAISE EXCEPTION 'Manual lead fields or source were not stored as submitted';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_customers
    WHERE id = (first_result->>'customer_id')::uuid
      AND source_lead_id = (first_result->>'lead_id')::uuid
  ) THEN
    RAISE EXCEPTION 'Trigger did not create the linked customer';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_properties
    WHERE id = (first_result->>'property_id')::uuid
      AND customer_id = (first_result->>'customer_id')::uuid
      AND address = '123 Main Street, Miami, FL 33101'
  ) THEN
    RAISE EXCEPTION 'Trigger did not create the property';
  END IF;

  -- Same normalized address: reuse the lead/customer/property, update the
  -- contact phone, and create exactly one order when measurement is on.
  duplicate_result := public.create_crm_lead(
    'Test Person', '3055550199', '',
    '  123 MAIN Street, Miami, FL 33101 ', '', 'phone_call', '', true
  );
  IF (duplicate_result->>'created')::boolean IS NOT FALSE
     OR duplicate_result->>'lead_id' <> first_result->>'lead_id'
     OR duplicate_result->>'customer_id' <> first_result->>'customer_id'
     OR duplicate_result->>'property_id' <> first_result->>'property_id'
     OR duplicate_result->>'order_id' IS NULL THEN
    RAISE EXCEPTION 'Duplicate address did not reuse the existing lead/customer/property with one new order';
  END IF;
  IF (SELECT count(*) FROM public.leads WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1
     OR (SELECT count(*) FROM public.crm_customers WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1
     OR (SELECT count(*) FROM public.crm_properties WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1
     OR (SELECT count(*) FROM public.roof_report_orders WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'Duplicate address created duplicate CRM records';
  END IF;
  IF (SELECT phone FROM public.leads WHERE id = (first_result->>'lead_id')::uuid) <> '3055550199' THEN
    RAISE EXCEPTION 'Duplicate-address save did not update the lead phone';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.roof_report_orders
    WHERE id = (duplicate_result->>'order_id')::uuid
      AND property_id = (first_result->>'property_id')::uuid
      AND provider = 'manual'
  ) THEN
    RAISE EXCEPTION 'Measurement order was not linked to the reused property';
  END IF;

  -- A second address with measurement on creates its own full record set.
  measured_result := public.create_crm_lead(
    'Measured Person', '', '', '456 Oak Avenue, Homestead, FL 33030',
    'Tile Roofing', 'door_knock', '', true
  );
  IF (measured_result->>'created')::boolean IS NOT TRUE
     OR measured_result->>'order_id' IS NULL THEN
    RAISE EXCEPTION 'Measurement-on lead did not create a report order';
  END IF;
  IF (SELECT count(*) FROM public.leads WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 2
     OR (SELECT count(*) FROM public.crm_properties WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 2
     OR (SELECT count(*) FROM public.roof_report_orders WHERE company_id = '10000000-0000-0000-0000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'Second manual lead did not create its own lead/property/order';
  END IF;

  -- The same address in another company is a separate tenant record.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true);
  other_company_result := public.create_crm_lead(
    'Other Company Person', '', '', '123 Main Street, Miami, FL 33101',
    '', 'website', '', false
  );
  IF (other_company_result->>'lead_id') = (first_result->>'lead_id')
     OR (SELECT count(*) FROM public.leads WHERE company_id = '10000000-0000-0000-0000-000000000002') <> 1
     OR (SELECT count(*) FROM public.crm_properties WHERE company_id = '10000000-0000-0000-0000-000000000002') <> 1 THEN
    RAISE EXCEPTION 'Manual lead creation crossed company boundaries';
  END IF;

  -- Roles, authentication, and source validation fail closed.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true);
  BEGIN
    PERFORM public.create_crm_lead(
      'Blocked Person', '', '', '789 Blocked Street, Miami, FL 33101',
      '', 'referral', '', false
    );
    RAISE EXCEPTION 'Unauthorized role unexpectedly created a lead';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Access denied' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.create_crm_lead(
      'Blocked Person', '', '', '789 Blocked Street, Miami, FL 33101',
      '', 'referral', '', false
    );
    RAISE EXCEPTION 'Unauthenticated lead creation unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Authentication required' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
  BEGIN
    PERFORM public.create_crm_lead(
      'Invalid Source', '', '', '789 Blocked Street, Miami, FL 33101',
      '', 'yelp', '', false
    );
    RAISE EXCEPTION 'Invalid source unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Invalid lead details' THEN RAISE; END IF;
  END;

  -- Customers form path: a filled property address rides the lead insert,
  -- so the same trigger creates the property too.
  wendy_customer := public.save_crm_customer(jsonb_build_object(
    'name', 'Walk In Wendy',
    'phone', '3055550111',
    'email', '',
    'billing_address', '',
    'property_address', '789 Pine Road, Miami, FL 33102',
    'customer_type', 'residential',
    'notes', ''
  ));
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = wendy_customer AND address = '789 Pine Road, Miami, FL 33102'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.crm_properties
    WHERE customer_id = wendy_customer AND address = '789 Pine Road, Miami, FL 33102'
  ) THEN
    RAISE EXCEPTION 'Customer property_address did not create the lead address and property';
  END IF;

  -- A customer created without an address can receive one on a later edit
  -- only while the lead address is still blank; it is never overwritten.
  ned_customer := public.save_crm_customer(jsonb_build_object(
    'name', 'No Addr Ned',
    'phone', '',
    'email', '',
    'billing_address', '',
    'customer_type', 'residential',
    'notes', ''
  ));
  IF EXISTS (
    SELECT 1 FROM public.crm_properties WHERE customer_id = ned_customer
  ) THEN
    RAISE EXCEPTION 'Address-free customer unexpectedly created a property';
  END IF;
  PERFORM public.save_crm_customer(jsonb_build_object(
    'id', ned_customer,
    'name', 'No Addr Ned',
    'phone', '',
    'email', '',
    'billing_address', '',
    'property_address', '321 Elm Street, Miami, FL 33103',
    'customer_type', 'residential',
    'notes', ''
  ));
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_properties
    WHERE customer_id = ned_customer AND address = '321 Elm Street, Miami, FL 33103'
  ) THEN
    RAISE EXCEPTION 'Customer edit did not fill the blank lead address or create its property';
  END IF;
  PERFORM public.save_crm_customer(jsonb_build_object(
    'id', ned_customer,
    'name', 'No Addr Ned',
    'phone', '',
    'email', '',
    'billing_address', '',
    'property_address', '999 Other Street, Miami, FL 33104',
    'customer_type', 'residential',
    'notes', ''
  ));
  IF (SELECT address FROM public.leads WHERE id = ned_customer) <> '321 Elm Street, Miami, FL 33103'
     OR EXISTS (
       SELECT 1 FROM public.crm_properties
       WHERE customer_id = ned_customer AND address = '999 Other Street, Miami, FL 33104'
     ) THEN
    RAISE EXCEPTION 'Customer edit overwrote an existing lead address';
  END IF;
END
$tests$;

DO $privileges$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.create_crm_lead(text,text,text,text,text,text,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated create_crm_lead execute grant missing';
  END IF;
  IF has_function_privilege('anon', 'public.create_crm_lead(text,text,text,text,text,text,text,boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.create_crm_lead(text,text,text,text,text,text,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'unexpected anon/service_role create_crm_lead execute grant';
  END IF;
END
$privileges$;

\echo 'PASS: manual lead creation, duplicate-address reuse, measurement on/off, tenant isolation, role checks, and customer property address'

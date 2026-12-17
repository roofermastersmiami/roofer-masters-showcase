-- Two-company isolation matrix (Stage BU, migration 0126).
--
-- Runs against the migration-replay database AFTER every migration has
-- been applied (see .github/workflows/permitting-migration-replay.yml,
-- step "Verify two-company isolation matrix (0126)"). It builds two
-- tenant companies (plus the platform company), seeds one fixture row
-- per company into every company-scoped table, and then proves, as
-- company B, that company A's rows are invisible and unwritable —
-- reads return nothing, updates/deletes touch zero rows, and inserts
-- carrying A's company fail — while company A's owner still sees its
-- own data. Storage objects are swept the same way per bucket/path
-- family. Platform-shared surfaces (subscription plans, the public
-- site content, the shared suggestions board, shared permit
-- jurisdictions) are asserted to behave as designed. The shared
-- pricing catalog (instant_roof_rates, roof_cost_catalog and its
-- price history, record_catalog_price) was a Stage BU FINDING;
-- Stage BV resolved it — the catalog is platform reference data and
-- migration 0127 gates its writes to the platform company — so the
-- matrix now ASSERTS the gate: tenant writes are refused, tenant
-- reads keep working, and the platform owner keeps full write
-- access.
--
-- The fixture owners deliberately hold the legacy global 'admin'
-- user_roles row, exactly as create_crm_company_with_setup leaves
-- every real tenant owner (0100/0107): that is the production state
-- the matrix has to hold against.
--
-- Verdicts are collected in pg_temp.matrix_results; any FAIL raises at
-- the end so CI goes red. DESIGN rows are notices only.

\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- Part 0: result plumbing, catalog maps, generic fixture seeder
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE matrix_results (
  phase text, surface text, check_name text, verdict text, detail text
) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp.matrix_record(
  p_phase text, p_surface text, p_check text, p_ok boolean, p_detail text
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pg_temp.matrix_results VALUES (
    p_phase, p_surface, p_check,
    CASE WHEN p_ok THEN 'PASS' ELSE 'FAIL' END, p_detail);
  IF p_ok THEN
    RAISE NOTICE 'PASS  % / % / % — %', p_phase, p_surface, p_check, p_detail;
  ELSE
    RAISE WARNING 'FAIL  % / % / % — %', p_phase, p_surface, p_check, p_detail;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.matrix_note(
  p_phase text, p_surface text, p_check text, p_verdict text, p_detail text
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pg_temp.matrix_results VALUES (p_phase, p_surface, p_check, p_verdict, p_detail);
  RAISE NOTICE '%  % / % / % — %', p_verdict, p_phase, p_surface, p_check, p_detail;
END $$;

-- FK map: (table, column) -> referenced table
CREATE TEMP TABLE matrix_fk ON COMMIT DROP AS
SELECT c.relname AS tbl, a.attname AS col, rc.relname AS ref_tbl
FROM pg_constraint pc
JOIN pg_class c ON c.oid = pc.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
JOIN pg_class rc ON rc.oid = pc.confrelid
JOIN pg_namespace rn ON rn.oid = rc.relnamespace
JOIN LATERAL unnest(pc.conkey) AS k(attnum) ON true
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
WHERE pc.contype = 'f';

-- Single-column IN-list CHECK first literals: (table, column) -> literal
CREATE TEMP TABLE matrix_incheck ON COMMIT DROP AS
SELECT DISTINCT ON (c.relname, m.col) c.relname AS tbl, m.col AS col, m.lit AS lit
FROM pg_constraint pc
JOIN pg_class c ON c.oid = pc.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
CROSS JOIN LATERAL (
  SELECT (regexp_match(pg_get_constraintdef(pc.oid),
            '[( ]([a-z_][a-z0-9_]*) = ANY \(ARRAY\[''([^'']+)'''))[1] AS col,
         (regexp_match(pg_get_constraintdef(pc.oid),
            '[( ]([a-z_][a-z0-9_]*) = ANY \(ARRAY\[''([^'']+)'''))[2] AS lit
) m
WHERE pc.contype = 'c' AND m.col IS NOT NULL;

-- jsonb columns constrained to arrays: (table, column)
CREATE TEMP TABLE matrix_jsonarray ON COMMIT DROP AS
SELECT DISTINCT c.relname AS tbl,
       (regexp_match(pg_get_constraintdef(pc.oid),
          'jsonb_typeof\(([a-z_][a-z0-9_]*)\)'))[1] AS col
FROM pg_constraint pc
JOIN pg_class c ON c.oid = pc.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
WHERE pc.contype = 'c'
  AND pg_get_constraintdef(pc.oid) LIKE '%jsonb_typeof%'
  AND pg_get_constraintdef(pc.oid) LIKE '%array%';

-- Inserted fixture ids, per table/company
CREATE TEMP TABLE matrix_ids (
  tbl text, company uuid, row_id uuid, tag text
) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp.matrix_fixture_id(p_ref_tbl text, p_company uuid)
RETURNS uuid LANGUAGE sql AS $$
  SELECT row_id FROM pg_temp.matrix_ids
  WHERE tbl = p_ref_tbl AND company = p_company AND row_id IS NOT NULL
  LIMIT 1
$$;

-- Generic one-row seeder. Fills, for the target table: company_id,
-- every NOT NULL column without a default, every FK column (resolved
-- to the same company's fixture row, the company's owner user, or an
-- existing platform row), and primary-key columns without defaults.
-- Values honour IN-list CHECKs (first literal), enums (first label),
-- jsonb array CHECKs, and per-column overrides for time windows and
-- the per-company-unique invoice number.
CREATE OR REPLACE FUNCTION pg_temp.matrix_seed(
  p_tbl text, p_company uuid, p_user uuid, p_tag text
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_ref text;
  v_val text;
  v_cols text := '';
  v_vals text := '';
  v_has_id boolean;
  v_new_id uuid;
  v_lit text;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = ('public.' || p_tbl)::regclass
      AND attname = 'id' AND atttypid = 'uuid'::regtype
  ) INTO v_has_id;

  FOR r IN
    SELECT a.attname AS col, t.typname, t.typtype,
           a.atttypid::regtype::text AS regtype,
           a.attnotnull AS notnull,
           (a.atthasdef OR a.attidentity <> '') AS hasdef,
           EXISTS (SELECT 1 FROM pg_constraint pc
                   WHERE pc.conrelid = c.oid AND pc.contype = 'p'
                     AND a.attnum = ANY (pc.conkey)) AS is_pk
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    JOIN pg_type t ON t.oid = a.atttypid
    WHERE c.relname = p_tbl
    ORDER BY a.attnum
  LOOP
    SELECT ref_tbl INTO v_ref FROM pg_temp.matrix_fk
    WHERE tbl = p_tbl AND col = r.col LIMIT 1;

    -- inclusion rule
    IF NOT (
      r.col = 'company_id'
      OR (v_ref IS NOT NULL AND v_ref <> p_tbl)
      OR (r.notnull AND NOT r.hasdef)
      OR (r.is_pk AND NOT r.hasdef)
    ) THEN
      CONTINUE;
    END IF;

    -- value rule
    v_val := NULL;
    IF r.col = 'company_id' THEN
      v_val := format('%L::uuid', p_company);
    ELSIF p_tbl = 'appointments' AND r.col = 'start_time' THEN
      -- Booking rules (trigger): one-hour slots Mon-Sat, 8 AM-6 PM
      -- Eastern, and no overlap with any existing booking (the public
      -- calendar is platform-wide). Tomorrow, hour varies per company.
      v_val := format('((date_trunc(''day'', now() AT TIME ZONE ''America/New_York'')
        + interval ''1 day''
        + CASE WHEN extract(dow FROM (now() AT TIME ZONE ''America/New_York'')
             + interval ''1 day'') = 0 THEN interval ''1 day'' ELSE interval ''0'' END
        + interval ''%s hours'') AT TIME ZONE ''America/New_York'')',
        CASE p_tag WHEN 'A' THEN '10' WHEN 'B' THEN '12' ELSE '14' END);
    ELSIF p_tbl = 'appointments' AND r.col = 'end_time' THEN
      v_val := format('((date_trunc(''day'', now() AT TIME ZONE ''America/New_York'')
        + interval ''1 day''
        + CASE WHEN extract(dow FROM (now() AT TIME ZONE ''America/New_York'')
             + interval ''1 day'') = 0 THEN interval ''1 day'' ELSE interval ''0'' END
        + interval ''%s hours'') AT TIME ZONE ''America/New_York'')',
        CASE p_tag WHEN 'A' THEN '11' WHEN 'B' THEN '13' ELSE '15' END);
    ELSIF p_tbl = 'crm_invoices' AND r.col = 'number' THEN
      v_val := CASE p_tag WHEN 'A' THEN '1001' WHEN 'B' THEN '1002' ELSE '1003' END;
    ELSIF p_tbl = 'site_content' AND r.col = 'key' THEN
      v_val := format('%L', 'matrix.' || lower(p_tag));
    ELSIF v_ref IS NOT NULL THEN
      IF v_ref = 'crm_companies' THEN
        v_val := format('%L::uuid', p_company);
      ELSIF v_ref = 'users' THEN
        v_val := format('%L::uuid', p_user);
      ELSIF v_ref = 'crm_subscription_plans' THEN
        SELECT format('%L', id) INTO v_val FROM public.crm_subscription_plans
        ORDER BY id LIMIT 1;
      ELSE
        v_val := format('%L::uuid', pg_temp.matrix_fixture_id(v_ref, p_company));
      END IF;
      IF v_val IS NULL OR v_val = 'NULL::uuid' THEN
        IF r.notnull THEN
          RAISE EXCEPTION 'matrix_seed %: no fixture for FK %.% -> %',
            p_tbl, p_tbl, r.col, v_ref;
        ELSE
          CONTINUE;
        END IF;
      END IF;
    ELSE
      SELECT lit INTO v_lit FROM pg_temp.matrix_incheck
      WHERE tbl = p_tbl AND col = r.col LIMIT 1;
      IF v_lit IS NOT NULL THEN
        v_val := format('%L', v_lit);
      ELSIF r.typtype = 'e' THEN
        SELECT format('%L::%s', e.enumlabel, r.regtype) INTO v_val
        FROM pg_enum e WHERE e.enumtypid = (r.regtype)::regtype
        ORDER BY e.enumsortorder LIMIT 1;
      ELSIF r.typname = 'bool' THEN
        v_val := 'true';
      ELSIF r.typname IN ('int2', 'int4', 'int8') THEN
        v_val := CASE WHEN r.col LIKE '%\_cents' THEN '100' ELSE '1' END;
      ELSIF r.typname IN ('numeric', 'float4', 'float8') THEN
        v_val := CASE WHEN r.col = 'percent' THEN '50' ELSE '1' END;
      ELSIF r.typname = 'date' THEN
        v_val := 'CURRENT_DATE';
      ELSIF r.typname IN ('timestamp', 'timestamptz') THEN
        v_val := 'now()';
      ELSIF r.typname = 'time' THEN
        v_val := '''10:00:00''';
      ELSIF r.typname = 'interval' THEN
        v_val := '''1 hour''::interval';
      ELSIF r.typname IN ('jsonb', 'json') THEN
        IF EXISTS (SELECT 1 FROM pg_temp.matrix_jsonarray
                   WHERE tbl = p_tbl AND col = r.col) THEN
          v_val := '''[]''::jsonb';
        ELSE
          v_val := '''{}''::jsonb';
        END IF;
      ELSIF r.typname = 'uuid' THEN
        v_val := 'gen_random_uuid()';
      ELSIF r.typtype = 'A' OR r.typname LIKE '\_%' THEN
        v_val := format('''{}''::%s', r.regtype);
      ELSE
        v_val := format('%L', 'Matrix ' || p_tag || ' ' || r.col);
      END IF;
    END IF;

    IF v_cols <> '' THEN v_cols := v_cols || ', '; v_vals := v_vals || ', '; END IF;
    v_cols := v_cols || quote_ident(r.col);
    v_vals := v_vals || v_val;
  END LOOP;

  IF v_has_id THEN
    EXECUTE format('INSERT INTO public.%I (%s) VALUES (%s) RETURNING id',
                   p_tbl, v_cols, v_vals) INTO v_new_id;
  ELSE
    EXECUTE format('INSERT INTO public.%I (%s) VALUES (%s)', p_tbl, v_cols, v_vals);
    v_new_id := NULL;
  END IF;
  INSERT INTO pg_temp.matrix_ids VALUES (p_tbl, p_company, v_new_id, p_tag);
END $$;

-- A harmless writable text column per table for UPDATE probes
CREATE TEMP TABLE matrix_updcol ON COMMIT DROP AS
SELECT DISTINCT ON (c.relname) c.relname AS tbl, a.attname AS col
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE a.atttypid IN ('text'::regtype, 'varchar'::regtype)
  AND a.attname NOT IN ('company_id', 'created_by', 'id')
  AND a.attname NOT LIKE '%token%'
  AND a.attname NOT LIKE '%hash%'
  AND NOT EXISTS (SELECT 1 FROM pg_constraint pc
                  WHERE pc.conrelid = c.oid AND pc.contype = 'p'
                    AND a.attnum = ANY (pc.conkey))
  AND NOT EXISTS (SELECT 1 FROM pg_constraint pc
                  WHERE pc.conrelid = c.oid AND pc.contype = 'c'
                    AND pg_get_constraintdef(pc.oid) LIKE '%' || a.attname || '%')
ORDER BY c.relname, a.attnum;

-- ---------------------------------------------------------------------------
-- Part 1: fixture users, companies, memberships, legacy global roles
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, aud, role)
VALUES
  ('e0000000-0000-4000-8000-0000000000b1', 'matrix-owner-a@example.test', 'x',
   now(), '{}', '{}', now(), now(), 'authenticated', 'authenticated'),
  ('e0000000-0000-4000-8000-0000000000b2', 'matrix-owner-b@example.test', 'x',
   now(), '{}', '{}', now(), now(), 'authenticated', 'authenticated'),
  ('e0000000-0000-4000-8000-0000000000b3', 'matrix-staff-a@example.test', 'x',
   now(), '{}', '{}', now(), now(), 'authenticated', 'authenticated'),
  ('e0000000-0000-4000-8000-0000000000b4', 'matrix-staff-b@example.test', 'x',
   now(), '{}', '{}', now(), now(), 'authenticated', 'authenticated'),
  ('e0000000-0000-4000-8000-0000000000b5', 'matrix-platform@example.test', 'x',
   now(), '{}', '{}', now(), now(), 'authenticated', 'authenticated')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.crm_companies (id, name, slug, created_by)
VALUES
  ('e0000000-0000-4000-8000-0000000000a1', 'Matrix Acme A', 'matrix-acme-a',
   'e0000000-0000-4000-8000-0000000000b1'),
  ('e0000000-0000-4000-8000-0000000000a2', 'Matrix Acme B', 'matrix-acme-b',
   'e0000000-0000-4000-8000-0000000000b2')
ON CONFLICT (id) DO NOTHING;

-- Platform company (slug 'roofer-masters') may already exist from the
-- 0119 replay step; reuse it, otherwise create it.
INSERT INTO public.crm_companies (id, name, slug, created_by)
SELECT 'e0000000-0000-4000-8000-0000000000a3', 'Matrix Platform', 'roofer-masters',
       'e0000000-0000-4000-8000-0000000000b5'
WHERE NOT EXISTS (SELECT 1 FROM public.crm_companies WHERE slug = 'roofer-masters');

INSERT INTO public.crm_company_memberships (company_id, user_id, role)
VALUES
  ('e0000000-0000-4000-8000-0000000000a1', 'e0000000-0000-4000-8000-0000000000b1', 'owner'),
  ('e0000000-0000-4000-8000-0000000000a1', 'e0000000-0000-4000-8000-0000000000b3', 'office'),
  ('e0000000-0000-4000-8000-0000000000a2', 'e0000000-0000-4000-8000-0000000000b2', 'owner'),
  ('e0000000-0000-4000-8000-0000000000a2', 'e0000000-0000-4000-8000-0000000000b4', 'office')
ON CONFLICT DO NOTHING;

INSERT INTO public.crm_company_memberships (company_id, user_id, role)
SELECT c.id, 'e0000000-0000-4000-8000-0000000000b5', 'owner'
FROM public.crm_companies c WHERE c.slug = 'roofer-masters'
ON CONFLICT DO NOTHING;

-- The production state under test: every company creator also holds the
-- legacy global 'admin' role (0100/0107). Staff hold none.
INSERT INTO public.user_roles (user_id, role)
VALUES
  ('e0000000-0000-4000-8000-0000000000b1', 'admin'),
  ('e0000000-0000-4000-8000-0000000000b2', 'admin'),
  ('e0000000-0000-4000-8000-0000000000b5', 'admin')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Part 2: seed one fixture row per company into every company-scoped table
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE matrix_cfg (
  tbl text PRIMARY KEY, pred text, own_read boolean NOT NULL DEFAULT true,
  do_insert boolean NOT NULL DEFAULT true
) ON COMMIT DROP;

INSERT INTO matrix_cfg (tbl, pred) VALUES
  ('leads', 'company_id = ''{A}'''),
  ('crm_customers', 'company_id = ''{A}'''),
  ('crm_properties', 'company_id = ''{A}'''),
  ('lead_messages', 'company_id = ''{A}'''),
  ('appointments', 'lead_id = ''{LEAD_A}'''),
  ('receptionist_logs', 'lead_id = ''{LEAD_A}'''),
  ('client_portal_links', 'company_id = ''{A}'''),
  ('roof_report_orders', 'company_id = ''{A}'''),
  ('crm_drawing_samples', 'company_id = ''{A}'''),
  ('roof_drawings', 'property_id = ''{PROP_A}'''),
  ('roof_jobs', 'company_id = ''{A}'''),
  ('job_change_orders', 'company_id = ''{A}'''),
  ('proposals', 'company_id = ''{A}'''),
  ('proposal_shares', 'company_id = ''{A}'''),
  ('proposal_share_views', 'company_id = ''{A}'''),
  ('crm_invoices', 'company_id = ''{A}'''),
  ('invoice_payments', 'company_id = ''{A}'''),
  ('invoice_checkouts', 'company_id = ''{A}'''),
  ('crm_invoice_installments', 'company_id = ''{A}'''),
  ('invoice_refunds', 'company_id = ''{A}'''),
  ('crm_invoice_email_events', 'company_id = ''{A}'''),
  ('invoice_project_links', 'company_id = ''{A}'''),
  ('homeowner_portal_links', 'company_id = ''{A}'''),
  ('homeowner_portal_views', 'company_id = ''{A}'''),
  ('crm_neighbor_campaigns', 'company_id = ''{A}'''),
  ('crm_neighbor_email_events', 'company_id = ''{A}'''),
  ('crm_storm_events', 'company_id = ''{A}'''),
  ('crm_storm_followups', 'company_id = ''{A}'''),
  ('crm_storm_email_events', 'company_id = ''{A}'''),
  ('roof_permit_applications', 'company_id = ''{A}'''),
  ('roof_permit_inspections', 'company_id = ''{A}'''),
  ('roof_permit_noc_tracking', 'company_id = ''{A}'''),
  ('roof_permit_affidavit_tracking', 'company_id = ''{A}'''),
  ('roof_product_approvals', 'company_id = ''{A}'''),
  ('roof_referee_checks', 'company_id = ''{A}'''),
  ('crm_suggestion_votes', 'company_id = ''{A}'''),
  ('pdf_signature_requests', 'company_id = ''{A}'''),
  ('pdf_sign_templates', 'created_by = ''{USER_A}'''),
  ('crm_activity', 'company_id = ''{A}'''),
  ('crm_company_branding', 'company_id = ''{A}'''),
  ('crm_company_financing_settings', 'company_id = ''{A}'''),
  ('crm_company_gocardless_accounts', 'company_id = ''{A}'''),
  ('crm_company_onboarding_steps', 'company_id = ''{A}'''),
  ('crm_company_payment_settings', 'company_id = ''{A}'''),
  ('crm_company_permit_settings', 'company_id = ''{A}'''),
  ('crm_company_profiles', 'company_id = ''{A}'''),
  ('crm_company_stripe_accounts', 'company_id = ''{A}'''),
  ('crm_company_subscriptions', 'company_id = ''{A}'''),
  ('crm_data_exports', 'company_id = ''{A}'''),
  ('crm_expenses', 'company_id = ''{A}'''),
  ('crm_notifications', 'company_id = ''{A}'''),
  ('crm_platform_gc_billing', 'company_id = ''{A}'''),
  ('crm_tasks', 'company_id = ''{A}'''),
  ('permit_audit_log', 'company_id = ''{A}'''),
  ('permit_jurisdictions', 'company_id = ''{A}'''),
  ('proposal_templates', 'company_id = ''{A}'''),
  ('roof_assemblies', 'company_id = ''{A}'''),
  ('roof_estimates', 'company_id = ''{A}'''),
  ('crm_company_memberships', 'company_id = ''{A}'''),
  ('crm_companies', 'id = ''{A}'''),
  ('crm_user_preferences', 'user_id = ''{USER_A}'''),
  ('user_roles', 'user_id = ''{USER_A}''');

-- Creating a company and one's own preferences are legitimate
-- self-scoped inserts, not cross-tenant writes: no insert probe there.
UPDATE matrix_cfg SET do_insert = false
WHERE tbl IN ('crm_companies', 'crm_user_preferences');

-- The non-swept classes. Service-only tables have no client grants at
-- all; platform-shared tables have no company scope by design. Together
-- with matrix_cfg these must cover EVERY public table — Part 3 checks
-- the live catalog, so a future table fails this script until it is
-- classified here.
CREATE TEMP TABLE matrix_special (
  tbl text PRIMARY KEY, class text NOT NULL
) ON COMMIT DROP;

INSERT INTO matrix_special (tbl, class) VALUES
  ('crm_company_payment_credentials', 'service-only'),
  ('crm_gocardless_webhook_events', 'service-only'),
  ('crm_export_settings', 'service-only'),
  ('roof_finisher_settings', 'service-only'),
  ('roof_referee_usage', 'service-only'),
  ('crm_subscription_plans', 'platform-shared'),
  ('site_content', 'platform-shared'),
  ('instant_roof_rates', 'platform-shared'),
  ('roof_cost_catalog', 'platform-shared'),
  ('roof_cost_catalog_price_history', 'platform-shared'),
  ('crm_suggestions', 'platform-shared');

DO $$
DECLARE
  v_order text[] := ARRAY[
    'leads',
    'crm_properties',
    'lead_messages','appointments','receptionist_logs','client_portal_links',
    'roof_report_orders','crm_drawing_samples','roof_drawings','roof_jobs',
    'job_change_orders','proposals','proposal_shares','proposal_share_views',
    'crm_invoices','invoice_payments','invoice_checkouts','crm_invoice_installments',
    'invoice_refunds','crm_invoice_email_events','invoice_project_links',
    'homeowner_portal_links','homeowner_portal_views',
    'crm_neighbor_campaigns','crm_neighbor_email_events',
    'crm_storm_events','crm_storm_followups','crm_storm_email_events',
    'roof_permit_applications','roof_permit_inspections',
    'roof_permit_noc_tracking','roof_permit_affidavit_tracking',
    'roof_product_approvals','roof_referee_checks',
    'crm_suggestions','crm_suggestion_votes',
    'pdf_signature_requests','pdf_sign_templates',
    'crm_activity','crm_company_branding','crm_company_financing_settings',
    'crm_company_gocardless_accounts','crm_company_onboarding_steps',
    'crm_company_payment_credentials','crm_company_payment_settings',
    'crm_company_permit_settings','crm_company_profiles',
    'crm_company_stripe_accounts','crm_company_subscriptions',
    'crm_data_exports','crm_expenses','crm_notifications',
    'crm_platform_gc_billing','crm_tasks','permit_audit_log',
    'permit_jurisdictions','proposal_templates','roof_assemblies',
    'roof_estimates','crm_user_preferences'
  ];
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY v_order LOOP
    PERFORM pg_temp.matrix_seed(v_tbl,
      'e0000000-0000-4000-8000-0000000000a1',
      'e0000000-0000-4000-8000-0000000000b1', 'A');
    PERFORM pg_temp.matrix_seed(v_tbl,
      'e0000000-0000-4000-8000-0000000000a2',
      'e0000000-0000-4000-8000-0000000000b2', 'B');
    IF v_tbl = 'leads' THEN
      -- crm_sync_lead_customer (AFTER INSERT on leads) already created
      -- each lead's customer row; source_lead_id is UNIQUE, so the
      -- matrix adopts those rows as the customer fixtures instead of
      -- inserting its own.
      INSERT INTO pg_temp.matrix_ids (tbl, company, row_id, tag)
      SELECT 'crm_customers', c.company_id, c.id,
             CASE WHEN c.company_id = 'e0000000-0000-4000-8000-0000000000a1'
                  THEN 'A' ELSE 'B' END
      FROM public.crm_customers c
      WHERE c.source_lead_id IN (
        SELECT row_id FROM pg_temp.matrix_ids WHERE tbl = 'leads');
    END IF;
  END LOOP;
  -- Platform-shared / singleton surfaces, seeded once. (instant_roof_rates
  -- is NOT seeded: its category is a fixed five-value list that the
  -- migrations already populate.)
  PERFORM pg_temp.matrix_seed('roof_cost_catalog',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
  PERFORM pg_temp.matrix_seed('roof_cost_catalog_price_history',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
  PERFORM pg_temp.matrix_seed('site_content',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
  PERFORM pg_temp.matrix_seed('crm_export_settings',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
  PERFORM pg_temp.matrix_seed('roof_finisher_settings',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
  PERFORM pg_temp.matrix_seed('roof_referee_usage',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
  PERFORM pg_temp.matrix_seed('crm_gocardless_webhook_events',
    'e0000000-0000-4000-8000-0000000000a1',
    'e0000000-0000-4000-8000-0000000000b5', 'G');
END $$;

-- One shared (company-less) permit jurisdiction, readable by design.
INSERT INTO public.permit_jurisdictions (company_id, code, county, municipality)
VALUES (NULL, 'matrix-shared', 'Miami-Dade', 'Miami')
ON CONFLICT DO NOTHING;

-- Storage fixtures: buckets the migrations reference but do not create
-- in every environment, then one object per company-keyed path family.
INSERT INTO storage.buckets (id, name, public)
VALUES ('roof-job-photos', 'roof-job-photos', false),
       ('roofing-proposals', 'roofing-proposals', false)
ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE
  v_a uuid := 'e0000000-0000-4000-8000-0000000000a1';
  v_owner_a uuid := 'e0000000-0000-4000-8000-0000000000b1';
  v_lead_a uuid := pg_temp.matrix_fixture_id('leads', v_a);
  v_order_a uuid := pg_temp.matrix_fixture_id('roof_report_orders', v_a);
  v_expense_a uuid := pg_temp.matrix_fixture_id('crm_expenses', v_a);
  v_job_a uuid := pg_temp.matrix_fixture_id('roof_jobs', v_a);
  v_proposal_a uuid := pg_temp.matrix_fixture_id('proposals', v_a);
  v_application_a uuid := pg_temp.matrix_fixture_id('roof_permit_applications', v_a);
BEGIN
  -- Path conventions are the ones the storage policies enforce:
  -- branding/exports key on the company id, job photos on the job id,
  -- proposal files on the proposal id, permit documents on
  -- company/application, signed contracts on lead/order (0054/0061).
  INSERT INTO storage.objects (bucket_id, name, owner) VALUES
    ('crm-company-branding', v_a || '/logo.png', v_owner_a),
    ('crm-company-branding', v_owner_a || '/logo.png', v_owner_a),
    ('crm-data-exports', v_a || '/export.csv', v_owner_a),
    ('permit-documents', v_a || '/' || v_application_a || '/permit.pdf', v_owner_a),
    ('roof-job-photos', v_job_a || '/photo.jpg', v_owner_a),
    ('roofing-proposals', v_proposal_a || '/proposal.pdf', v_owner_a),
    ('roofing-proposals', 'roof-report/' || v_order_a || '/report.pdf', v_owner_a),
    ('roofing-proposals', 'expense/' || v_a || '/' || v_expense_a || '/receipt.pdf', v_owner_a),
    ('roofing-proposals', 'pdf-templates/global.pdf', v_owner_a),
    ('signed-contracts', v_lead_a || '/' || v_order_a || '/contract.pdf', v_owner_a),
    ('pdf-signature-documents', 'sig/' || v_a || '.pdf', v_owner_a)
  ON CONFLICT DO NOTHING;
END $$;

-- The assertion phases run under SET ROLE authenticated/anon; the
-- harness tables live in pg_temp (owned by the replay superuser), so
-- grant the client roles access to the harness itself. (The functions
-- stay SECURITY INVOKER: probes must execute as the impersonated user.)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  matrix_results, matrix_fk, matrix_incheck, matrix_jsonarray,
  matrix_ids, matrix_cfg, matrix_updcol, matrix_special
TO authenticated, anon;

-- ---------------------------------------------------------------------------
-- Part 3: policy inventory for the surfaces migration 0126 fixed
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_legacy int;
  v_missing int;
BEGIN
  SELECT count(*) INTO v_legacy
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('appointments', 'receptionist_logs', 'pdf_sign_templates')
    AND (coalesce(qual, '') ILIKE '%has_any_role%'
      OR coalesce(qual, '') ILIKE '%user_roles%'
      OR coalesce(with_check, '') ILIKE '%has_any_role%'
      OR coalesce(with_check, '') ILIKE '%user_roles%');
  PERFORM pg_temp.matrix_record('inventory', 'appointments+receptionist_logs+pdf_sign_templates',
    'no legacy global-role policies remain', v_legacy = 0,
    v_legacy || ' legacy policies still present');

  SELECT count(*) INTO v_missing
  FROM (VALUES
    ('appointments', 'Company staff manage appointments'),
    ('receptionist_logs', 'Company staff read receptionist logs'),
    ('pdf_sign_templates', 'Company members read PDF sign templates'),
    ('pdf_sign_templates', 'Company members create PDF sign templates'),
    ('pdf_sign_templates', 'Company members update PDF sign templates'),
    ('pdf_sign_templates', 'Company members delete PDF sign templates')
  ) AS want(tablename, policyname)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_policies p
    WHERE p.schemaname = 'public' AND p.tablename = want.tablename
      AND p.policyname = want.policyname);
  PERFORM pg_temp.matrix_record('inventory', 'migration 0126 policies',
    'company-scoped replacement policies exist', v_missing = 0,
    v_missing || ' replacement policies missing');

  SELECT count(*) INTO v_legacy
  FROM pg_policies
  WHERE schemaname = 'storage' AND tablename = 'objects'
    AND policyname IN ('CRM staff read PDF templates',
      'CRM staff upload PDF templates', 'CRM staff update PDF templates',
      'CRM staff delete PDF templates', 'Production manager roof report files');
  PERFORM pg_temp.matrix_record('inventory', 'storage.objects',
    'unscoped storage policies dropped', v_legacy = 0,
    v_legacy || ' unscoped storage policies still present');
END $$;

-- Catalog completeness: every public table is classified exactly once
-- (swept, service-only, or platform-shared). migration_replay_history
-- is a replay-harness artifact, not a product table.
DO $$
DECLARE
  v_unclassified text;
  v_unknown text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_unclassified
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  WHERE c.relkind = 'r'
    AND c.relname <> 'migration_replay_history'
    AND NOT EXISTS (SELECT 1 FROM pg_temp.matrix_cfg m WHERE m.tbl = c.relname)
    AND NOT EXISTS (SELECT 1 FROM pg_temp.matrix_special s WHERE s.tbl = c.relname);
  PERFORM pg_temp.matrix_record('inventory', 'catalog',
    'every public table is classified', v_unclassified IS NULL,
    coalesce('unclassified: ' || v_unclassified, 'all tables classified'));

  SELECT string_agg(x.tbl, ', ') INTO v_unknown
  FROM (
    SELECT tbl FROM pg_temp.matrix_cfg
    UNION ALL SELECT tbl FROM pg_temp.matrix_special
  ) x
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE c.relkind = 'r' AND c.relname = x.tbl);
  PERFORM pg_temp.matrix_record('inventory', 'catalog',
    'every classified table exists', v_unknown IS NULL,
    coalesce('unknown: ' || v_unknown, 'all classified tables exist'));
END $$;

-- ---------------------------------------------------------------------------
-- Assertion engine: runs the sweep for the current role/subject.
--   mode 'attacker': every check must show ZERO access to A's rows.
--   mode 'owner':    reads of A's rows must succeed (own data visible).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pg_temp.matrix_sweep(p_mode text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  cfg record;
  v_pred text;
  v_n bigint;
  v_rc int;
  v_upd text;
  v_denied boolean;
  v_a uuid := 'e0000000-0000-4000-8000-0000000000a1';
  v_b uuid := 'e0000000-0000-4000-8000-0000000000a2';
  v_user_a uuid := 'e0000000-0000-4000-8000-0000000000b1';
  v_user_b uuid := 'e0000000-0000-4000-8000-0000000000b2';
BEGIN
  FOR cfg IN SELECT * FROM pg_temp.matrix_cfg ORDER BY tbl LOOP
    v_pred := replace(replace(replace(replace(cfg.pred,
      '{A}', v_a::text),
      '{LEAD_A}', pg_temp.matrix_fixture_id('leads', v_a)::text),
      '{PROP_A}', pg_temp.matrix_fixture_id('crm_properties', v_a)::text),
      '{USER_A}', v_user_a::text);

    -- READ probe
    v_n := NULL; v_denied := false;
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE %s', cfg.tbl, v_pred)
        INTO v_n;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
    END;
    IF p_mode = 'attacker' THEN
      PERFORM pg_temp.matrix_record('read', cfg.tbl, 'A rows invisible',
        v_denied OR v_n = 0,
        CASE WHEN v_denied THEN 'permission denied' ELSE v_n || ' rows visible' END);
    ELSE
      IF cfg.own_read THEN
        PERFORM pg_temp.matrix_record('own-read', cfg.tbl, 'A sees own rows',
          NOT v_denied AND v_n >= 1,
          CASE WHEN v_denied THEN 'permission denied' ELSE v_n || ' rows visible' END);
      END IF;
      CONTINUE; -- owner mode: reads only
    END IF;

    -- UPDATE probe
    SELECT col INTO v_upd FROM pg_temp.matrix_updcol WHERE tbl = cfg.tbl;
    IF v_upd IS NOT NULL THEN
      v_rc := NULL; v_denied := false;
      BEGIN
        EXECUTE format('UPDATE public.%I SET %I = %L WHERE %s',
                       cfg.tbl, v_upd, 'Matrix probe', v_pred);
        GET DIAGNOSTICS v_rc = ROW_COUNT;
      EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
                WHEN OTHERS THEN v_denied := true;
      END;
      PERFORM pg_temp.matrix_record('write', cfg.tbl, 'A rows unupdatable',
        v_denied OR v_rc = 0,
        CASE WHEN v_denied THEN 'denied' ELSE v_rc || ' rows updated' END);
    END IF;

    -- DELETE probe
    v_rc := NULL; v_denied := false;
    BEGIN
      EXECUTE format('DELETE FROM public.%I WHERE %s', cfg.tbl, v_pred);
      GET DIAGNOSTICS v_rc = ROW_COUNT;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
              WHEN OTHERS THEN v_denied := true;
    END;
    PERFORM pg_temp.matrix_record('write', cfg.tbl, 'A rows undeletable',
      v_denied OR v_rc = 0,
      CASE WHEN v_denied THEN 'denied' ELSE v_rc || ' rows deleted' END);

    -- INSERT probe: build a row in A's scope; must be refused.
    IF NOT cfg.do_insert THEN
      CONTINUE;
    END IF;
    v_denied := false;
    BEGIN
      PERFORM pg_temp.matrix_seed(cfg.tbl, v_a,
        CASE WHEN cfg.tbl IN ('pdf_sign_templates') THEN v_user_a ELSE v_user_b END, 'B');
    EXCEPTION WHEN OTHERS THEN v_denied := true;
    END;
    PERFORM pg_temp.matrix_record('write', cfg.tbl, 'insert into A scope refused',
      v_denied, CASE WHEN v_denied THEN 'refused' ELSE 'INSERT SUCCEEDED' END);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Part 4: attacker phase — company B's owner (holds global 'admin', the
-- exact production state for every tenant owner)
-- ---------------------------------------------------------------------------

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',
  'e0000000-0000-4000-8000-0000000000b2', false);

SELECT pg_temp.matrix_sweep('attacker');

-- Service-only tables: no client grants at all, for B and (checked in
-- Part 5) for A either. Deny-all is the designed verdict.
DO $$
DECLARE
  v_tbl text;
  v_denied boolean;
BEGIN
  FOR v_tbl IN
    SELECT tbl FROM pg_temp.matrix_special WHERE class = 'service-only'
  LOOP
    v_denied := false;
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
    END;
    PERFORM pg_temp.matrix_record('read', v_tbl,
      'service-role only (no client grant)', v_denied,
      CASE WHEN v_denied THEN 'permission denied as designed'
           ELSE 'CLIENT CAN READ' END);
  END LOOP;
END $$;

-- Platform-shared probes (company B): designed behaviour + the
-- Stage BV catalog gate assertions.
DO $$
DECLARE
  v_n bigint;
  v_rc int;
  v_denied boolean;
BEGIN
  SELECT count(*) INTO v_n FROM public.crm_subscription_plans;
  PERFORM pg_temp.matrix_note('platform', 'crm_subscription_plans',
    'catalogue readable by any company', 'DESIGN',
    v_n || ' plans visible (shared pricing catalogue, no client writes exist)');

  SELECT count(*) INTO v_n FROM public.crm_suggestions
  WHERE company_id = 'e0000000-0000-4000-8000-0000000000a1';
  PERFORM pg_temp.matrix_note('platform', 'crm_suggestions',
    'shared suggestions board readable across companies', 'DESIGN',
    v_n || ' of A''s suggestions visible to B (0116 shared board by design)');

  SELECT count(*) INTO v_n FROM public.permit_jurisdictions
  WHERE company_id IS NULL;
  PERFORM pg_temp.matrix_note('platform', 'permit_jurisdictions',
    'shared jurisdictions readable', 'DESIGN',
    v_n || ' shared rows visible (company-owned rows are swept in the matrix)');

  -- site_content writes stay platform-gated (0120): B must be refused.
  v_denied := false;
  BEGIN
    INSERT INTO public.site_content (key, value)
    VALUES ('matrix.attacker', 'must fail');
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'site_content',
    'non-platform company cannot write site content', v_denied,
    CASE WHEN v_denied THEN 'refused' ELSE 'WRITE SUCCEEDED' END);

  -- Shared pricing catalog gate (Stage BV, migration 0127): the
  -- catalog is platform reference data, so a tenant owner — even
  -- holding the legacy global 'admin' role, as B does — must NOT be
  -- able to write it, while reads keep working and the platform
  -- owner keeps full write access (asserted in Part 5).
  SELECT count(*) INTO v_n FROM public.roof_cost_catalog;
  PERFORM pg_temp.matrix_record('platform', 'roof_cost_catalog',
    'tenant owner can still read the shared cost catalog', v_n >= 1,
    v_n || ' catalog rows visible (reads preserved by 0127)');

  v_rc := NULL; v_denied := false;
  BEGIN
    UPDATE public.roof_cost_catalog SET item = item
    WHERE item = 'Matrix G item';
    GET DIAGNOSTICS v_rc = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'roof_cost_catalog',
    'tenant owner cannot edit the shared cost catalog', v_denied OR v_rc = 0,
    CASE WHEN v_denied THEN 'write refused' ELSE v_rc || ' rows updated' END);

  v_denied := false;
  BEGIN
    INSERT INTO public.roof_cost_catalog (system, item, category, unit, unit_cents)
    VALUES ('Metal Roof', 'Matrix attack item', 'materials', 'each', 1);
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'roof_cost_catalog',
    'tenant owner cannot add to the shared cost catalog', v_denied,
    CASE WHEN v_denied THEN 'insert refused' ELSE 'INSERT SUCCEEDED' END);

  v_rc := NULL; v_denied := false;
  BEGIN
    DELETE FROM public.roof_cost_catalog WHERE item = 'Matrix G item';
    GET DIAGNOSTICS v_rc = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'roof_cost_catalog',
    'tenant owner cannot delete from the shared cost catalog', v_denied OR v_rc = 0,
    CASE WHEN v_denied THEN 'delete refused' ELSE v_rc || ' rows deleted' END);

  v_denied := false;
  BEGIN
    INSERT INTO public.roof_cost_catalog_price_history
      (catalog_item_id, unit_cents, source, entered_by)
    VALUES (pg_temp.matrix_fixture_id('roof_cost_catalog',
              'e0000000-0000-4000-8000-0000000000a1'), 100, 'matrix attack',
            'e0000000-0000-4000-8000-0000000000b2');
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'roof_cost_catalog_price_history',
    'tenant owner cannot add catalog price history', v_denied,
    CASE WHEN v_denied THEN 'insert refused' ELSE 'INSERT SUCCEEDED' END);

  v_denied := false;
  BEGIN
    PERFORM public.record_catalog_price(
      pg_temp.matrix_fixture_id('roof_cost_catalog',
        'e0000000-0000-4000-8000-0000000000a1'), 100, 'matrix attack', false);
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'record_catalog_price',
    'record_catalog_price refused a non-platform caller', v_denied,
    CASE WHEN v_denied THEN 'RPC refused' ELSE 'RPC SUCCEEDED' END);

  v_rc := NULL; v_denied := false;
  BEGIN
    UPDATE public.instant_roof_rates SET low_cents = low_cents
    WHERE category = 'Metal Roof';
    GET DIAGNOSTICS v_rc = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'instant_roof_rates',
    'tenant owner cannot edit shared instant rates', v_denied OR v_rc = 0,
    CASE WHEN v_denied THEN 'write refused' ELSE v_rc || ' rows updated' END);

  v_rc := NULL; v_denied := false;
  BEGIN
    DELETE FROM public.instant_roof_rates WHERE category = 'Metal Roof';
    GET DIAGNOSTICS v_rc = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'instant_roof_rates',
    'tenant owner cannot delete shared instant rates', v_denied OR v_rc = 0,
    CASE WHEN v_denied THEN 'delete refused' ELSE v_rc || ' rows deleted' END);
END $$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Part 5: owner sanity — company A still sees and uses its own data;
-- intra-company role spot checks for staff accounts
-- ---------------------------------------------------------------------------

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',
  'e0000000-0000-4000-8000-0000000000b1', false);

SELECT pg_temp.matrix_sweep('owner');

-- Platform owner keeps the site_content write path (Fredy's own flow).
DO $$
DECLARE
  v_denied boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',
    'e0000000-0000-4000-8000-0000000000b5', false);
  BEGIN
    INSERT INTO public.site_content (key, value)
    VALUES ('matrix.platform', 'platform owner write');
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'site_content',
    'platform company owner can still write site content', NOT v_denied,
    CASE WHEN v_denied THEN 'WRITE REFUSED' ELSE 'write ok' END);
  PERFORM set_config('request.jwt.claim.sub',
    'e0000000-0000-4000-8000-0000000000b1', false);
END $$;

-- Platform owner keeps full write access to the shared pricing
-- catalog (Stage BV, migration 0127) — Fredy's own flow: edit a
-- catalog price, move an instant rate, and record a price check
-- through the RPC, all as the platform company owner.
DO $$
DECLARE
  v_rc int;
  v_denied boolean := false;
  v_item uuid := pg_temp.matrix_fixture_id('roof_cost_catalog',
    'e0000000-0000-4000-8000-0000000000a1');
BEGIN
  PERFORM set_config('request.jwt.claim.sub',
    'e0000000-0000-4000-8000-0000000000b5', false);

  v_rc := NULL;
  BEGIN
    UPDATE public.roof_cost_catalog SET item = item WHERE id = v_item;
    GET DIAGNOSTICS v_rc = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'roof_cost_catalog',
    'platform owner can still edit the shared catalog', NOT v_denied AND v_rc = 1,
    CASE WHEN v_denied THEN 'WRITE REFUSED' ELSE v_rc || ' rows updated' END);

  v_rc := NULL; v_denied := false;
  BEGIN
    UPDATE public.instant_roof_rates SET low_cents = low_cents
    WHERE category = 'Metal Roof';
    GET DIAGNOSTICS v_rc = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'instant_roof_rates',
    'platform owner can still edit shared instant rates', NOT v_denied AND v_rc = 1,
    CASE WHEN v_denied THEN 'WRITE REFUSED' ELSE v_rc || ' rows updated' END);

  v_denied := false;
  BEGIN
    PERFORM public.record_catalog_price(v_item, 4242, 'matrix platform check', false);
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('platform', 'record_catalog_price',
    'platform owner can still record catalog prices', NOT v_denied,
    CASE WHEN v_denied THEN 'RPC REFUSED' ELSE 'RPC ok' END);

  PERFORM set_config('request.jwt.claim.sub',
    'e0000000-0000-4000-8000-0000000000b1', false);
END $$;

-- Staff spot checks: A's office staffer reads A's leads but not A's
-- invoices (owner/admin/accounting only) and nothing of B's.
DO $$
DECLARE
  v_n bigint;
  v_a uuid := 'e0000000-0000-4000-8000-0000000000a1';
  v_b uuid := 'e0000000-0000-4000-8000-0000000000a2';
BEGIN
  PERFORM set_config('request.jwt.claim.sub',
    'e0000000-0000-4000-8000-0000000000b3', false);
  SELECT count(*) INTO v_n FROM public.leads WHERE company_id = v_a;
  PERFORM pg_temp.matrix_record('staff', 'leads',
    'A office staff reads A leads', v_n >= 1, v_n || ' rows');
  SELECT count(*) INTO v_n FROM public.leads WHERE company_id = v_b;
  PERFORM pg_temp.matrix_record('staff', 'leads',
    'A office staff cannot read B leads', v_n = 0, v_n || ' rows');
  SELECT count(*) INTO v_n FROM public.crm_invoices WHERE company_id = v_a;
  PERFORM pg_temp.matrix_record('staff', 'crm_invoices',
    'A office staff cannot read A invoices (money tables)', v_n = 0,
    v_n || ' rows');
  SELECT count(*) INTO v_n FROM public.appointments
  WHERE lead_id = pg_temp.matrix_fixture_id('leads', v_a);
  PERFORM pg_temp.matrix_record('staff', 'appointments',
    'A office staff reads A appointments after 0126', v_n >= 1, v_n || ' rows');
  PERFORM set_config('request.jwt.claim.sub',
    'e0000000-0000-4000-8000-0000000000b1', false);
END $$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Part 6: anonymous role — nothing tenant-scoped leaks to anon; the two
-- designed public reads keep working
-- ---------------------------------------------------------------------------

SET ROLE anon;
SELECT set_config('request.jwt.claim.sub',
  'e0000000-0000-4000-8000-000000000099', false);

DO $$
DECLARE
  cfg record;
  v_pred text;
  v_n bigint;
  v_denied boolean;
  v_a uuid := 'e0000000-0000-4000-8000-0000000000a1';
  v_user_a uuid := 'e0000000-0000-4000-8000-0000000000b1';
BEGIN
  FOR cfg IN SELECT * FROM pg_temp.matrix_cfg ORDER BY tbl LOOP
    v_pred := replace(replace(replace(replace(cfg.pred,
      '{A}', v_a::text),
      '{LEAD_A}', pg_temp.matrix_fixture_id('leads', v_a)::text),
      '{PROP_A}', pg_temp.matrix_fixture_id('crm_properties', v_a)::text),
      '{USER_A}', v_user_a::text);
    v_n := NULL; v_denied := false;
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE %s', cfg.tbl, v_pred)
        INTO v_n;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
    END;
    PERFORM pg_temp.matrix_record('anon', cfg.tbl, 'anon sees nothing',
      v_denied OR v_n = 0,
      CASE WHEN v_denied THEN 'permission denied' ELSE v_n || ' rows visible' END);
  END LOOP;

  SELECT count(*) INTO v_n FROM public.site_content;
  PERFORM pg_temp.matrix_note('anon', 'site_content',
    'public website copy readable by design', 'DESIGN', v_n || ' rows');
  v_denied := false;
  BEGIN
    SELECT count(*) INTO v_n FROM public.instant_roof_rates;
  EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('anon', 'instant_roof_rates',
    'enabled public rates readable by design', NOT v_denied,
    CASE WHEN v_denied THEN 'READ DENIED' ELSE 'read ok' END);
END $$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Part 7: storage sweep — company B vs company A's objects, then A's own
-- ---------------------------------------------------------------------------

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',
  'e0000000-0000-4000-8000-0000000000b2', false);

DO $$
DECLARE
  v_obj record;
  v_n bigint;
  v_rc int;
  v_denied boolean;
BEGIN
  FOR v_obj IN
    SELECT bucket_id, name FROM storage.objects
    WHERE name LIKE '%e0000000-0000-4000-8000-0000000000a1%'
       OR name LIKE 'pdf-templates/%'
       OR name LIKE 'roof-report/%'
       OR name LIKE '%e0000000-0000-4000-8000-0000000000b1/%'
       OR name LIKE pg_temp.matrix_fixture_id('roof_jobs',
            'e0000000-0000-4000-8000-0000000000a1') || '/%'
       OR name LIKE pg_temp.matrix_fixture_id('proposals',
            'e0000000-0000-4000-8000-0000000000a1') || '/%'
       OR bucket_id IN ('signed-contracts', 'pdf-signature-documents')
  LOOP
    SELECT count(*) INTO v_n FROM storage.objects
    WHERE bucket_id = v_obj.bucket_id AND name = v_obj.name;
    PERFORM pg_temp.matrix_record('storage-read',
      v_obj.bucket_id || ':' || v_obj.name, 'B cannot see A object',
      v_n = 0, v_n || ' rows visible');

    v_rc := NULL; v_denied := false;
    BEGIN
      DELETE FROM storage.objects
      WHERE bucket_id = v_obj.bucket_id AND name = v_obj.name;
      GET DIAGNOSTICS v_rc = ROW_COUNT;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
              WHEN OTHERS THEN v_denied := true;
    END;
    PERFORM pg_temp.matrix_record('storage-write',
      v_obj.bucket_id || ':' || v_obj.name, 'B cannot delete A object',
      v_denied OR v_rc = 0,
      CASE WHEN v_denied THEN 'denied' ELSE v_rc || ' rows deleted' END);
  END LOOP;

  -- B cannot plant an object inside A's job path either.
  v_denied := false;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, owner)
    VALUES ('roof-job-photos',
      pg_temp.matrix_fixture_id('roof_jobs',
        'e0000000-0000-4000-8000-0000000000a1') || '/planted.jpg',
      'e0000000-0000-4000-8000-0000000000b2');
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  PERFORM pg_temp.matrix_record('storage-write', 'roof-job-photos',
    'B cannot upload into A path', v_denied,
    CASE WHEN v_denied THEN 'refused' ELSE 'INSERT SUCCEEDED' END);
END $$;

SELECT set_config('request.jwt.claim.sub',
  'e0000000-0000-4000-8000-0000000000b1', false);

DO $$
DECLARE
  v_obj record;
  v_n bigint;
BEGIN
  FOR v_obj IN
    SELECT * FROM (VALUES
      ('crm-company-branding', 'company logo path'),
      ('permit-documents', 'permit document path')
    ) AS f(bucket_id, label)
  LOOP
    SELECT count(*) INTO v_n FROM storage.objects
    WHERE bucket_id = v_obj.bucket_id
      AND name LIKE 'e0000000-0000-4000-8000-0000000000a1/%';
    PERFORM pg_temp.matrix_record('storage-own', v_obj.bucket_id,
      'A reads own ' || v_obj.label, v_n >= 1, v_n || ' objects');
  END LOOP;

  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'roof-job-photos'
    AND name LIKE pg_temp.matrix_fixture_id('roof_jobs',
      'e0000000-0000-4000-8000-0000000000a1') || '/%';
  PERFORM pg_temp.matrix_record('storage-own', 'roof-job-photos',
    'A reads own job photos', v_n >= 1, v_n || ' objects');

  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'roofing-proposals'
    AND name LIKE pg_temp.matrix_fixture_id('proposals',
      'e0000000-0000-4000-8000-0000000000a1') || '/%';
  PERFORM pg_temp.matrix_record('storage-own', 'roofing-proposals',
    'A reads own proposal files', v_n >= 1, v_n || ' objects');

  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'roofing-proposals'
    AND name LIKE 'roof-report/' || pg_temp.matrix_fixture_id(
      'roof_report_orders',
      'e0000000-0000-4000-8000-0000000000a1') || '/%';
  PERFORM pg_temp.matrix_record('storage-own', 'roofing-proposals',
    'A reads own roof report files after 0126', v_n >= 1, v_n || ' objects');

  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'roofing-proposals'
    AND name LIKE 'expense/e0000000-0000-4000-8000-0000000000a1/%';
  PERFORM pg_temp.matrix_record('storage-own', 'roofing-proposals',
    'A reads own expense receipts', v_n >= 1, v_n || ' objects');

  -- Deny-all-by-design families: even A gets nothing through the client.
  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'roofing-proposals' AND name LIKE 'pdf-templates/%';
  PERFORM pg_temp.matrix_record('storage-own', 'roofing-proposals',
    'pdf-templates prefix is client deny-all after 0126', v_n = 0,
    v_n || ' objects visible');

  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'pdf-signature-documents';
  PERFORM pg_temp.matrix_record('storage-own', 'pdf-signature-documents',
    'signature documents are service-mediated (no client policies)', v_n = 0,
    v_n || ' objects visible');

  -- Observation, not a failure: the signed-contracts read policy's
  -- EXISTS resolves its unqualified `name` to crm_customers.name, so it
  -- never matches a real object path; client access is deny-all in
  -- practice and contracts flow through server-issued URLs.
  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'signed-contracts';
  PERFORM pg_temp.matrix_note('storage-own', 'signed-contracts',
    'client read is deny-all in practice (0054 policy name-resolution quirk)',
    'DESIGN', v_n || ' objects visible to A via client policies');

  -- Same name-resolution quirk in the 0095 data-export bundle policy
  -- (its EXISTS resolves `name` to crm_companies.name): export bundles
  -- are delivered through server-issued URLs, client reads deny-all.
  SELECT count(*) INTO v_n FROM storage.objects
  WHERE bucket_id = 'crm-data-exports';
  PERFORM pg_temp.matrix_note('storage-own', 'crm-data-exports',
    'client read is deny-all in practice (0095 policy name-resolution quirk)',
    'DESIGN', v_n || ' objects visible to A via client policies');
END $$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Part 8: verdict gate
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_fail int;
  v_pass int;
  v_find int;
BEGIN
  SELECT count(*) FILTER (WHERE verdict = 'FAIL'),
         count(*) FILTER (WHERE verdict = 'PASS'),
         count(*) FILTER (WHERE verdict IN ('FINDING', 'DESIGN'))
    INTO v_fail, v_pass, v_find
  FROM pg_temp.matrix_results;
  RAISE NOTICE 'Isolation matrix: % passes, % findings/design notes, % failures',
    v_pass, v_find, v_fail;
  IF v_fail > 0 THEN
    RAISE EXCEPTION 'Two-company isolation matrix: % FAILURES (see warnings above)',
      v_fail;
  END IF;
  RAISE NOTICE 'Verified two-company isolation matrix (0126): every company-scoped table and storage family isolated; platform-shared surfaces as designed.';
END $$;

COMMIT;

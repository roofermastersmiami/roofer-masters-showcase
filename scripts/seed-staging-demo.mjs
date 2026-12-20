/**
 * Synthetic demo seed for the STAGING database (Lovable independence,
 * Stage 2). Creates exactly one fake company with fake customers,
 * properties, leads, jobs, a measurement order and a draft proposal, so
 * the staging Worker can be smoke-tested end to end (login, dashboard,
 * leads, proposals, measurement flow).
 *
 * NO production data belongs here — the live copy happens at the Dec 20
 * wake (Stage 3) by pg_dump, never through this script. Every row is
 * plainly synthetic (555 phone numbers, @example.invalid emails, "Demo"
 * names) and the whole company is removable by deleting the demo company.
 *
 * The company itself is created through the app's real self-serve RPC
 * (public.create_crm_company_with_setup) as a demo auth user, mirroring
 * the CI replay's proven pattern, so the seed exercises the same path a
 * real signup takes (slug, profile, trial subscription, onboarding,
 * owner membership, admin role).
 *
 * Usage:
 *   STAGING_SUPABASE_DB_URL=postgres://… node scripts/seed-staging-demo.mjs
 *
 * Demo login (staging only — printed because Fredy needs it to smoke
 * test; it protects nothing real):
 *   email:    staging-demo@example.invalid
 *   password: StagingDemo!2026
 * If the direct-inserted login does not take on the project (Auth schema
 * details vary), sign up with any email at the staging /auth page and
 * run the "link SQL" this script prints at the end to attach that user
 * to the demo company as its owner.
 */
import postgres from "postgres";

const databaseUrl = process.env.STAGING_SUPABASE_DB_URL;
if (!databaseUrl) {
  console.error(
    "STAGING_SUPABASE_DB_URL is not set — see scripts/bootstrap-staging-db.mjs for where the value comes from.",
  );
  process.exit(2);
}

const DEMO_USER_ID = "d3d3d3d3-0000-4000-8000-000000000d01";
const DEMO_EMAIL = "staging-demo@example.invalid";
const DEMO_PASSWORD = "StagingDemo!2026";
const DEMO_COMPANY_NAME = "Staging Demo Roofing Co";

const db = postgres(databaseUrl, { max: 1, prepare: false });

async function hasColumn(table, column) {
  const rows = await db`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
  `;
  return rows.length > 0;
}

try {
  // --- Demo owner (idempotent) -------------------------------------------
  await db`
    INSERT INTO auth.users (
      id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) VALUES (
      ${DEMO_USER_ID}, 'authenticated', 'authenticated', ${DEMO_EMAIL},
      crypt(${DEMO_PASSWORD}, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"staging_demo":true}'::jsonb, now(), now()
    ) ON CONFLICT (id) DO NOTHING
  `;
  try {
    await db`
      INSERT INTO auth.identities (user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      VALUES (
        ${DEMO_USER_ID}, ${DEMO_USER_ID},
        ${JSON.stringify({ sub: DEMO_USER_ID, email: DEMO_EMAIL })}::jsonb,
        'email', now(), now(), now()
      ) ON CONFLICT DO NOTHING
    `;
  } catch (e) {
    console.warn(
      `note: auth.identities insert skipped (${e.message}). If the demo login does not take, use the link SQL printed at the end with a UI signup instead.`,
    );
  }
  console.log(`demo owner ready: ${DEMO_EMAIL}`);

  // --- Demo company through the real setup RPC ----------------------------
  let companyId;
  const existing = await db`
    SELECT id FROM public.crm_companies WHERE created_by = ${DEMO_USER_ID} LIMIT 1
  `;
  if (existing.length > 0) {
    companyId = existing[0].id;
    console.log(`demo company already exists: ${companyId}`);
  } else {
    await db`SELECT set_config('request.jwt.claim.sub', ${DEMO_USER_ID}, false)`;
    const [row] = await db`
      SELECT public.create_crm_company_with_setup(
        ${DEMO_COMPANY_NAME}, '305-555-0100', 'Miami-Dade and Broward'
      ) AS company_id
    `;
    companyId = row.company_id;
    console.log(`demo company created via setup RPC: ${companyId}`);
  }

  // --- Fake customers + properties ---------------------------------------
  const customers = [
    {
      name: "Sample Customer A (Demo)",
      phone: "305-555-0111",
      email: "sample-a@example.invalid",
      address: "123 Demo Palmetto Way, Miami, FL 33177",
    },
    {
      name: "Sample Customer B (Demo)",
      phone: "305-555-0112",
      email: "sample-b@example.invalid",
      address: "456 Demo Coral Ave, Hialeah, FL 33010",
    },
    {
      name: "Sample Customer C (Demo)",
      phone: "305-555-0113",
      email: "sample-c@example.invalid",
      address: "789 Demo Biscayne Blvd, Miami, FL 33132",
    },
  ];
  const customerIds = [];
  for (const c of customers) {
    const found = await db`
      SELECT id FROM public.crm_customers WHERE company_id = ${companyId} AND email = ${c.email} LIMIT 1
    `;
    if (found.length > 0) {
      customerIds.push(found[0].id);
      continue;
    }
    const [inserted] = await db`
      INSERT INTO public.crm_customers (name, phone, email, billing_address, company_id)
      VALUES (${c.name}, ${c.phone}, ${c.email}, ${c.address}, ${companyId})
      RETURNING id
    `;
    customerIds.push(inserted.id);
    await db`
      INSERT INTO public.crm_properties (company_id, customer_id, label, address, notes)
      VALUES (${companyId}, ${inserted.id}, 'Primary property', ${c.address}, 'Synthetic staging demo property.')
      ON CONFLICT (customer_id, address) DO NOTHING
    `;
  }
  console.log(`customers ready: ${customerIds.length}`);

  // --- Fake leads (public site pipeline) ----------------------------------
  const leadsHaveCompany = await hasColumn("leads", "company_id");
  const statusRows = await db`
    SELECT e.enumlabel FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'lead_status' ORDER BY e.enumsortorder
  `;
  const statuses = statusRows.map((r) => r.enumlabel);
  const leadSeeds = [
    { name: "Demo Lead One", service: "Metal Roof", status: statuses[0] ?? "new" },
    { name: "Demo Lead Two", service: "Tile Roof", status: statuses[1] ?? statuses[0] ?? "new" },
    {
      name: "Demo Lead Three",
      service: "Shingle Roof",
      status: statuses[2] ?? statuses[0] ?? "new",
    },
    { name: "Demo Lead Four", service: "Flat Roof", status: statuses[0] ?? "new" },
  ];
  let leadCount = 0;
  for (const lead of leadSeeds) {
    const found = await db`
      SELECT id FROM public.leads WHERE name = ${lead.name} AND email = 'demo-lead@example.invalid' LIMIT 1
    `;
    if (found.length > 0) continue;
    if (leadsHaveCompany) {
      await db`
        INSERT INTO public.leads (name, phone, email, service, message, source, status, company_id)
        VALUES (${lead.name}, '305-555-0120', 'demo-lead@example.invalid', ${lead.service},
                'Synthetic staging demo lead.', 'contact'::public.lead_source, ${lead.status}::public.lead_status, ${companyId})
      `;
    } else {
      await db`
        INSERT INTO public.leads (name, phone, email, service, message, source, status)
        VALUES (${lead.name}, '305-555-0120', 'demo-lead@example.invalid', ${lead.service},
                'Synthetic staging demo lead.', 'contact'::public.lead_source, ${lead.status}::public.lead_status)
      `;
    }
    leadCount += 1;
  }
  console.log(`leads inserted: ${leadCount}`);

  // --- Fake jobs, one measurement order, one draft proposal ---------------
  const jobTitles = ["Demo Job — Metal Re-roof (Sample)", "Demo Job — Tile Repair (Sample)"];
  for (const title of jobTitles) {
    const found = await db`
      SELECT id FROM public.roof_jobs WHERE company_id = ${companyId} AND title = ${title} LIMIT 1
    `;
    if (found.length === 0) {
      await db`INSERT INTO public.roof_jobs (title, company_id) VALUES (${title}, ${companyId})`;
    }
  }

  const [property] = await db`
    SELECT id, address FROM public.crm_properties WHERE company_id = ${companyId} LIMIT 1
  `;
  if (property) {
    const existingOrder = await db`
      SELECT id FROM public.roof_report_orders WHERE company_id = ${companyId} AND title = 'Staging Demo Measurement' LIMIT 1
    `;
    if (existingOrder.length === 0) {
      await db`
        INSERT INTO public.roof_report_orders (company_id, customer_id, property_id, address, title, provider, notes)
        VALUES (${companyId}, ${customerIds[0]}, ${property.id}, ${property.address},
                'Staging Demo Measurement', 'manual', 'Synthetic staging demo order.')
      `;
    }
    const existingProposal = await db`
      SELECT id FROM public.proposals WHERE company_id = ${companyId} AND title = 'Staging Demo Proposal' LIMIT 1
    `;
    if (existingProposal.length === 0) {
      await db`
        INSERT INTO public.proposals (title, category, company_id, scope, terms, amount, file_path, status)
        VALUES ('Staging Demo Proposal', 'Metal Roof', ${companyId},
                'Synthetic staging demo scope.', 'Synthetic staging demo terms.',
                25000, 'demo/original.pdf', 'draft')
      `;
    }
  }
  console.log("jobs, measurement order and draft proposal ready.");

  console.log(`
Seed complete. Smoke-test login for the staging app:
  email:    ${DEMO_EMAIL}
  password: ${DEMO_PASSWORD}
  company:  ${DEMO_COMPANY_NAME} (${companyId})

Fallback — if that login does not take, sign up at the staging /auth
page with any email, then attach that account to the demo company by
running this in the Supabase SQL editor:

  INSERT INTO public.crm_company_memberships (company_id, user_id, role)
  SELECT '${companyId}', id, 'owner' FROM auth.users WHERE email = '<the email you signed up with>'
  ON CONFLICT (company_id, user_id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role)
  SELECT id, 'admin' FROM auth.users WHERE email = '<the email you signed up with>'
  ON CONFLICT (user_id, role) DO NOTHING;
`);
} finally {
  await db.end({ timeout: 5 });
}

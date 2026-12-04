import { randomBytes } from "node:crypto";

const bootstrapEmail = projectRef =>
  `crm-staging-bootstrap-${projectRef.toLowerCase()}@example.com`;

async function findAuthUserByEmail({ supabaseUrl, serviceRoleKey, email, fetchImpl }) {
  for (let page = 1; page <= 20; page += 1) {
    const response = await fetchImpl(
      `${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=1000`,
      { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } },
    );
    if (!response.ok) throw new Error(`Staging Auth user lookup failed (HTTP ${response.status}).`);
    const payload = await response.json();
    const users = Array.isArray(payload) ? payload : payload.users;
    if (!Array.isArray(users)) throw new Error("Staging Auth user lookup returned an unexpected response.");
    const match = users.find(user => user.email?.toLowerCase() === email.toLowerCase());
    if (match) return match;
    if (users.length < 1000) return null;
  }
  throw new Error("Could not safely locate the staging bootstrap Auth user within the lookup limit.");
}

async function ensureAuthUser({ projectRef, serviceRoleKey, fetchImpl }) {
  const supabaseUrl = `https://${projectRef}.supabase.co`;
  const email = bootstrapEmail(projectRef);
  const password = randomBytes(48).toString("base64url") + "Aa1!";
  const response = await fetchImpl(`${supabaseUrl}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email,
      password,
      email_confirm: true,
      user_metadata: { staging_bootstrap: true, staging_project_ref: projectRef },
    }),
  });
  if (response.ok) {
    const user = await response.json();
    if (!user.id) throw new Error("Staging Auth API created a user without returning an ID.");
    return user;
  }

  // A previous attempt may have created the Auth user but stopped before its
  // company/membership transaction. Reuse only the deterministic staging user.
  if (response.status === 422 || response.status === 409) {
    const existing = await findAuthUserByEmail({ supabaseUrl, serviceRoleKey, email, fetchImpl });
    if (existing?.id && existing.user_metadata?.staging_bootstrap === true
      && existing.user_metadata?.staging_project_ref === projectRef) return existing;
  }
  throw new Error(`Staging Auth bootstrap failed (HTTP ${response.status}); no credential or response body was logged.`);
}

export async function bootstrapStagingCompany({
  sql,
  projectRef,
  serviceRoleKey,
  fetchImpl = fetch,
}) {
  const user = await ensureAuthUser({ projectRef, serviceRoleKey, fetchImpl });
  const companyName = `Roofer Masters Staging ${projectRef.slice(0, 6)}`;

  await sql.begin(async tx => {
    const companies = await tx`
      select id, name, created_by from public.crm_companies
      order by created_at, id
    `;
    if (companies.length > 1) {
      throw new Error("Staging bootstrap requires a clean database with no more than one company; refusing to guess ownership.");
    }

    let companyId;
    if (companies.length === 1) {
      const company = companies[0];
      if (company.created_by !== user.id || company.name !== companyName) {
        throw new Error("The existing staging company is not the verified bootstrap company; refusing to claim it.");
      }
      companyId = company.id;
    } else {
      const inserted = await tx`
        insert into public.crm_companies(name, created_by)
        values (${companyName}, ${user.id})
        returning id
      `;
      companyId = inserted[0].id;
    }

    const memberships = await tx`
      select role from public.crm_company_memberships
      where company_id = ${companyId} and user_id = ${user.id}
    `;
    if (memberships.length && memberships[0].role !== "owner") {
      throw new Error("Staging bootstrap Auth user already has a non-owner membership; refusing to alter it.");
    }
    if (!memberships.length) {
      await tx`
        insert into public.crm_company_memberships(company_id, user_id, role)
        values (${companyId}, ${user.id}, 'owner')
      `;
    }
  });

  return { userId: user.id, companyName };
}

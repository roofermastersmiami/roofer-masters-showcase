// tenant-audit: reviewed — every read and write is scoped to the source
// lead's company_id: match candidates are listed within that company only,
// customer updates carry the company filter, and the lead link is the
// (source_lead_id, company_id) foreign key. Callers authorize before
// invoking: verified company membership for signed-in calls, or a verified
// capability-token signature for the public proposal-signing path.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  customerCompletion,
  planCustomerEnsure,
  type CustomerEnsureCandidate,
  type CustomerEnsureLead,
} from "./customer-ensure";

/**
 * Data access for the lead -> customer guarantee, isolated behind an
 * interface so the orchestration can be unit-tested with a fake store.
 * Implementations must scope every operation to the lead's company.
 */
export interface EnsureStore {
  getLead(leadId: string): Promise<CustomerEnsureLead | null>;
  listCompanyCustomers(companyId: string): Promise<CustomerEnsureCandidate[]>;
  insertCustomer(row: {
    id: string;
    company_id: string;
    source_lead_id: string;
    name: string;
    phone: string;
    email: string;
    billing_address: string;
  }): Promise<void>;
  updateCustomer(
    id: string,
    companyId: string,
    patch: Partial<Pick<CustomerEnsureCandidate, "name" | "phone" | "email" | "billing_address">>,
  ): Promise<void>;
  setCustomerSourceLead(id: string, companyId: string, leadId: string): Promise<void>;
  setLeadCustomer(leadId: string, companyId: string, customerId: string): Promise<void>;
  ensureProperty(customerId: string, companyId: string, address: string): Promise<void>;
}

export interface CustomerEnsureResult {
  customerId: string;
  action: "already_linked" | "linked" | "created";
  via?: "customer_id" | "record_id" | "email" | "phone";
}

/**
 * Guarantee that the lead has exactly one complete, linked CRM customer.
 * Idempotent: when the link already exists the only possible writes are
 * blank-field completion and repairing `leads.customer_id`. A concurrent
 * ensure can race the link/create write into the unique
 * `source_lead_id` constraint; that is resolved by re-reading once and
 * accepting the now-linked record.
 */
export async function applyCustomerEnsure(
  store: EnsureStore,
  leadId: string,
  createId: () => string = () => crypto.randomUUID(),
): Promise<CustomerEnsureResult | null> {
  const lead = await store.getLead(leadId);
  if (!lead) return null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const candidates = await store.listCompanyCustomers(lead.company_id);
    const plan = planCustomerEnsure(lead, candidates);
    try {
      if (plan.kind === "linked") {
        const patch = customerCompletion(lead, plan.customer);
        if (Object.keys(patch).length)
          await store.updateCustomer(plan.customer.id, lead.company_id, patch);
        if (lead.customer_id !== plan.customer.id)
          await store.setLeadCustomer(lead.id, lead.company_id, plan.customer.id);
        return { customerId: plan.customer.id, action: "already_linked" };
      }
      if (plan.kind === "link") {
        await store.setCustomerSourceLead(plan.customer.id, lead.company_id, lead.id);
        const patch = customerCompletion(lead, plan.customer);
        if (Object.keys(patch).length)
          await store.updateCustomer(plan.customer.id, lead.company_id, patch);
        if (lead.customer_id !== plan.customer.id)
          await store.setLeadCustomer(lead.id, lead.company_id, plan.customer.id);
        if (lead.address?.trim())
          await store.ensureProperty(plan.customer.id, lead.company_id, lead.address.trim());
        return { customerId: plan.customer.id, action: "linked", via: plan.via };
      }
      // plan.kind === "create": follow the sync convention that the
      // customer id equals the lead id unless that id is already taken.
      const newId = candidates.some((c) => c.id === lead.id) ? createId() : lead.id;
      await store.insertCustomer({
        id: newId,
        company_id: lead.company_id,
        source_lead_id: lead.id,
        name: lead.name,
        phone: lead.phone ?? "",
        email: lead.email ?? "",
        billing_address: lead.address ?? "",
      });
      if (lead.customer_id !== newId) await store.setLeadCustomer(lead.id, lead.company_id, newId);
      if (lead.address?.trim())
        await store.ensureProperty(newId, lead.company_id, lead.address.trim());
      return { customerId: newId, action: "created" };
    } catch (error) {
      if (attempt === 1) throw error;
      // A concurrent ensure may have won the link/create race; loop once
      // to re-plan against fresh state before giving up.
      const fresh = await store.listCompanyCustomers(lead.company_id);
      if (!fresh.some((c) => c.source_lead_id === lead.id)) throw error;
    }
  }
  return null;
}

/** The production store, backed by a service-role Supabase client. */
export function createSupabaseEnsureStore(admin: SupabaseClient<Database>): EnsureStore {
  return {
    async getLead(leadId) {
      const { data, error } = await admin
        .from("leads")
        .select("id, company_id, name, phone, email, address, customer_id")
        .eq("id", leadId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async listCompanyCustomers(companyId) {
      const { data, error } = await admin
        .from("crm_customers")
        .select("id, company_id, source_lead_id, name, phone, email, billing_address, created_at")
        .eq("company_id", companyId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    async insertCustomer(row) {
      const { error } = await admin.from("crm_customers").insert(row);
      if (error) throw error;
    },
    async updateCustomer(id, companyId, patch) {
      const { error } = await admin
        .from("crm_customers")
        .update(patch)
        .eq("id", id)
        .eq("company_id", companyId);
      if (error) throw error;
    },
    async setCustomerSourceLead(id, companyId, leadId) {
      const { error } = await admin
        .from("crm_customers")
        .update({ source_lead_id: leadId })
        .eq("id", id)
        .eq("company_id", companyId)
        .is("source_lead_id", null);
      if (error) throw error;
    },
    async setLeadCustomer(leadId, companyId, customerId) {
      const { error } = await admin
        .from("leads")
        .update({ customer_id: customerId })
        .eq("id", leadId)
        .eq("company_id", companyId);
      if (error) throw error;
    },
    async ensureProperty(customerId, companyId, address) {
      const { error } = await admin
        .from("crm_properties")
        .upsert(
          { customer_id: customerId, company_id: companyId, address },
          { onConflict: "customer_id,address", ignoreDuplicates: true },
        );
      if (error) throw error;
    },
  };
}

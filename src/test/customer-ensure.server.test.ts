import { describe, expect, it } from "vitest";
import { applyCustomerEnsure, type EnsureStore } from "@/lib/customer-ensure.server";
import type { CustomerEnsureCandidate, CustomerEnsureLead } from "@/lib/customer-ensure";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const LEAD_ID = "33333333-3333-4333-8333-333333333333";

class FakeStore implements EnsureStore {
  leads = new Map<string, CustomerEnsureLead>();
  customers = new Map<string, CustomerEnsureCandidate>();
  properties: { customer_id: string; address: string }[] = [];
  inserts = 0;
  linkWrites = 0;

  async getLead(leadId: string) {
    return this.leads.get(leadId) ?? null;
  }
  async listCompanyCustomers(companyId: string) {
    return [...this.customers.values()].filter((c) => c.company_id === companyId);
  }
  async insertCustomer(row: {
    id: string;
    company_id: string;
    source_lead_id: string;
    name: string;
    phone: string;
    email: string;
    billing_address: string;
  }) {
    if (this.customers.has(row.id)) throw new Error("duplicate id");
    if ([...this.customers.values()].some((c) => c.source_lead_id === row.source_lead_id))
      throw new Error("unique source_lead_id");
    this.inserts++;
    this.customers.set(row.id, {
      ...row,
      created_at: "2026-12-04T00:00:00.000Z",
    });
  }
  async updateCustomer(
    id: string,
    _companyId: string,
    patch: Partial<Pick<CustomerEnsureCandidate, "name" | "phone" | "email" | "billing_address">>,
  ) {
    const current = this.customers.get(id);
    if (!current) throw new Error("customer unavailable");
    this.customers.set(id, { ...current, ...patch });
  }
  async setCustomerSourceLead(id: string, _companyId: string, leadId: string) {
    const current = this.customers.get(id);
    if (!current) throw new Error("customer unavailable");
    if ([...this.customers.values()].some((c) => c.source_lead_id === leadId && c.id !== id))
      throw new Error("unique source_lead_id");
    this.linkWrites++;
    this.customers.set(id, { ...current, source_lead_id: leadId });
  }
  async setLeadCustomer(leadId: string, _companyId: string, customerId: string) {
    const current = this.leads.get(leadId);
    if (!current) throw new Error("lead unavailable");
    this.leads.set(leadId, { ...current, customer_id: customerId });
  }
  async ensureProperty(customerId: string, _companyId: string, address: string) {
    if (!this.properties.some((p) => p.customer_id === customerId && p.address === address))
      this.properties.push({ customer_id: customerId, address });
  }
}

function seedLead(store: FakeStore, overrides: Partial<CustomerEnsureLead> = {}) {
  const value: CustomerEnsureLead = {
    id: LEAD_ID,
    company_id: COMPANY,
    name: "Maria Perez",
    phone: "(305) 555-0100",
    email: "Maria@Example.com",
    address: "123 Palm Ave, Miami, FL",
    customer_id: null,
    ...overrides,
  };
  store.leads.set(value.id, value);
  return value;
}

function seedCustomer(
  store: FakeStore,
  overrides: Partial<CustomerEnsureCandidate> = {},
): CustomerEnsureCandidate {
  const value: CustomerEnsureCandidate = {
    id: "44444444-4444-4444-8444-444444444444",
    company_id: COMPANY,
    source_lead_id: null,
    name: "Maria Perez",
    phone: "",
    email: "",
    billing_address: "",
    created_at: "2026-11-20T00:00:00.000Z",
    ...overrides,
  };
  store.customers.set(value.id, value);
  return value;
}

describe("applyCustomerEnsure", () => {
  it("creates the customer, links the lead and registers the property", async () => {
    const store = new FakeStore();
    seedLead(store);
    const result = await applyCustomerEnsure(store, LEAD_ID);
    expect(result).toEqual({ customerId: LEAD_ID, action: "created" });
    const created = store.customers.get(LEAD_ID);
    expect(created?.source_lead_id).toBe(LEAD_ID);
    expect(created?.billing_address).toBe("123 Palm Ave, Miami, FL");
    expect(store.leads.get(LEAD_ID)?.customer_id).toBe(LEAD_ID);
    expect(store.properties).toEqual([
      { customer_id: LEAD_ID, address: "123 Palm Ave, Miami, FL" },
    ]);
  });

  it("is idempotent: a second run changes nothing", async () => {
    const store = new FakeStore();
    seedLead(store);
    await applyCustomerEnsure(store, LEAD_ID);
    const again = await applyCustomerEnsure(store, LEAD_ID);
    expect(again).toEqual({ customerId: LEAD_ID, action: "already_linked" });
    expect(store.inserts).toBe(1);
    expect(store.customers.size).toBe(1);
    expect(store.properties).toHaveLength(1);
  });

  it("links an existing unlinked customer by email instead of duplicating", async () => {
    const store = new FakeStore();
    seedLead(store);
    const orphan = seedCustomer(store, { email: "maria@example.com" });
    const result = await applyCustomerEnsure(store, LEAD_ID);
    expect(result).toEqual({ customerId: orphan.id, action: "linked", via: "email" });
    expect(store.inserts).toBe(0);
    expect(store.customers.size).toBe(1);
    expect(store.customers.get(orphan.id)?.source_lead_id).toBe(LEAD_ID);
    expect(store.leads.get(LEAD_ID)?.customer_id).toBe(orphan.id);
    const again = await applyCustomerEnsure(store, LEAD_ID);
    expect(again?.action).toBe("already_linked");
    expect(store.customers.size).toBe(1);
  });

  it("completes blank fields on the linked customer without overwriting edits", async () => {
    const store = new FakeStore();
    seedLead(store);
    const linked = seedCustomer(store, {
      id: LEAD_ID,
      source_lead_id: LEAD_ID,
      phone: "7865550000",
      email: "",
      billing_address: "",
    });
    const result = await applyCustomerEnsure(store, LEAD_ID);
    expect(result?.action).toBe("already_linked");
    const after = store.customers.get(linked.id);
    expect(after?.phone).toBe("7865550000");
    expect(after?.email).toBe("Maria@Example.com");
    expect(after?.billing_address).toBe("123 Palm Ave, Miami, FL");
  });

  it("repairs a drifted leads.customer_id pointer", async () => {
    const store = new FakeStore();
    seedLead(store, { customer_id: "55555555-5555-4555-8555-555555555555" });
    seedCustomer(store, { id: LEAD_ID, source_lead_id: LEAD_ID });
    await applyCustomerEnsure(store, LEAD_ID);
    expect(store.leads.get(LEAD_ID)?.customer_id).toBe(LEAD_ID);
  });

  it("returns null for an unknown lead", async () => {
    const store = new FakeStore();
    expect(await applyCustomerEnsure(store, LEAD_ID)).toBeNull();
  });

  it("survives a concurrent ensure winning the create race", async () => {
    const store = new FakeStore();
    seedLead(store);
    const realInsert = store.insertCustomer.bind(store);
    let raced = false;
    store.insertCustomer = async (row) => {
      if (!raced) {
        raced = true;
        // A concurrent ensure created and linked the customer first.
        store.customers.set(LEAD_ID, {
          id: LEAD_ID,
          company_id: COMPANY,
          source_lead_id: LEAD_ID,
          name: row.name,
          phone: row.phone,
          email: row.email,
          billing_address: row.billing_address,
          created_at: "2026-12-04T00:00:00.000Z",
        });
        throw new Error("unique source_lead_id");
      }
      return realInsert(row);
    };
    const result = await applyCustomerEnsure(store, LEAD_ID);
    expect(result).toEqual({ customerId: LEAD_ID, action: "already_linked" });
    expect(store.customers.size).toBe(1);
  });
});

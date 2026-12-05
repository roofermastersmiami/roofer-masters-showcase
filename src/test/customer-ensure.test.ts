import { describe, expect, it } from "vitest";
import {
  customerCompletion,
  normalizeEmailForMatch,
  normalizePhoneForMatch,
  planCustomerEnsure,
  type CustomerEnsureCandidate,
  type CustomerEnsureLead,
} from "@/lib/customer-ensure";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const OTHER_COMPANY = "22222222-2222-4222-8222-222222222222";
const LEAD_ID = "33333333-3333-4333-8333-333333333333";

function lead(overrides: Partial<CustomerEnsureLead> = {}): CustomerEnsureLead {
  return {
    id: LEAD_ID,
    company_id: COMPANY,
    name: "Maria Perez",
    phone: "(305) 555-0100",
    email: "Maria@Example.com",
    address: "123 Palm Ave, Miami, FL",
    customer_id: null,
    ...overrides,
  };
}

function customer(overrides: Partial<CustomerEnsureCandidate> = {}): CustomerEnsureCandidate {
  return {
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
}

describe("normalizeEmailForMatch", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmailForMatch("  Maria@Example.COM ")).toBe("maria@example.com");
  });
  it("rejects empty and non-email values", () => {
    expect(normalizeEmailForMatch("")).toBeNull();
    expect(normalizeEmailForMatch(null)).toBeNull();
    expect(normalizeEmailForMatch("not-an-email")).toBeNull();
  });
});

describe("normalizePhoneForMatch", () => {
  it("strips formatting and the US country code", () => {
    expect(normalizePhoneForMatch("+1 (305) 555-0100")).toBe("3055550100");
    expect(normalizePhoneForMatch("305-555-0100")).toBe("3055550100");
  });
  it("rejects fragments too short to identify a person", () => {
    expect(normalizePhoneForMatch("555-01")).toBeNull();
    expect(normalizePhoneForMatch("")).toBeNull();
    expect(normalizePhoneForMatch(null)).toBeNull();
  });
});

describe("planCustomerEnsure", () => {
  it("keeps an already-linked customer", () => {
    const linked = customer({ source_lead_id: LEAD_ID });
    expect(planCustomerEnsure(lead(), [linked])).toEqual({ kind: "linked", customer: linked });
  });

  it("links the record the lead already points at", () => {
    const pointed = customer({ id: "55555555-5555-4555-8555-555555555555" });
    const plan = planCustomerEnsure(lead({ customer_id: pointed.id }), [pointed]);
    expect(plan).toEqual({ kind: "link", customer: pointed, via: "customer_id" });
  });

  it("links the unlinked record carrying the lead id (sync convention)", () => {
    const byId = customer({ id: LEAD_ID });
    expect(planCustomerEnsure(lead(), [byId])).toEqual({
      kind: "link",
      customer: byId,
      via: "record_id",
    });
  });

  it("links an unlinked customer with the same email, ignoring case", () => {
    const match = customer({ email: "maria@example.com" });
    expect(planCustomerEnsure(lead(), [match])).toEqual({
      kind: "link",
      customer: match,
      via: "email",
    });
  });

  it("prefers the oldest email match when several exist", () => {
    const newer = customer({
      id: "66666666-6666-4666-8666-666666666666",
      email: "maria@example.com",
      created_at: "2026-11-25T00:00:00.000Z",
    });
    const older = customer({ email: "MARIA@example.com" });
    expect(planCustomerEnsure(lead(), [newer, older])).toEqual({
      kind: "link",
      customer: older,
      via: "email",
    });
  });

  it("links by phone when the email does not match, across formats", () => {
    const match = customer({ email: "other@example.com", phone: "+1 305 555 0100" });
    expect(planCustomerEnsure(lead(), [match])).toEqual({
      kind: "link",
      customer: match,
      via: "phone",
    });
  });

  it("prefers an email match over a phone match on a different record", () => {
    const byPhone = customer({
      id: "77777777-7777-4777-8777-777777777777",
      phone: "3055550100",
    });
    const byEmail = customer({ email: "maria@example.com" });
    expect(planCustomerEnsure(lead(), [byPhone, byEmail])).toEqual({
      kind: "link",
      customer: byEmail,
      via: "email",
    });
  });

  it("never links a customer from another company", () => {
    const foreign = customer({ company_id: OTHER_COMPANY, email: "maria@example.com" });
    expect(planCustomerEnsure(lead(), [foreign])).toEqual({ kind: "create" });
  });

  it("never steals a customer already linked to a different lead", () => {
    const taken = customer({
      source_lead_id: "99999999-9999-4999-8999-999999999999",
      email: "maria@example.com",
      phone: "3055550100",
    });
    expect(planCustomerEnsure(lead(), [taken])).toEqual({ kind: "create" });
  });

  it("creates when nothing matches", () => {
    const stranger = customer({ email: "someone@else.com", phone: "7865559999" });
    expect(planCustomerEnsure(lead(), [stranger])).toEqual({ kind: "create" });
    expect(planCustomerEnsure(lead(), [])).toEqual({ kind: "create" });
  });

  it("does not match on empty lead contact fields", () => {
    const blank = customer({ email: "", phone: "" });
    expect(planCustomerEnsure(lead({ email: null, phone: null }), [blank])).toEqual({
      kind: "create",
    });
  });
});

describe("customerCompletion", () => {
  it("fills only blank fields from the lead", () => {
    const patch = customerCompletion(lead(), customer({ phone: "", email: "" }));
    expect(patch).toEqual({
      phone: "(305) 555-0100",
      email: "Maria@Example.com",
      billing_address: "123 Palm Ave, Miami, FL",
    });
  });

  it("never overwrites values already on the customer record", () => {
    const patch = customerCompletion(
      lead(),
      customer({
        name: "Maria P. (owner edit)",
        phone: "7865550000",
        email: "owner@edit.com",
        billing_address: "9 Other St",
      }),
    );
    expect(patch).toEqual({});
  });
});

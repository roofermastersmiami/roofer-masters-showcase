/**
 * Pure matching logic for the lead -> customer guarantee.
 *
 * Every lead is supposed to have exactly one CRM customer record
 * (`crm_customers.source_lead_id`, unique per lead). A database trigger
 * creates one when a lead is inserted, but signing a proposal or creating
 * a job re-checks the guarantee through `planCustomerEnsure` so a lead
 * that arrived by any other path still ends up with one complete,
 * linked customer — and an existing unlinked customer for the same
 * person is linked instead of duplicated.
 *
 * This module is side-effect free: it only decides what should happen.
 * `customer-ensure.server.ts` executes the plan.
 */

export interface CustomerEnsureLead {
  id: string;
  company_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  customer_id: string | null;
}

export interface CustomerEnsureCandidate {
  id: string;
  company_id: string;
  source_lead_id: string | null;
  name: string;
  phone: string;
  email: string;
  billing_address: string;
  created_at: string;
}

export type CustomerEnsurePlan =
  | { kind: "linked"; customer: CustomerEnsureCandidate }
  | {
      kind: "link";
      customer: CustomerEnsureCandidate;
      via: "customer_id" | "record_id" | "email" | "phone";
    }
  | { kind: "create" };

/** Case/space-insensitive email key; empty or malformed input never matches. */
export function normalizeEmailForMatch(email: string | null | undefined): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) return null;
  return normalized;
}

/**
 * Digits-only phone key. A leading US country code is dropped so
 * "+1 (305) 555-0100" matches "305-555-0100". Fragments shorter than
 * seven digits never match — they are too weak to identify a person.
 */
export function normalizePhoneForMatch(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length < 7) return null;
  return digits;
}

const byCreatedAt = (a: CustomerEnsureCandidate, b: CustomerEnsureCandidate) =>
  a.created_at.localeCompare(b.created_at);

/**
 * Decide how the lead's customer is ensured, in priority order:
 * already linked -> the record the lead (or the lead/customer id
 * convention) already points at -> same-company unlinked customer with
 * the same email -> same phone -> create a new customer.
 * Candidates from another company, or already linked to a different
 * lead, are never chosen.
 */
export function planCustomerEnsure(
  lead: CustomerEnsureLead,
  candidates: CustomerEnsureCandidate[],
): CustomerEnsurePlan {
  const own = candidates.filter((c) => c.company_id === lead.company_id);

  const linked = own.find((c) => c.source_lead_id === lead.id);
  if (linked) return { kind: "linked", customer: linked };

  const unlinked = own.filter((c) => c.source_lead_id === null);

  if (lead.customer_id) {
    const pointed = unlinked.find((c) => c.id === lead.customer_id);
    if (pointed) return { kind: "link", customer: pointed, via: "customer_id" };
  }

  // The lead/customer sync convention uses the lead id as the customer
  // id; an unlinked record carrying that id belongs to this lead.
  const byRecordId = unlinked.find((c) => c.id === lead.id);
  if (byRecordId) return { kind: "link", customer: byRecordId, via: "record_id" };

  const email = normalizeEmailForMatch(lead.email);
  if (email) {
    const matches = unlinked
      .filter((c) => normalizeEmailForMatch(c.email) === email)
      .sort(byCreatedAt);
    if (matches[0]) return { kind: "link", customer: matches[0], via: "email" };
  }

  const phone = normalizePhoneForMatch(lead.phone);
  if (phone) {
    const matches = unlinked
      .filter((c) => normalizePhoneForMatch(c.phone) === phone)
      .sort(byCreatedAt);
    if (matches[0]) return { kind: "link", customer: matches[0], via: "phone" };
  }

  return { kind: "create" };
}

/**
 * Fields that complete a customer from its lead. Only blank customer
 * fields are filled — anything already on the customer record (owner
 * edits included) always wins.
 */
export function customerCompletion(
  lead: CustomerEnsureLead,
  customer: CustomerEnsureCandidate,
): Partial<Pick<CustomerEnsureCandidate, "name" | "phone" | "email" | "billing_address">> {
  const patch: Partial<
    Pick<CustomerEnsureCandidate, "name" | "phone" | "email" | "billing_address">
  > = {};
  if (!customer.name.trim() && lead.name.trim()) patch.name = lead.name.trim();
  if (!customer.phone.trim() && lead.phone?.trim()) patch.phone = lead.phone.trim();
  if (!customer.email.trim() && lead.email?.trim()) patch.email = lead.email.trim();
  if (!customer.billing_address.trim() && lead.address?.trim())
    patch.billing_address = lead.address.trim();
  return patch;
}

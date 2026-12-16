/**
 * Storm follow-ups that create themselves (CRM improvement #6).
 *
 * Fredy's wording: "After a storm passes an area where you've already
 * done work, the CRM flags those past customers for a roof-check
 * follow-up. In South Florida, the week after a storm is when roofs
 * get replaced — and you'd be first in line with people who already
 * know your work."
 *
 * How it works, honestly: there is no weather feed and no automatic
 * storm detection. The owner defines the storm — a name, the date it
 * passed, and the ZIP codes it hit — and the CRM does the rest from
 * data it already holds: past customers (crm_customers) with a
 * property (crm_properties) in one of those ZIPs, plus old leads
 * (leads) whose address sits in one of those ZIPs. Each match becomes
 * a flagged follow-up (crm_storm_followups, migration 0096) with a
 * ready-to-send check-in message.
 *
 * Sending follows the CRM's established honest pattern (proposal
 * sharing, review requests): the CRM has no verified sending service,
 * so a tap opens the owner's own text / email app with the message
 * prefilled, or copies it — a draft is opened, never a delivery
 * claimed. The owner then marks the check-in as sent, which stamps
 * the follow-up row; that stamp, plus the unique (storm, person)
 * indexes in migration 0096, is what guarantees nobody is ever
 * flagged — or asked — twice for the same storm.
 *
 * The check-in offers a roof-check visit and nothing more: no
 * discount, no price promise. Copy rules (hard) are the shared
 * claim-ban list from review requests: never any years-of-experience
 * claim, free-offer wording, or licensed/insured claim — the composed
 * message is checked against the list before it can be shown, and a
 * storm name carrying a banned claim is rejected the same way.
 */
import { parseMeasurementAddress } from "./roof-address-display";
import {
  deepLinkPhone,
  greetingName,
  REVIEW_REQUEST_BANNED_PATTERNS,
  reviewCopyIsClean,
} from "./review-request";

/** crm_activity kind written when a check-in is marked sent. */
export const STORM_FOLLOWUP_ACTIVITY_KIND = "storm_followup";

/**
 * The claim bans are one shared list for every customer-facing message
 * the CRM composes — the review-request list is the enforced source.
 */
export const STORM_BANNED_PATTERNS = REVIEW_REQUEST_BANNED_PATTERNS;

/** True when the text carries none of the banned claims. */
export function stormCopyIsClean(text: string): boolean {
  return reviewCopyIsClean(text);
}

/** A storm ZIP is a plain 5-digit US ZIP. */
export function isStormZip(value: string): boolean {
  return /^\d{5}$/.test(value);
}

/**
 * Pull the ZIP list out of whatever the owner typed or pasted —
 * "33177, 33165 33033" or a pasted line of addresses. Only whole
 * 5-digit groups count (a ZIP+4 contributes its 5-digit base); order
 * is preserved and duplicates are dropped.
 */
export function parseStormZips(input: string): string[] {
  const found = input.match(/\b\d{5}(?:-\d{4})?\b/g) ?? [];
  const zips: string[] = [];
  for (const raw of found) {
    const zip = raw.slice(0, 5);
    if (!zips.includes(zip)) zips.push(zip);
  }
  return zips;
}

/** The 5-digit ZIP of a stored free-text address, or "" when it has none. */
export function zipOfAddress(address: string | null | undefined): string {
  const zip = parseMeasurementAddress(address ?? "").zip;
  const match = /^(\d{5})/.exec(zip);
  return match ? match[1]! : "";
}

export type StormCustomer = {
  id: string;
  company_id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  /** The lead this customer came from, when known (activity/open-lead link). */
  source_lead_id?: string | null;
};

export type StormProperty = {
  id: string;
  company_id: string;
  customer_id: string;
  address: string;
};

export type StormLead = {
  id: string;
  company_id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  status: string;
  /** Set when the lead converted to this customer — the customer row speaks for them. */
  customer_id?: string | null;
};

/** A person already flagged for a storm (the dedupe input). */
export type StormFlaggedRef = {
  customer_id?: string | null;
  lead_id?: string | null;
};

export type StormTarget = {
  kind: "customer" | "lead";
  customerId: string | null;
  leadId: string | null;
  name: string;
  phone: string;
  email: string;
  /** The address that put this person in the storm's path. */
  address: string;
  /** The storm ZIP the address matched. */
  zip: string;
};

function byName(a: StormTarget, b: StormTarget): number {
  return a.name.localeCompare(b.name) || a.zip.localeCompare(b.zip);
}

/**
 * Who gets flagged for a storm: exactly the company's past customers
 * with a property in the storm ZIPs, plus the company's old leads
 * whose address is in the storm ZIPs — nobody else.
 *
 * The exact rules (all pinned by tests):
 * - Company scope is absolute: every input row is filtered to
 *   `companyId` first, so another company's people can never be
 *   flagged even if handed to this function by mistake.
 * - A customer appears once, however many in-area properties they
 *   have; the first in-area property (input order) is the match.
 * - A lead whose work was won is not an "old lead" — a won lead is a
 *   customer. A lead linked to a flagged customer (by the lead's
 *   customer_id, or by being that customer's source lead) is covered
 *   by the customer flag and is not flagged again.
 * - Anyone already flagged for this storm (pending, sent or
 *   dismissed) is excluded, so re-running the scan never re-flags —
 *   and never re-asks — the same person for the same storm.
 */
export function selectStormTargets(input: {
  companyId: string;
  zips: readonly string[];
  customers: readonly StormCustomer[];
  properties: readonly StormProperty[];
  leads: readonly StormLead[];
  alreadyFlagged: readonly StormFlaggedRef[];
}): StormTarget[] {
  const zipSet = new Set(input.zips.filter(isStormZip));
  if (!zipSet.size) return [];
  const flaggedCustomers = new Set(
    input.alreadyFlagged.map((f) => f.customer_id).filter(Boolean) as string[],
  );
  const flaggedLeads = new Set(
    input.alreadyFlagged.map((f) => f.lead_id).filter(Boolean) as string[],
  );

  const customers: StormTarget[] = [];
  const flaggedCustomerIds = new Set<string>();
  const customerSourceLeadIds = new Set<string>();
  for (const customer of input.customers) {
    if (customer.company_id !== input.companyId) continue;
    if (flaggedCustomers.has(customer.id)) continue;
    const property = input.properties.find(
      (p) =>
        p.company_id === input.companyId &&
        p.customer_id === customer.id &&
        zipSet.has(zipOfAddress(p.address)),
    );
    if (!property) continue;
    flaggedCustomerIds.add(customer.id);
    if (customer.source_lead_id) customerSourceLeadIds.add(customer.source_lead_id);
    customers.push({
      kind: "customer",
      customerId: customer.id,
      leadId: customer.source_lead_id ?? null,
      name: customer.name,
      phone: (customer.phone ?? "").trim(),
      email: (customer.email ?? "").trim(),
      address: property.address,
      zip: zipOfAddress(property.address),
    });
  }

  const leads: StormTarget[] = [];
  const seenLeadIds = new Set<string>();
  for (const lead of input.leads) {
    if (lead.company_id !== input.companyId) continue;
    if (lead.status === "won") continue;
    if (flaggedLeads.has(lead.id) || seenLeadIds.has(lead.id)) continue;
    if (lead.customer_id && flaggedCustomerIds.has(lead.customer_id)) continue;
    if (customerSourceLeadIds.has(lead.id)) continue;
    const zip = zipOfAddress(lead.address);
    if (!zipSet.has(zip)) continue;
    seenLeadIds.add(lead.id);
    leads.push({
      kind: "lead",
      customerId: null,
      leadId: lead.id,
      name: lead.name,
      phone: (lead.phone ?? "").trim(),
      email: (lead.email ?? "").trim(),
      address: (lead.address ?? "").trim(),
      zip,
    });
  }

  return [...customers.sort(byName), ...leads.sort(byName)];
}

export type StormCheckInMessage = { subject: string; body: string };

/**
 * Compose the check-in. Warm and short: names the storm, says we're
 * checking in on roofs in their area, and offers a visit to take a
 * look — no discount, no price promise, no banned claim. Throws on a
 * banned claim (including one smuggled in through the storm's name)
 * so a bad message can never reach the send actions.
 */
export function buildStormCheckInMessage(input: {
  customerName: string | null | undefined;
  stormName: string;
  companyName?: string;
  companyPhone?: string;
}): StormCheckInMessage {
  // White-label rule (Dec 14 2026): the check-in carries the SENDING
  // company's own name and phone. No platform fallback — an unset
  // name reads as "your roofing company", and an unset phone drops
  // the call clause and the sign-off phone instead of printing
  // another company's number.
  const company = (input.companyName ?? "").trim() || "your roofing company";
  const phone = (input.companyPhone ?? "").trim();
  const storm = input.stormName.trim().replace(/\s+/g, " ");
  if (!storm) throw new Error("The storm needs a name");
  const first = greetingName(input.customerName);
  const subject = `Checking in after ${storm} — ${company}`;
  const body = [
    first ? `Hi ${first},` : "Hi there,",
    "",
    `This is ${company}. ${storm} came through your area, and we're checking in on the roofs around you — yours included.`,
    "",
    phone
      ? `If you'd like us to come take a look at your roof and make sure everything held up, just reply to this message or call us at ${phone} and we'll set up a visit.`
      : `If you'd like us to come take a look at your roof and make sure everything held up, just reply to this message and we'll set up a visit.`,
    "",
    "Take care,",
    company,
    ...(phone ? [phone] : []),
  ].join("\n");
  if (!stormCopyIsClean(subject) || !stormCopyIsClean(body))
    throw new Error("Storm check-in copy failed the banned-claims check");
  return { subject, body };
}

/** One tap → the owner's texting app, message prefilled (the review-request builders). */
export function stormSmsHref(phone: string | null | undefined, body: string): string {
  const digits = deepLinkPhone(phone);
  return `sms:${digits}?&body=${encodeURIComponent(body)}`;
}

/** One tap → the owner's email app, draft prefilled. */
export function stormMailtoHref(
  email: string | null | undefined,
  message: StormCheckInMessage,
): string {
  return `mailto:${(email ?? "").trim()}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.body)}`;
}

/** Activity-feed line recorded when the owner marks a check-in sent. */
export function stormFollowupActivityBody(stormName: string, personName: string): string {
  const name = personName.trim() || "the homeowner";
  return `Storm check-in sent to ${name} after ${stormName.trim()}.`;
}

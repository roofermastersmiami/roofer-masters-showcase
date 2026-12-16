/**
 * Neighbor Marketing (options program item 4, migration 0111): when
 * a roof job is completed, the owner can run a one-tap same-street
 * campaign to neighbors the company ALREADY has a record of — past
 * customers and leads on the same street as the finished job — plus
 * print a one-page flyer for the street.
 *
 * The recipient rule (pinned by tests, mirrored on the server in
 * neighbor-email.server.ts):
 *
 * - "Same street" is derived from stored addresses with the repo's
 *   existing parser (parseMeasurementAddress): the canonical street
 *   with the house number dropped, compared through
 *   normalizeAddressForComparison so "SW 139th Ct", "Southwest 139th
 *   Court" and "139TH CT" spellings agree. The city must also match
 *   (a same-named street in another city is not the same street);
 *   when either side has no parsed city, the street alone decides.
 * - A recipient is a company past customer with a property on that
 *   street, or a company lead whose address is on that street —
 *   nobody else. No neighbor data is bought, scraped or invented:
 *   a household the CRM holds no record of is never a recipient.
 * - Only recipients WITH an email address can be emailed; the rest
 *   are counted so the UI can say so (the flyer covers them).
 * - The completed job's own household is excluded (same full
 *   address, or the job's own lead/customer): the homeowner who
 *   just got the roof is not a "neighbor" for this campaign.
 * - A won lead is a customer, not a lead; a lead covered by a
 *   selected customer (linked, or the customer's source lead) is
 *   not selected twice. Company scope is absolute.
 *
 * Approval + sending rules (hard):
 * - NOTHING auto-sends, ever. A campaign is 'draft' until the owner
 *   explicitly approves it; the send run refuses anything that is
 *   not 'approved' (see neighborCampaignCanSend).
 * - Sends ride the server SMTP transport behind the SMTP gate: with
 *   email not configured, attempts record as 'skipped' and no
 *   delivery is claimed (neighbor-email.server.ts).
 *
 * Copy rules (hard) are the shared claim-ban list from review
 * requests: never any years-of-experience claim, free-offer
 * wording, or licensed/insured claim — the composed message is
 * checked against the list before it can be shown or sent, and a
 * street or company name carrying a banned claim is rejected the
 * same way.
 */
import { parseMeasurementAddress } from "./roof-address-display";
import { normalizeAddressForComparison } from "./roof-address-compare";
import { greetingName, reviewCopyIsClean } from "./review-request";

/** crm_activity kind written when a neighbor email genuinely sends. */
export const NEIGHBOR_CAMPAIGN_ACTIVITY_KIND = "neighbor_campaign";

/** Max recipients emailed per owner tap — mirrors the storm bulk cap. */
export const NEIGHBOR_CAMPAIGN_SEND_CAP = 100;

/** The job-completion state that makes a neighbor campaign offerable. */
export const NEIGHBOR_CAMPAIGN_JOB_STATUS = "completed";

/**
 * The same-street key for a stored address: the canonical street
 * without its house number, plus the city, both normalized for
 * comparison. "" when the address has no parseable street.
 */
export function streetKeyOfAddress(address: string | null | undefined): string {
  const parsed = parseMeasurementAddress(address ?? "");
  if (!parsed.street) return "";
  const tokens = parsed.street.split(/\s+/).filter(Boolean);
  // Drop the leading house number (the parser keeps it as the first
  // street token); what remains is the street itself.
  const streetTokens = tokens.length && /^\d/.test(tokens[0]!) ? tokens.slice(1) : tokens;
  if (!streetTokens.length) return "";
  const street = normalizeAddressForComparison(streetTokens.join(" "));
  if (!street) return "";
  const city = normalizeAddressForComparison(parsed.city);
  return city ? `${street}|${city}` : street;
}

/** True when two stored addresses sit on the same street (rule above). */
export function sameStreet(a: string | null | undefined, b: string | null | undefined): boolean {
  const keyA = streetKeyOfAddress(a);
  const keyB = streetKeyOfAddress(b);
  if (!keyA || !keyB) return false;
  // When one side has no parsed city its key carries no "|" part;
  // compare street-to-street in that case, full key otherwise.
  const streetOf = (key: string) => key.split("|")[0]!;
  const cityOf = (key: string) => key.split("|")[1] ?? "";
  if (streetOf(keyA) !== streetOf(keyB)) return false;
  const cityA = cityOf(keyA);
  const cityB = cityOf(keyB);
  return !cityA || !cityB || cityA === cityB;
}

/** The street as a person would say it, without the house number: "SW 139th Ct". */
export function streetLabelOfAddress(address: string | null | undefined): string {
  const parsed = parseMeasurementAddress(address ?? "");
  if (!parsed.street) return "";
  const tokens = parsed.street.split(/\s+/).filter(Boolean);
  const streetTokens = tokens.length && /^\d/.test(tokens[0]!) ? tokens.slice(1) : tokens;
  return streetTokens.join(" ");
}

/** The parsed city of a stored address, for flyer/message display. */
export function cityOfAddress(address: string | null | undefined): string {
  return parseMeasurementAddress(address ?? "").city;
}

/** The full-address comparison key (house number included) — the job's own household test. */
function fullAddressKey(address: string | null | undefined): string {
  const parsed = parseMeasurementAddress(address ?? "");
  if (!parsed.street) return "";
  return normalizeAddressForComparison(
    [parsed.street, parsed.city, parsed.state, parsed.zip].filter(Boolean).join(" "),
  );
}

export type NeighborCustomer = {
  id: string;
  company_id: string;
  name: string;
  email?: string | null;
  source_lead_id?: string | null;
};

export type NeighborProperty = {
  id: string;
  company_id: string;
  customer_id: string;
  address: string;
};

export type NeighborLead = {
  id: string;
  company_id: string;
  name: string;
  email?: string | null;
  address?: string | null;
  status: string;
  customer_id?: string | null;
};

export type NeighborRecipient = {
  kind: "customer" | "lead";
  customerId: string | null;
  leadId: string | null;
  name: string;
  email: string;
  /** The same-street address that made this person a neighbor. */
  address: string;
};

function byName(a: NeighborRecipient, b: NeighborRecipient): number {
  return a.name.localeCompare(b.name) || a.address.localeCompare(b.address);
}

/**
 * Who the campaign can email for a completed job: exactly the
 * company's past customers with a property on the job's street and
 * the company's leads on that street, each with an email address —
 * minus the job's own household. People on the street WITHOUT an
 * email are returned separately (noEmail) so the UI can count them
 * honestly; they are never emailed and the flyer is their path.
 */
export function selectNeighborRecipients(input: {
  companyId: string;
  jobAddress: string;
  jobLeadId?: string | null;
  customers: readonly NeighborCustomer[];
  properties: readonly NeighborProperty[];
  leads: readonly NeighborLead[];
}): { recipients: NeighborRecipient[]; noEmail: NeighborRecipient[] } {
  const recipients: NeighborRecipient[] = [];
  const noEmail: NeighborRecipient[] = [];
  if (!streetKeyOfAddress(input.jobAddress)) return { recipients, noEmail };
  const jobFullKey = fullAddressKey(input.jobAddress);
  const isJobHousehold = (address: string) =>
    Boolean(jobFullKey) && fullAddressKey(address) === jobFullKey;

  const selectedCustomerIds = new Set<string>();
  const customerSourceLeadIds = new Set<string>();
  for (const customer of input.customers) {
    if (customer.company_id !== input.companyId) continue;
    if (customer.source_lead_id && customer.source_lead_id === input.jobLeadId) continue;
    const property = input.properties.find(
      (p) =>
        p.company_id === input.companyId &&
        p.customer_id === customer.id &&
        sameStreet(p.address, input.jobAddress) &&
        !isJobHousehold(p.address),
    );
    if (!property) continue;
    selectedCustomerIds.add(customer.id);
    if (customer.source_lead_id) customerSourceLeadIds.add(customer.source_lead_id);
    const entry: NeighborRecipient = {
      kind: "customer",
      customerId: customer.id,
      leadId: customer.source_lead_id ?? null,
      name: customer.name,
      email: (customer.email ?? "").trim(),
      address: property.address,
    };
    (entry.email ? recipients : noEmail).push(entry);
  }

  const seenLeadIds = new Set<string>();
  for (const lead of input.leads) {
    if (lead.company_id !== input.companyId) continue;
    if (lead.status === "won") continue;
    if (input.jobLeadId && lead.id === input.jobLeadId) continue;
    if (seenLeadIds.has(lead.id)) continue;
    if (lead.customer_id && selectedCustomerIds.has(lead.customer_id)) continue;
    if (customerSourceLeadIds.has(lead.id)) continue;
    const address = (lead.address ?? "").trim();
    if (!address || !sameStreet(address, input.jobAddress) || isJobHousehold(address)) continue;
    seenLeadIds.add(lead.id);
    const entry: NeighborRecipient = {
      kind: "lead",
      customerId: null,
      leadId: lead.id,
      name: lead.name,
      email: (lead.email ?? "").trim(),
      address,
    };
    (entry.email ? recipients : noEmail).push(entry);
  }

  recipients.sort(byName);
  noEmail.sort(byName);
  return { recipients, noEmail };
}

export type NeighborCampaignStatus = "draft" | "approved" | "completed";

/**
 * The approval gate, in one place: a campaign may be sent ONLY from
 * the 'approved' state with its approval stamp present. A draft has
 * never been approved; a completed campaign already ran. This is
 * the rule the send server function enforces — an unapproved
 * campaign sends nothing, ever.
 */
export function neighborCampaignCanSend(campaign: {
  status: string;
  approved_at?: string | null;
}): boolean {
  return campaign.status === "approved" && Boolean(campaign.approved_at);
}

export type NeighborMessage = { subject: string; body: string };

/**
 * Compose the neighbor email. Warm and plain: we just finished a
 * roof on their street, the crew is nearby, and if their roof needs
 * attention they can call — no discount, no price promise, no
 * banned claim. Throws on a banned claim (including one smuggled in
 * through the street or company name) so bad copy can never send.
 */
export function buildNeighborMessage(input: {
  neighborName?: string | null;
  streetLabel: string;
  city?: string;
  companyName?: string;
  companyPhone?: string;
}): NeighborMessage {
  // White-label rule (Dec 14 2026): the message carries the SENDING
  // company's own name and phone. No platform fallback — an unset
  // name reads as "your roofing company", and an unset phone swaps
  // the call line for a get-in-touch line and drops the sign-off
  // phone instead of printing another company's number.
  const company = (input.companyName ?? "").trim() || "your roofing company";
  const phone = (input.companyPhone ?? "").trim();
  const street = input.streetLabel.trim().replace(/\s+/g, " ");
  if (!street) throw new Error("The campaign needs the completed job's street");
  const city = (input.city ?? "").trim().replace(/\s+/g, " ");
  const first = greetingName(input.neighborName);
  const subject = `We just finished a roof on ${street} — ${company}`;
  const body = [
    first ? `Hi ${first},` : "Hi there,",
    "",
    `This is ${company}. We just finished a new roof for one of your neighbors on ${street}${city ? ` in ${city}` : ""}, and we wanted to introduce ourselves to the street while our work is right there to see.`,
    "",
    "If you pass by, take a look — that is the standard we bring to every home we work on. And if your own roof is getting older, leaking, or just due for a professional look, we would be glad to come by and talk through what it needs.",
    "",
    phone
      ? `Call us at ${phone} and mention you're on ${street} — we'll take good care of you.`
      : `Mention you're on ${street} when you get in touch — we'll take good care of you.`,
    "",
    "Thank you,",
    company,
    ...(phone ? [phone] : []),
  ].join("\n");
  if (!reviewCopyIsClean(subject) || !reviewCopyIsClean(body))
    throw new Error("Neighbor campaign copy failed the banned-claims check");
  return { subject, body };
}

/** Activity-feed line recorded when a neighbor email genuinely sends. */
export function neighborCampaignActivityBody(streetLabel: string, personName: string): string {
  const name = personName.trim() || "a neighbor";
  return `Neighbor campaign email sent to ${name} for the new roof on ${streetLabel.trim()}.`;
}

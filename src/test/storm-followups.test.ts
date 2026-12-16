import { describe, expect, it } from "vitest";
import {
  buildStormCheckInMessage,
  parseStormZips,
  selectStormTargets,
  stormCopyIsClean,
  stormFollowupActivityBody,
  stormMailtoHref,
  stormSmsHref,
  zipOfAddress,
  type StormCustomer,
  type StormLead,
  type StormProperty,
} from "@/lib/storm-followups";

const COMPANY = "company-1";
const OTHER_COMPANY = "company-2";
const ZIPS = ["33177", "33165"];

const customer = (over: Partial<StormCustomer>): StormCustomer => ({
  id: "cust-1",
  company_id: COMPANY,
  name: "Maria Piega",
  phone: "305-555-0101",
  email: "maria@example.com",
  source_lead_id: null,
  ...over,
});

const property = (over: Partial<StormProperty>): StormProperty => ({
  id: "prop-1",
  company_id: COMPANY,
  customer_id: "cust-1",
  address: "608 Mendoza Ave, Miami, FL 33177",
  ...over,
});

const lead = (over: Partial<StormLead>): StormLead => ({
  id: "lead-1",
  company_id: COMPANY,
  name: "Old Lead",
  phone: "305-555-0102",
  email: "lead@example.com",
  address: "1200 SW 8th St, Miami, FL 33165",
  status: "contacted",
  customer_id: null,
  ...over,
});

function select(over: Partial<Parameters<typeof selectStormTargets>[0]> = {}) {
  return selectStormTargets({
    companyId: COMPANY,
    zips: ZIPS,
    customers: [],
    properties: [],
    leads: [],
    alreadyFlagged: [],
    ...over,
  });
}

describe("storm ZIP parsing", () => {
  it("pulls deduped 5-digit ZIPs out of whatever was typed or pasted", () => {
    expect(parseStormZips("33177, 33165 33033")).toEqual(["33177", "33165", "33033"]);
    expect(parseStormZips("33177, 33177")).toEqual(["33177"]);
    expect(parseStormZips("33177-1234")).toEqual(["33177"]);
    expect(parseStormZips("no zips here")).toEqual([]);
    expect(parseStormZips("")).toEqual([]);
  });

  it("reads the ZIP out of a stored address in any of its spellings", () => {
    expect(zipOfAddress("18100 SW 139th Ct, Miami, FL 33177")).toBe("33177");
    expect(zipOfAddress("608 Mendoza Ave, Miami, FL 33165-0001")).toBe("33165");
    expect(zipOfAddress("18100 Southwest 139th Court, Miami, Miami-Dade County, FL")).toBe("");
    expect(zipOfAddress("")).toBe("");
    expect(zipOfAddress(null)).toBe("");
  });
});

describe("storm targeting", () => {
  it("flags exactly the in-area past customers and old leads", () => {
    const targets = select({
      customers: [
        customer({ id: "cust-in", name: "In Area" }),
        customer({ id: "cust-out", name: "Out Area", source_lead_id: null }),
      ],
      properties: [
        property({ id: "p-in", customer_id: "cust-in" }),
        property({
          id: "p-out",
          customer_id: "cust-out",
          address: "900 Biscayne Blvd, Miami, FL 33132",
        }),
      ],
      leads: [
        lead({ id: "lead-in", name: "Lead In" }),
        lead({ id: "lead-out", name: "Lead Out", address: "1 Palm Ave, Tampa, FL 33602" }),
      ],
    });
    expect(targets.map((t) => t.name)).toEqual(["In Area", "Lead In"]);
    expect(targets[0]).toMatchObject({ kind: "customer", customerId: "cust-in", zip: "33177" });
    expect(targets[1]).toMatchObject({ kind: "lead", leadId: "lead-in", zip: "33165" });
  });

  it("never flags another company's people, even when handed their rows", () => {
    const targets = select({
      customers: [customer({ id: "cust-x", company_id: OTHER_COMPANY })],
      properties: [property({ id: "p-x", company_id: OTHER_COMPANY, customer_id: "cust-x" })],
      leads: [lead({ id: "lead-x", company_id: OTHER_COMPANY })],
    });
    expect(targets).toEqual([]);
    // A property of another company must not put our customer in the storm's path either.
    const cross = select({
      customers: [customer({ id: "cust-1" })],
      properties: [property({ id: "p-y", company_id: OTHER_COMPANY, customer_id: "cust-1" })],
    });
    expect(cross).toEqual([]);
  });

  it("flags a customer once however many in-area properties they have", () => {
    const targets = select({
      customers: [customer({ id: "cust-1" })],
      properties: [
        property({ id: "p-1", customer_id: "cust-1" }),
        property({
          id: "p-2",
          customer_id: "cust-1",
          address: "55 SW 9th St, Miami, FL 33165",
        }),
      ],
    });
    expect(targets).toHaveLength(1);
    expect(targets[0]!.address).toContain("Mendoza");
  });

  it("does not flag a won lead, or a lead a flagged customer already covers", () => {
    const targets = select({
      customers: [customer({ id: "cust-1", source_lead_id: "lead-source" })],
      properties: [property({ customer_id: "cust-1" })],
      leads: [
        lead({ id: "lead-won", status: "won" }),
        lead({ id: "lead-source" }),
        lead({ id: "lead-linked", customer_id: "cust-1" }),
      ],
    });
    expect(targets.map((t) => t.kind)).toEqual(["customer"]);
    expect(targets[0]!.leadId).toBe("lead-source");
  });

  it("never re-flags anyone already flagged for the storm — pending, sent or dismissed", () => {
    const base = {
      customers: [customer({ id: "cust-1" })],
      properties: [property({ customer_id: "cust-1" })],
      leads: [lead({ id: "lead-1" })],
    };
    expect(select(base).map((t) => t.name)).toEqual(["Maria Piega", "Old Lead"]);
    expect(select({ ...base, alreadyFlagged: [{ customer_id: "cust-1" }] })).toHaveLength(1);
    expect(
      select({
        ...base,
        alreadyFlagged: [{ customer_id: "cust-1" }, { lead_id: "lead-1" }],
      }),
    ).toEqual([]);
    // The customer's own source-lead ref also blocks the duplicate.
    expect(
      select({ ...base, alreadyFlagged: [{ customer_id: "cust-1", lead_id: "lead-1" }] }),
    ).toEqual([]);
  });

  it("matches nothing when the storm has no usable ZIPs", () => {
    expect(
      select({
        zips: [],
        customers: [customer({})],
        properties: [property({})],
        leads: [lead({})],
      }),
    ).toEqual([]);
  });
});

describe("storm check-in message", () => {
  const message = buildStormCheckInMessage({
    customerName: "Maria Piega",
    stormName: "Hurricane Milton",
    companyName: "Roofer Masters",
    companyPhone: "305-942-3093",
  });

  it("names the storm, offers a roof-check visit, and carries no banned claim", () => {
    expect(message.subject).toBe("Checking in after Hurricane Milton — Roofer Masters");
    expect(message.body).toContain("Hi Maria,");
    expect(message.body).toContain("come take a look at your roof");
    expect(message.body).toContain("305-942-3093");
    expect(stormCopyIsClean(message.subject)).toBe(true);
    expect(stormCopyIsClean(message.body)).toBe(true);
    // The offer is a visit — no discount and no price promise of any kind.
    expect(message.body).not.toMatch(/discount|% off|deal/i);
  });

  it("greets without a first name when the name is missing", () => {
    const anon = buildStormCheckInMessage({ customerName: "", stormName: "Tropical Storm Alex" });
    expect(anon.body.startsWith("Hi there,")).toBe(true);
  });

  it("rejects a storm name that smuggles in a banned claim", () => {
    expect(() =>
      buildStormCheckInMessage({ customerName: "Maria", stormName: "Free Inspection Week" }),
    ).toThrow(/banned-claims/);
    expect(() =>
      buildStormCheckInMessage({ customerName: "Maria", stormName: "Licensed & Insured Storm" }),
    ).toThrow(/banned-claims/);
    expect(() => buildStormCheckInMessage({ customerName: "Maria", stormName: "  " })).toThrow(
      /needs a name/,
    );
  });

  it("builds the one-tap hrefs from the person's own contact details", () => {
    expect(stormSmsHref("305-555-0101", "hello")).toBe("sms:13055550101?&body=hello");
    const mail = stormMailtoHref("maria@example.com", message);
    expect(mail.startsWith("mailto:maria@example.com?subject=")).toBe(true);
    expect(mail).toContain(encodeURIComponent("Checking in after Hurricane Milton"));
  });

  it("writes the activity line with the storm and the person", () => {
    expect(stormFollowupActivityBody("Hurricane Milton", "Maria Piega")).toBe(
      "Storm check-in sent to Maria Piega after Hurricane Milton.",
    );
  });
});

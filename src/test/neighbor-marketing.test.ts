import { describe, expect, it } from "vitest";
import {
  buildNeighborMessage,
  neighborCampaignCanSend,
  sameStreet,
  selectNeighborRecipients,
  streetKeyOfAddress,
  streetLabelOfAddress,
  NEIGHBOR_CAMPAIGN_SEND_CAP,
} from "@/lib/neighbor-marketing";

const COMPANY = "company-1";
const JOB_ADDRESS = "18100 SW 139th Ct, Miami, FL 33177";

describe("same-street derivation", () => {
  it("matches the same street across house numbers and spellings", () => {
    expect(sameStreet(JOB_ADDRESS, "18124 SW 139th Ct, Miami, FL 33177")).toBe(true);
    expect(sameStreet(JOB_ADDRESS, "18124 Southwest 139th Court, Miami, FL 33177")).toBe(true);
    expect(sameStreet(JOB_ADDRESS, "18124 SW 139TH CT, MIAMI, FL 33177")).toBe(true);
    expect(streetLabelOfAddress(JOB_ADDRESS)).toBe("SW 139th Ct");
    expect(streetKeyOfAddress(JOB_ADDRESS)).toBe(
      streetKeyOfAddress("18200 SW 139th Ct, Miami, FL 33177"),
    );
  });

  it("rejects a different street, a different city, and unparseable addresses", () => {
    expect(sameStreet(JOB_ADDRESS, "18100 SW 140th Ct, Miami, FL 33177")).toBe(false);
    expect(sameStreet(JOB_ADDRESS, "18124 SW 139th Ct, Hialeah, FL 33012")).toBe(false);
    expect(sameStreet(JOB_ADDRESS, "no address here")).toBe(false);
    expect(sameStreet("", JOB_ADDRESS)).toBe(false);
  });
});

describe("selectNeighborRecipients", () => {
  const customers = [
    {
      id: "cust-1",
      company_id: COMPANY,
      name: "Ana Ruiz",
      email: "ana@example.com",
      source_lead_id: "lead-ana",
    },
    { id: "cust-2", company_id: COMPANY, name: "No Email Ned", email: "", source_lead_id: null },
    {
      id: "cust-other",
      company_id: "company-2",
      name: "Other Co",
      email: "x@example.com",
      source_lead_id: null,
    },
    {
      id: "cust-job",
      company_id: COMPANY,
      name: "Job Owner",
      email: "owner@example.com",
      source_lead_id: "lead-job",
    },
  ];
  const properties = [
    {
      id: "prop-1",
      company_id: COMPANY,
      customer_id: "cust-1",
      address: "18124 SW 139th Ct, Miami, FL 33177",
    },
    {
      id: "prop-2",
      company_id: COMPANY,
      customer_id: "cust-2",
      address: "18130 SW 139th Ct, Miami, FL 33177",
    },
    {
      id: "prop-3",
      company_id: COMPANY,
      customer_id: "cust-other",
      address: "18140 SW 139th Ct, Miami, FL 33177",
    },
    { id: "prop-4", company_id: COMPANY, customer_id: "cust-job", address: JOB_ADDRESS },
    {
      id: "prop-5",
      company_id: COMPANY,
      customer_id: "cust-1",
      address: "900 NW 1st St, Miami, FL 33101",
    },
  ];
  const leads = [
    {
      id: "lead-1",
      company_id: COMPANY,
      name: "Leo Park",
      email: "leo@example.com",
      address: "18150 SW 139th Ct, Miami, FL 33177",
      status: "new",
      customer_id: null,
    },
    {
      id: "lead-ana",
      company_id: COMPANY,
      name: "Ana Ruiz",
      email: "ana@example.com",
      address: "18124 SW 139th Ct, Miami, FL 33177",
      status: "contacted",
      customer_id: null,
    },
    {
      id: "lead-job",
      company_id: COMPANY,
      name: "Job Owner",
      email: "owner@example.com",
      address: JOB_ADDRESS,
      status: "won",
      customer_id: "cust-job",
    },
    {
      id: "lead-won",
      company_id: COMPANY,
      name: "Won Wendy",
      email: "w@example.com",
      address: "18160 SW 139th Ct, Miami, FL 33177",
      status: "won",
      customer_id: null,
    },
    {
      id: "lead-far",
      company_id: COMPANY,
      name: "Far Fred",
      email: "f@example.com",
      address: "200 SW 140th Ct, Miami, FL 33177",
      status: "new",
      customer_id: null,
    },
  ];

  it("selects exactly the same-street customers and leads with email", () => {
    const { recipients, noEmail } = selectNeighborRecipients({
      companyId: COMPANY,
      jobAddress: JOB_ADDRESS,
      jobLeadId: "lead-job",
      customers,
      properties,
      leads,
    });
    expect(recipients.map((r) => r.name).sort()).toEqual(["Ana Ruiz", "Leo Park"]);
    // The customer is selected once (her source lead is not a second recipient).
    expect(recipients.filter((r) => r.email === "ana@example.com")).toHaveLength(1);
    expect(noEmail.map((r) => r.name)).toEqual(["No Email Ned"]);
  });

  it("never selects the job's own household, won leads, or another company's people", () => {
    const { recipients, noEmail } = selectNeighborRecipients({
      companyId: COMPANY,
      jobAddress: JOB_ADDRESS,
      jobLeadId: "lead-job",
      customers,
      properties,
      leads,
    });
    const everyone = [...recipients, ...noEmail];
    expect(everyone.map((r) => r.name)).not.toContain("Job Owner");
    expect(everyone.map((r) => r.name)).not.toContain("Won Wendy");
    expect(everyone.map((r) => r.name)).not.toContain("Other Co");
    expect(everyone.map((r) => r.name)).not.toContain("Far Fred");
  });

  it("returns nobody when the job address has no parseable street", () => {
    const { recipients, noEmail } = selectNeighborRecipients({
      companyId: COMPANY,
      jobAddress: "",
      customers,
      properties,
      leads,
    });
    expect(recipients).toEqual([]);
    expect(noEmail).toEqual([]);
  });
});

describe("the approval gate", () => {
  it("only an approved campaign with its stamp can send", () => {
    expect(
      neighborCampaignCanSend({ status: "approved", approved_at: "2026-12-07T00:00:00Z" }),
    ).toBe(true);
    expect(neighborCampaignCanSend({ status: "draft", approved_at: null })).toBe(false);
    expect(neighborCampaignCanSend({ status: "approved", approved_at: null })).toBe(false);
    expect(
      neighborCampaignCanSend({ status: "completed", approved_at: "2026-12-07T00:00:00Z" }),
    ).toBe(false);
  });

  it("mirrors the storm bulk cap of 100 per tap", () => {
    expect(NEIGHBOR_CAMPAIGN_SEND_CAP).toBe(100);
  });
});

describe("buildNeighborMessage", () => {
  it("composes clean copy naming the street and the company phone", () => {
    const message = buildNeighborMessage({
      neighborName: "Ana Ruiz",
      streetLabel: "SW 139th Ct",
      city: "Miami",
      companyName: "Roofer Masters",
      companyPhone: "305-942-3093",
    });
    expect(message.subject).toContain("SW 139th Ct");
    expect(message.body).toContain("Hi Ana,");
    expect(message.body).toContain("305-942-3093");
    expect(message.body.toLowerCase()).not.toContain("licensed");
    expect(message.body.toLowerCase()).not.toMatch(/free (inspection|estimate|quote)/);
    expect(message.body.toLowerCase()).not.toContain("years of experience");
  });

  it("rejects a banned claim smuggled in through the street or company name", () => {
    expect(() =>
      buildNeighborMessage({ streetLabel: "Licensed Way", companyName: "Roofer Masters" }),
    ).toThrow(/banned-claims/);
    expect(() =>
      buildNeighborMessage({ streetLabel: "SW 139th Ct", companyName: "Free Estimate Roofing" }),
    ).toThrow(/banned-claims/);
  });
});

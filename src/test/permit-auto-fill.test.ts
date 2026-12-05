import { describe, expect, it } from "vitest";
import {
  buildPermitAutoFill,
  INSPECTION_TYPES,
  isPlaceholderCustomerName,
  jobForProperty,
  latestProposalFor,
  matchPropertyByAddress,
  missingSourceNotes,
  parcelConfirmationKind,
  parcelConfirmationText,
  PERMIT_TYPES,
  selectOptionsWithLegacy,
  suggestJurisdiction,
} from "@/lib/permit-auto-fill";
import { REQUIRED_INSPECTION_TYPES } from "@/lib/permit-inspection-schedule";

const ADDRESS = "2602 W 71st Pl, Hialeah, FL 33012";

describe("permit type options", () => {
  it("offers the designed list with Other last", () => {
    expect(PERMIT_TYPES).toEqual([
      "Roof replacement",
      "Roof repair",
      "New roof (new construction)",
      "Commercial roof replacement",
      "Multifamily/condominium roof replacement",
      "Other",
    ]);
  });

  it("preserves a legacy stored permit type as its own option", () => {
    expect(selectOptionsWithLegacy(PERMIT_TYPES, "Reroof — legacy label")).toEqual([
      "Reroof — legacy label",
      ...PERMIT_TYPES,
    ]);
    expect(selectOptionsWithLegacy(PERMIT_TYPES, "Roof repair")).toEqual([...PERMIT_TYPES]);
    expect(selectOptionsWithLegacy(PERMIT_TYPES, null)).toEqual([...PERMIT_TYPES]);
  });
});

describe("inspection type options", () => {
  it("carries the automation's exact labels plus the Davie variants", () => {
    for (const label of REQUIRED_INSPECTION_TYPES) expect(INSPECTION_TYPES).toContain(label);
    expect(INSPECTION_TYPES).toContain("Roof deck / nailing");
    expect(INSPECTION_TYPES).toContain("Tin-cap inspection before peel-and-stick");
    expect(INSPECTION_TYPES).toContain("Peel-and-stick inspection");
    expect(INSPECTION_TYPES.at(-1)).toBe("Other");
  });
});

describe("address → property matching", () => {
  const properties = [
    { id: "p-other", address: "2875 NW 4th St, Miami, FL 33125", customer_id: null },
    { id: "p-2602", address: ADDRESS, customer_id: "c-2602" },
  ];

  it("matches across suffix spellings (Place vs Pl)", () => {
    expect(matchPropertyByAddress(properties, "2602 W 71st Place, Hialeah, FL 33012")?.id).toBe(
      "p-2602",
    );
    expect(matchPropertyByAddress(properties, ADDRESS)?.id).toBe("p-2602");
  });

  it("returns null instead of guessing", () => {
    expect(matchPropertyByAddress(properties, "9999 SW 8th St, Miami, FL 33135")).toBeNull();
    expect(matchPropertyByAddress(properties, "no address")).toBeNull();
  });

  it("matches the geocoder-format stored address used by live records", () => {
    const live = [
      {
        id: "p-live",
        address: "2602, West 71st Place, Hialeah, Miami-Dade County, Florida, 33016, United States",
        customer_id: "c-live",
      },
    ];
    expect(matchPropertyByAddress(live, "2602 W 71st Pl, Hialeah, FL 33012")?.id).toBe("p-live");
    expect(matchPropertyByAddress(live, "2602 W 71st Pl")?.id).toBe("p-live");
    expect(matchPropertyByAddress(live, "2875 NW 4th St, Miami, FL 33125")).toBeNull();
    // The placeholder guard also sees through the geocoder format.
    expect(
      isPlaceholderCustomerName(
        "2602, West 71st Place, Hialeah, Miami-Dade County, Florida, 33016, United States",
        "2602 W 71st Pl, Hialeah, FL 33012",
      ),
    ).toBe(true);
  });

  it("finds the existing job for a property", () => {
    const jobs = [{ id: "j-1", property_id: "p-other" }];
    expect(jobForProperty(jobs, "p-2602")).toBeNull();
    expect(jobForProperty(jobs, "p-other")?.id).toBe("j-1");
  });
});

describe("placeholder customer guard", () => {
  it("flags a customer whose name is the property address", () => {
    expect(isPlaceholderCustomerName(ADDRESS, ADDRESS)).toBe(true);
    expect(isPlaceholderCustomerName("2602 W 71st Place, Hialeah, FL 33012", ADDRESS)).toBe(true);
    expect(isPlaceholderCustomerName("Maria Homeowner", ADDRESS)).toBe(false);
    expect(isPlaceholderCustomerName("", ADDRESS)).toBe(false);
  });
});

describe("per-job auto-fill extractor", () => {
  it("fills owner/contact from the customer record and value from the proposal", () => {
    const fill = buildPermitAutoFill({
      property: { id: "p-2602", address: ADDRESS, customer_id: "c-2602" },
      customer: {
        id: "c-2602",
        name: "Maria Homeowner",
        email: "maria@example.com",
        phone: "305-555-0100",
        billing_address: "2602 W 71st Pl, Hialeah, FL 33012",
      },
      lead: { id: "l-1", name: "Lead Name", email: "lead@example.com", phone: "305-555-0199" },
      proposal: { id: "pr-1", lead_id: "l-1", property_id: "p-2602", amount: 26400 },
      job: { id: "j-1", property_id: "p-2602", lead_id: "l-1", budget_cents: 99900 },
    });
    expect(fill.ownerName).toEqual({ value: "Maria Homeowner", source: "from customer record" });
    expect(fill.ownerEmail).toEqual({ value: "maria@example.com", source: "from customer record" });
    expect(fill.ownerPhone).toEqual({ value: "305-555-0100", source: "from customer record" });
    expect(fill.ownerMailingAddress).toEqual({
      value: "2602 W 71st Pl, Hialeah, FL 33012",
      source: "from customer record",
    });
    expect(fill.contractValueCents).toEqual({ value: 2640000, source: "from proposal" });
  });

  it("never fills the owner name from a placeholder customer; the lead name is used instead", () => {
    const fill = buildPermitAutoFill({
      property: { id: "p-2602", address: ADDRESS, customer_id: "c-2602" },
      customer: { id: "c-2602", name: ADDRESS, email: null, phone: null, billing_address: null },
      lead: { id: "l-1", name: "Real Homeowner", email: "real@example.com", phone: null },
      proposal: null,
      job: { id: "j-1", property_id: "p-2602", budget_cents: 1500000 },
    });
    expect(fill.ownerName).toEqual({ value: "Real Homeowner", source: "from lead record" });
    expect(fill.ownerEmail).toEqual({ value: "real@example.com", source: "from lead record" });
    expect(fill.contractValueCents).toEqual({ value: 1500000, source: "from job budget" });
  });

  it("returns nulls when no source exists — nothing is fabricated", () => {
    const fill = buildPermitAutoFill({
      property: { id: "p-2602", address: ADDRESS, customer_id: "c-2602" },
      customer: { id: "c-2602", name: ADDRESS },
      lead: null,
      proposal: null,
      job: null,
    });
    expect(fill.ownerName).toBeNull();
    expect(fill.ownerEmail).toBeNull();
    expect(fill.contractValueCents).toBeNull();
  });

  it("picks the latest proposal for the lead/property", () => {
    const proposals = [
      { id: "old", lead_id: "l-1", amount: 100, created_at: "2026-01-01T00:00:00Z" },
      { id: "new", property_id: "p-2602", amount: 200, created_at: "2026-02-01T00:00:00Z" },
      { id: "other", lead_id: "l-9", amount: 300, created_at: "2026-03-01T00:00:00Z" },
    ];
    expect(latestProposalFor(proposals, { leadId: "l-1", propertyId: "p-2602" })?.id).toBe("new");
    expect(latestProposalFor(proposals, { leadId: "nobody" })).toBeNull();
  });
});

describe("jurisdiction suggestion", () => {
  const jurisdictions = [
    { id: "jr-hialeah", municipality: "Hialeah", county: "Miami-Dade", portal_url: null },
    { id: "jr-miami", municipality: "City of Miami", county: "Miami-Dade", portal_url: null },
  ];

  it("record city match wins over the folio clue", () => {
    const suggestion = suggestJurisdiction({
      address: ADDRESS,
      folio: "0130100000000",
      jurisdictions,
    });
    expect(suggestion?.record?.id).toBe("jr-hialeah");
    expect(suggestion?.label).toBe("Hialeah, Miami-Dade County");
  });

  it("folio 30 suggests unincorporated Miami-Dade", () => {
    const suggestion = suggestJurisdiction({
      address: "12345 SW 200th St",
      folio: "3040100000000",
      jurisdictions,
    });
    expect(suggestion?.label).toBe("Miami-Dade County — unincorporated area");
    expect(suggestion?.reason).toContain("30");
  });

  it("folio 01 is a City of Miami clue", () => {
    const suggestion = suggestJurisdiction({
      address: "100 NE 1st Ave",
      folio: "0140100000000",
      jurisdictions,
    });
    expect(suggestion?.label).toBe("City of Miami, Miami-Dade County");
    expect(suggestion?.record?.id).toBe("jr-miami");
  });

  it("no city match and no folio clue means no suggestion", () => {
    expect(
      suggestJurisdiction({ address: "1 Ocean Dr", folio: "5140100000000", jurisdictions }),
    ).toBeNull();
  });

  it("marks city matches and folio clues with their basis", () => {
    expect(suggestJurisdiction({ address: ADDRESS, jurisdictions })?.basis).toBe("city");
    expect(
      suggestJurisdiction({ address: "12345 SW 200th St", folio: "3040100000000", jurisdictions })
        ?.basis,
    ).toBe("folio");
  });
});

describe("parcel confirmation copy", () => {
  it("uses the city wording for a city jurisdiction — never the folio-30 rule", () => {
    const input = {
      jurisdictionLabel: "City of Hialeah, Miami-Dade County",
      municipality: "City of Hialeah",
      county: "Miami-Dade",
      profileId: "miami-dade-unincorporated",
    };
    expect(parcelConfirmationKind(input)).toBe("city");
    const text = parcelConfirmationText(input);
    expect(text).toContain("the folio matches the county property record");
    expect(text).toContain("inside City of Hialeah, Miami-Dade County");
    expect(text).not.toContain("starts with 30");
    expect(text).not.toContain("unincorporated");
  });

  it("keeps the folio-30 wording for unincorporated Miami-Dade only", () => {
    const fromRecord = {
      jurisdictionLabel: "Unincorporated Miami-Dade, Miami-Dade County",
      municipality: "Unincorporated Miami-Dade",
      county: "Miami-Dade",
      profileId: "miami-dade-unincorporated",
    };
    expect(parcelConfirmationKind(fromRecord)).toBe("folio_prefix");
    expect(parcelConfirmationText(fromRecord)).toContain("the folio starts with 30");
    const fromProfileOnly = {
      jurisdictionLabel: "Miami-Dade County — unincorporated area",
      municipality: null,
      county: null,
      profileUnincorporated: true,
      profileId: "miami-dade-unincorporated",
    };
    expect(parcelConfirmationKind(fromProfileOnly)).toBe("folio_prefix");
  });

  it("uses the plain unincorporated wording for other counties (Monroe)", () => {
    const input = {
      jurisdictionLabel: "Unincorporated Monroe County, Monroe County",
      municipality: "Unincorporated Monroe County",
      county: "Monroe",
      profileId: "monroe-county-unincorporated-roofing",
    };
    expect(parcelConfirmationKind(input)).toBe("unincorporated");
    const text = parcelConfirmationText(input);
    expect(text).toContain("(not inside a city)");
    expect(text).not.toContain("starts with 30");
  });
});

describe("missing source notes", () => {
  it("explains every field that has no source on file", () => {
    const fill = buildPermitAutoFill({
      property: { id: "p-2602", address: ADDRESS, customer_id: "c-2602" },
      customer: { id: "c-2602", name: ADDRESS },
      lead: null,
      proposal: null,
      job: null,
    });
    const notes = missingSourceNotes(fill);
    expect(notes.fields.ownerName).toBe("No owner name on file for this property yet");
    expect(notes.fields.ownerEmail).toBe("No email on file for this property yet");
    expect(notes.fields.ownerPhone).toBe("No phone on file for this property yet");
    expect(notes.fields.ownerMailingAddress).toBe(
      "No mailing address on file for this property yet",
    );
    expect(notes.contractValue).toBe("No proposal or budget on file — enter the contract value");
  });

  it("says nothing about fields that do have a source", () => {
    const fill = buildPermitAutoFill({
      property: { id: "p-2602", address: ADDRESS, customer_id: "c-2602" },
      customer: {
        id: "c-2602",
        name: "Real Homeowner",
        email: "real@example.com",
        phone: "305-555-0100",
        billing_address: ADDRESS,
      },
      lead: null,
      proposal: { id: "pr-1", amount: 26400 },
      job: null,
    });
    const notes = missingSourceNotes(fill);
    expect(notes.fields).toEqual({});
    expect(notes.contractValue).toBeNull();
  });
});

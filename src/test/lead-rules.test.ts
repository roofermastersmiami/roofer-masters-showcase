import { describe, expect, it } from "vitest";
import {
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  chatStartSchema,
  leadContactEditSchema,
  leadFormSchema,
  parseLeadContactField,
} from "@/lib/lead-schema";
import { BUSINESS } from "@/lib/site";

describe("lead rules", () => {
  it("pipeline stages are New, Contacted, Estimate Sent, Won, Lost in order", () => {
    expect(LEAD_STATUSES.map((s) => LEAD_STATUS_LABELS[s])).toEqual([
      "New",
      "Contacted",
      "Estimate Sent",
      "Won",
      "Lost",
    ]);
  });

  it("a call-back request needs a phone number", () => {
    const r = leadFormSchema.safeParse({
      name: "Ana Perez",
      phone: "",
      email: "",
      source: "callback",
    });
    expect(r.success).toBe(false);
  });

  it("a call-back request with name, phone and address is accepted", () => {
    const r = leadFormSchema.safeParse({
      name: "Ana Perez",
      phone: "305-555-0123",
      email: "",
      address: "123 SW 1st St, Homestead, FL 33030",
      source: "callback",
    });
    expect(r.success).toBe(true);
  });

  it("a call-back request without an address is rejected", () => {
    const r = leadFormSchema.safeParse({
      name: "Ana Perez",
      phone: "305-555-0123",
      email: "",
      address: "",
      source: "callback",
    });
    expect(r.success).toBe(false);
  });

  it("a contact form does not require an address", () => {
    const r = leadFormSchema.safeParse({
      name: "Ana Perez",
      phone: "305-555-0123",
      email: "",
      source: "contact",
    });
    expect(r.success).toBe(true);
  });

  it("a chat needs a phone or email so the owner can reply", () => {
    const r = chatStartSchema.safeParse({ name: "Ana", phone: "", email: "", message: "Hi" });
    expect(r.success).toBe(false);
  });

  it("rejects submissions that fill the hidden company honeypot", () => {
    const result = leadFormSchema.safeParse({
      name: "Ana Perez",
      phone: "305-555-0123",
      email: "",
      source: "contact",
      company: "Spam business",
    });
    expect(result.success).toBe(false);
  });

  it("rejects malformed phone numbers and overlong lead messages", () => {
    expect(
      leadFormSchema.safeParse({
        name: "Ana Perez",
        phone: "call me tomorrow",
        email: "",
        source: "contact",
      }).success,
    ).toBe(false);
    expect(
      leadFormSchema.safeParse({
        name: "Ana Perez",
        phone: "305-555-0123",
        email: "",
        source: "contact",
        message: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });

  it("requires a valid reply address and bounded message for website chat", () => {
    expect(
      chatStartSchema.safeParse({
        name: "Ana Perez",
        phone: "",
        email: "not-an-email",
        message: "Hello",
      }).success,
    ).toBe(false);
    expect(
      chatStartSchema.safeParse({
        name: "Ana Perez",
        phone: "305-555-0123",
        email: "",
        message: "x".repeat(2001),
      }).success,
    ).toBe(false);
  });

  it("business phone is 305-942-3093", () => {
    expect(BUSINESS.phoneDisplay).toBe("305-942-3093");
    expect(BUSINESS.phoneHref).toBe("tel:+13059423093");
  });
});

describe("lead contact edits", () => {
  const complete = {
    name: "Ana Perez",
    phone: "305-555-0123",
    email: "ana@example.com",
    address: "123 SW 1st St, Homestead, FL 33030",
    service: "Metal Roof",
  };

  it("accepts a full contact completion for an address-only lead", () => {
    expect(leadContactEditSchema.safeParse(complete).success).toBe(true);
  });

  it("mirrors manual creation: phone, email and service may be emptied", () => {
    expect(
      leadContactEditSchema.safeParse({ ...complete, phone: "", email: "", service: "" }).success,
    ).toBe(true);
    expect(parseLeadContactField("phone", "").success).toBe(true);
    expect(parseLeadContactField("email", "").success).toBe(true);
    expect(parseLeadContactField("service", "").success).toBe(true);
  });

  it("trims values the way creation does", () => {
    const parsed = leadContactEditSchema.safeParse({
      ...complete,
      phone: "  305-555-0123  ",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.phone).toBe("305-555-0123");
  });

  it("rejects what manual creation rejects", () => {
    // Name keeps the creation minimum; address keeps the creation minimum.
    expect(parseLeadContactField("name", "A").success).toBe(false);
    expect(parseLeadContactField("name", "").success).toBe(false);
    expect(parseLeadContactField("address", "123 SW").success).toBe(false);
    expect(parseLeadContactField("address", "").success).toBe(false);
    // A non-empty email must parse; fields keep the creation length caps.
    expect(parseLeadContactField("email", "not-an-email").success).toBe(false);
    expect(parseLeadContactField("phone", "3".repeat(31)).success).toBe(false);
    expect(parseLeadContactField("name", "x".repeat(101)).success).toBe(false);
    expect(parseLeadContactField("service", "x".repeat(101)).success).toBe(false);
  });
});

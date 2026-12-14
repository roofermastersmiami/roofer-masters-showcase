import { z } from "zod";

export const LEAD_STATUSES = ["new", "contacted", "estimate_sent", "won", "lost"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: "New",
  contacted: "Contacted",
  estimate_sent: "Estimate Sent",
  won: "Won",
  lost: "Lost",
};

export const LEAD_SOURCES = [
  "callback",
  "contact",
  "quote",
  "chat",
  "referral",
  "door_knock",
  "phone_call",
  "website",
  "other",
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  callback: "Call-back request",
  contact: "Contact form",
  quote: "Quote request",
  chat: "Website chat",
  referral: "Referral",
  door_knock: "Door knock",
  phone_call: "Phone call",
  website: "Website",
  other: "Other",
};

export const MANUAL_LEAD_SOURCES = [
  "referral",
  "door_knock",
  "phone_call",
  "website",
  "other",
] as const;
export type ManualLeadSource = (typeof MANUAL_LEAD_SOURCES)[number];

export const MANUAL_LEAD_SOURCE_LABELS: Record<ManualLeadSource, string> = {
  referral: "Referral",
  door_knock: "Door knock",
  phone_call: "Phone call",
  website: "Website",
  other: "Other",
};

export const manualLeadSchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().max(30),
  email: z.string().trim().max(255).email().or(z.literal("")),
  address: z.string().trim().min(8).max(250),
  service: z.string().trim().max(100).optional().default(""),
  source: z.enum(MANUAL_LEAD_SOURCES),
  notes: z.string().max(4000).optional().default(""),
  start_measurement: z.boolean().default(true),
});
export type ManualLeadInput = z.input<typeof manualLeadSchema>;

/**
 * In-place contact edits on an existing lead (the lead sheet). The
 * rules deliberately mirror manualLeadSchema — the fields a roofer may
 * type when creating a lead by hand are exactly the fields they may
 * fill in or correct later on a lead that arrived with less (e.g. an
 * address-only lead auto-created by a measurement order). Name and
 * address stay required at the same minimums as creation; phone,
 * email and service may be emptied, and a non-empty email must parse.
 */
export const leadContactEditSchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().max(30),
  email: z.string().trim().max(255).email().or(z.literal("")),
  address: z.string().trim().min(8).max(250),
  service: z.string().trim().max(100),
});
export type LeadContactEdit = z.infer<typeof leadContactEditSchema>;
export type LeadContactField = keyof LeadContactEdit;

/** Validate one contact field's new value before it is saved. */
export function parseLeadContactField(field: LeadContactField, value: string) {
  return leadContactEditSchema.shape[field].safeParse(value);
}

const phoneRegex = /^[0-9+()\-.\s]{7,20}$/;

export const leadFormSchema = z
  .object({
    name: z.string().trim().min(2, "Please enter your name").max(100),
    phone: z.string().trim().regex(phoneRegex, "Please enter a valid phone number"),
    email: z.string().trim().max(255).email("Please enter a valid email").or(z.literal("")),
    address: z.string().trim().max(250).optional().default(""),
    service: z.string().trim().max(100).optional().default(""),
    message: z.string().trim().max(2000).optional().default(""),
    source: z.enum(["callback", "contact", "quote"]),
    page: z.string().trim().max(200).optional().default(""),
    // Honeypot: real visitors never fill this in.
    company: z.string().max(0).optional().default(""),
  })
  // Call-back requests must say where the property is.
  .refine((v) => v.source !== "callback" || v.address.length >= 5, {
    message: "Please enter the property address",
    path: ["address"],
  });
export type LeadFormInput = z.input<typeof leadFormSchema>;

export const chatStartSchema = z
  .object({
    name: z.string().trim().min(2, "Please enter your name").max(100),
    phone: z.string().trim().regex(phoneRegex, "Enter a valid phone").or(z.literal("")),
    email: z.string().trim().max(255).email("Enter a valid email").or(z.literal("")),
    message: z.string().trim().min(1, "Type a message").max(2000),
  })
  .refine((v) => v.phone !== "" || v.email !== "", {
    message: "Add a phone or email so we can reply",
    path: ["phone"],
  });

export const chatMessageSchema = z.object({
  leadId: z.string().uuid(),
  token: z.string().uuid(),
  body: z.string().trim().min(1).max(2000),
});

export const chatFetchSchema = z.object({
  leadId: z.string().uuid(),
  token: z.string().uuid(),
});

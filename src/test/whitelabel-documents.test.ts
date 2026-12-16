/**
 * White-label sweep fixture tests (Dec 2026).
 *
 * Every customer-facing document and message the CRM generates for a
 * subscribing company must carry THAT company's identity — its own
 * name and phone from its own records — and must never carry the
 * platform operator's. These tests run the text-producing builders
 * under a fictional tenant ("Acme Roofing") and assert both halves:
 * the fixture's identity is present, and none of the operator's
 * identity strings appear anywhere. A second, no-phone variant of the
 * fixture exercises the clean-omission paths in English and Spanish:
 * an unset phone drops out instead of being replaced by anyone
 * else's number.
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { normalizeCompanyIdentity } from "@/lib/company-identity";
import {
  consentLabel,
  onlinePaymentUnavailable,
  paymentSetupIncomplete,
  signedFollowUp,
  whatsappInvoiceLine,
} from "@/lib/document-language";
import { composeInvoiceEmail, type InvoiceEmailInvoice } from "@/lib/invoice-email";
import { buildNeighborMessage } from "@/lib/neighbor-marketing";
import { neighborFlyerPdf } from "@/lib/neighbor-flyer-pdf";
import { esignConsentText } from "@/lib/proposal-signing";
import { buildReviewRequestMessage } from "@/lib/review-request";
import { buildStormCheckInMessage } from "@/lib/storm-followups";

const ACME = { name: "Acme Roofing", phone: "555-013-4477" } as const;
const ACME_NO_PHONE = { name: "Acme Roofing", phone: null } as const;

/** The platform operator's identity — must never reach a tenant's output. */
const OPERATOR_IDENTITY = [
  "Roofer Masters",
  "305-942-3093",
  "3059423093",
  "roofermasters@gmail.com",
  "YOUR ROOF, OUR MASTERPIECE",
];

function expectNoOperatorIdentity(output: string) {
  for (const forbidden of OPERATOR_IDENTITY) {
    expect(output).not.toContain(forbidden);
  }
}

const invoice: InvoiceEmailInvoice = {
  number: 12,
  title: "Metal re-roof",
  customer_name: "Jamie Homeowner",
  customer_email: "jamie@example.test",
  total_cents: 2_450_000,
  paid_cents: 0,
  due_date: "2027-01-15",
  language: "en",
};

describe("white-label documents under the Acme Roofing fixture", () => {
  it("normalizes the fixture identity the way the loaders do", () => {
    expect(normalizeCompanyIdentity("  Acme Roofing  ", " 555-013-4477 ")).toEqual({
      name: "Acme Roofing",
      phone: "555-013-4477",
    });
    expect(normalizeCompanyIdentity("Acme Roofing", "   ")).toEqual({
      name: "Acme Roofing",
      phone: null,
    });
  });

  it("invoice email (EN) carries Acme's name and phone, never the operator's", () => {
    const email = composeInvoiceEmail({
      kind: "invoice_sent",
      invoice,
      link: "https://app.example.test/invoice/token",
      company: ACME,
    });
    expect(email.subject).toContain("Acme Roofing");
    expect(email.message).toContain("Acme Roofing · 555-013-4477");
    expectNoOperatorIdentity(email.subject);
    expectNoOperatorIdentity(email.message);
  });

  it("invoice email (ES receipt) carries Acme's identity too", () => {
    const email = composeInvoiceEmail({
      kind: "receipt",
      invoice: { ...invoice, language: "es", paid_cents: 500_000 },
      link: "https://app.example.test/invoice/token",
      company: ACME,
      amountCents: 500_000,
    });
    expect(email.subject).toContain("Acme Roofing");
    expect(email.message).toContain("Acme Roofing · 555-013-4477");
    expectNoOperatorIdentity(email.subject);
    expectNoOperatorIdentity(email.message);
  });

  it("invoice email with no phone on file omits it cleanly", () => {
    const email = composeInvoiceEmail({
      kind: "invoice_sent",
      invoice,
      link: "https://app.example.test/invoice/token",
      company: ACME_NO_PHONE,
    });
    expect(email.message).toContain("Acme Roofing");
    expect(email.message).not.toContain("555-013-4477");
    expect(email.message).not.toContain("·");
    expectNoOperatorIdentity(email.subject);
    expectNoOperatorIdentity(email.message);
  });

  it("review request names Acme and its phone; the no-phone variant drops the phone", () => {
    const withPhone = buildReviewRequestMessage({
      customerName: "Jamie Homeowner",
      work: "metal roof replacement",
      reviewUrl: "https://g.page/acme-roofing/review",
      companyName: ACME.name,
      companyPhone: ACME.phone,
    });
    expect(withPhone.body).toContain("Thank you for trusting Acme Roofing");
    expect(withPhone.body).toContain("555-013-4477");
    expectNoOperatorIdentity(withPhone.subject);
    expectNoOperatorIdentity(withPhone.body);

    const noPhone = buildReviewRequestMessage({
      customerName: "Jamie Homeowner",
      work: "metal roof replacement",
      reviewUrl: "https://g.page/acme-roofing/review",
      companyName: ACME_NO_PHONE.name,
      ...(ACME_NO_PHONE.phone ? { companyPhone: ACME_NO_PHONE.phone } : {}),
    });
    expect(noPhone.body).toContain("Thank you for trusting Acme Roofing");
    expect(noPhone.body).not.toContain("555-013-4477");
    expectNoOperatorIdentity(noPhone.subject);
    expectNoOperatorIdentity(noPhone.body);
  });

  it("storm check-in signs off as Acme with its phone", () => {
    const message = buildStormCheckInMessage({
      customerName: "Jamie Homeowner",
      stormName: "Hurricane Milton",
      companyName: ACME.name,
      companyPhone: ACME.phone,
    });
    expect(message.subject).toBe("Checking in after Hurricane Milton — Acme Roofing");
    expect(message.body).toContain("555-013-4477");
    expectNoOperatorIdentity(message.subject);
    expectNoOperatorIdentity(message.body);
  });

  it("neighbor message carries Acme's name and phone", () => {
    const message = buildNeighborMessage({
      neighborName: "Ana Ruiz",
      streetLabel: "SW 139th Ct",
      city: "Miami",
      companyName: ACME.name,
      companyPhone: ACME.phone,
    });
    expect(message.body).toContain("This is Acme Roofing.");
    expect(message.body).toContain("555-013-4477");
    expectNoOperatorIdentity(message.subject);
    expectNoOperatorIdentity(message.body);
  });

  it("payment-unavailable lines use Acme's phone in EN and ES, and omit it when unset", () => {
    for (const text of [
      onlinePaymentUnavailable("en", ACME.phone),
      onlinePaymentUnavailable("es", ACME.phone),
      paymentSetupIncomplete("en", ACME.phone),
      paymentSetupIncomplete("es", ACME.phone),
    ]) {
      expect(text).toContain("555-013-4477");
      expectNoOperatorIdentity(text);
    }
    expect(onlinePaymentUnavailable("en", null)).toBe(
      "Online payment is not yet available.",
    );
    expect(onlinePaymentUnavailable("es", null)).toBe(
      "El pago en línea aún no está disponible.",
    );
    expectNoOperatorIdentity(paymentSetupIncomplete("en", null));
    expectNoOperatorIdentity(paymentSetupIncomplete("es", null));
  });

  it("WhatsApp opener and post-signing follow-up name Acme in EN and ES", () => {
    expect(whatsappInvoiceLine("en", ACME.name)).toBe("Your Acme Roofing invoice:");
    expect(whatsappInvoiceLine("es", ACME.name)).toBe("Su factura de Acme Roofing:");
    expect(signedFollowUp("en", ACME.name)).toBe(
      "Acme Roofing will be in touch about next steps.",
    );
    expect(signedFollowUp("es", ACME.name)).toBe(
      "Acme Roofing se comunicará con usted para coordinar los próximos pasos.",
    );
    for (const text of [
      whatsappInvoiceLine("en", null),
      whatsappInvoiceLine("es", null),
      signedFollowUp("en", null),
      signedFollowUp("es", null),
    ]) {
      expectNoOperatorIdentity(text);
    }
  });

  it("e-sign consent names Acme and its phone in EN and ES; omissions stay clean", () => {
    for (const text of [
      esignConsentText("en", ACME.name, ACME.phone),
      esignConsentText("es", ACME.name, ACME.phone),
      consentLabel("en", ACME.name, ACME.phone),
      consentLabel("es", ACME.name, ACME.phone),
    ]) {
      expect(text).toContain("Acme Roofing");
      expect(text).toContain("555-013-4477");
      expectNoOperatorIdentity(text);
    }
    for (const text of [
      esignConsentText("en", ACME_NO_PHONE.name, ACME_NO_PHONE.phone),
      esignConsentText("es", ACME_NO_PHONE.name, ACME_NO_PHONE.phone),
      esignConsentText("en", null, null),
      esignConsentText("es", null, null),
    ]) {
      expect(text).not.toContain("555-013-4477");
      expectNoOperatorIdentity(text);
    }
  });

  it("neighbor flyer PDF builds under Acme's identity, with and without a phone", async () => {
    for (const companyPhone of [ACME.phone, undefined]) {
      const bytes = await neighborFlyerPdf({
        companyName: ACME.name,
        ...(companyPhone ? { companyPhone } : {}),
        streetLabel: "SW 139th Ct",
        city: "Miami",
      });
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
      // The PDF's producer metadata must not stamp the operator either.
      expect(doc.getProducer() ?? "").not.toContain("Roofer Masters");
      expect(doc.getAuthor() ?? "").not.toContain("Roofer Masters");
    }
  });
});

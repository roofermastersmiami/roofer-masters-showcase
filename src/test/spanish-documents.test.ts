import { describe, expect, it } from "vitest";
import {
  DOCUMENT_STRINGS,
  categoryLabel,
  docText,
  formatDocumentDate,
  formatDocumentDateTime,
  parseDocumentLanguage,
  starterScopeEs,
} from "@/lib/document-language";
import { ROOF_CATEGORIES, starterScope } from "@/lib/proposal-schema";
import { REVIEW_REQUEST_BANNED_PATTERNS } from "@/lib/review-request";
import { generateProposalPdf } from "@/lib/proposal-pdf";
import { generateInvoicePdf } from "@/lib/invoice-pdf";
import { invoiceSchema } from "@/lib/crm-schema";
import type { Json } from "@/integrations/supabase/types";

async function pdfText(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
  const texts: string[] = [];
  for (let index = 1; index <= doc.numPages; index++) {
    const page = await doc.getPage(index);
    const content = await page.getTextContent();
    texts.push(content.items.map((item) => (item as { str: string }).str).join(" "));
  }
  return texts.join("\n");
}

/** Spanish renderings that are legitimately identical to the English. */
const IDENTICAL_BY_DESIGN = new Set(["subtotal"]);

const SPANISH_BANNED_PATTERNS: readonly RegExp[] = [
  /\bgratis\b/i,
  /inspecci[oó]n gratuita/i,
  /estimado gratuito/i,
  /presupuesto gratuito/i,
  /licencia/i,
  /asegurado/i,
  /a[ñn]os de experiencia/i,
];

describe("document language table (CRM improvement #7)", () => {
  it("has exactly the same keys in Spanish as in English, none blank", () => {
    const enKeys = Object.keys(DOCUMENT_STRINGS.en).sort();
    const esKeys = Object.keys(DOCUMENT_STRINGS.es).sort();
    expect(esKeys).toEqual(enKeys);
    for (const language of ["en", "es"] as const) {
      for (const [key, value] of Object.entries(DOCUMENT_STRINGS[language])) {
        expect(value.trim(), `${language}.${key}`).not.toBe("");
      }
    }
  });

  it("actually translates: Spanish differs from English except where the word is the same", () => {
    for (const key of Object.keys(DOCUMENT_STRINGS.en) as (keyof typeof DOCUMENT_STRINGS.en)[]) {
      if (IDENTICAL_BY_DESIGN.has(key)) continue;
      expect(DOCUMENT_STRINGS.es[key], key).not.toBe(DOCUMENT_STRINGS.en[key]);
    }
    expect(DOCUMENT_STRINGS.es.subtotal).toBe("Subtotal");
  });

  it("carries no banned claim in either language", () => {
    const spanishCopy = [
      ...Object.values(DOCUMENT_STRINGS.es),
      ...ROOF_CATEGORIES.map((c) => categoryLabel(c, "es")),
      starterScopeEs("Metal Roof"),
    ];
    for (const text of spanishCopy) {
      for (const pattern of [...REVIEW_REQUEST_BANNED_PATTERNS, ...SPANISH_BANNED_PATTERNS]) {
        expect(pattern.test(text), `${pattern} in "${text}"`).toBe(false);
      }
    }
    for (const text of Object.values(DOCUMENT_STRINGS.en)) {
      for (const pattern of REVIEW_REQUEST_BANNED_PATTERNS) {
        expect(pattern.test(text), `${pattern} in "${text}"`).toBe(false);
      }
    }
  });

  it("pins the historic English strings byte-for-byte", () => {
    // English output is the product's existing behavior; these literals
    // are what the PDFs and pages have always printed.
    // White-label sweep (Dec 2026): the platform operator's tagline is
    // no longer a document string at all — a tenant's proposal carries
    // its own company's identity, never "YOUR ROOF, OUR MASTERPIECE".
    expect("proposalTagline" in DOCUMENT_STRINGS.en).toBe(false);
    expect("proposalTagline" in DOCUMENT_STRINGS.es).toBe(false);
    expect(docText("en", "preparedFor")).toBe("Prepared for");
    expect(docText("en", "scopeHeading")).toBe("SCOPE OF WORK");
    expect(docText("en", "scopeFallback")).toBe("Scope to be confirmed.");
    expect(docText("en", "proposalTotal")).toBe("Proposal total");
    expect(docText("en", "termsHeading")).toBe("TERMS & EXCLUSIONS");
    expect(docText("en", "invoiceWord")).toBe("INVOICE");
    expect(docText("en", "billTo")).toBe("Bill to");
    expect(docText("en", "due")).toBe("Due");
    expect(docText("en", "includedTax")).toBe("Tax");
    expect(docText("en", "invoiceTotal")).toBe("Invoice total");
    expect(docText("en", "depositRequested")).toBe("Deposit requested");
    expect(docText("en", "paymentsRecorded")).toBe("Payments recorded");
    expect(docText("en", "balanceDue")).toBe("Balance due");
    expect(docText("en", "paidInFull")).toBe("Paid in full");
    expect(docText("en", "acceptAndSign")).toBe("Accept and sign");
    expect(docText("en", "signInstructions")).toBe(
      "To accept this proposal, enter your full name and draw your signature below. The date is recorded automatically.",
    );
  });

  it("parses only the exact value 'es' as Spanish", () => {
    expect(parseDocumentLanguage("es")).toBe("es");
    expect(parseDocumentLanguage("en")).toBe("en");
    expect(parseDocumentLanguage(null)).toBe("en");
    expect(parseDocumentLanguage(undefined)).toBe("en");
    expect(parseDocumentLanguage("ES")).toBe("en");
    expect(parseDocumentLanguage("spanish")).toBe("en");
    expect(parseDocumentLanguage(7)).toBe("en");
  });

  it("labels every roof category in Spanish", () => {
    for (const category of ROOF_CATEGORIES) {
      const label = categoryLabel(category, "es");
      expect(label.trim(), category).not.toBe("");
      // TPO is an industry acronym that stays; everything else translates.
      if (category !== "TPO") expect(label, category).not.toBe(category);
    }
    expect(categoryLabel("Metal Roof", "es")).toBe("Techo de metal");
    expect(categoryLabel("Metal Roof", "en")).toBe("Metal Roof");
    expect(categoryLabel("Something custom", "es")).toBe("Something custom");
  });

  it("formats dates for Spanish readers and leaves English untouched", () => {
    expect(formatDocumentDate("2026-12-14", "es")).toBe("14 de diciembre de 2026");
    expect(formatDocumentDate("2027-01-05", "es")).toBe("5 de enero de 2027");
    expect(formatDocumentDate("2026-12-14", "en")).toBe("2026-12-14");
    expect(formatDocumentDate("not a date", "es")).toBe("not a date");
    const signed = "2026-12-06T15:30:00.000Z";
    expect(formatDocumentDateTime(signed, "en")).toBe(new Date(signed).toLocaleString());
    expect(formatDocumentDateTime(signed, "es")).toBe(new Date(signed).toLocaleString("es"));
  });

  it("gives a Spanish starter scope with the same shape as the English one", () => {
    const es = starterScopeEs("Metal Roof");
    expect(es.startsWith("Techo de metal")).toBe(true);
    expect(es).toContain("Alcance del proyecto");
    expect(es).toContain("Medición del techo y evaluación del techo existente");
    expect(es.split("\n")).toHaveLength(starterScope("Metal Roof").split("\n").length);
  });
});

// pdfjs extraction is slow on a cold worker (several seconds under
// parallel load), so this block gets a generous timeout.
describe("Spanish document generation", { timeout: 30_000 }, () => {
  const details = {
    title: "Propuesta de techo",
    category: "Metal Roof" as const,
    is_template: false,
    lead_id: null,
    scope: "Instalación completa según lo acordado con el cliente",
    terms: "Garantía del fabricante según el producto instalado",
    amount: 42500,
  };

  it("renders the proposal PDF chrome in Spanish and keeps roofer text as written", async () => {
    const text = await pdfText(
      await generateProposalPdf(details, { name: "Ana García", address: null, email: null }, "es"),
    );
    expect(text).toContain("ALCANCE DEL TRABAJO");
    expect(text).toContain("Preparado para: Ana García");
    expect(text).toContain("Techo de metal");
    expect(text).toContain("Total de la propuesta: $42,500.00");
    expect(text).toContain("TÉRMINOS Y EXCLUSIONES");
    // Roofer-typed scope and terms print exactly as written.
    expect(text).toContain("Instalación completa según lo acordado con el cliente");
    expect(text).toContain("Garantía del fabricante según el producto instalado");
    expect(text).not.toContain("SCOPE OF WORK");
  });

  it("renders the English proposal PDF exactly as before by default", async () => {
    const text = await pdfText(
      await generateProposalPdf(
        { ...details, scope: "Full installation", terms: "" },
        { name: "Ana García", address: null, email: null },
      ),
    );
    expect(text).toContain("SCOPE OF WORK");
    expect(text).toContain("Prepared for: Ana García");
    expect(text).toContain("Metal Roof");
    expect(text).toContain("Proposal total: $42,500.00");
    expect(text).not.toContain("ALCANCE DEL TRABAJO");
  });

  const invoice = {
    number: 7,
    title: "Factura del proyecto",
    customer_name: "Ana García",
    items: [
      { description: "Instalación de techo de metal", quantity: 1, unit_cents: 4250000 },
    ] as Json,
    subtotal_cents: 4250000,
    tax_cents: 0,
    total_cents: 4250000,
    paid_cents: 1000000,
    deposit_cents: 425000,
    due_date: "2026-12-14",
    notes: "Gracias por su negocio",
  };

  it("renders the invoice PDF in Spanish from the invoice's own language", async () => {
    const text = await pdfText(await generateInvoicePdf({ ...invoice, language: "es" }, ""));
    expect(text).toContain("FACTURA RM-7");
    expect(text).toContain("Facturar a: Ana García");
    expect(text).toContain("Vence: 14 de diciembre de 2026");
    expect(text).toContain("Total de la factura: $42,500.00");
    expect(text).toContain("Depósito solicitado: $4,250.00");
    expect(text).toContain("Pagos registrados: $10,000.00");
    expect(text).toContain("Saldo pendiente: $32,500.00");
    // Roofer-typed item description and notes print exactly as written.
    expect(text).toContain("Instalación de techo de metal");
    expect(text).toContain("Gracias por su negocio");
    expect(text).not.toContain("INVOICE RM-7");
    expect(text).not.toContain("Balance due");
  });

  it("renders the invoice PDF in English by default, due date raw as always", async () => {
    const text = await pdfText(await generateInvoicePdf(invoice, ""));
    expect(text).toContain("INVOICE RM-7");
    expect(text).toContain("Bill to: Ana García");
    expect(text).toContain("Due: 2026-12-14");
    expect(text).toContain("Balance due: $32,500.00");
    expect(text).not.toContain("FACTURA");
  });

  it("lets an explicit language argument override the stored one", async () => {
    const text = await pdfText(await generateInvoicePdf({ ...invoice, language: "es" }, "", "en"));
    expect(text).toContain("INVOICE RM-7");
  });
});

describe("invoice language on the write path", () => {
  const base = {
    lead_id: "3f6b3f90-1c8d-4e5f-9a3b-2f6d8a1c4e55",
    proposal_id: null,
    title: "Roofing invoice",
    items: [{ description: "Roofing work", quantity: 1, unit_cents: 10000 }],
    tax_percent: 0,
    deposit_percent: 0,
    due_date: "2026-12-20",
    notes: "",
    environment: "sandbox" as const,
  };

  it("defaults to English when no language is supplied", () => {
    expect(invoiceSchema.parse(base).language).toBe("en");
  });

  it("accepts Spanish and rejects anything else", () => {
    expect(invoiceSchema.parse({ ...base, language: "es" }).language).toBe("es");
    expect(() => invoiceSchema.parse({ ...base, language: "fr" })).toThrow();
  });
});

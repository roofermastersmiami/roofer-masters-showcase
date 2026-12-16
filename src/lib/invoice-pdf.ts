import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { itemSchema, money } from "./crm-schema";
import { formatMeasurementAddress, isSamePropertyAddress } from "./roof-address-display";
import {
  docText,
  formatDocumentDate,
  parseDocumentLanguage,
  type DocumentLanguage,
} from "./document-language";
import { z } from "zod";
import type { Json } from "@/integrations/supabase/types";
import { companyContactLine } from "./company-identity";

/**
 * The sending company's identity for the invoice header (white-label
 * sweep, Dec 14 2026): name/phone/email from the company's own
 * records (src/lib/company-identity.ts). No bundled defaults — a
 * company that has not set a value does not print it.
 */
export type InvoiceCompanyIdentity = {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
};
export async function generateInvoicePdf(
  invoice: {
    number: number;
    title: string;
    customer_name: string;
    items: Json;
    subtotal_cents: number;
    tax_cents: number;
    total_cents: number;
    paid_cents: number;
    deposit_cents: number;
    due_date: string;
    notes: string;
    /** crm_invoices.language (migration 0098); absent on older rows. */
    language?: string | null;
    /** Draw schedule (migration 0103); absent/empty for deposit + balance invoices. */
    installments?: {
      name: string;
      amount_cents: number;
      paid_cents: number;
      due_date: string | null;
    }[];
  },
  address = "",
  language?: DocumentLanguage,
  company?: InvoiceCompanyIdentity,
) {
  const lang = language ?? parseDocumentLanguage(invoice.language);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([612, 792]);
  let y = 740;
  const line = (raw: string, heading = false) => {
    const text = raw.replace(/[^\x20-\x7E\n\u00A0-\u00FF]/g, "-");
    for (const paragraph of text.split("\n")) {
      let row = "";
      for (const char of paragraph) {
        if (font.widthOfTextAtSize(row + char, 11) > 500) {
          draw(row);
          row = "";
        }
        row += char;
      }
      draw(row);
    }
    function draw(text: string) {
      if (y < 55) {
        page = doc.addPage([612, 792]);
        y = 740;
      }
      page.drawText(text, {
        x: 50,
        y,
        size: heading ? 13 : 11,
        font: heading ? bold : font,
        color: heading ? rgb(0, 0.247, 0.416) : rgb(0.1, 0.12, 0.15),
      });
      y -= 21;
    }
  };
  const companyName = (company?.name ?? "").trim();
  if (companyName) line(companyName.toUpperCase(), true);
  const contactLine = companyContactLine({
    phone: company?.phone ?? null,
    email: company?.email ?? null,
  });
  if (contactLine) line(contactLine);
  y -= 15;
  line(`${docText(lang, "invoiceWord")} RM-${invoice.number}`, true);
  line(invoice.title);
  // Same rule as the proposal PDF: a customer named with the property
  // address itself gets the address once, in its short form — never the
  // name and the raw long-form address back to back.
  if (address && isSamePropertyAddress(invoice.customer_name, address)) {
    line(`${docText(lang, "billTo")}: ${formatMeasurementAddress(address)}`);
  } else {
    line(`${docText(lang, "billTo")}: ${invoice.customer_name}`);
    if (address) line(formatMeasurementAddress(address));
  }
  line(`${docText(lang, "due")}: ${formatDocumentDate(invoice.due_date, lang)}`);
  y -= 15;
  for (const item of z.array(itemSchema).safeParse(invoice.items).data ?? [])
    line(
      `${item.description} | ${item.quantity} x ${money(item.unit_cents)} = ${money(Math.round(item.quantity * item.unit_cents))}`,
    );
  y -= 15;
  line(`${docText(lang, "subtotal")}: ${money(invoice.subtotal_cents)}`);
  line(`${docText(lang, "includedTax")}: ${money(invoice.tax_cents)}`);
  line(`${docText(lang, "invoiceTotal")}: ${money(invoice.total_cents)}`, true);
  line(`${docText(lang, "depositRequested")}: ${money(invoice.deposit_cents)}`);
  line(`${docText(lang, "paymentsRecorded")}: ${money(invoice.paid_cents)}`);
  line(`${docText(lang, "balanceDue")}: ${money(invoice.total_cents - invoice.paid_cents)}`, true);
  if (invoice.installments?.length) {
    y -= 15;
    line(docText(lang, "drawSchedule"), true);
    for (const installment of invoice.installments)
      line(
        `${installment.name}: ${money(installment.paid_cents)} / ${money(installment.amount_cents)}`,
      );
  }
  if (invoice.notes) {
    y -= 15;
    line(invoice.notes);
  }
  return doc.save();
}

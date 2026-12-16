import { describe, expect, it } from "vitest";
import {
  composeInvoiceEmail,
  reminderStagesDue,
  type InvoiceEmailInvoice,
} from "@/lib/invoice-email";

const invoice: InvoiceEmailInvoice = {
  number: 42,
  title: "Metal re-roof — 123 Palm Ave",
  customer_name: "Maria Piega",
  customer_email: "maria@example.com",
  total_cents: 3_200_000,
  paid_cents: 900_000,
  due_date: "2026-12-01",
  language: "en",
};

describe("invoice email automation rules", () => {
  it("fires reminder stages at the due date, +7 and +14 — and only while money is owed", () => {
    const base = { due_date: "2026-12-01", paid_cents: 0, total_cents: 100_00, status: "issued" };
    expect(reminderStagesDue(base, "2026-11-30")).toEqual([]);
    expect(reminderStagesDue(base, "2026-12-01")).toEqual(["reminder_due"]);
    expect(reminderStagesDue(base, "2026-12-07")).toEqual(["reminder_due"]);
    expect(reminderStagesDue(base, "2026-12-08")).toEqual(["reminder_due", "reminder_7"]);
    expect(reminderStagesDue(base, "2026-12-15")).toEqual([
      "reminder_due",
      "reminder_7",
      "reminder_14",
    ]);
    expect(reminderStagesDue({ ...base, paid_cents: 100_00 }, "2026-12-20")).toEqual([]);
    expect(reminderStagesDue({ ...base, status: "draft" }, "2026-12-20")).toEqual([]);
    expect(reminderStagesDue({ ...base, status: "void" }, "2026-12-20")).toEqual([]);
  });

  it("composes the invoice email with the link, title and balances", () => {
    const composed = composeInvoiceEmail({
      kind: "invoice_sent",
      invoice,
      link: "https://example.com/invoice/abc",
      company: { name: "Roofer Masters", phone: "305-942-3093" },
    });
    expect(composed.subject).toContain("Invoice RM-42");
    expect(composed.message).toContain("https://example.com/invoice/abc");
    expect(composed.message).toContain("Metal re-roof — 123 Palm Ave");
    expect(composed.message).toContain("Balance due: $23,000.00");
    expect(composed.message).toContain("Maria Piega");
  });

  it("composes reminders and receipts, in the invoice's language", () => {
    const reminder = composeInvoiceEmail({
      kind: "reminder_7",
      invoice,
      link: "https://example.com/invoice/abc",
      company: { name: "Roofer Masters", phone: "305-942-3093" },
    });
    expect(reminder.subject).toContain("Payment reminder");
    expect(reminder.message).toContain("still open");

    const receipt = composeInvoiceEmail({
      kind: "receipt",
      invoice,
      link: "https://example.com/invoice/abc",
      amountCents: 900_000,
      company: { name: "Roofer Masters", phone: "305-942-3093" },
    });
    expect(receipt.subject).toContain("Payment receipt");
    expect(receipt.message).toContain("Amount received: $9,000.00");

    const spanish = composeInvoiceEmail({
      kind: "reminder_due",
      invoice: { ...invoice, language: "es" },
      link: "https://example.com/invoice/abc",
      company: { name: "Roofer Masters", phone: "305-942-3093" },
    });
    expect(spanish.subject).toContain("Recordatorio de pago");
    expect(spanish.message).toContain("Saldo pendiente: $23,000.00");
    // The roofer-typed title prints as written in both languages.
    expect(spanish.message).toContain("Metal re-roof — 123 Palm Ave");
  });
});

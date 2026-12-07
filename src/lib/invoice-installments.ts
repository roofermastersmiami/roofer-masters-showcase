import { z } from "zod";

/**
 * Draw schedules (payment build, phase 2): an invoice can ask for
 * its money in milestone installments — deposit, materials
 * delivered, dry-in, final — instead of only a deposit plus the
 * balance. The database side is migration 0103
 * (crm_invoice_installments + set_invoice_installments /
 * reserve / settle / record RPC support); this module is the pure
 * half every surface shares: the schedule input rules, the amount
 * math, and the derived per-installment status.
 *
 * Invariants the whole design leans on:
 * - Percents sum to 100 and amounts sum EXACTLY to the invoice
 *   total: every draw rounds its percent of the total except the
 *   last, which takes what is left. The SQL in
 *   set_invoice_installments computes amounts the same way (the
 *   database is authoritative; this mirror exists so the composer
 *   can preview and validate before saving).
 * - Status is DERIVED, never stored: paid (paid_cents covers the
 *   amount), partial (some paid), overdue (a due date passed with
 *   money outstanding), otherwise due. It cannot disagree with the
 *   money because it is computed from the money.
 * - The currently-due installment is the earliest by position that
 *   is not fully paid — that is the one the payment link collects,
 *   and manual payments fill in the same order (the RPC allocates
 *   FIFO).
 * - An invoice with no schedule behaves exactly as it always has:
 *   every helper here treats an empty/absent schedule as "no
 *   schedule", and the pages fall back to deposit + balance.
 */

export interface InvoiceInstallment {
  id?: string;
  position: number;
  name: string;
  percent: number;
  amount_cents: number;
  paid_cents: number;
  due_date: string | null;
}

export type InstallmentStatus = "paid" | "partial" | "overdue" | "due";

export const installmentInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  percent: z.number().gt(0).max(100),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .default(null),
});

export const installmentScheduleSchema = z
  .array(installmentInputSchema)
  .min(1)
  .max(12)
  .refine(
    (items) => Math.abs(items.reduce((sum, item) => sum + item.percent, 0) - 100) <= 0.01,
    "Installment percents must add up to 100",
  );

export type InstallmentInput = z.infer<typeof installmentInputSchema>;

/** The starter schedule the composer offers — the owner edits the
 * names, percents and dates before saving; nothing is pre-saved. */
export const DEFAULT_DRAW_SCHEDULE: InstallmentInput[] = [
  { name: "Deposit", percent: 30, due_date: null },
  { name: "Materials delivered", percent: 30, due_date: null },
  { name: "Dry-in", percent: 30, due_date: null },
  { name: "Final", percent: 10, due_date: null },
];

/** Amounts for a schedule over an invoice total, in cents. Every
 * draw rounds its percent of the total except the last, which takes
 * the remainder so the rows sum exactly to the total — the same
 * rule set_invoice_installments applies in SQL. */
export function computeInstallmentAmounts(totalCents: number, percents: number[]): number[] {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0)
    throw new Error("Invoice total is outside the supported range");
  let running = 0;
  return percents.map((percent, index) => {
    if (index === percents.length - 1) return totalCents - running;
    const amount = Math.round(totalCents * (percent / 100));
    running += amount;
    return amount;
  });
}

export function installmentRemaining(installment: InvoiceInstallment): number {
  return Math.max(0, installment.amount_cents - installment.paid_cents);
}

/** Derived status. `today` is a YYYY-MM-DD date (the caller's local
 * today), compared lexically like invoiceState does. */
export function installmentStatus(
  installment: InvoiceInstallment,
  today: string,
): InstallmentStatus {
  if (installment.paid_cents >= installment.amount_cents) return "paid";
  if (installment.due_date && installment.due_date < today) return "overdue";
  if (installment.paid_cents > 0) return "partial";
  return "due";
}

/** The draw the payment link collects: earliest by position with
 * money still outstanding, or null when the schedule is settled (or
 * there is no schedule). */
export function currentInstallment(
  installments: readonly InvoiceInstallment[] | null | undefined,
): InvoiceInstallment | null {
  if (!installments?.length) return null;
  const ordered = [...installments].sort((a, b) => a.position - b.position);
  return ordered.find((installment) => installmentRemaining(installment) > 0) ?? null;
}

/** Parse installments as read from the database (shared-invoice read
 * or the owner list). Malformed rows degrade to "no schedule" rather
 * than breaking a payment page — the invoice totals still render. */
export function parseInstallments(value: unknown): InvoiceInstallment[] {
  const parsed = z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        position: z.number().int().min(1).max(12),
        name: z.string().min(1).max(120),
        percent: z.coerce.number().gt(0).max(100),
        amount_cents: z.number().int().nonnegative(),
        paid_cents: z.number().int().nonnegative(),
        due_date: z.string().nullable().default(null),
      }),
    )
    .safeParse(value);
  if (!parsed.success) return [];
  return parsed.data
    .map((row) => ({
      ...(row.id ? { id: row.id } : {}),
      position: row.position,
      name: row.name,
      percent: row.percent,
      amount_cents: row.amount_cents,
      paid_cents: row.paid_cents,
      due_date: row.due_date,
    }))
    .sort((a, b) => a.position - b.position);
}

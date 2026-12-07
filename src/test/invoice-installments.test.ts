import { describe, expect, it } from "vitest";
import {
  computeInstallmentAmounts,
  currentInstallment,
  installmentScheduleSchema,
  installmentStatus,
  parseInstallments,
  type InvoiceInstallment,
} from "@/lib/invoice-installments";

function inst(overrides: Partial<InvoiceInstallment> = {}): InvoiceInstallment {
  return {
    position: 1,
    name: "Deposit",
    percent: 30,
    amount_cents: 300_00,
    paid_cents: 0,
    due_date: null,
    ...overrides,
  };
}

describe("draw schedule rules", () => {
  it("computes amounts that always sum exactly to the invoice total", () => {
    // 33.33/33.33/33.34 over an awkward total: rounding must not
    // create or destroy a cent.
    const amounts = computeInstallmentAmounts(100_001, [33.33, 33.33, 33.34]);
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(100_001);
    expect(computeInstallmentAmounts(3_000_000, [30, 30, 30, 10])).toEqual([
      900_000, 900_000, 900_000, 300_000,
    ]);
    expect(computeInstallmentAmounts(50, [100])).toEqual([50]);
  });

  it("derives status from the money and the due date, never a stored flag", () => {
    const today = "2026-12-07";
    expect(installmentStatus(inst({ paid_cents: 300_00 }), today)).toBe("paid");
    expect(installmentStatus(inst({ paid_cents: 1 }), today)).toBe("partial");
    expect(installmentStatus(inst({ due_date: "2026-12-06" }), today)).toBe("overdue");
    expect(installmentStatus(inst({ due_date: "2026-12-06", paid_cents: 300_00 }), today)).toBe(
      "paid",
    );
    expect(installmentStatus(inst({ due_date: "2026-12-07" }), today)).toBe("due");
    expect(installmentStatus(inst(), today)).toBe("due");
  });

  it("collects the earliest unpaid draw and nothing when settled", () => {
    const schedule = [
      inst({ position: 1, paid_cents: 300_00 }),
      inst({ position: 2, name: "Materials delivered", paid_cents: 100_00 }),
      inst({ position: 3, name: "Final", percent: 40, amount_cents: 400_00 }),
    ];
    expect(currentInstallment(schedule)?.position).toBe(2);
    expect(
      currentInstallment(schedule.map((row) => ({ ...row, paid_cents: row.amount_cents }))),
    ).toBeNull();
    expect(currentInstallment([])).toBeNull();
    expect(currentInstallment(null)).toBeNull();
  });

  it("validates schedule input: 1–12 draws, names required, percents sum to 100", () => {
    expect(
      installmentScheduleSchema.safeParse([{ name: "Deposit", percent: 100 }]).success,
    ).toBe(true);
    expect(
      installmentScheduleSchema.safeParse([{ name: "Deposit", percent: 90 }]).success,
    ).toBe(false);
    expect(installmentScheduleSchema.safeParse([]).success).toBe(false);
    expect(
      installmentScheduleSchema.safeParse([{ name: " ", percent: 100 }]).success,
    ).toBe(false);
    expect(
      installmentScheduleSchema.safeParse(
        Array.from({ length: 13 }, (_, i) => ({ name: `Draw ${i}`, percent: i === 0 ? 88 : 1 })),
      ).success,
    ).toBe(false);
  });

  it("parses stored rows (numeric percent may arrive as a string) and degrades safely", () => {
    const rows = parseInstallments([
      {
        position: 2,
        name: "Final",
        percent: "70",
        amount_cents: 700_00,
        paid_cents: 0,
        due_date: null,
      },
      {
        position: 1,
        name: "Deposit",
        percent: "30",
        amount_cents: 300_00,
        paid_cents: 300_00,
        due_date: "2026-12-01",
      },
    ]);
    expect(rows.map((row) => row.position)).toEqual([1, 2]);
    expect(rows[0]?.percent).toBe(30);
    expect(parseInstallments("junk")).toEqual([]);
    expect(parseInstallments(undefined)).toEqual([]);
  });
});

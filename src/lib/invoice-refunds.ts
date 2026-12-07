/**
 * Refund arithmetic for invoice payments (payment build, phase 4) —
 * pure rules shared by the refund server function and the invoice
 * UI, so both agree on what can still be refunded. A refund counts
 * against the payment while it is pending or succeeded (a pending
 * card refund will almost always land; counting it prevents two
 * in-flight refunds from together exceeding the payment — the
 * apply_invoice_refund RPC enforces the same rule under row locks).
 */

export interface InvoiceRefundLike {
  amount_cents: number;
  status: "pending" | "succeeded" | "failed" | string;
}

export function refundedCents(refunds: InvoiceRefundLike[]): number {
  return refunds
    .filter((refund) => refund.status === "pending" || refund.status === "succeeded")
    .reduce((sum, refund) => sum + refund.amount_cents, 0);
}

export function refundableRemainingCents(
  paymentAmountCents: number,
  refunds: InvoiceRefundLike[],
): number {
  return Math.max(0, paymentAmountCents - refundedCents(refunds));
}

/** Null when the amount is a valid refund, else the reason it isn't. */
export function validateRefundAmount(amountCents: number, remainingCents: number): string | null {
  if (!Number.isInteger(amountCents) || amountCents <= 0)
    return "Enter a refund amount greater than zero.";
  if (remainingCents <= 0) return "This payment has already been fully refunded.";
  if (amountCents > remainingCents)
    return "The refund cannot exceed what is left of this payment.";
  return null;
}

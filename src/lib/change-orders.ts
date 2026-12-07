/**
 * Change-order approval recording (CRM audit fix, Dec 6 2026).
 *
 * Project rule (AGENTS.md): change orders carry "explicit manually
 * recorded approval" — they never mutate issued invoices and never
 * imply a customer signature. Creation deliberately cannot claim the
 * approved state (changeOrderSchema rejects status "approved"), and
 * until now nothing could record one either, so the job screen's
 * "Approved changes" total — which counts approved orders only — read
 * $0 forever. Recording is a separate, auditable action: the server
 * function stamps status/approved_by/approved_at on the order and
 * writes the crm_activity entry built here, following the same
 * kind + body pattern as review requests and storm follow-ups.
 */
import { money } from "./crm-schema";

/** crm_activity kind written when an approval is recorded. */
export const CHANGE_ORDER_APPROVED_ACTIVITY_KIND = "change_order_approved";

/**
 * Only a draft or pending change order can be approved. An approved
 * order is already recorded; a rejected one stays rejected — a change
 * the customer turned down is re-created, not quietly un-rejected.
 */
export function canRecordChangeOrderApproval(status: string): boolean {
  return status === "draft" || status === "pending";
}

/** The customer-feed line for a recorded approval. */
export function changeOrderApprovalActivityBody(title: string, amountCents: number): string {
  return `Change order approved: ${title} (${money(amountCents)})`;
}

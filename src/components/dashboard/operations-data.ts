import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { getStripeEnvironment } from "@/lib/stripe";
export type Invoice = Database["public"]["Tables"]["crm_invoices"]["Row"] & {
  /** crm_invoices.language (migration 0098, CRM improvement #7); absent on rows read before it applies. */
  language?: string | null;
};
export type Job = Database["public"]["Tables"]["roof_jobs"]["Row"];
function configuredStripeEnvironment() {
  try {
    return getStripeEnvironment();
  } catch {
    // Payment configuration is optional for CRM access; callers render a clear unavailable state.
    return "sandbox";
  }
}
export const tasksQuery = queryOptions({
  queryKey: ["crm-tasks"],
  queryFn: async () => {
    const { data, error } = await supabase.from("crm_tasks").select("*").order("due_at");
    if (error) throw error;
    return data ?? [];
  },
});
export const estimatesQuery = queryOptions({
  queryKey: ["roof-estimates"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("roof_estimates")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
});
export const jobsQuery = queryOptions({
  queryKey: ["roof-jobs"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("roof_jobs")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
});
export const invoicesQuery = queryOptions({
  queryKey: ["crm-invoices"],
  queryFn: async () => {
    const environment = configuredStripeEnvironment();
    if (!environment) return [];
    const { data, error } = await supabase
      .from("crm_invoices")
      .select("*")
      .eq("environment", environment)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
  refetchInterval: 15000,
});
export const paymentsQuery = queryOptions({
  queryKey: ["invoice-payments"],
  queryFn: async () => {
    const environment = configuredStripeEnvironment();
    if (!environment) return [];
    const { data, error } = await supabase
      .from("invoice_payments")
      .select("*")
      .eq("environment", environment)
      .order("received_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
});
/**
 * Draw schedules (migration 0103) for every invoice the caller can
 * see. The table is not in the generated types yet, and the read is
 * deliberately tolerant: before the migration applies, the query
 * resolves to no schedules and every invoice keeps its deposit +
 * balance behavior.
 */
export interface InvoiceInstallmentRow {
  id: string;
  company_id: string;
  invoice_id: string;
  position: number;
  name: string;
  percent: number | string;
  amount_cents: number;
  paid_cents: number;
  due_date: string | null;
}
export const installmentsQuery = queryOptions({
  queryKey: ["invoice-installments"],
  queryFn: async (): Promise<InvoiceInstallmentRow[]> => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any)
        .from("crm_invoice_installments")
        .select("*")
        .order("position", { ascending: true });
      if (error) return [];
      return (data ?? []) as InvoiceInstallmentRow[];
    } catch {
      return [];
    }
  },
});
/**
 * Refunds (migration 0105) for every invoice the caller can see.
 * Same tolerant pattern as the installments read: before the
 * migration applies, the query resolves to no refunds.
 */
export interface InvoiceRefundRow {
  id: string;
  company_id: string;
  invoice_id: string;
  payment_id: string;
  provider: string;
  amount_cents: number;
  status: "pending" | "succeeded" | "failed";
  reason: string;
  created_at: string;
}
export const refundsQuery = queryOptions({
  queryKey: ["invoice-refunds"],
  queryFn: async (): Promise<InvoiceRefundRow[]> => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any)
        .from("invoice_refunds")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) return [];
      return (data ?? []) as InvoiceRefundRow[];
    } catch {
      return [];
    }
  },
});
export type ProposalShareViewSummary = {
  proposal_id: string;
  signed_at: string | null;
  signed_name: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  // View tracking (migration 0108); absent on rows read before it applies.
  view_count?: number;
  first_viewed_at?: string | null;
  last_viewed_at?: string | null;
};
export const allSharesQuery = queryOptions({
  queryKey: ["all-proposal-shares"],
  queryFn: async (): Promise<ProposalShareViewSummary[]> => {
    // View counters (migration 0108) postdate the generated types, so
    // the select runs through a tolerant handle; if the columns are
    // not there yet, fall back to the base select with no view state.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = supabase as any;
    const withViews = await client
      .from("proposal_shares")
      .select(
        "proposal_id, signed_at, signed_name, expires_at, revoked_at, created_at, view_count, first_viewed_at, last_viewed_at",
      );
    if (!withViews.error) return (withViews.data ?? []) as ProposalShareViewSummary[];
    const { data, error } = await supabase
      .from("proposal_shares")
      .select("proposal_id, signed_at, signed_name, expires_at, revoked_at, created_at");
    if (error) throw error;
    return (data ?? []) as ProposalShareViewSummary[];
  },
});

export const permitApplicationsQuery = queryOptions({
  queryKey: ["roof-permit-applications"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("roof_permit_applications")
      .select("id, permit_type, jurisdiction_name, application_status, created_at, updated_at")
      .order("updated_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
});

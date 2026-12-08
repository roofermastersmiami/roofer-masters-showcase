import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { resolveCompanyContext } from "@/lib/company-context";
import type { CompanySubscription } from "@/lib/subscription";

// crm_company_subscriptions arrives with migration 0100; the generated
// Supabase types predate it, so — like Billing — this read goes through
// a scoped untyped handle for that one table. Everything else is typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export interface TrialStatusData {
  subscription: CompanySubscription;
  /** Roof report orders created since the trial started (the meter). */
  measurementsUsed: number;
}

/**
 * The one trial-status read: the company's subscription plus how many
 * trial measurements it has used. The billing page, the workspace
 * banner and the measurements tab all read through this query so the
 * numbers can never disagree — and the count is exactly the rows
 * migration 0115's enforcement trigger counts (orders created at or
 * after the subscription's created_at). Refreshing an existing report
 * updates its row, so refreshes never move the count.
 */
export const trialStatusQuery = queryOptions({
  queryKey: ["trial-status"],
  queryFn: async (): Promise<TrialStatusData | null> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const { data: memberships, error: membershipError } = await supabase
      .from("crm_company_memberships")
      .select("company_id, user_id, role")
      .eq("user_id", user.id);
    if (membershipError) throw membershipError;
    const resolved = resolveCompanyContext(
      user.id,
      (memberships ?? []).map((row) => ({
        company_id: row.company_id as string,
        user_id: row.user_id as string,
        role: row.role as string,
      })),
    );
    if (!resolved.ok) return null;
    const { data: sub, error: subError } = await db
      .from("crm_company_subscriptions")
      .select(
        "company_id, plan_id, status, trial_ends_at, current_period_start, current_period_end, created_at",
      )
      .eq("company_id", resolved.companyId)
      .maybeSingle();
    if (subError) throw subError;
    if (!sub) return null;
    const subscription: CompanySubscription = {
      companyId: sub.company_id,
      planId: sub.plan_id,
      status: sub.status,
      trialEndsAt: sub.trial_ends_at,
      currentPeriodStart: sub.current_period_start,
      currentPeriodEnd: sub.current_period_end,
      createdAt: sub.created_at,
    };
    let measurementsUsed = 0;
    if (subscription.status === "trialing" && subscription.trialEndsAt && sub.created_at) {
      const { count, error: countError } = await supabase
        .from("roof_report_orders")
        .select("id", { count: "exact", head: true })
        .eq("company_id", resolved.companyId)
        .gte("created_at", sub.created_at);
      if (countError) throw countError;
      measurementsUsed = count ?? 0;
    }
    return { subscription, measurementsUsed };
  },
});

// tenant-audit: reviewed — role (a) of the GoCardless partner
// model (spec: gocardless-partner-integration-spec.md §3.1):
// Roofer Masters is the creditor, CRM companies are the payers.
// The mandate link runs on the PLATFORM's own GoCardless account
// (platform token, never a company's credential); the company is
// resolved from the caller's authenticated membership and stamped
// into the mandate's metadata so the partner webhook can route the
// fulfilment back to crm_platform_gc_billing. BILLING_LIVE is
// false: the mandate link is offered in sandbox/test contexts
// only, and EVERY collection entry point refuses while
// BILLING_LIVE is false — nothing in this module can charge
// anyone today.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";
import { BILLING_LIVE } from "@/lib/subscription";
import type { PaymentEnvironment } from "./provider";
import { isGoCardlessHostedUrl } from "./gocardless";
import {
  createPlatformGoCardlessClient,
  getGoCardlessErrorMessage,
  getGoCardlessMandate,
  getGoCardlessSubscription,
  goCardlessPlatformToken,
  loadPlatformGcBillingLink,
  savePlatformGcBillingLink,
  type PlatformGcBillingLink,
} from "./gocardless.server";

const ACCOUNTING_ROLES = ["owner", "admin", "accounting"] as const;

async function callerCompany(
  context: { supabase: SupabaseClient; userId: string },
  requireAccounting: boolean,
): Promise<{ companyId: string; role: string }> {
  const { data: memberships, error } = await context.supabase
    .from("crm_company_memberships")
    .select("company_id, user_id, role")
    .eq("user_id", context.userId);
  if (error) throw new Error("Could not verify company membership");
  const resolved = resolveCompanyContext(context.userId, memberships ?? []);
  if (!resolved.ok) throw new Error("Your account is not assigned to a company");
  if (requireAccounting && !(ACCOUNTING_ROLES as readonly string[]).includes(resolved.role))
    throw new Error("You do not have access to this company's payment settings");
  return { companyId: resolved.companyId, role: resolved.role };
}

export interface SubscriptionMandateEnvironmentView {
  /** The platform's own GoCardless account is configured for this environment. */
  platformConfigured: boolean;
  link: PlatformGcBillingLink | null;
}

export interface SubscriptionMandateStatusView {
  billingLive: boolean;
  sandbox: SubscriptionMandateEnvironmentView;
  live: SubscriptionMandateEnvironmentView;
}

async function environmentView(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<SubscriptionMandateEnvironmentView> {
  return {
    platformConfigured: goCardlessPlatformToken(environment) !== null,
    link: await loadPlatformGcBillingLink(companyId, environment),
  };
}

async function statusView(companyId: string): Promise<SubscriptionMandateStatusView> {
  const [sandbox, live] = await Promise.all([
    environmentView(companyId, "sandbox"),
    environmentView(companyId, "live"),
  ]);
  return { billingLive: BILLING_LIVE, sandbox, live };
}

/** The role (a) mandate status Billing.tsx renders: whether the
 * company has authorised a GoCardless mandate for its CRM plan,
 * per environment. */
export const getMySubscriptionMandateStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SubscriptionMandateStatusView> => {
    const { companyId } = await callerCompany(context, false);
    return statusView(companyId);
  });

const linkSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  origin: z.string().url(),
});

/**
 * Create the Billing Request flow that lets the signed-in company
 * authorise a direct-debit mandate to ROOFER MASTERS (the platform)
 * for its CRM subscription. Mandate only — no payment is requested
 * in the flow; collections happen later, through the guarded
 * collection entry points below, and only once billing is live.
 * While BILLING_LIVE is false the link is minted for the sandbox
 * environment only (spec §3.2): the flow can be proven end-to-end
 * with test details, and the live door stays shut.
 */
export const createMySubscriptionMandateLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => linkSchema.parse(input))
  .handler(async ({ data, context }): Promise<{ url: string }> => {
    const { companyId } = await callerCompany(context, true);
    if (!BILLING_LIVE && data.environment !== "sandbox")
      throw new Error(
        "Plan billing isn't live yet — the GoCardless mandate can only be set up in test (sandbox) mode right now.",
      );
    const client = createPlatformGoCardlessClient(data.environment);
    if (!client) throw new Error("GoCardless plan billing isn't configured on the platform yet.");
    try {
      const billingRequest = await client.post<{ billing_requests: { id: string } }>(
        "/billing_requests",
        {
          mandate_request: {
            currency: "USD",
            metadata: {
              company_id: companyId,
              environment: data.environment,
              purpose: "crm_subscription",
            },
          },
        },
        { idempotencyKey: `subscription-mandate-${companyId}-${data.environment}` },
      );
      const billingRequestId = billingRequest.billing_requests?.id;
      if (!billingRequestId) throw new Error("GoCardless did not return a billing request");
      const billingPageUrl = `${data.origin}/dashboard/billing`;
      const flow = await client.post<{ billing_request_flows: { authorisation_url?: string } }>(
        "/billing_request_flows",
        {
          redirect_uri: billingPageUrl,
          exit_uri: billingPageUrl,
          links: { billing_request: billingRequestId },
        },
      );
      const url = flow.billing_request_flows?.authorisation_url;
      if (!isGoCardlessHostedUrl(url))
        throw new Error(
          "GoCardless didn't return a usable link. Try again — if it keeps happening, note the time and contact support.",
        );
      return { url };
    } catch (error) {
      throw new Error(getGoCardlessErrorMessage(error));
    }
  });

const environmentSchema = z.object({ environment: z.enum(["sandbox", "live"]) });

/** Re-read the company's platform mandate (and subscription, once
 * one exists) from GoCardless and store the fresh statuses. */
export const refreshMySubscriptionMandateStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => environmentSchema.parse(input))
  .handler(async ({ data, context }): Promise<SubscriptionMandateStatusView> => {
    const { companyId } = await callerCompany(context, true);
    const link = await loadPlatformGcBillingLink(companyId, data.environment);
    const client = createPlatformGoCardlessClient(data.environment);
    if (link?.mandateId && client) {
      try {
        const mandate = await getGoCardlessMandate(client, link.mandateId);
        let subscriptionId = link.subscriptionId;
        if (subscriptionId) {
          const subscription = await getGoCardlessSubscription(client, subscriptionId);
          if (!subscription.id) subscriptionId = link.subscriptionId;
        }
        await savePlatformGcBillingLink(companyId, data.environment, {
          ...link,
          subscriptionId,
          mandateStatus: mandate.status ?? link.mandateStatus,
        });
      } catch (error) {
        throw new Error(getGoCardlessErrorMessage(error));
      }
    }
    return statusView(companyId);
  });

/* ------------------------------------------------------------------ */
/* Internal collection entry points (webhook/cron side)                */
/* ------------------------------------------------------------------ */

/**
 * The billing switch every collection passes through. While
 * BILLING_LIVE is false this refuses — plainly, in code, at the
 * only door a charge could go through — so no caller (cron,
 * webhook, admin action) can collect a subscription payment before
 * Fredy activates billing as a separate, deliberate change.
 */
function assertBillingLive(): void {
  if (!BILLING_LIVE)
    throw new Error("Subscription billing is not live — no collection can be made.");
}

/**
 * Create the company's GoCardless subscription under its authorised
 * platform mandate (role a). The caller (the future billing run)
 * derives amount and interval from the company's plan in
 * subscription.ts; this entry point only performs the guarded
 * provider call and records the link.
 */
export async function createPlatformSubscriptionForCompany(input: {
  companyId: string;
  environment: PaymentEnvironment;
  amountCents: number;
  intervalUnit: "monthly" | "yearly";
  name: string;
}): Promise<{ subscriptionId: string }> {
  assertBillingLive();
  const link = await loadPlatformGcBillingLink(input.companyId, input.environment);
  if (!link?.mandateId || link.mandateStatus !== "active")
    throw new Error("The company has no active GoCardless mandate for its subscription.");
  const client = createPlatformGoCardlessClient(input.environment);
  if (!client) throw new Error("GoCardless plan billing isn't configured on the platform yet.");
  const result = await client.post<{ subscriptions: { id: string } }>(
    "/subscriptions",
    {
      amount: input.amountCents,
      currency: "USD",
      interval_unit: input.intervalUnit,
      name: input.name,
      links: { mandate: link.mandateId },
      metadata: { company_id: input.companyId, purpose: "crm_subscription" },
    },
    {
      idempotencyKey: `subscription-${input.companyId}-${input.environment}-${input.amountCents}-${input.intervalUnit}`,
    },
  );
  const subscriptionId = result.subscriptions?.id;
  if (!subscriptionId) throw new Error("GoCardless did not return a subscription");
  await savePlatformGcBillingLink(input.companyId, input.environment, {
    ...link,
    subscriptionId,
  });
  return { subscriptionId };
}

/**
 * Collect a one-off subscription payment against the company's
 * platform mandate (e.g. a plan change or a retry the billing run
 * schedules). Same guard, same link discipline.
 */
export async function collectPlatformPaymentForCompany(input: {
  companyId: string;
  environment: PaymentEnvironment;
  amountCents: number;
  description: string;
  idempotencyKey: string;
}): Promise<{ paymentId: string }> {
  assertBillingLive();
  const link = await loadPlatformGcBillingLink(input.companyId, input.environment);
  if (!link?.mandateId || link.mandateStatus !== "active")
    throw new Error("The company has no active GoCardless mandate for its subscription.");
  const client = createPlatformGoCardlessClient(input.environment);
  if (!client) throw new Error("GoCardless plan billing isn't configured on the platform yet.");
  const result = await client.post<{ payments: { id: string } }>(
    "/payments",
    {
      amount: input.amountCents,
      currency: "USD",
      description: input.description,
      links: { mandate: link.mandateId },
      metadata: { company_id: input.companyId, purpose: "crm_subscription" },
    },
    { idempotencyKey: input.idempotencyKey },
  );
  const paymentId = result.payments?.id;
  if (!paymentId) throw new Error("GoCardless did not return a payment");
  return { paymentId };
}

// tenant-audit: reviewed — Stripe Connect onboarding and status for
// the caller's own company. Every function resolves the company from
// the caller's authenticated membership (never a client-supplied
// company id); connect actions additionally require an
// owner/admin/accounting role, verified before any Stripe call or
// service_role write. Connected-account records are written only
// here (from Stripe's own account objects) and by the
// signature-verified Connect webhook; the account id is an
// identifier Stripe routes money to in the open, not a credential —
// no secret is read, stored or returned by this module. The return
// and refresh URLs point at the CRM's own /stripe-connect routes and
// carry only the environment, never a company id: the company is
// re-derived from the signed-in caller when the browser comes back.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";
import {
  deriveStripeConnectState,
  type PaymentEnvironment,
  type StripeConnectRecord,
  type StripeConnectState,
} from "./provider";
import {
  loadStripeConnectRecord,
  platformFeeBps,
  saveStripeConnectRecord,
  stripeConnectRecordFromAccount,
  stripeGatewayConfigured,
} from "./provider.server";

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

export interface StripeConnectEnvironmentView {
  platformConfigured: boolean;
  record: StripeConnectRecord | null;
  state: StripeConnectState;
}

export interface StripeConnectStatusView {
  /** Platform application fee in basis points (0 = no fee taken). */
  feeBps: number;
  sandbox: StripeConnectEnvironmentView;
  live: StripeConnectEnvironmentView;
}

async function environmentView(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<StripeConnectEnvironmentView> {
  const platformConfigured = stripeGatewayConfigured(environment);
  const record = await loadStripeConnectRecord(companyId, environment);
  return {
    platformConfigured,
    record,
    state: deriveStripeConnectState(record, platformConfigured),
  };
}

async function statusView(companyId: string): Promise<StripeConnectStatusView> {
  const [sandbox, live] = await Promise.all([
    environmentView(companyId, "sandbox"),
    environmentView(companyId, "live"),
  ]);
  return { feeBps: platformFeeBps(), sandbox, live };
}

export const getMyStripeConnectStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<StripeConnectStatusView> => {
    const { companyId } = await callerCompany(context, false);
    return statusView(companyId);
  });

const linkSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  mode: z.enum(["onboarding", "login"]),
  origin: z.string().url(),
});

/**
 * Create the Stripe-hosted link the settings page sends the owner
 * to: an Account Link for Express onboarding (creating the account
 * first when the company has none), or a login link into the
 * Express dashboard for a company that finished onboarding. The
 * link itself is single-use and short-lived; nothing about it is
 * stored. If the platform's Stripe account does not have Connect
 * activated yet, Stripe rejects the call and the owner sees
 * Stripe's own reason — the CRM never fakes a link.
 */
export const createMyStripeConnectLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => linkSchema.parse(input))
  .handler(async ({ data, context }): Promise<{ url: string }> => {
    const { companyId } = await callerCompany(context, true);
    if (!stripeGatewayConfigured(data.environment))
      throw new Error(
        "Card payments aren't switched on for the platform yet, so Stripe accounts can't be connected right now.",
      );
    const { createStripeClient, getStripeErrorMessage } = await import("@/lib/stripe.server");
    const stripe = createStripeClient(data.environment);
    try {
      let record = await loadStripeConnectRecord(companyId, data.environment);
      if (data.mode === "login") {
        if (!record || !record.detailsSubmitted)
          throw new Error(
            "Finish the Stripe setup first — the dashboard opens once setup is done.",
          );
        const login = await stripe.accounts.createLoginLink(record.stripeAccountId);
        return { url: login.url };
      }
      if (!record) {
        const account = await stripe.accounts.create({
          type: "express",
          capabilities: {
            card_payments: { requested: true },
            transfers: { requested: true },
          },
          metadata: { crm_company_id: companyId },
        });
        record = stripeConnectRecordFromAccount(account);
        await saveStripeConnectRecord(companyId, data.environment, record);
      }
      const link = await stripe.accountLinks.create({
        account: record.stripeAccountId,
        refresh_url: `${data.origin}/stripe-connect/refresh?env=${data.environment}`,
        return_url: `${data.origin}/stripe-connect/return?env=${data.environment}`,
        type: "account_onboarding",
      });
      return { url: link.url };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Finish the Stripe setup"))
        throw error;
      throw new Error(getStripeErrorMessage(error));
    }
  });

const refreshSchema = z.object({ environment: z.enum(["sandbox", "live"]) });

/**
 * Re-read the company's account from Stripe and store the fresh
 * status (the on-demand half of status sync; the Connect webhook's
 * account.updated events are the push half). Returns the full
 * status view so the settings page and the return route render the
 * same state.
 */
export const refreshMyStripeConnectStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => refreshSchema.parse(input))
  .handler(async ({ data, context }): Promise<StripeConnectStatusView> => {
    const { companyId } = await callerCompany(context, true);
    const record = await loadStripeConnectRecord(companyId, data.environment);
    if (record && stripeGatewayConfigured(data.environment)) {
      const { createStripeClient, getStripeErrorMessage } = await import("@/lib/stripe.server");
      try {
        const stripe = createStripeClient(data.environment);
        const account = await stripe.accounts.retrieve(record.stripeAccountId);
        await saveStripeConnectRecord(
          companyId,
          data.environment,
          stripeConnectRecordFromAccount(account),
        );
      } catch (error) {
        throw new Error(getStripeErrorMessage(error));
      }
    }
    return statusView(companyId);
  });

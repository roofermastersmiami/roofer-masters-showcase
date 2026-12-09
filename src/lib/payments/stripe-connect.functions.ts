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
//
// Accounts v2 (Dec 8, 2026): new accounts are created through the
// Accounts v2 API (POST /v2/core/accounts) — Stripe rejects v1
// creation (the legacy `type` field) for platforms whose losses
// collector is Stripe, which is this platform's election. The v2
// shape that matches those elections: merchant configuration with
// card_payments requested, dashboard "full" (v2 allows the Express
// dashboard only when the PLATFORM collects fees and losses),
// responsibilities fees_collector + losses_collector both
// "stripe". Onboarding stays Stripe-hosted, via v2 Account Links.
// Legacy "express" records (none are expected — v1 creation was
// already being rejected — but the rows are cheap to keep working)
// still use the v1 link/login/retrieve calls.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";
import {
  deriveStripeConnectState,
  isStripeHostedUrl,
  urlHost,
  type PaymentEnvironment,
  type StripeConnectRecord,
  type StripeConnectState,
} from "./provider";
import {
  loadCompanyConnectProfile,
  loadStripeConnectRecord,
  platformFeeBps,
  saveStripeConnectRecord,
  stripeConnectRecordFromAccount,
  stripeConnectRecordFromV2Account,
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
 * to: an Account Link for hosted onboarding (creating the account
 * first when the company has none), or the account's Stripe
 * dashboard for a company that finished onboarding. The link
 * itself is single-use and short-lived; nothing about it is
 * stored. If the platform's Stripe account does not have Connect
 * activated yet, Stripe rejects the call and the owner sees
 * Stripe's own reason — the CRM never fakes a link.
 *
 * New accounts are Accounts v2 (see the module header): created
 * with the merchant configuration and Stripe collecting fees and
 * losses, then onboarded through a v2 Account Link. A v2 account
 * carries the FULL Stripe dashboard, which its owner signs into
 * directly at Stripe — there is no login link to mint for it, so
 * "login" returns the dashboard address itself. Legacy express
 * records keep the v1 calls.
 *
 * Every URL returned here is asserted Stripe-hosted
 * (isStripeHostedUrl) before it leaves the server. An Account Link
 * is Stripe-hosted by definition — connect.stripe.com/setup/… —
 * carries its own authorization, and works pasted into any browser
 * with no CRM session. A "link" on any other host (above all the
 * CRM's own domain, whose pages demand a CRM sign-in) is a broken
 * mint, not a link: it fails here, in the open, with the host it
 * arrived on named — never in the owner's clipboard (Dec 8, 2026).
 * Account Links are also single-use and short-lived: visiting one
 * spends it, so the settings page re-mints on every Connect /
 * Continue press and tells the owner to copy the link BEFORE
 * opening it anywhere.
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
        if (record.accountType === "v2") return { url: "https://dashboard.stripe.com/" };
        const login = await stripe.accounts.createLoginLink(record.stripeAccountId);
        if (!isStripeHostedUrl(login.url))
          throw new Error(
            `Stripe didn't return a dashboard link on Stripe's own address (got ${urlHost(login.url) ?? "no usable address"}), so nothing was shown. Try again — if it keeps happening, note the time and contact support.`,
          );
        return { url: login.url };
      }
      if (!record) {
        const profile = await loadCompanyConnectProfile(companyId, context.userId);
        if (!profile.email)
          throw new Error(
            "Stripe needs an email address for the account contact — add one to your sign-in and try again.",
          );
        const account = await stripe.v2.core.accounts.create({
          contact_email: profile.email,
          ...(profile.name ? { display_name: profile.name } : {}),
          dashboard: "full",
          identity: { country: "us" },
          defaults: {
            currency: "usd",
            responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
          },
          configuration: {
            merchant: { capabilities: { card_payments: { requested: true } } },
          },
          metadata: { crm_company_id: companyId },
          include: ["configuration.merchant", "requirements"],
        });
        record = stripeConnectRecordFromV2Account(account);
        await saveStripeConnectRecord(companyId, data.environment, record);
      }
      const refreshUrl = `${data.origin}/stripe-connect/refresh?env=${data.environment}`;
      const returnUrl = `${data.origin}/stripe-connect/return?env=${data.environment}`;
      if (record.accountType === "v2") {
        const link = await stripe.v2.core.accountLinks.create({
          account: record.stripeAccountId,
          use_case: {
            type: "account_onboarding",
            account_onboarding: {
              configurations: ["merchant"],
              refresh_url: refreshUrl,
              return_url: returnUrl,
            },
          },
        });
        if (!isStripeHostedUrl(link.url))
          throw new Error(
            `Stripe didn't return a setup link on Stripe's own address (got ${urlHost(link.url) ?? "no usable address"}), so nothing was shown. Try again — if it keeps happening, note the time and contact support.`,
          );
        return { url: link.url };
      }
      const link = await stripe.accountLinks.create({
        account: record.stripeAccountId,
        refresh_url: refreshUrl,
        return_url: returnUrl,
        type: "account_onboarding",
      });
      if (!isStripeHostedUrl(link.url))
        throw new Error(
          `Stripe didn't return a setup link on Stripe's own address (got ${urlHost(link.url) ?? "no usable address"}), so nothing was shown. Try again — if it keeps happening, note the time and contact support.`,
        );
      return { url: link.url };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Finish the Stripe setup"))
        throw error;
      if (error instanceof Error && error.message.startsWith("Stripe needs an email")) throw error;
      if (error instanceof Error && error.message.startsWith("Stripe didn't return")) throw error;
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
        if (record.accountType === "v2") {
          const account = await stripe.v2.core.accounts.retrieve(record.stripeAccountId, {
            include: ["configuration.merchant", "requirements"],
          });
          await saveStripeConnectRecord(
            companyId,
            data.environment,
            stripeConnectRecordFromV2Account(account),
          );
        } else {
          const account = await stripe.accounts.retrieve(record.stripeAccountId);
          await saveStripeConnectRecord(
            companyId,
            data.environment,
            stripeConnectRecordFromAccount(account),
          );
        }
      } catch (error) {
        throw new Error(getStripeErrorMessage(error));
      }
    }
    return statusView(companyId);
  });

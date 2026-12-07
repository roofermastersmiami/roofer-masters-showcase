// tenant-audit: reviewed — server-only payment-layer plumbing. Every
// read is keyed to a company id the caller already established from a
// locked invoice row or an authenticated membership check; the
// credential store is touched only through the service_role-only
// has_payment_credential existence RPC, and no secret value is ever
// read out of the database by this module, let alone returned.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  achRailAvailable,
  availableRails,
  defaultCompanyPaymentSettings,
  parseCompanyPaymentSettings,
  type CompanyPaymentSettings,
  type PaymentEnvironment,
  type PaymentProviderId,
  type PaymentRail,
  type ProviderConnections,
} from "./provider";

/**
 * The server half of the provider-independent payment layer
 * (src/lib/payments/provider.ts is the pure half). This module loads
 * a company's payment settings and provider connections and answers
 * the one question every payment surface asks — which rails can this
 * company actually offer this invoice's environment — without any
 * caller naming a provider.
 *
 * Settings and credentials live in the migration-0102 tables, which
 * the generated Supabase types predate, so reads go through an
 * untyped handle (the same pattern Billing.tsx and the finisher use
 * for their post-types tables). Reads are TOLERANT in the direction
 * of today's behavior: if the tables are not there yet (migration
 * not yet applied), the company gets the defaults — Stripe card on,
 * bank rail off — so the payment page can never break because the
 * settings layer is missing.
 */

const admin = supabaseAdmin as unknown as SupabaseClient;

export async function loadCompanyPaymentSettings(
  companyId: string,
): Promise<CompanyPaymentSettings> {
  try {
    const { data, error } = await admin
      .from("crm_company_payment_settings")
      .select(
        "company_id,card_provider,card_enabled,ach_provider,ach_enabled,tap_to_pay_enabled",
      )
      .eq("company_id", companyId)
      .maybeSingle();
    if (error || !data) return defaultCompanyPaymentSettings(companyId);
    return parseCompanyPaymentSettings(data, companyId);
  } catch {
    return defaultCompanyPaymentSettings(companyId);
  }
}

/** The card rail runs on the platform's Stripe gateway today: it is
 * connected when the gateway keys for the environment exist in the
 * server environment. Existence only — values never leave this check. */
export function stripeGatewayConfigured(environment: PaymentEnvironment): boolean {
  const key =
    environment === "sandbox"
      ? process.env["STRIPE_SANDBOX_API_KEY"]
      : process.env["STRIPE_LIVE_API_KEY"];
  return Boolean(key && process.env["LOVABLE_API_KEY"]);
}

export async function loadProviderConnections(
  companyId: string,
  environment: PaymentEnvironment,
  settings: CompanyPaymentSettings,
): Promise<ProviderConnections> {
  let achConnected = false;
  if (settings.achProvider !== null) {
    try {
      const { data, error } = await admin.rpc("has_payment_credential", {
        p_company_id: companyId,
        p_provider: settings.achProvider,
        p_environment: environment,
      });
      achConnected = !error && data === true;
    } catch {
      achConnected = false;
    }
  }
  return { cardConnected: stripeGatewayConfigured(environment), achConnected };
}

export interface ResolvedPaymentOptions {
  settings: CompanyPaymentSettings;
  connections: ProviderConnections;
  rails: PaymentRail[];
  /** The exact rule the public invoice page uses for its bank button. */
  achAvailable: boolean;
}

export async function resolveCompanyPaymentOptions(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<ResolvedPaymentOptions> {
  const settings = await loadCompanyPaymentSettings(companyId);
  const connections = await loadProviderConnections(companyId, environment, settings);
  return {
    settings,
    connections,
    rails: availableRails(settings, connections),
    achAvailable: achRailAvailable(settings, connections),
  };
}

/** The provider that serves a rail for this company, or null when the
 * company has not chosen one (only the bank rail can be unchosen). */
export function providerForRail(
  settings: CompanyPaymentSettings,
  rail: PaymentRail,
): PaymentProviderId | null {
  switch (rail) {
    case "card":
    case "tap_to_pay":
      return settings.cardProvider;
    case "ach":
      return settings.achProvider;
  }
}

// tenant-audit: reviewed — payment settings, the GoCardless connect
// write, and the public bank-rail checkout entry point. Settings
// reads/writes resolve the caller's company from their own
// authenticated membership (never a client-supplied company id) and
// writes additionally require an owner/admin/accounting role in
// that company, verified before the service_role write. The
// GoCardless connect function is the ONLY write path into
// crm_company_payment_credentials: it stores the company's own
// access token (validated for shape and environment prefix, never
// logged, never returned) under the same role check; disconnect
// deletes the company's own rows the same way. The public ACH
// checkout is capability-token scoped to an issued invoice and
// derives the company from the locked invoice row. No function here
// reads or returns a credential value; availability is computed
// from existence checks only.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";
import {
  parseGoCardlessAccessToken,
  PAYMENT_PROVIDERS,
  type CompanyPaymentSettings,
  type PaymentEnvironment,
} from "./provider";
import {
  loadCompanyPaymentSettings,
  loadProviderConnections,
  resolveCompanyPaymentOptions,
} from "./provider.server";
import {
  buildGoCardlessConnectStatusView,
  type GoCardlessConnectStatusView,
} from "./gocardless-connect.functions";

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

export interface PaymentSettingsView {
  settings: CompanyPaymentSettings;
  /** Existence-only connection state per environment the UI shows. */
  achConnectedSandbox: boolean;
  achConnectedLive: boolean;
  cardConnectedSandbox: boolean;
  cardConnectedLive: boolean;
  /**
   * The GoCardless partner (OAuth) connect status per environment
   * (partner integration, Dec 10, 2026): provenance + GoCardless's
   * own verification state, so the settings page can render the
   * OAuth door's states without a second round trip. The token
   * door's existence state stays in achConnected* above.
   */
  gocardless: GoCardlessConnectStatusView;
}

export const getMyPaymentSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PaymentSettingsView> => {
    const { companyId } = await callerCompany(context, false);
    const settings = await loadCompanyPaymentSettings(companyId);
    const [sandbox, live, gocardless] = await Promise.all([
      loadProviderConnections(companyId, "sandbox", settings),
      loadProviderConnections(companyId, "live", settings),
      buildGoCardlessConnectStatusView(companyId),
    ]);
    return {
      settings,
      achConnectedSandbox: sandbox.achConnected,
      achConnectedLive: live.achConnected,
      cardConnectedSandbox: sandbox.cardConnected,
      cardConnectedLive: live.cardConnected,
      gocardless,
    };
  });

const updateSchema = z.object({
  card_enabled: z.boolean(),
  ach_provider: z.enum(PAYMENT_PROVIDERS).nullable(),
  ach_enabled: z.boolean(),
  tap_to_pay_enabled: z.boolean(),
});

export const updateMyPaymentSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { companyId } = await callerCompany(context, true);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // crm_company_payment_settings arrives with migration 0102; the
    // generated types predate it, so the write goes through an
    // untyped handle (the pattern Billing.tsx uses for the 0100
    // tables). The role check above is what authorizes this write.
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { error } = await admin.from("crm_company_payment_settings").upsert(
      {
        company_id: companyId,
        card_provider: "stripe",
        card_enabled: data.card_enabled,
        ach_provider: data.ach_provider,
        ach_enabled: data.ach_enabled,
        tap_to_pay_enabled: data.tap_to_pay_enabled,
      },
      { onConflict: "company_id" },
    );
    if (error) throw new Error("Could not save payment settings");
    return { ok: true as const };
  });

const connectGoCardlessSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  // The raw paste may carry surrounding whitespace; the parser
  // trims and enforces the stored length limit (1..4096, migration
  // 0102's check) plus the environment prefix.
  access_token: z.string().min(1).max(8192),
});

/**
 * Connect the caller's own GoCardless account: store the access
 * token the owner created inside their GoCardless dashboard
 * (Developers → API settings → Create → Access token) in the
 * server-side-only credential store, and record GoCardless as the
 * company's chosen bank provider. The token is validated for shape
 * and environment prefix before it is stored, is never logged, and
 * is never returned — after this call the app can only ever answer
 * "a token exists" (has_payment_credential), which is exactly what
 * the bank rail's availability keys off. Every other payment choice
 * the owner made is preserved exactly.
 */
export const connectMyGoCardless = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => connectGoCardlessSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { companyId } = await callerCompany(context, true);
    const parsed = parseGoCardlessAccessToken(data.access_token, data.environment);
    if (!parsed.ok) throw new Error(parsed.error);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;
    // Record the provider choice first, preserving the owner's
    // other switches: if the token write then fails, the company is
    // left in the coherent "provider chosen, not connected" state
    // the settings page already explains.
    const current = await loadCompanyPaymentSettings(companyId);
    const { error: settingsError } = await admin.from("crm_company_payment_settings").upsert(
      {
        company_id: companyId,
        card_provider: current.cardProvider,
        card_enabled: current.cardEnabled,
        ach_provider: "gocardless",
        ach_enabled: current.achEnabled,
        tap_to_pay_enabled: current.tapToPayEnabled,
      },
      { onConflict: "company_id" },
    );
    if (settingsError) throw new Error("Could not record GoCardless as your bank provider");
    const { error: credentialError } = await admin.from("crm_company_payment_credentials").upsert(
      {
        company_id: companyId,
        provider: "gocardless",
        credential_kind: "access_token",
        environment: data.environment satisfies PaymentEnvironment,
        secret_value: parsed.token,
      },
      { onConflict: "company_id,provider,credential_kind,environment" },
    );
    if (credentialError)
      throw new Error("Could not save the GoCardless token — check it and try again");
    return { ok: true as const };
  });

/**
 * Disconnect the caller's GoCardless account for one environment:
 * delete the company's stored credential rows for that environment.
 * The provider choice stays recorded (the settings page then shows
 * the plain "isn't connected yet" state), and the token can be
 * re-connected at any time by pasting a fresh one.
 */
export const disconnectMyGoCardless = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ environment: z.enum(["sandbox", "live"]) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { companyId } = await callerCompany(context, true);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { error } = await admin
      .from("crm_company_payment_credentials")
      .delete()
      .eq("company_id", companyId)
      .eq("provider", "gocardless")
      .eq("environment", data.environment);
    if (error) throw new Error("Could not disconnect GoCardless");
    return { ok: true as const };
  });

/**
 * The public "pay by bank" entry point for an issued invoice. It
 * answers through the payment layer only: when the invoice's company
 * has not connected and switched on its bank rail, the answer is a
 * plain unavailability error — this function can never produce a
 * checkout for an unconfigured company, and the invoice page only
 * shows the button when the same availability rule already passed.
 */
export const createInvoiceAchCheckout = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        token: z.string().uuid(),
        kind: z.enum(["deposit", "balance"]),
        environment: z.enum(["sandbox", "live"]),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: invoice, error: invoiceError } = await supabaseAdmin
      .from("crm_invoices")
      .select("id,company_id,environment")
      .eq("token", data.token)
      .eq("status", "issued")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (invoiceError) throw new Error("Could not load invoice for checkout");
    if (!invoice?.company_id || invoice.environment !== data.environment)
      return { error: "This invoice is unavailable in this payment environment." };
    const options = await resolveCompanyPaymentOptions(invoice.company_id, data.environment);
    if (!options.achAvailable) return { error: "Bank payment isn't available for this invoice." };
    const { gocardlessInvoicePaymentProvider } = await import("./gocardless-provider.server");
    const { getRequest } = await import("@tanstack/react-start/server");
    try {
      const result = await gocardlessInvoicePaymentProvider.createInvoiceCheckout({
        token: data.token,
        kind: data.kind,
        environment: data.environment,
        origin: new URL(getRequest().url).origin,
        companyId: invoice.company_id,
      });
      return result;
    } catch {
      // Typed not-configured / not-activated refusals land here: the
      // customer-facing answer stays plain and never claims a
      // checkout exists.
      return { error: "Bank payment isn't available for this invoice yet." };
    }
  });

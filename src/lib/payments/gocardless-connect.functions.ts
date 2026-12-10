// tenant-audit: reviewed — GoCardless partner (OAuth) connect for
// the caller's own company (spec: gocardless-partner-integration-
// spec.md §3.1). Every function resolves the company from the
// caller's authenticated membership (never a client-supplied
// company id); connect actions additionally require an
// owner/admin/accounting role, verified before any GoCardless call
// or service_role write. The OAuth state token is an integrity
// proof only: on return, the company is re-derived from the
// caller's membership and must match the token's company before the
// exchanged access token is stored. The access token itself is
// written to the shared credential store (the same row shape the
// token-paste connect writes), is never logged, and is never
// returned; the organisation id is an identifier, not a credential.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";
import type { PaymentEnvironment } from "./provider";
import {
  buildGoCardlessAuthoriseUrl,
  deriveGoCardlessConnectState,
  goCardlessConnectReturnUrl,
  isGoCardlessConnectUrl,
  signGoCardlessConnectState,
  verifyGoCardlessConnectState,
  type GoCardlessConnectRecord,
  type GoCardlessConnectState,
} from "./gocardless";
import {
  createCompanyGoCardlessClient,
  exchangeGoCardlessCode,
  getGoCardlessErrorMessage,
  getOwnGoCardlessCreditor,
  goCardlessPartnerConfig,
  goCardlessPartnerConfigured,
  hasCompanyGoCardlessCredential,
  loadGoCardlessConnectRecord,
  saveGoCardlessConnectRecord,
} from "./gocardless.server";
import { loadCompanyConnectProfile, loadCompanyPaymentSettings } from "./provider.server";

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

export interface GoCardlessConnectEnvironmentView {
  platformConfigured: boolean;
  record: GoCardlessConnectRecord | null;
  /** How the current connection was made, when one exists. */
  connectMethod: "oauth" | "token" | null;
  state: GoCardlessConnectState;
}

export interface GoCardlessConnectStatusView {
  sandbox: GoCardlessConnectEnvironmentView;
  live: GoCardlessConnectEnvironmentView;
}

async function environmentView(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<GoCardlessConnectEnvironmentView> {
  const platformConfigured = goCardlessPartnerConfigured(environment);
  const record = await loadGoCardlessConnectRecord(companyId, environment);
  if (record && record.connectMethod === "oauth") {
    return {
      platformConfigured,
      record,
      connectMethod: "oauth",
      state: deriveGoCardlessConnectState(record, platformConfigured),
    };
  }
  // No OAuth record: a stored credential means the token-paste door
  // was used. Token existence IS the connection for that door (the
  // rail's availability rule), and it doesn't depend on the partner
  // app being configured.
  const hasCredential = await hasCompanyGoCardlessCredential(companyId, environment);
  if (hasCredential) {
    return { platformConfigured, record, connectMethod: "token", state: "connected" };
  }
  return {
    platformConfigured,
    record,
    connectMethod: null,
    state: deriveGoCardlessConnectState(null, platformConfigured),
  };
}

/** The full two-environment status view (also embedded in
 * PaymentSettingsView by payment-settings.functions.ts). */
export async function buildGoCardlessConnectStatusView(
  companyId: string,
): Promise<GoCardlessConnectStatusView> {
  const [sandbox, live] = await Promise.all([
    environmentView(companyId, "sandbox"),
    environmentView(companyId, "live"),
  ]);
  return { sandbox, live };
}

export const getMyGoCardlessConnectStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<GoCardlessConnectStatusView> => {
    const { companyId } = await callerCompany(context, false);
    return buildGoCardlessConnectStatusView(companyId);
  });

const linkSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  initialView: z.enum(["signup", "login"]),
  origin: z.string().url(),
});

/**
 * Mint the GoCardless authorise URL the settings page sends the
 * owner to. The state token binds the attempt to this caller,
 * company and environment (HMAC-signed with the environment's
 * client secret, 10-minute life); the return route verifies it and
 * re-derives the company from the session before trusting anything.
 * The URL is asserted GoCardless-hosted before it leaves the server
 * (the isStripeHostedUrl lesson).
 */
export const createMyGoCardlessConnectLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => linkSchema.parse(input))
  .handler(async ({ data, context }): Promise<{ url: string }> => {
    const { companyId } = await callerCompany(context, true);
    const config = goCardlessPartnerConfig(data.environment);
    if (!config)
      throw new Error(
        "Connecting with GoCardless isn't switched on for the platform yet — the access-token option below still works.",
      );
    const profile = await loadCompanyConnectProfile(companyId, context.userId);
    const state = await signGoCardlessConnectState(
      {
        companyId,
        userId: context.userId,
        environment: data.environment,
        nonce: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      config.clientSecret,
    );
    const url = buildGoCardlessAuthoriseUrl({
      environment: data.environment,
      clientId: config.clientId,
      redirectUri: goCardlessConnectReturnUrl(data.origin, data.environment),
      state,
      initialView: data.initialView,
      prefill: { email: profile.email, organisationName: profile.name },
    });
    if (!isGoCardlessConnectUrl(url))
      throw new Error(
        "GoCardless didn't return a usable link. Try again — if it keeps happening, note the time and contact support.",
      );
    return { url };
  });

const completeSchema = z.object({
  environment: z.enum(["sandbox", "live"]),
  code: z.string().min(1).max(4096),
  state: z.string().min(1).max(8192),
  origin: z.string().url(),
});

/**
 * Complete the OAuth connect on return: verify the state token,
 * exchange the code server-side, store the permanent access token
 * in the credential store (the exact row the token-paste connect
 * writes), record GoCardless as the company's bank provider, and
 * save the connected-account record with GoCardless's own creditor
 * verification status. Called by the /gocardless-connect/return
 * route with the signed-in owner's session.
 */
export const completeMyGoCardlessConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => completeSchema.parse(input))
  .handler(async ({ data, context }): Promise<GoCardlessConnectStatusView> => {
    const { companyId } = await callerCompany(context, true);
    const config = goCardlessPartnerConfig(data.environment);
    if (!config) throw new Error("GoCardless connecting isn't switched on for the platform yet.");
    const payload = await verifyGoCardlessConnectState(data.state, config.clientSecret);
    if (
      !payload ||
      payload.companyId !== companyId ||
      payload.userId !== context.userId ||
      payload.environment !== data.environment
    )
      throw new Error(
        "This GoCardless connection link doesn't match your sign-in. Start the connection again from Payment settings.",
      );
    try {
      const exchange = await exchangeGoCardlessCode(
        data.environment,
        data.code,
        goCardlessConnectReturnUrl(data.origin, data.environment),
      );
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const admin = supabaseAdmin as unknown as SupabaseClient;
      // Record the provider choice first, preserving the owner's
      // other switches — the same order the token-paste connect
      // uses, so a failure leaves the coherent "provider chosen,
      // not connected" state.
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
          secret_value: exchange.accessToken,
        },
        { onConflict: "company_id,provider,credential_kind,environment" },
      );
      if (credentialError) throw new Error("Could not save the GoCardless connection");
      // GoCardless's own verification status for the connected
      // organisation — the state machine's truth. A failed read
      // leaves the status unknown (null), never a guess.
      let verificationStatus: string | null = null;
      try {
        const client = await createCompanyGoCardlessClient(companyId, data.environment);
        if (client) {
          const creditor = await getOwnGoCardlessCreditor(client);
          verificationStatus = creditor?.verification_status ?? null;
        }
      } catch {
        verificationStatus = null;
      }
      await saveGoCardlessConnectRecord(companyId, data.environment, {
        organisationId: exchange.organisationId,
        connectMethod: "oauth",
        verificationStatus,
        disconnectedAt: null,
      });
      return buildGoCardlessConnectStatusView(companyId);
    } catch (error) {
      throw new Error(getGoCardlessErrorMessage(error));
    }
  });

const environmentSchema = z.object({ environment: z.enum(["sandbox", "live"]) });

/**
 * Re-read the connected organisation's creditor verification status
 * from GoCardless and store it (the on-demand half of status sync;
 * the partner webhook is the push half). Token-paste connections
 * have no record to refresh — their status is existence-only.
 */
export const refreshMyGoCardlessConnectStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => environmentSchema.parse(input))
  .handler(async ({ data, context }): Promise<GoCardlessConnectStatusView> => {
    const { companyId } = await callerCompany(context, true);
    const record = await loadGoCardlessConnectRecord(companyId, data.environment);
    if (record && record.connectMethod === "oauth" && !record.disconnectedAt) {
      const client = await createCompanyGoCardlessClient(companyId, data.environment);
      if (client) {
        try {
          const creditor = await getOwnGoCardlessCreditor(client);
          if (creditor) {
            await saveGoCardlessConnectRecord(companyId, data.environment, {
              ...record,
              verificationStatus: creditor.verification_status ?? record.verificationStatus,
            });
          }
        } catch (error) {
          throw new Error(getGoCardlessErrorMessage(error));
        }
      }
    }
    return buildGoCardlessConnectStatusView(companyId);
  });

/**
 * Disconnect an OAuth-made connection: delete the stored access
 * token and mark the account record disconnected. The record (and
 * its organisation id) stays so historical webhook routing and the
 * audit trail remain intact; the rail stops being offered because
 * the credential is gone. Token-paste connections disconnect
 * through disconnectMyGoCardless instead — this function refuses
 * them so the two doors never cross.
 */
export const disconnectMyGoCardlessOAuth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => environmentSchema.parse(input))
  .handler(async ({ data, context }): Promise<GoCardlessConnectStatusView> => {
    const { companyId } = await callerCompany(context, true);
    const record = await loadGoCardlessConnectRecord(companyId, data.environment);
    if (!record || record.connectMethod !== "oauth")
      throw new Error("This connection wasn't made through the GoCardless connect button.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { error } = await admin
      .from("crm_company_payment_credentials")
      .delete()
      .eq("company_id", companyId)
      .eq("provider", "gocardless")
      .eq("environment", data.environment);
    if (error) throw new Error("Could not disconnect GoCardless");
    await saveGoCardlessConnectRecord(companyId, data.environment, {
      ...record,
      disconnectedAt: new Date().toISOString(),
    });
    return buildGoCardlessConnectStatusView(companyId);
  });

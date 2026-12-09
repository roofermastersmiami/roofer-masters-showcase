// tenant-audit: reviewed — server-only payment-layer plumbing. Every
// read is keyed to a company id the caller already established from a
// locked invoice row or an authenticated membership check; the
// credential store is touched only through the service_role-only
// has_payment_credential existence RPC, and no secret value is ever
// read out of the database by this module, let alone returned. The
// one write path is the GoCardless credential upsert in
// payment-settings.functions.ts (server-side only, accounting role,
// value never logged or returned). Stripe Connect records
// (migration 0113) follow the same discipline: company-scoped reads
// keyed to an established company id, writes only from the
// role-checked connect functions or the signature-verified Connect
// webhook (which resolves the company FROM the stored account id,
// never from caller input).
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
      .select("company_id,card_provider,card_enabled,ach_provider,ach_enabled,tap_to_pay_enabled")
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

/* ------------------------------------------------------------------ */
/* Stripe Connect records (migration 0113)                             */
/* ------------------------------------------------------------------ */

import type { StripeConnectRecord } from "./provider";

/** The structural slice of a Stripe account object the CRM stores. */
export interface StripeAccountSnapshot {
  id: string;
  charges_enabled?: boolean | null;
  payouts_enabled?: boolean | null;
  details_submitted?: boolean | null;
  requirements?: {
    currently_due?: string[] | null;
    disabled_reason?: string | null;
  } | null;
}

export function stripeConnectRecordFromAccount(
  account: StripeAccountSnapshot,
): StripeConnectRecord {
  return {
    stripeAccountId: account.id,
    accountType: "express",
    chargesEnabled: account.charges_enabled === true,
    payoutsEnabled: account.payouts_enabled === true,
    detailsSubmitted: account.details_submitted === true,
    requirementsDue: [...(account.requirements?.currently_due ?? [])],
    disabledReason: account.requirements?.disabled_reason ?? null,
  };
}

/** The structural slice of an Accounts v2 account object the CRM
 * stores (GET /v2/core/accounts/:id with include=
 * configuration.merchant,requirements). v2 has no charges_enabled /
 * details_submitted flags: capability statuses on the merchant
 * configuration carry the truth, and requirement entries say who
 * still owes what. */
export interface StripeV2AccountSnapshot {
  id: string;
  closed?: boolean | null;
  configuration?: {
    merchant?: {
      capabilities?: {
        card_payments?: { status?: string | null } | null;
        stripe_balance?: {
          payouts?: { status?: string | null } | null;
        } | null;
      } | null;
    } | null;
  } | null;
  requirements?: {
    entries?: Array<{
      description?: string | null;
      awaiting_action_from?: string | null;
      minimum_deadline?: { status?: string | null } | null;
      errors?: Array<{ code?: string | null }> | null;
    }> | null;
  } | null;
}

/**
 * Map an Accounts v2 account object onto the stored record.
 * - charges/payouts enabled = the matching merchant capability is
 *   "active" (Stripe's own status tracking: active means no
 *   outstanding requirements; pending means Stripe is verifying).
 * - requirementsDue = the entries the ACCOUNT still owes (awaiting
 *   action from the user, currently or past due) — the same list
 *   the settings page renders; Stripe's hosted flow enumerates the
 *   specifics when the owner goes back in.
 * - detailsSubmitted has no v2 flag; it is derived the way the
 *   state machine uses it ("the owner has nothing left to hand
 *   over"): true when nothing is owed by the user, or when Stripe
 *   already holds material it is verifying (a capability pending or
 *   active) or has sent back with errors — all states where the
 *   hosted flow was completed at least once.
 * - disabledReason = the first verification error code Stripe put
 *   on an entry, "account_closed" for a closed account, or a
 *   capability-unsupported marker; the settings page only reads
 *   its presence.
 */
export function stripeConnectRecordFromV2Account(
  account: StripeV2AccountSnapshot,
): StripeConnectRecord {
  const capabilities = account.configuration?.merchant?.capabilities;
  const cardStatus = capabilities?.card_payments?.status ?? null;
  const payoutsStatus = capabilities?.stripe_balance?.payouts?.status ?? null;
  const entries = account.requirements?.entries ?? [];
  const requirementsDue = entries
    .filter(
      (entry) =>
        entry.awaiting_action_from === "user" &&
        (entry.minimum_deadline?.status === "currently_due" ||
          entry.minimum_deadline?.status === "past_due"),
    )
    .map((entry) => entry.description ?? "")
    .filter((description) => description.length > 0);
  const firstErrorCode =
    entries.flatMap((entry) => entry.errors ?? []).find((error) => error?.code)?.code ?? null;
  const verifying =
    cardStatus === "pending" ||
    cardStatus === "active" ||
    payoutsStatus === "pending" ||
    payoutsStatus === "active";
  return {
    stripeAccountId: account.id,
    accountType: "v2",
    chargesEnabled: cardStatus === "active",
    payoutsEnabled: payoutsStatus === "active",
    detailsSubmitted: requirementsDue.length === 0 || firstErrorCode !== null || verifying,
    requirementsDue,
    disabledReason:
      account.closed === true
        ? "account_closed"
        : (firstErrorCode ??
          (cardStatus === "unsupported" ? "capability_unsupported: card_payments" : null)),
  };
}

/**
 * Keep a freshly mapped record on the account generation the
 * stored record was created with. Stripe delivers account.updated
 * for Accounts v2 accounts in the V1 snapshot shape, so the webhook
 * maps those events with stripeConnectRecordFromAccount — which
 * labels everything "express". Saving that label verbatim (the
 * Dec 8, 2026 bug) silently reroutes the company to the v1 link,
 * login and retrieve calls, which cannot serve a v2 account: the
 * owner's "Continue Stripe setup" then mints the wrong kind of
 * link. The stored record is the authority on how the account was
 * created — Stripe's status fields are adopted, its generation
 * never is. A different account id is a different account and is
 * never relabelled.
 */
export function withStoredAccountType(
  mapped: StripeConnectRecord,
  stored: StripeConnectRecord | null,
): StripeConnectRecord {
  if (!stored || stored.stripeAccountId !== mapped.stripeAccountId) return mapped;
  return { ...mapped, accountType: stored.accountType };
}

/** The company name + the connecting user's email, for prefilling
 * a v2 account (contact_email is required when an account takes
 * the merchant configuration). Read server-side only; the email is
 * handed to Stripe as the account contact, never rendered back. */
export async function loadCompanyConnectProfile(
  companyId: string,
  userId: string,
): Promise<{ name: string | null; email: string | null }> {
  let name: string | null = null;
  try {
    const { data } = await admin
      .from("crm_companies")
      .select("name")
      .eq("id", companyId)
      .maybeSingle();
    name = (data as { name?: string } | null)?.name ?? null;
  } catch {
    name = null;
  }
  let email: string | null = null;
  try {
    const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
    email = data?.user?.email ?? null;
  } catch {
    email = null;
  }
  return { name, email };
}

interface StripeConnectRow {
  stripe_account_id: string;
  account_type: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  requirements_due: string[] | null;
  disabled_reason: string | null;
}

function rowToConnectRecord(row: StripeConnectRow): StripeConnectRecord {
  return {
    stripeAccountId: row.stripe_account_id,
    accountType: row.account_type === "v2" ? "v2" : "express",
    chargesEnabled: row.charges_enabled === true,
    payoutsEnabled: row.payouts_enabled === true,
    detailsSubmitted: row.details_submitted === true,
    requirementsDue: [...(row.requirements_due ?? [])],
    disabledReason: row.disabled_reason ?? null,
  };
}

/**
 * A company's connected-account record for one environment, or null
 * when it has none. Tolerant like the settings read: if the 0113
 * table is not there yet, the company simply has no connected
 * account and card charges keep the platform-gateway behavior.
 */
export async function loadStripeConnectRecord(
  companyId: string,
  environment: PaymentEnvironment,
): Promise<StripeConnectRecord | null> {
  try {
    const { data, error } = await admin
      .from("crm_company_stripe_accounts")
      .select(
        "stripe_account_id,account_type,charges_enabled,payouts_enabled,details_submitted,requirements_due,disabled_reason",
      )
      .eq("company_id", companyId)
      .eq("environment", environment)
      .maybeSingle();
    if (error || !data) return null;
    return rowToConnectRecord(data as StripeConnectRow);
  } catch {
    return null;
  }
}

/** Upsert a company's connected-account record (service_role only —
 * the table grants authenticated no write access at all). */
export async function saveStripeConnectRecord(
  companyId: string,
  environment: PaymentEnvironment,
  record: StripeConnectRecord,
): Promise<void> {
  const { error } = await admin.from("crm_company_stripe_accounts").upsert(
    {
      company_id: companyId,
      environment,
      stripe_account_id: record.stripeAccountId,
      account_type: record.accountType,
      charges_enabled: record.chargesEnabled,
      payouts_enabled: record.payoutsEnabled,
      details_submitted: record.detailsSubmitted,
      requirements_due: record.requirementsDue,
      disabled_reason: record.disabledReason,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id,environment" },
  );
  if (error) throw new Error("Could not save the Stripe connection record");
}

/** Resolve the company a Stripe account belongs to (Connect webhook
 * path): the ONLY direction the webhook trusts — account id first,
 * company from the stored record, never from event metadata. */
export async function findStripeConnectCompany(
  stripeAccountId: string,
): Promise<{ companyId: string; environment: PaymentEnvironment } | null> {
  try {
    const { data, error } = await admin
      .from("crm_company_stripe_accounts")
      .select("company_id,environment")
      .eq("stripe_account_id", stripeAccountId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as { company_id: string; environment: PaymentEnvironment };
    return { companyId: row.company_id, environment: row.environment };
  } catch {
    return null;
  }
}

/** Drop the record for a deauthorized account (the company can
 * connect again from settings; a deauthorized account must stop
 * taking direct charges immediately). */
export async function deleteStripeConnectRecordByAccount(stripeAccountId: string): Promise<void> {
  await admin.from("crm_company_stripe_accounts").delete().eq("stripe_account_id", stripeAccountId);
}

/**
 * The platform application fee for Connect charges, in basis
 * points, from the platform-level server configuration
 * (STRIPE_CONNECT_PLATFORM_FEE_BPS). DEFAULT 0 — Fredy has not set
 * his rate; he picks the number at Connect activation time and this
 * reads it without a code change. Invalid or absurd values (>50%)
 * read as 0 rather than breaking or gouging a payment.
 */
export function platformFeeBps(): number {
  const raw = process.env["STRIPE_CONNECT_PLATFORM_FEE_BPS"];
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5_000) return 0;
  return parsed;
}

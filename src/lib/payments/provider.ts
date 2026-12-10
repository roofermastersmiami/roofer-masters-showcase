import { z } from "zod";

/**
 * The provider-independent payment layer (payment build, phase 1).
 *
 * Until now the CRM's online invoice payment was hard-wired to
 * Stripe, card-only. This module is the seam that ends that: every
 * rail a customer can pay on is described here once — which provider
 * serves it, what the provider can do, and whether a given company
 * has that rail genuinely available — and the invoice pages and
 * server functions ask these pure rules instead of naming a provider.
 * Adding a future rail (a platform deal like Dwolla/Moov, an
 * own-merchant card gateway, a later facilitator arrangement) is a
 * new descriptor plus a server adapter; the invoicing layer does not
 * change. That is the deliberate architecture: build every option
 * now, activate at volume later.
 *
 * The rules that keep this honest:
 * - A rail is AVAILABLE only when the company switched it on AND the
 *   provider connection behind it actually exists. A settings flag
 *   alone never makes a checkout appear — the invoice page renders
 *   exactly the rails `availableRails` returns, so an unconfigured
 *   "pay by bank" button can never render as a fake checkout.
 * - Money never settles to the platform: each company connects its
 *   OWN provider account (its own Stripe setup today, its own
 *   GoCardless account for bank payments), and the CRM never holds
 *   funds and never sees a raw card or bank number — customers pay
 *   only on provider-hosted pages/fields.
 * - This module is pure (no I/O): the server half lives in
 *   provider.server.ts and the per-provider adapters; everything
 *   here is unit-tested directly.
 */

export const PAYMENT_PROVIDERS = ["stripe", "gocardless"] as const;
export type PaymentProviderId = (typeof PAYMENT_PROVIDERS)[number];

/** A way a customer can pay. Tap-to-pay is its own rail because it is
 * collected in person on a phone, not through the invoice link — and
 * it is platform-neutral (iPhone or Android) by design. */
export const PAYMENT_RAILS = ["card", "ach", "tap_to_pay"] as const;
export type PaymentRail = (typeof PAYMENT_RAILS)[number];

export type PaymentEnvironment = "sandbox" | "live";

export interface PaymentProviderDescriptor {
  id: PaymentProviderId;
  /** Display name for owner-facing settings. */
  name: string;
  /** The rail this provider serves for invoice payments. */
  rail: Extract<PaymentRail, "card" | "ach">;
  /** Tap-to-pay on phones runs on the card provider (Stripe
   * Terminal), never on the bank rail. */
  supportsTapToPay: boolean;
  /** Refunds through the provider API (wired in phase 4). */
  supportsRefunds: boolean;
}

export const PAYMENT_PROVIDER_CATALOG: Record<PaymentProviderId, PaymentProviderDescriptor> = {
  stripe: {
    id: "stripe",
    name: "Stripe",
    rail: "card",
    supportsTapToPay: true,
    supportsRefunds: true,
  },
  gocardless: {
    id: "gocardless",
    name: "GoCardless",
    rail: "ach",
    supportsTapToPay: false,
    supportsRefunds: true,
  },
};

/**
 * One company's payment choices (crm_company_payment_settings,
 * migration 0102). The defaults are today's live behavior exactly:
 * Stripe card on, no bank rail, tap-to-pay off.
 */
export interface CompanyPaymentSettings {
  companyId: string;
  cardProvider: PaymentProviderId;
  cardEnabled: boolean;
  achProvider: PaymentProviderId | null;
  achEnabled: boolean;
  tapToPayEnabled: boolean;
}

export function defaultCompanyPaymentSettings(companyId: string): CompanyPaymentSettings {
  return {
    companyId,
    cardProvider: "stripe",
    cardEnabled: true,
    achProvider: null,
    achEnabled: false,
    tapToPayEnabled: false,
  };
}

const settingsRowSchema = z.object({
  company_id: z.string().uuid(),
  card_provider: z.enum(PAYMENT_PROVIDERS),
  card_enabled: z.boolean(),
  ach_provider: z.enum(PAYMENT_PROVIDERS).nullable(),
  ach_enabled: z.boolean(),
  tap_to_pay_enabled: z.boolean(),
});

/**
 * Parse a settings row read from the database. Rows written before
 * migration 0102 do not exist (the read returns nothing) — callers
 * fall back to the defaults; a malformed row also falls back rather
 * than breaking a customer's payment page.
 */
export function parseCompanyPaymentSettings(
  row: unknown,
  companyId: string,
): CompanyPaymentSettings {
  const parsed = settingsRowSchema.safeParse(row);
  if (!parsed.success) return defaultCompanyPaymentSettings(companyId);
  return {
    companyId: parsed.data.company_id,
    cardProvider: parsed.data.card_provider,
    cardEnabled: parsed.data.card_enabled,
    achProvider: parsed.data.ach_provider,
    achEnabled: parsed.data.ach_enabled,
    tapToPayEnabled: parsed.data.tap_to_pay_enabled,
  };
}

/**
 * What "connected" means per rail, established server-side (the
 * credential store is never visible to a browser): the card rail is
 * connected when the platform's Stripe gateway is configured for the
 * invoice's environment; the bank rail is connected only when the
 * company has its own provider credential stored for that
 * environment.
 */
export interface ProviderConnections {
  cardConnected: boolean;
  achConnected: boolean;
}

/**
 * The rails a company's customers can actually use right now. This
 * is the single source the invoice page renders from:
 * - card: settings on + the card provider connected.
 * - ach: a bank provider chosen, settings on, AND the company's own
 *   credential stored. Flag alone → not offered. Ever.
 * - tap_to_pay: settings on + the card provider supports it + the
 *   card rail connected. (Collected in person, so it never appears
 *   on the public invoice page; it is listed here so owner-facing
 *   surfaces share one availability rule.)
 */
export function availableRails(
  settings: CompanyPaymentSettings,
  connections: ProviderConnections,
): PaymentRail[] {
  const rails: PaymentRail[] = [];
  if (settings.cardEnabled && connections.cardConnected) rails.push("card");
  if (settings.achProvider !== null && settings.achEnabled && connections.achConnected)
    rails.push("ach");
  const cardDescriptor = PAYMENT_PROVIDER_CATALOG[settings.cardProvider];
  if (settings.tapToPayEnabled && cardDescriptor.supportsTapToPay && connections.cardConnected)
    rails.push("tap_to_pay");
  return rails;
}

/** True when the bank rail may be offered on this company's invoice
 * links — the exact rule the public page uses. */
export function achRailAvailable(
  settings: CompanyPaymentSettings,
  connections: ProviderConnections,
): boolean {
  return availableRails(settings, connections).includes("ach");
}

/** The owner-facing explanation for why a rail is not live, so the
 * settings page never has to guess. Returns null when the rail is
 * available. */
export function railBlocker(
  rail: PaymentRail,
  settings: CompanyPaymentSettings,
  connections: ProviderConnections,
): string | null {
  if (availableRails(settings, connections).includes(rail)) return null;
  switch (rail) {
    case "card":
      // The card rail runs on the PLATFORM's Stripe gateway (see
      // provider.server.ts stripeGatewayConfigured) — the gateway
      // is what makes the rail available at all, so the copy must
      // never tell an owner to go connect something to switch it
      // on. (Per-company Stripe Connect accounts — see
      // STRIPE_CONNECT_STATES below — change where a connected
      // company's card money settles, not whether the rail runs.)
      return settings.cardEnabled
        ? "Card payments run through the platform's Stripe gateway, which isn't switched on yet — there is nothing for you to connect."
        : "Card payments are switched off.";
    case "ach":
      if (settings.achProvider === null)
        return "No bank-payment provider is connected yet. Connect GoCardless to offer pay-by-bank.";
      if (!settings.achEnabled) return "Bank payments are switched off.";
      return "Your GoCardless account isn't connected yet, so bank payments can't be offered.";
    case "tap_to_pay":
      if (!PAYMENT_PROVIDER_CATALOG[settings.cardProvider].supportsTapToPay)
        return "Tap to pay runs on the card provider, which doesn't support it.";
      if (!settings.tapToPayEnabled) return "Tap to pay is switched off.";
      return "Card payments aren't running yet — they use the platform's Stripe gateway — so tap to pay can't run.";
  }
}

/**
 * Connecting a company's OWN GoCardless account (the bank rail).
 *
 * Two models now stand side by side (Fredy's partner direction,
 * Dec 9, 2026, superseding the token-only rationale recorded here
 * before):
 *
 * 1. The PARTNER model (primary): the platform is a registered
 *    GoCardless partner (app "Roofer Masters CRM"). A company
 *    connects by authorising the partner app on GoCardless's own
 *    connect site — no sales call, no token handling by the owner.
 *    The OAuth exchange returns a permanent access token for the
 *    company's organisation, stored in the same credential store
 *    the token model uses (provider 'gocardless', kind
 *    'access_token'), so the rail's availability rules are
 *    unchanged: they key off the token's existence either way. The
 *    partner flow itself — authorise URL, state machine, API
 *    client — lives in src/lib/payments/gocardless.ts and
 *    gocardless.server.ts; the connected-account record lives in
 *    crm_company_gocardless_accounts (migration 0122).
 *
 * 2. The TOKEN model (fallback, unchanged): GoCardless's
 *    own-account model — the company gets its own GoCardless
 *    account (for US businesses that currently happens through
 *    GoCardless's sales team, NOT the self-serve sign-up page:
 *    that page dead-ends for US businesses, verified in a live
 *    browser check, Dec 8, 2026), creates an ACCESS TOKEN inside
 *    it — dashboard → Developers → API settings → Create → Access
 *    token, read-write scope — and pastes it here. Tokens are
 *    per-environment (a live token starts `live_`, a sandbox token
 *    `sandbox_`) and are shown exactly once.
 */
export const GOCARDLESS_CONNECT = {
  /**
   * Where a company starts getting its GoCardless account.
   * Deliberately the Contact Sales page, not the self-serve
   * sign-up page: the sign-up page dead-ends for US businesses
   * (see above), and Contact Sales is the working door — the
   * sales team opens US accounts with the business.
   */
  signUpUrl: "https://gocardless.com/en-us/contact-sales",
  /** Where a company that already has one signs in. */
  dashboardUrl: "https://manage.gocardless.com",
  /** The sandbox (test) dashboard, for test tokens. */
  sandboxDashboardUrl: "https://manage-sandbox.gocardless.com",
  /**
   * The partner OAuth endpoints (spec §2.3). The authorise URL is
   * built per environment by buildGoCardlessAuthoriseUrl in
   * gocardless.ts; the token endpoint is called server-side only.
   * Redirect URIs registered on the partner app must match the
   * return route EXACTLY, query string included.
   */
  connect: {
    sandbox: {
      authoriseUrl: "https://connect-sandbox.gocardless.com/oauth/authorize",
      tokenUrl: "https://connect-sandbox.gocardless.com/oauth/access_token",
    },
    live: {
      authoriseUrl: "https://connect.gocardless.com/oauth/authorize",
      tokenUrl: "https://connect.gocardless.com/oauth/access_token",
    },
  },
} as const;

export type GoCardlessTokenParse = { ok: true; token: string } | { ok: false; error: string };

/**
 * Validate a pasted GoCardless access token before it is stored.
 * The checks are the ones that catch real paste failures: empty,
 * stray whitespace from a sloppy copy, and — the classic — a token
 * from the wrong environment (GoCardless prefixes make that
 * detectable: `live_` vs `sandbox_`). The token itself is a secret:
 * callers must never log it or send it back to a browser.
 */
export function parseGoCardlessAccessToken(
  raw: string,
  environment: PaymentEnvironment,
): GoCardlessTokenParse {
  const token = raw.trim();
  if (!token) return { ok: false, error: "Paste your GoCardless access token first." };
  if (/\s/.test(token))
    return {
      ok: false,
      error:
        "That doesn't look like a single token — it contains spaces. Copy the whole token from GoCardless and paste it again.",
    };
  if (token.length > 4096)
    return { ok: false, error: "That is far longer than a GoCardless access token." };
  const prefix = environment === "live" ? "live_" : "sandbox_";
  const otherPrefix = environment === "live" ? "sandbox_" : "live_";
  if (token.startsWith(otherPrefix))
    return {
      ok: false,
      error:
        environment === "live"
          ? "That's a sandbox (test) token — it starts with 'sandbox_'. For real payments, create the token in your live GoCardless account; live tokens start with 'live_'."
          : "That's a live token — it starts with 'live_'. For testing, create the token in your sandbox GoCardless account; sandbox tokens start with 'sandbox_'.",
    };
  if (!token.startsWith(prefix))
    return {
      ok: false,
      error: `A ${environment} GoCardless access token starts with '${prefix}'. Check you copied the access token itself (in GoCardless: Developers → API settings → Create → Access token).`,
    };
  return { ok: true, token };
}

/**
 * Stripe Connect — per-company Stripe accounts (Fredy's direction,
 * Dec 7, 2026: roofers connect THEIR Stripe accounts through the
 * CRM, the way other platforms' clients do, with the platform
 * taking an application fee). Settled choices (Fredy delegated,
 * same day): Stripe carries onboarding, identity verification,
 * compliance and payouts, the fastest path for a roofer to get
 * connected. Onboarding is Stripe-hosted via Account Links
 * (return/refresh routes under /stripe-connect); status is kept
 * current by `account.updated` events on the Connect webhook
 * endpoint and by an on-demand refresh in settings. Records live in
 * crm_company_stripe_accounts (migration 0113).
 *
 * Accounts v2 (Dec 8, 2026): Stripe retired v1 account creation for
 * this platform's risk model — creating with the legacy `type`
 * field is rejected when Stripe (not the platform) collects losses.
 * New accounts are created through the Accounts v2 API
 * (POST /v2/core/accounts) with the merchant configuration,
 * dashboard "full" (v2 reserves the Express dashboard for accounts
 * whose platform collects fees and losses — the opposite of the
 * platform's elections), and responsibilities fees_collector and
 * losses_collector both "stripe", matching the elections above.
 * accountType records which API created the account ("v2" for every
 * account created since; "express" only for legacy rows). v2
 * accounts keep sending v1 snapshot events, so the Connect
 * webhook's account.updated sync works for both shapes.
 *
 * Charge model — DIRECT charges (decided Dec 8, 2026, when Fredy
 * confirmed the platform's elections in the Stripe dashboard:
 * sellers collect payments directly, Stripe is responsible for
 * losses, Stripe collects processing fees from sellers). An invoice
 * checkout for a connected company is created ON the company's own
 * account (the Checkout Session is created with the Stripe-Account
 * header) with `application_fee_amount` as the platform's cut: the
 * company is the merchant of record, the money settles straight to
 * its account, its own Stripe fees come out of its own charges, and
 * payment events fire on the connected account — they arrive at the
 * Connect webhook endpoint, which records them through the same
 * settlement paths the platform webhook uses. The build originally
 * shipped DESTINATION charges (platform charge +
 * `payment_intent_data.transfer_data.destination`); the switch to
 * direct charges reconciles the code to the platform's recorded
 * elections. Payments taken before the switch keep their shape —
 * refunds still detect a legacy destination charge and reverse its
 * transfer.
 *
 * The platform fee is platform-level configuration in basis points
 * (default 0 — Fredy sets his rate when he activates Connect; the
 * mechanism ships ready and a rate change needs no code change).
 * Until the platform's own Stripe account has Connect activated by
 * Fredy in the Stripe dashboard, the server cannot complete an
 * onboarding link — the UI states say exactly that instead of
 * pretending ("platform_gateway" below covers both "gateway keys
 * missing" and "Connect not yet activated": the connect actions
 * surface Stripe's own error if the platform isn't ready).
 */
export const STRIPE_CONNECT_STATES = [
  "platform_gateway",
  "not_connected",
  "onboarding",
  "pending_verification",
  "connected",
  "restricted",
] as const;
export type StripeConnectState = (typeof STRIPE_CONNECT_STATES)[number];

/** One company's connected-account record for one environment. */
export interface StripeConnectRecord {
  stripeAccountId: string;
  /** Which Stripe API created the account: Accounts v2, or the
   * legacy v1 Express flow (pre-Dec 8, 2026 rows only). */
  accountType: "express" | "v2";
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  /** Stripe requirement keys still outstanding (requirements.currently_due). */
  requirementsDue: string[];
  /** Stripe's requirements.disabled_reason, when the account is disabled. */
  disabledReason: string | null;
}

/**
 * The state machine the settings page renders. Pure: derived from
 * the stored record plus whether the platform gateway for the
 * environment is configured at all. A company only ever reaches
 * "connected" when Stripe itself reports charges_enabled — the CRM
 * never promotes a state on its own.
 */
export function deriveStripeConnectState(
  record: StripeConnectRecord | null,
  platformConfigured: boolean,
): StripeConnectState {
  if (!platformConfigured) return "platform_gateway";
  if (!record) return "not_connected";
  if (record.chargesEnabled) return "connected";
  if (!record.detailsSubmitted) return "onboarding";
  if (record.disabledReason || record.requirementsDue.length > 0) return "restricted";
  return "pending_verification";
}

/**
 * Whether a value is safe to hand the browser as a Stripe-hosted
 * redirect target: a non-empty absolute https URL. The Connect flow
 * learned this the hard way (Dec 8, 2026): a minted link whose URL
 * was missing or malformed would have been assigned straight to
 * window.location, stranding the owner on a blank page with no
 * error and no way back. Every surface that receives a Stripe link
 * — the settings section, the refresh route, and the server
 * function that mints it — checks the URL with this guard first
 * and surfaces a real error instead of navigating nowhere.
 */
export function isStripeRedirectUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.trim() === "") return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** The hosts Stripe itself serves Connect flows from. */
const STRIPE_HOSTED_HOSTS: ReadonlySet<string> = new Set([
  "connect.stripe.com",
  "dashboard.stripe.com",
]);

/**
 * Whether a value is a URL on Stripe's own hosts — the stricter
 * guard for any link the CRM hands the owner to open elsewhere.
 * An onboarding Account Link is Stripe-hosted by definition
 * (connect.stripe.com/setup/…): it carries its own authorization,
 * needs no CRM session, and works pasted into any browser. A link
 * on any other host — the CRM's own domain, the connector
 * gateway's, a lookalike — is never shown to the owner as "your
 * Stripe link": on the CRM's domain it would demand a CRM sign-in
 * the owner may not have in that browser (Fredy, Dec 8, 2026:
 * copied the link into Safari and met the CRM login instead of
 * Stripe). Hostname comparison is exact, so subdomains and
 * userinfo tricks ("connect.stripe.com@evil.example") fail.
 */
export function isStripeHostedUrl(url: unknown): url is string {
  if (!isStripeRedirectUrl(url)) return false;
  try {
    return STRIPE_HOSTED_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The host of a URL, for error messages that must be diagnosable
 * without ever printing the link itself (an Account Link's path
 * carries a single-use token). Null when the value isn't a URL.
 */
export function urlHost(url: unknown): string | null {
  if (typeof url !== "string" || url.trim() === "") return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/**
 * The application fee for one charge, in cents: the platform fee
 * (basis points of the charge amount), floored, never negative and
 * never more than the charge itself. Invalid rates (NaN, negative,
 * over 100%) read as 0 — no fee — rather than breaking a payment.
 */
export function applicationFeeCents(amountCents: number, feeBps: number): number {
  if (!Number.isFinite(feeBps) || feeBps <= 0 || feeBps > 10_000) return 0;
  if (!Number.isFinite(amountCents) || amountCents <= 0) return 0;
  return Math.min(amountCents, Math.floor((amountCents * feeBps) / 10_000));
}

/** "150" bps -> "1.5%"; "100" -> "1%"; "25" -> "0.25%". */
export function formatFeePercent(feeBps: number): string {
  const percent = feeBps / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2).replace(/0$/, "")}%`;
}

/**
 * The direct-charge parameters for an invoice checkout, or null
 * when the charge stays a plain platform-gateway charge (no
 * record, or the connected account can't take charges yet — a
 * company mid-onboarding keeps today's platform behavior exactly).
 * A zero platform fee omits application_fee_amount entirely rather
 * than sending 0. The adapter creates the Checkout Session with
 * this account as the Stripe-Account header, so the charge lives
 * on the company's account from the start — there is no transfer.
 */
export function directChargeParams(
  record: StripeConnectRecord | null,
  amountCents: number,
  feeBps: number,
): { stripeAccountId: string; applicationFeeAmount?: number } | null {
  if (!record || !record.chargesEnabled) return null;
  const fee = applicationFeeCents(amountCents, feeBps);
  return {
    stripeAccountId: record.stripeAccountId,
    ...(fee > 0 ? { applicationFeeAmount: fee } : {}),
  };
}

const STRIPE_REQUIREMENT_LABELS: Record<string, string> = {
  external_account: "A bank account or debit card for payouts",
  "individual.first_name": "Your legal first name",
  "individual.last_name": "Your legal last name",
  "individual.dob.day": "Your date of birth",
  "individual.dob.month": "Your date of birth",
  "individual.dob.year": "Your date of birth",
  "individual.ssn_last_4": "The last 4 digits of your Social Security number",
  "individual.id_number": "Your Social Security number",
  "individual.phone": "Your phone number",
  "individual.email": "Your email address",
  "individual.verification.document": "A photo of your government ID",
  "individual.verification.additional_document": "Another identity document",
  "business_profile.url": "Your business website",
  "business_profile.mcc": "Your business category",
  "business_profile.product_description": "A short description of what your business does",
  "business_profile.support_phone": "A support phone number",
  "company.name": "Your legal business name",
  "company.tax_id": "Your business tax ID (EIN)",
  "company.phone": "Your business phone number",
  "company.verification.document": "A business document (for example, your EIN letter)",
  "company.owners_provided": "The list of business owners",
  "company.executives_provided": "The list of business executives",
  "company.representative": "A representative for the business",
  "tos_acceptance.date": "Accepting Stripe's terms of service",
  "tos_acceptance.ip": "Accepting Stripe's terms of service",
  "settings.payouts.schedule.interval": "A payout schedule",
};

export const STRIPE_REQUIREMENT_FALLBACK_LABEL =
  "Something else on Stripe's list — the setup page shows exactly what";

/**
 * Plain-language label for one Stripe requirement key, for the
 * settings page's "what Stripe still needs" list. Address fields
 * collapse to one line per side (home vs business); unknown keys
 * get the honest fallback instead of a raw field name.
 */
export function stripeRequirementLabel(requirement: string): string {
  const exact = STRIPE_REQUIREMENT_LABELS[requirement];
  if (exact) return exact;
  if (requirement.startsWith("individual.address")) return "Your home address";
  if (requirement.startsWith("company.address")) return "Your business address";
  if (requirement.startsWith("individual.verification")) return "Identity verification";
  if (requirement.startsWith("company.verification")) return "Business verification documents";
  if (requirement.startsWith("person_")) return "Information about a business owner";
  if (requirement.startsWith("capabilities.")) return "A capability Stripe needs to switch on";
  return STRIPE_REQUIREMENT_FALLBACK_LABEL;
}

/** De-duplicated plain-language labels for a requirements list. */
export function stripeRequirementLabels(requirements: string[]): string[] {
  return [...new Set(requirements.map(stripeRequirementLabel))];
}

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
      return settings.cardEnabled
        ? "Card payments aren't connected yet."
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
      return "Card payments aren't connected yet, so tap to pay can't run.";
  }
}

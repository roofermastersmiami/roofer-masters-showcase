import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The direct-charge switch at checkout creation: a company with a
 * charges-enabled connected account gets its Checkout Session
 * created ON that account (Stripe-Account header), with the
 * platform fee as application_fee_amount and the product carried
 * inline (a connected account has no platform product to point
 * at); everyone else keeps the platform-gateway session exactly as
 * before. No transfer_data anywhere — a direct charge has no
 * transfer.
 */

const COMPANY = "11111111-1111-4111-8111-111111111111";
const INVOICE = "44444444-4444-4444-8444-444444444444";
const CHECKOUT = "55555555-5555-4555-8555-555555555555";

const createCalls: { params: unknown; options: unknown }[] = [];
const priceListCalls: unknown[] = [];
const state = vi.hoisted(() => ({
  connectRecord: null as null | {
    stripeAccountId: string;
    accountType: "express";
    chargesEnabled: boolean;
    payoutsEnabled: boolean;
    detailsSubmitted: boolean;
    requirementsDue: string[];
    disabledReason: string | null;
  },
  feeBps: 0,
}));

vi.mock("@/lib/payments/provider.server", () => ({
  loadStripeConnectRecord: async () => state.connectRecord,
  platformFeeBps: () => state.feeBps,
}));

vi.mock("@/lib/stripe.server", () => ({
  createStripeClient: () => ({
    prices: {
      list: async (params: unknown) => {
        priceListCalls.push(params);
        return { data: [{ id: "price_1", product: "prod_platform" }] };
      },
    },
    checkout: {
      sessions: {
        create: async (params: unknown, options: unknown) => {
          createCalls.push({ params, options });
          return { id: "cs_new", client_secret: "cs_new_secret" };
        },
        retrieve: async (id: string) => ({ id, status: "expired", payment_status: "unpaid" }),
        expire: async (id: string) => ({ id }),
      },
    },
  }),
  getStripeErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Stripe error",
}));

class FakeQuery {
  private mode: "select" | "update" = "select";
  select(): this {
    return this;
  }
  eq(): this {
    return this;
  }
  gt(): this {
    return this;
  }
  update(): this {
    this.mode = "update";
    return this;
  }
  async maybeSingle() {
    if (this.mode === "update") return { data: { id: CHECKOUT }, error: null };
    return { data: null, error: null };
  }
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "crm_companies") {
        // The white-label charge description names the invoice's own
        // company, read tolerantly by loadCompanyIdentity.
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { name: "Roofer Masters" }, error: null }),
            }),
          }),
        };
      }
      if (table === "crm_invoices") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                gt: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: INVOICE,
                      number: 7,
                      title: "Metal re-roof",
                      environment: "sandbox",
                      company_id: COMPANY,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      return new FakeQuery();
    },
    rpc: async (name: string) =>
      name === "reserve_invoice_checkout"
        ? { data: { id: CHECKOUT, amount: 100_000 }, error: null }
        : { data: null, error: null },
  },
}));

const record = (overrides: Partial<NonNullable<typeof state.connectRecord>> = {}) => ({
  stripeAccountId: "acct_connected_123",
  accountType: "express" as const,
  chargesEnabled: true,
  payoutsEnabled: true,
  detailsSubmitted: true,
  requirementsDue: [],
  disabledReason: null,
  ...overrides,
});

async function createCheckout() {
  const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
  return stripeInvoicePaymentProvider.createInvoiceCheckout({
    token: "66666666-6666-4666-8666-666666666666",
    kind: "deposit",
    environment: "sandbox",
    origin: "https://crm.example.test",
  });
}

describe("Stripe provider checkout creation (direct charges)", () => {
  beforeEach(() => {
    createCalls.length = 0;
    priceListCalls.length = 0;
    state.connectRecord = null;
    state.feeBps = 0;
  });

  it("creates the session ON the connected account with the fee and no transfer", async () => {
    state.connectRecord = record();
    state.feeBps = 250;
    const result = await createCheckout();
    expect(result).toEqual({ clientSecret: "cs_new_secret" });
    expect(createCalls).toHaveLength(1);
    const { params, options } = createCalls[0] as {
      params: {
        payment_intent_data: Record<string, unknown>;
        metadata: Record<string, unknown>;
        line_items: { price_data: Record<string, unknown> }[];
      };
      options: Record<string, unknown>;
    };
    expect(options).toEqual({
      idempotencyKey: `invoice-checkout-${CHECKOUT}`,
      stripeAccount: "acct_connected_123",
    });
    expect(params.payment_intent_data).toEqual({
      description: "Roofer Masters invoice RM-7 — Metal re-roof",
      application_fee_amount: 2_500,
      metadata: { invoiceId: INVOICE, checkoutId: CHECKOUT, environment: "sandbox" },
    });
    expect(params.payment_intent_data).not.toHaveProperty("transfer_data");
    // The connected account has no platform product: the product
    // rides inline, and the platform price lookup never happens.
    expect(params.line_items[0]?.price_data).toMatchObject({
      currency: "usd",
      unit_amount: 100_000,
      product_data: { name: "Invoice payment" },
    });
    expect(priceListCalls).toHaveLength(0);
    expect(params.metadata).toEqual({
      invoiceId: INVOICE,
      checkoutId: CHECKOUT,
      environment: "sandbox",
      stripeConnectAccount: "acct_connected_123",
    });
  });

  it("omits the fee entirely when the platform rate is zero", async () => {
    state.connectRecord = record();
    state.feeBps = 0;
    const result = await createCheckout();
    expect(result).toEqual({ clientSecret: "cs_new_secret" });
    const { params, options } = createCalls[0] as {
      params: { payment_intent_data: Record<string, unknown> };
      options: Record<string, unknown>;
    };
    expect(options).toMatchObject({ stripeAccount: "acct_connected_123" });
    expect(params.payment_intent_data).not.toHaveProperty("application_fee_amount");
    expect(params.payment_intent_data).not.toHaveProperty("transfer_data");
  });

  it("keeps the platform-gateway session for a company with no connected account", async () => {
    const result = await createCheckout();
    expect(result).toEqual({ clientSecret: "cs_new_secret" });
    expect(priceListCalls).toHaveLength(1);
    const { params, options } = createCalls[0] as {
      params: {
        payment_intent_data: Record<string, unknown>;
        metadata: Record<string, unknown>;
        line_items: { price_data: Record<string, unknown> }[];
      };
      options: Record<string, unknown>;
    };
    expect(options).toEqual({ idempotencyKey: `invoice-checkout-${CHECKOUT}` });
    expect(params.line_items[0]?.price_data).toMatchObject({
      currency: "usd",
      unit_amount: 100_000,
      product: "prod_platform",
    });
    expect(params.payment_intent_data).toEqual({
      description: "Roofer Masters invoice RM-7 — Metal re-roof",
      metadata: { invoiceId: INVOICE, checkoutId: CHECKOUT, environment: "sandbox" },
    });
    expect(params.metadata).not.toHaveProperty("stripeConnectAccount");
  });

  it("keeps the platform session while the connected account cannot take charges yet", async () => {
    state.connectRecord = record({ chargesEnabled: false });
    const result = await createCheckout();
    expect(result).toEqual({ clientSecret: "cs_new_secret" });
    const { options } = createCalls[0] as { options: Record<string, unknown> };
    expect(options).toEqual({ idempotencyKey: `invoice-checkout-${CHECKOUT}` });
    expect(priceListCalls).toHaveLength(1);
  });
});

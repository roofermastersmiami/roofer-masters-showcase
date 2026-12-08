import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Payment-event recording for CONNECTED accounts (the Connect
 * webhook's half of the direct-charge switch). The pins:
 *   - a succeeded checkout PaymentIntent settles its invoice
 *     through the checkout session the intent's metadata names,
 *     read back on the connected account;
 *   - a succeeded tap-to-pay intent allocates through the terminal
 *     RPC, exactly like a platform-account tap;
 *   - a FAILED intent records nothing — a declined attempt inside
 *     an open session is not an outcome;
 *   - session reconciliation resolves the connected account from
 *     the checkout row's company when the caller didn't supply it;
 *   - a session that ended closes only its pending checkout row.
 */

const COMPANY = "11111111-1111-4111-8111-111111111111";
const INVOICE = "44444444-4444-4444-8444-444444444444";
const CHECKOUT = "55555555-5555-4555-8555-555555555555";
const ACCOUNT = "acct_connected_123";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  checkouts: [] as Row[],
  rpcCalls: [] as { name: string; params: Row }[],
  sessionRetrieveCalls: [] as { id: string; options: unknown }[],
  connectAccountId: null as string | null,
}));

vi.mock("@/lib/payments/provider.server", () => ({
  loadStripeConnectRecord: async () =>
    db.connectAccountId
      ? {
          stripeAccountId: db.connectAccountId,
          accountType: "express",
          chargesEnabled: true,
          payoutsEnabled: true,
          detailsSubmitted: true,
          requirementsDue: [],
          disabledReason: null,
        }
      : null,
}));

vi.mock("@/lib/stripe.server", () => ({
  createStripeClient: () => ({
    checkout: {
      sessions: {
        retrieve: async (id: string, _params: unknown, options?: unknown) => {
          db.sessionRetrieveCalls.push({ id, options });
          return {
            id,
            payment_status: "paid",
            mode: "payment",
            currency: "usd",
            amount_total: 100_000,
            metadata: { environment: "sandbox", invoiceId: INVOICE, checkoutId: CHECKOUT },
          };
        },
      },
    },
  }),
  getStripeErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Stripe error",
}));

class FakeQuery {
  private filters: [string, unknown][] = [];
  private patch: Row | null = null;
  select(): this {
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push([col, val]);
    return this;
  }
  update(patch: Row): this {
    this.patch = patch;
    return this;
  }
  private matching(): Row[] {
    return db.checkouts.filter((row) => this.filters.every(([col, val]) => row[col] === val));
  }
  async maybeSingle() {
    const [row] = this.matching();
    if (this.patch && row) Object.assign(row, this.patch);
    return { data: row ?? null, error: null };
  }
  then(resolve: (value: { data: null; error: null }) => void) {
    if (this.patch) for (const row of this.matching()) Object.assign(row, this.patch);
    resolve({ data: null, error: null });
  }
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => new FakeQuery(),
    rpc: async (name: string, params: Row) => {
      db.rpcCalls.push({ name, params });
      return { data: true, error: null };
    },
  },
}));

function seedCheckout(overrides: Row = {}) {
  db.checkouts.push({
    id: CHECKOUT,
    invoice_id: INVOICE,
    company_id: COMPANY,
    session_id: "cs_test_123",
    environment: "sandbox",
    status: "pending",
    ...overrides,
  });
}

const checkoutIntent = (status: string) => ({
  id: "pi_test_123",
  status,
  amount_received: status === "succeeded" ? 100_000 : 0,
  currency: "usd",
  metadata: { invoiceId: INVOICE, checkoutId: CHECKOUT, environment: "sandbox" },
});

describe("Connect payment-event recording", () => {
  beforeEach(() => {
    db.checkouts.length = 0;
    db.rpcCalls.length = 0;
    db.sessionRetrieveCalls.length = 0;
    db.connectAccountId = null;
  });

  it("settles an invoice from a succeeded checkout intent on the connected account", async () => {
    seedCheckout();
    const { reconcileConnectedPaymentIntent } = await import("@/lib/invoice-payments.server");
    const recorded = await reconcileConnectedPaymentIntent(
      checkoutIntent("succeeded"),
      "sandbox",
      ACCOUNT,
    );
    expect(recorded).toBe(true);
    expect(db.sessionRetrieveCalls).toEqual([
      { id: "cs_test_123", options: { stripeAccount: ACCOUNT } },
    ]);
    expect(db.rpcCalls).toEqual([
      {
        name: "settle_invoice_checkout",
        params: {
          p_session_id: "cs_test_123",
          p_environment: "sandbox",
          p_amount_cents: 100_000,
        },
      },
    ]);
  });

  it("allocates a succeeded tap-to-pay intent on the connected account", async () => {
    const { reconcileConnectedPaymentIntent } = await import("@/lib/invoice-payments.server");
    const recorded = await reconcileConnectedPaymentIntent(
      {
        id: "pi_tap_1",
        status: "succeeded",
        amount_received: 450_00,
        currency: "usd",
        metadata: { source: "tap_to_pay", invoiceId: INVOICE, environment: "sandbox" },
      },
      "sandbox",
      ACCOUNT,
    );
    expect(recorded).toBe(true);
    expect(db.rpcCalls).toEqual([
      {
        name: "record_terminal_payment",
        params: {
          p_invoice_id: INVOICE,
          p_payment_intent_id: "pi_tap_1",
          p_amount_cents: 450_00,
          p_environment: "sandbox",
        },
      },
    ]);
  });

  it("records nothing for a failed intent — a declined attempt is not an outcome", async () => {
    seedCheckout();
    const { reconcileConnectedPaymentIntent } = await import("@/lib/invoice-payments.server");
    const recorded = await reconcileConnectedPaymentIntent(
      checkoutIntent("requires_payment_method"),
      "sandbox",
      ACCOUNT,
    );
    expect(recorded).toBe(false);
    expect(db.rpcCalls).toEqual([]);
    expect(db.sessionRetrieveCalls).toEqual([]);
    expect(db.checkouts[0]?.["status"]).toBe("pending");
  });

  it("ignores intents without CRM metadata and cross-environment intents", async () => {
    seedCheckout();
    const { reconcileConnectedPaymentIntent } = await import("@/lib/invoice-payments.server");
    await expect(
      reconcileConnectedPaymentIntent(
        { id: "pi_x", status: "succeeded", amount_received: 100, currency: "usd", metadata: {} },
        "sandbox",
        ACCOUNT,
      ),
    ).resolves.toBe(false);
    await expect(
      reconcileConnectedPaymentIntent(
        {
          ...checkoutIntent("succeeded"),
          metadata: { invoiceId: INVOICE, checkoutId: CHECKOUT, environment: "live" },
        },
        "sandbox",
        ACCOUNT,
      ),
    ).resolves.toBe(false);
    expect(db.rpcCalls).toEqual([]);
  });

  it("resolves the connected account from the checkout's company when none is supplied", async () => {
    seedCheckout();
    db.connectAccountId = ACCOUNT;
    const { reconcileInvoiceSession } = await import("@/lib/invoice-payments.server");
    await expect(reconcileInvoiceSession("cs_test_123", "sandbox")).resolves.toBe(true);
    expect(db.sessionRetrieveCalls).toEqual([
      { id: "cs_test_123", options: { stripeAccount: ACCOUNT } },
    ]);
    expect(db.rpcCalls.map((call) => call.name)).toEqual(["settle_invoice_checkout"]);
  });

  it("closes only the pending checkout row when a session ends", async () => {
    seedCheckout();
    const { markInvoiceCheckoutEnded } = await import("@/lib/invoice-payments.server");
    await expect(markInvoiceCheckoutEnded("cs_test_123", "sandbox", "expired")).resolves.toBe(true);
    expect(db.checkouts[0]?.["status"]).toBe("expired");
    // A second delivery finds no pending row and changes nothing.
    await expect(markInvoiceCheckoutEnded("cs_test_123", "sandbox", "failed")).resolves.toBe(false);
    expect(db.checkouts[0]?.["status"]).toBe("expired");
  });
});

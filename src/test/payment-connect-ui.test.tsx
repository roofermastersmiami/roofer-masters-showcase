import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentSettings } from "@/components/dashboard/PaymentSettings";
import {
  defaultCompanyPaymentSettings,
  type CompanyPaymentSettings,
} from "@/lib/payments/provider";

/** The settings view shape getMyPaymentSettings returns. */
interface PaymentSettingsViewShape {
  settings: CompanyPaymentSettings;
  achConnectedSandbox: boolean;
  achConnectedLive: boolean;
  cardConnectedSandbox: boolean;
  cardConnectedLive: boolean;
  gocardless: GoCardlessConnectViewShape;
}

/** The connect status view shape getMyGoCardlessConnectStatus returns. */
interface GoCardlessEnvViewShape {
  platformConfigured: boolean;
  record: Record<string, unknown> | null;
  connectMethod: string | null;
  state: string;
}
interface GoCardlessConnectViewShape {
  sandbox: GoCardlessEnvViewShape;
  live: GoCardlessEnvViewShape;
}

function makeGcView(
  overrides: Partial<GoCardlessConnectViewShape> = {},
): GoCardlessConnectViewShape {
  return {
    sandbox: {
      platformConfigured: true,
      record: null,
      connectMethod: null,
      state: "not_connected",
    },
    live: { platformConfigured: true, record: null, connectMethod: null, state: "not_connected" },
    ...overrides,
  };
}

// The "Getting paid" surface (Billing → PaymentSettings): Fredy's
// Dec 7, 2026 report was that the rails were listed with no way to
// connect any of them. These tests pin the fixed surface: the
// GoCardless partner (OAuth) connect as the bank rail's front door
// (server-minted authorise link, shown copy-first; GoCardless's
// own verification states) with the original access-token paste
// kept as a collapsed Advanced fallback, a truthfully labeled platform-gateway card rail,
// the full Stripe Connect flow (Express onboarding states rendered
// from Stripe's own status report, with real server-minted links),
// and tap-to-pay copy that separates what works today (recording)
// from what waits on the companion app (the tap).

const COMPANY = "11111111-1111-4111-8111-111111111111";

const fns = vi.hoisted(() => ({
  getMyPaymentSettings: vi.fn(),
  updateMyPaymentSettings: vi.fn(),
  connectMyGoCardless: vi.fn(),
  disconnectMyGoCardless: vi.fn(),
  getMyGoCardlessConnectStatus: vi.fn(),
  createMyGoCardlessConnectLink: vi.fn(),
  refreshMyGoCardlessConnectStatus: vi.fn(),
  disconnectMyGoCardlessOAuth: vi.fn(),
  getMyStripeConnectStatus: vi.fn(),
  createMyStripeConnectLink: vi.fn(),
  refreshMyStripeConnectStatus: vi.fn(),
}));

vi.mock("@/lib/payments/payment-settings.functions", () => fns);
vi.mock("@/lib/payments/stripe-connect.functions", () => fns);
vi.mock("@/lib/payments/gocardless-connect.functions", () => fns);

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function makeView(overrides: Partial<PaymentSettingsViewShape> = {}): PaymentSettingsViewShape {
  return {
    settings: defaultCompanyPaymentSettings(COMPANY),
    achConnectedSandbox: false,
    achConnectedLive: false,
    cardConnectedSandbox: true,
    cardConnectedLive: true,
    gocardless: makeGcView(),
    ...overrides,
  };
}

/** The connect status view shape getMyStripeConnectStatus returns. */
interface StripeConnectViewShape {
  feeBps: number;
  sandbox: {
    platformConfigured: boolean;
    record: Record<string, unknown> | null;
    state: string;
  };
  live: {
    platformConfigured: boolean;
    record: Record<string, unknown> | null;
    state: string;
  };
}

function makeConnectView(overrides: Partial<StripeConnectViewShape> = {}): StripeConnectViewShape {
  return {
    feeBps: 0,
    sandbox: { platformConfigured: true, record: null, state: "not_connected" },
    live: { platformConfigured: true, record: null, state: "not_connected" },
    ...overrides,
  };
}

function renderSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PaymentSettings />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fns.getMyPaymentSettings.mockResolvedValue(makeView());
  fns.updateMyPaymentSettings.mockResolvedValue({ ok: true });
  fns.connectMyGoCardless.mockResolvedValue({ ok: true });
  fns.disconnectMyGoCardless.mockResolvedValue({ ok: true });
  fns.getMyGoCardlessConnectStatus.mockResolvedValue(makeGcView());
  fns.createMyGoCardlessConnectLink.mockResolvedValue({
    url: "https://connect-sandbox.gocardless.com/oauth/authorize?client_id=test",
  });
  fns.refreshMyGoCardlessConnectStatus.mockResolvedValue(makeGcView());
  fns.disconnectMyGoCardlessOAuth.mockResolvedValue(makeGcView());
  fns.getMyStripeConnectStatus.mockResolvedValue(makeConnectView());
  fns.createMyStripeConnectLink.mockResolvedValue({
    url: "https://connect.stripe.com/setup/test-link",
  });
  fns.refreshMyStripeConnectStatus.mockResolvedValue(makeConnectView());
});

afterEach(() => {
  cleanup();
});

describe("payment settings connect surface", () => {
  // The first render in this file pays the cold transform cost for
  // the whole settings tree; under a loaded machine that alone can
  // exceed the default 5s test budget, so it carries an explicit
  // timeout. The assertions are unchanged.
  it("gives the bank rail a real connect path when nothing is connected", async () => {
    renderSettings();
    expect(await screen.findByText(/Bank payments \(ACH\)/)).toBeTruthy();
    // The front door is the partner (OAuth) connect: one button for
    // a new GoCardless account, one for an existing one.
    expect(await screen.findByRole("button", { name: "Connect with GoCardless" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "I already have a GoCardless account" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/Not connected/).length).toBeGreaterThan(0);
    // The token paste survives as the collapsed Advanced fallback.
    fireEvent.click(
      screen.getByRole("button", { name: /Advanced — connect with an access token/ }),
    );
    const signUp = screen.getByRole("link", { name: /Contact GoCardless sales/ });
    expect(signUp.getAttribute("href")).toBe("https://gocardless.com/en-us/contact-sales");
    expect(screen.getByText(/opens US accounts through its sales team/)).toBeTruthy();
    const signIn = screen.getByRole("link", { name: /Already have one\? Sign in/ });
    expect(signIn.getAttribute("href")).toBe("https://manage.gocardless.com");
    expect(screen.getByText(/Developers → API settings → Create → Access token/)).toBeTruthy();
    expect(screen.getByLabelText(/GoCardless access token/)).toBeTruthy();
    const connectButton = screen.getByRole("button", { name: "Connect GoCardless" });
    expect((connectButton as HTMLButtonElement).disabled).toBe(true);
  }, 20_000);

  it("mints the GoCardless authorise link and shows it copy-first, never navigating away", async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect with GoCardless" }));
    await waitFor(() =>
      expect(fns.createMyGoCardlessConnectLink).toHaveBeenCalledWith({
        data: { environment: "live", initialView: "signup", origin: window.location.origin },
      }),
    );
    expect(await screen.findByText(/Your GoCardless link is ready/)).toBeTruthy();
    expect(
      screen.getByText("https://connect-sandbox.gocardless.com/oauth/authorize?client_id=test"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    const open = screen.getByRole("link", { name: "Open GoCardless" });
    expect(open.getAttribute("target")).toBe("_blank");
  }, 20_000);

  it("refuses to present a minted GoCardless link that is not on GoCardless's own address", async () => {
    fns.createMyGoCardlessConnectLink.mockResolvedValue({
      url: "https://roofer-masters-crm.lovable.app/gocardless-connect/return?env=live",
    });
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect with GoCardless" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("didn't return a usable link");
    expect(screen.queryByText(/Your GoCardless link is ready/)).toBeNull();
  }, 20_000);

  it("shows GoCardless's own verification-pending state for an OAuth connection", async () => {
    fns.getMyGoCardlessConnectStatus.mockResolvedValue(
      makeGcView({
        live: {
          platformConfigured: true,
          record: {
            organisationId: "OR123",
            connectMethod: "oauth",
            verificationStatus: "in_review",
            disconnectedAt: null,
          },
          connectMethod: "oauth",
          state: "verification_pending",
        },
      }),
    );
    renderSettings();
    expect(await screen.findByText(/GoCardless is reviewing your account/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check status" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(fns.disconnectMyGoCardlessOAuth).toHaveBeenCalledWith({
        data: { environment: "live" },
      }),
    );
  }, 20_000);

  it("labels the card rail as the platform gateway", async () => {
    renderSettings();
    expect(
      (await screen.findAllByText(/run through the platform's Stripe gateway/)).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText(/no Stripe account for you to sign up for or connect for this rail/),
    ).toBeTruthy();
  });

  it("offers the real Stripe Connect onboarding when nothing is connected", async () => {
    renderSettings();
    expect(await screen.findByText(/Your own Stripe account — Stripe Connect/)).toBeTruthy();
    expect(
      await screen.findByText(/No platform application fee is being taken right now/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect your Stripe account" }));
    await waitFor(() =>
      expect(fns.createMyStripeConnectLink).toHaveBeenCalledWith({
        data: { environment: "live", mode: "onboarding", origin: window.location.origin },
      }),
    );
  });

  // The Dec 8, 2026 white screen: a minted link was assigned
  // straight to window.location, so a bad hand-off (or a Stripe
  // page that opens blank inside an app's built-in browser) left
  // the owner on an empty page with no error and no way back. The
  // link is now shown in the page, with its URL visible, and a
  // failed mint stays in the page as a real error.
  it("shows the minted Stripe link in the page instead of navigating away", async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect your Stripe account" }));
    expect(await screen.findByText(/Your Stripe link is ready/)).toBeTruthy();
    expect(screen.getByText("https://connect.stripe.com/setup/test-link")).toBeTruthy();
    const open = screen.getByRole("link", { name: "Open Stripe setup" });
    expect(open.getAttribute("href")).toBe("https://connect.stripe.com/setup/test-link");
    // The Open hand-off leaves the CRM page (and this panel) in
    // place: a new tab, never a same-frame navigation away.
    expect(open.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  }, 20_000);

  // Round 8 (Dec 8, 2026): the panel's first wording told the
  // owner to open the link and copy it into Safari if it came up
  // blank — but an Account Link is single-use, so opening it spent
  // it, and the pasted copy bounced off Stripe to the CRM's own
  // refresh page and its sign-in. The panel now says copy FIRST
  // and finish in the other browser, and spells out the recovery
  // (a fresh link is one more tap of the setup button).
  it("warns that the setup link works only once and to copy it before opening", async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect your Stripe account" }));
    expect(await screen.findByText(/Your Stripe link is ready/)).toBeTruthy();
    expect(screen.getByText(/This setup link works/)).toBeTruthy();
    expect(screen.getByText("only once")).toBeTruthy();
    expect(screen.getByText(/paste it into Safari or\s+Chrome/)).toBeTruthy();
    expect(screen.getByText(/needs no CRM sign-in/)).toBeTruthy();
    expect(screen.getByText(/get a fresh link/)).toBeTruthy();
  }, 20_000);

  // The handed-out link must be Stripe's own address: a URL on the
  // CRM's own domain would demand a CRM sign-in in any other
  // browser (the round-8 Safari login wall), so the panel refuses
  // it in the page instead of presenting it as a Stripe link.
  it("refuses to present a minted link that is not on Stripe's own address", async () => {
    fns.createMyStripeConnectLink.mockResolvedValue({
      url: "https://roofer-masters-crm.lovable.app/stripe-connect/refresh?env=live",
    });
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect your Stripe account" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("didn't return a usable link");
    expect(screen.queryByText(/Your Stripe link is ready/)).toBeNull();
  }, 20_000);

  it("keeps a failed Stripe mint in the page as a visible error, ready to retry", async () => {
    fns.createMyStripeConnectLink.mockRejectedValue(new Error("Stripe is unavailable (api_error)"));
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect your Stripe account" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Stripe is unavailable (api_error)");
    expect(alert.textContent).toContain("try again");
    const button = screen.getByRole("button", { name: "Connect your Stripe account" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/Your Stripe link is ready/)).toBeNull();
  }, 20_000);

  it("refuses to present a minted link that has no usable URL", async () => {
    fns.createMyStripeConnectLink.mockResolvedValue({ url: "" });
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Connect your Stripe account" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("didn't return a usable link");
    expect(screen.queryByText(/Your Stripe link is ready/)).toBeNull();
  }, 20_000);

  it("shows a connected company's status with a dashboard action", async () => {
    fns.getMyStripeConnectStatus.mockResolvedValue(
      makeConnectView({
        feeBps: 150,
        live: {
          platformConfigured: true,
          record: {
            stripeAccountId: "acct_123",
            accountType: "express",
            chargesEnabled: true,
            payoutsEnabled: true,
            detailsSubmitted: true,
            requirementsDue: [],
            disabledReason: null,
          },
          state: "connected",
        },
      }),
    );
    renderSettings();
    expect(await screen.findByText(/settle into your Stripe account/)).toBeTruthy();
    expect(screen.getByText(/Payouts to your bank are on/)).toBeTruthy();
    expect(screen.getByText(/Platform application fee: 1\.5%/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Stripe dashboard" }));
    await waitFor(() =>
      expect(fns.createMyStripeConnectLink).toHaveBeenCalledWith({
        data: { environment: "live", mode: "login", origin: window.location.origin },
      }),
    );
  });

  it("tells a restricted company exactly what Stripe still needs, in plain language", async () => {
    fns.getMyStripeConnectStatus.mockResolvedValue(
      makeConnectView({
        live: {
          platformConfigured: true,
          record: {
            stripeAccountId: "acct_123",
            accountType: "express",
            chargesEnabled: false,
            payoutsEnabled: false,
            detailsSubmitted: true,
            requirementsDue: ["company.tax_id", "individual.dob.day"],
            disabledReason: null,
          },
          state: "restricted",
        },
      }),
    );
    renderSettings();
    expect(await screen.findByText(/Stripe still needs a few things/)).toBeTruthy();
    expect(screen.getByText("Your business tax ID (EIN)")).toBeTruthy();
    expect(screen.getByText("Your date of birth")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue Stripe setup" })).toBeTruthy();
  });

  it("states tap to pay's real split: recording today, the tap with the phone app", async () => {
    renderSettings();
    expect(await screen.findByText(/What works today is the recording half/)).toBeTruthy();
    expect(screen.getByText(/that app isn't out yet/)).toBeTruthy();
  });

  it("rejects a sandbox token in the live form before anything reaches the server", async () => {
    renderSettings();
    fireEvent.click(
      await screen.findByRole("button", { name: /Advanced — connect with an access token/ }),
    );
    const input = await screen.findByLabelText(/GoCardless access token/);
    fireEvent.change(input, { target: { value: "sandbox_abc123" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect GoCardless" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("sandbox (test) token"),
    );
    expect(fns.connectMyGoCardless).not.toHaveBeenCalled();
  });

  it("connects with a live token through the server function and clears the field", async () => {
    renderSettings();
    fireEvent.click(
      await screen.findByRole("button", { name: /Advanced — connect with an access token/ }),
    );
    const input = (await screen.findByLabelText(/GoCardless access token/)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: " live_token123 " } });
    fireEvent.click(screen.getByRole("button", { name: "Connect GoCardless" }));
    await waitFor(() =>
      expect(fns.connectMyGoCardless).toHaveBeenCalledWith({
        data: { environment: "live", access_token: "live_token123" },
      }),
    );
    // The form remounts after the settings refetch (the component's
    // draft reset collapses Advanced again), so re-open it and
    // re-query the field before checking it cleared.
    fireEvent.click(
      await screen.findByRole("button", { name: /Advanced — connect with an access token/ }),
    );
    await waitFor(() =>
      expect((screen.getByLabelText(/GoCardless access token/) as HTMLInputElement).value).toBe(""),
    );
  });

  it("shows the connected state with a working disconnect for a connected company", async () => {
    fns.getMyPaymentSettings.mockResolvedValue(
      makeView({
        settings: {
          ...defaultCompanyPaymentSettings(COMPANY),
          achProvider: "gocardless",
          achEnabled: true,
        },
        achConnectedLive: true,
      }),
    );
    fns.getMyGoCardlessConnectStatus.mockResolvedValue(
      makeGcView({
        live: {
          platformConfigured: true,
          record: null,
          connectMethod: "token",
          state: "connected",
        },
      }),
    );
    renderSettings();
    expect(await screen.findByText(/Connected: your GoCardless account is linked/)).toBeTruthy();
    expect(await screen.findByText(/Connected with an access token/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(fns.disconnectMyGoCardless).toHaveBeenCalledWith({
        data: { environment: "live" },
      }),
    );
  });
});

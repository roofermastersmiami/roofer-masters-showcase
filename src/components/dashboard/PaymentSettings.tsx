import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  connectMyGoCardless,
  disconnectMyGoCardless,
  getMyPaymentSettings,
  updateMyPaymentSettings,
} from "@/lib/payments/payment-settings.functions";
import {
  createMyStripeConnectLink,
  getMyStripeConnectStatus,
  refreshMyStripeConnectStatus,
  type StripeConnectStatusView,
} from "@/lib/payments/stripe-connect.functions";
import {
  availableRails,
  formatFeePercent,
  GOCARDLESS_CONNECT,
  isStripeHostedUrl,
  parseGoCardlessAccessToken,
  railBlocker,
  stripeRequirementLabels,
  type CompanyPaymentSettings,
  type PaymentEnvironment,
} from "@/lib/payments/provider";

/**
 * "Getting paid" — the company's own payment providers (payment
 * layer, migration 0102). This is money the company COLLECTS from
 * its customers, kept strictly separate from the plan above (money
 * the company pays for the CRM — which isn't live and charges
 * nothing).
 *
 * Honesty rules, enforced by the payment layer itself rather than
 * this page: a rail is offered to customers only when it is switched
 * on here AND the provider behind it is actually connected. The
 * toggles record the company's choices; the status line under each
 * rail says plainly whether it is live for customers and, when it
 * isn't, why not.
 *
 * Connecting, per rail, as of Dec 7, 2026:
 * - Bank (ACH): the company's OWN GoCardless account, connected
 *   right here — create the account at GoCardless, create an access
 *   token in it (Developers → API settings), paste the token into
 *   the form below. The token is stored server-side only and is
 *   never shown again; the page can only ever say whether one
 *   exists. That connect step is real and complete in this page.
 * - Card: runs on the PLATFORM's Stripe gateway today — there is
 *   no per-company Stripe sign-up behind this rail, and the copy
 *   says so instead of pointing owners at a connection that doesn't
 *   exist.
 * - Stripe Connect (the section inside the card card): the
 *   company's OWN Stripe account, connected through Stripe-hosted
 *   onboarding (Accounts v2). Card payments for a connected company run
 *   as direct charges on its account — the company is the merchant
 *   of record and the money settles straight to it (platform
 *   application fee configured platform-side, default 0). Every state the
 *   account can be in — not connected, mid-setup, verifying,
 *   connected, Stripe needs more — renders with its real next
 *   step; the buttons mint real Stripe links server-side or they
 *   don't appear. If the platform hasn't activated Connect yet,
 *   Stripe's own rejection is what the owner sees.
 * - Tap to pay: the recording half works today (a tap payment that
 *   lands in Stripe is matched to its invoice from the invoice
 *   screen); the tap itself waits on the companion phone app, and
 *   the card says that too.
 */
export function PaymentSettings() {
  const qc = useQueryClient();
  const load = useServerFn(getMyPaymentSettings);
  const save = useServerFn(updateMyPaymentSettings);
  const connect = useServerFn(connectMyGoCardless);
  const disconnect = useServerFn(disconnectMyGoCardless);
  const query = useQuery({
    queryKey: ["my-payment-settings"],
    queryFn: () => load(),
  });
  const [draft, setDraft] = useState<CompanyPaymentSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [tokenEnvironment, setTokenEnvironment] = useState<PaymentEnvironment>("live");
  const [tokenDraft, setTokenDraft] = useState("");
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState<PaymentEnvironment | null>(null);

  useEffect(() => {
    if (query.data && draft === null) setDraft(query.data.settings);
  }, [query.data, draft]);

  if (query.isPending) return <p className="mt-10">Loading payment settings…</p>;
  if (query.error || !query.data || !draft)
    return (
      <p role="alert" className="mt-10 text-destructive">
        Payment settings could not be loaded. Reload to try again.
      </p>
    );

  const view = query.data;
  const liveConnections = {
    cardConnected: view.cardConnectedLive,
    achConnected: view.achConnectedLive,
  };
  const rails = availableRails(draft, liveConnections);
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.settings);

  async function onSave() {
    if (!draft) return;
    setSaving(true);
    try {
      await save({
        data: {
          card_enabled: draft.cardEnabled,
          ach_provider: draft.achProvider,
          ach_enabled: draft.achEnabled,
          tap_to_pay_enabled: draft.tapToPayEnabled,
        },
      });
      await qc.invalidateQueries({ queryKey: ["my-payment-settings"] });
      setDraft(null);
      toast.success("Payment settings saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save payment settings");
    } finally {
      setSaving(false);
    }
  }

  async function onConnect() {
    const parsed = parseGoCardlessAccessToken(tokenDraft, tokenEnvironment);
    if (!parsed.ok) {
      setTokenError(parsed.error);
      return;
    }
    setTokenError(null);
    setConnecting(true);
    try {
      await connect({ data: { environment: tokenEnvironment, access_token: parsed.token } });
      await qc.invalidateQueries({ queryKey: ["my-payment-settings"] });
      setDraft(null);
      setTokenDraft("");
      toast.success(
        tokenEnvironment === "live"
          ? "GoCardless connected — your live account is linked"
          : "GoCardless test (sandbox) account connected",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not connect GoCardless");
    } finally {
      setConnecting(false);
    }
  }

  async function onDisconnect(environment: PaymentEnvironment) {
    setDisconnecting(environment);
    try {
      await disconnect({ data: { environment } });
      await qc.invalidateQueries({ queryKey: ["my-payment-settings"] });
      setDraft(null);
      toast.success(
        environment === "live" ? "GoCardless live account disconnected" : "Sandbox disconnected",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not disconnect GoCardless");
    } finally {
      setDisconnecting(null);
    }
  }

  const connectedForForm =
    tokenEnvironment === "live" ? view.achConnectedLive : view.achConnectedSandbox;

  return (
    <section className="mt-12">
      <h3 className="text-lg font-semibold">Getting paid — your payment methods</h3>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        These are the ways YOUR customers pay YOU. Bank payments settle to your own bank through
        your own GoCardless account; card payments currently run through the platform's Stripe
        gateway — the CRM never holds your money or sees a card or bank number.
      </p>

      <div className="mt-5 grid max-w-4xl gap-3">
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Card payments — Stripe</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {railBlocker("card", draft, liveConnections) ??
                  "Live: customers can pay invoices by card. Cards run through the platform's Stripe gateway — there is no Stripe account for you to sign up for or connect for this rail."}
              </p>
            </div>
            <Switch
              aria-label="Card payments"
              checked={draft.cardEnabled}
              onCheckedChange={(checked) => setDraft({ ...draft, cardEnabled: checked })}
            />
          </div>
          <StripeConnectSection />
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Bank payments (ACH) — GoCardless</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {railBlocker("ach", draft, liveConnections) ??
                  "Connected: your GoCardless account is linked and bank payments are switched on for your invoices."}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                A bank payment costs about $5 flat on a roof-sized invoice, versus a percentage on
                cards. Customers approve it on GoCardless's secure page.
              </p>
            </div>
            <Switch
              aria-label="Bank payments"
              checked={draft.achEnabled && draft.achProvider !== null}
              onCheckedChange={(checked) =>
                setDraft({
                  ...draft,
                  achProvider: checked ? "gocardless" : draft.achProvider,
                  achEnabled: checked,
                })
              }
            />
          </div>

          <div className="mt-4 border-t border-border pt-3">
            <p className="text-sm">
              <span className="font-medium">Live account:</span>{" "}
              {view.achConnectedLive ? "Connected" : "Not connected"}
              {"  ·  "}
              <span className="font-medium">Test (sandbox) account:</span>{" "}
              {view.achConnectedSandbox ? "Connected" : "Not connected"}
            </p>

            <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
              <li>
                Get your GoCardless account — it's your own account, and payments settle to your own
                bank. GoCardless currently opens US accounts through its sales team rather than an
                instant online sign-up: contact them, and they'll set the account up with you. Once
                your account is open, come back here for step 2.{" "}
                <a
                  className="font-medium text-primary underline"
                  href={GOCARDLESS_CONNECT.signUpUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Contact GoCardless sales
                </a>{" "}
                ·{" "}
                <a
                  className="font-medium text-primary underline"
                  href={GOCARDLESS_CONNECT.dashboardUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Already have one? Sign in
                </a>
              </li>
              <li>
                In GoCardless, go to{" "}
                <strong>Developers → API settings → Create → Access token</strong>. Choose
                read-write access, name it (for example “Roofer Masters CRM”), and copy the token —
                GoCardless shows it only once.
              </li>
              <li>
                Paste the token below. It is stored on the server only: it is never shown again here
                and never reaches a customer's browser. Pasting a new token replaces the old one.
              </li>
            </ol>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="flex overflow-hidden rounded-lg border border-border">
                {(["live", "sandbox"] as const).map((environment) => (
                  <button
                    key={environment}
                    type="button"
                    aria-pressed={tokenEnvironment === environment}
                    className={`px-3 py-2 text-sm font-medium ${
                      tokenEnvironment === environment
                        ? "bg-primary text-primary-foreground"
                        : "bg-card text-muted-foreground"
                    }`}
                    onClick={() => {
                      setTokenEnvironment(environment);
                      setTokenError(null);
                    }}
                  >
                    {environment === "live" ? "Live" : "Test (sandbox)"}
                  </button>
                ))}
              </div>
              {(
                [
                  ["live", view.achConnectedLive],
                  ["sandbox", view.achConnectedSandbox],
                ] as const
              )
                .filter(([, connected]) => connected)
                .map(([environment]) => (
                  <Button
                    key={environment}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disconnecting !== null}
                    onClick={() => void onDisconnect(environment)}
                  >
                    {disconnecting === environment
                      ? "Disconnecting…"
                      : environment === "live"
                        ? "Disconnect live account"
                        : "Disconnect sandbox"}
                  </Button>
                ))}
            </div>

            <div className="mt-3 grid gap-2">
              <Label htmlFor="gocardless-access-token">
                GoCardless access token ({tokenEnvironment === "live" ? "live" : "sandbox"})
              </Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="gocardless-access-token"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-64 flex-1"
                  placeholder={tokenEnvironment === "live" ? "live_…" : "sandbox_…"}
                  value={tokenDraft}
                  onChange={(event) => {
                    setTokenDraft(event.target.value);
                    setTokenError(null);
                  }}
                />
                <Button
                  type="button"
                  disabled={connecting || tokenDraft.trim() === ""}
                  onClick={() => void onConnect()}
                >
                  {connecting
                    ? "Connecting…"
                    : connectedForForm
                      ? "Replace token"
                      : "Connect GoCardless"}
                </Button>
              </div>
              {tokenError && (
                <p role="alert" className="text-sm text-destructive">
                  {tokenError}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Connecting also records GoCardless as your bank-payment provider. The switch above
                still decides whether bank payments are offered on your invoices.
              </p>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Tap to pay on phones</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {railBlocker("tap_to_pay", draft, liveConnections) ??
                  "On: a tap payment that lands in Stripe can be matched to its invoice from the invoice screen (Collect in person)."}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                What works today is the recording half: a completed tap payment is verified with
                Stripe and applied to the invoice balance. The tap itself — holding the customer's
                card or phone against yours — runs in the Roofer Masters phone app (iPhone and
                Android) through Stripe Terminal, and that app isn't out yet. This switch turns the
                recording side on now and records that your company will take tap payments.
              </p>
            </div>
            <Switch
              aria-label="Tap to pay"
              checked={draft.tapToPayEnabled}
              onCheckedChange={(checked) => setDraft({ ...draft, tapToPayEnabled: checked })}
            />
          </div>
        </div>
      </div>

      <p className="mt-4 max-w-2xl text-sm text-muted-foreground">
        Live for your customers right now:{" "}
        {rails.length
          ? rails
              .map((rail) => (rail === "ach" ? "bank (ACH)" : rail.replaceAll("_", " ")))
              .join(", ")
          : "none"}
        .
      </p>
      <Button className="mt-4" disabled={!dirty || saving} onClick={() => void onSave()}>
        {saving ? "Saving…" : "Save payment settings"}
      </Button>
    </section>
  );
}

/**
 * Stripe Connect — the company's own Stripe account. Renders the
 * full state machine from src/lib/payments/provider.ts
 * (deriveStripeConnectState) for the selected environment: every
 * state shows its real next step, and every button mints a real
 * Stripe-hosted link through the server function (onboarding
 * Account Link, or the account's own Stripe dashboard). The minted
 * link is shown in the page — never an automatic redirect — with
 * its URL visible and copyable, and a failed mint shows Stripe's
 * own error in the page: an owner must never be left on a blank
 * screen wondering what happened (Dec 8, 2026). Status is
 * Stripe's own report — synced by the Connect webhook and by the
 * Check status button — never the CRM's guess.
 *
 * An onboarding Account Link is SINGLE-USE: visiting it spends it,
 * and Stripe then bounces any later visit to the link's refresh
 * URL — the CRM's own /stripe-connect/refresh page, which can only
 * mint a replacement for a signed-in owner. So the panel's advice
 * is copy FIRST, open in a real browser, and the Open button hands
 * off in a new tab instead of navigating this page away: the
 * earlier wording ("open it, and if it's blank copy it into
 * Safari") walked the owner into the spent-link bounce and a CRM
 * login wall in the other browser (Fredy, Dec 8, 2026, round 8).
 */
function StripeConnectSection() {
  const qc = useQueryClient();
  const loadStatus = useServerFn(getMyStripeConnectStatus);
  const createLink = useServerFn(createMyStripeConnectLink);
  const refreshStatus = useServerFn(refreshMyStripeConnectStatus);
  const query = useQuery({
    queryKey: ["my-stripe-connect-status"],
    queryFn: () => loadStatus(),
  });
  const [environment, setEnvironment] = useState<PaymentEnvironment>("live");
  const [busy, setBusy] = useState<string | null>(null);
  // A failed Stripe action says so HERE, in the page, with Stripe's
  // own words — a toast alone is gone in seconds and left an owner
  // staring at a screen with no way to know what happened (Fredy's
  // Dec 8, 2026 white-screen report).
  const [linkError, setLinkError] = useState<string | null>(null);
  // A minted Stripe link is SHOWN, not auto-opened: the owner taps
  // it when ready, can copy it, and — if Stripe's page opens blank
  // inside an app's built-in browser — can paste it into a real
  // browser instead. The browser is never handed a navigation the
  // page hasn't validated and explained first. The link shown is
  // asserted Stripe-hosted (the server asserts it too): it is
  // Stripe's own connect.stripe.com address, carries its own
  // authorization, and needs no CRM session in the browser that
  // opens it. Because an onboarding link is single-use, the panel
  // tells the owner to copy it BEFORE opening it anywhere.
  const [readyLink, setReadyLink] = useState<{
    url: string;
    mode: "onboarding" | "login";
  } | null>(null);

  async function goToStripe(mode: "onboarding" | "login") {
    setBusy(mode);
    setLinkError(null);
    setReadyLink(null);
    try {
      const { url } = await createLink({
        data: { environment, mode, origin: window.location.origin },
      });
      if (!isStripeHostedUrl(url))
        throw new Error(
          "Stripe didn't return a usable link. Try again — if it keeps happening, note the time and contact support.",
        );
      setReadyLink({ url, mode });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not reach Stripe";
      setLinkError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  async function copyReadyLink() {
    if (!readyLink) return;
    try {
      await navigator.clipboard.writeText(readyLink.url);
      toast.success("Stripe link copied");
    } catch {
      toast.error("Copy didn't work here — long-press the link text to copy it");
    }
  }

  async function onCheckStatus() {
    setBusy("refresh");
    setLinkError(null);
    try {
      const view = await refreshStatus({ data: { environment } });
      qc.setQueryData<StripeConnectStatusView>(["my-stripe-connect-status"], view);
      toast.success("Stripe status updated");
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not refresh Stripe status";
      setLinkError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  const statusButtons = (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy !== null}
        onClick={() => void onCheckStatus()}
      >
        {busy === "refresh" ? "Checking…" : "Check status"}
      </Button>
    </>
  );

  return (
    <div className="mt-4 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Your own Stripe account — Stripe Connect</p>
        <div className="flex overflow-hidden rounded-lg border border-border">
          {(["live", "sandbox"] as const).map((envOption) => (
            <button
              key={envOption}
              type="button"
              aria-pressed={environment === envOption}
              className={`px-3 py-1.5 text-sm font-medium ${
                environment === envOption
                  ? "bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground"
              }`}
              onClick={() => {
                setEnvironment(envOption);
                setLinkError(null);
                setReadyLink(null);
              }}
            >
              {envOption === "live" ? "Live" : "Test (sandbox)"}
            </button>
          ))}
        </div>
      </div>

      {linkError && (
        <p role="alert" className="mt-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {linkError} Nothing was changed — you can try again right here.
        </p>
      )}

      {readyLink && (
        <div className="mt-3 rounded-xl border border-border bg-background p-3">
          <p className="text-sm font-medium">Your Stripe link is ready</p>
          {readyLink.mode === "login" ? (
            <p className="mt-1 text-sm text-muted-foreground">
              Open your Stripe dashboard with the button below — it opens on Stripe&rsquo;s own
              site, in a new tab.
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              This setup link works <strong>only once</strong> — opening it anywhere uses it up. The
              reliable way: tap <strong>Copy link</strong> first, paste it into Safari or Chrome,
              and finish your Stripe setup there. The link is Stripe&rsquo;s own address and needs
              no CRM sign-in. If you open it here first, Stripe&rsquo;s page can come up blank
              inside an app&rsquo;s built-in browser — and the link is then already used, so pasting
              it elsewhere just lands back here. If that happens, tap Dismiss and then the setup
              button again: you&rsquo;ll get a fresh link.
            </p>
          )}
          <p className="mt-2 break-all rounded bg-muted px-2 py-1 text-xs">{readyLink.url}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {readyLink.mode === "onboarding" && (
              <Button type="button" size="sm" onClick={() => void copyReadyLink()}>
                Copy link
              </Button>
            )}
            <Button asChild variant={readyLink.mode === "onboarding" ? "outline" : "default"}>
              <a href={readyLink.url} target="_blank" rel="noreferrer">
                {readyLink.mode === "login" ? "Open Stripe dashboard" : "Open Stripe setup"}
              </a>
            </Button>
            {readyLink.mode === "login" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyReadyLink()}
              >
                Copy link
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => setReadyLink(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}

      {query.isPending ? (
        <p className="mt-1 text-sm text-muted-foreground">Loading Stripe connection…</p>
      ) : query.error || !query.data ? (
        <p role="alert" className="mt-1 text-sm text-destructive">
          Stripe connection status could not be loaded. Reload to try again.
        </p>
      ) : (
        (() => {
          const envView = query.data[environment];
          const feeBps = query.data.feeBps;
          switch (envView.state) {
            case "platform_gateway":
              return (
                <p className="mt-1 text-sm text-muted-foreground">
                  Card payments run through the platform's Stripe gateway, which isn't switched on
                  {environment === "live" ? " yet" : " for test mode"} — connecting your own account
                  opens as soon as it is.
                </p>
              );
            case "not_connected":
              return (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Connect your own Stripe account and card payments settle into your account and
                    out to your bank, instead of the platform's. Stripe walks you through its
                    sign-up — business details, ID check and where to send payouts — and handles the
                    verification itself.
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {feeBps > 0
                      ? `The platform keeps ${formatFeePercent(feeBps)} of each card payment as an application fee; the rest is yours.`
                      : "No platform application fee is being taken right now."}
                  </p>
                  <Button
                    type="button"
                    className="mt-3"
                    disabled={busy !== null}
                    onClick={() => void goToStripe("onboarding")}
                  >
                    {busy === "onboarding" ? "Opening Stripe…" : "Connect your Stripe account"}
                  </Button>
                </>
              );
            case "onboarding":
              return (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">
                    You started setting up your Stripe account but didn't finish. Stripe saved what
                    you entered — pick up right where you left off.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void goToStripe("onboarding")}
                    >
                      {busy === "onboarding" ? "Opening Stripe…" : "Continue Stripe setup"}
                    </Button>
                    {statusButtons}
                  </div>
                </>
              );
            case "pending_verification":
              return (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Stripe has everything you sent and is verifying it. This usually clears on its
                    own — this page updates as soon as Stripe reports back.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void goToStripe("login")}
                    >
                      {busy === "login" ? "Opening…" : "Open Stripe dashboard"}
                    </Button>
                    {statusButtons}
                  </div>
                </>
              );
            case "connected":
              return (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Connected: card payments on your invoices settle into your Stripe account.
                    {envView.record?.payoutsEnabled
                      ? " Payouts to your bank are on."
                      : " Payouts aren't on yet — Stripe may still be verifying your bank details."}
                  </p>
                  {feeBps > 0 && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      Platform application fee: {formatFeePercent(feeBps)} of each card payment.
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void goToStripe("login")}
                    >
                      {busy === "login" ? "Opening…" : "Open Stripe dashboard"}
                    </Button>
                    {statusButtons}
                  </div>
                </>
              );
            case "restricted":
              return (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Stripe still needs a few things before card payments can run on your account:
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                    {stripeRequirementLabels(envView.record?.requirementsDue ?? []).map((label) => (
                      <li key={label}>{label}</li>
                    ))}
                    {envView.record?.disabledReason && (
                      <li>Stripe has paused this account — the setup page shows the reason.</li>
                    )}
                  </ul>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void goToStripe("onboarding")}
                    >
                      {busy === "onboarding" ? "Opening Stripe…" : "Continue Stripe setup"}
                    </Button>
                    {statusButtons}
                  </div>
                </>
              );
          }
        })()
      )}
    </div>
  );
}

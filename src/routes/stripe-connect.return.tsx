import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { CrmLogo } from "@/components/site/CrmLogo";
import { Button } from "@/components/ui/button";
import {
  stripeRequirementLabels,
  type PaymentEnvironment,
  type StripeConnectState,
} from "@/lib/payments/provider";
import {
  refreshMyStripeConnectStatus,
  type StripeConnectStatusView,
} from "@/lib/payments/stripe-connect.functions";

/**
 * Where Stripe sends the owner back after hosted Express
 * onboarding (the account link's return_url). The page re-reads
 * the account from Stripe through the role-checked server function
 * — the company is re-derived from the signed-in caller, never
 * from the URL — and reports the state Stripe actually put the
 * account in, then points back to Plan & billing.
 */
export const Route = createFileRoute("/stripe-connect/return")({
  validateSearch: z.object({
    env: z.enum(["sandbox", "live"]).optional().catch("live"),
  }),
  head: () => ({
    meta: [{ title: "Stripe Setup | Roofer Masters" }, { name: "robots", content: "noindex" }],
  }),
  component: StripeConnectReturn,
});

const STATE_MESSAGES: Record<StripeConnectState, string> = {
  platform_gateway:
    "Card payments aren't switched on for the platform yet, so there's nothing to finish here.",
  not_connected: "No Stripe account is connected yet. You can start the setup in Plan & billing.",
  onboarding:
    "Your Stripe setup isn't finished yet. You can pick up right where you left off in Plan & billing.",
  pending_verification:
    "Stripe has everything you sent and is verifying it. This usually clears on its own — your status in Plan & billing updates as soon as Stripe reports back.",
  connected:
    "You're connected. Card payments on your invoices now settle into your own Stripe account.",
  restricted: "Stripe still needs a few things before card payments can run on your account.",
};

function StripeConnectReturn() {
  const { env } = Route.useSearch();
  const environment: PaymentEnvironment = env ?? "live";
  const refresh = useServerFn(refreshMyStripeConnectStatus);
  const [view, setView] = useState<StripeConnectStatusView | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    refresh({ data: { environment } })
      .then((result) => {
        if (!cancelled) setView(result);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh, environment]);

  const envView = view?.[environment];
  const missing =
    envView?.state === "restricted"
      ? stripeRequirementLabels(envView.record?.requirementsDue ?? [])
      : [];

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-6 px-6 py-16">
      <CrmLogo className="h-16 w-auto" />
      <div className="w-full rounded-lg border p-6 text-center">
        <h1 className="text-lg font-semibold">Stripe setup</h1>
        {failed ? (
          <p className="mt-3 text-sm text-muted-foreground">
            We couldn't check your Stripe status just now. Head back to Plan &amp; billing — your
            status there is always current.
          </p>
        ) : !envView ? (
          <p className="mt-3 text-sm text-muted-foreground">Checking your Stripe status…</p>
        ) : (
          <>
            <p className="mt-3 text-sm text-muted-foreground">{STATE_MESSAGES[envView.state]}</p>
            {missing.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 pl-5 text-left text-sm text-muted-foreground">
                {missing.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
            )}
          </>
        )}
        <Button asChild className="mt-6">
          <Link to="/dashboard/billing">Back to Plan &amp; billing</Link>
        </Button>
      </div>
    </main>
  );
}

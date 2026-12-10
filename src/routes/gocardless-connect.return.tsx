import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { CrmLogo } from "@/components/site/CrmLogo";
import { Button } from "@/components/ui/button";
import type { PaymentEnvironment } from "@/lib/payments/provider";
import {
  goCardlessVerificationLabel,
  type GoCardlessConnectState,
} from "@/lib/payments/gocardless";
import {
  completeMyGoCardlessConnect,
  refreshMyGoCardlessConnectStatus,
  type GoCardlessConnectStatusView,
} from "@/lib/payments/gocardless-connect.functions";

/**
 * Where GoCardless sends the owner back after the partner OAuth
 * flow (the redirect_uri registered verbatim on the partner app,
 * and also the app's post_onboarding_url / payment_setup_url).
 * With a `code` + `state`, the page completes the exchange through
 * the role-checked server function — the company is re-derived
 * from the signed-in caller and must match the signed state; the
 * client secret and the exchanged token never touch this page.
 * Without a code (a post-onboarding landing), it simply re-reads
 * the status. Either way it reports the state GoCardless actually
 * put the account in, then points back to Plan & billing.
 */
export const Route = createFileRoute("/gocardless-connect/return")({
  validateSearch: z.object({
    env: z.enum(["sandbox", "live"]).optional().catch("live"),
    code: z.string().optional().catch(undefined),
    state: z.string().optional().catch(undefined),
    error: z.string().optional().catch(undefined),
    error_description: z.string().optional().catch(undefined),
  }),
  head: () => ({
    meta: [{ title: "GoCardless Setup | Roofer Masters" }, { name: "robots", content: "noindex" }],
  }),
  component: GoCardlessConnectReturn,
});

const STATE_MESSAGES: Record<GoCardlessConnectState, string> = {
  platform_not_configured:
    "Connecting with GoCardless isn't switched on for the platform yet, so there's nothing to finish here.",
  not_connected:
    "No GoCardless account is connected yet. You can start the connection in Plan & billing.",
  verification_pending:
    "You're connected to GoCardless. GoCardless is still verifying your account — bank payments switch on as soon as it reports your account verified.",
  connected:
    "You're connected. Bank payments on your invoices now settle into your own bank account through your GoCardless account.",
  disconnected:
    "This GoCardless connection was disconnected. You can connect again in Plan & billing.",
};

function GoCardlessConnectReturn() {
  const { env, code, state, error, error_description } = Route.useSearch();
  const environment: PaymentEnvironment = env ?? "live";
  const complete = useServerFn(completeMyGoCardlessConnect);
  const refresh = useServerFn(refreshMyGoCardlessConnectStatus);
  const [view, setView] = useState<GoCardlessConnectStatusView | null>(null);
  const [failure, setFailure] = useState<string | null>(
    error ? (error_description ?? "GoCardless didn't complete the connection.") : null,
  );

  useEffect(() => {
    if (error) return;
    let cancelled = false;
    const run =
      code && state
        ? complete({
            data: { environment, code, state, origin: window.location.origin },
          })
        : refresh({ data: { environment } });
    run
      .then((result) => {
        if (!cancelled) setView(result);
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setFailure(
            e instanceof Error
              ? e.message
              : "We couldn't finish the GoCardless connection just now.",
          );
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [environment, code, state, error]);

  const envView = view?.[environment];

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-6 px-6 py-16">
      <CrmLogo className="h-16 w-auto" />
      <div className="w-full rounded-lg border p-6 text-center">
        <h1 className="text-lg font-semibold">GoCardless setup</h1>
        {failure ? (
          <>
            <p className="mt-3 text-sm text-muted-foreground">{failure}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              Nothing was connected — you can start again from Plan &amp; billing.
            </p>
          </>
        ) : !envView ? (
          <p className="mt-3 text-sm text-muted-foreground">Checking your GoCardless status…</p>
        ) : (
          <>
            <p className="mt-3 text-sm text-muted-foreground">{STATE_MESSAGES[envView.state]}</p>
            {envView.state === "verification_pending" && envView.record && (
              <p className="mt-2 text-sm text-muted-foreground">
                {goCardlessVerificationLabel(envView.record.verificationStatus)}
              </p>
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

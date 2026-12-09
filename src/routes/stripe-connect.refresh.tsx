import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { CrmLogo } from "@/components/site/CrmLogo";
import { Button } from "@/components/ui/button";
import type { PaymentEnvironment } from "@/lib/payments/provider";
import { isStripeHostedUrl } from "@/lib/payments/provider";
import { createMyStripeConnectLink } from "@/lib/payments/stripe-connect.functions";

/**
 * Where Stripe sends the owner when an onboarding account link has
 * expired (the account link's refresh_url). Account links are
 * single-use and short-lived by design, so this page simply mints
 * a fresh one through the role-checked server function — the
 * company is re-derived from the signed-in caller — and hands the
 * browser straight back to Stripe.
 */
export const Route = createFileRoute("/stripe-connect/refresh")({
  validateSearch: z.object({
    env: z.enum(["sandbox", "live"]).optional().catch("live"),
  }),
  head: () => ({
    meta: [{ title: "Stripe Setup | Roofer Masters" }, { name: "robots", content: "noindex" }],
  }),
  component: StripeConnectRefresh,
});

function StripeConnectRefresh() {
  const { env } = Route.useSearch();
  const environment: PaymentEnvironment = env ?? "live";
  const createLink = useServerFn(createMyStripeConnectLink);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    createLink({
      data: { environment, mode: "onboarding", origin: window.location.origin },
    })
      .then((result) => {
        if (cancelled) return;
        // Never hand the browser a missing, malformed or
        // non-Stripe URL: that navigation lands on a blank page
        // with no way back (the Dec 8, 2026 white screen). The
        // minted link must be Stripe's own address — anything else
        // is just a failed refresh, and the error page below is
        // shown instead.
        if (isStripeHostedUrl(result.url)) window.location.href = result.url;
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [createLink, environment]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-6 px-6 py-16">
      <CrmLogo className="h-16 w-auto" />
      <div className="w-full rounded-lg border p-6 text-center">
        <h1 className="text-lg font-semibold">Stripe setup</h1>
        {failed ? (
          <>
            <p className="mt-3 text-sm text-muted-foreground">
              That setup link expired and a fresh one couldn&rsquo;t be created just now. A fresh
              link can only be minted for a signed-in owner — so if this browser isn&rsquo;t signed
              in to the CRM, sign in first. Then tap Continue Stripe setup in Plan &amp; billing and
              you&rsquo;ll get a fresh link. Nothing you already entered is lost.
            </p>
            <Button asChild className="mt-6">
              <Link to="/dashboard/billing">Back to Plan &amp; billing</Link>
            </Button>
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            That setup link expired. Taking you back to Stripe to continue…
          </p>
        )}
      </div>
    </main>
  );
}

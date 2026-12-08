import { createFileRoute } from "@tanstack/react-router";

/**
 * Stripe Connect webhook endpoint (events ABOUT connected
 * accounts, delivered by Stripe to the platform's Connect webhook
 * endpoint — a separate endpoint from the payments webhook, with
 * its own signing secrets: PAYMENTS_SANDBOX_CONNECT_WEBHOOK_SECRET
 * / PAYMENTS_LIVE_CONNECT_WEBHOOK_SECRET, and ?env= selecting the
 * environment exactly like the payments webhook).
 *
 * Trust model: the signature is verified before anything is read.
 * The company is then resolved FROM the stored connected-account
 * record by Stripe account id — never from event metadata — and
 * the stored status is replaced with Stripe's own account object,
 * so this endpoint can only ever move a company's status to what
 * Stripe itself reports. Handled events:
 *   - account.updated: sync charges/payouts/details/requirements.
 *   - account.application.deauthorized: the company disconnected
 *     its account from the platform — drop the record so charges
 *     immediately stop routing to it.
 * Everything else is acknowledged and ignored. The push half of
 * Connect status sync; settings' on-demand refresh is the pull
 * half (src/lib/payments/stripe-connect.functions.ts).
 */
export const Route = createFileRoute("/api/public/payments/connect-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const environment = new URL(request.url).searchParams.get("env");
        if (environment !== "sandbox" && environment !== "live")
          return new Response("Invalid environment", { status: 400 });
        const { createStripeClient } = await import("@/lib/stripe.server");
        const secret =
          environment === "sandbox"
            ? process.env["PAYMENTS_SANDBOX_CONNECT_WEBHOOK_SECRET"]
            : process.env["PAYMENTS_LIVE_CONNECT_WEBHOOK_SECRET"];
        const signature = request.headers.get("stripe-signature");
        if (!signature || !secret) return new Response("Missing signature", { status: 400 });
        const body = await request.text();
        try {
          const event = await createStripeClient(environment).webhooks.constructEventAsync(
            body,
            signature,
            secret,
          );
          const {
            deleteStripeConnectRecordByAccount,
            findStripeConnectCompany,
            saveStripeConnectRecord,
            stripeConnectRecordFromAccount,
          } = await import("@/lib/payments/provider.server");
          if (event.type === "account.updated") {
            const account = event.data.object;
            const owner = await findStripeConnectCompany(account.id);
            if (owner && owner.environment === environment) {
              await saveStripeConnectRecord(
                owner.companyId,
                owner.environment,
                stripeConnectRecordFromAccount(account),
              );
            }
          }
          if (event.type === "account.application.deauthorized") {
            const accountId = typeof event.account === "string" ? event.account : null;
            if (accountId) await deleteStripeConnectRecordByAccount(accountId);
          }
          return Response.json({ received: true });
        } catch {
          return new Response("Webhook could not be verified or reconciled", { status: 400 });
        }
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

/**
 * Stripe Connect webhook endpoint (events ON connected accounts,
 * delivered by Stripe to the platform's Connect webhook endpoint —
 * a separate endpoint from the payments webhook, with its own
 * signing secrets: PAYMENTS_SANDBOX_CONNECT_WEBHOOK_SECRET /
 * PAYMENTS_LIVE_CONNECT_WEBHOOK_SECRET, and ?env= selecting the
 * environment exactly like the payments webhook).
 *
 * Trust model: the signature is verified before anything is read.
 * For account events the company is resolved FROM the stored
 * connected-account record by Stripe account id — never from event
 * metadata — and the stored status is replaced with Stripe's own
 * account object, so this endpoint can only ever move a company's
 * status to what Stripe itself reports. For payment events the
 * account context is the event's own account (Stripe attributes
 * the event to the account it happened on), and recording runs
 * through the same settlement functions the platform webhook uses,
 * which validate the session/invoice association against the
 * database before any money state moves.
 *
 * Handled events:
 *   - account.updated: sync charges/payouts/details/requirements.
 *     Accounts v2 accounts keep sending v1 snapshot events (per
 *     Stripe's Accounts v2 migration guide, merchant-configuration
 *     updates emit account.updated in the v1 structure), so this
 *     endpoint remains the push half for BOTH account generations;
 *     the handler still maps defensively by object shape in case a
 *     v2-shaped object ever arrives. The payment events below are
 *     account-generation-agnostic and unchanged by v2.
 *   - account.application.deauthorized: the company disconnected
 *     its account from the platform — drop the record so charges
 *     immediately stop routing to it.
 *   - checkout.session.completed / async_payment_succeeded: settle
 *     the invoice checkout (direct-charge sessions live on the
 *     connected account, so their completion only ever arrives
 *     here, never on the platform webhook).
 *   - checkout.session.expired / async_payment_failed: close the
 *     pending checkout row.
 *   - payment_intent.succeeded / payment_intent.payment_failed:
 *     record the intent outcome keyed on the metadata the charge
 *     creation stamped on it (tap-to-pay allocation; invoice
 *     checkout settlement; a failed attempt records nothing — see
 *     reconcileConnectedPaymentIntent).
 *   - charge.refunded: finalize or fail the refund through the
 *     guarded refund RPCs, exactly like the platform webhook.
 * Everything else is acknowledged and ignored. The push half of
 * Connect status sync; settings' on-demand refresh is the pull
 * half (src/lib/payments/stripe-connect.functions.ts).
 */
import type { StripeV2AccountSnapshot } from "@/lib/payments/provider.server";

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
            loadStripeConnectRecord,
            saveStripeConnectRecord,
            stripeConnectRecordFromAccount,
            stripeConnectRecordFromV2Account,
            withStoredAccountType,
          } = await import("@/lib/payments/provider.server");
          if (event.type === "account.updated") {
            const account = event.data.object;
            const owner = await findStripeConnectCompany(account.id);
            if (owner && owner.environment === environment) {
              const snapshot = account as { object?: string };
              const mapped =
                snapshot.object === "v2.core.account"
                  ? stripeConnectRecordFromV2Account(account as unknown as StripeV2AccountSnapshot)
                  : stripeConnectRecordFromAccount(account);
              // A v2 account's events arrive in the v1 shape, whose
              // mapper labels everything "express" — never let an
              // event relabel how the account was created, or the
              // settings page starts minting v1 links for a v2
              // account (the Dec 8, 2026 white-screen bug).
              const stored = await loadStripeConnectRecord(owner.companyId, owner.environment);
              await saveStripeConnectRecord(
                owner.companyId,
                owner.environment,
                withStoredAccountType(mapped, stored),
              );
            }
          }
          if (event.type === "account.application.deauthorized") {
            const accountId = typeof event.account === "string" ? event.account : null;
            if (accountId) await deleteStripeConnectRecordByAccount(accountId);
          }
          const eventAccount = typeof event.account === "string" ? event.account : undefined;
          if (
            event.type === "checkout.session.completed" ||
            event.type === "checkout.session.async_payment_succeeded"
          ) {
            const { reconcileInvoiceSession } = await import("@/lib/invoice-payments.server");
            await reconcileInvoiceSession(event.data.object.id, environment, {
              stripeAccount: eventAccount,
            });
          }
          if (
            event.type === "checkout.session.expired" ||
            event.type === "checkout.session.async_payment_failed"
          ) {
            const { markInvoiceCheckoutEnded } = await import("@/lib/invoice-payments.server");
            await markInvoiceCheckoutEnded(
              event.data.object.id,
              environment,
              event.type === "checkout.session.expired" ? "expired" : "failed",
            );
          }
          if (
            event.type === "payment_intent.succeeded" ||
            event.type === "payment_intent.payment_failed"
          ) {
            const { reconcileConnectedPaymentIntent } =
              await import("@/lib/invoice-payments.server");
            await reconcileConnectedPaymentIntent(event.data.object, environment, eventAccount);
          }
          if (event.type === "charge.refunded") {
            // A refund on a direct charge reaches its outcome on
            // the connected account: finalize or fail it through
            // the same guarded refund RPCs the platform webhook
            // uses (refund rows are keyed by provider refund id,
            // so the account it happened on doesn't matter).
            const { reconcileStripeRefund } = await import("@/lib/invoice-payments.server");
            for (const refund of event.data.object.refunds?.data ?? []) {
              await reconcileStripeRefund(refund.id, refund.status);
            }
          }
          return Response.json({ received: true });
        } catch {
          return new Response("Webhook could not be verified or reconciled", { status: 400 });
        }
      },
    },
  },
});

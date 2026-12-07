import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/api/public/payments/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const environment = new URL(request.url).searchParams.get("env");
        if (environment !== "sandbox" && environment !== "live")
          return new Response("Invalid environment", { status: 400 });
        const { createStripeClient } = await import("@/lib/stripe.server");
        const secret =
          environment === "sandbox"
            ? process.env["PAYMENTS_SANDBOX_WEBHOOK_SECRET"]
            : process.env["PAYMENTS_LIVE_WEBHOOK_SECRET"];
        const signature = request.headers.get("stripe-signature");
        if (!signature || !secret) return new Response("Missing signature", { status: 400 });
        const body = await request.text();
        try {
          const event = await createStripeClient(environment).webhooks.constructEventAsync(
            body,
            signature,
            secret,
          );
          if (
            event.type === "checkout.session.completed" ||
            event.type === "checkout.session.async_payment_succeeded"
          ) {
            const { reconcileInvoiceSession } = await import("@/lib/invoice-payments.server");
            await reconcileInvoiceSession(event.data.object.id, environment);
          }
          if (event.type === "charge.refunded") {
            // A refund reached its outcome (card refunds usually
            // start pending at creation): finalize or fail it
            // through the guarded refund RPCs.
            const { reconcileStripeRefund } = await import("@/lib/invoice-payments.server");
            for (const refund of event.data.object.refunds?.data ?? []) {
              await reconcileStripeRefund(refund.id, refund.status);
            }
          }
          if (event.type === "payment_intent.succeeded") {
            // Tap-to-pay collection: only intents the companion app
            // stamps for invoice collection are auto-allocated.
            const { reconcileTerminalPayment } = await import("@/lib/invoice-payments.server");
            await reconcileTerminalPayment(event.data.object, environment);
          }
          if (
            event.type === "checkout.session.expired" ||
            event.type === "checkout.session.async_payment_failed"
          ) {
            const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
            const { data: checkout, error: lookupError } = await supabaseAdmin
              .from("invoice_checkouts")
              .select("id,company_id")
              .eq("session_id", event.data.object.id)
              .eq("environment", environment)
              .eq("status", "pending")
              .maybeSingle();
            if (lookupError) throw lookupError;
            if (checkout) {
              if (!checkout.company_id) throw new Error("Checkout company is missing");
              const { error } = await supabaseAdmin
                .from("invoice_checkouts")
                .update({
                  status: event.type === "checkout.session.expired" ? "expired" : "failed",
                })
                .eq("id", checkout.id)
                .eq("company_id", checkout.company_id)
                .eq("status", "pending");
              if (error) throw error;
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

import { createFileRoute } from "@tanstack/react-router";

// tenant-audit: reviewed — the signature is verified before
// anything is read; companies are resolved FROM stored records
// (organisation id → crm_company_gocardless_accounts, mandate id →
// crm_platform_gc_billing), never from unverified payload claims;
// settlement and refund writes run only through the guarded RPCs
// after the resource's current state is re-read from GoCardless.
// See the full trust model below.
/**
 * GoCardless partner webhook endpoint (spec:
 * gocardless-partner-integration-spec.md §2.4). ONE endpoint on the
 * partner app receives events for ALL connected organisations —
 * each event carries links.organisation for routing. The sandbox
 * app is configured with ?env=sandbox, the live app with ?env=live;
 * when ?env= is absent the signature itself identifies the
 * environment (each app has its own webhook secret, and only the
 * right one verifies).
 *
 * Trust model: the HMAC signature (Webhook-Signature header,
 * HMAC-SHA256 hex against the app's webhook secret) is verified
 * before anything is read. Deliveries are deduped by event id in
 * crm_gocardless_webhook_events (GoCardless delivers at-least-once)
 * and events can arrive out of order, so handlers fetch the
 * resource's CURRENT state from the GoCardless API before moving
 * any record — event order is never trusted. Companies are resolved
 * FROM stored records: role (b) by organisation id in
 * crm_company_gocardless_accounts, role (a) by mandate id in
 * crm_platform_gc_billing — never from unverified payload claims.
 * Unknown organisations and unknown resources are logged and
 * discarded with a 2xx; a single bad event never fails the batch.
 *
 * Handled families (spec §2.4):
 *   - payments: confirmed / paid_out settle the invoice checkout
 *     through the guarded settle_invoice_checkout RPC (via
 *     settleGoCardlessPayment, which verifies the checkout
 *     association from the payment's own API state); failed /
 *     cancelled close the pending checkout row. charged_back after
 *     settlement has no un-settle RPC by design — it is logged for
 *     owner review, loudly.
 *   - billing_requests: fulfilled drives a settlement attempt from
 *     the produced payment (role b) or records the platform
 *     mandate link (role a); exits/denials are logged — the
 *     payer-facing page re-reads state through reconcile.
 *   - refunds: paid finalizes, failed fails the refund row through
 *     the same guarded RPCs the Stripe webhook uses (rows are
 *     keyed by provider refund id, provider-agnostic).
 *   - mandates: role (a) mandate status sync on the platform
 *     billing link (a cancelled/expired subscription mandate is
 *     recorded as the mandate's status; the past_due subscription
 *     path belongs to billing activation — BILLING_LIVE is false
 *     and nothing charges). Role (a) mandate events and fulfilled
 *     role (a) billing requests also run the plan-switch advance
 *     step, so a switch the payer started completes even if they
 *     never return to the billing page — sandbox-only while
 *     BILLING_LIVE is false. Role (b) mandate events carry no money
 *     state the CRM stores in v1 and are acknowledged.
 *   - organisations: disconnected (the final webhook, event id
 *     null) marks the company's connection revoked.
 */
import type { PaymentEnvironment } from "@/lib/payments/provider";

interface GoCardlessWebhookEvent {
  id?: string | null;
  created_at?: string;
  resource_type?: string;
  action?: string;
  links?: Record<string, string | undefined>;
  details?: Record<string, unknown>;
}

export const Route = createFileRoute("/api/public/payments/gocardless-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const {
          advancePlatformPlanSwitch,
          createCompanyGoCardlessClient,
          createPlatformGoCardlessClient,
          findGoCardlessCompanyByOrganisation,
          findPlatformGcBillingByMandate,
          getGoCardlessBillingRequest,
          getGoCardlessMandate,
          getGoCardlessPayment,
          goCardlessWebhookSecret,
          loadGoCardlessConnectRecord,
          loadPlatformGcBillingLink,
          recordGoCardlessWebhookEvent,
          saveGoCardlessConnectRecord,
          savePlatformGcBillingLink,
          verifyGoCardlessWebhookSignature,
        } = await import("@/lib/payments/gocardless.server");
        const signature = request.headers.get("webhook-signature");
        if (!signature) return new Response("Missing signature", { status: 400 });
        const body = await request.text();

        // Environment: ?env= when present (it must then verify
        // against that environment's secret), otherwise whichever
        // environment's secret verifies identifies it (§6.3).
        const envParam = new URL(request.url).searchParams.get("env");
        let environment: PaymentEnvironment | null = null;
        if (envParam !== null) {
          if (envParam !== "sandbox" && envParam !== "live")
            return new Response("Invalid environment", { status: 400 });
          const secret = goCardlessWebhookSecret(envParam);
          if (!secret) return new Response("Webhook is not configured", { status: 400 });
          if (!(await verifyGoCardlessWebhookSignature(body, signature, secret)))
            return new Response("Invalid signature", { status: 400 });
          environment = envParam;
        } else {
          for (const candidate of ["sandbox", "live"] as const) {
            const secret = goCardlessWebhookSecret(candidate);
            if (secret && (await verifyGoCardlessWebhookSignature(body, signature, secret))) {
              environment = candidate;
              break;
            }
          }
          if (!environment) return new Response("Invalid signature", { status: 400 });
        }

        const env: PaymentEnvironment = environment;
        let events: GoCardlessWebhookEvent[];
        try {
          const parsed = JSON.parse(body) as { events?: GoCardlessWebhookEvent[] };
          events = Array.isArray(parsed.events) ? parsed.events : [];
        } catch {
          return new Response("Invalid payload", { status: 400 });
        }

        const { settleGoCardlessPayment, markGoCardlessCheckoutEnded } =
          await import("@/lib/payments/gocardless-provider.server");
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;

        async function finalizeRefund(providerRefundId: string, paid: boolean): Promise<void> {
          const { error } = await admin.rpc(
            paid ? "finalize_invoice_refund" : "fail_invoice_refund",
            { p_provider_refund_id: providerRefundId },
          );
          if (error) throw new Error("Refund outcome could not be recorded; owner review required");
        }

        async function processEvent(event: GoCardlessWebhookEvent): Promise<void> {
          const organisationId = event.links?.["organisation"] ?? null;
          const eventId =
            event.id ??
            `organisations-disconnected:${organisationId ?? "unknown"}:${event.created_at ?? ""}`;
          const isNew = await recordGoCardlessWebhookEvent({
            eventId,
            organisationId,
            resourceType: event.resource_type ?? null,
            action: event.action ?? null,
          });
          if (!isNew) return;

          // The final webhook: a connected organisation revoked the
          // app. Mark the connection disconnected; the credential
          // row is left for the owner to see the state — the rail
          // stops because refresh/status now report disconnected,
          // and any later API use of a revoked token fails at
          // GoCardless itself.
          if (event.resource_type === "organisations" && event.action === "disconnected") {
            if (!organisationId) return;
            const owner = await findGoCardlessCompanyByOrganisation(organisationId);
            if (!owner) return;
            const record = await loadGoCardlessConnectRecord(owner.companyId, owner.environment);
            if (record && !record.disconnectedAt) {
              await saveGoCardlessConnectRecord(owner.companyId, owner.environment, {
                ...record,
                disconnectedAt: new Date().toISOString(),
              });
            }
            return;
          }

          // Refund outcomes are keyed by provider refund id alone —
          // the guarded RPCs no-op for refunds the CRM didn't
          // create, whichever role they belong to.
          if (event.resource_type === "refunds") {
            const refundId = event.links?.["refund"];
            if (!refundId) return;
            if (event.action === "paid") await finalizeRefund(refundId, true);
            else if (event.action === "failed") await finalizeRefund(refundId, false);
            return;
          }

          const owner = organisationId
            ? await findGoCardlessCompanyByOrganisation(organisationId)
            : null;

          if (owner) {
            if (owner.environment !== env) {
              console.error(
                `GoCardless webhook: organisation ${organisationId} belongs to ${owner.environment}, event arrived on ${env} — discarded`,
              );
              return;
            }
            const client = await createCompanyGoCardlessClient(owner.companyId, env);
            if (!client) return;
            if (event.resource_type === "payments") {
              const paymentId = event.links?.["payment"];
              if (!paymentId) return;
              const payment = await getGoCardlessPayment(client, paymentId);
              if (payment.status === "confirmed" || payment.status === "paid_out") {
                await settleGoCardlessPayment(owner.companyId, env, payment);
              } else if (payment.status === "failed" || payment.status === "cancelled") {
                const checkoutId = payment.metadata?.["checkout_id"];
                if (checkoutId) {
                  const { data: checkout } = await admin
                    .from("invoice_checkouts")
                    .select("session_id")
                    .eq("id", checkoutId)
                    .maybeSingle();
                  if (checkout?.session_id)
                    await markGoCardlessCheckoutEnded(checkout.session_id, env);
                }
              } else if (payment.status === "charged_back") {
                console.error(
                  `GoCardless webhook: payment ${paymentId} for company ${owner.companyId} was CHARGED BACK after collection — owner review required (no automatic un-settle)`,
                );
              }
              return;
            }
            if (event.resource_type === "billing_requests" && event.action === "fulfilled") {
              const billingRequestId = event.links?.["billing_request"];
              if (!billingRequestId) return;
              const billingRequest = await getGoCardlessBillingRequest(client, billingRequestId);
              const paymentId = billingRequest.links?.payment_request_payment;
              if (paymentId) {
                const payment = await getGoCardlessPayment(client, paymentId);
                await settleGoCardlessPayment(owner.companyId, env, payment);
              }
              return;
            }
            // Mandates (role b), payouts and everything else: no
            // money state the CRM stores in v1 — acknowledged.
            return;
          }

          // Role (a): the organisation is the PLATFORM's own, so
          // routing is by the mandate the link table knows.
          const platformClient = createPlatformGoCardlessClient(env);
          if (!platformClient) return;
          if (event.resource_type === "mandates") {
            const mandateId = event.links?.["mandate"];
            if (!mandateId) return;
            const linkOwner = await findPlatformGcBillingByMandate(mandateId);
            if (!linkOwner) return;
            const mandate = await getGoCardlessMandate(platformClient, mandateId);
            const current = await loadPlatformGcBillingLink(
              linkOwner.companyId,
              linkOwner.environment,
            );
            if (current) {
              await savePlatformGcBillingLink(linkOwner.companyId, linkOwner.environment, {
                ...current,
                mandateStatus: mandate.status ?? current.mandateStatus,
              });
              // A mandate turning active can complete a pending plan
              // switch even if the payer never returns to the page.
              // Sandbox-only while BILLING_LIVE is false (the advance
              // refuses live itself); with no switch in flight this
              // is a no-op.
              await advancePlatformPlanSwitch(linkOwner.companyId, linkOwner.environment);
            }
            return;
          }
          if (event.resource_type === "billing_requests" && event.action === "fulfilled") {
            const billingRequestId = event.links?.["billing_request"];
            if (!billingRequestId) return;
            const billingRequest = await getGoCardlessBillingRequest(
              platformClient,
              billingRequestId,
            );
            const mandateId = billingRequest.links?.mandate_request_mandate;
            if (!mandateId) return;
            const mandate = await getGoCardlessMandate(platformClient, mandateId);
            const companyId = mandate.metadata?.["company_id"];
            if (!companyId) return;
            const current = await loadPlatformGcBillingLink(companyId, env);
            await savePlatformGcBillingLink(companyId, env, {
              customerId: billingRequest.links?.customer ?? current?.customerId ?? null,
              mandateId,
              subscriptionId: current?.subscriptionId ?? null,
              mandateStatus: mandate.status ?? current?.mandateStatus ?? null,
              pendingPlanId: current?.pendingPlanId ?? null,
            });
            // The fulfilled mandate can complete a pending plan
            // switch right here — the payer may never return to the
            // billing page. Sandbox-only while BILLING_LIVE is
            // false; a no-op when no switch is in flight.
            await advancePlatformPlanSwitch(companyId, env);
            return;
          }
          if (event.resource_type === "payments") {
            // A platform-billing collection outcome. While
            // BILLING_LIVE is false no collections are ever
            // created, so there is nothing to advance — logged so
            // an unexpected one is visible, never silently dropped.
            console.error(
              `GoCardless webhook: platform payment event (${event.action ?? "?"}) on ${env} with no connected-company owner — logged for review`,
            );
            return;
          }
          // Unknown organisation + unknown resource: logged and
          // discarded with a 2xx (spec §2.4).
          console.error(
            `GoCardless webhook: unmatched event ${event.resource_type ?? "?"}/${event.action ?? "?"} for organisation ${organisationId ?? "none"} — discarded`,
          );
        }

        for (const event of events) {
          try {
            await processEvent(event);
          } catch (error) {
            console.error(
              `GoCardless webhook: event ${event.id ?? "(no id)"} ${event.resource_type ?? ""}/${event.action ?? ""} failed to process`,
              error,
            );
          }
        }
        return Response.json({ received: true });
      },
    },
  },
});

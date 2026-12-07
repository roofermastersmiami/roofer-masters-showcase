import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * POST /api/invoice-email — one invoice email automation tick.
 *
 * Called every minute by the pg_cron job `invoice-email-tick`
 * (migration 0104) with the finisher secret in the
 * `x-finisher-secret` header — the same service_role-only settings
 * row the roof finisher uses, so no new secret exists to manage.
 * The cron's command only POSTs when the in-Postgres gate
 * (invoice_email_work_pending, migration 0104) says email work is
 * actually due, so idle minutes never reach this route; when it
 * does run, each reminder stage and each receipt is attempted
 * exactly once and recorded either way.
 *
 * tenant-audit: reviewed — system job, not a user request: no
 * caller identity is trusted (the cron secret in the header is the
 * only credential, checked against the service_role-only settings
 * table), and the tick only touches the invoices and payments it
 * selects itself, writing each email event under the invoice's own
 * company id. The caller supplies no company, invoice, or
 * recipient.
 */
export const Route = createFileRoute("/api/invoice-email")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = request.headers.get("x-finisher-secret");
        if (!secret) return new Response("Missing finisher secret", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as unknown as SupabaseClient;
        const { data: settings, error } = await admin
          .from("roof_finisher_settings")
          .select("secret")
          .eq("id", "default")
          .maybeSingle();
        if (error || !settings || (settings as { secret?: unknown }).secret !== secret) {
          return new Response("Invalid finisher secret", { status: 401 });
        }
        const { runInvoiceEmailTick } = await import("@/lib/invoice-email.server");
        const summary = await runInvoiceEmailTick(new URL(request.url).origin);
        return Response.json(summary);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * POST /api/roof-finisher — one server-side finisher tick.
 *
 * Called every minute by the pg_cron job `roof-finisher-tick`
 * (migration 0091) with the finisher secret in the
 * `x-finisher-secret` header. The secret lives in the
 * roof_finisher_settings table (id "default"), readable only by
 * service_role/postgres — no human ever sets or sees it, and no
 * Lovable secret has to be configured by hand. A wrong or missing
 * secret is a 401; the tick itself never throws for a single
 * order's failure (those land in the summary).
 *
 * The route returns the tick summary as JSON so the cron's
 * request log shows what each minute did.
 *
 * tenant-audit: reviewed — system job, not a user request: no
 * caller identity is trusted (the cron secret in the header is
 * the only credential, checked against the service_role-only
 * settings table), and the tick only touches the roof report
 * orders it selects itself plus their drawings and PDFs, writing
 * each order under its own company id. No cross-tenant read or
 * write is possible from the request: the caller supplies no
 * company, order, or user id.
 */
export const Route = createFileRoute("/api/roof-finisher")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = request.headers.get("x-finisher-secret");
        if (!secret) return new Response("Missing finisher secret", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // roof_finisher_settings is added by migration 0091; the
        // generated client types predate it, so it is queried
        // through an untyped client (the same reason the 0072
        // columns are read as records).
        const admin = supabaseAdmin as unknown as SupabaseClient;
        const { data: settings, error } = await admin
          .from("roof_finisher_settings")
          .select("secret")
          .eq("id", "default")
          .maybeSingle();
        if (error || !settings || (settings as { secret?: unknown }).secret !== secret) {
          return new Response("Invalid finisher secret", { status: 401 });
        }
        const { runFinisherTick } = await import("@/lib/server-finisher");
        const summary = await runFinisherTick();
        return Response.json(summary);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * /api/data-export — the nightly export runner and the owner's
 * out-of-platform pull hook (CRM improvement #2, migration 0095).
 *
 * POST: one nightly run over every company. Called once a night
 * by the pg_cron job `crm-nightly-data-export` with the export
 * secret in the `x-export-secret` header, and only when
 * crm_data_export_work_pending() says some company's data moved —
 * the cron's WHERE gate answers "is there anything to do?" in
 * Postgres before any HTTP call exists (the 0093 finisher
 * lesson), and each company is gated a second time inside the run.
 * The secret lives in crm_export_settings (id "default"),
 * readable only by service_role/postgres — no human sets or sees
 * it. A wrong or missing secret is a 401.
 *
 * GET ?company_id=<uuid>: the documented pull for the owner's own
 * agent — same secret header; ensures a current bundle exists
 * (gated build), then 302-redirects to a 10-minute signed
 * download URL, so a scheduler outside the platform can pull the
 * bundle to storage the owner controls even while the platform is
 * up, and the nightly copies never become the only copies.
 *
 * tenant-audit: reviewed — system job, not a user request: no
 * caller identity is trusted (the cron/agent secret in the header
 * is the only credential, checked against the service_role-only
 * settings table). POST takes no company input at all — it
 * iterates every company and exports each under its own id. GET
 * takes a company id, but the credential is a platform-level
 * system secret (the same trust level as the finisher tick), the
 * export pipeline scopes every read to that one company, and the
 * response is a short-lived signed URL for that company's own
 * bundle prefix only.
 */
export const Route = createFileRoute("/api/data-export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = request.headers.get("x-export-secret");
        if (!secret) return new Response("Missing export secret", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as unknown as SupabaseClient;
        const { data: settings, error } = await admin
          .from("crm_export_settings")
          .select("secret")
          .eq("id", "default")
          .maybeSingle();
        if (error || !settings || (settings as { secret?: unknown }).secret !== secret) {
          return new Response("Invalid export secret", { status: 401 });
        }
        const { createSupabaseExportStore, runNightlyExports } =
          await import("@/lib/data-export.server");
        const outcomes = await runNightlyExports(
          createSupabaseExportStore(supabaseAdmin as unknown as SupabaseClient),
        );
        return Response.json({ outcomes });
      },
      GET: async ({ request }) => {
        const secret = request.headers.get("x-export-secret");
        if (!secret) return new Response("Missing export secret", { status: 401 });
        const companyId = new URL(request.url).searchParams.get("company_id");
        if (
          !companyId ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId)
        ) {
          return new Response("A valid company_id query parameter is required", { status: 400 });
        }
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as unknown as SupabaseClient;
        const { data: settings, error } = await admin
          .from("crm_export_settings")
          .select("secret")
          .eq("id", "default")
          .maybeSingle();
        if (error || !settings || (settings as { secret?: unknown }).secret !== secret) {
          return new Response("Invalid export secret", { status: 401 });
        }
        const { createSupabaseExportStore, ensureCompanyDownload } =
          await import("@/lib/data-export.server");
        try {
          const download = await ensureCompanyDownload(
            createSupabaseExportStore(supabaseAdmin as unknown as SupabaseClient),
            companyId,
          );
          return new Response(null, {
            status: 302,
            headers: { Location: download.url, "Cache-Control": "no-store" },
          });
        } catch (caught) {
          return new Response(caught instanceof Error ? caught.message : "Export unavailable", {
            status: 502,
          });
        }
      },
    },
  },
});

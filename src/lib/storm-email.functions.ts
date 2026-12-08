// tenant-audit: reviewed — the owner-initiated Storm Mode bulk
// check-in. The caller's membership in the storm event's own
// company is verified before any send; recipients come only from
// the flagged customer/lead rows (storm-email.server.ts), never
// from caller input. When the server's email isn't configured the
// function returns the plain summary (sent 0, skipped N) instead of
// throwing, so the UI can say honestly that nothing was delivered.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const sendStormBulkCheckIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ storm_event_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: event, error: eventError } = await supabaseAdmin
      .from("crm_storm_events")
      .select("id,company_id")
      .eq("id", data.storm_event_id)
      .maybeSingle();
    if (eventError || !event?.company_id) throw new Error("Could not verify the storm's company");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", event.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "office", "sales"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify your company access");
    if (!membership) throw new Error("You do not have access to this company's storms");
    const { runStormBulkCheckIn } = await import("./storm-email.server");
    return runStormBulkCheckIn(data.storm_event_id);
  });

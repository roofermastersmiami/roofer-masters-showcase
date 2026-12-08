// tenant-audit: reviewed — the Drawing Samples actions (migration
// 0118). Thin wrappers: the session supplies the caller, the
// caller's company is resolved from their own membership inside
// drawing-samples.server.ts (never from input), property/report
// ownership is verified there before any write, and all database
// work runs through the service-role client. Samples never write to
// roof_drawings or roof_report_orders.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { drawingSampleSaveInputSchema } from "./drawing-samples";

async function adminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
}

/** Every sample saved for one measurement, newest first. */
export const listDrawingSamples = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ report_order_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { listDrawingSamples: list } = await import("./drawing-samples.server");
    return list(await adminClient(), context.userId, data.report_order_id);
  });

/** Save one hand-drawn sample for a measurement. */
export const saveDrawingSample = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => drawingSampleSaveInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { saveDrawingSample: save } = await import("./drawing-samples.server");
    return save(await adminClient(), context.userId, data);
  });

/** Delete one of the caller's company's samples. */
export const deleteDrawingSample = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ sample_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { deleteDrawingSample: remove } = await import("./drawing-samples.server");
    return remove(await adminClient(), context.userId, data.sample_id);
  });

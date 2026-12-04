// tenant-audit: reviewed — read-only lookup against a public county service; the role
// check runs as the signed-in user and no company data is read, written or returned.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { lookupMiamiDadeParcel } from "./permit-parcel.server";

export const lookupMiamiDadeFolio = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) =>
    z.object({ address: z.string().trim().min(5).max(250) }).parse(raw),
  )
  .handler(async ({ data, context }) => {
    const { data: allowed, error } = await context.supabase.rpc("has_any_role", {
      _user_id: context.userId,
      _roles: ["office", "sales", "production_manager"],
    });
    if (error || !allowed) return { error: "Your account cannot look up property records." };
    return lookupMiamiDadeParcel(data.address);
  });

// tenant-audit: reviewed — Dec 20 cutover merge review: the handler still
// requires an authenticated caller and the same has_any_role check
// (office/sales/production_manager) on the caller's own RLS client before
// delegating to roof-report-ai.server.ts, which makes only an outbound
// OpenAI call with the server key and touches no database or service-role
// client. No new privileged surface from the Lovable-gateway rewire.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { extractRoofReportFromFile, type ExtractedReport } from "./roof-report-ai.server";

export type { ExtractedReport };

const inputSchema = z.object({
  filename: z.string().min(1).max(200),
  mime: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]),
  base64: z.string().min(10).max(14_000_000),
});

export const extractRoofReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => inputSchema.parse(d))
  .handler(
    async ({
      data,
      context,
    }): Promise<{ ok: true; report: ExtractedReport } | { ok: false; error: string }> => {
      const { data: isAdmin } = await context.supabase.rpc("has_any_role", {
        _user_id: context.userId,
        _roles: ["office", "sales", "production_manager"],
      });
      if (!isAdmin) throw new Error("You do not have access to this action");
      // Direct to OpenAI with the server's own OPENAI_API_KEY (no Lovable
      // AI gateway). A missing key comes back as a clean "not set up"
      // result from the helper, never a crash.
      return extractRoofReportFromFile(data);
    },
  );

// tenant-audit: reviewed — the Product Suggestions board actions
// (migration 0116). Thin wrappers: the session supplies the caller,
// the caller's company is resolved from their own membership inside
// suggestions.server.ts (never from input), and all database work
// runs through the service-role client there. Reads are the CRM's
// one deliberate cross-company surface — the shared board — and
// return vote counts, never voter identities.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function adminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
}

/** The shared board: every company's suggestions with vote counts,
 * the viewer's own vote state, and the viewer's reviewer flag. */
export const listSuggestions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { listSuggestionBoard } = await import("./suggestions.server");
    return listSuggestionBoard(await adminClient(), context.userId);
  });

/** Post a suggestion under the caller's own company. */
export const createSuggestion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        title: z.string(),
        body: z.string(),
        kind: z.enum(["feature", "question", "other"]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { createSuggestionRecord } = await import("./suggestions.server");
    return createSuggestionRecord(await adminClient(), context.userId, data);
  });

/** Vote on another company's suggestion, or take the vote back. */
export const toggleSuggestionVoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ suggestion_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { toggleSuggestionVote } = await import("./suggestions.server");
    return toggleSuggestionVote(await adminClient(), context.userId, data.suggestion_id);
  });

/** Set a suggestion's status — platform reviewers (Roofer Masters
 * owner/admin members) only; the gate is re-checked server-side. */
export const setSuggestionStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        suggestion_id: z.string().uuid(),
        status: z.enum(["new", "planned", "built", "not_planned"]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { setSuggestionStatus } = await import("./suggestions.server");
    return setSuggestionStatus(
      await adminClient(),
      context.userId,
      data.suggestion_id,
      data.status,
    );
  });

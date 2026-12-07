import { queryOptions } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { GoogleRefereeCheckRow } from "@/lib/google-referee";
export const drawingsQuery = queryOptions({
  queryKey: ["roof-drawings"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("roof_drawings")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
});

/**
 * Google referee verdicts (migration 0099), newest first. The
 * generated client types predate the table, so it is read through
 * an untyped client — the same pattern the finisher route uses for
 * roof_finisher_settings. RLS scopes the rows to the caller's own
 * company; the badge consumes them through refereeExtraVotes (see
 * src/lib/google-referee.ts). Verdicts are written only by the
 * server-side finisher at measurement completion — this query is
 * the only browser touch point, and it never calls Google.
 */
export const refereeChecksQuery = queryOptions({
  queryKey: ["roof-referee-checks"],
  queryFn: async () => {
    const client = supabase as unknown as SupabaseClient;
    const { data, error } = await client
      .from("roof_referee_checks")
      .select("*")
      .order("fetched_at", { ascending: false });
    if (error) throw error;
    return (data ?? []) as unknown as GoogleRefereeCheckRow[];
  },
});

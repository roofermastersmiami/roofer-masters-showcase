import type { QueryClient } from "@tanstack/react-query";

/**
 * Manual data refresh behind the header Refresh button and
 * pull-to-refresh.
 *
 * `refetchType: "all"` matters: a plain invalidate only refetches
 * queries with active observers, so a mounted-but-inactive list could
 * keep showing rows the database has already moved past (the stale
 * report-card incident, Dec 2026 — see PR #352 for the same lesson in
 * the permitting screens). "All" converges every mounted query on the
 * database's current state.
 */
export async function refreshCrmData(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ refetchType: "all" });
}

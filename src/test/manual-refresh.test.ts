import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { refreshCrmData } from "@/lib/manual-refresh";

describe("refreshCrmData", () => {
  it("invalidates with refetchType all, so inactive queries refetch too", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await refreshCrmData(queryClient);
    expect(invalidate).toHaveBeenCalledWith({ refetchType: "all" });
  });

  it("refetches a query that has no active observers", async () => {
    const queryClient = new QueryClient();
    let fetches = 0;
    await queryClient.fetchQuery({
      queryKey: ["roof-report-orders"],
      queryFn: async () => {
        fetches += 1;
        return fetches;
      },
    });
    expect(fetches).toBe(1);
    await refreshCrmData(queryClient);
    expect(fetches).toBe(2);
  });
});

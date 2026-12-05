import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { installModuleLoadRecovery } from "@/lib/module-load-recovery";

const recoveryWindows = new WeakSet<Window>();

export const getRouter = () => {
  // Install before route loading; the root component may never mount on an import failure.
  if (typeof window !== "undefined" && !recoveryWindows.has(window)) {
    installModuleLoadRecovery(window);
    recoveryWindows.add(window);
  }
  // One client per request: a module-level QueryClient leaks cached data between SSR requests.
  // Freshness policy, stated on purpose rather than inherited from
  // library defaults: CRM data is the business's live record, so no
  // query is ever served stale — every mount, focus return, and
  // reconnect refetches. (These match TanStack's defaults today; the
  // policy must not drift if the library's defaults ever change.)
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 0,
        refetchOnMount: true,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
    defaultPreloadStaleTime: 0,
  });

  return router;
};

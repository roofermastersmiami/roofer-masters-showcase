import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Jobs } from "@/components/dashboard/Jobs";
import { RolesContext } from "@/components/dashboard/RolesContext";
import type { Lead } from "@/components/dashboard/data";
import type { Job } from "@/components/dashboard/operations-data";

// Exact row shape returned by the live DB for the walkthrough test job
// (roof_jobs id ef6676c7-e0e9-4350-865a-6499a14b140d, queried 2026-12-04).
const liveJob = {
  budget_cents: 0,
  checklist: [
    { done: false, title: "Pre-job inspection" },
    { done: false, title: "Permit verified" },
    { done: false, title: "Materials delivered" },
    { done: false, title: "Tear-off complete" },
    { done: false, title: "Dry-in inspection" },
    { done: false, title: "Roof installation" },
    { done: false, title: "Final inspection" },
    { done: false, title: "Site cleanup" },
  ],
  company_id: "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1",
  crew: "",
  drawing_id: null,
  id: "ef6676c7-e0e9-4350-865a-6499a14b140d",
  inspection_at: null,
  lead_id: "9cd4c25c-2e5e-41d7-928c-0a39c0a047f5",
  material_order: null,
  notes: "",
  permit_status: "not_started",
  photos: [],
  property_id: null,
  proposal_id: null,
  start_date: null,
  status: "scheduled",
  title: "TEST Metal Roof Installation - Muse Walkthrough",
  created_at: "2026-12-05T02:48:00.000Z",
  assigned_user_ids: [],
  estimate_id: null,
} as unknown as Job;

const liveLead = {
  id: "9cd4c25c-2e5e-41d7-928c-0a39c0a047f5",
  name: "TEST Muse Walkthrough",
  email: "test@example.com",
  company_id: "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1",
} as Lead;

function thenableChain(result: { data: unknown; error: null }) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "update", "insert", "delete", "neq"]) {
    chain[method] = () => chain;
  }
  chain["single"] = async () => result;
  chain["maybeSingle"] = async () => result;
  chain["then"] = (resolve: (value: unknown) => void) => resolve(result);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) =>
      thenableChain(
        table === "roof_jobs" ? { data: [liveJob], error: null } : { data: [], error: null },
      ),
    storage: {
      from: () => ({
        createSignedUrl: async () => ({
          data: { signedUrl: "https://example.com/x.jpg" },
          error: null,
        }),
        upload: async () => ({ error: null }),
        remove: async () => ({ error: null }),
      }),
    },
  },
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
  createMiddleware: () => ({ server: (fn: unknown) => fn }),
  getRequest: () => undefined,
  createServerFn: () => {
    const chain: Record<string, unknown> = {};
    chain["middleware"] = () => chain;
    chain["inputValidator"] = () => chain;
    chain["handler"] = (fn: unknown) => fn;
    return chain;
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("job detail dialog", () => {
  // Regression for the 2026-12-04 live walkthrough: opening a freshly
  // created job (material_order still null) crashed the page three times.
  // MaterialOrder rendered its summary text with effectiveMaterialWastePct
  // called on the blank default report (area_sqft 0); that helper parses
  // the report with zod and threw during render. The fixture below is the
  // exact row the live database returned for the walkthrough's test job.
  it("opens the detail for a job with no saved material order without crashing", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <RolesContext.Provider value={["admin"]}>
          <Jobs leads={[liveLead]} />
        </RolesContext.Provider>
      </QueryClientProvider>,
    );
    const card = await screen.findByRole("button", {
      name: /TEST Metal Roof Installation - Muse Walkthrough/,
    });
    fireEvent.click(card);
    await waitFor(() => expect(screen.getByText("Save job")).toBeTruthy());
  }, 60000);
});

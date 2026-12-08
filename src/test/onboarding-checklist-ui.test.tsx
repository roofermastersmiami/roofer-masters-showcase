import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OnboardingChecklist } from "@/components/dashboard/Onboarding";
import { CrmContext, type CrmState } from "@/components/dashboard/CrmContext";

// Mutable per-test database state behind the supabase mock. Completion is
// the set of step rows stored in crm_company_onboarding_steps — the same
// server state the checklist derives from — so marking a step done in a
// test writes a row here and the refetch is what makes the step vanish.
const state = {
  completedKeys: [] as string[],
};

function chainFor(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "neq"]) {
    chain[method] = () => chain;
  }
  chain["insert"] = (value: { step_key?: string }) => {
    if (table === "crm_company_onboarding_steps" && value.step_key) {
      state.completedKeys.push(value.step_key);
    }
    return chain;
  };
  chain["then"] = (resolve: (value: unknown) => void) => {
    if (table === "crm_company_memberships") {
      resolve({
        data: [{ company_id: "company-1", user_id: "user-1", role: "owner" }],
        error: null,
      });
    } else if (table === "crm_company_onboarding_steps") {
      resolve({
        data: state.completedKeys.map((step_key) => ({ step_key })),
        error: null,
      });
    } else {
      resolve({ data: [], error: null });
    }
  };
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
    },
    from: (table: string) => chainFor(table),
  },
}));

function renderChecklist() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const crm = { go: vi.fn() } as unknown as CrmState;
  return render(
    <QueryClientProvider client={qc}>
      <CrmContext.Provider value={crm}>
        <OnboardingChecklist />
      </CrmContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.completedKeys = [];
});

afterEach(() => {
  cleanup();
});

describe("onboarding checklist card", () => {
  it("shows every step while nothing is complete", async () => {
    renderChecklist();
    expect(await screen.findByText("Get your workspace ready")).toBeTruthy();
    expect(screen.getByText("4 steps left")).toBeTruthy();
    expect(screen.getByText("Add your company details")).toBeTruthy();
    expect(screen.getByText("Add your logo & branding")).toBeTruthy();
    expect(screen.getByText("Set your pricing")).toBeTruthy();
    expect(screen.getByText("Measure your first roof")).toBeTruthy();
  });

  it("hides completed steps and keeps the unfinished ones", async () => {
    state.completedKeys = ["company_details", "pricing"];
    renderChecklist();
    expect(await screen.findByText("2 steps left")).toBeTruthy();
    expect(screen.queryByText("Add your company details")).toBeNull();
    expect(screen.queryByText("Set your pricing")).toBeNull();
    expect(screen.getByText("Add your logo & branding")).toBeTruthy();
    expect(screen.getByText("Measure your first roof")).toBeTruthy();
  });

  it("renders nothing once every step is complete", async () => {
    state.completedKeys = ["company_details", "logo_branding", "pricing", "first_measurement"];
    const { container } = renderChecklist();
    // The card returns null when all steps are done; give the query a
    // beat to settle, then the section must not be in the tree at all.
    await waitFor(() => {
      expect(container.querySelector("section")).toBeNull();
    });
    expect(screen.queryByText("Get your workspace ready")).toBeNull();
  });

  it("a step vanishes as soon as its completion is recorded", async () => {
    renderChecklist();
    const pricingTitle = await screen.findByText("Set your pricing");
    const row = pricingTitle.closest("li");
    expect(row).not.toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Mark done" }));
    await waitFor(() => {
      expect(screen.queryByText("Set your pricing")).toBeNull();
    });
    expect(screen.getByText("3 steps left")).toBeTruthy();
    expect(state.completedKeys).toContain("pricing");
  });

  it("a step reappears when its stored completion is removed", async () => {
    state.completedKeys = ["pricing"];
    const view = renderChecklist();
    expect(await screen.findByText("3 steps left")).toBeTruthy();
    expect(screen.queryByText("Set your pricing")).toBeNull();

    // Simulate the completion row being deleted elsewhere: a fresh mount
    // against the new stored state shows the step again — disappearing is
    // a view of state, not a deletion of the step.
    state.completedKeys = [];
    view.unmount();
    renderChecklist();
    expect(await screen.findByText("Set your pricing")).toBeTruthy();
    expect(screen.getByText("4 steps left")).toBeTruthy();
  });
});

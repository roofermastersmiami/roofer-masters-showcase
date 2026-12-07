import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewRequest } from "@/components/dashboard/ReviewRequest";
import { RolesContext } from "@/components/dashboard/RolesContext";
import type { Lead } from "@/components/dashboard/data";
import type { Job } from "@/components/dashboard/operations-data";

const LINK = "https://g.page/r/CdExample123/review";

// Mutable per-test database state behind the supabase mock.
const state = {
  reviewUrl: "",
  jobUpdates: [] as Record<string, unknown>[],
  activityInserts: [] as Record<string, unknown>[],
  brandingUpserts: [] as Record<string, unknown>[],
};

function chainFor(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "neq"]) {
    chain[method] = () => chain;
  }
  chain["update"] = (value: Record<string, unknown>) => {
    if (table === "roof_jobs") state.jobUpdates.push(value);
    return chain;
  };
  chain["insert"] = (value: Record<string, unknown>) => {
    if (table === "crm_activity") state.activityInserts.push(value);
    return chain;
  };
  chain["upsert"] = (value: Record<string, unknown>) => {
    if (table === "crm_company_branding") state.brandingUpserts.push(value);
    return chain;
  };
  chain["maybeSingle"] = async () =>
    table === "crm_company_branding"
      ? { data: { google_review_url: state.reviewUrl }, error: null }
      : { data: null, error: null };
  chain["single"] = chain["maybeSingle"];
  chain["then"] = (resolve: (value: unknown) => void) => resolve({ data: [], error: null });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => chainFor(table) },
}));

const baseJob = {
  id: "job-1",
  company_id: "company-1",
  lead_id: "lead-1",
  title: "Tile Roof Replacement",
  status: "completed",
  review_requested_at: null,
} as unknown as Job & { review_requested_at: string | null };

const lead = {
  id: "lead-1",
  name: "Maria Piega",
  phone: "(305) 555-0134",
  email: "maria@example.com",
  service: "Tile Roofing",
} as unknown as Lead;

function renderRequest(job: Job, roles: string[] = ["admin"]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <RolesContext.Provider value={roles}>
        <ReviewRequest job={job} lead={lead} />
      </RolesContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.reviewUrl = "";
  state.jobUpdates = [];
  state.activityInserts = [];
  state.brandingUpserts = [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("review request on a finished job", () => {
  it("renders nothing before the job is completed", () => {
    const { container } = renderRequest({ ...baseJob, status: "in_progress" } as Job);
    expect(container.textContent).toBe("");
  });

  it("shows the ready request with the homeowner's name, the work and the link", async () => {
    state.reviewUrl = LINK;
    renderRequest(baseJob);
    expect(await screen.findByText(/Hi Maria,/)).toBeTruthy();
    expect(screen.getByText(/your tile roof replacement/)).toBeTruthy();
    expect(screen.getByText(new RegExp(LINK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
    const text = screen.getByRole("link", { name: /Text message/ });
    expect(text.getAttribute("href")).toContain("sms:13055550134");
    const whatsapp = screen.getByRole("link", { name: /WhatsApp/ });
    expect(whatsapp.getAttribute("href")).toContain("https://wa.me/13055550134");
    const email = screen.getByRole("link", { name: /Email draft/ });
    expect(email.getAttribute("href")).toContain("mailto:maria@example.com");
  });

  it("marks the request sent on the job and logs it to the customer activity feed", async () => {
    state.reviewUrl = LINK;
    renderRequest(baseJob);
    await screen.findByText(/Hi Maria,/);
    fireEvent.click(screen.getByRole("button", { name: /Mark as sent/ }));
    await waitFor(() => expect(state.jobUpdates).toHaveLength(1));
    expect(state.jobUpdates[0]).toHaveProperty("review_requested_at");
    await waitFor(() => expect(state.activityInserts).toHaveLength(1));
    expect(state.activityInserts[0]).toMatchObject({
      lead_id: "lead-1",
      company_id: "company-1",
      kind: "review_request",
    });
    expect(String(state.activityInserts[0]?.["body"])).toContain("Tile Roof Replacement");
  });

  it("shows the sent date instead of the send actions once asked", async () => {
    state.reviewUrl = LINK;
    renderRequest({
      ...baseJob,
      review_requested_at: "2026-12-05T15:00:00Z",
    } as Job);
    expect(await screen.findByText(/Review requested on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Mark as sent/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Text message/ })).toBeNull();
  });

  it("asks for the review link (owner only) when the company has not pasted one", async () => {
    state.reviewUrl = "";
    renderRequest(baseJob);
    const input = await screen.findByLabelText("Google review link");
    fireEvent.change(input, { target: { value: LINK } });
    fireEvent.click(screen.getByRole("button", { name: /Save link/ }));
    await waitFor(() => expect(state.brandingUpserts).toHaveLength(1));
    expect(state.brandingUpserts[0]).toMatchObject({
      company_id: "company-1",
      google_review_url: LINK,
    });
    expect(screen.queryByRole("button", { name: /Mark as sent/ })).toBeNull();
  });

  it("lets the owner replace a saved review link", async () => {
    state.reviewUrl = LINK;
    renderRequest(baseJob);
    await screen.findByText(/Hi Maria,/);
    fireEvent.click(screen.getByRole("button", { name: /Edit the saved Google review link/ }));
    const input = (await screen.findByLabelText("Google review link")) as HTMLInputElement;
    expect(input.value).toBe(LINK);
    const NEW_LINK = "https://g.page/r/CorrectedLink9/review";
    fireEvent.change(input, { target: { value: NEW_LINK } });
    fireEvent.click(screen.getByRole("button", { name: /Save link/ }));
    await waitFor(() => expect(state.brandingUpserts).toHaveLength(1));
    expect(state.brandingUpserts[0]).toMatchObject({
      company_id: "company-1",
      google_review_url: NEW_LINK,
    });
  });

  it("does not offer the link form to non-owner roles", async () => {
    state.reviewUrl = "";
    renderRequest(baseJob, ["office"]);
    expect(await screen.findByText(/owner has not added/i)).toBeTruthy();
    expect(screen.queryByLabelText("Google review link")).toBeNull();
  });
});

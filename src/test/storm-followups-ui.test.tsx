import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StormFollowUps } from "@/components/dashboard/StormFollowUps";
import type { Lead } from "@/components/dashboard/data";

// Mutable per-test database state behind the supabase mock.
const state = {
  customers: [] as Record<string, unknown>[],
  properties: [] as Record<string, unknown>[],
  events: [] as Record<string, unknown>[],
  followups: [] as Record<string, unknown>[],
  activityInserts: [] as Record<string, unknown>[],
  followupUpdates: [] as Record<string, unknown>[],
};

function rowsFor(table: string): Record<string, unknown>[] {
  if (table === "crm_customers") return state.customers;
  if (table === "crm_properties") return state.properties;
  if (table === "crm_storm_events") return state.events;
  if (table === "crm_storm_followups") return state.followups;
  return [];
}

function chainFor(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "neq", "limit"]) {
    chain[method] = () => chain;
  }
  chain["insert"] = (value: Record<string, unknown> | Record<string, unknown>[]) => {
    const rows = Array.isArray(value) ? value : [value];
    for (const row of rows) {
      const withId = { id: `${table}-${rowsFor(table).length + 1}`, ...row };
      if (table === "crm_activity") state.activityInserts.push(row);
      else rowsFor(table).push(withId);
      chain["__last"] = withId;
    }
    return chain;
  };
  chain["update"] = (value: Record<string, unknown>) => {
    if (table === "crm_storm_followups") state.followupUpdates.push(value);
    return chain;
  };
  chain["single"] = async () => ({
    data: chain["__last"] ?? rowsFor(table)[0] ?? null,
    error: null,
  });
  chain["maybeSingle"] = chain["single"];
  chain["then"] = (resolve: (value: unknown) => void) =>
    resolve({ data: [...rowsFor(table)], error: null });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => chainFor(table) },
}));

const COMPANY = "company-1";

const maria = {
  id: "cust-1",
  company_id: COMPANY,
  name: "Maria Piega",
  phone: "305-555-0101",
  email: "maria@example.com",
  billing_address: "",
  customer_type: "residential",
  notes: "",
  source_lead_id: "lead-source",
  created_at: "2026-01-01T00:00:00Z",
};

const mariaProperty = {
  id: "prop-1",
  company_id: COMPANY,
  customer_id: "cust-1",
  address: "608 Mendoza Ave, Miami, FL 33177",
  label: "",
  notes: "",
  created_at: "2026-01-01T00:00:00Z",
};

const oldLead = {
  id: "lead-old",
  company_id: COMPANY,
  name: "Old Lead",
  phone: "305-555-0102",
  email: "lead@example.com",
  address: "1200 SW 8th St, Miami, FL 33165",
  service: "Roof replacement",
  message: "",
  source: "website",
  status: "contacted",
  notes: "",
  page: "",
  last_message_at: null,
  qualification: null,
  customer_id: null,
  pipeline_stage: "new",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
} as unknown as Lead;

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StormFollowUps leads={[oldLead]} onOpenLead={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.customers = [maria];
  state.properties = [mariaProperty];
  state.events = [];
  state.followups = [];
  state.activityInserts = [];
  state.followupUpdates = [];
});

afterEach(() => cleanup());

describe("storm follow-ups panel", () => {
  it("creating a storm flags exactly the in-area customer and lead", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /new storm/i }));
    fireEvent.change(screen.getByPlaceholderText("Hurricane Milton"), {
      target: { value: "Hurricane Milton" },
    });
    fireEvent.change(screen.getByPlaceholderText("33177, 33165, 33033"), {
      target: { value: "33177, 33165" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save storm/i }));

    await waitFor(() => expect(state.events).toHaveLength(1));
    expect(state.events[0]).toMatchObject({
      company_id: COMPANY,
      name: "Hurricane Milton",
      zips: ["33177", "33165"],
    });
    await waitFor(() => expect(state.followups).toHaveLength(2));
    const flagged = state.followups.map((f) => f["customer_id"] ?? f["lead_id"]).sort();
    expect(flagged).toEqual(["cust-1", "lead-old"]);
    // The flagged people show in the list, ready to check in.
    expect(await screen.findByText(/Maria Piega/)).toBeTruthy();
    expect(await screen.findByText(/Old Lead/)).toBeTruthy();
  });

  it("storm mode shows the canvassing list and the honest bulk count", async () => {
    state.events = [
      {
        id: "storm-1",
        company_id: COMPANY,
        name: "Hurricane Milton",
        storm_date: "2026-10-09",
        zips: ["33177"],
        created_at: "2026-10-10T00:00:00Z",
      },
    ];
    state.followups = [
      {
        id: "fu-1",
        company_id: COMPANY,
        storm_event_id: "storm-1",
        customer_id: "cust-1",
        lead_id: "lead-source",
        status: "pending",
        channel: "",
        sent_at: null,
        created_at: "2026-10-10T00:00:00Z",
      },
    ];
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /storm mode/i }));
    // No roof drawings in the mock data → no coordinates → the panel
    // says so plainly and still lists Maria in canvassing (ZIP) order.
    expect(await screen.findByText(/No map pins for this storm yet/)).toBeTruthy();
    expect(screen.getByText(/Canvassing list/)).toBeTruthy();
    expect(screen.getByText(/ZIP 33177 order/)).toBeTruthy();
    const bulk = screen.getByRole("button", { name: /email all pending \(1\)/i });
    expect(bulk).toBeTruthy();
    expect((bulk as HTMLButtonElement).disabled).toBe(false);
  });

  it("opens the check-in with the composed message and marks it sent once", async () => {
    state.events = [
      {
        id: "storm-1",
        company_id: COMPANY,
        name: "Hurricane Milton",
        storm_date: "2026-10-09",
        zips: ["33177"],
        created_at: "2026-10-10T00:00:00Z",
      },
    ];
    state.followups = [
      {
        id: "fu-1",
        company_id: COMPANY,
        storm_event_id: "storm-1",
        customer_id: "cust-1",
        lead_id: "lead-source",
        status: "pending",
        channel: "",
        sent_at: null,
        created_at: "2026-10-10T00:00:00Z",
      },
    ];
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /write check-in/i }));
    expect(await screen.findByText(/come take a look at your roof/)).toBeTruthy();
    expect(screen.getByText(/Hurricane Milton came through your area/)).toBeTruthy();
    // The send actions point at the owner's own apps — no WhatsApp, per Fredy's rule.
    expect(screen.queryByText("WhatsApp")).toBeNull();
    const textLink = screen.getByRole("link", { name: /text message/i });
    expect(textLink.getAttribute("href")).toContain("sms:13055550101");
    fireEvent.click(screen.getByRole("button", { name: /mark as sent/i }));
    await waitFor(() => expect(state.followupUpdates).toHaveLength(1));
    expect(state.followupUpdates[0]).toMatchObject({ status: "sent" });
    expect(state.activityInserts).toHaveLength(1);
    expect(state.activityInserts[0]).toMatchObject({
      lead_id: "lead-source",
      kind: "storm_followup",
    });
  });
});

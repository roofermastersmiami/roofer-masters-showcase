import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProposalTemplates } from "@/components/dashboard/ProposalTemplates";
import { MATERIAL_SEEDS } from "@/lib/pricing-templates";
import {
  proposalTemplateSeedFor,
  resolveSeedTemplate,
  type ProposalCatalogEntry,
} from "@/lib/proposal-templates";
import { ASSEMBLY_SEEDS, resolveAssemblySeed } from "@/lib/roof-assemblies";

const catalogEntries: ProposalCatalogEntry[] = MATERIAL_SEEDS.map((seed, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  system: seed.system,
  item: seed.item,
  unit: seed.unit,
  unit_cents: seed.unit_cents,
}));
const catalogRows = catalogEntries.map((entry) => ({
  ...entry,
  category: "materials",
  description: "",
  photo_url: null,
  created_at: "2026-12-04T00:00:00Z",
}));

const metalContent = resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalogEntries);
const baseTemplateRow = {
  id: "tpl-metal",
  company_id: "co-1",
  system: "Metal Roof",
  name: metalContent.name,
  waste_pct: metalContent.waste_pct,
  terms: metalContent.terms,
  sections: metalContent.sections,
  assembly_id: null as string | null,
  created_at: "2026-12-04T00:00:00Z",
  updated_at: "2026-12-04T00:00:00Z",
};
let templateRows: Record<string, unknown>[] = [baseTemplateRow];

const xfrSeed = ASSEMBLY_SEEDS.find((seed) => seed.name === "Metal — Polyglass XFR")!;
const xfrResolved = resolveAssemblySeed(
  xfrSeed,
  catalogEntries.map((entry) => ({ ...entry, description: "" })),
);
const assemblyRows = [
  {
    id: "asm-xfr",
    company_id: "co-1",
    name: xfrSeed.name,
    system: xfrSeed.system,
    description: xfrSeed.description,
    items: xfrResolved.items,
    created_at: "2026-12-04T00:00:00Z",
    updated_at: "2026-12-04T00:00:00Z",
  },
];

const templateInsert = vi.fn(async (_payload: Record<string, unknown>) => ({ error: null }));
const proposalInsertPayloads: Record<string, unknown>[] = [];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: "user-1" } } })),
    },
    from: vi.fn((table: string) => {
      switch (table) {
        case "crm_company_memberships":
          return {
            select: vi.fn(() => ({
              eq: vi.fn(async () => ({
                data: [{ company_id: "co-1", role: "owner" }],
                error: null,
              })),
            })),
          };
        case "proposal_templates":
          return {
            select: vi.fn(() => ({
              eq: vi.fn(async () => ({ data: templateRows, error: null })),
            })),
            insert: templateInsert,
            update: vi.fn(() => ({
              eq: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
            })),
            delete: vi.fn(() => ({
              eq: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
            })),
          };
        case "roof_assemblies":
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                order: vi.fn(() => ({
                  order: vi.fn(async () => ({ data: assemblyRows, error: null })),
                })),
              })),
            })),
            insert: vi.fn(async () => ({ error: null })),
            update: vi.fn(() => ({
              eq: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
            })),
            delete: vi.fn(() => ({
              eq: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
            })),
          };
        case "roof_cost_catalog":
          return {
            select: vi.fn(() => ({
              order: vi.fn(async () => ({ data: catalogRows, error: null })),
            })),
          };
        case "instant_roof_rates":
          return {
            select: vi.fn(async () => ({
              data: [
                { category: "Metal Roof", low_cents: 120000, high_cents: 140000, enabled: true },
                { category: "Shingle Roof", low_cents: 65000, high_cents: 90000, enabled: true },
              ],
              error: null,
            })),
          };
        case "proposals":
          return {
            insert: vi.fn((payload: Record<string, unknown>) => {
              proposalInsertPayloads.push(payload);
              return {
                select: vi.fn(() => ({
                  single: vi.fn(async () => ({ data: { id: "proposal-1" }, error: null })),
                })),
              };
            }),
          };
        default:
          throw new Error(`Unexpected table ${table}`);
      }
    }),
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn(async () => ({ error: null })),
        remove: vi.fn(async () => ({ data: [], error: null })),
      })),
    },
  },
}));

function renderView() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ProposalTemplates leads={[]} onProposalCreated={() => {}} />
    </QueryClientProvider>,
  );
}

// jsdom does not implement window.confirm; the template flows use it
// (delete, and the unfilled-placeholder warning before creating a
// proposal). Default to "confirmed"; the decline path has its own test.
const confirmSpy = vi.fn(() => true);
beforeEach(() => {
  confirmSpy.mockReset();
  confirmSpy.mockReturnValue(true);
  vi.stubGlobal("confirm", confirmSpy);
});

afterEach(() => {
  cleanup();
  templateInsert.mockClear();
  proposalInsertPayloads.length = 0;
  templateRows = [baseTemplateRow];
  vi.unstubAllGlobals();
});

describe("ProposalTemplates", () => {
  it("shows the five system tabs and the metal template editor", async () => {
    renderView();
    for (const label of ["Metal", "Tile", "Shingle", "TPO", "Flat"])
      expect(await screen.findByRole("tab", { name: new RegExp(label) })).toBeTruthy();
    expect(await screen.findByDisplayValue("Metal Roof — standard replacement")).toBeTruthy();
    expect(screen.getByDisplayValue("Removal & deck preparation")).toBeTruthy();
    expect(screen.getByDisplayValue("Standing-seam metal roof")).toBeTruthy();
    expect(screen.getByDisplayValue(/Workmanship warranty — edit/)).toBeTruthy();
  }, 60000);

  it("offers and creates a starter template for a system that has none", async () => {
    renderView();
    const shingleTab = await screen.findByRole("tab", { name: /Shingle/ });
    fireEvent.mouseDown(shingleTab);
    const createButton = await screen.findByRole("button", { name: /Create starter template/ });
    fireEvent.click(createButton);
    await waitFor(() => expect(templateInsert).toHaveBeenCalledTimes(1));
    const payload = templateInsert.mock.calls[0]?.[0] as unknown as {
      system: string;
      sections: { title: string; items: { catalog_id: string | null }[] }[];
    };
    expect(payload.system).toBe("Shingle Roof");
    const underlayment = payload.sections.find((s) => s.title === "Underlayment");
    expect(underlayment?.items.length).toBe(4);
    expect(underlayment?.items.every((i) => i.catalog_id)).toBe(true);
  });

  it("creates a priced proposal draft from the template and a measurement", async () => {
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /New proposal from template/ }));
    fireEvent.change(await screen.findByLabelText("Roof area (sq ft)"), {
      target: { value: "2000" },
    });
    fireEvent.change(screen.getByLabelText("Eaves (LF)"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("Rakes (LF)"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("Ridge (LF)"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Valleys (LF)"), { target: { value: "30" } });
    // Preview prices the whole template from the catalog.
    expect(await screen.findByText(/Standing seam metal panels — 22 square/)).toBeTruthy();
    expect(screen.getByText(/Polystick XFR Underlayment \(1.5 Sq\) — 15 roll/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Create proposal draft/ }));
    await waitFor(() => expect(proposalInsertPayloads.length).toBe(1));
    const payload = proposalInsertPayloads[0]!;
    expect(payload["category"]).toBe("Metal Roof");
    expect(payload["is_template"]).toBe(false);
    expect(payload["company_id"]).toBe("co-1");
    // Midpoint of the live metal range: 20 squares × $1,300 = $26,000.
    expect(payload["amount"]).toBe(26000);
    expect(String(payload["scope"])).toContain("Standing seam metal panels — 22 square");
    expect(String(payload["scope"])).not.toContain("$");
    // Full priced-preview flow renders the whole template editor first;
    // under full-suite jsdom load this legitimately exceeds the 5s default.
  }, 60000);

  it("keeps a detachable structure out of the proposal total, as its own section", async () => {
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /New proposal from template/ }));
    fireEvent.change(await screen.findByLabelText("Roof area (sq ft)"), {
      target: { value: "2000" },
    });
    fireEvent.change(screen.getByLabelText("Eaves (LF)"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("Rakes (LF)"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("Ridge (LF)"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Valleys (LF)"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: /Add structure/ }));
    fireEvent.change(await screen.findByLabelText("Structure"), {
      target: { value: "Patio cover" },
    });
    fireEvent.change(screen.getByLabelText("Area (sq ft)"), { target: { value: "159" } });
    // The structure previews as its own detachable section with a
    // separate subtotal (1.59 squares × $1,300 midpoint = $2,067).
    expect(await screen.findByText("Patio cover — detachable structure")).toBeTruthy();
    expect(screen.getByText(/Separate subtotal: \$2,067\.00/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Create proposal draft/ }));
    await waitFor(() => expect(proposalInsertPayloads.length).toBe(1));
    const payload = proposalInsertPayloads[0]!;
    // The saved total is still the main house only: 20 × $1,300.
    expect(payload["amount"]).toBe(26000);
    expect(String(payload["scope"])).toContain("Patio cover — detachable structure");
    expect(String(payload["scope"])).toContain("NOT included in the proposal total");
    expect(String(payload["scope"])).not.toContain("$");
  }, 60000);

  it("does not create the proposal when the placeholder warning is declined", async () => {
    confirmSpy.mockReturnValue(false);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /New proposal from template/ }));
    fireEvent.change(await screen.findByLabelText("Roof area (sq ft)"), {
      target: { value: "2000" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create proposal draft/ }));
    // The seed template still carries "[… — edit]" placeholders, so the
    // warning must fire and declining it must abort the insert.
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(String(confirmSpy.mock.calls[0]?.[0])).toMatch(/unfilled template placeholders/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(proposalInsertPayloads.length).toBe(0);
  }, 60000);

  it("shows the linked assembly's stack read-only in the template editor", async () => {
    templateRows = [{ ...baseTemplateRow, assembly_id: "asm-xfr" }];
    renderView();
    // The picker is set to the linked assembly and its stack is shown
    // read-only with the route to the assemblies editor.
    const picker = (await screen.findByLabelText(
      "Roof assembly (material stack)",
    )) as HTMLSelectElement;
    await waitFor(() => expect(picker.value).toBe("asm-xfr"));
    expect(
      await screen.findByText(/Material stack from the assembly — read-only here/),
    ).toBeTruthy();
    expect(screen.getByText(/Polystick XFR Underlayment \(1\.5 Sq\) \(roll\)/)).toBeTruthy();
    // Full editor render under jsdom load legitimately exceeds the 5s default.
  }, 60000);

  it("prices a proposal from the linked assembly's stack, not the template's own lines", async () => {
    templateRows = [{ ...baseTemplateRow, assembly_id: "asm-xfr" }];
    renderView();
    // Creating from the linked template resolves the assembly's stack:
    // the preview carries the assembly materials section, and the
    // assembly's fixed-4 sealant replaces the template's per-square line.
    // Queries are scoped to the dialog — the editor behind it renders
    // hundreds of catalog options, and screen-wide role queries over
    // that tree are what make this flow slow under jsdom load.
    fireEvent.click(await screen.findByRole("button", { name: /New proposal from template/ }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(/linked to the/)).toBeTruthy();
    fireEvent.change(await dialog.findByLabelText("Roof area (sq ft)"), {
      target: { value: "2000" },
    });
    fireEvent.change(dialog.getByLabelText("Eaves (LF)"), { target: { value: "100" } });
    fireEvent.change(dialog.getByLabelText("Rakes (LF)"), { target: { value: "60" } });
    fireEvent.change(dialog.getByLabelText("Ridge (LF)"), { target: { value: "40" } });
    fireEvent.change(dialog.getByLabelText("Valleys (LF)"), { target: { value: "30" } });
    expect(await dialog.findByText("Materials — Metal — Polyglass XFR")).toBeTruthy();
    expect(dialog.getByText(/Polyurethane Roof Sealant Tubes — 4 tube/)).toBeTruthy();
    expect(dialog.queryByText(/Polyurethane Roof Sealant Tubes — 5 tube/)).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: /Create proposal draft/ }));
    await waitFor(() => expect(proposalInsertPayloads.length).toBe(1));
    const payload = proposalInsertPayloads[0]!;
    expect(String(payload["scope"])).toContain("Materials — Metal — Polyglass XFR");
    expect(String(payload["scope"])).toContain("Polyurethane Roof Sealant Tubes — 4 tube");
    // Editor render + the full dialog flow on top of the linked fill;
    // the heaviest flow in this file, so it gets the longest budget.
  }, 120000);
});

import { describe, expect, it } from "vitest";
import { MATERIAL_SEEDS } from "@/lib/pricing-templates";
import {
  ASSEMBLY_SEEDS,
  resolveAssemblySeed,
  type AssemblyCatalogEntry,
} from "@/lib/roof-assemblies";
import {
  PROPOSAL_TEMPLATE_SEEDS,
  fillProposalFromTemplate,
  findUnresolvedPlaceholders,
  proposalTemplateContentSchema,
  proposalTemplateSeedFor,
  resolveSeedTemplate,
  type ProposalCatalogEntry,
  type ProposalMeasurement,
  type ProposalTemplateContent,
} from "@/lib/proposal-templates";

/** Fixture catalog built from the same MATERIAL_SEEDS migration 0071
 *  used, so a renamed catalog item breaks these tests instead of
 *  silently breaking the proposal seeds. */
const catalog: ProposalCatalogEntry[] = MATERIAL_SEEDS.map((seed, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  system: seed.system,
  item: seed.item,
  unit: seed.unit,
  unit_cents: seed.unit_cents,
}));

const measurement: ProposalMeasurement = {
  area_sqft: 2000,
  pitch: 5,
  facet_count: 2,
  pipes: 4,
  edges: { eave_lf: 100, rake_lf: 60, ridge_lf: 40, hip_lf: 0, valley_lf: 30 },
};

const LIVE_RATES = {
  "Metal Roof": { low_cents: 120000, high_cents: 140000 },
  "Tile Roof": { low_cents: 100000, high_cents: 130000 },
  "Shingle Roof": { low_cents: 65000, high_cents: 90000 },
  TPO: { low_cents: 150000, high_cents: 170000 },
  "Flat Roof": { low_cents: 75000, high_cents: 80000 },
} as const;

function fill(system: keyof typeof LIVE_RATES, overrides?: Partial<ProposalMeasurement>) {
  const template = resolveSeedTemplate(proposalTemplateSeedFor(system), catalog);
  return fillProposalFromTemplate({
    system,
    template,
    catalog,
    measurement: {
      ...measurement,
      ...overrides,
      edges: { ...measurement.edges, ...(overrides?.edges ?? {}) },
    },
    rate: LIVE_RATES[system],
  });
}

function lineFor(filled: ReturnType<typeof fill>, itemName: string) {
  for (const section of filled.sections) {
    const line = section.lines.find((l) => l.item === itemName);
    if (line) return line;
  }
  return undefined;
}

describe("proposal template seeds", () => {
  it("covers all five roof systems", () => {
    expect(PROPOSAL_TEMPLATE_SEEDS.map((s) => s.system).sort()).toEqual(
      ["Flat Roof", "Metal Roof", "Shingle Roof", "TPO", "Tile Roof"].sort(),
    );
  });

  it("references only catalog materials that exist for the same system", () => {
    for (const seed of PROPOSAL_TEMPLATE_SEEDS)
      for (const section of seed.sections)
        for (const item of section.items)
          expect(
            MATERIAL_SEEDS.some((m) => m.system === seed.system && m.item === item.item),
            `${seed.system} seed references missing catalog item "${item.item}"`,
          ).toBe(true);
  });

  it("resolves every seed item to a live catalog id and validates as stored content", () => {
    for (const seed of PROPOSAL_TEMPLATE_SEEDS) {
      const content = resolveSeedTemplate(seed, catalog);
      expect(() => proposalTemplateContentSchema.parse(content)).not.toThrow();
      for (const section of content.sections)
        for (const item of section.items) expect(item.catalog_id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("keeps warranty and credential language as editable placeholders only", () => {
    for (const seed of PROPOSAL_TEMPLATE_SEEDS) {
      expect(seed.terms).toContain("[Workmanship warranty — edit");
      expect(seed.terms.toLowerCase()).not.toContain("licensed");
      expect(seed.terms.toLowerCase()).not.toContain("insured");
      for (const section of seed.sections) {
        expect(section.body.toLowerCase()).not.toContain("licensed");
        expect(section.body.toLowerCase()).not.toContain("insured");
      }
    }
  });
});

describe("fillProposalFromTemplate — metal", () => {
  const filled = fill("Metal Roof");

  it("computes per-square quantities with waste on covering materials", () => {
    // XFR net coverage is 1.5 squares per roll (Polyglass PDS net figure,
    // confirmed by the owner's field use), so the ordering factor is
    // 1 / 1.5 = 0.6667 rolls/square:
    // 20 squares × 0.6667 rolls/square × 1.10 waste = 14.667 → 15 rolls
    expect(lineFor(filled, "Polystick XFR Underlayment (1.5 Sq)")).toMatchObject({
      qty: 15,
      unit_cents: 18900,
      line_cents: 283500,
    });
    // Panels are priced per square: 20 × 1.10 = 22 squares, no round-up
    expect(lineFor(filled, "Standing seam metal panels")).toMatchObject({
      qty: 22,
      line_cents: 1045000,
    });
  });

  it("computes edge, pipe and fixed-style quantities without waste", () => {
    // perimeter = 100 + 60 = 160 LF × 0.1 = 16 sticks
    expect(lineFor(filled, "Metal roof perimeter and transition trim")?.qty).toBe(16);
    expect(lineFor(filled, '26ga 3"x3" HVHZ Drip Edge (10ft)')?.qty).toBe(16);
    // valley 30 LF × 0.1 = 3 sticks
    expect(lineFor(filled, '16" W-Valley Metal Flashing (10ft)')?.qty).toBe(3);
    // 4 pipes × 1
    expect(lineFor(filled, "Lead / Bullet Pipe Flashing Boots")?.qty).toBe(4);
    // 20 squares × 0.25 = 5 tubes
    expect(lineFor(filled, "Polyurethane Roof Sealant Tubes")?.qty).toBe(5);
  });

  it("totals the materials build-up and cross-checks the installed rate range", () => {
    // Materials build-up, line by line (cents), with XFR at net coverage:
    //   XFR underlayment   15 rolls × 18,900  =   283,500
    //   Metal panels       22 squares × 47,500 = 1,045,000
    //   Panel fasteners     2 boxes × 9,500   =    19,000
    //   Trim               16 sticks × 2,800  =    44,800
    //   Drip edge          16 sticks × 1,400  =    22,400
    //   Valley metal        3 sticks × 2,200  =     6,600
    //   Pipe boots          4 × 1,800         =     7,200
    //   Sealant             5 tubes × 900     =     4,500
    //   Total materials                         1,433,000  ($14,330)
    // (Before the net-coverage fix this total was $13,574 — XFR was
    // under-ordered at 11 rolls instead of 15.)
    expect(filled.materials_cents).toBe(1433000);
    expect(filled.rate_range_cents).toEqual({ low: 2400000, high: 2800000 });
    expect(filled.suggested_total_cents).toBe(2600000);
    expect(filled.amount_cents).toBe(2600000);
    expect(filled.rate_check.materials_exceed_installed_high).toBe(false);
    // 1,433,000 / 2,800,000 = 51.2%
    expect(filled.rate_check.materials_share_of_installed_high_pct).toBe(51.2);
    expect(filled.rate_check.warnings).toEqual([]);
    expect(filled.missing_items).toEqual([]);
  });

  it("renders customer scope with quantities and no prices", () => {
    expect(filled.scope_text).toContain("Roof measurement: 2,000 sq ft (20 squares)");
    expect(filled.scope_text).toContain("Standing seam metal panels — 22 square");
    expect(filled.scope_text).toContain("Polystick XFR Underlayment (1.5 Sq) — 15 roll");
    expect(filled.scope_text).not.toContain("$");
    expect(filled.terms_text).toContain("Payment schedule");
  });

  it("quantifies the VersaShield + felt alternative assembly without pricing it in", () => {
    // Assembly choice, not both: the alternative lines never join the
    // priced sections or the customer scope (the $14,330 total above is
    // the XFR assembly alone), but their quantities are computed so the
    // other assembly's take-off is visible.
    expect(lineFor(filled, "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)")).toBeUndefined();
    expect(lineFor(filled, "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)")).toBeUndefined();
    expect(filled.scope_text).not.toContain("VersaShield");
    const felt = filled.alternatives.find(
      (l) => l.item === "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
    );
    // 20 squares × 0.5 rolls/square × 1.10 waste = 11 rolls
    expect(felt).toMatchObject({ qty: 11, unit_cents: 3900, line_cents: 42900 });
    const shield = filled.alternatives.find(
      (l) => l.item === "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
    );
    // VersaShield nets ≈3.17 squares/roll after the 4-in laps its NOA
    // requires: 20 × 0.3158 × 1.10 = 6.9476 → 7 rolls
    expect(shield).toMatchObject({ qty: 7, unit_cents: 20500, line_cents: 143500 });
  });

  it("honours a template waste override", () => {
    const template = resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalog);
    template.waste_pct = 0;
    const noWaste = fillProposalFromTemplate({
      system: "Metal Roof",
      template,
      catalog,
      measurement,
      rate: LIVE_RATES["Metal Roof"],
    });
    // 20 squares × 0.6667 rolls/square, no waste = 13.334 → 14 rolls
    expect(lineFor(noWaste, "Polystick XFR Underlayment (1.5 Sq)")?.qty).toBe(14);
    expect(lineFor(noWaste, "Standing seam metal panels")?.qty).toBe(20);
  });
});

describe("fillProposalFromTemplate — other systems", () => {
  it("shingle: bundles, caps and ridge vent math", () => {
    const filled = fill("Shingle Roof", {
      edges: { eave_lf: 100, rake_lf: 50, ridge_lf: 45, hip_lf: 15, valley_lf: 20 },
      pipes: 3,
    });
    // 20 × 3 bundles × 1.10 = 66
    expect(lineFor(filled, "Architectural Shingles (HVHZ Rated)")?.qty).toBe(66);
    // ridge + hips = 60 LF × 0.0303 = 1.82 → 2 bundles
    expect(lineFor(filled, "Hip & Ridge Cap Shingles")?.qty).toBe(2);
    // ridge 45 LF × 0.25 = 11.25 → 12 pieces
    expect(lineFor(filled, "Ridge vent (4 ft)")?.qty).toBe(12);
  });

  it("drops lines whose measured quantity is zero", () => {
    const filled = fill("Shingle Roof", {
      edges: { eave_lf: 100, rake_lf: 50, ridge_lf: 45, hip_lf: 15, valley_lf: 0 },
    });
    expect(lineFor(filled, '16" W-Valley Metal Flashing (10ft)')).toBeUndefined();
  });

  it("tile: field tiles by the piece with waste", () => {
    const filled = fill("Tile Roof", {
      edges: { eave_lf: 100, rake_lf: 60, ridge_lf: 40, hip_lf: 20, valley_lf: 30 },
    });
    // 20 × 92 × 1.10 = 2,024 pieces
    expect(lineFor(filled, "Concrete Roof Field Tiles")).toMatchObject({
      qty: 2024,
      line_cents: 354200,
    });
    // ridge + hips = 60 LF × 1 × 1.10 = 66 pieces
    expect(lineFor(filled, "Barrel / Rake Ridge Tiles")?.qty).toBe(66);
  });

  it("TPO: membrane rolls and insulation boards round up", () => {
    const filled = fill("TPO");
    // Membrane nets 9.5 squares/roll after 6-in seam laps:
    // 20 × 0.1053 × 1.10 = 2.3166 → 3 rolls
    expect(lineFor(filled, "TPO membrane (10x100 ft roll)")?.qty).toBe(3);
    // 20 × 3.125 × 1.10 = 68.75 → 69 boards
    expect(lineFor(filled, "Insulation board (4x8 ft)")?.qty).toBe(69);
  });

  it("flat: base and cap sheet rolls from net coverage", () => {
    const filled = fill("Flat Roof");
    // Base sheet nets ≈1.48 squares/roll: 20 × 0.6775 × 1.10 = 14.905 → 15 rolls
    expect(lineFor(filled, "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)")?.qty).toBe(15);
    // Cap sheet nets 0.98 square/roll: 20 × 1.0204 × 1.10 = 22.4488 → 23 rolls
    expect(lineFor(filled, "SBS Granulated Torch Cap Sheet (1 Sq)")?.qty).toBe(23);
  });
});

describe("fillProposalFromTemplate — linked assembly (migration 0088)", () => {
  const assemblyCatalog: AssemblyCatalogEntry[] = catalog.map((entry) => ({
    ...entry,
    description: "",
  }));
  const xfrSeed = ASSEMBLY_SEEDS.find((seed) => seed.name === "Metal — Polyglass XFR")!;
  const resolved = resolveAssemblySeed(xfrSeed, assemblyCatalog);
  const assembly = { name: xfrSeed.name, items: resolved.items };
  const metalTemplate = () => resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalog);
  const fillLinked = (asm: typeof assembly) =>
    fillProposalFromTemplate({
      system: "Metal Roof",
      template: metalTemplate(),
      catalog,
      measurement,
      rate: LIVE_RATES["Metal Roof"],
      assembly: asm,
    });

  it("resolves the seeded XFR assembly against the catalog with nothing missing", () => {
    expect(resolved.missing).toEqual([]);
    expect(resolved.items).toHaveLength(8);
  });

  it("prices the assembly stack as the materials section — hand-computed", () => {
    const filled = fillLinked(assembly);
    // The XFR assembly alone on the standard measurement (20 squares,
    // 10% waste, perimeter 160 LF, eaves 100, valleys 30, 4 pipes):
    //   XFR underlayment  15 rolls × 18,900  =   283,500  (20 × 0.6667 × 1.10 → 15)
    //   Metal panels      22 squares × 47,500 = 1,045,000  (per-square unit, no round-up)
    //   Trim              16 sticks × 2,800  =    44,800  (160 LF perimeter × 0.1)
    //   Drip edge         10 sticks × 1,400  =    14,000  (100 LF EAVES × 0.1 — the
    //                                                        assembly reads eaves only)
    //   Valley metal       3 sticks × 2,200  =     6,600
    //   Panel fasteners    1 box × 9,500     =     9,500  (20 × 0.05)
    //   Pipe boots         4 × 1,800         =     7,200
    //   Sealant            4 tubes × 900     =     3,600  (the assembly's FIXED 4)
    //   Total materials                        1,414,200  ($14,142)
    expect(filled.assembly).toEqual({ name: "Metal — Polyglass XFR" });
    expect(filled.materials_cents).toBe(1414200);
    const stack = filled.sections.find((section) => section.id === "assembly-materials");
    expect(stack?.title).toBe("Materials — Metal — Polyglass XFR");
    expect(stack?.lines).toHaveLength(8);
    // The assembly's fixed-4 sealant line wins; the template's own
    // per-square sealant line (which alone would be 5 tubes) is not priced.
    expect(lineFor(filled, "Polyurethane Roof Sealant Tubes")?.qty).toBe(4);
    expect(lineFor(filled, "Polystick XFR Underlayment (1.5 Sq)")).toMatchObject({
      qty: 15,
      line_cents: 283500,
    });
    expect(filled.scope_text).toContain("Materials — Metal — Polyglass XFR");
    expect(filled.scope_text).toContain("Polystick XFR Underlayment (1.5 Sq) — 15 roll");
    expect(filled.missing_items).toEqual([]);
  });

  it("matches the total the same items produce as a plain template — the chain adds no math", () => {
    const bare: ProposalTemplateContent = {
      name: "Assembly items only",
      waste_pct: 10,
      terms: "",
      sections: [
        {
          id: "stack",
          title: "Stack",
          body: "",
          items: resolved.items.map((item) => ({ ...item, optional: false })),
        },
      ],
    };
    const alone = fillProposalFromTemplate({
      system: "Metal Roof",
      template: bare,
      catalog,
      measurement,
      rate: LIVE_RATES["Metal Roof"],
    });
    expect(alone.assembly).toBeNull();
    expect(fillLinked(assembly).materials_cents).toBe(alone.materials_cents);
  });

  it("reports the template's own priced lines as superseded instead of pricing both stacks", () => {
    const filled = fillLinked(assembly);
    // The metal seed template carries 8 priced lines of its own plus the
    // felt/VersaShield alternatives; linked, none of them are priced or
    // quantified — the warning says so, with the count.
    expect(filled.alternatives).toEqual([]);
    expect(
      filled.rate_check.warnings.some((w) =>
        w.includes("8 material lines in the template's own sections were not priced"),
      ),
    ).toBe(true);
  });

  it("an assembly edit flows into the next fill — the chain is live, not a copy", () => {
    const edited = {
      name: assembly.name,
      items: resolved.items.map((item, index) =>
        index === 0 ? { ...item, qty_factor: 1.3334 } : item,
      ),
    };
    const filled = fillLinked(edited);
    // XFR at the doubled factor: 20 × 1.3334 × 1.10 = 29.3348 → 30 rolls
    // × 18,900 = 567,000; total 1,414,200 − 283,500 + 567,000 = 1,697,700.
    expect(lineFor(filled, "Polystick XFR Underlayment (1.5 Sq)")).toMatchObject({
      qty: 30,
      line_cents: 567000,
    });
    expect(filled.materials_cents).toBe(1697700);
  });
});

describe("fillProposalFromTemplate — guards", () => {
  it("skips and reports items whose catalog row is gone", () => {
    const template = resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalog);
    template.sections[1]!.items[0]!.catalog_id = "00000000-0000-4000-8000-999999999999";
    const filled = fillProposalFromTemplate({
      system: "Metal Roof",
      template,
      catalog,
      measurement,
      rate: LIVE_RATES["Metal Roof"],
    });
    expect(filled.missing_items).toEqual(["underlayment-1"]);
    expect(lineFor(filled, "Polystick XFR Underlayment (1.5 Sq)")).toBeUndefined();
    expect(filled.rate_check.warnings.some((w) => w.includes("no longer exists"))).toBe(true);
  });

  it("falls back to the materials total and warns when no rate is enabled", () => {
    const template = resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalog);
    const filled = fillProposalFromTemplate({
      system: "Metal Roof",
      template,
      catalog,
      measurement,
      rate: null,
    });
    expect(filled.rate_range_cents).toBeNull();
    expect(filled.suggested_total_cents).toBe(filled.materials_cents);
    expect(filled.rate_check.materials_exceed_installed_high).toBeNull();
    expect(filled.rate_check.warnings.some((w) => w.includes("No enabled installed rate"))).toBe(
      true,
    );
  });

  it("flags a materials build-up that exceeds the installed high end", () => {
    const template = resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalog);
    const filled = fillProposalFromTemplate({
      system: "Metal Roof",
      template,
      catalog,
      measurement,
      rate: { low_cents: 100, high_cents: 200 },
    });
    expect(filled.rate_check.materials_exceed_installed_high).toBe(true);
    expect(filled.rate_check.warnings.some((w) => w.includes("higher than the top"))).toBe(true);
  });
});

describe("findUnresolvedPlaceholders", () => {
  it("finds the bracketed edit placeholders the seeds leave behind", () => {
    const text =
      "Deposit: [deposit amount or percentage — edit] due on signing. Warranty: [Workmanship warranty — edit: describe it].";
    expect(findUnresolvedPlaceholders(text)).toEqual([
      "[deposit amount or percentage — edit]",
      "[Workmanship warranty — edit: describe it]",
    ]);
  });

  it("returns nothing for finished text, including words like credit", () => {
    expect(
      findUnresolvedPlaceholders("Deposit of $5,000 due on signing. We accept credit cards."),
    ).toEqual([]);
  });

  it("dedupes repeats", () => {
    expect(findUnresolvedPlaceholders("[edit] and [edit] again")).toEqual(["[edit]"]);
  });

  it("every seed template still carries placeholders for the roofer to fill", () => {
    for (const seed of PROPOSAL_TEMPLATE_SEEDS) {
      const text = `${seed.sections.map((s) => s.body).join("\n")}\n${seed.terms}`;
      expect(findUnresolvedPlaceholders(text).length).toBeGreaterThan(0);
    }
  });
});

describe("fillProposalFromTemplate — detachable structures (Fredy's scope rule)", () => {
  const withDetachable = fill("Metal Roof", {
    detachable_sections: [{ label: "Patio cover", area_sqft: 159 }],
  });

  it("emits the detachable structure as its own section with its own subtotal", () => {
    // 159 sq ft = 1.59 squares × the metal midpoint $1,300/square,
    // rounded to the nearest $100 like the main suggested total.
    expect(withDetachable.detachable_sections).toEqual([
      { label: "Patio cover", area_sqft: 159, squares: 1.59, subtotal_cents: 206700 },
    ]);
    expect(withDetachable.detachable_total_cents).toBe(206700);
    const section = withDetachable.sections.find((s) => s.detachable);
    expect(section?.title).toBe("Patio cover — detachable structure");
    expect(section?.subtotal_cents).toBe(206700);
    expect(section?.lines).toEqual([]);
  });

  it("keeps the detachable subtotal OUT of the main-house totals", () => {
    const plain = fill("Metal Roof");
    expect(withDetachable.materials_cents).toBe(plain.materials_cents);
    expect(withDetachable.suggested_total_cents).toBe(plain.suggested_total_cents);
    expect(withDetachable.amount_cents).toBe(plain.amount_cents);
    expect(withDetachable.rate_range_cents).toEqual(plain.rate_range_cents);
  });

  it("flags the split in the scope text and the warnings — never silent", () => {
    expect(withDetachable.scope_text).toContain("main house only");
    expect(withDetachable.scope_text).toContain("Patio cover — detachable structure");
    expect(withDetachable.scope_text).toContain("NOT included in the proposal total");
    expect(withDetachable.scope_text).not.toContain("$");
    expect(
      withDetachable.rate_check.warnings.some((w) => w.includes("detachable structure")),
    ).toBe(true);
  });

  it("sums multiple detachable sections into the detachable total", () => {
    const filled = fill("Metal Roof", {
      detachable_sections: [
        { label: "Patio cover", area_sqft: 159 },
        { label: "Shed", area_sqft: 100 },
      ],
    });
    expect(filled.detachable_sections).toHaveLength(2);
    // 1.59 sq × $1,300 → $2,067 → $2,100 rounded; 1.00 sq × $1,300 → $1,300.
    expect(filled.detachable_total_cents).toBe(206700 + 130000);
  });

  it("without a rate the structure is still listed, unpriced, never dropped", () => {
    const template = resolveSeedTemplate(proposalTemplateSeedFor("Metal Roof"), catalog);
    const filled = fillProposalFromTemplate({
      system: "Metal Roof",
      template,
      catalog,
      measurement: {
        ...measurement,
        detachable_sections: [{ label: "Patio cover", area_sqft: 159 }],
      },
      rate: null,
    });
    expect(filled.detachable_sections).toEqual([
      { label: "Patio cover", area_sqft: 159, squares: 1.59, subtotal_cents: null },
    ]);
    expect(filled.detachable_total_cents).toBeNull();
    expect(filled.sections.some((s) => s.detachable)).toBe(true);
  });

  it("ignores blank labels and zero-area rows, and defaults to no detachables", () => {
    const filled = fill("Metal Roof", {
      detachable_sections: [
        { label: "  ", area_sqft: 100 },
        { label: "Shed", area_sqft: 0 },
      ],
    });
    expect(filled.detachable_sections).toEqual([]);
    expect(filled.detachable_total_cents).toBeNull();
    const plain = fill("Metal Roof");
    expect(plain.detachable_sections).toEqual([]);
    expect(plain.sections.some((s) => s.detachable)).toBe(false);
  });
});

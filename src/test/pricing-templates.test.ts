import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOF_TYPES, instantRange } from "@/lib/instant-estimate-schema";
import { findCatalogPrice } from "@/lib/advanced-estimate";
import { materialOrder, type RoofReport } from "@/lib/material-order";
import {
  MATERIAL_SEEDS,
  SUGGESTED_RATES,
  WASTE_SCENARIOS,
  materialSeedsFor,
  templatePhotoPath,
} from "@/lib/pricing-templates";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0071_pricing_materials_templates.sql"),
  "utf8",
);
const migration0073 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0073_catalog_underlayment_expansion.sql"),
  "utf8",
);
const migration0075 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0075_catalog_extras.sql"),
  "utf8",
);
const migration0076 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0076_catalog_tamko_completeness.sql"),
  "utf8",
);
const migration0077 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0077_xfr_catalog_rename.sql"),
  "utf8",
);
const migration0078 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0078_net_coverage_factors.sql"),
  "utf8",
);
const migration0080 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0080_xfr_net_coverage_rename.sql"),
  "utf8",
);
const migration0081 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0081_catalog_candidates.sql"),
  "utf8",
);
const migration0082 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0082_catalog_hotmop_singleply_coatings.sql"),
  "utf8",
);
const migration0083 = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0083_catalog_round4.sql"),
  "utf8",
);
// Catalog seeds live in 0071 (the original stacks), 0073 (the
// underlayment expansion), 0075 (the owner-approved extras), 0076
// (TAMKO + brand completeness), 0081 (the owner-approved candidate
// list), 0082 (hot-mop, tapered, single-ply and coatings) and 0083
// (round-4 membrane variants, waterproofing sweep and gap hunt); 0077
// renames the 0071-seeded XFR row to its product name, and 0080
// corrects that name to the roll's true net coverage (1.5 squares).
// Together they must cover MATERIAL_SEEDS.
const catalogSeedMigrations = `${migration}\n${migration0073}\n${migration0075}\n${migration0076}\n${migration0077}\n${migration0080}\n${migration0081}\n${migration0082}\n${migration0083}`;
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const sqlQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;

const estimateInput = {
  sqft: 2000,
  county: "Miami-Dade",
  timeline: "Planning",
  owner: true,
  language: "en",
} as const;

describe("pricing templates — suggested rates drive the instant estimator", () => {
  it("reproduces the live 2026-11-29 estimator test for metal (2,000 sq ft)", () => {
    const rate = { category: "Metal Roof", ...SUGGESTED_RATES["Metal Roof"], enabled: true };
    expect(instantRange({ ...estimateInput, category: "Metal Roof" }, rate)).toEqual({
      low: 2400000,
      high: 2800000,
    });
  });

  it("produces a positive range for every roof type", () => {
    for (const category of ROOF_TYPES) {
      const rate = { category, ...SUGGESTED_RATES[category], enabled: true };
      const range = instantRange({ ...estimateInput, category }, rate);
      expect(range, category).not.toBeNull();
      expect(range!.low).toBeGreaterThan(0);
      expect(range!.high).toBeGreaterThan(range!.low);
    }
  });

  it("uses the edited template value, not a hard-coded one", () => {
    const before = { category: "Metal Roof", ...SUGGESTED_RATES["Metal Roof"], enabled: true };
    const edited = { ...before, low_cents: 100000, high_cents: 110000 };
    expect(instantRange({ ...estimateInput, category: "Metal Roof" }, edited)).toEqual({
      low: 2000000,
      high: 2200000,
    });
    expect(
      instantRange({ ...estimateInput, category: "Metal Roof" }, { ...edited, enabled: false }),
    ).toBeNull();
  });
});

describe("materials templates — measured import auto-prices from the seeds", () => {
  const base = {
    area_sqft: 2400,
    ridge_lf: 60,
    hips_lf: 40,
    valleys_lf: 30,
    eaves_lf: 120,
    rakes_lf: 60,
    pipes: 4,
    dominant_pitch: 5,
  } satisfies Partial<RoofReport>;
  const reports: Record<(typeof ROOF_TYPES)[number], RoofReport> = {
    "Metal Roof": {
      ...base,
      roof_type: "Metal Roof",
      metal_plane_runs: [{ eaveLengthFt: 60, panelRunFt: 20 }],
      metal_config: {
        panelCoverageIn: 16,
        underlaymentCoverageSqFtPerRoll: 200,
        fastenersPerPanel: 20,
        fastenersPerBox: 500,
        trimStickLengthFt: 10,
      },
    },
    "Tile Roof": { ...base, roof_type: "Tile Roof" },
    "Shingle Roof": { ...base, roof_type: "Shingle Roof" },
    TPO: { ...base, roof_type: "TPO" },
    "Flat Roof": { ...base, roof_type: "Flat Roof", flat_installation_method: "torch" },
  };

  it("prices every measured material line for every roof type", () => {
    for (const system of ROOF_TYPES) {
      const lines = materialOrder(reports[system]).filter(
        (line) => line.qty > 0 && !line.item.startsWith("Architectural metal panels — Plane"),
      );
      expect(lines.length, system).toBeGreaterThan(4);
      for (const line of lines) {
        const price = findCatalogPrice(MATERIAL_SEEDS, system, line.item);
        expect(price, `${system}: ${line.item}`).toBeDefined();
        expect(price!.unit_cents).toBeGreaterThan(0);
      }
    }
  });

  it("seeds the XFR underlayment Fredy specified for metal roofs", () => {
    const xfr = materialSeedsFor("Metal Roof").find(
      (seed) => seed.item === "Polystick XFR Underlayment (1.5 Sq)",
    );
    expect(xfr).toBeDefined();
    expect(xfr!.description).toContain("Polystick XFR");
    expect(xfr!.description).toContain("265°F");
    expect(xfr!.photo).toBe("xfr-underlayment.jpg");
  });
});

describe("materials templates — standard report line-item set", () => {
  const text = (system: (typeof ROOF_TYPES)[number]) =>
    materialSeedsFor(system)
      .map((seed) => `${seed.item} ${seed.description} ${seed.category}`)
      .join(" ")
      .toLowerCase();

  it("uses the 0% / 10% / 20% waste scenarios", () => {
    expect(WASTE_SCENARIOS).toEqual([0, 10, 20]);
  });

  it("covers drip edge, ridge cap, starter, valley metal, ice & water and ridge vent for shingle", () => {
    const shingle = text("Shingle Roof");
    expect(shingle).toContain("drip edge");
    expect(shingle).toContain("ridge cap");
    expect(shingle).toContain("starter");
    expect(shingle).toContain("valley");
    expect(shingle).toContain("ice & water");
    expect(shingle).toContain("ridge vent");
  });

  it("covers the metal set (XFR is the ice & water shield; trim carries the ridge)", () => {
    const metal = text("Metal Roof");
    expect(metal).toContain("drip edge");
    expect(metal).toContain("valley");
    expect(metal).toContain("secondary water barrier");
    expect(metal).toContain("ridge");
  });

  it("gives every system a water-barrier layer and a drip edge", () => {
    for (const system of ROOF_TYPES) {
      const seeds = materialSeedsFor(system);
      // TPO is single-ply: the membrane itself is the water barrier.
      const hasBarrier =
        system === "TPO"
          ? seeds.some((seed) => seed.item.includes("TPO membrane"))
          : seeds.some((seed) => seed.category === "underlayment");
      expect(hasBarrier, `${system} water barrier`).toBe(true);
      expect(
        seeds.some((seed) => seed.category === "drip_edge"),
        `${system} drip edge`,
      ).toBe(true);
    }
  });
});

describe("materials templates — photos are bundled, never hotlinked", () => {
  it("has a real photo file for every seeded material", () => {
    for (const seed of MATERIAL_SEEDS) {
      const path = resolve(process.cwd(), "public/materials", seed.photo);
      expect(existsSync(path), `${seed.system}: ${seed.item} -> ${seed.photo}`).toBe(true);
      expect(templatePhotoPath(seed.photo)).toBe(`/materials/${seed.photo}`);
    }
  });
});

describe("migration 0071 — templates are seeded as editable data", () => {
  it("is registered at index 71 in the sequential migration journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0071_pricing_materials_templates",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 70);
    expect(entry).toMatchObject({ idx: 71, tag: "0071_pricing_materials_templates" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("adds description and photo columns to the material catalog", () => {
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT ''/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS photo_url text/i);
  });

  it("seeds rates without ever overwriting an owner's live rate", () => {
    expect(migration).toContain("ON CONFLICT (category) DO NOTHING");
    for (const category of ROOF_TYPES) {
      const rate = SUGGESTED_RATES[category];
      expect(migration).toContain(
        `VALUES (${sqlQuote(category)}, ${rate.low_cents}, ${rate.high_cents}, false)`,
      );
    }
  });

  it("seeds every material exactly once, guarded against duplicates", () => {
    const guards =
      catalogSeedMigrations.match(/WHERE NOT EXISTS \(SELECT 1 FROM public\.roof_cost_catalog/g) ??
      [];
    expect(guards.length).toBe(MATERIAL_SEEDS.length);
    for (const seed of MATERIAL_SEEDS) {
      expect(catalogSeedMigrations).toContain(sqlQuote(seed.item));
      expect(catalogSeedMigrations).toContain(sqlQuote(templatePhotoPath(seed.photo)));
      expect(catalogSeedMigrations).toContain(String(seed.unit_cents));
    }
  });

  it("registers the XFR catalog rename at index 77 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0077_xfr_catalog_rename",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 76);
    expect(entry).toMatchObject({ idx: 77, tag: "0077_xfr_catalog_rename" });
    expect(entry.when).toBeGreaterThan(previous.when);
    // The rename is an in-place UPDATE of the 0071-seeded row — same row
    // id, so catalog_id references keep resolving — never a re-insert.
    expect(migration0077).toContain("UPDATE public.roof_cost_catalog");
    expect(migration0077).toContain("'Metal-roof approved underlayment'");
    expect(migration0077).toContain("'Polystick XFR Underlayment (2 Sq)'");
  });

  it("registers the XFR net-coverage rename at index 80 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0080_xfr_net_coverage_rename",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 78);
    expect(entry).toMatchObject({ idx: 80, tag: "0080_xfr_net_coverage_rename" });
    expect(entry.when).toBeGreaterThan(previous.when);
    // Same in-place UPDATE pattern as 0077 — the row id never changes,
    // so catalog_id references in proposal templates keep resolving —
    // and the "(2 Sq)" name 0077 set was wrong on both numbers: the
    // roll is 1.6 squares gross, 1.5 net (0078 / Polyglass PDS).
    expect(migration0080).toContain("UPDATE public.roof_cost_catalog");
    expect(migration0080).toContain("'Polystick XFR Underlayment (2 Sq)'");
    expect(migration0080).toContain("'Polystick XFR Underlayment (1.5 Sq)'");
  });

  it("registers the round-4 expansion at index 83 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0083_catalog_round4",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 82);
    expect(entry).toMatchObject({ idx: 83, tag: "0083_catalog_round4" });
    expect(entry.when).toBeGreaterThan(previous.when);
    // Round 4 is insert-only: membrane variants, the waterproofing
    // sweep and the gap hunt — never an overwrite of an existing row.
    expect(migration0083).not.toContain("UPDATE public.roof_cost_catalog");
    expect(migration0083).not.toContain("DELETE FROM public.roof_cost_catalog");
  });

  it("registers the underlayment expansion at index 73 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0073_catalog_underlayment_expansion",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 72);
    expect(entry).toMatchObject({ idx: 73, tag: "0073_catalog_underlayment_expansion" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("registers the catalog extras at index 75 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0075_catalog_extras",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 74);
    expect(entry).toMatchObject({ idx: 75, tag: "0075_catalog_extras" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("registers the TAMKO + completeness expansion at index 76 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0076_catalog_tamko_completeness",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 75);
    expect(entry).toMatchObject({ idx: 76, tag: "0076_catalog_tamko_completeness" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("registers the hot-mop / single-ply / coatings round at index 82 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0082_catalog_hotmop_singleply_coatings",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 81);
    expect(entry).toMatchObject({ idx: 82, tag: "0082_catalog_hotmop_singleply_coatings" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("registers the net-coverage correction at index 78 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0078_net_coverage_factors",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 77);
    expect(entry).toMatchObject({ idx: 78, tag: "0078_net_coverage_factors" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("registers the catalog candidates at index 81 in the journal", () => {
    const entry = journal.entries.find(
      (candidate: { tag: string }) => candidate.tag === "0081_catalog_candidates",
    );
    const previous = journal.entries.find((candidate: { idx: number }) => candidate.idx === 80);
    expect(entry).toMatchObject({ idx: 81, tag: "0081_catalog_candidates" });
    expect(entry.when).toBeGreaterThan(previous.when);
  });

  it("states net coverage in every roll seed description and corrects it in 0078", () => {
    // Every roll product's ordering math runs off NET installed coverage;
    // the seed description must say so, and the 0077 migration must carry
    // the same wording into the live catalog.
    // (Butyl tape is also sold by the roll but carries no area coverage —
    // it is excluded by the "square" filter.)
    for (const seed of MATERIAL_SEEDS.filter(
      (s) => s.unit === "roll" && s.description.includes("square"),
    )) {
      expect(seed.description, seed.item).toContain("net");
      expect(seed.description, seed.item).toContain("order by net");
    }
    expect(migration0078).toContain("order by net");
    // The headline fix: XFR nets 1.5 squares per roll, factor 0.6667.
    expect(migration0078).toContain("'0.6667'::jsonb");
    expect(migration0078).toContain("1.5 squares net");
  });
});

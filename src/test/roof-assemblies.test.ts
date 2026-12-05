import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  ASSEMBLY_SEEDS,
  assembliesForPermitSystem,
  assemblySystemsForPermitSystem,
  formatBomQtyRule,
  formatQtyRule,
  resolveAssemblyBom,
  resolveAssemblySeed,
  roofAssemblyContentSchema,
  roofAssemblyItemSchema,
  roofAssemblyItemsSchema,
  type AssemblyCatalogEntry,
  type RoofAssemblyRow,
} from "@/lib/roof-assemblies";
import { createPermitPacketPdf } from "@/lib/permit-packet";

/**
 * The live roof_cost_catalog as read from the production database on
 * 2026-12-04 (88 rows: Metal 20, Tile 15, Shingle 33, TPO 9, Flat 11 —
 * after the underlayment expansion, the owner-approved extras, and the
 * branded completeness pass), with the XFR row under its current name —
 * it was renamed in place twice — "Metal-roof approved underlayment"
 * to "Polystick XFR Underlayment (2 Sq)" to "(1.5 Sq)", same row and
 * id throughout. The seed drift guard pins
 * ASSEMBLY_SEEDS to these exact (system, item) names — if a material
 * the seeds use is renamed in the catalog, this fixture and the seeds
 * must be updated together, on purpose. Branded rows the assemblies do
 * not reference (TAMKO, GAF Timberline, Atlas, …) are pinned here too
 * so an unexpected rename or removal is visible in review.
 */
const LIVE_CATALOG: Array<[string, string, string]> = [
  ["Flat Roof", '1-5/8" Tin Caps & 1-1/4" Ring Shank Nails', "box"],
  ["Flat Roof", '16" W-Valley Metal Flashing (10ft)', "stick"],
  ["Flat Roof", '26ga 3"x3" HVHZ Drip Edge (10ft)', "stick"],
  ["Flat Roof", "Asphalt Primer — ASTM D41 (5 Gal)", "pail"],
  ["Flat Roof", "Lead / Bullet Pipe Flashing Boots", "each"],
  ["Flat Roof", "Modified Bitumen Flashing Cement (5 Gal)", "pail"],
  ["Flat Roof", "Polyiso roof insulation board", "board"],
  ["Flat Roof", "Polyurethane Roof Sealant Tubes", "tube"],
  ["Flat Roof", "SBS Granulated Self-Adhered Cap Sheet (1 Sq)", "roll"],
  ["Flat Roof", "SBS Granulated Torch Cap Sheet (1 Sq)", "roll"],
  ["Flat Roof", "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)", "roll"],
  ["Metal Roof", '16" W-Valley Metal Flashing (10ft)', "stick"],
  ["Metal Roof", '26ga 3"x3" HVHZ Drip Edge (10ft)', "stick"],
  ["Metal Roof", "ASTM #15 Felt Underlayment — D226 Type I (4 Sq)", "roll"],
  ["Metal Roof", "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)", "roll"],
  ["Metal Roof", "Butyl Tape Sealant (3/8 in x 45 ft)", "roll"],
  ["Metal Roof", "Foam Closure Strips (3 ft)", "piece"],
  ["Metal Roof", "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)", "roll"],
  ["Metal Roof", "Gutter — 3x4 Aluminum Downspout (10 ft)", "stick"],
  ["Metal Roof", "Gutter — 3x4 Downspout Elbows (A/B)", "each"],
  ["Metal Roof", "Gutter — 6 in. End Caps", "each"],
  ["Metal Roof", "Gutter — 6 in. End with 3x4 Drop Outlet", "each"],
  ["Metal Roof", "Gutter — 6 in. Hidden Hangers with Screw", "each"],
  ["Metal Roof", "Gutter — 6 in. K-Style Aluminum Gutter (10 ft)", "stick"],
  ["Metal Roof", "Lead / Bullet Pipe Flashing Boots", "each"],
  ["Metal Roof", "Manufacturer-approved panel fasteners", "box"],
  ["Metal Roof", "Metal roof perimeter and transition trim", "stick"],
  ["Metal Roof", "Polystick MTS Plus High-Temp Underlayment (2 Sq)", "roll"],
  ["Metal Roof", "Polystick XFR Underlayment (1.5 Sq)", "roll"],
  ["Metal Roof", "Polyurethane Roof Sealant Tubes", "tube"],
  ["Metal Roof", "Standing seam metal panels", "square"],
  ["Shingle Roof", '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)', "box"],
  ["Shingle Roof", '1-5/8" Tin Caps + Ring Shank Nails', "box"],
  ["Shingle Roof", '16" W-Valley Metal Flashing (10ft)', "stick"],
  ["Shingle Roof", '26ga 3"x3" HVHZ Drip Edge (10ft)', "stick"],
  ["Shingle Roof", "Aluminum Step Flashing 5x7 (100 ct)", "box"],
  ["Shingle Roof", "Architectural Shingles (HVHZ Rated)", "bundle"],
  ["Shingle Roof", "ASTM #15 Felt Underlayment — D226 Type I (4 Sq)", "roll"],
  ["Shingle Roof", "Atlas Pinnacle Pristine Shingles (Scotchgard)", "bundle"],
  ["Shingle Roof", "CertainTeed Landmark Architectural Shingles", "bundle"],
  ["Shingle Roof", "CertainTeed Shadow Ridge Hip & Ridge Shingles", "bundle"],
  ["Shingle Roof", "CertainTeed SwiftStart Starter Shingles", "bundle"],
  ["Shingle Roof", "GAF Pro-Start Starter Strip Shingles", "bundle"],
  ["Shingle Roof", "GAF Timberline HDZ Architectural Shingles", "bundle"],
  ["Shingle Roof", "GAF TimberTex Hip & Ridge Cap Shingles", "bundle"],
  ["Shingle Roof", "Hip & Ridge Cap Shingles", "bundle"],
  ["Shingle Roof", "IKO Cambridge Architectural Shingles", "bundle"],
  ["Shingle Roof", "IKO Dynasty Performance Shingles", "bundle"],
  ["Shingle Roof", "Lead / Bullet Pipe Flashing Boots", "each"],
  ["Shingle Roof", "Owens Corning ProEdge Hip & Ridge Shingles", "bundle"],
  ["Shingle Roof", "Owens Corning Starter Strip PLUS Shingles", "bundle"],
  ["Shingle Roof", "Owens Corning TruDefinition Duration Shingles", "bundle"],
  ["Shingle Roof", "Plastic Roof Cement (3 Gal)", "pail"],
  ["Shingle Roof", "Polystick IR-Xe Ice & Water Shield (2 Sq)", "roll"],
  ["Shingle Roof", "Polyurethane Roof Sealant Tubes", "tube"],
  ["Shingle Roof", "Ridge vent (4 ft)", "piece"],
  ["Shingle Roof", "Self-Adhered Peel & Stick Underlayment (2 Sq)", "roll"],
  ["Shingle Roof", "Starter Strip Shingles", "bundle"],
  ["Shingle Roof", "Synthetic Underlayment — GAF Deck-Armor (10 Sq)", "roll"],
  ["Shingle Roof", "Synthetic Underlayment — GAF FeltBuster (10 Sq)", "roll"],
  ["Shingle Roof", "Synthetic Underlayment — GAF Tiger Paw (10 Sq)", "roll"],
  ["Shingle Roof", "TAMKO 10 in. Starter Strip Shingles", "bundle"],
  ["Shingle Roof", "TAMKO Heritage Architectural Shingles", "bundle"],
  ["Shingle Roof", "TAMKO Heritage Hip & Ridge IR Shingles", "bundle"],
  ["Tile Roof", '16" W-Valley Metal Flashing (10ft)', "stick"],
  ["Tile Roof", "2-Component Polyurethane Tile Adhesive Kit", "kit"],
  ["Tile Roof", "26ga Galvalume Tile Drip Edge (10ft)", "stick"],
  ["Tile Roof", "ASTM #30 / Anchor Base Sheet (2 Sq)", "roll"],
  ["Tile Roof", "Barrel / Rake Ridge Tiles", "piece"],
  ["Tile Roof", "Bird stop / eave closure (10 ft)", "piece"],
  ["Tile Roof", "Color-Matched Roof Tile Mortar (50lb)", "bag"],
  ["Tile Roof", "Concrete Roof Field Tiles", "piece"],
  ["Tile Roof", "HVHZ Tile Cap Sheet Underlayment (1 Sq)", "roll"],
  ["Tile Roof", "Lead / Bullet Pipe Flashing Boots", "each"],
  ["Tile Roof", "Off-Ridge Static Roof Vent (Galvanized)", "each"],
  ["Tile Roof", "Polystick MTS Plus High-Temp Underlayment (2 Sq)", "roll"],
  ["Tile Roof", "Polystick TU MAX Tile Underlayment (2 Sq)", "roll"],
  ["Tile Roof", "Polystick TU Plus Tile Underlayment (2 Sq)", "roll"],
  ["Tile Roof", "Polyurethane Roof Sealant Tubes", "tube"],
  ["TPO", "Aluminum Termination Bar (10 ft)", "stick"],
  ["TPO", "Bonding adhesive", "pail"],
  ["TPO", "Drip edge / edge metal (10 ft)", "stick"],
  ["TPO", "Gypsum Cover Board 1/2 in (4x8 ft)", "board"],
  ["TPO", "Insulation board (4x8 ft)", "board"],
  ["TPO", "Plates & fasteners", "bucket"],
  ["TPO", "Seam tape / cover strip (100 ft)", "roll"],
  ["TPO", "TPO membrane (10x100 ft roll)", "roll"],
  ["TPO", "TPO pipe boots", "each"],
];

const catalog: AssemblyCatalogEntry[] = LIVE_CATALOG.map(([system, item, unit], index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  system,
  item,
  unit,
  unit_cents: 1000,
  description: item.startsWith("Polystick XFR Underlayment")
    ? "Polystick XFR by Polyglass — 80-mil self-adhered SBS underlayment. Miami-Dade NOA 23-1115.06."
    : "",
}));

const seedByName = (name: string) => {
  const seed = ASSEMBLY_SEEDS.find((candidate) => candidate.name === name);
  if (!seed) throw new Error(`Missing seed ${name}`);
  return seed;
};

describe("roof assembly item schema", () => {
  it("accepts the proposal-template item vocabulary", () => {
    const item = roofAssemblyItemSchema.parse({
      id: "item-1",
      catalog_id: "00000000-0000-4000-8000-000000000001",
      qty_kind: "per_lf",
      qty_factor: 0.1,
      edge: "valley",
      waste: false,
      note: "",
    });
    expect(item.qty_kind).toBe("per_lf");
    expect(
      roofAssemblyItemSchema.parse({ ...item, catalog_id: null, edge: null }).catalog_id,
    ).toBeNull();
  });

  it("rejects unknown quantity kinds and out-of-range factors", () => {
    const base = {
      id: "item-1",
      catalog_id: null,
      qty_kind: "per_square",
      qty_factor: 1,
      edge: null,
      waste: false,
      note: "",
    };
    expect(() => roofAssemblyItemSchema.parse({ ...base, qty_kind: "per_hour" })).toThrow();
    expect(() => roofAssemblyItemSchema.parse({ ...base, qty_factor: -1 })).toThrow();
    expect(() =>
      roofAssemblyContentSchema.parse({
        name: "",
        system: "Metal Roof",
        description: "",
        items: [],
      }),
    ).toThrow();
  });
});

describe("starter assembly seeds", () => {
  it("defines the eight assemblies Fredy named, in order", () => {
    expect(ASSEMBLY_SEEDS.map((seed) => [seed.name, seed.system])).toEqual([
      ["Metal — Polyglass XFR", "Metal Roof"],
      ["Metal — VersaShield + 30 lb felt", "Metal Roof"],
      ["Tile — Polystick", "Tile Roof"],
      ["Tile — Base sheet + cap sheet", "Tile Roof"],
      ["Shingle — Peel-and-stick (Polystick)", "Shingle Roof"],
      ["Shingle — Synthetic", "Shingle Roof"],
      ["TPO — Mechanically attached", "TPO"],
      ["Flat — Torch", "Flat Roof"],
    ]);
  });

  it("resolves every seed item against the live catalog with nothing missing", () => {
    const expectedCounts: Record<string, number> = {
      "Metal — Polyglass XFR": 8,
      "Metal — VersaShield + 30 lb felt": 9,
      "Tile — Polystick": 10,
      "Tile — Base sheet + cap sheet": 11,
      "Shingle — Peel-and-stick (Polystick)": 11,
      "Shingle — Synthetic": 12,
      "TPO — Mechanically attached": 7,
      "Flat — Torch": 9,
    };
    for (const seed of ASSEMBLY_SEEDS) {
      const { items, missing } = resolveAssemblySeed(seed, catalog);
      expect(missing, `${seed.name} unresolved items`).toEqual([]);
      expect(items).toHaveLength(expectedCounts[seed.name] ?? -1);
      // Every resolved item must satisfy the stored-item schema.
      expect(roofAssemblyItemsSchema.parse(items)).toHaveLength(items.length);
    }
  });

  it("differentiates the two metal assemblies by their underlayment stack", () => {
    const xfr = resolveAssemblySeed(seedByName("Metal — Polyglass XFR"), catalog);
    const versa = resolveAssemblySeed(seedByName("Metal — VersaShield + 30 lb felt"), catalog);
    const namesOf = (items: typeof xfr.items) =>
      items.map((item) => catalog.find((entry) => entry.id === item.catalog_id)?.item);
    expect(namesOf(xfr.items)[0]).toBe("Polystick XFR Underlayment (1.5 Sq)");
    expect(namesOf(versa.items).slice(0, 2)).toEqual([
      "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
      "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
    ]);
    // The covering stack after the underlayment is identical.
    expect(namesOf(xfr.items).slice(1)).toEqual(namesOf(versa.items).slice(2));
  });

  it("resolves the XFR underlayment under every historical catalog name", () => {
    // The row was renamed in place twice; whichever name a given
    // database currently carries, the seed must land the same row.
    for (const historical of [
      "Polystick XFR Underlayment (2 Sq)",
      "Metal-roof approved underlayment",
    ]) {
      const renamed = catalog.map((entry) =>
        entry.item.startsWith("Polystick XFR Underlayment")
          ? { ...entry, item: historical }
          : entry,
      );
      const { items, missing } = resolveAssemblySeed(seedByName("Metal — Polyglass XFR"), renamed);
      expect(missing).toEqual([]);
      expect(items[0]?.catalog_id).toBe(renamed.find((entry) => entry.item === historical)?.id);
    }
  });

  it("reports the XFR line missing rather than guessing when the prefix is ambiguous", () => {
    const duplicated = [
      ...catalog,
      {
        ...catalog.find((entry) => entry.item.startsWith("Polystick XFR Underlayment"))!,
        id: "00000000-0000-4000-8000-0000000000ff",
        item: "Polystick XFR Underlayment (3 Sq)",
      },
    ];
    const { missing } = resolveAssemblySeed(seedByName("Metal — Polyglass XFR"), duplicated);
    expect(missing).toEqual(["Polystick XFR Underlayment"]);
  });

  it("carries the coverage audit's net factors", () => {
    const versa = seedByName("Metal — VersaShield + 30 lb felt");
    expect(versa.items[1]?.qty_factor).toBe(0.3158);
    const peel = seedByName("Shingle — Peel-and-stick (Polystick)");
    expect(peel.items[0]?.qty_factor).toBe(0.5556);
    const flat = seedByName("Flat — Torch");
    expect(flat.items[0]?.qty_factor).toBe(0.6775);
    expect(flat.items[3]?.qty_factor).toBe(1.0204);
    const tpo = seedByName("TPO — Mechanically attached");
    expect(
      tpo.items.find((item) => item.item === "TPO membrane (10x100 ft roll)")?.qty_factor,
    ).toBe(0.1053);
  });

  it("falls back to the generic peel & stick when Polystick IR-Xe is absent", () => {
    const withoutPolystick = catalog.filter(
      (entry) => entry.item !== "Polystick IR-Xe Ice & Water Shield (2 Sq)",
    );
    const { items, missing } = resolveAssemblySeed(
      seedByName("Shingle — Peel-and-stick (Polystick)"),
      withoutPolystick,
    );
    expect(missing).toEqual([]);
    const first = catalog.find((entry) => entry.id === items[0]?.catalog_id);
    expect(first?.item).toBe("Self-Adhered Peel & Stick Underlayment (2 Sq)");
  });

  it("mirrors every seed and item name in the 0084 migration seed", () => {
    const migration = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0084_roof_assemblies.sql"),
      "utf8",
    );
    for (const seed of ASSEMBLY_SEEDS) {
      expect(migration).toContain(seed.name);
      for (const seedItem of seed.items) {
        const primary = Array.isArray(seedItem.item) ? seedItem.item[0] : seedItem.item;
        expect(migration, `${seed.name} is missing ${primary} in the SQL seed`).toContain(primary);
      }
    }
  });

  it("keeps each seed's item names inside its own SQL seed block", () => {
    const migration = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0084_roof_assemblies.sql"),
      "utf8",
    );
    // Per-block check: a name that exists in the file but in the WRONG
    // system's block (the tin-caps near-miss: the Flat "&" row vs the
    // Shingle "+" row) must fail here, not slip through the file-level
    // mirror above.
    const blocks = migration.split(/(?=-- -+\n-- Seed: )/);
    for (const seed of ASSEMBLY_SEEDS) {
      const block = blocks.find((chunk) => chunk.includes(`-- Seed: ${seed.name}\n`));
      expect(block, `seed block for ${seed.name}`).toBeDefined();
      for (const seedItem of seed.items) {
        const primary = Array.isArray(seedItem.item) ? seedItem.item[0] : seedItem.item;
        expect(block, `${seed.name} block is missing ${primary}`).toContain(primary);
      }
    }
  });
});

describe("permit system mapping", () => {
  it("maps each permit roofing system to its assembly systems", () => {
    expect(assemblySystemsForPermitSystem("metal")).toEqual(["Metal Roof"]);
    expect(assemblySystemsForPermitSystem("tile")).toEqual(["Tile Roof"]);
    expect(assemblySystemsForPermitSystem("asphalt_shingle")).toEqual(["Shingle Roof"]);
    expect(assemblySystemsForPermitSystem("low_slope")).toEqual(["Flat Roof", "TPO"]);
    expect(assemblySystemsForPermitSystem("wood_shake")).toEqual([]);
    expect(assemblySystemsForPermitSystem("other")).toEqual([]);
  });

  it("filters assemblies for the picker, low slope offering flat and TPO", () => {
    const assemblies = ASSEMBLY_SEEDS.map((seed, index) => ({
      id: `assembly-${index}`,
      name: seed.name,
      system: seed.system,
    }));
    expect(assembliesForPermitSystem(assemblies, "metal").map((a) => a.name)).toEqual([
      "Metal — Polyglass XFR",
      "Metal — VersaShield + 30 lb felt",
    ]);
    expect(assembliesForPermitSystem(assemblies, "low_slope").map((a) => a.name)).toEqual([
      "TPO — Mechanically attached",
      "Flat — Torch",
    ]);
    expect(assembliesForPermitSystem(assemblies, "wood_shake")).toEqual([]);
  });
});

describe("bill of materials resolution", () => {
  const xfrAssembly: RoofAssemblyRow = {
    id: "assembly-1",
    company_id: "company-1",
    name: "Metal — Polyglass XFR",
    system: "Metal Roof",
    description: "",
    items: resolveAssemblySeed(seedByName("Metal — Polyglass XFR"), catalog).items,
    created_at: "",
    updated_at: "",
  };

  it("resolves item names, units and approval text from the catalog", () => {
    const bom = resolveAssemblyBom(xfrAssembly, catalog);
    expect(bom).toHaveLength(8);
    expect(bom[0]).toMatchObject({
      item: "Polystick XFR Underlayment (1.5 Sq)",
      unit: "roll",
      qtyKind: "per_square",
      qtyFactor: 0.6667,
      waste: true,
      missing: false,
    });
    expect(bom[0]?.description).toContain("NOA 23-1115.06");
    expect(bom[2]?.item).toBe("Metal roof perimeter and transition trim");
    expect(formatBomQtyRule(bom[2]!)).toBe("0.1 per LF of perimeter (eaves + rakes)");
    expect(formatQtyRule(xfrAssembly.items[7]!)).toBe("Fixed quantity 4");
  });

  it("flags lines whose catalog material was deleted instead of dropping them", () => {
    const bom = resolveAssemblyBom(
      {
        items: [
          {
            id: "item-1",
            catalog_id: "99999999-9999-4999-8999-999999999999",
            qty_kind: "per_square",
            qty_factor: 1,
            edge: null,
            waste: false,
            note: "",
          },
        ],
      },
      catalog,
    );
    expect(bom[0]).toMatchObject({ missing: true, item: "Material no longer in the catalog" });
  });
});

describe("permit readiness assembly item", () => {
  it("recommends selecting an assembly when none is chosen, and not after", async () => {
    const { getPermitReadiness } = await import("@/lib/permit-readiness");
    const base = {
      settings: {},
      hasDrawing: true,
      approvalCount: 0,
      verifiedApprovalCount: 0,
      noc: null,
    };
    const without = getPermitReadiness({
      ...base,
      application: { roof_system: "metal", assembly_id: null },
    });
    expect(without).toContainEqual({
      key: "assembly",
      label: "Roof assembly (material stack)",
      severity: "recommended",
    });
    const withAssembly = getPermitReadiness({
      ...base,
      application: { roof_system: "metal", assembly_id: "asm-1" },
    });
    expect(withAssembly.some((item) => item.key === "assembly")).toBe(false);
  });
});

describe("permit packet assembly section", () => {
  it("renders a packet with the assembly bill of materials", async () => {
    const bom = resolveAssemblyBom(
      {
        items: resolveAssemblySeed(seedByName("Metal — Polyglass XFR"), catalog).items,
      },
      catalog,
    );
    const bytes = await createPermitPacketPdf({
      jobTitle: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      jurisdiction: "Miami-Dade County",
      permitType: "Roof replacement",
      status: "draft",
      inspections: [],
      assembly: {
        name: "Metal — Polyglass XFR",
        system: "Metal Roof",
        description: "Standing-seam metal over Polystick XFR.",
        items: bom.map((line) => ({
          item: line.item,
          unit: line.unit,
          qtyRule: formatBomQtyRule(line),
          waste: line.waste,
          note: line.note || null,
          approvalInfo: line.description || null,
        })),
      },
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThan(0);
  });

  it("keeps packets without an assembly exactly as before", async () => {
    const bytes = await createPermitPacketPdf({
      jobTitle: "Roof repair",
      propertyAddress: "",
      jurisdiction: "City of Miami",
      permitType: "Roof repair",
      status: "draft",
      inspections: [],
      assembly: null,
    });
    const loaded = await PDFDocument.load(bytes);
    // The permitting-completion build's standard packet layout renders
    // this minimal fixture on 2 pages (their own packet tests pin the
    // same baseline); an assembly section would add content beyond it.
    expect(loaded.getPageCount()).toBe(2);
  });
});

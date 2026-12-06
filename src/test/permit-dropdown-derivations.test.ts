import { describe, expect, it } from "vitest";
import {
  ASSEMBLY_SEEDS,
  assemblyUnderlaymentLabel,
  assemblyUnderlaymentLayers,
  attachmentMethodForAssembly,
  attachmentMethodOptions,
  resolveAssemblySeed,
  underlaymentCatalogOptions,
  type AssemblyCatalogEntry,
  type RoofAssemblyRow,
} from "@/lib/roof-assemblies";
import { MATERIAL_SEEDS } from "@/lib/pricing-templates";

/**
 * Permit-form dropdown derivations (Fredy, 2026-12-06): the Underlayment
 * and Attachment method dropdowns are populated from the materials
 * catalog and the assemblies themselves — never a hand-typed list. These
 * tests run the derivations over the real starter data (the catalog
 * seeds the database is seeded from, and the eight starter assemblies),
 * so a catalog or assembly change that alters the dropdowns is visible
 * here on purpose.
 */

const catalog: AssemblyCatalogEntry[] = MATERIAL_SEEDS.map((seed, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  system: seed.system,
  item: seed.item,
  unit: seed.unit,
  unit_cents: seed.unit_cents,
  description: seed.description,
  category: seed.category,
}));

function resolvedAssembly(name: string): RoofAssemblyRow {
  const seed = ASSEMBLY_SEEDS.find((candidate) => candidate.name === name);
  if (!seed) throw new Error(`Missing seed ${name}`);
  const { items, missing } = resolveAssemblySeed(seed, catalog);
  if (missing.length) throw new Error(`${name} did not fully resolve: ${missing.join(", ")}`);
  return {
    id: `asm-${name}`,
    company_id: "co-1",
    name: seed.name,
    system: seed.system,
    description: seed.description,
    items,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const ALL_ASSEMBLIES = ASSEMBLY_SEEDS.map((seed) => resolvedAssembly(seed.name));

describe("underlayment dropdown options", () => {
  it("lists exactly the catalog's underlayment products", () => {
    const options = underlaymentCatalogOptions(catalog);
    for (const expected of [
      "Polystick XFR Underlayment (1.5 Sq)",
      "Polystick TU Plus Tile Underlayment (2 Sq)",
      "Polystick TU MAX Tile Underlayment (2 Sq)",
      "Polystick MTS Plus High-Temp Underlayment (2 Sq)",
      "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
      "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
      "Self-Adhered Peel & Stick Underlayment (2 Sq)",
      "Synthetic Underlayment — GAF FeltBuster (10 Sq)",
      "ASTM #30 / Anchor Base Sheet (2 Sq)",
      "HVHZ Tile Cap Sheet Underlayment (1 Sq)",
      "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)",
    ]) {
      expect(options).toContain(expected);
    }
    // Coverings and other categories never leak into the underlayment list.
    expect(options).not.toContain("Standing seam metal panels");
    expect(options).not.toContain("SBS Granulated Torch Cap Sheet (1 Sq)");
    expect(options).not.toContain("TPO membrane (10x100 ft roll)");
    expect(options).toEqual([...options].sort((a, b) => a.localeCompare(b)));
  });

  it("ignores catalog rows read without a category", () => {
    const bare = catalog.map(({ category: _category, ...rest }) => rest);
    expect(underlaymentCatalogOptions(bare)).toEqual([]);
  });
});

describe("assembly underlayment prefill", () => {
  it("names each assembly's underlayment layers in stack order", () => {
    expect(assemblyUnderlaymentLabel(resolvedAssembly("Metal — Polyglass XFR"), catalog)).toBe(
      "Polystick XFR Underlayment (1.5 Sq)",
    );
    expect(
      assemblyUnderlaymentLabel(resolvedAssembly("Metal — VersaShield + 30 lb felt"), catalog),
    ).toBe(
      "ASTM #30 Felt Underlayment — D226 Type II (2 Sq) + GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
    );
    expect(assemblyUnderlaymentLabel(resolvedAssembly("Tile — Polystick"), catalog)).toBe(
      "Polystick TU Plus Tile Underlayment (2 Sq)",
    );
    expect(
      assemblyUnderlaymentLabel(resolvedAssembly("Tile — Base sheet + cap sheet"), catalog),
    ).toBe("ASTM #30 / Anchor Base Sheet (2 Sq) + HVHZ Tile Cap Sheet Underlayment (1 Sq)");
    expect(
      assemblyUnderlaymentLabel(resolvedAssembly("Shingle — Peel-and-stick (Polystick)"), catalog),
    ).toBe("Polystick IR-Xe Ice & Water Shield (2 Sq)");
    expect(assemblyUnderlaymentLabel(resolvedAssembly("Shingle — Synthetic"), catalog)).toBe(
      "Polystick IR-Xe Ice & Water Shield (2 Sq) + Synthetic Underlayment — GAF FeltBuster (10 Sq)",
    );
    // The torch cap sheet is the covering (catalog category "materials");
    // the base sheet is the flat assembly's underlayment layer.
    expect(assemblyUnderlaymentLabel(resolvedAssembly("Flat — Torch"), catalog)).toBe(
      "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)",
    );
  });

  it("leaves the TPO assembly without an underlayment layer", () => {
    const tpo = resolvedAssembly("TPO — Mechanically attached");
    expect(assemblyUnderlaymentLayers(tpo, catalog)).toEqual([]);
    expect(assemblyUnderlaymentLabel(tpo, catalog)).toBe("");
  });
});

describe("attachment method derivation", () => {
  it("reads each starter assembly's primary attachment method from its own words", () => {
    expect(attachmentMethodForAssembly(resolvedAssembly("Metal — Polyglass XFR"), catalog)).toBe(
      "Self-adhered",
    );
    expect(
      attachmentMethodForAssembly(resolvedAssembly("Metal — VersaShield + 30 lb felt"), catalog),
    ).toBe("Mechanically fastened");
    expect(attachmentMethodForAssembly(resolvedAssembly("Tile — Polystick"), catalog)).toBe(
      "Self-adhered",
    );
    expect(
      attachmentMethodForAssembly(resolvedAssembly("Tile — Base sheet + cap sheet"), catalog),
    ).toBe("Mechanically fastened");
    expect(
      attachmentMethodForAssembly(
        resolvedAssembly("Shingle — Peel-and-stick (Polystick)"),
        catalog,
      ),
    ).toBe("Self-adhered");
    // The synthetic assembly mentions peel-and-stick only at the eaves and
    // valleys; its field underlayment is mechanically fastened, and the
    // description says so first.
    expect(attachmentMethodForAssembly(resolvedAssembly("Shingle — Synthetic"), catalog)).toBe(
      "Mechanically fastened",
    );
    expect(
      attachmentMethodForAssembly(resolvedAssembly("TPO — Mechanically attached"), catalog),
    ).toBe("Mechanically attached");
    // The torch assembly's base sheet is mechanically fastened, but the
    // system is torch-applied — and the description leads with the torch.
    expect(attachmentMethodForAssembly(resolvedAssembly("Flat — Torch"), catalog)).toBe(
      "Torch-applied",
    );
  });

  it("offers exactly the attachment methods the assemblies use", () => {
    expect(attachmentMethodOptions(ALL_ASSEMBLIES, catalog)).toEqual([
      "Torch-applied",
      "Self-adhered",
      "Mechanically attached",
      "Mechanically fastened",
      "Foam / adhesive-set",
    ]);
  });

  it("returns no method for an assembly that never says how it attaches", () => {
    const silent: RoofAssemblyRow = {
      id: "asm-silent",
      company_id: "co-1",
      name: "Custom assembly",
      system: "Metal Roof",
      description: "A plain stack.",
      items: [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    expect(attachmentMethodForAssembly(silent, catalog)).toBe("");
    expect(attachmentMethodOptions([silent], catalog)).toEqual([]);
  });
});

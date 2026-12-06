import { z } from "zod";
import { ROOF_TYPES } from "./instant-estimate-schema";

export type AssemblySystem = (typeof ROOF_TYPES)[number];

/**
 * Roof assemblies (Fredy, 2026-12-04).
 *
 * An assembly is a named, complete material stack for one roof system —
 * "Metal — Polyglass XFR" versus "Metal — VersaShield + 30 lb felt" are
 * two different assemblies. When a permit is filed it states what will be
 * installed; the assembly is that statement, structured: the permit
 * application references the assembly, and the assembly's bill of
 * materials (drawn from roof_cost_catalog) is what the permit packet
 * prints, what a proposal is built from, and what gets ordered — so the
 * three can never diverge.
 *
 * An assembly item REFERENCES a roof_cost_catalog row by id and carries a
 * quantity rule, using exactly the vocabulary proposal-templates.ts
 * established (same qty kinds, same edge kinds, same item shape), so a
 * proposal template can take an assembly's resolved items as its
 * line-item source and the takeoff engine can price the same items —
 * permit ↔ proposal ↔ order stay one list.
 */

export const QTY_KINDS = ["per_square", "per_lf", "per_facet", "per_pipe", "fixed"] as const;
export type QtyKind = (typeof QTY_KINDS)[number];

export const EDGE_KINDS = [
  "eave",
  "rake",
  "ridge",
  "hip",
  "valley",
  "ridge_hip",
  "perimeter",
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export const QTY_KIND_LABELS: Record<QtyKind, string> = {
  per_square: "Per square",
  per_lf: "Per linear foot",
  per_facet: "Per roof section",
  per_pipe: "Per pipe / vent",
  fixed: "Fixed quantity",
};

export const EDGE_LABELS: Record<EdgeKind, string> = {
  eave: "Eaves",
  rake: "Rakes",
  ridge: "Ridge",
  hip: "Hips",
  valley: "Valleys",
  ridge_hip: "Ridge + hips",
  perimeter: "Perimeter (eaves + rakes)",
};

/** One line of an assembly's bill of materials — the same shape as a
 *  proposal-template line item, so the two compose without translation. */
export const roofAssemblyItemSchema = z.object({
  id: z.string().min(1).max(80),
  catalog_id: z.string().uuid().nullable(),
  qty_kind: z.enum(QTY_KINDS),
  qty_factor: z.number().finite().min(0).max(100000),
  edge: z.enum(EDGE_KINDS).nullable(),
  waste: z.boolean(),
  note: z.string().max(300),
});
export type RoofAssemblyItem = z.infer<typeof roofAssemblyItemSchema>;

export const roofAssemblyItemsSchema = z.array(roofAssemblyItemSchema).max(60);

export const roofAssemblyContentSchema = z.object({
  name: z.string().trim().min(1).max(160),
  system: z.enum(ROOF_TYPES),
  description: z.string().max(4000),
  items: roofAssemblyItemsSchema,
});
export type RoofAssemblyContent = z.infer<typeof roofAssemblyContentSchema>;

/** A roof_assemblies row as stored (company-owned). */
export type RoofAssemblyRow = {
  id: string;
  company_id: string;
  name: string;
  system: string;
  description: string;
  items: RoofAssemblyItem[];
  created_at: string;
  updated_at: string;
};

/** A catalog row as assembly resolution needs it (subset of roof_cost_catalog). */
export type AssemblyCatalogEntry = {
  id: string;
  system: string;
  item: string;
  unit: string;
  unit_cents: number;
  description: string;
  /** Cost category from roof_cost_catalog (COST_CATEGORIES vocabulary);
   *  older read paths may not select it, so it stays optional. */
  category?: string;
};

function formatRule(kind: QtyKind, factor: number, edge: EdgeKind | null) {
  switch (kind) {
    case "per_square":
      return `${factor} per square`;
    case "per_lf":
      return `${factor} per LF${edge ? ` of ${EDGE_LABELS[edge].toLowerCase()}` : ""}`;
    case "per_facet":
      return `${factor} per roof section`;
    case "per_pipe":
      return `${factor} per pipe / vent`;
    case "fixed":
      return `Fixed quantity ${factor}`;
  }
}

/** Human-readable quantity rule, e.g. "0.5 per square", "0.1 per LF of valleys". */
export function formatQtyRule(item: Pick<RoofAssemblyItem, "qty_kind" | "qty_factor" | "edge">) {
  return formatRule(item.qty_kind, item.qty_factor, item.edge);
}

/** One bill-of-materials line with the catalog data resolved for display. */
export type AssemblyBomLine = {
  catalogId: string | null;
  item: string;
  unit: string;
  description: string;
  /** Cost category of the catalog row ("" when the row is gone or the
   *  read path did not select it). */
  category: string;
  qtyKind: QtyKind;
  qtyFactor: number;
  edge: EdgeKind | null;
  waste: boolean;
  note: string;
  /** True when the referenced catalog row no longer exists. */
  missing: boolean;
};

/** Human-readable quantity rule for a resolved BOM line. */
export function formatBomQtyRule(line: Pick<AssemblyBomLine, "qtyKind" | "qtyFactor" | "edge">) {
  return formatRule(line.qtyKind, line.qtyFactor, line.edge);
}

export function resolveAssemblyBom(
  assembly: Pick<RoofAssemblyRow, "items">,
  catalog: AssemblyCatalogEntry[],
): AssemblyBomLine[] {
  const byId = new Map(catalog.map((entry) => [entry.id, entry]));
  return (assembly.items ?? []).map((item) => {
    const entry = item.catalog_id ? byId.get(item.catalog_id) : undefined;
    return {
      catalogId: item.catalog_id,
      item: entry?.item ?? "Material no longer in the catalog",
      unit: entry?.unit ?? "",
      description: entry?.description ?? "",
      category: entry?.category ?? "",
      qtyKind: item.qty_kind,
      qtyFactor: item.qty_factor,
      edge: item.edge,
      waste: item.waste,
      note: item.note,
      missing: !entry,
    };
  });
}

/**
 * Permit-form dropdown derivations (Fredy, 2026-12-06).
 *
 * The permit form's Underlayment and Attachment method fields used to be
 * free text. Their option lists are DERIVED from the data the app already
 * holds — never a hand-typed list that can drift:
 *
 * - Underlayment options are the materials catalog's underlayment rows
 *   (roof_cost_catalog category "underlayment": the Polystick line, the
 *   felts, VersaShield, the synthetics, base and cap sheets).
 * - An assembly's underlayment is the set of its bill-of-materials lines
 *   that resolve to underlayment-category catalog rows, in stack order.
 * - Attachment methods are read out of the assemblies themselves: each
 *   assembly's name, description and material notes state how the system
 *   goes on (self-adhered, mechanically fastened, torch-applied, …).
 *   The method whose mention comes FIRST in that text is the assembly's
 *   primary method — the descriptions lead with the primary system and
 *   mention secondary details (peel-and-stick only at the eaves, a base
 *   sheet under a torch cap) after it.
 */

export const UNDERLAYMENT_CATALOG_CATEGORY = "underlayment";

/** Distinct underlayment product names the materials catalog carries. */
export function underlaymentCatalogOptions(catalog: AssemblyCatalogEntry[]): string[] {
  const names = new Set<string>();
  for (const entry of catalog) {
    if (entry.category === UNDERLAYMENT_CATALOG_CATEGORY && entry.item.trim()) {
      names.add(entry.item);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** The underlayment layers one assembly installs, as catalog item names. */
export function assemblyUnderlaymentLayers(
  assembly: Pick<RoofAssemblyRow, "items">,
  catalog: AssemblyCatalogEntry[],
): string[] {
  const seen = new Set<string>();
  const layers: string[] = [];
  for (const line of resolveAssemblyBom(assembly, catalog)) {
    if (line.missing || line.category !== UNDERLAYMENT_CATALOG_CATEGORY) continue;
    if (seen.has(line.item)) continue;
    seen.add(line.item);
    layers.push(line.item);
  }
  return layers;
}

/**
 * The assembly's underlayment as the permit states it: the layers joined
 * in stack order ("base sheet + cap sheet"), or "" when the assembly has
 * no underlayment layer (a TPO assembly, for instance).
 */
export function assemblyUnderlaymentLabel(
  assembly: Pick<RoofAssemblyRow, "items">,
  catalog: AssemblyCatalogEntry[],
): string {
  return assemblyUnderlaymentLayers(assembly, catalog).join(" + ");
}

const ATTACHMENT_METHOD_DETECTORS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "Torch-applied", pattern: /\btorch/i },
  { label: "Hot-mopped", pattern: /hot[- ]?mop|mop[- ]?applied/i },
  { label: "Self-adhered", pattern: /self[- ]adher|peel[- ]?(?:and|&)[- ]?stick/i },
  { label: "Mechanically attached", pattern: /mechanically attached/i },
  { label: "Mechanically fastened", pattern: /mechanically fastened/i },
  { label: "Foam / adhesive-set", pattern: /\badhesive|foam[- ]?set/i },
];

function assemblyAttachmentText(
  assembly: Pick<RoofAssemblyRow, "name" | "description" | "items">,
  catalog: AssemblyCatalogEntry[],
): string {
  const parts = [assembly.name, assembly.description];
  for (const line of resolveAssemblyBom(assembly, catalog)) {
    parts.push(line.item, line.note);
  }
  return parts.join("\n");
}

/**
 * The attachment method an assembly primarily uses, read from its own
 * words; "" when the assembly never says how it attaches.
 */
export function attachmentMethodForAssembly(
  assembly: Pick<RoofAssemblyRow, "name" | "description" | "items">,
  catalog: AssemblyCatalogEntry[],
): string {
  const text = assemblyAttachmentText(assembly, catalog);
  let bestLabel = "";
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const detector of ATTACHMENT_METHOD_DETECTORS) {
    const match = detector.pattern.exec(text);
    if (match && match.index < bestIndex) {
      bestIndex = match.index;
      bestLabel = detector.label;
    }
  }
  return bestLabel;
}

/**
 * Every attachment method the given assemblies use, in the canonical
 * order above — the permit form's Attachment method dropdown options.
 */
export function attachmentMethodOptions(
  assemblies: Array<Pick<RoofAssemblyRow, "name" | "description" | "items">>,
  catalog: AssemblyCatalogEntry[],
): string[] {
  const text = assemblies.map((assembly) => assemblyAttachmentText(assembly, catalog)).join("\n");
  return ATTACHMENT_METHOD_DETECTORS.filter((detector) => detector.pattern.test(text)).map(
    (detector) => detector.label,
  );
}

/**
 * The permit flow's roofing-system vocabulary (permit-jurisdiction-
 * checklists RoofingSystem) predates assemblies. This is the one mapping
 * between the two: a permit "low_slope" job can be a built-up flat roof
 * or a TPO roof, so both assembly systems are offered; wood shake and
 * "other" have no seeded assemblies.
 */
export function assemblySystemsForPermitSystem(permitSystem: string): AssemblySystem[] {
  switch (permitSystem) {
    case "metal":
      return ["Metal Roof"];
    case "tile":
      return ["Tile Roof"];
    case "asphalt_shingle":
      return ["Shingle Roof"];
    case "low_slope":
      return ["Flat Roof", "TPO"];
    default:
      return [];
  }
}

export function assembliesForPermitSystem<T extends { system: string }>(
  assemblies: T[],
  permitSystem: string,
): T[] {
  const systems = assemblySystemsForPermitSystem(permitSystem) as string[];
  return assemblies.filter((assembly) => systems.includes(assembly.system));
}

// ---------------------------------------------------------------------------
// Starter assemblies. These mirror the seeds in migration
// 0084_roof_assemblies.sql and resolve catalog rows by exact (system,
// item) name; keep the two in step — the drift test in
// src/test/roof-assemblies.test.ts pins the item names to the live
// catalog's. Everything here is a starting point the owner edits in the
// Assemblies settings; nothing is hard-coded into pricing.
// ---------------------------------------------------------------------------

export type AssemblySeedItem = {
  /** Catalog item name(s), in preference order — the first that exists wins. */
  item: string | readonly string[];
  qty_kind: QtyKind;
  qty_factor: number;
  edge?: EdgeKind;
  waste?: boolean;
  note?: string;
};

export type AssemblySeed = {
  name: string;
  system: AssemblySystem;
  description: string;
  items: AssemblySeedItem[];
};

const METAL_COVERING_STACK: AssemblySeedItem[] = [
  { item: "Standing seam metal panels", qty_kind: "per_square", qty_factor: 1, waste: true },
  {
    item: "Metal roof perimeter and transition trim",
    qty_kind: "per_lf",
    qty_factor: 0.1,
    edge: "perimeter",
    note: "10-ft sticks",
  },
  {
    item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
    qty_kind: "per_lf",
    qty_factor: 0.1,
    edge: "eave",
  },
  {
    item: '16" W-Valley Metal Flashing (10ft)',
    qty_kind: "per_lf",
    qty_factor: 0.1,
    edge: "valley",
  },
  {
    item: "Manufacturer-approved panel fasteners",
    qty_kind: "per_square",
    qty_factor: 0.05,
    note: "Clips and screws, about 1 box per 20 squares",
  },
  { item: "Lead / Bullet Pipe Flashing Boots", qty_kind: "per_pipe", qty_factor: 1 },
  { item: "Polyurethane Roof Sealant Tubes", qty_kind: "fixed", qty_factor: 4 },
];

const TILE_COVERING_STACK: AssemblySeedItem[] = [
  {
    item: "Concrete Roof Field Tiles",
    qty_kind: "per_square",
    qty_factor: 92,
    waste: true,
    note: "About 92 pieces per square",
  },
  {
    item: "Barrel / Rake Ridge Tiles",
    qty_kind: "per_lf",
    qty_factor: 1,
    edge: "ridge_hip",
    waste: true,
    note: "About 1 piece per linear ft",
  },
  {
    item: "Bird stop / eave closure (10 ft)",
    qty_kind: "per_lf",
    qty_factor: 0.1,
    edge: "eave",
  },
  {
    item: "26ga Galvalume Tile Drip Edge (10ft)",
    qty_kind: "per_lf",
    qty_factor: 0.1,
    edge: "eave",
  },
  {
    item: '16" W-Valley Metal Flashing (10ft)',
    qty_kind: "per_lf",
    qty_factor: 0.1,
    edge: "valley",
  },
  {
    item: "2-Component Polyurethane Tile Adhesive Kit",
    qty_kind: "per_square",
    qty_factor: 0.2857,
    note: "About 1 kit per 3.5 squares",
  },
  {
    item: "Color-Matched Roof Tile Mortar (50lb)",
    qty_kind: "per_lf",
    qty_factor: 0.2,
    edge: "ridge_hip",
  },
  { item: "Lead / Bullet Pipe Flashing Boots", qty_kind: "per_pipe", qty_factor: 1 },
  { item: "Polyurethane Roof Sealant Tubes", qty_kind: "fixed", qty_factor: 4 },
];

export const ASSEMBLY_SEEDS: AssemblySeed[] = [
  {
    name: "Metal — Polyglass XFR",
    system: "Metal Roof",
    description:
      "Standing-seam metal over a full deck of Polystick XFR self-adhered underlayment — the fire-rated, high-temperature assembly. This is the assembly named on the permit when XFR is the underlayment being installed.",
    items: [
      {
        // Resolve by the product-family name: the catalog row was
        // renamed twice ("Metal-roof approved underlayment" ->
        // "Polystick XFR Underlayment (2 Sq)" -> "(1.5 Sq)") without
        // changing id, so the bare family name prefix-resolves to the
        // one live row whichever suffix it currently carries; the
        // original name stays as an exact fallback.
        item: ["Polystick XFR Underlayment", "Metal-roof approved underlayment"],
        qty_kind: "per_square",
        // NET coverage (coverage audit, migration 0078): the owner
        // fields 1.5 squares net per roll, so 1 / 1.5 = 0.6667 rolls
        // per square.
        qty_factor: 0.6667,
        waste: true,
        note: "About 1.5 squares net per roll — order by net; approval in the material description",
      },
      ...METAL_COVERING_STACK,
    ],
  },
  {
    name: "Metal — VersaShield + 30 lb felt",
    system: "Metal Roof",
    description:
      "Standing-seam metal over ASTM #30 felt with a GAF VersaShield fire-resistant underlayment layer — the assembly named on the permit when the felt + VersaShield stack is installed instead of XFR.",
    items: [
      {
        item: "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
        qty_kind: "per_square",
        qty_factor: 0.5,
        waste: true,
        note: "Mechanically fastened base underlayment — about 2 squares per roll",
      },
      {
        item: "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
        qty_kind: "per_square",
        qty_factor: 0.3158,
        note: "About 3.17 squares net per roll after the 4-in NOA laps (3.5 gross) — order by net",
        waste: true,
      },
      ...METAL_COVERING_STACK,
    ],
  },
  {
    name: "Tile — Polystick",
    system: "Tile Roof",
    description:
      "Concrete tile over a single full-deck layer of Polystick TU Plus self-adhered tile underlayment.",
    items: [
      {
        item: "Polystick TU Plus Tile Underlayment (2 Sq)",
        qty_kind: "per_square",
        qty_factor: 0.5,
        waste: true,
        note: "About 2 squares per roll",
      },
      ...TILE_COVERING_STACK,
    ],
  },
  {
    name: "Tile — Base sheet + cap sheet",
    system: "Tile Roof",
    description:
      "Concrete tile over a mechanically fastened ASTM #30 anchor base sheet with an HVHZ cap sheet — the two-ply tile underlayment assembly.",
    items: [
      {
        item: "ASTM #30 / Anchor Base Sheet (2 Sq)",
        qty_kind: "per_square",
        qty_factor: 0.5,
        waste: true,
      },
      {
        item: "HVHZ Tile Cap Sheet Underlayment (1 Sq)",
        qty_kind: "per_square",
        qty_factor: 1.0204,
        note: "About 0.98 square net per roll — order by net",
        waste: true,
      },
      ...TILE_COVERING_STACK,
    ],
  },
  {
    name: "Shingle — Peel-and-stick (Polystick)",
    system: "Shingle Roof",
    description:
      "Architectural shingles over a full deck of Polystick IR-Xe self-adhered ice & water shield.",
    items: [
      {
        item: [
          "Polystick IR-Xe Ice & Water Shield (2 Sq)",
          "Self-Adhered Peel & Stick Underlayment (2 Sq)",
        ],
        qty_kind: "per_square",
        qty_factor: 0.5556,
        waste: true,
        note: "Full-deck secondary water barrier — about 1.8 squares net per roll, order by net",
      },
      {
        item: "Architectural Shingles (HVHZ Rated)",
        qty_kind: "per_square",
        qty_factor: 3,
        waste: true,
        note: "3 bundles per square",
      },
      {
        item: "Starter Strip Shingles",
        qty_kind: "per_lf",
        qty_factor: 0.05,
        edge: "perimeter",
      },
      {
        item: "Hip & Ridge Cap Shingles",
        qty_kind: "per_lf",
        qty_factor: 0.033,
        edge: "ridge_hip",
        note: "About 33 linear ft per bundle",
      },
      {
        item: "Ridge vent (4 ft)",
        qty_kind: "per_lf",
        qty_factor: 0.25,
        edge: "ridge",
        note: "4-ft sections",
      },
      {
        item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "eave",
      },
      {
        item: '16" W-Valley Metal Flashing (10ft)',
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "valley",
      },
      {
        item: '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)',
        qty_kind: "per_square",
        qty_factor: 0.14,
      },
      {
        item: '1-5/8" Tin Caps + Ring Shank Nails',
        qty_kind: "per_square",
        qty_factor: 0.1,
      },
      { item: "Lead / Bullet Pipe Flashing Boots", qty_kind: "per_pipe", qty_factor: 1 },
      { item: "Polyurethane Roof Sealant Tubes", qty_kind: "fixed", qty_factor: 4 },
    ],
  },
  {
    name: "Shingle — Synthetic",
    system: "Shingle Roof",
    description:
      "Architectural shingles over a mechanically fastened GAF FeltBuster synthetic field, with Polystick peel-and-stick at the eaves and valleys where the water protection matters most.",
    items: [
      {
        item: [
          "Polystick IR-Xe Ice & Water Shield (2 Sq)",
          "Self-Adhered Peel & Stick Underlayment (2 Sq)",
        ],
        qty_kind: "per_square",
        // A quarter of the deck (eaves + valleys) at the IR-Xe net
        // rate: 0.25 x 0.5556 ≈ 0.139 rolls per roof square.
        qty_factor: 0.139,
        note: "Eaves and valleys only — about a quarter of the deck on a typical roof, at the net rate; adjust to the job",
      },
      {
        item: "Synthetic Underlayment — GAF FeltBuster (10 Sq)",
        qty_kind: "per_square",
        qty_factor: 0.1066,
        waste: true,
        note: "Mechanically fastened field underlayment — about 9.38 squares net per roll (10 gross), order by net",
      },
      {
        item: '1-5/8" Tin Caps + Ring Shank Nails',
        qty_kind: "per_square",
        qty_factor: 0.1,
      },
      {
        item: "Architectural Shingles (HVHZ Rated)",
        qty_kind: "per_square",
        qty_factor: 3,
        waste: true,
        note: "3 bundles per square",
      },
      {
        item: "Starter Strip Shingles",
        qty_kind: "per_lf",
        qty_factor: 0.05,
        edge: "perimeter",
      },
      {
        item: "Hip & Ridge Cap Shingles",
        qty_kind: "per_lf",
        qty_factor: 0.033,
        edge: "ridge_hip",
        note: "About 33 linear ft per bundle",
      },
      {
        item: "Ridge vent (4 ft)",
        qty_kind: "per_lf",
        qty_factor: 0.25,
        edge: "ridge",
        note: "4-ft sections",
      },
      {
        item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "eave",
      },
      {
        item: '16" W-Valley Metal Flashing (10ft)',
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "valley",
      },
      {
        item: '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)',
        qty_kind: "per_square",
        qty_factor: 0.14,
      },
      { item: "Lead / Bullet Pipe Flashing Boots", qty_kind: "per_pipe", qty_factor: 1 },
      { item: "Polyurethane Roof Sealant Tubes", qty_kind: "fixed", qty_factor: 4 },
    ],
  },
  {
    name: "TPO — Mechanically attached",
    system: "TPO",
    description:
      "Mechanically attached 60-mil TPO over polyiso insulation — plates and fasteners carry the membrane; bonding adhesive is for laps and terminations.",
    items: [
      {
        item: "Insulation board (4x8 ft)",
        qty_kind: "per_square",
        qty_factor: 3.125,
        waste: true,
        note: "1 board per 32 sq ft",
      },
      { item: "Plates & fasteners", qty_kind: "per_square", qty_factor: 0.08 },
      {
        item: "TPO membrane (10x100 ft roll)",
        qty_kind: "per_square",
        qty_factor: 0.1053,
        waste: true,
        note: "9.5 squares net per roll after 6-in seam laps (10 gross) — order by net",
      },
      {
        item: "Seam tape / cover strip (100 ft)",
        qty_kind: "per_lf",
        qty_factor: 0.01,
        edge: "perimeter",
      },
      {
        item: "Bonding adhesive",
        qty_kind: "per_square",
        qty_factor: 0.05,
        note: "Laps and terminations on mechanically attached assemblies",
      },
      {
        item: "Drip edge / edge metal (10 ft)",
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "perimeter",
      },
      { item: "TPO pipe boots", qty_kind: "per_pipe", qty_factor: 1 },
    ],
  },
  {
    name: "Flat — Torch",
    system: "Flat Roof",
    description:
      "Torch-applied SBS modified bitumen over a mechanically fastened fiberglass base sheet, with polyiso insulation where the assembly is insulated.",
    items: [
      {
        item: "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)",
        qty_kind: "per_square",
        qty_factor: 0.6775,
        waste: true,
        note: "About 1.48 squares net per roll — order by net",
      },
      {
        item: "Polyiso roof insulation board",
        qty_kind: "per_square",
        qty_factor: 3.125,
        waste: true,
        note: "Insulated assemblies — remove this line for uninsulated roofs",
      },
      {
        item: '1-5/8" Tin Caps & 1-1/4" Ring Shank Nails',
        qty_kind: "per_square",
        qty_factor: 0.1,
      },
      {
        item: "SBS Granulated Torch Cap Sheet (1 Sq)",
        qty_kind: "per_square",
        qty_factor: 1.0204,
        waste: true,
        note: "About 0.98 square net per roll — order by net",
      },
      {
        item: "Modified Bitumen Flashing Cement (5 Gal)",
        qty_kind: "per_lf",
        qty_factor: 0.05,
        edge: "perimeter",
      },
      {
        item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "perimeter",
      },
      {
        item: '16" W-Valley Metal Flashing (10ft)',
        qty_kind: "per_lf",
        qty_factor: 0.1,
        edge: "valley",
        note: "Where sloped sections drain onto the flat roof",
      },
      { item: "Lead / Bullet Pipe Flashing Boots", qty_kind: "per_pipe", qty_factor: 1 },
      { item: "Polyurethane Roof Sealant Tubes", qty_kind: "fixed", qty_factor: 4 },
    ],
  },
];

/**
 * Resolve a name-based seed against the live catalog. Items whose names
 * do not resolve are reported in `missing` and left out of the built
 * items (the same graceful behaviour as the migration seed's JOIN), so
 * one renamed material never blocks the whole starter set.
 */
export function resolveAssemblySeed(
  seed: AssemblySeed,
  catalog: AssemblyCatalogEntry[],
): { items: RoofAssemblyItem[]; missing: string[] } {
  const items: RoofAssemblyItem[] = [];
  const missing: string[] = [];
  seed.items.forEach((seedItem, index) => {
    const names = Array.isArray(seedItem.item) ? seedItem.item : [seedItem.item];
    const exact = names
      .map((name) => catalog.find((row) => row.system === seed.system && row.item === name))
      .find((row) => row !== undefined);
    // Prefix fallback: a candidate may name a product family whose
    // catalog row carries a suffix that changes with renames — the XFR
    // row went "(2 Sq)" -> "(1.5 Sq)" without changing id. A prefix
    // resolves only when exactly one row in the system carries it;
    // ambiguity is reported missing, never guessed.
    const prefixed =
      exact ??
      names
        .map((name) => {
          if (name.length < 8) return undefined;
          const rows = catalog.filter(
            (row) => row.system === seed.system && row.item.startsWith(name),
          );
          return rows.length === 1 ? rows[0] : undefined;
        })
        .find((row) => row !== undefined);
    const entry = prefixed;
    if (!entry) {
      missing.push(names[0] ?? "");
      return;
    }
    items.push({
      id: `item-${index + 1}`,
      catalog_id: entry.id,
      qty_kind: seedItem.qty_kind,
      qty_factor: seedItem.qty_factor,
      edge: seedItem.edge ?? null,
      waste: seedItem.waste ?? false,
      note: seedItem.note ?? "",
    });
  });
  return { items, missing };
}

let itemIdCounter = 0;
/** A fresh item id for the assemblies editor. */
export function newAssemblyItemId() {
  itemIdCounter += 1;
  return `item-${Date.now().toString(36)}-${itemIdCounter}`;
}

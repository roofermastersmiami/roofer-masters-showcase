import type { COST_CATEGORIES } from "./advanced-estimate";
import type { ROOF_TYPES as RoofTypeList } from "./instant-estimate-schema";

export type RoofTemplateType = (typeof RoofTypeList)[number];

/**
 * Pricing + materials templates for the Roofer Masters CRM.
 *
 * Fredy's pricing is not set in Roofr (its catalog holds one item,
 * "Roof Replacement", at $0.00), so this module is the source of truth.
 * Everything here is an editable STARTING DEFAULT, stored as data
 * (instant_roof_rates / roof_cost_catalog) — never hard-coded into the
 * estimator. When Fredy edits a rate or a material in the templates UI,
 * the next automatic estimate uses the new value.
 *
 * Rate sources, in priority order: Fredy's own proposal history first,
 * then the live website-estimator test, then the Miami-Dade/Broward
 * market. Where market and Fredy's history disagree, Fredy's history
 * wins and the market range is noted in the basis string.
 *
 * Rates are cents per roofing square (100 sq ft), matching
 * instant_roof_rates.low_cents / high_cents.
 */
export const SUGGESTED_RATES: Record<
  RoofTemplateType,
  { low_cents: number; high_cents: number; basis: string }
> = {
  "Metal Roof": {
    low_cents: 120000,
    high_cents: 140000,
    basis:
      "Fredy: live estimator test 2026-11-29 returned $24,000-$28,000 for 2,000 sq ft; Ricardo Rodriguez proposal $66,472 / 5,684.5 sq ft = $11.69/sq ft. Market (Miami-Dade 2026): $10-$26/sq ft installed.",
  },
  "Tile Roof": {
    low_cents: 107500,
    high_cents: 170000,
    basis:
      "Fredy: Francisco $25,000 / 2,324 sq ft = $10.76/sq ft; Maria Piega $32,000 / 1,870 sq ft = $17.11/sq ft. Market concrete tile: $6-$25/sq ft installed.",
  },
  "Shingle Roof": {
    low_cents: 85000,
    high_cents: 105000,
    basis:
      "Fredy: Annel G. shingle draft $28,350 / 2,758.9 sq ft = $10.28/sq ft; range offered $23,740-$28,350 = $8.60-$10.28/sq ft. Market: $5-$12/sq ft installed.",
  },
  TPO: {
    low_cents: 90000,
    high_cents: 150000,
    basis:
      "Market only (no Fredy history yet): Miami-Dade TPO $6-$17/sq ft installed. Confirm against your first TPO jobs.",
  },
  "Flat Roof": {
    low_cents: 85000,
    high_cents: 130000,
    basis:
      "Market only (no Fredy history yet): modified bitumen $9-$16/sq ft; Republic flat non-insulated $850/sq, insulated $1,300/sq.",
  },
};

/**
 * Waste-factor scenarios shown on material calculations, mirroring the
 * Roofr report shape (0% / 10% / 20%). The material calculator accepts
 * any waste_pct 0-50; these three are the standard presets.
 */
export const WASTE_SCENARIOS = [0, 10, 20] as const;

export type MaterialSeed = {
  system: RoofTemplateType;
  /** Item name matches the LIVE measured-materials import exactly
   *  (materialOrder() in material-order.ts — the calculateRoofTakeoff
   *  line names for metal/shingle/tile/flat and the TPO switch names),
   *  so importMaterials() prices the line automatically via
   *  findCatalogPrice. Do not rename a seed without updating that import
   *  or the auto-pricing silently stops. (The Shingle/Tile/Flat cases in
   *  materialOrder's switch are unreachable — the takeoff return above
   *  them wins — so their shorter names are NOT used here.) */
  item: string;
  description: string;
  category: (typeof COST_CATEGORIES)[number];
  unit: string;
  /** Starter material-only unit cost in cents. Fredy corrects these. */
  unit_cents: number;
  /** Bundled photo file in public/materials/. */
  photo: string;
};

export function templatePhotoPath(photo: string): string {
  return `/materials/${photo}`;
}

/**
 * Starter material stacks per roof type. Unit costs are planning defaults
 * only — Fredy reviews and corrects them in the templates UI.
 *
 * Line-item set mirrors the standard report shape (Roofr material
 * calculations): drip edge, ridge cap, starter, valley metal,
 * ice & water shield, ridge vent — plus the underlayment, covering,
 * fasteners, flashing and ventilation each system needs.
 *
 * Photos are real product photos bundled in public/materials/ (see
 * public/materials/README.md for sources). Two rows may share one photo
 * only when it is the same product family (e.g. shingle bundles).
 */
export const MATERIAL_SEEDS: MaterialSeed[] = [
  // ---- Metal Roof ----
  {
    system: "Metal Roof",
    item: "Polystick XFR Underlayment (2 Sq)",
    description:
      "Polystick XFR by Polyglass — 80-mil self-adhered SBS underlayment with Burn-Shield Technology. Fire-resistant (UL 790 Class A under metal), rated to 265°F, 180-day exposure. Full-deck secondary water barrier under standing-seam metal. Miami-Dade NOA 23-1115.06. About 2 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 18900,
    photo: "xfr-underlayment.jpg",
  },
  {
    system: "Metal Roof",
    item: "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
    description:
      "GAF VersaShield — non-asphaltic fiberglass fire-resistant roof deck protection that doubles as underlayment and slip sheet, helping assemblies reach UL 790 Class A under metal. ASTM D226 Type II; Miami-Dade NOA 26-0807.06. Mechanically fastened; pairs with #30 felt in the VersaShield assembly — the alternative to full peel-and-stick under metal. 42-in x 100-ft roll, about 3.5 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 20500,
    photo: "versashield.jpg",
  },
  {
    system: "Metal Roof",
    item: "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
    description:
      "ASTM D226 Type II #30 asphalt-saturated felt, 36-in x 72-ft roll, about 2 squares per roll. The felt ply under VersaShield in the mechanically fastened metal assembly, fastened with tin caps and ring-shank nails.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 3900,
    photo: "felt-30.jpg",
  },
  {
    system: "Metal Roof",
    item: "Polystick MTS Plus High-Temp Underlayment (2 Sq)",
    description:
      "Polystick MTS PLUS by Polyglass — 60-mil self-adhered high-temperature underlayment with ADESO dual-compound technology over a fiberglass mat. Slip-resistant film surface, rated to 265°F, up to 180-day exposure. Self-adhered secondary water barrier under metal panels and mechanically attached tile. ASTM D1970; Miami-Dade NOA 25-0121.12. About 2 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 15000,
    photo: "polystick-mts-plus.jpg",
  },
  {
    system: "Metal Roof",
    item: "ASTM #15 Felt Underlayment — D226 Type I (4 Sq)",
    description:
      "ASTM D226 Type I #15 asphalt-saturated felt, 36-in x 144-ft roll, 4 squares per roll. The lighter felt ply option under VersaShield in the mechanically fastened metal assembly, for jobs that run Type I instead of #30. Fastened with tin caps and ring-shank nails.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 3300,
    photo: "felt-15.jpg",
  },
  {
    system: "Metal Roof",
    item: "Standing seam metal panels",
    description:
      "24-gauge Galvalume standing-seam panels, 16-in net coverage, Kynar 500 PVDF finish. HVHZ approved. Measured cut lists are priced per plane in the takeoff.",
    category: "materials",
    unit: "square",
    unit_cents: 47500,
    photo: "metal-panels.jpg",
  },
  {
    system: "Metal Roof",
    item: "Metal roof perimeter and transition trim",
    description:
      "Custom-fabricated perimeter and transition trim, 10-ft sticks. Ridge, eave, rake and wall transitions.",
    category: "flashing",
    unit: "stick",
    unit_cents: 2800,
    photo: "metal-trim.jpg",
  },
  {
    system: "Metal Roof",
    item: "Manufacturer-approved panel fasteners",
    description:
      "Stainless panel clips and screws per the panel manufacturer's spec. Floating clips for thermal movement.",
    category: "fasteners",
    unit: "box",
    unit_cents: 9500,
    photo: "fasteners-box.jpg",
  },
  {
    system: "Metal Roof",
    item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
    description: "26-gauge 3x3 in HVHZ drip edge, 10-ft sticks. Eaves and rakes.",
    category: "drip_edge",
    unit: "stick",
    unit_cents: 1400,
    photo: "drip-edge.jpg",
  },
  {
    system: "Metal Roof",
    item: '16" W-Valley Metal Flashing (10ft)',
    description: "16-in W-valley metal flashing, 10-ft sticks. Open valleys.",
    category: "flashing",
    unit: "stick",
    unit_cents: 2200,
    photo: "valley-flashing.jpg",
  },
  {
    system: "Metal Roof",
    item: "Lead / Bullet Pipe Flashing Boots",
    description: "Lead pipe flashing boots for plumbing vents and penetrations.",
    category: "flashing",
    unit: "each",
    unit_cents: 1800,
    photo: "pipe-boot.jpg",
  },
  {
    system: "Metal Roof",
    item: "Polyurethane Roof Sealant Tubes",
    description: "Polyurethane roof sealant for flashing joints and penetrations.",
    category: "accessories",
    unit: "tube",
    unit_cents: 900,
    photo: "sealant.jpg",
  },
  // ---- Shingle Roof ----
  {
    system: "Shingle Roof",
    item: "Architectural Shingles (HVHZ Rated)",
    description: "HVHZ-rated architectural (laminate) asphalt shingles. 3 bundles per square.",
    category: "materials",
    unit: "bundle",
    unit_cents: 3800,
    photo: "shingles-bundle.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Starter Strip Shingles",
    description: "Starter strip shingles for eaves and rakes.",
    category: "materials",
    unit: "bundle",
    unit_cents: 3000,
    photo: "shingles-bundle.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Hip & Ridge Cap Shingles",
    description: "Hip and ridge cap shingles, matching the field shingle.",
    category: "ridge_caps",
    unit: "bundle",
    unit_cents: 5500,
    photo: "ridge-cap-shingles.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Self-Adhered Peel & Stick Underlayment (2 Sq)",
    description:
      "Self-adhered peel & stick underlayment, 2 squares per roll. The ice & water shield / secondary water barrier across the deck. HVHZ requirement.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 9500,
    photo: "peel-stick.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Polystick IR-Xe Ice & Water Shield (2 Sq)",
    description:
      "Polystick IR-Xe by Polyglass — self-adhered ice & water protection underlayment made for shingle roofs. Fiberglass-reinforced rubberized asphalt with a granular skid-resistant surface; ASTM D1970 nail sealability, 90-day exposure. The Polystick full-deck secondary water barrier under shingles. About 2 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 8900,
    photo: "polystick-ir-xe.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Synthetic Underlayment — GAF FeltBuster (10 Sq)",
    description:
      "GAF FeltBuster synthetic roofing underlayment — mechanically fastened synthetic upgrade over asphalt felt for shingle decks. Lightweight 48-in x 250-ft roll, 10 squares per roll. Secondary wind-driven rain protection for decks not specified full peel-and-stick.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 10900,
    photo: "synthetic-underlayment.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Synthetic Underlayment — GAF Tiger Paw (10 Sq)",
    description:
      "GAF Tiger Paw — premium synthetic roof deck protection, non-woven polypropylene with a deck-side moisture-absorbing coating. At least 600% greater tear strength than standard #30 felt. ASTM D226 and D4869; ICC-ES ESR-3286; Miami-Dade County Approved. The premium synthetic tier above FeltBuster. 48-in x 250-ft roll, 10 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 19500,
    photo: "tiger-paw.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Synthetic Underlayment — GAF Deck-Armor (10 Sq)",
    description:
      "GAF Deck-Armor — premium breathable synthetic roof deck protection; spunbond polypropylene lets trapped roof-system moisture escape (16 perms) instead of condensing in the deck. At least 600% greater tear strength than standard #30 felt; UV-stable up to 180 days. Meets ASTM D8257 and the physical requirements of ASTM D226 Type II. 48-in x 250-ft roll, 10 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 34900,
    photo: "deck-armor.jpg",
  },
  {
    system: "Shingle Roof",
    item: "ASTM #15 Felt Underlayment — D226 Type I (4 Sq)",
    description:
      "ASTM D226 Type I #15 asphalt-saturated felt, 36-in x 144-ft roll, 4 squares per roll. The traditional mechanically fastened felt underlayment under asphalt shingles. Fastened with tin caps and nails.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 3300,
    photo: "felt-15.jpg",
  },
  {
    system: "Shingle Roof",
    item: '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)',
    description: "1-1/4 in galvanized ring-shank coil nails, 7,200 per box.",
    category: "fasteners",
    unit: "box",
    unit_cents: 4500,
    photo: "coil-nails.jpg",
  },
  {
    system: "Shingle Roof",
    item: '1-5/8" Tin Caps + Ring Shank Nails',
    description: "1-5/8 in tin caps with ring-shank nails for underlayment fastening.",
    category: "fasteners",
    unit: "box",
    unit_cents: 3800,
    photo: "tin-caps.jpg",
  },
  {
    system: "Shingle Roof",
    item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
    description: "26-gauge 3x3 in HVHZ drip edge, 10-ft sticks. Eaves and rakes.",
    category: "drip_edge",
    unit: "stick",
    unit_cents: 1400,
    photo: "drip-edge.jpg",
  },
  {
    system: "Shingle Roof",
    item: '16" W-Valley Metal Flashing (10ft)',
    description: "16-in W-valley metal flashing, 10-ft sticks. Open valleys.",
    category: "flashing",
    unit: "stick",
    unit_cents: 2200,
    photo: "valley-flashing.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Lead / Bullet Pipe Flashing Boots",
    description: "Lead pipe flashing boots for plumbing vents and penetrations.",
    category: "flashing",
    unit: "each",
    unit_cents: 1800,
    photo: "pipe-boot.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Polyurethane Roof Sealant Tubes",
    description: "Polyurethane roof sealant for flashing joints and penetrations.",
    category: "accessories",
    unit: "tube",
    unit_cents: 900,
    photo: "sealant.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Ridge vent (4 ft)",
    description: "Shingle-over ridge vent, 4-ft sections. Ridge ventilation for the attic.",
    category: "accessories",
    unit: "piece",
    unit_cents: 2200,
    photo: "ridge-vent.jpg",
  },
  // ---- Tile Roof ----
  {
    system: "Tile Roof",
    item: "Concrete Roof Field Tiles",
    description: "Concrete field tiles. About 92 pieces per square.",
    category: "materials",
    unit: "piece",
    unit_cents: 175,
    photo: "concrete-tiles.jpg",
  },
  {
    system: "Tile Roof",
    item: "Barrel / Rake Ridge Tiles",
    description: "Barrel / rake ridge tiles for hips and ridges.",
    category: "ridge_caps",
    unit: "piece",
    unit_cents: 650,
    photo: "ridge-tiles.jpg",
  },
  {
    system: "Tile Roof",
    item: "ASTM #30 / Anchor Base Sheet (2 Sq)",
    description:
      "ASTM #30 anchor base sheet, 2 squares per roll. Mechanically fastened base ply under tile.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 5500,
    photo: "base-sheet.jpg",
  },
  {
    system: "Tile Roof",
    item: "HVHZ Tile Cap Sheet Underlayment (1 Sq)",
    description:
      "HVHZ tile cap sheet underlayment, 1 square per roll. The secondary water barrier over the base sheet.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 8500,
    photo: "sbs-cap-sheet.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polystick TU Plus Tile Underlayment (2 Sq)",
    description:
      "Polystick TU PLUS by Polyglass — 80-mil self-adhered tile underlayment with ADESO dual-compound self-adhered technology. Dual reinforced (fiberglass mat plus polyester surface fabric) with SEALLap factory lap treatment; rated to 265°F, up to 360-day exposure. For foam-set and mechanically fastened tile. About 2 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 16500,
    photo: "polystick-tu-plus.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polystick MTS Plus High-Temp Underlayment (2 Sq)",
    description:
      "Polystick MTS PLUS by Polyglass — 60-mil self-adhered high-temperature underlayment with ADESO dual-compound technology over a fiberglass mat. Slip-resistant film surface, rated to 265°F, up to 180-day exposure. Self-adhered secondary water barrier under metal panels and mechanically attached tile. ASTM D1970; Miami-Dade NOA 25-0121.12. About 2 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 15000,
    photo: "polystick-mts-plus.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polystick TU MAX Tile Underlayment (2 Sq)",
    description:
      "Polystick TU MAX by Polyglass — 60-mil self-adhered tile underlayment with ADESO dual-compound technology, built for adhesive foam-set tile. Polyester reinforced surface fabric engineered for strong foam adhesion, with SEALLap factory lap treatment; up to 180-day exposure. ASTM D1970; Miami-Dade NOA 25-0121.12. About 2 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 14900,
    photo: "polystick-tu-max.jpg",
  },
  {
    system: "Tile Roof",
    item: "2-Component Polyurethane Tile Adhesive Kit",
    description:
      "2-component polyurethane tile adhesive kit (Tile Bond / Storm Bond type). About 1 kit per 3.5 squares.",
    category: "fasteners",
    unit: "kit",
    unit_cents: 21000,
    photo: "tile-foam.jpg",
  },
  {
    system: "Tile Roof",
    item: "Color-Matched Roof Tile Mortar (50lb)",
    description: "Color-matched roof tile mortar, 50-lb bags, for hips and ridges.",
    category: "other",
    unit: "bag",
    unit_cents: 1400,
    photo: "mortar-bag.jpg",
  },
  {
    system: "Tile Roof",
    item: "26ga Galvalume Tile Drip Edge (10ft)",
    description: "26-gauge Galvalume tile drip edge, 10-ft sticks.",
    category: "drip_edge",
    unit: "stick",
    unit_cents: 1400,
    photo: "drip-edge.jpg",
  },
  {
    system: "Tile Roof",
    item: '16" W-Valley Metal Flashing (10ft)',
    description: "16-in W-valley metal flashing, 10-ft sticks. Open valleys.",
    category: "flashing",
    unit: "stick",
    unit_cents: 2200,
    photo: "valley-flashing.jpg",
  },
  {
    system: "Tile Roof",
    item: "Bird stop / eave closure (10 ft)",
    description: "Bird stop / eave closure for tile eaves, 10-ft sticks.",
    category: "accessories",
    unit: "piece",
    unit_cents: 1200,
    photo: "metal-trim.jpg",
  },
  {
    system: "Tile Roof",
    item: "Lead / Bullet Pipe Flashing Boots",
    description: "Lead pipe flashing boots for plumbing vents and penetrations.",
    category: "flashing",
    unit: "each",
    unit_cents: 1800,
    photo: "pipe-boot.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polyurethane Roof Sealant Tubes",
    description: "Polyurethane roof sealant for flashing joints and penetrations.",
    category: "accessories",
    unit: "tube",
    unit_cents: 900,
    photo: "sealant.jpg",
  },
  // ---- TPO ----
  {
    system: "TPO",
    item: "TPO membrane (10x100 ft roll)",
    description:
      "60-mil TPO single-ply membrane, 10x100 ft roll (10 squares). Reflective white, heat-welded seams.",
    category: "materials",
    unit: "roll",
    unit_cents: 85000,
    photo: "tpo-membrane.jpg",
  },
  {
    system: "TPO",
    item: "Insulation board (4x8 ft)",
    description: "Polyiso insulation board, 4x8 ft sheets. About 1 board per 32 sq ft.",
    category: "materials",
    unit: "board",
    unit_cents: 3200,
    photo: "polyiso.jpg",
  },
  {
    system: "TPO",
    item: "Plates & fasteners",
    description: "Membrane plates and fasteners for mechanically attached TPO.",
    category: "fasteners",
    unit: "bucket",
    unit_cents: 12000,
    photo: "fasteners-box.jpg",
  },
  {
    system: "TPO",
    item: "Bonding adhesive",
    description: "TPO bonding adhesive for fully adhered membrane.",
    category: "accessories",
    unit: "pail",
    unit_cents: 6500,
    photo: "flashing-cement.jpg",
  },
  {
    system: "TPO",
    item: "Seam tape / cover strip (100 ft)",
    description: "TPO seam tape / cover strip, 100-ft rolls, for seams and repairs.",
    category: "accessories",
    unit: "roll",
    unit_cents: 4500,
    photo: "peel-stick.jpg",
  },
  {
    system: "TPO",
    item: "TPO pipe boots",
    description: "Pre-formed TPO pipe boots for penetrations.",
    category: "flashing",
    unit: "each",
    unit_cents: 3500,
    photo: "pipe-boot.jpg",
  },
  {
    system: "TPO",
    item: "Drip edge / edge metal (10 ft)",
    description: "Drip edge / edge metal, 10-ft sticks. Perimeter.",
    category: "drip_edge",
    unit: "stick",
    unit_cents: 1400,
    photo: "drip-edge.jpg",
  },
  // ---- Flat Roof ----
  {
    system: "Flat Roof",
    item: "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)",
    description: "SBS smooth / fiberglass base sheet, 1.5 squares per roll.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 6800,
    photo: "base-sheet.jpg",
  },
  {
    system: "Flat Roof",
    item: "SBS Granulated Torch Cap Sheet (1 Sq)",
    description: "SBS granulated torch-applied cap sheet, 1 square per roll.",
    category: "materials",
    unit: "roll",
    unit_cents: 9500,
    photo: "sbs-cap-sheet.jpg",
  },
  {
    system: "Flat Roof",
    item: "SBS Granulated Self-Adhered Cap Sheet (1 Sq)",
    description: "SBS granulated self-adhered cap sheet, 1 square per roll. Peel-and-stick jobs.",
    category: "materials",
    unit: "roll",
    unit_cents: 10500,
    photo: "sbs-cap-sheet.jpg",
  },
  {
    system: "Flat Roof",
    item: "Modified Bitumen Flashing Cement (5 Gal)",
    description: "Modified bitumen flashing cement, 5-gallon pails, for flashings and details.",
    category: "accessories",
    unit: "pail",
    unit_cents: 5500,
    photo: "flashing-cement.jpg",
  },
  {
    system: "Flat Roof",
    item: '1-5/8" Tin Caps & 1-1/4" Ring Shank Nails',
    description: "1-5/8 in tin caps and 1-1/4 in ring-shank nails for base sheet fastening.",
    category: "fasteners",
    unit: "box",
    unit_cents: 3800,
    photo: "tin-caps.jpg",
  },
  {
    system: "Flat Roof",
    item: '26ga 3"x3" HVHZ Drip Edge (10ft)',
    description: "26-gauge 3x3 in HVHZ drip edge, 10-ft sticks. Perimeter.",
    category: "drip_edge",
    unit: "stick",
    unit_cents: 1400,
    photo: "drip-edge.jpg",
  },
  {
    system: "Flat Roof",
    item: '16" W-Valley Metal Flashing (10ft)',
    description:
      "16-in W-valley metal flashing, 10-ft sticks. Valleys draining into flat sections.",
    category: "flashing",
    unit: "stick",
    unit_cents: 2200,
    photo: "valley-flashing.jpg",
  },
  {
    system: "Flat Roof",
    item: "Lead / Bullet Pipe Flashing Boots",
    description: "Lead pipe flashing boots for flat-roof penetrations.",
    category: "flashing",
    unit: "each",
    unit_cents: 1800,
    photo: "pipe-boot.jpg",
  },
  {
    system: "Flat Roof",
    item: "Polyurethane Roof Sealant Tubes",
    description: "Polyurethane roof sealant for flashing joints and penetrations.",
    category: "accessories",
    unit: "tube",
    unit_cents: 900,
    photo: "sealant.jpg",
  },
  {
    system: "Flat Roof",
    item: "Polyiso roof insulation board",
    description:
      "Polyiso roof insulation board, 4x8 ft. For insulated flat assemblies (Roofr's insulated flat benchmark is $1,300/sq).",
    category: "materials",
    unit: "board",
    unit_cents: 3200,
    photo: "polyiso.jpg",
  },
];

export function materialSeedsFor(system: RoofTemplateType): MaterialSeed[] {
  return MATERIAL_SEEDS.filter((seed) => seed.system === system);
}

/** The standard report line-item set (Roofr material calculations):
 *  drip edge, ridge cap, starter, valley metal, ice & water shield,
 *  ridge vent. Used by the template coverage test. */
export const STANDARD_LINE_ITEMS = [
  "drip edge",
  "ridge cap",
  "starter",
  "valley",
  "ice & water",
  "ridge vent",
] as const;

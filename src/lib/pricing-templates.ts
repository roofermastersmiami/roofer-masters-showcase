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
    item: "Polystick XFR Underlayment (1.5 Sq)",
    description:
      "Polystick XFR by Polyglass — 80-mil self-adhered SBS underlayment with Burn-Shield Technology. Fire-resistant (UL 790 Class A under metal), rated to 265°F, 180-day exposure. Full-deck secondary water barrier under standing-seam metal. Miami-Dade NOA 23-1115.06. Roll 39-3/8 in x 49 ft: 1.6 squares gross per roll; about 1.5 squares net installed coverage after laps (Polyglass PDS net figure, confirmed in the field) — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 18900,
    photo: "xfr-underlayment.jpg",
  },
  {
    system: "Metal Roof",
    item: "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
    description:
      "GAF VersaShield — non-asphaltic fiberglass fire-resistant roof deck protection that doubles as underlayment and slip sheet, helping assemblies reach UL 790 Class A under metal. ASTM D226 Type II; Miami-Dade NOA 26-0807.06. Mechanically fastened; pairs with #30 felt in the VersaShield assembly — the alternative to full peel-and-stick under metal. 42-in x 100-ft roll: 3.5 squares gross per roll; about 3.17 squares net after the minimum 4-in laps its NOA requires — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 20500,
    photo: "versashield.jpg",
  },
  {
    system: "Metal Roof",
    item: "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
    description:
      "ASTM D226 Type II #30 asphalt-saturated felt, 36-in x 72-ft roll: 2.16 squares gross per roll; 2 squares net after the standard 2-in laps — order by net. The felt ply under VersaShield in the mechanically fastened metal assembly, fastened with tin caps and ring-shank nails.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 3900,
    photo: "felt-30.jpg",
  },
  {
    system: "Metal Roof",
    item: "Polystick MTS Plus High-Temp Underlayment (2 Sq)",
    description:
      "Polystick MTS PLUS by Polyglass — 60-mil self-adhered high-temperature underlayment with ADESO dual-compound technology over a fiberglass mat. Slip-resistant film surface, rated to 265°F, up to 180-day exposure. Self-adhered secondary water barrier under metal panels and mechanically attached tile. ASTM D1970; Miami-Dade NOA 25-0121.12. Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 15000,
    photo: "polystick-mts-plus.jpg",
  },
  {
    system: "Metal Roof",
    item: "ASTM #15 Felt Underlayment — D226 Type I (4 Sq)",
    description:
      "ASTM D226 Type I #15 asphalt-saturated felt, 36-in x 144-ft roll: 4.32 squares gross per roll; 4 squares net after the standard 2-in laps — order by net. The lighter felt ply option under VersaShield in the mechanically fastened metal assembly, for jobs that run Type I instead of #30. Fastened with tin caps and ring-shank nails.",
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
    item: "Counter Flashing 5 in x 10 ft",
    description:
      "Counter flashing, 5 in x 10 ft — 26-gauge galvanized steel counter flashing (Gibraltar CF5G-26 type) with the 1/2 in top leg that tucks into a reglet or saw kerf in masonry. Covers and protects the top edge of step or base flashing at chimneys and walls; the two-piece detail lets the roof flashing move and be serviced without disturbing the counter flashing.",
    category: "flashing",
    unit: "stick",
    unit_cents: 1970,
    photo: "counter-flashing.jpg",
  },
  {
    system: "Metal Roof",
    item: "Aluminum Roll Flashing Coil 14 in x 50 ft",
    description:
      "Aluminum roll flashing, 14 in x 50 ft (Amerimax 68014) — .0078 in mill-finish aluminum coil stock for field-bent flashings: valleys, chimney saddles, roof-to-wall transitions and custom trim profiles. Cut and brake to the profile the detail needs; aluminum never rusts.",
    category: "flashing",
    unit: "roll",
    unit_cents: 7189,
    photo: "flashing-coil.jpg",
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
  {
    system: "Metal Roof",
    item: "Metal Roof Touch-Up Paint Aerosol",
    description:
      "Metal roof touch-up paint, 12 oz aerosol — color-matched touch-up for Kynar 500 / PVDF and SMP panel finishes (Precision Color by Raabe type). Covers scratches, cut edges and fastener heads so field damage never becomes a corrosion start. Color is selected per job to match the panel finish; spot touch-up only, not a panel coating.",
    category: "accessories",
    unit: "can",
    unit_cents: 1995,
    photo: "touch-up-paint.jpg",
  },
  {
    system: "Metal Roof",
    item: "Foam Closure Strips (3 ft)",
    description:
      "Foam closure strips, 3-ft profiled polyethylene foam for corrugated and ribbed metal panels. Seals the panel profile at eaves, ridges and transitions against wind-driven rain, insects and embers. Standing-seam roofs use metal Z closures instead.",
    category: "accessories",
    unit: "piece",
    unit_cents: 220,
    photo: "foam-closures.jpg",
  },
  {
    system: "Metal Roof",
    item: "Butyl Tape Sealant (3/8 in x 45 ft)",
    description:
      "Butyl tape sealant, 3/32 x 3/8 in, 45-ft rolls. The standard sealant under panel side laps, closures, trim and fastener penetrations on metal roofs.",
    category: "accessories",
    unit: "roll",
    unit_cents: 749,
    photo: "butyl-tape.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 6 in. K-Style Aluminum Gutter (10 ft)",
    description:
      "6-in K-style aluminum gutter, 10-ft sections (Amerimax type). The standard residential gutter, paired with 3x4 downspouts in Miami-Dade.",
    category: "materials",
    unit: "stick",
    unit_cents: 2398,
    photo: "gutter-6in.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 3x4 Aluminum Downspout (10 ft)",
    description:
      "3 x 4 in rectangular aluminum downspout, 10-ft sections. The standard downspout size for 6-in K-style gutter.",
    category: "materials",
    unit: "stick",
    unit_cents: 2299,
    photo: "downspout-3x4.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 3x4 Downspout Elbows (A/B)",
    description:
      "3 x 4 in aluminum downspout elbows, A (front) and B (side) styles. Two per downspout at the gutter outlet plus one at the base.",
    category: "accessories",
    unit: "each",
    unit_cents: 698,
    photo: "gutter-elbow.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 6 in. Hidden Hangers with Screw",
    description:
      "6-in aluminum hidden gutter hangers with a pre-inserted screw. Space no more than 24-36 in apart along the gutter run.",
    category: "fasteners",
    unit: "each",
    unit_cents: 418,
    photo: "gutter-hanger.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 6 in. End Caps",
    description:
      "6-in K-style aluminum gutter end caps, left and right. Seal the ends of each gutter run.",
    category: "accessories",
    unit: "each",
    unit_cents: 298,
    photo: "gutter-end-cap.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 6 in. End with 3x4 Drop Outlet",
    description:
      "6-in K-style aluminum gutter end with a built-in 3x4 drop outlet — ends a run and drops straight into the downspout.",
    category: "accessories",
    unit: "each",
    unit_cents: 1398,
    photo: "gutter-outlet.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — Stainless Micro-Mesh Gutter Guards (48 ft kit)",
    description:
      "Raptor Gutter Guard Super, by Gutterglove — stainless steel micro-mesh guards for 6 and 7 in gutters: V-bend trough design in an aluminum frame, 48 ft kit (twelve 4 ft sections) with self-tapping screws included. Screens out leaves, pine needles and shingle grit while passing heavy rain; 30-year warranty.",
    category: "accessories",
    unit: "kit",
    unit_cents: 15499,
    photo: "gutter-guard.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — Aluminum Gutter Coil .027 (per ft)",
    description:
      "Aluminum gutter coil, .027 in, 15 in wide — the coil stock fed through the seamless gutter machine to form 6 in K-style gutters on site. Priced per linear foot of coil (about 0.48 lb per ft); baked enamel finish, color selected per job.",
    category: "materials",
    unit: "ft",
    unit_cents: 299,
    photo: "gutter-coil.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 6 in. Half-Round Aluminum Gutter (10 ft)",
    description:
      "6-in half-round aluminum gutter, 10-ft sections (Amerimax L10HG6 type) — single-bead roll-formed half-round profile for traditional and historic-look homes. Hangs on circle brackets or hidden hangers; pairs with round downspouts.",
    category: "materials",
    unit: "stick",
    unit_cents: 8898,
    photo: "gutter-half-round.jpg",
  },
  {
    system: "Metal Roof",
    item: "Gutter — 6 in. K-Style Copper Gutter (per ft)",
    description:
      "6-in K-style copper gutter, 16 oz copper — the premium gutter for high-end and historic work: sold in 10 and 20 ft sections, priced per linear foot. Soldered joints, develops its protective patina over time, and outlasts aluminum several times over. Keep copper isolated from aluminum and steel to prevent galvanic corrosion.",
    category: "materials",
    unit: "ft",
    unit_cents: 1379,
    photo: "gutter-copper.jpg",
  },
  {
    system: "Metal Roof",
    item: "Solar Attic Fan 25W (QuietCool AFR SLR-25)",
    description:
      "QuietCool AFR SLR-25 solar attic fan — roof-mount solar attic ventilator with a 25 W panel moving 927 CFM, sized for attics up to about 1,200 sq ft. The included AC/DC inverter switches it to house power after sundown for 24/7 runtime, with an adjustable built-in thermostat. No electrician or wiring run; the AFR line is windstorm certified in Florida and Texas. 15-year warranty.",
    category: "accessories",
    unit: "each",
    unit_cents: 30900,
    photo: "solar-attic-fan.jpg",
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
    item: "TAMKO Heritage Architectural Shingles",
    description:
      "TAMKO Heritage architectural (laminated) asphalt shingles, 13-1/4 x 39-3/8 in at 5-5/8 in exposure; 3 bundles (64 shingles) per sales square. ASTM D3462; ASTM D3161 Class F / D7158 Class H wind; UL 790 Class A; UL 2218 Class 3 impact. 110 mph standard wind warranty, 130 mph with the TAMKO High Wind Application. Miami-Dade NOA 26-0331.03.",
    category: "materials",
    unit: "bundle",
    unit_cents: 3797,
    photo: "tamko-heritage.jpg",
  },
  {
    system: "Shingle Roof",
    item: "TAMKO Titan XT Premium Architectural Shingles",
    description:
      "TAMKO Titan XT premium architectural shingles — the top of the TAMKO Proline: fiberglass-mat laminate, 13-1/4 x 39-3/8 in at 5-5/8 in exposure, about 32.8 sq ft per bundle, 3 bundles per square. Rapid Fire Zone expanded 1-1/2 in nailing area with a 2 in polyester reinforcing strip in the common bond and Advanced Fusion sealants; UL 2218 Class 3 impact resistance. 160 mph WindGUARD wind warranty when installed with TAMKO starter and hip & ridge per the Titan XT High Wind Application Instructions; limited lifetime warranty. Miami-Dade NOA 26-0331.03 (expires Dec 1, 2030). TAMKO sells no separate Titan XT starter or hip & ridge — the TAMKO 10 in. Starter and Heritage Hip & Ridge IR rows are its system components.",
    category: "materials",
    unit: "bundle",
    unit_cents: 3997,
    photo: "tamko-titan-xt.jpg",
  },
  {
    system: "Shingle Roof",
    item: "GAF Timberline HDZ Architectural Shingles",
    description:
      "GAF Timberline HDZ architectural shingles with LayerLock technology and the StrikeZone nailing area; 13-1/4 x 39-3/8 in at 5-5/8 in exposure, 3 bundles per square. StainGuard Plus 25-year algae protection, UL 2218 Class 3 impact, ASTM D3161 Class F / D7158 Class H wind; WindProven unlimited wind warranty with GAF accessories. Miami-Dade NOA 22-1221.04.",
    category: "materials",
    unit: "bundle",
    unit_cents: 4497,
    photo: "gaf-timberline-hdz.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Owens Corning TruDefinition Duration Shingles",
    description:
      "Owens Corning TruDefinition Duration architectural shingles with SureNail Technology fabric nailing strip; 13-1/4 x 39-3/8 in at 5-5/8 in exposure, 3 bundles per square. 130 mph wind warranty (up to 160 mph with Owens Corning system components), UL 2218 Class 3 impact, StreakGuard algae resistance.",
    category: "materials",
    unit: "bundle",
    unit_cents: 4297,
    photo: "oc-duration.jpg",
  },
  {
    system: "Shingle Roof",
    item: "CertainTeed Landmark Architectural Shingles",
    description:
      "CertainTeed Landmark architectural shingles with the NailTrak wide nailing area; 13-1/4 x 38-3/4 in at 5-5/8 in exposure, 3 bundles per square. StreakFighter algae resistance, UL 2218 Class 3 impact, 110 mph wind warranty (160 mph with CertainTeed starter and hip & ridge). Miami-Dade NOA 26-0706.02.",
    category: "materials",
    unit: "bundle",
    unit_cents: 4031,
    photo: "certainteed-landmark.jpg",
  },
  {
    system: "Shingle Roof",
    item: "IKO Cambridge Architectural Shingles",
    description:
      "IKO Cambridge architectural shingles in the oversized Advantage format, 40-7/8 x 13-3/4 in at 5-7/8 in exposure — 3 bundles make a true 100 sq ft square. FastLock sealant, Class 3 impact resistance, 110 mph wind warranty (130 mph high-wind application). Miami-Dade product approval.",
    category: "materials",
    unit: "bundle",
    unit_cents: 5600,
    photo: "iko-cambridge.jpg",
  },
  {
    system: "Shingle Roof",
    item: "IKO Dynasty Performance Shingles",
    description:
      "IKO Dynasty performance architectural shingles — ArmourZone reinforced nailing area with a tear-resistant reinforcing band, oversized 40-7/8 x 13-3/4 in format at 5-7/8 in exposure, 3 bundles per true square. Class 3 impact resistance; 130 mph wind warranty with high-wind application.",
    category: "materials",
    unit: "bundle",
    unit_cents: 6164,
    photo: "iko-dynasty.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Atlas Pinnacle Pristine Shingles (Scotchgard)",
    description:
      "Atlas Pinnacle Pristine architectural shingles in the wide HP42 format, 42 x 14 in at 6 in exposure, 3 bundles per square. 3M Scotchgard protector with a lifetime algae warranty, 130 mph wind warranty, Class 3 impact resistance. Florida product approved, Miami-Dade approved.",
    category: "materials",
    unit: "bundle",
    unit_cents: 3400,
    photo: "atlas-pinnacle.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Starter Strip Shingles",
    description: "Starter strip shingles for eaves and rakes. About 100 linear ft per bundle.",
    category: "materials",
    unit: "bundle",
    unit_cents: 3000,
    photo: "shingles-bundle.jpg",
  },
  {
    system: "Shingle Roof",
    item: "TAMKO 10 in. Starter Strip Shingles",
    description:
      "TAMKO 10 in. Starter — self-sealing fiberglass asphalt starter course shingles, 10 x 40 in, about 100 linear ft per bundle (30 pieces). Eaves and rakes; a required component of TAMKO high-wind warranty applications.",
    category: "materials",
    unit: "bundle",
    unit_cents: 5999,
    photo: "tamko-starter.jpg",
  },
  {
    system: "Shingle Roof",
    item: "GAF Pro-Start Starter Strip Shingles",
    description:
      "GAF Pro-Start starter strip shingles — pre-cut, self-sealing starter course with a factory-applied adhesive strip for eaves and rakes. About 120 linear ft per bundle.",
    category: "materials",
    unit: "bundle",
    unit_cents: 5497,
    photo: "gaf-pro-start.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Owens Corning Starter Strip PLUS Shingles",
    description:
      "Owens Corning Starter Strip PLUS — continuous-adhesive starter shingles for eaves and rakes; each piece cuts to three lengths to cut waste. About 105 linear ft per bundle.",
    category: "materials",
    unit: "bundle",
    unit_cents: 5747,
    photo: "oc-starter-plus.jpg",
  },
  {
    system: "Shingle Roof",
    item: "CertainTeed SwiftStart Starter Shingles",
    description:
      "CertainTeed SwiftStart starter shingles — metric starter course that splits into two strips for eaves and rakes, sized to pair with Landmark shingles. 116 linear ft per bundle.",
    category: "materials",
    unit: "bundle",
    unit_cents: 6435,
    photo: "certainteed-swiftstart.jpg",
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
    item: "TAMKO Heritage Hip & Ridge IR Shingles",
    description:
      "TAMKO Heritage Hip and Ridge IR — 12-1/4 x 12 in impact-resistant cap shingles, UL 2218 Class 4, about 33.3 linear ft per bundle. Color-matched cap for Heritage field shingles; UL 790 Class A fire and ASTM D3161 Class F wind ratings.",
    category: "ridge_caps",
    unit: "bundle",
    unit_cents: 7297,
    photo: "tamko-hip-ridge.jpg",
  },
  {
    system: "Shingle Roof",
    item: "GAF TimberTex Hip & Ridge Cap Shingles",
    description:
      "GAF TimberTex premium hip and ridge cap shingles — extra-large, double-layer caps for a deep dimensional ridge look, color-matched to Timberline field shingles. 20 linear ft per bundle (30 pieces).",
    category: "ridge_caps",
    unit: "bundle",
    unit_cents: 6415,
    photo: "gaf-timbertex.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Owens Corning ProEdge Hip & Ridge Shingles",
    description:
      "Owens Corning ProEdge hip and ridge shingles — pre-formed flexible caps with a shadow line, color-matched to Duration and Oakridge field shingles. 33 linear ft per bundle (66 pieces).",
    category: "ridge_caps",
    unit: "bundle",
    unit_cents: 7097,
    photo: "oc-proedge.jpg",
  },
  {
    system: "Shingle Roof",
    item: "CertainTeed Shadow Ridge Hip & Ridge Shingles",
    description:
      "CertainTeed Shadow Ridge hip and ridge shingles — caps with a deep shadow line, color-matched to Landmark field shingles. 30 linear ft per bundle (72 pieces).",
    category: "ridge_caps",
    unit: "bundle",
    unit_cents: 8699,
    photo: "certainteed-shadow-ridge.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Self-Adhered Peel & Stick Underlayment (2 Sq)",
    description:
      "Self-adhered peel & stick underlayment, 36-in x 66.7-ft roll: 2 squares gross per roll; about 1.83 squares net after the standard 3-in side lap — order by net. The ice & water shield / secondary water barrier across the deck. HVHZ requirement.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 9500,
    photo: "peel-stick.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Polystick IR-Xe Ice & Water Shield (2 Sq)",
    description:
      "Polystick IR-Xe by Polyglass — self-adhered ice & water protection underlayment made for shingle roofs. Fiberglass-reinforced rubberized asphalt with a granular skid-resistant surface; ASTM D1970 nail sealability, 90-day exposure. The Polystick full-deck secondary water barrier under shingles. Roll 36 in x 65 ft 4 in: 1.95 squares gross per roll; 1.8 squares net installed coverage (Polyglass PDS) — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 8900,
    photo: "polystick-ir-xe.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Synthetic Underlayment — GAF FeltBuster (10 Sq)",
    description:
      "GAF FeltBuster synthetic roofing underlayment — mechanically fastened synthetic upgrade over asphalt felt for shingle decks. Lightweight 48-in x 250-ft roll: 10 squares gross per roll (the GAF figure excludes laps); about 9.38 squares net after the specified 3-in side lap — order by net. Secondary wind-driven rain protection for decks not specified full peel-and-stick.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 10900,
    photo: "synthetic-underlayment.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Synthetic Underlayment — GAF Tiger Paw (10 Sq)",
    description:
      "GAF Tiger Paw — premium synthetic roof deck protection, non-woven polypropylene with a deck-side moisture-absorbing coating. At least 600% greater tear strength than standard #30 felt. ASTM D226 and D4869; ICC-ES ESR-3286; Miami-Dade County Approved. The premium synthetic tier above FeltBuster. 48-in x 250-ft roll: 10 squares gross per roll (the GAF figure excludes laps); about 9.38 squares net after the specified 3-in side lap — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 19500,
    photo: "tiger-paw.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Synthetic Underlayment — GAF Deck-Armor (10 Sq)",
    description:
      "GAF Deck-Armor — premium breathable synthetic roof deck protection; spunbond polypropylene lets trapped roof-system moisture escape (16 perms) instead of condensing in the deck. At least 600% greater tear strength than standard #30 felt; UV-stable up to 180 days. Meets ASTM D8257 and the physical requirements of ASTM D226 Type II. 48-in x 250-ft roll: 10 squares gross per roll (the GAF figure excludes laps); about 9.38 squares net after the specified 3-in side lap — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 34900,
    photo: "deck-armor.jpg",
  },
  {
    system: "Shingle Roof",
    item: "ASTM #15 Felt Underlayment — D226 Type I (4 Sq)",
    description:
      "ASTM D226 Type I #15 asphalt-saturated felt, 36-in x 144-ft roll: 4.32 squares gross per roll; 4 squares net after the standard 2-in laps — order by net. The traditional mechanically fastened felt underlayment under asphalt shingles. Fastened with tin caps and nails.",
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
  {
    system: "Shingle Roof",
    item: "Aluminum Step Flashing 5x7 (100 ct)",
    description:
      "Aluminum step flashing, 5 x 7 in pre-formed pieces, 100 per box. One piece per shingle course where the roof meets a side wall, chimney or dormer cheek.",
    category: "flashing",
    unit: "box",
    unit_cents: 3911,
    photo: "step-flashing.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Counter Flashing 5 in x 10 ft",
    description:
      "Counter flashing, 5 in x 10 ft — 26-gauge galvanized steel counter flashing (Gibraltar CF5G-26 type) with the 1/2 in top leg that tucks into a reglet or saw kerf in masonry. Covers and protects the top edge of step or base flashing at chimneys and walls; the two-piece detail lets the roof flashing move and be serviced without disturbing the counter flashing.",
    category: "flashing",
    unit: "stick",
    unit_cents: 1970,
    photo: "counter-flashing.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Aluminum Roll Flashing Coil 14 in x 50 ft",
    description:
      "Aluminum roll flashing, 14 in x 50 ft (Amerimax 68014) — .0078 in mill-finish aluminum coil stock for field-bent flashings: valleys, chimney saddles, roof-to-wall transitions and custom trim profiles. Cut and brake to the profile the detail needs; aluminum never rusts.",
    category: "flashing",
    unit: "roll",
    unit_cents: 7189,
    photo: "flashing-coil.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Plastic Roof Cement (3 Gal)",
    description:
      "Plastic roof cement — Karnak 19 flashing cement, 3-gallon pail. Trowel-grade asphalt cement for sealing flashing joints, laps, pipe boots and shingle repairs; wet and dry application.",
    category: "accessories",
    unit: "pail",
    unit_cents: 5797,
    photo: "plastic-cement.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Solar Attic Fan 25W (QuietCool AFR SLR-25)",
    description:
      "QuietCool AFR SLR-25 solar attic fan — roof-mount solar attic ventilator with a 25 W panel moving 927 CFM, sized for attics up to about 1,200 sq ft. The included AC/DC inverter switches it to house power after sundown for 24/7 runtime, with an adjustable built-in thermostat. No electrician or wiring run; the AFR line is windstorm certified in Florida and Texas. 15-year warranty.",
    category: "accessories",
    unit: "each",
    unit_cents: 30900,
    photo: "solar-attic-fan.jpg",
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
      "ASTM #30 anchor base sheet, 36-in x 72-ft roll: 2.16 squares gross per roll; 2 squares net after the standard 2-in laps — order by net. Mechanically fastened base ply under tile.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 5500,
    photo: "base-sheet.jpg",
  },
  {
    system: "Tile Roof",
    item: "HVHZ Tile Cap Sheet Underlayment (1 Sq)",
    description:
      "HVHZ tile cap sheet underlayment, 39-3/8-in x 32-ft 10-in roll: about 1.08 squares gross per roll; about 0.98 square net after side and end laps — order by net. The secondary water barrier over the base sheet.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 8500,
    photo: "sbs-cap-sheet.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polystick TU Plus Tile Underlayment (2 Sq)",
    description:
      "Polystick TU PLUS by Polyglass — 80-mil self-adhered tile underlayment with ADESO dual-compound self-adhered technology. Dual reinforced (fiberglass mat plus polyester surface fabric) with SEALLap factory lap treatment; rated to 265°F, up to 360-day exposure. For foam-set and mechanically fastened tile. Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 16500,
    photo: "polystick-tu-plus.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polystick MTS Plus High-Temp Underlayment (2 Sq)",
    description:
      "Polystick MTS PLUS by Polyglass — 60-mil self-adhered high-temperature underlayment with ADESO dual-compound technology over a fiberglass mat. Slip-resistant film surface, rated to 265°F, up to 180-day exposure. Self-adhered secondary water barrier under metal panels and mechanically attached tile. ASTM D1970; Miami-Dade NOA 25-0121.12. Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 15000,
    photo: "polystick-mts-plus.jpg",
  },
  {
    system: "Tile Roof",
    item: "Polystick TU MAX Tile Underlayment (2 Sq)",
    description:
      "Polystick TU MAX by Polyglass — 60-mil self-adhered tile underlayment with ADESO dual-compound technology, built for adhesive foam-set tile. Polyester reinforced surface fabric engineered for strong foam adhesion, with SEALLap factory lap treatment; up to 180-day exposure. ASTM D1970; Miami-Dade NOA 25-0121.12. Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.",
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
    item: "Tile Battens 1x2 x 8 ft (Pressure Treated)",
    description:
      "Tile battens, 1 x 2 x 8 ft — pressure-treated Southern Pine No. 2 batten sticks for mechanically fastened tile: laid over the underlayment at the tile gauge so field tiles hook and fasten to a raised, draining grid. Counter-battens run vertically under them where the assembly calls for drainage.",
    category: "materials",
    unit: "stick",
    unit_cents: 339,
    photo: "tile-battens.jpg",
  },
  {
    system: "Tile Roof",
    item: "Stainless Steel Tile Screws #8 x 2-1/2 in (1,500 ct)",
    description:
      "Simpson Strong-Tie Quik Drive SSWSC212BS — #8 x 2-1/2 in stainless steel collated roof tile screws, 1,500 per box. Type 305 stainless, bugle head, coarse thread, driven with the Quik Drive auto-feed system. ICC-ES ESR-2015P; Miami-Dade County approved. The corrosion-proof fastener for mechanically attached tile in the HVHZ.",
    category: "fasteners",
    unit: "box",
    unit_cents: 39000,
    photo: "tile-screws.jpg",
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
  {
    system: "Tile Roof",
    item: "Off-Ridge Static Roof Vent (Galvanized)",
    description:
      "Galvanized off-ridge static roof vent — Master Flow slant-back louver, 60 sq in net free area, with a built-in flange that flashes under the tile or shingle courses away from the ridge. Attic exhaust ventilation on tile roofs.",
    category: "accessories",
    unit: "each",
    unit_cents: 2571,
    photo: "off-ridge-vent.jpg",
  },
  {
    system: "Tile Roof",
    item: "Solar Attic Fan 25W (QuietCool AFR SLR-25)",
    description:
      "QuietCool AFR SLR-25 solar attic fan — roof-mount solar attic ventilator with a 25 W panel moving 927 CFM, sized for attics up to about 1,200 sq ft. The included AC/DC inverter switches it to house power after sundown for 24/7 runtime, with an adjustable built-in thermostat. No electrician or wiring run; the AFR line is windstorm certified in Florida and Texas. 15-year warranty.",
    category: "accessories",
    unit: "each",
    unit_cents: 30900,
    photo: "solar-attic-fan.jpg",
  },
  // ---- TPO ----
  {
    system: "TPO",
    item: "TPO membrane (10x100 ft roll)",
    description:
      "60-mil TPO single-ply membrane, 10x100 ft roll: 10 squares gross per roll; 9.5 squares net after the standard 6-in seam laps — order by net. Reflective white, heat-welded seams.",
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
    item: "Gypsum Cover Board 1/2 in (4x8 ft)",
    description:
      "Gypsum cover board, 1/2 in, 4x8 ft sheets (Georgia-Pacific DensDeck type) — glass-mat gypsum board over insulation under TPO and low-slope membranes: fire, hail and foot-traffic protection and a clean welding substrate. ASTM C1177; Florida product approved, Miami-Dade approved. Planning price — confirm against the supplier invoice.",
    category: "materials",
    unit: "board",
    unit_cents: 2500,
    photo: "cover-board.jpg",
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
  {
    system: "TPO",
    item: "Aluminum Termination Bar (10 ft)",
    description:
      "Aluminum termination bar with lip, 1 in x 10 ft, pre-punched 6 in on center. Terminates and mechanically secures single-ply membrane at parapets, walls and curbs.",
    category: "flashing",
    unit: "stick",
    unit_cents: 936,
    photo: "termination-bar.jpg",
  },
  {
    system: "TPO",
    item: "PVC Membrane 60-mil (10x100 ft roll)",
    description:
      "GAF EverGuard PVC smooth single-ply membrane, 60 mil, white — a PVC membrane, not TPO: filed on the single-ply tab with PVC named plainly. Meets or exceeds ASTM D4434 Type III. Full roll 10 x 100 ft = 1,000 sq ft gross; GAF does not publish a lap-adjusted installed figure, so calculate laps per project before ordering. Heat-welded seams.",
    category: "materials",
    unit: "roll",
    unit_cents: 72500,
    photo: "gaf-everguard-pvc.jpg",
  },
  {
    system: "TPO",
    item: "EPDM Membrane 60-mil (10x100 ft roll)",
    description:
      "Elevate RubberGard MAX EPDM single-ply membrane, 60 mil, black — an EPDM rubber membrane, not TPO: filed on the single-ply tab with EPDM named plainly. Internally reinforced polyester scrim; meets ASTM D4637 Type II. Sheet 10 x 100 ft = 1,000 sq ft gross; Elevate does not publish a lap-adjusted installed figure, so calculate laps per project before ordering.",
    category: "materials",
    unit: "roll",
    unit_cents: 121500,
    photo: "rubbergard-epdm.jpg",
  },
  {
    system: "TPO",
    item: "EPDM Seam Tape — QuickSeam 3 in x 100 ft",
    description:
      "Elevate QuickSeam Splice Tape, 3 in x 100 ft roll (item W56RAC1603) — cured rubber-polymer seam tape for field splicing RubberGard EPDM panels and flashings. 0.025 in thick, 100% solids; always used over QuickPrime Plus with a QuickScrubber pad. EPDM only — not for TPO or PVC.",
    category: "accessories",
    unit: "roll",
    unit_cents: 14099,
    photo: "quickseam-splice-tape.jpg",
  },
  {
    system: "TPO",
    item: "EPDM Seam Primer — QuickPrime Plus (1 Gal)",
    description:
      "Elevate QuickPrime Plus (item W563587041), 1-gallon pail — cleans and primes RubberGard EPDM before QuickSeam tape and accessories. Elevate coverage: 200-250 sq ft per gallon applied to one side, 100-125 sq ft per gallon applied to both sides. Apply with a QuickScrubber pad and handle. EPDM only — not for TPO or PVC.",
    category: "accessories",
    unit: "pail",
    unit_cents: 11999,
    photo: "quickprime-plus.jpg",
  },
  {
    system: "TPO",
    item: "PVC Conical Pipe Boot (1-6 in)",
    description:
      "GAF EverGuard PVC KEE conical pipe boot — molded PVC boot for PVC single-ply roofs, flashes pipes and vents 1-6 in diameter, nominal 60 mil, stainless clamping rings included. PVC-specific: do not substitute a TPO boot on a PVC roof.",
    category: "flashing",
    unit: "each",
    unit_cents: 4827,
    photo: "pvc-conical-pipe-boot.jpg",
  },
  {
    system: "TPO",
    item: "Tapered Polyiso Panel — X Profile 1/4 in Slope (4x4 ft)",
    description:
      "GAF EnergyGuard Tapered Polyiso panel, X profile: 4 x 4 ft, 1/4 in per foot slope, 1/2 to 1-1/2 in thick. Glass-fiber-reinforced felt facers on a polyiso core, ASTM C1289 Type II Class 1. Sold per panel by profile letter — the price steps up with each thicker profile (Y, Z, ZZ), so a tapered layout is priced from its panel schedule, never as one flat rate.",
    category: "materials",
    unit: "panel",
    unit_cents: 1338,
    photo: "gaf-tapered-polyiso.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard TPO Walkway Roll",
    description:
      "GAF EverGuard TPO Walkway Roll — 125-mil TPO walkway protection for service paths on TPO roofs: 34 in x 50 ft roll with a 30 in raised diamond tread pattern and 2 in smooth edges for heat welding around the perimeter. Made from EverGuard TPO; rolls are spaced at least 6 in apart so the field still drains. Gray (safety yellow also made). Protects the membrane from foot traffic and dropped tools around rooftop equipment.",
    category: "accessories",
    unit: "roll",
    unit_cents: 79897,
    photo: "tpo-walkway-roll.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard TPO Primer (1 Gal)",
    description:
      "GAF EverGuard TPO Primer, 1 gallon — solvent-based primer that prepares EverGuard TPO membrane and metal edges for cover tape, pressure-sensitive accessories and pourable sealer pockets. Coverage about 200-250 sq ft per gallon. VOC 645 g/L (a low-VOC version is made for regulated areas).",
    category: "accessories",
    unit: "can",
    unit_cents: 7151,
    photo: "tpo-primer.jpg",
  },
  {
    system: "TPO",
    item: "TPO Membrane Cleaner (1 Gal)",
    description:
      "Carlisle Weathered Membrane Cleaner, 1 gallon — solvent cleaner for new and in-service Sure-Weld TPO (and EPDM) membrane: loosens and removes dirt and surface contamination before heat welding or priming so seams weld clean. About 400 sq ft per gallon. Not for PVC membrane.",
    category: "accessories",
    unit: "can",
    unit_cents: 7900,
    photo: "tpo-membrane-cleaner.jpg",
  },
  {
    system: "TPO",
    item: "Perlite Cant Strip 1-1/2 x 4 in (120 LF bundle)",
    description:
      "Perlite cant strip, 1-1/2 x 4 in x 48 in — the 45-degree transition at parapet bases and curbs so membrane flashing turns the corner without a sharp 90-degree bend. ASTM C728 perlite board, bundles of 30 pieces (120 linear ft per bundle).",
    category: "accessories",
    unit: "bundle",
    unit_cents: 6500,
    photo: "cant-strip.jpg",
  },
  // ---- Flat Roof ----
  {
    system: "Flat Roof",
    item: "SBS Smooth / Fiberglass Base Sheet (1.5 Sq)",
    description:
      "SBS smooth / fiberglass base sheet, 39-3/8-in x 49-ft roll: about 1.6 squares gross per roll; about 1.48 squares net after side laps — order by net.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 6800,
    photo: "base-sheet.jpg",
  },
  {
    system: "Flat Roof",
    item: "SBS Granulated Torch Cap Sheet (1 Sq)",
    description:
      "SBS granulated torch-applied cap sheet, 39-3/8-in x 33-ft roll: about 1.1 squares gross per roll; about 0.98 square net after side and end laps — order by net.",
    category: "materials",
    unit: "roll",
    unit_cents: 9500,
    photo: "sbs-cap-sheet.jpg",
  },
  {
    system: "Flat Roof",
    item: "SBS Granulated Self-Adhered Cap Sheet (1 Sq)",
    description:
      "SBS granulated self-adhered cap sheet, 39-3/8-in x 33-ft roll: about 1.1 squares gross per roll; about 0.98 square net after side and end laps — order by net. Peel-and-stick jobs.",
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
    item: "Asphalt Primer — ASTM D41 (5 Gal)",
    description:
      "Asphalt primer, ASTM D41 — Karnak 108, 5-gallon pail. Primes concrete, masonry and metal decks so SBS base sheets and flashing cements bond; about 0.5-1 gallon per square coverage.",
    category: "accessories",
    unit: "pail",
    unit_cents: 6337,
    photo: "asphalt-primer.jpg",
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
  {
    system: "Flat Roof",
    item: "Roofing Asphalt Type III (100 lb keg)",
    description:
      "Owens Corning Trumbull roofing asphalt, Type III, 100 lb keg — the hot-mop asphalt for steep built-up and mop-applied modified jobs. ASTM D312: softening point 185-205°F; equiviscous temperature 410°F ±25°F for hand mopping. Melt in the kettle and mop plies and cap sheets at EVT.",
    category: "materials",
    unit: "keg",
    unit_cents: 5500,
    photo: "trumbull-type3.jpg",
  },
  {
    system: "Flat Roof",
    item: "Roofing Asphalt Type IV (100 lb keg)",
    description:
      "Owens Corning Trumbull roofing asphalt, Type IV, 100 lb keg — the harder, higher-softening-point hot-mop asphalt for dead-level and low-slope built-up work. ASTM D312: softening point 210-225°F; equiviscous temperature 440°F ±25°F for hand mopping. Planning price — the one public listing conflicted, confirm against the supplier invoice.",
    category: "materials",
    unit: "keg",
    unit_cents: 8292,
    photo: "trumbull-type4.jpg",
  },
  {
    system: "Flat Roof",
    item: "GAFGLAS FlexPly 6 Glass Ply Sheet",
    description:
      "GAF GAFGLAS FlexPly 6 premium glass ply sheet — the Type VI glass-fiber ply felt for hot-mopped built-up roofs. Meets or exceeds ASTM D2178 Type VI. Roll 39-3/8 in x 161 ft 8 in = 530.4 sq ft gross; GAF does not publish a lap-adjusted installed figure, so calculate laps per project before ordering. Planning price — confirm against the supplier invoice.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 3003,
    photo: "gafglas-flexply-6.jpg",
  },
  {
    system: "Flat Roof",
    item: "DynaGlas FR Mop-Applied Cap Sheet (1 Sq)",
    description:
      "Johns Manville DynaGlas FR — fiberglass-reinforced SBS mineral-surfaced cap sheet made to be installed in Type IV hot asphalt (laps may also be heat-welded). ASTM D6163 Type I Grade G, 157 mil. Roll 39-3/8 in x 32 ft 10 in; JM publishes 95.8 sq ft of installed coverage per roll, a figure that already assumes a 4-in side lap.",
    category: "materials",
    unit: "roll",
    unit_cents: 22000,
    photo: "dynaglas-fr.jpg",
  },
  {
    system: "Flat Roof",
    item: "Tapered Polyiso Panel — X Profile 1/4 in Slope (4x4 ft)",
    description:
      "GAF EnergyGuard Tapered Polyiso panel, X profile: 4 x 4 ft, 1/4 in per foot slope, 1/2 to 1-1/2 in thick. Glass-fiber-reinforced felt facers on a polyiso core, ASTM C1289 Type II Class 1. Sold per panel by profile letter — the price steps up with each thicker profile (Y, Z, ZZ), so a tapered layout is priced from its panel schedule, never as one flat rate.",
    category: "materials",
    unit: "panel",
    unit_cents: 1338,
    photo: "gaf-tapered-polyiso.jpg",
  },
  {
    system: "Flat Roof",
    item: "Karnak 501 Elasto-Brite Acrylic Coating (5 Gal)",
    description:
      "Karnak 501 Elasto-Brite — white elastomeric acrylic roof coating, ASTM D6083 Type I, 63% solids by weight. Karnak rate: 1.5 gallons per 100 sq ft per coat, two coats — 3 gallons per 100 sq ft total for the finished 20-24 dry-mil system. 5-gallon pail. Planning price — confirm against the supplier invoice.",
    category: "materials",
    unit: "pail",
    unit_cents: 9500,
    photo: "karnak-501-elasto-brite.jpg",
  },
  {
    system: "Flat Roof",
    item: "Karnak 670HS Karna-Sil Ultra Silicone Coating (5 Gal)",
    description:
      "Karnak 670HS Karna-Sil Ultra — high-solids silicone roof coating, ASTM D6694, 94% solids by weight, Miami-Dade approved. Karnak rate: one coat at 1.5 gallons per 100 sq ft (24 wet mils); up to 3 gallons per 100 sq ft on approved horizontal substrates. 5-gallon pail.",
    category: "materials",
    unit: "pail",
    unit_cents: 24000,
    photo: "karnak-670hs-karna-sil.jpg",
  },
  {
    system: "Flat Roof",
    item: "Karnak 97 AF Fibered Aluminum Coating (5 Gal)",
    description:
      "Karnak 97 AF — fibered aluminum roof coating, ASTM D2824 Type III, 58% solids by weight. Karnak rate: 1 to 1.5 gallons per 100 sq ft in a single coat — do not thin. Reflective silver finish over asphalt and modified-bitumen roofs. 5-gallon-class pail.",
    category: "materials",
    unit: "pail",
    unit_cents: 11930,
    photo: "karnak-97-af.jpg",
  },
  {
    system: "Flat Roof",
    item: "Sikagard FlexCoat Cementitious Coating (Kit)",
    description:
      "Sika Sikagard FlexCoat — two-component polymer-modified cement-based coating kit (55 lb powder bag + 2.5 gal liquid). Covers about 250 sq ft per coat per kit; two coats build the full 60-mil system. Sika lists decks, balconies and walls as its primary uses and mentions roof use in its applications text — confirm the exact roof assembly with Sika before specifying it as a roof finish.",
    category: "materials",
    unit: "kit",
    unit_cents: 19529,
    photo: "sikagard-flexcoat.jpg",
  },
  {
    system: "Flat Roof",
    item: "Retrofit Roof Drain 3 in",
    description:
      "OMG Hercules RetroDrain (HDAL3A), 3 in — one-piece spun-aluminum retrofit drain for re-roofing: inserts into the existing leader and seals with the U-Flow mechanical seal, so the old drain bowl stays in place. Cast aluminum strainer dome. Also stocked in 4, 5 and 6 in, with TPO/PVC-coated flange variants for single-ply tie-ins.",
    category: "materials",
    unit: "each",
    unit_cents: 33500,
    photo: "retrofit-drain.jpg",
  },
  {
    system: "Flat Roof",
    item: "Aluminum Scupper Drain (3 in)",
    description:
      "Portals Plus Aluminum Scupper Drain, 3 in (model 67311) — epoxy-coated cast aluminum scupper for parapet and side-wall drainage: 6 in tall x 11 in wide sump body, removable bolted flashing clamp ring, no-hub outlet that positions horizontal, vertical or 45 degrees. Also made in 2 in (67301) and 4 in (67321).",
    category: "materials",
    unit: "each",
    unit_cents: 40175,
    photo: "scupper-drain.jpg",
  },
  {
    system: "Flat Roof",
    item: "Perlite Cant Strip 1-1/2 x 4 in (120 LF bundle)",
    description:
      "Perlite cant strip, 1-1/2 x 4 in x 48 in — the 45-degree transition at parapet bases and curbs so membrane flashing turns the corner without a sharp 90-degree bend. ASTM C728 perlite board, bundles of 30 pieces (120 linear ft per bundle).",
    category: "accessories",
    unit: "bundle",
    unit_cents: 6500,
    photo: "cant-strip.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard TPO 80-mil Membrane (10x100 ft roll)",
    description:
      "GAF EverGuard TPO 80-mil reinforced membrane, 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the 6-in seam laps — order by net. The heavy-duty pick for high-traffic decks and long-warranty single-ply systems; ASTM D6878. Also stocked in 12 ft x 100 ft rolls.",
    category: "materials",
    unit: "roll",
    unit_cents: 177499,
    photo: "gaf-everguard-tpo-80.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard TPO Fleece-Back 60-mil Membrane (10x100 ft roll)",
    description:
      "GAF EverGuard TPO 60-mil membrane with a factory-applied polyester fleece backing, 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the seam laps — order by net. The fleece separates the new sheet from a rough or asphalt-stained deck, so this is the standard re-cover membrane, set in fleece-back adhesive or hot asphalt.",
    category: "materials",
    unit: "roll",
    unit_cents: 170397,
    photo: "gaf-everguard-tpo-fleeceback.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard PVC 80-mil Membrane (10x80 ft roll)",
    description:
      "GAF EverGuard PVC 80-mil smooth membrane, 10 ft x 80 ft roll = 8 squares gross, about 7.6 squares net after the seam laps — order by net. ASTM D4434 Type III; the chemical- and grease-resistant single-ply for restaurant and industrial roofs. Price is a planning default (no public list price found) — check it against the supplier invoice.",
    category: "materials",
    unit: "roll",
    unit_cents: 180000,
    photo: "gaf-everguard-pvc.jpg",
  },
  {
    system: "TPO",
    item: "EPDM Membrane 45-mil (10x100 ft roll)",
    description:
      "Elevate RubberGard-class EPDM 45-mil non-reinforced membrane, 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the 3-in seam-tape laps — order by net. ASTM D4637. Seams are taped and glued, never welded; the lightest single-ply sheet at about 0.32 lb per sq ft.",
    category: "materials",
    unit: "roll",
    unit_cents: 120000,
    photo: "elevate-rubbergard-epdm.jpg",
  },
  {
    system: "TPO",
    item: "Elevate RubberGard Platinum EPDM 90-mil (10x100 ft roll)",
    description:
      "Elevate RubberGard Platinum EPDM, 90-mil non-reinforced — the heaviest EPDM sheet made — 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the seam-tape laps — order by net. ASTM D4637, about 0.56 lb per sq ft; specified on 30-year Red Shield Platinum warranty systems. Price is a planning default benchmarked to the top of Elevate's published material band — check it against the supplier invoice.",
    category: "materials",
    unit: "roll",
    unit_cents: 175000,
    photo: "epdm-membrane.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard One-Part Pourable Sealant (Pouch)",
    description:
      "GAF EverGuard one-part pourable sealant, 2-litre stand-up pouch. Moisture-cure, self-levelling and 100% solids so it never shrinks; pours straight into pitch pans and pourable sealer pockets around clustered penetrations where a boot cannot fit. 20-minute skin-over, paintable in 24 hours.",
    category: "accessories",
    unit: "pouch",
    unit_cents: 10122,
    photo: "gaf-pourable-sealant.jpg",
  },
  {
    system: "TPO",
    item: "GAF EverGuard TPO Split Pourable Sealer Pocket",
    description:
      "GAF EverGuard TPO split pourable sealer pocket — the preformed pitch pan for single-ply roofs. Two interlocking TPO halves (7 in x 13 in inside, trimmable, 2-in walls) wrap penetrations that cannot take a boot; fill with one-part pourable sealant.",
    category: "flashing",
    unit: "each",
    unit_cents: 7017,
    photo: "gaf-pourable-pocket.jpg",
  },
  {
    system: "Flat Roof",
    item: "Karnak 502MS Karna-Flex Elastomeric Flashing Sealant (3 Gal)",
    description:
      "Karnak 502MS Karna-Flex rubberised elastomeric sealant, 3-gallon pail. SEBS thermoplastic rubber mastic for seams, fasteners, splits and flashings on metal, EPDM, TPO, PVC, Hypalon and concrete; stays flexible and will not crack or lose adhesion. Three-course it with Resat-Mat fabric at about 20 lineal ft per gallon. Price is benchmarked to a 2024 distributor invoice — check it against the supplier invoice.",
    category: "accessories",
    unit: "pail",
    unit_cents: 18999,
    photo: "karnak-karna-flex.jpg",
  },
  {
    system: "Flat Roof",
    item: "Karnak 5540 Resat-Mat Polyester Reinforcing Fabric (4 in x 300 ft)",
    description:
      "Karnak 5540 Resat-Mat spun-laced polyester reinforcing fabric, 4 in x 300 ft roll. Beds into Karna-Flex and coating base coats over seams, splits, fasteners and irregular surfaces — the fabric half of every three-course repair. Also stocked in 6 in, 12 in and 40 in widths.",
    category: "accessories",
    unit: "roll",
    unit_cents: 5499,
    photo: "karnak-resat-mat.jpg",
  },
  {
    system: "Flat Roof",
    item: "Karnak 405 Bond-N-Shield Bleed-Blocker Base Coat (5 Gal)",
    description:
      "Karnak 405 Bond-N-Shield elastomeric acrylic base coat, 5-gallon pail. Its stain blockers stop asphalt bleed-through from aged BUR and SBS/APP roofs so the finish coat stays white; the required base coat under Karnak 501 Elasto-Brite, 529 Renu-White and 535QS topcoats. Covers about 333 sq ft per pail at 1.5 gal per 100 sq ft.",
    category: "accessories",
    unit: "pail",
    unit_cents: 9999,
    photo: "karnak-bond-n-shield.jpg",
  },
  {
    system: "Flat Roof",
    item: "Henry 208R Rubberized Wet Patch Roof Cement (0.9 Gal)",
    description:
      "Henry 208R Rubberized Wet Patch, 0.90-gallon can. Rubberised asphalt leak cement that bonds 100% to wet surfaces (ASTM D3409) and stops leaks in the rain, even in standing water; ASTM D4586 Type I. Covers about 12 sq ft per can. The emergency-patch can for the truck.",
    category: "accessories",
    unit: "pail",
    unit_cents: 2797,
    photo: "henry-wet-patch.jpg",
  },
  {
    system: "Flat Roof",
    item: "GacoDeck Waterproof Deck Coating Kit (3.5 Gal)",
    description:
      "GacoDeck pedestrian deck waterproofing kit: 3.5 gallons of topcoat plus GacoDeckFill, a 4 in x 120 ft DeckTape roll and GacoGrip texture granules in one pail. Waterproofs plywood, concrete, metal and fibreglass balcony and roof decks with a skid-resistant walking surface; covers up to 100 sq ft per kit. 50-year limited warranty.",
    category: "materials",
    unit: "kit",
    unit_cents: 39999,
    photo: "gacodeck-kit.jpg",
  },
  {
    system: "Flat Roof",
    item: "GCP Bituthene 3000 Waterproofing Membrane (3 ft x 66.7 ft)",
    description:
      "GCP (Grace) Bituthene 3000 self-adhesive waterproofing membrane, 3 ft x 66.7 ft roll = 2 squares gross, about 1.87 squares net after the 2.5-in side laps — order by net. 60-mil rubberised asphalt laminated to a cross-laminated HDPE film; the below-grade, plaza-deck and parapet waterproofing sheet. Needs a Bituthene primer on the substrate (sold separately).",
    category: "materials",
    unit: "roll",
    unit_cents: 16277,
    photo: "bituthene-3000.jpg",
  },
  {
    system: "Flat Roof",
    item: "Gravel Stop Flashing 4 in x 2 in (10 ft)",
    description:
      "Gibraltar gravel stop edge metal, 4-in face x 2-in flange, 10 ft stick, 28-ga bonderised steel. The raised lip holds ballast and aggregate back from the edge of built-up and gravel-surfaced roofs and finishes the perimeter.",
    category: "flashing",
    unit: "stick",
    unit_cents: 1757,
    photo: "gravel-stop.jpg",
  },
  {
    system: "Shingle Roof",
    item: "Henry 208R Rubberized Wet Patch Roof Cement (0.9 Gal)",
    description:
      "Henry 208R Rubberized Wet Patch, 0.90-gallon can. Rubberised asphalt leak cement that bonds 100% to wet surfaces (ASTM D3409) and stops leaks in the rain, even in standing water; ASTM D4586 Type I. Covers about 12 sq ft per can. The emergency-patch can for the truck.",
    category: "accessories",
    unit: "pail",
    unit_cents: 2797,
    photo: "henry-wet-patch.jpg",
  },
  {
    system: "Shingle Roof",
    item: "GAF Cobra RidgeRunner Ridge Vent (20 ft roll)",
    description:
      "GAF Cobra RidgeRunner shingle-over ridge vent, 11.5 in x 20 ft roll. Rolled plastic ridge vent with an integral weather filter, 12.5 sq in of net free vent area per lineal ft, for 2:12 to 20:12 slopes; nail-gun friendly and faster than rigid sections on long ridges. Covers over with ridge cap shingles.",
    category: "accessories",
    unit: "roll",
    unit_cents: 5772,
    photo: "gaf-ridge-runner.jpg",
  },
  {
    system: "Metal Roof",
    item: "Geocel 2300 Tripolymer Sealant (10.3 oz)",
    description:
      "Geocel 2300 Construction tripolymer sealant, 10.3 oz tube. The metal-roof sealant: bonds to Kynar finishes, galvanised and aluminium panels and applies in damp, dirty or oily conditions; the standard tube for standing-seam laps, panel end laps, solar mounts and architectural metal. Also seals shingles and most roofing substrates.",
    category: "accessories",
    unit: "tube",
    unit_cents: 1299,
    photo: "geocel-2300.jpg",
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

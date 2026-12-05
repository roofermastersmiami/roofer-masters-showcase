-- Catalog candidates pass (owner-approved "add all the candidates",
-- 2026-12-04): the held candidate list from the completeness pass —
-- TAMKO Titan XT premium shingles (TAMKO sells no separate Titan XT
-- starter or hip & ridge; the existing TAMKO 10 in. Starter and Heritage
-- Hip & Ridge IR rows are its system components), TPO walkway roll,
-- primer and membrane cleaner, flat-roof retrofit drain and scupper,
-- perlite cant strip (filed under both Flat Roof and TPO, where it is
-- standard at parapet bases), tile battens and stainless tile screws,
-- metal touch-up paint, counter flashing and roll flashing coil (filed
-- under both Metal Roof and Shingle Roof, where roofers look for them),
-- solar attic fans (filed under Metal, Shingle and Tile, the sloped
-- systems they serve), and the rest of the gutter set (micro-mesh
-- guards, coil by the foot, half-round, copper) under Metal Roof with
-- the "Gutter — " prefix. Prices are market-checked Dec 2026 (Home
-- Depot, Builders Warehouse, SuperArbor, Big Rock Supply, Amazon and
-- gutter-supplier listings); the cant strip price rests on a single
-- supplier bundle listing. Every row carries a real product photo in
-- public/materials/. Idempotent per (system, item): re-running, or
-- running against a database where a row already exists, never
-- overwrites or reprices an existing row.

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Counter Flashing 5 in x 10 ft', $$Counter flashing, 5 in x 10 ft — 26-gauge galvanized steel counter flashing (Gibraltar CF5G-26 type) with the 1/2 in top leg that tucks into a reglet or saw kerf in masonry. Covers and protects the top edge of step or base flashing at chimneys and walls; the two-piece detail lets the roof flashing move and be serviced without disturbing the counter flashing.$$, 'flashing', 'stick', 1970, '/materials/counter-flashing.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Counter Flashing 5 in x 10 ft');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Aluminum Roll Flashing Coil 14 in x 50 ft', $$Aluminum roll flashing, 14 in x 50 ft (Amerimax 68014) — .0078 in mill-finish aluminum coil stock for field-bent flashings: valleys, chimney saddles, roof-to-wall transitions and custom trim profiles. Cut and brake to the profile the detail needs; aluminum never rusts.$$, 'flashing', 'roll', 7189, '/materials/flashing-coil.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Aluminum Roll Flashing Coil 14 in x 50 ft');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Metal Roof Touch-Up Paint Aerosol', $$Metal roof touch-up paint, 12 oz aerosol — color-matched touch-up for Kynar 500 / PVDF and SMP panel finishes (Precision Color by Raabe type). Covers scratches, cut edges and fastener heads so field damage never becomes a corrosion start. Color is selected per job to match the panel finish; spot touch-up only, not a panel coating.$$, 'accessories', 'can', 1995, '/materials/touch-up-paint.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Metal Roof Touch-Up Paint Aerosol');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — Stainless Micro-Mesh Gutter Guards (48 ft kit)', $$Raptor Gutter Guard Super, by Gutterglove — stainless steel micro-mesh guards for 6 and 7 in gutters: V-bend trough design in an aluminum frame, 48 ft kit (twelve 4 ft sections) with self-tapping screws included. Screens out leaves, pine needles and shingle grit while passing heavy rain; 30-year warranty.$$, 'accessories', 'kit', 15499, '/materials/gutter-guard.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — Stainless Micro-Mesh Gutter Guards (48 ft kit)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — Aluminum Gutter Coil .027 (per ft)', $$Aluminum gutter coil, .027 in, 15 in wide — the coil stock fed through the seamless gutter machine to form 6 in K-style gutters on site. Priced per linear foot of coil (about 0.48 lb per ft); baked enamel finish, color selected per job.$$, 'materials', 'ft', 299, '/materials/gutter-coil.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — Aluminum Gutter Coil .027 (per ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 6 in. Half-Round Aluminum Gutter (10 ft)', $$6-in half-round aluminum gutter, 10-ft sections (Amerimax L10HG6 type) — single-bead roll-formed half-round profile for traditional and historic-look homes. Hangs on circle brackets or hidden hangers; pairs with round downspouts.$$, 'materials', 'stick', 8898, '/materials/gutter-half-round.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 6 in. Half-Round Aluminum Gutter (10 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 6 in. K-Style Copper Gutter (per ft)', $$6-in K-style copper gutter, 16 oz copper — the premium gutter for high-end and historic work: sold in 10 and 20 ft sections, priced per linear foot. Soldered joints, develops its protective patina over time, and outlasts aluminum several times over. Keep copper isolated from aluminum and steel to prevent galvanic corrosion.$$, 'materials', 'ft', 1379, '/materials/gutter-copper.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 6 in. K-Style Copper Gutter (per ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Solar Attic Fan 25W (QuietCool AFR SLR-25)', $$QuietCool AFR SLR-25 solar attic fan — roof-mount solar attic ventilator with a 25 W panel moving 927 CFM, sized for attics up to about 1,200 sq ft. The included AC/DC inverter switches it to house power after sundown for 24/7 runtime, with an adjustable built-in thermostat. No electrician or wiring run; the AFR line is windstorm certified in Florida and Texas. 15-year warranty.$$, 'accessories', 'each', 30900, '/materials/solar-attic-fan.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Solar Attic Fan 25W (QuietCool AFR SLR-25)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'TAMKO Titan XT Premium Architectural Shingles', $$TAMKO Titan XT premium architectural shingles — the top of the TAMKO Proline: fiberglass-mat laminate, 13-1/4 x 39-3/8 in at 5-5/8 in exposure, about 32.8 sq ft per bundle, 3 bundles per square. Rapid Fire Zone expanded 1-1/2 in nailing area with a 2 in polyester reinforcing strip in the common bond and Advanced Fusion sealants; UL 2218 Class 3 impact resistance. 160 mph WindGUARD wind warranty when installed with TAMKO starter and hip & ridge per the Titan XT High Wind Application Instructions; limited lifetime warranty. Miami-Dade NOA 26-0331.03 (expires Dec 1, 2030). TAMKO sells no separate Titan XT starter or hip & ridge — the TAMKO 10 in. Starter and Heritage Hip & Ridge IR rows are its system components.$$, 'materials', 'bundle', 3997, '/materials/tamko-titan-xt.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'TAMKO Titan XT Premium Architectural Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Counter Flashing 5 in x 10 ft', $$Counter flashing, 5 in x 10 ft — 26-gauge galvanized steel counter flashing (Gibraltar CF5G-26 type) with the 1/2 in top leg that tucks into a reglet or saw kerf in masonry. Covers and protects the top edge of step or base flashing at chimneys and walls; the two-piece detail lets the roof flashing move and be serviced without disturbing the counter flashing.$$, 'flashing', 'stick', 1970, '/materials/counter-flashing.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Counter Flashing 5 in x 10 ft');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Aluminum Roll Flashing Coil 14 in x 50 ft', $$Aluminum roll flashing, 14 in x 50 ft (Amerimax 68014) — .0078 in mill-finish aluminum coil stock for field-bent flashings: valleys, chimney saddles, roof-to-wall transitions and custom trim profiles. Cut and brake to the profile the detail needs; aluminum never rusts.$$, 'flashing', 'roll', 7189, '/materials/flashing-coil.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Aluminum Roll Flashing Coil 14 in x 50 ft');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Solar Attic Fan 25W (QuietCool AFR SLR-25)', $$QuietCool AFR SLR-25 solar attic fan — roof-mount solar attic ventilator with a 25 W panel moving 927 CFM, sized for attics up to about 1,200 sq ft. The included AC/DC inverter switches it to house power after sundown for 24/7 runtime, with an adjustable built-in thermostat. No electrician or wiring run; the AFR line is windstorm certified in Florida and Texas. 15-year warranty.$$, 'accessories', 'each', 30900, '/materials/solar-attic-fan.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Solar Attic Fan 25W (QuietCool AFR SLR-25)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Tile Roof', 'Tile Battens 1x2 x 8 ft (Pressure Treated)', $$Tile battens, 1 x 2 x 8 ft — pressure-treated Southern Pine No. 2 batten sticks for mechanically fastened tile: laid over the underlayment at the tile gauge so field tiles hook and fasten to a raised, draining grid. Counter-battens run vertically under them where the assembly calls for drainage.$$, 'materials', 'stick', 339, '/materials/tile-battens.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Tile Roof' AND item = 'Tile Battens 1x2 x 8 ft (Pressure Treated)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Tile Roof', 'Stainless Steel Tile Screws #8 x 2-1/2 in (1,500 ct)', $$Simpson Strong-Tie Quik Drive SSWSC212BS — #8 x 2-1/2 in stainless steel collated roof tile screws, 1,500 per box. Type 305 stainless, bugle head, coarse thread, driven with the Quik Drive auto-feed system. ICC-ES ESR-2015P; Miami-Dade County approved. The corrosion-proof fastener for mechanically attached tile in the HVHZ.$$, 'fasteners', 'box', 39000, '/materials/tile-screws.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Tile Roof' AND item = 'Stainless Steel Tile Screws #8 x 2-1/2 in (1,500 ct)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Tile Roof', 'Solar Attic Fan 25W (QuietCool AFR SLR-25)', $$QuietCool AFR SLR-25 solar attic fan — roof-mount solar attic ventilator with a 25 W panel moving 927 CFM, sized for attics up to about 1,200 sq ft. The included AC/DC inverter switches it to house power after sundown for 24/7 runtime, with an adjustable built-in thermostat. No electrician or wiring run; the AFR line is windstorm certified in Florida and Texas. 15-year warranty.$$, 'accessories', 'each', 30900, '/materials/solar-attic-fan.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Tile Roof' AND item = 'Solar Attic Fan 25W (QuietCool AFR SLR-25)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard TPO Walkway Roll', $$GAF EverGuard TPO Walkway Roll — 125-mil TPO walkway protection for service paths on TPO roofs: 34 in x 50 ft roll with a 30 in raised diamond tread pattern and 2 in smooth edges for heat welding around the perimeter. Made from EverGuard TPO; rolls are spaced at least 6 in apart so the field still drains. Gray (safety yellow also made). Protects the membrane from foot traffic and dropped tools around rooftop equipment.$$, 'accessories', 'roll', 79897, '/materials/tpo-walkway-roll.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard TPO Walkway Roll');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard TPO Primer (1 Gal)', $$GAF EverGuard TPO Primer, 1 gallon — solvent-based primer that prepares EverGuard TPO membrane and metal edges for cover tape, pressure-sensitive accessories and pourable sealer pockets. Coverage about 200-250 sq ft per gallon. VOC 645 g/L (a low-VOC version is made for regulated areas).$$, 'accessories', 'can', 7151, '/materials/tpo-primer.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard TPO Primer (1 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'TPO Membrane Cleaner (1 Gal)', $$Carlisle Weathered Membrane Cleaner, 1 gallon — solvent cleaner for new and in-service Sure-Weld TPO (and EPDM) membrane: loosens and removes dirt and surface contamination before heat welding or priming so seams weld clean. About 400 sq ft per gallon. Not for PVC membrane.$$, 'accessories', 'can', 7900, '/materials/tpo-membrane-cleaner.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'TPO Membrane Cleaner (1 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'Perlite Cant Strip 1-1/2 x 4 in (120 LF bundle)', $$Perlite cant strip, 1-1/2 x 4 in x 48 in — the 45-degree transition at parapet bases and curbs so membrane flashing turns the corner without a sharp 90-degree bend. ASTM C728 perlite board, bundles of 30 pieces (120 linear ft per bundle).$$, 'accessories', 'bundle', 6500, '/materials/cant-strip.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'Perlite Cant Strip 1-1/2 x 4 in (120 LF bundle)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Retrofit Roof Drain 3 in', $$OMG Hercules RetroDrain (HDAL3A), 3 in — one-piece spun-aluminum retrofit drain for re-roofing: inserts into the existing leader and seals with the U-Flow mechanical seal, so the old drain bowl stays in place. Cast aluminum strainer dome. Also stocked in 4, 5 and 6 in, with TPO/PVC-coated flange variants for single-ply tie-ins.$$, 'materials', 'each', 33500, '/materials/retrofit-drain.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Retrofit Roof Drain 3 in');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Aluminum Scupper Drain (3 in)', $$Portals Plus Aluminum Scupper Drain, 3 in (model 67311) — epoxy-coated cast aluminum scupper for parapet and side-wall drainage: 6 in tall x 11 in wide sump body, removable bolted flashing clamp ring, no-hub outlet that positions horizontal, vertical or 45 degrees. Also made in 2 in (67301) and 4 in (67321).$$, 'materials', 'each', 40175, '/materials/scupper-drain.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Aluminum Scupper Drain (3 in)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Perlite Cant Strip 1-1/2 x 4 in (120 LF bundle)', $$Perlite cant strip, 1-1/2 x 4 in x 48 in — the 45-degree transition at parapet bases and curbs so membrane flashing turns the corner without a sharp 90-degree bend. ASTM C728 perlite board, bundles of 30 pieces (120 linear ft per bundle).$$, 'accessories', 'bundle', 6500, '/materials/cant-strip.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Perlite Cant Strip 1-1/2 x 4 in (120 LF bundle)');

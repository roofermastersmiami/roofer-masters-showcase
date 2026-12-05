-- Catalog round 4 (owner-directed, 2026-12-04): membrane types and sizes
-- (TPO 80-mil, TPO fleece-back, PVC 80-mil, EPDM 45-mil and 90-mil
-- Platinum), a waterproofing sweep (pourable sealant + split sealer
-- pockets, Karnak Karna-Flex liquid flashing, Resat-Mat reinforcing
-- fabric, Karnak 405 bleed-blocker base coat, Henry 208R rubberised wet
-- patch, GacoDeck pedestrian deck kit, GCP Bituthene 3000 sheet
-- waterproofing, gravel stop) and a gap hunt (GAF Cobra RidgeRunner
-- rolled ridge vent, Geocel 2300 tripolymer sealant). Roll sizes and
-- net coverage after laps are stated in every membrane description —
-- order by net. Prices are market-checked (retailer/dealer listings,
-- Dec 2026); three prices are planning defaults flagged in their
-- descriptions (GAF EverGuard PVC 80-mil, Elevate RubberGard Platinum
-- EPDM 90-mil, Karnak Karna-Flex 3 gal) to confirm against the supplier
-- invoice. Every row carries a real product photo in public/materials/.
-- "Elastomeric 95" was researched and NOT added: no product is sold
-- under that exact name in South Florida supply channels (closest
-- matches: PPC Silikon RC-95 and Polyglass PolyBrite 95, both silicone
-- coatings) — no row was invented for it. Idempotent per (system,
-- item): re-running, or running against a database where a row already
-- exists, never overwrites or reprices an existing row.

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard TPO 80-mil Membrane (10x100 ft roll)', $$GAF EverGuard TPO 80-mil reinforced membrane, 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the 6-in seam laps — order by net. The heavy-duty pick for high-traffic decks and long-warranty single-ply systems; ASTM D6878. Also stocked in 12 ft x 100 ft rolls.$$, 'materials', 'roll', 177499, '/materials/gaf-everguard-tpo-80.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard TPO 80-mil Membrane (10x100 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard TPO Fleece-Back 60-mil Membrane (10x100 ft roll)', $$GAF EverGuard TPO 60-mil membrane with a factory-applied polyester fleece backing, 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the seam laps — order by net. The fleece separates the new sheet from a rough or asphalt-stained deck, so this is the standard re-cover membrane, set in fleece-back adhesive or hot asphalt.$$, 'materials', 'roll', 170397, '/materials/gaf-everguard-tpo-fleeceback.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard TPO Fleece-Back 60-mil Membrane (10x100 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard PVC 80-mil Membrane (10x80 ft roll)', $$GAF EverGuard PVC 80-mil smooth membrane, 10 ft x 80 ft roll = 8 squares gross, about 7.6 squares net after the seam laps — order by net. ASTM D4434 Type III; the chemical- and grease-resistant single-ply for restaurant and industrial roofs. Price is a planning default (no public list price found) — check it against the supplier invoice.$$, 'materials', 'roll', 180000, '/materials/gaf-everguard-pvc.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard PVC 80-mil Membrane (10x80 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'EPDM Membrane 45-mil (10x100 ft roll)', $$Elevate RubberGard-class EPDM 45-mil non-reinforced membrane, 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the 3-in seam-tape laps — order by net. ASTM D4637. Seams are taped and glued, never welded; the lightest single-ply sheet at about 0.32 lb per sq ft.$$, 'materials', 'roll', 120000, '/materials/elevate-rubbergard-epdm.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'EPDM Membrane 45-mil (10x100 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'Elevate RubberGard Platinum EPDM 90-mil (10x100 ft roll)', $$Elevate RubberGard Platinum EPDM, 90-mil non-reinforced — the heaviest EPDM sheet made — 10 ft x 100 ft roll = 10 squares gross, about 9.5 squares net after the seam-tape laps — order by net. ASTM D4637, about 0.56 lb per sq ft; specified on 30-year Red Shield Platinum warranty systems. Price is a planning default benchmarked to the top of Elevate's published material band — check it against the supplier invoice.$$, 'materials', 'roll', 175000, '/materials/epdm-membrane.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'Elevate RubberGard Platinum EPDM 90-mil (10x100 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard One-Part Pourable Sealant (Pouch)', $$GAF EverGuard one-part pourable sealant, 2-litre stand-up pouch. Moisture-cure, self-levelling and 100% solids so it never shrinks; pours straight into pitch pans and pourable sealer pockets around clustered penetrations where a boot cannot fit. 20-minute skin-over, paintable in 24 hours.$$, 'accessories', 'pouch', 10122, '/materials/gaf-pourable-sealant.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard One-Part Pourable Sealant (Pouch)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'GAF EverGuard TPO Split Pourable Sealer Pocket', $$GAF EverGuard TPO split pourable sealer pocket — the preformed pitch pan for single-ply roofs. Two interlocking TPO halves (7 in x 13 in inside, trimmable, 2-in walls) wrap penetrations that cannot take a boot; fill with one-part pourable sealant.$$, 'flashing', 'each', 7017, '/materials/gaf-pourable-pocket.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'GAF EverGuard TPO Split Pourable Sealer Pocket');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Karnak 502MS Karna-Flex Elastomeric Flashing Sealant (3 Gal)', $$Karnak 502MS Karna-Flex rubberised elastomeric sealant, 3-gallon pail. SEBS thermoplastic rubber mastic for seams, fasteners, splits and flashings on metal, EPDM, TPO, PVC, Hypalon and concrete; stays flexible and will not crack or lose adhesion. Three-course it with Resat-Mat fabric at about 20 lineal ft per gallon. Price is benchmarked to a 2024 distributor invoice — check it against the supplier invoice.$$, 'accessories', 'pail', 18999, '/materials/karnak-karna-flex.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Karnak 502MS Karna-Flex Elastomeric Flashing Sealant (3 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Karnak 5540 Resat-Mat Polyester Reinforcing Fabric (4 in x 300 ft)', $$Karnak 5540 Resat-Mat spun-laced polyester reinforcing fabric, 4 in x 300 ft roll. Beds into Karna-Flex and coating base coats over seams, splits, fasteners and irregular surfaces — the fabric half of every three-course repair. Also stocked in 6 in, 12 in and 40 in widths.$$, 'accessories', 'roll', 5499, '/materials/karnak-resat-mat.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Karnak 5540 Resat-Mat Polyester Reinforcing Fabric (4 in x 300 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Karnak 405 Bond-N-Shield Bleed-Blocker Base Coat (5 Gal)', $$Karnak 405 Bond-N-Shield elastomeric acrylic base coat, 5-gallon pail. Its stain blockers stop asphalt bleed-through from aged BUR and SBS/APP roofs so the finish coat stays white; the required base coat under Karnak 501 Elasto-Brite, 529 Renu-White and 535QS topcoats. Covers about 333 sq ft per pail at 1.5 gal per 100 sq ft.$$, 'accessories', 'pail', 9999, '/materials/karnak-bond-n-shield.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Karnak 405 Bond-N-Shield Bleed-Blocker Base Coat (5 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Henry 208R Rubberized Wet Patch Roof Cement (0.9 Gal)', $$Henry 208R Rubberized Wet Patch, 0.90-gallon can. Rubberised asphalt leak cement that bonds 100% to wet surfaces (ASTM D3409) and stops leaks in the rain, even in standing water; ASTM D4586 Type I. Covers about 12 sq ft per can. The emergency-patch can for the truck.$$, 'accessories', 'pail', 2797, '/materials/henry-wet-patch.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Henry 208R Rubberized Wet Patch Roof Cement (0.9 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'GacoDeck Waterproof Deck Coating Kit (3.5 Gal)', $$GacoDeck pedestrian deck waterproofing kit: 3.5 gallons of topcoat plus GacoDeckFill, a 4 in x 120 ft DeckTape roll and GacoGrip texture granules in one pail. Waterproofs plywood, concrete, metal and fibreglass balcony and roof decks with a skid-resistant walking surface; covers up to 100 sq ft per kit. 50-year limited warranty.$$, 'materials', 'kit', 39999, '/materials/gacodeck-kit.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'GacoDeck Waterproof Deck Coating Kit (3.5 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'GCP Bituthene 3000 Waterproofing Membrane (3 ft x 66.7 ft)', $$GCP (Grace) Bituthene 3000 self-adhesive waterproofing membrane, 3 ft x 66.7 ft roll = 2 squares gross, about 1.87 squares net after the 2.5-in side laps — order by net. 60-mil rubberised asphalt laminated to a cross-laminated HDPE film; the below-grade, plaza-deck and parapet waterproofing sheet. Needs a Bituthene primer on the substrate (sold separately).$$, 'materials', 'roll', 16277, '/materials/bituthene-3000.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'GCP Bituthene 3000 Waterproofing Membrane (3 ft x 66.7 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Gravel Stop Flashing 4 in x 2 in (10 ft)', $$Gibraltar gravel stop edge metal, 4-in face x 2-in flange, 10 ft stick, 28-ga bonderised steel. The raised lip holds ballast and aggregate back from the edge of built-up and gravel-surfaced roofs and finishes the perimeter.$$, 'flashing', 'stick', 1757, '/materials/gravel-stop.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Gravel Stop Flashing 4 in x 2 in (10 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Henry 208R Rubberized Wet Patch Roof Cement (0.9 Gal)', $$Henry 208R Rubberized Wet Patch, 0.90-gallon can. Rubberised asphalt leak cement that bonds 100% to wet surfaces (ASTM D3409) and stops leaks in the rain, even in standing water; ASTM D4586 Type I. Covers about 12 sq ft per can. The emergency-patch can for the truck.$$, 'accessories', 'pail', 2797, '/materials/henry-wet-patch.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Henry 208R Rubberized Wet Patch Roof Cement (0.9 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'GAF Cobra RidgeRunner Ridge Vent (20 ft roll)', $$GAF Cobra RidgeRunner shingle-over ridge vent, 11.5 in x 20 ft roll. Rolled plastic ridge vent with an integral weather filter, 12.5 sq in of net free vent area per lineal ft, for 2:12 to 20:12 slopes; nail-gun friendly and faster than rigid sections on long ridges. Covers over with ridge cap shingles.$$, 'accessories', 'roll', 5772, '/materials/gaf-ridge-runner.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'GAF Cobra RidgeRunner Ridge Vent (20 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Geocel 2300 Tripolymer Sealant (10.3 oz)', $$Geocel 2300 Construction tripolymer sealant, 10.3 oz tube. The metal-roof sealant: bonds to Kynar finishes, galvanised and aluminium panels and applies in damp, dirty or oily conditions; the standard tube for standing-seam laps, panel end laps, solar mounts and architectural metal. Also seals shingles and most roofing substrates.$$, 'accessories', 'tube', 1299, '/materials/geocel-2300.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Geocel 2300 Tripolymer Sealant (10.3 oz)');

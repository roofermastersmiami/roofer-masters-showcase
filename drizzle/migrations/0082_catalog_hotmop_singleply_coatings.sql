-- Catalog round (owner-directed, 2026-12-04): hot-mop materials, tapered
-- insulation, single-ply membranes and roof coatings. Hot mop (Flat Roof):
-- Owens Corning Trumbull Type III and Type IV roofing asphalt in 100 lb
-- kegs (ASTM D312 specs and EVTs from Owens Corning data sheets), GAF
-- GAFGLAS FlexPly 6 glass ply sheet (ASTM D2178 Type VI) and Johns Manville
-- DynaGlas FR, the SBS cap sheet JM rates for Type IV hot asphalt.
-- Tapered insulation: GAF EnergyGuard Tapered Polyiso X-profile panels,
-- sold per 4x4 panel by profile letter, filed under both Flat Roof and the
-- single-ply tab. Single ply (filed under the TPO tab, with PVC and EPDM
-- named plainly in the item names): GAF EverGuard PVC 60-mil membrane
-- (ASTM D4434 Type III), Elevate RubberGard MAX EPDM 60-mil membrane
-- (ASTM D4637 Type II) with its QuickSeam splice tape and QuickPrime Plus
-- primer, and the PVC-specific GAF conical pipe boot. Roof coatings (Flat
-- Roof): Karnak 501 Elasto-Brite acrylic, Karnak 670HS Karna-Sil Ultra
-- silicone and Karnak 97 AF fibered aluminum, each with the manufacturer's
-- published coverage rate in the description, plus Sika Sikagard FlexCoat
-- as the cementitious entry (its description states Sika's own use limits
-- honestly). Prices are market-checked public listings (Dec 2026);
-- planning defaults are flagged in the row descriptions where no firm
-- public list price exists (Type IV asphalt, FlexPly 6, Karnak 501).
-- Where a manufacturer publishes no lap-adjusted coverage figure, the
-- description says so instead of inventing one. Every row carries a real
-- product photo in public/materials/. Idempotent per (system, item):
-- re-running, or running against a database where a row already exists,
-- never overwrites or reprices an existing row.

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'PVC Membrane 60-mil (10x100 ft roll)', $$GAF EverGuard PVC smooth single-ply membrane, 60 mil, white — a PVC membrane, not TPO: filed on the single-ply tab with PVC named plainly. Meets or exceeds ASTM D4434 Type III. Full roll 10 x 100 ft = 1,000 sq ft gross; GAF does not publish a lap-adjusted installed figure, so calculate laps per project before ordering. Heat-welded seams.$$, 'materials', 'roll', 72500, '/materials/gaf-everguard-pvc.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'PVC Membrane 60-mil (10x100 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'EPDM Membrane 60-mil (10x100 ft roll)', $$Elevate RubberGard MAX EPDM single-ply membrane, 60 mil, black — an EPDM rubber membrane, not TPO: filed on the single-ply tab with EPDM named plainly. Internally reinforced polyester scrim; meets ASTM D4637 Type II. Sheet 10 x 100 ft = 1,000 sq ft gross; Elevate does not publish a lap-adjusted installed figure, so calculate laps per project before ordering.$$, 'materials', 'roll', 121500, '/materials/rubbergard-epdm.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'EPDM Membrane 60-mil (10x100 ft roll)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'EPDM Seam Tape — QuickSeam 3 in x 100 ft', $$Elevate QuickSeam Splice Tape, 3 in x 100 ft roll (item W56RAC1603) — cured rubber-polymer seam tape for field splicing RubberGard EPDM panels and flashings. 0.025 in thick, 100% solids; always used over QuickPrime Plus with a QuickScrubber pad. EPDM only — not for TPO or PVC.$$, 'accessories', 'roll', 14099, '/materials/quickseam-splice-tape.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'EPDM Seam Tape — QuickSeam 3 in x 100 ft');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'EPDM Seam Primer — QuickPrime Plus (1 Gal)', $$Elevate QuickPrime Plus (item W563587041), 1-gallon pail — cleans and primes RubberGard EPDM before QuickSeam tape and accessories. Elevate coverage: 200-250 sq ft per gallon applied to one side, 100-125 sq ft per gallon applied to both sides. Apply with a QuickScrubber pad and handle. EPDM only — not for TPO or PVC.$$, 'accessories', 'pail', 11999, '/materials/quickprime-plus.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'EPDM Seam Primer — QuickPrime Plus (1 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'PVC Conical Pipe Boot (1-6 in)', $$GAF EverGuard PVC KEE conical pipe boot — molded PVC boot for PVC single-ply roofs, flashes pipes and vents 1-6 in diameter, nominal 60 mil, stainless clamping rings included. PVC-specific: do not substitute a TPO boot on a PVC roof.$$, 'flashing', 'each', 4827, '/materials/pvc-conical-pipe-boot.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'PVC Conical Pipe Boot (1-6 in)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'Tapered Polyiso Panel — X Profile 1/4 in Slope (4x4 ft)', $$GAF EnergyGuard Tapered Polyiso panel, X profile: 4 x 4 ft, 1/4 in per foot slope, 1/2 to 1-1/2 in thick. Glass-fiber-reinforced felt facers on a polyiso core, ASTM C1289 Type II Class 1. Sold per panel by profile letter — the price steps up with each thicker profile (Y, Z, ZZ), so a tapered layout is priced from its panel schedule, never as one flat rate.$$, 'materials', 'panel', 1338, '/materials/gaf-tapered-polyiso.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'Tapered Polyiso Panel — X Profile 1/4 in Slope (4x4 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Roofing Asphalt Type III (100 lb keg)', $$Owens Corning Trumbull roofing asphalt, Type III, 100 lb keg — the hot-mop asphalt for steep built-up and mop-applied modified jobs. ASTM D312: softening point 185-205°F; equiviscous temperature 410°F ±25°F for hand mopping. Melt in the kettle and mop plies and cap sheets at EVT.$$, 'materials', 'keg', 5500, '/materials/trumbull-type3.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Roofing Asphalt Type III (100 lb keg)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Roofing Asphalt Type IV (100 lb keg)', $$Owens Corning Trumbull roofing asphalt, Type IV, 100 lb keg — the harder, higher-softening-point hot-mop asphalt for dead-level and low-slope built-up work. ASTM D312: softening point 210-225°F; equiviscous temperature 440°F ±25°F for hand mopping. Planning price — the one public listing conflicted, confirm against the supplier invoice.$$, 'materials', 'keg', 8292, '/materials/trumbull-type4.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Roofing Asphalt Type IV (100 lb keg)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'GAFGLAS FlexPly 6 Glass Ply Sheet', $$GAF GAFGLAS FlexPly 6 premium glass ply sheet — the Type VI glass-fiber ply felt for hot-mopped built-up roofs. Meets or exceeds ASTM D2178 Type VI. Roll 39-3/8 in x 161 ft 8 in = 530.4 sq ft gross; GAF does not publish a lap-adjusted installed figure, so calculate laps per project before ordering. Planning price — confirm against the supplier invoice.$$, 'underlayment', 'roll', 3003, '/materials/gafglas-flexply-6.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'GAFGLAS FlexPly 6 Glass Ply Sheet');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'DynaGlas FR Mop-Applied Cap Sheet (1 Sq)', $$Johns Manville DynaGlas FR — fiberglass-reinforced SBS mineral-surfaced cap sheet made to be installed in Type IV hot asphalt (laps may also be heat-welded). ASTM D6163 Type I Grade G, 157 mil. Roll 39-3/8 in x 32 ft 10 in; JM publishes 95.8 sq ft of installed coverage per roll, a figure that already assumes a 4-in side lap.$$, 'materials', 'roll', 22000, '/materials/dynaglas-fr.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'DynaGlas FR Mop-Applied Cap Sheet (1 Sq)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Tapered Polyiso Panel — X Profile 1/4 in Slope (4x4 ft)', $$GAF EnergyGuard Tapered Polyiso panel, X profile: 4 x 4 ft, 1/4 in per foot slope, 1/2 to 1-1/2 in thick. Glass-fiber-reinforced felt facers on a polyiso core, ASTM C1289 Type II Class 1. Sold per panel by profile letter — the price steps up with each thicker profile (Y, Z, ZZ), so a tapered layout is priced from its panel schedule, never as one flat rate.$$, 'materials', 'panel', 1338, '/materials/gaf-tapered-polyiso.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Tapered Polyiso Panel — X Profile 1/4 in Slope (4x4 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Karnak 501 Elasto-Brite Acrylic Coating (5 Gal)', $$Karnak 501 Elasto-Brite — white elastomeric acrylic roof coating, ASTM D6083 Type I, 63% solids by weight. Karnak rate: 1.5 gallons per 100 sq ft per coat, two coats — 3 gallons per 100 sq ft total for the finished 20-24 dry-mil system. 5-gallon pail. Planning price — confirm against the supplier invoice.$$, 'materials', 'pail', 9500, '/materials/karnak-501-elasto-brite.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Karnak 501 Elasto-Brite Acrylic Coating (5 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Karnak 670HS Karna-Sil Ultra Silicone Coating (5 Gal)', $$Karnak 670HS Karna-Sil Ultra — high-solids silicone roof coating, ASTM D6694, 94% solids by weight, Miami-Dade approved. Karnak rate: one coat at 1.5 gallons per 100 sq ft (24 wet mils); up to 3 gallons per 100 sq ft on approved horizontal substrates. 5-gallon pail.$$, 'materials', 'pail', 24000, '/materials/karnak-670hs-karna-sil.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Karnak 670HS Karna-Sil Ultra Silicone Coating (5 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Karnak 97 AF Fibered Aluminum Coating (5 Gal)', $$Karnak 97 AF — fibered aluminum roof coating, ASTM D2824 Type III, 58% solids by weight. Karnak rate: 1 to 1.5 gallons per 100 sq ft in a single coat — do not thin. Reflective silver finish over asphalt and modified-bitumen roofs. 5-gallon-class pail.$$, 'materials', 'pail', 11930, '/materials/karnak-97-af.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Karnak 97 AF Fibered Aluminum Coating (5 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Sikagard FlexCoat Cementitious Coating (Kit)', $$Sika Sikagard FlexCoat — two-component polymer-modified cement-based coating kit (55 lb powder bag + 2.5 gal liquid). Covers about 250 sq ft per coat per kit; two coats build the full 60-mil system. Sika lists decks, balconies and walls as its primary uses and mentions roof use in its applications text — confirm the exact roof assembly with Sika before specifying it as a roof finish.$$, 'materials', 'kit', 19529, '/materials/sikagard-flexcoat.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Sikagard FlexCoat Cementitious Coating (Kit)');

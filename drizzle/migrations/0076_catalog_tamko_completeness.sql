-- Catalog completeness pass (owner-directed, 2026-12-04): TAMKO shingles,
-- the mainstream branded shingle lines (GAF Timberline HDZ, Owens Corning
-- Duration, CertainTeed Landmark, IKO Cambridge/Dynasty, Atlas Pinnacle
-- Pristine) with their matching starter and hip & ridge products, plus the
-- standard materials a Miami-Dade install consumes that had no catalog row:
-- step flashing, plastic roof cement, metal foam closures and butyl tape,
-- an off-ridge vent for tile, TPO cover board and termination bar, ASTM D41
-- asphalt primer for flat roofs, and a 6-in K-style gutter starter set
-- (filed under Metal Roof, the sheet-metal system, prefixed "Gutter — ").
-- Prices are market-checked (Home Depot / dealer listings, Dec 2026); the
-- gypsum cover board price is a planning default to confirm against the
-- supplier invoice. Every row carries a real product photo in
-- public/materials/. Idempotent per (system, item): re-running, or running
-- against a database where a row already exists, never overwrites or
-- reprices an existing row.

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'TAMKO Heritage Architectural Shingles', $$TAMKO Heritage architectural (laminated) asphalt shingles, 13-1/4 x 39-3/8 in at 5-5/8 in exposure; 3 bundles (64 shingles) per sales square. ASTM D3462; ASTM D3161 Class F / D7158 Class H wind; UL 790 Class A; UL 2218 Class 3 impact. 110 mph standard wind warranty, 130 mph with the TAMKO High Wind Application. Miami-Dade NOA 26-0331.03.$$, 'materials', 'bundle', 3797, '/materials/tamko-heritage.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'TAMKO Heritage Architectural Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'GAF Timberline HDZ Architectural Shingles', $$GAF Timberline HDZ architectural shingles with LayerLock technology and the StrikeZone nailing area; 13-1/4 x 39-3/8 in at 5-5/8 in exposure, 3 bundles per square. StainGuard Plus 25-year algae protection, UL 2218 Class 3 impact, ASTM D3161 Class F / D7158 Class H wind; WindProven unlimited wind warranty with GAF accessories. Miami-Dade NOA 22-1221.04.$$, 'materials', 'bundle', 4497, '/materials/gaf-timberline-hdz.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'GAF Timberline HDZ Architectural Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Owens Corning TruDefinition Duration Shingles', $$Owens Corning TruDefinition Duration architectural shingles with SureNail Technology fabric nailing strip; 13-1/4 x 39-3/8 in at 5-5/8 in exposure, 3 bundles per square. 130 mph wind warranty (up to 160 mph with Owens Corning system components), UL 2218 Class 3 impact, StreakGuard algae resistance.$$, 'materials', 'bundle', 4297, '/materials/oc-duration.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Owens Corning TruDefinition Duration Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'CertainTeed Landmark Architectural Shingles', $$CertainTeed Landmark architectural shingles with the NailTrak wide nailing area; 13-1/4 x 38-3/4 in at 5-5/8 in exposure, 3 bundles per square. StreakFighter algae resistance, UL 2218 Class 3 impact, 110 mph wind warranty (160 mph with CertainTeed starter and hip & ridge). Miami-Dade NOA 26-0706.02.$$, 'materials', 'bundle', 4031, '/materials/certainteed-landmark.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'CertainTeed Landmark Architectural Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'IKO Cambridge Architectural Shingles', $$IKO Cambridge architectural shingles in the oversized Advantage format, 40-7/8 x 13-3/4 in at 5-7/8 in exposure — 3 bundles make a true 100 sq ft square. FastLock sealant, Class 3 impact resistance, 110 mph wind warranty (130 mph high-wind application). Miami-Dade product approval.$$, 'materials', 'bundle', 5600, '/materials/iko-cambridge.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'IKO Cambridge Architectural Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'IKO Dynasty Performance Shingles', $$IKO Dynasty performance architectural shingles — ArmourZone reinforced nailing area with a tear-resistant reinforcing band, oversized 40-7/8 x 13-3/4 in format at 5-7/8 in exposure, 3 bundles per true square. Class 3 impact resistance; 130 mph wind warranty with high-wind application.$$, 'materials', 'bundle', 6164, '/materials/iko-dynasty.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'IKO Dynasty Performance Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Atlas Pinnacle Pristine Shingles (Scotchgard)', $$Atlas Pinnacle Pristine architectural shingles in the wide HP42 format, 42 x 14 in at 6 in exposure, 3 bundles per square. 3M Scotchgard protector with a lifetime algae warranty, 130 mph wind warranty, Class 3 impact resistance. Florida product approved, Miami-Dade approved.$$, 'materials', 'bundle', 3400, '/materials/atlas-pinnacle.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Atlas Pinnacle Pristine Shingles (Scotchgard)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'TAMKO 10 in. Starter Strip Shingles', $$TAMKO 10 in. Starter — self-sealing fiberglass asphalt starter course shingles, 10 x 40 in, about 100 linear ft per bundle (30 pieces). Eaves and rakes; a required component of TAMKO high-wind warranty applications.$$, 'materials', 'bundle', 5999, '/materials/tamko-starter.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'TAMKO 10 in. Starter Strip Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'GAF Pro-Start Starter Strip Shingles', $$GAF Pro-Start starter strip shingles — pre-cut, self-sealing starter course with a factory-applied adhesive strip for eaves and rakes. About 120 linear ft per bundle.$$, 'materials', 'bundle', 5497, '/materials/gaf-pro-start.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'GAF Pro-Start Starter Strip Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Owens Corning Starter Strip PLUS Shingles', $$Owens Corning Starter Strip PLUS — continuous-adhesive starter shingles for eaves and rakes; each piece cuts to three lengths to cut waste. About 105 linear ft per bundle.$$, 'materials', 'bundle', 5747, '/materials/oc-starter-plus.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Owens Corning Starter Strip PLUS Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'CertainTeed SwiftStart Starter Shingles', $$CertainTeed SwiftStart starter shingles — metric starter course that splits into two strips for eaves and rakes, sized to pair with Landmark shingles. 116 linear ft per bundle.$$, 'materials', 'bundle', 6435, '/materials/certainteed-swiftstart.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'CertainTeed SwiftStart Starter Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'TAMKO Heritage Hip & Ridge IR Shingles', $$TAMKO Heritage Hip and Ridge IR — 12-1/4 x 12 in impact-resistant cap shingles, UL 2218 Class 4, about 33.3 linear ft per bundle. Color-matched cap for Heritage field shingles; UL 790 Class A fire and ASTM D3161 Class F wind ratings.$$, 'ridge_caps', 'bundle', 7297, '/materials/tamko-hip-ridge.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'TAMKO Heritage Hip & Ridge IR Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'GAF TimberTex Hip & Ridge Cap Shingles', $$GAF TimberTex premium hip and ridge cap shingles — extra-large, double-layer caps for a deep dimensional ridge look, color-matched to Timberline field shingles. 20 linear ft per bundle (30 pieces).$$, 'ridge_caps', 'bundle', 6415, '/materials/gaf-timbertex.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'GAF TimberTex Hip & Ridge Cap Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Owens Corning ProEdge Hip & Ridge Shingles', $$Owens Corning ProEdge hip and ridge shingles — pre-formed flexible caps with a shadow line, color-matched to Duration and Oakridge field shingles. 33 linear ft per bundle (66 pieces).$$, 'ridge_caps', 'bundle', 7097, '/materials/oc-proedge.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Owens Corning ProEdge Hip & Ridge Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'CertainTeed Shadow Ridge Hip & Ridge Shingles', $$CertainTeed Shadow Ridge hip and ridge shingles — caps with a deep shadow line, color-matched to Landmark field shingles. 30 linear ft per bundle (72 pieces).$$, 'ridge_caps', 'bundle', 8699, '/materials/certainteed-shadow-ridge.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'CertainTeed Shadow Ridge Hip & Ridge Shingles');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Aluminum Step Flashing 5x7 (100 ct)', $$Aluminum step flashing, 5 x 7 in pre-formed pieces, 100 per box. One piece per shingle course where the roof meets a side wall, chimney or dormer cheek.$$, 'flashing', 'box', 3911, '/materials/step-flashing.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Aluminum Step Flashing 5x7 (100 ct)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Shingle Roof', 'Plastic Roof Cement (3 Gal)', $$Plastic roof cement — Karnak 19 flashing cement, 3-gallon pail. Trowel-grade asphalt cement for sealing flashing joints, laps, pipe boots and shingle repairs; wet and dry application.$$, 'accessories', 'pail', 5797, '/materials/plastic-cement.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Shingle Roof' AND item = 'Plastic Roof Cement (3 Gal)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Foam Closure Strips (3 ft)', $$Foam closure strips, 3-ft profiled polyethylene foam for corrugated and ribbed metal panels. Seals the panel profile at eaves, ridges and transitions against wind-driven rain, insects and embers. Standing-seam roofs use metal Z closures instead.$$, 'accessories', 'piece', 220, '/materials/foam-closures.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Foam Closure Strips (3 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Butyl Tape Sealant (3/8 in x 45 ft)', $$Butyl tape sealant, 3/32 x 3/8 in, 45-ft rolls. The standard sealant under panel side laps, closures, trim and fastener penetrations on metal roofs.$$, 'accessories', 'roll', 749, '/materials/butyl-tape.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Butyl Tape Sealant (3/8 in x 45 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 6 in. K-Style Aluminum Gutter (10 ft)', $$6-in K-style aluminum gutter, 10-ft sections (Amerimax type). The standard residential gutter, paired with 3x4 downspouts in Miami-Dade.$$, 'materials', 'stick', 2398, '/materials/gutter-6in.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 6 in. K-Style Aluminum Gutter (10 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 3x4 Aluminum Downspout (10 ft)', $$3 x 4 in rectangular aluminum downspout, 10-ft sections. The standard downspout size for 6-in K-style gutter.$$, 'materials', 'stick', 2299, '/materials/downspout-3x4.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 3x4 Aluminum Downspout (10 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 3x4 Downspout Elbows (A/B)', $$3 x 4 in aluminum downspout elbows, A (front) and B (side) styles. Two per downspout at the gutter outlet plus one at the base.$$, 'accessories', 'each', 698, '/materials/gutter-elbow.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 3x4 Downspout Elbows (A/B)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 6 in. Hidden Hangers with Screw', $$6-in aluminum hidden gutter hangers with a pre-inserted screw. Space no more than 24-36 in apart along the gutter run.$$, 'fasteners', 'each', 418, '/materials/gutter-hanger.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 6 in. Hidden Hangers with Screw');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 6 in. End Caps', $$6-in K-style aluminum gutter end caps, left and right. Seal the ends of each gutter run.$$, 'accessories', 'each', 298, '/materials/gutter-end-cap.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 6 in. End Caps');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Metal Roof', 'Gutter — 6 in. End with 3x4 Drop Outlet', $$6-in K-style aluminum gutter end with a built-in 3x4 drop outlet — ends a run and drops straight into the downspout.$$, 'accessories', 'each', 1398, '/materials/gutter-outlet.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Metal Roof' AND item = 'Gutter — 6 in. End with 3x4 Drop Outlet');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Tile Roof', 'Off-Ridge Static Roof Vent (Galvanized)', $$Galvanized off-ridge static roof vent — Master Flow slant-back louver, 60 sq in net free area, with a built-in flange that flashes under the tile or shingle courses away from the ridge. Attic exhaust ventilation on tile roofs.$$, 'accessories', 'each', 2571, '/materials/off-ridge-vent.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Tile Roof' AND item = 'Off-Ridge Static Roof Vent (Galvanized)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'Gypsum Cover Board 1/2 in (4x8 ft)', $$Gypsum cover board, 1/2 in, 4x8 ft sheets (Georgia-Pacific DensDeck type) — glass-mat gypsum board over insulation under TPO and low-slope membranes: fire, hail and foot-traffic protection and a clean welding substrate. ASTM C1177; Florida product approved, Miami-Dade approved. Planning price — confirm against the supplier invoice.$$, 'materials', 'board', 2500, '/materials/cover-board.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'Gypsum Cover Board 1/2 in (4x8 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'TPO', 'Aluminum Termination Bar (10 ft)', $$Aluminum termination bar with lip, 1 in x 10 ft, pre-punched 6 in on center. Terminates and mechanically secures single-ply membrane at parapets, walls and curbs.$$, 'flashing', 'stick', 936, '/materials/termination-bar.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'TPO' AND item = 'Aluminum Termination Bar (10 ft)');

INSERT INTO public.roof_cost_catalog (system, item, description, category, unit, unit_cents, photo_url)
SELECT 'Flat Roof', 'Asphalt Primer — ASTM D41 (5 Gal)', $$Asphalt primer, ASTM D41 — Karnak 108, 5-gallon pail. Primes concrete, masonry and metal decks so SBS base sheets and flashing cements bond; about 0.5-1 gallon per square coverage.$$, 'accessories', 'pail', 6337, '/materials/asphalt-primer.jpg'
WHERE NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE system = 'Flat Roof' AND item = 'Asphalt Primer — ASTM D41 (5 Gal)');

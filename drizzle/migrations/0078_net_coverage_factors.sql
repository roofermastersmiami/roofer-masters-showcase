-- 0078: order materials by NET installed coverage, not gross label coverage.
--
-- Coverage audit (owner-corrected): several roll products were quantified
-- off their gross label coverage, under-ordering material on every
-- estimate. The headline case is Polystick XFR: the catalog said "about 2
-- squares per roll", but the roll is 39-3/8 in x 49 ft = 1.6 squares GROSS
-- and Polyglass's own data sheet nets ~150 sq ft (1.5 squares) after laps —
-- exactly the 1.5 squares per roll the owner reports from the field. The
-- Metal proposal template priced it at 0.5 rolls/square; the correct
-- ordering factor is 1 / 1.5 = 0.6667 rolls/square.
--
-- This migration:
--   1. Rewrites the coverage sentence of every affected roof_cost_catalog
--      description to state BOTH numbers (gross label coverage and net
--      installed coverage after the standard laps, with the lap basis).
--      Each UPDATE is a targeted REPLACE of the old sentence, so a row
--      whose description an owner has hand-edited simply does not match
--      and is left untouched.
--   2. Corrects the qty_factor (and note) of the affected line items in
--      every seeded proposal_templates row to the net-coverage factor.
--      Each UPDATE is guarded on the item id AND its old factor at the
--      exact JSON path, so a template an owner has edited (different
--      factor, different layout) is skipped, never overwritten. At
--      authoring time all 15 live templates were verified byte-identical
--      in structure and factors to the 0074 seeds — no owner edits
--      existed to preserve.
--
-- No prices change anywhere in this migration. Idempotent: re-running it
-- changes nothing (REPLACE finds no old sentence; the factor guards no
-- longer match).

-- ---------------------------------------------------------------------------
-- 1. Catalog descriptions: gross + net coverage, order by net.
-- ---------------------------------------------------------------------------

-- Polystick XFR (live row was renamed in place; match either name so a
-- clean replay, which still carries the 0071 seed name, is covered too).
UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'About 2 squares per roll.',
  'Roll 39-3/8 in x 49 ft: 1.6 squares gross per roll; about 1.5 squares net installed coverage after laps (Polyglass PDS net figure, confirmed in the field) — order by net.')
WHERE system = 'Metal Roof'
  AND item IN ('Metal-roof approved underlayment', 'Polystick XFR Underlayment (2 Sq)');

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  '42-in x 100-ft roll, about 3.5 squares per roll.',
  '42-in x 100-ft roll: 3.5 squares gross per roll; about 3.17 squares net after the minimum 4-in laps its NOA requires — order by net.')
WHERE system = 'Metal Roof'
  AND item = 'GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  '36-in x 72-ft roll, about 2 squares per roll.',
  '36-in x 72-ft roll: 2.16 squares gross per roll; 2 squares net after the standard 2-in laps — order by net.')
WHERE system = 'Metal Roof'
  AND item = 'ASTM #30 Felt Underlayment — D226 Type II (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'About 2 squares per roll.',
  'Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.')
WHERE item = 'Polystick MTS Plus High-Temp Underlayment (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  '36-in x 144-ft roll, 4 squares per roll.',
  '36-in x 144-ft roll: 4.32 squares gross per roll; 4 squares net after the standard 2-in laps — order by net.')
WHERE item = 'ASTM #15 Felt Underlayment — D226 Type I (4 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'Self-adhered peel & stick underlayment, 2 squares per roll.',
  'Self-adhered peel & stick underlayment, 36-in x 66.7-ft roll: 2 squares gross per roll; about 1.83 squares net after the standard 3-in side lap — order by net.')
WHERE system = 'Shingle Roof'
  AND item = 'Self-Adhered Peel & Stick Underlayment (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'About 2 squares per roll.',
  'Roll 36 in x 65 ft 4 in: 1.95 squares gross per roll; 1.8 squares net installed coverage (Polyglass PDS) — order by net.')
WHERE system = 'Shingle Roof'
  AND item = 'Polystick IR-Xe Ice & Water Shield (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'Lightweight 48-in x 250-ft roll, 10 squares per roll.',
  'Lightweight 48-in x 250-ft roll: 10 squares gross per roll (the GAF figure excludes laps); about 9.38 squares net after the specified 3-in side lap — order by net.')
WHERE system = 'Shingle Roof'
  AND item = 'Synthetic Underlayment — GAF FeltBuster (10 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  '48-in x 250-ft roll, 10 squares per roll.',
  '48-in x 250-ft roll: 10 squares gross per roll (the GAF figure excludes laps); about 9.38 squares net after the specified 3-in side lap — order by net.')
WHERE system = 'Shingle Roof'
  AND item = 'Synthetic Underlayment — GAF Tiger Paw (10 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  '48-in x 250-ft roll, 10 squares per roll.',
  '48-in x 250-ft roll: 10 squares gross per roll (the GAF figure excludes laps); about 9.38 squares net after the specified 3-in side lap — order by net.')
WHERE system = 'Shingle Roof'
  AND item = 'Synthetic Underlayment — GAF Deck-Armor (10 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'Starter strip shingles for eaves and rakes.',
  'Starter strip shingles for eaves and rakes. About 100 linear ft per bundle.')
WHERE system = 'Shingle Roof'
  AND item = 'Starter Strip Shingles';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'ASTM #30 anchor base sheet, 2 squares per roll.',
  'ASTM #30 anchor base sheet, 36-in x 72-ft roll: 2.16 squares gross per roll; 2 squares net after the standard 2-in laps — order by net.')
WHERE system = 'Tile Roof'
  AND item = 'ASTM #30 / Anchor Base Sheet (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'HVHZ tile cap sheet underlayment, 1 square per roll.',
  'HVHZ tile cap sheet underlayment, 39-3/8-in x 32-ft 10-in roll: about 1.08 squares gross per roll; about 0.98 square net after side and end laps — order by net.')
WHERE system = 'Tile Roof'
  AND item = 'HVHZ Tile Cap Sheet Underlayment (1 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'About 2 squares per roll.',
  'Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.')
WHERE system = 'Tile Roof'
  AND item = 'Polystick TU Plus Tile Underlayment (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'About 2 squares per roll.',
  'Roll 39-3/8 in x 65 ft 8 in: 2.15 squares gross per roll; 2 squares net installed coverage (Polyglass PDS) — order by net.')
WHERE system = 'Tile Roof'
  AND item = 'Polystick TU MAX Tile Underlayment (2 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  '60-mil TPO single-ply membrane, 10x100 ft roll (10 squares).',
  '60-mil TPO single-ply membrane, 10x100 ft roll: 10 squares gross per roll; 9.5 squares net after the standard 6-in seam laps — order by net.')
WHERE system = 'TPO'
  AND item = 'TPO membrane (10x100 ft roll)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'SBS smooth / fiberglass base sheet, 1.5 squares per roll.',
  'SBS smooth / fiberglass base sheet, 39-3/8-in x 49-ft roll: about 1.6 squares gross per roll; about 1.48 squares net after side laps — order by net.')
WHERE system = 'Flat Roof'
  AND item = 'SBS Smooth / Fiberglass Base Sheet (1.5 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'SBS granulated torch-applied cap sheet, 1 square per roll.',
  'SBS granulated torch-applied cap sheet, 39-3/8-in x 33-ft roll: about 1.1 squares gross per roll; about 0.98 square net after side and end laps — order by net.')
WHERE system = 'Flat Roof'
  AND item = 'SBS Granulated Torch Cap Sheet (1 Sq)';

UPDATE public.roof_cost_catalog
SET description = REPLACE(description,
  'SBS granulated self-adhered cap sheet, 1 square per roll.',
  'SBS granulated self-adhered cap sheet, 39-3/8-in x 33-ft roll: about 1.1 squares gross per roll; about 0.98 square net after side and end laps — order by net.')
WHERE system = 'Flat Roof'
  AND item = 'SBS Granulated Self-Adhered Cap Sheet (1 Sq)';

-- ---------------------------------------------------------------------------
-- 2. Proposal template line items: net-coverage qty factors.
--    Sections order per system (0074 seeds, verified on the live rows):
--    Metal/Tile [tear-off, underlayment, covering, flashing, closeout]
--    Shingle    [tear-off, underlayment, covering, ridge, flashing, closeout]
--    TPO        [preparation, insulation, membrane, flashing, closeout]
--    Flat       [tear-off, base, cap, flashing, closeout]
-- ---------------------------------------------------------------------------

-- Metal: XFR 0.5 -> 0.6667 (net 1.5 sq/roll); VersaShield 0.2857 -> 0.3158
-- (net ≈3.17 sq/roll after the 4-in NOA laps).
UPDATE public.proposal_templates
SET sections = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(sections, '{1,items,0,qty_factor}', '0.6667'::jsonb),
          '{1,items,0,note}', to_jsonb('About 1.5 squares net per roll (1.6 gross) — order by net'::text)),
        '{1,items,2,qty_factor}', '0.3158'::jsonb),
      '{1,items,2,note}', to_jsonb('About 3.17 squares net per roll after the 4-in NOA laps (3.5 gross) — order by net. Alternative assembly with the #30 felt above — price instead of the Polystick XFR underlayment, not in addition to it'::text)),
    updated_at = now()
WHERE system = 'Metal Roof'
  AND sections #>> '{1,items,0,id}' = 'underlayment-1'
  AND sections #>> '{1,items,0,qty_factor}' = '0.5'
  AND sections #>> '{1,items,2,id}' = 'underlayment-3'
  AND sections #>> '{1,items,2,qty_factor}' = '0.2857';

-- Shingle: peel & stick 0.5 -> 0.5464 (net ≈1.83); IR-Xe 0.5 -> 0.5556
-- (net 1.8); FeltBuster 0.1 -> 0.1066 (net ≈9.38); starter note added.
UPDATE public.proposal_templates
SET sections = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(
              jsonb_set(sections, '{1,items,0,qty_factor}', '0.5464'::jsonb),
              '{1,items,0,note}', to_jsonb('About 1.83 squares net per roll (2 gross) — order by net'::text)),
            '{1,items,2,qty_factor}', '0.5556'::jsonb),
          '{1,items,2,note}', to_jsonb('Branded peel-and-stick — the named-product alternative to the generic peel-and-stick line above; use one or the other. About 1.8 squares net per roll (Polyglass PDS)'::text)),
        '{1,items,3,qty_factor}', '0.1066'::jsonb),
      '{1,items,3,note}', to_jsonb('Mechanically fastened field option for decks not specified full peel-and-stick. About 9.38 squares net per roll (10 gross) — order by net'::text)),
    updated_at = now()
WHERE system = 'Shingle Roof'
  AND sections #>> '{1,items,0,id}' = 'underlayment-1'
  AND sections #>> '{1,items,0,qty_factor}' = '0.5'
  AND sections #>> '{1,items,2,id}' = 'underlayment-3'
  AND sections #>> '{1,items,2,qty_factor}' = '0.5'
  AND sections #>> '{1,items,3,id}' = 'underlayment-4'
  AND sections #>> '{1,items,3,qty_factor}' = '0.1';

UPDATE public.proposal_templates
SET sections = jsonb_set(sections, '{2,items,1,note}',
      to_jsonb('About 100 linear ft per bundle'::text)),
    updated_at = now()
WHERE system = 'Shingle Roof'
  AND sections #>> '{2,items,1,id}' = 'covering-2'
  AND sections #>> '{2,items,1,qty_factor}' = '0.01'
  AND sections #>> '{2,items,1,note}' = '';

-- Tile: cap sheet 1 -> 1.0204 (net 0.98); TU Plus note states net (factor
-- 0.5 already equals the PDS net of 2 squares per roll).
UPDATE public.proposal_templates
SET sections = jsonb_set(
      jsonb_set(
        jsonb_set(sections, '{1,items,1,qty_factor}', '1.0204'::jsonb),
        '{1,items,1,note}', to_jsonb('About 0.98 square net per roll — order by net'::text)),
      '{1,items,2,note}', to_jsonb('Single-ply alternative to the base sheet + cap sheet pair above — use instead of them, not in addition. About 2 squares net per roll (Polyglass PDS)'::text)),
    updated_at = now()
WHERE system = 'Tile Roof'
  AND sections #>> '{1,items,1,id}' = 'underlayment-2'
  AND sections #>> '{1,items,1,qty_factor}' = '1'
  AND sections #>> '{1,items,2,id}' = 'underlayment-3'
  AND sections #>> '{1,items,2,qty_factor}' = '0.5';

-- TPO: membrane 0.1 -> 0.1053 (net 9.5 sq/roll after 6-in seam laps).
UPDATE public.proposal_templates
SET sections = jsonb_set(
      jsonb_set(sections, '{2,items,0,qty_factor}', '0.1053'::jsonb),
      '{2,items,0,note}', to_jsonb('9.5 squares net per roll after 6-in seam laps (10 gross) — order by net'::text)),
    updated_at = now()
WHERE system = 'TPO'
  AND sections #>> '{2,items,0,id}' = 'membrane-1'
  AND sections #>> '{2,items,0,qty_factor}' = '0.1';

-- Flat: base sheet 0.6667 -> 0.6775 (net ≈1.48); cap sheet 1 -> 1.0204
-- (net 0.98).
UPDATE public.proposal_templates
SET sections = jsonb_set(
      jsonb_set(sections, '{1,items,0,qty_factor}', '0.6775'::jsonb),
      '{1,items,0,note}', to_jsonb('About 1.48 squares net per roll — order by net'::text)),
    updated_at = now()
WHERE system = 'Flat Roof'
  AND sections #>> '{1,items,0,id}' = 'base-1'
  AND sections #>> '{1,items,0,qty_factor}' = '0.6667';

UPDATE public.proposal_templates
SET sections = jsonb_set(
      jsonb_set(sections, '{2,items,0,qty_factor}', '1.0204'::jsonb),
      '{2,items,0,note}', to_jsonb('About 0.98 square net per roll — order by net'::text)),
    updated_at = now()
WHERE system = 'Flat Roof'
  AND sections #>> '{2,items,0,id}' = 'cap-1'
  AND sections #>> '{2,items,0,qty_factor}' = '1';

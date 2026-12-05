-- Roof assemblies (Fredy, 2026-12-04).
-- An assembly is a named, complete material stack for one roof system —
-- "Metal — Polyglass XFR" versus "Metal — VersaShield + 30 lb felt" are
-- two different assemblies. When a permit is filed it states what will be
-- installed; the assembly is that statement, structured. The permit
-- application references the assembly (assembly_id below), and the
-- assembly's bill of materials — line items that REFERENCE
-- roof_cost_catalog materials by id with a quantity rule — is what the
-- permit packet prints, what a proposal is built from, and what gets
-- ordered, so the three can never diverge.
--
-- The item shape and quantity vocabulary are exactly the ones
-- proposal-templates (0074) established — {id, catalog_id, qty_kind:
-- per_square | per_lf | per_facet | per_pipe | fixed, qty_factor, edge,
-- waste, note} — so proposal templates can take an assembly's resolved
-- items as their line-item source and the takeoff engine can price the
-- same items. The code mirror lives in src/lib/roof-assemblies.ts
-- (ASSEMBLY_SEEDS + resolveAssemblySeed).
--
-- The seed below resolves catalog ids by (system, item) against the live
-- catalog (the 0071 seeds plus the underlayment expansion), for every
-- company that exists when this migration is applied. Companies created
-- later get the same starters from the code seeds through the
-- Assemblies settings UI. ON CONFLICT (company_id, name) DO NOTHING: an
-- owner-edited assembly is never overwritten by re-running this
-- migration. A seed item whose catalog row is missing is dropped by the
-- JOIN rather than blocking the assembly.
--
-- roof_permit_applications.assembly_id is a single-column FK with
-- ON DELETE SET NULL (a composite FK cannot SET NULL against the NOT
-- NULL company_id); same-company integrity is enforced in
-- permitting.functions.ts, which validates any supplied assembly_id
-- belongs to the membership-derived company on create and update.
--
-- tenant-audit: reviewed — rows are company-owned; RLS restricts every
-- operation to company owners/admins via is_crm_company_admin, the same
-- boundary as crm_notifications (0068) and proposal_templates (0074).
-- No catalog rows are inserted or repriced by this migration.

CREATE TABLE IF NOT EXISTS public.roof_assemblies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  system text NOT NULL
    CHECK (system IN ('Metal Roof', 'Tile Roof', 'Shingle Roof', 'TPO', 'Flat Roof')),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roof_assemblies_company_name_unique UNIQUE (company_id, name),
  CONSTRAINT roof_assemblies_id_company_unique UNIQUE (id, company_id)
);

CREATE INDEX IF NOT EXISTS roof_assemblies_company_idx ON public.roof_assemblies(company_id);

ALTER TABLE public.roof_assemblies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roof_assemblies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.roof_assemblies FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.roof_assemblies TO authenticated;
GRANT ALL ON public.roof_assemblies TO service_role;

DROP POLICY IF EXISTS "Company admins read roof assemblies" ON public.roof_assemblies;
CREATE POLICY "Company admins read roof assemblies"
  ON public.roof_assemblies FOR SELECT TO authenticated
  USING (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins create roof assemblies" ON public.roof_assemblies;
CREATE POLICY "Company admins create roof assemblies"
  ON public.roof_assemblies FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins update roof assemblies" ON public.roof_assemblies;
CREATE POLICY "Company admins update roof assemblies"
  ON public.roof_assemblies FOR UPDATE TO authenticated
  USING (public.is_crm_company_admin(company_id))
  WITH CHECK (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins delete roof assemblies" ON public.roof_assemblies;
CREATE POLICY "Company admins delete roof assemblies"
  ON public.roof_assemblies FOR DELETE TO authenticated
  USING (public.is_crm_company_admin(company_id));

DROP TRIGGER IF EXISTS roof_assemblies_updated_at ON public.roof_assemblies;
CREATE TRIGGER roof_assemblies_updated_at BEFORE UPDATE ON public.roof_assemblies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.roof_assemblies IS
  'Per-company named roof assemblies: a complete material stack per roof system (underlayment assembly + covering + accessories) whose line items reference roof_cost_catalog materials by id with quantity rules. Permit applications reference an assembly; the permit packet, proposals and material orders derive from the same stack. Edited in the pricing & materials settings.';

ALTER TABLE public.roof_permit_applications
  ADD COLUMN IF NOT EXISTS assembly_id uuid REFERENCES public.roof_assemblies(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS roof_permit_applications_assembly_idx
  ON public.roof_permit_applications(assembly_id);

-- ---------------------------------------------------------------------------
-- Seed: Metal — Polyglass XFR
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'Polystick XFR Underlayment (1.5 Sq)', 'per_square', 0.6667, NULL, true, 'About 1.5 squares net per roll — order by net; approval in the material description'),
  (2, 'Standing seam metal panels', 'per_square', 1, NULL, true, ''),
  (3, 'Metal roof perimeter and transition trim', 'per_lf', 0.1, 'perimeter', false, '10-ft sticks'),
  (4, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'eave', false, ''),
  (5, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  (6, 'Manufacturer-approved panel fasteners', 'per_square', 0.05, NULL, false, 'Clips and screws, about 1 box per 20 squares'),
  (7, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (8, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  -- The XFR row was renamed in place twice ('Metal-roof approved
  -- underlayment' -> 'Polystick XFR Underlayment (2 Sq)' -> '(1.5 Sq)',
  -- same row and id throughout), so the underlayment line resolves by
  -- the family-name prefix or the original name — exactly one row can
  -- match, because the renames keep a single row.
  JOIN public.roof_cost_catalog c ON c.system = 'Metal Roof'
    AND (c.item = i.item_name
      OR (i.item_pos = 1
        AND (c.item LIKE 'Polystick XFR Underlayment%'
          OR c.item = 'Metal-roof approved underlayment')))
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Metal — Polyglass XFR', 'Metal Roof',
'Standing-seam metal over a full deck of Polystick XFR self-adhered underlayment — the fire-rated, high-temperature assembly. This is the assembly named on the permit when XFR is the underlayment being installed.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Metal — VersaShield + 30 lb felt
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'ASTM #30 Felt Underlayment — D226 Type II (2 Sq)', 'per_square', 0.5, NULL, true, 'Mechanically fastened base underlayment — about 2 squares per roll'),
  (2, 'GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)', 'per_square', 0.3158, NULL, true, 'About 3.17 squares net per roll after the 4-in NOA laps (3.5 gross) — order by net'),
  (3, 'Standing seam metal panels', 'per_square', 1, NULL, true, ''),
  (4, 'Metal roof perimeter and transition trim', 'per_lf', 0.1, 'perimeter', false, '10-ft sticks'),
  (5, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'eave', false, ''),
  (6, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  (7, 'Manufacturer-approved panel fasteners', 'per_square', 0.05, NULL, false, 'Clips and screws, about 1 box per 20 squares'),
  (8, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (9, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Metal Roof' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Metal — VersaShield + 30 lb felt', 'Metal Roof',
'Standing-seam metal over ASTM #30 felt with a GAF VersaShield fire-resistant underlayment layer — the assembly named on the permit when the felt + VersaShield stack is installed instead of XFR.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Tile — Polystick
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'Polystick TU Plus Tile Underlayment (2 Sq)', 'per_square', 0.5, NULL, true, 'About 2 squares per roll'),
  (2, 'Concrete Roof Field Tiles', 'per_square', 92, NULL, true, 'About 92 pieces per square'),
  (3, 'Barrel / Rake Ridge Tiles', 'per_lf', 1, 'ridge_hip', true, 'About 1 piece per linear ft'),
  (4, 'Bird stop / eave closure (10 ft)', 'per_lf', 0.1, 'eave', false, ''),
  (5, '26ga Galvalume Tile Drip Edge (10ft)', 'per_lf', 0.1, 'eave', false, ''),
  (6, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  (7, '2-Component Polyurethane Tile Adhesive Kit', 'per_square', 0.2857, NULL, false, 'About 1 kit per 3.5 squares'),
  (8, 'Color-Matched Roof Tile Mortar (50lb)', 'per_lf', 0.2, 'ridge_hip', false, ''),
  (9, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (10, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Tile Roof' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Tile — Polystick', 'Tile Roof',
'Concrete tile over a single full-deck layer of Polystick TU Plus self-adhered tile underlayment.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Tile — Base sheet + cap sheet
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'ASTM #30 / Anchor Base Sheet (2 Sq)', 'per_square', 0.5, NULL, true, ''),
  (2, 'HVHZ Tile Cap Sheet Underlayment (1 Sq)', 'per_square', 1.0204, NULL, true, 'About 0.98 square net per roll — order by net'),
  (3, 'Concrete Roof Field Tiles', 'per_square', 92, NULL, true, 'About 92 pieces per square'),
  (4, 'Barrel / Rake Ridge Tiles', 'per_lf', 1, 'ridge_hip', true, 'About 1 piece per linear ft'),
  (5, 'Bird stop / eave closure (10 ft)', 'per_lf', 0.1, 'eave', false, ''),
  (6, '26ga Galvalume Tile Drip Edge (10ft)', 'per_lf', 0.1, 'eave', false, ''),
  (7, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  (8, '2-Component Polyurethane Tile Adhesive Kit', 'per_square', 0.2857, NULL, false, 'About 1 kit per 3.5 squares'),
  (9, 'Color-Matched Roof Tile Mortar (50lb)', 'per_lf', 0.2, 'ridge_hip', false, ''),
  (10, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (11, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Tile Roof' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Tile — Base sheet + cap sheet', 'Tile Roof',
'Concrete tile over a mechanically fastened ASTM #30 anchor base sheet with an HVHZ cap sheet — the two-ply tile underlayment assembly.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Shingle — Peel-and-stick (Polystick)
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'Polystick IR-Xe Ice & Water Shield (2 Sq)', 'per_square', 0.5556, NULL, true, 'Full-deck secondary water barrier — about 1.8 squares net per roll, order by net'),
  (2, 'Architectural Shingles (HVHZ Rated)', 'per_square', 3, NULL, true, '3 bundles per square'),
  (3, 'Starter Strip Shingles', 'per_lf', 0.05, 'perimeter', false, ''),
  (4, 'Hip & Ridge Cap Shingles', 'per_lf', 0.033, 'ridge_hip', false, 'About 33 linear ft per bundle'),
  (5, 'Ridge vent (4 ft)', 'per_lf', 0.25, 'ridge', false, '4-ft sections'),
  (6, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'eave', false, ''),
  (7, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  (8, '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)', 'per_square', 0.14, NULL, false, ''),
  (9, '1-5/8" Tin Caps + Ring Shank Nails', 'per_square', 0.1, NULL, false, ''),
  (10, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (11, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Shingle Roof' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Shingle — Peel-and-stick (Polystick)', 'Shingle Roof',
'Architectural shingles over a full deck of Polystick IR-Xe self-adhered ice & water shield.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Shingle — Synthetic
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'Polystick IR-Xe Ice & Water Shield (2 Sq)', 'per_square', 0.139, NULL, false, 'Eaves and valleys only — about a quarter of the deck on a typical roof, at the net rate; adjust to the job'),
  (2, 'Synthetic Underlayment — GAF FeltBuster (10 Sq)', 'per_square', 0.1066, NULL, true, 'Mechanically fastened field underlayment — about 9.38 squares net per roll (10 gross), order by net'),
  (3, '1-5/8" Tin Caps + Ring Shank Nails', 'per_square', 0.1, NULL, false, ''),
  (4, 'Architectural Shingles (HVHZ Rated)', 'per_square', 3, NULL, true, '3 bundles per square'),
  (5, 'Starter Strip Shingles', 'per_lf', 0.05, 'perimeter', false, ''),
  (6, 'Hip & Ridge Cap Shingles', 'per_lf', 0.033, 'ridge_hip', false, 'About 33 linear ft per bundle'),
  (7, 'Ridge vent (4 ft)', 'per_lf', 0.25, 'ridge', false, '4-ft sections'),
  (8, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'eave', false, ''),
  (9, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  (10, '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)', 'per_square', 0.14, NULL, false, ''),
  (11, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (12, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Shingle Roof' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Shingle — Synthetic', 'Shingle Roof',
'Architectural shingles over a mechanically fastened GAF FeltBuster synthetic field, with Polystick peel-and-stick at the eaves and valleys where the water protection matters most.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: TPO — Mechanically attached
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'Insulation board (4x8 ft)', 'per_square', 3.125, NULL, true, '1 board per 32 sq ft'),
  (2, 'Plates & fasteners', 'per_square', 0.08, NULL, false, ''),
  (3, 'TPO membrane (10x100 ft roll)', 'per_square', 0.1053, NULL, true, '9.5 squares net per roll after 6-in seam laps (10 gross) — order by net'),
  (4, 'Seam tape / cover strip (100 ft)', 'per_lf', 0.01, 'perimeter', false, ''),
  (5, 'Bonding adhesive', 'per_square', 0.05, NULL, false, 'Laps and terminations on mechanically attached assemblies'),
  (6, 'Drip edge / edge metal (10 ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  (7, 'TPO pipe boots', 'per_pipe', 1, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'TPO' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'TPO — Mechanically attached', 'TPO',
'Mechanically attached 60-mil TPO over polyiso insulation — plates and fasteners carry the membrane; bonding adhesive is for laps and terminations.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Flat — Torch
-- ---------------------------------------------------------------------------
WITH items(item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  (1, 'SBS Smooth / Fiberglass Base Sheet (1.5 Sq)', 'per_square', 0.6775, NULL, true, 'About 1.48 squares net per roll — order by net'),
  (2, 'Polyiso roof insulation board', 'per_square', 3.125, NULL, true, 'Insulated assemblies — remove this line for uninsulated roofs'),
  (3, '1-5/8" Tin Caps & 1-1/4" Ring Shank Nails', 'per_square', 0.1, NULL, false, ''),
  (4, 'SBS Granulated Torch Cap Sheet (1 Sq)', 'per_square', 1.0204, NULL, true, 'About 0.98 square net per roll — order by net'),
  (5, 'Modified Bitumen Flashing Cement (5 Gal)', 'per_lf', 0.05, 'perimeter', false, ''),
  (6, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  (7, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, 'Where sloped sections drain onto the flat roof'),
  (8, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  (9, 'Polyurethane Roof Sealant Tubes', 'fixed', 4, NULL, false, '')
),
built AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', 'item-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note
    ) ORDER BY i.item_pos), '[]'::jsonb) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Flat Roof' AND c.item = i.item_name
)
INSERT INTO public.roof_assemblies (company_id, name, system, description, items)
SELECT co.id, 'Flat — Torch', 'Flat Roof',
'Torch-applied SBS modified bitumen over a mechanically fastened fiberglass base sheet, with polyiso insulation where the assembly is insulated.',
(SELECT items FROM built)
FROM public.crm_companies co
ON CONFLICT (company_id, name) DO NOTHING;

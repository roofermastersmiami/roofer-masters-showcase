-- Per-system proposal templates (Fredy, 2026-12-04).
-- Estimate/proposal templates ready to go for every roof system —
-- Metal, Shingle, Tile, TPO, Flat — pre-built, fully editable in the
-- Proposals section, and structured for the automation: a template is
-- ordered sections (title, body, line items), and every line item
-- REFERENCES a roof_cost_catalog material by id with a quantity rule
-- (per square / per linear foot of a named edge / per roof section /
-- per pipe / fixed) plus a waste flag. Prices and quantities therefore
-- always come from the live catalog; editing a material or a price in
-- the CRM changes the next generated proposal. The fill contract lives
-- in src/lib/proposal-templates.ts (fillProposalFromTemplate) and is
-- the single code path the UI and the auto-finish automation use.
--
-- One template per roof system per company (UNIQUE company_id+system).
-- The seed below mirrors PROPOSAL_TEMPLATE_SEEDS in
-- src/lib/proposal-templates.ts and resolves catalog ids by
-- (system, item) against the rows migration 0071 seeded, for every
-- company that exists when this migration is applied. Companies
-- created later get the same starters from the code seeds through the
-- Templates UI. ON CONFLICT DO NOTHING: an owner-edited template is
-- never overwritten by re-running this migration.
--
-- Warranty and credential language in the seed terms is NEUTRAL
-- EDITABLE PLACEHOLDER text only — no license is claimed and no
-- warranty terms are invented; the owner edits the placeholders.
--
-- tenant-audit: reviewed — rows are company-owned; RLS restricts every
-- operation to company owners/admins via is_crm_company_admin, the
-- same boundary as crm_notifications (0068). No server function reads
-- or writes this table; the browser client goes through RLS.

-- Re-runnable like every post-baseline migration: the guarded
-- production runner (scripts/migrate-production.mjs) re-applies
-- migrations after the 0068 baseline against databases that may
-- already carry them, so every CREATE below is guarded.
CREATE TABLE IF NOT EXISTS public.proposal_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  system text NOT NULL
    CHECK (system IN ('Metal Roof', 'Tile Roof', 'Shingle Roof', 'TPO', 'Flat Roof')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  waste_pct numeric(5,2) NOT NULL DEFAULT 10 CHECK (waste_pct >= 0 AND waste_pct <= 50),
  terms text NOT NULL DEFAULT '' CHECK (char_length(terms) <= 20000),
  sections jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT proposal_templates_company_system_unique UNIQUE (company_id, system)
);

CREATE INDEX IF NOT EXISTS proposal_templates_company_idx ON public.proposal_templates(company_id);

ALTER TABLE public.proposal_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_templates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.proposal_templates FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.proposal_templates TO authenticated;
GRANT ALL ON public.proposal_templates TO service_role;

DROP POLICY IF EXISTS "Company admins read proposal templates" ON public.proposal_templates;
CREATE POLICY "Company admins read proposal templates"
  ON public.proposal_templates FOR SELECT TO authenticated
  USING (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins create proposal templates" ON public.proposal_templates;
CREATE POLICY "Company admins create proposal templates"
  ON public.proposal_templates FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins update proposal templates" ON public.proposal_templates;
CREATE POLICY "Company admins update proposal templates"
  ON public.proposal_templates FOR UPDATE TO authenticated
  USING (public.is_crm_company_admin(company_id))
  WITH CHECK (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins delete proposal templates" ON public.proposal_templates;
CREATE POLICY "Company admins delete proposal templates"
  ON public.proposal_templates FOR DELETE TO authenticated
  USING (public.is_crm_company_admin(company_id));

DROP TRIGGER IF EXISTS proposal_templates_updated_at ON public.proposal_templates;
CREATE TRIGGER proposal_templates_updated_at BEFORE UPDATE ON public.proposal_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.proposal_templates IS
  'Per-company, per-roof-system proposal templates: ordered sections of scope text plus line items that reference roof_cost_catalog materials by id with quantity rules and a template waste %. Edited in the Proposals section; consumed by fillProposalFromTemplate for both manual and automated proposal generation.';

-- ---------------------------------------------------------------------------
-- Seed: Metal Roof
-- ---------------------------------------------------------------------------
WITH sections(sec_pos, sec_id, title, body) AS (VALUES
  (1, 'tear-off', 'Removal & deck preparation', 'Remove the existing roof covering down to the wood deck and haul away all debris. Inspect the full deck and replace water-damaged or delaminated decking at [decking unit price — edit] per sheet, documented with photos before anything is covered. Re-nail the deck to the current Florida Building Code fastening schedule where required.'),
  (2, 'underlayment', 'Underlayment', 'Install a self-adhered, metal-approved underlayment over the full deck as the secondary water barrier, lapped and sealed to the manufacturer''s specification for metal roofing in the High-Velocity Hurricane Zone.'),
  (3, 'covering', 'Standing-seam metal roof', 'Install new standing-seam metal panels, [panel profile, gauge and colour — edit], mechanically seamed and fastened with the manufacturer''s approved clip system so the panels can move with temperature. Panels are cut to the measured length of each roof plane.'),
  (4, 'flashing', 'Trim, flashing & penetrations', 'Fabricate and install perimeter and transition trim, drip edge and valley metal in matching finish. Flash every penetration and seal all joints with polyurethane roof sealant.'),
  (5, 'closeout', 'Permit, inspections & cleanup', 'Roofer Masters obtains the building permit and schedules every required inspection. The site is kept clean daily, all debris is hauled away, a magnetic nail sweep is done at completion, and the job ends with a final walkthrough with the homeowner.')
),
items(sec_id, item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  ('underlayment', 1, 'Metal-roof approved underlayment', 'per_square', 0.5, NULL, true, 'About 2 squares per roll'),
  ('underlayment', 2, 'ASTM #30 Felt Underlayment — D226 Type II (2 Sq)', 'per_square', 0.5, NULL, true, 'Alternative assembly (with VersaShield below) — price INSTEAD of the metal-approved underlayment above, not in addition to it'),
  ('underlayment', 3, 'GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)', 'per_square', 0.2857, NULL, true, 'About 3.5 squares per roll. Alternative assembly with the #30 felt above — price instead of the metal-approved underlayment, not in addition to it'),
  ('covering', 1, 'Standing seam metal panels', 'per_square', 1, NULL, true, ''),
  ('covering', 2, 'Manufacturer-approved panel fasteners', 'per_square', 0.1, NULL, false, 'Clips and screws, about 1 box per 10 squares'),
  ('flashing', 1, 'Metal roof perimeter and transition trim', 'per_lf', 0.1, 'perimeter', false, '10-ft sticks'),
  ('flashing', 2, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  ('flashing', 3, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  ('flashing', 4, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  ('flashing', 5, 'Polyurethane Roof Sealant Tubes', 'per_square', 0.25, NULL, false, '')
),
built_items AS (
  SELECT i.sec_id, jsonb_agg(jsonb_build_object(
      'id', i.sec_id || '-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note,
      'optional', i.item_name IN ('ASTM #30 Felt Underlayment — D226 Type II (2 Sq)', 'GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)')
    ) ORDER BY i.item_pos) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Metal Roof' AND c.item = i.item_name
  GROUP BY i.sec_id
),
built_sections AS (
  SELECT jsonb_agg(jsonb_build_object(
      'id', s.sec_id, 'title', s.title, 'body', s.body,
      'items', COALESCE(b.items, '[]'::jsonb)
    ) ORDER BY s.sec_pos) AS sections
  FROM sections s LEFT JOIN built_items b ON b.sec_id = s.sec_id
)
INSERT INTO public.proposal_templates (company_id, system, name, waste_pct, terms, sections)
SELECT co.id, 'Metal Roof', 'Metal Roof — standard replacement', 10,
$pt_terms$Payment schedule
- Deposit: [deposit amount or percentage — edit] due when this proposal is signed.
- Progress payment: [progress payment — edit] due when materials are delivered and work begins.
- Balance due at substantial completion, after the final walkthrough.

Warranty
- [Workmanship warranty — edit: describe the workmanship warranty you offer.]
- [Manufacturer warranty — edit: describe the manufacturer warranty for the installed system.]

Exclusions & notes
- [Exclusions — edit: anything not included, such as structural repairs beyond the decking allowance, gutters, painting or electrical work.]
- This proposal is valid for [number of days — edit] days.
- Any change order is priced and approved in writing before the extra work starts.$pt_terms$,
(SELECT sections FROM built_sections)
FROM public.crm_companies co
ON CONFLICT (company_id, system) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Shingle Roof
-- ---------------------------------------------------------------------------
WITH sections(sec_pos, sec_id, title, body) AS (VALUES
  (1, 'tear-off', 'Removal & deck preparation', 'Remove the existing roof covering down to the wood deck and haul away all debris. Inspect the full deck and replace water-damaged or delaminated decking at [decking unit price — edit] per sheet, documented with photos before anything is covered. Re-nail the deck to the current Florida Building Code fastening schedule where required.'),
  (2, 'underlayment', 'Underlayment', 'Install a self-adhered peel & stick underlayment over the full deck as the secondary water barrier (ice & water shield), fastened with tin caps and ring-shank nails to the High-Velocity Hurricane Zone schedule.'),
  (3, 'covering', 'Architectural shingle roof', 'Install architectural laminate shingles, [shingle line and colour — edit], HVHZ rated, with starter strip at every eave and rake. Shingles are fastened with galvanized ring-shank coil nails to the manufacturer''s high-wind schedule.'),
  (4, 'ridge', 'Ridge cap & ventilation', 'Install hip & ridge cap shingles to match the field shingle, and shingle-over ridge vent along the main ridge for attic ventilation.'),
  (5, 'flashing', 'Flashing & penetrations', 'Install new drip edge at eaves and rakes and W-valley metal in every valley. Flash every plumbing vent and penetration and seal all joints with polyurethane roof sealant.'),
  (6, 'closeout', 'Permit, inspections & cleanup', 'Roofer Masters obtains the building permit and schedules every required inspection. The site is kept clean daily, all debris is hauled away, a magnetic nail sweep is done at completion, and the job ends with a final walkthrough with the homeowner.')
),
items(sec_id, item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  ('underlayment', 1, 'Self-Adhered Peel & Stick Underlayment (2 Sq)', 'per_square', 0.5, NULL, true, ''),
  ('underlayment', 2, '1-5/8" Tin Caps + Ring Shank Nails', 'per_square', 0.1, NULL, false, ''),
  ('underlayment', 3, 'Polystick IR-Xe Ice & Water Shield (2 Sq)', 'per_square', 0.5, NULL, true, 'Branded peel-and-stick — the named-product alternative to the generic peel-and-stick line above; use one or the other'),
  ('underlayment', 4, 'Synthetic Underlayment — GAF FeltBuster (10 Sq)', 'per_square', 0.1, NULL, true, 'Mechanically fastened field option for decks not specified full peel-and-stick. About 10 squares per roll'),
  ('covering', 1, 'Architectural Shingles (HVHZ Rated)', 'per_square', 3, NULL, true, '3 bundles per square'),
  ('covering', 2, 'Starter Strip Shingles', 'per_lf', 0.01, 'perimeter', false, ''),
  ('covering', 3, '1-1/4" Galvanized Ring-Shank Coil Nails (7.2k)', 'per_square', 0.0625, NULL, false, 'About 1 box per 16 squares'),
  ('ridge', 1, 'Hip & Ridge Cap Shingles', 'per_lf', 0.0303, 'ridge_hip', false, 'About 33 linear ft per bundle'),
  ('ridge', 2, 'Ridge vent (4 ft)', 'per_lf', 0.25, 'ridge', false, '4-ft sections'),
  ('flashing', 1, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  ('flashing', 2, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  ('flashing', 3, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  ('flashing', 4, 'Polyurethane Roof Sealant Tubes', 'per_square', 0.1, NULL, false, '')
),
built_items AS (
  SELECT i.sec_id, jsonb_agg(jsonb_build_object(
      'id', i.sec_id || '-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note,
      'optional', i.item_name IN ('Polystick IR-Xe Ice & Water Shield (2 Sq)', 'Synthetic Underlayment — GAF FeltBuster (10 Sq)')
    ) ORDER BY i.item_pos) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Shingle Roof' AND c.item = i.item_name
  GROUP BY i.sec_id
),
built_sections AS (
  SELECT jsonb_agg(jsonb_build_object(
      'id', s.sec_id, 'title', s.title, 'body', s.body,
      'items', COALESCE(b.items, '[]'::jsonb)
    ) ORDER BY s.sec_pos) AS sections
  FROM sections s LEFT JOIN built_items b ON b.sec_id = s.sec_id
)
INSERT INTO public.proposal_templates (company_id, system, name, waste_pct, terms, sections)
SELECT co.id, 'Shingle Roof', 'Shingle Roof — standard replacement', 10,
$pt_terms$Payment schedule
- Deposit: [deposit amount or percentage — edit] due when this proposal is signed.
- Progress payment: [progress payment — edit] due when materials are delivered and work begins.
- Balance due at substantial completion, after the final walkthrough.

Warranty
- [Workmanship warranty — edit: describe the workmanship warranty you offer.]
- [Manufacturer warranty — edit: describe the manufacturer warranty for the installed system.]

Exclusions & notes
- [Exclusions — edit: anything not included, such as structural repairs beyond the decking allowance, gutters, painting or electrical work.]
- This proposal is valid for [number of days — edit] days.
- Any change order is priced and approved in writing before the extra work starts.$pt_terms$,
(SELECT sections FROM built_sections)
FROM public.crm_companies co
ON CONFLICT (company_id, system) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Tile Roof
-- ---------------------------------------------------------------------------
WITH sections(sec_pos, sec_id, title, body) AS (VALUES
  (1, 'tear-off', 'Removal & deck preparation', 'Remove the existing roof covering down to the wood deck and haul away all debris. Inspect the full deck and replace water-damaged or delaminated decking at [decking unit price — edit] per sheet, documented with photos before anything is covered. Re-nail the deck to the current Florida Building Code fastening schedule where required.'),
  (2, 'underlayment', 'Underlayment system', 'Mechanically fasten an ASTM #30 anchor base sheet, then install an HVHZ tile cap sheet over the full deck as the secondary water barrier — the layer that actually keeps a tile roof dry.'),
  (3, 'covering', 'Concrete tile roof', 'Install concrete field tiles, [tile profile and colour — edit], over battens where the chosen system requires them [batten detail — edit]. Tiles are set with 2-component polyurethane tile adhesive, with mortar at hips and ridges, to the manufacturer''s HVHZ attachment schedule.'),
  (4, 'flashing', 'Trim, flashing & eave closure', 'Install barrel / rake ridge tiles at hips and ridges, bird stop at the eaves, tile drip edge and W-valley metal. Flash every penetration and seal all joints with polyurethane roof sealant.'),
  (5, 'closeout', 'Permit, inspections & cleanup', 'Roofer Masters obtains the building permit and schedules every required inspection. The site is kept clean daily, all debris is hauled away, a magnetic nail sweep is done at completion, and the job ends with a final walkthrough with the homeowner.')
),
items(sec_id, item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  ('underlayment', 1, 'ASTM #30 / Anchor Base Sheet (2 Sq)', 'per_square', 0.5, NULL, true, ''),
  ('underlayment', 2, 'HVHZ Tile Cap Sheet Underlayment (1 Sq)', 'per_square', 1, NULL, true, ''),
  ('underlayment', 3, 'Polystick TU Plus Tile Underlayment (2 Sq)', 'per_square', 0.5, NULL, true, 'Single-ply alternative to the base sheet + cap sheet pair above — use instead of them, not in addition'),
  ('covering', 1, 'Concrete Roof Field Tiles', 'per_square', 92, NULL, true, 'About 92 pieces per square'),
  ('covering', 2, '2-Component Polyurethane Tile Adhesive Kit', 'per_square', 0.2857, NULL, false, 'About 1 kit per 3.5 squares'),
  ('covering', 3, 'Color-Matched Roof Tile Mortar (50lb)', 'per_lf', 0.05, 'ridge_hip', false, 'About 1 bag per 20 linear ft'),
  ('flashing', 1, 'Barrel / Rake Ridge Tiles', 'per_lf', 1, 'ridge_hip', true, 'About 1 piece per linear ft'),
  ('flashing', 2, 'Bird stop / eave closure (10 ft)', 'per_lf', 0.1, 'eave', false, ''),
  ('flashing', 3, '26ga Galvalume Tile Drip Edge (10ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  ('flashing', 4, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  ('flashing', 5, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  ('flashing', 6, 'Polyurethane Roof Sealant Tubes', 'per_square', 0.1, NULL, false, '')
),
built_items AS (
  SELECT i.sec_id, jsonb_agg(jsonb_build_object(
      'id', i.sec_id || '-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note,
      'optional', i.item_name = 'Polystick TU Plus Tile Underlayment (2 Sq)'
    ) ORDER BY i.item_pos) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Tile Roof' AND c.item = i.item_name
  GROUP BY i.sec_id
),
built_sections AS (
  SELECT jsonb_agg(jsonb_build_object(
      'id', s.sec_id, 'title', s.title, 'body', s.body,
      'items', COALESCE(b.items, '[]'::jsonb)
    ) ORDER BY s.sec_pos) AS sections
  FROM sections s LEFT JOIN built_items b ON b.sec_id = s.sec_id
)
INSERT INTO public.proposal_templates (company_id, system, name, waste_pct, terms, sections)
SELECT co.id, 'Tile Roof', 'Tile Roof — standard replacement', 10,
$pt_terms$Payment schedule
- Deposit: [deposit amount or percentage — edit] due when this proposal is signed.
- Progress payment: [progress payment — edit] due when materials are delivered and work begins.
- Balance due at substantial completion, after the final walkthrough.

Warranty
- [Workmanship warranty — edit: describe the workmanship warranty you offer.]
- [Manufacturer warranty — edit: describe the manufacturer warranty for the installed system.]

Exclusions & notes
- [Exclusions — edit: anything not included, such as structural repairs beyond the decking allowance, gutters, painting or electrical work.]
- This proposal is valid for [number of days — edit] days.
- Any change order is priced and approved in writing before the extra work starts.$pt_terms$,
(SELECT sections FROM built_sections)
FROM public.crm_companies co
ON CONFLICT (company_id, system) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: TPO
-- ---------------------------------------------------------------------------
WITH sections(sec_pos, sec_id, title, body) AS (VALUES
  (1, 'preparation', 'Roof preparation', '[Tear-off or recover — edit: state whether the existing roof is removed to the deck or the new system is installed over a prepared existing roof.] Inspect the deck or existing surface, repair soft or damaged areas at [unit price — edit], and confirm positive drainage to the existing drains and scuppers before the new system is installed.'),
  (2, 'insulation', 'Insulation', 'Install polyiso insulation board over the full roof, mechanically fastened with plates and fasteners to the manufacturer''s wind-uplift schedule.'),
  (3, 'membrane', 'TPO membrane system', 'Install a 60-mil TPO single-ply membrane, fully adhered with bonding adhesive, with every seam heat-welded and probed. Seams and repairs are finished with TPO cover strip.'),
  (4, 'flashing', 'Flashing & edge metal', 'Install new drip edge / edge metal around the full perimeter and pre-formed TPO pipe boots at every penetration, welded into the membrane.'),
  (5, 'closeout', 'Permit, inspections & cleanup', 'Roofer Masters obtains the building permit and schedules every required inspection. The site is kept clean daily, all debris is hauled away, a magnetic nail sweep is done at completion, and the job ends with a final walkthrough with the homeowner.')
),
items(sec_id, item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  ('insulation', 1, 'Insulation board (4x8 ft)', 'per_square', 3.125, NULL, true, '1 board per 32 sq ft'),
  ('insulation', 2, 'Plates & fasteners', 'per_square', 0.1, NULL, false, ''),
  ('membrane', 1, 'TPO membrane (10x100 ft roll)', 'per_square', 0.1, NULL, true, '10 squares per roll'),
  ('membrane', 2, 'Bonding adhesive', 'per_square', 0.2, NULL, false, 'About 1 pail per 5 squares'),
  ('membrane', 3, 'Seam tape / cover strip (100 ft)', 'per_lf', 0.01, 'perimeter', false, ''),
  ('flashing', 1, 'Drip edge / edge metal (10 ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  ('flashing', 2, 'TPO pipe boots', 'per_pipe', 1, NULL, false, '')
),
built_items AS (
  SELECT i.sec_id, jsonb_agg(jsonb_build_object(
      'id', i.sec_id || '-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note,
      'optional', false
    ) ORDER BY i.item_pos) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'TPO' AND c.item = i.item_name
  GROUP BY i.sec_id
),
built_sections AS (
  SELECT jsonb_agg(jsonb_build_object(
      'id', s.sec_id, 'title', s.title, 'body', s.body,
      'items', COALESCE(b.items, '[]'::jsonb)
    ) ORDER BY s.sec_pos) AS sections
  FROM sections s LEFT JOIN built_items b ON b.sec_id = s.sec_id
)
INSERT INTO public.proposal_templates (company_id, system, name, waste_pct, terms, sections)
SELECT co.id, 'TPO', 'TPO — standard replacement', 10,
$pt_terms$Payment schedule
- Deposit: [deposit amount or percentage — edit] due when this proposal is signed.
- Progress payment: [progress payment — edit] due when materials are delivered and work begins.
- Balance due at substantial completion, after the final walkthrough.

Warranty
- [Workmanship warranty — edit: describe the workmanship warranty you offer.]
- [Manufacturer warranty — edit: describe the manufacturer warranty for the installed system.]

Exclusions & notes
- [Exclusions — edit: anything not included, such as structural repairs beyond the decking allowance, gutters, painting or electrical work.]
- This proposal is valid for [number of days — edit] days.
- Any change order is priced and approved in writing before the extra work starts.$pt_terms$,
(SELECT sections FROM built_sections)
FROM public.crm_companies co
ON CONFLICT (company_id, system) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Seed: Flat Roof
-- ---------------------------------------------------------------------------
WITH sections(sec_pos, sec_id, title, body) AS (VALUES
  (1, 'tear-off', 'Removal & deck preparation', 'Remove the existing roof covering down to the wood deck and haul away all debris. Inspect the full deck and replace water-damaged or delaminated decking at [decking unit price — edit] per sheet, documented with photos before anything is covered. Re-nail the deck to the current Florida Building Code fastening schedule where required.'),
  (2, 'base', 'Base sheet & insulation', 'Mechanically fasten an SBS fiberglass base sheet with tin caps and ring-shank nails. Where the assembly is insulated [insulated assembly — edit], install polyiso insulation board under the base sheet.'),
  (3, 'cap', 'Modified bitumen cap sheet', 'Torch-apply an SBS granulated cap sheet over the full roof, with laps welded and sealed. (A self-adhered cap sheet from the catalog can be substituted on jobs where torch work is not permitted [edit].) All flashing details are built with modified bitumen flashing cement.'),
  (4, 'flashing', 'Edges, drains & flashing', 'Install new drip edge around the full perimeter and W-valley metal where sloped sections drain onto the flat roof. Check every drain and scupper for free flow, flash all penetrations, and seal all joints with polyurethane roof sealant. [Cricket / tapered insulation to correct ponding — edit if included.]'),
  (5, 'closeout', 'Permit, inspections & cleanup', 'Roofer Masters obtains the building permit and schedules every required inspection. The site is kept clean daily, all debris is hauled away, a magnetic nail sweep is done at completion, and the job ends with a final walkthrough with the homeowner.')
),
items(sec_id, item_pos, item_name, qty_kind, qty_factor, edge, waste, note) AS (VALUES
  ('base', 1, 'SBS Smooth / Fiberglass Base Sheet (1.5 Sq)', 'per_square', 0.6667, NULL, true, ''),
  ('base', 2, '1-5/8" Tin Caps & 1-1/4" Ring Shank Nails', 'per_square', 0.1, NULL, false, ''),
  ('base', 3, 'Polyiso roof insulation board', 'per_square', 3.125, NULL, true, 'Insulated assemblies — remove this line for uninsulated roofs'),
  ('cap', 1, 'SBS Granulated Torch Cap Sheet (1 Sq)', 'per_square', 1, NULL, true, ''),
  ('cap', 2, 'Modified Bitumen Flashing Cement (5 Gal)', 'per_square', 0.2, NULL, false, ''),
  ('flashing', 1, '26ga 3"x3" HVHZ Drip Edge (10ft)', 'per_lf', 0.1, 'perimeter', false, ''),
  ('flashing', 2, '16" W-Valley Metal Flashing (10ft)', 'per_lf', 0.1, 'valley', false, ''),
  ('flashing', 3, 'Lead / Bullet Pipe Flashing Boots', 'per_pipe', 1, NULL, false, ''),
  ('flashing', 4, 'Polyurethane Roof Sealant Tubes', 'per_square', 0.1, NULL, false, '')
),
built_items AS (
  SELECT i.sec_id, jsonb_agg(jsonb_build_object(
      'id', i.sec_id || '-' || i.item_pos::text,
      'catalog_id', c.id,
      'qty_kind', i.qty_kind,
      'qty_factor', i.qty_factor,
      'edge', i.edge,
      'waste', i.waste,
      'note', i.note,
      'optional', false
    ) ORDER BY i.item_pos) AS items
  FROM items i
  JOIN public.roof_cost_catalog c ON c.system = 'Flat Roof' AND c.item = i.item_name
  GROUP BY i.sec_id
),
built_sections AS (
  SELECT jsonb_agg(jsonb_build_object(
      'id', s.sec_id, 'title', s.title, 'body', s.body,
      'items', COALESCE(b.items, '[]'::jsonb)
    ) ORDER BY s.sec_pos) AS sections
  FROM sections s LEFT JOIN built_items b ON b.sec_id = s.sec_id
)
INSERT INTO public.proposal_templates (company_id, system, name, waste_pct, terms, sections)
SELECT co.id, 'Flat Roof', 'Flat Roof — standard replacement', 10,
$pt_terms$Payment schedule
- Deposit: [deposit amount or percentage — edit] due when this proposal is signed.
- Progress payment: [progress payment — edit] due when materials are delivered and work begins.
- Balance due at substantial completion, after the final walkthrough.

Warranty
- [Workmanship warranty — edit: describe the workmanship warranty you offer.]
- [Manufacturer warranty — edit: describe the manufacturer warranty for the installed system.]

Exclusions & notes
- [Exclusions — edit: anything not included, such as structural repairs beyond the decking allowance, gutters, painting or electrical work.]
- This proposal is valid for [number of days — edit] days.
- Any change order is priced and approved in writing before the extra work starts.$pt_terms$,
(SELECT sections FROM built_sections)
FROM public.crm_companies co
ON CONFLICT (company_id, system) DO NOTHING;

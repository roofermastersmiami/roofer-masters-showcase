-- Rename the metal XFR underlayment catalog row to its product name
-- (Fredy, 2026-12-04). Migration 0071 seeded the Polyglass Polystick XFR
-- roll as "Metal-roof approved underlayment"; the owner knows the product
-- as XFR and looks for it by that name in the catalog, proposal templates,
-- assemblies, and the permit packet. This renames the row IN PLACE — same
-- row id, so proposal templates that reference it by catalog_id keep
-- resolving — and it is idempotent: it only touches a row still carrying
-- the old name, so re-runs, and databases where the rename was already
-- applied, are no-ops. Price, description, and photo are untouched.
UPDATE public.roof_cost_catalog
SET item = 'Polystick XFR Underlayment (2 Sq)'
WHERE system = 'Metal Roof' AND item = 'Metal-roof approved underlayment';

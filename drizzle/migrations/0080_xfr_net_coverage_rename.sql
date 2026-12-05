-- Rename the metal XFR underlayment catalog row to its true net coverage
-- (Fredy, 2026-12-04). Migration 0077 renamed the Polyglass Polystick XFR
-- row to "Polystick XFR Underlayment (2 Sq)", but the coverage audit
-- behind 0078 proved from Polyglass's own data sheet that the roll is
-- 39-3/8 in x 49 ft = 1.6 squares GROSS and about 1.5 squares NET after
-- laps — so "(2 Sq)" was wrong on both numbers, and the owner orders by
-- the net field figure, 1.5. This renames the row IN PLACE — same row
-- id, so proposal templates that reference it by catalog_id keep
-- resolving — and it is idempotent: it only touches a row still carrying
-- the "(2 Sq)" name, so re-runs, and databases where the rename was
-- already applied, are no-ops. Price, description, and photo are
-- untouched (the description already states the net coverage).
UPDATE public.roof_cost_catalog
SET item = 'Polystick XFR Underlayment (1.5 Sq)'
WHERE system = 'Metal Roof' AND item = 'Polystick XFR Underlayment (2 Sq)';

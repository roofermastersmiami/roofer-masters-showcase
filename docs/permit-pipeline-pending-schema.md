# Permit pipeline schema — prepared, not applied

**Date:** 2026-12-04 · **Status:** blocked. Nothing below exists in the database.

## Why it is blocked

The managed migration tool replays every repository migration the database history does not list
before it runs a new one. The history ends at entry 30; migrations `0030`–`0070` (41 files) are
listed as pending even though most of their objects were applied outside the history. The first
replayed file that collides (`0037_pdf_sign_templates`: policy already exists) aborts the whole
run, so no new migration can be applied. The run was rolled back; the database is unchanged.

The history inspection offered no automatic repair. It classed the 41 entries as: 3 fully present,
7 with objects **not** in the database (`0030`–`0033`, `0035`, `0045`, `0046`), 31 it could not
check. Two ways forward, both an owner decision because either one touches production:

1. Record the 41 entries as applied without running them (only safe once each is confirmed present;
   the 7 "not in the database" ones are mostly superseded function signatures and need a look).
2. Let them replay, after making the colliding files safe to re-run — this edits migration files,
   which the repository rules forbid by hand.

## Schema to apply once unblocked (additive only)

- `permit_jurisdictions`: `company_id` (null = shared reference row), `code`, `county`
  (Miami-Dade/Broward/Monroe), `municipality`, `portal_name`, `portal_url`,
  `property_appraiser_url`, `inspection_url` (https only), `noc_threshold_cents` default 500000,
  `notes`, audit columns. Unique `code` among shared rows and per company. RLS: signed-in users
  read shared rows and their company's; only `is_crm_company_admin(company_id)` may write, and
  never a shared row.
- `permit_audit_log`: company, actor, entity, entity id, action, before/after JSON. Read by company
  admins only; written only by an `AFTER` trigger function (`SECURITY DEFINER`, fixed
  `search_path`, execute revoked from public/anon/authenticated).
- `roof_permit_applications` new columns: `jurisdiction_id`, `pipeline_stage` (draft, packet_ready,
  submitted, under_review, corrections_needed, approved, dry_in_inspection,
  in_progress_inspection, final_inspection, closed; default draft), `stage_changed_at`,
  `roof_system` (metal, shingle, tile, flat_modbit, tpo), `underlayment`, `attachment_method`,
  `folio_number`, `legal_description`, `parcel_source`, `parcel_reviewed_at`, `process_number`,
  `contract_value_cents`, `corrections_note`; indexes on `(company_id, pipeline_stage)` and
  `jurisdiction_id`.

### Seed rows (shared) and the only links confirmed official

Miami-Dade: Unincorporated Miami-Dade, Kendall / Dadeland (unincorporated), City of Miami,
Homestead, Cutler Bay, Palmetto Bay, Pinecrest, Coral Gables, Hialeah, Doral, Miami Gardens,
North Miami, North Miami Beach, Miami Beach, Aventura, Sunny Isles Beach, Florida City.
Broward: Broward County, Hollywood, Pembroke Pines, Miramar, Fort Lauderdale, Davie, Plantation,
Coral Springs. Monroe: Monroe County.

- Miami-Dade County how to apply: `https://www.miamidade.gov/global/economy/building/how-to-apply-for-permit.page`
- City of Miami roofing permit: `https://www.miami.gov/Permits-Construction/Permit-Catalog/Get-a-Roofing-Permit`
- Broward ePermits participating cities: `https://www.broward.org/epermits/ParticipatingCities`
- Monroe County online permitting: `https://www.monroecounty-fl.gov/onlinepermitting`
- Miami-Dade Property Appraiser (opened 2026-12-04): `https://www.miamidadepa.gov/`

Every other portal, inspection and appraiser link stays empty until someone confirms it.

## Not built, and why

- **Automatic permit creation when a lead or proposal is won:** a permit needs an existing project
  and a jurisdiction, and neither is known at that moment, so a trigger would have to guess. The
  existing server-side create action stays the only way to open a permit.
- Pipeline stages, jurisdiction manager, form templates with field mapping, packet queue and
  storage, company-level NOA library: all need the schema above.

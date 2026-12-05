-- Plain-language pass over the shared permit jurisdiction notes
-- (owner-approved 2026-12-04): the notes seeded by 0079 are rewritten in
-- plain, everyday English. Facts are unchanged — which office covers the
-- property, whether a portal was verified, and the dates checks were made
-- all stay exactly as recorded. Only the shared records (company_id IS
-- NULL) are touched; company overrides keep whatever their owners wrote.
-- Idempotent: re-running sets the same text again.

UPDATE public.permit_jurisdictions
SET notes = 'For properties outside any city (unincorporated Miami-Dade). Use this only when the folio starts with 30. Do not use it for a property inside a city — every city runs its own permitting.'
WHERE company_id IS NULL AND code = 'miami-dade-unincorporated';

UPDATE public.permit_jurisdictions
SET notes = 'Broward County only covers unincorporated areas and the cities that contract with it. Find the property''s city first.'
WHERE company_id IS NULL AND code = 'broward-county-routing';

UPDATE public.permit_jurisdictions
SET notes = 'The City uses the Tyler EPL platform (EPL-B.U.I.L.D), per homesteadfl.gov, but the portal''s web address was not shown on the official pages checked on 2026-12-04. Add the address once it is confirmed. Inspections move into EPL in the City''s Phase 2.'
WHERE company_id IS NULL AND code = 'miami-homestead-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'Permitting is run by the Town''s contractor, CAP Government, Inc. (per the Town Building Division page). There is no online application portal. The Town''s older web services only cover permit history and inspection requests.'
WHERE company_id IS NULL AND code = 'miami-cutler-bay-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'Contractors sign up through the Village''s CivicPlus Citizen Portal (per the Village contractor guide). The portal''s web address could not be reached from the official Building Permits page checked on 2026-12-04.'
WHERE company_id IS NULL AND code = 'miami-palmetto-bay-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'City documents name the Tyler CSS portal, but two different host addresses appear in City documents. Confirm the exact address on the City''s Building page before relying on a link.'
WHERE company_id IS NULL AND code = 'miami-doral-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'No online application portal found. Applications are sent by email to the Building & Zoning Department, following the City''s electronic-submittal instructions.'
WHERE company_id IS NULL AND code = 'miami-sweetwater-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'Other sources say eTRAKiT filing becomes mandatory on Jan 1, 2026, but no official City page confirming the portal was found on 2026-12-04. Treat the portal as not verified.'
WHERE company_id IS NULL AND code = 'miami-florida-city-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'The City''s Customer Service page names e-Permits (for applications) and eTRAKiT (for status, payments, and inspection scheduling), but the links did not lead to usable addresses in the check on 2026-12-04.'
WHERE company_id IS NULL AND code = 'miami-aventura-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'The City runs its own building department and has official permit application forms, but no official page naming an online portal was found on 2026-12-04. Portal not verified. Not an HVHZ county.'
WHERE company_id IS NULL AND code = 'monroe-key-colony-beach-roofing';

UPDATE public.permit_jurisdictions
SET notes = 'No official building department page or portal was found on 2026-12-04. Other sources suggest building-code work is contracted out — not verified. Not an HVHZ county.'
WHERE company_id IS NULL AND code = 'monroe-layton-roofing';

# Permit pipeline foundation — migration 0071

**Status:** implemented on `feature/permit-pipeline-schema`; not deployed or applied to any database.

## Scope

Migration `0071_permit_pipeline_jurisdictions_audit.sql` is additive and introduces:

- Shared jurisdiction reference rows and optional company-owned jurisdiction overrides.
- Company-admin-only writes to private jurisdiction rows; authenticated users can read shared rows and rows belonging to their own company.
- Jurisdiction association and pipeline-stage, roof-system, property-folio, parcel-review, process-number, contract-value, and corrections fields on permit applications.
- Append-only permit audit history for application, inspection, NOC, and product-approval insert/update/delete events.
- A trigger-only audit writer. Authenticated users and service-role callers receive no direct write privileges on the audit table.
- Four initial shared jurisdiction records. Only official links confirmed in the prior jurisdiction research are populated; unknown municipality-specific portal and inspection URLs remain empty.

## Explicit safety boundaries

- This migration does not alter either existing migration ledger or rewrite historical migration files.
- It does not seed any company-specific jurisdiction or change company membership.
- It does not automatically create permits from won leads or proposals.
- It does not submit forms to municipal portals or represent a CRM inspection date as a confirmed municipal appointment.
- It does not schedule inspection tasks. Approval-to-inspection automation is a separate next implementation step.
- It has not been executed against staging or production.

## Required validation before release

1. Run `npm run check:migrations` and the full CI suite on this branch.
2. Replay the complete journal against a clean Supabase-compatible test database.
3. Test shared jurisdiction reads and cross-company isolation for private jurisdiction overrides.
4. Verify audit records are created for all four entity tables and authenticated/service-role callers cannot write or alter audit rows directly.
5. Verify the new application columns and indexes against generated types and UI usage.
6. Run the production forward-only migration runner only after an isolated staging replay and explicit production approval.

## Known remaining work

- Jurisdiction manager UI and application association.
- Official municipality checklist/form metadata and verified links for additional municipalities.
- Packet assembly, signed contract/owner authorization handling, NOA attachment inclusion, and secure document persistence.
- Approval-to-inspection task automation with business-day scheduling and clear "planned" versus "municipality confirmed" states.
- End-to-end two-company and role-matrix tests.

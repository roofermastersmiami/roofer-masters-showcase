# Production Permitting Live Schema Audit — 2026-11-30

## Scope and method

This audit records a fresh, read-only inspection of the connected Roofer Masters CRM Supabase production database on 2026-11-30. The published Lovable project reports source commit `5d2f56026852d6cd3280282a8fca1a9cb599e20a`, matching the merged GitHub `main` commit after PR #275.

All database observations were made with SELECT/catalog queries and temporary transaction-local role/JWT settings that were rolled back. No production DDL, DML, migration-ledger edits, Storage mutations, or deployments were performed.

The clean PostgreSQL replay in PR #275 passed all 69 repository migrations. That result proves the repository migration chain works on a clean database; it does not prove that the production database has the same historical foundation or migration ledger.

## Current production findings

### Permitting schema

The following production relations exist:

- `crm_company_permit_settings`
- `roof_permit_applications`
- `roof_permit_inspections`
- `roof_permit_noc_tracking`
- `roof_product_approvals`
- `crm_notifications`

The permit tables have company ownership columns, company-scoped parent foreign keys, and their expected status/evidence constraints. All five core Permitting tables have RLS enabled and FORCE RLS enabled. The notification table also has RLS and FORCE RLS enabled.

The live permit tables currently contain no application, inspection, product-approval, or NOC records. The schema and access policies are present, but a production create/upload workflow cannot be smoke-tested against existing permit records without creating test data.

### Company ownership and relational integrity

The following core/operational tables have a non-null `company_id`: leads, customers, properties, roof jobs, roof report orders, expenses, invoices, tasks, CRM activity, client portal links, invoice checkouts/payments/allocations, change orders, lead messages, proposal shares, proposals, and roof estimates.

The inspected parent/child ownership checks returned zero mismatches for lead/customer, property/customer, permit/job, inspection/application, NOC/application, and product-approval/application relationships. The required composite key `roof_report_orders(id, company_id)` is present.

There is one company and one owner membership in this production database. Therefore production currently proves member versus nonmember isolation, not adversarial two-company isolation.

### Live RLS probes

The live database was queried under the `authenticated` role with a synthetic nonmember identity. That identity saw zero rows in leads, customers, permit applications, permit settings, and objects in the private permit, branding, and signed-contract buckets.

A second transaction used the existing owner membership. The owner could see the existing company and CRM records. These probes were rolled back and did not change data.

The core CRM tenant tables have RLS enabled. The operational-table policy set is company-scoped; no legacy `user_roles` / `has_any_role` policies were found on those tenant tables. The operational tables are not FORCE-RLS, consistent with migration 0065, which enables RLS without forcing it. The Permitting tables are FORCE-RLS.

### RPCs and triggers

The production definitions inspected include:

- All three `create_roof_report_request` overloads: membership-derived company scope; EXECUTE granted to authenticated, not anon.
- `save_crm_customer(jsonb)`, `delete_crm_customer(uuid)`, and `save_report_drawing(jsonb, uuid, jsonb)`: membership/company-scoped; EXECUTE granted to authenticated, not anon.
- `capture_instant_roof_lead(jsonb, jsonb, text, bigint)`: EXECUTE is service-role-only. The server action obtains the company ID from trusted server configuration via `getPublicLeadCompanyId()`, not from browser form input.
- `sync_lead_customer()`: trigger function requires `NEW.company_id` and copies that company to the customer/property rows.
- `log_crm_lead_activity()`: enabled lead activity trigger writes company-scoped activity.
- Invoice status/payment RPCs are present with company-aware checks; checkout reservation/settlement are service-role-only.

Permit approval automation is an application server workflow, not a PostgreSQL trigger. When the application status transitions to `issued` (the approved/issued state), the server function creates three CRM planning milestones for HVHZ jurisdictions: Roof deck/nailing (+2 business days), Dry-In/Tin-Cap (+3), and Final roof inspection (+5). These are planning targets, not confirmed municipal appointments. The database triggers on permit tables currently maintain `updated_at`.

### Storage

All inspected Storage buckets are private. The `permit-documents` bucket is private, limited to 25 MiB, and permits PDF/JPEG/PNG. Four company-scoped policies are present for read, upload, update, and delete. The `signed-contracts`, `roofing-proposals`, `roof-job-photos`, and company-branding buckets are also private.

The `roofing-proposals` bucket retains four legacy-role policies restricted to the `pdf-templates/` path for shared blank templates. Those are distinct from company-owned proposal/report/expense object paths; they should remain explicitly documented and reviewed rather than being mistaken for broad customer-document policies.

## Material production/repository drift

The production migration ledger `drizzle.__drizzle_migrations` contains **30 rows**, ending at migration 0029. The repository journal contains **69 entries**, through migration 0068.

The production company foundation also intentionally differs from the clean-replay historical migrations:

- Migration 0038 defines `crm_company_branding` with `owner_user_id` as its primary key. Production instead has a company-keyed table with `company_id`, `logo_path`, `updated_by`, `theme_palette`, `theme_accent`, and `sidebar_appearance`.
- Migration 0039 defines a `crm_company_role` enum and enum-typed membership role. Production uses a `text` role with a CHECK constraint; the enum type is absent. Production `crm_companies` also has a `slug` column not present in migration 0039.

Later company/Permitting objects and company-scoped policies are present in production, but this is not equivalent to saying the 69 historical migration files were applied in sequence. Some older definitions are superseded by the current company-aware implementation.

## Production release decision

**Do not run `drizzle-kit migrate` or replay migrations 0030–0068 against this production database. Do not manually insert synthetic rows into the existing Drizzle ledger to make its count appear current.** A blind replay can collide with already-present objects or reintroduce superseded permissive policies; simply stamping history would hide the company-foundation divergence.

The production Permitting schema and current tenant authorization are present and passed the read-only member/nonmember probes. The remaining production migration task is a controlled, forward-only migration-history/baseline reconciliation that explicitly preserves the live company-keyed branding and text-role membership model, and then directs future production changes through a separate verified forward-only path. That work must be validated on a production-shaped clone before any ledger or schema write.

## Remaining evidence / limitations

1. Run the two-company adversarial suite against a production-shaped clone. Production currently has only one company, so a second real tenant must not be fabricated in the live database merely for testing.
2. Exercise one permit application, document upload/read/delete, product approval, NOC record, and inspection workflow in a sanitized clone. Production currently has no permit records.
3. Implement and test the forward-only production baseline strategy before modifying the Drizzle ledger.
4. Re-run the read-only verification after that strategy is reviewed and deployed.

**No production schema, data, Storage policy, migration-ledger, or deployment changes were made during this audit.**

# Nightly data export — "Your data is never locked away from you"

CRM improvement #2 (migration `0095_nightly_data_export`). When the
Lovable workspace ran out of credits on 2026-12-06, the CRM's data was
safe but unreachable — a platform pause locks the database, auth and
storage together. This feature makes sure that can never lock the owner
out of their own business records: every night, each company's whole
CRM is exported into one portable zip the owner owns.

## The bundle

One zip per company per run, stored in the private `crm-data-exports`
bucket at `<company_id>/<export_id>.zip`, newest 7 kept per company.

Contents:

- `manifest.json` — format version, export time, company, the change
  watermark, a SHA-256 content hash, every entity with its row count,
  and the list of deliberate exclusions (below).
- `README.txt` — plain-language summary and restore sketch.
- `data/<entity>.json` + `data/<entity>.csv` — the same rows in two
  shapes, for every company-scoped entity: company, branding,
  memberships, permit settings, customers, properties, leads, lead
  messages, activity, notifications, tasks, jobs, change orders,
  estimates, report orders, proposals, proposal shares, client portal
  links, invoices, invoice payments, invoice checkouts, invoice
  project links, expenses, permit applications, permit inspections,
  permit NOC tracking, product approvals, signature requests,
  drawings (with the complete drawing geometry — the restore-critical
  payload), appointments, receptionist logs, and PDF sign templates.
  The registry in `src/lib/data-export.ts` is pinned by a test against
  the generated database types, so a future company-scoped table
  cannot silently miss the export.
- `files.json` — an index of every storage object the exported rows
  reference (bucket + path: report PDFs, proposal PDFs, signature
  documents, job photos, receipts, logos).

Deliberate exclusions (also named in every manifest):

- File blobs themselves are not embedded; `files.json` indexes them so
  they can be re-fetched while the platform is up.
- Live capability tokens (`proposal_shares.token`,
  `client_portal_links.token`) are blanked — an export file must never
  become a working key to a customer portal. The records around them
  are exported in full; links are re-issued after a restore.
- Platform-wide reference data with no company scope (`site_content`,
  `roof_cost_catalog`, `instant_roof_rates`), platform accounts/roles
  (`auth` users, `user_roles`) and system secret tables are not
  company data and are not exported. Team structure is preserved via
  `company_memberships`.

## How the nightly run works

Code: `src/lib/data-export.ts` (registry, bundle shaping, gate,
retention), `src/lib/data-export.server.ts` (pipeline + Supabase
store), `src/routes/api/data-export.ts` (runner + pull hook),
`src/lib/data-export.functions.ts` (owner-facing status/download).

- A pg_cron job, `crm-nightly-data-export` (07:15 UTC — the middle of
  the Miami night), POSTs `/api/data-export` with the export secret
  from `crm_export_settings` — the same service-only secret pattern as
  the finisher (migration 0091). The exact `cron.schedule` SQL is in
  the header of migration 0095; like 0091/0093 it is applied to the
  production database by hand, not by the migration.
- The cron command is gated by `crm_data_export_work_pending()`: the
  "did anything change?" question is answered in Postgres before any
  HTTP call exists, so a quiet night never invokes the app (the 0093
  lesson — the Dec 6 credit burn came from an unconditional caller).
- Inside the run, each company is gated again on its own watermark:
  if the newest exported-entity timestamp has not moved since the
  last ready export, that company is skipped. The job is nightly and
  per-company gated; it can never become a per-minute caller.
- Failed runs are recorded in `crm_data_exports` with the error, and
  the run summary reports them; a failure never deletes or replaces
  the last good bundle.

## Downloading — three doors

1. **In the CRM**: Team & access → "Your data" → **Download my data**.
   Owner-only. Builds a fresh bundle first if the data moved, then
   downloads the zip.
2. **The agent pull hook**: `GET /api/data-export?company_id=<uuid>`
   with the `x-export-secret` header returns a 302 to a 10-minute
   signed download URL. This is how the owner's own agent pulls the
   bundle out of the platform on a schedule, to storage the owner
   controls — so the nightly copies inside the platform are never the
   only copies. The secret lives in `crm_export_settings` (readable
   only by service_role/postgres); whoever operates the pull reads it
   through the approved database path when setting the schedule up,
   the same way the finisher's cron wiring was done.
3. **Direct storage read**: a company owner/admin can read their own
   prefix of the `crm-data-exports` bucket under RLS.

## Status under the GitHub-only rule

Per Fredy's 2026-12-06 standing rule, this feature ships through
GitHub only: the migration is written into the repo (0095, journal +
replay counts bumped) but **not applied**, and nothing is published
through Lovable. Go-live is the usual later step: apply migration
0095 through the approved database path, publish the merged build,
then run the `cron.schedule` SQL from the migration header once.

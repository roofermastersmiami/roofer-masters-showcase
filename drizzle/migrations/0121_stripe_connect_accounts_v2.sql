-- Stripe Connect Accounts v2 (migration 0121): widen the
-- account_type vocabulary on crm_company_stripe_accounts.
--
-- Stripe retired v1 account creation for platforms whose losses
-- collector is Stripe (this platform's election): POST
-- /v1/accounts with the legacy `type` field is rejected outright.
-- New connected accounts are created through the Accounts v2 API
-- and their rows carry account_type 'v2'; the connect code reads
-- the value to pick the v2 vs legacy v1 calls for links, login
-- and status refresh. Legacy 'express' rows stay valid — the
-- vocabulary only grows.
--
-- tenant-audit: reviewed — this migration touches no policy, grant
-- or data: it replaces one CHECK constraint with a superset of
-- itself and moves the column default to the value every new row
-- is written with explicitly by the server functions anyway.

ALTER TABLE public.crm_company_stripe_accounts
  DROP CONSTRAINT IF EXISTS crm_company_stripe_accounts_account_type_check;

ALTER TABLE public.crm_company_stripe_accounts
  ADD CONSTRAINT crm_company_stripe_accounts_account_type_check
  CHECK (account_type IN ('express', 'v2'));

ALTER TABLE public.crm_company_stripe_accounts
  ALTER COLUMN account_type SET DEFAULT 'v2';

-- Spanish proposals and invoices (CRM improvement #7, migration 0098).
--
-- Half of Miami-Dade prefers Spanish, so a proposal or invoice can now
-- carry the customer's language. One additive column on each document
-- table records the choice:
--
--   * public.proposals.language    — the proposal document's language
--   * public.crm_invoices.language — the invoice document's language
--
-- 'en' (the default) renders exactly what the product has always
-- produced; 'es' renders the CRM-generated headings, labels, totals
-- lines, customer share/sign pages and starter boilerplate in Spanish
-- (see src/lib/document-language.ts). Text the roofer typed — titles,
-- scope, terms, line-item descriptions, notes — is stored and printed
-- exactly as written in both languages; only CRM-generated text
-- switches. Existing rows default to 'en', so nothing about any
-- already-issued document changes.
--
-- Values are validated in the app layer (zod enums on the write paths;
-- parseDocumentLanguage treats anything that is not exactly 'es' as
-- 'en'), so no CHECK constraint is added here — the same additive,
-- app-validated pattern as migrations 0094/0095.
ALTER TABLE public.proposals
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';

ALTER TABLE public.crm_invoices
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';

COMMENT ON COLUMN public.proposals.language IS
  'Customer-document language for this proposal (CRM improvement #7): ''en'' or ''es''. Switches CRM-generated document text only; roofer-typed title/scope/terms print as written.';
COMMENT ON COLUMN public.crm_invoices.language IS
  'Customer-document language for this invoice (CRM improvement #7): ''en'' or ''es''. Switches CRM-generated document text only; roofer-typed title/items/notes print as written.';

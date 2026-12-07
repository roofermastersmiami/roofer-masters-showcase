-- One-tap Google review requests (CRM improvement #5, migration 0094).
--
-- Reviews are the biggest lever for the company's Google ranking, and the
-- best moment to ask is the day the job finishes, while the homeowner is
-- happiest. When a roof_jobs row reaches status 'completed', the job
-- detail now surfaces a ready-to-send review request (see
-- src/lib/review-request.ts): a short pre-written message carrying the
-- company's Google review link, sent with one tap through the owner's own
-- text/email/WhatsApp app — the CRM has no verified sending service, so,
-- exactly like proposal sharing, it opens a draft and never claims a
-- delivery it did not make.
--
-- Two additive columns carry the feature:
--
--   * roof_jobs.review_requested_at — when the owner marked the request
--     as sent for this job. NULL means not asked yet. It is the one
--     record of the ask, so a homeowner is never pestered twice: once
--     set, the job shows "Review requested on <date>" instead of the
--     send actions.
--
--   * crm_company_branding.google_review_url — the company's Google
--     review link, pasted once by the owner into the per-company
--     settings row that already carries the logo/theme (the shell reads
--     and writes that row for owner/admin). '' means "not set yet": the
--     job detail then shows a paste-the-link prompt instead of a broken
--     message. No URL is seeded — a guessed Google link would send
--     homeowners to the wrong place.
ALTER TABLE public.roof_jobs
  ADD COLUMN IF NOT EXISTS review_requested_at timestamptz;

ALTER TABLE public.crm_company_branding
  ADD COLUMN IF NOT EXISTS google_review_url text NOT NULL DEFAULT '';

COMMENT ON COLUMN public.roof_jobs.review_requested_at IS
  'When the owner marked this job''s Google review request as sent (CRM improvement #5). NULL = not asked yet; once set, the job shows the sent date instead of the send actions so the homeowner is never asked twice.';
COMMENT ON COLUMN public.crm_company_branding.google_review_url IS
  'The company''s Google review link, pasted once by the owner (CRM improvement #5). Empty string = not set yet; completed jobs prompt for it instead of composing a message without a link.';

-- Built-in proposal signing (migration 0108) — replaces Docusign.
--
-- Fredy approved the options program on Dec 7, 2026 ("build this
-- options and remove docusign"). A repo-wide search found NO Docusign
-- integration in this codebase — no code, env vars, webhooks or UI
-- copy — so there is nothing to rip out; this migration instead makes
-- the CRM's own proposal share link a complete native signing flow
-- (Roofr parity) that supersedes the external Docusign use:
--
--   * Option tiers on the share: the homeowner picks ONE option
--     (e.g. shingle vs metal / good-better-best) before signing. The
--     options are a snapshot taken when the share is created, so what
--     the homeowner sees and signs can never drift from what was sent.
--   * ESIGN/UETA audit trail on the share row: signer printed name,
--     consent timestamp, signature method (typed or drawn), signer IP
--     and user agent (where the platform exposes them), the chosen
--     option, and a SHA-256 hash of the EXACT document version signed
--     (the proposal fields + PDF bytes + chosen option, computed
--     server-side in src/lib/proposal-signing.server.ts).
--   * Signed PDF: generated server-side at signing time (signature,
--     chosen option and audit summary stamped on) and stored in the
--     existing private roofing-proposals bucket; signed_file_path
--     points at it. Owner reaches it through the CRM, the homeowner
--     through the same token link.
--   * View tracking: every public open of the link appends a row to
--     proposal_share_views and maintains first/last/count counters on
--     the share, surfaced to the owner in the share dialog and the
--     Follow-ups unsigned-proposals strip.
--   * Proposal status: proposals.status ('draft' | 'sent' | 'signed'
--     | 'void') follows the existing conventions — a share marks the
--     proposal 'sent', a completed signature marks it 'signed', and
--     the linked lead moves to the pipeline's existing
--     'contract_signed' stage (see proposals.functions.ts).
--
-- Signature voiding is enforced, not just documented: the trigger
-- below watches the signed document's own fields (title, scope,
-- terms, amount, category and the PDF file_path). Any edit to a
-- proposal that has a completed signature voids that signature —
-- signer fields are cleared, the stamped signed copy reference is
-- dropped, signature_voided_at records when, and a proposal whose
-- status was 'signed' falls back to 'sent'. The homeowner must be
-- re-issued a link and sign the new version. (Option edits cannot
-- void a signature because options live on the share snapshot, not
-- on the proposal; re-issuing a share is the owner's explicit act.)
--
-- Values for the new status/method columns are validated in the app
-- layer (zod in src/lib/proposal-signing.ts), following the additive,
-- app-validated pattern of migrations 0094/0095/0098 — no CHECK
-- constraints, so a live column that already carries values can
-- never make this migration fail.
--
-- tenant-audit: reviewed — proposal_share_views is company-scoped:
-- RLS on and forced, SELECT only for authenticated members of the
-- owning company (is_crm_company_member), no grants to anon, writes
-- only through service_role server functions that resolve the share
-- by its capability token first (a token for proposal A can never
-- read or write proposal B's rows — every write is filtered by the
-- share's own id + company_id). The voiding trigger function is
-- trigger-only: EXECUTE is revoked from every API role, matching the
-- replay workflow's trigger-function guard.

ALTER TABLE public.proposals
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'draft';

COMMENT ON COLUMN public.proposals.status IS
  'Proposal lifecycle (migration 0108): ''draft'' | ''sent'' | ''signed'' | ''void''. App-validated in src/lib/proposal-signing.ts; a completed signature sets ''signed'' and the void-on-edit trigger drops it back to ''sent'' when the signed document changes.';

ALTER TABLE public.proposal_shares
  ADD COLUMN IF NOT EXISTS options jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS document_hash text,
  ADD COLUMN IF NOT EXISTS signed_option_id text,
  ADD COLUMN IF NOT EXISTS signed_option_name text,
  ADD COLUMN IF NOT EXISTS signed_option_total_cents bigint,
  ADD COLUMN IF NOT EXISTS signature_method text,
  ADD COLUMN IF NOT EXISTS consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS signer_ip text,
  ADD COLUMN IF NOT EXISTS signer_user_agent text,
  ADD COLUMN IF NOT EXISTS signed_file_path text,
  ADD COLUMN IF NOT EXISTS signature_voided_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_viewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_viewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS view_count integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.proposal_shares.options IS
  'Option-tier snapshot for native signing (migration 0108): [{id, name, description, total_cents}] as authored when the share was created. Empty array = single-option proposal (view -> sign). The homeowner picks exactly one before signing.';
COMMENT ON COLUMN public.proposal_shares.document_hash IS
  'SHA-256 of the exact document version signed (proposal fields + PDF bytes + chosen option), computed server-side at signing time (migration 0108). NULL until signed.';
COMMENT ON COLUMN public.proposal_shares.signed_file_path IS
  'Private roofing-proposals storage path of the stamped signed PDF (signature + chosen option + audit summary), generated server-side at signing time (migration 0108).';
COMMENT ON COLUMN public.proposal_shares.signature_voided_at IS
  'Set when an edit to the signed proposal voided its signature (migration 0108 trigger); the signer fields are cleared at the same moment and the proposal must be re-issued and re-signed.';

CREATE TABLE IF NOT EXISTS public.proposal_share_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  share_id uuid NOT NULL REFERENCES public.proposal_shares(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL REFERENCES public.proposals(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text
);

CREATE INDEX IF NOT EXISTS proposal_share_views_share_idx
  ON public.proposal_share_views (share_id, viewed_at DESC);
CREATE INDEX IF NOT EXISTS proposal_share_views_company_idx
  ON public.proposal_share_views (company_id, viewed_at DESC);

ALTER TABLE public.proposal_share_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_share_views FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.proposal_share_views FROM PUBLIC, anon;
GRANT SELECT ON public.proposal_share_views TO authenticated;
GRANT ALL ON public.proposal_share_views TO service_role;

DROP POLICY IF EXISTS "Company members read proposal share views"
  ON public.proposal_share_views;
CREATE POLICY "Company members read proposal share views"
  ON public.proposal_share_views FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

-- Void-on-edit enforcement. BEFORE UPDATE on proposals so the same
-- statement that edits the document also voids the signature and
-- drops the status back — there is no window where a proposal reads
-- 'signed' over changed content.
CREATE OR REPLACE FUNCTION public.proposal_shares_void_on_edit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.file_path IS DISTINCT FROM NEW.file_path
     OR OLD.title IS DISTINCT FROM NEW.title
     OR OLD.scope IS DISTINCT FROM NEW.scope
     OR OLD.terms IS DISTINCT FROM NEW.terms
     OR OLD.amount IS DISTINCT FROM NEW.amount
     OR OLD.category IS DISTINCT FROM NEW.category THEN
    UPDATE public.proposal_shares
       SET signed_name = NULL,
           signed_at = NULL,
           signature_data = NULL,
           document_hash = NULL,
           signed_option_id = NULL,
           signed_option_name = NULL,
           signed_option_total_cents = NULL,
           signature_method = NULL,
           consent_at = NULL,
           signer_ip = NULL,
           signer_user_agent = NULL,
           signed_file_path = NULL,
           signature_voided_at = now()
     WHERE proposal_id = NEW.id
       AND signed_at IS NOT NULL;
    IF NEW.status = 'signed' THEN
      NEW.status := 'sent';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.proposal_shares_void_on_edit()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS proposal_shares_void_on_edit ON public.proposals;
CREATE TRIGGER proposal_shares_void_on_edit
  BEFORE UPDATE ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.proposal_shares_void_on_edit();

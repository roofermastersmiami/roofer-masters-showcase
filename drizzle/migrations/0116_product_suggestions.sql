-- Product Suggestions (migration 0116): a shared board inside the
-- CRM where roofing companies tell the platform what to build —
-- feature suggestions, the things they want most, and questions —
-- and vote on each other's suggestions so the platform can see
-- what is a must-have and build what the market demands.
--
-- How it works, honestly:
--
--   * THE BOARD IS SHARED ON PURPOSE. Every signed-in CRM company
--     member can read every suggestion and its vote count. That
--     visibility is the point: a vote total is only a real demand
--     signal if the whole market can see it and add to it. What is
--     shared is only what an author chose to post on the board —
--     the suggestion text, its kind, its status, its vote count,
--     and the authoring company's NAME (a suggestion carries more
--     weight when other roofers can see a real company asked for
--     it). No other company data is exposed: no customer records,
--     no money, no contact details, and never WHO voted — vote
--     rows are readable only by their own voter, and counts reach
--     the board only as aggregates computed on the server.
--   * WRITES ARE SERVER FUNCTIONS ONLY. Authenticated users get
--     SELECT and nothing else; every insert/update/delete runs
--     through service_role from src/lib/suggestions.functions.ts
--     after it resolves the caller's own company from their
--     membership (never a client-supplied company id). A user can
--     vote on other companies' suggestions but never their own —
--     the server function refuses, and the UNIQUE constraint below
--     caps every user at one vote per suggestion regardless.
--   * STATUS IS THE PLATFORM OWNER'S CALL. There is no separate
--     platform-admin concept in this schema (the `admin` user role
--     is a COMPANY owner role), so status changes ('planned',
--     'built', 'not_planned') are gated in the server function to
--     owner/admin members of the platform operator's own company
--     (crm_companies.slug = 'roofer-masters' — Roofer Masters runs
--     the platform). RLS grants nobody a direct UPDATE, so the
--     gate cannot be bypassed from a browser.
--   * NO NOTIFICATIONS ARE SENT OR CLAIMED. A status change is
--     visible on the board the next time anyone looks; nothing in
--     this feature emails anyone. If notifications are ever added
--     they must ride the existing SMTP gate like storm mode
--     (0110) and invoice email (0104), recording skipped attempts
--     instead of claiming deliveries.
--   * There is no pg_cron tick: the board is owner- and
--     customer-initiated only, so an idle system costs nothing by
--     construction.
--
-- tenant-audit: reviewed — suggestions are readable by any
-- company member by design (the shared board above); the only
-- policies are that member-read on crm_suggestions and own-row
-- read on crm_suggestion_votes. All writes go through
-- service_role from the server functions after they verify the
-- caller's membership; a vote row always records the VOTER's own
-- company (resolved server-side from the caller's membership),
-- never a caller-supplied one, and status writes additionally
-- require platform-company owner/admin membership.

CREATE TABLE IF NOT EXISTS public.crm_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL
    CHECK (char_length(btrim(title)) BETWEEN 3 AND 160),
  body text NOT NULL DEFAULT ''
    CHECK (char_length(body) <= 4000),
  kind text NOT NULL DEFAULT 'feature'
    CHECK (kind IN ('feature', 'question', 'other')),
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'planned', 'built', 'not_planned')),
  status_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_suggestions_board_idx
  ON public.crm_suggestions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS crm_suggestions_company_idx
  ON public.crm_suggestions (company_id, created_at DESC);

ALTER TABLE public.crm_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_suggestions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_suggestions FROM PUBLIC, anon;
GRANT SELECT ON public.crm_suggestions TO authenticated;
GRANT ALL ON public.crm_suggestions TO service_role;

DROP POLICY IF EXISTS "CRM members read product suggestions"
  ON public.crm_suggestions;
CREATE POLICY "CRM members read product suggestions"
  ON public.crm_suggestions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.crm_company_memberships m
      WHERE m.user_id = auth.uid()
    )
  );

COMMENT ON TABLE public.crm_suggestions IS
  'Shared product-suggestion board (migration 0116): feature suggestions, must-haves and questions posted by CRM companies. Readable by any company member by design (votes are the demand signal); written only by service_role through role-checked server functions; status is set only by platform-company owner/admin members.';

CREATE TABLE IF NOT EXISTS public.crm_suggestion_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suggestion_id uuid NOT NULL
    REFERENCES public.crm_suggestions(id) ON DELETE CASCADE,
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (suggestion_id, user_id)
);

CREATE INDEX IF NOT EXISTS crm_suggestion_votes_suggestion_idx
  ON public.crm_suggestion_votes (suggestion_id);
CREATE INDEX IF NOT EXISTS crm_suggestion_votes_company_idx
  ON public.crm_suggestion_votes (company_id, suggestion_id);

ALTER TABLE public.crm_suggestion_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_suggestion_votes FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_suggestion_votes FROM PUBLIC, anon;
GRANT SELECT ON public.crm_suggestion_votes TO authenticated;
GRANT ALL ON public.crm_suggestion_votes TO service_role;

DROP POLICY IF EXISTS "Users read their own suggestion votes"
  ON public.crm_suggestion_votes;
CREATE POLICY "Users read their own suggestion votes"
  ON public.crm_suggestion_votes FOR SELECT TO authenticated
  USING (user_id = auth.uid());

COMMENT ON TABLE public.crm_suggestion_votes IS
  'One vote per user per suggestion (migration 0116). company_id is the VOTER''s company, resolved server-side from the voter''s membership — it powers per-company demand counts and is never caller-supplied. Rows are readable only by their own voter; the board shows aggregates computed by the server, never who voted.';

-- Invoice email automation (migration 0104).
--
-- Why: until now the CRM never sent an invoice itself — "sending"
-- meant a mailto: draft opening in the owner's own email app — and
-- there were no overdue reminders and no automatic receipts. Phase 3
-- of the payment build (approved Dec 7, 2026) adds all three on the
-- CRM's existing SMTP transport (src/lib/smtp.server.ts), gated the
-- same way the finisher was gated in 0093: nothing invokes the app
-- when there is no email work to do.
--
-- What this adds:
--   crm_invoice_email_events — the automation's log and its memory.
--   One row per email the automation attempted for an invoice:
--   kind ('invoice_sent', 'reminder_due', 'reminder_7',
--   'reminder_14', 'receipt'), the recipient, the outcome
--   ('sent', 'failed', 'skipped') and a short detail. The UNIQUE
--   (invoice_id, kind, reference) constraint is the dedupe: each
--   reminder stage is attempted exactly once per invoice (reference
--   ''), each receipt exactly once per payment (reference = the
--   payment's id), and a manual resend from the CRM writes its own
--   row with a unique reference so the log stays a true log.
--   A 'skipped' row is a deliberate outcome, not an error: when the
--   server's email isn't configured, or a newer reminder stage
--   supersedes an older one, the stage is recorded as skipped and
--   never chased again — that is what keeps the gate below quiet.
--
--   invoice_email_work_pending() — the 0093-pattern gate. It
--   answers "would the email tick act?" in cheap SQL: an issued,
--   unpaid invoice past a reminder stage with no event row for that
--   stage, or a payment from the last two days with no receipt row.
--   (Receipts only sweep two days back: the automation does not
--   re-receipt history from before it existed.) Dates use the
--   America/New_York day, matching invoiceState.
--
-- The pg_cron job itself is NOT created here (the migration replay
-- runs on a scratch Postgres without pg_cron/pg_net — the same
-- reason 0091/0093 kept jobs out). After this merge the job is
-- created by hand, mirroring roof-finisher-tick:
--
--   cron.schedule('invoice-email-tick', '* * * * *', $$
--     SELECT net.http_post(
--       url := 'https://roofer-masters-crm.lovable.app/api/invoice-email',
--       headers := jsonb_build_object('x-finisher-secret',
--         (SELECT secret::text FROM public.roof_finisher_settings
--          WHERE id = 'default')),
--       timeout_milliseconds := 120000
--     )
--     WHERE public.invoice_email_work_pending();
--   $$);
--
-- With no row passing the WHERE, net.http_post is never invoked and
-- an idle minute costs one SQL probe instead of an app invocation —
-- and because skipped/failed stages are recorded, a system whose
-- email was never configured also goes quiet after one pass.
--
-- tenant-audit: reviewed — events are company-scoped and readable
-- only by members of the row's company; rows are written only by
-- service_role (the tick and the role-checked send function). The
-- gate function takes no input, reads only invoice/payment/event
-- tables, returns a boolean, and is executable only by postgres.

CREATE TABLE IF NOT EXISTS public.crm_invoice_email_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL
    REFERENCES public.crm_invoices(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'invoice_sent', 'reminder_due', 'reminder_7', 'reminder_14', 'receipt'
  )),
  reference text NOT NULL DEFAULT '',
  recipient text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  detail text NOT NULL DEFAULT '' CHECK (char_length(detail) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, kind, reference)
);

CREATE INDEX IF NOT EXISTS crm_invoice_email_events_invoice_idx
  ON public.crm_invoice_email_events (invoice_id, kind);
CREATE INDEX IF NOT EXISTS crm_invoice_email_events_company_idx
  ON public.crm_invoice_email_events (company_id);

ALTER TABLE public.crm_invoice_email_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_invoice_email_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_invoice_email_events FROM PUBLIC, anon;
GRANT SELECT ON public.crm_invoice_email_events TO authenticated;
GRANT ALL ON public.crm_invoice_email_events TO service_role;

DROP POLICY IF EXISTS "Company members read invoice email events"
  ON public.crm_invoice_email_events;
CREATE POLICY "Company members read invoice email events"
  ON public.crm_invoice_email_events FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

CREATE OR REPLACE FUNCTION public.invoice_email_work_pending()
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public
AS $$
  WITH today AS (
    SELECT (now() AT TIME ZONE 'America/New_York')::date AS d
  )
  SELECT
    EXISTS (
      SELECT 1
      FROM public.crm_invoices inv, today
      WHERE inv.status = 'issued'
        AND inv.customer_email <> ''
        AND inv.paid_cents < inv.total_cents
        AND inv.due_date <= today.d
        AND (
          NOT EXISTS (
            SELECT 1 FROM public.crm_invoice_email_events e
            WHERE e.invoice_id = inv.id AND e.kind = 'reminder_due'
          )
          OR (
            inv.due_date + 7 <= today.d
            AND NOT EXISTS (
              SELECT 1 FROM public.crm_invoice_email_events e
              WHERE e.invoice_id = inv.id AND e.kind = 'reminder_7'
            )
          )
          OR (
            inv.due_date + 14 <= today.d
            AND NOT EXISTS (
              SELECT 1 FROM public.crm_invoice_email_events e
              WHERE e.invoice_id = inv.id AND e.kind = 'reminder_14'
            )
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.invoice_payments p
      JOIN public.crm_invoices inv ON inv.id = p.invoice_id
      WHERE inv.customer_email <> ''
        AND p.received_at >= now() - interval '2 days'
        AND NOT EXISTS (
          SELECT 1 FROM public.crm_invoice_email_events e
          WHERE e.invoice_id = p.invoice_id
            AND e.kind = 'receipt'
            AND e.reference = p.id::text
        )
    );
$$;

COMMENT ON FUNCTION public.invoice_email_work_pending() IS
  'Cheap in-Postgres mirror of the invoice email tick''s due rules (reminder stages due/+7/+14 without an event row; payments from the last 2 days without a receipt row). The invoice-email-tick pg_cron job only POSTs the app when this returns true, so idle minutes never invoke the app.';

REVOKE ALL ON FUNCTION public.invoice_email_work_pending() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_email_work_pending() TO postgres;

COMMENT ON TABLE public.crm_invoice_email_events IS
  'Log and dedupe memory for automated invoice email (migration 0104): invoice sends, due/+7/+14 reminders and payment receipts, each attempted once per its unique (invoice, kind, reference).';

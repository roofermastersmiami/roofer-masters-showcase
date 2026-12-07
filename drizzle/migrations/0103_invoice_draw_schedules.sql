-- Invoice draw schedules (migration 0103).
--
-- Why: until now an invoice could ask for exactly two payments — a
-- deposit (deposit_cents) and the final balance. Roofing runs on
-- milestones: deposit / materials delivered / dry-in / final. The
-- own-payment-processing plan (Dec 4, 2026) lists draw schedules as
-- invoicing-layer work that pays off on every rail, and phase 2 of
-- the payment build (approved Dec 7, 2026) builds them on top of
-- the provider layer (0102).
--
-- What this adds:
--   crm_invoice_installments — the schedule itself. One row per
--   draw: position, the owner's own name for the draw, its percent
--   of the invoice total, the amount in cents (computed once, when
--   the schedule is set, from the invoice's locked total — the last
--   draw absorbs rounding so the rows always sum exactly to the
--   total), an optional due date, and paid_cents as payments are
--   allocated. Status (due / partial / paid / overdue) is derived
--   from paid_cents vs amount_cents and the due date — never stored,
--   so it can never disagree with the money.
--
--   invoice_checkouts.installment_id — which draw a checkout is
--   collecting, when it is collecting one.
--
-- How the money moves (all in the replaced RPCs below, each a
-- faithful copy of its 0057/0058 body plus the installment step):
--   set_invoice_installments (new) — an accounting member of the
--     invoice's company sets/replaces the schedule. Only while the
--     invoice has taken no money (paid_cents = 0) and has no pending
--     checkout: a schedule is a promise about future payments, and
--     rewriting it after money landed would corrupt the allocation.
--     Percents must sum to 100.
--   reserve_invoice_checkout — gains kind 'installment': the charge
--     is the currently-due draw (earliest by position that is not
--     fully paid) and its remaining amount, and the checkout row
--     records which draw it is for. 'deposit'/'balance' behavior is
--     byte-for-byte the 0058 behavior; an invoice with no schedule
--     cannot reserve an installment checkout.
--   settle_invoice_checkout — after recording the payment and
--     updating the invoice, a checkout that names a draw adds the
--     amount to that draw's paid_cents (same invoice, same company,
--     or the settlement raises).
--   record_invoice_payment — a manual payment is allocated to the
--     schedule oldest-first (FIFO) after the invoice update, so a
--     check handed over on site fills the deposit draw before the
--     materials draw. Invoices without a schedule are untouched by
--     the loop, exactly as before.
--
-- Existing deposit+balance invoices keep working unchanged: no
-- schedule rows exist for them, every new branch is inert, and
-- deposit_cents keeps its meaning. The owner UI offers the
-- installment checkout only when a schedule exists.
--
-- tenant-audit: reviewed — installments are company-scoped like
-- every money table: members of the row's company may read them
-- (is_crm_company_member); all writes flow through the SECURITY
-- DEFINER RPCs below, which lock the invoice row, derive company_id
-- from it (never from the caller), check accounting membership for
-- caller-driven actions, and keep settlement service_role-only.

CREATE TABLE IF NOT EXISTS public.crm_invoice_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL
    REFERENCES public.crm_invoices(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 1 AND position <= 12),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  percent numeric NOT NULL CHECK (percent > 0 AND percent <= 100),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  paid_cents bigint NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  due_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, position),
  CHECK (paid_cents <= amount_cents)
);

CREATE INDEX IF NOT EXISTS crm_invoice_installments_invoice_idx
  ON public.crm_invoice_installments (invoice_id, position);
CREATE INDEX IF NOT EXISTS crm_invoice_installments_company_idx
  ON public.crm_invoice_installments (company_id);

ALTER TABLE public.crm_invoice_installments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_invoice_installments FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_invoice_installments FROM PUBLIC, anon;
GRANT SELECT ON public.crm_invoice_installments TO authenticated;
GRANT ALL ON public.crm_invoice_installments TO service_role;

DROP POLICY IF EXISTS "Company members read invoice installments"
  ON public.crm_invoice_installments;
CREATE POLICY "Company members read invoice installments"
  ON public.crm_invoice_installments FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP TRIGGER IF EXISTS crm_invoice_installments_updated_at
  ON public.crm_invoice_installments;
CREATE TRIGGER crm_invoice_installments_updated_at
  BEFORE UPDATE ON public.crm_invoice_installments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.invoice_checkouts
  ADD COLUMN IF NOT EXISTS installment_id uuid
  REFERENCES public.crm_invoice_installments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS invoice_checkouts_installment_idx
  ON public.invoice_checkouts (installment_id);

-- ---------------------------------------------------------------------------
-- Set / replace an invoice's draw schedule.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_invoice_installments(
  p_invoice_id uuid, p_installments jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  inv public.crm_invoices%ROWTYPE;
  item jsonb;
  pos integer := 0;
  total_percent numeric := 0;
  running bigint := 0;
  computed bigint;
  result jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_installments IS NULL OR jsonb_typeof(p_installments) <> 'array'
     OR jsonb_array_length(p_installments) < 1
     OR jsonb_array_length(p_installments) > 12 THEN
    RAISE EXCEPTION 'A draw schedule needs between 1 and 12 installments';
  END IF;
  SELECT * INTO inv FROM public.crm_invoices
  WHERE id = p_invoice_id FOR UPDATE;
  IF inv.id IS NULL OR inv.company_id IS NULL OR inv.status = 'void' THEN
    RAISE EXCEPTION 'Invoice unavailable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.user_id = auth.uid()
      AND m.company_id = inv.company_id
      AND m.role IN ('owner','admin','accounting')
  ) THEN RAISE EXCEPTION 'Accounting access required for this company'; END IF;
  IF inv.paid_cents <> 0 THEN
    RAISE EXCEPTION 'The schedule cannot change after a payment is recorded';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.invoice_checkouts c
    WHERE c.invoice_id = inv.id AND c.company_id = inv.company_id AND c.status = 'pending'
  ) THEN RAISE EXCEPTION 'Cancel pending checkout first'; END IF;

  FOR item IN SELECT * FROM jsonb_array_elements(p_installments) LOOP
    IF coalesce(char_length(btrim(item->>'name')), 0) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'Every installment needs a name of 1 to 120 characters';
    END IF;
    IF (item->>'percent') IS NULL
       OR (item->>'percent')::numeric <= 0 OR (item->>'percent')::numeric > 100 THEN
      RAISE EXCEPTION 'Every installment percent must be above 0 and at most 100';
    END IF;
    total_percent := total_percent + (item->>'percent')::numeric;
  END LOOP;
  IF abs(total_percent - 100) > 0.01 THEN
    RAISE EXCEPTION 'Installment percents must add up to 100';
  END IF;

  DELETE FROM public.crm_invoice_installments
  WHERE invoice_id = inv.id AND company_id = inv.company_id;

  FOR item IN SELECT * FROM jsonb_array_elements(p_installments) LOOP
    pos := pos + 1;
    IF pos = jsonb_array_length(p_installments) THEN
      -- The last draw absorbs rounding: rows always sum to the total.
      computed := inv.total_cents - running;
    ELSE
      computed := round(inv.total_cents * (item->>'percent')::numeric / 100)::bigint;
      running := running + computed;
    END IF;
    INSERT INTO public.crm_invoice_installments(
      company_id, invoice_id, position, name, percent, amount_cents, due_date
    ) VALUES (
      inv.company_id, inv.id, pos, btrim(item->>'name'),
      (item->>'percent')::numeric, computed,
      CASE WHEN item->>'due_date' ~ '^\d{4}-\d{2}-\d{2}$'
           THEN (item->>'due_date')::date END
    );
    result := result || jsonb_build_object(
      'position', pos, 'name', btrim(item->>'name'),
      'percent', (item->>'percent')::numeric, 'amount_cents', computed
    );
  END LOOP;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.set_invoice_installments(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_invoice_installments(uuid, jsonb) TO authenticated;

COMMENT ON FUNCTION public.set_invoice_installments(uuid, jsonb) IS
  'Sets an invoice''s draw schedule for accounting members of the invoice company; only before any payment; percents must sum to 100; the last draw absorbs rounding.';

-- ---------------------------------------------------------------------------
-- reserve_invoice_checkout: 0058 body + the 'installment' kind.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserve_invoice_checkout(
  p_token uuid, p_environment text, p_kind text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  inv public.crm_invoices%ROWTYPE;
  charge bigint;
  checkout_id uuid;
  due public.crm_invoice_installments%ROWTYPE;
BEGIN
  SELECT * INTO inv FROM public.crm_invoices
  WHERE token = p_token AND status = 'issued'
    AND environment = p_environment AND expires_at > now()
  FOR UPDATE;
  IF inv.id IS NULL OR inv.company_id IS NULL
     OR p_kind NOT IN ('deposit','balance','installment') THEN
    RAISE EXCEPTION 'Invoice unavailable';
  END IF;
  IF p_kind = 'deposit' THEN
    charge := greatest(0, least(inv.deposit_cents - inv.paid_cents, inv.total_cents - inv.paid_cents));
  ELSIF p_kind = 'balance' THEN
    charge := inv.total_cents - inv.paid_cents;
  ELSE
    SELECT * INTO due FROM public.crm_invoice_installments
    WHERE invoice_id = inv.id AND company_id = inv.company_id
      AND paid_cents < amount_cents
    ORDER BY position ASC
    LIMIT 1;
    IF due.id IS NULL THEN
      RAISE EXCEPTION 'There is no unpaid installment on this invoice';
    END IF;
    charge := due.amount_cents - due.paid_cents;
  END IF;
  IF charge < 50 THEN RAISE EXCEPTION 'There is no payable balance of at least $0.50'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.invoice_checkouts
    WHERE invoice_id = inv.id AND company_id = inv.company_id AND status = 'pending'
  ) THEN RAISE EXCEPTION 'An online payment is already pending'; END IF;
  INSERT INTO public.invoice_checkouts(company_id, invoice_id, environment, amount_cents, installment_id)
  VALUES (inv.company_id, inv.id, p_environment, charge,
          CASE WHEN p_kind = 'installment' THEN due.id END)
  RETURNING id INTO checkout_id;
  RETURN jsonb_build_object('id', checkout_id, 'amount', charge);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_invoice_checkout(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_invoice_checkout(uuid,text,text) TO service_role;
COMMENT ON FUNCTION public.reserve_invoice_checkout(uuid,text,text) IS
  'Reserves public invoice checkout by capability token; checkout inherits company_id from locked invoice. Kind installment charges the currently-due draw and records it on the checkout.';

-- ---------------------------------------------------------------------------
-- settle_invoice_checkout: 0057 body + installment allocation.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.settle_invoice_checkout(
  p_session_id text, p_environment text, p_amount_cents bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  checkout public.invoice_checkouts%ROWTYPE;
  inv public.crm_invoices%ROWTYPE;
  updated integer;
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted payment service required';
  END IF;
  SELECT * INTO checkout FROM public.invoice_checkouts
  WHERE session_id = p_session_id AND environment = p_environment
  FOR UPDATE;
  IF checkout.id IS NULL OR checkout.company_id IS NULL THEN
    RAISE EXCEPTION 'Checkout not found';
  END IF;
  SELECT * INTO inv FROM public.crm_invoices
  WHERE id = checkout.invoice_id AND company_id = checkout.company_id
  FOR UPDATE;
  IF inv.id IS NULL OR inv.company_id IS DISTINCT FROM checkout.company_id THEN
    RAISE EXCEPTION 'Checkout invoice company mismatch';
  END IF;
  IF checkout.status = 'paid' THEN RETURN true; END IF;
  IF inv.status <> 'issued' OR inv.environment <> p_environment
     OR checkout.amount_cents <> p_amount_cents OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Payment mismatch';
  END IF;
  IF p_amount_cents > inv.total_cents - inv.paid_cents THEN
    RAISE EXCEPTION 'Payment exceeds balance; review required';
  END IF;
  INSERT INTO public.invoice_payments(
    company_id, invoice_id, amount_cents, method, reference, provider_event_id, environment
  ) VALUES (
    inv.company_id, inv.id, p_amount_cents, 'stripe', p_session_id, p_session_id, p_environment
  );
  UPDATE public.crm_invoices SET paid_cents = paid_cents + p_amount_cents
  WHERE id = inv.id AND company_id = inv.company_id;
  IF checkout.installment_id IS NOT NULL THEN
    UPDATE public.crm_invoice_installments
    SET paid_cents = paid_cents + p_amount_cents
    WHERE id = checkout.installment_id
      AND invoice_id = inv.id AND company_id = inv.company_id
      AND paid_cents + p_amount_cents <= amount_cents;
    GET DIAGNOSTICS updated = ROW_COUNT;
    IF updated <> 1 THEN
      RAISE EXCEPTION 'Installment allocation mismatch; review required';
    END IF;
  END IF;
  UPDATE public.invoice_checkouts SET status = 'paid'
  WHERE id = checkout.id AND company_id = inv.company_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.settle_invoice_checkout(text,text,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_invoice_checkout(text,text,bigint) TO service_role;
COMMENT ON FUNCTION public.settle_invoice_checkout(text,text,bigint) IS
  'Trusted webhook-only settlement; checkout and invoice company must match; payment inherits invoice company; a checkout naming a draw allocates the amount to that draw.';

-- ---------------------------------------------------------------------------
-- record_invoice_payment: 0057 body + FIFO installment allocation.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_invoice_payment(
  p_invoice_id uuid, p_amount_cents bigint, p_method text,
  p_reference text, p_received_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  inv public.crm_invoices%ROWTYPE;
  payment_id uuid;
  remaining bigint;
  applied bigint;
  inst public.crm_invoice_installments%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_method NOT IN ('cash','check','bank_transfer','card_external')
     OR p_amount_cents IS NULL OR p_amount_cents <= 0 OR p_received_at IS NULL THEN
    RAISE EXCEPTION 'Invalid payment';
  END IF;
  SELECT * INTO inv FROM public.crm_invoices
  WHERE id = p_invoice_id FOR UPDATE;
  IF inv.id IS NULL OR inv.company_id IS NULL OR inv.status <> 'issued' THEN
    RAISE EXCEPTION 'Issue the invoice before recording a payment';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.crm_company_memberships m
    WHERE m.user_id = auth.uid()
      AND m.company_id = inv.company_id
      AND m.role IN ('owner','admin','accounting')
  ) THEN RAISE EXCEPTION 'Accounting access required for this company'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.invoice_checkouts c
    WHERE c.invoice_id = inv.id AND c.company_id = inv.company_id AND c.status = 'pending'
  ) THEN RAISE EXCEPTION 'An online payment is pending; wait for completion or cancel checkout first'; END IF;
  IF p_amount_cents > inv.total_cents - inv.paid_cents THEN
    RAISE EXCEPTION 'Payment exceeds outstanding balance';
  END IF;
  INSERT INTO public.invoice_payments(
    company_id, invoice_id, amount_cents, method, reference, received_at, environment
  ) VALUES (
    inv.company_id, inv.id, p_amount_cents, p_method, left(p_reference,200),
    p_received_at, inv.environment
  ) RETURNING id INTO payment_id;
  UPDATE public.crm_invoices SET paid_cents = paid_cents + p_amount_cents
  WHERE id = inv.id AND company_id = inv.company_id;
  -- Allocate oldest-first across the draw schedule. An invoice with
  -- no schedule has no rows to visit: behavior is exactly as before.
  remaining := p_amount_cents;
  FOR inst IN
    SELECT * FROM public.crm_invoice_installments
    WHERE invoice_id = inv.id AND company_id = inv.company_id
      AND paid_cents < amount_cents
    ORDER BY position ASC
  LOOP
    EXIT WHEN remaining <= 0;
    applied := least(inst.amount_cents - inst.paid_cents, remaining);
    UPDATE public.crm_invoice_installments
    SET paid_cents = paid_cents + applied
    WHERE id = inst.id;
    remaining := remaining - applied;
  END LOOP;
  RETURN payment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_invoice_payment(uuid,bigint,text,text,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_invoice_payment(uuid,bigint,text,text,timestamptz) TO authenticated;
COMMENT ON FUNCTION public.record_invoice_payment(uuid,bigint,text,text,timestamptz) IS
  'Records a manual payment only for accounting members of the invoice company; payment inherits invoice company; the amount is allocated oldest-first across the invoice''s draw schedule when one exists.';

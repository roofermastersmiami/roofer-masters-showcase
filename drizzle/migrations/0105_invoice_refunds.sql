-- 0105: refunds behind the payment-provider layer.
--
-- tenant-audit: reviewed — invoice_refunds is company-owned data
-- (company_id FK + member-read RLS like every crm_* table; writes
-- only through the service_role RPCs below, which derive the
-- company from the payment's invoice under row locks). The RPCs
-- are the ledger's single refund path: the refund server function
-- (after the provider confirms) and the Stripe webhook's
-- charge.refunded handler both go through them, and the
-- provider_refund_id unique index plus the apply function's
-- existing-row return make provider retries and duplicate webhook
-- deliveries no-ops.
--
-- A refund is recorded first (pending/succeeded/failed exactly as
-- the provider reported it); the money movement onto the invoice
-- happens only in finalize_invoice_refund, which transitions a
-- pending refund to succeeded exactly once: paid_cents comes down
-- and draw-schedule coverage is released from the LAST filled draw
-- backwards (the reverse of the 0103 fill order).

CREATE TABLE IF NOT EXISTS public.invoice_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES public.crm_invoices(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL REFERENCES public.invoice_payments(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('stripe', 'gocardless')),
  provider_refund_id text,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invoice_refunds_provider_refund_uidx
  ON public.invoice_refunds (provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS invoice_refunds_payment_idx
  ON public.invoice_refunds (payment_id, created_at);
CREATE INDEX IF NOT EXISTS invoice_refunds_invoice_idx
  ON public.invoice_refunds (invoice_id, created_at);

ALTER TABLE public.invoice_refunds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Company members can read invoice refunds" ON public.invoice_refunds;
CREATE POLICY "Company members can read invoice refunds"
  ON public.invoice_refunds FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

GRANT SELECT ON public.invoice_refunds TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoice_refunds TO service_role;

-- Record a refund exactly as the provider reported it. Idempotent
-- on the provider refund id: a retry returns the existing row
-- instead of double-recording. The over-refund guard counts
-- pending + succeeded refunds, so two in-flight refunds cannot
-- together exceed the payment.
CREATE OR REPLACE FUNCTION public.apply_invoice_refund(
  p_payment_id uuid,
  p_provider text,
  p_provider_refund_id text,
  p_amount_cents bigint,
  p_reason text,
  p_status text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment public.invoice_payments%ROWTYPE;
  v_invoice public.crm_invoices%ROWTYPE;
  v_existing uuid;
  v_refunded bigint;
  v_id uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Refund amount must be positive';
  END IF;
  IF p_status NOT IN ('pending', 'succeeded', 'failed') THEN
    RAISE EXCEPTION 'Invalid refund status';
  END IF;

  SELECT * INTO v_payment FROM public.invoice_payments
  WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found';
  END IF;
  SELECT * INTO v_invoice FROM public.crm_invoices
  WHERE id = v_payment.invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found';
  END IF;

  IF p_provider_refund_id IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.invoice_refunds
    WHERE provider_refund_id = p_provider_refund_id;
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_refunded
  FROM public.invoice_refunds
  WHERE payment_id = p_payment_id AND status IN ('pending', 'succeeded');
  IF v_refunded + p_amount_cents > v_payment.amount_cents THEN
    RAISE EXCEPTION 'Refund exceeds the payment amount';
  END IF;

  INSERT INTO public.invoice_refunds (
    company_id, invoice_id, payment_id, provider,
    provider_refund_id, amount_cents, status, reason
  ) VALUES (
    v_invoice.company_id, v_invoice.id, v_payment.id, p_provider,
    p_provider_refund_id, p_amount_cents, p_status, COALESCE(p_reason, '')
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- The one place refund money lands on the ledger: pending ->
-- succeeded, exactly once. Returns true when this call performed
-- the transition.
CREATE OR REPLACE FUNCTION public.finalize_invoice_refund(p_provider_refund_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund public.invoice_refunds%ROWTYPE;
  v_remaining bigint;
  v_draw public.crm_invoice_installments%ROWTYPE;
  v_take bigint;
BEGIN
  IF p_provider_refund_id IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO v_refund FROM public.invoice_refunds
  WHERE provider_refund_id = p_provider_refund_id FOR UPDATE;
  IF NOT FOUND OR v_refund.status <> 'pending' THEN
    RETURN false;
  END IF;

  UPDATE public.crm_invoices
  SET paid_cents = paid_cents - v_refund.amount_cents, updated_at = now()
  WHERE id = v_refund.invoice_id AND paid_cents >= v_refund.amount_cents;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice paid balance cannot cover this refund';
  END IF;

  -- Release draw coverage from the last filled draw backwards.
  v_remaining := v_refund.amount_cents;
  FOR v_draw IN
    SELECT * FROM public.crm_invoice_installments
    WHERE invoice_id = v_refund.invoice_id AND paid_cents > 0
    ORDER BY position DESC
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_draw.paid_cents, v_remaining);
    UPDATE public.crm_invoice_installments
    SET paid_cents = paid_cents - v_take, updated_at = now()
    WHERE id = v_draw.id;
    v_remaining := v_remaining - v_take;
  END LOOP;

  UPDATE public.invoice_refunds
  SET status = 'succeeded', updated_at = now()
  WHERE id = v_refund.id;
  RETURN true;
END;
$$;

-- A pending refund the provider reports as failed: status only,
-- the ledger never moved for it.
CREATE OR REPLACE FUNCTION public.fail_invoice_refund(p_provider_refund_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated integer;
BEGIN
  IF p_provider_refund_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.invoice_refunds
  SET status = 'failed', updated_at = now()
  WHERE provider_refund_id = p_provider_refund_id AND status = 'pending';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_invoice_refund(uuid, text, text, bigint, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_invoice_refund(text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_invoice_refund(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_invoice_refund(uuid, text, text, bigint, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_invoice_refund(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_invoice_refund(text) TO service_role;

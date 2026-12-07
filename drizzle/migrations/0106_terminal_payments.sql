-- 0106: tap-to-pay (Terminal) payment recording.
--
-- tenant-audit: reviewed — record_terminal_payment is
-- service_role-only and is called only after the caller (the
-- collect-in-person server function or the verified Stripe
-- webhook) has confirmed the PaymentIntent with Stripe itself:
-- status succeeded, USD, and the amount taken from Stripe's own
-- amount_received, never from a client. The function locks the
-- invoice, requires it issued and in the stated environment, caps
-- the amount at the outstanding balance, and is idempotent on the
-- PaymentIntent id (invoice_payments.provider_event_id is unique),
-- so a webhook redelivery or an owner re-entering the same payment
-- can never double-record it. Unlike record_invoice_payment it
-- does NOT refuse while an online checkout is pending: the tap
-- already happened in the real world, and stranding collected
-- money behind a stale checkout would be worse; the balance cap
-- still applies.
--
-- The payment lands exactly like any other: paid_cents up, and the
-- amount allocated oldest-first across the draw schedule
-- (migration 0103), so a tap at dry-in fills the dry-in draw.

CREATE OR REPLACE FUNCTION public.record_terminal_payment(
  p_invoice_id uuid,
  p_payment_intent_id text,
  p_amount_cents bigint,
  p_environment text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inv public.crm_invoices%ROWTYPE;
  existing uuid;
  payment_id uuid;
  remaining bigint;
  inst public.crm_invoice_installments%ROWTYPE;
  applied bigint;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0
     OR p_payment_intent_id IS NULL OR length(p_payment_intent_id) = 0 THEN
    RAISE EXCEPTION 'Invalid terminal payment';
  END IF;
  SELECT * INTO inv FROM public.crm_invoices
  WHERE id = p_invoice_id FOR UPDATE;
  IF inv.id IS NULL OR inv.company_id IS NULL OR inv.status <> 'issued' THEN
    RAISE EXCEPTION 'Issue the invoice before recording a payment';
  END IF;
  IF inv.environment <> p_environment THEN
    RAISE EXCEPTION 'Payment environment mismatch';
  END IF;

  SELECT id INTO existing FROM public.invoice_payments
  WHERE provider_event_id = p_payment_intent_id;
  IF existing IS NOT NULL THEN
    RETURN existing;
  END IF;

  IF p_amount_cents > inv.total_cents - inv.paid_cents THEN
    RAISE EXCEPTION 'Payment exceeds outstanding balance';
  END IF;

  INSERT INTO public.invoice_payments(
    company_id, invoice_id, amount_cents, method, reference,
    provider_event_id, environment
  ) VALUES (
    inv.company_id, inv.id, p_amount_cents, 'stripe', 'Tap to Pay',
    p_payment_intent_id, inv.environment
  ) RETURNING id INTO payment_id;

  UPDATE public.crm_invoices SET paid_cents = paid_cents + p_amount_cents
  WHERE id = inv.id AND company_id = inv.company_id;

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

REVOKE ALL ON FUNCTION public.record_terminal_payment(uuid, text, bigint, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_terminal_payment(uuid, text, bigint, text)
  TO service_role;
COMMENT ON FUNCTION public.record_terminal_payment(uuid, text, bigint, text) IS
  'Records a provider-confirmed Terminal (tap-to-pay) payment: service_role only, idempotent on the PaymentIntent id, environment-checked, allocated oldest-first across the draw schedule.';

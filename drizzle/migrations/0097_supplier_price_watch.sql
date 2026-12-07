-- Supplier price watch (CRM improvement #8, migration 0097).
--
-- Fredy's wording: "Your materials catalog has prices you flagged as
-- 'check against the invoice' (11 of them). The CRM watches those
-- items and flags when a saved price looks stale or a cheaper source
-- appears, so estimates never quietly run on old numbers."
--
-- What this migration adds, honestly scoped:
--
--   * roof_cost_catalog.price_verified_at — when the owner last
--     checked this item's price against a supplier invoice. NULL
--     means never checked: the "needs verification" state. Existing
--     rows start NULL on purpose — nothing is pre-marked verified,
--     and no item is matched to Fredy's planning-default list by
--     name; the owner marks items as he checks them.
--
--   * roof_cost_catalog_price_history — one dated row per recorded
--     price for a catalog item: the price, a supplier / source note,
--     and who entered it. The current price of an item is its latest
--     history entry when one exists, and the catalog row's own
--     unit_cents otherwise (the derivation lives in
--     src/lib/price-watch.ts and is pinned by tests).
--
--   * record_catalog_price(...) — the one write path for a price
--     check: it appends the history row AND moves the catalog row's
--     unit_cents in the same transaction, so the history can never
--     drift from the price every existing flow reads, and optionally
--     stamps price_verified_at when the owner says the new price was
--     checked against an invoice. Estimates and proposals snapshot
--     their lines at creation and are never repriced by this — the
--     watch only ever moves the catalog's current price forward.
--
-- There is deliberately NO supplier integration, NO scraping of
-- supplier sites and NO invented "live" price feed: every history
-- row is a price the owner recorded from a real invoice or quote.
-- A "cheaper source" surfaces the honest way — the owner records the
-- cheaper supplier's price as a new entry (with that supplier as the
-- source note) and the watch flags the downward move.
--
-- Tenancy: roof_cost_catalog is platform reference data with no
-- company_id (it is excluded from the per-company export for exactly
-- that reason) and has always been gated to the owner ('admin' role)
-- by its own RLS policy. The history table and the RPC use the same
-- gate, so price history is visible to exactly the people who can
-- already see and change catalog prices — no one else, and no other
-- company's data exists in these tables to leak.
--
-- tenant-audit: reviewed — the history table's only policy is the
-- catalog's own has_role(auth.uid(), 'admin') gate (USING + WITH
-- CHECK), and record_catalog_price re-checks that role inside the
-- function before writing; the function touches only the caller's
-- catalog item row and its own history rows, takes no company or
-- user identifier from its arguments (entered_by is auth.uid()),
-- and is not executable by anon.

ALTER TABLE public.roof_cost_catalog
  ADD COLUMN IF NOT EXISTS price_verified_at timestamptz;

COMMENT ON COLUMN public.roof_cost_catalog.price_verified_at IS
  'When the owner last checked this price against a supplier invoice (CRM improvement #8). NULL = never checked — the price is a planning default that still needs verification.';

CREATE TABLE IF NOT EXISTS public.roof_cost_catalog_price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  catalog_item_id uuid NOT NULL REFERENCES public.roof_cost_catalog(id) ON DELETE CASCADE,
  unit_cents bigint NOT NULL CHECK (unit_cents >= 0),
  source text NOT NULL DEFAULT '',
  entered_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS roof_cost_catalog_price_history_item_idx
  ON public.roof_cost_catalog_price_history (catalog_item_id, recorded_at DESC);

COMMENT ON TABLE public.roof_cost_catalog_price_history IS
  'Dated supplier price entries per catalog item (CRM improvement #8): price, supplier/source note, who entered it. Every row was recorded by the owner from a real invoice or quote — there is no supplier feed behind this table. The latest entry is the item''s current price.';
COMMENT ON COLUMN public.roof_cost_catalog_price_history.source IS
  'Supplier / source note for this entry (e.g. the supplier name or "invoice 12/02"). Free text, may be empty.';
COMMENT ON COLUMN public.roof_cost_catalog_price_history.entered_by IS
  'The auth user who recorded the entry (auth.uid() at write time, set by record_catalog_price). NULL only for service-role maintenance rows.';

ALTER TABLE public.roof_cost_catalog_price_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.roof_cost_catalog_price_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.roof_cost_catalog_price_history TO authenticated;
GRANT ALL ON TABLE public.roof_cost_catalog_price_history TO service_role;

DROP POLICY IF EXISTS "Owner catalog price history" ON public.roof_cost_catalog_price_history;
CREATE POLICY "Owner catalog price history" ON public.roof_cost_catalog_price_history
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE OR REPLACE FUNCTION public.record_catalog_price(
  p_item_id uuid,
  p_unit_cents bigint,
  p_source text,
  p_mark_verified boolean
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  entry_id uuid;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Owner access required';
  END IF;
  IF p_unit_cents IS NULL OR p_unit_cents < 0 THEN
    RAISE EXCEPTION 'Invalid price';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.roof_cost_catalog WHERE id = p_item_id) THEN
    RAISE EXCEPTION 'Catalog item not found';
  END IF;
  INSERT INTO public.roof_cost_catalog_price_history (catalog_item_id, unit_cents, source, entered_by)
  VALUES (p_item_id, p_unit_cents, left(coalesce(p_source, ''), 200), auth.uid())
  RETURNING id INTO entry_id;
  UPDATE public.roof_cost_catalog
  SET unit_cents = p_unit_cents,
      price_verified_at = CASE WHEN p_mark_verified THEN now() ELSE price_verified_at END
  WHERE id = p_item_id;
  RETURN entry_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_catalog_price(uuid, bigint, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_catalog_price(uuid, bigint, text, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.record_catalog_price(uuid, bigint, text, boolean) IS
  'Record a supplier price check for a catalog item (CRM improvement #8): appends the dated history entry and moves the catalog current price in one transaction; p_mark_verified also stamps price_verified_at. Owner (admin) role only — re-checked inside the function.';

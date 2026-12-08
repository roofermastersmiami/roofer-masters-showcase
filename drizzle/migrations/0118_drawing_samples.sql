-- Drawing Samples (migration 0118): hand-drawn sample sketches made
-- in the sketch editor's "Draw sample" mode. A sample is the roofer's
-- own freehand/straight-line strokes over the aerial for one
-- measurement (report order + property), each stroke classified with
-- the service edge vocabulary (ridge / hip / valley / eave / rake /
-- step).
--
-- tenant-audit: reviewed — a sample is a SEPARATE artifact from the
-- measured drawing. Nothing in this table references drawing geometry
-- mutably: source_drawing_id only records which revision was on
-- screen when the sample was drawn, and saving or deleting a sample
-- never writes to roof_drawings, roof_report_orders, or any measured
-- surface (the editor's auto-refresh protection for owner hand-edits
-- is untouched — samples live beside the sketch, never inside it).
-- Company members may read their own company's samples
-- (is_crm_company_member); every write goes through role-checked
-- server functions using service_role, with the caller's company
-- resolved from their own membership and the property/report
-- ownership verified server-side before any write. No anon access.
--
-- Strokes are stored as one jsonb array of
-- {id, type, tool, points:[{x,z}, ...]} in drawing feet (plan view),
-- validated by zod in src/lib/drawing-samples.ts before insert; the
-- database only guarantees the array shape and the name bounds.

CREATE TABLE IF NOT EXISTS public.crm_drawing_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  property_id uuid NOT NULL
    REFERENCES public.crm_properties(id) ON DELETE CASCADE,
  report_order_id uuid
    REFERENCES public.roof_report_orders(id) ON DELETE SET NULL,
  source_drawing_id uuid
    REFERENCES public.roof_drawings(id) ON DELETE SET NULL,
  name text NOT NULL
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  strokes jsonb NOT NULL
    CHECK (jsonb_typeof(strokes) = 'array'),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_drawing_samples_report_idx
  ON public.crm_drawing_samples (report_order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS crm_drawing_samples_property_idx
  ON public.crm_drawing_samples (property_id, created_at DESC);

ALTER TABLE public.crm_drawing_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_drawing_samples FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_drawing_samples FROM PUBLIC, anon;
GRANT SELECT ON public.crm_drawing_samples TO authenticated;
GRANT ALL ON public.crm_drawing_samples TO service_role;

DROP POLICY IF EXISTS "Company members read their drawing samples"
  ON public.crm_drawing_samples;
CREATE POLICY "Company members read their drawing samples"
  ON public.crm_drawing_samples FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP TRIGGER IF EXISTS crm_drawing_samples_updated_at
  ON public.crm_drawing_samples;
CREATE TRIGGER crm_drawing_samples_updated_at
  BEFORE UPDATE ON public.crm_drawing_samples
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.crm_drawing_samples IS
  'Hand-drawn sample sketches from the sketch editor Draw-sample mode (migration 0118): classified freehand/segment strokes in drawing feet, stored per measurement (report order + property). A separate artifact — samples never mutate the measured drawing or an owner hand-edited sketch.';

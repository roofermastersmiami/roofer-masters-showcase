-- Plan switching in test (sandbox) mode: Plan & billing lets a
-- company pick Starter / Pro / Scale and run the GoCardless sandbox
-- subscription flow end to end. The flow is asynchronous — the
-- company authorises a mandate on GoCardless's hosted pages and the
-- plan flip lands when the mandate is active (on return, on a status
-- refresh, or on the partner webhook) — so the plan the company
-- picked has to be recorded somewhere durable while the switch is
-- in flight. That record is pending_plan_id on the role (a)
-- platform billing link (migration 0122): set when the switch
-- starts, cleared by the server-side advance step when the flip
-- lands. BILLING_LIVE stays false; the advance step refuses every
-- non-sandbox environment while it is false, so this column can
-- never drive a live charge.
--
-- tenant-audit: reviewed — the column lands on
-- crm_platform_gc_billing, whose existing posture is unchanged:
-- member reads scoped by is_crm_company_member(company_id), all
-- writes service-role only. The value is a plan id referencing the
-- platform catalog (crm_subscription_plans), never tenant data;
-- ON DELETE SET NULL so retiring a plan can never cascade into a
-- company's billing link.

ALTER TABLE public.crm_platform_gc_billing
  ADD COLUMN IF NOT EXISTS pending_plan_id text
    REFERENCES public.crm_subscription_plans(id) ON DELETE SET NULL;

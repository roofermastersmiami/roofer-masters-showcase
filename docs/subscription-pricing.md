# Subscription pricing — decided model

**Status:** Billing is **not live**. Migration 0100 built the plumbing — a
plan catalog (`crm_subscription_plans`), one subscription record per
company, and a Plan & billing page that shows the recorded plan and says, in
plain words, that nobody is being charged. There is no checkout, no payment
method collection and no provider subscription anywhere in the product.

**Prices and packaging were decided by Fredy on Dec 7, 2026** (packaging
model settled the same day): the three prices below, a monthly measurement
allowance per plan with a flat $15 overage, feature gates that push clients
toward Scale, and Scale as the "everything, unlimited" tier. Plan contents
are defined once in `PLAN_CATALOG` (`src/lib/subscription.ts`) and rendered
identically by the public pricing cards and the Plan & billing page.

## What the competitors charge

- **Roofr:** paid plans run **$109–$349/mo**, and measurement reports are
  metered on top (per-report fees from the first roof), so a busy roofer's
  real bill climbs with every roof measured.
- **RoofSnap:** a similar shape — a monthly subscription plus per-report /
  per-user costs once a company grows past the entry tier.

## The model: bundled allowances, one flat overage, an unlimited top

An earlier draft pitched "measurements included, no per-report fees, ever."
Fredy replaced it with a ladder that gives clients a reason to climb:

- Every plan starts each month with a **bundle of measurements** — 5 on
  Starter, 15 on Pro. Past the bundle, extra measurements are a **flat $15
  each** — one clean number, the same on both tiers.
- **Scale doesn't count at all**: unlimited measurements, every feature,
  multiple workspaces, unlimited seats. It is the deliberate magnet tier.
- Feature gates do the pushing: **permitting is Pro and up** (never on
  Starter), and the rest of the one-company machine — draw schedules,
  payments, homeowner portal, storm mode, neighbor marketing — sits on Pro,
  so a growing company feels the ceiling of Starter quickly and honestly.

Against Roofr, the honest contrast is not "no fees" — it is that their
meter runs from the first roof, while ours runs only past a monthly bundle
(and never on Scale), at one flat price the roofer can predict.

## The ladder (seeded prices; contents in `PLAN_CATALOG`)

| Plan    | Price   | For whom        | Measurements                  | Shape                                                                                            |
| ------- | ------- | --------------- | ----------------------------- | ------------------------------------------------------------------------------------------------ |
| Starter | $79/mo  | Solo roofer     | 5/mo included, then $15 each  | Core CRM, 1 workspace, up to 3 seats, **no permitting**                                          |
| Pro     | $149/mo | Growing company | 15/mo included, then $15 each | Everything in Starter + permitting and the full one-company machine, 1 workspace, up to 10 seats |
| Scale   | $249/mo | Multi-crew      | **Unlimited**                 | Everything in Pro + multiple workspaces, unlimited seats, nightly data export                    |

- **Starter at $79** sits visibly under Roofr's $109 entry — the first
  number a prospect compares — while still being a real business price, not
  a free tier that trains people to expect free.
- **Pro at $149 is the default trial plan** (30 days, no card — billing
  isn't live anyway). Most roofing companies have a small office team; Pro
  is where the money is, and $149 is well inside the $109–$349 band
  competitors already proved roofers will pay.
- **Trial limits (decided by Fredy, Dec 7 2026):** the 30-day Pro trial
  includes **3 roof measurements in total** — deliberately tight, so a
  trialist quickly reaches the real choice: subscribe (Pro includes 15
  measurements a month) or pay per measurement ($15 each, the plan
  overage rate). When the trial ends with no plan chosen, creating new
  work pauses; every record stays readable and exportable. Enforced in
  the database by migration 0115 (the cap counts roof_report_orders
  created during the trial; refreshing an existing report never counts).
  One trial per company: a company is created once, with exactly one
  subscription record, and an account that already holds a workspace
  cannot start another. Companies whose trial record carries no end
  date — every company that predates self-serve signup, Roofer Masters
  included — are never capped or paused.
- **Scale at $249** stays under Roofr's $349 top while covering multi-crew
  operations; the unlimited-measurement ceiling is its headline.
- **Annual billing:** offer two months free (pay for 10) when billing turns
  on — it smooths churn without discounting the monthly sticker.

## Enforcement honesty

The allowances, gates and seat/workspace numbers are the plans' **defined
entitlements**. While billing is not live, nothing enforces them: every
company — new signups and Roofer Masters itself — sits on **Pro, trialing,
not being charged**, with full access, and the Plan & billing page says
exactly that. Nothing hard-blocks a measurement today, because there is no
way to collect an overage yet. When billing turns on, enforcement wires to
these same definitions — the catalog in `src/lib/subscription.ts` is the
contract both surfaces already render.

## Still to decide before billing goes live

1. The payment rail — a separate decision (see the own-payment-processing
   plan). Nothing in the current plumbing assumes a provider.
2. Whether the trial stays 30 days on Pro (recommended) or drops to 14.

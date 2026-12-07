# Subscription pricing — recommendation (proposal, not a decision)

**Status:** Billing is **not live**. Migration 0100 builds the plumbing only —
a plan catalog (`crm_subscription_plans`), one subscription record per
company, and a Plan & billing page that shows the recorded plan and says, in
plain words, that nobody is being charged. There is no checkout, no payment
method collection and no provider subscription anywhere in the product.
The prices seeded in the catalog are the proposal below so the page has real
numbers to show. **Fredy picks the final numbers.**

## What the competitors charge

- **Roofr:** paid plans run **$109–$349/mo**, and measurement reports are
  metered on top (per-report fees), so a busy roofer's real bill climbs with
  every roof measured.
- **RoofSnap:** a similar shape — a monthly subscription plus per-report /
  per-user costs once a company grows past the entry tier.

The pattern to beat is not just the sticker price: it is the **per-report
meter**. A roofer who measures 40 roofs a month pays for the subscription
_and_ for every single report.

## Why we can undercut them

Our measurement stack runs on free sources — keyless public LiDAR and aerial
imagery, with the Google Solar referee kept inside its free allowance — so
the marginal cost of one more measurement is close to zero. Roofr and
RoofSnap pay for measurement data and pass that cost through per report; we
don't have that cost to pass through. That lets us make the offer they
structurally can't match at the same price:

> **Every plan includes measurements. No per-report fees, ever.**

That single line is the whole pitch in a side-by-side demo: same roof,
measured automatically, without a meter running.

## Recommended ladder (seeded in the catalog)

| Plan    | Price   | For whom        | Shape                                                                   |
| ------- | ------- | --------------- | ----------------------------------------------------------------------- |
| Starter | $79/mo  | Solo roofer     | Full CRM, measurements included, one workspace, core proposals/invoices |
| Pro     | $149/mo | Growing company | Team seats, permitting, proposal templates, priority measurement queue  |
| Scale   | $249/mo | Multi-crew      | Everything in Pro, more seats, multiple workspaces                      |

- **Starter at $79** sits visibly under Roofr's $109 entry — the first
  number a prospect compares — while still being a real business price, not
  a free tier that trains people to expect free.
- **Pro at $149 is the default trial plan** (30 days, no card — billing
  isn't live anyway). Most roofing companies have a small office team; Pro
  is where the money is, and $149 is well inside the $109–$349 band
  competitors already proved roofers will pay.
- **Scale at $249** stays under Roofr's $349 top while covering multi-crew
  operations; there is headroom to raise it later, and raising a price is
  easier than lowering one.
- **Annual billing:** offer two months free (pay for 10) when billing turns
  on — it smooths churn without discounting the monthly sticker.

## What to decide before billing goes live

1. The three prices above (or Fredy's own numbers) — the catalog rows are
   the only place prices live, so changing them is a one-line update.
2. Seat limits per plan, if any (the recommendation: keep Starter at 3
   seats, Pro at 10, Scale unlimited — simple to explain, hard to game).
3. Whether the trial stays 30 days on Pro (recommended) or drops to 14.
4. The payment rail — that is a separate, later decision (see the
   own-payment-processing plan). Nothing in the current plumbing assumes a
   provider.

Until those are decided and a payment rail is wired deliberately, every
company — new signups and Roofer Masters itself — sits on **Pro, trialing,
not being charged**, and the Plan & billing page says exactly that.

# Mission brief — the roof sketch (for the Antigravity agent)

You are joining an active, long-running engineering effort as a second agent.
Your mission is the single biggest open problem in this product: **the roof
sketch itself** — the drawn diagram in the measurement report — and the
measurement fidelity behind it.

## The product and the bar

This repo powers Roofer Masters CRM. Its roof-detection service
(`services/roof-detection/`, Python) takes a property address and produces a
roof measurement: facet partition from LiDAR, per-class edge totals (ridge,
valley, hip, eave, rake, step, wall), areas, and a drawn sketch that goes into
a client-facing PDF report sold to roofing companies, competing head-to-head
with Roofr and RoofSnap.

The owner's acceptance bar, verbatim in substance: the sketch must be a
**professional drawing — straight lines, corner to corner, every ridge,
valley, hip, eave and rake where it actually belongs, one clean line per
edge, looking like the real roof.** Wiggly or staircase-traced lines are an
automatic reject, on every house, not just the ones under test.

## Where the work stands (refreshed Dec 15, 2026, before first clone)

This branch now contains the rebuild stack through **Stage BF**
(`ee4b67b3`), merged in on top of the original brief — not just the Stage
BC base the first version of this brief described. What changed overnight,
so you do not redo it:

- **Stage BD (bounded verdict, no code):** closing NW60's moat-separated
  border pair seats its ridge (84.5 → 72.2 ft vs the professional 71.2),
  but the naive close decertifies houses through three measured
  couplings. The missing piece was chain-scoped placement.
- **Stage BE (landed, `4e191532`):** the mixed-class seam representation
  defect — this brief's original front #1 — is **done**. The audit lives
  in the CRM TypeScript (`auditDrawingPlacement` in
  `src/lib/roof-geometry.ts`), not the Python service; it now scores each
  stretch of a mixed border on its own terms (sustained one-signed
  vertical-offset segments are not scored against the pair's crease
  line). Miramar's phantom 3.09 m flag now reads an honest 0.496 m.
  **Do not rewrite `auditDrawingPlacement`** — that front is closed.
- **Stage BF (landed, `ee4b67b3`):** chain-scoped placement plus a strict
  placement-acceptance gate for moat closes (a closed pair survives only
  if the shipped rings actually share the placed border).
- **Stages BG/BH (bounded verdicts, no code lands):** NW60's seat itself
  is proven end to end (rings share 18.75 of 20.56 m, ridge books 73.1 ft
  MATCHED) but stays unlanded: shipping it exposes a neighbouring
  junction that is a ~1 m wide curved transition (an apron/ramp between
  the flat and pitched sections), which the seam model cannot honestly
  judge. Modelling transition aprons is Muse's next stage (Stage BI,
  awaiting the owner's go-ahead) — **do not duplicate the NW60 seat or
  the apron work.**

State at Stage BF, measured by the external validation harness (which
lives outside this repo — see Protocol):

- **Certification: 10/10 validation houses pass, in both configurations**
  (default and split-off). The totals pipeline is in good shape.
- **Sketch-match: 0/10.** No house's drawing yet passes a line-by-line
  comparison against the professional reference sketch for that house.
  This is the gap you are here to close.
- Test suite: **525 passed / 0 failed** (Python service). Synthetic
  fixtures: 88/158 verdicts (missed 51 / displaced 7 / merged 12) — do
  not regress these.
- Feature ledger vs professional keys: 49/47 (default), 51/45 (split-off).

## Your assigned front

**Fresh-eyes review of the drawing extraction / emission path** for
sketch fidelity — the original front #2, now your front #1. Anywhere the
shipped drawing can deviate from a clean one-line-per-edge rendering of
the partition (residual staircases, doubled lines, mis-seated junctions,
borders drawn on neither side's geometry), diagnose it to root cause and
implement the smallest general fix.

Work it in this order:

1. **Diagnose before building.** Trace how a partition becomes the drawn
   sketch (service emission in `services/roof-detection/main.py`, then
   the CRM-side conversion/drawing code). Write down, with code
   references, every place the drawing can gain a wiggle, a doubled
   line, or a junction that sits off the concurrence of its incident
   edges — and which of those the existing passes (straight-line
   emission, junction placement, chain-scoped placement) already cover.
2. **Pick the highest-leverage uncovered defect** and prove it exists
   with a failing unit test on synthetic geometry (never fitted to a
   validation house), before fixing it.
3. **Smallest general fix**, gated by the hard rules below. A measured
   bounded verdict ("this cannot be fixed inside the bars, here is the
   evidence") is a respected outcome; forcing a number green is not.

Explicitly not your front: `auditDrawingPlacement` (Stage BE, done),
NW60's seat and the transition-apron model (Muse's Stage BI), and
anything in the closed list below.

## Hard rules (these are the owner's, not suggestions)

- **No house-specific conditionals.** Every mechanism must be general —
  justified by geometry/evidence that would hold on a house you have never
  seen. If a change only helps one validation house, it is wrong.
- **No tuning toward the answer keys.** The professional reference totals
  are not in this repo and you must not try to reconstruct or fit to them.
  Make the geometry right; the scores follow.
- **Bars you must not move:** the 0.30 m per-segment seam bar and the
  0.05 gradient cap stay exactly where they are.
- **Vocabulary:** an offset junction where a tall section steps down is a
  **STEP**; a roof plane ending against a vertical wall is a **WALL**.
  (RoofSnap convention; the owner's ruling.)
- **Scope rule:** patio covers, sheds, additions and separate buildings
  are always separate detachable sections with their own subtotals; the
  quote total is the main house only. Flat sections that are part of the
  house itself stay in the house total.
- Nothing on this branch merges to `main`. Ever. Integration happens only
  through the protocol below.

## Closed / data-bounded — do not chase these

These were investigated to ground and are evidence-bounded, not code bugs:
Heron's missing facets (needs new LiDAR), Maria's wall (no pair geometry
exists), Miramar's fan granularity (the professional's small triangles are
aerial-outline geometry with no LiDAR population at the evidence bars),
Ave148's step total (certified — do not touch), Miramar's (3,11) pair (no
border-layer repair exists), NW60's island/unassigned territory
(data-bounded), NW60's (2,3) transition apron judged as a seam (it is a
ramp, not a seam — no audit exemption fitted to it; the apron model is
Stage BI's, not yours).

## Protocol — how we work together

- Work **only** on this branch: `antigravity/sketch-attack`.
- Commit small, working increments with honest messages that say what was
  measured, not just what was changed.
- Before every push, run the in-repo suite
  (`services/roof-detection/tests`) — the 525/0 baseline must stay green,
  plus your new tests.
- Muse (the other agent) pulls this branch and runs the full external
  validation you cannot run from here: 10-house batches in both
  configurations, the feature ledger, the synthetic set, and the
  line-by-line sketch-match check. Verdicts come back as: what passed,
  what moved, what regressed — per house, per class.
- A change joins the main rebuild stack only after it passes those gates
  with zero unexplained movement on the other houses. Expect iteration;
  a bounded, measured "this cannot be done inside the bars, and here is
  the evidence" is a respected outcome in this project — forcing a number
  green is not.

## First steps

1. Read `services/roof-detection/README.md` and get the service and its
   test suite running locally (525 passed / 0 failed is the baseline).
2. Read the emission path in `main.py` (it is a large single-file
   service) and the CRM drawing conversion; map partition → shipped
   sketch, and note where the existing straightening/placement passes
   engage and where they stand down.
3. Open your first commit with your diagnosis: the uncovered
   drawing-fidelity defects you found, ranked, and the smallest fix you
   intend to build first — before building it.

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

## Where the work stands (this branch's base commit)

The base of this branch (`bcecfb48`, "Stage BC") is the current head of a
75-stage rebuild. State at that commit, measured by the external validation
harness (which lives outside this repo — see Protocol):

- **Certification: 10/10 validation houses pass, in both configurations**
  (default and split-off). The totals pipeline is in good shape.
- **Sketch-match: 0/10.** No house's drawing yet passes a line-by-line
  comparison against the professional reference sketch for that house.
  This is the gap you are here to close.
- Test suite: 522 passed / 0 failed. Synthetic fixtures: 88/158 verdicts
  (missed 51 / displaced 7 / merged 12) — do not regress these.
- Feature ledger vs professional keys: 49/47 (default), 51/45 (split-off).

## Your assigned front

A parallel effort (Muse's stage chain) is currently working NW60's
ridge seating (a moat-separated border pair in the placement pass). Do not
duplicate that item. Your front, in order:

1. **Mixed-class seam representation in the audit/scoring layer.** Known
   defect, measured on the "Miramar" house: one physical border can carry
   two seam classes along its length (e.g. a valley stretch and a step
   staircase). The seam machinery is per-pair, so the audit scores the
   whole border against a single line — producing a worst-flag of ~3.09 m
   that decomposes into ~2.0–2.57 m of representation artifact over a real
   ~0.42–0.80 m placement residual. Fix the representation: score each
   class stretch against its own line. The tiling itself is load-bearing
   and must not be merged away (a merge was tried and rejected with
   measured costs: certification lost, step total 34.3 → 21.3 ft).
2. **Fresh-eyes review of the drawing extraction / emission path** for
   sketch fidelity: anywhere the shipped drawing can deviate from a clean
   one-line-per-edge rendering of the partition (residual staircases,
   doubled lines, mis-seated junctions), diagnose it to root cause and
   implement the smallest general fix.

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
(data-bounded).

## Protocol — how we work together

- Work **only** on this branch: `antigravity/sketch-attack`.
- Commit small, working increments with honest messages that say what was
  measured, not just what was changed.
- Before every push, run the in-repo suite
  (`services/roof-detection/tests`) — the 522/0 baseline must stay green,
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
   test suite running locally.
2. Read the emission and audit code paths in `main.py` (it is a large
   single-file service) and `certification.py`; find where per-pair seam
   scoring happens and confirm the mixed-class representation defect from
   the code.
3. Open your first commit with your diagnosis of the seam-representation
   problem and the smallest fix you intend to build, before building it.

# Gutters and downspouts — proposed rule v1 (owner approval pending)

The roof measurement payload carries a `gutters` object per structure
(`roof.gutters`). It reports **lengths and counts only — never prices**.
The rule below is a proposal: the numbers are measured, the thresholds
are judgment calls, and nothing here ships as fact until Fredy approves
the rule.

## What is measured, what is decided

Measured from the service's own geometry (the shipped drawing's
boundary graph — the same segments the shipped eave total is measured
from, so the numbers reconcile exactly):

- every eave segment, with its owning facet, its 3D length, its
  horizontal length, its height, and the direction water flows
  across it;
- every valley seam, and where it meets the eave (its mouth);
- every outline corner a gutter run turns through.

Decided by the rule (judgment calls — see below):

- which eaves carry a gutter;
- where the downspouts go, and how many.

## Where the segments come from

Two paths, one rule. On a shipped drawing the eave segments are
the outline intervals `_perimeter_totals` counts for the shipped
eave total (`_compute_gutters_on_tiling`), so the partition is
exact by construction. On the hull fallback (no drawing ships —
West Park) the fitted hulls do not tile the outline, and the
outline method counts barely half the eave there (measured:
58.6 ft against the shipped 111.9 ft). The fallback instead
mirrors `_compute_edge_lengths` segment for segment
(`_compute_gutters_from_facets`) — the same loop, the same
0.75 m neighbour buffer, the same 0.3 m segment floor, the same
`_perimeter_edge_class` verdict — and keeps the segments instead
of summing them, so its partition reconciles against the
`_compute_edge_lengths` totals the hull path ships. Runs are
chained by endpoint connectivity there (the segments arrive in
no particular order), instead of outline order. Drainage,
valley mouths, downspout placement, and the payload are the same
code on both paths.

## Gutter length

Gutter length is the **horizontal length** of the counted eaves
(gutters are installed level). The 3D length on the facet plane is
reported alongside as `gutter_length_3d_lf`. The two differ
wherever an eave runs obliquely across its facet's slope instead
of straight across it: Miramar's long facet-4 eave (61.4 ft plan,
64.9 ft 3D) runs at a 0.27 outward flow — mostly along the slope —
so its 3D length exceeds its plan length by 5.7%. The shipped
eave total uses the same 3D convention, so the reconciliation
still holds; the plan length is the install length.

**Every eave counts, with two exclusions**, both reported separately
so the numbers reconcile exactly to the shipped eave total:

```
gutter_length_3d_lf + flat_eave_lf + head_eave_lf == shipped eave total
```

1. **Flat eaves** (`flat_eave_lf`): a facet pitched under 5 degrees
   (the service's own flat-pair threshold) gets no gutter. A
   near-flat roof drains through scuppers or internal drains, not a
   gutter.
2. **Head eaves** (`head_eave_lf`): an eave segment water flows
   _into_ across — the top edge of a single-slope facet, where the
   downslope points back into the roof — carries no gutter. Water
   never leaves the roof there.

Porch and entry eaves count: the service has no wall or entry data,
so it cannot tell an entry eave from any other, and a porch roof
sheds water like any roof. Excluding entries is a placement decision
for the owner, not a measurement the geometry can prove.

Eaves at different heights are separate runs. A **run** is one
facet's counted eave along one stretch of the outline, broken
wherever the owning facet changes, a rake intervenes, or the outline
jumps. Two runs never share a gutter: a height step or a corner
joint breaks the water path.

## Downspouts

Every run gets at least one downspout. Placement, in order:

1. **Corner** — one at each end of every run, and at every outline
   corner the run turns through (over 30 degrees). Corners are
   where water from two directions meets and where a downspout
   needs the fewest elbows.
2. **Valley** — one where a valley seam meets the eave. Valleys
   concentrate two planes' runoff into one spot. A valley that
   ends at a ridge or another seam, not at an eave, gets no
   downspout: its water leaves through the eave it drains to.
3. **Shared corners take one downspout, not two.** Downspouts
   within 1 m of each other are merged (a hip-foot corner serves
   both runs that meet there).
4. **Spacing** — no two downspouts on a run more than **40 ft**
   apart (the common 30–40 ft rule of thumb for 5-inch residential
   gutters; SMACNA treats about 50 ft as the practical maximum).
   Extra downspouts go at the largest gap's midpoint until the
   rule holds.
5. **Capacity** — a standard 2×3-inch downspout drains about
   **600 sq ft** of roof, so a run also gets at least
   `ceil(drainage area / 600)` downspouts, where the drainage area
   is the owning facet's reported area split across its runs by
   gutter length. The larger of the spacing count and the capacity
   count governs.

Each downspout carries its position (lat/lon and eave height), the
run it serves, its distance along that run, and the reason it is
there (`corner`, `valley`, `spacing`, `capacity`, or a combination),
so a roofer can find it on the drawing.

## Judgment calls (not measurements)

These numbers are the proposal, not facts. They need the owner's
call, and the payload names them in `parameters` so a different
choice is a one-line change:

| Choice                  | Proposed    | Source                                           |
| ----------------------- | ----------- | ------------------------------------------------ |
| Max downspout spacing   | 40 ft       | common 30–40 ft rule of thumb; SMACNA ~50 ft max |
| Roof area per downspout | 600 sq ft   | standard 2×3-in downspout capacity               |
| Flat threshold          | 5 deg pitch | the service's own flat-pair threshold            |
| Shared-corner merge     | 1 m         | two runs meeting at one corner share one outlet  |
| Corner turn             | 30 deg      | an outline corner the run turns through          |
| Porch/entry eaves       | counted     | no wall/entry data in the geometry               |

## What the geometry cannot prove (open questions)

- **Which eaves sit over entries or doors.** A downspout in front
  of a door is a placement problem, not a length problem. The
  payload gives positions; the owner or the crew decides whether
  a given corner is usable.
- **Gutter size (5-inch vs 6-inch) and downspout size (2×3 vs
  3×4).** The 600 sq ft figure assumes 2×3 downspouts. A 3×4
  downspout drains about twice that. The count changes if the
  owner standardizes on 3×4.
- **Miami cloudbursts.** The 30–40 ft guidance is national;
  South Florida's short, intense storms argue for the tight end
  (30 ft). At 30 ft the counts rise — see the per-house table
  below.
- **Valley mouths that land on a rake, a flat eave, or a head
  edge** instead of a gutter run are reported as
  `unmatched_valley_mouths`, not forced onto a run. If any house
  has one, it needs a human look.
- **Flat sections** (Annel's and Francisco's low-slope facets)
  are excluded from gutter length. If the owner gutters those
  edges anyway, the rule changes and the numbers move by the
  reported `flat_eave_lf`.

## Per-house notes (current main, `aacd955`)

- **Annel** — one valley mouth has no gutter run beneath it:
  the valley between the flat facet (0.98 deg) and facet-5
  mouths onto the excluded flat eave, 7.78 m from the nearest
  run. Reported as `unmatched_valley_mouths`, not forced. If
  Fredy gutters the flat edge, this resolves; otherwise it
  needs a scupper or a downspout decision.
- **Maria** — 52.8 ft of the 190.5 ft eave is a head edge: one
  straight segment, facet-2's north top edge at z 9.13 m, flow
  −1.00 (water runs straight away from it). Its south eave
  (36.0 ft) carries the gutter; the north edge carries none.
  The biggest facet (facet-1, 650 sq ft) touches no outline at
  all — it is interior, so it has no eave.
- **West Park** — hull fallback only (no drawing). 31.0 ft of
  head edge, dominated by one 23.2 ft segment: facet-3's top
  edge running northwest from the end of the facet-2/3 ridge
  (z 5.53 m, flow −0.87), where no neighbour facet reaches it
  in the fitted hulls. Provisional until the drawing is ready.
- **Francisco** — one run is 2.5 ft long (a discovered facet's
  eave) and still takes its one downspout. Three valley mouths,
  all matched.
- **Ave148** — facet-1 drains 1,177.8 sq ft through an 11.8 ft
  eave, so the capacity rule puts 2 downspouts on 11.8 ft.
  Correct by the rule; dense by eye.
- **Miramar** — the 61.4 ft facet-4 eave runs obliquely across
  its slope (flow 0.27), so plan 244.2 ft vs 3D 248.2 ft for
  the house. No valleys at all (valley total 0.0).
- **sw139** — the largest gutter run in the set: facet-1,
  54.6 ft, 3 downspouts.

## Per-house table (current main, `aacd955`)

Measured 2026-11-30 by replaying the golden fixtures through the
shipped code path. Areas and edge totals are **unchanged** by this
work — the eave column is the shipped total before and after.
Gutter plan is the install length; 3D is the length on the facet
plane. Downspouts are counted at the proposed 40 ft spacing, with
the 30 ft count alongside (see below).

| House       | Area sq ft | Shipped eave ft | Gutter plan ft | Gutter 3D ft | Flat ft  | Head ft  | Runs   | DS @40 ft | DS @30 ft | Mouths | Unmatched |
| ----------- | ---------- | --------------- | -------------- | ------------ | -------- | -------- | ------ | --------- | --------- | ------ | --------- |
| Annel       | 2758.9     | 123.1           | 92.9           | 92.9         | 30.3     | 0.0      | 4      | 9         | 9         | 1      | 1         |
| Miramar     | 4882.8     | 248.2           | 244.2          | 248.2        | 0.0      | 0.0      | 6      | 12        | 18        | 0      | 0         |
| Maria       | 1801.0     | 190.5           | 137.5          | 137.7        | 0.0      | 52.8     | 4      | 8         | 10        | 1      | 0         |
| Francisco   | 2303.4     | 102.2           | 73.9           | 73.9         | 28.3     | 0.0      | 4      | 7         | 9         | 3      | 0         |
| Ave148      | 1836.4     | 73.9            | 73.9           | 73.9         | 0.0      | 0.0      | 5      | 9         | 9         | 3      | 0         |
| West Park\* | 1461.9     | 117.6           | 86.4           | 86.6         | 0.0      | 31.0     | 8      | 11        | 12        | 0      | 0         |
| sw139       | 2615.8     | 203.3           | 203.2          | 203.3        | 0.0      | 0.0      | 6      | 9         | 10        | 1      | 0         |
| **Total**   |            | **1058.8**      | **912.0**      | **916.5**    | **58.6** | **83.8** | **37** | **65**    | **77**    | **9**  | **1**     |

\* West Park has no drawing: hull fallback, facet-mirror path.
The parts sum to 1058.9 ft against 1058.8 ft shipped — 0.1 ft
of per-house rounding drift (each house reconciles to ≤ 0.1 ft).
sw139's replay area is 2615.8 sq ft against production 2616.7
(0.03%, inside the ±0.5% gate). Each downspout's position is
carried in the production payload (lat/lon, eave height, run,
distance along the run, reason).

### 30 ft spacing sensitivity

Re-simulating the placer's own infill loop at a 30 ft maximum
instead of 40 ft (same corners, valleys, and capacity needs):
downspouts rise from 65 to 77 (+12). Annel and Ave148 do not
move (their longest gaps are already under 30 ft); Miramar
moves most (+6) on its two 60+ ft runs. The 30 ft choice costs
12 more downspouts across the seven houses and buys tighter
spacing for South Florida cloudbursts — the owner's call.

## Verification

- The gutter function only reads the tiling: it cannot change
  areas, edge totals, or line placement. The gate is the
  reconciliation above, checked per house, plus the existing
  golden tests (areas within ±0.5% of production, totals
  unchanged).
- `gutter_length_3d_lf + flat_eave_lf + head_eave_lf` must equal
  the shipped eave total to 0.2 ft on every house (each part is
  rounded to 0.1 ft, so the summed parts can sit 0.1 ft off the
  rounded whole). Any larger gap is a bug, not a rounding choice.
- On the hull fallback path (no drawing ships — West Park), the
  gutters are measured on the fitted hulls with the facet-mirror
  path and reconcile against the shipped `_compute_edge_lengths`
  eave exactly (0.0 ft on West Park). The run structure there is
  noisier than a drawing's — facet-3's eave arrives in seven
  pieces at different heights — so the breakdown is provisional
  until the drawing is ready, even though the total reconciles.

"""D1 — ridge↔rake / ridge↔hip classification divergence
(pro-comparison 2026-12-08, REPORT.md defect D1).

The shipped payloads' stamps and totals were reproduced EXACTLY
from the payload geometry before this fix (the emitted path —
_emitted_edge_totals + _emitted_edge_classes +
_reconcile_shared_segment_classes + _class_totals_from_stamps —
regenerates every house's shipped classes and totals to the
0.1 ft), so the defects below are properties of these rules,
not of the pre-emission _compute_edge_lengths path:

* A pair gets ONE class from its two planes, and every ring
  segment hugging that neighbour was stamped with it — including
  segments lying ON the roof outline (the two slopes of a gable
  both trace the gable-end line in plan, so their perimeter
  edges "hug" each other) and perimeter segments the reconcile
  pass's collinear-overlap cluster pulled into a seam. Perimeter
  the pro classes RAKE shipped as RIDGE (Francisco ridge
  +142.1% / rake −62.0%; Weston +83.5% / −77.7%; NW60 +45.9% /
  −92.3%). Fix: an on-outline segment is a perimeter edge
  (eave/rake) in _emitted_edge_classes, and neither reconcile
  pass may promote one to a seam class.

* The ridge/hip split read the slope along the planes'
  intersection line against an absolute 0.14 threshold. A hip's
  line slopes at ~0.71x the facets' own gradient, so on a 2/12
  roof every hip reads as a ridge. Fix: _peak_class caps the
  ridge slope by a share of the shallower facet's gradient.

* A level peak chain well below both facets' seam-top height
  is a hip, not a ridge (Maria's west seam: level at 7.7–7.9 m
  while the same facets climb to the 8.2–8.3 m main ridge).
  Fix: _demote_subordinate_ridges in _emitted_edge_totals.

* _perimeter_edge_class's rake test bounded only the OUTWARD
  cross-flow, so on near-flat facets — whose fitted gradient
  direction is fit noise — any inward-flowing diagonal passed
  as a rake (Ballantrae: 173 ft of rake at cross-flow
  −0.65..−0.76 on a flat roof) while eave ran short at 7 of 9
  houses. Fix: an inward bound scaled by alignment (the
  downslope may lean at most ~19° inward off the segment),
  which still admits rotated true gable ends (Miramar:
  cross-flow −0.27 at alignment 0.96).

Fixtures: tests/fixtures/label_d1_<house>.json — the real
payload facets (rings in the service's local frame, planes and
pitches verbatim; see each fixture's "derivation" note).
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from shapely.geometry import Polygon
from shapely.ops import unary_union

from main import (
    _class_totals_from_stamps,
    _classify_pair_local_chord,
    _emitted_edge_classes,
    _emitted_edge_totals,
    _largest_polygon_part,
    _peak_class,
    _perimeter_edge_class,
    _reconcile_shared_segment_classes,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def _load_house(name):
    data = json.loads((FIXTURES / f"label_d1_{name}.json").read_text())
    polygons = [Polygon(f["ring"]) for f in data["facets"]]
    planes = [tuple(f["plane"]) for f in data["facets"]]
    pitches = [float(f["pitch_degrees"]) for f in data["facets"]]
    outline = _largest_polygon_part(unary_union(polygons))
    assert outline is not None
    return data, polygons, planes, pitches, outline


def _stamp_pipeline(polygons, planes, pitches, outline):
    """The emitted path exactly as _emitted_totals_and_classes
    runs it: pair totals/classes, per-segment stamps, reconcile,
    totals re-measured from the final stamps."""
    _totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, outline, step_from_index=len(polygons)
    )
    classes = _emitted_edge_classes(polygons, pair_classes, planes, outline)
    classes, _resolved = _reconcile_shared_segment_classes(
        polygons, classes, pair_classes
    )
    segments = []
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        a, b, _c = planes[i]
        for k, (x0, y0) in enumerate(ring):
            x1, y1 = ring[(k + 1) % len(ring)]
            segments.append(
                ((x0, y0, a * x0 + b * y0), (x1, y1, a * x1 + b * y1), classes[i][k])
            )
    totals = _class_totals_from_stamps(segments)
    return totals, pair_classes, classes


# ---------------------------------------------------------------------
# _peak_class: the ridge/hip split is relative to pitch.
# ---------------------------------------------------------------------

def test_peak_class_low_pitch_hip_is_not_a_ridge():
    # Two 2/12 facets (gradient 0.167) meeting at a right angle in
    # plan: their hip line slopes ~0.118 along itself — under the
    # old absolute 0.14 cap that read "ridge" (Heron pattern).
    assert _peak_class(0.118, 0.167, 0.167) == "hip"


def test_peak_class_level_line_stays_ridge_at_any_pitch():
    assert _peak_class(0.0, 0.167, 0.167) == "ridge"
    assert _peak_class(0.013, 0.480, 0.508) == "ridge"


def test_peak_class_steep_hip_stays_hip():
    # Maria's hips: slope along ~0.145 at gradient ~0.21.
    assert _peak_class(0.145, 0.211, 0.196) == "hip"
    # SW302's hips: ~0.23 at gradient ~0.33.
    assert _peak_class(0.23, 0.325, 0.319) == "hip"


def test_peak_class_cross_pitch_seam_stays_ridge():
    # NW60's main facet (gradient 0.237) against its 1/12 section
    # (0.122): the seam slopes 0.045 along itself — a ridge.
    assert _peak_class(0.045, 0.237, 0.122) == "ridge"


def test_low_pitch_hip_roof_pair_classifies_hip():
    """End to end through the chord classifier: a synthetic hip
    roof at 2/12 (south/north facets) with steeper end facets —
    the south-west hip line slopes 0.137 along itself, which the
    old absolute threshold classed as a ridge."""
    south = Polygon([(0, 0), (10, 0), (6.5, 5), (3.5, 5)])
    west = Polygon([(0, 0), (3.5, 5), (0, 10)])
    planes = [(0.0, 0.167, 0.665), (0.2386, 0.0, 0.665)]
    pitches = [math.degrees(math.atan(0.167)), math.degrees(math.atan(0.2386))]
    verdict = _classify_pair_local_chord(
        south, planes[0], pitches[0], west, planes[1], pitches[1],
        allow_step=False,
    )
    assert verdict == "hip"


# ---------------------------------------------------------------------
# _perimeter_edge_class: inward-flowing diagonals are not rake.
# ---------------------------------------------------------------------

def test_perimeter_inward_flow_is_not_rake():
    # Ballantrae's main facet signature: gradient 0.003 (0.03/12)
    # whose noise downslope aligns with the segment but flows
    # INTO the roof (cross-flow −0.71 at alignment 0.71) — the
    # old one-sided flow test still returned rake.
    a, b = 0.002, -0.002  # gradient ~0.003
    assert _perimeter_edge_class(a, b, 1.0, 0.0, 0.0, -1.0) == "eave"
    # Heron's 0.29/12 section: gradient 0.024, alignment ~0.91,
    # cross-flow −0.41 — past the ~19° inward lean bound: eave.
    assert _perimeter_edge_class(0.022, 0.01, 1.0, 0.0, 0.0, 1.0) == "eave"
    # A rotated true gable end (Miramar's 4.3/12 chain):
    # cross-flow −0.27 at alignment 0.96 stays rake.
    # downslope (0.96, −0.27) -> gradient dir (−0.96, 0.27)*0.355
    assert _perimeter_edge_class(-0.3408, 0.0959, 1.0, 0.0, 0.0, 1.0) == "rake"


def test_perimeter_true_gable_still_rake():
    # A facet with plane z = 0.333y drains toward -y. Its gable
    # end runs north-south: the downslope runs along that segment
    # (alignment 1) and does not drain across it (outward flow 0).
    assert _perimeter_edge_class(0.0, 0.333, 0.0, 1.0, 1.0, 0.0) == "rake"
    # The same facet's eave runs east-west along its low edge:
    # the downslope drains straight across it.
    assert _perimeter_edge_class(0.0, 0.333, 1.0, 0.0, 0.0, -1.0) == "eave"


# ---------------------------------------------------------------------
# Francisco: the gable-side edges are rake; the ridge, the apex
# stub and the cover junction survive.
# ---------------------------------------------------------------------

def test_francisco_gable_sides_are_rake_not_ridge():
    _data, polygons, planes, pitches, outline = _load_house("francisco")
    totals, _pairs, classes = _stamp_pipeline(polygons, planes, pitches, outline)
    # Facet 0's ring: s1 is the true main ridge; s0/s2 are the
    # shared-chain ends lying on the outline and s3/s8 are pure
    # perimeter — all four are gable-side edges (pro: rake).
    assert classes[0][1] == "ridge"
    for k in (0, 2, 3, 8):
        assert classes[0][k] == "rake", (k, classes[0][k])
    # Facet 1 traces the same outline stretches from the other
    # side (s4 = facet 0's s2 line, s6 = facet 0's s0 line).
    assert classes[1][5] == "ridge"
    assert classes[1][4] == "rake"
    assert classes[1][6] == "rake"
    # Shipped totals were ridge 121.8 / rake 33.3 against the
    # pro's 50.3 / 87.7.
    assert totals["ridge"] < 70.0
    assert totals["rake"] > 80.0


def test_francisco_small_classes_survive():
    """Small-class guard (per-class ~3% bar): the patio cover's
    junction seam is a genuine cover_junction (pro draws the
    cyan junction line, 21.0 ft shipped) and must keep its class
    through the emitted path — not collapse into valley or
    pitch_change."""
    _data, polygons, planes, pitches, outline = _load_house("francisco")
    totals, _pairs, classes = _stamp_pipeline(polygons, planes, pitches, outline)
    assert classes[0][5] == "cover_junction"
    assert classes[2][1] == "cover_junction"
    assert totals["cover_junction"] == pytest.approx(21.0, abs=1.0)
    # The apex stub (pair 4-5) is a true ridge (pro: 5'9" stub).
    assert classes[4][0] == "ridge"
    assert classes[5][2] == "ridge"
    # The front assembly's valley stays a valley.
    assert totals["valley"] == pytest.approx(49.2, abs=3.0)


# ---------------------------------------------------------------------
# Weston: same gable swap on the second house.
# ---------------------------------------------------------------------

def test_weston_gable_sides_are_rake_not_ridge():
    _data, polygons, planes, pitches, outline = _load_house("weston")
    totals, _pairs, classes = _stamp_pipeline(polygons, planes, pitches, outline)
    # On-outline segments shipped as ridge: facet 0 s3, facet 1
    # s4, facet 2 s0, facet 3 s0 — all gable-side perimeter.
    assert classes[0][3] == "rake"
    assert classes[1][4] == "rake"
    assert classes[2][0] == "rake"
    assert classes[3][0] == "rake"
    # The interior seams stay ridge.
    assert classes[0][4] == "ridge"
    assert classes[1][2] == "ridge"
    # Shipped: ridge 160.6 / rake 32.0; pro: 87.5 / 143.3.
    assert totals["ridge"] < 100.0
    assert totals["rake"] > 100.0


# ---------------------------------------------------------------------
# Maria: the subordinate level seam is a hip; the main ridge and
# the north outline chain are not ridge.
# ---------------------------------------------------------------------

def test_maria_subordinate_seam_is_hip_not_ridge():
    _data, polygons, planes, pitches, outline = _load_house("maria")
    totals, _pairs, classes = _stamp_pipeline(polygons, planes, pitches, outline)
    # The facet 2 / facet 4 seam (both facets' s3) runs level
    # ~0.4 m below the main ridge the same facets climb to —
    # the pro classes it as a hip.
    assert classes[2][3] == "hip"
    assert classes[4][3] == "hip"
    # The main ridge stays a ridge on both facets.
    assert classes[0][2] == "ridge"
    assert classes[1][4] == "ridge"
    # The north outline chain shipped as ridge (facet 4 s1,
    # facet 2 s2): perimeter edges, not seams.
    assert classes[4][1] != "ridge"
    assert classes[2][2] != "ridge"
    # Shipped: ridge 64.3 / hip 75.0; pro: 35.9 / 97.0.
    assert totals["ridge"] < 45.0
    assert totals["hip"] > 90.0


# ---------------------------------------------------------------------
# Ave 148th: a true ridge sitting in a rounding crack along the
# union boundary keeps its seam class (the outline rule's seam-
# line rescue), and the demoted pair (0, 4) reads hip.
# ---------------------------------------------------------------------

def test_ave148_crack_ridge_keeps_seam_class():
    _data, polygons, planes, pitches, outline = _load_house("ave148")
    totals, _pairs, classes = _stamp_pipeline(polygons, planes, pitches, outline)
    # Facets 0 and 1 are the two main slopes; their shared seam
    # is the house's ridge (pro ridge 68.6 ft). The payload rings
    # trace it independently, so in the rounded geometry the seam
    # sits in a hairline crack ON the union boundary — the bare
    # outline rule misread the whole chain as perimeter. The
    # seam-line rescue keeps it ridge because the traces lie on
    # the two planes' intersection line.
    assert classes[0][13] == "ridge"
    assert classes[1][28] == "ridge"
    # Shipped: ridge 79.9 / hip 0.0; pro: 68.6 / 0.0 (the
    # remaining ridge excess and the valley split are partition
    # differences, not this rule). The fix must not collapse
    # the ridge the way the unrescued outline rule did (12.6).
    assert totals["ridge"] > 55.0


# ---------------------------------------------------------------------
# Heron: the flat section's perimeter is eave, and its seam with
# the pitched facet keeps its (small) class.
# ---------------------------------------------------------------------

def test_heron_flat_section_perimeter_is_eave():
    _data, polygons, planes, pitches, outline = _load_house("heron")
    totals, _pairs, classes = _stamp_pipeline(polygons, planes, pitches, outline)
    # Facet 0 is the 0.29/12 section: no segment of it may be
    # stamped rake (shipped payload carried rake on it via the
    # noise-gradient perimeter test).
    assert "rake" not in classes[0]
    # The pitched facets' shared seam stays ridge (it is the
    # partition's one long seam; Heron's missing hips are a
    # partitioning failure, not this pair's class).
    assert totals["ridge"] > 0.0

"""Hull discipline for the completion passes (round 6, item 2).

Weston (16751 Royal Poinciana Dr) diagnosis: the resolved hulls
totalled 3,207.7 sq ft of surface against the pro's 3,224 — then
_complete_outline added +255.4 and _grow_into_overhang_ring
+216.6 of fitted surface the scan never saw, for a +13.9% fitted
excess. Measured on Weston's pools:

* the four bare outline components (43.6–85.6 sq ft of plan each)
  held 0–6 pool points apiece, NONE on any adjacent plane, yet
  the old evidenced() rule tiled each in full — one on-plane
  point near one edge, or any point inside at any height,
  evidenced the whole component;
* the south facet's ring-growth zone (convex hull of facet +
  accepted points) annexed 164.9 sq ft of plan in which only 39
  of 112 pool points lay on its plane — the hull spans the bays
  between evidence chains.

The discipline: outline completion tiles only the part of a bare
component within COVERAGE_GAP_ADJACENCY_M of an on-plane pool
point; ring growth clips its zone to the corridor within
RING_EVIDENCE_ADJACENCY_M of the accepted points. These tests
pin both, plus the legacy no-pool behaviour.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely.geometry import Point, Polygon

from main import _complete_outline, _grow_into_overhang_ring


def _record(polygon, a=0.0, b=0.3, c=5.0, point_count=500):
    return {
        "polygon": polygon,
        "a": a,
        "b": b,
        "c": c,
        "point_count": point_count,
        "pitch": 16.7,
        "azimuth": 180.0,
    }


def _plane_points(xs, ys, a=0.0, b=0.3, c=5.0):
    return np.array(
        [[x, y, a * x + b * y + c] for x in xs for y in ys],
        dtype=float,
    )


_FOOTPRINT = Polygon([(0, 0), (20, 0), (20, 20), (0, 20)])
_LEFT = Polygon([(0, 0), (10, 0), (10, 20), (0, 20)])


def test_outline_component_with_no_on_plane_support_stays_bare():
    record = _record(_LEFT)
    # Pool points stop 2 m short of the bare component: no return
    # inside it and none within adjacency of it.
    points = _plane_points(np.arange(0, 8.5, 1.0), np.arange(0, 20.5, 1.0))
    _complete_outline([record], _FOOTPRINT, points)
    assert record["polygon"].area == 200.0


def test_outline_tiles_only_the_evidenced_strip():
    record = _record(_LEFT)
    # On-plane returns run right up to the bare component's
    # border: the strip within adjacency of them is tiled, the
    # deep part (a patio the outline swept in) stays bare.
    points = _plane_points(np.arange(0, 10.5, 1.0), np.arange(0, 20.5, 1.0))
    _complete_outline([record], _FOOTPRINT, points)
    grown = record["polygon"]
    assert grown.area > 200.0
    assert grown.area < 240.0  # the strip, not the 200 m² component
    assert grown.covers(Point(10.5, 10.0))
    assert not grown.covers(Point(15.0, 10.0))


def test_outline_outside_evidence_reaches_only_the_shortfall_band():
    record = _record(_LEFT)
    # On-plane returns stop 0.3 m short of the bare component
    # (the eave shortfall): they evidence a strip reaching
    # _OUTLINE_COMPLETION_STRIP_M (0.7 m) past themselves —
    # x <= 10.4 — not the component's full 10 m depth. This is
    # Weston's shape: a 1.0–1.2 m point-free strip along the
    # outline, tiled whole by the old rule.
    xs = np.arange(0, 9.75, 1.0)
    points = _plane_points(xs, np.arange(0, 20.5, 1.0))
    points = np.vstack([points, _plane_points([9.7], np.arange(0, 20.5, 1.0))])
    _complete_outline([record], _FOOTPRINT, points)
    grown = record["polygon"]
    assert grown.covers(Point(10.2, 10.0))
    assert not grown.covers(Point(11.0, 10.0))
    assert grown.area < 215.0


def test_outline_without_pool_keeps_unconditional_tiling():
    record = _record(_LEFT)
    _complete_outline([record], _FOOTPRINT, None)
    assert record["polygon"].area == 400.0


def test_ring_growth_zone_follows_the_evidence_chains():
    footprint = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    facet = _record(
        Polygon([(0, 0), (10, 0), (10, 5), (0, 5)]),
        a=0.0, b=0.0, c=3.0, point_count=800,
    )
    # Two on-plane chains climb from the facet's top edge into
    # the ring, at x=2 and x=8; the bay between them (x=5) has
    # no returns. The convex-hull zone would annex the bay.
    ring = np.array(
        [
            [x, y, 3.0]
            for x in (2.0, 8.0)
            for y in (5.8, 6.6, 7.4, 8.2, 9.0)
        ],
        dtype=float,
    )
    _grow_into_overhang_ring([facet], footprint, ring)
    grown = facet["polygon"]
    assert grown.covers(Point(2.0, 8.0))  # on the west chain
    assert grown.covers(Point(8.0, 8.0))  # on the east chain
    assert not grown.covers(Point(5.0, 8.5))  # the un-evidenced bay


# ----------------------------------------------------------------
# Flat-section evidence band (round 7, item 2): a near-flat facet's
# returns sit systematically off its fitted plane (Heron: the flat
# section's unexplained points at 0.31–0.44 m), so the strict
# residual refused whole flat sections. Points no owner explains
# strictly evidence a near-flat owner within FLAT_EVIDENCE_BAND_M,
# and one inside flat-evidence point tiles the whole bare
# component — a flat section is bounded by its edge, not by the
# spread of its returns. Pitched owners get no band, and a point
# another owner explains strictly is contested, never band
# evidence.
# ----------------------------------------------------------------


def _flat_record(polygon, point_count=500):
    return {
        "polygon": polygon,
        "a": 0.0,
        "b": 0.0,
        "c": 5.0,
        "point_count": point_count,
        "pitch": 1.0,
        "azimuth": 20.0,
    }


def test_outline_flat_component_tiles_on_band_evidence():
    record = _flat_record(_LEFT)
    # Returns inside the bare component sit 0.35 m off the flat
    # plane — beyond the strict residual, inside the flat band.
    points = np.array([[15.0, 5.0, 5.35], [15.0, 15.0, 5.35]], dtype=float)
    _complete_outline([record], _FOOTPRINT, points)
    assert record["polygon"].area == 400.0


def test_outline_pitched_component_gets_no_band():
    record = _record(_LEFT)  # pitch 16.7 degrees, plane b=0.3
    # The same 0.35 m offset from a PITCHED plane: no band applies,
    # no strict evidence exists, the component stays bare.
    points = np.array(
        [[15.0, 5.0, 0.3 * 5.0 + 5.0 + 0.35], [15.0, 15.0, 0.3 * 15.0 + 5.0 + 0.35]],
        dtype=float,
    )
    _complete_outline([record], _FOOTPRINT, points)
    assert record["polygon"].area == 200.0


def test_outline_band_yields_to_a_strict_competing_plane():
    flat = _flat_record(_LEFT)
    pitched = {
        "polygon": Polygon([(10, 15), (20, 15), (20, 20), (10, 20)]),
        "a": 0.35,
        "b": 0.0,
        "c": 0.05,
        "point_count": 400,
        "pitch": 19.3,
        "azimuth": 90.0,
    }
    # Points inside the bare component lie exactly on the pitched
    # plane (z = 0.35x + 0.05 = 5.30 at x=15) and 0.30 m off the
    # flat plane — inside the flat band, but contested: the strict
    # owner claims them, so the flat facet must not swallow the
    # whole component on band evidence.
    points = np.array([[15.0, 5.0, 5.30], [15.0, 10.0, 5.30]], dtype=float)
    _complete_outline([flat, pitched], _FOOTPRINT, points)
    assert flat["polygon"].area < 260.0
    assert not flat["polygon"].covers(Point(19.0, 1.0))

"""Outline edge support: the shipped outline must not outrun the
LiDAR edge (fix/outline-edge-support).

Evidence (pro-comparison 2026-12-08): Weston's shipped outline sits
a median 0.318 m OUTSIDE the farthest on-plane LiDAR support
(drawing_quality outline_offset_median_m = -0.318), worth roughly
+250 sq ft on its ~77 m perimeter — about half its +480 sq ft
excess. Maria's drawn plan is ~9% larger than the pro sketch with
offset -0.114. Two mechanisms are pinned here:

1. `_point_cloud_outline` set each sample's extent to the 90th
   percentile of ALL on-plane points in a +-0.75 m x [-0.5, 2.0] m
   corridor, with no continuity requirement — a detached coplanar
   surface beyond a point-free gap (a patio cover, a neighbouring
   section) populates the corridor more densely than the thin
   interior slice and drags the percentile, and with it the whole
   segment, out to itself (up to the 1.5 m cap). Every other growth
   mechanism in the service (ring growth, coverage completion)
   chains its evidence; the outline growth did not.

2. The base outline itself can sit outside the support (a wall
   provider's area-matched buffer distributes its offset uniformly,
   including along edges whose points end at the wall). The
   edge-support audit (`_outline_edge_support_review`) FLAGS such
   stretches in the payload's drawing_quality block — past a
   deliberately large tolerance only: on pitched eaves the last
   on-plane return systematically stops well inside the true
   edge, and the golden validation houses read median shortfalls
   up to ~0.7 m on individual segments, so the audit is an
   egregious-overshoot guard, not an edge tracer. It never moves
   geometry: applying the correction through the only available
   re-tiling path was measured on Ave148 to scramble the shipped
   seam graph (valley total 45.7 -> 132.5 ft on a -1.2 m2 outline
   pull), so, like `_footprint_coverage_review`, it reports and
   the drawing stands. Unevidenced stretches are never flagged.
"""
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main as svc  # noqa: E402

FLAT = (0.0, 0.0, 5.0)
OUTLINE = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])


def _points(plane, xs, ys):
    a, b, c = plane
    return np.array(
        [[x, y, a * x + b * y + c] for x in xs for y in ys], dtype=float
    )


def _interior_points():
    return _points(
        FLAT, np.arange(0.2, 9.9, 0.4), np.arange(0.2, 7.9, 0.4)
    )


def test_detached_coplanar_strip_beyond_a_gap_does_not_grow():
    # Roof points end at the south outline; a detached coplanar
    # strip sits beyond a 1.8 m point-free gap (y in [-3.0, -1.6]).
    # The strip is not this roof's edge: the outline must not move.
    detached = _points(
        FLAT, np.arange(0.2, 9.9, 0.4), np.arange(-3.0, -1.59, 0.4)
    )
    points = np.vstack([_interior_points(), detached])
    grown, strip = svc._point_cloud_outline(
        OUTLINE, [OUTLINE], [FLAT], points
    )
    assert grown.bounds[1] >= -0.05
    assert strip.area < 1.0


def test_true_overhang_still_grows():
    # Points DO extend 0.4 m past the south edge, continuously:
    # a real eave overhang past the traced line, which the growth
    # exists to capture.
    points = _points(
        FLAT, np.arange(0.2, 9.9, 0.4), np.arange(-0.4, 7.9, 0.4)
    )
    grown, strip = svc._point_cloud_outline(
        OUTLINE, [OUTLINE], [FLAT], points
    )
    assert not strip.is_empty
    assert grown.bounds[1] <= -0.25


def test_audit_flags_an_unsupported_outline():
    # Points end 1.4 m inside the outline on every side — a
    # shortfall beyond the systematic eave-return band (the
    # golden houses read up to ~0.7 m on individual segments, so
    # the audit's 1.0 m tolerance sits above that). Every side
    # must be flagged, with the shortfall measured.
    points = _points(
        FLAT, np.arange(1.4, 8.7, 0.4), np.arange(1.4, 6.7, 0.4)
    )
    review = svc._outline_edge_support_review(
        OUTLINE, [OUTLINE], [FLAT], points
    )
    assert review is not None
    assert review["segments_flagged"] == 4
    assert review["max_shortfall_m"] >= 1.3
    assert review["unsupported_length_m"] >= 30.0
    assert review["reason"]


def test_audit_ignores_shortfalls_inside_the_eave_return_band():
    # Points end 0.5 m inside the outline: within the band where
    # real eave returns systematically stop short of the true
    # edge, so nothing is flagged.
    points = _points(
        FLAT, np.arange(0.5, 9.6, 0.4), np.arange(0.5, 7.6, 0.4)
    )
    review = svc._outline_edge_support_review(
        OUTLINE, [OUTLINE], [FLAT], points
    )
    assert review is None


def test_audit_leaves_a_supported_outline_alone():
    # Points reach to within one sample step of every edge: the
    # outline already sits at the supported edge, nothing to flag.
    points = _points(
        FLAT, np.arange(0.2, 9.9, 0.4), np.arange(0.2, 7.9, 0.4)
    )
    review = svc._outline_edge_support_review(
        OUTLINE, [OUTLINE], [FLAT], points
    )
    assert review is None


def test_audit_without_edge_evidence_flags_nothing():
    # Points only in the middle of the roof: no corridor evidence
    # near any edge, so nothing may be flagged on a guess.
    points = _points(
        FLAT, np.arange(4.0, 6.1, 0.4), np.arange(3.0, 5.1, 0.4)
    )
    review = svc._outline_edge_support_review(
        OUTLINE, [OUTLINE], [FLAT], points
    )
    assert review is None


def test_partition_surfaces_the_flag_without_moving_geometry():
    # End to end through _drawing_partition: the same unsupported
    # outline must come back with its geometry untouched (the
    # audit reports, it does not redraw) and the review must ride
    # the edge_review_out channel.
    points = _points(
        FLAT, np.arange(1.4, 8.7, 0.4), np.arange(1.4, 6.7, 0.4)
    )
    review_out: dict = {}
    result, _fully = svc._drawing_partition(
        [OUTLINE], [FLAT], OUTLINE,
        "Miami-Dade County Building Footprints",
        pitches=[0.0], totals_out={},
        points=points, facet_areas_sqft=[80.0],
        extension_out={}, gutters_out={},
        edge_review_out=review_out,
    )
    assert review_out.get("segments_flagged", 0) >= 1
    from shapely.ops import unary_union

    shipped = unary_union(result)
    assert abs(shipped.area - OUTLINE.area) <= 0.01 * OUTLINE.area

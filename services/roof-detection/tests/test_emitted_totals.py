"""Phase 5j: edge totals measured on the EMITTED rings, with the
single geometric seam classifier (benchmark patterns P2/P3).

The defects pinned here:

* Totals/geometry split — the shipped totals were measured on the
  tiling before emission conditioning and the converter-frame
  repair, so the numbers and the drawing described two different
  roofs. _emitted_edge_totals measures the boundary graph of the
  exact polygons that ship, and _emitted_edge_classes stamps the
  same verdicts onto the ring segments, so the totals are the sum
  of the classified drawn segments by construction.

* Valley over-classification — the chord test alone reads any
  seam lying below the chord between its facets as a valley,
  including a patio cover dying into a main slope (2602: 27.5 ft
  of cover junctions counted as valley) and a pitch break. The
  classifier's drainage test separates the three: a true valley
  (both facets drain into the seam), a cover junction (a
  near-flat section meets a slope, water crosses), and a pitch
  change (two sloped sections, water crosses).

Synthetic geometry only; the validation houses are covered by the
local validation runs (results-5j) and the golden fixtures.
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from shapely.geometry import Polygon
from shapely.ops import unary_union

from main import (
    _FT_PER_M,
    _classify_emitted_pair,
    _emitted_edge_classes,
    _emitted_edge_totals,
    _largest_polygon_part,
)


def _outline(polygons):
    outline = _largest_polygon_part(unary_union(polygons))
    assert outline is not None
    return outline


def _gable():
    """Two 0.4-slope facets meeting at a level ridge along y=5."""
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    planes = [(0.0, 0.4, 0.0), (0.0, -0.4, 4.0)]
    pitches = [math.degrees(math.atan(0.4))] * 2
    return [a, b], planes, pitches


def test_gable_ridge_and_perimeter_split():
    polygons, planes, pitches = _gable()
    totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    assert pair_classes[frozenset((0, 1))] == "ridge"
    assert totals["ridge"] == pytest.approx(10.0 * _FT_PER_M, abs=0.15)
    assert totals["valley"] == 0.0
    assert totals["cover_junction"] == 0.0
    # Low edges are eaves (the facets drain across them); the four
    # gable-end sides are rakes (the downslope runs along them
    # without draining across). The perimeter engine's corner
    # convention drops the ~0.2 m claim sliver where the ridge
    # meets each side, so each 5 m rake run measures 4.9 m — the
    # same convention the pre-5j graph totals shipped with.
    assert totals["eave"] == pytest.approx(20.0 * _FT_PER_M, abs=0.15)
    assert totals["rake"] == pytest.approx(
        4 * math.hypot(4.9, 4.9 * 0.4) * _FT_PER_M, abs=0.35
    )


def test_gable_edge_classes_align_with_rings():
    polygons, planes, pitches = _gable()
    _totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    classes = _emitted_edge_classes(
        polygons, pair_classes, planes, _outline(polygons)
    )
    for polygon, facet_classes in zip(polygons, classes):
        assert len(facet_classes) == len(polygon.exterior.coords) - 1
    # The shared segment carries the pair's class on BOTH facets.
    assert classes[0].count("ridge") == 1
    assert classes[1].count("ridge") == 1
    assert "valley" not in classes[0] + classes[1]


def test_totals_equal_sum_of_classified_segments():
    """The audit's consistency property: the reported totals are
    the sum of the classified drawn segments (each physical seam
    counted once), recomputed independently from the classes."""
    polygons, planes, pitches = _gable()
    totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    classes = _emitted_edge_classes(
        polygons, pair_classes, planes, _outline(polygons)
    )
    seen: dict[frozenset, float] = {}
    sums = {key: 0.0 for key in totals}
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        a, b, _c = planes[i]
        for k, (x0, y0) in enumerate(ring):
            x1, y1 = ring[(k + 1) % len(ring)]
            key = frozenset(((round(x0, 3), round(y0, 3)), (round(x1, 3), round(y1, 3))))
            cls = classes[i][k]
            dz = a * (x1 - x0) + b * (y1 - y0)
            length_ft = math.hypot(math.hypot(x1 - x0, y1 - y0), dz) * _FT_PER_M
            if key in seen:
                continue  # a shared seam is drawn twice, counted once
            seen[key] = length_ft
            sums[cls] = sums.get(cls, 0.0) + length_ft
    # Seam classes reconcile exactly; the perimeter classes
    # reconcile up to the perimeter engine's corner-sliver
    # convention (~0.2 m dropped where a seam meets the outline,
    # per junction — two here).
    for cls, total in totals.items():
        allowance = 0.35 + (2.0 if cls in ("eave", "rake") else 0.0)
        assert sums.get(cls, 0.0) == pytest.approx(total, abs=allowance), cls


def _valley_pair():
    """Two slopes draining into a shared seam along y=5."""
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    planes = [(0.0, -0.3, 3.5), (0.0, 0.3, 0.5)]
    pitches = [math.degrees(math.atan(0.3))] * 2
    return [a, b], planes, pitches


def test_true_valley_survives_the_flow_test():
    polygons, planes, pitches = _valley_pair()
    verdict = _classify_emitted_pair(
        polygons[0], planes[0], pitches[0],
        polygons[1], planes[1], pitches[1],
    )
    assert verdict == "valley"
    totals, _ = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    assert totals["valley"] == pytest.approx(10.0 * _FT_PER_M, abs=0.35)


def _cover_pair():
    """A main slope (0.333) whose low edge a near-flat cover
    (0.084, the 2602 patio cover's pitch) dies into along y=6 —
    the chord test reads the seam as a valley; the drainage test
    must not."""
    main_slope = Polygon([(0, 0), (10, 0), (10, 6), (0, 6)])
    cover = Polygon([(0, 6), (10, 6), (10, 9), (0, 9)])
    planes = [(0.0, -0.333, 4.0), (0.0, -0.084, 2.504)]
    pitches = [
        math.degrees(math.atan(0.333)),
        math.degrees(math.atan(0.084)),
    ]
    return [main_slope, cover], planes, pitches


def test_cover_junction_is_not_a_valley():
    polygons, planes, pitches = _cover_pair()
    verdict = _classify_emitted_pair(
        polygons[0], planes[0], pitches[0],
        polygons[1], planes[1], pitches[1],
    )
    assert verdict == "cover_junction"
    totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    assert pair_classes[frozenset((0, 1))] == "cover_junction"
    assert totals["valley"] == 0.0
    assert totals["cover_junction"] == pytest.approx(10.0 * _FT_PER_M, abs=0.35)


def _pitch_break_pair():
    """One drainage path at two pitches (0.5 over 0.25): water
    crosses the seam; neither section is near-flat."""
    upper = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    lower = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    planes = [(0.0, -0.5, 5.0), (0.0, -0.25, 3.75)]
    pitches = [
        math.degrees(math.atan(0.5)),
        math.degrees(math.atan(0.25)),
    ]
    return [upper, lower], planes, pitches


def test_pitch_break_is_pitch_change_not_valley():
    polygons, planes, pitches = _pitch_break_pair()
    verdict = _classify_emitted_pair(
        polygons[0], planes[0], pitches[0],
        polygons[1], planes[1], pitches[1],
    )
    assert verdict == "pitch_change"
    totals, _ = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    assert totals["valley"] == 0.0
    assert totals["cover_junction"] == 0.0
    assert totals["pitch_change"] == pytest.approx(10.0 * _FT_PER_M, abs=0.35)

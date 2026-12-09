"""D3: step / wall totals in edge_lengths_lf (pro-comparison
2026-12-08, Ave148 + Weston).

The pro reports carry step and wall flashing lengths as their own
line items (Ave148: step 38.1 ft, wall 3.0 ft; Weston: wall
21.5 ft). The service's edge_lengths_lf never carried the keys at
any house: the only step evidence in the geometry — the Phase 5e
step signature (two near-parallel planes offset in height along
their whole shared border, _pair_step_signature) — was folded
into pitch_change by the emitted classifier, and for fitted pairs
suppressed entirely, so the seam shipped under its chord class
(Ave148's step pair shipped as valley). _drawing_quality even
counts seam_step_chains (1 at Ave148), proving the step seams are
in the drawing while the totals deny them.

Pinned here, with fixtures whose step/wall lengths are known
exactly:

* a step pair whose border runs UP the slope (the vertical riser
  is crossed by step flashing) measures as `step`, at the seam's
  true 3D length;
* a step pair whose border runs LEVEL along a contour (the riser
  is a horizontal wall base — apron/wall flashing) measures as
  `wall`, at its true length;
* the classification fires for fitted pairs too (the emitted
  totals measure the shipped drawing; the Phase 5e fitted-pair
  suppression protected the FITTED totals, which keep their gate);
* every totals dict carries both keys (0.0 when no such seam
  exists) so the payload schema is stable;
* the totals equal the stamped segments' sums, and
  validate_roof_labels fails a payload whose step total was
  dropped while the drawing still stamps step segments.
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from pyproj import CRS, Transformer
from shapely.geometry import Polygon
from shapely.ops import unary_union

from main import (
    _FT_PER_M,
    _classify_emitted_pair,
    _emitted_edge_totals,
    _emitted_ring_area_sqft,
    _emitted_totals_and_classes,
    _largest_polygon_part,
    validate_roof_labels,
)

PITCH = math.degrees(math.atan(0.4))


def _outline(polygons):
    outline = _largest_polygon_part(unary_union(polygons))
    assert outline is not None
    return outline


def _step_pair():
    """Two 0.4-slope facets side by side, the right one offset
    +1.0 m in height along the whole shared border (x = 5, running
    up the slope): a physical step. The border's plan length is
    10 m and it climbs 0.4 * 10 = 4 m, so its 3D length is
    sqrt(10^2 + 4^2) m."""
    a = Polygon([(0, 0), (5, 0), (5, 10), (0, 10)])
    b = Polygon([(5, 0), (10, 0), (10, 10), (5, 10)])
    planes = [(0.0, 0.4, 0.0), (0.0, 0.4, 1.0)]
    return [a, b], planes, [PITCH, PITCH]


def _wall_pair():
    """The same offset pair stacked along the slope: the shared
    border (y = 5) runs level along a contour — a horizontal wall
    base. Its 3D length is its plan length, 10 m (the planes do
    not rise along it)."""
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    planes = [(0.0, 0.4, 0.0), (0.0, 0.4, 1.0)]
    return [a, b], planes, [PITCH, PITCH]


STEP_3D_FT = math.hypot(10.0, 4.0) * _FT_PER_M  # 35.3 ft
WALL_3D_FT = 10.0 * _FT_PER_M  # 32.8 ft


def test_step_pair_measures_as_step_at_its_true_length():
    polygons, planes, pitches = _step_pair()
    verdict = _classify_emitted_pair(
        polygons[0], planes[0], pitches[0],
        polygons[1], planes[1], pitches[1],
    )
    assert verdict == "step"
    totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    assert pair_classes[frozenset((0, 1))] == "step"
    assert totals["step"] == pytest.approx(STEP_3D_FT, abs=0.35)
    assert totals["wall"] == 0.0
    # The step length is not also hiding in pitch_change/valley.
    assert totals["pitch_change"] == 0.0
    assert totals["valley"] == 0.0


def test_level_step_pair_measures_as_wall_at_its_true_length():
    polygons, planes, pitches = _wall_pair()
    verdict = _classify_emitted_pair(
        polygons[0], planes[0], pitches[0],
        polygons[1], planes[1], pitches[1],
    )
    assert verdict == "wall"
    totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons)
    )
    assert pair_classes[frozenset((0, 1))] == "wall"
    assert totals["wall"] == pytest.approx(WALL_3D_FT, abs=0.35)
    assert totals["step"] == 0.0
    assert totals["pitch_change"] == 0.0


def test_step_classification_fires_for_fitted_pairs_on_emitted_rings():
    """The Ave148 shape: both facets are FITTED (step_from_index
    at the facet count gated the step classification off, and the
    pair shipped as valley). The emitted measurement of the
    shipped drawing must still report the step."""
    polygons, planes, pitches = _step_pair()
    totals, pair_classes = _emitted_edge_totals(
        polygons, planes, pitches, _outline(polygons),
        step_from_index=2,
    )
    assert pair_classes[frozenset((0, 1))] == "step"
    assert totals["step"] == pytest.approx(STEP_3D_FT, abs=0.35)


def _fitted_facet(polygon, plane):
    ring = [[x, y] for x, y in list(polygon.exterior.coords)]
    return {
        "boundary_xy": ring,
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(plane)},
        "pitch_degrees": PITCH,
    }


def test_fitted_path_measures_step_at_its_true_length():
    """REPORT D3's pinned root: _compute_edge_lengths (the fitted
    totals) initialised exactly six classes and no path added
    step/wall. The same step pair must measure step here too —
    whichever totals ship, the class is real."""
    from main import _compute_edge_lengths

    polygons, planes, _pitches = _step_pair()
    facets = [_fitted_facet(p, pl) for p, pl in zip(polygons, planes)]
    totals = _compute_edge_lengths(facets)
    assert totals is not None
    assert totals["step"] == pytest.approx(STEP_3D_FT, abs=0.35)
    assert totals["wall"] == 0.0
    assert totals["valley"] == 0.0
    assert totals["pitch_change"] == 0.0


def test_fitted_path_measures_wall_at_its_true_length():
    from main import _compute_edge_lengths

    polygons, planes, _pitches = _wall_pair()
    facets = [_fitted_facet(p, pl) for p, pl in zip(polygons, planes)]
    totals = _compute_edge_lengths(facets)
    assert totals is not None
    assert totals["wall"] == pytest.approx(WALL_3D_FT, abs=0.35)
    assert totals["step"] == 0.0


def test_fitted_step_verdict_outranks_the_frozen_chord_class():
    """Ave148's shape on the fitted path: the pair's frozen class
    (recorded in the pre-step/wall taxonomy) is valley. Letting
    it win would keep step unmeasurable on this path."""
    from main import _compute_edge_lengths

    polygons, planes, _pitches = _step_pair()
    facets = [_fitted_facet(p, pl) for p, pl in zip(polygons, planes)]
    totals = _compute_edge_lengths(facets, frozen_pair_classes={(0, 1): "valley"})
    assert totals is not None
    assert totals["step"] == pytest.approx(STEP_3D_FT, abs=0.35)
    assert totals["valley"] == 0.0


def test_totals_always_carry_step_and_wall_keys():
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    planes = [(0.0, 0.4, 0.0), (0.0, -0.4, 4.0)]
    totals, _ = _emitted_edge_totals(
        [a, b], planes, [PITCH, PITCH], _outline([a, b])
    )
    assert totals["step"] == 0.0
    assert totals["wall"] == 0.0


# ----------------------------------------------------------------
# End to end on serialized facets: stamps + totals + label check
# ----------------------------------------------------------------

LAT0, LON0 = 25.9, -80.3


def _transformers():
    crs = CRS.from_proj4(
        f"+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    from_local = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    return to_local, from_local


def _facet_dict(from_local, polygon, plane):
    ring = []
    for x, y in list(polygon.exterior.coords)[:-1]:
        lon, lat = from_local.transform(x, y)
        a, b, c = plane
        ring.append([round(lat, 7), round(lon, 7), round(a * x + b * y + c, 3)])
    ring.append(ring[0])
    return {
        "id": "facet-x",
        "boundary_latlon": ring,
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(plane)},
        "pitch_degrees": PITCH,
        "pitch_rise_per_12": round(math.hypot(plane[0], plane[1]) * 12.0, 2),
        "area_sqft": 0.0,
        "squares": 0.0,
        "structure": "main_house",
        "section_id": "main",
        "section_label": "Main house",
    }


def _step_facets():
    to_local, from_local = _transformers()
    polygons, planes, _pitches = _step_pair()
    facets = []
    for polygon, plane in zip(polygons, planes):
        facet = _facet_dict(from_local, polygon, plane)
        facet["area_sqft"] = round(_emitted_ring_area_sqft(facet, to_local), 1)
        facet["squares"] = round(facet["area_sqft"] / 100.0, 3)
        facets.append(facet)
    result = _emitted_totals_and_classes(
        facets, to_local, [None, None], step_from_index=2
    )
    assert result is not None
    totals, classes = result
    for facet, facet_classes in zip(facets, classes):
        facet["edge_classes"] = facet_classes
    return facets, totals


def test_emitted_path_stamps_step_and_totals_match_the_stamps():
    facets, totals = _step_facets()
    assert totals["step"] == pytest.approx(STEP_3D_FT, abs=0.35)
    assert totals["wall"] == 0.0
    stamped = [cls for facet in facets for cls in facet["edge_classes"]]
    assert "step" in stamped
    headline = sum(facet["area_sqft"] for facet in facets)
    check = validate_roof_labels(facets, totals, headline, None)
    assert check["passed"], check["failures"]


def test_label_check_fails_when_the_step_total_is_dropped():
    """The D3 failure shape as a label inconsistency: the drawing
    stamps step segments but the totals deny them."""
    facets, totals = _step_facets()
    headline = sum(facet["area_sqft"] for facet in facets)
    dropped = dict(totals, step=0.0)
    check = validate_roof_labels(facets, dropped, headline, None)
    assert not check["passed"]
    assert any("step" in failure for failure in check["failures"])
    missing = {key: value for key, value in totals.items() if key != "step"}
    check = validate_roof_labels(facets, missing, headline, None)
    assert not check["passed"]
    assert any("step" in failure for failure in check["failures"])

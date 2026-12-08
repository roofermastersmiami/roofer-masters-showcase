"""Label correctness (baseline audit 2026-12-07, fixes (b) + (d)).

The defects pinned here, from the audit of the live payloads:

* Two measurement systems — facet areas and the headline were
  summed from the fitted geometry while the drawing shipped the
  tiling rings, so per-facet area labels were wrong by up to
  +795 sq ft (Miramar facet-1) and the headline differed from
  the drawing sum on 5 of 7 houses. Fix (b): when the drawing is
  ready, each facet's area derives from its emitted ring
  (plan / cos(pitch)); the headline then equals the drawing sum
  by construction, and the fitted area survives as
  `area_sqft_fitted`.

* One physical line, two classes — the two facets sharing a
  segment stamped it differently (rake from one side, hip from
  the other), and class totals diverged from the classified
  segments' sums (Miramar rake: printed 10.2 lf vs segment sum
  24.0 lf). Fix (d): _reconcile_shared_segment_classes resolves
  every shared line to the pair classification's single
  decision, the perimeter totals are re-measured from the final
  stamps, and validate_roof_labels fails any finished payload
  whose labels stop describing its drawing.

Synthetic geometry only; the validation houses are covered by
the local validation runs (results-headline-rings).
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from pyproj import CRS, Transformer
from shapely.geometry import Polygon

from main import (
    _FT_PER_M,
    _SQFT_PER_SQM,
    _detachable_sections_payload,
    _emitted_ring_area_sqft,
    _emitted_totals_and_classes,
    _main_house_facets,
    _perimeter_totals_from_stamps,
    _reconcile_shared_segment_classes,
    _scope_review_payload,
    _tag_detachable_sections,
    validate_roof_labels,
)

LAT0, LON0 = 25.9, -80.3


def _transformers():
    crs = CRS.from_proj4(
        f"+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    from_local = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    return to_local, from_local


def _facet_dict(from_local, polygon, plane, pitch_deg, area_sqft):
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
        "pitch_degrees": pitch_deg,
        "pitch_rise_per_12": round(math.hypot(plane[0], plane[1]) * 12.0, 2),
        "area_sqft": area_sqft,
        "squares": round(area_sqft / 100.0, 3),
    }


def _gable_facets():
    """Two 10x5 m facets at slope 0.4 meeting at a ridge, with
    areas set to the ring-derived values so the payload is
    internally consistent."""
    to_local, from_local = _transformers()
    a_poly = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b_poly = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    planes = [(0.0, 0.4, 0.0), (0.0, -0.4, 4.0)]
    pitch = math.degrees(math.atan(0.4))
    facets = []
    for polygon, plane in zip([a_poly, b_poly], planes):
        facet = _facet_dict(from_local, polygon, plane, pitch, 0.0)
        facet["area_sqft"] = round(_emitted_ring_area_sqft(facet, to_local), 1)
        facets.append(facet)
    totals, classes = _emitted_totals_and_classes(
        facets, to_local, [None, None], step_from_index=2
    )
    assert totals is not None
    for facet, facet_classes in zip(facets, classes):
        facet["edge_classes"] = facet_classes
        facet["structure"] = "main_house"
        facet["section_id"] = "main"
        facet["section_label"] = "Main house"
    return facets, totals


# ----------------------------------------------------------------
# Fix (b): ring-derived areas
# ----------------------------------------------------------------


def test_ring_area_is_plan_over_cos_pitch():
    _to_local, from_local = _transformers()
    to_local, _ = _transformers()
    polygon = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    plane = (0.0, 0.4, 0.0)
    pitch = math.degrees(math.atan(0.4))
    facet = _facet_dict(from_local, polygon, plane, pitch, 0.0)
    expected = 50.0 / math.cos(math.radians(pitch)) * _SQFT_PER_SQM
    # The ring reaches the helper through the serialized lat/lon
    # form (7-decimal rounding), which costs ~0.1% of the plan
    # area — the tolerance covers exactly that, nothing more.
    assert _emitted_ring_area_sqft(facet, to_local) == pytest.approx(
        expected, rel=2e-3
    )


def test_ring_area_rejects_degenerate_ring():
    to_local, from_local = _transformers()
    facet = _facet_dict(
        from_local,
        Polygon([(0, 0), (10, 0), (10, 5), (0, 5)]),
        (0.0, 0.4, 0.0),
        20.0,
        0.0,
    )
    facet["boundary_latlon"] = facet["boundary_latlon"][:2]
    assert _emitted_ring_area_sqft(facet, to_local) is None


# ----------------------------------------------------------------
# Fix (d): one class per physical line + totals from stamps
# ----------------------------------------------------------------


def test_reconcile_resolves_pair_class_over_perimeter_verdict():
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    polygons = [a, b]
    # Facet A stamps the shared segment (0,5)-(10,5) with the
    # pair's class; facet B stamps the same physical line as a
    # perimeter rake from its own plane — the audit's conflict.
    classes = [
        ["eave", "rake", "hip", "rake"],
        ["rake", "rake", "eave", "rake"],
    ]
    pair_classes = {frozenset((0, 1)): "hip"}
    reconciled, resolved = _reconcile_shared_segment_classes(
        polygons, classes, pair_classes
    )
    assert resolved == 1
    # Ring order: A runs (0,0)->(10,0)->(10,5)->(0,5), so the
    # shared segment is index 2; B runs (0,5)->(10,5)->..., index 0.
    assert reconciled[0][2] == "hip"
    assert reconciled[1][0] == "hip"


def test_reconcile_resolves_offset_vertices_by_overlap():
    """The NW 4th 2875 pattern: the two sides of one physical
    line carry vertices ~1 cm apart (conditioning drift), so
    exact endpoint keys never group them — one side stamps the
    pair's class, the other a perimeter verdict. The overlap
    pass must still resolve the line to the pair's class."""
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0.01, 5.01), (10.01, 5.01), (10.01, 10), (0.01, 10)])
    classes = [
        ["eave", "rake", "hip", "rake"],
        ["rake", "rake", "eave", "rake"],
    ]
    reconciled, resolved = _reconcile_shared_segment_classes(
        [a, b], classes, {frozenset((0, 1)): "hip"}
    )
    assert resolved >= 1
    assert reconciled[0][2] == "hip"
    assert reconciled[1][0] == "hip"


def test_reconcile_leaves_agreeing_classes_untouched():
    a = Polygon([(0, 0), (10, 0), (10, 5), (0, 5)])
    b = Polygon([(0, 5), (10, 5), (10, 10), (0, 10)])
    classes = [
        ["eave", "rake", "ridge", "rake"],
        ["ridge", "rake", "eave", "rake"],
    ]
    reconciled, resolved = _reconcile_shared_segment_classes(
        [a, b], classes, {frozenset((0, 1)): "ridge"}
    )
    assert resolved == 0
    assert reconciled == classes


def test_perimeter_totals_equal_the_stamped_segments():
    polygons = [
        Polygon([(0, 0), (10, 0), (10, 5), (0, 5)]),
        Polygon([(0, 5), (10, 5), (10, 10), (0, 10)]),
    ]
    planes = [(0.0, 0.4, 0.0), (0.0, -0.4, 4.0)]
    classes = [
        ["eave", "rake", "ridge", "rake"],
        ["ridge", "rake", "eave", "rake"],
    ]
    totals = _perimeter_totals_from_stamps(polygons, classes, planes)
    # Two 10 m eaves (flat plan length, dz=0 along x at slope in y
    # only for the low edges: dz over the segment is 0), four 5 m
    # rakes at slope 0.4.
    assert totals["eave"] == pytest.approx(20.0 * _FT_PER_M, abs=0.15)
    assert totals["rake"] == pytest.approx(
        4 * math.hypot(5.0, 2.0) * _FT_PER_M, abs=0.15
    )


def test_emitted_path_totals_match_classified_segments():
    """The whole emitted path (totals + classes together) must
    satisfy the audit's consistency property for the perimeter
    classes exactly: totals are the stamps' sums by construction."""
    facets, totals = _gable_facets()
    assert totals["eave"] > 0 and totals["rake"] > 0
    result = validate_roof_labels(
        facets, totals, round(sum(f["area_sqft"] for f in facets), 1)
    )
    assert result["passed"], result["failures"]


# ----------------------------------------------------------------
# validate_roof_labels: each failure mode fires
# ----------------------------------------------------------------


def test_label_check_passes_on_a_consistent_payload():
    facets, totals = _gable_facets()
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, totals, headline)
    assert result["passed"], result["failures"]
    assert result["details"]["shared_segment_class_conflicts"] == 0


def test_label_check_fails_on_fitted_area_labels():
    """The pre-fix defect: areas from the fitted partition, not
    the drawn rings (here: +30% on one facet)."""
    facets, totals = _gable_facets()
    facets[0]["area_sqft"] = round(facets[0]["area_sqft"] * 1.3, 1)
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, totals, headline)
    assert not result["passed"]
    assert any("ring-derived" in f for f in result["failures"])


def test_label_check_fails_on_headline_mismatch():
    facets, totals = _gable_facets()
    headline = round(sum(f["area_sqft"] for f in facets), 1) + 25.0
    result = validate_roof_labels(facets, totals, headline)
    assert not result["passed"]
    assert any("headline" in f for f in result["failures"])


def test_label_check_fails_on_shared_segment_conflict():
    facets, totals = _gable_facets()
    # The ridge segment: facet-1 stamps it ridge; make facet-2
    # call the same physical line a rake.
    ridge_at = facets[0]["edge_classes"].index("ridge")
    facets[1]["edge_classes"] = [
        "rake" if cls == "ridge" else cls for cls in facets[1]["edge_classes"]
    ]
    assert facets[0]["edge_classes"][ridge_at] == "ridge"
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, totals, headline)
    assert not result["passed"]
    assert any("two different classes" in f for f in result["failures"])


def test_label_check_fails_on_class_total_mismatch():
    facets, totals = _gable_facets()
    bad_totals = dict(totals)
    bad_totals["rake"] = bad_totals["rake"] + 12.0
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, bad_totals, headline)
    assert not result["passed"]
    assert any("class total rake" in f for f in result["failures"])


def test_label_check_fails_on_missing_labels():
    facets, totals = _gable_facets()
    facets[1]["pitch_rise_per_12"] = None
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, totals, headline)
    assert not result["passed"]
    assert any("missing pitch or area" in f for f in result["failures"])

    facets, totals = _gable_facets()
    del facets[0]["edge_classes"]
    result = validate_roof_labels(facets, totals, headline)
    assert not result["passed"]
    assert any("missing classes" in f for f in result["failures"])


def test_label_check_fails_on_pitch_mismatch():
    facets, totals = _gable_facets()
    facets[0]["pitch_rise_per_12"] = facets[0]["pitch_rise_per_12"] + 1.0
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, totals, headline)
    assert not result["passed"]
    assert any("plane-model pitch" in f for f in result["failures"])


# ----------------------------------------------------------------
# Detachable sections (scope decision 2026-12-07): the split keys
# on structural evidence — cover-junction-only attachment below
# the house eave line — never on pitch alone.
# ----------------------------------------------------------------


def _section_facet(fid, ring_ll, pitch_deg, area, classes):
    return {
        "id": fid,
        "boundary_latlon": ring_ll,
        "pitch_degrees": pitch_deg,
        "pitch_rise_per_12": round(math.tan(math.radians(pitch_deg)) * 12.0, 2),
        "area_sqft": area,
        "edge_classes": classes,
        "plane_model": {
            "z_equals_ax_plus_by_plus_c": [
                0.0, math.tan(math.radians(pitch_deg)), 0.0
            ]
        },
    }


def _cover_house():
    """A pitched facet (z 4.3..6.0) and a near-flat facet
    (z 3.85..4.13) sharing one cover-junction seam — the Hialeah
    2602 patio-cover signature."""
    house_ring = [
        [25.9000, -80.3000, 4.3], [25.9000, -80.2990, 4.3],
        [25.9009, -80.2990, 6.0], [25.9009, -80.3000, 6.0],
        [25.9000, -80.3000, 4.3],
    ]
    cover_ring = [
        [25.8995, -80.3000, 3.85], [25.8995, -80.2990, 3.85],
        [25.9000, -80.2990, 4.13], [25.9000, -80.3000, 4.13],
        [25.8995, -80.3000, 3.85],
    ]
    house = _section_facet(
        "facet-1", house_ring, 18.0, 900.0,
        ["cover_junction", "rake", "ridge", "eave"],
    )
    cover = _section_facet(
        "facet-2", cover_ring, 4.8, 260.0,
        ["eave", "eave", "cover_junction", "rake"],
    )
    return [house, cover]


def test_appended_cover_splits_with_reason_and_subtotal():
    facets = _cover_house()
    _tag_detachable_sections(facets)
    house, cover = facets
    assert house["structure"] == "main_house"
    assert cover["structure"] == "detachable"
    assert cover["section_label"] == "Patio cover — detachable structure"
    assert "cover-junction" in cover["section_reason"]
    assert "below the main roof's eave line" in cover["section_reason"]
    sections = _detachable_sections_payload(facets)
    assert len(sections) == 1
    assert sections[0]["area_sqft"] == 260.0
    assert sections[0]["facet_ids"] == ["facet-2"]
    # The headline is the main house only.
    assert sum(f["area_sqft"] for f in _main_house_facets(facets)) == 900.0


def test_flat_section_with_system_seams_stays_in_house():
    """A flat section tied into the house drainage by a valley
    (West Park / Miramar signature) is HOUSE, however flat."""
    facets = _cover_house()
    facets[1]["edge_classes"] = ["eave", "eave", "valley", "rake"]
    facets[0]["edge_classes"] = ["valley", "rake", "ridge", "eave"]
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    assert facets[1]["section_label"] == "Main house — flat section"
    assert _detachable_sections_payload(facets) == []


def test_flat_section_rising_into_house_band_stays_and_flags():
    """Cover-junction-only attachment but the flat surface rises
    into the pitched facets' height band (Hialeah 839's
    signature): stays in the house, flagged for scope review."""
    facets = _cover_house()
    # Raise the cover so its top is inside the house's band.
    facets[1]["boundary_latlon"] = [
        [p[0], p[1], p[2] + 1.2] for p in facets[1]["boundary_latlon"]
    ]
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    review = _scope_review_payload(facets)
    assert review is not None and review["needed"]
    assert "drains as part of the house roof" in review["items"][0]["reason"]


def test_label_check_fails_when_headline_includes_detachable():
    facets = _cover_house()
    _tag_detachable_sections(facets)
    sections = _detachable_sections_payload(facets)
    totals = {"ridge": 0.0, "hip": 0.0, "valley": 0.0, "eave": 0.0,
              "rake": 0.0, "pitch_change": 0.0, "cover_junction": 0.0}
    result = validate_roof_labels(facets, totals, 1160.0, sections)
    assert not result["passed"]
    assert any("includes detachable" in f for f in result["failures"])
    # The correct main-house headline passes the scope checks
    # (other failures from the synthetic totals are irrelevant).
    result = validate_roof_labels(facets, totals, 900.0, sections)
    assert not any(
        "headline" in f or "detachable" in f for f in result["failures"]
    )


def test_label_check_fails_on_unlabeled_or_misadded_section():
    facets = _cover_house()
    _tag_detachable_sections(facets)
    sections = _detachable_sections_payload(facets)
    sections[0]["label"] = None
    sections[0]["area_sqft"] = 100.0
    totals = {"ridge": 0.0, "hip": 0.0, "valley": 0.0, "eave": 0.0,
              "rake": 0.0, "pitch_change": 0.0, "cover_junction": 0.0}
    result = validate_roof_labels(facets, totals, 900.0, sections)
    assert not result["passed"]
    assert any("missing label" in f for f in result["failures"])
    assert any("subtotal" in f for f in result["failures"])


def test_label_check_fails_on_dropped_class_total():
    """The 2602 pitch_change failure mode (Fredy's acceptance
    criterion): a line type present in the geometry whose total
    was silently dropped to 0 — or omitted — fails the check, as
    does a total for a class the geometry does not contain."""
    facets, totals = _gable_facets()
    # The gable geometry has ridge + eave + rake only.
    dropped = dict(totals)
    dropped["rake"] = 0.0
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, dropped, headline)
    assert not result["passed"]
    assert any(
        "class presence: rake" in f for f in result["failures"]
    )
    omitted = dict(totals)
    del omitted["rake"]
    result = validate_roof_labels(facets, omitted, headline)
    assert not result["passed"]
    assert any(
        "class presence: rake" in f and "missing" in f
        for f in result["failures"]
    )
    phantom = dict(totals)
    phantom["valley"] = 42.0
    result = validate_roof_labels(facets, phantom, headline)
    assert not result["passed"]
    assert any(
        "class presence: valley" in f for f in result["failures"]
    )
    # And the consistent payload reports its presence table.
    result = validate_roof_labels(facets, totals, headline)
    assert result["passed"], result["failures"]
    presence = result["details"]["class_presence"]
    assert presence["ridge"]["geometry_lf"] > 0
    assert presence["ridge"]["printed_lf"] == totals["ridge"]
    assert presence["valley"]["geometry_lf"] == 0.0


def test_label_check_exempts_curved_facets_from_ring_area():
    """A cone facet's printed area is its true curved-surface
    area, which is NOT its chord ring's plan/cos area — the
    ring-area check must not fail it."""
    facets, totals = _gable_facets()
    facets[0]["curved"] = {"kind": "cone", "radius_m": 3.0, "slope": 0.5}
    facets[0]["area_sqft"] = round(facets[0]["area_sqft"] * 1.2, 1)
    headline = round(sum(f["area_sqft"] for f in facets), 1)
    result = validate_roof_labels(facets, totals, headline)
    assert not any("ring-derived" in f for f in result["failures"])

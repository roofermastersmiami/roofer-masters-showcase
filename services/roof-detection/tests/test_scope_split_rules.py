"""Scope-rule consistency (pro-comparison 2026-12-08, REPORT D7/D8).

Fredy's scope rule (2026-12-07): patio covers, sheds, additions and
separate buildings are ALWAYS separated from the main house — never
silently merged, never silently dropped. The comparison run showed
the rule firing inconsistently:

* Hialeah 839 / Heron — a near-flat section attached ONLY by
  cover-junction seams was kept in the main house because its top
  entered the house facets' global height band, while the same
  junction geometry split at Francisco and SW302. The band test
  compares against the wrong height: a cover dying into a slope
  partway up sits above the house's far-side eave by construction.
  The Stage A test is junction-local — the section's top against
  the house surface WHERE THEY JOIN.
* Ballantrae — the footprint matcher accepted a 6,007 sq ft
  multi-unit strip whole (score 105.0, "address point inside
  footprint") and measured the entire building as one unit's roof.
  No unit boundary exists in the data, so the honest minimum is a
  scope flag, not a confident whole-strip measurement.
* Heron — a separate ~99 sq ft building never reached measurement:
  the candidate pool's 150 sq ft floor discarded its footprint
  before detached-structure classification could see it, and the
  classification itself only ran under include_outbuilding, so the
  default payload dropped it silently.
* NW60 — a ~120 sq ft attached rectangle inside the footprint was
  never drawn (no facet claimed that part of the footprint) and
  triggered neither the split nor any flag.

Synthetic geometry only, following the patterns of
test_label_correctness.py / test_service.py / test_locate_latency.py.
"""

import asyncio
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.testclient import TestClient
from shapely.geometry import Point, Polygon, mapping

import main as roof_service
from main import (
    _classify_detached_structures,
    _detachable_sections_payload,
    _footprint_coverage_review,
    _footprint_extent_review,
    _scope_review_payload,
    _tag_detachable_sections,
)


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


# ----------------------------------------------------------------
# (a) The detachable split: junction-local height test
# ----------------------------------------------------------------


def _band_house(cover_lift_m=0.0):
    """The Hialeah 839 signature: a pitched facet whose LOW point
    (4.64 m, a far-side eave) sits below the cover's top (5.04 m),
    but the cover joins the house along a seam at 4.85-4.95 m — it
    dies into the slope at the junction, exactly like Francisco.
    The flat facet's only seam with the house is a cover junction.
    """
    house_ring = [
        [25.9000, -80.3000, 4.95], [25.9000, -80.2990, 4.85],
        [25.9009, -80.2990, 6.90], [25.9009, -80.3000, 6.90],
        [25.90045, -80.3005, 4.64],
        [25.9000, -80.3000, 4.95],
    ]
    cover_ring = [
        [25.9000, -80.3000, 5.04 + cover_lift_m],
        [25.9000, -80.2990, 4.99 + cover_lift_m],
        [25.8995, -80.2990, 4.88 + cover_lift_m],
        [25.8995, -80.3000, 4.90 + cover_lift_m],
        [25.9000, -80.3000, 5.04 + cover_lift_m],
    ]
    house = _section_facet(
        "facet-1", house_ring, 17.0, 900.0,
        ["cover_junction", "rake", "ridge", "eave", "eave"],
    )
    cover = _section_facet(
        "facet-2", cover_ring, 1.2, 547.0,
        ["cover_junction", "eave", "eave", "eave"],
    )
    return [house, cover]


def test_cover_junction_section_rising_into_house_band_still_splits():
    facets = _band_house()
    _tag_detachable_sections(facets)
    house, cover = facets
    assert house["structure"] == "main_house"
    assert cover["structure"] == "detachable"
    sections = _detachable_sections_payload(facets)
    assert len(sections) == 1
    assert sections[0]["facet_ids"] == ["facet-2"]
    assert sections[0]["area_sqft"] == 547.0
    # A split section needs no scope review.
    assert _scope_review_payload(facets) is None


def test_cover_towering_above_the_junction_stays_and_flags():
    """The guard the height test exists for, at the right place:
    a flat section whose top rises well above the house surface
    AT THE JUNCTION is not an appended cover — it stays in the
    house and raises scope_review."""
    facets = _band_house(cover_lift_m=1.2)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    review = _scope_review_payload(facets)
    assert review is not None and review["needed"]
    assert "drains as part of the house roof" in review["items"][0]["reason"]


def _mid_slope_house(junction_top_z=5.42):
    """The Heron signature (pro-comparison round 2 regression):
    a large near-flat section whose only seams with the house are
    cover junctions and whose top passes the junction-height
    test, but the junction itself climbs partway up the joined
    slope — house band 4.89-6.07 m, the seam's house-side top at
    `junction_top_z`. A cover fastens at the eave line (the seam
    in the slope's lower band); a flat section of the house's own
    roof dies into the slope mid-height."""
    house_ring = [
        [25.9000, -80.3000, 4.89], [25.9000, -80.2990, junction_top_z],
        [25.9009, -80.2990, 6.07], [25.9009, -80.3000, 6.07],
        [25.9000, -80.3000, 4.89],
    ]
    flat_ring = [
        [25.9000, -80.3000, 5.13], [25.9000, -80.2990, 5.31],
        [25.8995, -80.2990, 5.20], [25.8995, -80.3000, 5.05],
        [25.9000, -80.3000, 5.13],
    ]
    house = _section_facet(
        "facet-1", house_ring, 11.3, 437.0,
        ["cover_junction", "rake", "ridge", "rake"],
    )
    flat = _section_facet(
        "facet-2", flat_ring, 1.4, 1210.0,
        ["cover_junction", "eave", "eave", "eave"],
    )
    return [house, flat]


def test_mid_slope_junction_does_not_split_on_classification_alone():
    """Round 3 corroboration bar: junction top at 45% of the
    joined facet's height band (Heron's measured 0.45) — every
    round-2 test passes, yet the section stays in the house and
    the payload flags it for scope review with the reason."""
    facets = _mid_slope_house()
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    assert _detachable_sections_payload(facets) == []
    review = _scope_review_payload(facets)
    assert review is not None and review["needed"]
    assert "junction climbs to 45%" in review["items"][0]["reason"]


def test_eave_line_junction_still_splits():
    """The same geometry with the junction top at 30% of the
    joined facet's band — inside the corroboration bar, the
    cover still splits (the true covers measure 0.01-0.27)."""
    facets = _mid_slope_house(junction_top_z=5.24)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    sections = _detachable_sections_payload(facets)
    assert len(sections) == 1
    assert sections[0]["facet_ids"] == ["facet-2"]


# ----------------------------------------------------------------
# (b) Footprint extent: a multi-unit strip must not ship silently
# ----------------------------------------------------------------

# ~32 m x ~19 m, ~6,500 sq ft — one long attached strip building,
# beyond the typical single-residence footprint band.
_STRIP = Polygon([
    (-80.31610, 25.91321), (-80.31578, 25.91321),
    (-80.31578, 25.91338), (-80.31610, 25.91338),
    (-80.31610, 25.91321),
])
_STRIP_CENTRE = (25.913295, -80.31594)
# The subject unit's address point: inside the strip but ~13 m
# west of its centre — one end unit, not the building's middle.
_STRIP_UNIT_POINT = (25.913295, -80.31607)

_HOUSE = Polygon([
    (-80.30010, 25.90000), (-80.29990, 25.90000),
    (-80.29990, 25.90015), (-80.30010, 25.90015),
    (-80.30010, 25.90000),
])


def test_strip_footprint_with_off_centre_unit_point_is_flagged():
    review = _footprint_extent_review(_STRIP, *_STRIP_UNIT_POINT)
    assert review is not None
    assert review["needed"] is True
    assert "scope review" in review["reason"]
    assert review["area_sqft"] > 6000.0
    assert review["centroid_offset_ratio"] > 0.4


def test_large_footprint_centred_on_the_address_point_is_not_flagged():
    # A genuinely large single house: big footprint, but the
    # address point sits at its centre — no unit-extent evidence.
    review = _footprint_extent_review(_STRIP, *_STRIP_CENTRE)
    assert review is None


def test_typical_house_footprint_is_not_flagged():
    review = _footprint_extent_review(_HOUSE, 25.900075, -80.30000)
    assert review is None


class _FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


def _fake_client(features):
    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def get(self, url, params=None):
            if "Broward_BuildingFootPrints" in url:
                return _FakeResponse({"features": features})
            return _FakeResponse({"features": []})

        async def post(self, *args, **kwargs):
            return _FakeResponse({"elements": []})

    return FakeAsyncClient


def _broward_feature(object_id, polygon):
    return {
        "type": "Feature",
        "properties": {
            "OBJECTID": object_id, "AREA": 1000,
            "COUNTY_NAM": "Broward", "capture_dates_range": "2020",
        },
        "geometry": mapping(polygon),
    }


def test_get_footprint_records_extent_review_for_a_strip(monkeypatch):
    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _fake_client([_broward_feature(11, _STRIP)]),
    )
    polygon, metadata = asyncio.run(
        roof_service.get_footprint(*_STRIP_UNIT_POINT, "7136 Strip Court")
    )
    assert polygon is not None
    extent = metadata.get("extent_review")
    assert extent is not None and extent["needed"] is True
    assert any(
        "scope review" in basis for basis in metadata["selection"]["basis"]
    )


# ----------------------------------------------------------------
# (b2) Parcel unit bounding (round 7): when the extent signature
# fires and the county parcel layer independently puts the subject
# unit on its own parcel inside the strip, the measured footprint
# is the building's share of that parcel — two county layers
# corroborating the unit boundary. Any missing corroboration keeps
# the whole-strip measurement plus the extent scope review.
# ----------------------------------------------------------------

# The subject unit's parcel: covers the western ~40% of the strip
# (and ground beyond it), so the strip ∩ parcel is the unit's
# share of the building, ~2,800 sq ft.
_UNIT_PARCEL = Polygon([
    (-80.31612, 25.91319), (-80.31596, 25.91319),
    (-80.31596, 25.91340), (-80.31612, 25.91340),
    (-80.31612, 25.91319),
])
# A parcel covering the whole strip: the intersection is the whole
# building, which corroborates nothing about a unit boundary.
_WHOLE_PARCEL = Polygon([
    (-80.31612, 25.91319), (-80.31576, 25.91319),
    (-80.31576, 25.91340), (-80.31612, 25.91340),
    (-80.31612, 25.91319),
])


def _fake_client_with_parcel(features, parcel):
    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def get(self, url, params=None):
            if "Parcelpoly_gdb" in url:
                feats = [] if parcel is None else [{
                    "type": "Feature",
                    "properties": {"OBJECTID": 77, "FOLIO": "3220140150370"},
                    "geometry": mapping(parcel),
                }]
                return _FakeResponse({"features": feats})
            if "Broward_BuildingFootPrints" in url:
                return _FakeResponse({"features": features})
            return _FakeResponse({"features": []})

        async def post(self, *args, **kwargs):
            return _FakeResponse({"elements": []})

    return FakeAsyncClient


def test_get_footprint_bounds_a_strip_to_the_address_parcel(monkeypatch):
    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _fake_client_with_parcel([_broward_feature(11, _STRIP)], _UNIT_PARCEL),
    )
    polygon, metadata = asyncio.run(
        roof_service.get_footprint(
            *_STRIP_UNIT_POINT, "7136 Strip Court, Miami Lakes, FL 33014"
        )
    )
    bounding = metadata.get("parcel_unit_bounding")
    assert bounding is not None
    assert bounding["folio"] == "3220140150370"
    assert bounding["full_building_area_sqft"] > 6000.0
    assert 800.0 <= bounding["unit_area_sqft"] <= 6000.0
    # The measured polygon is the unit's share, not the whole strip.
    assert metadata["area_sqft"] == bounding["unit_area_sqft"]
    assert polygon.area < _STRIP.area
    assert polygon.covers(Point(_STRIP_UNIT_POINT[1], _STRIP_UNIT_POINT[0]))
    # The extent flag clears once the footprint is the unit itself.
    assert metadata.get("extent_review") is None


def test_get_footprint_keeps_strip_when_parcel_corroborates_nothing(monkeypatch):
    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _fake_client_with_parcel([_broward_feature(11, _STRIP)], _WHOLE_PARCEL),
    )
    polygon, metadata = asyncio.run(
        roof_service.get_footprint(
            *_STRIP_UNIT_POINT, "7136 Strip Court, Miami Lakes, FL 33014"
        )
    )
    assert metadata.get("parcel_unit_bounding") is None
    assert metadata.get("extent_review") is not None
    assert polygon.area == pytest.approx(_STRIP.area)


def test_get_footprint_keeps_strip_without_a_parcel_match(monkeypatch):
    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _fake_client_with_parcel([_broward_feature(11, _STRIP)], None),
    )
    polygon, metadata = asyncio.run(
        roof_service.get_footprint(
            *_STRIP_UNIT_POINT, "7136 Strip Court, Miami Lakes, FL 33014"
        )
    )
    assert metadata.get("parcel_unit_bounding") is None
    assert metadata.get("extent_review") is not None
    assert polygon.area == pytest.approx(_STRIP.area)


# ----------------------------------------------------------------
# (c) A second detached structure is emitted or explicitly flagged
# ----------------------------------------------------------------


def _box(west, south, east, north):
    return Polygon([(west, south), (east, south), (east, north), (west, north)])


_MAIN_POLYGON = _box(-80.0002, 24.9999, -80.0, 25.0001)
_MAIN_META = {"candidate_id": "main-id", "provider": "Test", "area_sqft": 4900.0}


def _pool_entry(polygon, candidate_id, area_sqft=500.0, tags=None):
    return (
        0.0,
        polygon,
        {
            "candidate_id": candidate_id,
            "provider": "Test",
            "area_sqft": area_sqft,
            "building_tags": tags or {},
        },
    )


def test_classify_accepts_a_99_sqft_separate_building():
    # The Heron separate building: ~99 sq ft of roof on a ~3 m x 3 m
    # footprint standing apart from the main house.
    small = _box(-79.99990, 24.99997, -79.99987, 25.00003)
    accepted, audit = _classify_detached_structures(
        _MAIN_POLYGON,
        _MAIN_META,
        [_pool_entry(_MAIN_POLYGON, "main-id"),
         _pool_entry(small, "small-id", area_sqft=99.0)],
        "123 Main St",
    )
    assert [row[2]["candidate_id"] for row in accepted] == ["small-id"]


def test_get_footprint_pool_retains_sub_150_sqft_structures(monkeypatch):
    # The pool's 150 sq ft floor exists for MAIN selection; a small
    # outbuilding's footprint must still reach the candidate pool
    # (as detached-structure evidence) or it can never be measured
    # or flagged. It must never become the selected main building.
    main = _box(-80.0002, 24.9999, -80.0, 25.0001)
    # ~3.0 m x ~3.3 m ≈ 108 sq ft: below the 150 sq ft main floor,
    # above the 75 sq ft small-structure floor.
    shed = _box(-79.99990, 24.99997, -79.99987, 25.00000)
    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _fake_client([
            _broward_feature(21, main), _broward_feature(22, shed),
        ]),
    )
    _polygon, metadata = asyncio.run(
        roof_service.get_footprint(25.0, -80.0001, "123 Main St")
    )
    assert metadata["candidate_id"] is not None
    pool_areas = sorted(
        round(row[2]["area_sqft"]) for row in metadata["_candidate_pool"]
    )
    assert pool_areas[0] < 150  # the shed survived into the pool
    assert metadata["area_sqft"] > 1000  # ...but the house was selected


def _analysis_fakes(monkeypatch, pool):
    async def fake_geocode(_address):
        return 25.00005, -79.99995, "Scope test address", {"source": "Test"}

    async def fake_get_footprint(_lat, _lon, _street_address=None,
                                 _selected_candidate_id=None, **_kwargs):
        meta = {
            "provider": "Test Footprints",
            "candidate_id": "main-id",
            "address_point_inside_footprint": True,
            "address_to_footprint_distance_m": 0.0,
            "building_tags": {},
            "_candidate_pool": pool,
        }
        return _MAIN_POLYGON, meta

    def fake_lidar(_polygon, _provider=None):
        return (
            [{"area_sqft": 2000.0, "pitch_rise_per_12": 6.0}],
            {"tiles_used": 1, "edge_lengths_lf": {"ridge": 10.0}},
        )

    async def fake_tnm(_polygon, _provider=None, report=None):
        return [], {"reason": "test stub"}

    monkeypatch.setattr(roof_service, "geocode_with_provenance", fake_geocode)
    monkeypatch.setattr(roof_service, "get_footprint", fake_get_footprint)
    monkeypatch.setattr(roof_service, "_read_lidar_facets", fake_lidar)
    monkeypatch.setattr(roof_service, "_read_lidar_facets_tnm", fake_tnm)


def test_default_analysis_flags_a_detected_separate_building(monkeypatch):
    # Without include_outbuilding the separate building is not
    # measured — but it must be FLAGGED in scope_review, never
    # silently dropped from the payload.
    shed = _box(-79.9999, 24.99995, -79.9997, 25.00015)
    pool = [_pool_entry(_MAIN_POLYGON, "main-id"), _pool_entry(shed, "shed-id")]
    _analysis_fakes(monkeypatch, pool)
    client = TestClient(roof_service.app)
    response = client.post(
        "/v1/roof/analyze",
        json={"street_address": "Unique scope-flag analysis address"},
    )
    assert response.status_code == 200
    payload = response.json()
    assert "structures" not in payload
    review = payload["roof"]["scope_review"]
    assert review is not None and review["needed"]
    assert any(
        "Separate building" in item["reason"] for item in review["items"]
    )


# ----------------------------------------------------------------
# NW60: footprint territory with no drawn facet must be flagged
# ----------------------------------------------------------------


def _ring(west, south, east, north, z=5.0):
    return [
        [south, west, z], [south, east, z], [north, east, z],
        [north, west, z], [south, west, z],
    ]


def test_uncovered_footprint_territory_is_flagged():
    # ~20 m x ~10 m footprint; facets cover the northern ~85% and
    # leave a ~120+ sq ft attached rectangle at the south end
    # undrawn — the NW60 pattern.
    footprint = _box(-80.30010, 25.90000, -80.29990, 25.90018)
    facets = [{
        "id": "facet-1",
        "boundary_latlon": _ring(-80.30010, 25.90003, -80.29990, 25.90018),
    }]
    item = _footprint_coverage_review(footprint, facets)
    assert item is not None
    assert "no measured roof facet" in item["reason"]
    assert item["uncovered_sqft"] >= 100.0


def test_fully_covered_footprint_is_not_flagged():
    footprint = _box(-80.30010, 25.90000, -80.29990, 25.90018)
    facets = [{
        "id": "facet-1",
        "boundary_latlon": _ring(-80.30010, 25.90000, -80.29990, 25.90018),
    }]
    assert _footprint_coverage_review(footprint, facets) is None

"""Latency + deadline behaviour for the footprint lookup fan-out.

The footprint providers used to be queried strictly sequentially, so
a locate cost the SUM of the provider latencies and died at the host
proxy (~34 s) whenever the single service instance was busy with an
analysis. These tests pin the replacement behaviour:

- providers (and the Overpass mirrors) are fetched concurrently;
- with complete provider answers the deterministic selection is
  byte-identical to the sequential implementation (frozen fixture
  expectations, captured from the pre-change code);
- an overall deadline lets a locate answer from a partial pool, and
  returns the existing 503 provider-outage contract when no usable
  pool exists — it never hangs past the deadline;
- without a deadline (the measurement path) a slow provider is still
  waited for: measurement behaviour is unchanged.
"""
import asyncio
import hashlib
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from shapely.geometry import Polygon, mapping

import main as roof_service


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


def _feature(props, polygon):
    return {"type": "Feature", "properties": props, "geometry": mapping(polygon)}


# A house containing the Annel test point (25.74705, -80.34425).
_HOUSE = Polygon([
    (-80.34440, 25.74690), (-80.34410, 25.74690),
    (-80.34410, 25.74720), (-80.34440, 25.74720),
    (-80.34440, 25.74690),
])
_ARCGIS_FEATURE = _feature(
    {"OBJECTID": 5001, "OCC_CLS": "Residential",
     "PROP_ADDR": "9211 Southwest 24th Terrace", "PROP_CITY": "Miami",
     "PROP_ST": "FL", "PROP_ZIP": "33165", "SQFEET": 2600,
     "SOURCE": "fixture", "PROD_DATE": "2024-01-01"},
    _HOUSE,
)


def _client_class(get_handler=None, post_handler=None, calls=None):
    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def get(self, url, params=None):
            if calls is not None:
                calls.append(("GET", url))
            if get_handler is not None:
                return await get_handler(url)
            return FakeResponse({"features": []})

        async def post(self, url, data=None, headers=None):
            if calls is not None:
                calls.append(("POST", url))
            if post_handler is not None:
                return await post_handler(url)
            return FakeResponse({"elements": []})

    return FakeAsyncClient


def test_footprint_providers_are_fetched_concurrently(monkeypatch):
    calls = []

    async def slow_get(_url):
        await asyncio.sleep(0.4)
        return FakeResponse({"features": []})

    async def slow_post(_url):
        await asyncio.sleep(0.4)
        return FakeResponse({"elements": []})

    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _client_class(slow_get, slow_post, calls),
    )

    started = time.monotonic()
    with pytest.raises(HTTPException) as excinfo:
        asyncio.run(roof_service.get_footprint(25.74705, -80.34425, "9211 Southwest 24th Terrace"))
    elapsed = time.monotonic() - started

    # Every provider answered (with no features), so this is the 404
    # not-found path — and all four provider families plus all three
    # Overpass mirrors were queried.
    assert excinfo.value.status_code == 404
    get_urls = [url for method, url in calls if method == "GET"]
    post_urls = [url for method, url in calls if method == "POST"]
    assert any("USA_Buildings" in url for url in get_urls)
    assert any("Broward_BuildingFootPrints" in url for url in get_urls)
    assert any("BuildingFootprint2D_gdb" in url for url in get_urls)
    assert len(post_urls) == 3
    # Sequentially this costs at least 3 x 0.4 s of GETs plus the first
    # Overpass answer (0.4 s) = 1.6 s. Concurrently it is ~0.4 s.
    assert elapsed < 1.0


def test_footprint_without_deadline_waits_for_a_slow_provider(monkeypatch):
    async def get_handler(url):
        if "Broward_BuildingFootPrints" in url:
            await asyncio.sleep(1.2)
            return FakeResponse({"features": [_feature(
                {"OBJECTID": 6001, "AREA": 2600, "COUNTY_NAM": "Broward",
                 "capture_dates_range": "2020"}, _HOUSE)]})
        return FakeResponse({"features": []})

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _client_class(get_handler))

    started = time.monotonic()
    _polygon, metadata = asyncio.run(
        roof_service.get_footprint(25.74705, -80.34425, "9211 Southwest 24th Terrace")
    )
    elapsed = time.monotonic() - started

    # The measurement path passes no deadline: the slow provider is
    # waited for and its candidate wins, exactly as before.
    assert elapsed >= 1.2
    assert metadata["provider"] == "Broward County Building Footprints"
    assert metadata["source_id"] == 6001


def test_footprint_deadline_selects_from_a_partial_pool(monkeypatch):
    async def get_handler(url):
        if "Broward_BuildingFootPrints" in url:
            await asyncio.sleep(30)  # hangs well past the deadline
            return FakeResponse({"features": []})
        if "USA_Buildings" in url:
            return FakeResponse({"features": [_ARCGIS_FEATURE]})
        return FakeResponse({"features": []})

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _client_class(get_handler))

    async def run():
        return await asyncio.wait_for(
            roof_service.get_footprint(
                25.74705, -80.34425, "9211 Southwest 24th Terrace",
                overall_deadline_s=1.0,
            ),
            timeout=10,
        )

    started = time.monotonic()
    _polygon, metadata = asyncio.run(run())
    elapsed = time.monotonic() - started

    assert elapsed < 5
    assert metadata["provider"] == "ArcGIS USA Structures"
    assert metadata["source_id"] == 5001


def test_footprint_deadline_with_no_answers_returns_503(monkeypatch):
    async def hang_get(_url):
        await asyncio.sleep(30)
        return FakeResponse({"features": []})

    async def hang_post(_url):
        await asyncio.sleep(30)
        return FakeResponse({"elements": []})

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _client_class(hang_get, hang_post))

    async def run():
        return await asyncio.wait_for(
            roof_service.get_footprint(
                25.74705, -80.34425, "9211 Southwest 24th Terrace",
                overall_deadline_s=1.0,
            ),
            timeout=10,
        )

    started = time.monotonic()
    with pytest.raises(HTTPException) as excinfo:
        asyncio.run(run())
    elapsed = time.monotonic() - started

    assert elapsed < 5
    assert excinfo.value.status_code == 503
    assert excinfo.value.detail["code"] == "building_footprint_provider_unavailable"


def test_footprint_deadline_empty_partial_pool_returns_503_not_404(monkeypatch):
    # One provider answers in time (with no coverage); another hangs.
    # The empty pool proves nothing — the hanging provider may hold
    # the only footprint — so the contract is the 503, not a 404.
    async def get_handler(url):
        if "Broward_BuildingFootPrints" in url:
            await asyncio.sleep(30)
            return FakeResponse({"features": []})
        return FakeResponse({"features": []})

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _client_class(get_handler))

    async def run():
        return await asyncio.wait_for(
            roof_service.get_footprint(
                25.74705, -80.34425, "9211 Southwest 24th Terrace",
                overall_deadline_s=1.0,
            ),
            timeout=10,
        )

    with pytest.raises(HTTPException) as excinfo:
        asyncio.run(run())
    assert excinfo.value.status_code == 503
    assert excinfo.value.detail["code"] == "building_footprint_provider_unavailable"


# --- Locate early exit: stop waiting on Overpass --------------------
# Measured 2026-11-30 (7 validation houses, live providers): the three
# fast providers answer in 0.2-0.9 s while Overpass takes 20.6-20.8 s
# and returns nothing (main endpoint at capacity, mirrors stalled),
# so a locate costs ~21.5 s even when the county layer settled the
# answer in under a second. Once the fast three have answered and one
# of their candidates settles the lookup, the locate path abandons
# the Overpass wait. These tests pin that behaviour and its limits:
# the winner is identical with a hanging Overpass as with a fast one,
# a non-containing county candidate does NOT trigger the exit, and
# the measurement path (no deadline) still waits for Overpass.


def _county_contains_client_class():
    """Miami-Dade returns the house containing the point; the other
    fast providers answer empty immediately."""
    miamidade = {"features": [
        _feature({"OBJECTID": 91246, "UNIQUEID": "D5_Small_Building_707",
                  "SOURCE": "L", "YEARUPDATE": 2018}, _HOUSE),
    ]}

    async def get_handler(url):
        if "BuildingFootprint2D_gdb" in url:
            return FakeResponse(miamidade)
        return FakeResponse({"features": []})

    return get_handler


def test_locate_early_exit_county_contains_skips_hanging_overpass(monkeypatch):
    """County candidate contains the point + Overpass hangs 30 s:
    the locate answers in seconds, with the same winner as the
    full-pool run."""
    get_handler = _county_contains_client_class()

    async def fast_post(_url):
        return FakeResponse({"elements": []})

    async def hanging_post(_url):
        await asyncio.sleep(30)
        return FakeResponse({"elements": []})

    async def run(post_handler):
        monkeypatch.setattr(
            roof_service.httpx, "AsyncClient",
            _client_class(get_handler, post_handler),
        )
        return await asyncio.wait_for(
            roof_service.get_footprint(
                25.74705, -80.34425, "9211 Southwest 24th Terrace",
                overall_deadline_s=25.0,
            ),
            timeout=10,
        )

    started = time.monotonic()
    _polygon, full_meta = asyncio.run(run(fast_post))
    full_elapsed = time.monotonic() - started

    started = time.monotonic()
    _polygon, early_meta = asyncio.run(run(hanging_post))
    early_elapsed = time.monotonic() - started

    assert full_meta["candidate_id"] == early_meta["candidate_id"]
    assert early_meta["provider"] == "Miami-Dade County Building Footprints"
    assert early_meta["source_id"] == 91246
    assert early_elapsed < 5
    assert full_elapsed < 5


def test_locate_early_exit_arcgis_address_match_skips_hanging_overpass(monkeypatch):
    """ArcGIS exact address-attribute match + Overpass hangs 30 s:
    same frozen winner as the sequential-parity fixture, in seconds."""
    async def hanging_post(_url):
        await asyncio.sleep(30)
        return FakeResponse({"elements": []})

    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _parity_client_class(post_handler=hanging_post),
    )

    async def run():
        return await asyncio.wait_for(
            roof_service.get_footprint(
                25.74705, -80.34425, "9211 Southwest 24th Terrace",
                overall_deadline_s=25.0,
            ),
            timeout=10,
        )

    started = time.monotonic()
    _polygon, metadata = asyncio.run(run())
    elapsed = time.monotonic() - started

    assert elapsed < 5
    assert metadata["candidate_id"] == "71df8c5fd3d8fdb9eab02450"
    assert metadata["provider"] == "ArcGIS USA Structures"
    assert metadata["source_id"] == 5001


def test_locate_no_early_exit_when_county_candidate_does_not_contain(monkeypatch):
    """County candidate 40 m away (point NOT inside) + Overpass hangs:
    the lookup must NOT exit early — it waits out the deadline and
    answers from the partial pool."""
    async def get_handler(url):
        if "Broward_BuildingFootPrints" in url:
            return FakeResponse({"features": [_feature(
                {"OBJECTID": 6002, "AREA": 2400, "COUNTY_NAM": "Broward",
                 "capture_dates_range": "2020"}, _NEIGHBOUR)]})
        return FakeResponse({"features": []})

    async def hanging_post(_url):
        await asyncio.sleep(30)
        return FakeResponse({"elements": []})

    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _client_class(get_handler, hanging_post),
    )

    async def run():
        return await asyncio.wait_for(
            roof_service.get_footprint(
                25.74705, -80.34425, "9211 Southwest 24th Terrace",
                overall_deadline_s=1.0,
            ),
            timeout=10,
        )

    started = time.monotonic()
    _polygon, metadata = asyncio.run(run())
    elapsed = time.monotonic() - started

    assert elapsed >= 0.9
    assert metadata["provider"] == "Broward County Building Footprints"
    assert metadata["source_id"] == 6002


def test_footprint_without_deadline_still_waits_for_slow_overpass(monkeypatch):
    """Measurement path (no deadline): a slow Overpass answer is
    still waited for, and its candidate can still win."""
    async def get_handler(_url):
        return FakeResponse({"features": []})

    async def post_handler(url):
        if "overpass-api.de" in url:
            await asyncio.sleep(1.2)
            return FakeResponse({"elements": [_osm_element(777, _HOUSE)]})
        return FakeResponse({"elements": []})

    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _client_class(get_handler, post_handler),
    )

    started = time.monotonic()
    _polygon, metadata = asyncio.run(
        roof_service.get_footprint(25.74705, -80.34425, "9211 Southwest 24th Terrace")
    )
    elapsed = time.monotonic() - started

    assert elapsed >= 1.2
    assert metadata["provider"] == "OpenStreetMap"
    assert metadata["source_id"] == 777


def test_locate_endpoint_geocode_deadline_returns_503(monkeypatch):
    async def slow_geocode(_address):
        await asyncio.sleep(30)
        return 25.0, -80.0, "never", {"source": "test"}

    monkeypatch.setattr(roof_service, "geocode_with_provenance", slow_geocode)
    monkeypatch.setattr(roof_service, "LOCATE_DEADLINE_S", 0.5)

    started = time.monotonic()
    response = TestClient(roof_service.app).post(
        "/v1/roof/locate", json={"street_address": "9211 Southwest 24th Terrace"}
    )
    elapsed = time.monotonic() - started

    assert elapsed < 10
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "building_footprint_provider_unavailable"


# --- Selection parity with the sequential implementation --------------
# Fixture payloads served by every provider at once — overlapping
# duplicates across providers, an address-attribute match, area and
# distance rejects, extra Overpass mirrors that must not contribute —
# with the outcomes the PRE-CHANGE sequential implementation produced
# (captured by running these exact fixtures through it).

_NEIGHBOUR = Polygon([
    (-80.34380, 25.74690), (-80.34355, 25.74690),
    (-80.34355, 25.74715), (-80.34380, 25.74715),
    (-80.34380, 25.74690),
])
_SHED = Polygon([
    (-80.34405, 25.74700), (-80.34403, 25.74700),
    (-80.34403, 25.74702), (-80.34405, 25.74702),
    (-80.34405, 25.74700),
])
_FAR = Polygon([
    (-80.34000, 25.75000), (-80.33970, 25.75000),
    (-80.33970, 25.75030), (-80.34000, 25.75030),
    (-80.34000, 25.75000),
])


def _osm_element(way_id, polygon):
    return {
        "type": "way",
        "id": way_id,
        "tags": {"building": "house"},
        "geometry": [{"lon": x, "lat": y} for x, y in polygon.exterior.coords],
    }


def _parity_client_class(post_handler=None):
    arcgis = {"features": [
        _ARCGIS_FEATURE,
        _feature({"OBJECTID": 5002, "OCC_CLS": "Residential",
                  "PROP_ADDR": "9215 Southwest 24th Terrace", "PROP_CITY": "Miami",
                  "PROP_ST": "FL", "PROP_ZIP": "33165", "SQFEET": 2400,
                  "SOURCE": "fixture", "PROD_DATE": "2024-01-01"}, _NEIGHBOUR),
    ]}
    broward = {"features": [
        _feature({"OBJECTID": 6002, "AREA": 2400, "COUNTY_NAM": "Broward",
                  "capture_dates_range": "2020"}, _NEIGHBOUR),
    ]}
    miamidade = {"features": [
        _feature({"OBJECTID": 91246, "UNIQUEID": "D5_Small_Building_707",
                  "SOURCE": "L", "YEARUPDATE": 2018}, _HOUSE),
    ]}

    async def get_handler(url):
        if "USA_Buildings" in url:
            return FakeResponse(arcgis)
        if "Broward_BuildingFootPrints" in url:
            return FakeResponse(broward)
        if "BuildingFootprint2D_gdb" in url:
            return FakeResponse(miamidade)
        if "Parcelpoly_gdb" in url:
            # The geographic parcel fallback (round 7) queries the
            # county parcel layer for points in the county extent;
            # this fixture point has no parcel record.
            return FakeResponse({"features": []})
        raise AssertionError(f"Unexpected provider URL: {url}")

    async def default_post_handler(url):
        if "overpass-api.de" in url:
            return FakeResponse({"elements": [
                _osm_element(777, _NEIGHBOUR), _osm_element(778, _SHED),
                _osm_element(779, _FAR),
            ]})
        if "kumi.systems" in url:
            return FakeResponse({"elements": [_osm_element(999, _HOUSE)]})
        return FakeResponse({"elements": []})

    return _client_class(get_handler, post_handler or default_post_handler)


def test_footprint_selection_parity_with_sequential_implementation(monkeypatch):
    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _parity_client_class())

    _polygon, metadata = asyncio.run(
        roof_service.get_footprint(25.74705, -80.34425, "9211 Southwest 24th Terrace")
    )

    assert metadata["candidate_id"] == "71df8c5fd3d8fdb9eab02450"
    assert metadata["provider"] == "ArcGIS USA Structures"
    assert metadata["source_id"] == 5001
    # 180.0 of evidence terms + 5.0 official-source preference (P4).
    assert metadata["selection"]["score"] == 185.0
    assert metadata["selection"]["candidates_considered"] == 1
    pool = metadata["_candidate_pool"]
    assert [row[2]["candidate_id"] for row in pool] == [
        "71df8c5fd3d8fdb9eab02450",
        "3c0fdbb3c8eb8c5438e7e2d6",
    ]


def test_footprint_parcel_narrowing_parity_with_sequential_implementation(monkeypatch):
    near = Polygon([
        (-80.39944, 25.98013), (-80.39927, 25.98013),
        (-80.39927, 25.98029), (-80.39944, 25.98029),
        (-80.39944, 25.98013),
    ])
    far = Polygon([
        (-80.39980, 25.98013), (-80.39963, 25.98013),
        (-80.39963, 25.98029), (-80.39980, 25.98029),
        (-80.39980, 25.98013),
    ])
    parcel = Polygon([
        (-80.39985, 25.98008), (-80.39945, 25.98008),
        (-80.39945, 25.98034), (-80.39985, 25.98034),
        (-80.39985, 25.98008),
    ])
    broward = {"features": [
        _feature({"OBJECTID": 101, "AREA": 1000, "COUNTY_NAM": "Broward",
                  "capture_dates_range": "2020"}, near),
        _feature({"OBJECTID": 102, "AREA": 1000, "COUNTY_NAM": "Broward",
                  "capture_dates_range": "2020"}, far),
    ]}
    parcel_payload = {"type": "FeatureCollection", "features": [
        {"type": "Feature",
         "properties": {"OBJECTID": 42, "FOLIO": "5141-02-00-0010"},
         "geometry": mapping(parcel)},
    ]}

    async def get_handler(url):
        if "MiramarParcels" in url:
            return FakeResponse(parcel_payload)
        if "Broward_BuildingFootPrints" in url:
            return FakeResponse(broward)
        return FakeResponse({"features": []})

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _client_class(get_handler))

    _polygon, metadata = asyncio.run(
        roof_service.get_footprint(
            25.980179, -80.399509, "3062 Southwest 189th Avenue, Miramar, FL 33029"
        )
    )

    # The parcel contains only the farther house, so parcel narrowing
    # selects it over the nearer one — the pre-change outcome.
    assert metadata["candidate_id"] == "fa988b6f9c890722795a468f"
    assert metadata["source_id"] == 102
    assert metadata["parcel_match"]["status"] == "matched"
    # 32.88 of evidence terms + 5.0 official-source preference (P4).
    assert metadata["selection"]["score"] == 37.88


# --- Footprint source discipline (P4) --------------------------------
# When the measured evidence is otherwise near-equal, the official
# polygon beats the crowdsourced OpenStreetMap trace, and the winner's
# metadata carries a provider-independent geometry fingerprint.

# Broward square ~10 m east of the Annel test point (25.74705,
# -80.34425); ~144 m^2, inside the typical-area band.
_BROWARD_NEAR = Polygon([
    (-80.34415, 25.746996), (-80.34403, 25.746996),
    (-80.34403, 25.747104), (-80.34415, 25.747104),
    (-80.34415, 25.746996),
])
# OSM rectangle ~7 m south of the same point; ~120 m^2, same area
# band, no overlap with the Broward square (dedup keeps both).
_OSM_NEAR = Polygon([
    (-80.34431, 25.746897), (-80.34419, 25.746897),
    (-80.34419, 25.746987), (-80.34431, 25.746987),
    (-80.34431, 25.746897),
])


def test_official_source_wins_near_tie_over_osm(monkeypatch):
    # Neither polygon contains the point and neither has address or
    # parcel evidence; both sit in the typical-area band. On distance
    # alone OSM wins (-7 m beats -10 m by ~3 points), so a Broward win
    # proves the +5 official-source preference fired — and only just:
    # the preference must break near-ties, not override evidence.
    async def get_handler(url):
        if "Broward_BuildingFootPrints" in url:
            return FakeResponse({"features": [_feature(
                {"OBJECTID": 6001, "AREA": 2600, "COUNTY_NAM": "Broward",
                 "capture_dates_range": "2020"}, _BROWARD_NEAR)]})
        return FakeResponse({"features": []})

    async def post_handler(_url):
        return FakeResponse({"elements": [_osm_element(777, _OSM_NEAR)]})

    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _client_class(get_handler, post_handler),
    )

    polygon, metadata = asyncio.run(
        roof_service.get_footprint(25.74705, -80.34425, "9211 Southwest 24th Terrace")
    )
    assert metadata["provider"] == "Broward County Building Footprints"
    assert any(
        "official footprint source" in basis
        for basis in metadata["selection"]["basis"]
    )
    # The winner's geometry fingerprint is the full SHA-256 of the
    # returned polygon's WKB — comparable across runs and providers.
    assert metadata["footprint_hash"] == hashlib.sha256(polygon.wkb).hexdigest()


def test_footprint_hash_tracks_geometry_not_provider(monkeypatch):
    # With only the OSM candidate answering, it wins — and its hash is
    # the fingerprint of ITS geometry, different from the Broward
    # square's hash above even though both describe a house at the
    # same address point.
    async def get_handler(_url):
        return FakeResponse({"features": []})

    async def post_handler(_url):
        return FakeResponse({"elements": [_osm_element(777, _OSM_NEAR)]})

    monkeypatch.setattr(
        roof_service.httpx, "AsyncClient",
        _client_class(get_handler, post_handler),
    )

    polygon, metadata = asyncio.run(
        roof_service.get_footprint(25.74705, -80.34425, "9211 Southwest 24th Terrace")
    )
    assert metadata["provider"] == "OpenStreetMap"
    assert metadata["footprint_hash"] == hashlib.sha256(polygon.wkb).hexdigest()
    assert metadata["footprint_hash"] != hashlib.sha256(_BROWARD_NEAR.wkb).hexdigest()

"""USGS TNM outage resilience (2026-11-30): the National Map product
search flapped between HTTP 500 (21:58 UTC) and HTTP 200 (22:06 UTC)
within minutes, and a single failed search used to zero the whole
measurement with a raw-URL error. These tests pin the three service
fixes: bounded retries with exponential backoff, a plain-language
terminal error, and the cached-tile fallback when the search stays down.
"""
import asyncio
import json
import sys
from pathlib import Path

import httpx
import pytest
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as roof_service


def _tnm_item(project: str, tile: str, created: str, size: int = 50_000_000) -> dict:
    return {
        "title": f"USGS Lidar Point Cloud {project} {tile}",
        "dateCreated": created,
        "sizeInBytes": size,
        "downloadURL": f"https://example.invalid/USGS_LPC_{project}_{tile}.laz",
    }


def _footprint() -> Polygon:
    return Polygon(
        [(-80.0, 25.0), (-79.9999, 25.0), (-79.9999, 25.0001), (-80.0, 25.0001)]
    )


class _ScriptedResponse:
    """One scripted TNM answer: either an HTTP status (raised through
    raise_for_status, like the real client) or a JSON payload."""

    def __init__(self, status: int, payload: dict | None = None):
        self._status = status
        self._payload = payload or {"items": []}

    def raise_for_status(self):
        if self._status >= 400:
            request = httpx.Request("GET", "https://example.invalid/products")
            response = httpx.Response(self._status, request=request)
            raise httpx.HTTPStatusError(
                f"Server error '{self._status}'", request=request, response=response
            )

    def json(self):
        return self._payload


def _scripted_client(script: list, calls: list):
    """An httpx.AsyncClient stand-in that answers get() from the script
    in order (repeating the last answer) and records every call."""

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, _url, params=None):
            calls.append(params.get("bbox") if params else None)
            index = min(len(calls) - 1, len(script) - 1)
            return script[index]

    return _FakeAsyncClient


def _run_tnm(monkeypatch, tmp_path, script, points_local, download_tile=None):
    calls: list = []

    async def fake_download(url, dest, on_progress=None):
        dest.write_bytes(b"LASF" + b"\0" * 64)

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _scripted_client(script, calls))
    monkeypatch.setattr(roof_service, "LIDAR_CACHE_DIR", tmp_path)
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_BASE_DELAY_S", 0.0)
    monkeypatch.setattr(roof_service, "ENSURE_TILE_RETRY_DELAY_S", 0.0)
    monkeypatch.setattr(
        roof_service, "_download_tile", download_tile or fake_download
    )
    monkeypatch.setattr(roof_service, "_tnm_points_local", points_local)
    result = asyncio.run(roof_service._read_lidar_facets_tnm(_footprint()))
    return result, calls


def _facets_for_miami(_polygon, tile_paths, _provider=None):
    if any("MiamiDade" in path.name for path in tile_paths):
        return (
            [{"area_sqft": 1000.0, "pitch_rise_per_12": 3.0}],
            {"tiles_used": 1, "building_class_points": 500},
        )
    return [], {"tiles_used": 0, "building_class_points": 0, "reason": "no points"}


# --- Retry backoff -------------------------------------------------------

def test_tnm_search_retry_delay_doubles_then_caps(monkeypatch):
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_BASE_DELAY_S", 5.0)
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_MAX_DELAY_S", 60.0)
    delays = [roof_service._tnm_search_retry_delay(i) for i in range(6)]
    assert delays == [5.0, 10.0, 20.0, 40.0, 60.0, 60.0]


def test_tnm_search_retries_transient_500s_then_succeeds(monkeypatch, tmp_path):
    payload = {"items": [_tnm_item("FL_MiamiDade_D23", "tileA", "2025-09-03")]}
    script = [
        _ScriptedResponse(500),
        _ScriptedResponse(500),
        _ScriptedResponse(200, payload),
    ]
    (facets, meta), calls = _run_tnm(monkeypatch, tmp_path, script, _facets_for_miami)
    assert len(facets) == 1
    assert meta["tnm_project"] == "FL_MiamiDade_D23"
    assert len(calls) == 3


def test_tnm_search_retries_transport_errors_then_succeeds(monkeypatch, tmp_path):
    payload = {"items": [_tnm_item("FL_MiamiDade_D23", "tileA", "2025-09-03")]}
    attempts = {"n": 0}

    class _CountingFailingClient:
        """Fails the first search with a connection error, then answers."""

        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, _url, params=None):
            attempts["n"] += 1
            if attempts["n"] == 1:
                raise httpx.ConnectError(
                    "boom", request=httpx.Request("GET", "https://example.invalid")
                )
            return _ScriptedResponse(200, payload)

    async def fake_download(url, dest, on_progress=None):
        dest.write_bytes(b"LASF" + b"\0" * 64)

    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _CountingFailingClient)
    monkeypatch.setattr(roof_service, "LIDAR_CACHE_DIR", tmp_path)
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_BASE_DELAY_S", 0.0)
    monkeypatch.setattr(roof_service, "ENSURE_TILE_RETRY_DELAY_S", 0.0)
    monkeypatch.setattr(roof_service, "_download_tile", fake_download)
    monkeypatch.setattr(roof_service, "_tnm_points_local", _facets_for_miami)
    facets, meta = asyncio.run(roof_service._read_lidar_facets_tnm(_footprint()))
    assert len(facets) == 1
    assert attempts["n"] == 2


def test_tnm_search_exhaustion_is_plain_language_without_url(monkeypatch, tmp_path):
    script = [_ScriptedResponse(500)]
    with pytest.raises(roof_service._RetryableLidarFailure) as excinfo:
        _run_tnm(monkeypatch, tmp_path, script, _facets_for_miami)
    message = str(excinfo.value)
    assert "temporarily down" in message
    assert "USGS National Map" in message
    assert "4 attempts" in message
    assert "tnmaccess" not in message
    assert "://" not in message  # no raw URL in the user-facing error


def test_tnm_search_non_retryable_400_fails_fast(monkeypatch, tmp_path):
    script = [_ScriptedResponse(400)]
    with pytest.raises(roof_service._RetryableLidarFailure) as excinfo:
        _run_tnm(monkeypatch, tmp_path, script, _facets_for_miami)
    message = str(excinfo.value)
    assert "HTTP 400" in message
    assert "rejected" in message


def test_tnm_search_400_makes_exactly_one_request(monkeypatch, tmp_path):
    calls: list = []
    script = [_ScriptedResponse(400)]
    monkeypatch.setattr(roof_service.httpx, "AsyncClient", _scripted_client(script, calls))
    monkeypatch.setattr(roof_service, "LIDAR_CACHE_DIR", tmp_path)
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_BASE_DELAY_S", 0.0)
    monkeypatch.setattr(roof_service, "_tnm_points_local", _facets_for_miami)
    with pytest.raises(roof_service._RetryableLidarFailure):
        asyncio.run(roof_service._read_lidar_facets_tnm(_footprint()))
    assert len(calls) == 1


# --- Cached-tile fallback -------------------------------------------------

def _seed_cached_tile(tmp_path, project="FL_MiamiDade_D23", tile="tileA",
                      discovery_bbox=(-80.0, 25.0, -79.9999, 25.0001)):
    tile_name = f"USGS_LPC_{project}_{tile}.laz"
    tile_path = tmp_path / tile_name
    tile_path.write_bytes(b"LASF" + b"\0" * 64)
    sidecar = {
        "downloadURL": f"https://example.invalid/{tile_name}",
        "title": f"USGS Lidar Point Cloud {project} {tile}",
        "project": project,
        "dateCreated": "2025-09-03",
        "sizeInBytes": 50_000_000,
        "discovery_bbox": list(discovery_bbox),
        "written_at": 1796000000.0,
    }
    (tmp_path / (tile_name + ".tnm.json")).write_text(json.dumps(sidecar))
    return tile_path


def test_tnm_outage_falls_back_to_cached_tile(monkeypatch, tmp_path):
    _seed_cached_tile(tmp_path)
    script = [_ScriptedResponse(500)]
    (facets, meta), calls = _run_tnm(monkeypatch, tmp_path, script, _facets_for_miami)
    assert len(facets) == 1
    assert meta["tnm_project"] == "FL_MiamiDade_D23"
    assert meta["tnm_cache_fallback"] is True
    assert meta["tnm_search_failed"] is True
    # The search was retried through its budget, then the cache answered.
    assert len(calls) == roof_service.TNM_SEARCH_ATTEMPTS


def test_tnm_outage_without_covering_cached_tile_still_fails_cleanly(
    monkeypatch, tmp_path
):
    # A cached tile for a far-away footprint must not be used.
    _seed_cached_tile(tmp_path, discovery_bbox=(-79.0, 26.0, -78.9999, 26.0001))
    script = [_ScriptedResponse(500)]
    with pytest.raises(roof_service._RetryableLidarFailure) as excinfo:
        _run_tnm(monkeypatch, tmp_path, script, _facets_for_miami)
    assert "temporarily down" in str(excinfo.value)


def test_tile_acquisition_writes_sidecar(monkeypatch, tmp_path):
    payload = {"items": [_tnm_item("FL_MiamiDade_D23", "tileA", "2025-09-03")]}
    script = [_ScriptedResponse(200, payload)]
    (facets, _meta), _calls = _run_tnm(
        monkeypatch, tmp_path, script, _facets_for_miami
    )
    assert len(facets) == 1
    sidecar_path = tmp_path / "USGS_LPC_FL_MiamiDade_D23_tileA.laz.tnm.json"
    assert sidecar_path.is_file()
    sidecar = json.loads(sidecar_path.read_text())
    assert sidecar["project"] == "FL_MiamiDade_D23"
    assert sidecar["discovery_bbox"] == [-80.0, 25.0, -79.9999, 25.0001]


def test_cached_tile_groups_ignore_tiles_without_sidecars(monkeypatch, tmp_path):
    (tmp_path / "USGS_LPC_FL_MiamiDade_D23_orphan.laz").write_bytes(
        b"LASF" + b"\0" * 64
    )
    monkeypatch.setattr(roof_service, "LIDAR_CACHE_DIR", tmp_path)
    assert roof_service._cached_tnm_tile_groups(_footprint()) == []

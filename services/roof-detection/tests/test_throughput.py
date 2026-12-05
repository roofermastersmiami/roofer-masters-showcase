"""Tests for the free-tier throughput hardening: the durable job queue,
the queued-job heartbeat, shared tile downloads, and progress reporting
during long silent stretches.

The free tier has no durable disk, so "durable" here is deliberately
bounded: job records survive a *process* restart inside one container
lifetime (a crash, an OOM kill). A redeploy or container replacement
still wipes /tmp, and then the old 404 job_not_found contract — the
CRM resubmits — is the fallback. These tests pin the in-lifetime
behaviour and the 404 fallback, not a durability the tier cannot give.
"""

import asyncio
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.testclient import TestClient
from shapely.geometry import Polygon

import main as roof_service


@pytest.fixture(autouse=True)
def clean_job_state(tmp_path, monkeypatch):
    monkeypatch.setattr(roof_service, "JOB_QUEUE_DIR", tmp_path / "job-queue")
    monkeypatch.setattr(roof_service, "JOB_QUEUE_HEARTBEAT_S", 0.2)
    roof_service._JOBS.clear()
    roof_service._RESPONSE_CACHE.clear()
    roof_service._TILE_FETCHES.clear()
    original_semaphore = roof_service._JOB_SEMAPHORE
    yield
    roof_service._JOBS.clear()
    roof_service._RESPONSE_CACHE.clear()
    roof_service._TILE_FETCHES.clear()
    roof_service._JOB_SEMAPHORE = original_semaphore


def _poll_until_finished(client: TestClient, job_id: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        response = client.get(f"/v1/roof/analyze/jobs/{job_id}")
        assert response.status_code == 200
        body = response.json()
        if body["status"] in ("complete", "failed"):
            return body
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish within {timeout}s")


def _poll_job(client: TestClient, job_id: str) -> dict:
    response = client.get(f"/v1/roof/analyze/jobs/{job_id}")
    assert response.status_code == 200
    return response.json()


def test_queued_job_heartbeats_while_waiting_for_a_worker(monkeypatch):
    """A job queued behind a slow cold download must keep reporting:
    its detail names the jobs ahead and the minutes waited, so the
    CRM's 10-minute no-progress clock keeps resetting instead of
    declaring it stalled."""
    roof_service._JOB_SEMAPHORE = threading.Semaphore(1)

    async def slow_run_analysis(_request, report=None):
        await asyncio.sleep(1.5)
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", slow_run_analysis)
    client = TestClient(roof_service.app)

    first = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "100 Queue Test Way, Miami, FL"}
    ).json()
    second = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "200 Queue Test Way, Miami, FL"}
    ).json()

    seen_details: list[str] = []
    deadline = time.monotonic() + 1.2
    while time.monotonic() < deadline:
        body = _poll_job(client, second["job_id"])
        if body["status"] == "queued":
            seen_details.append(body["detail"] or "")
        time.sleep(0.05)
    assert seen_details, "queued job never reported while waiting"
    assert any("Waiting for a worker" in detail for detail in seen_details)
    assert any("ahead" in detail for detail in seen_details)

    assert _poll_until_finished(client, first["job_id"])["status"] == "complete"
    assert _poll_until_finished(client, second["job_id"])["status"] == "complete"


def test_completed_job_record_is_persisted_and_restored(monkeypatch, tmp_path):
    async def fake_run_analysis(_request, report=None):
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", fake_run_analysis)
    client = TestClient(roof_service.app)
    submitted = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "300 Persist Test Way, Miami, FL"}
    ).json()
    finished = _poll_until_finished(client, submitted["job_id"])
    assert finished["status"] == "complete"

    record_path = tmp_path / "job-queue" / f"{submitted['job_id']}.json"
    assert record_path.is_file()
    record = json.loads(record_path.read_text(encoding="utf-8"))
    assert record["status"] == "complete"
    assert record["result"]["status"] == "footprint_only"
    assert record["request"]["street_address"] == "300 Persist Test Way, Miami, FL"

    # A process restart wipes the in-memory store; the record on disk
    # brings the finished job back, result and all — the CRM poll
    # landing just after the restart gets its answer, not a 404.
    roof_service._JOBS.clear()
    counts = roof_service._restore_persisted_jobs()
    assert counts["restored"] == 1
    restored = _poll_job(client, submitted["job_id"])
    assert restored["status"] == "complete"
    assert restored["result"]["status"] == "footprint_only"


def test_queued_job_is_resumed_after_a_restart(monkeypatch):
    """A job that never started before the restart re-queues under the
    same id and runs to completion — the CRM never has to resubmit."""
    roof_service._JOB_SEMAPHORE = threading.Semaphore(1)
    started = threading.Event()

    async def slow_run_analysis(_request, report=None):
        started.set()
        await asyncio.sleep(1.0)
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", slow_run_analysis)
    client = TestClient(roof_service.app)

    first = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "400 Resume Test Way, Miami, FL"}
    ).json()
    second = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "500 Resume Test Way, Miami, FL"}
    ).json()
    assert started.wait(timeout=5)
    assert _poll_job(client, second["job_id"])["status"] == "queued"

    roof_service._JOBS.clear()
    counts = roof_service._restore_persisted_jobs()
    assert counts["resumed"] >= 1
    assert _poll_until_finished(client, second["job_id"])["status"] == "complete"


def test_running_job_interrupted_twice_fails_terminally(monkeypatch, tmp_path):
    """A job whose own run keeps killing the process must not
    crash-loop the service: past the interruption budget it fails
    with a plain-language error instead of being re-queued."""
    calls = {"count": 0}

    async def fake_run_analysis(_request, report=None):
        calls["count"] += 1
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", fake_run_analysis)
    queue_dir = tmp_path / "job-queue"
    queue_dir.mkdir(parents=True)
    now = roof_service.epoch_seconds()
    (queue_dir / "crasher.json").write_text(
        json.dumps(
            {
                "job_id": "crasher",
                "cache_key": "crash",
                "request": {"street_address": "600 Crash Test Way, Miami, FL"},
                "status": "running",
                "stage": "running",
                "detail": None,
                "download_fraction": None,
                "created_at": now,
                "updated_at": now,
                "result": None,
                "error": None,
                "error_status": None,
                "error_detail": None,
                "interruptions": roof_service.JOB_QUEUE_MAX_INTERRUPTIONS,
            }
        ),
        encoding="utf-8",
    )
    counts = roof_service._restore_persisted_jobs()
    assert counts["failed"] == 1
    assert calls["count"] == 0  # never re-run
    client = TestClient(roof_service.app)
    body = _poll_job(client, "crasher")
    assert body["status"] == "failed"
    assert "restarted" in (body["error"] or "")


def test_running_job_interrupted_once_is_resumed(monkeypatch):
    async def fake_run_analysis(_request, report=None):
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", fake_run_analysis)
    now = roof_service.epoch_seconds()
    roof_service._JOBS["once"] = {
        "job_id": "once",
        "cache_key": "once",
        "request": {"street_address": "700 Once Test Way, Miami, FL"},
        "status": "running",
        "stage": "running",
        "detail": None,
        "download_fraction": None,
        "created_at": now,
        "updated_at": now,
        "result": None,
        "error": None,
        "error_status": None,
        "error_detail": None,
        "interruptions": 1,
    }
    roof_service._persist_job(roof_service._JOBS["once"])
    roof_service._JOBS.clear()
    counts = roof_service._restore_persisted_jobs()
    assert counts["resumed"] == 1
    client = TestClient(roof_service.app)
    assert _poll_until_finished(client, "once")["status"] == "complete"


def test_corrupt_record_is_skipped_on_restore(monkeypatch, tmp_path):
    async def fake_run_analysis(_request, report=None):
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", fake_run_analysis)
    queue_dir = tmp_path / "job-queue"
    queue_dir.mkdir(parents=True)
    (queue_dir / "garbage.json").write_text("{not json", encoding="utf-8")
    now = roof_service.epoch_seconds()
    (queue_dir / "good.json").write_text(
        json.dumps(
            {
                "job_id": "good",
                "cache_key": "good",
                "request": {"street_address": "800 Good Test Way, Miami, FL"},
                "status": "queued",
                "stage": "queued",
                "detail": None,
                "download_fraction": None,
                "created_at": now,
                "updated_at": now,
                "result": None,
                "error": None,
                "error_status": None,
                "error_detail": None,
                "interruptions": 0,
            }
        ),
        encoding="utf-8",
    )
    counts = roof_service._restore_persisted_jobs()
    assert counts["dropped"] == 1
    assert counts["resumed"] == 1
    assert not (queue_dir / "garbage.json").exists()
    client = TestClient(roof_service.app)
    assert _poll_until_finished(client, "good")["status"] == "complete"


def test_swept_job_record_is_forgotten(monkeypatch):
    async def fake_run_analysis(_request, report=None):
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", fake_run_analysis)
    client = TestClient(roof_service.app)
    submitted = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "900 Sweep Test Way, Miami, FL"}
    ).json()
    assert _poll_until_finished(client, submitted["job_id"])["status"] == "complete"

    # Age the finished job past its TTL, then sweep: the record file
    # goes with it, and the id answers the loud 404 again.
    roof_service._JOBS[submitted["job_id"]]["updated_at"] -= (
        roof_service.JOB_TTL_SECONDS + 60
    )
    roof_service._sweep_jobs()
    assert submitted["job_id"] not in roof_service._JOBS
    response = client.get(f"/v1/roof/analyze/jobs/{submitted['job_id']}")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "job_not_found"


def test_health_reports_queue_depth_and_cached_tiles():
    client = TestClient(roof_service.app)
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["jobs_queued"] == 0
    assert body["jobs_running"] == 0
    assert isinstance(body["cached_tiles"], int)


# --- Shared tile downloads -------------------------------------------------

TILE_PAYLOAD = b"LASF" + bytes(range(256)) * 12000  # ~3 MB of deterministic bytes


class _TileHandler(BaseHTTPRequestHandler):
    ranged_gets = 0
    plain_gets = 0

    def log_message(self, *_args):  # keep test output clean
        pass

    def do_HEAD(self):
        self.send_response(200)
        self.send_header("Content-Length", str(len(TILE_PAYLOAD)))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()

    def do_GET(self):
        range_header = self.headers.get("Range")
        if range_header:
            type(self).ranged_gets += 1
            start_s, end_s = range_header.removeprefix("bytes=").split("-")
            start, end = int(start_s), int(end_s)
            body = TILE_PAYLOAD[start : end + 1]
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(TILE_PAYLOAD)}")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        type(self).plain_gets += 1
        self.send_response(200)
        self.send_header("Content-Length", str(len(TILE_PAYLOAD)))
        self.end_headers()
        self.wfile.write(TILE_PAYLOAD)


@pytest.fixture()
def tile_server(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "localhost,127.0.0.1")
    monkeypatch.setenv("no_proxy", "localhost,127.0.0.1")
    _TileHandler.ranged_gets = 0
    _TileHandler.plain_gets = 0
    server = ThreadingHTTPServer(("127.0.0.1", 0), _TileHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}/tile.laz", _TileHandler
    server.shutdown()


_REAL_SLEEP = asyncio.sleep


async def _fast_sleep(_seconds):
    # Yield to the event loop (a waiter that never yields starves the
    # downloading coroutine) but return in wall-clock ~0s.
    await _REAL_SLEEP(0)


def test_concurrent_jobs_share_one_tile_download(tile_server, tmp_path, monkeypatch):
    """Two jobs needing the same tile must fetch it once: before this
    fix each downloaded into the same cache part files and raced."""
    url, handler = tile_server
    monkeypatch.setattr(roof_service, "TILE_DOWNLOAD_RANGED_MIN_BYTES", 1)
    monkeypatch.setattr(roof_service, "TILE_DOWNLOAD_CHUNKS", 4)
    monkeypatch.setattr(asyncio, "sleep", _fast_sleep)

    async def fetch_both():
        # Both jobs compute the same cache path for one tile URL (the
        # basename), exactly as ensure_tile does in production.
        dest = tmp_path / "tile.laz"
        await asyncio.gather(
            roof_service._download_tile_shared(url, dest),
            roof_service._download_tile_shared(url, dest),
        )
        return dest

    dest = asyncio.run(fetch_both())
    # Exactly one ranged download served both callers.
    assert handler.ranged_gets == 4
    assert handler.plain_gets == 0
    assert dest.read_bytes() == TILE_PAYLOAD


def test_shared_tile_download_failure_does_not_strand_waiters(
    tile_server, tmp_path, monkeypatch
):
    """If the owner's download fails, a waiter must try itself instead
    of hanging on the owner's event — and the registry must clear."""

    class FailingHandler(_TileHandler):
        def do_GET(self):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_HEAD(self):
            self.send_response(200)
            self.send_header("Content-Length", str(len(TILE_PAYLOAD)))
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()

    monkeypatch.setenv("NO_PROXY", "localhost,127.0.0.1")
    monkeypatch.setenv("no_proxy", "localhost,127.0.0.1")
    monkeypatch.setattr(roof_service, "TILE_DOWNLOAD_RANGED_MIN_BYTES", 1)
    monkeypatch.setattr(asyncio, "sleep", _fast_sleep)
    server = ThreadingHTTPServer(("127.0.0.1", 0), FailingHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}/tile.laz"

        async def fetch_both():
            dest = tmp_path / "tile.laz"
            await asyncio.gather(
                roof_service._download_tile_shared(url, dest),
                roof_service._download_tile_shared(url, dest),
            )

        with pytest.raises(Exception):
            asyncio.run(asyncio.wait_for(fetch_both(), timeout=20))
        assert not roof_service._TILE_FETCHES
    finally:
        server.shutdown()


# --- Progress reporting during silent stretches ----------------------------

def test_tnm_search_reports_each_attempt(monkeypatch):
    """A TNM search that stays down burns its retry budget in silence;
    every attempt must report, so the CRM's stall clock keeps
    resetting."""
    attempts = {"count": 0}

    class SearchHandler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            attempts["count"] += 1
            self.send_response(500)
            self.send_header("Content-Length", "0")
            self.end_headers()

    monkeypatch.setenv("NO_PROXY", "localhost,127.0.0.1")
    monkeypatch.setenv("no_proxy", "localhost,127.0.0.1")
    monkeypatch.setattr(roof_service, "TNM_SEARCH_ATTEMPTS", 2)
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_BASE_DELAY_S", 0.01)
    monkeypatch.setattr(roof_service, "TNM_SEARCH_RETRY_MAX_DELAY_S", 0.05)
    monkeypatch.setattr(roof_service, "_cached_tnm_tile_groups", lambda _polygon: [])
    server = ThreadingHTTPServer(("127.0.0.1", 0), SearchHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setattr(
            roof_service, "TNM_PRODUCTS_URL", f"http://127.0.0.1:{server.server_address[1]}/search"
        )
        reports: list[tuple[str, str | None]] = []
        polygon = Polygon(
            [(-80.0, 25.0), (-79.9999, 25.0), (-79.9999, 25.0001), (-80.0, 25.0001)]
        )
        with pytest.raises(roof_service._RetryableLidarFailure):
            asyncio.run(
                roof_service._read_lidar_facets_tnm(
                    polygon,
                    report=lambda stage, detail, _fraction: reports.append((stage, detail)),
                )
            )
        assert attempts["count"] == 2
        attempt_reports = [
            detail for _stage, detail in reports if detail and "attempt" in detail
        ]
        assert len(attempt_reports) == 2
        assert "attempt 1 of 2" in attempt_reports[0]
        assert "attempt 2 of 2" in attempt_reports[1]
    finally:
        server.shutdown()


def test_measure_footprint_reports_the_copc_search_and_tnm_fallback(monkeypatch):
    """The COPC catalogue search runs synchronously with no other
    progress tick; both the search step and the TNM fallback step
    must report."""
    monkeypatch.setattr(
        roof_service, "_read_lidar_facets", lambda _polygon, _provider=None: ([], {})
    )

    async def failing_tnm(_polygon, _provider=None, report=None):
        raise roof_service._RetryableLidarFailure("search down")

    monkeypatch.setattr(roof_service, "_read_lidar_facets_tnm", failing_tnm)
    reports: list[tuple[str, str | None]] = []
    polygon = Polygon(
        [(-80.0, 25.0), (-79.9999, 25.0), (-79.9999, 25.0001), (-80.0, 25.0001)]
    )
    with pytest.raises(Exception, match="503"):
        asyncio.run(
            roof_service._measure_footprint(
                polygon,
                "Test footprints",
                report=lambda stage, detail, _fraction: reports.append((stage, detail)),
            )
        )
    details = [detail for _stage, detail in reports if detail]
    assert any("3DEP point-cloud catalogue" in detail for detail in details)
    assert any("USGS National Map tiles" in detail for detail in details)


def test_startup_lifespan_restores_persisted_jobs(monkeypatch):
    """The app's lifespan handler restores the persisted queue on
    startup — the restore is not only a helper tests can call, it
    actually runs when the service boots."""
    async def fake_run_analysis(_request, report=None):
        return {"status": "footprint_only"}

    monkeypatch.setattr(roof_service, "_run_analysis", fake_run_analysis)
    client = TestClient(roof_service.app)
    submitted = client.post(
        "/v1/roof/analyze/jobs", json={"street_address": "300 Lifespan Test Way, Miami, FL"}
    ).json()
    assert _poll_until_finished(client, submitted["job_id"])["status"] == "complete"

    # Simulate a process restart: drop the in-memory state, keep the
    # persisted records on disk, then boot the app again.
    roof_service._JOBS.clear()
    with TestClient(roof_service.app) as started_client:
        restored = _poll_job(started_client, submitted["job_id"])
        assert restored["status"] == "complete"
        assert restored["result"]["status"] == "footprint_only"

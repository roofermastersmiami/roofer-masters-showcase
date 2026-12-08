"""Registration (drawing placement on the aerial) mechanism tests.

The estimator is tested on synthetic imagery geometry (no network);
the application path is tested through _facets_from_local_points with
the estimator monkeypatched, pinning the safety contract: a bounded
shift translates every emitted lat/lon rigidly while areas, edge
totals, pitches and facet counts are byte-identical, and an
over-bound shift is flagged, never applied.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from pyproj import CRS, Transformer
from scipy import ndimage
from shapely.geometry import Polygon

import main as svc

LAT, LON = 25.8870924, -80.3359667  # 2602 W 71st Pl (a named case)


def _transformers():
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={LAT} +lon_0={LON} +datum=WGS84 +units=m +no_defs"
    )
    return (
        Transformer.from_crs("EPSG:4326", local, always_xy=True),
        Transformer.from_crs(local, "EPSG:4326", always_xy=True),
    )


def _gable_points():
    """Two-plane gable roof in local metres: ridge along y at x=0,
    slopes falling to eaves at x=-5 and x=+5, z = 6 - 0.5*|x|."""
    xs = np.arange(-5.0, 5.01, 0.25)
    ys = np.arange(-4.0, 4.01, 0.25)
    xx, yy = np.meshgrid(xs, ys)
    zz = 6.0 - 0.5 * np.abs(xx)
    return np.column_stack([xx.ravel(), yy.ravel(), zz.ravel()])


def _footprint_polygon(to_local):
    rect = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    from_local = Transformer.from_crs(
        CRS.from_proj4(
            f"+proj=aeqd +lat_0={LAT} +lon_0={LON} +datum=WGS84 +units=m +no_defs"
        ),
        "EPSG:4326",
        always_xy=True,
    )
    coords = [from_local.transform(x, y) for x, y in rect.exterior.coords]
    return Polygon(coords)


def _run(monkeypatch, shift_info):
    to_local, from_local = _transformers()
    polygon = _footprint_polygon(to_local)
    points = _gable_points()
    base_facets, base_edges, base_ready, _, _ = svc._facets_from_local_points(
        points, polygon, to_local, from_local
    )
    assert base_facets, "synthetic gable must produce facets"
    monkeypatch.setattr(svc, "_estimate_registration_shift", lambda polys, fl: shift_info)
    out: dict = {}
    facets, edges, ready, _, _ = svc._facets_from_local_points(
        points, polygon, to_local, from_local,
        registration=True, registration_out=out,
    )
    return base_facets, base_edges, facets, edges, out


def test_best_shift_recovers_known_translation():
    # Synthetic edge map: a rectangle outline in pixel space; the
    # drawing samples are the same rectangle shifted by (+0.8 m east,
    # -0.5 m north) at 0.1 m/px, so the estimator must return
    # (-0.8, +0.5) to bring them back onto the edges.
    mpp = 0.1
    img = np.zeros((400, 400))
    img[100:300, 100] = 1; img[100:300, 300] = 1
    img[100, 100:300] = 1; img[300, 100:300] = 1
    dt = ndimage.distance_transform_edt(img == 0)
    pts = []
    for x in range(100, 301, 4):
        pts.append((x + 8, 100 + 5)); pts.append((x + 8, 300 + 5))
    for y in range(100, 301, 4):
        pts.append((100 + 8, y + 5)); pts.append((300 + 8, y + 5))
    dx, dy, s0, sb = svc._registration_best_shift(dt, np.array(pts, dtype=float), mpp)
    assert abs(dx - (-0.8)) <= 0.06
    assert abs(dy - 0.5) <= 0.06
    assert sb < 0.3 * s0


def test_source_selection_mirrors_crm_layers():
    template, zoom, name = svc._registration_source(25.98, -80.40)  # Miramar
    assert name == "broward_county" and zoom == 20
    template, zoom, name = svc._registration_source(LAT, LON)  # Hialeah
    assert name == "esri_world_imagery" and zoom == 21


def test_applied_shift_moves_placement_only(monkeypatch):
    shift = {"status": "applied", "applied": True, "dx_m": 0.8, "dy_m": -0.6,
             "magnitude_m": 1.0, "warning": None}
    base_facets, base_edges, facets, edges, out = _run(monkeypatch, shift)
    assert out["applied"] is True
    assert len(facets) == len(base_facets)
    assert edges == base_edges
    for base, moved in zip(base_facets, facets):
        assert moved["area_sqft"] == base["area_sqft"]
        assert moved["pitch_degrees"] == base["pitch_degrees"]
        assert moved["pitch_rise_per_12"] == base["pitch_rise_per_12"]
        assert len(moved["boundary_latlon"]) == len(base["boundary_latlon"])
        for (blat, blon, _bz), (mlat, mlon, _mz) in zip(
            base["boundary_latlon"], moved["boundary_latlon"]
        ):
            # +0.8 m east, -0.6 m north, expressed in degrees.
            assert mlon - blon == pytest.approx(0.8 / (111320 * np.cos(np.radians(LAT))), abs=3e-6)
            assert mlat - blat == pytest.approx(-0.6 / 110540.0, abs=3e-6)


def test_flagged_large_offset_never_applied(monkeypatch):
    # Simulate the estimator's own bound logic via its info contract:
    # when it reports flagged_large_offset, applied is False and the
    # emission must be byte-identical to the unregistered run.
    shift = {"status": "flagged_large_offset", "applied": False, "dx_m": 0.0,
             "dy_m": 0.0, "magnitude_m": 0.0,
             "warning": "Registration offset estimated at 2.30 m exceeds the 1.5 m safe bound"}
    base_facets, base_edges, facets, edges, out = _run(monkeypatch, shift)
    assert out["status"] == "flagged_large_offset"
    assert edges == base_edges
    for base, moved in zip(base_facets, facets):
        assert moved["boundary_latlon"] == base["boundary_latlon"]


def test_estimator_bound_logic(monkeypatch):
    # Drive the real estimator with a stubbed imagery fetch whose
    # edge map demands a 2.3 m shift: it must flag, not apply.
    to_local, from_local = _transformers()
    square = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    mpp = 156543.03392 * np.cos(np.radians(LAT)) / (2 ** 21)
    # Build a DT centred so the outline's best fit sits 2.3 m west:
    # edges are a rectangle offset accordingly in the Mercator frame.
    size = 1400
    img = np.zeros((size, size))
    cx, cy = size // 2, size // 2
    hx, hy = int(5 / mpp), int(4 / mpp)
    off = int(2.3 / mpp)
    img[cy - hy:cy + hy, cx - hx - off] = 1; img[cy - hy:cy + hy, cx + hx - off] = 1
    img[cy - hy, cx - hx - off:cx + hx - off] = 1; img[cy + hy, cx - hx - off:cx + hx - off] = 1
    dt = ndimage.distance_transform_edt(img == 0)
    gx, gy = svc._mercator_global_px(LON, LAT, 21)
    monkeypatch.setattr(
        svc, "_registration_edge_dt",
        lambda template, zoom, lat, lon, half_m: (dt, gx - cx, gy - cy, mpp),
    )
    info = svc._estimate_registration_shift([square], from_local)
    assert info["status"] == "flagged_large_offset"
    assert info["applied"] is False
    assert info["warning"]


def test_estimator_failure_is_silent_no_shift(monkeypatch):
    to_local, from_local = _transformers()
    square = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    monkeypatch.setattr(svc, "_registration_edge_dt", lambda *a: None)
    info = svc._estimate_registration_shift([square], from_local)
    assert info["applied"] is False and info["status"] == "unavailable"

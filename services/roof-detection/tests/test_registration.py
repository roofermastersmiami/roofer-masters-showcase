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
    monkeypatch.setattr(
        svc, "_estimate_registration_shift", lambda polys, fl, **_kw: shift_info
    )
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
    # edge map demands a shift of (-2.3, -1.2) m - magnitude 2.59 m,
    # beyond the 2.5 m safe bound: it must flag, not apply.
    to_local, from_local = _transformers()
    square = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    mpp = 156543.03392 * np.cos(np.radians(LAT)) / (2 ** 21)
    # Build a DT centred so the outline's best fit sits 2.3 m west
    # and 1.2 m south: edges are a rectangle offset accordingly in
    # the Mercator frame (south = larger row index).
    size = 1400
    img = np.zeros((size, size))
    cx, cy = size // 2, size // 2
    hx, hy = int(5 / mpp), int(4 / mpp)
    off_x, off_y = int(2.3 / mpp), int(1.2 / mpp)
    img[cy - hy + off_y:cy + hy + off_y, cx - hx - off_x] = 1
    img[cy - hy + off_y:cy + hy + off_y, cx + hx - off_x] = 1
    img[cy - hy + off_y, cx - hx - off_x:cx + hx - off_x] = 1
    img[cy + hy + off_y, cx - hx - off_x:cx + hx - off_x] = 1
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


def _stub_rect_dt(monkeypatch, edge_shift_east_m, edge_shift_north_m, add_px=0.0):
    """Stub the imagery fetch with a synthetic DT (z21 Mercator frame
    around LAT/LON): the edges of a 10x8 m rectangle whose centre is
    shifted by (edge_shift_east_m, edge_shift_north_m) from the
    drawing square's centre, so the estimator's correct answer is
    that same shift. add_px adds a constant clutter floor to every
    distance, which compresses the score ratio toward 1 without
    moving the argmin - the Maria/Miramar failure mode of the old
    ratio gate."""
    mpp = 156543.03392 * np.cos(np.radians(LAT)) / (2 ** 21)
    size = 1400
    img = np.zeros((size, size))
    cx, cy = size // 2, size // 2
    hx, hy = int(5 / mpp), int(4 / mpp)
    ex = int(round(edge_shift_east_m / mpp))
    ey = int(round(edge_shift_north_m / mpp))
    img[cy - hy - ey:cy + hy - ey, cx - hx + ex] = 1
    img[cy - hy - ey:cy + hy - ey, cx + hx + ex] = 1
    img[cy - hy - ey, cx - hx + ex:cx + hx + ex] = 1
    img[cy + hy - ey, cx - hx + ex:cx + hx + ex] = 1
    dt = ndimage.distance_transform_edt(img == 0) + add_px
    gx, gy = svc._mercator_global_px(LON, LAT, 21)
    monkeypatch.setattr(
        svc, "_registration_edge_dt",
        lambda template, zoom, lat, lon, half_m: (dt, gx - cx, gy - cy, mpp),
    )


def test_estimator_applies_when_ratio_weak_but_halves_agree(monkeypatch):
    # The Dec-8 regression: a real 0.94 m placement whose chamfer
    # score ratio stays above the old 0.80 gate because a constant
    # clutter floor dominates both scores. Split-half agreement is
    # the confidence signal now, so the shift must be applied.
    to_local, from_local = _transformers()
    square = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    _stub_rect_dt(monkeypatch, 0.8, -0.5, add_px=80.0)
    info = svc._estimate_registration_shift([square], from_local)
    assert info["score_ratio"] > 0.80  # the old gate would abstain
    assert info["status"] == "applied"
    assert info["applied"] is True
    assert info["dx_m"] == pytest.approx(0.8, abs=0.1)
    assert info["dy_m"] == pytest.approx(-0.5, abs=0.1)
    assert info["half_disagreement_m"] <= 0.25


def test_estimator_abstains_when_halves_disagree(monkeypatch):
    # Gate wiring: when the two interleaved halves of the samples
    # cannot agree on the placement, the estimate is ambiguous and
    # nothing is applied, however good the full-set score looks.
    # The halves are re-settled by the anchored local search, so the
    # stub makes each half's local optimum land 0.8 m from the full
    # fit in opposite directions.
    to_local, from_local = _transformers()
    square = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    monkeypatch.setattr(
        svc, "_registration_edge_dt",
        lambda *a: (np.zeros((10, 10)), 0.0, 0.0, 0.1),
    )
    monkeypatch.setattr(
        svc, "_registration_best_shift",
        lambda dt, pts_px, mpp: (0.8, 0.0, 10.0, 5.0),
    )
    calls = {"n": 0}

    def fake_local_shift(dt, pts_px, mpp, anchor, radius_m):
        calls["n"] += 1
        return (anchor[0] - 0.8, anchor[1]) if calls["n"] == 1 else (anchor[0] + 0.8, anchor[1])

    monkeypatch.setattr(svc, "_registration_local_shift", fake_local_shift)
    info = svc._estimate_registration_shift([square], from_local)
    assert info["status"] == "no_confident_match"
    assert info["applied"] is False
    assert info["half_disagreement_m"] == pytest.approx(0.8, abs=0.01)


def test_estimator_excludes_near_flat_appendage(monkeypatch):
    # Francisco's failure mode: a near-flat patio cover whose drawn
    # outline sits far from its imagery edges must not drag the main
    # house's placement fit. With pitches supplied, the fit runs on
    # the pitched house alone and lands its true correction.
    to_local, from_local = _transformers()
    house = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    patio = Polygon([(22, -2.5), (28, -2.5), (28, 2.5), (22, 2.5)])
    _stub_rect_dt(monkeypatch, 0.8, -0.5)
    info = svc._estimate_registration_shift(
        [house, patio], from_local, polygon_pitches=[20.0, 1.5]
    )
    assert info["excluded_near_flat_polygons"] == 1
    assert info["fit_polygon_count"] == 1
    assert info["status"] == "applied"
    assert info["dx_m"] == pytest.approx(0.8, abs=0.1)
    assert info["dy_m"] == pytest.approx(-0.5, abs=0.1)
    # Without pitch information nothing is excluded.
    info2 = svc._estimate_registration_shift([house, patio], from_local)
    assert info2["excluded_near_flat_polygons"] == 0


def test_estimator_reports_aligned_when_already_placed(monkeypatch):
    to_local, from_local = _transformers()
    square = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    _stub_rect_dt(monkeypatch, 0.0, 0.0)
    info = svc._estimate_registration_shift([square], from_local)
    assert info["status"] == "aligned"
    assert info["applied"] is False
    assert info["dx_m"] == 0.0 and info["dy_m"] == 0.0


def test_fit_polygons_flat_house_guard():
    steep_a = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])       # 80 m2
    steep_b = Polygon([(20, 0), (30, 0), (30, 8), (20, 8)])     # 80 m2
    flat_big = Polygon([(0, 20), (20, 20), (20, 32), (0, 32)])  # 240 m2
    flat_small = Polygon([(40, 0), (46, 0), (46, 5), (40, 5)])  # 30 m2
    # Steep majority: the flat appendage is excluded.
    fit, n = svc._registration_fit_polygons(
        [steep_a, steep_b, flat_small], [20.0, 18.0, 1.5]
    )
    assert n == 1 and len(fit) == 2
    # Flat majority (a mostly-flat house): everything is fitted.
    fit, n = svc._registration_fit_polygons([steep_a, flat_big], [20.0, 1.0])
    assert n == 0 and len(fit) == 2
    # All flat: everything is fitted.
    fit, n = svc._registration_fit_polygons([flat_big, flat_small], [1.0, 2.0])
    assert n == 0 and len(fit) == 2
    # No pitches / length mismatch: everything is fitted.
    fit, n = svc._registration_fit_polygons([steep_a, flat_small], None)
    assert n == 0 and len(fit) == 2
    fit, n = svc._registration_fit_polygons([steep_a, flat_small], [20.0])
    assert n == 0 and len(fit) == 2


def _run_scripted(monkeypatch, estimates):
    """Emission path with a scripted estimator: estimates[0] answers
    the placement fit, estimates[1] answers the verification fit on
    the shipped rings."""
    to_local, from_local = _transformers()
    polygon = _footprint_polygon(to_local)
    points = _gable_points()
    base_facets, base_edges, _ready, _, _ = svc._facets_from_local_points(
        points, polygon, to_local, from_local
    )
    assert base_facets, "synthetic gable must produce facets"
    calls = {"n": 0}

    def fake(_polys, _fl, **_kw):
        idx = min(calls["n"], len(estimates) - 1)
        calls["n"] += 1
        return dict(estimates[idx])

    monkeypatch.setattr(svc, "_estimate_registration_shift", fake)
    out: dict = {}
    facets, edges, _ready2, _, _ = svc._facets_from_local_points(
        points, polygon, to_local, from_local,
        registration=True, registration_out=out,
    )
    return base_facets, facets, out, calls


def _applied_info(dx, dy, magnitude=None):
    return {"status": "applied", "applied": True, "dx_m": dx, "dy_m": dy,
            "magnitude_m": abs(dx) if magnitude is None else magnitude,
            "warning": None,
            "estimated_dx_m": dx, "estimated_dy_m": dy,
            "estimated_magnitude_m": abs(dx) if magnitude is None else magnitude}


def test_verification_reverts_shift_that_fails_on_shipped_rings(monkeypatch):
    # Maria's pattern (2026-12-08): the tiling fit applies a shift,
    # but re-estimating on the SHIPPED rings says the drawing still
    # sits ~0.9 m off - the correction is reverted and the shipped
    # facets match the unregistered baseline.
    base_facets, facets, out, calls = _run_scripted(monkeypatch, [
        _applied_info(0.8, -0.6, magnitude=1.0),
        _applied_info(0.7, -0.55, magnitude=0.89),
    ])
    assert calls["n"] == 2
    assert out["status"] == "reverted_unverified"
    assert out["applied"] is False
    assert out["dx_m"] == 0.0 and out["dy_m"] == 0.0
    assert out["verification"]["estimated_magnitude_m"] == 0.89
    assert len(facets) == len(base_facets)
    for base, got in zip(base_facets, facets):
        assert got["area_sqft"] == pytest.approx(base["area_sqft"])
        for (blat, blon, _bz), (glat, glon, _gz) in zip(
            base["boundary_latlon"], got["boundary_latlon"]
        ):
            assert glat == pytest.approx(blat, abs=3e-6)
            assert glon == pytest.approx(blon, abs=3e-6)


def test_verification_keeps_shift_that_verifies(monkeypatch):
    # A correction whose shipped-ring residual is within tolerance
    # is kept, and the verification estimate is recorded.
    base_facets, facets, out, calls = _run_scripted(monkeypatch, [
        _applied_info(0.8, -0.6, magnitude=1.0),
        _applied_info(-0.06, 0.08, magnitude=0.10),
    ])
    assert calls["n"] == 2
    assert out["status"] == "applied"
    assert out["applied"] is True
    assert out["dx_m"] == 0.8 and out["dy_m"] == -0.6
    assert out["verification"]["estimated_magnitude_m"] == 0.10
    moved = facets[0]["boundary_latlon"][0]
    base = base_facets[0]["boundary_latlon"][0]
    assert moved[1] - base[1] == pytest.approx(
        0.8 / (111320 * np.cos(np.radians(LAT))), abs=3e-6
    )


def test_fit_is_estimated_on_the_shipped_rings(monkeypatch):
    # N3 (Maria, 2026-12-09): the placement fit must judge the exact
    # rings that ship — the serialized, conditioned, converter-
    # repaired facet rings — not the pre-conditioning tiling. The
    # scripted estimator records the polygons of its FIRST call (the
    # fit); they must be the unregistered run's shipped rings,
    # rebuilt in the local frame, facet for facet.
    to_local, from_local = _transformers()
    polygon = _footprint_polygon(to_local)
    points = _gable_points()
    base_facets, _e, _r, _, _ = svc._facets_from_local_points(
        points, polygon, to_local, from_local
    )
    assert base_facets
    seen: dict = {}

    def fake(polys, _fl, **_kw):
        if "fit" not in seen:
            seen["fit"] = list(polys)
        return {"status": "aligned", "applied": False, "dx_m": 0.0,
                "dy_m": 0.0, "magnitude_m": 0.0, "warning": None,
                "estimated_dx_m": 0.0, "estimated_dy_m": 0.0,
                "estimated_magnitude_m": 0.0}

    monkeypatch.setattr(svc, "_estimate_registration_shift", fake)
    out: dict = {}
    svc._facets_from_local_points(
        points, polygon, to_local, from_local,
        registration=True, registration_out=out,
    )
    assert out["status"] == "aligned"
    fit_polys = seen["fit"]
    shipped = []
    for facet in base_facets:
        ring_xy = [
            to_local.transform(float(p[1]), float(p[0]))
            for p in facet["boundary_latlon"]
            if len(p) >= 2
        ]
        if len(ring_xy) >= 3:
            shipped.append(Polygon(ring_xy))
    assert len(fit_polys) == len(shipped)
    for fit_poly, shipped_poly in zip(fit_polys, shipped):
        assert fit_poly.symmetric_difference(shipped_poly).area < 0.01 * max(
            shipped_poly.area, 1.0
        )


def test_revert_translation_round_trips_serialized_facets():
    # _revert_registration_translation undoes exactly the placement
    # shift on the emitted lat/lon rings and downspout positions,
    # elevations untouched.
    to_local, from_local = _transformers()
    ring = []
    for x, y in [(0.0, 0.0), (10.0, 0.0), (10.0, 8.0), (0.0, 8.0), (0.0, 0.0)]:
        lon, lat = from_local.transform(x, y)
        ring.append([round(lat, 7), round(lon, 7), 12.5])
    facets = [{"boundary_latlon": [list(p) for p in ring]}]
    glon, glat = from_local.transform(5.0, -2.0)
    gutters = {"downspouts": [{"lat": round(glat, 7), "lon": round(glon, 7)}]}
    orig_gutter = dict(gutters["downspouts"][0])
    dx, dy = 0.8, -0.6

    def shift_fwd(lat, lon):
        x, y = to_local.transform(lon, lat)
        nlon, nlat = from_local.transform(x + dx, y + dy)
        return round(nlat, 7), round(nlon, 7)

    for facet in facets:
        facet["boundary_latlon"] = [
            [*shift_fwd(p[0], p[1]), *p[2:]] for p in facet["boundary_latlon"]
        ]
    nlat, nlon = shift_fwd(
        gutters["downspouts"][0]["lat"], gutters["downspouts"][0]["lon"]
    )
    gutters["downspouts"][0].update({"lat": nlat, "lon": nlon})
    svc._revert_registration_translation(facets, gutters, to_local, from_local, dx, dy)
    for p, q in zip(facets[0]["boundary_latlon"], ring):
        assert p[0] == pytest.approx(q[0], abs=2e-6)
        assert p[1] == pytest.approx(q[1], abs=2e-6)
        assert p[2] == q[2]
    assert gutters["downspouts"][0]["lat"] == pytest.approx(orig_gutter["lat"], abs=2e-6)
    assert gutters["downspouts"][0]["lon"] == pytest.approx(orig_gutter["lon"], abs=2e-6)


def test_registration_dt_cache_reuses_same_house_fetch(monkeypatch):
    # The placement fit and its verification share one tile fetch
    # when their centres are within a few metres; a different house
    # fetches again.
    calls = {"n": 0}

    def fake_fetch(template, zoom, lat, lon, half_m):
        calls["n"] += 1
        return ("dt", 0.0, 0.0, 0.1)

    monkeypatch.setattr(svc, "_registration_edge_dt", fake_fetch)
    cache: dict = {}
    first = svc._registration_fetch_dt("t", 20, 25.9, -80.3, 30.0, cache)
    second = svc._registration_fetch_dt("t", 20, 25.90001, -80.30001, 30.0, cache)
    assert first == second and calls["n"] == 1
    svc._registration_fetch_dt("t", 20, 26.1, -80.5, 30.0, cache)
    assert calls["n"] == 2


# ---------------------------------------------------------------------------
# Estimator population / agreement regression tests (2026-12-08 second
# pass). The recorded failures these pin:
# - Maria: fit (tiling, outline-only samples) estimated (0.08, -0.40)
#   while the shipped rings' total need was (-0.24, +0.24); the
#   verification reverted and the drawing shipped unshifted.
# - Ave148: fit (1.31, -0.13) vs shipped-ring total (1.57, +0.22);
#   verification residual 0.44 m > tolerance -> reverted_unverified.
# - Francisco: split-half disagreement 0.301 m > the 0.25 m gate on a
#   sane estimate -> no_confident_match, nothing applied.
# Root cause: fit and verification sampled different populations
# (union outline of exactly-tiling polygons, weighted by vertex
# segmentation, vs serialized facet rings whose conditioning gaps
# leak seam edges into the union exterior), and the split-half check
# ran two more GLOBAL searches whose sparse halves basin-hopped in
# repetitive imagery. The fix samples every facet ring uniformly by
# arc length on both paths and anchors the half searches at the
# full fit. The gates themselves are unchanged.
# ---------------------------------------------------------------------------


def _stub_house_dt(monkeypatch, shift_east_m, shift_north_m, seam=True,
                   neighbour_dx_m=None):
    """Synthetic z21 DT for a 10x8 m two-facet house centred on
    LAT/LON: outline edges (and optionally the interior seam at
    x = -5/3 m) sit at (shift_east_m, shift_north_m) from the drawn
    position, so the correct registration estimate is that shift.
    neighbour_dx_m adds a second, seam-less copy of the outline
    offset by that many metres east - a neighbouring identical
    house whose outline alone ties with the true one."""
    mpp = 156543.03392 * np.cos(np.radians(LAT)) / (2 ** 21)
    size = 1400
    img = np.zeros((size, size))
    cx, cy = size // 2, size // 2
    hx, hy = int(5 / mpp), int(4 / mpp)

    def draw_rect(centre_east_m):
        ex = int(round(centre_east_m / mpp))
        ey = int(round(shift_north_m / mpp))
        img[cy - hy - ey:cy + hy - ey, cx - hx + ex] = 1
        img[cy - hy - ey:cy + hy - ey, cx + hx + ex] = 1
        img[cy - hy - ey, cx - hx + ex:cx + hx + ex] = 1
        img[cy + hy - ey, cx - hx + ex:cx + hx + ex] = 1
        return ex, ey

    ex, ey = draw_rect(shift_east_m)
    if seam:
        sx = cx + ex + int(round((-5.0 / 3.0) / mpp))
        img[cy - hy - ey:cy + hy - ey, sx] = 1
    if neighbour_dx_m is not None:
        draw_rect(shift_east_m + neighbour_dx_m)
    dt = ndimage.distance_transform_edt(img == 0)
    gx, gy = svc._mercator_global_px(LON, LAT, 21)
    monkeypatch.setattr(
        svc, "_registration_edge_dt",
        lambda template, zoom, lat, lon, half_m: (dt, gx - cx, gy - cy, mpp),
    )


def _two_facet_house():
    """Two polygons tiling the 10x8 m square, split at x = -5/3."""
    left = Polygon([(-5, -4), (-5.0 / 3.0, -4), (-5.0 / 3.0, 4), (-5, 4)])
    right = Polygon([(-5.0 / 3.0, -4), (5, -4), (5, 4), (-5.0 / 3.0, 4)])
    return [left, right]


def test_ring_samples_uniform_regardless_of_segmentation():
    # The same geometric ring, once plain and once with collinear
    # vertices inserted every metre, must yield the same number of
    # samples at (nearly) the same arc-length positions: the sample
    # population is a property of the geometry, not the vertex list.
    plain = [(0.0, 0.0), (10.0, 0.0), (10.0, 8.0), (0.0, 8.0), (0.0, 0.0)]
    dense = []
    for (ax, ay), (bx, by) in zip(plain, plain[1:]):
        length = float(np.hypot(bx - ax, by - ay))
        steps = int(length)
        for i in range(steps):
            dense.append((ax + (bx - ax) * i / steps, ay + (by - ay) * i / steps))
    dense.append(plain[0])
    a = svc._registration_ring_samples(plain, 0.4)
    b = svc._registration_ring_samples(dense, 0.4)
    assert len(a) == len(b) and len(a) >= 80
    for (ax, ay), (bx, by) in zip(a, b):
        assert abs(ax - bx) < 0.05 and abs(ay - by) < 0.05


def test_estimator_fit_and_verify_populations_agree(monkeypatch):
    # Fit population (exact tiling polygons) vs verification
    # population (the same facets as serialized rings: a hairline
    # gap cut between them and extra collinear vertices, as emission
    # conditioning produces). Both must recover the known shift and
    # agree with each other - the Maria/Ave148 failure was the two
    # populations legitimately estimating different quantities.
    from shapely.affinity import translate

    to_local, from_local = _transformers()
    _stub_house_dt(monkeypatch, 0.8, -0.5)
    tiling = _two_facet_house()
    fit = svc._estimate_registration_shift(tiling, from_local)
    assert fit["status"] == "applied"
    assert fit["dx_m"] == pytest.approx(0.8, abs=0.1)
    assert fit["dy_m"] == pytest.approx(-0.5, abs=0.1)
    assert fit["sample_population"] == "facet_rings"
    # Serialized-style rings: gap between the facets, densified
    # vertices, and the fit's shift already applied (as the shipped
    # drawing would carry it) - the verification estimate on them
    # must then be ~zero, i.e. the correction verifies and is kept.
    serialized = [
        translate(tiling[0], xoff=fit["dx_m"] - 0.015, yoff=fit["dy_m"]),
        translate(tiling[1], xoff=fit["dx_m"] + 0.015, yoff=fit["dy_m"]),
    ]
    serialized = [p.segmentize(1.0) for p in serialized]
    verify = svc._estimate_registration_shift(serialized, from_local)
    assert verify["status"] in ("applied", "aligned")
    assert verify["estimated_magnitude_m"] <= svc.REGISTRATION_VERIFY_TOLERANCE_M


def test_estimator_seam_pins_placement_when_outlines_repeat(monkeypatch):
    # Maria's field: an identical neighbouring outline 2.2 m west
    # whose edges tie with the true house on outline samples alone.
    # The interior seam exists only on the true house, so the
    # all-rings population must pick the true basin - and both
    # anchored halves must support it.
    to_local, from_local = _transformers()
    _stub_house_dt(monkeypatch, 0.8, -0.5, seam=True, neighbour_dx_m=-2.2)
    info = svc._estimate_registration_shift(_two_facet_house(), from_local)
    assert info["status"] == "applied"
    assert info["dx_m"] == pytest.approx(0.8, abs=0.1)
    assert info["dy_m"] == pytest.approx(-0.5, abs=0.1)
    assert info["half_disagreement_m"] <= svc.REGISTRATION_MAX_HALF_DISAGREEMENT_M
    # The seam is in the sample population: the two facet rings
    # total 52 m of ring against the outline's 36 m, so an
    # outline-only sample count (~90) cannot reach this count.
    assert info["sample_count"] >= 120


def test_local_shift_stays_in_anchor_basin():
    # The anchored half search must not basin-hop: with two equal
    # basins 2 m apart, a search anchored at one stays within its
    # radius of that anchor even though the other basin scores the
    # same.
    mpp = 0.1
    img = np.zeros((400, 400))
    for cx in (150, 170):  # two vertical edge lines, 2 m apart
        img[100:300, cx] = 1
    dt = ndimage.distance_transform_edt(img == 0)
    pts = np.array([(150.0, y) for y in range(100, 300, 4)], dtype=float)
    # Anchor on the second line (x=170 px == +2.0 m from the pts).
    bx, by = svc._registration_local_shift(dt, pts, mpp, (2.0, 0.0), 0.75)
    assert abs(bx - 2.0) <= 0.75 and abs(by) <= 0.75
    # And it does move when the anchor basin is genuinely off: pts
    # sit 0.4 m east of the anchor's line, so the local optimum is
    # 0.4 m west of the anchor.
    bx, by = svc._registration_local_shift(dt, pts, mpp, (2.4, 0.0), 0.75)
    assert bx == pytest.approx(2.0, abs=0.06)



def test_estimator_seam_breaks_north_south_outline_symmetry(monkeypatch):
    # sw302's failure: a hip-style outline is symmetric north/south,
    # so outline samples alone tie between the true placement and
    # its mirror 3.6 m away - the old estimator landed in the mirror
    # basin (dy +2.39 against a true -2.56) and its halves then
    # disagreed. Here the mirror is scanned FIRST by the grid, so an
    # outline-only estimator picks it; the horizontal seam near the
    # north edge exists only on the true house, and the all-rings
    # population must pick the true basin.
    mpp = 156543.03392 * np.cos(np.radians(LAT)) / (2 ** 21)
    size = 1400
    img = np.zeros((size, size))
    cx, cy = size // 2, size // 2
    hx, hy = int(5 / mpp), int(4 / mpp)
    ex = int(round(0.3 / mpp))
    ey = int(round(1.8 / mpp))

    def draw_rect(north_m):
        oy = int(round(north_m / mpp))
        img[cy - hy - oy:cy + hy - oy, cx - hx + ex] = 1
        img[cy - hy - oy:cy + hy - oy, cx + hx + ex] = 1
        img[cy - hy - oy, cx - hx + ex:cx + hx + ex] = 1
        img[cy + hy - oy, cx - hx + ex:cx + hx + ex] = 1
        return oy

    oy = draw_rect(1.8)  # true house, seam near its north edge
    seam_row = cy - oy - int(round(2.0 / mpp))
    img[seam_row, cx - hx + ex:cx + hx + ex] = 1
    # Mirror house, outline only. Its -1.75 m offset sits exactly on
    # the search grid while the true +1.8 m sits between grid
    # points, so on outline samples alone the mirror scores strictly
    # better and an outline-only estimator deterministically picks
    # it; only the seam population can break the tie correctly.
    draw_rect(-1.75)
    dt = ndimage.distance_transform_edt(img == 0)
    gx, gy = svc._mercator_global_px(LON, LAT, 21)
    monkeypatch.setattr(
        svc, "_registration_edge_dt",
        lambda template, zoom, lat, lon, half_m: (dt, gx - cx, gy - cy, mpp),
    )
    to_local, from_local = _transformers()
    main_facet = Polygon([(-5, -4), (5, -4), (5, 2), (-5, 2)])
    top_facet = Polygon([(-5, 2), (5, 2), (5, 4), (-5, 4)])
    info = svc._estimate_registration_shift([main_facet, top_facet], from_local)
    assert info["status"] == "applied"
    assert info["dx_m"] == pytest.approx(0.3, abs=0.1)
    assert info["dy_m"] == pytest.approx(1.8, abs=0.1)
    assert info["half_disagreement_m"] <= svc.REGISTRATION_MAX_HALF_DISAGREEMENT_M

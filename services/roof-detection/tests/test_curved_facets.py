"""Phase 5d unit tests: curved (cone) facet detection, true-area
measurement, and rim drawing.

Synthetic scenes in local metric coordinates, built through the
same _dsm_labelling_tiling entry as the Phase 4 tests:

- a gabled roof with a true cone turret section must yield
  exactly one curved facet, fitted back to the scene's centre
  and slope, credited the cone's TRUE surface area (plan area
  times sqrt(1 + slope^2)) rather than a flat facet's, with the
  house total preserved, and its region's rim vertices must sit
  on the fitted rim circle (the drawn arc);
- plain gabled and flat-patio scenes must never produce a
  curved facet.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely.geometry import Polygon

import main

SQFT = 10.7639104167

PLANE_LEFT = (0.3, 0.0, 5.0)
PLANE_RIGHT = (-0.3, 0.0, 11.0)
OUTLINE = Polygon([(0, 0), (20, 0), (20, 12), (0, 12)])

# The synthetic turret: a full cone section standing on the
# right slope, fully inside the outline. The slope (0.8, ~39
# degrees — a typical turret pitch) is steep enough that no
# plane patch can fit a piece of the surface within the
# discovery rmse gate: over a 2 m patch the cone's sagitta is
# ~0.2 m. (A shallow cone whose patches planes CAN explain is
# legitimately planed by the pipeline — the curved win-margin
# gate exists exactly for that contest.)
CONE_CENTRE = (16.0, 6.0)
CONE_APEX_Z = 8.2
CONE_SLOPE = 0.8
CONE_RADIUS = 3.5


def _pitch(plane: tuple[float, float, float]) -> float:
    a, b, _c = plane
    return math.degrees(math.atan(math.hypot(a, b)))


def _z(plane: tuple[float, float, float], x: float, y: float) -> float:
    a, b, c = plane
    return a * x + b * y + c


def _pool(plane_at, spacing: float = 0.25, noise: float = 0.004, seed: int = 7):
    rng = np.random.default_rng(seed)
    xs = np.arange(spacing / 2, 20, spacing)
    ys = np.arange(spacing / 2, 12, spacing)
    pts = []
    for x in xs:
        for y in ys:
            z = plane_at(float(x), float(y)) + float(rng.normal(0, noise))
            pts.append((float(x), float(y), z))
    return np.array(pts, dtype=float)


def _areas(fitted: list[Polygon], planes) -> list[float]:
    return [
        poly.area / math.cos(math.radians(_pitch(plane))) * SQFT
        for poly, plane in zip(fitted, planes)
    ]


def _fitted() -> list[Polygon]:
    return [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]


def _tiling(pool):
    fitted = _fitted()
    planes = [PLANE_LEFT, PLANE_RIGHT]
    pitches = [_pitch(p) for p in planes]
    areas = _areas(fitted, planes)
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, pitches, areas, pool, OUTLINE, partition,
    )
    return result, areas


def _cone_pool():
    def plane_at(x, y):
        r = math.hypot(x - CONE_CENTRE[0], y - CONE_CENTRE[1])
        if r <= CONE_RADIUS:
            return CONE_APEX_Z - CONE_SLOPE * r
        return _z(PLANE_LEFT, x, y) if x <= 10 else _z(PLANE_RIGHT, x, y)

    return _pool(plane_at)


def test_cone_section_detected_and_measured_to_true_area():
    result, areas_in = _tiling(_cone_pool())
    assert result is not None
    curved = [
        (di, d)
        for di, d in enumerate(result["discovered"])
        if d.get("curved")
    ]
    assert len(curved) == 1
    di, desc = curved[0]
    surf = desc["curved"]
    assert surf["kind"] == "cone"
    # The fit recovers the scene's geometry.
    cx, cy = surf["centre"]
    assert cx == pytest.approx(CONE_CENTRE[0], abs=0.6)
    assert cy == pytest.approx(CONE_CENTRE[1], abs=0.6)
    assert surf["slope"] == pytest.approx(CONE_SLOPE, abs=0.10)
    assert surf["fit_rmse_m"] <= main._LAB_CURVED_MAX_RMSE_M
    assert surf["point_count"] >= main._LAB_CURVED_MIN_INLIERS

    index = 2 + di  # two fitted facets precede the discoveries
    region = result["regions"][index]
    area_sqft = result["areas_sqft"][index]
    # True curved area: over the facet's own territory the cone's
    # surface factor is sqrt(1 + slope^2) everywhere (apex point
    # aside), so the credited area must be the plan area times
    # that factor — NOT the flat plan area, and NOT a plane's
    # pitch factor.
    plan_sqft = region.area * SQFT
    expected = plan_sqft * math.sqrt(1.0 + CONE_SLOPE**2)
    assert area_sqft == pytest.approx(expected, rel=0.07)
    assert area_sqft > plan_sqft * 1.05
    # The territory is the part of the turret the planes could
    # not explain — the cone's core sector (the flanks of a cone
    # are locally near-planar and legitimately go to plane
    # facets, exactly as on Miramar). It must be a substantial
    # piece of the disc, centred on the turret, not a sliver.
    assert 7.0 <= region.area <= math.pi * CONE_RADIUS**2
    assert surf["rim_radius_m"] >= 1.5
    # Total-preserving bookkeeping: carving the cone out of the
    # fitted facets does not move the house's reported total.
    total_after = sum(result["areas_sqft"])
    assert abs(total_after - sum(areas_in)) / sum(areas_in) < 0.001

    # The drawn rim: the region's outer vertices sit ON the
    # fitted rim circle (the arc the CRM drawing will render).
    rim = surf["rim_radius_m"]
    on_circle = 0
    for part in main._polygon_parts(region):
        verts = np.array(part.exterior.coords)
        radii = np.hypot(verts[:, 0] - cx, verts[:, 1] - cy)
        on_circle += int((np.abs(radii - rim) <= 0.15).sum())
    assert on_circle >= 8


def test_cone_rim_band_partition_has_no_island():
    # The rim-band redraw at the labelling stage must leave a
    # partition in which the cone is integrated, never an
    # island: on Miramar 3062 a surface-blind fragment
    # assignment once left a planar facet's polygon WRAPPING
    # the turret disc (the cone region sitting in that facet's
    # hole, the true neighbours kept off the rim), which the
    # surgery's face recovery cannot honour. Scene: the same
    # turret standing on the SEAM between the two fitted
    # planes, so both planes are true rim neighbours.
    # Invariants: the regions tile the outline exactly and are
    # pairwise disjoint; the cone's region is its fitted disc;
    # the cone meets several neighbours along its rim (never
    # sealed inside one facet); and no planar region owns the
    # whole annulus around the disc (the wrap signature).
    from shapely.geometry import Point
    from shapely.ops import unary_union

    centre = (10.0, 6.0)

    def plane_at(x, y):
        r = math.hypot(x - centre[0], y - centre[1])
        if r <= CONE_RADIUS:
            return CONE_APEX_Z - CONE_SLOPE * r
        return _z(PLANE_LEFT, x, y) if x <= 10 else _z(PLANE_RIGHT, x, y)

    result, _areas_in = _tiling(_pool(plane_at))
    assert result is not None
    curved = [
        (di, d)
        for di, d in enumerate(result["discovered"])
        if d.get("curved")
    ]
    assert len(curved) == 1
    di, desc = curved[0]
    surf = desc["curved"]
    index = 2 + di
    regions = [r for r in result["regions"] if r is not None]
    cone = result["regions"][index]
    cx, cy = surf["centre"]
    assert (cx, cy) == pytest.approx(centre, abs=0.6)
    rim = surf["rim_radius_m"]
    disc = Point(cx, cy).buffer(rim, resolution=64)
    annulus = Point(cx, cy).buffer(
        rim + main._LAB_CURVED_RIM_BAND_M, resolution=64
    ).difference(disc).intersection(OUTLINE)

    union = unary_union(regions)
    total = sum(r.area for r in regions)
    assert total == pytest.approx(union.area, rel=1e-6)
    assert union.area == pytest.approx(OUTLINE.area, rel=1e-6)

    # The cone's region is its fitted disc (the unclaimed
    # sector aside): it covers the disc and does not swell
    # past the rim into the neighbours' territory.
    assert cone.intersection(disc).area >= 0.8 * disc.intersection(
        OUTLINE
    ).area
    assert cone.difference(disc).area <= 0.25 * disc.area

    # Anti-island: the cone meets several neighbours along
    # its rim (the radiating hips of the drawing), it is not
    # sealed inside a single facet's territory.
    neighbours = 0
    shared_total = 0.0
    for k, region in enumerate(result["regions"]):
        if k == index or region is None or region.is_empty:
            continue
        shared = cone.boundary.intersection(region.boundary).length
        if shared > 0.05:
            neighbours += 1
            shared_total += shared
        if annulus.area > 0:
            assert region.intersection(annulus).area < 0.9 * annulus.area
    assert neighbours >= 2
    assert shared_total > 1.0


def test_gabled_roof_is_never_curved():
    pool = _pool(
        lambda x, y: _z(PLANE_LEFT, x, y) if x <= 10 else _z(PLANE_RIGHT, x, y)
    )
    result, _areas_in = _tiling(pool)
    assert result is not None
    assert all(not d.get("curved") for d in result["discovered"])


def test_flat_patio_is_never_curved():
    # A flat unexplained patch is legitimately discovered — as a
    # PLANE. A cone/cylinder fit over it has ~zero slope and must
    # be refused by the curved pitch window.
    def plane_at(x, y):
        if 14 <= x <= 20 and 9 <= y <= 12:
            return 4.0
        return _z(PLANE_LEFT, x, y) if x <= 10 else _z(PLANE_RIGHT, x, y)

    result, _areas_in = _tiling(_pool(plane_at))
    assert result is not None
    assert len(result["discovered"]) == 1
    assert not result["discovered"][0].get("curved")


def test_surgery_ring_junction_solved_on_plane_lines():
    # Turret-ring pass: three planar facets ring a cone and meet
    # at one junction. Their planes are concurrent (the pair
    # lines all pass through one point, the true junction), but
    # the tiling puts the junction 1.35 m off the B~C pair line,
    # so the B~C chain is snap-refused and production straightens
    # it onto the TLS line through its own displaced vertices —
    # which then drags the shared junction off the A~B and A~C
    # plane lines in the junction solve. With a cone present the
    # straightened ring piece must carry the pair's PLANE line,
    # so the junction lands on the concurrency point, on all
    # three pair lines at once. The same tiling without a curved
    # facet keeps the production path (the junction stays off
    # the B~C line) — the pass is inert without a cone.
    from shapely.geometry import Point
    from shapely.ops import unary_union

    plane_a = (0.0, 0.0, 10.0)
    plane_b = (0.866, -0.5, 1.01)
    plane_c = (0.0, -1.0, 18.0)
    # Pair lines: A~B -0.866x+0.5y+8.99=0, A~C y=8,
    # B~C 0.866x+0.5y=16.99 — concurrent at P=(15, 8).
    true_junction = (15.0, 8.0)
    # Tiling junction: P displaced 1.35 m along the B~C normal.
    junction = (16.17, 8.68)
    top = (19.62, 16.0)  # on the A~B line, on the outline
    foot = (21.19, 0.0)  # B~C chain's outline endpoint

    def staircase(p, q, steps, amp, perp):
        pts = [p]
        for k in range(1, steps):
            t = k / steps
            x = p[0] + (q[0] - p[0]) * t
            y = p[1] + (q[1] - p[1]) * t
            s = amp if k % 2 else -amp
            pts.append((x + perp[0] * s, y + perp[1] * s))
        pts.append(q)
        return pts

    ab = staircase(junction, top, 5, 0.05, (-0.905, 0.426))
    bc = staircase(junction, foot, 5, 0.25, (0.866, 0.5))
    outline = Polygon([(0, 0), (30, 0), (30, 16), (0, 16)])
    facet_a = Polygon(
        [(0, 8.68), (0, 16), top] + ab[::-1][1:] + [(8, 8.68)]
    )
    disc = Point(18.4, 8.6).buffer(1.55, resolution=24)
    facet_b = Polygon(
        ab + [top, (30, 16), (30, 0), foot] + bc[::-1][1:],
        holes=[list(disc.exterior.coords)],
    )
    facet_c = Polygon([(0, 0), (0, 8.68), (8, 8.68)] + bc)
    partition = [facet_a, facet_b, facet_c, disc]
    planes = [plane_a, plane_b, plane_c, plane_a]
    pitches = [0.0, 45.0, 45.0, 0.0]
    curved = {
        3: {
            "kind": "cone",
            "centre": (18.4, 8.6),
            "rim_radius_m": 1.55,
        }
    }

    def common_vertex(polys):
        shared = None
        for poly in polys[:3]:
            verts = {
                (round(x, 6), round(y, 6))
                for x, y in poly.exterior.coords
            }
            shared = verts if shared is None else shared & verts
        assert shared
        return next(iter(shared))

    def line_dev(line, pt):
        la, lb, lc = line
        return abs(la * pt[0] + lb * pt[1] + lc) / math.hypot(la, lb)

    bc_line = main._plane_intersection_line(plane_b, plane_c)
    result, stats = main._surgery_partition_boundaries(
        partition, planes, pitches, outline,
        simplify_tol_m=0.15, curved=curved,
    )
    assert "fallback_reason" not in stats
    assert stats.get("ring_plane_line_pieces", 0) >= 1
    assert abs(unary_union(result).area - outline.area) < 1e-6
    for i in range(4):
        for j in range(i + 1, 4):
            assert result[i].intersection(result[j]).area < 1e-6
    vertex = common_vertex(result)
    assert line_dev(bc_line, vertex) < 0.05
    assert math.hypot(
        vertex[0] - true_junction[0], vertex[1] - true_junction[1]
    ) < 0.05

    # Control: no curved facet — production path, the junction
    # is solved against the TLS line and stays off the B~C line.
    control, control_stats = main._surgery_partition_boundaries(
        partition, planes, pitches, outline, simplify_tol_m=0.15,
    )
    assert "fallback_reason" not in control_stats
    assert "ring_plane_line_pieces" not in control_stats
    assert line_dev(bc_line, common_vertex(control)) > 0.15

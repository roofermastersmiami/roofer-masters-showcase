"""Phase 4 unit tests: DSM-residual labelling + bounded discovery.

Synthetic roofs in local metric coordinates. The gates under test
are Phase 3's, unchanged: unexplained components need >= 2 m^2 to
seed a candidate; a discovered plane needs >= 40 inliers, trimmed
rmse <= 0.08 m, and a >= 50% residual cut; a production facet whose
labelling region dies (< 0.5 m^2) voids the upgrade (None) instead
of silently erasing a measured facet.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely.geometry import Polygon
from shapely.ops import unary_union

import main

SQFT = 10.7639104167

# Two planes meeting at a ridge over x = 10 in a 20 x 12 m outline.
PLANE_LEFT = (0.3, 0.0, 5.0)
PLANE_RIGHT = (-0.3, 0.0, 11.0)
OUTLINE = Polygon([(0, 0), (20, 0), (20, 12), (0, 12)])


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
            plane, extra = plane_at(float(x), float(y))
            z = _z(plane, float(x), float(y)) + extra
            z += float(rng.normal(0, noise))
            pts.append((float(x), float(y), z))
    return np.array(pts, dtype=float)


def _areas(fitted: list[Polygon], planes) -> list[float]:
    return [
        poly.area / math.cos(math.radians(_pitch(plane))) * SQFT
        for poly, plane in zip(fitted, planes)
    ]


def _gabled_pool(**kwargs):
    return _pool(
        lambda x, y: (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0),
        **kwargs,
    )


def test_labelling_assigns_territory_by_residual_not_hulls():
    # The fitted hulls deliberately disagree about the seam (left
    # claims x <= 13, right claims x >= 7); the point cloud says
    # the ridge is at x = 10, and the labelling must follow it.
    fitted = [
        Polygon([(0, 0), (13, 0), (13, 12), (0, 12)]),
        Polygon([(7, 0), (20, 0), (20, 12), (7, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    pitches = [_pitch(p) for p in planes]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, pitches, _areas(fitted, planes),
        _gabled_pool(), OUTLINE, partition,
    )
    assert result is not None
    assert result["discovered"] == []
    regions = result["regions"]
    assert len(regions) == 2
    union = unary_union(regions)
    assert union.area == pytest.approx(OUTLINE.area, rel=0.01)
    # The seam sits on the true ridge, not on either hull's claim.
    assert regions[0].bounds[2] == pytest.approx(10.0, abs=0.75)
    assert regions[1].bounds[0] == pytest.approx(10.0, abs=0.75)


def test_discovery_recovers_an_unfitted_face_and_moves_its_area():
    # A flat patio (z = 4) hides inside the right plane's hull
    # territory: 6 x 3 m of points no fitted plane explains.
    def plane_at(x, y):
        if 14 <= x <= 20 and 9 <= y <= 12:
            return (0.0, 0.0, 4.0), 0.0
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    pitches = [_pitch(p) for p in planes]
    areas = _areas(fitted, planes)
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, pitches, areas, _pool(plane_at), OUTLINE, partition,
    )
    assert result is not None
    assert len(result["discovered"]) == 1
    discovered = result["discovered"][0]
    a, b, c = discovered["plane"]
    assert abs(a) < 0.05 and abs(b) < 0.05 and c == pytest.approx(4.0, abs=0.1)
    # The patio's ~18 m^2 lands on the discovered facet; the carved
    # facet is debited the same territory at its own pitch, and the
    # discovered facet is credited exactly the debited total — the
    # house's reported area does not move when a plane is carved
    # out of existing hulls.
    assert discovered["area_sqft"] == pytest.approx(18 * SQFT, rel=0.15)
    assert result["areas_sqft"][1] < areas[1]
    total_before = sum(areas)
    total_after = sum(result["areas_sqft"])
    assert abs(total_after - total_before) / total_before < 0.001


def test_discovery_ignores_sub_threshold_components():
    # A 1 x 1 m unexplained patch is below the 2 m^2 seed gate.
    def plane_at(x, y):
        if 15 <= x <= 16 and 5 <= y <= 6:
            return (0.0, 0.0, 4.0), 0.0
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, [_pitch(p) for p in planes], _areas(fitted, planes),
        _pool(plane_at), OUTLINE, partition,
    )
    assert result is not None
    assert result["discovered"] == []


def test_discovery_rejects_noisy_components():
    # A 4 x 3 m patch scattered +/- 0.25 m around the right plane
    # cannot produce a trimmed fit at rmse <= 0.08 m.
    rng = np.random.default_rng(11)

    def plane_at(x, y):
        if 14 <= x <= 18 and 4 <= y <= 7:
            return PLANE_RIGHT, float(rng.normal(0, 0.25))
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, [_pitch(p) for p in planes], _areas(fitted, planes),
        _pool(plane_at), OUTLINE, partition,
    )
    assert result is not None
    assert result["discovered"] == []


def test_exact_plane_facets_share_the_group_region():
    # Facets 2 and 3 carry the identical plane (the fitter's
    # fragment pattern): labelling sees ONE group plane, then the
    # members split the group's region by their hull partition —
    # neither member may come back empty.
    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 6), (9.5, 6)]),
        Polygon([(9.5, 6), (20, 6), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT, PLANE_RIGHT]
    pitches = [_pitch(p) for p in planes]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, pitches, _areas(fitted, planes),
        _gabled_pool(), OUTLINE, partition,
    )
    assert result is not None
    regions = result["regions"]
    assert len(regions) == 3
    assert all(region.area > 1.0 for region in regions)
    union = unary_union(regions)
    assert union.area == pytest.approx(OUTLINE.area, rel=0.01)


def test_production_facet_death_voids_the_upgrade():
    # A fitted plane 500 m above the roof wins no cells: the
    # labelling must refuse (None) rather than erase the facet.
    absurd = (0.3, 0.0, 505.0)
    fitted = [
        Polygon([(0, 0), (7, 0), (7, 12), (0, 12)]),
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [absurd, PLANE_LEFT, PLANE_RIGHT]
    pitches = [_pitch(p) for p in planes]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, pitches, _areas(fitted, planes),
        _gabled_pool(), OUTLINE, partition,
    )
    assert result is None


def test_multipart_resolution_moves_small_parts_to_longest_border():
    # Facet 0 owns a big part and a small island wedged between
    # facets 1 and 2 (longer border with 2); the island must move
    # to facet 2 and every region must come back a single polygon.
    big = Polygon([(0, 0), (8, 0), (8, 10), (0, 10)])
    island = Polygon([(10, 4), (12, 4), (12, 6), (10, 6)])
    facet0 = big.union(island)
    facet1 = Polygon([(8, 0), (14, 0), (14, 4), (12, 4), (12, 2), (8, 2)])
    facet2 = Polygon([(8, 2), (12, 2), (12, 4), (10, 4), (10, 6), (12, 6),
                      (12, 10), (8, 10)])
    facet3 = Polygon([(12, 6), (14, 6), (14, 10), (12, 10)])
    regions = [facet0, facet1, facet2, facet3]
    resolved, moved = main._resolve_multipart_regions(regions)
    assert moved == 1
    assert all(r.geom_type == "Polygon" for r in resolved)
    assert resolved[0].area == pytest.approx(big.area)
    assert resolved[2].area == pytest.approx(facet2.area + island.area)
    total = sum(r.area for r in resolved)
    assert total == pytest.approx(sum(r.area for r in regions))


def test_multipart_resolution_does_not_park_outside_rim_parts_in_a_cone():
    # Miramar 3062's turret: a planar facet's fragment wrapping
    # the OUTSIDE of a cone's rim shares its longest border with
    # the cone (it wraps it), but the territory is the hip ring's,
    # not the cone's. Resolution must not hand it to the cone; it
    # goes to its next-best neighbour instead. A fragment lying
    # inside the rim disc still moves to the cone normally.
    from shapely.geometry import Point
    from shapely.ops import unary_union

    disc = Point(0.0, 0.0).buffer(2.0, resolution=16)
    # The cone facet: the disc with a notch cut out (facet 2's
    # island fills it), plus a satellite square west of facet 1's
    # main part (its only neighbour is facet 1).
    satellite = Polygon([(-2.9, 1.0), (-2.3, 1.0), (-2.3, 1.6), (-2.9, 1.6)])
    inside_island = Point(-1.2, 0.0).buffer(0.3, resolution=8)
    cone = unary_union([disc.difference(inside_island), satellite])
    # Facet 1 owns a 270-degree annulus wrapping the disc (inner
    # arc = its longest border, shared with the cone; the missing
    # 90-degree sector is facet 2's main part) plus nothing else.
    annulus = Point(0.0, 0.0).buffer(2.3, resolution=16).difference(disc)
    sector = Polygon([(0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0)])
    ring_frag = annulus.difference(sector)
    facet2_main = sector.difference(disc)
    # Facet 1's main part sits far west; facet 2 also owns the
    # small island filling the cone disc's notch.
    facet1_main = Polygon([(-6.0, -1.0), (-2.3, -1.0), (-2.3, 1.0), (-6.0, 1.0)])
    facet1 = unary_union([facet1_main, ring_frag])
    facet2 = unary_union([facet2_main, inside_island])
    regions = [cone, facet1, facet2]
    curved = {0: {"kind": "cone", "centre": (0.0, 0.0), "rim_radius_m": 2.0}}
    resolved, moved = main._resolve_multipart_regions(regions, curved)
    assert all(r.geom_type == "Polygon" for r in resolved)
    # The ring fragment must NOT land in the cone: it is the hip
    # ring's territory. It goes to facet 2 (next-best border).
    assert resolved[0].intersection(ring_frag).area < 0.05 * ring_frag.area
    assert resolved[2].intersection(ring_frag).area > 0.9 * ring_frag.area
    # The inside-disc island still moves to the cone, and the
    # cone's own satellite moves out to its neighbour.
    assert resolved[0].intersection(inside_island).area == pytest.approx(inside_island.area)
    assert resolved[0].intersection(satellite).area < 0.05 * satellite.area
    total = sum(r.area for r in resolved)
    assert total == pytest.approx(sum(r.area for r in regions))
    # Without the curved map the same input resolves the old way:
    # the ring fragment's longest border is the cone's, so it moves.
    resolved_plain, _ = main._resolve_multipart_regions(regions)
    assert resolved_plain[0].intersection(ring_frag).area > 0.9 * ring_frag.area


def test_chain_simplification_thins_staircases_keeps_endpoints():
    # A raster staircase: 21 vertices hugging a straight run with
    # 0.05 m steps, plus one genuine 0.6 m jog in the middle.
    verts = [(float(i), 0.05 * (i % 2)) for i in range(11)]
    verts.append((11.0, 0.6))
    verts += [(float(i), 0.6 + 0.05 * (i % 2)) for i in range(12, 21)]
    chain = {"pair": (0, 1), "verts": verts}
    main._simplify_boundary_chains([chain], 0.15)
    kept = chain["verts"]
    assert kept[0] == verts[0]
    assert kept[-1] == verts[-1]
    assert (11.0, 0.6) in kept
    assert len(kept) < len(verts) // 2


# ------------------------------------------------------------------
# Phase 5c: split + boundary passes and facet-admission arbitration.
# The discovery gates above are unchanged; the new passes carry
# their own gates (see main.py's Phase 5c constants block).
# ------------------------------------------------------------------

# Three mutually-different faces sharing one 8 x 6 m zone inside
# the right plane's territory (x 12..20, y 3..9). Each face sits
# >= 0.5 m from both fitted planes everywhere in the zone, so the
# zone is ONE unexplained component at the 0.30 m seed tolerance —
# and no single plane (true face or compromise) can halve the
# whole component's mean residual, which is exactly why discovery
# refuses it.
SPLIT_FACE_A = (0.5, 0.2, -3.0)
SPLIT_FACE_B = (-0.2, -0.55, 13.5)
SPLIT_FACE_C = (0.15, 0.45, -2.5)


def _split_zone_pool(**kwargs):
    def plane_at(x, y):
        if 12 <= x <= 20 and 3 <= y <= 9:
            if x < 14.67:
                return SPLIT_FACE_A, 0.0
            if x < 17.33:
                return SPLIT_FACE_B, 0.0
            return SPLIT_FACE_C, 0.0
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    return _pool(plane_at, **kwargs)


def _split_zone_tiling(max_discovered=None):
    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    return main._dsm_labelling_tiling(
        fitted, planes, [_pitch(p) for p in planes],
        _areas(fitted, planes), _split_zone_pool(), OUTLINE, partition,
        max_discovered=max_discovered,
    )


def test_split_pass_recovers_the_faces_discovery_refused():
    result = _split_zone_tiling()
    assert result is not None
    # Discovery alone refuses the mixed component (its whole-
    # component cut cannot be met by any one plane); the split
    # pass recovers all three faces, one claim at a time.
    assert result["stats"]["split"] == 3
    assert len(result["discovered"]) == 3
    found = [d["plane"] for d in result["discovered"]]
    for expected in (SPLIT_FACE_A, SPLIT_FACE_B, SPLIT_FACE_C):
        assert any(
            abs(p[0] - expected[0]) < 0.06
            and abs(p[1] - expected[1]) < 0.06
            and abs(p[2] - expected[2]) < 0.35
            for p in found
        ), f"face {expected} not recovered: {found}"
    # Total-preserving transfer still holds with split facets.
    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    before = sum(_areas(fitted, [PLANE_LEFT, PLANE_RIGHT]))
    after = sum(result["areas_sqft"])
    assert abs(after - before) / before < 0.001


def test_split_pass_refuses_a_noisy_component():
    # A large component of pure scatter around the right plane:
    # discovery's whole-component cut refuses it (the fitted mean
    # plane barely improves the component's mean residual), and
    # the split pass's RANSAC can only find "densest slabs" through
    # the scatter — whose fitting cells pepper the component with
    # no dominant connected piece, so the claim-coherence gate
    # refuses them. No stage may invent a facet here.
    rng = np.random.default_rng(13)

    def plane_at(x, y):
        if 12 <= x <= 19 and 3 <= y <= 10:
            return PLANE_RIGHT, float(rng.normal(0, 0.5))
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, [_pitch(p) for p in planes],
        _areas(fitted, planes), _pool(plane_at), OUTLINE, partition,
    )
    assert result is not None
    assert result["discovered"] == []


# A hip-like face: a plane meeting the right slope along their
# intersection line (the s = 0 line below), deviating from it by
# s metres — at most ~0.3 m over the corner triangle, so it sits
# under the discovery seed tolerance almost everywhere and only
# the boundary pass's per-point evidence (the 0.12..0.30 m band)
# can see it. The planes meet at ~13 degrees, a real angle, as a
# hip face differs from the slopes it displaces. The deviation of
# HIP_PLANE from PLANE_RIGHT is exactly s(x, y) by construction.
HIP_PLANE = (-0.11, -0.13, 7.73)


def _hip_side(x: float, y: float) -> bool:
    return (
        16 <= x <= 20 and 0 <= y <= 5
        and 0.19 * (x - 17.9) - 0.13 * (y - 1) > 0
    )


def test_boundary_pass_recovers_a_hip_triangle():
    def plane_at(x, y):
        if _hip_side(x, y):
            return HIP_PLANE, 0.0
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, [_pitch(p) for p in planes],
        _areas(fitted, planes), _pool(plane_at, spacing=0.2),
        OUTLINE, partition,
    )
    assert result is not None
    assert result["stats"]["boundary"] == 1
    assert len(result["discovered"]) == 1
    a, b, c = result["discovered"][0]["plane"]
    assert a == pytest.approx(HIP_PLANE[0], abs=0.06)
    assert b == pytest.approx(HIP_PLANE[1], abs=0.06)
    assert c == pytest.approx(HIP_PLANE[2], abs=0.35)


def test_boundary_pass_rejects_a_parallel_offset_refit():
    # A broad zone following the right plane exactly, offset by
    # +0.20 m: squarely inside the boundary band, heavily
    # evidenced — and still not a new face. The near-refit guard
    # (angle < 5 degrees and offset < 0.45 m) and the boundary
    # angle gate both refuse it.
    def plane_at(x, y):
        if 14 <= x <= 20 and 3 <= y <= 9:
            a, b, c = PLANE_RIGHT
            return (a, b, c + 0.20), 0.0
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    fitted = [
        Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
        Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, [_pitch(p) for p in planes],
        _areas(fitted, planes), _pool(plane_at), OUTLINE, partition,
    )
    assert result is not None
    assert result["discovered"] == []


def test_arbitration_truncation_drops_the_newest_facets_first():
    # max_discovered rebuilds the tiling as if the stages had
    # stopped at that many discovered facets: the surviving
    # facets are the earliest admissions, in order, and the
    # regions still tile the outline exactly.
    full = _split_zone_tiling()
    assert full is not None and len(full["discovered"]) == 3
    one = _split_zone_tiling(max_discovered=1)
    assert one is not None
    assert len(one["discovered"]) == 1
    assert one["discovered"][0]["plane"] == full["discovered"][0]["plane"]
    assert one["stats"]["split"] == 1
    assert one["stats"]["boundary"] == 0
    union = unary_union(one["regions"])
    assert union.area == pytest.approx(OUTLINE.area, rel=0.01)
    zero = _split_zone_tiling(max_discovered=0)
    assert zero is not None
    assert zero["discovered"] == []
    union = unary_union(zero["regions"])
    assert union.area == pytest.approx(OUTLINE.area, rel=0.01)


# ---------------------------------------------------------------------
# Drawing-admission audit (_lab_phantom_facets): a discovered facet
# whose region's measured points belong to other planes must not
# draw its borders. The type specimen is 2602 W 71st Pl's east
# "lower-pitch section" (self-share 0.19, dominant neighbour 0.58,
# explained 0.97); every legitimate discovered facet in the
# validation set scores self-share >= 0.53.
# ---------------------------------------------------------------------

# A shallow mid-height plane that passes through the gabled roof
# without being any part of it.
PLANE_PHANTOM = (0.0, 0.0, 7.7)


def _phantom_scene():
    """Regions over the standard gabled pool: index 0 production
    (left plane), index 1 a discovered facet that truly owns the
    right plane's east strip, index 2 a discovered phantom whose
    region sits on the right plane's territory at x in [16, 20]
    (where that plane is at z 5.0-6.2, far from the phantom's 7.7).
    """
    planes = [PLANE_LEFT, PLANE_RIGHT, PLANE_PHANTOM]
    regions = [
        Polygon([(0, 0), (10, 0), (10, 12), (0, 12)]),
        Polygon([(10, 0), (16, 0), (16, 12), (10, 12)]),
        Polygon([(16, 0), (20, 0), (20, 12), (16, 12)]),
    ]
    discovered = [{"plane": PLANE_RIGHT}, {"plane": PLANE_PHANTOM}]
    return regions, planes, discovered


def test_phantom_facet_is_flagged_and_real_discovery_is_not():
    regions, planes, discovered = _phantom_scene()
    phantom = main._lab_phantom_facets(
        regions, planes, discovered, 1, _gabled_pool()
    )
    assert phantom == [2]


def test_phantom_audit_spares_unexplained_territory():
    # Points no plane explains (a surface at z = 3 under a phantom
    # plane at z = 20): the facet may be real — no verdict.
    planes = [PLANE_LEFT, (0.0, 0.0, 20.0)]
    regions = [
        Polygon([(0, 0), (10, 0), (10, 12), (0, 12)]),
        Polygon([(10, 0), (20, 0), (20, 12), (10, 12)]),
    ]
    rng = np.random.default_rng(3)
    xs, ys = np.meshgrid(
        np.arange(10.25, 20, 0.5), np.arange(0.25, 12, 0.5)
    )
    pts = np.column_stack([
        xs.ravel(), ys.ravel(),
        3.0 + rng.normal(0, 0.004, xs.size),
    ])
    phantom = main._lab_phantom_facets(
        regions, planes, [{"plane": planes[1]}], 1, pts
    )
    assert phantom == []


def test_phantom_audit_never_judges_curved_or_production_or_sparse():
    regions, planes, discovered = _phantom_scene()
    pool = _gabled_pool()
    # Curved facets are exempt (the pseudo-plane is not the surface).
    curved = [dict(d) for d in discovered]
    curved[1] = {**curved[1], "curved": {"kind": "cone"}}
    assert main._lab_phantom_facets(regions, planes, curved, 1, pool) == []
    # Production facets are exempt however weak their support:
    # with every plane a production plane there is nothing to audit.
    assert main._lab_phantom_facets(regions, planes, [], 3, pool) == []
    # Too few measured points inside the region: no verdict.
    sparse = pool[np.abs(pool[:, 0] - 18.0) < 0.01][:5]
    assert main._lab_phantom_facets(regions, planes, discovered, 1, sparse) == []


def test_tiling_stats_report_zero_phantoms_on_a_clean_roof():
    fitted = [
        Polygon([(0, 0), (13, 0), (13, 12), (0, 12)]),
        Polygon([(7, 0), (20, 0), (20, 12), (7, 12)]),
    ]
    planes = [PLANE_LEFT, PLANE_RIGHT]
    pitches = [_pitch(p) for p in planes]
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    result = main._dsm_labelling_tiling(
        fitted, planes, pitches, _areas(fitted, planes),
        _gabled_pool(), OUTLINE, partition,
    )
    assert result is not None
    assert result["stats"]["phantom_dissolved"] == 0

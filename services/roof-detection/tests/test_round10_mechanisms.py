"""Round-10 mechanisms.

Item 3 — Weston ridge↔hip totals convention: the emitted-path
ridge demotion (_demote_subordinate_ridges) was missing the
round-3 opposing-azimuth guard the fitted path's demotion has
carried since round 3, so the drawn totals demoted Weston's
(1,3) pair (azimuth difference 179.1°) to hip while the fitted
totals and the drawing-quality scorer classed the same chain
ridge. These tests pin the guard: an opposing pair is never
demoted; a same-direction pair (azimuth ~0°, the subordinate
shoulder the demotion exists for) still is.

Item 2 — tagger point-population height evidence: the scope
tagger's height tests are measured on the LiDAR points assigned
to each facet when that evidence is attached (points cannot
extrapolate past the physical section the way plane-evaluated
ring vertices can), with the ring readings as fallback. These
tests pin both directions: point evidence can carry a split the
ring vertices refuse (cover top extrapolated upslope by a
tiling vertex), and can refuse a split the rings allow (the
points reach higher than the ring claims). The class evidence
and every bar are unchanged.
"""

import math
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import (
    _attach_point_height_evidence,
    _demote_subordinate_ridges,
    _tag_detachable_sections,
)


# ------------------------------------------------------------------
# Item 3: the opposing-azimuth guard on the emitted demotion.
#
# Facet 0 is an L-shaped slope (plane z = 0.2x). Its seam with
# facet 1 at x=5 is level at z=1.0; its ridge seam with facet 2
# at x=7 tops at z=1.4, so the (0,1) chain falls 0.4 m short of
# facet 0's own peak top — the demotion's exact trigger. Facet
# 1's plane decides the pair's azimuth relationship.
# ------------------------------------------------------------------

def _neighbours_for(polys, idx):
    ring = list(polys[idx].exterior.coords)[:-1]
    out = []
    for k, (x0, y0) in enumerate(ring):
        x1, y1 = ring[(k + 1) % len(ring)]
        seg_len = math.hypot(x1 - x0, y1 - y0)
        best_j, best_frac = -1, 0.0
        if seg_len > 1e-9:
            from shapely.geometry import LineString

            seg = LineString([(x0, y0), (x1, y1)])
            for j, other in enumerate(polys):
                if j == idx:
                    continue
                inter = seg.intersection(other.boundary)
                frac = (inter.length / seg_len) if not inter.is_empty else 0.0
                if frac > best_frac:
                    best_j, best_frac = j, frac
        out.append((best_j, round(best_frac, 3)))
    return out


def _demote_fixture(plane1):
    polys = [
        Polygon([(0, 0), (5, 0), (5, 3), (7, 3), (7, 6), (0, 6)]),
        Polygon([(5, 0), (9, 0), (9, 2), (5, 2)]),
        Polygon([(7, 3), (11, 3), (11, 6), (7, 6)]),
    ]
    planes = [(0.2, 0.0, 0.0), plane1, (-0.2, 0.0, 2.8)]
    neighbours = [_neighbours_for(polys, i) for i in range(3)]
    pair_classes = {
        frozenset((0, 1)): "ridge",
        frozenset((0, 2)): "ridge",
    }
    return polys, planes, neighbours, pair_classes


def test_opposing_pair_is_never_demoted_on_the_emitted_path():
    # Facet 1 drains away from facet 0 (gradient -0.2x): an
    # opposing pair, azimuth difference 180°. Weston's (1,3).
    polys, planes, neighbours, pair_classes = _demote_fixture(
        (-0.2, 0.0, 2.0)
    )
    _demote_subordinate_ridges(polys, planes, neighbours, pair_classes)
    assert pair_classes[frozenset((0, 1))] == "ridge"


def test_maria_band_pair_still_demotes_on_the_emitted_path():
    # Maria's (2,4) west seam: azimuth difference 165.8° — an
    # opposing pair by direction, but the pro classes it hip (a
    # subordinate shoulder: level on both sides, +0.38 shortfall
    # on one facet). It sits BELOW the guard floor (167°, set in
    # the measured gap between this pair and Francisco's 169.5°
    # pro-ridge pair), so the demotion still fires. Facet 1's
    # gradient is facet 0's rotated by 165.9°, meeting it along
    # the seam at z=1.0 and climbing gently (slope 0.049, level).
    polys = [
        Polygon([(0, 0), (5, 0), (5, 6), (7, 6), (7, 9), (0, 9)]),
        Polygon([(5, 0), (9, 0), (9, 4), (5, 4)]),
        Polygon([(7, 6), (11, 6), (11, 9), (7, 9)]),
    ]
    planes = [(0.2, 0.0, 0.0), (-0.194, 0.049, 1.97), (-0.2, 0.0, 2.8)]
    neighbours = [_neighbours_for(polys, i) for i in range(3)]
    pair_classes = {
        frozenset((0, 1)): "ridge",
        frozenset((0, 2)): "ridge",
    }
    _demote_subordinate_ridges(polys, planes, neighbours, pair_classes)
    assert pair_classes[frozenset((0, 1))] == "hip"


def test_same_direction_pair_still_demotes_on_the_emitted_path():
    # Facet 1 drains the SAME way as facet 0, shallower
    # (gradient +0.1x): azimuth difference 0° — a subordinate
    # shoulder, the demotion's reason to exist (Maria's pinned
    # shoulder is this shape). The guard must not exempt it.
    polys, planes, neighbours, pair_classes = _demote_fixture(
        (0.1, 0.0, 0.5)
    )
    _demote_subordinate_ridges(polys, planes, neighbours, pair_classes)
    assert pair_classes[frozenset((0, 1))] == "hip"


# ------------------------------------------------------------------
# Item 2: point-population heights in the scope tagger.
# Fixture pattern follows tests/test_appendage_junction.py: a
# pitched house facet and a near-flat cover sharing a
# two-segment cover-junction. House ring z band 4.64–6.90,
# junction top 4.95 (band ratio ~0.14 on the rings).
# ------------------------------------------------------------------

def _facet(fid, ring_ll, pitch_deg, area, classes, **extra):
    facet = {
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
    facet.update(extra)
    return facet


def _house_and_cover(cover_far_z=4.88, house_top_z=6.90):
    house_ring = [
        [25.9000, -80.3000, 4.95],
        [25.9000, -80.2995, 4.90],
        [25.9000, -80.2990, 4.85],
        [25.9009, -80.2990, house_top_z],
        [25.9009, -80.3000, house_top_z],
        [25.90045, -80.3005, 4.64],
        [25.9000, -80.3000, 4.95],
    ]
    cover_ring = [
        [25.9000, -80.3000, 5.04],
        [25.9000, -80.2995, 5.01],
        [25.9000, -80.2990, 4.99],
        [25.8995, -80.2990, cover_far_z],
        [25.8995, -80.3000, 4.90],
        [25.9000, -80.3000, 5.04],
    ]
    house = _facet(
        "facet-1", house_ring, 17.0, 900.0,
        ["cover_junction", "cover_junction", "rake", "ridge", "eave", "eave"],
    )
    cover = _facet(
        "facet-2", cover_ring, 2.0, 448.0,
        ["cover_junction", "cover_junction", "eave", "eave", "eave"],
    )
    return [house, cover]


def test_point_top_carries_a_split_the_ring_vertices_refuse():
    # The cover's far ring vertex is a tiling vertex past the
    # physical section: the ring reads its top at 5.60, above
    # the junction (4.95) + tolerance (0.30) — below-eaves fails
    # on the rings. The points stop at the real surface (5.04).
    facets = _house_and_cover(cover_far_z=5.60)
    facets[0]["_point_z"] = (4.64, 6.90)
    facets[1]["_point_z"] = (4.85, 5.04)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"


def test_without_point_evidence_the_same_rings_refuse():
    facets = _house_and_cover(cover_far_z=5.60)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"


def test_point_top_refuses_a_split_the_rings_allow():
    # The rings read the cover's top at 5.04 (below-eaves passes
    # on the rings), but the assigned points reach 5.60 — a part
    # of the section the tiling clipped genuinely rises above
    # the junction + tolerance, so it stays in the house.
    facets = _house_and_cover(cover_far_z=4.88)
    facets[0]["_point_z"] = (4.64, 6.90)
    facets[1]["_point_z"] = (4.85, 5.60)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    assert "rises above" in (facets[1].get("section_reason") or "")


def test_point_band_carries_a_split_the_ring_band_refuses():
    # The house ring the tiling shipped tops at 5.20, so the
    # ring band reads the junction at (4.95-4.64)/(5.20-4.64) =
    # 0.55 — past the 0.35 bar. The house's points reach its
    # real ridge (6.90): the point band reads 0.14.
    facets = _house_and_cover(house_top_z=5.20)
    facets[0]["_point_z"] = (4.64, 6.90)
    facets[1]["_point_z"] = (4.85, 5.04)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"


def test_attach_point_height_evidence_measures_the_population():
    # Two facets side by side in a local frame; points laid on
    # each plane. The helper must assign by closest plane, read
    # the ranges from the points' own z, and read each side's
    # junction top from its points near the shared border.
    from pyproj import CRS, Transformer

    lat0, lon0 = 25.9, -80.3
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    from_local = Transformer.from_crs(local, "EPSG:4326", always_xy=True)

    def ring_ll(x_lo, x_hi):
        corners = [(x_lo, -5.0), (x_hi, -5.0), (x_hi, 5.0), (x_lo, 5.0)]
        ring = []
        for x, y in corners:
            lon, lat = from_local.transform(x, y)
            ring.append([round(lat, 7), round(lon, 7), 0.0])
        ring.append(ring[0])
        return ring

    facets = [
        {
            "id": "facet-1",
            "boundary_latlon": ring_ll(-5.0, 0.0),
            "plane_model": {
                "z_equals_ax_plus_by_plus_c": [0.2, 0.0, 10.0]
            },
        },
        {
            "id": "facet-2",
            "boundary_latlon": ring_ll(0.0, 5.0),
            "plane_model": {
                "z_equals_ax_plus_by_plus_c": [-0.2, 0.0, 10.0]
            },
        },
    ]
    pts = []
    for x in (-4.0, -2.0, -0.5):
        for y in (-4.0, 0.0, 4.0):
            pts.append([x, y, 0.2 * x + 10.0])
    for x in (0.5, 2.0, 4.0):
        for y in (-4.0, 0.0, 4.0):
            pts.append([x, y, -0.2 * x + 10.0])
    pts.append([0.0, 0.0, 3.0])  # ground clutter: on neither plane
    _attach_point_height_evidence(facets, np.array(pts), to_local)
    lo_a, hi_a = facets[0]["_point_z"]
    assert abs(lo_a - 9.2) < 1e-6 and abs(hi_a - 9.9) < 1e-6
    lo_b, hi_b = facets[1]["_point_z"]
    assert abs(lo_b - 9.2) < 1e-6 and abs(hi_b - 9.9) < 1e-6
    # The seam top is the plane read at the border projections
    # of the side's own near-border points: both planes meet at
    # z=10.0 along x=0, and points vote only where they are.
    assert abs(facets[0]["_seam_point_zmax"][1] - 10.0) < 1e-6
    assert abs(facets[1]["_seam_point_zmax"][0] - 10.0) < 1e-6

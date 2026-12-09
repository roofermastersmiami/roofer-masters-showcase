"""Phase 5j junction-first snap (pro-comparison-fix round 4):
synthetic geometry for the surgery's junction-first marking —
a seam chain whose traced junctions sit metres off the pair's
plane line may still snap to that line when the junctions are
solved from the incident lines FIRST and corroborated
(conditioning, concurrence, reach), because on raster tilings the
junctions are exactly what is misplaced. The guards are pinned
here too: a composite chain (rides the line, then leaves it for a
gable-end rake) and a near-parallel triple whose algebra
extrapolates the meeting point tens of metres away both refuse.
The validation houses are covered by the golden suites and the
round-4 verification batch."""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shapely.geometry import LineString, Polygon
from shapely.ops import polygonize, unary_union

from main import _surgery_partition_boundaries

PITCH = math.degrees(math.atan(0.35))


def _fan_tiling():
    """A four-plane pyramid (all four planes meet at (10, 10))
    whose raster tiling puts the centre junction at (12.5, 8.5)
    and bends every spoke — the Weston configuration in miniature:
    the borders are coherent, the junction is what is wrong."""
    outline = Polygon([(0, 0), (20, 0), (20, 20), (0, 20)])
    centre = (12.5, 8.5)
    corners = [(0, 0), (20, 0), (20, 20), (0, 20)]
    spokes = []
    for cx, cy in corners:
        mx, my = (centre[0] + cx) / 2, (centre[1] + cy) / 2
        # A raster wobble: the spoke's mid vertex sits off the
        # spoke's own chord, as a staircase trace would.
        spokes.append(LineString([centre, (mx + 0.4, my - 0.3), (cx, cy)]))
    faces = list(polygonize(unary_union(spokes + [outline.boundary])))
    assert len(faces) == 4
    by_centre = {}
    for face in faces:
        c = face.representative_point()
        key = (c.y > centre[1], c.x > centre[0])
        by_centre[key] = face
    # Facet order matches the planes below: 0 south, 1 north,
    # 2 west, 3 east — identified by which outline corner region
    # of the displaced fan each face covers.
    regions = [None, None, None, None]
    for face in faces:
        xs = [p[0] for p in face.exterior.coords]
        ys = [p[1] for p in face.exterior.coords]
        if min(ys) == 0 and max(ys) < 20:
            regions[0] = face
        elif max(ys) == 20 and min(ys) > 0:
            regions[1] = face
        elif min(xs) == 0 and max(xs) < 20:
            regions[2] = face
        else:
            regions[3] = face
    assert all(r is not None for r in regions)
    planes = [
        (0.0, 0.35, 0.0),    # 0 south: rises northward
        (0.0, -0.35, 7.0),   # 1 north: rises southward
        (0.35, 0.0, 0.0),    # 2 west: rises eastward
        (-0.35, 0.0, 7.0),   # 3 east: rises westward
    ]
    return outline, regions, planes, [PITCH] * 4


def test_junction_first_recentres_a_displaced_fan():
    outline, regions, planes, pitches = _fan_tiling()
    result, stats = _surgery_partition_boundaries(
        regions, planes, pitches, outline, simplify_tol_m=0.15
    )
    assert stats.get("chains_junction_first", 0) >= 1
    # The rebuilt tiling is exact and every facet lands back on
    # its quarter of the square (the fan is centred again).
    union = unary_union(result)
    assert abs(union.area - outline.area) < 1e-6
    for region in result:
        assert abs(region.area - 100.0) < 1.0
    # The shared borders lie on the planes' diagonals: the four
    # regions meet within centimetres of the true centre.
    from shapely.geometry import Point

    centre_hits = [
        region
        for region in result
        if region.boundary.distance(Point(10, 10)) < 0.05
    ]
    assert len(centre_hits) == 4


def test_junction_first_refuses_a_composite_chain():
    """Francisco's hull ridge in miniature: the border rides the
    ridge line for most of its length, then dives to a foot 4.5 m
    off the line (the gable-end rake). Both feet corroborate —
    the dive foot's line∩edge point is within reach — but the
    chain is no coherent displaced copy, so it must not snap."""
    outline = Polygon([(0, 0), (30, 0), (30, 14), (0, 14)])
    west = Polygon([(0, 0), (10.5, 0), (15, 4), (15, 14), (0, 14)])
    east = Polygon([(10.5, 0), (30, 0), (30, 14), (15, 14), (15, 4)])
    planes = [(0.4, 0.0, 2.0), (-0.4, 0.0, 14.0)]  # ridge at x = 15
    pitches = [math.degrees(math.atan(0.4))] * 2
    _result, stats = _surgery_partition_boundaries(
        [west, east], planes, pitches, outline, simplify_tol_m=0.15
    )
    assert stats.get("chains_junction_first", 0) == 0


def test_junction_first_refuses_an_ill_determined_triple():
    """NW60's configuration: three planes whose gradients are
    near-collinear, so every pairwise line has nearly the same
    normal — the lines concur in plan but cannot localize the
    meeting point along their common direction (the measured
    house's triple points solve 17–58 m away at lam 0.09–0.19).
    Conditioning refuses: the seam's placement cannot come from
    this algebra."""
    outline = Polygon([(0, 0), (20, 0), (20, 12), (0, 12)])
    west = Polygon([(0, 0), (10, 0), (10, 12), (0, 12)])
    north_east = Polygon([(10, 6), (20, 6), (20, 12), (10, 12)])
    south_east = Polygon([(10, 0), (20, 0), (20, 6), (10, 6)])
    # Gradients (0.35, 0), (0.30, 0.02), (0.25, 0.04): the
    # pairwise differences are all parallel to (0.05, -0.02), and
    # the heights make all three pair lines pass through the
    # traced junction (10, 6) — concurrence without conditioning.
    planes = [
        (0.35, 0.0, 0.0),
        (0.30, 0.02, 0.38),
        (0.25, 0.04, 0.76),
    ]
    pitches = [
        math.degrees(math.atan(math.hypot(a, b))) for a, b, _c in planes
    ]
    _result, stats = _surgery_partition_boundaries(
        [west, north_east, south_east], planes, pitches, outline,
        simplify_tol_m=0.15,
    )
    assert stats.get("chains_junction_first", 0) == 0

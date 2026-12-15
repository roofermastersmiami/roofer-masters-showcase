"""Stage BB (fix73): the bend decline is an amputation guard, not a
bow-size verdict.

Heron's (0,2) border is the measured case: a shallow crease
(gradient difference 0.18) whose traced border wanders up to
0.93 m around the crease while the corridor points flip on the
crease itself. Placement declined the whole border on the bend
test alone (bow 1.64 m, no single corner for the Stage AU two-leg
path), even though the candidate segment between the seated
junctions never leaves the pair's own union and the point-support
vote carries the seating. The bend test's stated fear is
amputation — the chord cutting across territory the bow wraps.
Stage BB measures that condition directly
(_candidate_segment_inside_pair): a segment that stays inside the
pair's union and crosses no third facet cannot amputate anything,
so the border is carried to the same point-support vote a
straight border answers to. A bow that wraps territory keeps
the bend decline.

Pinned here:
- the helper accepts a segment inside the pair's union, tolerates
  a moat-scale stray (0.04 m), and refuses a segment that leaves
  the union or crosses a third facet;
- end to end on a synthetic Heron: two facets whose drawn border
  bows 1.3 m off the crease while the points flip on the crease —
  placement seats the border on the line (deviation under the
  0.30 m gate) instead of standing it down;
- the wrap control: the same bow around a third facet standing
  in the chord's path — the border is NOT seated.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely.geometry import LineString, Polygon

from main import (
    _candidate_segment_inside_pair,
    _place_emission_borders,
    _plane_intersection_line,
)

# Heron's own planes: facet 0 near-flat, facet 2 the north slope.
PLANE0 = (-0.008314462843561679, -0.02232143666180492, 5.314492540739117)
PLANE2 = (0.002758716413112804, -0.20030137069925674, 5.855413041431608)
PITCH0 = 1.36
PITCH2 = 11.33


def _pair_polygons():
    """Two facets sharing the straight border y = 3.0."""
    top = Polygon([(-9, 3.0), (9, 3.0), (9, 7), (-9, 7)])
    bottom = Polygon([(-9, -1), (9, -1), (9, 3.0), (-9, 3.0)])
    return [top, bottom]


def test_segment_inside_pair_union_accepted():
    polys = _pair_polygons()
    assert _candidate_segment_inside_pair(
        (-8.0, 3.4), (8.0, 2.6), polys, 0, 1
    )


def test_segment_leaving_the_union_refused():
    polys = _pair_polygons()
    # The segment's west end leaves the pair's ground entirely.
    assert not _candidate_segment_inside_pair(
        (-12.0, 3.0), (8.0, 3.0), polys, 0, 1
    )


def test_segment_moat_stray_tolerated():
    polys = _pair_polygons()
    # 0.04 m past the union's north edge — the scale of a seated
    # junction sitting a hair off the traced rings.
    assert _candidate_segment_inside_pair(
        (0.0, 7.04), (8.0, 3.0), polys, 0, 1
    )
    # 0.30 m past it is territory, not tolerance.
    assert not _candidate_segment_inside_pair(
        (0.0, 7.30), (8.0, 3.0), polys, 0, 1
    )


def test_segment_crossing_a_third_facet_refused():
    polys = _pair_polygons()
    third = Polygon([(3.5, 2.2), (4.5, 2.2), (4.5, 3.8), (3.5, 3.8)])
    polys.append(third)
    assert not _candidate_segment_inside_pair(
        (-8.0, 3.0), (8.0, 3.0), polys, 0, 1
    )


def _heron_like_scene(points_follow="line"):
    """Facet 0 (north, near-flat) over facet 2 (south slope), with
    Heron's border shape: traced junctions ~0.5 m off the crease,
    a northern bulge, a drop below the crease, and a spike
    excursion near the west end — so the bend test's farthest
    vertex is the spike tip and the Stage AU two-leg split fails
    on the long leg (the bulge and the drop both sit > 1.25 m off
    it), exactly as on the real house. points_follow="line": the
    point populations flip on the crease (Heron's evidence);
    points_follow="bow": they flip on the drawn border instead,
    so the vote must refuse the seating."""
    line = _plane_intersection_line(PLANE0, PLANE2)
    la, lb, lc = line

    def line_y(x):
        return -(la * x + lc) / lb

    bow = [
        (9.0, line_y(9.0) + 0.55),
        (0.0, line_y(0.0) + 1.30),
        (-3.0, line_y(-3.0) - 0.55),
        (-7.0, line_y(-7.0) - 0.50),
        (-8.6, line_y(-8.6) + 1.45),
        (-9.0, line_y(-9.0) - 0.45),
    ]
    north = Polygon(bow + [(-9.0, 7.0), (9.0, 7.0)])
    south = Polygon(
        [(-9.0, -1.0), (9.0, -1.0), (9.0, line_y(9.0) + 0.55)]
        + bow[1:]
    )
    polys = [north, south]
    planes = [PLANE0, PLANE2]
    pitches = [PITCH0, PITCH2]
    from shapely.geometry import Point

    pts = []
    rng = np.random.default_rng(7)
    for x in np.arange(-8.9, 9.0, 0.45):
        for y in np.arange(-0.9, 7.0, 0.45):
            if points_follow == "line":
                # The populations flip on the crease, not the bow.
                north_side = (la * x + lb * y + lc) * (
                    1 if (la * 0 + lb * 6 + lc) > 0 else -1
                ) > 0
            else:
                north_side = north.contains(Point(x, y))
            plane = PLANE0 if north_side else PLANE2
            z = plane[0] * x + plane[1] * y + plane[2]
            pts.append((x, y, z + rng.normal(0, 0.01)))
    return polys, planes, pitches, np.array(pts), line


def _border_deviation(polys, line):
    """Mean distance of the two facets' shared border to the line."""
    from shapely.ops import unary_union

    shared = polys[0].boundary.intersection(polys[1].boundary)
    la, lb, lc = line
    norm = (la * la + lb * lb) ** 0.5
    devs = []
    geoms = [shared] if shared.geom_type == "LineString" else list(
        getattr(shared, "geoms", [])
    )
    for g in geoms:
        if g.length < 0.5:
            continue
        n = max(2, int(g.length / 0.1) + 1)
        for s in range(n):
            x, y = g.interpolate(s / (n - 1), normalized=True).coords[0]
            devs.append(abs(la * x + lb * y + lc) / norm)
    return float(np.mean(devs)) if devs else None


def test_bowed_border_seats_on_the_crease_when_votes_carry_it():
    polys, planes, pitches, points, line = _heron_like_scene()
    before = _border_deviation(polys, line)
    assert before is not None and before > 0.30
    out = _place_emission_borders(
        polys, planes, pitches, points, step_from_index=None,
        curved=None,
    )
    after = _border_deviation(out, line)
    assert after is not None and after <= 0.30, (
        f"border deviation {before:.3f} -> {after}"
    )


def test_bowed_border_stands_down_when_points_follow_the_bow():
    # The same bowed border, but the populations flip on the
    # drawn border rather than the crease: the union test passes
    # (nothing to amputate) yet the point-support vote is the
    # arbiter and must refuse the seating.
    polys, planes, pitches, points, line = _heron_like_scene(
        points_follow="bow"
    )
    before = _border_deviation(polys, line)
    assert before is not None and before > 0.30
    out = _place_emission_borders(
        polys, planes, pitches, points, step_from_index=None,
        curved=None,
    )
    after = _border_deviation(out, line)
    assert after is not None and after > 0.30, (
        f"vote-refused border must not seat: {before:.3f} -> {after}"
    )

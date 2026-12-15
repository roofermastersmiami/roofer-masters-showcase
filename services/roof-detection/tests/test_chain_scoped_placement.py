"""Stage BF (fix77): chain-scoped placement.

Stage BD closed NW60's moat pairs geometrically but the close
could not land: placement re-solved the WHOLE merged component
(eave 169.5 -> 198.1 ft, valley 11.3 -> 3.2, rake 62.8 -> 47.5
with no other input change), and a close whose chain placement
declined shipped the authority facet's traced staircase as the
neighbour's new ring. BD §6 named the missing piece: placement
scoped to the labelled chain — non-incident junctions frozen.

Pinned here, on a three-facet stack whose two interior borders
are both traced 0.4 m off their planes' intersection lines with
the point populations flipping on the true lines:
- unscoped (the control): both borders seat;
- scoped to pair (0,1): the (0,1) border seats and is reported
  in scoped_placed_out; the (1,2) border keeps its traced
  geometry exactly — its junctions never solve;
- scoped with the (0,1) point populations flipping on the
  traced border instead: the vote refuses, the border does not
  seat, and scoped_placed_out is empty — the caller's signal to
  un-close the pair.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely.geometry import Polygon

from main import _place_emission_borders

# Planes whose intersection lines are exactly y = 3 (0x1) and
# y = 0 (1x2).
PLANE0 = (0.0, 0.10, 5.0)
PLANE1 = (0.0, -0.10, 5.6)
PLANE2 = (0.0, 0.10, 5.6)
PITCH = 5.71


def _edge(y, x0=-9.0, x1=9.0, step=3.0, forward=True):
    xs = []
    x = x0
    while x < x1:
        xs.append(x)
        x += step
    xs.append(x1)
    if not forward:
        xs.reverse()
    return [(x, y) for x in xs]


def _scene(flip01_on_line=True):
    """Facets stacked in y: 0 over [3.4, 7], 1 over [-0.4, 3.4],
    2 over [-4, -0.4] — an exact partition whose interior
    borders sit 0.4 m off the planes' lines (y=3, y=0). Rings
    are densified like real traced rings (the stitch's stretch
    following is built for them)."""
    polys = [
        Polygon(
            _edge(3.4) + [(9.0, 5.2), (9.0, 7.0)]
            + _edge(7.0, forward=False) + [(-9.0, 5.2)]
        ),
        Polygon(
            _edge(-0.4) + [(9.0, 1.5), (9.0, 3.4)]
            + _edge(3.4, forward=False) + [(-9.0, 1.5)]
        ),
        Polygon(
            _edge(-4.0) + [(9.0, -2.2), (9.0, -0.4)]
            + _edge(-0.4, forward=False) + [(-9.0, -2.2)]
        ),
    ]
    planes = [PLANE0, PLANE1, PLANE2]
    pitches = [PITCH, PITCH, PITCH]
    rng = np.random.default_rng(11)
    pts = []
    for x in np.arange(-8.9, 9.0, 0.45):
        for y in np.arange(-3.9, 7.0, 0.45):
            cut01 = 3.0 if flip01_on_line else 3.4
            if y > cut01:
                plane = PLANE0
            elif y > 0.0:
                plane = PLANE1
            else:
                plane = PLANE2
            z = plane[0] * x + plane[1] * y + plane[2]
            pts.append((x, y, z + rng.normal(0, 0.01)))
    return polys, planes, pitches, np.array(pts)


def _border_ys(polys, i, j):
    shared = polys[i].boundary.intersection(polys[j].boundary)
    ys = []
    geoms = [shared] if shared.geom_type == "LineString" else list(
        getattr(shared, "geoms", [])
    )
    for g in geoms:
        ys.extend(y for _x, y in g.coords)
    return ys


def test_unscoped_control_seats_both_borders():
    polys, planes, pitches, points = _scene()
    out = _place_emission_borders(
        polys, planes, pitches, points, step_from_index=None,
        curved=None,
    )
    assert all(abs(y - 3.0) < 0.05 for y in _border_ys(out, 0, 1))
    assert all(abs(y - 0.0) < 0.05 for y in _border_ys(out, 1, 2))


def test_scoped_seats_only_the_scoped_chain():
    polys, planes, pitches, points = _scene()
    placed: list = []
    out = _place_emission_borders(
        polys, planes, pitches, points, step_from_index=None,
        curved=None, scoped_pairs={(0, 1)}, scoped_placed_out=placed,
    )
    # The scoped border seats on its line and is reported.
    assert all(abs(y - 3.0) < 0.05 for y in _border_ys(out, 0, 1))
    assert placed == [(0, 1)]
    # The non-scoped border is untouched: still traced at -0.4,
    # and facet 2's ring is exactly its input ring.
    assert all(abs(y + 0.4) < 1e-9 for y in _border_ys(out, 1, 2))
    assert out[2].equals(polys[2])


def test_scoped_vote_refusal_reports_nothing_placed():
    polys, planes, pitches, points = _scene(flip01_on_line=False)
    placed: list = []
    out = _place_emission_borders(
        polys, planes, pitches, points, step_from_index=None,
        curved=None, scoped_pairs={(0, 1)}, scoped_placed_out=placed,
    )
    # The vote refused the (0,1) seating: nothing is reported
    # placed (the caller un-closes the pair), and the border is
    # not straightened onto the line — its traced interior
    # vertices still sit at 3.4 (the endpoints ride their
    # junctions' seats, the standing declined-border behaviour).
    assert placed == []
    ys = _border_ys(out, 0, 1)
    assert any(abs(y - 3.4) < 1e-9 for y in ys)
    assert not all(abs(y - 3.0) < 0.05 for y in ys)

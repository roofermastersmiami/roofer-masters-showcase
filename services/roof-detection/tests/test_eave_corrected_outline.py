"""Eave correction evidence: the shipped outline re-measured
against the point-supported roof edge, chain by chain.

_eave_corrected_outline computes the outline the drawing layer
should trim to (emitted as lidar.drawing_outline_latlon). The
properties pinned here:

- a chain drawn past the surface's continuous end is pulled
  inward to that end;
- a chain drawn short of the surface's continuous end is pushed
  outward to it;
- a detached coplanar band past a gap is NOT annexed — the
  continuous run stops at the gap (the pool-enclosure failure
  mode of a plain percentile rule);
- the corrected outline never cuts inside the footprint (the
  wall line is the floor);
- no evidence returns None (no correction emitted).

The synthetic roof is a flat 10x10 m square on the plane z = 5
with a 0.2 m point grid; the "shipped outline" is the square
drawn 0.8 m too big on the north side and 0.6 m too small on
the south side.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely.geometry import Polygon

import main as svc


def _grid(x0, x1, y0, y1, z=5.0, step=0.2):
    xs = np.arange(x0, x1 + 1e-9, step)
    ys = np.arange(y0, y1 + 1e-9, step)
    xx, yy = np.meshgrid(xs, ys)
    return np.column_stack([xx.ravel(), yy.ravel(), np.full(xx.size, z)])


FOOTPRINT = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
# Shipped outline: north edge (y=10) drawn at y=10.8 (0.8 m of
# spill), south edge (y=0) drawn at y=0.6 (0.6 m short).
SHIPPED = Polygon([(0, 0.6), (10, 0.6), (10, 10.8), (0, 10.8)])
PLANE = [(0.0, 0.0, 5.0)]


def test_spilling_chain_pulled_in_and_short_chain_pushed_out():
    points = _grid(-0.5, 10.5, -0.5, 10.5)
    corrected = svc._eave_corrected_outline(
        SHIPPED, FOOTPRINT, [SHIPPED], PLANE, points
    )
    assert corrected is not None
    minx, miny, maxx, maxy = corrected.bounds
    # North edge pulled from 10.8 back to the surface end (~10.4
    # of grid support past the footprint edge at y=10).
    assert maxy < 10.65
    # South edge pushed from 0.6 out to the surface end (~-0.4).
    assert miny < 0.2
    # The footprint stays covered throughout.
    assert FOOTPRINT.difference(corrected).area < 0.01 * FOOTPRINT.area


def test_detached_coplanar_band_past_a_gap_is_not_annexed():
    # The roof surface ends AT the shipped south edge; a detached
    # coplanar band floats 1.0 m further out, past a clear gap.
    points = np.vstack([
        _grid(-0.5, 10.5, 0.6, 10.5),
        _grid(-0.5, 10.5, -1.6, -1.0),
    ])
    corrected = svc._eave_corrected_outline(
        SHIPPED, FOOTPRINT, [SHIPPED], PLANE, points
    )
    if corrected is not None:
        _minx, miny, _maxx, _maxy = corrected.bounds
        # The south edge must not jump the gap to the band.
        assert miny > -0.5


def test_correction_never_cuts_inside_the_footprint():
    # Points support only the footprint itself: every chain's
    # surface ends well inside the shipped outline, but the
    # footprint floor forbids following them in.
    points = _grid(0.0, 10.0, 0.0, 10.0)
    corrected = svc._eave_corrected_outline(
        SHIPPED, FOOTPRINT, [SHIPPED], PLANE, points
    )
    if corrected is not None:
        assert FOOTPRINT.difference(corrected).area < 0.01 * FOOTPRINT.area


def test_no_points_returns_none():
    assert (
        svc._eave_corrected_outline(
            SHIPPED, FOOTPRINT, [SHIPPED], PLANE, np.empty((0, 3))
        )
        is None
    )

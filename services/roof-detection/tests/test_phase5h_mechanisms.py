"""Phase 5h mechanism: the point-cloud outline grows only on
continuous, on-plane support.

_drawing_partition's outline is the building footprint, but the
real roof edge (with overhang) sits outside it. Phase 5h derives
the outline from the LiDAR point cloud instead: each outline
sample's extent is the 90th percentile of the outward distances
of points lying on the owning facet's plane in a corridor around
the sample, and an edge segment shifts by the median sample
extent only when enough samples are supported.

The safety properties pinned here are the ones the phase's gate
rests on (results-phase5h/summary.md):

- continuous on-plane support past an edge grows the outline to
  the measured extent;
- no points past the footprint grows nothing — the policy never
  invents an overhang the cloud does not show (this is what
  keeps West Park, whose coarse scan proves nothing, untouched);
- a DETACHED coplanar band across a gap is a documented
  limitation, not a pinned property: the supporter test cannot
  distinguish a detached surface lying on the owner's exact
  plane inside the corridor from this roof's overhang (see the
  _point_cloud_outline docstring for the measured trade-off
  that keeps the simpler test);
- an off-plane band past the edge grows nothing (a lower
  attached surface is not this roof's overhang);
- an empty pool returns the base outline untouched.

The synthetic roof is a flat 10x10 m square on the plane z = 5,
with a 0.2 m point grid.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely.geometry import Polygon

from main import _point_cloud_outline

BASE = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
PARTITION = [BASE]
PLANES = [(0.0, 0.0, 5.0)]


def _grid(x_range, y_range, z=5.0, step=0.2):
    xs = np.arange(x_range[0], x_range[1] + 1e-9, step)
    ys = np.arange(y_range[0], y_range[1] + 1e-9, step)
    xx, yy = np.meshgrid(xs, ys)
    return np.column_stack(
        [xx.ravel(), yy.ravel(), np.full(xx.size, z)]
    )


def test_continuous_overhang_band_grows_the_outline():
    # Points cover the square and continue 0.6 m past the south
    # edge (y < 0), on the same plane.
    points = _grid((0, 10), (-0.6, 10))
    outline, strip = _point_cloud_outline(BASE, PARTITION, PLANES, points)
    assert strip.area > 0
    assert outline.bounds[1] < -0.4  # south edge moved out ~0.6 m
    assert outline.bounds[3] == 10.0  # north edge unmoved
    assert outline.covers(BASE)


def test_no_points_past_the_footprint_grows_nothing():
    points = _grid((0, 10), (0, 10))
    outline, strip = _point_cloud_outline(BASE, PARTITION, PLANES, points)
    assert outline.equals(BASE)
    assert strip.is_empty


def test_off_plane_band_grows_nothing():
    # Points past the south edge sit 2 m above the facet plane:
    # another surface, not this roof's extent.
    points = np.vstack(
        [_grid((0, 10), (0, 10)), _grid((0, 10), (-0.6, 0), z=7.0)]
    )
    outline, strip = _point_cloud_outline(BASE, PARTITION, PLANES, points)
    assert outline.equals(BASE)
    assert strip.is_empty


def test_empty_pool_returns_the_base_outline():
    outline, strip = _point_cloud_outline(
        BASE, PARTITION, PLANES, np.empty((0, 3))
    )
    assert outline.equals(BASE)
    assert strip.is_empty

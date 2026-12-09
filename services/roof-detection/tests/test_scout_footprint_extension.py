"""Scout-ring footprint extension (fix/outline-edge-support, NW60).

2280 NW 60th St is the pro-comparison run's only under-measurement
(-18.5%): the selected Miami-Dade footprint (last updated 2015)
is ~3.6 m short of the house's south end — widths agree with the
pro sketch to ~0.2 m (31.3 vs 31.5 ft) while lengths do not
(59.4 vs 71.2 ft, ~350 sq ft of plan). The gathering paths read
building points only out to footprint + OVERHANG_RING_M (1.5 m),
so the missing section's points were never read at all: no facet
could be fitted there and the drawing stopped at the ring.

The scout pool (out to SCOUT_RING_M) repairs the universe, not
the geometry: scout points may extend the working footprint
only when they chain back to the fit/ring pool in steps of at
most RING_EVIDENCE_ADJACENCY_M and number at least
MIN_ROOF_POINTS — a detached neighbouring roof across a
point-free gap cannot chain and cannot be annexed.
"""
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main as svc  # noqa: E402

FOOTPRINT = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])
FLAT = (0.0, 0.0, 5.0)


def _points(xs, ys, plane=FLAT):
    a, b, c = plane
    return np.array(
        [[x, y, a * x + b * y + c] for x in xs for y in ys], dtype=float
    )


def _fit_and_ring():
    fit = _points(np.arange(0.2, 9.9, 0.45), np.arange(-0.6, 7.9, 0.45))
    ring = _points(np.arange(0.2, 9.9, 0.45), np.arange(-1.5, -0.79, 0.45))
    return fit, ring


def test_chained_scout_patch_extends_the_footprint():
    # Scout strip continuing the roof 2+ m past the ring's south
    # edge (the NW60 shape: the same surface, cut off by the
    # selected polygon, not by the point cloud).
    fit, ring = _fit_and_ring()
    scout = _points(
        np.arange(0.2, 9.9, 0.45), np.arange(-3.9, -1.79, 0.45)
    )
    assert len(scout) >= svc.MIN_ROOF_POINTS
    result = svc._scout_footprint_extension(FOOTPRINT, fit, ring, scout, [FLAT])
    assert result is not None
    effective, accepted = result
    assert len(accepted) == len(scout)
    assert effective.bounds[1] <= -3.0
    assert effective.area > FOOTPRINT.area + 15.0


def test_detached_scout_cluster_across_a_gap_does_not_extend():
    # A neighbouring roof's points, denser than the threshold,
    # but separated from the ring by a >1 m point-free gap: no
    # chain, no annexation.
    fit, ring = _fit_and_ring()
    scout = _points(
        np.arange(0.2, 9.9, 0.45), np.arange(-6.5, -3.99, 0.45)
    )
    assert len(scout) >= svc.MIN_ROOF_POINTS
    assert svc._scout_footprint_extension(FOOTPRINT, fit, ring, scout, [FLAT]) is None


def test_sparse_scout_points_do_not_extend():
    # A chained but thin scatter (a fence line, a sparse return
    # row) is below the facet-evidence threshold.
    fit, ring = _fit_and_ring()
    scout = _points(np.arange(0.2, 9.9, 0.9), np.arange(-3.0, -1.79, 0.9))
    assert 0 < len(scout) < svc.MIN_ROOF_POINTS
    assert svc._scout_footprint_extension(FOOTPRINT, fit, ring, scout, [FLAT]) is None


def test_no_scout_points_no_extension():
    fit, ring = _fit_and_ring()
    assert svc._scout_footprint_extension(FOOTPRINT, fit, ring, None, [FLAT]) is None
    assert (
        svc._scout_footprint_extension(
            FOOTPRINT, fit, ring, np.empty((0, 3)), [FLAT]
        )
        is None
    )


def test_off_plane_scout_web_does_not_extend():
    # The NW60 canopy shape: a dense web of points floating 1.5 m
    # ABOVE the roof plane, chained to the pool in plan view at
    # every step. Proximity accepts it wholesale; the on-plane
    # evidence standard refuses it — it lies on no fitted plane.
    fit, ring = _fit_and_ring()
    canopy_plane = (0.0, 0.0, FLAT[2] + 1.5)
    scout = _points(
        np.arange(0.2, 9.9, 0.45),
        np.arange(-3.9, -0.19, 0.45),
        plane=canopy_plane,
    )
    assert len(scout) >= svc.MIN_ROOF_POINTS
    assert (
        svc._scout_footprint_extension(FOOTPRINT, fit, ring, scout, [FLAT])
        is None
    )


def test_small_second_patch_is_not_annexed():
    # A second, smaller on-plane patch chained to the pool on the
    # west side (the neighbour's near-coplanar slope shape: real
    # on-plane points, but below facet-scale evidence) must not
    # extend the footprint, while the qualifying south strip does.
    fit, ring = _fit_and_ring()
    south = _points(
        np.arange(0.2, 9.9, 0.45), np.arange(-3.9, -1.79, 0.45)
    )
    west = _points(
        np.arange(-3.2, -1.79, 0.45), np.arange(2.0, 5.9, 0.45)
    )
    assert len(west) < svc.MIN_ROOF_POINTS <= len(south)
    scout = np.vstack([south, west])
    result = svc._scout_footprint_extension(
        FOOTPRINT, fit, ring, scout, [FLAT]
    )
    assert result is not None
    effective, accepted = result
    assert effective.bounds[1] <= -3.0
    # The bridge may use the footprint's own ring band in front of
    # the south edge, but it must not reach the west patch (whose
    # buffered hull starts at x = -3.7).
    assert effective.bounds[0] >= -1.6
    assert len(accepted) == len(south)

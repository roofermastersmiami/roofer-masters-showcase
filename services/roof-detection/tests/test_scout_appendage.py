"""Scout appendage evidence (pro-comparison fix round 4): a
near-flat attached structure the footprint truncates (SW302's
patio cover) is explained by no first-fit plane, so the scout
extension cannot see its territory. _scout_appendage_planes must
find the appendage's own plane in the ring+scout pools — and
must not find one for a canopy blob, a pitched neighbour, or a
surface with no in-footprint sliver supporting it."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely.geometry import Polygon

from main import _appendage_footprint_extension, _scout_appendage_planes

FOOTPRINT = Polygon([(0, 0), (20, 0), (20, 14), (0, 14)])
GABLE_PLANES = [(0.0, -0.33, 5.6), (0.0, 0.33, 1.0)]
COVER = (0.0, 0.03, 4.4)


def _grid(x0, x1, y0, y1, step, plane, jitter=0.0, seed=0):
    rng = np.random.default_rng(seed)
    xs = np.arange(x0, x1 + 1e-9, step)
    ys = np.arange(y0, y1 + 1e-9, step)
    pts = []
    for x in xs:
        for y in ys:
            z = plane[0] * x + plane[1] * y + plane[2]
            if jitter:
                z += rng.normal(0, jitter)
            pts.append((x, y, z))
    return np.array(pts)


def _house_fit_points(with_sliver=True):
    south = _grid(0.5, 19.5, 0.5, 6.5, 1.0, GABLE_PLANES[0])
    north = _grid(0.5, 19.5, 7.5, 13.5, 1.0, GABLE_PLANES[1])
    parts = [south, north]
    if with_sliver:
        # The cover's in-footprint sliver along the south wall:
        # on the cover plane, explained by neither gable plane.
        parts.append(_grid(4.0, 14.0, 0.2, 0.9, 0.35, COVER))
    return np.vstack(parts)


def _cover_out_points():
    # The cover beyond the footprint (ring + scout bands).
    return _grid(4.0, 14.0, -4.5, -0.2, 0.55, COVER, jitter=0.01, seed=3)


def test_detects_truncated_cover_plane():
    fit = _house_fit_points()
    out = _cover_out_points()
    found = _scout_appendage_planes(
        FOOTPRINT, fit, out[:40], out[40:], GABLE_PLANES
    )
    assert len(found) == 1
    a, b, c = found[0][0]
    assert abs(a - COVER[0]) < 0.03
    assert abs(b - COVER[1]) < 0.03
    assert abs(c - COVER[2]) < 0.15


def test_trace_sliver_no_plane():
    # Hialeah 839's configuration: the appendage plane has a
    # real but tiny in-footprint trace (a minor surface on a big
    # roof — support well above the absolute floor but a small
    # share of the in-footprint points). Extending the footprint
    # for it would refit a roof that already measures correctly.
    south = _grid(0.5, 19.5, 0.5, 6.5, 0.35, GABLE_PLANES[0])
    north = _grid(0.5, 19.5, 7.5, 13.5, 0.35, GABLE_PLANES[1])
    sliver = _grid(4.0, 14.0, 0.2, 0.9, 0.35, COVER)
    fit = np.vstack([south, north, sliver])
    out = _cover_out_points()
    found = _scout_appendage_planes(
        FOOTPRINT, fit, out[:40], out[40:], GABLE_PLANES
    )
    assert found == []


def test_no_sliver_no_plane():
    fit = _house_fit_points(with_sliver=False)
    out = _cover_out_points()
    found = _scout_appendage_planes(
        FOOTPRINT, fit, out[:40], out[40:], GABLE_PLANES
    )
    assert found == []


def test_canopy_blob_yields_no_plane():
    fit = _house_fit_points()
    rng = np.random.default_rng(7)
    canopy = np.column_stack([
        rng.uniform(-6, -1, 220),
        rng.uniform(2, 12, 220),
        rng.uniform(6.0, 9.5, 220),
    ])
    found = _scout_appendage_planes(
        FOOTPRINT, fit, canopy[:60], canopy[60:], GABLE_PLANES
    )
    assert found == []


def test_appendage_extension_grows_the_footprint_over_the_cover():
    fit = _house_fit_points()
    out = _cover_out_points()
    result = _appendage_footprint_extension(
        FOOTPRINT, fit, out[:40], out[40:], COVER, (9.0, 0.5)
    )
    assert result is not None
    effective, accepted = result
    assert effective.area > FOOTPRINT.area + 5
    from shapely.geometry import Point

    assert effective.covers(Point(9, -3))
    assert len(accepted) >= 40


def test_appendage_extension_refuses_the_opposite_side():
    # The same planar surface to the south, but the plane's
    # interior support sits on the north side: a coplanar
    # surface across the house is not this plane's appendage.
    fit = _house_fit_points()
    out = _cover_out_points()
    result = _appendage_footprint_extension(
        FOOTPRINT, fit, out[:40], out[40:], COVER, (9.0, 13.0)
    )
    assert result is None


def test_pitched_neighbour_yields_no_plane():
    fit = _house_fit_points()
    pitched = (0.42, 0.0, 3.0)
    out = _grid(4.0, 14.0, -4.5, -0.2, 0.55, pitched, jitter=0.01, seed=5)
    # Even with points of the same pitched surface inside the
    # footprint, the gradient bar refuses it: pitched territory
    # belongs to the fitted planes' own scout evidence, not to
    # the appendage path.
    fit2 = np.vstack([fit, _grid(4.0, 14.0, 0.2, 0.9, 0.35, pitched)])
    found = _scout_appendage_planes(
        FOOTPRINT, fit2, out[:40], out[40:], GABLE_PLANES
    )
    assert found == []

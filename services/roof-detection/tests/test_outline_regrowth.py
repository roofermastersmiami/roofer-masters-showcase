"""Outline regrowth for discovered facets (fix/2602-pdf-outline).

The Phase 5h outline growth measures each outline chain against
the plane of the facet that fronts it — but it runs before the
Phase 4 labelling discovers new facets, so a chain fronted only by
a discovered facet is measured against a fitted facet's plane and
never grows. Type specimen: 2602 W 71st Pl's patio cover — along
its 8.36 m south chain the pitched owner plane supports 0 of 33
samples while the cover's own plane supports 33 of 33 at a median
extent of 0.40 m (the recorded 0.38–0.50 m south under-read).

These tests pin the mechanism at the `_point_cloud_outline` level
(the same sampling the production growth uses) and the regrowth
helper's guards.
"""
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main as svc  # noqa: E402


def _points_on_plane(plane, xs, ys):
    a, b, c = plane
    return np.array(
        [[x, y, a * x + b * y + c] for x in xs for y in ys],
        dtype=float,
    )


def test_south_chain_grows_only_with_the_fronting_facets_plane():
    # Outline 10 m (x) by 8 m (y); the south half is a near-flat
    # cover, the north half a sloped facet. The cover's surface
    # extends 0.4 m south of the outline.
    outline = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])
    north = Polygon([(0, 4), (10, 4), (10, 8), (0, 8)])
    south = Polygon([(0, 0), (10, 0), (10, 4), (0, 4)])
    sloped = (0.0, 0.32, 6.0)   # rises toward +y (north facet)
    flat = (0.0, -0.084, 3.9)   # the cover, 2602 facet-3's pitch
    xs = np.arange(0.2, 9.9, 0.4)
    points = np.vstack([
        _points_on_plane(sloped, xs, np.arange(4.2, 7.9, 0.4)),
        _points_on_plane(flat, xs, np.arange(-0.4, 3.9, 0.4)),
    ])

    # With both planes and the true partition, the south chain
    # grows to the point-supported edge (~0.4 m).
    grown, strip = svc._point_cloud_outline(
        outline, [north, south], [sloped, flat], points
    )
    assert not strip.is_empty
    assert grown.bounds[1] < -0.25  # south edge moved out >= 0.25 m

    # With only the fitted (sloped) plane fronting the whole
    # outline — the pre-discovery state — the south chain cannot
    # be supported and the outline does not grow south.
    grown2, _strip2 = svc._point_cloud_outline(
        outline, [outline], [sloped], points
    )
    assert grown2.bounds[1] >= -0.05


def _attempt(discovered_pitch_deg):
    # One fitted sloped facet (north half) plus one discovered
    # facet (south half) whose surface extends 0.4 m south of the
    # outline — the 2602 layout, parameterised by the discovered
    # facet's pitch.
    outline = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])
    north = Polygon([(0, 4), (10, 4), (10, 8), (0, 8)])
    south = Polygon([(0, 0), (10, 0), (10, 4), (0, 4)])
    sloped = (0.0, 0.32, 6.0)
    slope = float(np.tan(np.radians(discovered_pitch_deg)))
    disc_plane = (0.0, -slope, 3.9)
    xs = np.arange(0.2, 9.9, 0.4)
    points = np.vstack([
        _points_on_plane(sloped, xs, np.arange(4.2, 7.9, 0.4)),
        _points_on_plane(disc_plane, xs, np.arange(-0.4, 3.9, 0.4)),
    ])
    extension = {
        "areas_sqft": [1000.0],
        "discovered": [{
            "plane": disc_plane,
            "pitch_degrees": discovered_pitch_deg,
            "region": south,
            "area_sqft": 500.0,
        }],
        "stats": {},
    }
    return svc._regrown_labelled_attempt(
        [north], [sloped], [17.9], [1000.0], points,
        outline, outline, [north, south], extension, 0.0, 0.0,
    )


def test_regrowth_fires_for_a_flat_discovered_cover():
    result = _attempt(4.8)
    assert result is not None
    new_result, _totals, new_extension, _div, _gutters = result
    # The south outline grew and the cover was credited its strip
    # claim on top of its previous area (strip-credit accounting,
    # never a rebase onto the new rings).
    assert new_result[1].bounds[1] < -0.25
    assert 500.0 < new_extension["discovered"][0]["area_sqft"] < 560.0
    assert new_extension["areas_sqft"][0] >= 1000.0
    assert new_extension["stats"]["outline_regrown_for_discovered"]


def test_regrowth_refuses_a_sloped_discovered_facet():
    # Same layout, but the discovered facet is sloped (19°, the
    # Francisco case): the strip would be claimed by a sloped
    # discovered facet — outside the validated cover class, so
    # the accepted drawing stands.
    assert _attempt(19.0) is None


def test_regrowth_helper_guards():
    outline = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])
    region = [outline]
    planes = [(0.0, 0.32, 6.0)]
    # No discovered facets: nothing to regrow for.
    assert svc._regrown_labelled_attempt(
        region, planes, [17.9], [1000.0], np.zeros((3, 3)),
        outline, outline, region, {"discovered": []}, 0.0, 0.0,
    ) is None
    # No points: no evidence, no regrowth.
    assert svc._regrown_labelled_attempt(
        region, planes, [17.9], [1000.0], None,
        outline, outline, region,
        {"discovered": [{"plane": (0.0, -0.084, 3.9),
                          "pitch_degrees": 4.8}]},
        0.0, 0.0,
    ) is None
    # Curved discovered facets are out of scope (their strip
    # tiling is not plane-based).
    assert svc._regrown_labelled_attempt(
        region, planes, [17.9], [1000.0], np.zeros((3, 3)),
        outline, outline, region + region,
        {"discovered": [{"plane": (0.0, -0.084, 3.9),
                          "pitch_degrees": 4.8}],
         "stats": {"curved": 1}},
        0.0, 0.0,
    ) is None

"""Failing-first tests for the Dec 8 pro-comparison segmentation
defects (Ave148 / Hialeah839 / Heron / Weston / Ballantrae D9):

- a real small facet (down to ~10 sq ft, Fredy's precision rule)
  that no fitted plane explains must be DISCOVERED by the DSM
  labelling, not merged away into its neighbour;
- a small component bounded by a real crease (its own plane
  explains it, the neighbour's does not) must survive label
  cleanup even though it is not its label's core component;
- two shallow-angle faces meeting at a crease must not be merged
  into one compromise plane by the fragment merge when no single
  plane explains their pooled points at the plane-quality bar;
- rooftop clutter (a small tilted patch whose polygon's point
  pool mostly does NOT fit its plane — equipment on a flat roof)
  must not be admitted as a facet by _fit_facets, while a real
  small facet whose points do fit must be.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely.geometry import Polygon

import main
from test_dsm_labelling import (
    OUTLINE,
    PLANE_LEFT,
    PLANE_RIGHT,
    _areas,
    _pitch,
    _pool,
)

SQFT = 10.7639104167
FITTED_GABLE = [
    Polygon([(0, 0), (10.5, 0), (10.5, 12), (0, 12)]),
    Polygon([(9.5, 0), (20, 0), (20, 12), (9.5, 12)]),
]
GABLE_PLANES = [PLANE_LEFT, PLANE_RIGHT]


def _run_labelling(pool, fitted=FITTED_GABLE, planes=GABLE_PLANES):
    pitches = [_pitch(p) for p in planes]
    areas = _areas(fitted, planes)
    partition = main._partition_facets_to_outline(fitted, OUTLINE)
    return main._dsm_labelling_tiling(
        fitted, planes, pitches, areas, pool, OUTLINE, partition
    )


def _with_patch(x0, x1, y0, y1, plane, **kw):
    def plane_at(x, y):
        if x0 <= x <= x1 and y0 <= y <= y1:
            return plane, 0.0
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    return _pool(plane_at, **kw)


def test_discovery_recovers_ten_sqft_facet():
    # 1.0 x 0.95 m flat patch (~10 sq ft) inside the right slope,
    # explained by no fitted plane: Ave148's dropped 10 sq ft facet.
    result = _run_labelling(_with_patch(15, 16, 5, 5.95, (0.0, 0.0, 4.0)))
    assert result is not None
    assert len(result["discovered"]) == 1
    disc = result["discovered"][0]
    assert disc["area_sqft"] == pytest.approx(0.95 * SQFT, rel=0.35)


def test_discovery_recovers_twenty_sqft_facet():
    result = _run_labelling(_with_patch(15, 16.4, 5, 6.4, (0.0, 0.0, 4.0)))
    assert result is not None
    assert len(result["discovered"]) == 1


def test_discovery_still_refuses_noisy_small_patch():
    # A sub-2 m^2 patch whose points no plane fits well (scattered
    # heights, trimmed rmse far above the small-facet bar) is
    # clutter/noise, not a facet — the small-facet tier must not
    # become a shattering licence.
    rng = np.random.default_rng(3)

    def plane_at(x, y):
        if 15 <= x <= 16 and 5 <= y <= 6:
            return (0.0, 0.0, 4.0), float(rng.normal(0, 0.12))
        return (PLANE_LEFT, 0.0) if x <= 10 else (PLANE_RIGHT, 0.0)

    result = _run_labelling(_pool(plane_at))
    assert result is not None
    assert result["discovered"] == []


def test_cleanup_keeps_crease_bounded_small_component():
    # Label 0 owns a large core plus a 1x1 m island inside label 1's
    # territory; the island's points fit plane 0 exactly and plane
    # 1 badly (a real crease), so cleanup must not dissolve it.
    pool = _with_patch(15, 16, 5, 6, PLANE_LEFT)
    grid = main._DsmGrid(pool, OUTLINE)
    labels, _best = main._lab_label_grid(GABLE_PLANES, grid)
    # Force the pre-cleanup state: island labelled 0, rest by residual.
    xs, ys = grid.centres()
    island = (xs >= 15) & (xs <= 16) & (ys >= 5) & (ys <= 6)
    labels[island] = 0
    fallback = main._lab_fallback_grid(
        main._partition_facets_to_outline(FITTED_GABLE, OUTLINE), grid
    )
    cleaned = main._lab_cleanup_labels(labels, GABLE_PLANES, grid, fallback)
    assert (cleaned[island] == 0).mean() > 0.8


def _candidate(plane, polygon, xs_range):
    from sklearn.linear_model import LinearRegression

    rng = np.random.default_rng(11)
    xs = np.arange(xs_range[0], xs_range[1], 0.25)
    ys = np.arange(0.5, 12, 0.5)
    pts = []
    a, b, c = plane
    for x in xs:
        for y in ys:
            pts.append((x, y, a * x + b * y + c + rng.normal(0, 0.004)))
    pts = np.array(pts)
    model = LinearRegression().fit(pts[:, :2], pts[:, 2])
    return {
        "polygon": polygon,
        "cluster": pts,
        "point_count": len(pts),
        "model": model,
        "a": float(model.coef_[0]),
        "b": float(model.coef_[1]),
        "pitch": math.degrees(math.atan(math.hypot(*model.coef_))),
        "pitch_rise": math.hypot(*model.coef_) * 12.0,
        "azimuth": 0.0,
    }


def test_fragment_merge_refuses_compromise_plane():
    # Two same-azimuth faces of different pitch (0.180 vs 0.130,
    # ~2.8 degrees apart) meeting at x=10: near-parallel, coincident
    # at the meeting zone, hulls touching — the old same-face test
    # merges them, but no single plane explains the pooled points
    # at the 0.08 m plane-quality bar, so they are two faces.
    left = _candidate(
        (0.180, 0.0, 5.0), Polygon([(0, 0), (10, 0), (10, 12), (0, 12)]),
        (0.25, 10),
    )
    right = _candidate(
        (0.130, 0.0, 5.50), Polygon([(10, 0), (20, 0), (20, 12), (10, 12)]),
        (10.25, 20),
    )
    merged = main._merge_fragmented_candidates([left, right], OUTLINE)
    assert len(merged) == 2


def test_fit_facets_rejects_clutter_patch_on_flat_roof():
    # Flat roof (z=5) with two small tilted equipment tops raised
    # above it, chained into one RANSAC cluster: the candidate's
    # hull spans the flat roof in the gap, whose points its plane
    # misses while the flat facet's plane explains them — clutter,
    # not a facet (Ballantrae D9).
    rng = np.random.default_rng(5)
    pts = []
    xs = np.arange(0.125, 20, 0.25)
    ys = np.arange(0.125, 12, 0.25)
    for x in xs:
        for y in ys:
            pts.append((x, y, 5.0 + rng.normal(0, 0.004)))
    for bx in (14.0, 16.2):
        for x in np.arange(bx + 0.06, bx + 1.0, 0.13):
            for y in np.arange(5.06, 6.0, 0.13):
                pts.append(
                    (x, y, 0.3 * (x - bx) + 5.9 + rng.normal(0, 0.004))
                )
    facets = main._fit_facets(np.array(pts), OUTLINE)
    small_tilted = [
        f for f in facets
        if f["area_sqft"] < 150.0 and f["pitch_degrees"] > 3.0
    ]
    assert small_tilted == []
    assert any(abs(f["pitch_degrees"]) < 1.0 for f in facets)

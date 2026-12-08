"""Small-face rescue: a genuine small pitched roof plane (a front
gable face, a dormer cheek) carries fewer points than MIN_ROOF_POINTS
at ordinary tile densities, and two admission paths used to drop it
silently — its spatial cluster inside a RANSAC pass fell below the
cluster floor, or the MAX_PLANES pass budget was spent before its
points were ever fitted. The rescue re-examines sub-threshold clusters
and leftover points under the DSM discovery path's evidence standard
(point count, refit RMSE, pitch cap), tightened for the pitched-face
class: pitched at least 2/12, a majority of points inside the
footprint itself, and a plane distinct from every candidate already
formed. These tests pin both the admissions and the rejections.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely.geometry import Polygon
from sklearn.linear_model import LinearRegression

from main import _fit_facets, _small_face_candidates


def _grid(x0, x1, dx, y0, y1, dy, plane, rng=None, sigma=0.0):
    xs = np.arange(x0, x1 + 1e-9, dx)
    ys = np.arange(y0, y1 + 1e-9, dy)
    xx, yy = np.meshgrid(xs, ys)
    zz = plane[0] * xx + plane[1] * yy + plane[2]
    points = np.column_stack((xx.ravel(), yy.ravel(), zz.ravel()))
    if sigma and rng is not None:
        points[:, 2] += rng.normal(0, sigma, len(points))
    return points


def _candidate_for(plane):
    model = LinearRegression()
    model.coef_ = np.array([plane[0], plane[1]])
    model.intercept_ = plane[2]
    return {"a": plane[0], "b": plane[1], "model": model}


# --- direct gate tests on _small_face_candidates -------------------------

def test_small_cluster_on_a_distinct_pitched_plane_is_admitted():
    # 49 points on a plane parallel to the main slope but offset
    # 0.15 m above it — a step/gable face the loose RANSAC threshold
    # gathers into the main pass and the cluster floor used to drop.
    rng = np.random.default_rng(3)
    cluster = _grid(2.0, 5.42, 0.57, 2.0, 5.42, 0.57, (0.5, 0.0, 10.15), rng, 0.015)
    assert 40 <= len(cluster) < 80
    existing = [_candidate_for((0.5, 0.0, 10.0))]
    admitted = _small_face_candidates(cluster, None, existing)
    assert len(admitted) == 1
    assert admitted[0]["pitch"] == pytest.approx(26.57, abs=1.0)


def test_small_cluster_coincident_with_an_existing_face_is_a_fragment():
    # Offset 0.05 m from the existing plane: within MERGE_PLANE_OFFSET_M,
    # so this is the same physical face — coverage completion handles
    # its ground; the rescue must not split it into its own facet.
    rng = np.random.default_rng(3)
    cluster = _grid(2.0, 5.42, 0.57, 2.0, 5.42, 0.57, (0.5, 0.0, 10.05), rng, 0.015)
    existing = [_candidate_for((0.5, 0.0, 10.0))]
    assert _small_face_candidates(cluster, None, existing) == []


def test_small_flat_cluster_is_not_rescued():
    # Flat small faces (patio covers, eave fringes) belong to the
    # discovery path / flat-section machinery, not this pitched rescue.
    rng = np.random.default_rng(3)
    cluster = _grid(2.0, 5.42, 0.57, 2.0, 5.42, 0.57, (0.01, 0.0, 5.0), rng, 0.015)
    assert _small_face_candidates(cluster, None, []) == []


def test_small_cluster_mostly_outside_the_footprint_is_not_rescued():
    # A pitched cluster living in the +0.75 m margin band rather than
    # inside the footprint itself is margin evidence, not house
    # geometry (the 18100 patio-strip pattern, pitched variant).
    rng = np.random.default_rng(3)
    cluster = _grid(20.0, 23.42, 0.57, 2.0, 5.42, 0.57, (0.5, 0.0, 10.0), rng, 0.015)
    footprint = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    assert _small_face_candidates(cluster, footprint, []) == []
    # The same cluster fully inside the footprint is admitted.
    inside = _grid(2.0, 5.42, 0.57, 2.0, 5.42, 0.57, (0.5, 0.0, 10.0), rng, 0.015)
    assert len(_small_face_candidates(inside, footprint, [])) == 1


def test_small_cluster_below_the_point_floor_is_not_rescued():
    rng = np.random.default_rng(3)
    cluster = _grid(2.0, 4.3, 0.57, 2.0, 4.3, 0.57, (0.5, 0.0, 10.0), rng, 0.015)
    assert len(cluster) < 40
    assert _small_face_candidates(cluster, None, []) == []


def test_small_cluster_with_a_loose_refit_is_not_rescued():
    rng = np.random.default_rng(3)
    cluster = _grid(2.0, 5.42, 0.57, 2.0, 5.42, 0.57, (0.5, 0.0, 10.0), rng, 0.20)
    assert _small_face_candidates(cluster, None, []) == []


# --- end-to-end tests through _fit_facets --------------------------------

def _main_gable(rng):
    left = _grid(0.4, 9.6, 0.8, 0.4, 19.6, 0.8, (0.5, 0.0, 10.0), rng, 0.02)
    right = _grid(10.4, 19.6, 0.8, 0.4, 19.6, 0.8, (-0.5, 0.0, 20.0), rng, 0.02)
    return np.vstack((left, right))


def test_leftover_small_face_survives_the_pass_budget():
    # The small face's 50 points never reach MIN_ROOF_POINTS, so no
    # RANSAC pass ever fits them; before the rescue they were silently
    # left over. They must come back as a third facet at their own
    # pitch, alongside the two main slopes.
    rng = np.random.default_rng(5)
    roof = _main_gable(rng)
    small = _grid(22.4, 25.6, 0.8, 0.4, 7.6, 0.8, (0.5, 0.0, -5.0), rng, 0.02)
    assert len(small) == 50
    footprint = Polygon([(-1, -1), (27, -1), (27, 21), (-1, 21)])
    facets = _fit_facets(np.vstack((roof, small)), footprint)
    assert len(facets) == 3
    small_facets = [f for f in facets if 40 <= f["point_count"] <= 60]
    assert len(small_facets) == 1
    assert small_facets[0]["pitch_rise_per_12"] == pytest.approx(6.0, abs=0.3)


def test_leftover_scatter_forms_no_facet():
    # Scattered unclaimed points (seam noise, edge fringe) must not be
    # rescued into a facet: no tight plane exists in them.
    rng = np.random.default_rng(5)
    roof = _main_gable(rng)
    scatter = np.column_stack((
        rng.uniform(0, 20, 60),
        rng.uniform(0, 20, 60),
        rng.uniform(4, 18, 60),
    ))
    footprint = Polygon([(-1, -1), (21, -1), (21, 21), (-1, 21)])
    facets = _fit_facets(np.vstack((roof, scatter)), footprint)
    assert len(facets) == 2

"""Drawing quality: the confidence badge's drawing-side evidence.

The totals cross-checks can all agree while the drawing itself is
flawed (Miramar 3062, Dec 2026: totals within 0.5% while four seam
chains sat 0.39–1.19 m off their plane-intersection lines and one
facet's plane missed the points inside its own polygon by 0.379 m
at the median). _drawing_quality measures the shipped rings against
the planes and the point pool so the CRM badge can gate on the
drawing, not just the totals.

Pinned here:
- a clean gable (seam exactly on the plane-intersection line, points
  exactly on the planes) scores clean on every signal;
- the same gable with its ridge drawn 1.2 m off the intersection
  line (the Miramar 7~8 defect shape) reports the seam breach;
- a facet whose drawn polygon covers points its plane does not
  explain reports the facet as unexplained;
- quality never raises: garbage in, None out.
"""

import math
import sys
from pathlib import Path

import numpy as np
from pyproj import CRS, Transformer

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as svc  # noqa: E402

LAT0, LON0 = 25.98, -80.39
_LOCAL = CRS.from_proj4(
    f"+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +datum=WGS84 +units=m +no_defs"
)
TO_LOCAL = Transformer.from_crs("EPSG:4326", _LOCAL, always_xy=True)
FROM_LOCAL = Transformer.from_crs(_LOCAL, "EPSG:4326", always_xy=True)

# Two planes meeting along x = 0: left plane z = 0.45x + 6 (rising
# toward the ridge), right plane z = -0.45x + 6.
PLANE_L = (-0.45, 0.0, 6.0)
PLANE_R = (0.45, 0.0, 6.0)
PITCH_DEG = round(math.degrees(math.atan(0.45)), 2)


def _facet(fid, ring_xy, plane, classes=None):
    a, b, c = plane
    ring = []
    for x, y in ring_xy:
        lon, lat = FROM_LOCAL.transform(x, y)
        ring.append([round(lat, 7), round(lon, 7), round(a * x + b * y + c, 3)])
    ring.append(ring[0])
    facet = {
        "id": fid,
        "point_count": 500,
        "fit_rmse_m": 0.02,
        "pitch_degrees": PITCH_DEG,
        "pitch_rise_per_12": 5.4,
        "azimuth_degrees": 90.0,
        "area_sqft": 1000.0,
        "squares": 10.0,
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(plane)},
        "boundary_latlon": ring,
    }
    if classes is not None:
        facet["edge_classes"] = classes
    return facet


def _gable(ridge_x=0.0):
    """A 20 m x 12 m gable: two facets sharing the ridge at x=ridge_x
    (the true plane intersection is x=0)."""
    left = _facet(
        "facet-1",
        [(-10.0, -6.0), (ridge_x, -6.0), (ridge_x, 6.0), (-10.0, 6.0)],
        PLANE_L,
        ["eave", "ridge", "rake", "rake"],
    )
    right = _facet(
        "facet-2",
        [(ridge_x, -6.0), (10.0, -6.0), (10.0, 6.0), (ridge_x, 6.0)],
        PLANE_R,
        ["eave", "rake", "rake", "ridge"],
    )
    return [left, right]


def _gable_points(step=0.5):
    """Points exactly on the two planes, over the true gable shape."""
    xs = np.arange(-9.9, 10.0, step)
    ys = np.arange(-5.9, 6.0, step)
    pts = []
    for x in xs:
        for y in ys:
            plane = PLANE_L if x < 0 else PLANE_R
            pts.append((x, y, plane[0] * x + plane[1] * y + plane[2]))
    return np.array(pts)


def test_clean_gable_scores_clean():
    quality = svc._drawing_quality(_gable(), TO_LOCAL, _gable_points(), 2)
    assert quality is not None
    assert quality["facets_drawn"] == 2
    assert quality["facets_malformed"] == 0
    assert quality["seam_chains"] == 1
    assert quality["seam_mean_worst_m"] <= 0.05
    assert quality["seam_max_worst_m"] <= 0.05
    assert quality["seam_chains_over_gate"] == 0
    assert quality["wiggle_max_m"] <= 0.05
    assert quality["facet_residual_worst_m"] <= 0.05
    assert quality["facets_unexplained"] == 0
    assert quality["label_disagreement_share"] == 0.0


def test_offset_ridge_reports_the_seam_breach():
    # The ridge drawn 1.2 m off the plane-intersection line — the
    # Miramar facet 7~8 defect (1.190 m mean deviation there).
    quality = svc._drawing_quality(_gable(ridge_x=1.2), TO_LOCAL, _gable_points(), 2)
    assert quality is not None
    assert quality["seam_chains_over_gate"] == 1
    assert quality["seam_mean_worst_m"] > 1.0
    assert quality["seam_worst_pair"] == [1, 2]


def test_facet_whose_plane_misses_its_points_is_unexplained():
    facets = _gable()
    # Facet-2's drawn polygon stays put, but its plane is lifted
    # 0.5 m: the points inside the polygon no longer sit on it (the
    # Miramar facet-8 shape, 0.379 m median residual there).
    facets[1]["plane_model"] = {
        "z_equals_ax_plus_by_plus_c": [PLANE_R[0], PLANE_R[1], PLANE_R[2] + 0.5]
    }
    quality = svc._drawing_quality(facets, TO_LOCAL, _gable_points(), 2)
    assert quality is not None
    assert quality["facets_unexplained"] == 1
    assert quality["facet_residual_worst_facet"] == 2
    assert quality["facet_residual_worst_m"] > 0.4


def test_missing_fitted_facet_is_counted():
    quality = svc._drawing_quality(_gable(), TO_LOCAL, _gable_points(), 3)
    assert quality is not None
    assert quality["facets_fitted"] == 3
    assert quality["facets_drawn"] == 2


def test_quality_never_raises_on_garbage():
    assert svc._drawing_quality([], TO_LOCAL, None, 0) is None
    broken = [{"id": "facet-1", "boundary_latlon": [], "plane_model": {}}]
    assert svc._drawing_quality(broken, TO_LOCAL, None, 1) is None

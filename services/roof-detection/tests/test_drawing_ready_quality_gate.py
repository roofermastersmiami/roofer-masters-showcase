"""REPORT D4 (+ D9's gate angle): drawing_ready must be gated
on drawing_quality (pro-comparison 2026-12-08, REPORT.md).

REPORT's final score was MATCH 0 · CLOSE 0 · OFF 9 of 9, with
drawing_ready: true on all 9 — 7 with seam chains over gate
(worst seam offset 5.451 m at NW60) and Ballantrae carrying a
0.867 m facet residual against the 0.30 m gate (D9). The gate
below is the difference between "wrong" and "wrong but
flagged": replayed over the 9 stored payloads' quality blocks
it vetoes 8 of 9 (all 7 seam cases plus Ballantrae on the
residual signal alone) and passes only Francisco, the run's
closest house.

_drawing_quality was pure scoring: computed AFTER drawing_ready
was decided in _facets_from_local_points, and nothing read it.
So Ave148 shipped drawing_ready=True with 5 of 7 seam chains over
the 0.30 m gate (seam_mean_worst_m 2.013) and Weston shipped
ready with ALL 5 seam chains over gate (seam_mean_worst_m 3.639,
wiggle_max_m 4.658) — the service's own ruler condemned both
drawings and the flag said trust them anyway (the CRM converter
skips its snap/trim surgery for ready drawings).

Pinned here:

* the veto rule itself, fed the REAL _drawing_quality output of
  the test_drawing_quality gable: clean scores no veto; the same
  gable with its ridge drawn 1.2 m off the intersection line
  (one chain over gate) is vetoed;
* malformed facets veto;
* end to end through _facets_from_local_points: a clean
  synthetic gable stays ready with ring-derived areas and
  emitted totals, and the same roof with a condemning quality
  verdict (Ave148's measured numbers) comes out NOT ready.
  Stage M (fix32) re-pin: the veto used to also swap the
  payload back to fitted-geometry totals/areas and strip the
  per-edge classes, so a vetoed payload shipped the drawing's
  rings described by a different drawing's numbers — the
  certifier then failed it on the manufactured mismatch
  (Miramar facet 3: stated 82.8 vs its own ring's 197.5) and
  the classless scope re-tag merged detachable sections the
  evidence had split (Maria). The veto now drops ONLY the
  trust flag: the shipped rings keep their own ring-derived
  areas, emitted totals and classes, and the fitted areas
  remain on each facet as area_sqft_fitted. Trust is carried
  by drawing_ready alone, which is what report generation
  consumes.
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from pyproj import CRS, Transformer
from shapely.geometry import Polygon

import main as svc

# ----------------------------------------------------------------
# The veto rule, on real _drawing_quality output
# (the test_drawing_quality gable fixtures)
# ----------------------------------------------------------------

LAT0, LON0 = 25.98, -80.39
_LOCAL = CRS.from_proj4(
    f"+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +datum=WGS84 +units=m +no_defs"
)
TO_LOCAL = Transformer.from_crs("EPSG:4326", _LOCAL, always_xy=True)
FROM_LOCAL = Transformer.from_crs(_LOCAL, "EPSG:4326", always_xy=True)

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
    xs = np.arange(-9.9, 10.0, step)
    ys = np.arange(-5.9, 6.0, step)
    pts = []
    for x in xs:
        for y in ys:
            plane = PLANE_L if x < 0 else PLANE_R
            pts.append((x, y, plane[0] * x + plane[1] * y + plane[2]))
    return np.array(pts)


def test_clean_drawing_quality_earns_no_veto():
    quality = svc._drawing_quality(_gable(), TO_LOCAL, _gable_points(), 2)
    assert quality is not None and quality["seam_chains_over_gate"] == 0
    assert svc._drawing_quality_veto(quality) == []


def test_one_seam_chain_over_gate_vetoes_readiness():
    # The ridge drawn 1.2 m off the plane-intersection line:
    # exactly one scored chain, over the 0.30 m gate. Ave148 had
    # five such chains and Weston five of five; the rule fires
    # on the first — a seam the planes disown is not a drawing
    # the converter may trust.
    quality = svc._drawing_quality(
        _gable(ridge_x=1.2), TO_LOCAL, _gable_points(), 2
    )
    assert quality is not None and quality["seam_chains_over_gate"] == 1
    reasons = svc._drawing_quality_veto(quality)
    assert reasons and any("seam" in reason for reason in reasons)


def test_malformed_facets_veto_readiness():
    reasons = svc._drawing_quality_veto(
        {"facets_malformed": 1, "seam_chains_over_gate": 0,
         "facets_unexplained": 0}
    )
    assert reasons and any("malformed" in reason for reason in reasons)


def test_unexplained_facet_vetoes_readiness():
    reasons = svc._drawing_quality_veto(
        {"facets_malformed": 0, "seam_chains_over_gate": 0,
         "facets_unexplained": 1}
    )
    assert reasons


def test_ballantrae_residual_alone_vetoes():
    """REPORT D9's gate angle: Ballantrae shipped NO seam chains
    over gate (none were scored) but facet-3's plane missed its
    own points by 0.867 m against the 0.30 m facet-residual
    gate — reported as facets_unexplained: 1, not blocked. The
    residual signal must veto on its own."""
    reasons = svc._drawing_quality_veto(
        {"facets_malformed": 0, "seam_chains_over_gate": 0,
         "seam_chains": 0, "facets_unexplained": 1,
         "facet_residual_worst_m": 0.867}
    )
    assert reasons and any("not explained" in reason for reason in reasons)
    assert any("0.867" in reason for reason in reasons)


def test_missing_quality_is_not_a_veto():
    # No evidence is not condemnation: an unmeasurable quality
    # block keeps the partition's own verdict (the pre-D6
    # behaviour for houses the scorer cannot run on).
    assert svc._drawing_quality_veto(None) == []


# ----------------------------------------------------------------
# End to end through _facets_from_local_points
# (the test_registration synthetic gable)
# ----------------------------------------------------------------

LAT, LON = 25.8870924, -80.3359667


def _transformers():
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={LAT} +lon_0={LON} +datum=WGS84 +units=m +no_defs"
    )
    return (
        Transformer.from_crs("EPSG:4326", local, always_xy=True),
        Transformer.from_crs(local, "EPSG:4326", always_xy=True),
    )


def _roof_points():
    xs = np.arange(-5.0, 5.01, 0.25)
    ys = np.arange(-4.0, 4.01, 0.25)
    xx, yy = np.meshgrid(xs, ys)
    zz = 6.0 - 0.5 * np.abs(xx)
    return np.column_stack([xx.ravel(), yy.ravel(), zz.ravel()])


def _footprint(from_local):
    rect = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    coords = [from_local.transform(x, y) for x, y in rect.exterior.coords]
    return Polygon(coords)


def _run():
    to_local, from_local = _transformers()
    return svc._facets_from_local_points(
        _roof_points(), _footprint(from_local), to_local, from_local
    )


def test_clean_roof_stays_drawing_ready():
    facets, edges, ready, _gutters, quality = _run()
    assert ready is True
    assert quality is not None and quality["seam_chains_over_gate"] == 0
    assert all(facet["area_source"] == "emitted_ring" for facet in facets)
    assert all("edge_classes" in facet for facet in facets)
    # The shipped totals describe the gable (perimeter + seam).
    # Which seam class the ridge seam takes is the emitted
    # classifier's environment-sensitive verdict (ridge vs hip
    # vs valley split varies with the GEOS build); the D4 point
    # is that SOME real totals ship on the ready path.
    assert edges is not None and edges["eave"] > 0.0
    assert sum(edges.values()) > edges["eave"]


def test_condemned_drawing_ships_not_ready_with_its_own_numbers(monkeypatch):
    # Ave148's measured quality verdict, replayed against a roof
    # whose partition IS ready: the flag must fall. Stage M
    # (fix32): the payload keeps the shipped drawing's own
    # numbers — ring-derived areas, emitted totals, per-edge
    # classes — because the veto judges trust, and a payload
    # describing two drawings at once (the drawing's rings with
    # the fitted path's numbers) fails the certifier on defects
    # the fallback itself manufactured. The fitted areas remain
    # recorded per facet as area_sqft_fitted.
    real_quality = svc._drawing_quality

    def condemning(facets, to_local, points, fitted, step_from_index=None):
        quality = real_quality(facets, to_local, points, fitted, step_from_index)
        if quality is not None:
            quality = dict(
                quality,
                seam_chains=7,
                seam_chains_over_gate=5,
                seam_mean_worst_m=2.013,
                seam_max_worst_m=2.622,
            )
        return quality

    monkeypatch.setattr(svc, "_drawing_quality", condemning)
    facets, edges, ready, gutters, quality = _run()
    assert ready is False
    assert quality is not None
    assert quality["readiness_veto"]
    assert all(facet["area_source"] == "emitted_ring" for facet in facets)
    assert all("area_sqft_fitted" in facet for facet in facets)
    assert all("edge_classes" in facet for facet in facets)
    # The shipped totals are the emitted totals measured on the
    # shipped rings, and the gutters reconcile against the
    # shipped eave.
    assert edges is not None and edges["step"] == 0.0 and edges["wall"] == 0.0
    if gutters is not None:
        assert gutters["shipped_eave_lf"] == edges["eave"]

"""Seam-scorer pairing (N4, pro-comparison-fix round 2).

The drawing-quality scorer paired chains with plane-intersection
lines two wrong ways, both proven on the round-1 stored payloads:

- NW60's scout-extended section is a LOWER roof section: at the
  junction vertices its planes sit ~1.09 m below the main slope's
  plane (the stored rings' own z values disagree by that much at
  the shared vertices). Its 0.69 m junction chain was attributed
  to facets 2~4 and scored as a "ridge" against an intersection
  line 16.4 m away — seam_mean_worst_m 16.428 — because the
  production step signature's slope-family cap (|Δgradient| <=
  0.05, calibrated for the totals classifier) rejected the pair
  at 0.066: the lower section is steeper than the main slope.
  A border whose planes stay offset along its whole length, with
  the intersection line metres from every sample, is a step/wall
  junction at any pitch difference; the scorer now tests that
  directly (the signature's geometric core, cap off). The 0.30 m
  gate and the deviation math are untouched, and a border the
  planes DO meet near (an offset ridge) still fails the test.

- Seams drawn as near-coincident double traces (each facet's ring
  traces its own edge a hairline apart) were attributed SINGLETON
  pairs by _boundary_chains' segment-midpoint probes — each
  trace's midpoint probes land in its own facet on both sides —
  and silently never scored (Maria's facet 0~2 border: traces of
  5.35 m / 5.46 m, majority-adjacent to facets 0 and 2 along
  ~100% of their length, dev ~0.005 once scored). The scorer now
  resolves a chain's pair from its length-majority adjacency and
  scores the physical pair when it separates the chain along at
  least 80% of its length. A chain that is a seam along only part
  of its length (Heron's east traces: ~60% seam, ~40% perimeter)
  is NOT re-paired.
"""

import math
import sys
from pathlib import Path

import numpy as np
from pyproj import CRS, Transformer
from shapely.geometry import Polygon
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as svc  # noqa: E402

LAT0, LON0 = 25.98, -80.39
_LOCAL = CRS.from_proj4(
    f"+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +datum=WGS84 +units=m +no_defs"
)
TO_LOCAL = Transformer.from_crs("EPSG:4326", _LOCAL, always_xy=True)
FROM_LOCAL = Transformer.from_crs(_LOCAL, "EPSG:4326", always_xy=True)


def _facet(fid, ring_xy, plane):
    a, b, c = plane
    ring = []
    for x, y in ring_xy:
        lon, lat = FROM_LOCAL.transform(x, y)
        ring.append([round(lat, 7), round(lon, 7), round(a * x + b * y + c, 3)])
    ring.append(ring[0])
    return {
        "id": fid,
        "point_count": 500,
        "fit_rmse_m": 0.02,
        "pitch_degrees": round(math.degrees(math.atan(math.hypot(a, b))), 2),
        "pitch_rise_per_12": 5.4,
        "azimuth_degrees": 90.0,
        "area_sqft": 1000.0,
        "squares": 10.0,
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(plane)},
        "boundary_latlon": ring,
    }


def _polygons(facets):
    polys = []
    for facet in facets:
        ring = [
            TO_LOCAL.transform(lon, lat)
            for lat, lon, _e in facet["boundary_latlon"][:-1]
        ]
        polys.append(Polygon(ring))
    return polys


# --- The NW60 shape: a lower, steeper section abutting the main
# slopes. Main west plane A and main east plane C meet cleanly
# along x = 0. Lower section B (steeper, same azimuth family,
# ~1.1 m below both mains along the whole junction) tiles the
# north strip. |Δgradient| A~B is 0.07 — over the production step
# cap of 0.05, exactly NW60's failure (0.066).
PLANE_A = (0.25, 0.0, 10.0)
PLANE_B = (0.32, 0.0, 8.9)
PLANE_C = (-0.04, 0.0, 10.0)


def _nw60_shape():
    west = _facet(
        "facet-1",
        [(-8.0, -6.0), (0.0, -6.0), (0.0, 5.5), (-8.0, 5.5)],
        PLANE_A,
    )
    lower = _facet(
        "facet-2",
        [(-8.0, 5.5), (0.0, 5.5), (0.0, 9.0), (-8.0, 9.0)],
        PLANE_B,
    )
    east = _facet(
        "facet-3",
        [(0.0, -6.0), (8.0, -6.0), (8.0, 9.0), (0.0, 9.0), (0.0, 5.5)],
        PLANE_C,
    )
    return [west, lower, east]


def test_disowned_junction_is_a_step_not_a_seam():
    facets = _nw60_shape()
    polys = _polygons(facets)
    # The production signature (slope-family cap on) does NOT own
    # this pair — that rejection is the artefact's mechanism.
    assert not svc._pair_step_signature(
        polys[0], PLANE_A, polys[1], PLANE_B
    )
    # The geometric core (offset at every border sample, line at
    # least 3 m from every sample) owns it at any pitch difference.
    assert svc._pair_step_signature(
        polys[0], PLANE_A, polys[1], PLANE_B, slope_family_cap=None
    )
    assert svc._pair_step_signature(
        polys[1], PLANE_B, polys[2], PLANE_C, slope_family_cap=None
    )
    # The phantom the old scorer reported: the A~B junction chain
    # sits ~16 m from the A~B intersection line.
    line = svc._plane_intersection_line(PLANE_A, PLANE_B)
    la, lb, lc = line
    dev = abs(la * -4.0 + lb * 5.5 + lc) / math.hypot(la, lb)
    assert dev > 10.0
    # Scored: only the true A~C ridge is a seam; both junction
    # borders are step chains; nothing is over the gate.
    quality = svc._drawing_quality(facets, TO_LOCAL, None, 3)
    assert quality is not None
    assert quality["seam_step_chains"] == 2
    assert quality["seam_chains"] == 1
    assert quality["seam_chains_over_gate"] == 0
    assert quality["seam_mean_worst_m"] <= 0.05
    assert quality["seam_worst_pair"] == [1, 3]


def test_offset_ridge_still_fails_the_step_test():
    # A genuinely misplaced seam must not be excused: two planes
    # meeting along x = 0 with the border drawn at x = 1.2 — the
    # offset is material along the border, but the intersection
    # line is only 1.2 m away, so the disowned-border test fails
    # and the seam is scored (and vetoes) as before.
    plane_l = (-0.45, 0.0, 6.0)
    plane_r = (0.45, 0.0, 6.0)
    left = Polygon([(-10.0, -6.0), (1.2, -6.0), (1.2, 6.0), (-10.0, 6.0)])
    right = Polygon([(1.2, -6.0), (10.0, -6.0), (10.0, 6.0), (1.2, 6.0)])
    assert not svc._pair_step_signature(
        left, plane_l, right, plane_r, slope_family_cap=None
    )
    facets = [
        _facet("facet-1", list(left.exterior.coords)[:-1], plane_l),
        _facet("facet-2", list(right.exterior.coords)[:-1], plane_r),
    ]
    quality = svc._drawing_quality(facets, TO_LOCAL, None, 2)
    assert quality is not None
    assert quality["seam_chains"] == 1
    assert quality["seam_chains_over_gate"] == 1
    assert quality["seam_mean_worst_m"] > 1.0


# --- The double-trace shape: the two facets' rings trace the
# shared border a hairline apart — the right facet's ring dips
# 2.2 cm into the left facet's strip over a short stretch (an
# overlap sliver), so that stretch of the border exists twice:
# the left facet's own edge at x = 0 and the right facet's dip
# just west of it. At the dip segments' midpoints both 1 cm
# probes land in the left facet (it covers the sliver, and it is
# first in the label order), so the graph attributes the dip
# chain a SINGLETON pair; along the chain's whole length the
# physical pairing is the two facets.
PLANE_L = (-0.45, 0.0, 6.0)
PLANE_R = (0.45, 0.0, 6.0)


def _double_trace_shape():
    left = _facet(
        "facet-1",
        [(-10.0, -6.0), (0.0, -6.0), (0.0, 6.0), (-10.0, 6.0)],
        PLANE_L,
    )
    right = _facet(
        "facet-2",
        [
            (0.0, -6.0), (0.0, -1.0), (-0.022, 0.0), (0.0, 1.0),
            (0.0, 6.0), (10.0, 6.0), (10.0, -6.0),
        ],
        PLANE_R,
    )
    return [left, right]


def test_double_trace_seam_is_recovered_by_majority_pairing():
    facets = _double_trace_shape()
    polys = _polygons(facets)
    outline = unary_union(polys)
    graph = svc._boundary_chains(polys, outline)
    # Reproduction: the right facet's dip trace of the border
    # is attributed a singleton pair by the midpoint probes.
    bowed_trace = None
    for chain in graph["chains"]:
        verts = [tuple(v) for v in chain["verts"]]
        if len(chain["pair"]) == 1 and min(v[0] for v in verts) < -0.005:
            bowed_trace = verts
    assert bowed_trace is not None
    # The length-majority adjacency resolves the physical pair.
    pair, share = svc._chain_majority_pair(bowed_trace, polys, outline)
    assert pair == frozenset({0, 1})
    assert share >= svc._DRAWING_QUALITY_PAIR_MAJORITY_MIN
    # Scored: the border's traces are measured against the
    # planes' line (x = 0) and sit essentially on it — before the
    # fix the dip chain was invisible to the scorer.
    quality = svc._drawing_quality(facets, TO_LOCAL, None, 2)
    assert quality is not None
    assert quality["seam_chains"] >= 2
    assert quality["seam_chains_over_gate"] == 0
    assert quality["seam_mean_worst_m"] <= 0.05


def test_part_seam_part_perimeter_chain_is_not_repaired():
    # A chain that separates a facet pair along only part of its
    # length (the rest is perimeter) must keep the graph's
    # attribution: the majority share stays under the threshold.
    facets = _double_trace_shape()
    polys = _polygons(facets)
    outline = unary_union(polys)
    # A synthetic chain: half along the double-traced border
    # (x = 0), half along the south perimeter (y = -6).
    verts = [(0.0, -3.0), (0.0, 0.0), (0.0, -3.0), (3.0, -6.0), (6.0, -6.0)]
    pair, share = svc._chain_majority_pair(verts, polys, outline)
    assert not (
        len(pair) == 2
        and -1 not in pair
        and share >= svc._DRAWING_QUALITY_PAIR_MAJORITY_MIN
    )

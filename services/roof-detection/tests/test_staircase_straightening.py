"""D2: raster-staircase seam chains must ship as straight segments.

The DSM labelling polygonizes its label raster (_lab_polygonize), so
a seam between two facets arrives at emission as an axis-aligned
staircase on the raster's cell grid. The shipped evidence (pro
comparison 2026-12-08, defect D2): Francisco's facets 4/5 share an
18-vertex chain of 0.39 m grid steps classed as 15+ consecutive hip
micro-segments; Heron's facets 1/3 share a 27-vertex chain of 0.50 m
grid steps. The Douglas-Peucker pass (_simplify_tiling_chains,
tol 0.30 m) cannot collapse them — a staircase corner sits up to a
cell diagonal (~0.55-0.71 m) off the crease it traces, beyond the
tolerance — and the surgery's straightening, when it is refused or
vetoed upstream, has no fallback at the emission gate.

The emission straightener (_straighten_staircase_chains) recognises
the polygonize signature (axis-aligned segments whose lengths are
multiples of one DSM cell), verifies the trace against a TLS line
through its own vertices — the trace IS the point cloud's
residual-crossing border, so the fit is crease evidence, not the
pair's plane-intersection line — and ships one straight segment per
verified piece on the shared graph. A genuine bend (a corner where
the trace's trend changes) keeps its vertex; a SEAM chain without
the raster signature is never touched. Stage C (fix22) extends the
pass to PERIMETER chains: a perimeter staircase straightens under
the same discipline, and a non-staircase perimeter trace is fitted
under the emission simplification tolerance as its band (the
footprint-derived outlines carry micro-deflection vertices rather
than a cell grid), with bends still protected by the split
recursion.

Synthetic geometry only; the validation houses are covered by the
replay gate.
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from shapely.geometry import Polygon
from shapely.ops import unary_union

from main import (
    _boundary_chains,
    _condition_tiling_for_emission,
    _straighten_staircase_chains,
)


def _raster_trace(x0, y0, x1, y1, cell):
    """The polygonize trace of the straight line (x0, y0)-(x1, y1) on
    a `cell` grid, with (y1 - y0) and (x1 - x0) whole numbers of
    cells: walk east in cell steps along the top of the cells the
    lower label owns, stepping north when the line crosses into the
    next row — vertices on grid corners, segments axis-aligned,
    lengths whole cells (or whole-cell runs), and the step corners
    up to a cell off the line (the shipped traces' signature)."""
    verts = [(x0, y0)]
    steps = int(round((x1 - x0) / cell))
    y = y0
    for k in range(1, steps + 1):
        x = x0 + k * cell
        verts.append((x, y))
        y_line = y0 + (y1 - y0) * (x - x0) / (x1 - x0)
        y_next = y0 + math.ceil((y_line - y0) / cell - 1e-9) * cell
        if y_next != y:
            y = y_next
            verts.append((x, y))
    if verts[-1] != (x1, y1):
        verts.append((x1, y1))
    return verts


def _seam_chain(polygons, outline):
    graph = _boundary_chains(polygons, outline)
    seams = [
        c for c in graph["chains"]
        if len(c["pair"]) == 2 and -1 not in c["pair"]
    ]
    assert len(seams) == 1
    return seams[0]


def _line_deviation(point, a, b):
    (x0, y0), (x1, y1) = a, b
    chord = math.hypot(x1 - x0, y1 - y0)
    return abs((x1 - x0) * (point[1] - y0) - (y1 - y0) * (point[0] - x0)) / chord


def _heron_like_tiling():
    """Two facets in a 24x12 outline split by a 0.50 m-cell staircase
    tracing the straight shallow line (0, 3) -> (24, 6.5): corners
    sit ~0.5 m off the line — beyond the DP tolerance, exactly the
    Heron 1~3 signature."""
    seam = _raster_trace(0.0, 3.0, 24.0, 6.5, 0.5)
    outline = Polygon([(0, 0), (24, 0), (24, 12), (0, 12)])
    below = Polygon([(0, 0), (24, 0), (24, 6.5)] + seam[::-1][1:])
    above = Polygon(seam + [(24, 12), (0, 12)])
    return outline, [below, above], seam, (0.0, 3.0), (24.0, 6.5)


def test_staircase_seam_ships_as_one_straight_segment():
    outline, tiling, seam, a, b = _heron_like_tiling()
    assert len(seam) >= 20  # the fixture really is a vertex flood
    conditioned = _condition_tiling_for_emission(tiling)
    assert conditioned is not None
    # The tiling stays exact and the areas hold.
    assert conditioned[0].intersection(conditioned[1]).area < 1e-6
    assert abs(unary_union(conditioned).area - outline.area) < 1e-6
    for original, shipped in zip(tiling, conditioned):
        # The fixture's teeth are one-sided (the trace hugs the
        # line's upper cells), so the straight segment transfers
        # the tooth area between the facets; real residual traces
        # alternate sides and the shift largely cancels (the same
        # 5%-band reasoning as test_ring_simplify's staircase).
        assert shipped.area == pytest.approx(original.area, rel=0.06)
    chain = _seam_chain(conditioned, outline)
    verts = chain["verts"]
    # One straight segment between the chain's own junctions.
    assert len(verts) == 2
    assert verts[0] in (a, b) and verts[-1] in (a, b)
    # ...and it lies on the crease the staircase traced: the shipped
    # segment's endpoints are on the generating line and no point of
    # the segment strays from it (it IS the line between them).
    for v in verts:
        assert _line_deviation(v, a, b) < 0.05


def test_francisco_like_hook_keeps_its_corner_but_loses_the_stairs():
    """A staircase body preceded by a short hook at the junction
    (Francisco 4~5: the trace dives ~1 m before joining the trend).
    The body collapses to one segment; the hook corner — geometry
    the trace genuinely turns at — is kept."""
    body = _raster_trace(2.0, 2.0, 24.0, 10.4, 0.4)
    hook = [(0.0, 3.0), (0.2, 2.0), (2.0, 2.0)]
    seam = hook + body[1:]
    outline = Polygon([(0, 0), (24, 0), (24, 14), (0, 14)])
    below = Polygon([(0, 0), (24, 0), (24, 10.4)] + seam[::-1][1:])
    above = Polygon(seam + [(24, 14), (0, 14)])
    tiling = [below, above]
    conditioned = _condition_tiling_for_emission(tiling)
    assert conditioned is not None
    assert conditioned[0].intersection(conditioned[1]).area < 1e-6
    assert abs(unary_union(conditioned).area - outline.area) < 1e-6
    chain = _seam_chain(conditioned, outline)
    verts = chain["verts"]
    # 18+ staircase vertices collapse to a few segments, and the
    # seam still turns onto the trend at the hook's end (2, 2)
    # rather than running one chord from the junction to the far
    # end. (The hook's inner sub-corner at (0.2, 2) stands 0.8 m
    # off its chord — inside the 1.25 m chord deviation the
    # surgery's own straightening accepts — so it may straighten;
    # what must survive is the turn onto the trend.)
    assert len(verts) <= 5
    assert any(
        math.hypot(v[0] - 2.0, v[1] - 2.0) < 0.7 for v in verts
    )
    # The straightened body lies on the trend the staircase traced.
    body_line_a, body_line_b = (2.0, 2.0), (24.0, 10.4)
    straight = [
        v for v in verts
        if _line_deviation(v, body_line_a, body_line_b) < 0.85
    ]
    assert len(straight) >= 2


def test_bent_staircase_keeps_its_bend():
    """Two staircase runs on different trends meeting at a real
    corner: the corner vertex survives and each side ships straight."""
    leg1 = _raster_trace(0.0, 2.0, 10.0, 6.5, 0.5)
    leg2 = _raster_trace(10.0, 6.5, 22.0, 7.0, 0.5)
    seam = leg1 + leg2[1:]
    corner = (10.0, 6.5)
    outline = Polygon([(0, 0), (22, 0), (22, 10), (0, 10)])
    below = Polygon([(0, 0), (22, 0), (22, 7.0)] + seam[::-1][1:])
    above = Polygon(seam + [(22, 10), (0, 10)])
    tiling = [below, above]
    conditioned = _condition_tiling_for_emission(tiling)
    assert conditioned is not None
    chain = _seam_chain(conditioned, outline)
    verts = chain["verts"]
    assert len(verts) >= 3  # not collapsed to a single chord
    # The corner survives within one cell diagonal: a raster trace
    # only locates its own corner to within a cell, and the split
    # may land on the trace vertex adjacent to the true corner.
    assert any(
        math.hypot(v[0] - corner[0], v[1] - corner[1]) < 0.85
        for v in verts
    )
    # Direction changes materially at the corner.
    def direction(p, q):
        return math.degrees(math.atan2(q[1] - p[1], q[0] - p[0]))
    dirs = [
        direction(verts[i], verts[i + 1]) for i in range(len(verts) - 1)
    ]
    assert max(dirs) - min(dirs) > 15.0


def test_long_segment_bent_seam_is_not_a_staircase():
    """A bent seam of long segments (Heron's 2~3 jog: three segments,
    metres long, a 5 m offset) carries no raster signature — the
    straightener must leave it exactly as drawn; its placement is
    the crease-verification work's problem, not this pass's."""
    seam = [(0.0, 6.0), (4.0, 7.8), (19.0, 8.3), (24.0, 3.0)]
    outline = Polygon([(0, 0), (24, 0), (24, 12), (0, 12)])
    below = Polygon([(0, 0), (24, 0), (24, 3.0)] + seam[::-1][1:])
    above = Polygon(seam + [(24, 12), (0, 12)])
    tiling = [below, above]
    chains = [
        {
            "verts": list(seam),
            "pair": frozenset({0, 1}),
            "snap": False,
            "hausdorff": 0.0,
        }
    ]
    assert _straighten_staircase_chains(chains) is False
    assert chains[0]["verts"] == seam
    conditioned = _condition_tiling_for_emission(tiling)
    assert conditioned is not None
    chain = _seam_chain(conditioned, outline)
    assert len(chain["verts"]) == len(seam)


def test_straightener_unit_collapses_and_verifies():
    seam = _raster_trace(0.0, 3.0, 24.0, 6.5, 0.5)
    chains = [
        {
            "verts": list(seam),
            "pair": frozenset({0, 1}),
            "snap": False,
            "hausdorff": 0.0,
        }
    ]
    assert _straighten_staircase_chains(chains) is True
    verts = chains[0]["verts"]
    assert len(verts) == 2
    # Verified against the crease: both endpoints on the traced line.
    for v in verts:
        assert _line_deviation(v, (0.0, 3.0), (24.0, 6.5)) < 0.05


def test_perimeter_staircase_is_straightened():
    """Stage C (fix22) supersedes the seam-only doctrine: Fredy's
    visual verdict on the Stage B Weston side-by-side was that the
    tiling OUTLINES read wiggly — the perimeter carries the same
    raster staircase as the seams (Weston's shipped rings: 16-28
    vertices per facet). A perimeter chain (pair contains -1) with
    the polygonize signature now straightens under the same TLS
    trend + band discipline as a seam chain, junctions pinned."""
    seam = _raster_trace(0.0, 3.0, 24.0, 6.5, 0.5)
    chains = [
        {
            "verts": list(seam),
            "pair": frozenset({-1, 0}),
            "snap": False,
            "hausdorff": 0.0,
        }
    ]
    assert _straighten_staircase_chains(chains) is True
    verts = chains[0]["verts"]
    assert verts[0] == seam[0] and verts[-1] == seam[-1]
    assert len(verts) <= 3
    for v in verts[1:-1]:
        assert _line_deviation(v, seam[0], seam[-1]) <= 0.30 + 1e-9


def test_perimeter_genuine_bend_is_kept():
    """A perimeter chain with a genuine corner (two straight runs
    meeting at a right angle) keeps its corner vertex: the split
    recursion protects bends the trend fit cannot carry."""
    verts = (
        [(float(x), 0.0) for x in range(0, 12, 2)]
        + [(10.0, float(y)) for y in range(2, 12, 2)]
    )
    chains = [
        {
            "verts": list(verts),
            "pair": frozenset({-1, 0}),
            "snap": False,
            "hausdorff": 0.0,
        }
    ]
    _straighten_staircase_chains(chains)
    assert (10.0, 0.0) in chains[0]["verts"]

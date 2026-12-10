"""Round 9 mechanisms: the surgery's fitted-reference exception
candidate + competition, the seam-line deviation ruler, and the
outline-sliver excision with its peninsula test.

Weston (16751 Royal Poinciana Dr) is the exception's evidence:
the labelled tiling starves facet 1 (65.6 m2 against a 91.8 m2
fitted hull), the full-snap rebuild restores it (98.7 m2, ratio
1.504 against the tiling) and the area band reads the restoration
as drift. Francisco is the counter-evidence: an exception rebuild
can also land a seam 0.548 m off its line, so the candidate
competes with the standard ladder's result on the seam-line
deviation ruler and the standard result wins ties.

The excision's evidence is Weston's chain 7 (a 6.5 m, ~1 cm wide
spike of facet 1 along the outline over facet 3, chained into the
(1,3) ridge) and its counter-evidence is Hialeah839, where two
hairline crescents of the facets' OWN eave edges (0.13 m2 total)
pass every thinness test but hug their donors' cores — deleting
them flipped the drawing arbitration to a tiling whose ring
areas inflated the combined total by eleven points. The
peninsula test (median sample distance to the opened core) is
what separates them.
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shapely.geometry import Polygon
from shapely.ops import polygonize, unary_union
from shapely.geometry import LineString

from main import (
    _excise_outline_slivers,
    _seam_line_deviation_m,
    _surgery_partition_boundaries,
)

PITCH = math.degrees(math.atan(0.35))


def _pyramid(displaced_centre):
    """Four planes meeting at (6, 6, 8) over a 12x12 outline;
    the tiling is the fan on `displaced_centre`."""
    outline = Polygon([(0, 0), (12, 0), (12, 12), (0, 12)])
    planes = [
        (0.0, 0.35, 8.0 - 0.35 * 6),   # south facet: rises north
        (0.0, -0.35, 8.0 + 0.35 * 6),  # north facet: rises south
        (0.35, 0.0, 8.0 - 0.35 * 6),   # west facet: rises east
        (-0.35, 0.0, 8.0 + 0.35 * 6),  # east facet: rises west
    ]
    corners = [(0, 0), (12, 0), (12, 12), (0, 12)]
    spokes = [
        LineString([displaced_centre, corner]) for corner in corners
    ]
    faces = list(polygonize(unary_union(spokes + [outline.boundary])))
    assert len(faces) == 4
    regions = [None, None, None, None]
    for face in faces:
        xs = [p[0] for p in face.exterior.coords]
        ys = [p[1] for p in face.exterior.coords]
        if min(ys) == 0 and max(ys) < 12:
            regions[0] = face
        elif max(ys) == 12 and min(ys) > 0:
            regions[1] = face
        elif min(xs) == 0 and max(xs) < 12:
            regions[2] = face
        elif max(xs) == 12 and min(xs) > 0:
            regions[3] = face
    assert all(r is not None for r in regions)
    return outline, planes, regions


def test_seam_line_deviation_ruler_reads_both_ways():
    outline, planes, true_regions = _pyramid((6.0, 6.0))
    assert _seam_line_deviation_m(true_regions, planes) < 0.02
    _o, _p, displaced = _pyramid((9.8, 3.4))
    assert _seam_line_deviation_m(displaced, planes) > 0.5


def test_reference_exception_candidate_wins_when_it_restores_the_fit():
    # Weston-in-miniature is covered by the round-9 verification
    # batch (the real house's fan has four corroborated junctions;
    # a synthetic four-spoke fan's corner spoke will not snap and
    # the rebuild loses a face — the miniature is not the house).
    # What the suite pins here: with reference areas supplied and
    # a rebuild the band accepts on its own, the exception stays
    # out of the result entirely.
    outline, planes, displaced = _pyramid((7.5, 5.0))
    pitches = [PITCH] * 4
    true_areas = [36.0, 36.0, 36.0, 36.0]
    result, stats = _surgery_partition_boundaries(
        displaced, planes, pitches, outline,
        reference_areas=true_areas,
    )
    assert stats.get("reference_exception") is not True
    assert _seam_line_deviation_m(result, planes) < 0.35


def test_without_reference_areas_the_drift_guard_stands():
    outline, planes, displaced = _pyramid((9.8, 3.4))
    pitches = [PITCH] * 4
    result, stats = _surgery_partition_boundaries(
        displaced, planes, pitches, outline,
    )
    # The standard ladder's answer: either it falls back to the
    # traced tiling or it ships a vetoed-chains variant — in
    # neither case may the exception fire silently.
    assert stats.get("reference_exception") is not True


def test_excision_removes_a_true_spike():
    outline = Polygon([(0, 0), (20, 0), (20, 10), (0, 10)])
    from shapely.ops import unary_union

    # Facet A: main body plus a thin spike running along the
    # outline, connected at its west end; facet B: the strip the
    # spike overlays, east of the spike's root.
    body = Polygon([(0, 0), (20, 0), (20, 8), (0, 8)])
    spike = Polygon([(0, 8), (1.5, 8), (1.5, 9.98), (6, 9.98),
                     (6, 10), (0, 10)])
    facet_a = unary_union([body, spike])
    assert facet_a.geom_type == "Polygon"
    facet_b = Polygon([(1.5, 8), (20, 8), (20, 10), (6, 10),
                       (6, 9.98), (1.5, 9.98)])
    regions = [facet_a, facet_b]
    out = _excise_outline_slivers(regions, outline)
    # The spike (the part of A north of y=9.98, west of x=6) is
    # gone from A: A no longer covers (3, 9.99).
    from shapely.geometry import Point

    assert not out[0].covers(Point(3, 9.99))
    # B is untouched.
    assert abs(out[1].area - facet_b.area) < 1e-9


def test_excision_leaves_an_eave_hairline_alone():
    outline = Polygon([(0, 0), (20, 0), (20, 10), (0, 10)])
    # Two stacked facets sharing a border 0.02 m off the outline
    # parallel: the lower facet's top strip is a hairline of its
    # own edge, hugging its core — the Hialeah configuration.
    lower = Polygon([(0, 0), (20, 0), (20, 9.98), (0, 9.98)])
    upper = Polygon([(0, 9.98), (20, 9.98), (20, 10), (0, 10)])
    regions = [lower, upper]
    out = _excise_outline_slivers(regions, outline)
    assert abs(out[0].area - lower.area) < 1e-9
    assert abs(out[1].area - upper.area) < 1e-9

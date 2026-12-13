"""Phase 5g mechanism: surgery faces are owned by largest overlap.

The boundary surgery rebuilds a tiling's faces with polygonize,
then must decide which facet each rebuilt face belongs to. The
pre-5g rule used the tiling region containing the face's
representative point. A rebuilt face can straddle several tiling
regions, and a hair-thin sliver face along an eave whose
representative point lands in a neighbour's thin tiling strip
hands the whole face — and a long phantom border along the
eave — to the wrong facet (Maria: a 0.29 m2 sliver, 83% over
facet 1's territory, owned by facet 4, drawing a 9.1 m phantom
1~4 valley; diagnosed in Phase 5f, results-phase5f/summary.md
Workstream 2). Phase 5g assigns each face to the tiling region
covering its largest share; the representative point survives
as the fallback for a face no region overlaps. Owner-approved
2026-11-28 at the documented eave/rake share cost.

The synthetic test builds Maria's topology in miniature: a
facet whose tiling region is a body plus a detached thin strip
along the top edge (a wide tab at the west, hair-thin east of
it), over a second facet's territory. The strip pair's plane
line sits below the strip's trace, so the snap cuts one
triangular face off along the top edge: most of it lies over
the second facet, but its representative point sits in the
strip's tab. The fixture tests pin the shipped effect on the
two validation houses whose drawings the fix changes.
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely import wkb
from shapely.geometry import MultiPolygon, Point, Polygon
from shapely.ops import unary_union

from main import _drawing_partition, _surgery_partition_boundaries

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "dsm_labelling"


def _strip_roof():
    """Three facets tiling a 30x12 m outline.

    Facet 2's region is a 3.5x3 m body at the south edge plus a
    detached strip along the top edge — a 1.1 m tab at the west
    (x 14..19) running hair-thin (0.06 m) east to x=28 — over
    facet 1's territory. Facet 0 is the west block. The 1~2
    plane line runs from (14, 10.2) to (28, 12), below the
    strip's trace, so the strip chain snaps to it and cuts a
    single triangular face off along the top edge.
    """
    outline = Polygon([(0, 0), (30, 0), (30, 12), (0, 12)])
    facet0 = Polygon([(0, 0), (14, 0), (14, 12), (0, 12)])
    facet1 = Polygon([
        (14, 0), (23.5, 0), (23.5, 3), (27, 3), (27, 0), (30, 0),
        (30, 12), (28, 12), (28, 11.94), (19, 11.94), (19, 10.9),
        (14, 10.9),
    ])
    strip = Polygon([
        (14, 10.9), (19, 10.9), (19, 11.94), (28, 11.94), (28, 12),
        (14, 12),
    ])
    body = Polygon([(23.5, 0), (27, 0), (27, 3), (23.5, 3)])
    facet2 = MultiPolygon([strip, body])
    planes = [(0.3, 0.0, 0.0), (0.1, 0.0, 2.8), (0.064, 0.28, 0.448)]
    pitches = [
        math.degrees(math.atan(math.hypot(a, b))) for a, b, _ in planes
    ]
    return outline, [facet0, facet1, facet2], planes, pitches, strip


def test_face_goes_to_its_largest_overlap_not_its_representative_point():
    outline, partition, planes, pitches, strip = _strip_roof()
    # The premise, on the face the snap cuts off (the triangle
    # between the pair's plane line and the top edge): its
    # representative point sits in facet 2's strip tab, while
    # most of its area lies over facet 1.
    face = Polygon([(14, 10.2), (28, 12), (14, 12)])
    assert strip.contains(face.representative_point())
    assert face.intersection(partition[1]).area > \
        face.intersection(partition[2]).area

    result, stats = _surgery_partition_boundaries(
        partition, planes, pitches, outline, simplify_tol_m=0.0
    )
    assert "fallback_reason" not in stats
    # The tiling stays exact.
    union = unary_union(result)
    assert abs(union.area - outline.area) < 1e-6
    for i in range(3):
        for j in range(i + 1, 3):
            assert result[i].intersection(result[j]).area < 1e-9
    # The cut-off face belongs to facet 1, the region it mostly
    # overlaps — under the representative-point rule it shipped
    # as facet 2's, a phantom strip along the top edge.
    assert result[1].covers(Point(16, 11.0))
    assert not result[2].covers(Point(16, 11.0))
    # Facet 2 keeps its own body: under the old rule the body
    # was evicted to facet 1 by the multipart resolution (the
    # sliver was facet 2's largest part), so facet 2 shipped as
    # exactly the phantom sliver.
    assert result[2].covers(Point(25.25, 1.5))
    assert result[2].area == pytest.approx(10.5, abs=0.1)
    # Areas updated for the Phase 5j junction-first snap
    # (pro-comparison fix round 4): the 0~2 chain's top foot sits
    # 1.38 m off the pair's plane line — just outside the classic
    # 1.25 m gate — but its junctions corroborate (the 0/1/2
    # triple point is plane-determined and the line meets the
    # top edge 2.14 m east of the traced foot at zero residual),
    # so the chain snaps to the line and the triangle west of it
    # ships as facet 0's. Pre-5j pins were facet 1 = 181.5,
    # facet 0 = 168.0.
    assert result[1].area == pytest.approx(179.6, abs=0.1)
    assert result[0].area == pytest.approx(169.9, abs=0.1)


def _replay(slug: str):
    fixture = json.loads((FIXTURES / f"{slug}.json").read_text())
    capture = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in capture["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(capture["footprint_wkb"]))
    totals: dict = {}
    extension: dict = {}
    _result, fully = _drawing_partition(
        fitted,
        [tuple(m) for m in capture["plane_models"]],
        footprint,
        capture["provider"],
        pitches=capture["pitch_degrees"],
        totals_out=totals,
        points=np.array(capture["points"], dtype=float),
        facet_areas_sqft=capture["facet_area_sqft"],
        extension_out=extension,
    )
    return fully, totals


@pytest.mark.parametrize(
    "slug, valley, eave, rake",
    [
        # The phantom 1~4 valley the sliver drew along Maria's
        # north eave is gone (47.2 pre-fix); what remains is the
        # true border. The eave/rake share movement is the cost
        # the owner approved with the fix. Phase 5h then grew
        # both outlines to the point cloud's measured roof edge:
        # Maria's totals moved again (all toward her pro split),
        # Ave148's valley fell and its rake rose with the grown
        # perimeter — the pins below are the Phase 5h values.
        # Ave148 re-pinned 2026-12-09 for crease-verified seam
        # placement (D6 correction half): the 0-3 / 2-3 chains
        # are corrected onto the point-cloud crease under the
        # dual-ruler acceptance (valley 45.6 -> 45.7, eave
        # 73.9 -> 73.6, rake 108.4 -> 107.1 on this harness's
        # rounding). Maria's chains offer no acceptable move
        # and her pins are unchanged.
        ("maria", 17.5, 190.5, 1.1),
        # Ave148 re-pinned 2026-12-13 (Stage AL): the values
        # above were the HOLD-era drawing's. Stage Q's
        # hole-aware surgery moved the lab totals base, and
        # Stage AB's Phase 5e HOLD LIFT (owner ruling
        # 2026-12-12) admitted Ave148's step facet, re-dealing
        # the drawing — valley 45.7 -> 58.4, eave 73.6 ->
        # 47.9, rake 107.1 -> 126.8. The phantom-seam
        # mechanism this file pins is unchanged (the synthetic
        # test above and Maria's params carry it); only the
        # Ave148 drawing the totals are read from moved.
        ("ave148", 58.4, 47.9, 126.8),
    ],
)
def test_phantom_seam_removed_on_validation_houses(
    slug, valley, eave, rake
):
    fully, totals = _replay(slug)
    assert fully is True
    assert totals["valley"] == pytest.approx(valley, abs=1.0)
    assert totals["eave"] == pytest.approx(eave, abs=1.0)
    assert totals["rake"] == pytest.approx(rake, abs=1.0)

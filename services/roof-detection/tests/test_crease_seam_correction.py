"""Crease-verified seam placement (D6 correction half): the pass
repositions a drawn seam onto the residual-crossing locus of the
actual points — where the surface stops supporting one plane and
starts supporting the other — and abstains wherever that evidence
is absent, ambiguous, or owned by a third plane.

Synthetic roof: two planes meeting at the vertical crease x = 0
(plane A: z = 0.3x + 10 for x <= 0; plane B: z = -0.3x + 10 for
x >= 0), tiled by two rectangles whose drawn seam sits at x = +0.8
instead of on the crease. Points are sampled on the TRUE surface,
so the evidence says the seam belongs at x = 0.
"""
import math
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as svc  # noqa: E402

PLANE_A = (0.3, 0.0, 10.0)   # rises toward +x, owns the west side
PLANE_B = (-0.3, 0.0, 10.0)  # rises toward -x, owns the east side
PITCH = math.degrees(math.atan(0.3))


def _points_on_true_surface(seed=7, step=0.35):
    rng = np.random.default_rng(seed)
    pts = []
    for x in np.arange(-5.0, 5.0, step):
        for y in np.arange(-4.0, 4.0, step):
            plane = PLANE_A if x <= 0 else PLANE_B
            z = plane[0] * x + plane[1] * y + plane[2]
            pts.append((x + rng.normal(0, 0.02), y + rng.normal(0, 0.02),
                        z + rng.normal(0, 0.01)))
    return np.array(pts)


def _tiling(seam_x):
    west = Polygon([(-5, -4), (seam_x, -4), (seam_x, 4), (-5, 4)])
    east = Polygon([(seam_x, -4), (5, -4), (5, 4), (seam_x, 4)])
    outline = Polygon([(-5, -4), (5, -4), (5, 4), (-5, 4)])
    return [west, east], outline


def _seam_x_range(polygons):
    """x-extent of the shared border between the two polygons."""
    shared = polygons[0].boundary.intersection(polygons[1].boundary)
    xs = []
    if not shared.is_empty:
        parts = (
            list(shared.geoms)
            if hasattr(shared, "geoms")
            else [shared]
        )
        for part in parts:
            xs.extend(c[0] for c in part.coords)
    return (min(xs), max(xs)) if xs else (None, None)


def test_seam_off_crease_moves_onto_it():
    polygons, outline = _tiling(0.8)
    corrected = svc._crease_correct_seam_tiling(
        polygons, [PLANE_A, PLANE_B], [PITCH, PITCH],
        _points_on_true_surface(), outline,
    )
    lo, hi = _seam_x_range(corrected)
    assert lo is not None
    # Interior of the seam sits on the crease (junctions at the
    # outline corners keep the drawn ends, so judge the middle:
    # the shared border must REACH the crease, not stay at 0.8).
    assert lo < 0.25
    # The tiling stays exact: disjoint, same total area.
    assert corrected[0].intersection(corrected[1]).area < 1e-6
    assert abs(
        corrected[0].area + corrected[1].area - outline.area
    ) < 1e-6


def test_seam_already_on_crease_stays():
    polygons, outline = _tiling(0.0)
    corrected = svc._crease_correct_seam_tiling(
        polygons, [PLANE_A, PLANE_B], [PITCH, PITCH],
        _points_on_true_surface(), outline,
    )
    lo, hi = _seam_x_range(corrected)
    assert lo is not None and abs(lo) < 0.25 and abs(hi) < 0.25


def test_no_crossing_evidence_no_move():
    # Points exist only on plane A's surface across the whole
    # outline: there is no residual crossing to locate, so the
    # drawn seam must stay exactly where it was drawn.
    rng = np.random.default_rng(3)
    pts = []
    for x in np.arange(-5.0, 5.0, 0.35):
        for y in np.arange(-4.0, 4.0, 0.35):
            pts.append((x, y, PLANE_A[0] * x + PLANE_A[2]
                        + rng.normal(0, 0.01)))
    polygons, outline = _tiling(0.8)
    corrected = svc._crease_correct_seam_tiling(
        polygons, [PLANE_A, PLANE_B], [PITCH, PITCH],
        np.array(pts), outline,
    )
    assert corrected[0].equals(polygons[0])
    assert corrected[1].equals(polygons[1])


def test_sw139_exact_seams_are_not_dragged_off_their_lines():
    # Golden-capture pin of the measured defect the dual-ruler
    # acceptance exists for. SW139's drawn seams lie on their
    # planes' intersection lines (worst scored chain 0.013 m from
    # its line), but the support flip sits inside the neighbours —
    # one plane's fit is offset from the surface it names — and
    # the unguarded pass chased the flip: the 3-5 chain went to
    # 0.248 m off its line, facet areas moved ~2 m2, and the
    # shipped eave total swung 25 ft through the rebuild. With
    # the gate's ruler as a veto, every move this capture offers
    # is refused and the partition ships exactly the geometry it
    # shipped without the pass.
    import json
    from pathlib import Path

    from shapely import wkb

    fixture = json.loads(
        (
            Path(__file__).resolve().parent
            / "fixtures"
            / "dsm_labelling"
            / "sw139.json"
        ).read_text()
    )
    cap = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in cap["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(cap["footprint_wkb"]))

    def run(crease):
        original = svc._crease_correct_seam_tiling
        svc._crease_correct_seam_tiling = crease
        try:
            totals: dict = {}
            extension: dict = {}
            result, fully = svc._drawing_partition(
                fitted,
                [tuple(m) for m in cap["plane_models"]],
                footprint,
                cap["provider"],
                pitches=cap["pitch_degrees"],
                totals_out=totals,
                points=np.array(cap["points"], dtype=float),
                facet_areas_sqft=cap["facet_area_sqft"],
                extension_out=extension,
            )
            return result, fully, totals
        finally:
            svc._crease_correct_seam_tiling = original

    off_result, off_fully, off_totals = run(
        lambda polygons, *a, **k: polygons
    )
    assert off_fully is True
    assert off_totals == fixture["expected_totals"]
    on_result, on_fully, on_totals = run(svc._crease_correct_seam_tiling)
    assert on_fully is True
    assert on_totals == off_totals
    assert len(on_result) == len(off_result)
    for got, want in zip(on_result, off_result):
        assert got.equals_exact(want, 1e-9)


def test_no_points_no_move():
    polygons, outline = _tiling(0.8)
    corrected = svc._crease_correct_seam_tiling(
        polygons, [PLANE_A, PLANE_B], [PITCH, PITCH], None, outline,
    )
    assert corrected[0].equals(polygons[0])
    assert corrected[1].equals(polygons[1])

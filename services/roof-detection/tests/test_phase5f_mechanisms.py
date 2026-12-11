"""Phase 5f mechanisms: the split-pass admission budget.

The split pass judges subdivisions of the labelling's unexplained
components in a fixed order and stops after
_LAB_SPLIT_MAX_ACCEPTED acceptances. On the Miramar validation
house the component order starved the budget: a mega-component's
sub-faces took all three slots and a real fourth face — the east
wing's step-parallel slope, whose points fit plane 0's gradient
offset by ~3.4 m at rmse 0.02 — was never judged, even though it
passes every acceptance gate when reached. Phase 5f raises the
budget to 4. The budget only widens the CANDIDATE tiling; the
Phase 5c/5e arbitration still decides what ships, and on Miramar
it still ships the Phase 4 drawing (the wing face is a step facet,
held by the Phase 5e eligibility rule). Both halves of that
contract are pinned here against the golden fixture.
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
from shapely import wkb

import main as svc
from main import (
    _drawing_outline,
    _drawing_partition,
    _dsm_labelling_tiling,
    _lab_plane_angle_deg,
    _pair_step_signature,
    _partition_facets_to_outline,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "dsm_labelling"


def _miramar():
    fixture = json.loads((FIXTURES / "miramar.json").read_text())
    cap = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in cap["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(cap["footprint_wkb"]))
    planes = [tuple(m) for m in cap["plane_models"]]
    outline = _drawing_outline(footprint, fitted, cap["provider"])
    partition = _partition_facets_to_outline(fitted, outline)
    return cap, fitted, footprint, planes, outline, partition


def _wing_index(tiling, n_fitted, plane0):
    """The discovered facet that is plane 0's gradient at a large
    height offset AND borders facet 0 along a real step border —
    the step-parallel wing face — or None. (Another discovered
    face shares plane 0's gradient near the turret but never
    borders facet 0; the border is what makes this one the wing.)"""
    region0 = tiling["regions"][0]
    for di in range(len(tiling["discovered"])):
        idx = n_fitted + di
        p = tiling["planes"][idx]
        if (
            _lab_plane_angle_deg(p, plane0) >= 2.0
            or abs(p[2] - plane0[2]) <= 2.0
        ):
            continue
        region = tiling["regions"][idx]
        shared = region0.boundary.intersection(region.boundary).length
        if shared >= 1.0 and _pair_step_signature(
            region0, plane0, region, p
        ):
            return idx
    return None


def _full_tiling(cap, fitted, planes, outline, partition):
    return _dsm_labelling_tiling(
        fitted,
        planes,
        cap["pitch_degrees"],
        cap["facet_area_sqft"],
        np.array(cap["points"], dtype=float),
        outline,
        partition,
        max_discovered=None,
    )


def test_split_budget_reaches_the_wing_face(monkeypatch):
    cap, fitted, footprint, planes, outline, partition = _miramar()
    tiling = _full_tiling(cap, fitted, planes, outline, partition)
    wing = _wing_index(tiling, len(fitted), planes[0])
    assert wing is not None, (
        "the wing's step-parallel face must be discovered under "
        "the shipped split budget"
    )
    # Its border with facet 0 is a true step border (offset
    # parallel planes): the pair carries the step signature.
    assert _pair_step_signature(
        tiling["regions"][0], planes[0],
        tiling["regions"][wing], tiling["planes"][wing],
    )
    # At the pre-5f budget the same face is never reached.
    monkeypatch.setattr(svc, "_LAB_SPLIT_MAX_ACCEPTED", 3)
    starved = _full_tiling(cap, fitted, planes, outline, partition)
    assert _wing_index(starved, len(fitted), planes[0]) is None


def test_wider_candidate_set_changes_drawing_only_through_adjudicated_routes():
    """The contest invariant (Stage H ruling, 2026-12-11).

    Stage F pinned the old invariant here verbatim — a wider
    candidate set must not change the shipped drawing at all.
    Stage G amended that invariant BY DESIGN: a wider set may
    change the drawing, but ONLY through adjudicated contest wins
    (support-raster currency, >=50% dominance, >=50 uncontested
    votes — see _contest_proposals_against_claims) or grafts onto
    unassigned ground, and never through coverage re-deals, demote
    flips, or scout steering.

    This fixture replay exercises the drawing half of the amended
    contract, the half this level can honestly judge: the shipped
    drawing's facet SET is the fitted set plus the tiling's
    non-held discoveries, and the Phase 5e hold still bars the
    wing step facet from shipping even though the wider tiling
    discovers it. The totals are pinned by the golden fixtures
    (re-pinned for Stage G's segment-aware seam surgery: ridge
    62.3 -> 61.2, hip unchanged at 287.9) — a drawing-mechanism
    change moves totals through those goldens, never through
    this test's facet set."""
    cap, fitted, footprint, planes, outline, partition = _miramar()
    totals: dict = {}
    extension: dict = {}
    result, fully = _drawing_partition(
        fitted,
        planes,
        footprint,
        cap["provider"],
        pitches=cap["pitch_degrees"], totals_out=totals,
        points=np.array(cap["points"], dtype=float),
        facet_areas_sqft=cap["facet_area_sqft"],
        extension_out=extension,
    )
    assert fully
    assert len(extension["discovered"]) == 2
    # The wing IS discovered by the wider tiling (the sibling
    # test proves the discovery) ...
    tiling = _full_tiling(cap, fitted, planes, outline, partition)
    wing = _wing_index(tiling, len(fitted), planes[0])
    assert wing is not None
    # ... but no shipped discovery is the held wing: a shipped
    # facet parallel to facet 0 at a step offset that borders
    # facet 0's shipped polygon with the step signature is the
    # hold's exact target, and the wider set must not smuggle it
    # in — that re-deal vector stays closed.
    for desc in extension["discovered"]:
        plane = tuple(desc["plane"])
        if _lab_plane_angle_deg(plane, planes[0]) >= 2.0:
            continue
        if abs(plane[2] - planes[0][2]) <= 2.0:
            continue
        assert not _pair_step_signature(
            result[0], planes[0], desc["region"], plane
        ), "the held wing step facet shipped through the wider set"
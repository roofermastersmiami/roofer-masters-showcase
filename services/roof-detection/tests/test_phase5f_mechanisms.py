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
Phase 5c/5e arbitration still decides what ships. Two later
rulings moved the ground under this file (both pinned below):
Stage V item 2's banded cell reading reshaped the unexplained
components, so the wing's face is judged one acceptance earlier
than the 5f-era order (the starvation threshold is now a budget
of 2, not 3); and the owner lifted the Phase 5e hold on
2026-12-12, so the wing — a step facet — is no longer barred
from shipping: it ships through the Stage AB territory dealing,
with its border to facet 0 re-drawn by the deal (it does not
ship AS a step pair against facet 0's shipped polygon, which
is the re-deal vector the wider test still guards).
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
    # At a tighter budget the same face is never reached. The
    # starvation threshold was 3 in the 5f era; Stage V item 2
    # (1bc1eb9e, DSM cells read their lowest coherent band)
    # reshaped Miramar's unexplained components so the wing's
    # face is judged one acceptance earlier — it is now reached
    # at budget 3 and starved only at 2 (measured at Stage AL,
    # 2026-12-13; bisection puts the move on V item 2's first
    # commit). The contract — the budget binds, and the wing
    # sits late in the acceptance order — is unchanged.
    monkeypatch.setattr(svc, "_LAB_SPLIT_MAX_ACCEPTED", 2)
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
    discoveries that pass arbitration. The discovered count was
    2 in the hold era; Stage AB's Phase 5e HOLD LIFT (64519369;
    owner ruling, Fredy, 2026-12-12 21:14 EST) admits the step
    facets the hold barred, and the shipped set on this fixture
    is 7 discoveries (re-pinned at Stage AL, 2026-12-13 —
    bisection shows the count moves in the lift commit itself
    and in no later stage). The totals are pinned by the golden
    fixtures — a drawing-mechanism change moves totals through
    those goldens, never through this test's facet set."""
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
    assert len(extension["discovered"]) == 7
    # The wing IS discovered by the wider tiling (the sibling
    # test proves the discovery) ...
    tiling = _full_tiling(cap, fitted, planes, outline, partition)
    wing = _wing_index(tiling, len(fitted), planes[0])
    assert wing is not None
    # ... and since the lift it may ship — but only through the
    # adjudicated dealing, never as a step pair against facet
    # 0's shipped polygon: a shipped facet parallel to facet 0
    # at a step offset that borders facet 0's shipped polygon
    # WITH the step signature would mean the wing's step border
    # itself shipped undealt — that re-deal vector stays closed.
    # (Measured at Stage AL: the wing ships as a 141.5 sq ft
    # discovery whose border with the shipped facet 0 no longer
    # carries the step signature — the dealing owns the border.)
    for desc in extension["discovered"]:
        plane = tuple(desc["plane"])
        if _lab_plane_angle_deg(plane, planes[0]) >= 2.0:
            continue
        if abs(plane[2] - planes[0][2]) <= 2.0:
            continue
        assert not _pair_step_signature(
            result[0], planes[0], desc["region"], plane
        ), "the held wing step facet shipped through the wider set"
"""Phase 5e mechanisms: the across-aware divergent ruler, step
pairs (signature, classification, invented-adjacency excuse),
the survival of a thin hip facet wedged between
near-parallel slope sections through the surgery's veto ladder,
and the step-facet hold (a step facet is discovered but not
admitted into the shipped drawing). The mechanism tests are
synthetic; the hold test replays the Ave148 golden fixture —
the one validation house whose arbitrated admission is a step
facet."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import math

import numpy as np
from shapely import wkb
from shapely.geometry import Polygon
from shapely.ops import unary_union

from main import (
    _LAB_CHAIN_SIMPLIFY_TOL_M,
    _classify_pair_local_chord,
    _divergent_seam_ft,
    _drawing_partition,
    _dsm_labelling_tiling,
    _pair_step_signature,
    _surgery_partition_boundaries,
    _tiling_invented_count,
)


def test_divergent_ruler_excuses_segments_coincident_with_the_facet_across():
    # Three facets in a row; the middle one is a 0.6 m strip. The
    # outer facets' shared borders with the strip coincide exactly
    # with the strip's boundaries, but each outer facet passes
    # within 0.75 m of the other outer facet across the strip —
    # the pre-5e ruler counted those borders as divergent (the
    # Francisco hip-tip artifact: 17.9 ft of it on a real house).
    a = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    b = Polygon([(10, 0), (10.6, 0), (10.6, 10), (10, 10)])
    c = Polygon([(10.6, 0), (20, 0), (20, 10), (10.6, 10)])
    planes = [(0.4, 0.0, 0.0), (-0.4, 0.0, 8.0), (0.3, 0.0, 0.58)]
    outline = unary_union([a, b, c])
    assert _divergent_seam_ft([a, b, c], planes, outline) == 0.0


def test_divergent_ruler_still_counts_a_genuinely_doubled_trace():
    # Same layout, but the third facet is displaced 0.3 m east:
    # the strip's east border now faces a gap — no facet across it
    # coincides with it — and the trace is genuinely doubled.
    a = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    b = Polygon([(10, 0), (10.6, 0), (10.6, 10), (10, 10)])
    c = Polygon([(10.9, 0), (20, 0), (20, 10), (10.9, 10)])
    planes = [(0.4, 0.0, 0.0), (-0.4, 0.0, 8.0), (0.3, 0.0, 0.58)]
    outline = Polygon([(0, 0), (20, 0), (20, 10), (0, 10)])
    assert _divergent_seam_ft([a, b, c], planes, outline) > 0.0


def test_step_pair_signature_classification_and_invented_excuse():
    left = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    right = Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])
    # Same slope family (|dgrad| 0.018), offset ~0.85 m along the
    # whole shared border, intersection line ~45 m away: a step.
    plane_l = (0.35, 0.02, 0.0)
    plane_r = (0.365, 0.03, -1.06)
    assert _pair_step_signature(left, plane_l, right, plane_r)
    assert (
        _classify_pair_local_chord(left, plane_l, 20.0, right, plane_r, 20.0)
        == "pitch_change"
    )
    # The step border is owned by the step interpretation, not by
    # an intersection line: no invented adjacency.
    assert _tiling_invented_count([left, right], [plane_l, plane_r]) == 0
    # A near-parallel pair whose offset pinches below the step
    # threshold along the border is not a step pair.
    plane_r_low = (0.365, 0.03, -0.35)
    assert not _pair_step_signature(left, plane_l, right, plane_r_low)


def test_step_classification_belongs_to_discovered_facets_borders():
    # _graph_edge_totals' step gate: a step pair classifies as
    # pitch_change only when a discovered facet owns one side of
    # the border (index >= step_from_index). A fitted~fitted step
    # pair keeps its chord-test class — the fitted seams'
    # production classification.
    left = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    right = Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])
    planes = [(0.35, 0.02, 0.0), (0.365, 0.03, -1.06)]
    pitches = [
        math.degrees(math.atan(math.hypot(p[0], p[1]))) for p in planes
    ]
    outline = unary_union([left, right])
    from main import _graph_edge_totals

    discovered_side = _graph_edge_totals(
        [left, right], planes, pitches, outline, step_from_index=1
    )
    assert discovered_side["pitch_change"] > 0.0
    fitted_pair = _graph_edge_totals(
        [left, right], planes, pitches, outline, step_from_index=2
    )
    assert fitted_pair["pitch_change"] == 0.0


def test_invented_count_flags_a_border_the_planes_disown():
    left = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    right = Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])
    # Different slopes whose intersection line sits at x = 25,
    # fifteen metres from the border they share at x = 10: the
    # planes disown the border — an invented adjacency.
    planes = [(0.4, 0.0, 0.0), (-0.4, 0.0, 20.0)]
    assert _tiling_invented_count([left, right], planes) == 1


def _hip_cluster_tiling():
    """A long thin hip facet wedged between two near-parallel
    slope sections (the Francisco configuration): the hip's two
    seam lines meet at ~2.5 degrees, so their triple point with
    the sections' step line is ill-determined, and the tiling's
    tip junction sits ~0.7 m off it (raster placement, plus a
    0.06 m plane-fit perturbation on one section)."""
    tip = (13.55, 5.6)  # the tiling's tip junction, off the lines
    w = Polygon([(0, 0), (3, 0), (3, 5.2), (3, 6.8), (3, 12), (0, 12)])
    a = Polygon([(3, 6.8), tip, (16, 6.1), (16, 12), (3, 12)])
    b = Polygon([(3, 0), (16, 0), (16, 6.1), tip, (3, 5.2)])
    h = Polygon([tip, (3, 6.8), (3, 5.2)])
    outline = Polygon([(0, 0), (16, 0), (16, 12), (0, 12)])
    planes = [
        (-0.28, 0.03, 7.5),      # W
        (0.3123, 0.4498, 2.0213),  # A, north section
        (0.2918, 0.4499, 2.3472),  # B, south section (fit-perturbed)
        (0.30, -0.02, 5.0),      # H, the hip
    ]
    pitches = [
        math.degrees(math.atan(math.hypot(p[0], p[1]))) for p in planes
    ]
    return [w, a, b, h], planes, pitches, outline


def test_thin_hip_facet_between_near_parallel_sections_survives_rebuild():
    regions, planes, pitches, outline = _hip_cluster_tiling()
    result, stats = _surgery_partition_boundaries(
        regions,
        planes,
        pitches,
        outline,
        simplify_tol_m=_LAB_CHAIN_SIMPLIFY_TOL_M,
    )
    # The rebuild completes (no tiling fallback) and the thin hip
    # facet keeps its face at a sane area — the outcome the held
    # Francisco win needed: with the across-aware ruler this
    # drawing is no longer divergent-penalised for the hip's
    # traces, so it can ship.
    assert "fallback_reason" not in stats
    hip = result[3]
    assert not hip.is_empty and hip.geom_type == "Polygon"
    assert 0.6 <= hip.area / regions[3].area <= 1.5
    # No doubled segments anywhere in the rebuilt drawing.
    assert _divergent_seam_ft(result, planes, outline) == 0.0
    # The rebuilt rings still tile the outline exactly.
    union = unary_union(result)
    assert abs(union.area - outline.area) < 1e-6


def test_step_facet_is_discovered_but_not_admitted_into_the_shipped_drawing():
    # The hold (owner decision, 2026-11-28): Ave148's tiling
    # discovers a step facet — the split pass finds a face whose
    # border with its host slope is a step pair — but the shipped
    # drawing must NOT admit it: admitting it reshuffles multipart
    # resolution of the fragmented crossing facet and moves the
    # drawing's eave/rake totals away from the pro report. The
    # shipped drawing is the Phase 4 facet set, exactly as
    # Phase 5b shipped (Phase 5h later grew its outline; the
    # totals pinned below are the 5h ones, the hold is not).
    fixture = json.loads(
        (
            Path(__file__).resolve().parent
            / "fixtures"
            / "dsm_labelling"
            / "ave148.json"
        ).read_text()
    )
    cap = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in cap["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(cap["footprint_wkb"]))
    planes = [tuple(m) for m in cap["plane_models"]]
    pitches = cap["pitch_degrees"]
    areas = cap["facet_area_sqft"]
    points = np.array(cap["points"], dtype=float)

    from main import _drawing_outline, _partition_facets_to_outline

    outline = _drawing_outline(footprint, fitted, cap["provider"])
    partition = _partition_facets_to_outline(fitted, outline)

    # Discovery happens: the full tiling finds the facet, and it
    # is a step facet (it forms a step pair in the tiling).
    tiling = _dsm_labelling_tiling(
        fitted, planes, pitches, areas, points, outline, partition
    )
    assert tiling is not None
    assert len(tiling["discovered"]) == 1
    regions = tiling["regions"]
    tplanes = tiling["planes"]
    k = len(fitted)  # the discovered facet's tiling index
    assert any(
        _pair_step_signature(regions[k], tplanes[k], regions[j], tplanes[j])
        for j in range(len(regions))
        if j != k and not regions[j].is_empty
    )

    # Admission does not: the shipped drawing carries no
    # discovered facet. The totals are the Phase 5h ones — the
    # drawing now tiles the point-cloud-grown outline — while
    # the facet set (and the hold) is exactly as Phase 5b
    # shipped.
    totals: dict = {}
    extension: dict = {}
    _result, fully = _drawing_partition(
        fitted,
        planes,
        footprint,
        cap["provider"],
        pitches=pitches,
        totals_out=totals,
        points=points,
        facet_areas_sqft=areas,
        extension_out=extension,
    )
    assert fully is True
    assert extension != {}
    assert len(extension["discovered"]) == 0
    assert extension["stats"].get("admits_step_facet") is False
    # Totals re-pinned 2026-12-06 for the junction-repair change
    # (_repair_inversions): the hold itself is unchanged (no
    # discovered facet admitted, facet set untouched), but one
    # inverted junction pair is now jointly re-solved instead of
    # folding, shortening the eave trace 73.9 -> 73.7 and moving
    # the valley total 45.6 -> 45.7.
    # Re-pinned again 2026-12-09 for crease-verified seam
    # placement (D6 correction half): two of the shipped drawing's
    # chains are corrected onto the point-cloud crease under the
    # dual-ruler acceptance, moving ridge 80.3 -> 79.9, eave
    # 73.7 -> 73.6 and rake 108.4 -> 107.1. The hold itself is
    # unchanged: still no discovered facet admitted, facet set
    # untouched (asserted above).
    assert totals == {
        "ridge": 79.9,
        "hip": 0.0,
        "valley": 45.7,
        "eave": 73.6,
        "rake": 107.1,
        "pitch_change": 0.0,
    }

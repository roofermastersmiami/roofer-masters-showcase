"""Gutter + downspout rule tests (proposed rule v1 — see GUTTERS.md).

Two layers:
- synthetic tilings: the rule mechanics on hand-built geometry
  (spacing, capacity, shared-corner merge, flat and head
  exclusions, valley mouths, reconciliation to the shipped eave);
- golden tests over the seven validation houses (below): the
  shipped code path replayed from the golden fixtures, pinning
  the per-house gutter lengths and downspout counts.

The gutter function only reads the tiling. Nothing here may change
an area, an edge total, or a line: the reconciliation assertion
(gutter 3D + flat 3D + head 3D == shipped eave) is the gate.
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely import wkb
from shapely.geometry import Polygon
from shapely.ops import unary_union

import main as svc
from main import (
    _compute_edge_lengths,
    _compute_gutters_from_facets,
    _compute_gutters_on_tiling,
    _drawing_partition,
    _graph_edge_totals,
)

FT = 3.280839895

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "dsm_labelling"

PRODUCTION_AREA_SQFT = {
    "annel": 2758.9,
    "miramar": 4882.8,
    "maria": 1801.0,
    "francisco": 2303.4,
    "ave148": 1836.4,
    "westpark": 1461.9,
    "sw139": 2616.7,
}

# Golden gutter numbers, measured 2026-11-30 on current main
# (aacd955) by replaying the fixtures through the shipped code
# path — see GUTTERS.md and the PR body for the per-house story.
# Totals are the replay's own (current-main) totals, pinned with
# the same ±1.0 ft tolerance as test_dsm_labelling_golden.py:
# they differ from the phase-5g gate file, which was measured on
# older code (no 5h outline growth, pre-5g face assignment).
# If 5g merges, these pins move with it — deliberately: the test
# must fail loudly when the geometry underneath the gutters
# changes, not silently re-measure.
# Per house: replay totals, gutter plan/3D, flat, head, runs,
# downspouts, valley mouths, unmatched mouths.
GOLDEN = {
    # annel gutter pins re-measured 2026-12-08 with the
    # outline-growth chaining fix (fix/outline-edge-support):
    # _point_cloud_outline now counts only supporters chained to
    # the roof edge, so Annel's growth strip shrinks by 1.2 m2 of
    # gap-jumped territory; the eave trace lengthens by 0.4 lf
    # through the re-tiled seams and the gutter run by 0.3 lf.
    # Facet areas, runs, downspouts and mouths are unchanged. The
    # pins move with the geometry change, per the convention in
    # the header above.
    # annel pins re-measured 2026-12-11 (Stage K topology
    # preservation): the labelling surgery's bucket repair
    # re-buckets a 0.501 m2 divergent-seam sliver whose bucketing
    # had manufactured a phantom (2,3) adjacency (3.45 m), so the
    # phantom-adjacency veto no longer fires and the DSM-labelling
    # upgrade is accepted where the golden previously pinned the
    # refused fallback. The drawing is the labelled one: ridge
    # 81.2 -> 97.6, hip 14.4 -> 0.0, valley 48.2 -> 102.9, eave
    # 123.1 -> 77.0, rake 102.6 -> 150.1; the gutter split follows
    # the eave (plan/3d 93.2 -> 77.0, the old fallback's 30.3 lf
    # "flat" share was a hull misread — flat 30.3 -> 0.0), runs
    # 4 -> 3, downspouts 9 -> 7, unmatched mouths 1 -> 2. Facet
    # areas still sum to the production pin (2758.9 sq ft).
    # annel pins re-measured 2026-12-11 (Stage O item 2,
    # single-segment segment surgery): a chain drawn as one
    # straight segment on this house now gets the segment
    # surgery's regime rebuild (under the dual-ruler discipline),
    # re-placing the seam the chord misdrew: eave 77.0 -> 81.1,
    # rake 150.1 -> 143.9, valley 102.9 -> 103.0; the gutter
    # follows the eave (plan/3d 77.0 -> 81.1), runs 3 -> 4,
    # downspouts 7 -> 9. Facet set and areas are unchanged
    # (5 facets summing exactly to the 2758.9 pin).
    # annel pins re-measured 2026-12-13 (Stage AL landing
    # re-pins; attribution in pro-comparison-fix57): the seam
    # placement under the gutter moved twice after Stage O —
    # Stage Q items 1+3 (hole-aware surgery/corrector/
    # conditioner) and Stage R item 1 (the no-worse guard on
    # the certifier's ruler) — settling on the Stage K-era
    # trace: eave 81.1 -> 77.0, rake 143.9 -> 150.1, gutter
    # plan/3d 81.1 -> 77.0, runs 4 -> 3, downspouts 9 -> 7.
    # Facet areas, mouths and unmatched mouths are unchanged.
    "annel": (
        {"ridge": 97.6, "hip": 0.0, "valley": 103.0, "eave": 77.0, "rake": 150.1, "pitch_change": 0.0},
        77.0, 77.0, 0.0, 0.0, 3, 7, 1, 2,
    ),
    # miramar + ave148 totals re-pinned 2026-12-09 for crease-
    # verified seam placement (D6 correction half): the labelled
    # tiling's seams are corrected onto the point-cloud crease
    # under a dual-ruler acceptance (label separation improves
    # AND the gate's intersection-line deviation does not
    # worsen), which moves Miramar's 1-7 / 2-8 / 7-8 chains
    # (hip 283.0 -> 287.9, ridge 65.2 -> 62.3, gutter plan/3d
    # 244.2/248.2 -> 244.5/248.5) and Ave148's 0-3 /
    # 2-3 chains (rake 108.4 -> 107.1, ridge 80.3 -> 79.9, eave
    # 73.7 -> 73.6). Facet sets, areas and the Phase 5e hold are
    # unchanged; SW139's exact seams are untouched by the guard
    # (see test_crease_seam_correction.py).
    # miramar ridge re-pinned 2026-12-11 (Stage H golden
    # reconciliation): Stage G's segment-aware seam surgery
    # (81d55883) re-places the lab replay's seams per segment,
    # shortening the ridge chain by 1.1 lf (62.3 -> 61.2). Facet
    # set, areas, the Phase 5e hold and every gutter number are
    # unchanged; the pin moves with the named mechanism, per the
    # header convention.
    # miramar pins re-measured 2026-12-13 (Stage AL): Stage
    # AB's Phase 5e HOLD LIFT (64519369; owner ruling
    # 2026-12-12) admits the step facets and the shipped set
    # grows to 15 facets / 7 discovered; the drawing the
    # gutter reads is the lifted one — totals ridge 61.2 ->
    # 119.0, hip 287.9 -> 310.0, valley 0.0 -> 75.9, eave
    # 248.5 -> 241.0, rake 36.4 -> 41.6, pitch_change 12.5
    # -> 13.0; gutter plan 244.5 -> 239.8, 3d 248.5 ->
    # 241.0, runs 6 -> 8, downspouts 12 -> 14.
    "miramar": (
        {"ridge": 119.0, "hip": 310.0, "valley": 75.9, "eave": 241.0, "rake": 41.6, "pitch_change": 13.0},
        239.8, 241.0, 0.0, 0.0, 8, 14, 0, 0,
    ),
    # maria pins re-measured 2026-12-13 (Stage AL): Stage Q
    # items 1+3 (hole-aware surgery — her facet 0 is an
    # annulus) re-place the hip chain: hip 74.8 -> 77.5, eave
    # 190.5 -> 190.4, and the eave's head share the old
    # drawing carried (52.8 lf) classes as plain eave on the
    # re-placed trace: gutter plan 137.5 -> 190.2, 3d 137.7
    # -> 190.4, head 52.8 -> 0.0, runs 4 -> 5, downspouts
    # 8 -> 9. Facet areas and mouths are unchanged.
    "maria": (
        {"ridge": 53.6, "hip": 77.5, "valley": 17.5, "eave": 190.4, "rake": 1.1, "pitch_change": 0.0},
        190.2, 190.4, 0.0, 0.0, 5, 9, 1, 0,
    ),
    # francisco totals re-pinned 2026-12-11 (Stage H golden
    # reconciliation, per the contest ruling): Stage G's
    # segment-aware seam surgery (81d55883) re-places this lab
    # replay's seams per segment — hip 58.5 -> 52.0, valley
    # 70.1 -> 70.3, rake 101.8 -> 101.4, eave 102.2 -> 102.1,
    # gutter plan 73.9 -> 73.8. The LIVE payload's facet set is
    # the contest's certified one (Stage G, 126 votes); facet
    # areas, runs, downspouts and mouths here are unchanged.
    "francisco": (
        {"ridge": 52.6, "hip": 52.0, "valley": 70.3, "eave": 102.1, "rake": 101.4, "pitch_change": 0.0},
        73.8, 73.8, 28.3, 0.0, 4, 7, 3, 0,
    ),
    # ave148 pins re-measured 2026-12-06 with the junction-repair
    # change (_repair_inversions): one inverted junction pair on
    # this house is now jointly re-solved instead of folding, which
    # shortens the eave trace by 0.2 lf (73.9 -> 73.7) and moves the
    # valley total by 0.1. Area, facet count, runs, downspouts and
    # mouths are unchanged. The pins move with the geometry change,
    # per the convention in the header above.
    # ave148 pins re-measured 2026-12-13 (Stage AL): Stage
    # AB's Phase 5e HOLD LIFT admits Ave148's step facet
    # (134.7 sq ft) — the shipped drawing is the 6-facet
    # lifted one: totals ridge 79.9 -> 97.4, valley 45.7 ->
    # 58.4, eave 73.6 -> 47.9, rake 107.1 -> 126.8,
    # pitch_change 0.0 -> 8.4; gutter plan/3d 73.7 -> 47.9
    # (the admitted facet's borders take eave share into
    # pitch_change), runs 5 -> 4, downspouts 9 -> 6. Mouths
    # unchanged.
    "ave148": (
        {"ridge": 97.4, "hip": 0.0, "valley": 58.4, "eave": 47.9, "rake": 126.8, "pitch_change": 8.4},
        47.9, 47.9, 0.0, 0.0, 4, 6, 3, 0,
    ),
    # West Park has no drawing: the hull fallback path, measured
    # on the fitted hulls with the facet mirror (see
    # _compute_gutters_from_facets). Totals are _compute_edge_lengths'.
    # D1 (2026-12-08): _perimeter_edge_class gained an inward
    # cross-flow bound, so jagged hull fragments whose downslope
    # runs diagonally INTO the facet (cross-flow −0.40..−0.82)
    # class eave instead of rake: eave 117.6 -> 159.8, rake
    # 122.8 -> 80.6, and the head-eave share of the gutter split
    # moves with it (31.0 -> 73.2). Gutter plan/3d lengths,
    # runs and downspouts are unchanged.
    "westpark": (
        # D3 (2026-12-08): _compute_edge_lengths now also carries
        # step/wall (0.0 here — West Park's only shared pair is
        # not a step pair); the key set grows, the values don't.
        # N2 (fix round 2, 2026-12-08): the fitted totals now carry
        # the emitted taxonomy's cover_junction key too (0.0 here —
        # West Park's only shared pair is a ridge); the key set
        # grows, the values don't.
        {"ridge": 22.8, "hip": 0.0, "valley": 0.0, "eave": 159.8, "rake": 80.6, "pitch_change": 0.0, "cover_junction": 0.0, "step": 0.0, "wall": 0.0},
        86.4, 86.6, 0.0, 73.2, 8, 11, 0, 0,
    ),
    "sw139": (
        {"ridge": 22.0, "hip": 148.2, "valley": 27.0, "eave": 203.3, "rake": 1.8, "pitch_change": 0.0},
        203.2, 203.3, 0.0, 0.0, 6, 9, 1, 0,
    ),
}


def _replay_gutters(slug: str):
    """Replay one house's fixture through the shipped gutter
    path: the drawing partition with gutters_out, or the
    hull-fallback facet mirror for West Park. Returns
    (totals, gutters, reported_area_sqft)."""
    fixture = json.loads((FIXTURES / f"{slug}.json").read_text())
    capture = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in capture["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(capture["footprint_wkb"]))
    planes = [tuple(m) for m in capture["plane_models"]]
    pitches = capture["pitch_degrees"]
    areas = capture["facet_area_sqft"]
    totals: dict = {}
    extension: dict = {}
    gutters_out: dict = {}
    _result, fully = _drawing_partition(
        fitted, planes, footprint, capture["provider"],
        pitches=pitches, totals_out=totals,
        points=np.array(capture["points"], dtype=float),
        facet_areas_sqft=areas, extension_out=extension,
        gutters_out=gutters_out,
    )
    if fully and gutters_out:
        return totals, gutters_out, sum(areas)
    # No drawing: the production fallback in
    # _facets_from_local_points measures the fitted hulls. The
    # frozen pair classes are not available to this replay (they
    # are produced by the fit itself); West Park's only shared
    # pair classifies the same way live, so the numbers match.
    facet_dicts = [{
        "boundary_xy": [[round(float(x), 3), round(float(y), 3)]
                        for x, y in p.exterior.coords],
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(pl)},
        "pitch_degrees": pi,
        "area_sqft": ar,
    } for p, pl, pi, ar in zip(fitted, planes, pitches, areas)]
    hull_totals = _compute_edge_lengths(facet_dicts)
    gutters = _compute_gutters_from_facets(
        facet_dicts, measured_totals=hull_totals
    )
    return hull_totals or {}, gutters, sum(areas)


@pytest.mark.parametrize("slug", sorted(GOLDEN))
def test_golden_gutters(slug: str):
    (want_totals, want_plan, want_3d, want_flat, want_head,
     want_runs, want_ds, want_mouths, want_unmatched) = GOLDEN[slug]
    totals, g, area = _replay_gutters(slug)
    # The gate: totals unchanged by the gutter code.
    assert set(totals) == set(want_totals)
    for key, want in want_totals.items():
        assert totals[key] == pytest.approx(want, abs=1.0)
    assert area == pytest.approx(PRODUCTION_AREA_SQFT[slug], rel=0.005)
    # The pinned gutter numbers.
    assert g["gutter_length_lf"] == pytest.approx(want_plan, abs=0.2)
    assert g["gutter_length_3d_lf"] == pytest.approx(want_3d, abs=0.2)
    assert g["flat_eave_lf"] == pytest.approx(want_flat, abs=0.2)
    assert g["head_eave_lf"] == pytest.approx(want_head, abs=0.2)
    assert len(g["runs"]) == want_runs
    assert g["downspout_count"] == want_ds
    assert len(g["valley_mouths"]) == want_mouths
    assert len(g["unmatched_valley_mouths"]) == want_unmatched
    # The reconciliation gate: the partition covers the shipped
    # eave exactly (to 0.2 ft — three 0.1 ft roundings).
    assert g["measured_edge_totals_lf"]["eave"] == pytest.approx(
        totals["eave"], abs=0.1
    )
    assert (
        g["gutter_length_3d_lf"] + g["flat_eave_lf"] + g["head_eave_lf"]
        == pytest.approx(totals["eave"], abs=0.2)
    )
    # Every run's downspouts are accounted for, and no run is
    # left without an outlet.
    assert all(run["downspouts"] >= 1 for run in g["runs"])
    assert sum(run["downspouts"] for run in g["runs"]) >= g["downspout_count"]


def _pitch(a: float, b: float) -> float:
    return math.degrees(math.atan(math.hypot(a, b)))


def _area(polygon: Polygon, pitch_deg: float) -> float:
    return polygon.area / max(math.cos(math.radians(pitch_deg)), 1e-6) * svc._SQFT_PER_SQM


def _gutters(polygons, planes):
    pitches = [_pitch(a, b) for a, b, _c in planes]
    areas = [_area(p, pitch) for p, pitch in zip(polygons, pitches)]
    outline = unary_union(polygons)
    assert outline.geom_type == "Polygon", outline.geom_type
    return _compute_gutters_on_tiling(
        polygons, planes, pitches, areas, outline,
        step_from_index=len(polygons),
    )


def _gable(width_m=10.0, half_depth_m=8.0, rise=0.5):
    """Two-facet gable: ridge east-west, eaves north and south."""
    south = Polygon([(0, 0), (width_m, 0), (width_m, half_depth_m), (0, half_depth_m)])
    north = Polygon([(0, half_depth_m), (width_m, half_depth_m), (width_m, 2 * half_depth_m), (0, 2 * half_depth_m)])
    # Ridge at y=half_depth, z=10; eaves at z=10-rise*half_depth.
    planes = [(0.0, rise, 10.0 - rise * half_depth_m), (0.0, -rise, 10.0 + rise * half_depth_m)]
    return [south, north], planes


def test_gable_gutter_length_is_both_eaves():
    polygons, planes = _gable()
    g = _gutters(polygons, planes)
    # Two 10 m eaves, level, so plan == 3D: 20 m = 65.6 ft.
    assert g["gutter_length_lf"] == pytest.approx(65.6, abs=0.1)
    assert g["gutter_length_3d_lf"] == pytest.approx(65.6, abs=0.1)
    assert g["flat_eave_lf"] == 0.0
    assert g["head_eave_lf"] == 0.0
    assert g["measured_edge_totals_lf"]["eave"] == pytest.approx(65.6, abs=0.1)
    # Reconciliation gate: the partition is exact.
    assert (
        g["gutter_length_3d_lf"] + g["flat_eave_lf"] + g["head_eave_lf"]
        == pytest.approx(g["measured_edge_totals_lf"]["eave"], abs=0.1)
    )
    assert len(g["runs"]) == 2
    # One downspout at each corner: 4, none shared (opposite eaves).
    assert g["downspout_count"] == 4
    assert {d["reason"] for d in g["downspouts"]} == {"corner"}


def test_long_run_gets_spacing_downspout():
    # One 20 m eave, shallow slope: capacity needs 2, corners give
    # 2, but the 65.6 ft gap breaks the 40 ft spacing rule.
    facet = Polygon([(0, 0), (20, 0), (20, 3), (0, 3)])
    planes = [(0.0, 0.5, 6.0)]
    g = _gutters([facet], planes)
    assert g["gutter_length_lf"] == pytest.approx(65.6, abs=0.1)
    # Head edge (the 20 m top edge) is excluded; only the eave counts.
    assert g["head_eave_lf"] == pytest.approx(65.6, abs=0.1)
    assert g["downspout_count"] == 3
    reasons = sorted(d["reason"] for d in g["downspouts"])
    assert reasons == ["corner", "corner", "spacing"]
    gaps = sorted(d["s_ft"] for d in g["downspouts"] if d["runs"] == [0])
    assert gaps[1] - gaps[0] == pytest.approx(32.8, abs=0.2)
    assert gaps[2] - gaps[1] == pytest.approx(32.8, abs=0.2)


def test_capacity_governs_over_spacing():
    # 12 m eave (39.4 ft, within spacing) but a deep facet: the
    # drainage area needs 3 downspouts, corners alone give 2.
    facet = Polygon([(0, 0), (12, 0), (12, 12), (0, 12)])
    planes = [(0.0, 0.5, 6.0)]
    g = _gutters([facet], planes)
    assert g["gutter_length_lf"] == pytest.approx(39.4, abs=0.1)
    assert g["downspout_count"] == 3
    reasons = sorted(d["reason"] for d in g["downspouts"])
    assert reasons == ["capacity", "corner", "corner"]
    assert g["runs"][0]["drainage_sqft"] == pytest.approx(1733.0, abs=5.0)


def test_flat_facet_gets_no_gutter():
    facet = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])
    planes = [(0.0, math.tan(math.radians(1.0)), 6.0)]
    g = _gutters([facet], planes)
    assert g["gutter_length_lf"] == 0.0
    assert g["downspout_count"] == 0
    assert g["runs"] == []
    # Both eave-classed edges (bottom and top) are flat-excluded.
    assert g["flat_eave_lf"] == pytest.approx(65.6, abs=0.2)
    assert (
        g["gutter_length_3d_lf"] + g["flat_eave_lf"] + g["head_eave_lf"]
        == pytest.approx(g["measured_edge_totals_lf"]["eave"], abs=0.1)
    )


def test_head_edge_of_shed_roof_excluded():
    # Single-slope facet: the low eave counts, the top edge (water
    # flows into the roof across it) does not.
    facet = Polygon([(0, 0), (10, 0), (10, 8), (0, 8)])
    planes = [(0.0, 0.5, 6.0)]
    g = _gutters([facet], planes)
    assert g["gutter_length_lf"] == pytest.approx(32.8, abs=0.1)
    assert g["head_eave_lf"] == pytest.approx(32.8, abs=0.1)
    assert g["downspout_count"] == 2


def test_hip_roof_corners_share_one_downspout_each():
    # Square hip: four triangular facets, apex at the centre. Each
    # run ends at an outline corner shared with the next run, so
    # four corners take four downspouts, not eight.
    apex = (5.0, 5.0, 12.0)
    south = Polygon([(0, 0), (10, 0), apex[:2]])
    north = Polygon([(0, 10), (10, 10), apex[:2]])
    west = Polygon([(0, 0), (0, 10), apex[:2]])
    east = Polygon([(10, 0), (10, 10), apex[:2]])
    planes = [
        (0.0, 0.8, 8.0),
        (0.0, -0.8, 16.0),
        (0.8, 0.0, 8.0),
        (-0.8, 0.0, 16.0),
    ]
    polygons = [south, north, west, east]
    g = _gutters(polygons, planes)
    # Four 10 m sides would be 131.2 ft, but the shipped perimeter
    # convention drops sub-0.3 m claim slivers at the corners
    # (~0.2 m per corner): the gutter length follows the shipped
    # eave total, 128.6 ft, and the reconciliation is exact.
    assert g["gutter_length_lf"] == pytest.approx(128.6, abs=0.2)
    assert g["measured_edge_totals_lf"]["eave"] == pytest.approx(128.6, abs=0.1)
    assert len(g["runs"]) == 4
    assert g["downspout_count"] == 4
    assert all(len(d["runs"]) == 2 for d in g["downspouts"])
    assert all(d["reason"] == "corner" for d in g["downspouts"])


def test_butterfly_valley_mouth_without_gutter_is_unmatched():
    # Two planes draining INTO a central valley: the roof has no
    # gutter eave at all, and the valley's ends meet rakes, not
    # gutters. The mouths are reported, not forced onto a run.
    west = Polygon([(0, 0), (5, 0), (5, 10), (0, 10)])
    east = Polygon([(5, 0), (10, 0), (10, 10), (5, 10)])
    planes = [(-0.5, 0.0, 11.0), (0.5, 0.0, 6.0)]
    g = _gutters([west, east], planes)
    assert g["gutter_length_lf"] == 0.0
    assert g["downspout_count"] == 0
    assert len(g["unmatched_valley_mouths"]) == 2
    assert all(u["pair"] == "0~1" for u in g["unmatched_valley_mouths"])


def test_reconciliation_holds_on_every_synthetic_tiling():
    cases = [
        _gable(),
        ([Polygon([(0, 0), (20, 0), (20, 3), (0, 3)])], [(0.0, 0.5, 6.0)]),
        ([Polygon([(0, 0), (12, 0), (12, 12), (0, 12)])], [(0.0, 0.5, 6.0)]),
    ]
    for polygons, planes in cases:
        g = _gutters(polygons, planes)
        assert (
            g["gutter_length_3d_lf"] + g["flat_eave_lf"] + g["head_eave_lf"]
            == pytest.approx(g["measured_edge_totals_lf"]["eave"], abs=0.1)
        )

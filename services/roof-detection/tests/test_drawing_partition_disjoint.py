"""The drawing partition must never ship an overlapping tiling.

Miramar's southern footprint shipped facet-7 entirely inside facet-1
(558.7 sq ft of plan overlap) with drawing_ready=True: the labelled
attempt's arbitration ranks invented adjacencies below the
divergent-seam score (and never runs when no Phase 5c admissions
exist), so nothing refused a tiling the CRM's validator cannot save.
The acceptance gate in _drawing_partition now requires the shipped
tiling to be disjoint, for the labelled upgrade and for the hull
drawing alike.

These tests pin the gate without running the labelling: the full
replay takes ~20 minutes per house, while the hull partition runs in
under a second and the labelled attempt is stubbed.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely import wkb
from shapely.geometry import Polygon

import main as svc
from main import _drawing_partition, _tiling_max_overlap_sqft

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "dsm_labelling"


def _miramar():
    fixture = json.loads((FIXTURES / "miramar.json").read_text())
    cap = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in cap["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(cap["footprint_wkb"]))
    return cap, fitted, footprint


def _partition(cap, fitted, footprint, points=None):
    totals: dict = {}
    extension: dict = {}
    result, fully = _drawing_partition(
        fitted,
        [tuple(m) for m in cap["plane_models"]],
        footprint,
        cap["provider"],
        pitches=cap["pitch_degrees"],
        totals_out=totals,
        points=points,
        facet_areas_sqft=cap["facet_area_sqft"],
        extension_out=extension,
    )
    return result, fully, totals, extension


def test_tiling_max_overlap_sqft():
    big = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    neighbour = Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])
    inside = Polygon([(2, 2), (4, 2), (4, 4), (2, 4)])
    # A shared seam touches with zero area and never counts.
    assert _tiling_max_overlap_sqft([big, neighbour]) == pytest.approx(0.0)
    # A 4 m² region inside another is 4 sq m in sq ft.
    assert _tiling_max_overlap_sqft([big, inside]) == pytest.approx(4 * 10.7639104167)
    assert _tiling_max_overlap_sqft([big, neighbour, inside]) == pytest.approx(
        4 * 10.7639104167
    )
    assert _tiling_max_overlap_sqft([]) == 0.0


def test_hull_tiling_is_disjoint():
    # The gate must not demote a good hull drawing: the golden
    # fixture's hull partition tiles exactly.
    cap, fitted, footprint = _miramar()
    result, fully, _totals, _extension = _partition(cap, fitted, footprint)
    assert fully is True
    assert _tiling_max_overlap_sqft(result) == pytest.approx(0.0)


def test_labelled_upgrade_with_invented_overlap_falls_back_to_hull(monkeypatch):
    cap, fitted, footprint = _miramar()
    hull, hull_fully, hull_totals, _ = _partition(cap, fitted, footprint)
    assert hull_fully is True
    # Fake labelled result: the hull tiling with one region replaced
    # by a shrunken copy of the largest region — a facet entirely
    # inside its neighbour, the Miramar failure shape — scoring a
    # perfect 0.0 divergent seam, so only the overlap gate can
    # refuse it.
    biggest = max(range(len(hull)), key=lambda i: hull[i].area)
    other = 0 if biggest != 0 else 1
    overlapping = list(hull)
    overlapping[other] = hull[biggest].buffer(-1)
    assert overlapping[other].area > 0
    assert hull[biggest].contains(overlapping[other])
    assert _tiling_max_overlap_sqft(overlapping) > 0.1

    def fake_attempt(*_args, **_kwargs):
        # The real attempt returns a 5-tuple (..., divergent, gutters).
        return (
            overlapping,
            dict(hull_totals),
            {
                "areas_sqft": list(cap["facet_area_sqft"]),
                "discovered": [],
                "stats": {},
            },
            0.0,
            {},
        )

    monkeypatch.setattr(svc, "_labelled_drawing_attempt", fake_attempt)
    # Keep the Phase 5h outline growth off: the test is about the
    # acceptance gate, not the grown outline.
    monkeypatch.setattr(svc, "OUTLINE_POLICY_CLOUD", False)
    result, fully, totals, extension = _partition(
        cap, fitted, footprint, points=np.array(cap["points"], dtype=float)
    )
    # The overlapping upgrade was refused: the hull drawing stands,
    # with the hull's own totals and no extension.
    assert fully is True
    assert extension == {}
    assert totals == hull_totals
    assert _tiling_max_overlap_sqft(result) == pytest.approx(0.0)


def test_clean_labelled_upgrade_is_accepted(monkeypatch):
    cap, fitted, footprint = _miramar()
    hull, _fully, hull_totals, _ = _partition(cap, fitted, footprint)
    extension = {
        "areas_sqft": list(cap["facet_area_sqft"]),
        "discovered": [],
        "stats": {},
    }

    def fake_attempt(*_args, **_kwargs):
        # A disjoint labelled tiling scoring a perfect divergent
        # seam: the gate must let it through. The real attempt
        # returns a 5-tuple (..., divergent, gutters).
        return (list(hull), dict(hull_totals), dict(extension), 0.0, {})

    monkeypatch.setattr(svc, "_labelled_drawing_attempt", fake_attempt)
    monkeypatch.setattr(svc, "OUTLINE_POLICY_CLOUD", False)
    result, fully, totals, accepted = _partition(
        cap, fitted, footprint, points=np.array(cap["points"], dtype=float)
    )
    assert fully is True
    assert accepted == extension
    assert totals == hull_totals
    assert _tiling_max_overlap_sqft(result) == pytest.approx(0.0)


def test_overlapping_hull_drawing_is_not_drawing_ready(monkeypatch):
    cap, fitted, footprint = _miramar()

    def fake_surgery(partition, *_args, **_kwargs):
        # The surgery hands back a tiling with one region inside
        # another — the hull path's own failure shape.
        biggest = max(range(len(partition)), key=lambda i: partition[i].area)
        other = 0 if biggest != 0 else 1
        overlapping = list(partition)
        overlapping[other] = partition[biggest].buffer(-1)
        assert overlapping[other].area > 0
        assert partition[biggest].contains(overlapping[other])
        return overlapping, {}

    monkeypatch.setattr(svc, "_surgery_partition_boundaries", fake_surgery)
    result, fully, _totals, _extension = _partition(cap, fitted, footprint)
    assert fully is False
    assert _tiling_max_overlap_sqft(result) > 0.1

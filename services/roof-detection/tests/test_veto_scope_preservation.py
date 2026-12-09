"""The D4 readiness veto must not silently un-split a detachable
section (pro-comparison fix verification, 2026-12-09).

The veto fallback in _facets_from_local_points reverts a condemned
drawing to fitted-geometry totals/areas and strips the per-edge
classes — the structural evidence _tag_detachable_sections reads.
Re-tagging in that state can only return the no-evidence verdict,
so at Francisco, SW302 and Hialeah 839 the shipped payloads lost
the patio-cover split the emitted drawing had earned: the cover's
area landed silently in the main-house headline. Fredy's scope
rule (2026-12-07) forbids exactly that silent merge — a section
the evidence split stays split, at its fitted area.

Pinned here: the snapshot/restore mechanism the fallback now
uses, driven through the fallback's exact operation order on the
Hialeah-839-signature facet set from test_scope_split_rules
(a cover dying into a slope, splitting under the junction-local
rule of PR #457).
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as svc


def _section_facet(fid, ring_ll, pitch_deg, area, classes):
    return {
        "id": fid,
        "boundary_latlon": ring_ll,
        "pitch_degrees": pitch_deg,
        "pitch_rise_per_12": round(math.tan(math.radians(pitch_deg)) * 12.0, 2),
        "area_sqft": area,
        "area_sqft_fitted": area,
        "edge_classes": classes,
        "plane_model": {
            "z_equals_ax_plus_by_plus_c": [
                0.0, math.tan(math.radians(pitch_deg)), 0.0
            ]
        },
    }


def _band_house():
    """House + appended cover whose only house seam is a cover
    junction (the _band_house construction in
    test_scope_split_rules, duplicated so this file stands alone)."""
    house_ring = [
        [25.9000, -80.3000, 4.95], [25.9000, -80.2990, 4.85],
        [25.9009, -80.2990, 6.90], [25.9009, -80.3000, 6.90],
        [25.90045, -80.3005, 4.64],
        [25.9000, -80.3000, 4.95],
    ]
    cover_ring = [
        [25.9000, -80.3000, 5.04],
        [25.9000, -80.2990, 4.99],
        [25.8995, -80.2990, 4.88],
        [25.8995, -80.3000, 4.90],
        [25.9000, -80.3000, 5.04],
    ]
    house = _section_facet(
        "facet-1", house_ring, 17.0, 900.0,
        ["cover_junction", "rake", "ridge", "eave", "eave"],
    )
    cover = _section_facet(
        "facet-2", cover_ring, 1.2, 547.0,
        ["cover_junction", "eave", "eave", "eave"],
    )
    return [house, cover]


def _run_veto_fallback(facets, restore):
    """The veto fallback's facet operations, in the order
    _facets_from_local_points performs them (areas revert to
    fitted, classes and reasons stripped, re-tag, restore)."""
    snapshot = svc._scope_verdict_snapshot(facets)
    for facet in facets:
        facet["area_sqft"] = facet["area_sqft_fitted"]
        facet.pop("edge_classes", None)
        facet.pop("section_reason", None)
    svc._tag_detachable_sections(facets)
    if restore:
        svc._restore_scope_verdicts(facets, snapshot)


def test_fallback_without_restore_loses_the_split():
    # The defect, pinned so the mechanism's purpose stays legible:
    # stripped of the emitted classes, the re-tag merges the
    # cover back into the main house with no trace.
    facets = _band_house()
    svc._tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    _run_veto_fallback(facets, restore=False)
    assert facets[1]["structure"] == "main_house"
    assert svc._detachable_sections_payload(facets) == []


def test_veto_fallback_preserves_the_split():
    facets = _band_house()
    svc._tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    # The fallback ships the section at its FITTED area.
    facets[1]["area_sqft_fitted"] = 512.5
    _run_veto_fallback(facets, restore=True)
    house, cover = facets
    assert house["structure"] == "main_house"
    assert cover["structure"] == "detachable"
    assert "cover-junction" in cover["section_reason"]
    assert "edge_classes" not in cover  # classes still stripped
    sections = svc._detachable_sections_payload(facets)
    assert len(sections) == 1
    assert sections[0]["facet_ids"] == ["facet-2"]
    assert sections[0]["area_sqft"] == 512.5
    # A split section needs no scope review.
    assert svc._scope_review_payload(facets) is None


def test_restore_keeps_an_unsplit_house_unsplit():
    facets = _band_house()
    # No edge classes at all: tagging reaches no verdict, and the
    # snapshot/restore round-trip must not invent one.
    for facet in facets:
        facet.pop("edge_classes")
    svc._tag_detachable_sections(facets)
    snapshot = svc._scope_verdict_snapshot(facets)
    svc._tag_detachable_sections(facets)
    svc._restore_scope_verdicts(facets, snapshot)
    assert all(f["structure"] == "main_house" for f in facets)
    assert all("section_reason" not in f for f in facets)

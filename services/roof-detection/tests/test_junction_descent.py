"""Junction descent (Stage BC, fix74): the scope tagger's fourth
corroboration.

Stage BB seated Heron's bowed crease border and, for the first
time, Heron's shipped set took the normal totals path — the
point evidence attached, and the standing tagger flipped the
flat section to a detachable "Patio cover" on the class gate,
the below-eaves test and the band, all passing on real evidence.
The pro counts that section inside the main house (it is one of
Structure #2's five facets), and Fredy's scope rule keeps house
flat sections in the headline. What separates it from the three
corroborated covers is its LOW edge: a cover is a sheet that
leaves its fastening line and falls (Francisco drops 0.057 m
below its junction's low end, Hialeah 839 drops 0.179 m, SW302
0.185 m), while a house deck's low edge is its own eave on the
same wall-plate line as the foot of the slope it joins (Heron
drops 0.022 m). The split now also requires a descent past the
0.04 m bar (mid-gap). These tests pin the test on synthetic
geometry in the round-19 idiom: every other corroboration
passes, so the descent alone decides.
"""

import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import _tag_detachable_sections


def _facet(fid, ring_ll, pitch_deg, area, classes, plane, **extra):
    facet = {
        "id": fid,
        "boundary_latlon": ring_ll,
        "pitch_degrees": pitch_deg,
        "pitch_rise_per_12": round(
            math.tan(math.radians(pitch_deg)) * 12.0, 2
        ),
        "area_sqft": area,
        "edge_classes": classes,
        "plane_model": {"z_equals_ax_plus_by_plus_c": plane},
    }
    facet.update(extra)
    return facet


_HOUSE_PLANE = [0.0, math.tan(math.radians(11.3)), 0.0]
_FLAT_PLANE = [0.0, math.tan(math.radians(1.4)), 0.0]


def _heron_like(far_west_z):
    """A slope whose foot is a climbing crease (5.16 -> 5.33)
    against a near-flat section, Heron's shape: the section's
    far (low) edge west corner sits at `far_west_z`. The joined
    slope's plane support sits almost entirely above the
    junction top, so the band passes; the section's top passes
    below-eaves; the only seam class is cover_junction. The
    descent — junction low end 5.16 minus the section's low
    corner — alone decides."""
    house_ring = [
        [25.9000, -80.3000, 5.16],
        [25.9000, -80.2990, 5.33],
        [25.9009, -80.2990, 6.02],
        [25.9009, -80.3000, 6.02],
        [25.9000, -80.3000, 5.16],
    ]
    flat_ring = [
        [25.9000, -80.3000, 5.16],
        [25.9000, -80.2990, 5.33],
        [25.8995, -80.2990, far_west_z + 0.10],
        [25.8995, -80.3000, far_west_z],
        [25.9000, -80.3000, 5.16],
    ]
    house = _facet(
        "facet-1", house_ring, 11.3, 569.0,
        ["cover_junction", "rake", "ridge", "rake"],
        _HOUSE_PLANE,
        _point_z=(5.16, 6.02), _point_count=180,
        _plane_support_samples=np.linspace(5.45, 6.02, 100),
        _plane_support_z=(5.45, 6.02), _plane_support_count=100,
    )
    flat = _facet(
        "facet-2", flat_ring, 1.4, 615.0,
        ["cover_junction", "eave", "eave", "eave"],
        _FLAT_PLANE,
        _point_z=(far_west_z, 5.33), _point_count=370,
    )
    return [house, flat]


def test_deck_at_its_junctions_level_stays_in_the_house():
    # Descent 5.16 - 5.14 = 0.02 m — Heron's measured reading.
    facets = _heron_like(5.14)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    margin = facets[1]["tagger_margin"]
    assert margin["verdict"] == "main_house"
    assert margin["descent_below_junction_m"] == 0.02
    assert margin["junction_low_m"] == 5.16
    assert margin["component_low_m"] == 5.14
    reason = facets[1].get("section_reason") or ""
    assert "junction's own low end" in reason


def test_cover_dropping_below_its_junction_splits():
    # Descent 5.16 - 4.95 = 0.21 m — a sheet leaving its
    # fastening and falling, Hialeah's shape.
    facets = _heron_like(4.95)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    margin = facets[1]["tagger_margin"]
    assert margin["descent_below_junction_m"] == 0.21


def test_descent_just_past_the_bar_still_splits():
    # Descent 5.16 - 5.08 = 0.08 m — the fixture family's
    # shallow end (Francisco measures 0.057 m live).
    facets = _heron_like(5.08)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    margin = facets[1]["tagger_margin"]
    assert margin["descent_below_junction_m"] == 0.08

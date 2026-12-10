"""Round-12 mechanisms.

Item 3 — tagger margin reporting: _tag_detachable_sections
leaves a `tagger_margin` record on every member of each
near-flat component it evaluates — the verdict, the distance of
the junction band ratio and the below-eaves test from their
bars, the class evidence, the assigned-point counts behind the
height readings, and whether each height came from the point
population or the rings. Observability only: the verdicts are
the round-10 verdicts, unchanged.

(Item 2 — fitted-seam point corroboration for NW60's ridge —
was built and batch-falsified in this round: the corridor test
dropped the target phantom but also real seams at four other
houses, and the corridor evidence cannot separate a hull
phantom from a badly fitted real facet. It is documented in
pro-comparison-fix12/FIX-REPORT.md and deliberately not
shipped; no trace of it remains in the service.)
"""

import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import (
    _attach_point_height_evidence,
    _tag_detachable_sections,
)


# ------------------------------------------------------------------
# Item 3: tagger margin reporting. The house/cover geometry is
# the round-10 test's (a cover joining a house slope at a cover
# junction); verdicts must be the round-10 verdicts, with the
# margin record riding along.
# ------------------------------------------------------------------

def _facet(fid, ring_ll, pitch_deg, area, classes, **extra):
    facet = {
        "id": fid,
        "boundary_latlon": ring_ll,
        "pitch_degrees": pitch_deg,
        "pitch_rise_per_12": round(math.tan(math.radians(pitch_deg)) * 12.0, 2),
        "area_sqft": area,
        "edge_classes": classes,
        "plane_model": {
            "z_equals_ax_plus_by_plus_c": [
                0.0, math.tan(math.radians(pitch_deg)), 0.0
            ]
        },
    }
    facet.update(extra)
    return facet


def _house_and_cover(cover_far_z=4.88, house_top_z=6.90):
    house_ring = [
        [25.9000, -80.3000, 4.95],
        [25.9000, -80.2995, 4.90],
        [25.9000, -80.2990, 4.85],
        [25.9009, -80.2990, house_top_z],
        [25.9009, -80.3000, house_top_z],
        [25.90045, -80.3005, 4.64],
        [25.9000, -80.3000, 4.95],
    ]
    cover_ring = [
        [25.9000, -80.3000, 5.04],
        [25.9000, -80.2995, 5.01],
        [25.9000, -80.2990, 4.99],
        [25.8995, -80.2990, cover_far_z],
        [25.8995, -80.3000, 4.90],
        [25.9000, -80.3000, 5.04],
    ]
    house = _facet(
        "facet-1", house_ring, 17.0, 900.0,
        ["cover_junction", "cover_junction", "rake", "ridge", "eave", "eave"],
    )
    cover = _facet(
        "facet-2", cover_ring, 2.0, 448.0,
        ["cover_junction", "cover_junction", "eave", "eave", "eave"],
    )
    return [house, cover]


def test_margin_record_rides_a_point_carried_split():
    facets = _house_and_cover(cover_far_z=5.60)
    facets[0]["_point_z"] = (4.64, 6.90)
    facets[0]["_point_count"] = 412
    facets[1]["_point_z"] = (4.85, 5.04)
    facets[1]["_point_count"] = 137
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"  # round-10 verdict
    margin = facets[1]["tagger_margin"]
    assert margin["verdict"] == "detachable"
    assert margin["member_indices"] == [1]
    assert margin["appendage_component"] is False
    assert margin["only_cover_junctions"] is True
    assert margin["external_classes"] == ["cover_junction"]
    # Band: junction top 4.95 over the house band (4.64, 6.90).
    assert margin["band_ratio"] == round((4.95 - 4.64) / (6.90 - 4.64), 3)
    assert margin["band_bar"] == 0.35
    assert margin["band_margin"] == round(0.35 - margin["band_ratio"], 3)
    assert margin["band_margin"] > 0.0
    # Below-eaves: junction 4.95 + tolerance 0.30 - cover top 5.04.
    assert margin["below_eaves_margin_m"] == round(4.95 + 0.30 - 5.04, 3)
    assert margin["component_top_m"] == 5.04
    assert margin["junction_top_m"] == 4.95
    assert margin["height_sources"]["component_top"] == "points"
    assert margin["height_sources"]["facet_bands"] == "points"
    assert margin["point_counts"] == {"0": 412, "1": 137}


def test_margin_record_reports_ring_sources_without_points():
    facets = _house_and_cover(cover_far_z=5.60)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"  # round-10 verdict
    margin = facets[1]["tagger_margin"]
    assert margin["verdict"] == "main_house"
    assert margin["height_sources"]["component_top"] == "rings"
    assert margin["height_sources"]["facet_bands"] == "rings"
    assert margin["height_sources"]["junction_top"] == "rings"
    # The ring reading fails below-eaves: margin goes negative.
    assert margin["below_eaves_margin_m"] is not None
    assert margin["below_eaves_margin_m"] < 0.0
    assert margin["point_counts"] == {"0": 0, "1": 0}


def test_attach_point_height_evidence_counts_assignments():
    from pyproj import CRS, Transformer

    lat0, lon0 = 25.9, -80.3
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    from_local = Transformer.from_crs(local, "EPSG:4326", always_xy=True)

    def ring_ll(x_lo, x_hi):
        corners = [(x_lo, -5.0), (x_hi, -5.0), (x_hi, 5.0), (x_lo, 5.0)]
        ring = []
        for x, y in corners:
            lon, lat = from_local.transform(x, y)
            ring.append([round(lat, 7), round(lon, 7), 0.0])
        ring.append(ring[0])
        return ring

    facets = [
        {
            "id": "facet-1",
            "boundary_latlon": ring_ll(-5.0, 0.0),
            "plane_model": {
                "z_equals_ax_plus_by_plus_c": [0.2, 0.0, 10.0]
            },
        },
        {
            "id": "facet-2",
            "boundary_latlon": ring_ll(0.0, 5.0),
            "plane_model": {
                "z_equals_ax_plus_by_plus_c": [-0.2, 0.0, 10.0]
            },
        },
    ]
    pts = []
    for x in (-4.0, -2.0, -0.5):
        for y in (-4.0, 0.0, 4.0):
            pts.append([x, y, 0.2 * x + 10.0])
    for x in (0.5, 2.0, 4.0):
        for y in (-4.0, 0.0, 4.0):
            pts.append([x, y, -0.2 * x + 10.0])
    pts.append([0.0, 0.0, 3.0])  # ground clutter: assigned nowhere
    _attach_point_height_evidence(facets, np.array(pts), to_local)
    assert facets[0]["_point_count"] == 9
    assert facets[1]["_point_count"] == 9

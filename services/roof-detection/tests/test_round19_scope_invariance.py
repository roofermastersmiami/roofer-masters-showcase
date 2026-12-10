"""Round-19 mechanisms: partition-invariant scope verdicts.

The scope tagger's verdict must be a function of the junction's
physical evidence, not of the current territory partition:

- the band term is the share of the joined PLANE's point support
  below the junction top (support is computed from the fitted
  planes and the point pool only, so it cannot move when
  territory is re-dealt among the same planes);
- the class gate reads the component's seam evidence as a set —
  junction classes (cover_junction / valley / pitch_change) on a
  flat section's own borders are the classifier's ambiguous
  readings of one physical junction and never block, any other
  class is a structural tie, and positive cover evidence is
  still required;
- near-flat facets resolved on the same fitted plane are one
  component even when the tiling leaves them in separate pieces.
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


_HOUSE_PLANE = [0.0, math.tan(math.radians(17.0)), 0.0]
_COVER_PLANE = [0.0, math.tan(math.radians(2.0)), 0.0]


def _house_and_cover(cover_far_z=5.60):
    """The round-12 geometry: a cover joining a house slope at a
    cover junction (junction top 4.95, house band (4.64, 6.90))."""
    house_ring = [
        [25.9000, -80.3000, 4.95],
        [25.9000, -80.2995, 4.90],
        [25.9000, -80.2990, 4.85],
        [25.9009, -80.2990, 6.90],
        [25.9009, -80.3000, 6.90],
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
        ["cover_junction", "cover_junction", "rake", "ridge",
         "eave", "eave"],
        _HOUSE_PLANE,
    )
    cover = _facet(
        "facet-2", cover_ring, 2.0, 448.0,
        ["cover_junction", "cover_junction", "eave", "eave", "eave"],
        _COVER_PLANE,
    )
    return [house, cover]


def _split_ready_house_cover():
    facets = _house_and_cover()
    facets[0]["_point_z"] = (4.64, 6.90)
    facets[0]["_point_count"] = 412
    facets[1]["_point_z"] = (4.85, 5.04)
    facets[1]["_point_count"] = 137
    return facets


# ------------------------------------------------------------------
# The band statistic: share of the joined plane's support below
# the junction top.
# ------------------------------------------------------------------

def test_band_reads_plane_support_share_and_splits():
    facets = _split_ready_house_cover()
    # The joined slope's own returns sit almost entirely ABOVE
    # the junction: the junction is at its eave.
    facets[0]["_plane_support_samples"] = np.linspace(5.2, 6.9, 100)
    facets[0]["_plane_support_z"] = (5.2, 6.9)
    facets[0]["_plane_support_count"] = 100
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    margin = facets[1]["tagger_margin"]
    assert margin["band_statistic"] == "plane_support_share"
    assert margin["band_bar"] == 0.25
    assert margin["band_ratio"] == 0.0
    assert margin["plane_support_counts"] == {"0": 100}


def test_band_share_high_keeps_the_section_in():
    facets = _split_ready_house_cover()
    # Most of the joined slope's surface lies BELOW the junction:
    # the section joins the slope partway up — a house section,
    # however the classifier stamped the seam.
    facets[0]["_plane_support_samples"] = np.linspace(
        4.66, 4.94, 100
    )
    facets[0]["_plane_support_z"] = (4.66, 4.94)
    facets[0]["_plane_support_count"] = 100
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    margin = facets[1]["tagger_margin"]
    assert margin["band_statistic"] == "plane_support_share"
    assert margin["band_ratio"] == 1.0
    assert margin["band_margin"] < 0.0


# ------------------------------------------------------------------
# The class gate as a set: junction classes never block, hard
# ties do, and junction readings alone never split.
# ------------------------------------------------------------------

def test_hard_tie_class_blocks_the_split():
    facets = _split_ready_house_cover()
    # The same junction, but one shared border also carries a
    # ridge stamp: a structural tie into the house roof system.
    facets[0]["edge_classes"][0] = "ridge"
    facets[0]["_plane_support_samples"] = np.linspace(5.2, 6.9, 100)
    facets[0]["_plane_support_z"] = (5.2, 6.9)
    facets[0]["_plane_support_count"] = 100
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    margin = facets[1]["tagger_margin"]
    assert margin["hard_tie_classes"] == ["ridge"]
    assert margin["only_cover_junctions"] is False


# A house slope joined by two flat pieces of ONE plane: piece A
# reads cover_junction, piece B reads valley, and the pieces
# share no segment — the Hialeah839 round-18 shape.
_B0, _B1, _B2 = 25.9000, 25.9005, 25.9010
_L0, _L1, _L2, _L3 = -80.3000, -80.2995, -80.2990, -80.2985


def _two_piece_cover(cover_plane_b=None):
    house_ring = [
        [_B1, _L0, 5.05], [_B1, _L1, 5.05], [_B1, _L2, 5.05],
        [_B1, _L3, 5.05], [_B2, _L3, 6.90], [_B2, _L0, 6.90],
        [_B1, _L0, 5.05],
    ]
    house = _facet(
        "facet-1", house_ring, 17.0, 900.0,
        ["cover_junction", "eave", "valley", "eave", "ridge",
         "rake"],
        _HOUSE_PLANE,
        _point_z=(4.6, 6.9), _point_count=500,
        _plane_support_samples=np.linspace(5.3, 6.9, 50),
        _plane_support_z=(5.3, 6.9), _plane_support_count=50,
    )
    piece_a_ring = [
        [_B0, _L0, 4.90], [_B0, _L1, 4.90], [_B1, _L1, 5.00],
        [_B1, _L0, 5.00], [_B0, _L0, 4.90],
    ]
    piece_a = _facet(
        "facet-2", piece_a_ring, 2.0, 300.0,
        ["eave", "eave", "cover_junction", "eave"],
        _COVER_PLANE,
        _point_z=(4.90, 5.00), _point_count=120,
    )
    piece_b_ring = [
        [_B0, _L2, 4.90], [_B0, _L3, 4.90], [_B1, _L3, 5.00],
        [_B1, _L2, 5.00], [_B0, _L2, 4.90],
    ]
    piece_b = _facet(
        "facet-3", piece_b_ring, 2.0, 200.0,
        ["eave", "eave", "valley", "eave"],
        cover_plane_b or _COVER_PLANE,
        _point_z=(4.90, 5.00), _point_count=80,
    )
    return [house, piece_a, piece_b]


def test_coplanar_pieces_are_judged_as_one_component():
    facets = _two_piece_cover()
    _tag_detachable_sections(facets)
    # Piece B's only house border reads valley; judged apart it
    # would never be evaluated as a cover. On the pooled evidence
    # of the one physical surface, both pieces split, together.
    assert facets[1]["structure"] == "detachable"
    assert facets[2]["structure"] == "detachable"
    assert facets[1]["section_id"] == facets[2]["section_id"]
    margin = facets[2]["tagger_margin"]
    assert margin["member_indices"] == [1, 2]
    assert margin["external_classes"] == [
        "cover_junction", "valley",
    ]
    assert margin["hard_tie_classes"] == []
    assert margin["only_cover_junctions"] is True


def test_different_plane_piece_is_judged_apart():
    shifted = [0.0, math.tan(math.radians(2.0)), 0.5]
    facets = _two_piece_cover(cover_plane_b=shifted)
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "detachable"
    # Piece B is another surface, and its only border reads
    # valley: junction readings alone never split a section.
    assert facets[2]["structure"] == "main_house"
    margin = facets[2]["tagger_margin"]
    assert margin["member_indices"] == [2]
    assert margin["only_cover_junctions"] is False
    assert margin["hard_tie_classes"] == []


def test_valley_only_component_never_splits():
    facets = _two_piece_cover()
    facets = [facets[0], facets[2]]  # house + the valley piece
    _tag_detachable_sections(facets)
    assert facets[1]["structure"] == "main_house"
    margin = facets[1]["tagger_margin"]
    assert margin["verdict"] == "main_house"
    assert margin["only_cover_junctions"] is False


# ------------------------------------------------------------------
# The attach: plane support is a function of the planes and the
# pool, not of the facet partition.
# ------------------------------------------------------------------

def test_attach_computes_plane_support_from_the_pool():
    from pyproj import CRS, Transformer

    lat0, lon0 = 25.9, -80.3
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} "
        "+datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs(
        "EPSG:4326", local, always_xy=True
    )
    from_local = Transformer.from_crs(
        local, "EPSG:4326", always_xy=True
    )

    def ring_ll(x_lo, x_hi):
        corners = [(x_lo, -5.0), (x_hi, -5.0), (x_hi, 5.0),
                   (x_lo, 5.0)]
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
    # A point on plane 1's surface extended over facet 2's ring:
    # support follows the PLANE, not the territory.
    pts.append([2.0, 0.0, 0.2 * 2.0 + 10.0])
    # A point both planes explain equally (the seam): contested,
    # it supports neither.
    pts.append([0.0, 0.0, 10.0])
    _attach_point_height_evidence(facets, np.array(pts), to_local)
    assert facets[0]["_plane_support_count"] == 10
    assert facets[1]["_plane_support_count"] == 9
    lo, hi = facets[0]["_plane_support_z"]
    assert abs(lo - 9.2) < 1e-9
    assert abs(hi - 10.4) < 1e-9

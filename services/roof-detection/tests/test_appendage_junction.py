"""Appendage-junction evidence (pro-comparison fix round 6, item 1).

The live-verification residual at SW302 (15032 SW 302nd Ter): the
pipeline is deterministic within an environment, but on the
deployed box one ~3.0 lf seam of the patio cover's junction was
stamped `rake` where the local run stamped cover_junction only
(cross-environment float jitter on identical inputs), and
_tag_detachable_sections refused the split there — the same
address shipped main 1,896.2 + detachable 448.0 locally and a
lumped 2,344.2 live.

The cover facet exists because _scout_appendage_planes detected
its plane in returns no fitted plane explains. For a component of
such facets (marked `appendage_cover` by the pipeline), the
tagger reads the house junction from that plane evidence plus the
geometric junction tests: a perimeter stamp (rake/eave) on a seam
the seam table records as SHARED is a hugging artefact, not a
roof-system tie. These tests pin:

* the jitter case splits when the facet is appendage-marked;
* the identical stamps do NOT split unmarked (old behaviour);
* a real tie (hip) still blocks an appendage component;
* the eave-band corroboration (PR #477) still blocks an
  appendage component whose junction climbs the slope — the bar
  is not loosened.
"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import _tag_detachable_sections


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


def _house_and_cover(cover_seg2_class, junction_top_z=4.95, marked=True):
    """A pitched house facet and a near-flat cover sharing a
    two-segment junction. Segment 1 is stamped cover_junction on
    both sides; segment 2 carries `cover_seg2_class` on the
    cover's side (the jitter stamp) and cover_junction on the
    house's side. House ring z: eave-side low 4.64, top 6.90, so
    the band ratio at the default junction top (4.95) is ~0.14."""
    house_ring = [
        [25.9000, -80.3000, junction_top_z],
        [25.9000, -80.2995, junction_top_z - 0.05],
        [25.9000, -80.2990, junction_top_z - 0.10],
        [25.9009, -80.2990, 6.90],
        [25.9009, -80.3000, 6.90],
        [25.90045, -80.3005, 4.64],
        [25.9000, -80.3000, junction_top_z],
    ]
    cover_ring = [
        [25.9000, -80.3000, 5.04],
        [25.9000, -80.2995, 5.01],
        [25.9000, -80.2990, 4.99],
        [25.8995, -80.2990, 4.88],
        [25.8995, -80.3000, 4.90],
        [25.9000, -80.3000, 5.04],
    ]
    house = _facet(
        "facet-1", house_ring, 17.0, 900.0,
        ["cover_junction", "cover_junction", "rake", "ridge", "eave", "eave"],
    )
    cover = _facet(
        "facet-2", cover_ring, 2.0, 448.0,
        ["cover_junction", cover_seg2_class, "eave", "eave", "eave"],
        **({"appendage_cover": True} if marked else {}),
    )
    return [house, cover]


def test_appendage_junction_survives_a_rake_jitter_stamp():
    facets = _house_and_cover("rake")
    _tag_detachable_sections(facets)
    house, cover = facets
    assert house["structure"] == "main_house"
    assert cover["structure"] == "detachable"
    assert "appendage plane" in (cover.get("section_reason") or "")


def test_same_stamps_without_appendage_mark_do_not_split():
    facets = _house_and_cover("rake", marked=False)
    _tag_detachable_sections(facets)
    _house, cover = facets
    assert cover["structure"] == "main_house"
    assert "rake" in (cover.get("section_reason") or "")


def test_appendage_real_tie_still_blocks_the_split():
    facets = _house_and_cover("hip")
    _tag_detachable_sections(facets)
    _house, cover = facets
    assert cover["structure"] == "main_house"
    assert "hip" in (cover.get("section_reason") or "")


def test_appendage_band_corroboration_still_blocks():
    # Junction top at 5.90 on a 4.64–6.90 house slope: band ratio
    # ~0.56, past the 0.35 bar — the Heron protection, applied to
    # an appendage component. Cover top (5.04) still passes
    # below-eaves, so the band is the deciding test.
    facets = _house_and_cover("rake", junction_top_z=5.90)
    _tag_detachable_sections(facets)
    _house, cover = facets
    assert cover["structure"] == "main_house"
    assert "climbs to" in (cover.get("section_reason") or "")


def test_appendage_all_perimeter_stamps_still_split_on_plane_evidence():
    # The extreme jitter case: every junction segment stamped
    # rake on the cover's side. The appendage plane evidence plus
    # the geometric tests carry the verdict.
    facets = _house_and_cover("rake")
    facets[0]["edge_classes"][0] = "rake"
    facets[1]["edge_classes"][0] = "rake"
    _tag_detachable_sections(facets)
    _house, cover = facets
    assert cover["structure"] == "detachable"

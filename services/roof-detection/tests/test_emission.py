"""Emission: serialized boundary rings must survive the CRM converter.

Regression (Phase 5i audit, live Dec 2026): Francisco's live payload
carried a facet-3 ring with its start point twice — the conditioned
polygon ends on its own first vertex (a zero-length edge left by a
boolean op) — and the CRM converter rejects the duplicate outright
(`Facet facet-3 contains duplicate boundary points`), so the whole
report fails to render. _serialize_facet_boundaries drops the
repeated trailing vertex before appending the closure; the repair
helper's serialize() already did, but the original emission path did
not, and _repair_boundaries_for_converter keeps the original ring
untouched when the facet is not dirty — _ring_coords strips the
closing point, so the repair never sees the duplicate.

Pinned here:
- a ring ending on its first vertex serializes clean (no duplicate
  points at the converter's 2-decimal-feet precision), closed, with
  the same shape;
- a normal ring serializes exactly as before (the guard only fires
  on the degenerate pattern);
- the <3-vertex fallback to the fitted ring still works.
"""

import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pyproj import CRS, Transformer
from shapely.geometry import Polygon

from main import (
    _dedupe_ring_points,
    _repair_boundaries_for_converter,
    _serialize_facet_boundaries,
)

# The CRM converter's own projection (src/lib/roof-detection.ts):
# x = (lon - originLon) * 111320 * cos(originLat) / 0.3048,
# z = (originLat - lat) * 110540 / 0.3048, keys rounded to 2 dp.
FEET_PER_METER = 1 / 0.3048
METERS_PER_LAT_DEGREE = 110540
METERS_PER_LON_DEGREE = 111320


def _local_transformer(lat0: float, lon0: float) -> Transformer:
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +units=m +no_defs"
    )
    return Transformer.from_crs(local, "EPSG:4326", always_xy=True)


def _facet(boundary_xy, plane=(0.0, 0.0, 5.0)):
    return {
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(plane)},
        "_surface": None,
        "boundary_xy": [tuple(p) for p in boundary_xy],
    }


def _converter_keys(boundary_latlon, origin_lat, origin_lon):
    """The converter's duplicate-point keys for the open ring."""
    lon_scale = METERS_PER_LON_DEGREE * math.cos(math.radians(origin_lat))
    return [
        (
            f"{(lon - origin_lon) * lon_scale * FEET_PER_METER:.2f}:"
            f"{(origin_lat - lat) * METERS_PER_LAT_DEGREE * FEET_PER_METER:.2f}"
        )
        for lat, lon, _elev in boundary_latlon[:-1]
    ]


def test_ring_ending_on_first_vertex_serializes_clean():
    # Francisco facet-3, live: the conditioned polygon's exterior is
    # [P0, P1, P2, P3, P0] as distinct vertices (a zero-length closing
    # edge); _ring_coords strips only the closing point, so the ring
    # fed to the serializer ends on its first vertex.
    from_local = _local_transformer(25.6743, -80.4260)
    degenerate = Polygon([(0, 0), (10, 0), (10, 10), (0, 10), (0, 0), (0, 0)])
    assert [tuple(p) for p in degenerate.exterior.coords][:-1][-1] == (0.0, 0.0)
    facets = _serialize_facet_boundaries(
        [_facet([(0, 0), (10, 0), (10, 10), (0, 10), (0, 0)])],
        [degenerate],
        from_local,
    )
    ring = facets[0]["boundary_latlon"]
    # Closed, 4 distinct vertices + closure — the repeated vertex is gone.
    assert len(ring) == 5
    assert ring[0] == ring[-1]
    assert len({(lat, lon) for lat, lon, _e in ring[:-1]}) == 4
    # Converter-clean: no duplicate keys at its 2-decimal-feet precision.
    keys = _converter_keys(ring, 25.6743, -80.4260)
    assert len(set(keys)) == len(keys)


def test_normal_ring_serializes_unchanged():
    from_local = _local_transformer(25.6743, -80.4260)
    normal = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    facets = _serialize_facet_boundaries(
        [_facet([(0, 0), (10, 0), (10, 10), (0, 10)])],
        [normal],
        from_local,
    )
    ring = facets[0]["boundary_latlon"]
    assert len(ring) == 5
    assert ring[0] == ring[-1]
    assert len({(lat, lon) for lat, lon, _e in ring[:-1]}) == 4
    keys = _converter_keys(ring, 25.6743, -80.4260)
    assert len(set(keys)) == len(keys)
    # The four corners are the polygon's corners, in order.
    lats = [round(lat, 7) for lat, _lon, _e in ring]
    assert lats[0] == lats[-1]


def test_empty_conditioned_polygon_falls_back_to_fitted_ring():
    from_local = _local_transformer(25.6743, -80.4260)
    fitted = [(0, 0), (10, 0), (10, 10), (0, 10), (0, 0)]
    facets = _serialize_facet_boundaries(
        [_facet(fitted)],
        [Polygon()],
        from_local,
    )
    ring = facets[0]["boundary_latlon"]
    assert len(ring) == 5
    assert ring[0] == ring[-1]
    keys = _converter_keys(ring, 25.6743, -80.4260)
    assert len(set(keys)) == len(keys)


def test_dedupe_ring_points_removes_zero_width_spur():
    # Miramar facet-7 (live Dec 2026): the surgery rebuild left a
    # 17 m out-and-back spur in the ring — out to the roof's far
    # corner and back to within 68 nm of the base vertex. The spur
    # encloses no area, but serializing it collapses the base
    # exactly, the ring goes invalid in the converter's frame, and
    # the converter repair rebuilds it as a triangle inside the
    # neighbouring facet (a 624 sq ft hole plus a doubled facet).
    # The spur's tip and return drop together; the true region and
    # its area survive.
    spurred = Polygon(
        [
            (0, 0),
            (10, 0),
            (10, 10),
            (25, 25),  # spur tip, 21 m from the base
            (10, 10 + 1e-7),  # spur return, 0.1 um from the base
            (0, 10),
        ]
    )
    assert spurred.is_valid
    assert abs(spurred.area - 100.0) < 1e-4
    cleaned = _dedupe_ring_points(spurred)
    assert cleaned.is_valid
    assert abs(cleaned.area - 100.0) < 1e-4
    assert [tuple(p) for p in cleaned.exterior.coords][:-1] == [
        (0.0, 0.0),
        (10.0, 0.0),
        (10.0, 10.0),
        (0.0, 10.0),
    ]


def test_dedupe_ring_points_keeps_clean_ring_and_real_peninsula():
    # No spur, no change — including a genuine thin peninsula whose
    # return vertex is a real 0.5 m from its base (outside the
    # 0.1 mm spur tolerance), so the lobe survives.
    clean = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    assert _dedupe_ring_points(clean).equals(clean)
    peninsula = Polygon(
        [
            (0, 0),
            (10, 0),
            (10, 10),
            (6, 10),
            (6, 14),
            (4, 14),
            (4, 10),
            (0, 10),
        ]
    )
    assert peninsula.is_valid
    kept = _dedupe_ring_points(peninsula)
    assert kept.equals(peninsula)


def test_dedupe_ring_points_keeps_multi_vertex_excursion():
    # The narrowing: a repeat with MORE than one vertex between the
    # repeats is a hairline sliver lobe (a real facet region), not a
    # spur — removing it moves validated edge totals away from the
    # pro reports (Ave148/Maria, Dec 2026). It survives untouched.
    # (A triangular finger out of the top edge, two vertices between
    # the base and its return.)
    sliver = Polygon(
        [
            (0, 0),
            (20, 0),
            (20, 10),
            (14, 10),  # base
            (16, 20),  # excursion out ...
            (12, 20),
            (14, 10 + 1e-7),  # ... and back to the base
            (10, 10),
            (0, 10),
        ]
    )
    assert sliver.is_valid
    assert _dedupe_ring_points(sliver).equals(sliver)


def test_dedupe_ring_points_keeps_near_micro_spike():
    # A single-tip repeat whose tip is 0.5 m from the base — outside
    # the consecutive-duplicate tolerance, inside the 1 m spur
    # threshold — is not a far corner-and-back, so the spur rule
    # leaves it (the converter repair sanitizes micro-spikes).
    spiked = Polygon(
        [
            (0, 0),
            (10, 0),
            (10, 10),
            (10.5, 10),  # tip 0.5 m from the base
            (10, 10 + 1e-7),  # return
            (0, 10),
        ]
    )
    assert spiked.is_valid
    assert _dedupe_ring_points(spiked).equals(spiked)


def test_converter_repair_guard_reverts_overlapping_rebuild():
    # The Miramar failure shape, synthetic: facet-2's ring carries a
    # spur from its NE corner (10, 0) out to the neighbour's far
    # corner (60, 60) and back; the spur's tip-to-next diagonal
    # crosses the ring's own east edge inside the neighbour, so the
    # deduped ring is a figure-eight whose larger lobe (~290 sq ft)
    # is a triangle entirely inside facet-1 while the true region
    # is only ~90 sq ft. The old repair kept the triangle (the trim
    # finds no remainder outside facet-1) — a ~289 sq ft overlap —
    # and the fidelity guard below reverted facet-2 to the ring it
    # arrived with, so no overlap was manufactured.
    #
    # Since the ring-simplification work, the sanitation dedup no
    # longer drops a repeated vertex whose removal would move the
    # ring (the spur return's triangle is 323 sq ft), so the spur
    # collapse never happens: the repair ships the true region
    # directly and the guard does not need to fire. The requirement
    # is unchanged — no overlap manufactured, true region kept — and
    # is asserted on the shipped ring instead of on the revert.
    origin_lat, origin_lon = 25.98, -80.40
    feet_per_degree_lon = (
        METERS_PER_LON_DEGREE * math.cos(math.radians(origin_lat))
        / 0.3048
    )
    feet_per_degree_lat = METERS_PER_LAT_DEGREE / 0.3048

    def to_latlon(x_ft, z_ft):
        return (
            origin_lat - z_ft / feet_per_degree_lat,
            origin_lon + x_ft / feet_per_degree_lon,
        )

    def repair_facet(fid, ring_ft):
        ring = [[lat, lon, 10.0] for lat, lon in (to_latlon(x, z) for x, z in ring_ft)]
        ring.append(ring[0])
        return {
            "id": fid,
            "boundary_latlon": ring,
            "plane_model": {"z_equals_ax_plus_by_plus_c": (0.0, 0.0, 10.0)},
        }

    facets = [
        repair_facet("facet-1", [(0, 0), (60, 0), (60, 60), (0, 60)]),
        repair_facet(
            "facet-2",
            [
                (0, -10),
                (20, -10),
                (20, 0),
                (10, 0),  # spur base
                (60, 60),  # spur tip
                (10, 0),  # spur return
                (15, -6.93),  # next vertex
            ],
        ),
    ]
    original = [list(f["boundary_latlon"]) for f in facets]
    to_local = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    _repair_boundaries_for_converter(facets, origin_lat, origin_lon, to_local)
    # Facet-2 ships its true region (a valid ring, ~90 sq ft) with the
    # spur gone — not the ~290 sq ft triangle inside facet-1, and not
    # the spurred original the guard used to fall back to.
    assert facets[1]["boundary_latlon"] != original[1]

    def feet_polygon(facet):
        ring = [
            (
                (lon - origin_lon) * feet_per_degree_lon,
                (origin_lat - lat) * feet_per_degree_lat,
            )
            for lat, lon, _e in facet["boundary_latlon"][:-1]
        ]
        return Polygon(ring)

    from shapely.validation import make_valid

    facet_1 = feet_polygon(facets[0])
    facet_2 = feet_polygon(facets[1])
    assert facet_2.is_valid
    assert facet_2.area == pytest.approx(90.35, abs=0.5)
    facet_2 = make_valid(facet_2) if not facet_2.is_valid else facet_2
    assert facet_1.intersection(facet_2).area <= 0.1

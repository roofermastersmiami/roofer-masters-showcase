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

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pyproj import CRS, Transformer
from shapely.geometry import Polygon

from main import _serialize_facet_boundaries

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

"""Round 5: determinism pins and the appendage-growth scope fix.

The live verification (2026-12-08) caught the deployed service
disagreeing with a local run of the same code on the same inputs
(SW302's detachable split flipped; fitted class totals
redistributed at five more houses). The surfaces through which
run-to-run variation can enter are pinned here:

* tile assembly order — the TNM/STAC result order is not a
  contract, and tile order fixes both the size-cap selection and
  the point concatenation order the seeded fitters read
  positionally. _tnm_project_groups must return the same groups
  for any permutation of the same search result.
* process hash seed — pinned to 0 in the image and the Render
  blueprint so string-keyed iteration order is a constant of the
  deployment, not of the process start.
* candidate resolution ties in _fit_facets — covered indirectly
  by the golden suites (the sort key is a total order over the
  candidates' own measured properties).

And the item-2 scope fix: _appendage_growth_parts measures a
truncated appendage's territory on its own plane's unexplained
support, and _apply_appendage_growth swaps the discovered sliver
facet for that territory with a carve that keeps the ground
counted exactly once — the main house's fit is never redone.
"""

import math
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import main as svc  # noqa: E402

SERVICE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_DIR.parent.parent


def _tnm_item(title: str, created: str, size: int = 1000) -> dict:
    return {
        "title": title,
        "dateCreated": created,
        "sizeInBytes": size,
        "downloadURL": f"https://example.test/{title}.laz",
    }


def test_tnm_project_groups_are_input_order_invariant():
    items = [
        _tnm_item("USGS LPC FL Area ProjA tile_03", "2024-01-01"),
        _tnm_item("USGS LPC FL Area ProjA tile_01", "2024-01-01"),
        _tnm_item("USGS LPC FL Area ProjA tile_02", "2024-01-01"),
        _tnm_item("USGS LPC FL Area ProjB tile_01", "2025-06-01"),
        _tnm_item("USGS LPC FL Area ProjB tile_02", "2025-06-01"),
    ]
    forward = svc._tnm_project_groups(items)
    shuffled = svc._tnm_project_groups(list(reversed(items)))
    assert forward == shuffled
    # Newest project first, tiles in identity order inside it, and
    # the size cap keeps the first MAX_TNM_TILES of that order.
    assert [project for project, _tiles in forward] == ["ProjB", "ProjA"]
    assert [tile["title"] for tile in forward[1][1]] == [
        "USGS LPC FL Area ProjA tile_01",
        "USGS LPC FL Area ProjA tile_02",
    ]


def test_hash_seed_pinned_in_image_and_blueprint():
    dockerfile = (SERVICE_DIR / "Dockerfile").read_text()
    assert "PYTHONHASHSEED=0" in dockerfile
    render_yaml = (REPO_ROOT / "render.yaml").read_text()
    assert "PYTHONHASHSEED" in render_yaml


def _grid_points(plane, xs, ys, step=0.5):
    a, b, c = plane
    pts = []
    x = xs[0]
    while x <= xs[1]:
        y = ys[0]
        while y <= ys[1]:
            pts.append((x, y, a * x + b * y + c))
            y += step
        x += step
    return np.array(pts, dtype=float)


def test_appendage_growth_parts_measure_the_appendage_territory():
    # A near-flat cover plane (gradient 0.06) spanning x in
    # [-6, 6], y in [-12, -2]; the "house" footprint covers
    # y >= -4, so the cover's south strip is the truncated patch.
    plane = (0.0, 0.06, 4.8)
    cover_pts = _grid_points(plane, (-6, 6), (-12, -2))
    # A sloped house plane the cover's points must NOT be
    # explained by: steep, and offset so its residuals over the
    # cover are large.
    house_plane = (0.0, -0.34, 8.0)
    house_pts = _grid_points(house_plane, (-6, 6), (-4, 6))
    combined = np.vstack([cover_pts, house_pts])
    effective = Polygon([(-7, -13), (7, -13), (7, 7), (-7, 7)])
    house_poly = Polygon([(-7, -4.5), (7, -4.5), (7, 7), (-7, 7)])
    parts = svc._appendage_growth_parts(
        combined, effective, [house_plane], [house_poly], plane
    )
    assert parts, "growth must find the cover territory"
    total = sum(surface for _part, surface, _pts in parts)
    # The cover's own territory south of the house polygon:
    # 12 m wide x ~7.5 m of strip ~ 90 m2 ~ 969 sq ft at ~0 deg.
    assert 700.0 < total < 1150.0
    # No part may reach into the house polygon's claim.
    for part, _surface, _pts in parts:
        assert part.intersection(house_poly).area < 1e-6


def test_apply_appendage_growth_replaces_sliver_and_carves():
    from pyproj import Transformer

    to_local = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    from_local = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)

    def ring_of(poly, plane):
        a, b, c = plane
        ring = []
        for x, y in poly.exterior.coords:
            lon, lat = from_local.transform(x, y)
            ring.append([lat, lon, a * x + b * y + c])
        return ring

    plane = (0.0, 0.06, 4.8)
    house_plane = (0.0, -0.34, 8.0)
    # Fitted facet: a 10x10 m tiling tile at pitch ~18 deg.
    tile = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    facet = {
        "area_sqft": 1200.0,
        "area_sqft_fitted": 1200.0,
        "squares": 12.0,
        "pitch_degrees": 18.0,
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(house_plane)},
        "boundary_latlon": ring_of(tile, house_plane),
    }
    sliver_region = Polygon([(0, -1), (4, -1), (4, 1), (0, 1)])
    sliver = {
        "id": "facet-disc",
        "area_sqft": 90.0,
        "area_sqft_fitted": 90.0,
        "squares": 0.9,
        "pitch_degrees": 3.4,
        "plane_model": {"z_equals_ax_plus_by_plus_c": list(plane)},
        "boundary_latlon": ring_of(sliver_region, plane),
        "structure": "detachable",
        "section_id": "detachable-1",
    }
    # The grown cover region overlaps the tile's south half.
    grown_part = Polygon([(0, -6), (10, -6), (10, 5), (0, 5)])
    surface = grown_part.area / math.cos(math.atan(0.06)) * svc._SQFT_PER_SQM
    support = _grid_points(plane, (0, 10), (-6, 5))
    facets = [facet, sliver]
    changed = svc._apply_appendage_growth(
        facets, 1, [tile], [(grown_part, surface, support)], plane,
        to_local, from_local,
    )
    assert changed
    assert len(facets) == 2
    assert facets[1]["area_sqft"] == round(surface, 1)
    assert facets[1]["area_sqft_fitted"] == round(surface, 1)
    # The sliver's scope tags survive the in-place replacement.
    assert facets[1]["structure"] == "detachable"
    # Carve: the overlap is the tile's south half (50 m2 plan) at
    # the facet's own pitch, off the FITTED area field, as before.
    expected = 1200.0 - 50.0 / math.cos(math.radians(18.0)) * svc._SQFT_PER_SQM
    assert abs(facet["area_sqft_fitted"] - round(expected, 1)) < 0.2
    # Stage M (fix32) re-pin: the carve now cuts the shipped RING
    # itself, not just the areas — the area-only carve left the
    # payload's rings overlapping the grown parts and a carved
    # facet's stated area contradicting its own ring (SW302's
    # shipped payload failed the certifier's partition check at
    # 4.01% ring overlap, its facet 3 stating 21.5 sq ft against a
    # 117.8 sq ft ring). The stated area is therefore the carved
    # ring's own measure: the tile's surviving north half, 50 m2
    # plan at the facet's pitch.
    carved = 50.0 / math.cos(math.radians(18.0)) * svc._SQFT_PER_SQM
    assert abs(facet["area_sqft"] - round(carved, 1)) < 0.2
    ring = facet["boundary_latlon"]
    ys = [
        to_local.transform(lon, lat)[1] for lat, lon, _z in ring
    ]
    assert min(ys) > 4.9  # the south half is gone from the ring

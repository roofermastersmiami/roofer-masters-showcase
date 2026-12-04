"""Ring simplification (workstream 1): shared-graph Douglas-Peucker
simplification of facet boundaries at emission. Synthetic geometry
only; the validation houses are covered by the replay gate (see
results-ring-simplify/ in the validation workspace)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import math

import pytest
from shapely.geometry import Polygon
from shapely.ops import unary_union

from main import (
    _chain_is_smooth_arc,
    _condition_tiling_for_emission,
    _simplify_tiling_chains,
)

OUTLINE = Polygon([(0, 0), (20, 0), (20, 12), (0, 12)])


def _staircase_seam():
    """An axis-aligned raster staircase approximating the diagonal
    seam from (8, 0) to (20, 10): 0.35 m cell steps, east then
    north, hugging the line y = 5(x - 8) / 6 — the shape the DSM
    labelling draws (Miramar's 1~2 chain: 0.35 m steps, ~0.25 m
    off the true line). The seam ends mid-edge (not on the outline
    corner) so the graph's micro-contraction cannot strand a corner
    triangle between the seam end and the corner."""
    cell = 0.35
    raw = [(8.0, 0.0)]
    x, y = 8.0, 0.0
    while x < 20.0 - 1e-9:
        x_next = min(20.0, x + cell)
        raw.append((x_next, y))
        y_next = (10.0 / 12.0) * (x_next - 8.0)
        while y < y_next - 1e-9:
            y = min(y_next, y + cell)
            raw.append((x_next, y))
        x = x_next
    # The seam leaves/enters the outline diagonally: drop any
    # generated vertex lying ON the outline edges (a staircase step
    # along the bottom or right edge would make the facet rings
    # self-intersect where the outline edge retraces it).
    interior = [
        (vx, vy) for vx, vy in raw if 8.0 < vx < 20.0 and 0.0 < vy < 10.0
    ]
    return [(8.0, 0.0)] + interior + [(20.0, 10.0)]


def _staircase_tiling():
    seam = _staircase_seam()
    left = Polygon([(0, 0)] + seam + [(20, 12), (0, 12)])
    right = Polygon(seam[::-1] + [(20, 0)])
    return left, right


def test_staircase_seam_simplifies_on_the_shared_graph():
    left, right = _staircase_tiling()
    conditioned = _condition_tiling_for_emission([left, right])
    assert conditioned is not None
    assert len(conditioned) == 2
    # Both rings lost the staircase: a handful of vertices each.
    for poly in conditioned:
        assert len(list(poly.exterior.coords)) <= 8
    # Still an exact tiling: no overlap, union is the outline.
    assert conditioned[0].intersection(conditioned[1]).area < 1e-6
    assert abs(unary_union(conditioned).area - OUTLINE.area) < 1e-6
    # Areas hold (the chord replaces the staircase, not the roof).
    # The 5% band is the fixture's one-sided teeth: every tooth sits
    # below the true line, so the chord shifts ~2.5 sq m between the
    # facets; real staircases alternate sides of the line and the
    # shift cancels (the replay gate pins per-facet ring areas on
    # real houses). The union stays exact — see below.
    assert conditioned[0].area == pytest.approx(left.area, rel=0.05)
    assert conditioned[1].area == pytest.approx(right.area, rel=0.05)
    # The shared boundary is still exactly one geometry in both
    # facets. Its longest piece is the straight seam (the graph's
    # micro-contraction may strand a short sliver edge where the
    # seam meets the outline — a pre-existing _boundary_chains
    # artifact, ~0.05 m at the junction, invisible at sketch scale).
    # The seam piece is the straight chord's length, not the
    # staircase's (~40% longer), and the total shared length is
    # shorter than the staircase too.
    shared = conditioned[0].boundary.intersection(conditioned[1].boundary)
    straight = math.hypot(12.0, 10.0)
    parts = list(shared.geoms) if hasattr(shared, "geoms") else [shared]
    assert abs(max(p.length for p in parts) - straight) < 0.3
    assert shared.length < 0.9 * (
        sum(
            math.hypot(b[0] - a[0], b[1] - a[1])
            for a, b in zip(_staircase_seam(), _staircase_seam()[1:])
        )
    )


def test_real_corner_survives_simplification():
    # A seam with a genuine kink at (13, 6): 3 m off its chord, so
    # Douglas-Peucker must keep the corner vertex.
    seam = [(10.0, 0.0), (13.0, 6.0), (10.0, 12.0)]
    left = Polygon([(0, 0)] + seam + [(0, 12)])
    right = Polygon(seam[::-1] + [(20, 0), (20, 12)])
    conditioned = _condition_tiling_for_emission([left, right])
    assert conditioned is not None
    ring = list(conditioned[0].exterior.coords)
    assert (13.0, 6.0) in ring


def test_junction_endpoints_never_move():
    left, right = _staircase_tiling()
    before = {v for p in (left, right) for v in p.exterior.coords}
    conditioned = _condition_tiling_for_emission([left, right])
    assert conditioned is not None
    # The seam's endpoints are junctions: they survive byte-identical.
    for end in ((8.0, 0.0), (20.0, 12.0)):
        assert any(
            end in list(poly.exterior.coords) for poly in conditioned
        )
    # Every shipped vertex is an original vertex or a graph vertex
    # within the micro-contraction radius of one (the rebuild re-nodes
    # at contracted midpoints); no vertex is invented or moved far.
    after = [v for p in conditioned for v in p.exterior.coords]
    for v in after:
        assert min(
            math.hypot(v[0] - w[0], v[1] - w[1]) for w in before
        ) <= 0.15 + 1e-9


def test_smooth_arc_chain_is_left_alone():
    # A cone rim arc: radius 3 m, 90 degrees, sampled every ~0.35 m.
    # The arc guard must skip it — chorded arc segments would visibly
    # facet the rim — while a staircase over the same span simplifies.
    arc = [
        (3.0 * math.cos(t), 3.0 * math.sin(t))
        for t in [math.radians(a) for a in range(0, 91, 7)]
    ]
    assert _chain_is_smooth_arc(arc)
    assert not _chain_is_smooth_arc(_staircase_seam())
    chains = [{"verts": list(arc), "pair": frozenset((0, 1))}]
    assert _simplify_tiling_chains(chains, 0.30) is False
    assert chains[0]["verts"] == list(arc)


def test_staircase_chain_simplifies_to_its_chord():
    seam = _staircase_seam()
    chains = [{"verts": list(seam), "pair": frozenset((0, 1))}]
    assert _simplify_tiling_chains(chains, 0.30) is True
    kept = chains[0]["verts"]
    assert kept[0] == seam[0] and kept[-1] == seam[-1]
    # Every tooth sits within tolerance of the true line, so the
    # whole staircase collapses to the one straight segment.
    assert kept == [seam[0], seam[-1]]


def test_closed_island_ring_is_untouched():
    ring = [(5.0, 5.0), (7.0, 5.0), (7.0, 7.0), (5.0, 7.0), (5.0, 5.0)]
    chains = [{"verts": list(ring), "pair": frozenset((0,))}]
    assert _simplify_tiling_chains(chains, 0.30) is False
    assert chains[0]["verts"] == list(ring)


# --- converter-repair dedup guard -------------------------------------
# Miramar facet-3 (Dec 2026): the repair stage's dedup dropped the
# second visit of a pinched ring's self-touch point (a repeat of an
# earlier vertex within 0.01 ft), un-pinching the ring across a 66.9
# sq ft triangle — facet-3 grew by 6.2 sq m and the trim below
# amputated facet-5 by 5.3 sq m and facet-8 by 1.2 sq m. The dedup
# must only drop a repeat when removing it cannot move the ring.

ORIGIN_LAT, ORIGIN_LON = 25.980217, -80.399783


def _feet_to_latlon(x_ft: float, z_ft: float) -> tuple[float, float]:
    feet_per_degree_lon = 111320.0 * math.cos(math.radians(ORIGIN_LAT)) / 0.3048
    feet_per_degree_lat = 110540.0 / 0.3048
    return (
        ORIGIN_LAT - z_ft / feet_per_degree_lat,
        ORIGIN_LON + x_ft / feet_per_degree_lon,
    )


def _repair_facet(ring_ft, facet_id):
    from pyproj import CRS, Transformer

    boundary = [[lat, lon, 0.0] for lat, lon in
                (_feet_to_latlon(x, z) for x, z in ring_ft)]
    boundary.append(boundary[0])
    return {
        "id": facet_id,
        "boundary_latlon": boundary,
        "plane_model": {"z_equals_ax_plus_by_plus_c": (0.0, 0.0, 0.0)},
        "pitch_degrees": 0.0,
        "area_sqft": 0.0,
    }


def _repair_plan_area_sqft(facet) -> float:
    feet_per_degree_lon = 111320.0 * math.cos(math.radians(ORIGIN_LAT)) / 0.3048
    feet_per_degree_lat = 110540.0 / 0.3048
    ring = [((lon - ORIGIN_LON) * feet_per_degree_lon,
             (ORIGIN_LAT - lat) * feet_per_degree_lat)
            for lat, lon, _e in facet["boundary_latlon"][:-1]]
    poly = Polygon(ring)
    if not poly.is_valid:
        poly = poly.buffer(0)
    return poly.area


def _run_repair(facets):
    from pyproj import CRS, Transformer
    from main import _repair_boundaries_for_converter

    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={ORIGIN_LAT} +lon_0={ORIGIN_LON} "
        "+datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    _repair_boundaries_for_converter(
        facets, ORIGIN_LAT, ORIGIN_LON, to_local
    )


def test_pinched_ring_keeps_its_area_and_neighbour():
    # Facet A: a 40x40 ft square whose ring runs a zero-width slit
    # from the top edge down to (20, 20) and back — it visits
    # (20, 40) twice. True area 1600 sq ft. Facet B sits above it,
    # sharing the y=40 edge.
    slit = [(0, 0), (40, 0), (40, 40), (20, 40), (20, 20), (20, 40), (0, 40)]
    top = [(0, 40), (40, 40), (40, 60), (0, 60)]
    facets = [_repair_facet(slit, "facet-a"), _repair_facet(top, "facet-b")]
    _run_repair(facets)
    assert _repair_plan_area_sqft(facets[0]) == pytest.approx(1600.0, abs=0.5)
    assert _repair_plan_area_sqft(facets[1]) == pytest.approx(800.0, abs=0.5)
    # The two shipped rings must not overlap (the trim must not have
    # needed to cut either of them).
    ra = Polygon(
        [((lon - ORIGIN_LON) * 111320.0 * math.cos(math.radians(ORIGIN_LAT)) / 0.3048,
          (ORIGIN_LAT - lat) * 110540.0 / 0.3048)
         for lat, lon, _e in facets[0]["boundary_latlon"][:-1]]
    )
    rb = Polygon(
        [((lon - ORIGIN_LON) * 111320.0 * math.cos(math.radians(ORIGIN_LAT)) / 0.3048,
          (ORIGIN_LAT - lat) * 110540.0 / 0.3048)
         for lat, lon, _e in facets[1]["boundary_latlon"][:-1]]
    )
    # Overlap must stay under the validator's own 0.1 sq ft
    # threshold — the residual is 7 dp lat/lon rounding noise.
    assert ra.intersection(rb).area < 0.1


def test_consecutive_duplicate_still_dropped():
    # A true consecutive duplicate carries no geometry: the dedup
    # must still remove it (the converter rejects duplicate points).
    ring = [(0, 0), (40, 0), (40, 0), (40, 40), (0, 40)]
    facets = [_repair_facet(ring, "facet-a")]
    _run_repair(facets)
    shipped = facets[0]["boundary_latlon"][:-1]
    assert len(shipped) == 4
    assert _repair_plan_area_sqft(facets[0]) == pytest.approx(1600.0, abs=0.5)

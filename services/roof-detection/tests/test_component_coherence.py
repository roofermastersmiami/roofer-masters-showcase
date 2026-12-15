"""Stage BA (fix72): cross-component border coherence + the final
partition guard.

Stage AZ (fix71) proved NW60's main-ridge shortfall was a
partition-integrity failure between two straightening components:
_tiling_components groups by boundary INTERSECTION, so facet 1 —
whose border runs parallel to facet 0's across the 0.02 m
emission moat without touching it — stitches as a SINGLETON, its
entire 17.06 m east border collapses to one chord, and facet 0
keeps its staircase trace. The shipped set overlaps by
0.6663 m^2, loses 2.26 m^2 of pair union, and no guard sees it:
disjointness arbitration runs only inside a component.

Pinned here, on synthetic geometry replicating that mechanism
(a large facet with a staircase east border; a smaller facet
across a 0.02 m moat whose shipped west border is the collapsed
chord):
- the pair sits in different components and the shipped set is a
  non-partition the final guard (_worst_pair_overlap) trips on —
  the AZ-era geometry would have been caught;
- _incoherent_cross_pairs flags the pair on overlap, and on
  trace separation alone (the gap-only variant);
- _resolve_incoherent_pair re-draws the smaller facet's border
  onto the larger facet's shipped trace: disjoint afterwards,
  the pair's union restored, the facet inside its area band;
- a coherent shipped set (the input rings themselves) is never
  flagged;
- resolution declines when the redraw would break the per-facet
  area band.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shapely.geometry import Polygon

from main import (
    _COHERENCE_OVERLAP_M2,
    _incoherent_cross_pairs,
    _resolve_incoherent_pair,
    _tiling_components,
    _worst_pair_overlap,
)


def _staircase_border(x_lo, x_hi, y_top, y_bot, step=1.0):
    """A staircase polyline from (x_lo, y_top) to (x_hi, y_bot):
    alternating x between the two values every `step` metres of y."""
    pts = [(x_lo, y_top)]
    y = y_top
    x = x_lo
    while y - step > y_bot:
        y -= step
        pts.append((x, y))
        x = x_hi if x == x_lo else x_lo
        pts.append((x, y))
    pts.append((x, y_bot))
    return pts


def _az_pair():
    """The AZ mechanism in miniature (AM frame, metres): facet 0
    large, staircase east border; facet 1 smaller, east of it,
    west border the same staircase shifted +0.02 m (the moat)."""
    y_top, y_bot = 6.0, -12.0
    east0 = _staircase_border(0.30, 0.40, y_top, y_bot)
    facet0 = Polygon(
        [(-10.0, y_top)] + east0 + [(-10.0, y_bot)]
    )
    # Facet 1's trace is the same staircase shifted east so the
    # traces run parallel across the moat (nearest approach
    # 0.02 m) and never touch.
    east1 = _staircase_border(0.42, 0.52, y_top, y_bot)
    facet1 = Polygon(east1 + [(8.0, y_bot), (8.0, y_top)])
    return facet0, facet1


def _az_shipped(facet0, facet1):
    """Facet 1 as AZ shipped it: the whole west border collapsed
    to a single chord that crosses facet 0's trace (overlap lens
    on one stretch, gap on the other). Facet 0 keeps its trace."""
    y_top, y_bot = 6.0, -12.0
    chord1 = Polygon(
        [(0.0, y_top), (8.0, y_top), (8.0, y_bot), (0.45, y_bot)]
    )
    return [facet0, chord1]


def test_az_pair_sits_in_different_components():
    facet0, facet1 = _az_pair()
    comps = _tiling_components([facet0, facet1])
    assert len(comps) == 2


def test_az_shipped_set_trips_the_partition_guard():
    facet0, facet1 = _az_pair()
    shipped = _az_shipped(facet0, facet1)
    pair, worst = _worst_pair_overlap(shipped)
    assert pair == (0, 1)
    assert worst > _COHERENCE_OVERLAP_M2
    # The input tiling itself is an exact partition.
    assert _worst_pair_overlap([facet0, facet1])[1] <= 1e-6


def test_incoherence_detected_on_overlap():
    facet0, facet1 = _az_pair()
    shipped = _az_shipped(facet0, facet1)
    found = _incoherent_cross_pairs([facet0, facet1], shipped)
    assert [(i, j) for i, j, _ in found] == [(0, 1)]
    assert "overlap" in found[0][2]


def test_incoherence_detected_on_separation_alone():
    facet0, facet1 = _az_pair()
    # The chord falls entirely EAST of facet 0's trace: no
    # overlap, only a gap strip and two divergent traces.
    y_top, y_bot = 6.0, -12.0
    gapped1 = Polygon(
        [(0.55, y_top), (8.0, y_top), (8.0, y_bot), (0.55, y_bot)]
    )
    shipped = [facet0, gapped1]
    assert _worst_pair_overlap(shipped)[1] <= _COHERENCE_OVERLAP_M2
    found = _incoherent_cross_pairs([facet0, facet1], shipped)
    assert [(i, j) for i, j, _ in found] == [(0, 1)]
    assert "separated" in found[0][2]


def test_resolution_restores_the_partition():
    facet0, facet1 = _az_pair()
    shipped = _az_shipped(facet0, facet1)
    candidate = _resolve_incoherent_pair(
        [facet0, facet1], shipped, 0, 1
    )
    assert candidate is not None
    resolved = [facet0, candidate]
    assert _worst_pair_overlap(resolved)[1] <= _COHERENCE_OVERLAP_M2
    # The pair's union is restored to the input pair's union
    # (the lost strip is re-awarded; the lens is cut).
    input_union = facet0.union(facet1).area
    resolved_union = facet0.union(candidate).area
    assert abs(resolved_union - input_union) < 0.05 * input_union
    # The smaller facet stays inside the pass's area band.
    assert 0.80 * facet1.area <= candidate.area <= 1.15 * facet1.area
    # And the pair is coherent afterwards.
    assert _incoherent_cross_pairs([facet0, facet1], resolved) == []


def test_coherent_set_is_never_flagged():
    facet0, facet1 = _az_pair()
    assert _incoherent_cross_pairs([facet0, facet1], [facet0, facet1]) == []


def test_resolution_declines_when_the_band_would_break():
    facet0, facet1 = _az_pair()
    # Facet 1 shipped almost entirely inside facet 0: cutting the
    # overlap away leaves a sliver far below the area band, so
    # the redraw must decline (the caller falls back / refuses).
    swallowed = Polygon(
        [(-5.0, 5.0), (0.35, 5.0), (0.35, -11.0), (-5.0, -11.0)]
    )
    shipped = [facet0, swallowed]
    assert _incoherent_cross_pairs([facet0, facet1], shipped)
    assert _resolve_incoherent_pair([facet0, facet1], shipped, 0, 1) is None

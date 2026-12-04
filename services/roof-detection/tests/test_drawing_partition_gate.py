"""The _drawing_partition area gate is direction-aware.

The symmetric 10% test this replaces vetoed the drawing whenever the
partition and the fitted union differed by more than a tenth in
EITHER direction. 2602 W 71st Pl (Hialeah) failed on the benign
direction: the fitter's hulls under-read the county outline by
12.7% (an eave band plus a lower attached cover the fitter demoted),
the fitted facets sat entirely INSIDE the outline (spill 0.0%), and
the partition tiled the outline exactly — yet the house shipped
drawing_ready=False and the DSM labelling that recovers its hip
faces never ran. The veto now fires only on the mismatch
signatures: fitted geometry spilling materially outside the
outline, or a partition much smaller than the fitted union.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shapely.geometry import box

from main import _drawing_partition

PROVIDER = "Miami-Dade County Building Footprints"
# Two slopes meeting at x=10: west-facing and east-facing planes.
PLANES = [(0.32, 0.0, 5.0), (-0.32, 0.0, 8.2)]
PITCHES = [17.9, 17.9]
OUTLINE = box(0.0, 0.0, 20.0, 10.0)  # 200 m2


def _run(fitted):
    return _drawing_partition(
        fitted,
        PLANES,
        OUTLINE,
        PROVIDER,
        pitches=PITCHES,
        facet_areas_sqft=[900.0, 900.0],
    )


def test_under_read_inside_outline_ships():
    # Fitted hulls cover 87% of the outline, none of it outside:
    # the partition tiles the whole outline and the drawing ships.
    fitted = [box(0.0, 1.3, 10.0, 10.0), box(10.0, 1.3, 20.0, 10.0)]
    _result, fully = _run(fitted)
    assert fully is True


def test_spill_outside_outline_vetoes():
    # The fitted union spills 13% of its area past the outline:
    # the partition cannot be a faithful rendering of that fit.
    fitted = [box(0.0, 0.0, 10.0, 10.0), box(10.0, 0.0, 23.0, 10.0)]
    _result, fully = _run(fitted)
    assert fully is False


def test_matched_partition_still_ships():
    fitted = [box(0.0, 0.0, 10.0, 10.0), box(10.0, 0.0, 20.0, 10.0)]
    _result, fully = _run(fitted)
    assert fully is True

"""Stage AY (fix70): borrowed-plane recall gates.

The adjudication's survivor rule stamps a cut record's identity
(plane, point count, RMSE — bit-for-bit) onto every surviving
piece. When a piece's territory is a different physical
structure, the copy is a borrowed plane: its ring's points do
not lie on its stated plane. These tests pin the recall's
conjunction on fabricated scenes:

- A duplicate whose ring holds a small cross-gable (two real
  slopes) is replaced by the structure's own two facets, with
  their own points, planes and stats; the genuine owner of the
  shared plane is untouched.
- A duplicate whose ring genuinely lies on the shared plane
  (the Miramar pattern: both copies are the same surface)
  stands — the misfit leg refuses.
- A duplicate with no owner in the set stands.
- A borrower whose ring is ONE slope, not two, stands — the
  signature legs refuse a one-surface reading.
- The kill switch leaves the set untouched.
"""

import sys
from pathlib import Path

import numpy as np
from shapely.geometry import box

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import _recall_borrowed_plane_records


def _grid(x0, x1, y0, y1, step=0.25):
    xs, ys = [], []
    for x in np.arange(x0 + step / 2, x1, step):
        for y in np.arange(y0 + step / 2, y1, step):
            xs.append(x)
            ys.append(y)
    return np.array(xs), np.array(ys)


def _record(polygon, a, b, c, n, rmse):
    return {
        "polygon": polygon,
        "a": a,
        "b": b,
        "c": c,
        "point_count": n,
        "fit_rmse_m": rmse,
        "pitch": 0.0,
        "pitch_rise": 0.0,
        "azimuth": 0.0,
        "_proposal": False,
        "_split_group": None,
    }


def _scene(borrower_surface="gable"):
    """Flat cover (owner, east) + a small structure west whose
    record is a manufactured copy of the cover's record."""
    rng = np.random.default_rng(7)
    # Owner: flat plane z=5 over x in [8, 18], y in [0, 10].
    xs, ys = _grid(8, 18, 0, 10)
    owner_pts = np.column_stack([xs, ys, 5.0 + rng.normal(0, 0.01, len(xs))])
    # Borrower territory: x in [0, 4], y in [0, 3].
    xs, ys = _grid(0, 4, 0, 3)
    if borrower_surface == "gable":
        z = np.where(
            ys < 1.5,
            5.2 + 0.25 * (ys - 1.5),
            5.2 - 0.25 * (ys - 1.5),
        )
    elif borrower_surface == "flat":
        z = np.full(len(xs), 5.0)
    else:  # single slope
        z = 5.2 + 0.25 * (ys - 1.5)
    borrower_pts = np.column_stack(
        [xs, ys, z + rng.normal(0, 0.01, len(xs))]
    )
    points = np.vstack([owner_pts, borrower_pts])
    owner = _record(box(8, 0, 18, 10), 0.0, 0.0, 5.0, 1296, 0.0481)
    borrower = _record(box(0, 0, 4, 3), 0.0, 0.0, 5.0, 1296, 0.0481)
    return [owner, borrower], points


def test_cross_gable_borrower_is_recalled():
    records, points = _scene("gable")
    owner_before = dict(records[0])
    _recall_borrowed_plane_records(records, points, None, 1.0)
    assert len(records) == 3
    # The owner stands, bit for bit.
    assert records[0]["a"] == owner_before["a"]
    assert records[0]["point_count"] == 1296
    assert records[0]["polygon"].equals(owner_before["polygon"])
    children = records[1:]
    # Two children, own planes (opposed slopes), own stats.
    slopes = sorted(round(float(r["b"]), 2) for r in children)
    assert slopes[0] < -0.15 and slopes[1] > 0.15
    for child in children:
        assert child["point_count"] != 1296
        assert child["point_count"] >= 16
        assert child["fit_rmse_m"] < 0.0481
        assert child["_split_group"] is not None
    # The children tessellate the borrower's polygon between them.
    union = children[0]["polygon"].union(children[1]["polygon"])
    assert abs(union.area - 12.0) < 0.6
    assert children[0]["polygon"].intersection(
        children[1]["polygon"]
    ).area < 1e-6


def test_true_duplicate_stands():
    records, points = _scene("flat")
    _recall_borrowed_plane_records(records, points, None, 1.0)
    assert len(records) == 2
    assert all(r["point_count"] == 1296 for r in records)


def test_single_slope_borrower_stands():
    records, points = _scene("slope")
    _recall_borrowed_plane_records(records, points, None, 1.0)
    assert len(records) == 2
    assert all(r["point_count"] == 1296 for r in records)


def test_borrower_without_owner_stands():
    records, points = _scene("gable")
    # Remove the owner: the remaining record's plane is real
    # nowhere in the set, so the group has no borrower either.
    records = records[1:]
    _recall_borrowed_plane_records(records, points, None, 1.0)
    assert len(records) == 1
    assert records[0]["point_count"] == 1296


def test_kill_switch(monkeypatch):
    monkeypatch.setenv("ROOF_NO_BORROWED_RECALL", "1")
    records, points = _scene("gable")
    _recall_borrowed_plane_records(records, points, None, 1.0)
    assert len(records) == 2
    assert all(r["point_count"] == 1296 for r in records)

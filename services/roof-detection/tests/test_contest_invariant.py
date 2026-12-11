"""Stage H (contest ruling, 2026-12-11): the amended isolation
invariant at the fit level.

Stage G amended Stage F's isolation invariant by design: a wider
candidate set may change the shipped drawing ONLY through
adjudicated contest wins — the support-raster currency, a
>=50%-dominant coherent piece, >=50 uncontested votes — or
grafts onto unassigned ground. These tests pin the contest's own
gates on a fabricated scene: a compromise incumbent claims a
whole square; the right half's points truly belong to a second
plane.

- A proposal carrying that plane, with a tight cluster, wins
  exactly the ground its support beats the incumbent on — and
  nothing else: the incumbent keeps the rest, bit for bit.
- A proposal whose cluster does not tightly fit its own plane
  never reaches the contest (the graft's tight-support floor),
  so the incumbent is untouched.
"""

import math
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import box

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import _contest_proposals_against_claims


class _PlaneModel:
    def __init__(self, a, b, c):
        self._a, self._b = a, b
        self.intercept_ = c

    def predict(self, xy):
        xy = np.asarray(xy, dtype=float)
        return self._a * xy[:, 0] + self._b * xy[:, 1] + self.intercept_


def _scene():
    # Two planes meeting at x=5: P1 z=0.3x (left), P2 z=-0.3x+3
    # (right). The incumbent is P1 stretched over the whole
    # square — the compromise claim the contest exists to break.
    xs, ys = [], []
    for x in np.arange(0.25, 10.0, 0.25):
        for y in np.arange(0.25, 10.0, 0.25):
            xs.append(x)
            ys.append(y)
    xs = np.array(xs)
    ys = np.array(ys)
    z = np.where(xs < 5.0, 0.3 * xs, -0.3 * xs + 3.0)
    points = np.column_stack((xs, ys, z))
    record = {
        "a": 0.3,
        "b": 0.0,
        "c": 0.0,
        "pitch": math.degrees(math.atan(0.3)),
        "polygon": box(0.0, 0.0, 10.0, 10.0),
    }
    return points, record


def _candidate(points, a, b, c, cluster_lift=0.0):
    right = points[points[:, 0] >= 5.0]
    cluster = right.copy()
    cluster[:, 2] += cluster_lift
    return {
        "cluster": cluster,
        "model": _PlaneModel(a, b, c),
        "a": a,
        "b": b,
        "polygon": box(5.0, 0.0, 10.0, 10.0),
    }


def test_contest_win_takes_only_the_beaten_ground():
    points, record = _scene()
    records = [record]
    candidate = _candidate(points, -0.3, 0.0, 3.0)
    won = _contest_proposals_against_claims(records, [candidate], points)
    assert won, "the true plane must beat the compromise claim"
    piece = won[id(candidate)]
    # The won ground is the right half the candidate's support
    # covers — and the incumbent keeps the left half untouched.
    assert 40.0 < piece.area < 60.0
    assert len(records) == 1
    kept = records[0]["polygon"]
    assert 40.0 < kept.area < 60.0
    assert kept.bounds[2] <= 5.6  # nothing east of the seam survives
    assert abs(kept.area + piece.area - 100.0) < 2.0


def test_loose_proposal_never_reaches_the_contest():
    points, record = _scene()
    records = [record]
    before = record["polygon"]
    # The right plane as a model, but the cluster floats a metre
    # off it: fewer than the floor's worth of cluster points fit
    # the model tightly, so the proposal is not eligible, the
    # incumbent's claim is not re-dealt, nothing changes.
    candidate = _candidate(points, -0.3, 0.0, 3.0, cluster_lift=1.0)
    won = _contest_proposals_against_claims(records, [candidate], points)
    assert won == {}
    assert len(records) == 1
    assert records[0]["polygon"] is before


def test_wrong_plane_proposal_wins_nothing():
    points, record = _scene()
    records = [record]
    before = record["polygon"]
    # A tight cluster on a THIRD plane that matches no points:
    # its support region cannot carry the votes.
    flat = points[points[:, 0] >= 5.0].copy()
    flat[:, 2] = 9.0
    candidate = {
        "cluster": flat,
        "model": _PlaneModel(0.0, 0.0, 9.0),
        "a": 0.0,
        "b": 0.0,
        "polygon": box(5.0, 0.0, 10.0, 10.0),
    }
    won = _contest_proposals_against_claims(records, [candidate], points)
    assert won == {}
    assert len(records) == 1
    assert records[0]["polygon"] is before

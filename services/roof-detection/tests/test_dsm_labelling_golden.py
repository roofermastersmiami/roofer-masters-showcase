"""Golden tests for the Phase 4 DSM-residual labelling path over
the seven validation houses. The fixtures are GEOMETRY-ONLY
captures of the exact local-frame inputs _drawing_partition
receives in production — fitted facet polygons and the footprint
as lossless WKB (the partition arithmetic is sensitive to
sub-0.1mm perturbations), plane models, provider, pitches, the
per-facet fitted areas, and the fit point pool the labelling
reads. No addresses, no lat/lon: the geometry lives in local
metres around an omitted origin. The fixtures are regenerable
offline from the LiDAR tile cache by running the service pipeline
over the validation addresses, which are kept outside the repo.

What is pinned, per house: whether the labelling upgrade is
accepted on top of the hull partition, the extended facet areas
and discovered-plane count when it is, and the drawing's graph
edge totals either way. West Park's hull partition never completes
(the production drawing_ready=False case), so its fixture pins
exactly that: no labelling engagement, no extension.

Re-pin log (mechanism named for every move; a silent bump is not
acceptable):
- 2026-12-11 (Stage H, contest ruling): francisco + miramar
  expected_totals re-measured under Stage G's segment-aware seam
  surgery (81d55883), which re-places the lab replays' seams per
  segment. Francisco hip 58.5 -> 52.0 (valley 70.1 -> 70.3, rake
  101.8 -> 101.4, eave 102.2 -> 102.1); Miramar ridge 62.3 ->
  61.2. Facet sets, extended areas and discovered counts are
  unchanged in both fixtures, and Miramar's LIVE payload is
  untouched by this (the drift is in the lab replay's drawing
  mechanisms only). Francisco's LIVE drawing is its Stage G
  contest-certified payload, per the ruling.
- 2026-12-11 (Stage K, topology preservation): annel's fixture
  flips from expected_extension=None (labelling refused) to an
  accepted extension. The refusal at capture was the surgery's
  phantom-adjacency guard: the face bucketing had manufactured a
  (2,3) adjacency sharing 3.45 m through a 0.501 m2
  divergent-seam sliver bucketed to region 2. Stage K's bucket
  repair re-buckets such a face to a graph neighbour of the
  phantom pair when the move demonstrably reduces the phantom
  count (here: donor facet 2 -> facet 4, the face's largest
  overlap), so the veto no longer fires and the DSM-labelling
  upgrade — the production path — is accepted: 5 facets
  [1100.4, 1222.1, 200.0, 136.5, 99.9] sq ft summing exactly to
  the production area pin (2758.9), 0 discovered. The drawing
  totals move with the accepted drawing (ridge 81.2 -> 97.6,
  hip 14.4 -> 0.0, valley 48.2 -> 102.9, eave 123.1 -> 77.0,
  rake 102.6 -> 150.1); the gutter pins in test_gutters.py move
  with the same mechanism.
- 2026-12-11 (Stage O item 2, single-segment segment surgery):
  annel's expected_totals re-measured. A chain drawn as one
  straight segment now gets the segment surgery's regime
  rebuild under the classic move's dual-ruler discipline, and
  on this house it re-places the seam the chord misdrew:
  eave 77.0 -> 81.1, rake 150.1 -> 143.9, valley 102.9 ->
  103.0 (ridge/hip unchanged). Facet set, extended areas and
  discovered count are unchanged (5 facets, areas summing
  exactly to the 2758.9 production pin); the gutter pins in
  test_gutters.py move with the same mechanism. The same
  change clears Miramar's (5,14) certification seam failure
  in the live pipeline (pro-comparison-fix34).
- 2026-12-13 (Stage AL, landing-stage re-pins; attribution by
  bisection over the stage lineage, pro-comparison-fix57):
  annel expected_totals re-measured (eave 81.1 -> 77.0, rake
  143.9 -> 150.1; facet areas and discovered count unchanged).
  The seam the Stage O rebuild placed is re-placed again by
  Stage Q items 1+3 (hole-aware surgery/corrector/conditioner,
  77a16b5e/a7ae42cf — an intermediate 89.5/136.5) and settled
  by Stage R item 1 (232ab177, the no-worse guard on the
  certifier's ruler). Maria expected_totals re-measured (hip
  74.8 -> 77.5, eave 190.5 -> 190.4; areas unchanged): Stage Q
  items 1+3 alone — her annulus facet is the hole-aware
  surgery's home ground. Ave148 and Miramar extensions and
  totals re-measured wholesale for Stage AB's Phase 5e
  HOLD LIFT (64519369; owner ruling, Fredy, 2026-12-12 21:14
  EST): Ave148's discovered step facet (134.7 sq ft) is now
  ADMITTED — 6 areas, 1 discovered, totals ridge 79.9 ->
  97.4, valley 45.7 -> 58.4, eave 73.6 -> 47.9, rake 107.1 ->
  126.8, pitch_change 0.0 -> 8.4 (its totals base had already
  moved at Stage Q, per Stage Q's own report); Miramar's
  shipped set grows to 15 areas / 7 discovered under the same
  lift (the step-parallel wing ships through the territory
  dealing) — totals ridge 61.2 -> 119.0, hip 287.9 -> 310.0,
  valley 0.0 -> 75.9, eave 248.5 -> 241.0, rake 36.4 -> 41.6,
  pitch_change 12.5 -> 13.0. Bisection shows both houses reach
  exactly these values in the single lift commit and no later
  stage (AC fission, AF-AH composition/chain choice, AI fan
  flip, AJ reach, AK chain classifier) moves the lab replay
  again. The gutter pins in test_gutters.py move with the
  same mechanisms.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pytest
from shapely import wkb

from main import _drawing_partition

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "dsm_labelling"

PRODUCTION_AREA_SQFT = {
    "annel": 2758.9,
    "miramar": 4882.8,
    "maria": 1801.0,
    "francisco": 2303.4,
    "ave148": 1836.4,
    "westpark": 1461.9,
    "sw139": 2616.7,
}

SLUGS = sorted(PRODUCTION_AREA_SQFT)


def _load(slug: str) -> dict:
    return json.loads((FIXTURES / f"{slug}.json").read_text())


def _replay(slug: str):
    fixture = _load(slug)
    capture = fixture["capture"]
    fitted = [wkb.loads(bytes.fromhex(h)) for h in capture["fitted_wkb"]]
    footprint = wkb.loads(bytes.fromhex(capture["footprint_wkb"]))
    totals: dict = {}
    extension: dict = {}
    _result, fully = _drawing_partition(
        fitted,
        [tuple(m) for m in capture["plane_models"]],
        footprint,
        capture["provider"],
        pitches=capture["pitch_degrees"],
        totals_out=totals,
        points=np.array(capture["points"], dtype=float),
        facet_areas_sqft=capture["facet_area_sqft"],
        extension_out=extension,
    )
    return fixture, fully, totals, extension


@pytest.mark.parametrize("slug", SLUGS)
def test_labelling_outcome_matches_capture(slug: str):
    fixture, fully, _totals, extension = _replay(slug)
    expected = fixture["expected_extension"]
    if not fixture["drawing_ready"]:
        # The readiness gate is the hull path's, untouched: an
        # incomplete hull partition never engages the labelling.
        assert fully is False
        assert extension == {}
        return
    assert fully is True
    if expected is None:
        # The upgrade was refused for this house at capture time
        # (e.g. the surgery's phantom-adjacency guard vetoed the
        # rebuilt tiling): the hull drawing must come back instead,
        # with no extension leaked into the response.
        assert extension == {}
        return
    assert extension != {}
    assert len(extension["areas_sqft"]) == len(expected["areas_sqft"])
    for got, want in zip(extension["areas_sqft"], expected["areas_sqft"]):
        assert got == pytest.approx(want, abs=1.0)
    assert len(extension["discovered"]) == expected["n_discovered"]


@pytest.mark.parametrize("slug", SLUGS)
def test_drawing_totals_match_capture(slug: str):
    fixture, fully, totals, _extension = _replay(slug)
    expected = fixture["expected_totals"]
    if not fixture["drawing_ready"]:
        assert totals == {}
        return
    assert fully is True
    assert set(totals) == set(expected)
    for key, want in expected.items():
        assert totals[key] == pytest.approx(want, abs=1.0)


@pytest.mark.parametrize("slug", SLUGS)
def test_reported_area_stays_within_gate(slug: str):
    fixture, _fully, _totals, extension = _replay(slug)
    # The reported area is the sum of the (possibly transfer-
    # adjusted) facet areas; the capture's reported area is the
    # pipeline's own sum. Both must sit within +-0.5% of the
    # production constant.
    assert fixture["reported_area_sqft"] == pytest.approx(
        PRODUCTION_AREA_SQFT[slug], rel=0.005
    )
    if extension:
        assert sum(extension["areas_sqft"]) == pytest.approx(
            fixture["reported_area_sqft"], abs=1.0
        )

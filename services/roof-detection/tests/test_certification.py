"""Stage E (fix24): the independent certifier's verdict on a shipped
payload. certification.py shares no code with the pipeline; these
tests feed it hand-built payloads in a trivial local frame (the
project callable is the identity, rings are [y, x, z])."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from certification import certify_payload  # noqa: E402

SQFT = 10.7639104


def _facet(x0, classes, area=None):
    ring = [
        [0.0, x0, 0.0],
        [0.0, x0 + 10.0, 0.0],
        [10.0, x0 + 10.0, 0.0],
        [10.0, x0, 0.0],
        [0.0, x0, 0.0],
    ]
    return {
        "boundary_latlon": ring,
        "area_sqft": area if area is not None else round(100.0 * SQFT, 1),
        "edge_classes": classes,
    }


def _identity(lon, lat):
    return lon, lat


_CLEAN_QUALITY = {
    "seam_chains_over_gate": 0,
    "facets_malformed": 0,
    "facets_unexplained": 0,
}


def _two_facet_payload():
    # Two adjacent 10x10 m squares sharing the x=10 edge (a valley).
    left = _facet(0.0, ["eave", "valley", "eave", "eave"])
    right = _facet(10.0, ["eave", "eave", "eave", "valley"])
    # Shared segment: 10 m = 32.808 ft of valley, counted once.
    totals = {"eave": 6 * 32.808, "valley": 32.808}
    return [left, right], totals


def test_clean_payload_certifies():
    facets, totals = _two_facet_payload()
    verdict = certify_payload(facets, totals, dict(_CLEAN_QUALITY), _identity)
    assert verdict["certified"], verdict["failures"]
    assert verdict["failures"] == []


def test_seam_over_gate_decertifies():
    facets, totals = _two_facet_payload()
    quality = {**_CLEAN_QUALITY, "seam_chains_over_gate": 1,
               "seam_mean_worst_m": 1.124}
    verdict = certify_payload(facets, totals, quality, _identity)
    assert not verdict["certified"]
    assert any("seam" in f for f in verdict["failures"])


def test_overlapping_facets_decertify():
    facets, totals = _two_facet_payload()
    facets[1] = _facet(5.0, ["eave", "eave", "eave", "eave"])
    verdict = certify_payload(facets, totals, dict(_CLEAN_QUALITY), _identity)
    assert not verdict["certified"]
    assert any("overlap" in f for f in verdict["failures"])


def test_missing_totals_decertify():
    facets, _totals = _two_facet_payload()
    verdict = certify_payload(facets, None, dict(_CLEAN_QUALITY), _identity)
    assert not verdict["certified"]
    assert any("edge_lengths_lf" in f for f in verdict["failures"])


def test_totals_are_diagnostic_not_a_reproduction_test():
    # The graph totals arbitrate segments under their own rules;
    # a totals value that differs from the ring sums is recorded,
    # not failed (Francisco's pin payload: rake 100.9 shipped vs
    # 130.2 ft of rake-classed ring segments).
    facets, totals = _two_facet_payload()
    totals = {**totals, "valley": 99.0}
    verdict = certify_payload(facets, totals, dict(_CLEAN_QUALITY), _identity)
    assert verdict["certified"], verdict["failures"]
    diag = verdict["checks"]["totals_vs_ring_sums_ft"]
    assert diag["valley"]["shipped"] == 99.0
    assert abs(diag["valley"]["ring_sum"] - 32.8) < 0.5


def test_missing_quality_block_decertifies():
    facets, totals = _two_facet_payload()
    verdict = certify_payload(facets, totals, None, _identity)
    assert not verdict["certified"]

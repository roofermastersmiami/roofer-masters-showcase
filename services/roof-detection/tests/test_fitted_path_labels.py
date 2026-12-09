"""N2 (pro-comparison fix round 2, 2026-12-08): fitted-path label
quality. Because every drawing in the fix-round-1 verification was
vetoed, what shipped was _compute_edge_lengths on the fitted hulls,
and it diverged from the emitted path on the same houses:

- Maria: hip 31.7 (pro 97.0), pitch_change 72.7 (pro 0.0) — four
  of seven spanned pairs were frozen "pitch_change" at fit time
  while the live span verdict, the local chord test and the
  emitted classifier all read "hip" on the final geometry. The
  freeze was the divergence.
- Francisco / SW302: the fitted totals were measured before the
  drawing partition appended its discovered facets, so every seam
  touching a discovered facet was invisible (Francisco hip 0.0
  against pro 56.5; SW302 valley 0.0 against pro 26.5). The
  re-measurement over the full facet set lives in
  _facets_from_local_points and is verified by the house replays
  in the PR, not here.

These tests pin the classifier semantics the fitted path now
shares with the emitted path: local chord verdicts win over the
freeze, subordinate ridges demote to hips, and the totals carry
the emitted taxonomy (cover_junction included).
"""

import pytest
from shapely.geometry import LineString

from main import (
    _compute_edge_lengths,
    _demote_fitted_subordinate_ridges,
    _fitted_pair_classification,
    _shared_edge_span,
)


def _facet(x0, x1, a, b, c, pitch_degrees=26.57):
    return {
        "boundary_xy": [[x0, 0.0], [x1, 0.0], [x1, 10.0], [x0, 10.0], [x0, 0.0]],
        "plane_model": {"z_equals_ax_plus_by_plus_c": [a, b, c]},
        "pitch_degrees": pitch_degrees,
    }


def test_frozen_pitch_change_does_not_override_live_hip():
    """Maria's mechanism in miniature: the pair's live verdict is
    hip (the sloped-peak pair from test_service); a frozen
    pitch_change recorded at fit time must not ship."""
    facets = [
        _facet(0.0, 10.0, 0.5, 0.3, 5.0),
        _facet(10.0, 20.0, -0.5, 0.3, 15.0),
    ]
    live = _compute_edge_lengths(facets)
    assert live is not None and live["hip"] > 0.0

    frozen = _compute_edge_lengths(
        facets, frozen_pair_classes={(0, 1): "pitch_change"}
    )
    assert frozen is not None
    assert frozen["pitch_change"] == 0.0
    assert frozen["hip"] == pytest.approx(live["hip"], rel=0.02)


def test_fitted_totals_carry_cover_junction_key():
    facets = [
        _facet(0.0, 10.0, 0.5, 0.0, 5.0),
        _facet(10.0, 20.0, -0.5, 0.0, 15.0),
    ]
    totals = _compute_edge_lengths(facets)
    assert totals is not None
    assert totals["cover_junction"] == 0.0


def test_fitted_pair_classification_uses_local_chord_not_span_verdict():
    """The helper's verdict for a pair whose span verdict and
    local-chord verdict could differ comes from the emitted
    classifier; the frozen class is only the fallback when the
    live classifier cannot read the pair."""
    from shapely.geometry import Polygon

    geom_i = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    geom_j = Polygon([(10, 0), (20, 0), (20, 10), (10, 10)])
    plane_i = (0.5, 0.3, 5.0)
    plane_j = (-0.5, 0.3, 15.0)
    span = _shared_edge_span(
        geom_i, *plane_i, 26.57, geom_j, *plane_j, 26.57
    )
    assert span is not None
    cls = _fitted_pair_classification(
        geom_i, plane_i, 26.57, geom_j, plane_j, 26.57,
        span, frozen_class="pitch_change",
    )
    assert cls == "hip"
    # No span: nothing to classify, frozen or not.
    assert _fitted_pair_classification(
        geom_i, plane_i, 26.57, geom_j, plane_j, 26.57,
        None, frozen_class="ridge",
    ) is None


def test_demote_fitted_subordinate_ridges():
    """A level seam well below both facets' seam tops demotes to
    hip; the main ridge (top for both facets) stays ridge. The
    emitted path's constants and level gate apply unchanged."""
    planes = [
        (0.5, 0.0, 5.0),    # facet 0
        (-0.5, 0.0, 15.0),  # facet 1: main ridge with 0 at z=15
        (0.25, 0.0, 11.5),  # facet 2: lower level seam with 0
    ]
    records = [
        {
            "i": 0, "j": 1, "length_m": 10.0, "classification": "ridge",
            "seam": LineString([(10.0, 0.0), (10.0, 10.0)]),
        },
        {
            "i": 0, "j": 2, "length_m": 8.0, "classification": "ridge",
            "seam": LineString([(6.0, 0.0), (6.0, 10.0)]),
        },
    ]
    _demote_fitted_subordinate_ridges(records, planes)
    assert records[0]["classification"] == "ridge"
    # Facet 0's seam top is 15 (the main ridge); this seam tops at
    # 8 on facet 0's plane and is level on both planes -> hip.
    assert records[1]["classification"] == "hip"


def test_demote_fitted_keeps_sloped_ridge():
    """A seam that itself slopes materially is a peak-line
    question for _peak_class, not a subordination question: the
    level gate keeps it a ridge even below a facet's seam top."""
    planes = [
        (0.5, 0.3, 5.0),
        (-0.5, 0.3, 15.0),
        (0.25, 0.0, 11.5),
    ]
    records = [
        {
            "i": 0, "j": 1, "length_m": 10.0, "classification": "ridge",
            "seam": LineString([(10.0, 0.0), (10.0, 10.0)]),
        },
        {
            "i": 0, "j": 2, "length_m": 8.0, "classification": "ridge",
            # Rises 3 m over 10 m on facet 0's plane (b=0.3):
            # slope 0.3, far past the 0.05 level gate.
            "seam": LineString([(6.0, 0.0), (6.0, 10.0)]),
        },
    ]
    _demote_fitted_subordinate_ridges(records, planes)
    assert records[1]["classification"] == "ridge"


def test_demote_fitted_never_demotes_opposing_pair():
    """Round 3 convention guard (Ave148's wing ridge): two
    slopes draining AWAY from each other (gradient azimuths
    ~180° apart) meet along a section ridge by the pros'
    convention, however far below a bigger section's ridge the
    seam sits. The same geometry with a same-direction partner
    (test_demote_fitted_subordinate_ridges) still demotes."""
    planes = [
        (0.5, 0.0, 5.0),    # facet 0: drains west
        (-0.5, 0.0, 15.0),  # facet 1: main ridge with 0 at z=10
        (-0.5, 0.0, 11.0),  # facet 2: drains east — opposes 0;
        # its seam with 0 at x=6 tops at z=8 on both planes,
        # level, and 2 m below facet 0's main-ridge top.
    ]
    records = [
        {
            "i": 0, "j": 1, "length_m": 10.0, "classification": "ridge",
            "seam": LineString([(10.0, 0.0), (10.0, 10.0)]),
        },
        {
            "i": 0, "j": 2, "length_m": 8.0, "classification": "ridge",
            "seam": LineString([(6.0, 0.0), (6.0, 10.0)]),
        },
    ]
    _demote_fitted_subordinate_ridges(records, planes)
    assert records[0]["classification"] == "ridge"
    assert records[1]["classification"] == "ridge"


def test_demote_fitted_valley_top_does_not_subordinate():
    """Round 3 convention guard (Weston's south facet): a
    facet's seam top is measured over its PEAK seams only. A
    valley climbing to a ridge junction touches the roof's top
    without making the facet's own ridge subordinate, so a
    ridge that is the peak top of both its facets stays ridge
    even when a valley record tops out higher on one of them."""
    planes = [
        (0.25, 0.0, 6.0),   # facet 0: candidate ridge tops at 7.0
        (0.30, 0.0, 5.6),   # facet 1: candidate ridge tops at 6.8
        (0.10, 0.0, 8.0),   # facet 2: valley partner of facet 0
    ]
    records = [
        {
            "i": 0, "j": 1, "length_m": 10.0, "classification": "ridge",
            "seam": LineString([(4.0, 0.0), (4.0, 10.0)]),
        },
        {
            "i": 0, "j": 2, "length_m": 9.0, "classification": "valley",
            # Tops at z=9.0 on facet 0's plane — 2 m above the
            # candidate ridge. Counted in the seam-top population,
            # it would demote the ridge on its own.
            "seam": LineString([(12.0, 0.0), (12.0, 10.0)]),
        },
    ]
    _demote_fitted_subordinate_ridges(records, planes)
    assert records[0]["classification"] == "ridge"

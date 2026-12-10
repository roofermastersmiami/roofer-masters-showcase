from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import re
import threading
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Callable
from time import monotonic, time as epoch_seconds

import httpx
import laspy
import numpy as np
import planetary_computer
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator
from pyproj import CRS, Transformer
from pystac_client import Client
from shapely import contains_xy
from shapely.geometry import LineString, MultiPoint, Point, Polygon, mapping, shape
from shapely.ops import nearest_points
from shapely.validation import make_valid
from sklearn.cluster import DBSCAN
from sklearn.linear_model import LinearRegression, RANSACRegressor

APP_NAME = "Roofer Masters public-data roof detection"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
STAC_URL = "https://planetarycomputer.microsoft.com/api/stac/v1"
STAC_COLLECTION = "3dep-lidar-copc"
TNM_PRODUCTS_URL = "https://tnmaccess.nationalmap.gov/api/v1/products"
LIDAR_CACHE_DIR = Path(os.getenv("LIDAR_CACHE_DIR", "/tmp/roof-lidar-cache"))
MAX_TNM_TILES = int(os.getenv("MAX_TNM_TILES", "2"))
MAX_TNM_TILE_MB = float(os.getenv("MAX_TNM_TILE_MB", "400"))
USER_AGENT = os.getenv("ROOF_SERVICE_USER_AGENT", "RooferMastersCRM/1.0 (roof-report contact: roofermasters@gmail.com)")
MAX_STAC_ITEMS = int(os.getenv("MAX_STAC_ITEMS", "8"))
MIN_ROOF_POINTS = int(os.getenv("MIN_ROOF_POINTS", "80"))
MAX_PLANES = int(os.getenv("MAX_PLANES", "8"))
# Facet hulls are resolved largest-first and each hull gives up the area
# already claimed by earlier facets (see _fit_facets). A remainder below
# MIN_FACET_AREA_SQFT is a subtraction sliver, and a facet that keeps less
# than MIN_FACET_REMAINING_FRACTION of its clipped hull is a duplicate
# detection of claimed area rather than a distinct roof plane.
MIN_FACET_AREA_SQFT = float(os.getenv("MIN_FACET_AREA_SQFT", "25"))
MIN_FACET_REMAINING_FRACTION = float(os.getenv("MIN_FACET_REMAINING_FRACTION", "0.35"))
# RANSAC plane tolerance. A loose threshold lets one fit gather points from
# two faces meeting at a hip or ridge and settle on a shallow compromise
# plane between them: the real Miramar pool reads 3.1-4.1/12 compromise
# planes at 0.20 m but clean 5.35-5.58/12 faces at 0.10 m. Fit tight first;
# only when a plane cannot gather MIN_ROOF_POINTS inliers at the tight
# threshold (sparse or noisy tile) is that plane retried at the fallback.
RANSAC_RESIDUAL_THRESHOLD_M = float(os.getenv("RANSAC_RESIDUAL_THRESHOLD_M", "0.10"))
RANSAC_RESIDUAL_THRESHOLD_FALLBACK_M = float(
    os.getenv("RANSAC_RESIDUAL_THRESHOLD_FALLBACK_M", "0.20")
)
# Coverage completion: after hull resolution, parts of the clipped footprint
# region that no facet claimed are assigned to an adjacent facet along the
# planes' intersection lines — but only where roof evidence brackets the
# growth: input points no facet claimed that the growing facet's own plane
# still predicts (seam points between two planes, a dropped duplicate
# detection's fringe). Evidence-free overhang/courtyard margins stay
# unclaimed, so the tessellation completes measured seams along hips,
# ridges and eaves without inventing roof the point cloud never saw.
COVERAGE_GAP_ADJACENCY_M = float(os.getenv("COVERAGE_GAP_ADJACENCY_M", "1.0"))
# An unclaimed point only evidences growth of a facet whose plane actually
# predicts it (residual within this tolerance, the RANSAC fallback scale).
# Without the check, a facet annexes any nearby unclaimed surface — a
# sloped facet growing into an adjacent flat section whose points its
# plane plainly does not fit.
COVERAGE_EVIDENCE_RESIDUAL_M = float(os.getenv("COVERAGE_EVIDENCE_RESIDUAL_M", "0.20"))
# Outline completion's evidenced strip (round 6, hull discipline):
# how far past the last on-plane return a bare outline component
# may be tiled from OUTSIDE evidence. The edge-support audit's
# record is the measure: on the golden houses the last on-plane
# return on a pitched eave stops up to ~0.7 m inside the true
# edge (fascia/drip edge are not on the plane, returns thin out),
# and OUTLINE_EDGE_AUDIT_TOL_M (1.0 m) flags overshoot only past
# that band. A bare strip deeper than this with no return inside
# it is outline the scan never saw as roof (Weston's county
# outline sweeps a patio in, 1.0–1.2 m deep), not an eave.
_OUTLINE_COMPLETION_STRIP_M = float(os.getenv("OUTLINE_COMPLETION_STRIP_M", "0.7"))
# Flat-section evidence band (round 7): a near-flat facet's own
# returns do not lie on its fitted plane the way a pitched facet's
# do — tapered insulation, membrane build-up and curb/parapet
# returns leave them systematically off-plane. Measured at Heron
# (pro-comparison-fix7): the flat facet's bare-component points no
# pitched plane explains sit 0.31–0.44 m off the flat plane, so the
# strict 0.20 m residual refused the whole section (276.1 sq ft
# lost, round 6 §2). A point no owner explains strictly therefore
# still evidences a NEAR-FLAT owner (pitch at or below
# FLAT_EVIDENCE_MAX_PITCH_DEG) when it sits within
# FLAT_EVIDENCE_BAND_M of that owner's plane; a point another
# owner explains strictly is contested and never band evidence.
# A flat section is bounded by its parapet/edge, not by the spread
# of its returns, so one inside evidence point for a flat owner
# evidences the whole bare component (see _complete_outline).
FLAT_EVIDENCE_MAX_PITCH_DEG = float(os.getenv("FLAT_EVIDENCE_MAX_PITCH_DEG", "3.0"))
FLAT_EVIDENCE_BAND_M = float(os.getenv("FLAT_EVIDENCE_BAND_M", "0.50"))
# Sequential RANSAC passes can split one physical roof face into several
# near-parallel fragments: the first pass consumes only part of the face and
# a later pass fits the rest with a slightly different pitch/offset. Left
# alone, the fragments' hulls overlap and the resolution pass drops pieces
# of the face as "duplicates". Candidates whose plane normals agree within
# MERGE_NORMAL_ANGLE_DEG, whose planes sit within MERGE_PLANE_OFFSET_M of
# each other (0.107 m ≈ 0.35 ft), and whose clipped hulls overlap or nearly
# touch (within MERGE_HULL_GAP_M) are therefore merged before resolution:
# their inlier points are pooled, one plane is refit, and one hull is
# rebuilt (see _merge_fragmented_candidates).
MERGE_NORMAL_ANGLE_DEG = float(os.getenv("MERGE_NORMAL_ANGLE_DEG", "4"))
MERGE_PLANE_OFFSET_M = float(os.getenv("MERGE_PLANE_OFFSET_M", "0.107"))
MERGE_HULL_GAP_M = float(os.getenv("MERGE_HULL_GAP_M", "1.0"))
# A fragment merge is refused when the single refit plane cannot
# explain the pooled points at the service's plane-quality bar
# (the DSM discovery rmse gate): two shallow-angle faces meeting
# at a crease are near-parallel and coincident AT the crease, so
# the same-face test alone merges them into a compromise plane
# that fits neither — the Ave148/Weston under-segmentation mode.
MERGE_REFIT_MAX_RMSE_M = float(os.getenv("MERGE_REFIT_MAX_RMSE_M", "0.05"))
MERGE_REFIT_MAX_DEGRADATION = float(
    os.getenv("MERGE_REFIT_MAX_DEGRADATION", "4.0")
)
# Overhang ring evidence: the fitting pool stops at the footprint + 0.75 m
# clip, but a roof's eaves can extend past it, and that outer strip then has
# no points a facet may grow on — Miramar's remaining deficit includes
# ~250 sq ft of exactly that ring. Both LiDAR paths can therefore also
# gather building points in the ring out to OVERHANG_RING_M. Ring points
# never enter plane fitting; they only evidence facet growth into the ring
# (see _grow_into_overhang_ring), and only where they lie on the facet's own
# plane, connect back to the facet in steps of at most
# RING_EVIDENCE_ADJACENCY_M, and stay below the facet's own highest fitted
# elevation plus RING_EVIDENCE_Z_CAP_M (a taller neighbouring roof that
# merely crosses the plane's extension is not this roof's overhang).
# Whether the growth may fire at all depends on what the footprint polygon
# traces (see ROOF_OUTLINE_PROVIDERS below): where the county traces the
# WALL line (Broward), the ring past it is real roof and the growth is
# worth a great deal (Miramar's total error went to -0.4% with the ring at
# 1.5 m); where the footprint already traces the ROOF outline (Miami-Dade),
# the same growth annexes non-roof surface beyond the eave (at Annel's
# house a same-pitch patio cover added +92 sq ft the FirstMeasure report
# does not count). The ring therefore defaults to 1.5 m and is gated per
# footprint provider in _fit_facets, not per deployment.
OVERHANG_RING_M = float(os.getenv("OVERHANG_RING_M", "1.5"))
# Scout ring (fix/outline-edge-support, NW60): the gathering paths
# read building points only out to OVERHANG_RING_M past the selected
# footprint — a hard universe. When the county polygon itself is
# truncated (NW60, 2280 NW 60th St: the Miami-Dade polygon, last
# updated 2015, is ~3.6 m / ~350 sq ft short of the house's south
# end; widths agree to 0.2 m, the length does not), the missing
# section's points are never even read, no facet can be fitted
# there, and the drawing stops at the ring no matter what the
# downstream passes do (the run's only under-measurement, -18.5%).
# Both gathering paths therefore also read a SCOUT pool out to
# SCOUT_RING_M. Scout points never enter fitting directly: in
# _facets_from_local_points, scout points that chain back to the
# fit/ring pool in steps of at most RING_EVIDENCE_ADJACENCY_M (the
# same continuity standard as ring growth) and number at least
# MIN_ROOF_POINTS extend the working footprint to cover their
# patch (see _scout_footprint_extension), and the pools are
# re-split against the extended footprint. A detached neighbour
# across a point-free gap cannot chain, so the scout cannot
# annex another building.
SCOUT_RING_M = float(os.getenv("SCOUT_RING_M", "4.0"))
SCOUT_MIN_PATCH_AREA_M2 = float(os.getenv("SCOUT_MIN_PATCH_AREA_M2", "3.0"))
SCOUT_MAX_AREA_RATIO = float(os.getenv("SCOUT_MAX_AREA_RATIO", "1.75"))
# Scout appendage evidence (pro-comparison fix round 4): the scout
# extension above keys on the fitted planes, so it can only grow
# the footprint over territory the first fit already explains.
# An attached near-flat structure the footprint truncates — the
# SW302 patio cover, 462 sq ft in the pro report against a 68.6
# sq ft sliver inside the footprint — is fitted by NO first-fit
# plane (the cover facet only appears later, in discovery, over
# the sliver), so its out-of-footprint points are invisible to
# the extension. _scout_appendage_planes therefore looks for the
# appendage's own plane in the ring+scout points the fitted
# planes do NOT explain: a chained, clustered, near-flat planar
# surface that is ALSO supported inside the footprint by points
# the fitted planes do not explain (the sliver — a neighbour's
# coplanar roof or a canopy has no such interior support, and a
# canopy is not planar at the evidence residual). Surviving
# planes join the extension's evidence list, and ring points
# lying on them join its evidence pool; the extension's own
# patch, bridge and area-ratio bars then decide the territory.
SCOUT_APPENDAGE_MAX_GRADIENT = float(
    os.getenv("SCOUT_APPENDAGE_MAX_GRADIENT", "0.27")
)
SCOUT_APPENDAGE_MIN_CLUSTER_POINTS = int(
    os.getenv("SCOUT_APPENDAGE_MIN_CLUSTER_POINTS", "40")
)
SCOUT_APPENDAGE_MIN_INLIER_SHARE = float(
    os.getenv("SCOUT_APPENDAGE_MIN_INLIER_SHARE", "0.75")
)
SCOUT_APPENDAGE_MIN_INTERIOR_POINTS = int(
    os.getenv("SCOUT_APPENDAGE_MIN_INTERIOR_POINTS", "25")
)
# The sliver must also be a substantial share of the in-footprint
# points, not a trace: a truncated appendage attaches along a
# whole edge, so its sliver is a real strip of the roof (SW302's
# cover: 248 of 1,515 in-footprint points, 16%). A plane with
# only a trace inside (Hialeah 839: 34 of 2,766, 1.2% — a minor
# surface on a complex roof) is not a truncated appendage, and
# extending the footprint for it refits — and can re-segment —
# a roof that was already measured correctly.
SCOUT_APPENDAGE_MIN_SUPPORT_SHARE = float(
    os.getenv("SCOUT_APPENDAGE_MIN_SUPPORT_SHARE", "0.05")
)
# Phase 5h outline policy (prototype): the drawing outline starts
# from _drawing_outline's result, then each of its edges is shifted
# outward by the extent the fit pool itself measures along that
# edge — points lying on the owning facet's plane (within
# OUTLINE_SUPPORT_TOL_M, the explained-share tolerance) in a
# corridor along the edge. The 2026-11-28 eave placement audit
# found the real roof edge typically 0.3–0.7 m OUTSIDE the
# footprint-drawn line on the Miami-Dade houses (whose providers
# clip both the fitted facets and the drawing to the polygon),
# while the professional reports' perimeter totals run longer
# than the service's on every validation house. A per-sample
# extent is the 90th percentile of supporting points' outward
# distances, so a stray point cannot pull an edge; it counts only
# when at least OUTLINE_SUPPORT_MIN_POINTS support it and some
# supporter reaches back to within OUTLINE_SUPPORT_INNER_M of the
# line itself. An edge
# shifts only when at least OUTLINE_SUPPORT_SHARE of its samples
# are supported; its shift is the median sample extent, capped at
# OVERHANG_RING_M (the fitter's own evidence bound for roof past
# a traced line). No support, no shift — the policy never invents
# an overhang the cloud does not show. ROOF_OUTLINE_POLICY=off
# restores the pre-5h outline exactly; ROOF_OUTLINE_AREA_CREDIT
# gates the strip area credits separately (see _drawing_partition).
# The credits default OFF: the Phase 5h gate measured them failing
# the area gate on every growing Miami-Dade house — the pro
# reports' areas are footprint-plan areas at their own pitch
# reads, so crediting the true overhang strip overshoots them
# (results-phase5h/summary.md). The machinery stays behind the
# flag for the day a pro reference measures true surface extent.
OUTLINE_POLICY_CLOUD = os.getenv("ROOF_OUTLINE_POLICY", "cloud") == "cloud"
OUTLINE_AREA_CREDIT = os.getenv("ROOF_OUTLINE_AREA_CREDIT", "off") == "on"
OUTLINE_SUPPORT_TOL_M = float(os.getenv("OUTLINE_SUPPORT_TOL_M", "0.15"))
OUTLINE_SUPPORT_MIN_POINTS = int(os.getenv("OUTLINE_SUPPORT_MIN_POINTS", "3"))
OUTLINE_SUPPORT_INNER_M = float(os.getenv("OUTLINE_SUPPORT_INNER_M", "0.35"))
OUTLINE_SUPPORT_SHARE = float(os.getenv("OUTLINE_SUPPORT_SHARE", "0.25"))
OUTLINE_MIN_OFFSET_M = float(os.getenv("OUTLINE_MIN_OFFSET_M", "0.05"))
OUTLINE_SAMPLE_STEP_M = 0.25
# Edge-support audit (fix/outline-edge-support): the growth above is
# not the only way a shipped outline can outrun the LiDAR edge — a
# wall provider's base outline is an area-matched uniform buffer, so
# it distributes its offset along edges whose points end at the wall
# too. The audit re-measures every outline segment against the
# chained on-plane support (the same evidence standard as the
# growth) and FLAGS a segment in the drawing_quality block when the
# median supported extent falls short of the line by more than
# OUTLINE_EDGE_AUDIT_TOL_M. It never moves geometry: applying the
# correction through the only available re-tiling path was
# measured on Ave148 to scramble the shipped seam graph (valley
# total 45.7 -> 132.5 ft on a -1.2 m2 outline pull), so — like
# _footprint_coverage_review — the audit reports the overshoot for
# review and the drawing stands. The tolerance is deliberately
# large: on pitched eaves the last on-plane return systematically
# stops well inside the true edge (fascia/drip edge are not on the
# roof plane, and the farthest-return ruler under-reads where
# returns thin), and the golden validation houses read median
# shortfalls up to ~0.7 m on individual segments. Only a shortfall
# beyond that systematic band is unambiguous overshoot (a buffer
# or growth runaway), so the audit is an egregious-overshoot
# guard, not an edge tracer. Segments without corridor evidence
# are not flagged: no evidence, no claim. The audit is part of
# the cloud outline policy — ROOF_OUTLINE_POLICY=off or
# ROOF_OUTLINE_EDGE_AUDIT=off disables it.
OUTLINE_EDGE_AUDIT = os.getenv("ROOF_OUTLINE_EDGE_AUDIT", "on") != "off"
OUTLINE_EDGE_AUDIT_TOL_M = float(os.getenv("OUTLINE_EDGE_AUDIT_TOL_M", "1.0"))
OUTLINE_EDGE_AUDIT_SHARE = float(os.getenv("OUTLINE_EDGE_AUDIT_SHARE", "0.5"))
RING_EVIDENCE_ADJACENCY_M = float(os.getenv("RING_EVIDENCE_ADJACENCY_M", "1.0"))
RING_EVIDENCE_Z_CAP_M = float(os.getenv("RING_EVIDENCE_Z_CAP_M", "0.25"))
# Competing planes: largest-first resolution drops a candidate that keeps
# less than MIN_FACET_REMAINING_FRACTION of its hull as a duplicate. Two
# genuinely different planes can face the same way over one roof section
# (Miramar's SE section holds a 4.26/12 and a 5.64/12 surface); the loser
# is then not a duplicate but a real plane whose points the winner does
# not explain. A dropped candidate with at least
# COMPETING_PLANE_MIN_POINTS such points — fitting its own plane within
# COMPETING_PLANE_RESIDUAL_M while every accepted plane misses them by
# more than that — is rescued: the contested ground is split along the
# planes' intersection lines (see _competing_plane_share).
COMPETING_PLANE_MIN_POINTS = int(os.getenv("COMPETING_PLANE_MIN_POINTS", "150"))
COMPETING_PLANE_RESIDUAL_M = float(os.getenv("COMPETING_PLANE_RESIDUAL_M", "0.20"))
# Overflight demotion: a resampled ("supplemental") scan can lay a dense
# sheet of fill points at eave height across a roof it could not observe,
# and a near-flat plane fitted to that sheet is a strong RANSAC candidate
# — its inliers are numerous and its convex hull, bridged by the real
# slopes' eave bands, spans the whole building. But the sheet is not a
# roof surface: the building's real sloped planes pass ABOVE it over the
# ground it claims. A near-flat facet whose claim is majority-overflown
# by the adjoining sloped facets (the part of its polygon where a
# neighbour's plane is the higher one) is therefore dropped after hull
# resolution, and the completion passes tessellate its ground among the
# real facets along their intersection lines. A genuine flat section
# sits beyond its neighbours' eave lines, where their planes pass BELOW
# it, so it is not overflown and survives untouched; the neighbour
# restriction (the overflying facet must actually adjoin the flat one)
# keeps a distant slope's infinite plane extension from casting a vote.
FLAT_DEMOTE_MAX_RISE_PER_12 = float(os.getenv("FLAT_DEMOTE_MAX_RISE_PER_12", "1.0"))
FLAT_DEMOTE_MIN_OVERFLIGHT_SHARE = float(
    os.getenv("FLAT_DEMOTE_MIN_OVERFLIGHT_SHARE", "0.5")
)
FLAT_DEMOTE_NEIGHBOUR_M = float(os.getenv("FLAT_DEMOTE_NEIGHBOUR_M", "1.0"))
# Footprint provenance decides two things in _fit_facets: whether the
# overhang ring may grow facets past the polygon, and whether facet edges
# are clipped back to the polygon. Miami-Dade County's building footprints
# are derived from the county LiDAR survey itself (the layer's SOURCE code
# 'L'), so the polygon traces the ROOF outline — eave overhang is already
# inside it, and surface past the eave (an attached patio cover at Annel's
# house, same pitch, same height) is not part of the measured roof. Every
# other provider used here (Broward County, ArcGIS USA Structures,
# OpenStreetMap, City of Miramar parcels) traces the WALL line, so the
# roof legitimately extends past the polygon by the eave overhang and the
# ring evidence may claim it. Providers not in this set are treated as
# wall outlines.
ROOF_OUTLINE_PROVIDERS = frozenset({"Miami-Dade County Building Footprints"})
# P5 absorption experiment: a wall-line provider normally earns the
# overhang-ring treatment, but that inference fails when the polygon
# already tracks the roof edge and the surrounding returns are tree
# canopy rather than eave surface. Canopy is locally rough in a way a
# roof plane is not: in the validation set, West Park's outside-footprint
# returns had median local PCA RMS 0.124 m (6.2x its inside median),
# while the genuine wall-line Miramar houses read 0.045-0.063 m
# (2.1-2.6x). Require BOTH an absolute roughness floor and a large
# outside/inside ratio before overriding the provider's wall-line
# treatment for a single fit; insufficient point evidence never fires.
PROVENANCE_CANOPY_RMS_M = float(os.getenv("PROVENANCE_CANOPY_RMS_M", "0.10"))
PROVENANCE_CANOPY_RATIO = float(os.getenv("PROVENANCE_CANOPY_RATIO", "4.0"))
PROVENANCE_MIN_OUTSIDE_POINTS = int(os.getenv("PROVENANCE_MIN_OUTSIDE_POINTS", "40"))
PROVENANCE_MIN_INSIDE_POINTS = int(os.getenv("PROVENANCE_MIN_INSIDE_POINTS", "40"))
# Boundary snapping: the resolution/shrink/growth passes can leave two
# facets that share one physical seam a few decimetres apart, so the edge
# classifier sees two perimeters instead of one shared edge (Miramar's
# ridge nearly vanished this way). After all growth, boundary vertices of
# one facet that lie within this tolerance of a neighbour's boundary move
# to the midpoint between the two boundaries, and any overlap the move
# creates is trimmed back, so adjacent facets end up coincident and
# disjoint.
BOUNDARY_SNAP_TOLERANCE_M = float(os.getenv("BOUNDARY_SNAP_TOLERANCE_M", "0.5"))
# Valley protection for overhang growth: a valley runs out to the eave,
# and ring growth at its mouth would fill the concave corner (and, by
# moving the facet outline, can cost the valley its classification).
# Growth pieces are clipped out of a corridor this wide around each
# existing valley seam, extended into the ring along its own line.
VALLEY_GROWTH_CLEARANCE_M = float(os.getenv("VALLEY_GROWTH_CLEARANCE_M", "0.5"))
# Emission conditioning: the CRM drawing path (detectedFacetsToDrawing ->
# measureDrawing -> roofDrawingPdf) validates facet boundaries far more
# strictly than this service's own geometry passes do. Its response schema
# caps a boundary at 200 lat/lon entries and its drawing schema at 100
# points per plane; measureDrawing rejects facet pairs overlapping by
# more than 0.1 sq ft in plan; and its converter snaps cross-facet
# vertices within 1.0 ft of each other to their midpoint, which folds
# rings whose vertices sit closer than the snap distance without being
# the same corner. Densified hull rings (segmentize adds a vertex every
# metre), snap-pass fallbacks that keep pre-snap geometry, and
# near-but-not-exactly coincident junction vertices all violated one of
# those rules on real houses (Miramar's largest facet emitted 202
# boundary points; Annel's facets carried duplicate points at the
# converter's precision). _condition_polygons_for_emission therefore
# reworks the serialized boundary into drawing-ready geometry: valid
# simple rings, pairwise disjoint, junction vertices exactly shared,
# no edge shorter than the converter's snap distance, and at most
# EMISSION_MAX_RING_POINTS vertices per ring.
EMISSION_MAX_RING_POINTS = int(os.getenv("EMISSION_MAX_RING_POINTS", "96"))
EMISSION_MIN_EDGE_M = float(os.getenv("EMISSION_MIN_EDGE_M", "0.30"))
EMISSION_SHORT_EDGE_DEVIATION_M = float(
    os.getenv("EMISSION_SHORT_EDGE_DEVIATION_M", "0.03")
)
EMISSION_SNAP_TOLERANCE_M = 0.3048  # the CRM converter's 1.0 ft vertex snap
# Shared-graph ring simplification (see _simplify_tiling_chains):
# raster (DSM-labelled) tilings arrive with a staircase vertex every
# DSM cell (0.30-0.50 m, density-driven) along every seam, and the
# rings ship that staircase to the sketch. A staircase vertex sits at
# most cell/sqrt(2) off the true line, so this tolerance clears the
# staircase at the densities these houses measure at while staying
# under the converter's 1 ft (0.3048 m) vertex snap — no simplified
# point moves farther than the converter would already snap, and
# chain endpoints (junctions) never move at all.
EMISSION_CHAIN_SIMPLIFY_TOL_M = float(
    os.getenv("EMISSION_CHAIN_SIMPLIFY_TOL_M", "0.30")
)
# Raster-staircase signature (see _simplify_tiling_chains): a vertex
# counts as staircase only when BOTH of its original neighbours sit
# within this distance. A DSM cell is at most 0.50 m, so a staircase
# step is at most ~0.71 m on the diagonal (a straight run along cell
# edges can stretch to ~1.5 m); a vertex between longer segments is
# a real feature — a jog in the outline, a corner — however small its
# deviation from its chord, and it is never dropped.
EMISSION_STAIRCASE_MAX_SEG_M = float(
    os.getenv("EMISSION_STAIRCASE_MAX_SEG_M", "1.5")
)
# Raster-staircase straightening (see _straighten_staircase_chains):
# a seam chain polygonized from the DSM label raster carries a
# recognisable signature — axis-aligned segments whose lengths are
# whole multiples of the raster cell. The cell is density-driven
# (0.30-0.50 m on the validation tiles); the range below adds margin
# for coarser rasters while staying well under a real feature's
# segment length. A staircase corner can sit at most one cell
# diagonal off the crease the trace follows, so the straightening
# verification band is that diagonal plus slack for the boundary
# graph's micro-segment contraction, which can move a traced vertex
# by up to half a micro-segment at a step's end.
EMISSION_STAIRCASE_CELL_MIN_M = float(
    os.getenv("EMISSION_STAIRCASE_CELL_MIN_M", "0.15")
)
EMISSION_STAIRCASE_CELL_MAX_M = float(
    os.getenv("EMISSION_STAIRCASE_CELL_MAX_M", "0.75")
)
EMISSION_STAIRCASE_AXIS_SHARE = 0.7
EMISSION_STAIRCASE_BAND_SLACK_M = 0.10
# Final disjointness margin: the last conditioning operation subtracts
# each facet against its neighbours' ground buffered by this much, so
# the hairline gap absorbs the centimetre-scale displacement the
# lat/lon round-trip (7 dp rounding, the converter's own projection
# constants) can add along a seam before measureDrawing measures it.
EMISSION_GAP_M = float(os.getenv("EMISSION_GAP_M", "0.02"))
# Converter-repair dedup guard (see _repair_boundaries_for_converter):
# dropping a repeated vertex moves the ring by the triangle the vertex
# forms with its ring neighbours. A repeated vertex can carry real
# geometry — a pinched ring visits one point twice — so a repeat is
# dropped only when its triangle is at most this big (a consecutive
# duplicate's triangle is ~0; a micro-spike's is smaller still).
# Miramar facet-3's pinch triangle is 66.9 sq ft: dropping it un-pinched
# the ring across the notch, grew the facet by 6.2 sq m, and let the
# trim below amputate its neighbours.
CONVERTER_DEDUP_MAX_TRIANGLE_SQFT = 0.5
CACHE_TTL_SECONDS = max(60, int(os.getenv("CACHE_TTL_SECONDS", "86400")))
MAX_RESPONSE_CACHE = 200
CANDIDATE_SEARCH_RADIUS_M = 80.0
# Overall budget for one /v1/roof/locate request (geocoding + the
# footprint lookup). The hosting proxy kills requests at ~34 s (a
# stalled locate surfaced as a 502 after ~34 s on 2026-11-28), so the
# budget stays well clear of it: uncontended, the providers answer in
# ~1 s each and a locate completes in ~2-4 s; the budget only binds
# when a provider genuinely hangs (its own timeout is 12-25 s) or the
# single instance is busy with an analysis — in which case the lookup
# answers from whichever providers already responded, or with the
# 503 provider-outage contract, instead of dying at the proxy.
LOCATE_DEADLINE_S = float(os.getenv("ROOF_LOCATE_DEADLINE_S", "25"))
_RESPONSE_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
# --- Asynchronous analysis jobs -------------------------------------------
# A cold-cache analysis is dominated by USGS tile downloads (~180 MB at
# throttled per-connection speeds) and can run far longer than any HTTP
# request window on the free hosting tier — a synchronous POST dies at the
# platform's ~271 s wall before the download finishes. The jobs API splits
# submission from execution: POST /v1/roof/analyze/jobs returns 202 with a
# job id immediately, the analysis runs on a worker thread with its own
# event loop (so status polls stay responsive while the pipeline blocks on
# CPU fitting), and GET /v1/roof/analyze/jobs/{id} reports progress and,
# when complete, the exact payload the synchronous endpoint returns.
# Job state is in-memory first, with a write-through record on disk
# (see _persist_job): the free tier has no durable disk, so a job lost
# to a container replacement or redeploy still cannot be recovered —
# it fails loudly (the id simply stops existing, GET answers 404
# job_not_found) and the CRM resubmits automatically. But a process
# restart inside one container lifetime (a crash, an OOM kill, a worker
# restart) no longer loses the queue: queued jobs are re-queued from
# their records on startup, a job that was running is resumed from
# scratch under the same id, and a completed job's result survives so
# a poll landing just after the restart still gets its answer. No
# human retries either way.
JOB_TTL_SECONDS = max(300, int(os.getenv("JOB_TTL_SECONDS", "1800")))
MAX_STORED_JOBS = max(10, int(os.getenv("MAX_STORED_JOBS", "100")))
MAX_CONCURRENT_JOBS = max(1, int(os.getenv("MAX_CONCURRENT_JOBS", "2")))
# How often a job waiting for a worker slot re-reports while queued:
# the CRM calls a job stalled when its stage/detail/fraction report
# does not change for 10 minutes, so the heartbeat must tick well
# inside that window — and its detail text must actually change (the
# waiting-minutes count) or the CRM reads it as frozen.
JOB_QUEUE_HEARTBEAT_S = max(5.0, float(os.getenv("JOB_QUEUE_HEARTBEAT_S", "30")))
# Where job records live: a sibling of the tile cache, so pointing
# LIDAR_CACHE_DIR at a paid persistent disk carries the queue with
# it. On the free tier this is /tmp and a redeploy still wipes it —
# the 404/resubmit contract above is the fallback for that case.
JOB_QUEUE_DIR = Path(
    os.getenv("JOB_QUEUE_DIR", str(LIDAR_CACHE_DIR.parent / "roof-job-queue"))
)
# A job interrupted by a restart is resumed from scratch under the
# same id — analysis is deterministic enough that a re-run is safe.
# But a job whose own run kills the process (a pathological tile, an
# OOM) would crash-loop the service if it were resumed forever, so
# after this many interruptions it fails terminally with a
# plain-language error instead of being re-queued.
JOB_QUEUE_MAX_INTERRUPTIONS = max(0, int(os.getenv("JOB_QUEUE_MAX_INTERRUPTIONS", "2")))
_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()
_JOB_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_JOBS)
_JOB_PERSIST_LOCK = threading.Lock()
# In-flight tile downloads, keyed by download URL (see
# _download_tile_shared): two concurrent jobs needing the same tile
# share one download instead of racing the same cache part files.
_TILE_FETCHES: dict[str, dict[str, Any]] = {}
_TILE_FETCH_LOCK = threading.Lock()
# Tile download acceleration: the USGS host (rockyweb) honours HTTP Range
# requests but throttles each connection, so a large tile is fetched as
# several byte ranges in parallel and reassembled. Any failure in the
# ranged path falls back to the original single-stream download.
TILE_DOWNLOAD_CHUNKS = max(1, int(os.getenv("TILE_DOWNLOAD_CHUNKS", "4")))
TILE_DOWNLOAD_RANGED_MIN_BYTES = max(
    1, int(float(os.getenv("TILE_DOWNLOAD_RANGED_MIN_MB", "16")) * 1_000_000)
)
# Tile fetch retries at the project-attempt level: _download_tile retries
# inside one call, but a failure that still escapes it (a throttle that
# outlasts the internal backoff, a FileNotFoundError from two concurrent
# jobs racing the same cache file) is transient, not evidence that the
# survey lacks coverage — so ensure_tile retries the whole fetch with
# backoff before a project attempt may call the tile failed.
ENSURE_TILE_ATTEMPTS = max(1, int(os.getenv("ENSURE_TILE_ATTEMPTS", "3")))
ENSURE_TILE_RETRY_DELAY_S = float(os.getenv("ENSURE_TILE_RETRY_DELAY_S", "15"))
# TNM product-search retries: The National Map answers transient 429/5xx
# under load — and on 2026-11-30 it flapped between HTTP 500 (21:58 UTC)
# and HTTP 200 (22:06 UTC) within minutes. A search that fails once must
# not zero the measurement: retryable statuses (429/5xx) and transport
# errors are retried with exponential backoff, then fail terminally with
# a plain-language error the CRM can show as-is (no raw URL in the
# message — the raw error stays in the exception chain / server logs).
# A non-retryable client error (400/404/...) fails fast: retrying cannot
# change that answer. Total worst-case search budget is bounded:
# attempts x 30 s request timeout + the backoff below.
TNM_SEARCH_ATTEMPTS = max(1, int(os.getenv("TNM_SEARCH_ATTEMPTS", "4")))
TNM_SEARCH_RETRY_BASE_DELAY_S = float(os.getenv("TNM_SEARCH_RETRY_BASE_DELAY_S", "5"))
TNM_SEARCH_RETRY_MAX_DELAY_S = float(os.getenv("TNM_SEARCH_RETRY_MAX_DELAY_S", "60"))
TNM_RETRYABLE_STATUSES = frozenset({429, 500, 502, 503, 504})
# Cached-tile fallback when the TNM search stays down: a tile downloaded
# for a nearby footprint is reused from the local cache instead of failing
# the measurement. The sidecar records the footprint search box that
# discovered the tile; a new footprint counts as covered when it sits
# inside that box expanded by this margin (tiles are kilometre-scale, a
# footprint is metres). The margin is a heuristic, never a correctness
# claim: the points are still clipped to the footprint and facets must be
# found, so a tile that does not actually cover the footprint yields no
# facets and the measurement fails cleanly instead of measuring wrong.
TNM_CACHE_FALLBACK_MARGIN_M = float(os.getenv("TNM_CACHE_FALLBACK_MARGIN_M", "500"))
# Render's free tier has no persistent disk: the tile cache below lives in
# /tmp and is wiped on every spin-down, restart, or redeploy, so the
# fallback only helps within one service lifetime. A paid Render instance
# with a persistent disk (LIDAR_CACHE_DIR pointed at the mount) is the
# durable fix — it needs Fredy's approval, so it is documented in the
# service README rather than switched on here.
ProgressReporter = Callable[[str, "str | None", "float | None"], None]

@asynccontextmanager
async def lifespan(_app):
    # Restore any job-queue records written before a process restart
    # (queued jobs re-queue, interrupted runs resume under the same id).
    # Runs at startup, after the whole module is loaded, so
    # _restore_persisted_jobs may be defined below.
    counts = _restore_persisted_jobs()
    if any(counts.values()):
        print(f"job queue restored on startup: {counts}", flush=True)
    yield


app = FastAPI(title=APP_NAME, version="1.0.0", lifespan=lifespan)
origins = [item.strip() for item in os.getenv("CORS_ORIGINS", "*").split(",") if item.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


class AnalyzeRequest(BaseModel):
    street_address: str | None = Field(default=None, min_length=5, max_length=300)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    footprint_candidate_id: str | None = Field(default=None, min_length=8, max_length=128)
    # Optional user pin from the CRM measurement-order form. When a
    # street address is also supplied, the pin steers footprint
    # candidate search and auto-selection (the candidate containing,
    # else nearest to, the pin wins the point-based scoring) so moving
    # the pin to the correct building changes what gets measured. The
    # geocoded address point remains the response location. Ignored
    # for coordinates-only requests, where lat/lon already is the
    # point. Absent pin = the pre-existing behaviour, unchanged.
    pin_lat: float | None = Field(default=None, ge=-90, le=90)
    pin_lon: float | None = Field(default=None, ge=-180, le=180)
    # Optional multi-structure mode from the CRM measurement-order
    # form's "Include outbuilding" checkbox. When true, the pipeline
    # additionally identifies detached structures on the same property
    # (detached garage, shed, guest house — separate footprints near
    # the selected main building), measures each one with the same
    # LiDAR facet pipeline, and returns them in an additive
    # `structures` array. The top-level response always describes the
    # main structure exactly as before; with the flag off (the
    # default) the response is byte-identical to the historical one.
    include_outbuilding: bool = False

    @model_validator(mode="after")
    def validate_location(self):
        if not self.street_address and (self.lat is None or self.lon is None):
            raise ValueError("Provide street_address or both lat and lon.")
        if (self.lat is None) != (self.lon is None):
            raise ValueError("Latitude and longitude must be provided together.")
        if (self.pin_lat is None) != (self.pin_lon is None):
            raise ValueError("Pin latitude and longitude must be provided together.")
        return self


class LocateRequest(BaseModel):
    """Footprint lookup for the CRM measurement-order form's Locate
    button: a point (the browser-geocoded address point) and/or a
    street address. No LiDAR, no measurement — the response is the
    selected building footprint's centroid so the form's pin can sit
    on the house instead of on the geocoded street point."""

    street_address: str | None = Field(default=None, min_length=5, max_length=300)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def validate_location(self):
        if not self.street_address and (self.lat is None or self.lon is None):
            raise ValueError("Provide street_address or both lat and lon.")
        if (self.lat is None) != (self.lon is None):
            raise ValueError("Latitude and longitude must be provided together.")
        return self


def _polygon_area_sqft(polygon: Polygon) -> float:
    # Local azimuthal-equidistant projection avoids treating degrees as feet.
    from pyproj import CRS
    center = polygon.representative_point()
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={center.y} +lon_0={center.x} +datum=WGS84 +units=m +no_defs"
    )
    transformer = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    projected = Polygon([transformer.transform(x, y) for x, y in polygon.exterior.coords])
    return float(projected.area * 10.7639104167)



def _footprint_match_fields(metadata: dict[str, Any]) -> dict[str, Any]:
    """Expose address-to-building match evidence to the CRM without guessing."""
    fields: dict[str, Any] = {}
    inside = metadata.get("address_point_inside_footprint")
    distance = metadata.get("address_to_footprint_distance_m")
    if isinstance(inside, bool):
        fields["address_point_inside_footprint"] = inside
    if isinstance(distance, (int, float)) and math.isfinite(distance) and distance >= 0:
        fields["address_to_footprint_distance_m"] = round(float(distance), 2)
    if metadata.get("candidate_id"):
        fields["candidate_id"] = metadata["candidate_id"]
    if metadata.get("footprint_hash"):
        fields["footprint_hash"] = metadata["footprint_hash"]
    if isinstance(metadata.get("selection"), dict):
        fields["selection"] = metadata["selection"]
    if isinstance(metadata.get("parcel_unit_bounding"), dict):
        fields["parcel_unit_bounding"] = metadata["parcel_unit_bounding"]
    return fields


def _distance_to_footprint_meters(polygon: Polygon, lat: float, lon: float) -> float:
    """Measure address-point distance in a local metric projection, not degrees."""
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m +no_defs"
    )
    transformer = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    projected_polygon = Polygon(
        [transformer.transform(x, y) for x, y in polygon.exterior.coords]
    )
    projected_point = Point(*transformer.transform(lon, lat))
    return float(projected_polygon.distance(projected_point))


# Footprint-extent review (pro-comparison 2026-12-08, REPORT D8):
# the selection score's containment term (+100) lets a footprint for
# an entire attached multi-unit strip win unchallenged when the
# address point merely falls INSIDE it — at Ballantrae a 6,007 sq ft
# county footprint for the whole strip was measured as one unit's
# roof (+284%). No unit boundary exists in any provider layer, so
# the strip cannot be bounded to the subject unit from the available
# data; what CAN be detected is the signature — a footprint beyond
# the typical single-residence band (the same 6,000 sq ft ceiling
# the selection score's plausibility term uses) whose address point
# sits far off the building's centre, the position of one unit in a
# larger building rather than of the building itself. That evidence
# raises a scope review on the payload instead of silently shipping
# a whole-building measurement as the unit's roof. A large house
# centred on its address point carries no such evidence and is not
# flagged.
EXTENT_REVIEW_MIN_AREA_SQFT = 6000.0
EXTENT_REVIEW_MIN_CENTROID_OFFSET_RATIO = 0.40
# Fit clip for a parcel-bounded footprint (round 7): the usual
# 0.75 m hull clip exists to retain ordinary eave overhang past a
# wall line, but a parcel-bounded footprint is an exact legal
# boundary through a continuous roof — there is no overhang past
# a party line, and at Ballantrae the 0.75 m band around the
# 1,669.5 sq ft unit share is worth ~+25% of claimed plan area
# from the neighbours' roof surface. A bounded footprint is
# therefore fitted with a near-exact clip (a small tolerance for
# county-GIS misregistration between the parcel and footprint
# layers, which the same county publishes).
PARCEL_BOUNDED_FIT_CLIP_M = float(os.getenv("PARCEL_BOUNDED_FIT_CLIP_M", "0.15"))


def _footprint_extent_review(
    polygon: Polygon, lat: float, lon: float
) -> dict[str, Any] | None:
    """Scope evidence that the selected footprint may be a larger
    attached building (e.g. a multi-unit strip) rather than the
    subject property alone. Returns a review dict, or None when
    the evidence does not hold. Pure geometry — no provider calls.
    """
    area_sqft = _polygon_area_sqft(polygon)
    if area_sqft <= EXTENT_REVIEW_MIN_AREA_SQFT:
        return None
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m +no_defs"
    )
    transformer = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    projected = Polygon(
        [transformer.transform(x, y) for x, y in polygon.exterior.coords]
    )
    point = Point(*transformer.transform(lon, lat))
    if not projected.contains(point):
        # The extent signature is about a point inside a too-large
        # building; an outside point has distance evidence instead.
        return None
    centroid = projected.centroid
    offset_m = float(centroid.distance(point))
    radius_m = max(
        (centroid.distance(Point(x, y)) for x, y in projected.exterior.coords),
        default=0.0,
    )
    if radius_m <= 0:
        return None
    ratio = offset_m / radius_m
    if ratio <= EXTENT_REVIEW_MIN_CENTROID_OFFSET_RATIO:
        return None
    return {
        "needed": True,
        "area_sqft": round(area_sqft, 1),
        "point_to_centroid_m": round(offset_m, 2),
        "centroid_offset_ratio": round(ratio, 3),
        "reason": (
            f"The selected footprint is {area_sqft:,.0f} sq ft — beyond "
            "the typical single-residence band — and the address point "
            f"sits {offset_m:.1f} m from its centre ({ratio:.0%} of its "
            "radius), the position of one unit in a larger attached "
            "building rather than of the whole building. No unit "
            "boundary exists in the footprint data, so the measurement "
            "may cover more than the subject property. Flagged for "
            "scope review; the whole footprint was measured rather "
            "than guessing a unit boundary."
        ),
    }


# Multi-structure identification (detached garages, sheds, guest
# houses). A detached structure is a SEPARATE footprint standing on
# the same property as the selected main building: near it, not
# overlapping it, much smaller than it, and with no evidence it
# belongs to a different address. Attached additions share the main
# footprint polygon in every provider layer, so they are part of the
# main structure by construction and are never split off.
#
# The size rules are load-bearing, not decoration: in dense South
# Florida streets the neighbouring HOUSE stands 3–30 m from the
# subject house — closer than a backyard garage on a big lot — so
# distance alone cannot separate "detached garage" from "the
# neighbour's house". What separates them is scale: garages, sheds
# and guest houses are a fraction of the main house's footprint,
# while the neighbour's house is house-sized. (Verified live on
# 9201 SW 24th Terrace, Miami: four 2,500–3,200 sq ft neighbouring
# houses sat within 45 m of a 1,827 sq ft main house; the size
# rules reject all four, a genuine 600 sq ft garage passes.)
DETACHED_MAX_GAP_M = 45.0
DETACHED_MAX_CENTROID_M = 40.0
DETACHED_MAX_STRUCTURES = 4
DETACHED_OVERLAP_FRACTION = 0.10
DETACHED_MAX_AREA_FRACTION = 0.6
DETACHED_MAX_AREA_SQFT = 1500.0
# Provider tags that mark a footprint as a separate dwelling — never
# an outbuilding of the subject property, however close it stands.
DETACHED_DWELLING_TAGS = frozenset(
    {"house", "detached", "semidetached_house", "residential", "apartments", "bungalow", "terrace"}
)


def _polygon_gap_meters(first: Polygon, second: Polygon) -> float:
    """Edge-to-edge distance between two footprints, in metres."""
    center = first.representative_point()
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={center.y} +lon_0={center.x} +datum=WGS84 +units=m +no_defs"
    )
    transformer = Transformer.from_crs("EPSG:4326", local, always_xy=True)

    def project(polygon: Polygon) -> Polygon:
        return Polygon([transformer.transform(x, y) for x, y in polygon.exterior.coords])

    return float(project(first).distance(project(second)))


def _centroid_distance_meters(first: Polygon, second: Polygon) -> float:
    """Distance between two footprints' centroids, in metres."""
    center = first.centroid
    local = CRS.from_proj4(
        f"+proj=aeqd +lat_0={center.y} +lon_0={center.x} +datum=WGS84 +units=m +no_defs"
    )
    transformer = Transformer.from_crs("EPSG:4326", local, always_xy=True)
    ax, ay = transformer.transform(center.x, center.y)
    bx, by = transformer.transform(second.centroid.x, second.centroid.y)
    return float(math.hypot(bx - ax, by - ay))


def _classify_detached_structures(
    main_polygon: Polygon,
    main_metadata: dict[str, Any],
    pool: list[tuple[float, Polygon, dict[str, Any]]],
    street_address: str | None,
) -> tuple[list[tuple[float, Polygon, dict[str, Any]]], list[dict[str, Any]]]:
    """Split the footprint candidate pool into detached structures of
    the main building's property versus everything else.

    Returns (accepted, audit): accepted holds (gap_m, polygon,
    metadata) sorted by gap to the main footprint, capped at
    DETACHED_MAX_STRUCTURES; audit records the decision and reasons
    for EVERY pool candidate so a classification can be reviewed
    after the fact. Pure geometry/metadata — no provider calls.
    """
    main_candidate_id = main_metadata.get("candidate_id")
    target_address_key = _normalize_street_address(street_address)
    main_area_sqft = float(main_metadata.get("area_sqft") or 0.0) or _polygon_area_sqft(
        main_polygon
    )
    accepted: list[tuple[float, Polygon, dict[str, Any]]] = []
    audit: list[dict[str, Any]] = []
    for _distance, polygon, meta in pool:
        candidate_id = meta.get("candidate_id")
        entry: dict[str, Any] = {
            "candidate_id": candidate_id,
            "provider": meta.get("provider"),
            "area_sqft": meta.get("area_sqft"),
        }
        if candidate_id == main_candidate_id:
            entry.update(decision="main", reasons=["selected as the main structure"])
            audit.append(entry)
            continue
        reasons: list[str] = []
        rejected: str | None = None
        # A second provider's rendering of the SAME building survives
        # the IoU dedupe when the two outlines differ enough; a real
        # detached structure never overlaps the main footprint.
        try:
            overlap = polygon.intersection(main_polygon).area
            smaller = min(polygon.area, main_polygon.area)
            overlap_fraction = overlap / smaller if smaller > 0 else 0.0
        except Exception:
            overlap_fraction = 0.0
        if overlap_fraction > DETACHED_OVERLAP_FRACTION:
            rejected = (
                f"overlaps the main footprint ({overlap_fraction:.0%} of the smaller "
                "outline) — same building from another source, not a detached structure"
            )
        gap_m = _polygon_gap_meters(main_polygon, polygon)
        entry["gap_to_main_m"] = round(gap_m, 2)
        if rejected is None and gap_m > DETACHED_MAX_GAP_M:
            rejected = (
                f"{gap_m:.1f} m from the main footprint exceeds the "
                f"{DETACHED_MAX_GAP_M:.0f} m same-property limit"
            )
        # Edge gap alone is not enough on wide lots: a wide main
        # house can sit within 45 m edge-to-edge of the NEXT street's
        # houses. A genuine outbuilding stands within the same lot,
        # so its centre stays near the main house's centre.
        centroid_m = _centroid_distance_meters(main_polygon, polygon)
        entry["centroid_to_main_m"] = round(centroid_m, 2)
        if rejected is None and centroid_m > DETACHED_MAX_CENTROID_M:
            rejected = (
                f"centre is {centroid_m:.1f} m from the main house's centre, beyond the "
                f"{DETACHED_MAX_CENTROID_M:.0f} m same-lot limit — a building on another lot"
            )
        candidate_area = float(meta.get("area_sqft") or 0.0)
        if rejected is None and (
            candidate_area > DETACHED_MAX_AREA_SQFT
            or candidate_area > DETACHED_MAX_AREA_FRACTION * main_area_sqft
        ):
            rejected = (
                f"footprint area {candidate_area:.0f} sq ft is house-sized (over the "
                f"{DETACHED_MAX_AREA_SQFT:.0f} sq ft outbuilding cap or "
                f"{DETACHED_MAX_AREA_FRACTION:.0%} of the main house's "
                f"{main_area_sqft:.0f} sq ft) — a neighbouring house, not an outbuilding"
            )
        tags = meta.get("building_tags") or {}
        if rejected is None:
            building_tag = str(tags.get("building") or "").strip().lower()
            if building_tag in DETACHED_DWELLING_TAGS:
                rejected = f"provider tags it as a separate dwelling (building={building_tag})"
        if rejected is None:
            # A footprint whose own recorded street address differs
            # from the requested address is the neighbour's building,
            # however close it stands.
            recorded_address = _normalize_street_address(tags.get("PROP_ADDR"))
            if recorded_address and target_address_key and recorded_address != target_address_key:
                rejected = "recorded street address differs from the requested address"
            elif recorded_address and target_address_key:
                reasons.append("recorded street address matches the requested address")
        if rejected is not None:
            entry.update(decision="rejected", reasons=[rejected])
            audit.append(entry)
            continue
        reasons.append(f"separate footprint {gap_m:.1f} m from the main structure")
        reasons.append(f"footprint area {candidate_area:.0f} sq ft")
        entry.update(decision="detached", reasons=reasons)
        audit.append(entry)
        accepted.append((gap_m, polygon, meta))
    accepted.sort(key=lambda row: (row[0], str(row[2].get("candidate_id"))))
    if len(accepted) > DETACHED_MAX_STRUCTURES:
        capped_ids = {row[2].get("candidate_id") for row in accepted[DETACHED_MAX_STRUCTURES:]}
        for entry in audit:
            if entry.get("candidate_id") in capped_ids and entry.get("decision") == "detached":
                entry.update(
                    decision="rejected",
                    reasons=[
                        f"beyond the {DETACHED_MAX_STRUCTURES} nearest detached structures cap"
                    ],
                )
        accepted = accepted[:DETACHED_MAX_STRUCTURES]
    return accepted, audit


async def _geocode_census(address: str) -> tuple[float, float, str]:
    """Free US Census geocoder fallback when the public Nominatim endpoint is throttled."""
    url = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"
    async with httpx.AsyncClient(timeout=25, headers={"User-Agent": USER_AGENT}) as client:
        response = await client.get(
            url,
            params={"address": address, "benchmark": "Public_AR_Current", "format": "json"},
        )
        response.raise_for_status()
        matches = response.json().get("result", {}).get("addressMatches", [])
    if not matches:
        raise HTTPException(404, "Address was not found by the OpenStreetMap or US Census geocoder.")
    match = matches[0]
    coordinates = match["coordinates"]
    return float(coordinates["y"]), float(coordinates["x"]), str(match.get("matchedAddress", address))


_ORDINAL_SUFFIX_RE = re.compile(r"^(\d+)(?:ST|ND|RD|TH)$")


def _strip_ordinal_suffix(token: str) -> str:
    """Strip an English ordinal suffix from a numeric street token:
    "32ND" -> "32", "101ST" -> "101". County records spell numbered
    streets bare while requests carry the ordinal, so both the
    server-side LIKE filter and the normalized comparison must see
    the bare number. Only digits + suffix is touched, so "ST" on its
    own is never mistaken for an ordinal."""
    return _ORDINAL_SUFFIX_RE.sub(r"\1", token)


async def resolve_broward_address_point(address: str) -> tuple[float, float, str, dict[str, Any]] | None:
    """Resolve a street address against Broward County's official site-address points.

    The query is deliberately narrow and the returned address is normalized and
    checked locally before its coordinates can replace a general geocoder result.
    """
    street_line = address.split(",", 1)[0].strip()
    tokens = re.findall(r"[A-Za-z0-9]+", street_line.upper())
    if len(tokens) < 3 or not tokens[0].isdigit():
        return None
    # Strip ordinal suffixes before deriving the server-side filter:
    # LIKE '%32ND%' returns no rows for a street the county spells
    # bare ("4311 SW 32 DR"), so the filter must use the bare number.
    tokens = [_strip_ordinal_suffix(token) for token in tokens]

    house_number = tokens[0]
    # Use a distinctive street-name token as a coarse server-side filter;
    # full normalized-address equality is the actual acceptance condition.
    street_tokens = [token for token in tokens[1:] if token not in {
        "N", "S", "E", "W", "NE", "NW", "SE", "SW",
        "NORTH", "SOUTH", "EAST", "WEST", "NORTHEAST",
        "NORTHWEST", "SOUTHEAST", "SOUTHWEST",
        "ST", "STREET", "AVE", "AVENUE", "RD", "ROAD",
        "DR", "DRIVE", "BLVD", "BOULEVARD", "CT", "COURT",
        "LN", "LANE", "PL", "PLACE", "TRL", "TRAIL",
        "PKWY", "PARKWAY", "HWY", "HIGHWAY",
    }]
    if not street_tokens:
        return None
    street_token = street_tokens[0].replace("'", "''")
    url = (
        "https://services.arcgis.com/JMAJrTsHNLrSsWf5/"
        "ArcGIS/rest/services/ZoningApp/FeatureServer/0/query"
    )
    params = {
        "where": (
            f"SITUS_HOUSE_NUMBER = '{house_number}' "
            f"AND FULL_SITE_ADDRESS LIKE '%{street_token}%'"
        ),
        "outFields": "FULL_SITE_ADDRESS,Address,FOLIO_NUMBER,CITY_NAME,ZIP_CODE,X_COORD,Y_COORD",
        "returnGeometry": "true",
        "outSR": "4326",
        "returnGeometry": "true",
        "resultRecordCount": "10",
        "f": "json",
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0), headers={"User-Agent": USER_AGENT}) as client:
            response = await client.get(url, params=params)
            response.raise_for_status()
            payload = response.json()
        if payload.get("error"):
            return None
        requested = _normalize_street_address(street_line)
        matches = []
        for feature in payload.get("features", []):
            attrs = feature.get("attributes") or {}
            candidate_address = attrs.get("FULL_SITE_ADDRESS") or attrs.get("Address") or ""
            if _normalize_street_address(str(candidate_address)) != requested:
                continue
            geometry = feature.get("geometry") or {}
            x = geometry.get("x", attrs.get("X_COORD"))
            y = geometry.get("y", attrs.get("Y_COORD"))
            if x is None or y is None:
                continue
            try:
                lon, lat = float(x), float(y)
            except (TypeError, ValueError):
                continue
            if not (-80.95 <= lon <= -80.05 and 25.0 <= lat <= 26.5):
                continue
            matches.append((lat, lon, str(candidate_address), {
                "source": "Broward County Address Points",
                "folio_number": attrs.get("FOLIO_NUMBER"),
                "city": attrs.get("CITY_NAME"),
                "zip_code": attrs.get("ZIP_CODE"),
            }))
        # Multiple exact records (for example, unit/address duplicates) are
        # not silently collapsed into one coordinate.
        return matches[0] if len(matches) == 1 else None
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        # County GIS is an enhancement, never a single point of failure.
        return None


async def geocode_with_provenance(address: str) -> tuple[float, float, str, dict[str, Any]]:
    """Resolve an address once and retain the provider evidence for diagnostics."""
    county_match = await resolve_broward_address_point(address)
    if county_match:
        lat, lon, matched_address, provenance = county_match
        return lat, lon, matched_address, dict(provenance)

    headers = {"User-Agent": USER_AGENT}
    try:
        async with httpx.AsyncClient(timeout=25, headers=headers) as client:
            response = await client.get(NOMINATIM_URL, params={"q": address, "format": "jsonv2", "limit": 1})
            response.raise_for_status()
            results = response.json()
        if results:
            item = results[0]
            return (
                float(item["lat"]),
                float(item["lon"]),
                str(item.get("display_name", address)),
                {"source": "OpenStreetMap Nominatim"},
            )
        lat, lon, matched = await _geocode_census(address)
        return lat, lon, matched, {"source": "US Census Geocoder"}
    except httpx.HTTPStatusError as exc:
        # Nominatim may return 429/629 when public rate limits or anti-abuse controls
        # are reached. Use the free US Census geocoder for US street addresses.
        if exc.response.status_code not in {429, 500, 502, 503, 504, 629}:
            raise
        lat, lon, matched = await _geocode_census(address)
        return lat, lon, matched, {"source": "US Census Geocoder"}
    except (httpx.TimeoutException, httpx.ConnectError):
        lat, lon, matched = await _geocode_census(address)
        return lat, lon, matched, {"source": "US Census Geocoder"}


async def geocode(address: str) -> tuple[float, float, str]:
    """Backward-compatible coordinate-only geocoder."""
    lat, lon, matched_address, _provenance = await geocode_with_provenance(address)
    return lat, lon, matched_address

def _normalize_street_address(value: str | None) -> str:
    """Normalize a street line for conservative exact address-attribute matching."""
    if not value:
        return ""
    street = value.split(",", 1)[0].upper()
    street = re.sub(r"[^A-Z0-9 ]+", " ", street)
    tokens = street.split()
    # Numbered streets are written with an ordinal in the request
    # ("32nd Dr") but bare in the county record ("32 DR"): strip the
    # ST/ND/RD/TH suffix from a numeric token so the two spellings
    # compare equal. Without this the Broward address-point lookup
    # never matches an ordinal-numbered street — 4311 SW 32nd Dr fell
    # through to Nominatim, whose point sits inside the 4421 lot, and
    # the service measured 4421's roof instead of 4311's.
    tokens = [_strip_ordinal_suffix(token) for token in tokens]
    expansions = {
        "N": "NORTH", "S": "SOUTH", "E": "EAST", "W": "WEST",
        "NE": "NORTHEAST", "NW": "NORTHWEST", "SE": "SOUTHEAST", "SW": "SOUTHWEST",
        "ST": "STREET", "AVE": "AVENUE", "AV": "AVENUE", "RD": "ROAD",
        "BLVD": "BOULEVARD", "DR": "DRIVE", "CT": "COURT", "LN": "LANE",
        "PL": "PLACE", "TRL": "TRAIL", "PKWY": "PARKWAY", "HWY": "HIGHWAY",
    }
    return " ".join(expansions.get(token, token) for token in tokens)


async def resolve_miramar_parcel(lat: float, lon: float) -> tuple[Polygon | None, dict[str, Any]]:
    """Find the unique Miramar parcel containing a resolved address point."""
    url = ("https://services6.arcgis.com/dAtAhTJ12QXYHJYN/ArcGIS/rest/services/"
           "MiramarParcels/FeatureServer/20/query")
    params = {"where": "1=1", "geometry": f"{lon},{lat}", "geometryType": "esriGeometryPoint",
              "inSR": "4326", "spatialRel": "esriSpatialRelIntersects", "outFields": "OBJECTID,FOLIO",
              "returnGeometry": "true", "outSR": "4326", "resultRecordCount": "10", "f": "geojson"}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0),
                                     headers={"User-Agent": USER_AGENT}) as client:
            response = await client.get(url, params=params)
            response.raise_for_status()
            payload = response.json()
        if payload.get("error"):
            return None, {"status": "provider_error", "provider": "City of Miramar GIS"}
        point, matches = Point(lon, lat), []
        for feature in payload.get("features", []):
            geometry = feature.get("geometry")
            if not geometry:
                continue
            try:
                parsed = make_valid(shape(geometry))
            except (TypeError, ValueError):
                continue
            parts = list(parsed.geoms) if parsed.geom_type == "MultiPolygon" else [parsed]
            attrs = feature.get("properties") or {}
            for polygon in parts:
                if polygon.geom_type == "Polygon" and not polygon.is_empty and polygon.covers(point):
                    matches.append((polygon, {"object_id": attrs.get("OBJECTID"), "folio": attrs.get("FOLIO")}))
        if len(matches) != 1:
            return None, {"status": "not_found" if not matches else "ambiguous",
                          "provider": "City of Miramar GIS", "match_count": len(matches)}
        polygon, identity = matches[0]
        return polygon, {"status": "matched", "provider": "City of Miramar GIS", **identity}
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return None, {"status": "provider_error", "provider": "City of Miramar GIS"}


async def resolve_miami_dade_parcel(lat: float, lon: float) -> tuple[Polygon | None, dict[str, Any]]:
    """Find the unique Miami-Dade parcel containing a resolved address point.

    Same contract as resolve_miramar_parcel, against the county's
    own parcel layer (Parcelpoly_gdb) — the county org that also
    serves the Miami-Dade footprint layer. Parcels are the legal
    unit boundaries the footprint layer lacks: an attached
    townhouse strip is one footprint polygon spanning many parcels,
    and the subject unit is the part of the building on the
    address's own parcel (see the parcel unit bounding in
    get_footprint).
    """
    url = ("https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/ArcGIS/rest/services/"
           "Parcelpoly_gdb/FeatureServer/0/query")
    params = {"where": "1=1", "geometry": f"{lon},{lat}", "geometryType": "esriGeometryPoint",
              "inSR": "4326", "spatialRel": "esriSpatialRelIntersects", "outFields": "OBJECTID,FOLIO",
              "returnGeometry": "true", "outSR": "4326", "resultRecordCount": "10", "f": "geojson"}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0),
                                     headers={"User-Agent": USER_AGENT}) as client:
            response = await client.get(url, params=params)
            response.raise_for_status()
            payload = response.json()
        if payload.get("error"):
            return None, {"status": "provider_error", "provider": "Miami-Dade County GIS"}
        point, matches = Point(lon, lat), []
        for feature in payload.get("features", []):
            geometry = feature.get("geometry")
            if not geometry:
                continue
            try:
                parsed = make_valid(shape(geometry))
            except (TypeError, ValueError):
                continue
            parts = list(parsed.geoms) if parsed.geom_type == "MultiPolygon" else [parsed]
            attrs = feature.get("properties") or {}
            for polygon in parts:
                if polygon.geom_type == "Polygon" and not polygon.is_empty and polygon.covers(point):
                    matches.append((polygon, {"object_id": attrs.get("OBJECTID"), "folio": attrs.get("FOLIO")}))
        if len(matches) != 1:
            return None, {"status": "not_found" if not matches else "ambiguous",
                          "provider": "Miami-Dade County GIS", "match_count": len(matches)}
        polygon, identity = matches[0]
        return polygon, {"status": "matched", "provider": "Miami-Dade County GIS", **identity}
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return None, {"status": "provider_error", "provider": "Miami-Dade County GIS"}


async def _fetch_arcgis_candidates(
    client: httpx.AsyncClient, lat: float, lon: float, street_address: str | None
) -> dict[str, Any]:
    """Nationwide USA Structures lookup (one footprint provider).

    Returns an outcome dict — candidate polygons with their source
    metadata, the provider's raw feature count, formatted errors, and
    a success flag — and never raises for provider failures, so
    callers can fan the providers out concurrently and assemble the
    pool in a fixed order afterwards."""
    url = (
        "https://services2.arcgis.com/VNo0ht0YPXJoI4oE/"
        "ArcGIS/rest/services/USA_Buildings/FeatureServer/0/query"
    )
    params = {
        "where": "1=1",
        "geometry": f"{lon},{lat}",
        "geometryType": "esriGeometryPoint",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "distance": str(int(CANDIDATE_SEARCH_RADIUS_M)),
        "units": "esriSRUnit_Meter",
        "outFields": "OBJECTID,OCC_CLS,PROP_ADDR,PROP_CITY,PROP_ST,PROP_ZIP,SQFEET,SQMETERS,SOURCE,PROD_DATE",
        "returnGeometry": "true",
        "outSR": "4326",
        "f": "geojson",
    }
    try:
        response = await client.get(url, params=params)
        response.raise_for_status()
        payload = response.json()
        if payload.get("error"):
            raise ValueError(str(payload["error"]))
        candidates: list[tuple[Polygon, dict[str, Any]]] = []
        features = payload.get("features", [])
        for feature in features:
            geometry = feature.get("geometry")
            if not geometry:
                continue
            try:
                parsed = shape(geometry)
            except (TypeError, ValueError):
                continue
            parts = (
                list(parsed.geoms)
                if parsed.geom_type == "MultiPolygon"
                else [parsed]
            )
            properties = feature.get("properties") or {}
            address_key = _normalize_street_address(street_address)
            feature_address_key = _normalize_street_address(properties.get("PROP_ADDR"))
            address_attribute_match = bool(
                address_key and feature_address_key and address_key == feature_address_key
            )
            for polygon in parts:
                if polygon.geom_type != "Polygon" or polygon.is_empty:
                    continue
                candidates.append((polygon, {
                    "provider": "ArcGIS USA Structures",
                    "source_id": properties.get("OBJECTID"),
                    "address_attribute_match": address_attribute_match,
                    "building_tags": {
                        key: properties.get(key)
                        for key in ("OCC_CLS", "PROP_ADDR", "PROP_CITY", "PROP_ST", "PROP_ZIP", "SOURCE", "PROD_DATE")
                        if properties.get(key) is not None
                    },
                }))
        return {"candidates": candidates, "feature_count": len(features),
                "errors": [], "succeeded": True}
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        return {"candidates": [], "feature_count": 0,
                "errors": [f"ArcGIS USA Structures: {type(exc).__name__}"],
                "succeeded": False}


async def _fetch_broward_candidates(
    client: httpx.AsyncClient, lat: float, lon: float
) -> dict[str, Any]:
    """Broward County's own current building-footprint layer.

    A geographically authoritative source for properties in Broward
    when the nationwide layer has no coverage. Same outcome contract
    as `_fetch_arcgis_candidates`."""
    url = (
        "https://services.arcgis.com/JMAJrTsHNLrSsWf5/"
        "ArcGIS/rest/services/Broward_BuildingFootPrints/FeatureServer/0/query"
    )
    params = {
        "where": "1=1",
        "geometry": f"{lon},{lat}",
        "geometryType": "esriGeometryPoint",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "distance": str(int(CANDIDATE_SEARCH_RADIUS_M)),
        "units": "esriSRUnit_Meter",
        "outFields": "OBJECTID,AREA,COUNTY_NAM,capture_dates_range",
        "returnGeometry": "true",
        "outSR": "4326",
        "f": "geojson",
    }
    try:
        response = await client.get(url, params=params)
        response.raise_for_status()
        payload = response.json()
        if payload.get("error"):
            raise ValueError(str(payload["error"]))
        candidates: list[tuple[Polygon, dict[str, Any]]] = []
        features = payload.get("features", [])
        for feature in features:
            geometry = feature.get("geometry")
            if not geometry:
                continue
            try:
                parsed = shape(geometry)
            except (TypeError, ValueError):
                continue
            parts = list(parsed.geoms) if parsed.geom_type == "MultiPolygon" else [parsed]
            properties = feature.get("properties") or {}
            for polygon in parts:
                if polygon.geom_type != "Polygon" or polygon.is_empty:
                    continue
                candidates.append((polygon, {
                    "provider": "Broward County Building Footprints",
                    "source_id": properties.get("OBJECTID"),
                    "building_tags": {
                        key: properties.get(key)
                        for key in ("AREA", "COUNTY_NAM", "capture_dates_range")
                        if properties.get(key) is not None
                    },
                }))
        return {"candidates": candidates, "feature_count": len(features),
                "errors": [], "succeeded": True}
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        return {"candidates": [], "feature_count": 0,
                "errors": [f"Broward County Building Footprints: {type(exc).__name__}"],
                "succeeded": False}


async def _fetch_miamidade_candidates(
    client: httpx.AsyncClient, lat: float, lon: float
) -> dict[str, Any]:
    """Miami-Dade County's LiDAR-derived building footprints
    (BuildingFootprint2D). The nationwide structures layer has no
    coverage for much of Miami-Dade, so this county layer is the
    authoritative source there. Same outcome contract as
    `_fetch_arcgis_candidates`."""
    url = (
        "https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/"
        "ArcGIS/rest/services/BuildingFootprint2D_gdb/FeatureServer/0/query"
    )
    params = {
        "where": "1=1",
        "geometry": f"{lon},{lat}",
        "geometryType": "esriGeometryPoint",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "distance": str(int(CANDIDATE_SEARCH_RADIUS_M)),
        "units": "esriSRUnit_Meter",
        "outFields": "OBJECTID,UNIQUEID,SOURCE,YEARUPDATE",
        "returnGeometry": "true",
        "outSR": "4326",
        "f": "geojson",
    }
    try:
        response = await client.get(url, params=params)
        response.raise_for_status()
        payload = response.json()
        if payload.get("error"):
            raise ValueError(str(payload["error"]))
        candidates: list[tuple[Polygon, dict[str, Any]]] = []
        features = payload.get("features", [])
        for feature in features:
            geometry = feature.get("geometry")
            if not geometry:
                continue
            try:
                parsed = shape(geometry)
            except (TypeError, ValueError):
                continue
            parts = list(parsed.geoms) if parsed.geom_type == "MultiPolygon" else [parsed]
            properties = feature.get("properties") or {}
            for polygon in parts:
                if polygon.geom_type != "Polygon" or polygon.is_empty:
                    continue
                candidates.append((polygon, {
                    "provider": "Miami-Dade County Building Footprints",
                    "source_id": properties.get("OBJECTID"),
                    "building_tags": {
                        key: properties.get(key)
                        for key in ("UNIQUEID", "SOURCE", "YEARUPDATE")
                        if properties.get(key) is not None
                    },
                }))
        return {"candidates": candidates, "feature_count": len(features),
                "errors": [], "succeeded": True}
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        return {"candidates": [], "feature_count": 0,
                "errors": [f"Miami-Dade County Building Footprints: {type(exc).__name__}"],
                "succeeded": False}


async def _fetch_overpass_candidates(
    client: httpx.AsyncClient, lat: float, lon: float
) -> dict[str, Any]:
    """OpenStreetMap Overpass lookup across the mirror endpoints.

    The mirrors are queried CONCURRENTLY, but the outcome mirrors the
    old sequential fallback chain exactly: the first endpoint in the
    listed order that answers supplies the elements, and errors are
    reported only for the endpoints the chain would have tried before
    it. All three mirrors serve the same OSM data, so which mirror
    answers does not change the candidate pool. Same outcome contract
    as `_fetch_arcgis_candidates`."""
    query = f"""
    [out:json][timeout:20];
    way(around:{int(CANDIDATE_SEARCH_RADIUS_M)},{lat},{lon})[building];
    out geom;
    """
    headers = {
        "User-Agent": USER_AGENT,
        "Content-Type": "application/x-www-form-urlencoded",
    }
    endpoints = (
        OVERPASS_URL,
        "https://overpass.kumi.systems/api/interpreter",
        "https://overpass.private.coffee/api/interpreter",
    )

    async def _query(endpoint: str) -> tuple[list[tuple[Polygon, dict[str, Any]]], int]:
        response = await client.post(endpoint, data={"data": query}, headers=headers)
        response.raise_for_status()
        payload = response.json()
        elements = payload.get("elements", [])
        candidates: list[tuple[Polygon, dict[str, Any]]] = []
        for element in elements:
            coords = element.get("geometry") or []
            if len(coords) < 4:
                continue
            ring = [(float(point["lon"]), float(point["lat"])) for point in coords]
            polygon = make_valid(Polygon(ring))
            parts = (
                list(polygon.geoms)
                if polygon.geom_type == "MultiPolygon"
                else [polygon]
            )
            for part in parts:
                if part.geom_type == "Polygon" and not part.is_empty:
                    candidates.append((part, {
                        "provider": "OpenStreetMap",
                        "source_id": element.get("id"),
                        "building_tags": element.get("tags", {}),
                    }))
        return candidates, len(elements)

    results = await asyncio.gather(
        *(_query(endpoint) for endpoint in endpoints), return_exceptions=True
    )
    errors: list[str] = []
    for endpoint, result in zip(endpoints, results):
        if isinstance(result, asyncio.CancelledError):
            raise result
        if isinstance(result, Exception):
            errors.append(f"{endpoint}: {type(result).__name__}")
            continue
        candidates, element_count = result
        return {"candidates": candidates, "feature_count": element_count,
                "errors": errors, "succeeded": True}
    return {"candidates": [], "feature_count": 0, "errors": errors, "succeeded": False}


# Canonical assembly order for the footprint providers. Provider
# outcomes are always merged in this order — never in completion
# order — so the candidate pool (and therefore deduplication and the
# deterministic selection) is identical to the old sequential
# implementation whenever the same providers answer.
_FOOTPRINT_PROVIDER_ORDER = ("arcgis", "broward", "miamidade", "overpass")
_FOOTPRINT_PROVIDER_LABELS = {
    "arcgis": "ArcGIS USA Structures",
    "broward": "Broward County Building Footprints",
    "miamidade": "Miami-Dade County Building Footprints",
    "overpass": "OpenStreetMap Overpass",
}


def _discard_task_exception(task: asyncio.Task) -> None:
    """Done-callback for a background task abandoned at a deadline:
    retrieve (and drop) its outcome so an abandoned fetch or parcel
    lookup can never surface as an unretrieved-exception warning."""
    if not task.cancelled():
        task.exception()


_COUNTY_FOOTPRINT_PROVIDERS = ("broward", "miamidade")


def _locate_early_exit_ready(outcomes: dict[str, dict[str, Any]], address_point: Point) -> bool:
    """Whether the locate path may stop waiting on Overpass.

    Fires once the three fast providers (ArcGIS + both county layers)
    have all answered and one of their candidates already settles the
    lookup:

    - an ArcGIS candidate whose provider address attribute exactly
      matches the requested street address, or
    - a county candidate whose polygon contains the address point.

    The candidate must also survive the same area (150-100,000 sq ft)
    and distance (<= 80 m) filters the assembly below applies, so a
    trigger candidate is one the selection could actually pick.

    Why the ArcGIS leg is selection-preserving: the assembly narrows
    the pool to exact address-attribute matches whenever any exist,
    and Overpass candidates never carry that flag, so a missing
    Overpass answer cannot change the winner. The county leg is
    weaker by construction — an Overpass-only footprint could in
    principle also contain the point and outrank the county one on
    the area tie-break (it would need to be a distinct, larger
    point-containing polygon, area 800-6,000 sq ft, overlapping the
    county polygon by < 85% so it is not deduped away) — so it is
    gated on the 7 validation houses selecting the identical
    candidate id with and without the early exit (see
    tests/test_locate_latency.py), and it never applies to the
    measurement path, which always waits for the full pool.
    """
    for key, outcome in outcomes.items():
        for polygon, metadata in outcome.get("candidates", []):
            if polygon.is_empty:
                continue
            if key == "arcgis":
                if not metadata.get("address_attribute_match"):
                    continue
            elif key in _COUNTY_FOOTPRINT_PROVIDERS:
                if not polygon.contains(address_point):
                    continue
            else:
                continue
            area_sqft = _polygon_area_sqft(polygon)
            if area_sqft < 150 or area_sqft > 100000:
                continue
            if (
                _distance_to_footprint_meters(polygon, address_point.y, address_point.x)
                > CANDIDATE_SEARCH_RADIUS_M
            ):
                continue
            return True
    return False


async def get_footprint(lat: float, lon: float, street_address: str | None = None, selected_candidate_id: str | None = None, *, overall_deadline_s: float | None = None) -> tuple[Polygon, dict[str, Any]]:
    # Use a nationwide ArcGIS structures layer first. It is independent of
    # Overpass and covers US building polygons; OSM remains a secondary source.
    address_point = Point(lon, lat)
    fetch_started = monotonic()
    # The Miramar parcel lookup depends only on the geocoded point, so
    # it runs concurrently with the footprint providers instead of
    # adding its own latency after theirs; it is awaited at the same
    # point in the flow as before and its result is used identically.
    parcel_task: asyncio.Task | None = None
    fallback_parcel_task: asyncio.Task | None = None
    if street_address and re.search(r"\bMIRAMAR\b", street_address, re.IGNORECASE):
        parcel_task = asyncio.ensure_future(resolve_miramar_parcel(lat, lon))
    elif street_address and re.search(
        r"\b(MIAMI|HIALEAH|HOMESTEAD|DORAL|CORAL GABLES|CUTLER BAY|"
        r"FLORIDA CITY|OPA-LOCKA|SWEETWATER|KEY BISCAYNE|AVENTURA|"
        r"SUNNY ISLES|PALMETTO BAY|PINECREST|BISCAYNE PARK|EL PORTAL|"
        r"BAL HARBOUR|BAY HARBOR|INDIAN CREEK|MEDLEY|VIRGINIA GARDENS|"
        r"WEST MIAMI|NORTH BAY VILLAGE|SURFSIDE|GOLDEN BEACH)\b",
        street_address,
        re.IGNORECASE,
    ):
        # Miami-Dade parcel evidence: corroboration for selection,
        # and the unit boundary when a selected footprint turns out
        # to span multiple parcels (attached strips — see the
        # parcel unit bounding after selection).
        parcel_task = asyncio.ensure_future(resolve_miami_dade_parcel(lat, lon))
    if parcel_task is None and 25.10 <= lat <= 26.05 and -81.00 <= lon <= -80.05:
        # No address text to dispatch on (a coordinates-only
        # request, or an address with no municipality token): the
        # point itself is the request's identity, so fall back to
        # geography. The box is Miami-Dade County's extent, slightly
        # padded; the county layer answers no parcel outside its
        # coverage, so a neighbouring county's point costs one empty
        # query and changes nothing. (Found by round 7's live
        # double-run: the address run bounded Ballantrae to its
        # parcel share, the coordinates run — no address text —
        # measured the whole strip.) Kept in a separate variable:
        # the locate early-exit below is gated on the
        # address-dispatched lookup only — a fallback parcel still
        # joins the selection assembly (within the deadline budget,
        # like any parcel), but it must not hold up the Locate
        # button's early answer, whose pin the full measurement
        # re-checks anyway.
        fallback_parcel_task = asyncio.ensure_future(resolve_miami_dade_parcel(lat, lon))

    # The four footprint providers are independent lookups against the
    # same point. They used to run strictly sequentially, so the total
    # lookup time was the SUM of their latencies (each with a 12-25 s
    # timeout); under CPU contention from a concurrent analysis that
    # sum regularly exceeded the host proxy's limit and lookups died
    # even though every provider was healthy. They now run
    # concurrently and their outcomes are assembled below in the
    # canonical provider order, so only the wall-clock time changes.
    #
    # `overall_deadline_s` (the /v1/roof/locate path) bounds the whole
    # fetch: when the budget runs out, whichever providers have
    # already answered are assembled into a partial pool and selection
    # proceeds from it; when no provider has answered, the caller gets
    # the existing 503 provider-outage contract instead of a hang.
    # The measurement path passes no deadline and always waits for
    # every provider, exactly as before.
    outcomes: dict[str, dict[str, Any]] = {}

    async def _record(key: str, provider_coro: Any) -> None:
        outcomes[key] = await provider_coro

    headers = {"User-Agent": USER_AGENT}
    async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=7.0), headers=headers) as client:
        deadline_exceeded = False
        if overall_deadline_s is None:
            # Measurement path: always wait for every provider,
            # exactly as before — no early exit here.
            fetch_task = asyncio.ensure_future(asyncio.gather(
                _record("arcgis", _fetch_arcgis_candidates(client, lat, lon, street_address)),
                _record("broward", _fetch_broward_candidates(client, lat, lon)),
                _record("miamidade", _fetch_miamidade_candidates(client, lat, lon)),
                _record("overpass", _fetch_overpass_candidates(client, lat, lon)),
            ))
            await fetch_task
        else:
            # Locate path: the providers run as individual tasks so
            # the fast three can be awaited on their own. Measured
            # 2026-11-30 (7 validation houses, live providers):
            # ArcGIS 0.4-0.9 s, Broward 0.4-0.7 s, Miami-Dade
            # 0.2-0.3 s — while Overpass took 20.6-20.8 s on every
            # house and returned nothing (main endpoint at capacity,
            # mirrors stalled). The whole lookup used to cost the
            # slowest provider, ~21.5 s, even though the county layer
            # had already settled the answer in under a second.
            # Once the fast three have answered, if one of their
            # candidates settles the lookup (see
            # _locate_early_exit_ready) and no Miramar parcel lookup
            # is in flight (parcel narrowing could still be moved by
            # a late candidate), the Overpass wait is abandoned and
            # selection proceeds from the arrived pool — the same
            # partial-pool assembly the deadline expiry already
            # performs. Otherwise the lookup waits for Overpass
            # until the overall deadline, exactly as before.
            provider_tasks = {
                key: asyncio.ensure_future(_record(key, coro))
                for key, coro in {
                    "arcgis": _fetch_arcgis_candidates(client, lat, lon, street_address),
                    "broward": _fetch_broward_candidates(client, lat, lon),
                    "miamidade": _fetch_miamidade_candidates(client, lat, lon),
                    "overpass": _fetch_overpass_candidates(client, lat, lon),
                }.items()
            }
            fast_tasks = {provider_tasks[key] for key in ("arcgis", "broward", "miamidade")}
            overpass_task = provider_tasks["overpass"]
            await asyncio.wait(
                fast_tasks, timeout=max(overall_deadline_s, 0.0),
                return_when=asyncio.ALL_COMPLETED,
            )
            if (
                all(task.done() for task in fast_tasks)
                and not overpass_task.done()
                and parcel_task is None
                and _locate_early_exit_ready(outcomes, address_point)
            ):
                overpass_task.cancel()
                overpass_task.add_done_callback(_discard_task_exception)
            else:
                # asyncio.wait, deliberately not wait_for: on expiry
                # the lookup answers from the outcomes already
                # recorded instead of waiting for the in-flight
                # providers to unwind — under load that unwind is
                # itself slow, and the deadline exists precisely for
                # the loaded case. Cancelled tasks are dropped by
                # their done-callback; the assembly below reads a
                # snapshot, so late writes can never affect this
                # response, and the client close on block exit aborts
                # the stragglers.
                remaining_s = overall_deadline_s - (monotonic() - fetch_started)
                await asyncio.wait(
                    set(provider_tasks.values()), timeout=max(remaining_s, 0.0)
                )
                if not all(task.done() for task in provider_tasks.values()):
                    deadline_exceeded = True
                    for task in provider_tasks.values():
                        if not task.done():
                            task.cancel()
                            task.add_done_callback(_discard_task_exception)
            # Provider helpers convert provider failures into
            # outcome dicts, so an exception here is a bug, not an
            # outage — surface it exactly as the plain await did.
            for task in provider_tasks.values():
                if task.done() and not task.cancelled() and task.exception() is not None:
                    raise task.exception()

    harvested = dict(outcomes)
    raw_candidates: list[tuple[Polygon, dict[str, Any]]] = []
    provider_errors: list[str] = []
    providers_succeeded = 0
    arcgis_feature_count = 0
    broward_feature_count = 0
    miamidade_feature_count = 0
    overpass_element_count = 0
    for key in _FOOTPRINT_PROVIDER_ORDER:
        outcome = harvested.get(key)
        if outcome is None:
            # Reachable only past an overall deadline: this provider
            # was still in flight when the budget ran out.
            provider_errors.append(
                f"{_FOOTPRINT_PROVIDER_LABELS[key]}: overall deadline exceeded"
            )
            continue
        raw_candidates.extend(outcome["candidates"])
        provider_errors.extend(outcome["errors"])
        if outcome["succeeded"]:
            providers_succeeded += 1
        if key == "arcgis":
            arcgis_feature_count = outcome["feature_count"]
        elif key == "broward":
            broward_feature_count = outcome["feature_count"]
        elif key == "miamidade":
            miamidade_feature_count = outcome["feature_count"]
        else:
            overpass_element_count = outcome["feature_count"]
    pool_complete = len(harvested) == len(_FOOTPRINT_PROVIDER_ORDER)

    candidates: list[tuple[float, Polygon, dict[str, Any]]] = []
    # Small structures (75-150 sq ft) can never be the MAIN building,
    # so they stay out of `candidates` — but they are exactly the
    # detached buildings Fredy's scope rule covers (the Heron
    # separate building measures ~99 sq ft of roof). Discarding them
    # at the 150 sq ft floor made them vanish before
    # _classify_detached_structures could see them, so they are
    # retained separately and merged into the candidate POOL only
    # (detached-structure evidence), never into main selection.
    # Below 75 sq ft is provider noise / non-roofed clutter.
    small_candidates: list[tuple[float, Polygon, dict[str, Any]]] = []
    rejected_by_area = 0
    rejected_by_distance = 0
    nearest_provider_feature: dict[str, Any] | None = None
    for polygon, source_metadata in raw_candidates:
        if polygon.is_empty or polygon.area <= 0:
            continue
        area_sqft = _polygon_area_sqft(polygon)
        distance_m = _distance_to_footprint_meters(polygon, lat, lon)
        if nearest_provider_feature is None or distance_m < nearest_provider_feature["distance_m"]:
            nearest_provider_feature = {
                "provider": source_metadata.get("provider"),
                "source_id": source_metadata.get("source_id"),
                "distance_m": round(distance_m, 2),
                "area_sqft": round(area_sqft, 1),
            }
        if area_sqft < 75 or area_sqft > 100000:
            rejected_by_area += 1
            continue
        # Keep a wider candidate window for explicit human selection when
        # geocoders land on a curb/driveway. Candidates beyond 25 m are never
        # auto-selected; the 60 m cap prevents unrelated distant structures.
        if distance_m > CANDIDATE_SEARCH_RADIUS_M:
            rejected_by_distance += 1
            continue
        geometry_hash = hashlib.sha256(polygon.wkb).hexdigest()
        candidate_identity = (
            f"{source_metadata.get('provider', '')}:"
            f"{source_metadata.get('source_id', '')}:"
            f"{geometry_hash[:16]}"
        )
        candidate_id = hashlib.sha256(candidate_identity.encode("utf-8")).hexdigest()[:24]
        metadata = {
            **source_metadata,
            "candidate_id": candidate_id,
            # Provider-independent fingerprint of the footprint
            # GEOMETRY alone (the full SHA-256 of the polygon's WKB).
            # candidate_id cannot serve this purpose — it also mixes
            # the provider and source id, so it changes when the same
            # building is picked from a different source even if the
            # polygon is identical. Consumers compare footprint_hash
            # across runs of one address to flag that the footprint
            # itself changed (a provider redrawing its polygon is
            # exactly how West Park's error swung +7.3% -> +20.9%
            # between two Broward footprints of the same house).
            "footprint_hash": geometry_hash,
            "address_point_inside_footprint": polygon.contains(address_point),
            "address_to_footprint_distance_m": round(distance_m, 2),
            "area_sqft": round(area_sqft, 1),
            "centroid": {
                "lat": round(float(polygon.centroid.y), 7),
                "lon": round(float(polygon.centroid.x), 7),
            },
        }
        if area_sqft < 150:
            small_candidates.append((distance_m, polygon, metadata))
        else:
            candidates.append((distance_m, polygon, metadata))

    # Collapse near-identical geometry returned by two public sources so
    # duplicate representations of one building do not trigger ambiguity.
    deduplicated: list[tuple[float, Polygon, dict[str, Any]]] = []
    for candidate in candidates:
        distance, polygon, metadata = candidate
        duplicate_index = None
        for index, existing in enumerate(deduplicated):
            existing_polygon = existing[1]
            union_area = polygon.union(existing_polygon).area
            overlap = polygon.intersection(existing_polygon).area
            if union_area > 0 and overlap / union_area >= 0.85:
                duplicate_index = index
                break
        if duplicate_index is None:
            deduplicated.append(candidate)
        elif (
            (
                metadata.get("address_attribute_match")
                and not deduplicated[duplicate_index][2].get("address_attribute_match")
            )
            or (
                metadata.get("address_point_inside_footprint")
                and not deduplicated[duplicate_index][2].get("address_point_inside_footprint")
                and not deduplicated[duplicate_index][2].get("address_attribute_match")
            )
        ):
            deduplicated[duplicate_index] = candidate
    candidates = deduplicated

    # Small structures get the same near-duplicate collapse, against
    # the main candidates and each other, so one shed reported by
    # two providers is classified (and potentially measured) once.
    small_deduplicated: list[tuple[float, Polygon, dict[str, Any]]] = []
    for candidate in small_candidates:
        polygon = candidate[1]
        duplicate = False
        for existing in list(candidates) + small_deduplicated:
            union_area = polygon.union(existing[1]).area
            overlap = polygon.intersection(existing[1]).area
            if union_area > 0 and overlap / union_area >= 0.85:
                duplicate = True
                break
        if not duplicate:
            small_deduplicated.append(candidate)

    # Parcel membership is corroborating evidence only; parcels may contain
    # multiple buildings and cannot independently establish the primary roof.
    if parcel_task is None:
        # The geographic fallback parcel (round 7) joins the same
        # assembly; only the locate early-exit above distinguishes it.
        parcel_task = fallback_parcel_task
    parcel_metadata: dict[str, Any] = {"status": "not_applicable"}
    parcel_polygon: Polygon | None = None
    if parcel_task is not None:
        # The lookup has been running concurrently with the footprint
        # providers since the top of this function. Without an overall
        # deadline it is awaited in full, exactly as before; with one,
        # only the remaining budget is left for it — past the deadline
        # the selection proceeds without parcel evidence rather than
        # hanging (today that case dies at the host proxy instead).
        if overall_deadline_s is None or parcel_task.done():
            parcel_polygon, parcel_metadata = await parcel_task
        else:
            # Same wait pattern as the provider fan-out: on expiry,
            # proceed without parcel evidence instead of waiting for
            # the lookup to unwind.
            remaining_s = overall_deadline_s - (monotonic() - fetch_started)
            await asyncio.wait({parcel_task}, timeout=max(remaining_s, 0.0))
            if parcel_task.done() and not parcel_task.cancelled():
                parcel_polygon, parcel_metadata = parcel_task.result()
            else:
                deadline_exceeded = True
                parcel_task.cancel()
                parcel_task.add_done_callback(_discard_task_exception)
                parcel_polygon, parcel_metadata = None, {"status": "not_applicable"}
        if parcel_polygon is not None and not selected_candidate_id:
            parcel_candidates = [row for row in candidates
                if parcel_polygon.intersection(row[1]).area / max(row[1].area, 1e-12) >= 0.50]
            parcel_metadata["building_candidates_intersecting_parcel"] = len(parcel_candidates)
            if len(parcel_candidates) == 1:
                parcel_candidates[0][2]["parcel_match"] = dict(parcel_metadata)
                candidates = parcel_candidates
            else:
                for row in candidates:
                    row[2]["parcel_match"] = dict(parcel_metadata)
        elif parcel_metadata.get("status") in {"ambiguous", "not_found"}:
            for row in candidates:
                row[2]["parcel_match"] = dict(parcel_metadata)


    if not candidates:
        # Past an overall deadline with providers still in flight, an
        # empty pool proves nothing about the address — the missing
        # providers may hold the only coverage — so it keeps the 503
        # provider-outage contract instead of the 404 below.
        if providers_succeeded == 0 or (deadline_exceeded and not pool_complete):
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "building_footprint_provider_unavailable",
                    "message": "The free building-footprint providers could not be reached. No roof measurement was generated. Retry later or use the CRM's manual footprint tracing tool.",
                    "providers_tried": 5,
                    "provider_errors": provider_errors,
                },
            )
        raise HTTPException(
            status_code=404,
            detail={
                "code": "building_footprint_not_found",
                "message": "No eligible mapped building was found within the 80 m candidate search radius. Review the geocoded pin or use manual footprint tracing.",
                "providers_checked": ["ArcGIS USA Structures", "Broward County Building Footprints", "Miami-Dade County Building Footprints", "OpenStreetMap Overpass"],
                "candidate_search_radius_m": CANDIDATE_SEARCH_RADIUS_M,
                "provider_feature_count": len(raw_candidates),
                "arcgis_feature_count": arcgis_feature_count,
                "broward_feature_count": broward_feature_count,
                "miamidade_feature_count": miamidade_feature_count,
                "overpass_element_count": overpass_element_count,
                "geocoded_location": {"lat": round(lat, 7), "lon": round(lon, 7)},
                "provider_errors": provider_errors,
                "rejected_by_area_filter": rejected_by_area,
                "rejected_by_distance_filter": rejected_by_distance,
                "nearest_provider_feature": nearest_provider_feature,
            },
        )

    # A user can resolve ambiguous addresses by choosing one of the exact
    # candidates returned in the 409 response. The identifier is tied to the
    # provider, source record, and polygon geometry so stale selections fail closed.
    if selected_candidate_id:
        selected = [
            candidate for candidate in candidates
            if candidate[2].get("candidate_id") == selected_candidate_id
        ]
        if len(selected) != 1:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "building_candidate_selection_stale",
                    "message": "The selected building candidate is no longer available. Refresh candidates and choose again.",
                    "candidate_count": len(candidates),
                    "candidates": [
                        {
                            "candidate_id": row[2]["candidate_id"],
                            "footprint_hash": row[2].get("footprint_hash"),
                            "provider": row[2].get("provider"),
                            "source_id": row[2].get("source_id"),
                            "area_sqft": row[2]["area_sqft"],
                            "address_point_inside_footprint": row[2]["address_point_inside_footprint"],
                            "address_to_footprint_distance_m": row[2]["address_to_footprint_distance_m"],
                            "centroid": row[2]["centroid"],
                            "polygon_geojson": mapping(row[1]),
                        }
                        for row in candidates
                    ],
                },
            )
        _, selected_polygon, selected_metadata = selected[0]
        # Expose the full post-filter candidate pool to the analysis
        # layer (internal key, never serialised into a response) so
        # multi-structure runs can identify detached buildings on the
        # same property. The pool is captured before any address-match
        # narrowing: narrowing decides the MAIN building, while the
        # pool is the evidence for what else stands on the property.
        selected_metadata["_candidate_pool"] = list(candidates) + small_deduplicated
        return selected_polygon, selected_metadata

    # Hands-off selection (Fredy's rule: address in, report out, no
    # manual steps, no exceptions). The flow never stops to ask a
    # person which building is meant: every candidate is scored on
    # the available evidence — address-point containment, the
    # provider's own address attribute, parcel membership, distance
    # from the geocoded point, footprint-area plausibility — and the
    # best score wins, deterministically (score, then distance, then
    # area, then candidate id). The basis is recorded on the chosen
    # candidate's metadata and surfaced in the response, so the pick
    # is auditable; an explicit footprint_candidate_id still
    # overrides it. A single exact address-attribute match
    # short-circuits the pool, as before.
    # Multi-structure evidence pool: every eligible candidate that
    # survived area/distance filtering, deduplication and parcel
    # narrowing, captured BEFORE the address-attribute narrowing below
    # (see the explicit-selection path for the rationale). Attached to
    # the winning candidate's metadata under an internal key; the
    # analysis layer pops it and it never reaches a response.
    candidate_pool = list(candidates) + small_deduplicated

    exact_address_matches = [
        candidate for candidate in candidates
        if candidate[2].get("address_attribute_match") is True
    ]
    if len(exact_address_matches) == 1:
        candidates = exact_address_matches
    elif len(exact_address_matches) > 1:
        candidates = exact_address_matches

    def _selection_score(
        candidate: tuple[float, Polygon, dict[str, Any]],
    ) -> tuple[float, list[str]]:
        distance_m, _polygon, meta = candidate
        score = 0.0
        basis: list[str] = []
        if meta.get("address_point_inside_footprint"):
            score += 100.0
            basis.append("address point inside footprint")
        if meta.get("address_attribute_match"):
            score += 80.0
            basis.append("provider address attribute match")
        parcel = meta.get("parcel_match")
        if isinstance(parcel, dict) and parcel.get("status") == "matched":
            score += 40.0
            basis.append("parcel membership")
        if meta.get("provider") and meta.get("provider") != "OpenStreetMap":
            # Footprint source discipline: when the measured evidence
            # is otherwise near-equal, the curated/official polygon
            # (county GIS, USA Structures) beats the crowdsourced
            # OpenStreetMap trace of the same building. The term is
            # deliberately small — the same weight as the
            # typical-area term below — so it only breaks near-ties
            # and never overrides containment, address-attribute or
            # parcel evidence.
            score += 5.0
            basis.append("official footprint source (preferred over crowdsourced)")
        score -= min(distance_m, 100.0)
        basis.append(f"{distance_m:.1f} m from the address point")
        area = float(meta.get("area_sqft") or 0.0)
        if 800.0 <= area <= 6000.0:
            score += 5.0
            basis.append("typical residential footprint area")
        return score, basis

    scored = sorted(
        candidates,
        key=lambda row: (
            -_selection_score(row)[0],
            row[0],
            -float(row[2].get("area_sqft") or 0.0),
            str(row[2].get("candidate_id")),
        ),
    )
    _, polygon, metadata = scored[0]
    best_score, best_basis = _selection_score(scored[0])
    metadata["_candidate_pool"] = candidate_pool
    metadata["selection"] = {
        "method": "automatic_score",
        "score": round(best_score, 2),
        "basis": best_basis,
        "candidates_considered": len(scored),
        "runner_up_candidate_id": (
            scored[1][2].get("candidate_id") if len(scored) > 1 else None
        ),
    }
    # Extent evidence (REPORT D8): a too-large footprint with the
    # address point sitting in one unit's position must not ship as
    # a confident single-property measurement — record the review
    # on the metadata; _run_analysis surfaces it in scope_review.
    extent_review = _footprint_extent_review(polygon, lat, lon)
    if extent_review is not None:
        metadata["extent_review"] = extent_review
        metadata["selection"]["basis"].append(
            "footprint extent flagged for scope review (see extent_review)"
        )
    # Parcel unit bounding (round 7): when the extent signature
    # says the selected footprint is larger than the subject
    # property (an attached multi-unit strip measured whole —
    # Ballantrae shipped +268% that way), the county parcel layer
    # is an independent second source for where the subject unit
    # ends: the part of the building on the address's own parcel.
    # The bound fires only when every corroboration agrees — the
    # extent signature present, a unique parcel matched at the
    # address point, the intersection a single polygon containing
    # the address point, and its area inside the typical
    # residential band the selection score itself uses — and any
    # doubt keeps today's behaviour (whole footprint + the extent
    # scope review), so the bound can only ever narrow a
    # measurement the pipeline already distrusts.
    if (
        extent_review is not None
        and parcel_polygon is not None
        and parcel_metadata.get("status") == "matched"
    ):
        clipped = _largest_polygon_part(polygon.intersection(parcel_polygon))
        if clipped is not None and clipped.covers(address_point):
            clipped_area = _polygon_area_sqft(clipped)
            if (
                800.0 <= clipped_area <= EXTENT_REVIEW_MIN_AREA_SQFT
                and clipped_area < _polygon_area_sqft(polygon)
            ):
                metadata["parcel_unit_bounding"] = {
                    "folio": parcel_metadata.get("folio"),
                    "parcel_provider": parcel_metadata.get("provider"),
                    "full_building_area_sqft": metadata.get("area_sqft"),
                    "unit_area_sqft": round(clipped_area, 1),
                }
                metadata["selection"]["basis"].append(
                    "building bounded to the address parcel's unit share "
                    "(county parcel corroboration)"
                )
                metadata["area_sqft"] = round(clipped_area, 1)
                metadata["address_point_inside_footprint"] = True
                metadata["centroid"] = {
                    "lat": round(float(clipped.centroid.y), 7),
                    "lon": round(float(clipped.centroid.x), 7),
                }
                polygon = clipped
                extent_review = _footprint_extent_review(polygon, lat, lon)
                if extent_review is None:
                    metadata.pop("extent_review", None)
                else:
                    metadata["extent_review"] = extent_review
    return polygon, metadata


def _transform_polygon(polygon: Polygon, transformer: Transformer) -> Polygon:
    """Transform exterior and interior rings without discarding footprint holes."""
    exterior = [transformer.transform(x, y) for x, y in polygon.exterior.coords]
    interiors = [
        [transformer.transform(x, y) for x, y in ring.coords]
        for ring in polygon.interiors
    ]
    return Polygon(exterior, interiors)


def _project_polygon(polygon: Polygon, epsg: int) -> tuple[Polygon, Transformer, Transformer]:
    to_xy = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg}", always_xy=True)
    to_ll = Transformer.from_crs(f"EPSG:{epsg}", "EPSG:4326", always_xy=True)
    return _transform_polygon(polygon, to_xy), to_xy, to_ll


def _fit_ransac_plane(
    xy: np.ndarray,
    z: np.ndarray,
    residual_threshold_m: float,
    random_state: int,
) -> tuple[Any, np.ndarray] | None:
    """One RANSAC plane hypothesis over the points.

    Returns (fitted LinearRegression, inlier mask), or None when the fit
    fails or gathers fewer than MIN_ROOF_POINTS inliers.
    """
    estimator = RANSACRegressor(
        estimator=LinearRegression(),
        # Three non-collinear points are sufficient to hypothesize a
        # plane. Large random samples can mix both sides of a ridge and
        # converge on a shallow compromise plane, corrupting pitch.
        min_samples=3,
        residual_threshold=residual_threshold_m,
        max_trials=250,
        random_state=random_state,
    )
    try:
        estimator.fit(xy, z)
    except (ValueError, FloatingPointError):
        return None
    inliers = estimator.inlier_mask_
    if inliers is None or int(inliers.sum()) < MIN_ROOF_POINTS:
        return None
    return estimator.estimator_, inliers


def _polygon_parts(geometry: Any) -> list[Polygon]:
    if geometry is None or geometry.is_empty:
        return []
    if geometry.geom_type == "Polygon":
        return [geometry]
    # Recurse: make_valid's output nests its polygons inside a
    # MultiPolygon within the GeometryCollection whenever the invalid
    # ring carried a spike or pinch (the linework it strips out rides
    # along as sibling LineStrings). A one-level scan finds no Polygon
    # children there and every repair built on this helper silently
    # no-ops — the territory machinery's staircase borders produce
    # exactly that nesting (round 16, Weston facet 1: the whole facet
    # sat inside the nested MultiPolygon while this returned []).
    parts: list[Polygon] = []
    for part in getattr(geometry, "geoms", []) or []:
        parts.extend(_polygon_parts(part))
    return parts


def _upper_envelope_part(region: Polygon, owner: dict[str, Any], others: list[dict[str, Any]]) -> Polygon | None:
    """The part of `region` on the owner's own side of the intersection
    line with every other candidate plane.

    Two roof planes divide the plan along their intersection line; which
    side belongs to the owner is the side its existing polygon lies on.
    That one rule reproduces both junction kinds: at a valley the owner's
    side is where its plane is the higher one (upper envelope), and at a
    ridge or hip it is where its plane is the lower one — a plane's
    extension across a peak would poke through the real roof, so a plain
    "highest plane wins" rule hands ridge gaps to the wrong facet.
    """
    part: Any = region
    min_x, min_y, max_x, max_y = region.bounds
    span = math.hypot(max_x - min_x, max_y - min_y) + 10.0
    anchor = owner["polygon"].representative_point()
    for other in others:
        da = owner["a"] - other["a"]
        db = owner["b"] - other["b"]
        dc = owner["c"] - other["c"]
        norm = math.hypot(da, db)
        if norm <= 1e-9:
            # Parallel planes never intersect; they impose no split line.
            continue
        if da * anchor.x + db * anchor.y + dc < 0:
            # The owner's territory is on the negative side of the line;
            # flip the constraint so the kept half-plane contains it.
            da, db, dc = -da, -db, -dc
        # Half-plane da*x + db*y + dc >= 0, materialized as a rectangle
        # large enough to cover the region on the kept side of the line.
        ux, uy = -db / norm, da / norm
        nx, ny = da / norm, db / norm
        px, py = -dc * da / (norm * norm), -dc * db / (norm * norm)
        half_plane = Polygon([
            (px - span * ux, py - span * uy),
            (px + span * ux, py + span * uy),
            (px + span * ux + span * nx, py + span * uy + span * ny),
            (px - span * ux + span * nx, py - span * uy + span * ny),
        ])
        part = part.intersection(half_plane)
        if part.is_empty:
            return None
    return part


# ----------------------------------------------------------------------
# Point-support territory authority (round 16).
#
# The root-cause audit's first cause (47% of every defect in the
# feature ledger): facet territory was decided by hull and plane
# geometry — convex hulls of RANSAC clusters, plane-intersection
# lines, largest-first claiming — while the LiDAR points, the only
# measured evidence of which surface occupies which ground, were
# consulted to fit the planes and then ignored. The machinery below
# is the territory authority the fit now reads:
#
# * A point is consumed by the plane that EXPLAINS it best — the
#   smallest absolute residual, provided the explanation clears the
#   standing evidence residual. This is the tagger's assignment rule
#   (_attach_point_height_evidence) generalized from its per-ring
#   readings to the whole pool. A point two planes explain nearly
#   equally is CONTESTED: it votes for neither side, and its ground
#   is decided by seam evidence downstream (the drawing's crease and
#   surgery machinery), never silently by hull containment.
# * A plane's SUPPORT REGION is the ground its own uncontested
#   points occupy, rasterized at the round-13 estimator's cell size
#   — the estimator that reproduced the pros' Weston facet sizes
#   within 2-8% while the shipped partition read +29%/+19% over
#   support. Hulls remain as BOUNDS (a facet's territory never
#   leaves its hull lineage at this stage), but ground one facet
#   holds that another facet's points directly support changes
#   owner: support, not hull overlap order, decides contested
#   ground.
# ----------------------------------------------------------------------

_SUPPORT_CELL_M = 0.25
_SUPPORT_NN_MAX_M = 0.75
_SUPPORT_CONTEST_MARGIN_M = 0.02
_SUPPORT_MAX_CELLS = 1_000_000
_SUPPORT_TRANSFER_MIN_VOTES = 50
_SQFT_PER_SQM = 10.7639104167


def _point_support_assignment(
    points: np.ndarray,
    planes: list[tuple[float, float, float]],
) -> tuple[np.ndarray, np.ndarray]:
    """Per-point territory vote: (owner, contested). Owner is the
    index of the plane that explains the point best (smallest
    absolute residual) when that explanation clears the evidence
    residual, else -1 — a point no plane explains votes for nobody.
    Contested marks points a second plane explains within
    _SUPPORT_CONTEST_MARGIN_M of the best: seam ground, where the
    vote is honestly tied and the seam evidence must decide."""
    xs = np.asarray(points[:, 0], dtype=float)
    ys = np.asarray(points[:, 1], dtype=float)
    zs = np.asarray(points[:, 2], dtype=float)
    residuals = np.stack([
        np.abs(zs - (a * xs + b * ys + c)) for a, b, c in planes
    ])
    owner = residuals.argmin(axis=0)
    best = residuals.min(axis=0)
    owner = np.where(best <= COVERAGE_EVIDENCE_RESIDUAL_M, owner, -1)
    contested = np.zeros(len(points), dtype=bool)
    if len(planes) >= 2:
        second = np.partition(residuals, 1, axis=0)[1]
        contested = (second - best) <= _SUPPORT_CONTEST_MARGIN_M
    return owner.astype(int), contested


def _support_raster(
    points: np.ndarray,
    planes: list[tuple[float, float, float]],
    region: Polygon,
) -> tuple[np.ndarray, tuple[float, float]] | None:
    """The support estimator as a raster over `region`: each cell
    takes the owner of its nearest VOTING point (uncontested, best
    explanation within the evidence residual, nearest point within
    _SUPPORT_NN_MAX_M); -1 for an inside cell no point votes for,
    -2 outside the region. Returns (labels, (min_x, min_y)) or None
    when no raster can be built."""
    if points is None or len(points) == 0 or region.is_empty or not planes:
        return None
    from scipy.spatial import cKDTree

    owner, contested = _point_support_assignment(points, planes)
    voting = owner >= 0
    voting &= ~contested
    if not voting.any():
        return None
    xs = np.asarray(points[voting, 0], dtype=float)
    ys = np.asarray(points[voting, 1], dtype=float)
    vote_owner = owner[voting]
    min_x, min_y, max_x, max_y = region.bounds
    cols = int(math.ceil((max_x - min_x) / _SUPPORT_CELL_M))
    rows = int(math.ceil((max_y - min_y) / _SUPPORT_CELL_M))
    if cols <= 0 or rows <= 0 or cols * rows > _SUPPORT_MAX_CELLS:
        return None
    gx = min_x + (np.arange(cols) + 0.5) * _SUPPORT_CELL_M
    gy = min_y + (np.arange(rows) + 0.5) * _SUPPORT_CELL_M
    grid_x, grid_y = np.meshgrid(gx, gy)
    cx = grid_x.ravel()
    cy = grid_y.ravel()
    inside = contains_xy(region, cx, cy)
    tree = cKDTree(np.stack([xs, ys], axis=1))
    dists, nn = tree.query(np.stack([cx, cy], axis=1), k=1)
    labels = np.full(len(cx), -1, dtype=int)
    reached = inside & (dists <= _SUPPORT_NN_MAX_M)
    labels[reached] = vote_owner[nn[reached]]
    labels[~inside] = -2
    return labels.reshape(rows, cols), (min_x, min_y)


def _support_region_polygon(
    labels: np.ndarray,
    origin: tuple[float, float],
    index: int,
) -> Polygon:
    """One plane's DIRECT support region from a support raster: the
    union of the cells its own points voted for. No dilation fill —
    filled ground follows the incumbent holder until seam evidence
    rules on it; only measured votes move territory here."""
    from shapely.ops import unary_union

    cells = np.argwhere(labels == index)
    if len(cells) == 0:
        return Polygon()
    min_x, min_y = origin
    cell = _SUPPORT_CELL_M
    squares = [
        Polygon([
            (min_x + c * cell, min_y + r * cell),
            (min_x + (c + 1) * cell, min_y + r * cell),
            (min_x + (c + 1) * cell, min_y + (r + 1) * cell),
            (min_x + c * cell, min_y + (r + 1) * cell),
        ])
        for r, c in cells
    ]
    region = unary_union(squares)
    if region.geom_type == "Polygon":
        return region
    parts = [part for part in getattr(region, "geoms", [])
             if part.geom_type == "Polygon"]
    return unary_union(parts) if parts else Polygon()


def _support_sqft(labels: np.ndarray, count: int) -> list[float]:
    """Plan sq ft of directly-supported cells per plane (votes only,
    before any fill): the measured support each plane stands on."""
    cell_sqft = _SUPPORT_CELL_M * _SUPPORT_CELL_M * _SQFT_PER_SQM
    return [float((labels == k).sum()) * cell_sqft for k in range(count)]


def _territory_misfit_sqft(
    regions: list[Polygon], support_sqft: list[float]
) -> float:
    """Total absolute per-facet territory error of a tiling against
    the support raster, in sq ft (round 14's ruler): how much ground
    the tiling gives each facet beyond what its points support,
    summed over facets."""
    return sum(
        abs(float(region.area) * _SQFT_PER_SQM - support)
        for region, support in zip(regions, support_sqft)
    )


def _support_filled_labels(
    labels: np.ndarray, count: int
) -> np.ndarray:
    """Fill a support raster's unvoted inside cells (-1) by majority
    dilation of their labelled 8-neighbours, repeated until no
    inside cell is unlabelled or no frontier can advance: the
    seam-evidence fill. Contested and unobserved ground follows its
    observed surroundings; outside cells (-2) never vote and are
    never filled. Direct votes are never overwritten."""
    grid = labels.copy()
    while True:
        todo = grid == -1
        if not todo.any():
            break
        padded = np.pad(grid, 1, mode="constant", constant_values=-2)
        votes = np.zeros((*grid.shape, count), dtype=int)
        for dr in (-1, 0, 1):
            for dc in (-1, 0, 1):
                if dr == 0 and dc == 0:
                    continue
                neighbour = padded[
                    1 + dr: 1 + dr + grid.shape[0],
                    1 + dc: 1 + dc + grid.shape[1],
                ]
                for k in range(count):
                    votes[:, :, k] += neighbour == k
        best = votes.max(axis=2)
        fill = todo & (best > 0)
        if not fill.any():
            break
        grid[fill] = votes.argmax(axis=2)[fill]
    return grid


def _support_split(
    region: Polygon,
    planes: list[tuple[float, float, float]],
    points: np.ndarray,
) -> list[Polygon] | None:
    """The support authority's split of `region` among `planes`:
    each plane's filled support region (direct votes plus the
    seam-evidence fill) clipped to the region, aligned with
    `planes`. None when no raster can be built — the caller keeps
    its plane-geometry split for that ground.

    Round-16 calibration (Francisco): INTERSECTING a completion
    share with these regions clipped a healthy seam's growth by
    ~1 sq ft of shipped area at a pinned house — the raster's
    nearest-vote edge is not accurate at the sub-cell scale the
    completion passes work at. The authority's completion role is
    therefore the split decision only: when this returns regions,
    the caller tiles the component by the support regions
    themselves (each owner's part is its own region clipped to the
    component), and keeps the envelope split when it returns
    None.

    Round 17: the completion split role is REMOVED (the splits
    moved pinned facets non-additively and broke the tessellation
    contract); no production caller remains. The function is kept
    as the preserved record of the round-15/16 split mechanism —
    the support authority now acts through adjudication (transfers)
    and _refuse_unsupported_gains (completion refusal) only."""
    if os.getenv("ROOF16_NO_COMPLETION_SUPPORT"):
        return None
    raster = _support_raster(points, planes, region)
    if raster is None:
        return None
    labels, origin = raster
    filled = _support_filled_labels(labels, len(planes))
    return [
        _support_region_polygon(filled, origin, index)
        for index in range(len(planes))
    ]


def _lineal_parts(geometry: Any) -> list[Any]:
    """Every LineString inside a geometry, however deeply nested
    (a boundary intersection can return points mixed with segments
    inside a GeometryCollection; only the lineal parts can be
    projected onto)."""
    if geometry is None or geometry.is_empty:
        return []
    if geometry.geom_type == "LineString":
        return [geometry]
    parts: list[Any] = []
    for part in getattr(geometry, "geoms", []):
        parts.extend(_lineal_parts(part))
    return parts


def _refuse_unsupported_gains(
    records: list[dict[str, Any]],
    entry_polygons: list[Any],
    points: np.ndarray | None,
) -> None:
    """Round 17 (no-votes-no-tile): a completion pass may only KEEP
    the gain ground that carries point support for the receiving
    plane. Each record's gain over its entry polygon is clipped to
    the record's direct support region (the _support_raster cells
    its own uncontested points voted for, nearest-vote reach
    included); the refused part stays unassigned. This is a refusal
    rule, not a threshold: ground another plane's points support, or
    no points reach, does not tile to this receiver no matter how
    the envelope or the outline would deal it. Where the raster
    cannot be built at all (no pool, raster limits) the instrument
    cannot read the gain and the dealt polygon stands — the same
    availability stance the tagger's fallbacks take. A clipped
    result that would fragment the record's single ring fails safe
    to the dealt polygon: a completion record stays one polygon.
    """
    from shapely.ops import unary_union

    if points is None or len(points) == 0 or len(records) < 2:
        return
    planes = [
        (float(record["a"]), float(record["b"]), float(record["c"]))
        for record in records
    ]
    for index, record in enumerate(records):
        before = entry_polygons[index]
        final = record["polygon"]
        if before is None or final is None:
            continue
        gain = final.difference(before)
        if gain.is_empty or gain.area <= 1e-6:
            continue
        raster = _support_raster(points, planes, gain)
        if raster is None:
            continue
        labels, origin = raster
        support = _support_region_polygon(labels, origin, index)
        kept = (
            gain.intersection(support) if not support.is_empty
            else Polygon()
        )
        if kept.area >= gain.area - 1e-9:
            continue
        clipped = before.union(kept) if not kept.is_empty else before
        parts = _polygon_parts(clipped)
        replacement = None
        if len(parts) == 1 and parts[0].is_valid:
            replacement = parts[0]
        elif parts:
            touching = [
                part for part in parts if part.distance(before) <= 0.03
            ]
            if touching:
                merged = unary_union(touching + [before])
                merged_parts = _polygon_parts(merged)
                if len(merged_parts) == 1 and merged_parts[0].is_valid:
                    replacement = merged_parts[0]
        if replacement is not None:
            if os.getenv("ROOF17_REFUSAL_TRACE"):
                print(
                    f"    refusal record {index}: gain "
                    f"{gain.area * _SQFT_PER_SQM:.1f} plan sq ft, kept "
                    f"{kept.area * _SQFT_PER_SQM:.1f}"
                )
            record["polygon"] = replacement


def _support_adjudicate_territory(
    records: list[dict[str, Any]],
    points: np.ndarray,
) -> None:
    """Re-deal held ground by point support (round 16, item 1).

    Runs on the resolved facet records inside _fit_facets, after
    largest-first hull resolution and before the demote/completion
    passes. This is a simultaneous TRANSFER, not a cut: the piece of
    record i's polygon that record j's direct support region covers
    is subtracted from i and added to j in the same operation, so
    neighbours keep one coincident border (the support region's
    edge) instead of two independently cut ones, and no ground is
    left unclaimed for the completion passes to re-deal by hull
    growth. Ground no plane's points directly support (contested
    seam bands, unobserved strips) stays with its incumbent holder —
    the seam evidence downstream decides it, exactly as the contest
    rule prescribes.

    Materiality: a piece changes owner only when the recipient's
    own points vote for it in material numbers (at least
    _SUPPORT_TRANSFER_MIN_VOTES uncontested votes inside the piece)
    — raster noise along a healthy seam, where both facets' points
    reach the border and the nearest-vote raster can hand a sliver
    to the wrong side, moves nothing. A record cut into pieces
    becomes one record per surviving piece (the _shrink_accepted
    stance: counts and RMSE describe the fitted points, not the
    trimmed geometry); a piece below MIN_FACET_AREA_SQFT is not
    transferred and not kept — its ground goes to the completion
    passes, which re-tile evidenced ground among the survivors.
    """
    from shapely.ops import unary_union

    if os.getenv("ROOF16_NO_ADJUDICATION"):
        return
    if len(records) < 2 or points is None or len(points) == 0:
        return
    planes = [
        (float(record["a"]), float(record["b"]), float(record["c"]))
        for record in records
    ]
    union = unary_union([record["polygon"] for record in records])
    if union.is_empty:
        return
    raster = _support_raster(points, planes, union)
    if raster is None:
        return
    labels, origin = raster
    support_regions = [
        _support_region_polygon(labels, origin, index)
        for index in range(len(records))
    ]
    if all(region.is_empty for region in support_regions):
        return
    # Vote counts per (donor, recipient) piece, from the raster's
    # own cells: a piece is the donor's ground inside the
    # recipient's support region; its votes are the recipient's
    # supported cells inside the donor's polygon.
    owner, contested = _point_support_assignment(points, planes)
    voting = (owner >= 0) & ~contested
    xs = np.asarray(points[:, 0], dtype=float)
    ys = np.asarray(points[:, 1], dtype=float)
    if os.getenv("ROOF16_TERRITORY_TRACE"):
        for index, record in enumerate(records):
            polygon = record["polygon"]
            own = (
                polygon.intersection(support_regions[index]).area
                if not support_regions[index].is_empty else 0.0
            )
            foreign = sum(
                polygon.intersection(region).area
                for other, region in enumerate(support_regions)
                if other != index and not region.is_empty
            )
            print(
                f"    support record {index}: held {polygon.area * _SQFT_PER_SQM:.1f}"
                f" plan sq ft, own support inside {own * _SQFT_PER_SQM:.1f},"
                f" foreign support inside {foreign * _SQFT_PER_SQM:.1f}"
            )
    new_polygons: list[Any] = [record["polygon"] for record in records]
    for donor_index, donor in enumerate(records):
        donor_polygon = records[donor_index]["polygon"]
        for recipient_index in range(len(records)):
            if recipient_index == donor_index:
                continue
            region = support_regions[recipient_index]
            if region.is_empty:
                continue
            piece = donor_polygon.intersection(region)
            if piece.is_empty or piece.area <= 1e-6:
                continue
            inside = contains_xy(
                piece, xs[voting], ys[voting]
            )
            votes = int((owner[voting][inside] == recipient_index).sum())
            if os.getenv("ROOF16_TERRITORY_TRACE"):
                print(
                    f"    piece {donor_index}->{recipient_index}: "
                    f"{piece.area * _SQFT_PER_SQM:.1f} plan sq ft, {votes} votes"
                    f" (threshold {_SUPPORT_TRANSFER_MIN_VOTES})"
                )
            if votes < _SUPPORT_TRANSFER_MIN_VOTES:
                continue
            new_polygons[donor_index] = new_polygons[donor_index].difference(piece)
            new_polygons[recipient_index] = unary_union(
                [new_polygons[recipient_index], piece]
            )
    # Validity repair: the raster regions' cell-union borders can
    # carry staircase self-touch artefacts that GEOS set operations
    # propagate into the transferred polygons (a downstream
    # unary_union over them raises a topology exception and the
    # drawing silently degrades to the fitted fallback). buffer(0)
    # is the codebase's established repair (see the ring code near
    # the serialization path); it normalizes each polygon without
    # moving its borders measurably.
    new_polygons = [
        polygon if polygon.is_valid else polygon.buffer(0)
        for polygon in new_polygons
    ]
    survivors: list[dict[str, Any]] = []
    for index, record in enumerate(records):
        cos_pitch = max(
            math.cos(math.radians(float(record["pitch"]))), 1e-6
        )

        def surface_sqft(part: Polygon) -> float:
            return float(part.area) / cos_pitch * _SQFT_PER_SQM

        for part in _polygon_parts(new_polygons[index]):
            if part.is_empty or surface_sqft(part) < MIN_FACET_AREA_SQFT:
                continue
            trimmed = dict(record)
            trimmed["polygon"] = part
            survivors.append(trimmed)
    records[:] = survivors


def _complete_coverage(
    records: list[dict[str, Any]],
    clip: Polygon,
    points: np.ndarray,
) -> None:
    """Grow facet polygons so they tessellate the evidenced roof plan.

    Fitted hulls stop where inlier points stop, leaving unclaimed seams
    along hips, ridges and eaves (and whole fringes whose detection was
    dropped as a duplicate). An unclaimed part of the clipped footprint
    region is split among the adjacent facets along the planes'
    intersection lines and merged into them — but a facet may only grow
    across ground bracketed by unclaimed input points that the facet's
    own plane predicts (residual within COVERAGE_EVIDENCE_RESIDUAL_M):
    its growth zone is the convex hull of its polygon plus those points,
    so completion follows measured roof surface, never annexes a
    neighbouring surface the plane does not fit, and never extends past
    the outermost returns near an eave. Facet point counts and fit RMSE
    are untouched: they describe the points actually fitted, not the
    completed geometry.
    """
    from shapely.ops import unary_union

    if not records:
        return
    covered = unary_union([record["polygon"] for record in records])
    uncovered = clip.difference(covered)
    if uncovered.is_empty or uncovered.area <= 1e-6:
        return
    # Evidence points are input points no facet polygon claims. Points on
    # a shared boundary count as claimed (distance zero), so hull vertices
    # along a facet edge cannot masquerade as evidence for the margin
    # beyond that edge.
    unclaimed_rows = [
        point
        for point in points
        if covered.distance(Point(float(point[0]), float(point[1]))) > 0.02
    ]
    if not unclaimed_rows:
        return
    # Round 17: completion no longer splits by support. Round 16's
    # support splits here (and in outline/ring) moved Francisco's
    # pinned facets non-additively — coverage and outline splits of
    # the same ground pulled in opposite directions — and support-
    # dealt completions broke the tessellation contract. The support
    # authority's completion role is now the refusal rule only
    # (_refuse_unsupported_gains, outline/ring): the envelope split
    # below deals, and unsupported gains are refused afterwards.
    for component in _polygon_parts(uncovered):
        if component.is_empty or component.area <= 1e-6:
            continue
        owners = [
            record
            for record in records
            if record["polygon"].distance(component) <= COVERAGE_GAP_ADJACENCY_M
        ]
        if not owners:
            owners = [min(records, key=lambda record: record["polygon"].distance(component))]
        owners.sort(key=lambda record: -record["point_count"])
        # Each owner's evidence zone inside this component: the convex
        # hull of the facet's own polygon plus the unclaimed points its
        # plane predicts. Growth is bracketed by measured points on every
        # side — a radial buffer around the points would also annex the
        # strip beyond the outermost returns, overshooting the true roof
        # edge wherever returns thin out near an eave.
        zones: dict[int, Any] = {}
        for index, owner in enumerate(owners):
            fitting = [
                (float(point[0]), float(point[1]))
                for point in unclaimed_rows
                if abs(
                    float(point[2])
                    - (owner["a"] * float(point[0]) + owner["b"] * float(point[1]) + owner["c"])
                )
                <= COVERAGE_EVIDENCE_RESIDUAL_M
            ]
            if fitting:
                hull = MultiPoint(
                    fitting + list(owner["polygon"].exterior.coords)
                ).convex_hull
                if hull.geom_type == "Polygon" and not hull.is_empty:
                    zone = hull.intersection(component)
                    if not zone.is_empty:
                        zones[index] = zone
        if not zones:
            continue

        def grow(owner: dict[str, Any], geometry: Any) -> None:
            # A growth piece that meets the facet at a single point would
            # leave a self-touching (invalid) ring; a 2 cm expansion of
            # the piece turns point contacts into edge overlaps. A piece
            # that still cannot merge cleanly is left unassigned rather
            # than corrupting the facet boundary.
            for piece in _polygon_parts(geometry):
                merged = owner["polygon"].union(piece)
                if merged.geom_type != "Polygon" or not merged.is_valid:
                    merged = owner["polygon"].union(piece.buffer(0.02))
                if merged.geom_type == "Polygon" and merged.is_valid:
                    owner["polygon"] = merged

        remainder: Any = component
        for index, owner in enumerate(owners):
            if remainder.is_empty or remainder.area <= 1e-9:
                break
            if index not in zones:
                continue
            part = _upper_envelope_part(
                remainder, owner, [other for other in owners if other is not owner]
            )
            if part is None or part.is_empty:
                continue
            part = part.intersection(zones[index])
            if part.is_empty:
                continue
            grow(owner, part)
            remainder = remainder.difference(part)
        if not remainder.is_empty and remainder.area > 1e-9:
            # A zone-covered sliver can survive the envelope split (for
            # example between two owners' zones along a seam); the
            # largest adjacent facet absorbs that part. Anything outside
            # every zone stays unclaimed.
            evidenced_leftover = remainder.intersection(
                unary_union(list(zones.values()))
            )
            if not evidenced_leftover.is_empty:
                grow(owners[0], evidenced_leftover)


def _grow_into_overhang_ring(
    records: list[dict[str, Any]],
    footprint: Polygon,
    ring_points: np.ndarray,
    protected_zones: list[Polygon] | None = None,
    exclude: Any = None,
) -> None:
    """Extend facets into the eave overhang ring on ring-point evidence.

    Facet hulls are clipped at footprint + 0.75 m and the fitting pool
    stops there too, so roof surface beyond the clip (a wide eave
    overhang) is structurally unmeasurable even when LiDAR returns exist
    for it. The gathering paths therefore also return the building points
    in the ring out to OVERHANG_RING_M, kept out of plane fitting. An
    uncovered part of the ring-side margin (the annulus beyond the clip,
    plus any still-uncovered strip inside it that connects to the
    annulus) is split among the adjacent facets along the planes'
    intersection lines — but a facet may only grow across ground
    bracketed by ring points that lie on its own plane: chained in steps
    of at most RING_EVIDENCE_ADJACENCY_M back to the facet (a detached
    neighbouring structure across a point-free gap cannot extend it),
    within COVERAGE_EVIDENCE_RESIDUAL_M of the plane, and no higher than
    the facet's own highest fitted elevation plus
    RING_EVIDENCE_Z_CAP_M. The growth zone is the convex hull of the
    facet plus its accepted ring points, so growth stops at the
    outermost returns — a house whose eaves end inside the clip has no
    on-plane ring points and does not grow. Facet point counts and fit
    RMSE are untouched, as in coverage completion.

    Valley protection: `protected_zones` are corridors around the valley
    seams the facets already share (extended into the ring along the
    seam's own line). Growth pieces are clipped out of those corridors:
    a valley runs out to the eave, and growth at its mouth would fill
    the concave corner the two valley facets form — the valley must
    continue through the overhang, not be paved over by it.
    """
    from shapely.ops import unary_union

    if not records or ring_points is None or len(ring_points) == 0:
        return
    protected: Any = unary_union(protected_zones) if protected_zones else None
    inner_clip = footprint.buffer(0.75)
    outer_clip = footprint.buffer(OVERHANG_RING_M)
    annulus = outer_clip.difference(inner_clip)
    if annulus.is_empty:
        return
    covered = unary_union([record["polygon"] for record in records])
    target = outer_clip.difference(covered)
    if exclude is not None:
        # A demoted facet's ground (see _demote_overflown_flat_facets)
        # is not overhang either: growth must not route through it.
        target = target.difference(exclude)
    if target.is_empty:
        return
    ring_rows = [
        (float(point[0]), float(point[1]), float(point[2])) for point in ring_points
    ]
    # Round 17: entry snapshot for the no-votes-no-tile refusal —
    # ring gains are clipped to each receiver's own ring-point
    # support after the dealing below (_refuse_unsupported_gains).
    entry_polygons = [record["polygon"] for record in records]
    for component in _polygon_parts(target):
        if component.is_empty or component.area <= 1e-6:
            continue
        if not component.intersects(annulus):
            # Purely interior leftovers are coverage completion's domain;
            # ring evidence must not drag growth across the roof.
            continue
        owners = [
            record
            for record in records
            if record["polygon"].distance(component) <= COVERAGE_GAP_ADJACENCY_M
        ]
        if not owners:
            continue
        owners.sort(key=lambda record: -record["point_count"])
        zones: dict[int, Any] = {}
        for index, owner in enumerate(owners):
            a, b, c = owner["a"], owner["b"], owner["c"]
            # The facet's highest fitted elevation, from its plane over
            # its own boundary; ring evidence above it (plus the cap) is
            # some taller surface, not this facet's overhang.
            z_cap = max(
                a * x + b * y + c for x, y in owner["polygon"].exterior.coords
            ) + RING_EVIDENCE_Z_CAP_M
            pool = [
                (x, y)
                for x, y, z in ring_rows
                if z <= z_cap
                and abs(z - (a * x + b * y + c)) <= COVERAGE_EVIDENCE_RESIDUAL_M
            ]
            if not pool:
                continue
            accepted: list[tuple[float, float]] = []
            progressed = True
            while progressed:
                progressed = False
                for point_xy in list(pool):
                    near_facet = (
                        owner["polygon"].distance(Point(*point_xy))
                        <= RING_EVIDENCE_ADJACENCY_M
                    )
                    near_accepted = any(
                        math.hypot(point_xy[0] - ax, point_xy[1] - ay)
                        <= RING_EVIDENCE_ADJACENCY_M
                        for ax, ay in accepted
                    )
                    if near_facet or near_accepted:
                        accepted.append(point_xy)
                        pool.remove(point_xy)
                        progressed = True
            if not accepted:
                continue
            hull = MultiPoint(
                accepted + list(owner["polygon"].exterior.coords)
            ).convex_hull
            if hull.geom_type == "Polygon" and not hull.is_empty:
                zone = hull.intersection(component)
                if not zone.is_empty:
                    # Round 6 (hull discipline, Weston): the convex
                    # hull of facet + accepted points annexes the
                    # bays between chain branches — ground no
                    # accepted return brackets. At Weston the south
                    # facet's zone claimed 164.9 sq ft of plan in
                    # which only 39 of 112 pool points lay on its
                    # plane. Clip the zone to the corridor the
                    # accepted points themselves support: within
                    # RING_EVIDENCE_ADJACENCY_M of an accepted point
                    # (the same distance the chaining rule uses), or
                    # the facet's own ground.
                    corridor = unary_union(
                        [owner["polygon"]]
                        + [
                            Point(ax, ay).buffer(
                                RING_EVIDENCE_ADJACENCY_M
                            )
                            for ax, ay in accepted
                        ]
                    )
                    zone = zone.intersection(corridor)
                if not zone.is_empty:
                    zones[index] = zone
        if not zones:
            continue

        def grow(owner: dict[str, Any], geometry: Any) -> None:
            # Same merge discipline as coverage completion: a growth
            # piece meeting the facet at a single point is expanded by
            # 2 cm so the union stays one valid ring; a piece that still
            # cannot merge cleanly is left unassigned. Valley corridors
            # are cut out of every piece first (see the docstring).
            if protected is not None and not geometry.is_empty:
                geometry = geometry.difference(protected)
            for piece in _polygon_parts(geometry):
                merged = owner["polygon"].union(piece)
                if merged.geom_type != "Polygon" or not merged.is_valid:
                    merged = owner["polygon"].union(piece.buffer(0.02))
                if merged.geom_type == "Polygon" and merged.is_valid:
                    owner["polygon"] = merged

        remainder: Any = component
        for index, owner in enumerate(owners):
            if remainder.is_empty or remainder.area <= 1e-9:
                break
            if index not in zones:
                continue
            part = _upper_envelope_part(
                remainder, owner, [other for other in owners if other is not owner]
            )
            if part is None or part.is_empty:
                continue
            part = part.intersection(zones[index])
            if part.is_empty:
                continue
            grow(owner, part)
            remainder = remainder.difference(part)
        if not remainder.is_empty and remainder.area > 1e-9:
            evidenced_leftover = remainder.intersection(
                unary_union(list(zones.values()))
            )
            if not evidenced_leftover.is_empty:
                grow(owners[0], evidenced_leftover)
    _refuse_unsupported_gains(
        records, entry_polygons, np.asarray(ring_rows, dtype=float)
    )


def _complete_outline(
    records: list[dict[str, Any]],
    footprint: Polygon,
    points: np.ndarray | None = None,
    exclude: Any = None,
) -> None:
    """Tile whatever part of the footprint the facets still leave bare.

    Coverage completion only grows a facet across ground its own points
    evidence, which leaves the footprint's corners and edges unclaimed
    wherever returns thinned out — yet the footprint is itself measured
    evidence: a roof covers its building's outline. Any part of the
    footprint polygon no facet claims is therefore split among the
    adjacent facets along the planes' intersection lines, the same
    split coverage completion uses, so facet outer edges end up
    following the true building outline (the notches and corners of an
    L-shaped plan included) instead of the smoother line the hulls
    stopped at. Ground beyond the footprint is not touched here: past
    a wall outline that is overhang, claimed only by ring evidence;
    past a roof outline it is not this roof at all.

    Evidence discipline: a county footprint can be drawn looser than
    the roof it traces (a slab or patio the survey swept into the
    building polygon). When the caller supplies the fitting pool,
    only the part of a bare component the scan actually saw as roof
    is tiled: the part within COVERAGE_GAP_ADJACENCY_M of a pool
    point an adjacent facet's plane predicts within
    COVERAGE_EVIDENCE_RESIDUAL_M (inside the component, or just
    outside it — eave returns stop short of the true edge, so the
    last stretch is evidenced from the roof side). A component with
    no on-plane return at all stays unclaimed rather than inventing
    roof the point cloud never saw.

    Round 6 (hull discipline, Weston): the previous rule evidenced
    the WHOLE component from any return — a point inside it at any
    height, or one on-plane point near one edge — and the whole
    component was then tiled. At Weston (16751 Royal Poinciana Dr)
    the four bare components (43.6–85.6 sq ft of plan each, a patio
    the county outline swept in) held 0–6 pool points apiece, NONE
    on any adjacent plane, yet all four were tiled in full:
    +255.4 sq ft of fitted surface the scan never saw, the core of
    Weston's +13.9% fitted excess. The region rule below tiles only
    the evidenced part; the rest stays bare for the coverage
    review to flag. Callers without a pool (unit tests of the
    tiling itself) keep the unconditional behaviour.
    """
    from shapely.ops import unary_union

    if not records:
        return
    covered = unary_union([record["polygon"] for record in records])
    uncovered = footprint.difference(covered)
    if exclude is not None:
        # Ground a demoted facet claimed is a decided non-surface (see
        # _demote_overflown_flat_facets): never tile it back in here.
        uncovered = uncovered.difference(exclude)
    if uncovered.is_empty or uncovered.area <= 1e-6:
        return

    def grow(owner: dict[str, Any], geometry: Any) -> None:
        # Same merge discipline as coverage completion.
        for piece in _polygon_parts(geometry):
            merged = owner["polygon"].union(piece)
            if merged.geom_type != "Polygon" or not merged.is_valid:
                merged = owner["polygon"].union(piece.buffer(0.02))
            if merged.geom_type == "Polygon" and merged.is_valid:
                owner["polygon"] = merged

    def evidenced_region(component: Polygon, owners: list[dict[str, Any]]):
        """The part of `component` the pool evidences as roof: the
        component within reach of a pool point lying on an adjacent
        facet's plane. A point INSIDE the component is direct
        evidence and reaches COVERAGE_GAP_ADJACENCY_M around
        itself; a point outside it (the roof side — eave returns
        stop short of the true edge) reaches only the measured
        shortfall band, _OUTLINE_COMPLETION_STRIP_M: the golden
        houses' last on-plane returns stop up to ~0.7 m inside
        the true edge, and the edge-support audit flags outline
        overshoot only beyond 1.0 m. Weston's bare strips run
        1.0–1.2 m deep with NO return inside them; buffering the
        outside points by the full adjacency tiled them whole.
        None when no on-plane point is near; the whole component
        when no pool was supplied."""
        if points is None or len(points) == 0:
            return component
        pad = COVERAGE_GAP_ADJACENCY_M
        min_x, min_y, max_x, max_y = component.bounds
        near = points[
            (points[:, 0] >= min_x - pad) & (points[:, 0] <= max_x + pad)
            & (points[:, 1] >= min_y - pad) & (points[:, 1] <= max_y + pad)
        ]
        buffers = []
        flat_inside_evidence = False
        strict_inside_owners: set[int] = set()
        strict_inside_counts: dict[int, int] = {}
        for point in near:
            pt = Point(float(point[0]), float(point[1]))
            if component.distance(pt) > pad:
                continue
            residuals = [
                abs(
                    float(point[2])
                    - (
                        owner["a"] * float(point[0])
                        + owner["b"] * float(point[1])
                        + owner["c"]
                    )
                )
                for owner in owners
            ]
            strict = [
                residual <= COVERAGE_EVIDENCE_RESIDUAL_M
                for residual in residuals
            ]

            def evidences(index: int) -> bool:
                if strict[index]:
                    return True
                owner = owners[index]
                if float(owner["pitch"]) > FLAT_EVIDENCE_MAX_PITCH_DEG:
                    return False
                if residuals[index] > FLAT_EVIDENCE_BAND_M:
                    return False
                # Band evidence is a fallback for points no owner
                # explains strictly; a point another owner fits is
                # contested and stays with the strict owner.
                return not any(
                    strict[other] for other in range(len(owners)) if other != index
                )

            if not any(evidences(i) for i in range(len(owners))):
                continue
            inside = component.covers(pt)
            if inside:
                for i in range(len(owners)):
                    if strict[i]:
                        strict_inside_counts[i] = (
                            strict_inside_counts.get(i, 0) + 1
                        )
                        if strict_inside_counts[i] >= 2:
                            strict_inside_owners.add(i)
            if inside and any(
                evidences(i)
                for i, owner in enumerate(owners)
                if float(owner["pitch"]) <= FLAT_EVIDENCE_MAX_PITCH_DEG
            ):
                flat_inside_evidence = True
            reach = pad if inside else _OUTLINE_COMPLETION_STRIP_M
            buffers.append(pt.buffer(reach))
        if len(strict_inside_owners) >= 2:
            # Round 8 (SW302): a bare component holding returns
            # that lie strictly on TWO adjacent facets' planes is
            # an interior seam gap — measured roof ground enclosed
            # by the two surfaces it separates, whose returns fell
            # between the hulls. The whole component is evidenced
            # and tiles among its owners along their intersection
            # lines, as before the region discipline. The
            # discipline's targets stay refused: a perimeter
            # component evidenced by ONE owner only (the strip
            # test's patio edge, Weston's swept-in patio) has no
            # second plane vouching for its deep ground, and a
            # component whose inside points are strict for one
            # owner and only band-level for a flat owner is the
            # contested case the band rule below already decides.
            # Clipping SW302's seam gap to the buffers around its
            # returns stranded real roof between the hulls; the
            # drawing's labelling then reassigned the stranded
            # strip across the scope boundary (facet-1's evidenced
            # 175 sq ft gap clipped, the strip re-discovered as
            # cover-plane fragments, the corroborated detachable
            # split moved 448.0 -> 550.6 sq ft).
            return component
        if flat_inside_evidence:
            # A flat section is bounded by its parapet/edge (the
            # clip), not by the spread of its sparse returns: one
            # inside point evidencing the flat owner evidences the
            # whole bare component.
            return component
        if not buffers:
            return None
        region = component.intersection(unary_union(buffers))
        if region.is_empty or region.area <= 1e-6:
            return None
        return region

    # Round 17: entry snapshot for the no-votes-no-tile refusal
    # (_refuse_unsupported_gains, applied after the dealing below).
    entry_polygons = [record["polygon"] for record in records]
    for component in _polygon_parts(uncovered):
        if component.is_empty or component.area <= 1e-6:
            continue
        owners = [
            record
            for record in records
            if record["polygon"].distance(component) <= COVERAGE_GAP_ADJACENCY_M
        ]
        if not owners:
            owners = [min(records, key=lambda record: record["polygon"].distance(component))]
        region = evidenced_region(component, owners)
        if region is None:
            continue
        component = region
        owners.sort(key=lambda record: -record["point_count"])
        # Round 17: the envelope split deals (round 16's support
        # split of outline components is removed — see
        # _complete_coverage); unsupported shares are refused after
        # the whole pass by _refuse_unsupported_gains.
        remainder: Any = component
        for owner in owners:
            if remainder.is_empty or remainder.area <= 1e-9:
                break
            if len(owners) == 1:
                part = remainder
            else:
                part = _upper_envelope_part(
                    remainder, owner, [other for other in owners if other is not owner]
                )
            if part is None or part.is_empty:
                continue
            grow(owner, part)
            remainder = remainder.difference(part)
        if not remainder.is_empty and remainder.area > 1e-9:
            grow(owners[0], remainder)
    _refuse_unsupported_gains(records, entry_polygons, points)


def _snap_polygon_vertices(polygon: Polygon, other_boundary: Any, tolerance_m: float) -> Polygon:
    """Move `polygon`'s exterior vertices that lie within `tolerance_m`
    of `other_boundary` to the midpoint between the vertex and its
    nearest point on that boundary.

    A move is skipped when the midpoint would land within 2 cm of
    another vertex of the same ring (a narrow neck the facet wraps
    around a neighbour, for example): the moved ring would pinch there,
    and the boundary rounding at emission time would then cut the
    pinched lobe off — taking any seam it carried with it.
    """
    from shapely.ops import nearest_points

    coords = [(float(x), float(y)) for x, y in polygon.exterior.coords]
    moved: list[tuple[float, float]] = []
    for index, (x, y) in enumerate(coords):
        vertex = Point(x, y)
        if other_boundary.distance(vertex) > tolerance_m:
            moved.append((x, y))
            continue
        nearest = nearest_points(vertex, other_boundary)[1]
        candidate = ((x + nearest.x) / 2.0, (y + nearest.y) / 2.0)
        pinched = any(
            math.hypot(candidate[0] - ox, candidate[1] - oy) < 0.02
            for other_index, (ox, oy) in enumerate(coords)
            if other_index != index
            and abs(other_index - index) > 1
            and not (index == 0 and other_index == len(coords) - 1)
            and not (index == len(coords) - 1 and other_index == 0)
        )
        moved.append((x, y) if pinched else candidate)
    if len(moved) < 4:
        return polygon
    return Polygon(moved)


def _snap_shared_boundaries(
    records: list[dict[str, Any]],
    tolerance_m: float = BOUNDARY_SNAP_TOLERANCE_M,
) -> None:
    """Make near-coincident facet boundaries coincident (see the
    BOUNDARY_SNAP_TOLERANCE_M note).

    Boundaries are densified first so long edges bend onto the shared
    line instead of only their endpoints moving. Each pair is snapped
    symmetrically from the same snapshot, so the two sides meet at the
    midline. A record whose snapped polygon is invalid, or whose area
    moves by more than 15%, keeps its pre-snap geometry; overlaps the
    snapping itself creates are then trimmed largest-first, restoring
    the disjointness the resolution pass guarantees.
    """
    if len(records) < 2:
        return
    originals = [record["polygon"] for record in records]
    snapped: list[Polygon] = []
    for polygon in originals:
        densified = polygon.segmentize(1.0) if polygon.length > 0 else polygon
        snapped.append(densified if densified.geom_type == "Polygon" else polygon)
    for i in range(len(records)):
        for j in range(i + 1, len(records)):
            if snapped[i].distance(snapped[j]) > tolerance_m:
                continue
            boundary_i = snapped[i].boundary
            boundary_j = snapped[j].boundary
            new_i = _snap_polygon_vertices(snapped[i], boundary_j, tolerance_m)
            new_j = _snap_polygon_vertices(snapped[j], boundary_i, tolerance_m)
            snapped[i], snapped[j] = new_i, new_j
    accepted: list[Polygon] = []
    for index, record in enumerate(records):
        polygon = snapped[index]
        original = originals[index]
        if polygon is not original and not polygon.is_valid:
            repaired = _polygon_parts(make_valid(polygon))
            polygon = max(repaired, key=lambda part: part.area) if repaired else original
        if (
            polygon is original
            or not polygon.is_valid
            or polygon.is_empty
            or abs(polygon.area - original.area) > 0.15 * original.area + 1e-9
        ):
            polygon = original
        accepted.append(polygon)
    # Trim overlaps the vertex moves created (small wedges along the
    # snapped seams), largest facet first — the same priority the
    # resolution pass uses. A record the trim would gut keeps its
    # snapped polygon instead.
    order = sorted(range(len(records)), key=lambda k: -records[k]["point_count"])
    claimed: Any = None
    final: dict[int, Polygon] = {}
    for index in order:
        polygon = accepted[index]
        if claimed is not None and polygon.intersects(claimed):
            remainder = polygon.difference(claimed)
            parts = [
                part for part in _polygon_parts(remainder)
                if not part.is_empty
            ]
            if parts:
                largest = max(parts, key=lambda part: part.area)
                if largest.area >= 0.5 * polygon.area:
                    polygon = largest
        final[index] = polygon
        claimed = polygon if claimed is None else claimed.union(polygon)
    for index, record in enumerate(records):
        # Facet emission rounds boundary coordinates to millimetres and
        # repairs any ring that rounding invalidates — a repair this
        # pass cannot control, which on Miramar cut a snapped facet's
        # lobe and the ridge contact it carried. Bake the rounding in
        # here instead: a record keeps the rounded ring only when it is
        # valid as rounded and close in area to its pre-snap geometry;
        # otherwise it keeps the pre-snap polygon, whose rounding the
        # earlier passes already survived.
        polygon = final[index]
        rounded = [(round(float(x), 3), round(float(y), 3)) for x, y in polygon.exterior.coords]
        candidate = Polygon(rounded) if len(rounded) >= 4 else None
        if (
            candidate is not None
            and candidate.is_valid
            and not candidate.is_empty
            and abs(candidate.area - originals[index].area)
            <= 0.15 * originals[index].area + 1e-9
        ):
            record["polygon"] = candidate
        elif polygon is originals[index]:
            record["polygon"] = polygon
        else:
            record["polygon"] = originals[index]


def _ring_coords(polygon: Polygon) -> list[tuple[float, float]]:
    """Exterior ring vertices without the duplicated closing point."""
    if polygon.is_empty or polygon.geom_type != "Polygon":
        return []
    return [(float(x), float(y)) for x, y in polygon.exterior.coords][:-1]


def _largest_polygon_part(geometry: Any) -> Polygon | None:
    parts = _polygon_parts(geometry)
    if not parts:
        return None
    return max(parts, key=lambda part: part.area)


def _repaired_polygon(polygon: Polygon) -> Polygon:
    """The polygon itself when it is one valid simple ring, else its
    largest valid part (or an empty polygon when nothing survives)."""
    if polygon.geom_type == "Polygon" and polygon.is_valid and not polygon.is_empty:
        return polygon
    repaired = _largest_polygon_part(make_valid(polygon))
    return repaired if repaired is not None else Polygon()


def _resolve_overlaps_largest_first(
    polygons: list[Polygon],
    gap_m: float = 0.0,
) -> list[Polygon]:
    """Subtract already-claimed ground from each polygon, largest facet
    first — the same priority the resolution pass uses — with no
    keep-the-overlap fallback: emitted facets must be pairwise disjoint
    or the CRM's measureDrawing rejects the drawing outright. With
    `gap_m`, the claimed ground is buffered by that margin first, so
    the resolved facets end up separated by a hairline gap instead of
    merely touching."""
    from shapely.ops import unary_union

    order = sorted(range(len(polygons)), key=lambda k: -polygons[k].area)
    claimed: Any = None
    resolved: list[Polygon] = list(polygons)
    for index in order:
        polygon = polygons[index]
        if claimed is not None:
            boundary = claimed.buffer(gap_m) if gap_m > 0 else claimed
            if polygon.intersects(boundary):
                remainder = _largest_polygon_part(polygon.difference(boundary))
                if gap_m > 0 and remainder is not None:
                    # The gap is a hairline, not a scalpel: where the
                    # buffered subtraction pinches a narrow facet in two
                    # and the largest-piece rule would amputate a whole
                    # lobe (Maria's valley facet lost a quarter of its
                    # area exactly this way), fall back to the
                    # unbuffered subtraction — touching neighbours are
                    # acceptable downstream; only overlap is rejected.
                    plain = _largest_polygon_part(polygon.difference(claimed))
                    if plain is not None and remainder.area < 0.98 * plain.area:
                        remainder = plain
                polygon = remainder if remainder is not None else Polygon()
        resolved[index] = polygon
        if not polygon.is_empty:
            claimed = polygon if claimed is None else unary_union([claimed, polygon])
    return resolved


def _remove_cheapest_vertices(
    ring: list[tuple[float, float]], cap: int
) -> list[tuple[float, float]]:
    """Remove vertices until the ring holds at most `cap` of them, each
    time removing the vertex whose triangle with its neighbours is
    smallest — the area-cheapest way to thin a dense ring."""
    ring = list(ring)
    while len(ring) > cap and len(ring) > 4:
        count = len(ring)
        worst_index, worst_area = -1, math.inf
        for i in range(count):
            prev = ring[(i - 1) % count]
            point = ring[i]
            nxt = ring[(i + 1) % count]
            area = abs(
                (point[0] - prev[0]) * (nxt[1] - prev[1])
                - (point[1] - prev[1]) * (nxt[0] - prev[0])
            ) / 2.0
            if area < worst_area:
                worst_area, worst_index = area, i
        del ring[worst_index]
    return ring


def _sparsify_ring(polygon: Polygon) -> Polygon:
    """Reduce a facet ring to drawing-ready density without moving its
    area: drop consecutive near-duplicates; when the ring exceeds the
    vertex cap, simplify with the smallest Douglas-Peucker tolerance
    that satisfies the cap while costing at most 1% of the facet's area
    (a larger tolerance can plunge a jagged small-facet ring from a
    hundred points to a dozen and take real roof with it — Maria's
    largest facet lost a sixth of its plan area that way); if no
    tolerance qualifies, thin greedily by cheapest vertex instead.
    Short edges are removed only when their far vertex is nearly
    collinear with its neighbours, so cleanup cannot erode a boundary
    corner by corner."""
    ring = _ring_coords(polygon)
    deduped: list[tuple[float, float]] = []
    for point in ring:
        if not deduped or math.hypot(
            point[0] - deduped[-1][0], point[1] - deduped[-1][1]
        ) > 0.01:
            deduped.append(point)
    if (
        len(deduped) > 1
        and math.hypot(
            deduped[0][0] - deduped[-1][0], deduped[0][1] - deduped[-1][1]
        )
        <= 0.01
    ):
        deduped.pop()
    if len(deduped) < 3:
        return polygon
    base = Polygon(deduped)
    if not base.is_valid:
        base = _repaired_polygon(base)
    if base.is_empty:
        return polygon
    base_area = base.area
    result = base
    if len(deduped) > EMISSION_MAX_RING_POINTS:
        result = None
        for tolerance in (0.02, 0.04, 0.08, 0.16, 0.32):
            candidate = _largest_polygon_part(
                base.simplify(tolerance, preserve_topology=True)
            )
            if (
                candidate is not None
                and not candidate.is_empty
                and len(_ring_coords(candidate)) <= EMISSION_MAX_RING_POINTS
                and candidate.area >= 0.99 * base_area
            ):
                result = candidate
                break
        if result is None:
            thinned = _remove_cheapest_vertices(deduped, EMISSION_MAX_RING_POINTS)
            candidate = Polygon(thinned)
            result = candidate if not candidate.is_empty else _repaired_polygon(candidate)
            if result.is_empty:
                result = base
    ring = _ring_coords(result)
    # Short-edge cleanup, near-collinear vertices only: an edge shorter
    # than the converter's snap distance can be folded onto its
    # neighbours by that snap, but only a vertex that barely deviates
    # from its neighbours' chord may be dropped for it.
    changed = True
    while changed and len(ring) > 4:
        changed = False
        count = len(ring)
        for i in range(count):
            a = ring[i]
            b = ring[(i + 1) % count]
            if math.hypot(b[0] - a[0], b[1] - a[1]) >= EMISSION_MIN_EDGE_M:
                continue
            prev = ring[(i - 1) % count]
            nxt = ring[(i + 2) % count]
            chord = (nxt[0] - prev[0], nxt[1] - prev[1])
            chord_len = math.hypot(*chord)
            deviation = (
                abs(chord[0] * (b[1] - prev[1]) - chord[1] * (b[0] - prev[0]))
                / chord_len
                if chord_len > 1e-9
                else 0.0
            )
            if deviation <= EMISSION_SHORT_EDGE_DEVIATION_M:
                del ring[(i + 1) % count]
                changed = True
                break
    if len(ring) > EMISSION_MAX_RING_POINTS:
        ring = _remove_cheapest_vertices(ring, EMISSION_MAX_RING_POINTS)
    rebuilt = Polygon(ring)
    if rebuilt.is_empty or not rebuilt.is_valid:
        rebuilt = _repaired_polygon(rebuilt)
    return rebuilt if not rebuilt.is_empty else result


def _conflate_junction_vertices(
    polygons: list[Polygon],
) -> list[Polygon]:
    """Move cross-facet vertices that lie within the CRM converter's
    snap distance of each other to their cluster centroid, so junctions
    the facets share are EXACTLY coincident and the converter's snap —
    any variant of it — moves nothing there.

    Clusters are DIAMETER-CAPPED: two clusters merge only when every
    cross pair stays within the snap distance, so a cluster never spans
    more than one physical corner. Plain transitive clustering chains
    along a shared seam — each seam vertex within reach of the next —
    and collapses both facets' seam sides onto a single centroid
    (Francisco's largest facet lost its whole ring that way). Pairs are
    considered closest-first, so the most confident matches claim their
    vertices before looser ones are tested against the cap. A facet
    whose rebuilt ring comes back empty or gutted keeps its
    pre-conflation polygon."""
    rings = [_ring_coords(polygon) for polygon in polygons]
    nodes = [
        (facet_index, vertex_index)
        for facet_index, ring in enumerate(rings)
        for vertex_index in range(len(ring))
    ]
    if not nodes:
        return polygons
    pairs: list[tuple[float, tuple[int, int], tuple[int, int]]] = []
    for a in range(len(nodes)):
        for b in range(a + 1, len(nodes)):
            first, second = nodes[a], nodes[b]
            if first[0] == second[0]:
                continue
            p = rings[first[0]][first[1]]
            q = rings[second[0]][second[1]]
            distance = math.hypot(p[0] - q[0], p[1] - q[1])
            if distance <= EMISSION_SNAP_TOLERANCE_M:
                pairs.append((distance, first, second))
    pairs.sort(key=lambda item: item[0])
    parent = {node: node for node in nodes}
    members_of: dict[tuple[int, int], list[tuple[int, int]]] = {
        node: [node] for node in nodes
    }

    def find(node: tuple[int, int]) -> tuple[int, int]:
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for _distance, first, second in pairs:
        root_a, root_b = find(first), find(second)
        if root_a == root_b:
            continue
        merged = members_of[root_a] + members_of[root_b]
        if all(
            math.hypot(
                rings[f1][v1][0] - rings[f2][v2][0],
                rings[f1][v1][1] - rings[f2][v2][1],
            )
            <= EMISSION_SNAP_TOLERANCE_M
            for f1, v1 in merged
            for f2, v2 in merged
        ):
            parent[root_a] = root_b
            members_of[root_b] = merged
            del members_of[root_a]
    for members in members_of.values():
        if len(members) < 2:
            continue
        centroid_x = sum(rings[f][v][0] for f, v in members) / len(members)
        centroid_y = sum(rings[f][v][1] for f, v in members) / len(members)
        for f, v in members:
            rings[f][v] = (centroid_x, centroid_y)
    rebuilt: list[Polygon] = []
    for index, ring in enumerate(rings):
        deduped = []
        for point in ring:
            if not deduped or math.hypot(
                point[0] - deduped[-1][0], point[1] - deduped[-1][1]
            ) > 0.01:
                deduped.append(point)
        if (
            len(deduped) > 1
            and math.hypot(
                deduped[0][0] - deduped[-1][0], deduped[0][1] - deduped[-1][1]
            )
            <= 0.01
        ):
            deduped.pop()
        candidate = (
            _repaired_polygon(Polygon(deduped)) if len(deduped) >= 3 else Polygon()
        )
        original = polygons[index]
        if candidate.is_empty or candidate.area < 0.75 * original.area:
            candidate = original
        rebuilt.append(candidate)
    return rebuilt


def _tidy_ring(polygon: Polygon) -> Polygon:
    """Drop consecutive vertices closer than 2 cm — the overlap
    subtraction's cut points can land on top of an existing vertex, and
    after the millimetre rounding at emission (and the lat/lon grid
    beyond it) such a pair serializes as a duplicate point, which the
    CRM converter rejects outright."""
    ring = _ring_coords(polygon)
    if len(ring) < 3:
        return polygon
    deduped: list[tuple[float, float]] = []
    for point in ring:
        if not deduped or math.hypot(
            point[0] - deduped[-1][0], point[1] - deduped[-1][1]
        ) > 0.02:
            deduped.append(point)
    if (
        len(deduped) > 1
        and math.hypot(
            deduped[0][0] - deduped[-1][0], deduped[0][1] - deduped[-1][1]
        )
        <= 0.02
    ):
        deduped.pop()
    if len(deduped) < 3 or len(deduped) == len(ring):
        return polygon
    rebuilt = Polygon(deduped)
    if rebuilt.is_empty or not rebuilt.is_valid:
        rebuilt = _repaired_polygon(rebuilt)
    return rebuilt if not rebuilt.is_empty else polygon


def _condition_polygons_for_emission(
    polygons: list[Polygon],
    exact_tiling: bool = False,
) -> list[Polygon]:
    """Rework fitted facet polygons into geometry the CRM drawing path
    accepts as-is (see the EMISSION_* constants): valid disjoint rings
    under the drawing schema's vertex cap, junction vertices exactly
    shared, no edge short enough for the converter's vertex snap to
    fold. This runs on the SERIALIZED boundary only: conditioning is
    a rendering of the measured facets for the drawing consumer,
    never a re-fit — the reported AREAS stay the fitter's own.
    (Phase 5j deliberately re-measures the EDGE TOTALS afterwards,
    on these conditioned rings: the benchmark audit's P2 showed
    totals computed before conditioning describe a different
    geometry than the drawing ships. The areas are untouched by
    that — an earlier design conditioned the fitted polygons
    themselves and every variant then moved some house's validated
    area — Maria's fragmented facets three times in three
    variants.) The overlap subtraction may
    legitimately take a large share of a facet that was double-counted
    against a bigger neighbour — disjointness is a hard requirement,
    not a fidelity loss — so the per-facet guard only rejects a
    conditioned polygon that is empty, invalid, grown past its fitted
    area, or trimmed below the pipeline's own minimum remaining
    fraction (MIN_FACET_REMAINING_FRACTION): those are the signatures
    of conditioning destroying a facet, and such a facet keeps its
    fitted ring instead."""
    if not polygons:
        return polygons
    if exact_tiling:
        # The input is the surgery's exact tiling: condition it
        # without breaking seam coincidence (see
        # _condition_tiling_for_emission). If that cannot be done,
        # fall through to the legacy passes below — today's behaviour
        # for every house — rather than ship no drawing at all.
        tiling = _condition_tiling_for_emission(polygons)
        if tiling is not None:
            return tiling
    originals = list(polygons)
    # A single pass, in a fixed order — deliberately NOT a loop.
    # Sparsify and conflate first (they only move or drop vertices),
    # then decide disjointness LAST with one largest-first subtraction:
    # conflation moves vertices, so any subtraction done before it can
    # be undone by it. An earlier looped design re-ran the subtraction
    # after every conflation; on Maria's fragmented facets each pass
    # treated the previous pass's centroid drift as new overlap and cut
    # again, eroding one facet by more than a quarter of its area over
    # three cycles. One pass leaves the facets separated by the
    # EMISSION_GAP_M hairline, and a ring tidy then removes any
    # near-duplicate consecutive vertices the cut points left behind.
    conditioned = [_repaired_polygon(polygon) for polygon in originals]
    conditioned = [
        _sparsify_ring(polygon) if not polygon.is_empty else polygon
        for polygon in conditioned
    ]
    conditioned = _conflate_junction_vertices(conditioned)
    conditioned = [_repaired_polygon(polygon) for polygon in conditioned]
    conditioned = _resolve_overlaps_largest_first(conditioned, gap_m=EMISSION_GAP_M)
    conditioned = [
        _tidy_ring(_repaired_polygon(polygon)) for polygon in conditioned
    ]
    result: list[Polygon] = []
    for index, original in enumerate(originals):
        candidate = conditioned[index]
        if (
            candidate.is_empty
            or not candidate.is_valid
            or candidate.area < MIN_FACET_REMAINING_FRACTION * original.area - 1e-9
            or candidate.area > 1.10 * original.area + 1e-9
        ):
            result.append(original)
        else:
            result.append(candidate)
    return result


def _plane_normal(a: float, b: float) -> np.ndarray:
    """Unit normal of the plane z = a*x + b*y + c."""
    normal = np.array([-a, -b, 1.0])
    return normal / np.linalg.norm(normal)


def _candidates_same_face(first: dict[str, Any], second: dict[str, Any]) -> bool:
    """True when two plane candidates plausibly describe one physical face:
    near-parallel normals, planes within MERGE_PLANE_OFFSET_M of each other,
    and clipped hulls that overlap or nearly touch in plan view."""
    cos_angle = float(np.dot(
        _plane_normal(first["a"], first["b"]),
        _plane_normal(second["a"], second["b"]),
    ))
    angle_deg = math.degrees(math.acos(max(-1.0, min(1.0, cos_angle))))
    if angle_deg > MERGE_NORMAL_ANGLE_DEG:
        return False

    # Two fragments of one face must nearly coincide where they meet, so
    # the plane separation is measured at the hulls' meeting zone (their
    # overlap, or the midpoint of the gap between them) — not at each
    # fragment's own centroid, where two chord fits of one slightly
    # non-planar face have already diverged by decimetres.
    intersection = first["polygon"].intersection(second["polygon"])
    if not intersection.is_empty and intersection.area > 1e-6:
        anchor = intersection.representative_point()
    else:
        near_first, near_second = nearest_points(first["polygon"], second["polygon"])
        anchor = Point(
            (near_first.x + near_second.x) / 2.0,
            (near_first.y + near_second.y) / 2.0,
        )

    def plane_offset(source: dict[str, Any], target: dict[str, Any]) -> float:
        # Perpendicular distance from the anchor, lifted onto the source
        # plane, to the target plane.
        a, b = target["a"], target["b"]
        c = float(target["model"].intercept_)
        z_on_source = (
            source["a"] * anchor.x + source["b"] * anchor.y
            + float(source["model"].intercept_)
        )
        return abs(a * anchor.x + b * anchor.y + c - z_on_source) / math.sqrt(
            a * a + b * b + 1.0
        )

    if max(plane_offset(first, second), plane_offset(second, first)) > MERGE_PLANE_OFFSET_M:
        return False
    return first["polygon"].distance(second["polygon"]) <= MERGE_HULL_GAP_M


def _candidate_from_points(
    pooled: np.ndarray,
    model: LinearRegression,
    footprint: Polygon | None,
    fit_clip_m: float = 0.75,
) -> list[dict[str, Any]]:
    """Rebuild plane candidates from a pooled point set and one fitted
    plane, following the same hull/clip/component steps as the RANSAC loop
    in _fit_facets."""
    a, b = (float(model.coef_[0]), float(model.coef_[1]))
    slope = math.hypot(a, b)
    pitch = math.degrees(math.atan(slope))
    if pitch > 70:
        return []
    hull = MultiPoint(pooled[:, :2]).convex_hull
    if hull.geom_type != "Polygon" or hull.area <= 1e-4:
        return []
    bounded = hull.intersection(footprint.buffer(fit_clip_m)) if footprint is not None else hull
    components = (
        [bounded]
        if bounded.geom_type == "Polygon"
        else [part for part in getattr(bounded, "geoms", []) if part.geom_type == "Polygon"]
    )
    rebuilt: list[dict[str, Any]] = []
    for component in components:
        if component.is_empty or component.area <= 1e-4:
            continue
        component_points = [
            point
            for point in pooled
            if component.buffer(0.02).covers(Point(float(point[0]), float(point[1])))
        ]
        if not component_points:
            continue
        rebuilt.append({
            "polygon": component,
            "cluster": pooled,
            "point_count": len(component_points),
            "model": model,
            "a": a,
            "b": b,
            "pitch": pitch,
            "pitch_rise": slope * 12.0,
            "azimuth": (math.degrees(math.atan2(-a, -b)) + 360.0) % 360.0,
        })
    return rebuilt


def _merge_fragmented_candidates(
    candidates: list[dict[str, Any]],
    footprint: Polygon | None,
    fit_clip_m: float = 0.75,
) -> list[dict[str, Any]]:
    """Merge plane candidates that are fragments of one physical roof face.

    Candidates linked by _candidates_same_face (transitively) have their
    inlier points pooled and a single plane refit, so the face enters hull
    resolution as one candidate spanning the whole face instead of pieces
    that cannibalize each other as duplicates. Candidates that cannot be
    refit pass through unchanged.
    """
    if len(candidates) < 2:
        return candidates
    parent = list(range(len(candidates)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for i in range(len(candidates)):
        for j in range(i + 1, len(candidates)):
            if _candidates_same_face(candidates[i], candidates[j]):
                root_i, root_j = find(i), find(j)
                if root_i != root_j:
                    parent[root_j] = root_i

    groups: dict[int, list[int]] = {}
    for i in range(len(candidates)):
        groups.setdefault(find(i), []).append(i)

    merged: list[dict[str, Any]] = []
    for members in groups.values():
        if len(members) == 1:
            merged.append(candidates[members[0]])
            continue
        pooled = np.unique(
            np.vstack([candidates[member]["cluster"] for member in members]),
            axis=0,
        )
        rebuilt: list[dict[str, Any]] = []
        if len(pooled) >= MIN_ROOF_POINTS:
            try:
                model = LinearRegression().fit(pooled[:, :2], pooled[:, 2])
                _resid = pooled[:, 2] - model.predict(pooled[:, :2])
                _refit_rmse = float(np.sqrt(np.mean(np.square(_resid))))
                _member_rmse = max(
                    float(np.sqrt(np.mean(np.square(
                        candidates[m]["cluster"][:, 2]
                        - candidates[m]["model"].predict(
                            candidates[m]["cluster"][:, :2]
                        )
                    ))))
                    for m in members
                )
                # The guard's jurisdiction is the crease case:
                # hulls that only TOUCH (no plan overlap) are two
                # faces meeting at a seam. Fragments of one face
                # detected in separate RANSAC passes have hulls
                # that overlap in plan — both span the face, their
                # points interleave over the same ground — and a
                # chord-fit refit of a slightly non-planar face
                # legitimately degrades; those merges stand.
                _overlap = 0.0
                for _i in range(len(members)):
                    for _j in range(_i + 1, len(members)):
                        _inter = (
                            candidates[members[_i]]["polygon"]
                            .intersection(
                                candidates[members[_j]]["polygon"]
                            )
                        )
                        if not _inter.is_empty:
                            _overlap = max(_overlap, float(_inter.area))
                if (
                    _overlap <= 1.0
                    and _refit_rmse > MERGE_REFIT_MAX_RMSE_M
                    and _refit_rmse
                    > MERGE_REFIT_MAX_DEGRADATION * max(_member_rmse, 1e-6)
                ):
                    rebuilt = []
                else:
                    rebuilt = _candidate_from_points(pooled, model, footprint, fit_clip_m)
            except (ValueError, FloatingPointError):
                rebuilt = []
        if rebuilt:
            merged.extend(rebuilt)
        else:
            merged.extend(candidates[member] for member in members)
    return merged


def _competing_plane_share(
    candidate: dict[str, Any],
    accepted: list[dict[str, Any]],
) -> tuple[Any, np.ndarray] | None:
    """The claimed ground that really belongs to a "duplicate" candidate,
    plus the points that prove it — or None when it is a true duplicate.

    Largest-first resolution drops a candidate whose hull is mostly
    claimed, assuming a re-detection of the winner's plane. That
    assumption fails when two genuinely different planes face the same
    way over one roof section: the loser's own points are real returns
    the winner's plane does not explain (Miramar's SE section: the
    5.64/12 candidate's points sit decimetres off the winning 4.26/12
    plane away from their intersection line). When at least
    COMPETING_PLANE_MIN_POINTS of the candidate's points fit its own
    plane within COMPETING_PLANE_RESIDUAL_M while every accepted plane
    misses them by more than that, the contested ground is split along
    the planes' intersection lines — the same split coverage completion
    uses — and the candidate keeps its own side: the side its
    unexplained points actually occupy.
    """
    from shapely.ops import unary_union

    cluster = candidate["cluster"]
    if len(cluster) < COMPETING_PLANE_MIN_POINTS or not accepted:
        return None
    a, b = float(candidate["a"]), float(candidate["b"])
    c = float(candidate["model"].intercept_)
    xs, ys, zs = cluster[:, 0], cluster[:, 1], cluster[:, 2]
    unexplained = np.abs(zs - (a * xs + b * ys + c)) <= COMPETING_PLANE_RESIDUAL_M
    for record in accepted:
        predicted = record["a"] * xs + record["b"] * ys + record["c"]
        unexplained &= np.abs(zs - predicted) > COMPETING_PLANE_RESIDUAL_M
    unique_points = cluster[unexplained]
    if len(unique_points) < COMPETING_PLANE_MIN_POINTS:
        return None
    claimed = unary_union([record["polygon"] for record in accepted])
    contested = candidate["polygon"].intersection(claimed)
    if contested.is_empty or contested.area <= 1e-6:
        return None
    # The split lines are anchored on the candidate's side by where its
    # unexplained evidence actually sits, not by its hull's centre: the
    # hull spans ground the winner legitimately owns too.
    centroid = unique_points[:, :2].mean(axis=0)
    owner_view = {
        "polygon": Point(float(centroid[0]), float(centroid[1])).buffer(0.05),
        "a": a,
        "b": b,
        "c": c,
    }
    shares: list[Polygon] = []
    for part in _polygon_parts(contested):
        rivals = [
            record for record in accepted if record["polygon"].intersects(part)
        ]
        if not rivals:
            continue
        share = _upper_envelope_part(part, owner_view, rivals)
        if share is not None and not share.is_empty and share.area > 1e-6:
            shares.extend(_polygon_parts(share))
    if not shares:
        return None
    return unary_union(shares), unique_points


def _shrink_accepted(accepted: list[dict[str, Any]], share: Any) -> None:
    """Cut a rescued competing plane's share out of the accepted facets.

    A record the cut splits in two becomes two records carrying the same
    fitted-plane statistics (point counts and RMSE describe the fitted
    points, not the trimmed geometry — the stance coverage completion
    takes). A record reduced below MIN_FACET_AREA_SQFT of surface is
    removed: that ground now belongs to the rescued plane.
    """
    survivors: list[dict[str, Any]] = []
    for record in accepted:
        polygon = record["polygon"]
        if not polygon.intersects(share):
            survivors.append(record)
            continue
        cos_pitch = max(math.cos(math.radians(float(record["pitch"]))), 1e-6)

        def surface_sqft(part: Polygon) -> float:
            return float(part.area) / cos_pitch * 10.7639104167

        for part in _polygon_parts(polygon.difference(share)):
            if not part.is_empty and surface_sqft(part) >= MIN_FACET_AREA_SQFT:
                trimmed = dict(record)
                trimmed["polygon"] = part
                survivors.append(trimmed)
    accepted[:] = survivors


def _overflight_region(
    polygon: Polygon, flat: dict[str, Any], other: dict[str, Any]
) -> Polygon | None:
    """The part of `polygon` where `other`'s plane is the higher one:
    the half-plane beyond the two planes' intersection line, on the side
    where the other plane has risen above the flat one. None when the
    other plane never rises above the flat one over the polygon (the
    flat surface is the top surface there — a genuine flat section
    beyond the other's eave line)."""
    da = float(other["a"]) - float(flat["a"])
    db = float(other["b"]) - float(flat["b"])
    dc = float(other["c"]) - float(flat["c"])
    norm = math.hypot(da, db)
    if norm <= 1e-9:
        # Parallel planes: the higher one overflies everywhere or nowhere.
        return polygon if dc > 0 else None
    min_x, min_y, max_x, max_y = polygon.bounds
    span = math.hypot(max_x - min_x, max_y - min_y) + 10.0
    ux, uy = -db / norm, da / norm
    nx, ny = da / norm, db / norm
    px, py = -dc * da / (norm * norm), -dc * db / (norm * norm)
    half_plane = Polygon([
        (px - span * ux, py - span * uy),
        (px + span * ux, py + span * uy),
        (px + span * ux + span * nx, py + span * uy + span * ny),
        (px - span * ux + span * nx, py - span * uy + span * ny),
    ])
    region = polygon.intersection(half_plane)
    return None if region.is_empty else region


def _demote_overflown_flat_facets(
    records: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], Any]:
    """Drop near-flat facets whose claim is majority-overflown by the
    sloped facets adjoining them (see FLAT_DEMOTE_MAX_RISE_PER_12).

    The overflown share of a flat facet is the union over its sloped
    neighbours of the region where the neighbour's plane is the higher
    one. A filled plateau at eave height is overflown over the whole
    span between the real slopes' eave lines — a 100% share — while a
    genuine flat section, sitting where its neighbours' planes pass
    below it, keeps a share near zero. The drop is all-or-nothing at
    the majority threshold: a facet that is mostly another surface's
    underside is not a surface at all, and the completion passes that
    follow reassign its ground to the real facets; a facet below the
    threshold is left exactly as fitted.

    Returns the surviving records and the union of the dropped facets'
    polygons (None when nothing was dropped). The dropped region is a
    decided non-surface: the evidence-based coverage pass may still
    grow real facets into parts of it their own points support, but
    the unconditional passes (outline completion, ring growth) must
    not silently re-annex the same ground under a neighbour's name —
    callers pass the region to them as an exclusion.
    """
    from shapely.ops import unary_union

    sloped = [
        record
        for record in records
        if float(record["pitch_rise"]) > FLAT_DEMOTE_MAX_RISE_PER_12
    ]
    if not sloped:
        return records, None
    kept: list[dict[str, Any]] = []
    dropped: list[Polygon] = []
    for record in records:
        if float(record["pitch_rise"]) > FLAT_DEMOTE_MAX_RISE_PER_12:
            kept.append(record)
            continue
        polygon = record["polygon"]
        regions = [
            region
            for other in sloped
            if other["polygon"].distance(polygon) <= FLAT_DEMOTE_NEIGHBOUR_M
            for region in [_overflight_region(polygon, record, other)]
            if region is not None
        ]
        if regions and polygon.area > 0:
            overflown = unary_union(regions).area
            if overflown >= FLAT_DEMOTE_MIN_OVERFLIGHT_SHARE * polygon.area:
                dropped.append(polygon)
                continue
        kept.append(record)
    return kept, (unary_union(dropped) if dropped else None)


def _canopy_dominated_surround(
    points: np.ndarray,
    ring_points: np.ndarray | None,
    footprint: Polygon,
) -> bool:
    """Whether a wall-line footprint's surround reads as canopy, not eave.

    The provider label says the polygon traces the wall line, so roof
    surface should continue smoothly a short way past it. When the
    polygon in fact already traces the roof outline, the strip past it
    is whatever stands next to the house — at the validation failure,
    tree canopy overhanging the eave. Roof and canopy differ most
    plainly in local surface texture: a 0.8 m neighbourhood on a roof
    plane is nearly planar (smallest-axis PCA RMS of a few cm), while a
    canopy neighbourhood scatters by decimetres. Compare the median
    texture outside the footprint (pool band plus overhang ring) with
    the median inside it and call the surround canopy-dominated only
    when both the absolute outside texture and the outside/inside
    ratio clear their floors. Any shortage of evidence — too few
    points on either side, too few usable neighbourhoods — returns
    False: the provider's wall-line reading stands unless the laser
    affirmatively contradicts it.
    """
    from sklearn.neighbors import NearestNeighbors

    if points is None or len(points) == 0 or footprint is None:
        return False
    all_points = (
        np.vstack([points, ring_points])
        if ring_points is not None and len(ring_points)
        else np.asarray(points, dtype=float)
    )
    if len(all_points) == 0:
        return False
    inside_mask = contains_xy(footprint, all_points[:, 0], all_points[:, 1])
    distances = np.zeros(len(all_points), dtype=float)
    for index in np.flatnonzero(~inside_mask):
        distances[index] = footprint.distance(
            Point(float(all_points[index, 0]), float(all_points[index, 1]))
        )
    inside = all_points[inside_mask]
    outside = all_points[(~inside_mask) & (distances <= 1.5 + 1e-9)]
    if (
        len(inside) < PROVENANCE_MIN_INSIDE_POINTS
        or len(outside) < PROVENANCE_MIN_OUTSIDE_POINTS
    ):
        return False

    rng = np.random.default_rng(20261206)

    def subsample(rows: np.ndarray, limit: int = 700) -> np.ndarray:
        if len(rows) <= limit:
            return rows
        chosen = np.sort(rng.choice(len(rows), size=limit, replace=False))
        return rows[chosen]

    def median_rms(query: np.ndarray) -> float:
        neighbours = NearestNeighbors(radius=0.8, algorithm="kd_tree").fit(
            all_points[:, :2]
        )
        index_lists = neighbours.radius_neighbors(
            query[:, :2], return_distance=False
        )
        values: list[float] = []
        for indices in index_lists:
            if len(indices) < 6:
                continue
            sample = all_points[np.asarray(indices, dtype=int)]
            centred = sample - sample.mean(axis=0)
            covariance = np.cov(centred.T)
            if covariance.shape != (3, 3):
                continue
            smallest = float(np.linalg.eigvalsh(covariance)[0])
            values.append(float(np.sqrt(max(smallest, 0.0))))
        if len(values) < 40:
            return float("nan")
        return float(np.median(values))

    inside_rms = median_rms(subsample(inside))
    outside_rms = median_rms(subsample(outside))
    if not (np.isfinite(inside_rms) and np.isfinite(outside_rms)):
        return False
    ratio = outside_rms / max(inside_rms, 0.01)
    if os.getenv("PROVENANCE_GATE_DEBUG") == "1":
        print(
            "provenance gate: "
            f"inside_rms={inside_rms:.3f} outside_rms={outside_rms:.3f} "
            f"ratio={ratio:.2f} n_in={len(inside)} n_out={len(outside)}",
            flush=True,
        )
    return bool(
        outside_rms >= PROVENANCE_CANOPY_RMS_M
        and ratio >= PROVENANCE_CANOPY_RATIO
    )


def _fit_facets(
    points: np.ndarray,
    footprint: Polygon | None = None,
    ring_points: np.ndarray | None = None,
    footprint_provider: str | None = None,
    pair_classes_out: dict | None = None,
    fit_clip_m: float = 0.75,
) -> list[dict[str, Any]]:
    from shapely.ops import unary_union

    remaining = points.copy()
    # Clipped hull components from every fitted plane, resolved into facets
    # only after the plane loop (see the overlap pass at the end).
    candidates: list[dict[str, Any]] = []
    for plane_index in range(MAX_PLANES):
        if len(remaining) < MIN_ROOF_POINTS:
            break
        fitted = _fit_ransac_plane(
            remaining[:, :2],
            remaining[:, 2],
            RANSAC_RESIDUAL_THRESHOLD_M,
            plane_index + 13,
        )
        if fitted is None and RANSAC_RESIDUAL_THRESHOLD_FALLBACK_M > RANSAC_RESIDUAL_THRESHOLD_M:
            # Sparse or noisy pool: retry this plane at the loose threshold
            # rather than giving up on the facet entirely.
            fitted = _fit_ransac_plane(
                remaining[:, :2],
                remaining[:, 2],
                RANSAC_RESIDUAL_THRESHOLD_FALLBACK_M,
                plane_index + 13,
            )
        if fitted is None:
            break
        model, inliers = fitted
        selected = remaining[inliers]
        a, b = (float(model.coef_[0]), float(model.coef_[1]))
        slope = math.hypot(a, b)
        pitch = math.degrees(math.atan(slope))  # angle from horizontal
        if pitch > 70:
            # Class 6 includes walls as well as roofs; reject near-vertical building planes.
            remaining = remaining[~inliers]
            continue
        pitch_rise = slope * 12.0
        azimuth = (math.degrees(math.atan2(-a, -b)) + 360.0) % 360.0

        # A single RANSAC plane can cover multiple detached structures with the
        # same pitch. Segment its inliers spatially before computing convex hulls,
        # otherwise the hull bridges the gap and overstates roof area.
        labels = DBSCAN(eps=1.5, min_samples=3).fit_predict(selected[:, :2])
        for label in sorted(set(labels.tolist())):
            if label < 0:
                continue
            cluster = selected[labels == label]
            if len(cluster) < MIN_ROOF_POINTS:
                continue
            hull = MultiPoint(cluster[:, :2]).convex_hull
            # A line/point hull cannot produce a valid roof polygon.
            if hull.geom_type != "Polygon" or hull.area <= 1e-4:
                continue

            # Convex hulls can bridge courtyards and concave footprint cutouts.
            # Clip to a small buffer around the ground outline to retain ordinary
            # eave overhang while preventing unsupported area across large gaps.
            bounded = hull.intersection(footprint.buffer(fit_clip_m)) if footprint is not None else hull
            components = (
                [bounded]
                if bounded.geom_type == "Polygon"
                else [part for part in getattr(bounded, "geoms", []) if part.geom_type == "Polygon"]
            )
            for component in components:
                if component.is_empty or component.area <= 1e-4:
                    continue
                component_points = [
                    point
                    for point in cluster
                    if component.buffer(0.02).covers(Point(float(point[0]), float(point[1])))
                ]
                if not component_points:
                    continue
                candidates.append({
                    "polygon": component,
                    "cluster": cluster,
                    "point_count": len(component_points),
                    "model": model,
                    "a": a,
                    "b": b,
                    "pitch": pitch,
                    "pitch_rise": pitch_rise,
                    "azimuth": azimuth,
                })
        remaining = remaining[~inliers]

    # Reunite fragments of one physical face (split across RANSAC passes
    # into near-parallel candidates) before resolution, so the merged
    # candidate spans the face instead of its pieces being dropped below
    # as duplicates of each other.
    candidates = _merge_fragmented_candidates(candidates, footprint, fit_clip_m)

    # Hulls of different planes routinely overlap in plan view (a fragmented
    # near-parallel detection, or a plane fitted across a ridge, extends under
    # its neighbour), and summing the raw hulls double-counts the overlap —
    # total facet area can exceed the whole clipped footprint region. Resolve
    # largest-first: each candidate keeps only the part of its hull that no
    # earlier (larger) facet has claimed, so the accepted hulls tile the roof
    # instead of stacking on top of each other.
    resolved: list[dict[str, Any]] = []
    accepted_union: Any = None
    # Determinism (round 5): the resolution order decides which
    # candidate claims contested ground first; point_count ties must
    # not fall back to assembly order (which upstream pool order can
    # vary), so the key is a total order over the candidates' own
    # measured properties.
    for candidate in sorted(
        candidates,
        key=lambda item: (
            -item["point_count"],
            -float(item["polygon"].area),
            round(float(item["a"]), 6),
            round(float(item["b"]), 6),
        ),
    ):
        if len(resolved) >= MAX_PLANES:
            break
        polygon: Polygon = candidate["polygon"]
        pitch = float(candidate["pitch"])
        cos_pitch = max(math.cos(math.radians(pitch)), 1e-6)

        def surface_sqft(part: Polygon) -> float:
            return float(part.area) / cos_pitch * 10.7639104167

        original_surface_sqft = surface_sqft(polygon)
        remainder = (
            polygon if accepted_union is None else polygon.difference(accepted_union)
        )
        parts = (
            [remainder]
            if remainder.geom_type == "Polygon"
            else [part for part in getattr(remainder, "geoms", []) if part.geom_type == "Polygon"]
        )
        kept = [
            part
            for part in parts
            if not part.is_empty and surface_sqft(part) >= MIN_FACET_AREA_SQFT
        ]
        # (part, points to score it with, inclusion buffer, and whether an
        # empty inclusion may fall back to the whole scoring set — only
        # rescued share parts, whose evidence points were verified before
        # the split, may).
        scored_parts: list[tuple[Polygon, np.ndarray, float, bool]] = [
            (part, candidate["cluster"], 0.02, False) for part in kept
        ]
        if (
            not kept
            or sum(surface_sqft(part) for part in kept)
            < MIN_FACET_REMAINING_FRACTION * original_surface_sqft
        ):
            # What is left is mostly area earlier facets already claimed;
            # normally this detection is a duplicate, not another roof
            # plane. The exception is a genuinely different plane facing
            # the same way over the same ground, proven by a substantial
            # body of its own points that no accepted plane explains:
            # rescue it by splitting the contested ground along the
            # planes' intersection lines.
            rescue = _competing_plane_share(candidate, resolved) if resolved else None
            if rescue is None:
                continue
            share, unique_points = rescue
            _shrink_accepted(resolved, share)
            accepted_union = (
                unary_union([record["polygon"] for record in resolved])
                if resolved
                else None
            )
            scored_parts += [
                (part, unique_points, 0.5, True)
                for part in _polygon_parts(share)
                if not part.is_empty and surface_sqft(part) >= MIN_FACET_AREA_SQFT
            ]
            if not scored_parts:
                continue
        model = candidate["model"]
        for part, stat_points, stat_buffer, stat_fallback in scored_parts:
            if len(resolved) >= MAX_PLANES:
                break
            part_points = [
                point
                for point in stat_points
                if part.buffer(stat_buffer).covers(Point(float(point[0]), float(point[1])))
            ]
            if not part_points:
                if not stat_fallback:
                    continue
                part_points = [point for point in stat_points]
            part_array = np.asarray(part_points, dtype=float)
            residuals = part_array[:, 2] - model.predict(part_array[:, :2])
            fit_rmse_m = float(np.sqrt(np.mean(np.square(residuals))))
            # Facet-admission defence (REPORT D9, Ballantrae): a
            # small candidate whose polygon substantially covers
            # ANOTHER already-accepted facet's measured surface —
            # points inside its ring that its own plane misses by
            # decimetres while an accepted plane explains them —
            # is rooftop clutter (equipment/curb tops whose hull
            # spans the flat roof between units), not a roof facet.
            # A real small facet's ring holds its own surface: the
            # foreign share stays negligible. Size alone never
            # condemns — only foreign-surface evidence does.
            if surface_sqft(part) < 150.0 and resolved:
                inside_pool = np.array([
                    point for point in points
                    if part.buffer(0.02).covers(
                        Point(float(point[0]), float(point[1]))
                    )
                ])
                if len(inside_pool) >= 10:
                    own_resid = np.abs(
                        inside_pool[:, 2]
                        - model.predict(inside_pool[:, :2])
                    )
                    foreign = own_resid > 0.30
                    for record in resolved:
                        foreign &= np.abs(
                            inside_pool[:, 2]
                            - (
                                record["a"] * inside_pool[:, 0]
                                + record["b"] * inside_pool[:, 1]
                                + record["c"]
                            )
                        ) <= 0.12
                    if (
                        int(foreign.sum()) >= 10
                        and float(foreign.mean()) >= 0.15
                        and float(np.median(own_resid[foreign])) > 0.30
                    ):
                        continue
            resolved.append({
                "polygon": part,
                "point_count": len(part_points),
                "fit_rmse_m": round(fit_rmse_m, 4),
                "pitch": pitch,
                "pitch_rise": float(candidate["pitch_rise"]),
                "azimuth": float(candidate["azimuth"]),
                "a": float(candidate["a"]),
                "b": float(candidate["b"]),
                "c": float(model.intercept_),
            })
            accepted_union = part if accepted_union is None else accepted_union.union(part)

    # Round 16 (territory authority): largest-first resolution dealt
    # contested ground by hull overlap order — the earlier candidate
    # kept every square metre its hull touched, including ground its
    # own points never measured (the audit's cause 1). Before any
    # completion pass grows these polygons, re-deal the held ground
    # by point support: a record keeps only the ground no other
    # plane's uncontested points directly support. The completion
    # passes below then re-tile whatever the re-deal freed, under
    # their own evidence rules.
    _support_adjudicate_territory(resolved, points)

    # A near-flat candidate fitted to a resampled scan's fill sheet can
    # hold a hull spanning the whole building; drop it when the real
    # sloped facets adjoining it pass above the majority of its claim
    # (see _demote_overflown_flat_facets). This runs before coverage
    # completion, so the freed ground is tessellated among the real
    # facets by the evidenced passes below, and before pair
    # classification, so no seam verdict ever involves the fill plane.
    # The dropped region travels on as an exclusion: outline
    # completion and ring growth must not re-annex it unconditionally.
    resolved, demoted_region = _demote_overflown_flat_facets(resolved)

    # Hulls end where inlier points end, which is short of the true seams:
    # points near a hip or ridge fit neither plane exactly, and eave rows
    # thin out. Complete the coverage over the evidenced part of the
    # clipped footprint region so the facets tessellate the roof plan.
    if footprint is not None and resolved:
        _complete_coverage(resolved, footprint.buffer(fit_clip_m), points)

    # Classify the facet pairs now, while the structure is the one the
    # fitter established, and freeze the verdicts on the records (see
    # _classify_record_pairs): the geometry passes below reshape the
    # polygons, and a seam's type must not be re-litigated from the
    # reshaped shapes. The valley corridors for ring-growth protection
    # come from the same frozen verdicts. The verdicts are keyed by
    # record identity because the roof-outline clip below may drop a
    # record; they are re-mapped to emitted-facet indices at emission.
    pair_classes = _classify_record_pairs(resolved) if resolved else {}
    for (first_index, second_index), (classification, _seam) in pair_classes.items():
        first_record = resolved[first_index]
        second_record = resolved[second_index]
        first_record.setdefault("_frozen_edges", {})[id(second_record)] = classification
        second_record.setdefault("_frozen_edges", {})[id(first_record)] = classification
    valley_zones = _valley_seams(resolved, pair_classes)

    # What coverage completion still leaves bare inside the footprint
    # itself — corners and outline stretches whose returns were consumed
    # as another facet's inliers — is assigned to the adjacent facets
    # along their intersection lines: the footprint is measured evidence
    # that the roof covers its building's outline, and facet edges
    # should follow that outline rather than the smoother hull line.
    if footprint is not None and resolved:
        _complete_outline(resolved, footprint, points, exclude=demoted_region)

    # Roof surface past the fitting clip (wide eave overhang) is invisible
    # to hulls and coverage completion alike; grow into the overhang ring
    # where the ring points gathered beyond the clip evidence it. The
    # growth is provenance-gated: it fires only when the footprint traces
    # the wall line (see ROOF_OUTLINE_PROVIDERS) — where the polygon
    # already traces the roof outline, the strip past it is not roof —
    # and it is clipped out of the corridors around existing valley
    # seams so the growth cannot fill a valley's concave corner.
    roof_outline = footprint_provider in ROOF_OUTLINE_PROVIDERS
    if (
        not roof_outline
        and footprint is not None
        and resolved
        and ring_points is not None
        and _canopy_dominated_surround(points, ring_points, footprint)
    ):
        # The provider calls this polygon a wall line, but the laser
        # disagrees: the surround is canopy-textured, so the polygon is
        # already at the roof edge. Give this fit the roof-outline
        # treatment (no ring growth; trim to the polygon below).
        roof_outline = True
    if footprint is not None and resolved and ring_points is not None and not roof_outline:
        _grow_into_overhang_ring(
            resolved,
            footprint,
            ring_points,
            protected_zones=valley_zones,
            exclude=demoted_region,
        )

    # Where the footprint traces the roof outline itself, that outline
    # is the roof's edge: trim anything the earlier passes pushed past
    # it (hull and coverage growth reach the +0.75 m clip), so the
    # measured plan is the traced roof, not the traced roof plus a
    # margin.
    if footprint is not None and roof_outline:
        clipped: list[dict[str, Any]] = []
        for record in resolved:
            parts = [
                part
                for part in _polygon_parts(record["polygon"].intersection(footprint))
                if not part.is_empty
                and float(part.area)
                / max(math.cos(math.radians(float(record["pitch"]))), 1e-6)
                * 10.7639104167
                >= MIN_FACET_AREA_SQFT
            ]
            if not parts:
                continue
            record["polygon"] = max(parts, key=lambda part: part.area)
            clipped.append(record)
        resolved = clipped

    # Finally, pull near-coincident facet boundaries onto shared lines
    # so the edge classifier sees one shared edge where two facets meet,
    # not two almost-touching perimeters.
    if resolved:
        _snap_shared_boundaries(resolved)

    facets: list[dict[str, Any]] = []
    emitted_records: list[dict[str, Any]] = []
    for record in resolved:
        polygon = record["polygon"]
        if polygon.geom_type != "Polygon":
            # Coverage growth can in principle leave a disjoint piece;
            # the boundary schema carries one ring, so keep the largest
            # piece (its area is what the boundary describes).
            parts = _polygon_parts(polygon)
            if not parts:
                continue
            polygon = max(parts, key=lambda part: part.area)
        pitch = float(record["pitch"])
        cos_pitch = max(math.cos(math.radians(pitch)), 1e-6)
        surface_area_sqft = float(polygon.area) / cos_pitch * 10.7639104167
        boundary = [
            [round(float(x), 3), round(float(y), 3)]
            for x, y in polygon.exterior.coords
        ]
        if not Polygon(boundary).is_valid:
            # Coverage growth introduces vertices on the planes'
            # intersection lines, which can land within rounding distance
            # of an existing edge and make the rounded ring self-touch.
            # Repair the ring (largest valid part) so emitted boundaries
            # are always usable geometry.
            repaired = _polygon_parts(make_valid(Polygon(boundary)))
            if repaired:
                boundary = [
                    [round(float(x), 3), round(float(y), 3)]
                    for x, y in max(repaired, key=lambda part: part.area).exterior.coords
                ]
        emitted_records.append(record)
        facets.append({
            "id": f"facet-{len(facets) + 1}",
            "point_count": record["point_count"],
            "fit_rmse_m": record["fit_rmse_m"],
            "pitch_degrees": round(pitch, 2),
            "pitch_rise_per_12": round(float(record["pitch_rise"]), 2),
            "azimuth_degrees": round(float(record["azimuth"]), 1),
            "area_sqft": round(surface_area_sqft, 1),
            "squares": round(surface_area_sqft / 100.0, 3),
            "plane_model": {
                "z_equals_ax_plus_by_plus_c": [
                    float(record["a"]),
                    float(record["b"]),
                    float(record["c"]),
                ]
            },
            "boundary_xy": boundary,
        })
    if pair_classes_out is not None:
        # Re-map the frozen pair verdicts from record identity to
        # emitted-facet indices (emission may skip a record, and the
        # roof-outline clip may have dropped one).
        for first_index in range(len(emitted_records)):
            frozen = emitted_records[first_index].get("_frozen_edges", {})
            for second_index in range(first_index + 1, len(emitted_records)):
                classification = frozen.get(id(emitted_records[second_index]))
                if classification is not None:
                    pair_classes_out[(first_index, second_index)] = classification
    return facets

def _deduplicate_lidar_points(points: np.ndarray, precision_m: float = 0.02) -> np.ndarray:
    """Remove overlapping COPC tile duplicates at 2 cm XYZ precision."""
    if points.size == 0:
        return points.reshape((0, 3))
    quantized = np.round(points / precision_m).astype(np.int64)
    _, indices = np.unique(quantized, axis=0, return_index=True)
    return points[np.sort(indices)]



def _vertical_unit_to_meters(header: Any) -> float | None:
    """Return the LAS vertical CRS unit scale; reject missing or ambiguous Z units.

    Horizontal CRS metadata does not establish elevation units. Roof-plane
    pitch and facet heights must not be calculated from unnormalized Z values.
    """
    try:
        crs = header.parse_crs()
        if crs is None:
            return None
        vertical_axes = [
            axis for axis in crs.axis_info
            if str(axis.direction).lower() == "up"
        ]
        if len(vertical_axes) != 1:
            return None
        factor = float(vertical_axes[0].unit_conversion_factor)
        if not math.isfinite(factor) or factor <= 0:
            return None
        return factor
    except Exception:
        return None


def _line_components(geometry: Any) -> list[Any]:
    """Flatten a shapely result into its LineString components."""
    if geometry is None or geometry.is_empty:
        return []
    if geometry.geom_type == "LineString":
        return [geometry]
    if geometry.geom_type in {"MultiLineString", "GeometryCollection"}:
        components: list[Any] = []
        for part in geometry.geoms:
            components.extend(_line_components(part))
        return components
    return []


# Ridge/hip split for a peak seam (D1 fix, pro-comparison
# 2026-12-08). The split used to read the slope along the two
# planes' intersection line against a single absolute threshold
# (0.14): a line is a RIDGE when it runs level, a HIP when it
# slopes down from a ridge end to an eave corner. But the slope
# along a hip is not absolute — for two facets meeting at a
# right angle in plan it is ~0.71x the facets' own gradient, so
# on a low-pitch roof (2/12, gradient ~0.17) a true hip's line
# slopes only ~0.12 and the absolute threshold read EVERY hip
# as a ridge (Heron: a textbook hip roof shipped with hip 0.0
# and ridge +174% against the pro's main-house figure; Maria's
# hips sit at 0.144, one rounding step from the same flip).
# The invariant is the slope along the line RELATIVE to the
# facets' own steepness: a ridge runs along both facets'
# contours (slope along ~0 whatever the pitch), a hip descends
# at a substantial share of the pitch. The cap below keeps the
# historic 0.14 absolute ceiling for steep roofs and scales
# down with the shallower facet's gradient on flat ones.
_RIDGE_SLOPE_ALONG_MAX = 0.14
_RIDGE_SLOPE_ALONG_GRAD_SHARE = 0.40


def _peak_class(
    slope_along: float, grad_a: float, grad_b: float
) -> str:
    """Ridge/hip verdict for a peak seam whose intersection line
    slopes `slope_along` (rise over plan run), given the two
    facets' gradient magnitudes. See the D1 note above."""
    shallower = min(grad_a, grad_b)
    cap = _RIDGE_SLOPE_ALONG_MAX
    if shallower > 1e-9:
        cap = min(cap, _RIDGE_SLOPE_ALONG_GRAD_SHARE * shallower)
    return "ridge" if slope_along <= cap else "hip"


def _shared_edge_span(
    poly_i: Polygon, a_i: float, b_i: float, c_i: float, pitch_i: float,
    poly_j: Polygon, a_j: float, b_j: float, c_j: float, pitch_j: float,
) -> tuple[float, str, Any] | None:
    """The shared edge between two facet polygons, if they have one:
    (true 3D length in metres, classification, plan-view seam geometry).

    The edge is the two planes' intersection line; the overlap of one
    polygon with the other buffered by 0.75 m is projected onto that
    line to find the span the facets actually share, and a cross-section
    chord test one metre into each facet classifies it — above the chord
    is a peak (ridge when the line runs level, hip when it slopes),
    below it a valley. Parallel planes have no intersection line; a
    flat pair among them still shares a pitch-change seam, measured on
    the boundary itself. Projected spans under half a metre are corner
    noise and return None. This is the single implementation of the
    pair test: _compute_edge_lengths totals from it and _valley_seams
    locates valleys from it, so the two can never disagree.
    """
    overlap = poly_i.intersection(poly_j.buffer(0.75))
    if overlap.is_empty or overlap.area <= 1e-6:
        return None
    # Plane normals for z = ax + by + c are (-a, -b, 1); the edge
    # direction is their cross product.
    dx = -b_i + b_j
    dy = a_i - a_j
    dz = a_i * b_j - a_j * b_i
    horizontal = math.hypot(dx, dy)
    flat_pair = pitch_i < 5.0 and pitch_j < 5.0
    if horizontal <= 1e-9:
        # Parallel planes: no unique intersection line. Only a flat
        # pair is meaningful here, as a pitch-change seam.
        if not flat_pair:
            return None
        seam = poly_i.boundary.intersection(poly_j.buffer(0.3))
        if seam.is_empty:
            return None
        return float(seam.length), "pitch_change", seam
    # A point on the intersection line: both planes satisfy
    # (a_i - a_j) x + (b_i - b_j) y + (c_i - c_j) = 0, whose
    # coefficients are (dy, -dx). Fix the coordinate whose
    # coefficient is smaller and solve for the other.
    if abs(dx) >= abs(dy):
        p_x = 0.0
        p_y = (c_i - c_j) / dx
    else:
        p_y = 0.0
        p_x = (c_i - c_j) / (-dy)
    p_z = a_i * p_x + b_i * p_y + c_i
    # Project the overlap region onto the line: s parameterizes
    # position along it, and |d| converts s back to true 3D length.
    denom = dx * dx + dy * dy
    s_values = []
    for part in _polygon_parts(overlap):
        for vx, vy in part.exterior.coords:
            s_values.append(((vx - p_x) * dx + (vy - p_y) * dy) / denom)
    if not s_values:
        return None
    s_min, s_max = min(s_values), max(s_values)
    length_m = (s_max - s_min) * math.sqrt(dx * dx + dy * dy + dz * dz)
    if length_m < 0.5:
        return None
    s_mid = (s_min + s_max) / 2.0
    mid_x, mid_y = p_x + s_mid * dx, p_y + s_mid * dy
    edge_z = p_z + s_mid * dz
    # Cross-section chord test one metre into each facet, stepping
    # from the seam midpoint toward each polygon's representative
    # point. The margin this produces can be a few centimetres on real
    # seams, which is why _fit_facets classifies each pair once, when
    # the facet structure is established, and does not re-run this test
    # on reshaped polygons (see _classify_record_pairs).
    chord_z = 0.0
    for polygon, a, b, c in ((poly_i, a_i, b_i, c_i), (poly_j, a_j, b_j, c_j)):
        center = polygon.representative_point()
        vx, vy = center.x - mid_x, center.y - mid_y
        norm = math.hypot(vx, vy)
        if norm <= 1e-9:
            chord_z = float("nan")
            break
        chord_z += (a * (mid_x + vx / norm) + b * (mid_y + vy / norm) + c) / 2.0
    if flat_pair or not math.isfinite(chord_z) or abs(edge_z - chord_z) <= 0.03:
        classification = "pitch_change"
    elif edge_z > chord_z:
        slope_along = abs(dz) / horizontal
        classification = _peak_class(
            slope_along,
            math.hypot(a_i, b_i),
            math.hypot(a_j, b_j),
        )
    else:
        classification = "valley"
    seam = LineString([
        (p_x + s_min * dx, p_y + s_min * dy),
        (p_x + s_max * dx, p_y + s_max * dy),
    ])
    return length_m, classification, seam


def _classify_record_pairs(
    records: list[dict[str, Any]],
) -> dict[tuple[int, int], tuple[str, Any]]:
    """Classify every shared edge the records currently have:
    {(i, j): (classification, seam geometry)} from _shared_edge_span.

    _fit_facets calls this once, right after coverage completion —
    the moment the facet structure is established — and the verdicts
    are carried through the later geometry passes (outline
    completion, overhang growth, boundary snapping) instead of being
    re-derived from the reshaped polygons at emission. The chord
    test's margin on real seams can be a few centimetres (Miramar's
    main valley: ~0.07 m against a 0.03 m pitch-change band), less
    than the sampling drift those passes induce when they move a
    polygon's representative point around an unchanged pair of planes
    and an unchanged shared boundary: the same seam read as valley,
    then pitch-change, then hip across the passes, and the valley —
    and the ring-growth protection keyed to it — was lost. A seam's
    type is a property of its two planes and their initial adjacency;
    the later passes may lengthen or shorten the seam, and pairs that
    only become adjacent later are classified live at emission, but a
    classified pair is not re-litigated.
    """
    classes: dict[tuple[int, int], tuple[str, Any]] = {}
    for i in range(len(records)):
        for j in range(i + 1, len(records)):
            first, second = records[i], records[j]
            span = _shared_edge_span(
                first["polygon"], first["a"], first["b"], first["c"], first["pitch"],
                second["polygon"], second["a"], second["b"], second["c"], second["pitch"],
            )
            if span is not None:
                classes[(i, j)] = (span[1], span[2])
    return classes


def _valley_seams(
    records: list[dict[str, Any]],
    pair_classes: dict[tuple[int, int], tuple[str, Any]] | None = None,
) -> list[Polygon]:
    """Protected corridors around the valley seams the facet records
    currently share, for overhang-ring valley protection.

    Each seam is extended by OVERHANG_RING_M at both ends — a valley
    runs out through the eave, so its line continues into the ring —
    and buffered by VALLEY_GROWTH_CLEARANCE_M. Ring growth is clipped
    out of these corridors (see _grow_into_overhang_ring).
    """
    if pair_classes is None:
        pair_classes = _classify_record_pairs(records)
    zones: list[Polygon] = []
    for classification, seam in pair_classes.values():
        if classification != "valley":
            continue
        if seam is None or seam.is_empty or seam.geom_type != "LineString":
            continue
        (x0, y0), (x1, y1) = seam.coords[0], seam.coords[-1]
        span_x, span_y = x1 - x0, y1 - y0
        norm = math.hypot(span_x, span_y)
        if norm <= 1e-9:
            continue
        ux, uy = span_x / norm, span_y / norm
        extended = LineString([
            (x0 - ux * OVERHANG_RING_M, y0 - uy * OVERHANG_RING_M),
            (x1 + ux * OVERHANG_RING_M, y1 + uy * OVERHANG_RING_M),
        ])
        zones.append(extended.buffer(VALLEY_GROWTH_CLEARANCE_M))
    return zones


def _fitted_pair_classification(
    geom_i: Polygon,
    plane_i: tuple[float, float, float],
    pitch_i: float,
    geom_j: Polygon,
    plane_j: tuple[float, float, float],
    pitch_j: float,
    span: tuple[float, str, Any] | None,
    frozen_class: str | None,
) -> str | None:
    """Classification of one fitted facet pair (N2, pro-comparison
    fix round 2, 2026-12-08): the EMITTED path's semantics applied
    to fitted hulls — _classify_emitted_pair, i.e. the local chord
    test (_classify_pair_local_chord: perpendicular probes at the
    seam midpoint, never a polygon's representative point), the
    _peak_class ridge/hip split inside it, and its valley drainage
    refinement (a seam only one side drains into is a cover
    junction or a pitch change, not a valley).

    The frozen verdict does NOT override the live verdict here.
    The freeze (_classify_record_pairs) was recorded with
    _shared_edge_span's representative-point chord test on the
    pre-outline-completion geometry, as a guard against that
    test's shape sensitivity; the local chord test is shape-stable
    by construction, so the guard is unnecessary — and measured
    harmful: at Maria (608 Mendoza Ave, fix-round-1 fresh run)
    four of the seven spanned pairs were frozen "pitch_change"
    while the live span verdict, the local chord test and the
    emitted classifier all read "hip" on the final geometry,
    shipping pitch_change 72.7 ft against a pro 0.0 and hip 31.7
    against a pro 97.0. The frozen verdict survives only as the
    fallback for a pair the live classifier cannot read at all
    (it returns None only when the pair shares no span, in which
    case there is no length to classify either). Step pairs never
    reach this helper: both callers classify them first, by the
    D3 step/wall precedence."""
    if span is None:
        return None
    live = _classify_emitted_pair(
        geom_i, plane_i, pitch_i, geom_j, plane_j, pitch_j,
        allow_step=False,
    )
    if live is not None:
        return live
    if frozen_class is not None:
        return frozen_class
    return span[1]


# Ridge↔hip convention (round 3 study, 2026-12-09): measured on
# every peak pair of the five D1 houses, the pros' split follows
# the two facets' plan relationship. OPPOSING slopes (gradient
# azimuths ~180° apart — a gable pair) meet along a RIDGE, and
# the line stays a ridge however much higher another section's
# ridge sits: Ave148's three peak pairs measure 176.9°/177.0°/
# 178.0° (pro ridge 68.6, hip 0.0), Weston's south-section pair
# 179.1° (pro ridge, in its 87.5), Francisco's 179.9°/169.5°,
# Maria's main pair 179.9°. CORNER slopes (~90° apart) meet
# along a HIP (Maria's four hip pairs 89–91°, Francisco's 84–86°,
# Weston's 89.7°). The demotion below exists for the corner
# case's degenerate form — a hip-network shoulder the fitted
# planes render level — so it must never fire on an opposing
# pair. The guard band is set midway in the measured gap
# (corner pairs ≤ 106°, opposing pairs ≥ 166°).
_RIDGE_DEMOTE_OPPOSING_AZIMUTH_DEG = 135.0


# The EMITTED demotion's opposing-azimuth floor (round 10,
# Weston ridge↔hip totals convention). The emitted demotion
# carried no azimuth guard at all until round 10, so the drawn
# totals demoted Weston's (1,3) chain to hip (drawn hip 82.3 /
# ridge 33.6 against the pro's 0.0 / 87.5) while the fitted
# totals and the drawing-quality scorer — whose chord test
# reads the same chain — classed it ridge. The guard is the
# fitted path's, but its floor is calibrated on the EMITTED
# population, which is not the fitted one: the pairs the
# emitted demotion actually DECIDES (level chain + shortfall
# over tolerance), measured on live geometry and the D1
# fixtures, are Weston's (1,3) at 179.1° (pro ridge; shortfall
# +0.43) and Maria's (2,4) west seam at 165.8° (pro hip;
# shortfall +0.38, level on both sides — the D1 pinned
# behaviour: a subordinate shoulder, not a section ridge).
# Francisco's (4,5) at 169.5° is pro ridge and never triggers
# (shortfall +0.19/+0.16, under tolerance). The floor sits in
# the measured gap (165.8, 169.5). The fitted path keeps its
# own 135° floor above: its band population differs — NW60's
# fitted (0,2) pair at 154.0° (level, shortfall +0.62) is a
# pro ridge the fitted demotion must never reach, and no
# fitted pair in the band demotes on the pro evidence.
_EMITTED_RIDGE_DEMOTE_OPPOSING_AZIMUTH_DEG = 167.0


def _gradient_azimuth_diff_deg(
    plane_i: tuple[float, float, float],
    plane_j: tuple[float, float, float],
) -> float:
    """The angle (degrees) between two planes' gradient (uphill)
    vectors: ~180 for two slopes draining away from each other
    (a gable pair), ~90 for two slopes meeting at a corner (a
    hip pair), ~0 for two slopes draining the same way. A
    near-flat plane has no meaningful azimuth and reads 0."""
    gi = math.hypot(plane_i[0], plane_i[1])
    gj = math.hypot(plane_j[0], plane_j[1])
    if gi < 1e-9 or gj < 1e-9:
        return 0.0
    cosang = (
        plane_i[0] * plane_j[0] + plane_i[1] * plane_j[1]
    ) / (gi * gj)
    return math.degrees(math.acos(max(-1.0, min(1.0, cosang))))


def _demote_fitted_subordinate_ridges(
    seam_records: list[dict[str, Any]],
    planes: list[tuple[float, float, float]],
) -> None:
    """In-place ridge→hip demotion for the fitted path (N2): the
    fitted analogue of _demote_subordinate_ridges, which today
    runs only on the emitted path. A ridge is the top edge of
    BOTH facets it separates; a near-level seam chain that falls
    short of either facet's own seam top (by more than
    _EMITTED_RIDGE_TOP_TOL_M) is a subordinate peak — a hip
    shoulder. Heights and levelness are read on each facet's own
    plane at the span seam's endpoints, the fitted path's seam
    geometry, with the emitted path's constants and level gate
    (_EMITTED_RIDGE_DEMOTE_MAX_SLOPE) unchanged.

    Two convention guards (round 3 ridge↔hip study, 2026-12-09;
    see _RIDGE_DEMOTE_OPPOSING_AZIMUTH_DEG): the seam-top each
    facet is judged against is measured over its PEAK seams only
    (ridge/hip records) — a valley climbing to a ridge junction
    touches the roof's top without making the facet's own ridge
    subordinate (Weston's south facet: its valley to the main
    slope tops out 0.55 m above its own ridge, and the unguarded
    population demoted that ridge to hip) — and an OPPOSING pair
    (two slopes draining away from each other) is never demoted:
    its level seam is a section ridge by the pros' convention,
    however much higher a bigger section's ridge sits (Ave148's
    wing ridge, azimuth difference 177°, demoted in round 2;
    Weston's south ridge, 179°)."""
    if not any(rec["classification"] == "ridge" for rec in seam_records):
        return
    seam_top: dict[int, float] = {}
    for rec in seam_records:
        if rec["classification"] not in ("ridge", "hip"):
            continue
        seam = rec["seam"]
        if seam is None or seam.is_empty or seam.geom_type != "LineString":
            continue
        (x0, y0), (x1, y1) = seam.coords[0], seam.coords[-1]
        for facet in (rec["i"], rec["j"]):
            a, b, c = planes[facet]
            top = max(a * x0 + b * y0 + c, a * x1 + b * y1 + c)
            if top > seam_top.get(facet, -math.inf):
                seam_top[facet] = top
    for rec in seam_records:
        if rec["classification"] != "ridge":
            continue
        seam = rec["seam"]
        if seam is None or seam.is_empty or seam.geom_type != "LineString":
            continue
        (x0, y0), (x1, y1) = seam.coords[0], seam.coords[-1]
        plan_len = math.hypot(x1 - x0, y1 - y0)
        if plan_len <= 1e-9:
            continue
        if (
            _gradient_azimuth_diff_deg(
                planes[rec["i"]], planes[rec["j"]]
            )
            >= _RIDGE_DEMOTE_OPPOSING_AZIMUTH_DEG
        ):
            continue
        demote = False
        for facet in (rec["i"], rec["j"]):
            a, b, c = planes[facet]
            z0, z1 = a * x0 + b * y0 + c, a * x1 + b * y1 + c
            if abs(z1 - z0) / plan_len > _EMITTED_RIDGE_DEMOTE_MAX_SLOPE:
                demote = False
                break
            if seam_top.get(facet, max(z0, z1)) - max(z0, z1) > (
                _EMITTED_RIDGE_TOP_TOL_M
            ):
                demote = True
        if demote:
            rec["classification"] = "hip"


def _compute_edge_lengths(
    facets: list[dict[str, Any]],
    frozen_pair_classes: dict[tuple[int, int], str] | None = None,
) -> dict[str, float] | None:
    """Derive EagleView-style edge totals from fitted facet geometry.

    Shared boundaries between two planes are classified with a cross-section
    chord test: if the edge sits above the chord joining the two surfaces it
    is a peak (ridge when level, hip when sloped); below the chord it is a
    valley. Unshared boundary is perimeter, split by _perimeter_edge_class:
    segments the facet drains across are eaves, segments the downslope runs
    along without draining across are rakes. Lengths are true 3D lengths on
    the facet planes, in feet.

    `frozen_pair_classes` carries the classifications _fit_facets froze
    when the facet structure was established (see _classify_record_pairs).
    N2 (fix round 2, 2026-12-08): the frozen verdict no longer
    overrides the live one — pair classification goes through
    _fitted_pair_classification (the emitted path's local-chord
    semantics, with its drainage refinement), subordinate ridges
    are demoted exactly as on the emitted path
    (_demote_fitted_subordinate_ridges), and the totals carry the
    emitted taxonomy's cover_junction key. The freeze itself was
    a measured divergence source (see _fitted_pair_classification);
    it survives only as the fallback for a pair the live
    classifier cannot read. The on-outline rule of the emitted
    path has its analogue here in the perimeter loop below: a
    boundary stretch another facet claims is not perimeter, and
    the drainage refinement is what keeps a seam lying along the
    outline-side cover border from shipping as a valley.

    D3 (REPORT.md, 2026-12-08): this fitted path initialised its
    totals with exactly six classes and no code path added step
    or wall, so whichever totals shipped — these, or the emitted
    path's — denied both classes at every house (pro step/wall:
    up to 38.1 / 182.8 ft). A pair carrying the step signature
    (_pair_step_signature) now classifies step/wall by
    _step_pair_class and is measured on its shared border
    (_shared_border_length_m), taking precedence over the span
    and frozen verdicts: those verdicts were recorded in a
    taxonomy that had no step/wall (Ave148's frozen class for
    its step pair is valley), so letting them win would keep
    the classes unmeasurable here exactly as before.
    """
    if not facets:
        return None
    feet_per_meter = 3.280839895
    polygons: list[Polygon] = []
    for facet in facets:
        polygon = Polygon(facet["boundary_xy"])
        if not polygon.is_valid:
            fixed = make_valid(polygon)
            parts = (
                [fixed] if fixed.geom_type == "Polygon"
                else [part for part in getattr(fixed, "geoms", []) if part.geom_type == "Polygon"]
            )
            if not parts:
                return None
            polygon = max(parts, key=lambda part: part.area)
        polygons.append(polygon)

    totals = {"ridge": 0.0, "hip": 0.0, "valley": 0.0, "eave": 0.0, "rake": 0.0, "pitch_change": 0.0, "cover_junction": 0.0, "step": 0.0, "wall": 0.0}

    # Shared edges between adjacent facet planes. The true edge is the two
    # planes' intersection line; measuring boundary coincidence instead
    # over-counts wherever a third boundary passes near a corner.
    seam_records: list[dict[str, Any]] = []
    for i in range(len(facets)):
        for j in range(i + 1, len(facets)):
            a_i, b_i, c_i = facets[i]["plane_model"]["z_equals_ax_plus_by_plus_c"]
            a_j, b_j, c_j = facets[j]["plane_model"]["z_equals_ax_plus_by_plus_c"]
            # D3: a step-signature pair is a step/wall riser, not
            # an intersection seam — classify and measure it on
            # its shared border, ahead of the span/frozen verdicts
            # (see the docstring).
            plane_i = (a_i, b_i, c_i)
            plane_j = (a_j, b_j, c_j)
            if _pair_step_signature(polygons[i], plane_i, polygons[j], plane_j):
                border_m = _shared_border_length_m(
                    polygons[i], plane_i, polygons[j], plane_j
                )
                if border_m > 0.0:
                    totals[_step_pair_class(
                        polygons[i], plane_i, polygons[j], plane_j
                    )] += border_m * feet_per_meter
                continue
            span = _shared_edge_span(
                polygons[i], a_i, b_i, c_i, facets[i]["pitch_degrees"],
                polygons[j], a_j, b_j, c_j, facets[j]["pitch_degrees"],
            )
            if span is None:
                continue
            length_m, _live_class, seam = span
            classification = _fitted_pair_classification(
                polygons[i], plane_i, facets[i]["pitch_degrees"],
                polygons[j], plane_j, facets[j]["pitch_degrees"],
                span,
                (frozen_pair_classes or {}).get((i, j)),
            )
            if classification is None:
                continue
            seam_records.append({
                "i": i, "j": j, "length_m": length_m,
                "classification": classification, "seam": seam,
            })
    _demote_fitted_subordinate_ridges(
        seam_records,
        [
            tuple(facet["plane_model"]["z_equals_ax_plus_by_plus_c"])
            for facet in facets
        ],
    )
    for rec in seam_records:
        totals[rec["classification"]] += rec["length_m"] * feet_per_meter

    # Unshared boundary is roof perimeter: eaves run across the slope,
    # rakes run along it.
    for i, facet in enumerate(facets):
        others = [polygons[j].buffer(0.75) for j in range(len(facets)) if j != i]
        if others:
            from shapely.ops import unary_union

            perimeter = polygons[i].boundary.difference(unary_union(others))
        else:
            perimeter = polygons[i].boundary
        a, b, _c = facet["plane_model"]["z_equals_ax_plus_by_plus_c"]
        # Classify per straight segment: a perimeter component can turn a
        # corner (rake into eave), so endpoints alone misclassify it.
        for component in _line_components(perimeter):
            coords = list(component.coords)
            for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
                span = math.hypot(x1 - x0, y1 - y0)
                if span < 0.3:
                    continue
                ux, uy = (x1 - x0) / span, (y1 - y0) / span
                slope_along = a * ux + b * uy
                length_ft = span * math.sqrt(1.0 + slope_along * slope_along) * feet_per_meter
                nx, ny = _outward_normal(
                    polygons[i], (x0 + x1) / 2.0, (y0 + y1) / 2.0, ux, uy
                )
                totals[_perimeter_edge_class(a, b, ux, uy, nx, ny)] += length_ft

    return {key: round(value, 1) for key, value in totals.items()}


def _drawing_outline(
    footprint: Polygon,
    fitted_polygons: list[Polygon],
    footprint_provider: str | None,
) -> Polygon:
    """The roof's outer boundary for the drawing: the footprint itself
    for roof-outline providers (their polygon IS the roof outline);
    for wall-outline providers, the footprint offset outward by the
    eave overhang. The offset distance is solved so the offset
    outline's area matches the fitted facets' union area — the
    fitter's own evidence of how far the roof extends past the walls
    — which keeps the drawing's facet areas in line with the fitted
    ones. The offset keeps the footprint's own straight edges (mitre
    joins), so the drawing's perimeter is the survey geometry a
    roofer would trace, at the fitted eave line."""
    if footprint_provider in ROOF_OUTLINE_PROVIDERS:
        return footprint
    from shapely.geometry import JOIN_STYLE
    from shapely.ops import unary_union

    union = unary_union([p for p in fitted_polygons if not p.is_empty])
    target = union.area

    def offset(distance: float) -> Polygon | None:
        buffered = footprint.buffer(
            distance, join_style=JOIN_STYLE.mitre, mitre_limit=3.0
        )
        largest = _largest_polygon_part(buffered)
        if largest is None or not largest.is_valid:
            largest = _largest_polygon_part(footprint.buffer(distance))
        return largest

    low, high = 0.3, OVERHANG_RING_M
    best = offset(low)
    if best is None:
        return footprint
    if best.area < target:
        # Bisect for the distance whose outline matches the fitted
        # union's area (buffer area grows monotonically with distance).
        for _ in range(8):
            mid = (low + high) / 2
            candidate = offset(mid)
            if candidate is None:
                break
            best = candidate
            if candidate.area < target:
                low = mid
            else:
                high = mid
    return best

def _chained_supporter_mask(
    sup_xy: np.ndarray, sup_perp: np.ndarray
) -> np.ndarray:
    """Boolean mask of the corridor supporters that belong to the
    roof surface at the outline line: seeded by the supporters at
    or inside the line (perp <= OUTLINE_SUPPORT_INNER_M) and grown
    outward in steps of at most RING_EVIDENCE_ADJACENCY_M — the
    same continuity standard _grow_into_overhang_ring applies to
    ring evidence. A detached coplanar surface beyond a wider
    point-free gap (a patio cover, a neighbouring section) never
    joins the chain, so it cannot evidence this edge's extent,
    however densely it populates the corridor."""
    accepted = sup_perp <= OUTLINE_SUPPORT_INNER_M
    if not accepted.any():
        return accepted
    while True:
        pending = np.where(~accepted)[0]
        if len(pending) == 0:
            return accepted
        diffs = sup_xy[pending][:, None, :] - sup_xy[accepted][None, :, :]
        nearest = np.sqrt((diffs * diffs).sum(axis=2)).min(axis=1)
        joined = pending[nearest <= RING_EVIDENCE_ADJACENCY_M]
        if len(joined) == 0:
            return accepted
        accepted[joined] = True


def _scout_footprint_extension(
    footprint: Polygon,
    fit_points: np.ndarray,
    ring_points: np.ndarray | None,
    scout_points: np.ndarray | None,
    planes: list[tuple[float, float, float]],
) -> tuple[Polygon, np.ndarray] | None:
    """Extend a truncated footprint over an evidenced scout patch.

    The gathering paths read a scout pool out to SCOUT_RING_M past
    the footprint (see the SCOUT_RING_M constants comment — the
    NW60 truncated-footprint case). Scout points are the raw
    elevated/building pool: at NW60 they include the tree canopy
    that overhangs the whole street, and plan-view chaining alone
    accepts the entire canopy web (measured: 947 of 947 points,
    hull 287 m² for a 176 m² footprint). The evidence standard is
    therefore the coverage completion standard, not proximity: a
    scout point counts only when it lies ON one of the fitted
    planes (residual within COVERAGE_EVIDENCE_RESIDUAL_M — the
    missing section at NW60 is the same two gable planes running
    on south) AND chains back to the fit/ring pool in plan steps
    of at most RING_EVIDENCE_ADJACENCY_M. Canopy points sit on no
    roof plane; a coplanar neighbour across a point-free gap has
    no on-plane returns to chain through. The patch must hold at
    least MIN_ROOF_POINTS accepted points and
    SCOUT_MIN_PATCH_AREA_M2 of hull area, and the extended
    footprint may not exceed SCOUT_MAX_AREA_RATIO times the
    selected footprint (a runaway guard, not a fit). Returns
    (effective_footprint, accepted_scout_points) or None."""
    try:
        if scout_points is None or len(scout_points) < MIN_ROOF_POINTS:
            return None
        if not planes:
            return None
        pool_parts = [p[:, :2] for p in (fit_points, ring_points) if p is not None and len(p)]
        if not pool_parts:
            return None
        from scipy.spatial import cKDTree

        scout = np.asarray(scout_points, dtype=float)
        on_plane = np.zeros(len(scout), dtype=bool)
        for a, b, c in planes:
            residual = np.abs(
                scout[:, 2] - (a * scout[:, 0] + b * scout[:, 1] + c)
            )
            on_plane |= residual <= COVERAGE_EVIDENCE_RESIDUAL_M
        if int(on_plane.sum()) < MIN_ROOF_POINTS:
            return None
        scout_xy = scout[on_plane][:, :2]
        pool_xy = np.vstack(pool_parts)
        accepted = np.zeros(len(scout_xy), dtype=bool)
        frontier_tree = cKDTree(pool_xy)
        pending = np.arange(len(scout_xy))
        while len(pending):
            dist, _ = frontier_tree.query(scout_xy[pending], k=1)
            joined = pending[dist <= RING_EVIDENCE_ADJACENCY_M]
            if not len(joined):
                break
            accepted[joined] = True
            pending = np.array([i for i in pending if not accepted[i]])
            if not len(pending):
                break
            frontier_tree = cKDTree(scout_xy[accepted])
        if int(accepted.sum()) < MIN_ROOF_POINTS:
            return None
        accepted_points = scout[on_plane][accepted]
        # The chain can reach more than one patch (at NW60 it also
        # reaches the neighbour's near-coplanar slope through a
        # canopy bridge in the ring pool). Patches are judged
        # separately: cluster the accepted points by the same
        # adjacency (a sparse on-plane trail through canopy does
        # not survive the density floor), and only a cluster with
        # facet-scale evidence — at least MIN_ROOF_POINTS points
        # and SCOUT_MIN_PATCH_AREA_M2 of hull — may extend the
        # footprint. The neighbour's 28 on-plane points fail the
        # count where the missing section's 134 pass it.
        labels = DBSCAN(
            eps=RING_EVIDENCE_ADJACENCY_M, min_samples=3
        ).fit_predict(accepted_points[:, :2])
        patches: list[Polygon] = []
        kept: list[np.ndarray] = []
        for label in sorted(set(labels.tolist())):
            if label < 0:
                continue
            cluster = accepted_points[labels == label]
            if len(cluster) < MIN_ROOF_POINTS:
                continue
            hull = MultiPoint(
                [tuple(xy) for xy in cluster[:, :2]]
            ).convex_hull
            if hull.geom_type != "Polygon" or hull.is_empty:
                continue
            patch = hull.buffer(0.5)
            if patch.area < SCOUT_MIN_PATCH_AREA_M2:
                continue
            patches.append(patch)
            kept.append(cluster)
        if not patches:
            return None
        accepted_points = np.vstack(kept)
        from shapely.ops import unary_union

        # Bridge: the territory between the footprint and a patch
        # is the truncated section's own ground — the ring points
        # there are what the chain climbed. When the ring buffers
        # overlap (gap ≤ ring) their lens is the bridge; for a
        # wider gap the bridge reaches across from both sides
        # inside the straight corridor between the polygons.
        # Wider unconditioned bridges were tried and rejected on
        # NW60's real tile: the convex-hull span clipped only by
        # the 4 m scout ring annexed an ~45 m² triangle of side
        # yard along the whole east edge (the patch sits at the
        # house's diagonal south-east end), the hull clipped to
        # ring distance of either polygon still wedged ~36 m²
        # along the slanted edges, and the unclipped two-sided
        # reach added ~7 m² of lateral taper over the lens.
        bridges: list[Any] = []
        for patch in patches:
            gap = footprint.distance(patch)
            if gap <= OVERHANG_RING_M:
                # The ring buffers overlap across the whole gap:
                # their lens is the tightest connector.
                bridges.append(
                    footprint.buffer(OVERHANG_RING_M).intersection(
                        patch.buffer(OVERHANG_RING_M)
                    )
                )
                continue
            # Wider gap (the section's first point row is missing,
            # e.g. eave shadow): reach across from both sides, but
            # keep the reach inside the straight corridor so the
            # lateral taper cannot annex the side yards.
            reach = gap + OVERHANG_RING_M
            corridor = unary_union([footprint, patch]).convex_hull
            bridges.append(
                footprint.buffer(OVERHANG_RING_M)
                .intersection(patch.buffer(reach))
                .intersection(corridor)
            )
            bridges.append(
                patch.buffer(OVERHANG_RING_M)
                .intersection(footprint.buffer(reach))
                .intersection(corridor)
            )
        bridge = unary_union(bridges)
        effective = _largest_polygon_part(
            unary_union([footprint, *patches, bridge])
        )
        if effective is None or effective.is_empty:
            return None
        if effective.area <= footprint.area + 0.5:
            return None
        if effective.area > footprint.area * SCOUT_MAX_AREA_RATIO:
            return None
        return effective, accepted_points
    except Exception:  # noqa: BLE001 — scouting must never break a measurement
        return None


def _scout_appendage_planes(
    footprint: Polygon,
    fit_points: np.ndarray,
    ring_points: np.ndarray | None,
    scout_points: np.ndarray | None,
    planes: list[tuple[float, float, float]],
) -> list[tuple[tuple[float, float, float], tuple[float, float]]]:
    """Detect near-flat appendage planes in the out-of-footprint
    pools (see the SCOUT_APPENDAGE_* constants comment). Returns a
    deterministically ordered list of (a, b, c) planes — sorted by
    descending cluster size, then by the rounded plane coefficients
    — or an empty list. Every step is order-stable (fixed input
    order, DBSCAN, an SVD plane fit with a normalized normal sign);
    nothing here samples or iterates an unordered set.

    A candidate surface must pass every bar:
    - its ring+scout points are unexplained by every fitted plane
      (residual > COVERAGE_EVIDENCE_RESIDUAL_M) and chain back to
      the fit pool in steps of at most RING_EVIDENCE_ADJACENCY_M;
    - a DBSCAN cluster of at least
      SCOUT_APPENDAGE_MIN_CLUSTER_POINTS of those points fits a
      total-least-squares plane with gradient at most
      SCOUT_APPENDAGE_MAX_GRADIENT and at least
      SCOUT_APPENDAGE_MIN_INLIER_SHARE of its points within the
      evidence residual of that plane (a canopy cluster fits no
      such plane);
    - the same plane is supported INSIDE the footprint by at
      least SCOUT_APPENDAGE_MIN_INTERIOR_POINTS fit points the
      fitted planes do not explain, and those points are at
      least SCOUT_APPENDAGE_MIN_SUPPORT_SHARE of all in-footprint
      fit points (the appendage's in-footprint sliver; a
      neighbour's roof, however coplanar, has none, and a minor
      surface's trace is not a sliver).

    Returns (plane, interior_support_centroid_xy) pairs.
    """
    try:
        if scout_points is None or not len(scout_points):
            return []
        if fit_points is None or not len(fit_points):
            return []
        out_parts = [
            p
            for p in (ring_points, scout_points)
            if p is not None and len(p)
        ]
        if not out_parts:
            return []
        out_pool = np.vstack(out_parts)

        def _residuals(points: np.ndarray, plane) -> np.ndarray:
            a, b, c = plane
            return np.abs(points[:, 2] - (a * points[:, 0] + b * points[:, 1] + c))

        unexplained = np.ones(len(out_pool), dtype=bool)
        for plane in planes:
            unexplained &= _residuals(out_pool, plane) > COVERAGE_EVIDENCE_RESIDUAL_M
        candidates = out_pool[unexplained]
        if len(candidates) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
            return []
        from scipy.spatial import cKDTree

        accepted = np.zeros(len(candidates), dtype=bool)
        frontier_tree = cKDTree(fit_points[:, :2])
        pending = np.arange(len(candidates))
        while len(pending):
            dist, _ = frontier_tree.query(candidates[pending][:, :2], k=1)
            joined = pending[dist <= RING_EVIDENCE_ADJACENCY_M]
            if not len(joined):
                break
            accepted[joined] = True
            pending = np.array([i for i in pending if not accepted[i]])
            if not len(pending):
                break
            frontier_tree = cKDTree(candidates[accepted][:, :2])
        chained = candidates[accepted]
        if len(chained) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
            return []
        labels = DBSCAN(
            eps=RING_EVIDENCE_ADJACENCY_M, min_samples=3
        ).fit_predict(chained[:, :2])
        inside_fit = fit_points[
            contains_xy(footprint, fit_points[:, 0], fit_points[:, 1])
        ]
        found: list[tuple[int, tuple[float, float, float]]] = []
        for label in sorted(set(labels.tolist())):
            if label < 0:
                continue
            cluster = chained[labels == label]
            if len(cluster) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
                continue
            centroid = cluster.mean(axis=0)
            _u, _s, vt = np.linalg.svd(cluster - centroid, full_matrices=False)
            normal = vt[2]
            if normal[2] < 0:
                normal = -normal
            if abs(normal[2]) < 1e-9:
                continue
            a = float(-normal[0] / normal[2])
            b = float(-normal[1] / normal[2])
            if math.hypot(a, b) > SCOUT_APPENDAGE_MAX_GRADIENT:
                continue
            c = float(centroid[2] - a * centroid[0] - b * centroid[1])
            plane = (a, b, c)
            residuals = _residuals(cluster, plane)
            if float((residuals <= COVERAGE_EVIDENCE_RESIDUAL_M).mean()) < (
                SCOUT_APPENDAGE_MIN_INLIER_SHARE
            ):
                continue
            if len(inside_fit) < SCOUT_APPENDAGE_MIN_INTERIOR_POINTS:
                continue
            support = _residuals(inside_fit, plane) <= COVERAGE_EVIDENCE_RESIDUAL_M
            for fitted_plane in planes:
                support &= (
                    _residuals(inside_fit, fitted_plane)
                    > COVERAGE_EVIDENCE_RESIDUAL_M
                )
            if int(support.sum()) < SCOUT_APPENDAGE_MIN_INTERIOR_POINTS:
                continue
            if int(support.sum()) < (
                SCOUT_APPENDAGE_MIN_SUPPORT_SHARE * len(inside_fit)
            ):
                continue
            support_centroid = inside_fit[support][:, :2].mean(axis=0)
            found.append(
                (
                    len(cluster),
                    plane,
                    (float(support_centroid[0]), float(support_centroid[1])),
                )
            )
        found.sort(
            key=lambda item: (
                -item[0],
                round(item[1][0], 6),
                round(item[1][1], 6),
                round(item[1][2], 6),
            )
        )
        return [(plane, centroid) for _n, plane, centroid in found]
    except Exception:  # noqa: BLE001 — appendage scouting must never break a measurement
        return []


def _appendage_footprint_extension(
    footprint: Polygon,
    fit_points: np.ndarray,
    ring_points: np.ndarray | None,
    scout_points: np.ndarray | None,
    plane: tuple[float, float, float],
    support_centroid: tuple[float, float],
) -> tuple[Polygon, np.ndarray] | None:
    """Extend a truncated footprint over ONE appendage plane's
    territory (the companion to _scout_footprint_extension for
    the planes _scout_appendage_planes detects). The general
    extension's patch bar (MIN_ROOF_POINTS points in one DBSCAN
    cluster) is calibrated for fitted-plane patches; an
    appendage's returns can be sparser — SW302's cover measures
    70 points in its far cluster against the bar's 80 — so this
    path counts a cluster at SCOUT_APPENDAGE_MIN_CLUSTER_POINTS,
    which is safe here because the plane itself already passed
    the appendage bars (planarity, near-flat gradient, and
    in-footprint sliver support no canopy trail or neighbour
    roof has). Two further guards mirror the general path: a
    patch must sit on the SAME SIDE of the footprint as the
    plane's interior support (the vector from the footprint
    centroid to the patch centroid must align with the vector
    to the support centroid — a coplanar surface across the
    house, e.g. a neighbour's flat roof the plane's extrapolation
    happens to touch, is refused), and the extended footprint
    may not exceed SCOUT_MAX_AREA_RATIO times the selected
    footprint. Bridging follows the general path's construction.
    Deterministic throughout: fixed input order, DBSCAN, sorted
    cluster iteration."""
    try:
        out_parts = [
            p
            for p in (ring_points, scout_points)
            if p is not None and len(p)
        ]
        if not out_parts:
            return None
        out_pool = np.vstack(out_parts)
        a, b, c = plane
        on_plane = (
            np.abs(out_pool[:, 2] - (a * out_pool[:, 0] + b * out_pool[:, 1] + c))
            <= COVERAGE_EVIDENCE_RESIDUAL_M
        )
        if int(on_plane.sum()) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
            return None
        candidates = out_pool[on_plane]
        from scipy.spatial import cKDTree

        pool_parts = [
            p[:, :2]
            for p in (fit_points, ring_points)
            if p is not None and len(p)
        ]
        if not pool_parts:
            return None
        pool_xy = np.vstack(pool_parts)
        accepted = np.zeros(len(candidates), dtype=bool)
        frontier_tree = cKDTree(pool_xy)
        pending = np.arange(len(candidates))
        while len(pending):
            dist, _ = frontier_tree.query(candidates[pending][:, :2], k=1)
            joined = pending[dist <= RING_EVIDENCE_ADJACENCY_M]
            if not len(joined):
                break
            accepted[joined] = True
            pending = np.array([i for i in pending if not accepted[i]])
            if not len(pending):
                break
            frontier_tree = cKDTree(candidates[accepted][:, :2])
        if int(accepted.sum()) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
            return None
        accepted_points = candidates[accepted]
        labels = DBSCAN(
            eps=RING_EVIDENCE_ADJACENCY_M, min_samples=3
        ).fit_predict(accepted_points[:, :2])
        fp_centroid = np.array(footprint.centroid.coords[0], dtype=float)
        support_vec = np.array(support_centroid, dtype=float) - fp_centroid
        patches: list[Polygon] = []
        kept: list[np.ndarray] = []
        for label in sorted(set(labels.tolist())):
            if label < 0:
                continue
            cluster = accepted_points[labels == label]
            if len(cluster) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
                continue
            hull = MultiPoint(
                [tuple(xy) for xy in cluster[:, :2]]
            ).convex_hull
            if hull.geom_type != "Polygon" or hull.is_empty:
                continue
            patch = hull.buffer(0.5)
            if patch.area < SCOUT_MIN_PATCH_AREA_M2:
                continue
            patch_vec = (
                np.array(patch.centroid.coords[0], dtype=float) - fp_centroid
            )
            if float(np.dot(patch_vec, support_vec)) <= 0:
                continue
            patches.append(patch)
            kept.append(cluster)
        if not patches:
            return None
        accepted_points = np.vstack(kept)
        from shapely.ops import unary_union

        bridges: list[Any] = []
        for patch in patches:
            gap = footprint.distance(patch)
            if gap <= OVERHANG_RING_M:
                bridges.append(
                    footprint.buffer(OVERHANG_RING_M).intersection(
                        patch.buffer(OVERHANG_RING_M)
                    )
                )
                continue
            reach = gap + OVERHANG_RING_M
            corridor = unary_union([footprint, patch]).convex_hull
            bridges.append(
                footprint.buffer(OVERHANG_RING_M)
                .intersection(patch.buffer(reach))
                .intersection(corridor)
            )
            bridges.append(
                patch.buffer(OVERHANG_RING_M)
                .intersection(footprint.buffer(reach))
                .intersection(corridor)
            )
        bridge = unary_union(bridges)
        effective = _largest_polygon_part(
            unary_union([footprint, *patches, bridge])
        )
        if effective is None or effective.is_empty:
            return None
        if effective.area <= footprint.area + 0.5:
            return None
        if effective.area > footprint.area * SCOUT_MAX_AREA_RATIO:
            return None
        return effective, accepted_points
    except Exception:  # noqa: BLE001 — appendage extension must never break a measurement
        return None


def _facet_plane_matches(
    facet: dict[str, Any],
    plane: tuple[float, float, float],
    to_local: Any,
) -> bool:
    """True when the facet's own fitted plane IS `plane`: gradient
    direction within MERGE_NORMAL_ANGLE_DEG and the two planes'
    height offset at the facet ring's centroid within 0.30 m. The
    identity test for the appendage sliver — the facet the fitter
    (or the partition's discovery) built on the scouted appendage
    plane — shared by _apply_appendage_growth (which facet record
    the grown territory replaces) and the scope tagger's appendage
    marking (whose house junction is read from that plane's
    evidence; see _tag_detachable_sections)."""
    a, b, c = plane
    model = facet.get("plane_model") or {}
    coeffs = model.get("z_equals_ax_plus_by_plus_c")
    if not coeffs:
        return False
    da, db, dc = (float(v) for v in coeffs)
    gi, gj = math.hypot(da, db), math.hypot(a, b)
    if gi > 1e-9 and gj > 1e-9:
        cosang = (da * a + db * b) / (gi * gj)
        if cosang < math.cos(math.radians(MERGE_NORMAL_ANGLE_DEG)):
            return False
    ring = facet.get("boundary_latlon") or []
    if len(ring) < 3:
        return False
    local_ring = [
        to_local.transform(float(p[1]), float(p[0])) for p in ring
    ]
    cen = Polygon(local_ring).centroid
    offset = abs(
        (a * cen.x + b * cen.y + c) - (da * cen.x + db * cen.y + dc)
    )
    return offset <= 0.30


def _appendage_growth_parts(
    combined_points: np.ndarray,
    effective: Polygon,
    fitted_planes: list[tuple[float, float, float]],
    fitted_polygons: list[Polygon],
    plane: tuple[float, float, float],
) -> list[tuple[Polygon, float, np.ndarray]]:
    """Territory parts for a truncated appendage facet, measured on
    the appendage plane's own evidence (round 5, item 2).

    Round 4 grew SW302's cover by extending the footprint and
    REFITTING THE WHOLE ROOF on it: the cover landed (475.4 sq ft
    against the pro's 462), but the refit's global re-segmentation
    moved the main house with it (facet-1 +119.1 sq ft, the two
    gable-end facets merged; main 1,898.4 -> 1,943.9 against a pro
    main of 1,736). The main house was already measured correctly;
    only the cover's territory was missing. This helper measures
    that territory without touching the main fit:

    - support = combined-pool points lying on the appendage plane
      (within the evidence residual) that NO fitted plane explains,
      inside the extended footprint (+ the fitter's own 0.75 m
      clip). The unexplained test is what bounds the surface: the
      plane's extension passes under the whole house at mid-height,
      and the points the sloped planes explain are theirs.
    - the support's convex hull, clipped to the extended
      footprint, minus the fitted facets' own polygons (their
      hulls are their measured claim; what remains is the ground
      the cover owns that no fitted facet claimed).

    Measured at SW302 on the round-4 evidence: hull ∩ effective
    minus the fitted hulls = 449.6 sq ft plan in two parts
    (347.8 + 99.3) against the pro's 462 — where the naive
    on-plane hull alone spans 2,198. Returns [(part polygon,
    surface sq ft, support points inside the part)], largest
    first, parts below MIN_FACET_AREA_SQFT dropped. Deterministic:
    fixed input order, no sampling, no set iteration.
    """
    try:
        if combined_points is None or not len(combined_points):
            return []
        a, b, c = plane
        pts = combined_points
        resid = np.abs(pts[:, 2] - (a * pts[:, 0] + b * pts[:, 1] + c))
        mask = resid <= COVERAGE_EVIDENCE_RESIDUAL_M
        mask &= contains_xy(
            effective.buffer(0.75), pts[:, 0], pts[:, 1]
        )
        for fa, fb, fc in fitted_planes:
            mask &= (
                np.abs(pts[:, 2] - (fa * pts[:, 0] + fb * pts[:, 1] + fc))
                > COVERAGE_EVIDENCE_RESIDUAL_M
            )
        support = pts[mask]
        if len(support) < SCOUT_APPENDAGE_MIN_CLUSTER_POINTS:
            return []
        hull = MultiPoint(support[:, :2]).convex_hull
        if hull.geom_type != "Polygon" or hull.is_empty:
            return []
        grown = hull.intersection(effective)
        if fitted_polygons:
            from shapely.ops import unary_union

            grown = grown.difference(unary_union(fitted_polygons))
        cos_pitch = max(math.cos(math.atan(math.hypot(a, b))), 1e-6)
        parts: list[tuple[Polygon, float, np.ndarray]] = []
        for part in _polygon_parts(grown):
            if part.is_empty:
                continue
            surface = float(part.area) / cos_pitch * _SQFT_PER_SQM
            if surface < MIN_FACET_AREA_SQFT:
                continue
            inside = contains_xy(part, support[:, 0], support[:, 1])
            parts.append((part, surface, support[inside]))
        parts.sort(key=lambda item: -item[1])
        return parts
    except Exception:  # noqa: BLE001 — growth must never break a measurement
        return []


def _apply_appendage_growth(
    all_facets: list[dict[str, Any]],
    n_fitted_facets: int,
    drawing_polygons: list[Polygon],
    growth_parts: list[tuple[Polygon, float, np.ndarray]],
    plane: tuple[float, float, float],
    to_local: Any,
    from_local: Any,
    shift_xy: tuple[float, float] = (0.0, 0.0),
) -> bool:
    """Swap a truncated appendage's sliver facet record for the
    grown territory parts (round 5, item 2; see
    _appendage_growth_parts). Runs at the end of
    _facets_from_local_points, after the drawing veto, on a
    drawing that did NOT ship — SW302's partition accepts its
    tiling and the veto is what keeps it home, so the ship
    decision is only final there. The main facets' records keep
    their areas exactly, except a territory carve: the part of
    the grown region the tiling had assigned to fitted facets is
    subtracted from those facets' areas, so the ground is
    counted once, under the cover. The appended facet record
    whose plane matches the appendage plane (the sliver) is
    replaced in place by the first grown part — same list
    position, so the seam classes computed for it stay aligned —
    and further parts are appended as records of the same plane
    (the scope tagger groups adjoining near-flat facets into one
    cover component). Both area fields move together: on the
    not-ready path the payload reads area_sqft, which the veto
    restored from area_sqft_fitted. Returns True when the facet
    list changed."""
    try:
        a, b, c = plane
        appended = list(range(n_fitted_facets, len(all_facets)))
        if not appended or not growth_parts:
            return False

        def _matches(index: int) -> bool:
            return _facet_plane_matches(
                all_facets[index], plane, to_local
            )

        matched = [i for i in appended if _matches(i)]
        template_index = matched[0] if matched else appended[0]

        def _fill(facet: dict[str, Any], part, surface, part_points):
            if len(part_points):
                residuals = np.abs(
                    part_points[:, 2]
                    - (a * part_points[:, 0] + b * part_points[:, 1] + c)
                )
                rmse = float(np.sqrt(np.mean(np.square(residuals))))
            else:
                rmse = 0.0
            facet["point_count"] = int(len(part_points))
            facet["fit_rmse_m"] = round(rmse, 4)
            facet["pitch_degrees"] = round(
                math.degrees(math.atan(math.hypot(a, b))), 2
            )
            facet["pitch_rise_per_12"] = round(math.hypot(a, b) * 12.0, 2)
            facet["azimuth_degrees"] = round(
                (math.degrees(math.atan2(-a, -b)) + 360.0) % 360.0, 1
            )
            facet["plane_model"] = {
                "z_equals_ax_plus_by_plus_c": [a, b, c]
            }
            facet["area_sqft"] = round(float(surface), 1)
            facet["area_sqft_fitted"] = round(float(surface), 1)
            facet["squares"] = round(float(surface) / 100.0, 3)
            ring = []
            dx, dy = shift_xy
            for x, y in part.exterior.coords:
                sx, sy = float(x) + dx, float(y) + dy
                lon, lat = from_local.transform(sx, sy)
                ring.append([
                    round(float(lat), 7),
                    round(float(lon), 7),
                    round(a * sx + b * sy + c, 3),
                ])
            facet["boundary_latlon"] = ring

        changed = False
        for k, (part, surface, part_points) in enumerate(growth_parts):
            if k == 0 and matched:
                _fill(all_facets[matched[0]], part, surface, part_points)
            else:
                record = dict(all_facets[template_index])
                record["id"] = "facet-disc"
                _fill(record, part, surface, part_points)
                all_facets.append(record)
            changed = True
        if not changed:
            return False
        # Territory carve (see docstring).
        from shapely.ops import unary_union

        grown_union = unary_union([part for part, _s, _p in growth_parts])
        for index in range(min(n_fitted_facets, len(drawing_polygons))):
            tile = drawing_polygons[index]
            if tile is None or tile.is_empty:
                continue
            overlap = tile.intersection(grown_union)
            if overlap.is_empty or overlap.area <= 1e-6:
                continue
            facet = all_facets[index]
            cos_pitch = max(
                math.cos(math.radians(float(facet["pitch_degrees"]))), 1e-6
            )
            moved = float(overlap.area) / cos_pitch * _SQFT_PER_SQM
            for key in ("area_sqft", "area_sqft_fitted"):
                facet[key] = round(
                    max(float(facet[key]) - moved, 0.0), 1
                )
            facet["squares"] = round(float(facet["area_sqft"]) / 100.0, 3)
        return True
    except Exception:  # noqa: BLE001 — growth must never break a measurement
        return False


def _point_cloud_outline(
    base_outline: Polygon,
    base_partition: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    points: np.ndarray,
) -> tuple[Polygon, Polygon]:
    """Phase 5h: grow the drawing outline to the roof edge the
    point cloud measures. Returns (outline, strip) — the base
    outline and an empty strip whenever the evidence or the
    geometry gives any doubt, so the caller degrades to the
    pre-5h outline rather than to no drawing.

    Method (see the OUTLINE_SUPPORT_* constants): sample the base
    outline every OUTLINE_SAMPLE_STEP_M; each sample's owner is
    the hull partition's facet inside the line (the same probe
    the perimeter totals use); the sample's extent is the 90th
    percentile of the outward distances of pool points lying on
    the owner's plane within tolerance in a corridor ±0.75 m
    along the edge and up to 2 m out, counted only with at least
    OUTLINE_SUPPORT_MIN_POINTS supporters and some supporter
    within OUTLINE_SUPPORT_INNER_M of the line. Supporters must
    additionally chain back to the line in steps of at most
    RING_EVIDENCE_ADJACENCY_M (see _chained_supporter_mask): the
    Phase 5h percentile over the raw corridor population could
    not distinguish a detached surface lying on the owner's exact
    plane beyond a point-free gap from this roof's own overhang,
    and such a cluster — denser in the corridor than the thin
    interior slice — dragged the extent out to itself. The chain
    is gap-tolerant (flight-line stripes gap by less than the
    adjacency step), unlike the no-gap chain Phase 5h rejected
    (results-phase5h/summary.md §3); a coplanar surface that
    actually TOUCHES this roof's surface stays indistinguishable,
    as before.
    Each ring segment's shift is the median of its samples'
    extents (unsupported samples count 0), gated on the
    supported share, capped at OVERHANG_RING_M; under-sampled
    segments inherit their neighbours' length-weighted mean.
    The grown ring is rebuilt from the shifted edge lines
    (mitre intersections, bounded), and must be valid, must
    cover the base outline, and must not grow the area by more
    than the perimeter times the cap — any failure returns the
    base outline unchanged."""
    empty = Polygon()
    try:
        if (
            points is None
            or len(points) == 0
            or base_outline.is_empty
            or base_outline.geom_type != "Polygon"
        ):
            return base_outline, empty
        ring = list(base_outline.exterior.coords)
        if len(ring) < 4:
            return base_outline, empty
        n_seg = len(ring) - 1
        seg_lens = [
            math.hypot(x1 - x0, y1 - y0)
            for (x0, y0), (x1, y1) in zip(ring, ring[1:])
        ]
        if any(length <= 1e-9 for length in seg_lens):
            return base_outline, empty
        seg_start = np.concatenate([[0.0], np.cumsum(seg_lens)])
        line = base_outline.boundary
        total = float(line.length)
        pts_xy = points[:, :2]
        pts_z = points[:, 2]
        extents: dict[int, list[float]] = {}
        supported: dict[int, int] = {}
        step = OUTLINE_SAMPLE_STEP_M
        d = step / 2.0
        while d < total:
            seg = int(np.searchsorted(seg_start, d, side="right") - 1)
            seg = min(max(seg, 0), n_seg - 1)
            extents.setdefault(seg, []).append(0.0)
            mid = line.interpolate(d)
            ahead = line.interpolate(min(d + 0.05, total))
            behind = line.interpolate(max(d - 0.05, 0.0))
            ux, uy = ahead.x - behind.x, ahead.y - behind.y
            norm = math.hypot(ux, uy)
            if norm <= 1e-9:
                d += step
                continue
            ux, uy = ux / norm, uy / norm
            probe = _outline_interior_probe(base_outline, line, d)
            owner = _tiling_side_label(probe, base_partition)
            if owner < 0 or owner >= len(plane_models):
                d += step
                continue
            a, b, c = plane_models[owner]
            nx, ny = _outward_normal(base_outline, mid.x, mid.y, ux, uy)
            rel = pts_xy - np.array([mid.x, mid.y])
            along = rel @ np.array([ux, uy])
            perp = rel @ np.array([nx, ny])
            plane_z = a * pts_xy[:, 0] + b * pts_xy[:, 1] + c
            mask = (
                (np.abs(along) <= 0.75)
                & (perp >= -0.5)
                & (perp <= 2.0)
                & (np.abs(pts_z - plane_z) <= OUTLINE_SUPPORT_TOL_M)
            )
            sup = perp[mask]
            if (
                len(sup) >= OUTLINE_SUPPORT_MIN_POINTS
                and float(sup.min()) <= OUTLINE_SUPPORT_INNER_M
            ):
                # Only supporters chained to the line count (see
                # _chained_supporter_mask): the percentile over the
                # raw corridor population let a detached coplanar
                # surface beyond a point-free gap — denser in the
                # corridor than the thin interior slice — drag the
                # extent, and the whole segment with it, out to
                # itself (up to the ring cap).
                chained = _chained_supporter_mask(pts_xy[mask], sup)
                if chained.any():
                    extent = min(
                        float(np.percentile(sup[chained], 90)),
                        OVERHANG_RING_M,
                    )
                    extents[seg][-1] = extent
                    supported[seg] = supported.get(seg, 0) + 1
            d += step
        offsets: dict[int, float] = {}
        for seg, values in extents.items():
            share = supported.get(seg, 0) / max(len(values), 1)
            median = float(np.median(values))
            if share >= OUTLINE_SUPPORT_SHARE and median >= OUTLINE_MIN_OFFSET_M:
                offsets[seg] = median
        # Under-sampled segments (too short to carry their own
        # evidence) inherit the length-weighted mean of their
        # neighbours' shifts — a corner detail follows the edges
        # it joins rather than a handful of samples.
        for seg in range(n_seg):
            if seg in offsets or len(extents.get(seg, [])) >= 3:
                continue
            neigh = []
            for other in ((seg - 1) % n_seg, (seg + 1) % n_seg):
                if other in offsets:
                    neigh.append((offsets[other], seg_lens[other]))
            if neigh:
                offsets[seg] = sum(v * w for v, w in neigh) / sum(
                    w for _v, w in neigh
                )
        if not offsets:
            return base_outline, empty
        # Rebuild the ring from the shifted edge lines.
        edge_u: list[tuple[float, float]] = []
        edge_q: list[tuple[float, float]] = []
        for seg in range(n_seg):
            (x0, y0), (x1, y1) = ring[seg], ring[seg + 1]
            span = seg_lens[seg]
            ux, uy = (x1 - x0) / span, (y1 - y0) / span
            mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
            nx, ny = _outward_normal(base_outline, mx, my, ux, uy)
            off = offsets.get(seg, 0.0)
            edge_u.append((ux, uy))
            edge_q.append((x0 + nx * off, y0 + ny * off))
        vertices: list[tuple[float, float]] = []
        for seg in range(n_seg):
            prev = (seg - 1) % n_seg
            vx, vy = ring[seg]
            ux1, uy1 = edge_u[prev]
            qx1, qy1 = edge_q[prev]
            ux2, uy2 = edge_u[seg]
            qx2, qy2 = edge_q[seg]
            cross = ux1 * uy2 - uy1 * ux2
            point = None
            if abs(cross) > 1e-9:
                t = (
                    (qx2 - qx1) * uy2 - (qy2 - qy1) * ux2
                ) / cross
                cand = (qx1 + t * ux1, qy1 + t * uy1)
                bound = (
                    2.5 * max(offsets.get(prev, 0.0), offsets.get(seg, 0.0))
                    + 0.25
                )
                if math.hypot(cand[0] - vx, cand[1] - vy) <= bound:
                    point = cand
            if point is None:
                point = (qx2, qy2)
            vertices.append(point)
        grown = Polygon(vertices + [vertices[0]])
        if not grown.is_valid or grown.is_empty:
            return base_outline, empty
        if base_outline.difference(grown).area > 0.001 * base_outline.area:
            return base_outline, empty
        strip = grown.difference(base_outline)
        if strip.is_empty or strip.area < 0.05:
            return base_outline, empty
        if strip.area > total * OVERHANG_RING_M * 1.15:
            return base_outline, empty
        return grown, strip
    except Exception:  # noqa: BLE001 — the outline must never break a drawing
        return base_outline, empty


def _outline_edge_support_review(
    outline: Polygon,
    partition: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    points: np.ndarray | None,
) -> dict[str, Any] | None:
    """Flag outline stretches the LiDAR edge does not support.

    The shipped outline has two sources — the base outline (the
    county footprint, or a wall provider's area-matched uniform
    buffer) and the point-cloud growth — and the buffer source in
    particular places every edge by AREA, not by edge evidence: it
    puts the same offset along an edge whose points end at the
    wall as along one whose points run past it. This audit
    re-measures each outline segment with the growth's own
    evidence standard: sample the segment every
    OUTLINE_SAMPLE_STEP_M; a sample is evidenced when at least
    OUTLINE_SUPPORT_MIN_POINTS points lie on the fronting facet's
    plane within tolerance in its corridor, and its supported
    extent is the farthest CHAINED supporter (see
    _chained_supporter_mask). A segment is flagged when at least
    OUTLINE_EDGE_AUDIT_SHARE of its samples are evidenced and
    their median extent falls short of the line by more than
    OUTLINE_EDGE_AUDIT_TOL_M. Returns a review dict for the
    drawing_quality block, or None when no segment is flagged.

    The audit never moves geometry. Applying the correction
    through the only available re-tiling path was measured on
    Ave148 to scramble the shipped seam graph (valley total
    45.7 -> 132.5 ft on a -1.2 m2 outline pull): the re-tiled
    partition is not the surgery path's partition, so a small
    outline correction re-draws every seam. Like
    _footprint_coverage_review, the audit therefore reports the
    overshoot for review and the drawing stands. Unevidenced
    segments are never flagged — no evidence, no claim. Any doubt
    returns None."""
    try:
        if (
            points is None
            or len(points) == 0
            or outline.is_empty
            or outline.geom_type != "Polygon"
        ):
            return None
        ring = list(outline.exterior.coords)
        if len(ring) < 4:
            return None
        n_seg = len(ring) - 1
        seg_lens = [
            math.hypot(x1 - x0, y1 - y0)
            for (x0, y0), (x1, y1) in zip(ring, ring[1:])
        ]
        if any(length <= 1e-9 for length in seg_lens):
            return None
        seg_start = np.concatenate([[0.0], np.cumsum(seg_lens)])
        line = outline.boundary
        total = float(line.length)
        pts_xy = points[:, :2]
        pts_z = points[:, 2]
        seg_samples: dict[int, int] = {}
        seg_extents: dict[int, list[float]] = {}
        step = OUTLINE_SAMPLE_STEP_M
        d = step / 2.0
        while d < total:
            seg = int(np.searchsorted(seg_start, d, side="right") - 1)
            seg = min(max(seg, 0), n_seg - 1)
            seg_samples[seg] = seg_samples.get(seg, 0) + 1
            mid = line.interpolate(d)
            ahead = line.interpolate(min(d + 0.05, total))
            behind = line.interpolate(max(d - 0.05, 0.0))
            ux, uy = ahead.x - behind.x, ahead.y - behind.y
            norm = math.hypot(ux, uy)
            if norm <= 1e-9:
                d += step
                continue
            ux, uy = ux / norm, uy / norm
            probe = _outline_interior_probe(outline, line, d)
            owner = _tiling_side_label(probe, partition)
            if owner < 0 or owner >= len(plane_models):
                d += step
                continue
            a, b, c = plane_models[owner]
            nx, ny = _outward_normal(outline, mid.x, mid.y, ux, uy)
            rel = pts_xy - np.array([mid.x, mid.y])
            along = rel @ np.array([ux, uy])
            perp = rel @ np.array([nx, ny])
            plane_z = a * pts_xy[:, 0] + b * pts_xy[:, 1] + c
            mask = (
                (np.abs(along) <= 0.75)
                & (perp >= -1.5)
                & (perp <= 1.0)
                & (np.abs(pts_z - plane_z) <= OUTLINE_SUPPORT_TOL_M)
            )
            sup = perp[mask]
            if len(sup) >= OUTLINE_SUPPORT_MIN_POINTS:
                chained = _chained_supporter_mask(pts_xy[mask], sup)
                if chained.any():
                    seg_extents.setdefault(seg, []).append(
                        float(sup[chained].max())
                    )
            d += step
        flagged: list[tuple[int, float]] = []
        for seg, supported_values in seg_extents.items():
            if seg_samples.get(seg, 0) < 3:
                continue
            share = len(supported_values) / max(seg_samples[seg], 1)
            if share < OUTLINE_EDGE_AUDIT_SHARE:
                continue
            median = float(np.median(supported_values))
            if median < -OUTLINE_EDGE_AUDIT_TOL_M:
                flagged.append((seg, -median))
        if not flagged:
            return None
        unsupported_m = sum(seg_lens[seg] for seg, _s in flagged)
        worst_m = max(shortfall for _seg, shortfall in flagged)
        return {
            "segments_flagged": len(flagged),
            "unsupported_length_m": round(unsupported_m, 1),
            "max_shortfall_m": round(worst_m, 2),
            "reason": (
                "Part of the drawn outline runs ahead of the "
                "LiDAR-supported roof edge: "
                f"{len(flagged)} outline segment(s) totalling "
                f"{unsupported_m:.0f} m have chained on-plane "
                f"support ending a median of up to {worst_m:.1f} m "
                "inside the line, beyond the band where real eave "
                "returns stop short of the edge — the outline "
                "source (a wall outline placed by area, or a "
                "growth runaway) may overshoot the real edge "
                "there. Flagged for outline review; the drawing "
                "was not moved on this evidence alone."
            ),
        }
    except Exception:  # noqa: BLE001 — the audit must never break a drawing
        return None


def _grown_partition(
    base_partition: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    points: np.ndarray,
    outline: Polygon,
    strip: Polygon,
) -> list[Polygon] | None:
    """Tile the GROWN outline for the Phase 5h outline policy:
    the base partition's regions (which tile the base outline)
    extended into the growth strip by point-cloud evidence. The
    strip is one connected band around the house, so the hull
    partition's gap rule (a whole gap piece to the facet it
    borders longest) would hand the entire band to the largest
    facet and redraw every other facet's frontage — measured on
    Annel, whose main slope took 84% of the outline and lengthened
    a hull-trace seam by 27.6 ft. Instead the strip's cells are
    labelled by the same DSM-residual evidence the Phase 4
    labelling uses (each cell to the fitted plane that explains
    its height; unexplained cells completed from their nearest
    labelled neighbour), and each facet's region is unioned with
    its own strip claim. Returns None on any doubt — the caller
    falls back to the plain hull partition of the grown outline."""
    try:
        grid = _DsmGrid(points, outline)
        labels, _best = _lab_label_grid(plane_models, grid)
        xs, ys = grid.centres()
        # Cells whose centres fall in the strip, widened by most
        # of a cell: a cell whose square cuts the strip's outer
        # edge but whose centre sits just outside it still carries
        # the strip's evidence, and the claim is intersected with
        # the true strip below, so the widening cannot annex
        # territory — it only closes sub-cell coverage gaps.
        in_strip = contains_xy(strip.buffer(grid.cell * 0.75), xs, ys)
        strip_labels = np.where(in_strip, labels, -1)
        completed = _lab_complete_labels(strip_labels, grid)
        claims = _lab_polygonize(
            completed, grid, outline, len(plane_models)
        )
        grown: list[Polygon] = []
        from shapely.ops import unary_union

        for region, claim in zip(base_partition, claims):
            claim = claim.intersection(strip)
            if claim.is_empty:
                grown.append(region)
                continue
            merged = _largest_polygon_part(unary_union([region, claim]))
            grown.append(merged if merged is not None else region)
        # Any residual the raster claims leave (sub-cell fringes
        # along the grown edge) goes to the region it borders
        # longest — the hull partition's own gap rule, safe here
        # because a fringe piece borders exactly one facet's
        # frontage. The caller's tiling check verifies the result.
        covered = unary_union([p for p in grown if not p.is_empty])
        gap = outline.difference(covered)
        pieces = sorted(_polygon_parts(gap), key=lambda part: -part.area)
        for piece in pieces:
            best_index, best_contact = -1, 0.0
            for index, region in enumerate(grown):
                if region.is_empty:
                    continue
                contact = piece.intersection(region.buffer(0.02)).area / 0.02
                if contact > best_contact:
                    best_contact, best_index = contact, index
            if best_index < 0:
                continue
            merged = _largest_polygon_part(
                unary_union([grown[best_index], piece])
            )
            if merged is not None:
                grown[best_index] = merged
        return grown
    except Exception:  # noqa: BLE001 — fall back to the hull partition
        return None


def _regrown_labelled_attempt(
    fitted_polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    facet_areas_sqft: list[float],
    points: np.ndarray | None,
    base_outline: Polygon,
    outline: Polygon,
    lab_result: list[Polygon],
    extension: dict[str, Any],
    hull_divergent: float,
    lab_divergent: float,
) -> tuple[list[Polygon], dict[str, float], dict[str, Any], float, dict[str, Any]] | None:
    """Re-run outline growth with the discovered facets' planes.

    The Phase 5h growth (`_point_cloud_outline`) runs inside
    `_drawing_partition` BEFORE the Phase 4 labelling discovers any
    new facet, so it measures every outline chain against the fitted
    facets' planes only. A chain fronted by a surface the fitter
    never fitted — the type specimen is 2602 W 71st Pl's patio
    cover: the fitter finds the two pitched facets, the flat cover
    facet is discovered by the labelling, and along the cover's
    8.36 m south chain the pitched owner plane supports 0 of 33
    samples, so the chain keeps offset 0 while the cover's own
    plane supports 33 of 33 samples at a median extent of
    0.40 m — the drawn south outline stops that far short of the
    point-supported roof edge (recorded under-read 0.38–0.50 m).

    Once a labelled attempt is accepted, retry the growth with the
    full plane set (fitted + discovered): clip the accepted regions
    to the base outline for the growth's partition, grow, and if a
    new strip appears beyond the current outline, re-run the
    labelled attempt on the grown outline. The retry ships only
    when it discovers the same facet set, stays no more divergent
    than the attempt it replaces, and tiles disjointly — any doubt
    returns None and the already-accepted drawing stands.
    """
    try:
        discovered = extension.get("discovered") or []
        if (
            not discovered
            or points is None
            or not OUTLINE_POLICY_CLOUD
            or int((extension.get("stats") or {}).get("curved", 0)) > 0
            or len(lab_result) != len(plane_models) + len(discovered)
        ):
            return None
        full_planes = list(plane_models) + [
            tuple(desc["plane"]) for desc in discovered
        ]
        # The accepted regions tile the current outline, which
        # covers the base outline, so they serve as the growth's
        # partition directly: the interior probe always lands in
        # the region that truly fronts the chain (a discovered
        # facet included). Clipping them to the base outline and
        # re-tiling the first growth strip by raster evidence was
        # tried and rejected — it redrew the accepted seams in
        # that strip (2602's cover seam jagged, cover_junction
        # 28.9 → 43.5 lf).
        grown, _strip = _point_cloud_outline(
            base_outline, lab_result, full_planes, points
        )
        if grown.area <= outline.area + 0.01:
            return None
        strip = grown.difference(outline)
        if strip.is_empty:
            return None
        # Tile ONLY the new strip by point evidence, exactly as the
        # Phase 5h grown partition does: the accepted regions keep
        # their geometry and seams, each facet's region is unioned
        # with its own strip claim. No re-discovery, no re-fit — the
        # facet set, planes and pitches are the accepted attempt's.
        # Scope: the retry ships only when a near-flat discovered
        # facet (the cover class) claims at least half the strip —
        # see the scope gate below.
        # (A full labelled re-run on the grown outline was tried
        # first and rejected: it re-fits the discovered planes and
        # moves interior seams — far more than the outline defect
        # being repaired.)
        tiled = _grown_partition(
            lab_result, full_planes, points, grown, strip
        )
        if tiled is None or len(tiled) != len(lab_result):
            return None
        if any(region.is_empty for region in tiled):
            return None
        # No boundary surgery here: surgery rebuilds EVERY seam on
        # the planes' intersection lines, which is wrong for a
        # cover junction (the cover dies into the slope at a step,
        # not at the planes' intersection) — measured on 2602, it
        # moved the cover seam, cost the adjoining facet 17 sq ft
        # and left the south chain jagged. The strip tiling's own
        # evidence seams stand; the gates below verify the interior
        # did not move instead.
        full_pitches = list(pitches) + [
            float(desc["pitch_degrees"]) for desc in discovered
        ]
        new_result = tiled
        if _tiling_max_overlap_sqft(new_result) > 0.1:
            return None
        from shapely.ops import unary_union

        new_union = unary_union([p for p in new_result if not p.is_empty])
        if abs(new_union.area - grown.area) > 0.01 * grown.area:
            return None
        # Interior-preservation gate (replacing a divergent gate:
        # the strip's evidence seams are not plane-intersection
        # lines, so a whole-drawing divergent score would punish
        # exactly the new territory being added). Outside the new
        # strip, no region may move by more than a sliver.
        # Only movement outside the new strip counts: the accepted
        # regions must survive everywhere else, interior and first
        # growth strip alike.
        moved = 0.0
        for region, accepted in zip(new_result, lab_result):
            moved += region.symmetric_difference(accepted).difference(
                strip.buffer(0.05)
            ).area
        if moved > 0.1:
            return None
        # Scope gate (fix/2602-pdf-outline verification): the
        # evidenced defect class is a chain fronted by a near-flat
        # DISCOVERED facet (a cover the fitter never fitted — 2602's
        # patio cover, 4.82°). Regrowth ships only when such a facet
        # claims at least half the new strip. A strip claimed
        # mainly by a SLOPED discovered facet is a different,
        # unvalidated case (measured on Francisco: a sloped
        # discovered facet claiming a +0.53 m / +49.5 sq ft-plan
        # south strip) — it stays with the accepted drawing until
        # it is validated and the golden fixtures are recaptured
        # for it.
        strip_claims = [
            region.intersection(strip).area for region in new_result
        ]
        flat_discovered_claim = sum(
            claim
            for claim, desc in zip(
                strip_claims[len(fitted_polygons):], discovered
            )
            if float(desc["pitch_degrees"])
            <= _COVER_JUNCTION_FLAT_PITCH_DEG
        )
        if strip.area <= 0 or flat_discovered_claim < 0.5 * strip.area:
            return None
        new_divergent = _divergent_seam_ft(new_result, full_planes, grown)
        totals = _graph_edge_totals(
            new_result, full_planes, full_pitches, grown,
            step_from_index=len(fitted_polygons),
        )
        # Area accounting follows the Phase 5h strip-credit
        # precedent (the hull path's OUTLINE_AREA_CREDIT block):
        # the extension's areas keep their fitted/transfer basis
        # and each facet is CREDITED only its strip claim at its
        # own pitch — never rebased onto the new rings. (Rebasing
        # was tried first and broke the extension's
        # total-preserving accounting: Francisco replay moved a
        # barely-touched facet by +32 sq ft on basis alone.)
        credits = [
            claim
            / max(math.cos(math.radians(pitch)), 1e-6)
            * _SQFT_PER_SQM
            for claim, pitch in zip(strip_claims, full_pitches)
        ]
        new_extension = dict(extension)
        old_areas = list(
            extension.get("areas_sqft") or facet_areas_sqft
        )
        new_extension["areas_sqft"] = [
            area + credits[index]
            for index, area in enumerate(old_areas)
        ]
        new_discovered = []
        for offset, desc in enumerate(discovered):
            updated = dict(desc)
            updated["region"] = new_result[len(fitted_polygons) + offset]
            updated["area_sqft"] = float(desc["area_sqft"]) + credits[
                len(fitted_polygons) + offset
            ]
            new_discovered.append(updated)
        new_extension["discovered"] = new_discovered
        stats = dict(new_extension.get("stats") or {})
        stats["outline_regrown_for_discovered"] = True
        new_extension["stats"] = stats
        try:
            gutters = _compute_gutters_on_tiling(
                new_result, full_planes, full_pitches,
                new_extension["areas_sqft"] + [
                    desc["area_sqft"] for desc in new_discovered
                ],
                grown, step_from_index=len(fitted_polygons),
            )
        except Exception:  # noqa: BLE001 — gutters never void a drawing
            gutters = {}
        return new_result, totals, new_extension, new_divergent, gutters
    except Exception:  # noqa: BLE001 — regrowth must never break a drawing
        return None


def _partition_facets_to_outline(
    fitted_polygons: list[Polygon], outline: Polygon
) -> list[Polygon]:
    """Tile the drawing outline with the fitted facets: clip each
    facet to the outline, resolve overlaps largest-first, then fill
    every remaining gap of the outline with the facet it borders
    longest (the strip a hull under-read along an eave belongs to the
    facet behind that eave). The result covers the outline exactly —
    no gaps, no overlaps, no hull overshoot past the eave line."""
    from shapely.ops import unary_union

    clipped: list[Polygon] = []
    for polygon in fitted_polygons:
        if polygon.is_empty or not polygon.is_valid:
            clipped.append(Polygon())
            continue
        region = _largest_polygon_part(polygon.intersection(outline))
        clipped.append(region if region is not None else Polygon())
    resolved = _resolve_overlaps_largest_first(clipped, gap_m=0.0)
    covered = unary_union([p for p in resolved if not p.is_empty])
    gap = outline.difference(covered)
    pieces = sorted(_polygon_parts(gap), key=lambda part: -part.area)
    for piece in pieces:
        best_index = -1
        best_contact = 0.0
        for index, region in enumerate(resolved):
            if region.is_empty:
                continue
            contact = piece.intersection(region.buffer(0.02)).area / 0.02
            if contact > best_contact:
                best_contact = contact
                best_index = index
        if best_index < 0:
            # No bordering facet (an island gap): nearest facet wins.
            best_distance = math.inf
            for index, region in enumerate(resolved):
                if region.is_empty:
                    continue
                distance = piece.centroid.distance(region)
                if distance < best_distance:
                    best_distance = distance
                    best_index = index
        if best_index < 0:
            continue
        merged = _largest_polygon_part(
            unary_union([resolved[best_index], piece])
        )
        if merged is not None:
            resolved[best_index] = merged
    return resolved


# ---------------------------------------------------------------------
# Drawing surgery (Phase 2): rebuild the partition's seams from the
# fitted planes themselves. Ports the validated Phase 1 prototype
# (boundary-graph surgery) into the drawing path.
#
# Diagnosis in one paragraph: the fitter derives each facet's region
# from the convex hull of its RANSAC inlier cluster, so neighbouring
# facets own two different polylines for what is physically one edge.
# The partition tiles those hulls to the outline, but the seams stay
# hull traces — wobbly, doubled or orphan lines in the sketch. A hip,
# valley or ridge IS the intersection line of the two fitted planes,
# and an eave/rake is a fitted plane clipped by the outline: both are
# exact geometry the pipeline already has.
#
# Construction: node the partition tiling into a planar boundary
# graph; each maximal chain between two junctions separates either
# two facets or a facet and the outside. A chain separating facets
# i and j is replaced by the single segment of the pair's true
# intersection line between its two junctions, and each junction
# moves to the least-squares point of the lines meeting there
# (clamped). Guards keep a chain's polyline when its junctions sit
# more than 1.25 m from the pair's line or the chord deviates more
# than 2.5 m from the drawn chain (that seam's planes disagree with
# its territory — a segmentation symptom, not a geometry one). Faces
# are recovered by polygonizing the rebuilt graph, so the tiling
# stays exact and every shared edge is one straight segment on the
# true line in both facets BY CONSTRUCTION. A guarded veto ladder
# (worst chain vetoed, then smaller clamps) protects small facets
# from amputation and the house from divergent-seam regressions;
# on any structural doubt the whole house falls back to the plain
# partition tiling. Micro-segment cleanup (< 0.15 m) runs on the
# shared graph before emission — NEVER per ring: dropping vertices
# ring-by-ring breaks seam coincidence (the two sides of one seam
# simplify against different chords and drift apart, proven in
# Phase 1). Perimeter edges are the outline's own straight segments.
#
# Phase 5 (labelled tilings only): the DSM labelling's boundaries
# are residual-competition raster paths, so the snap guards above —
# calibrated on hull tilings, whose chains hug the pair's line by
# construction — refuse most of them: the chain's junctions sit
# metres off the pairwise line (residual boundaries meet where the
# raster regions happen to touch, not at the planes' triple point;
# near-parallel pairs extrapolate their line tens of metres away),
# and parallel pairs have no line at all. The refused chains would
# ship their raw raster staircases. So on the labelled path, a
# refused seam chain is straightened on the same shared graph: it
# is drawn as one segment between its junctions, with a
# total-least-squares line through the chain's own vertices guiding
# the junction solve — the segment follows the boundary the
# evidence drew, minus the steps, instead of an extrapolated plane
# line the territory never agreed with. The attempt guards and the
# veto ladder arbitrate exactly as for snapped chains: a
# straightened chain whose segment breaks the rebuild (lost facet,
# area drift, phantom adjacency, divergent regression) is vetoed
# back to its drawn trace, per chain, never per house.
# ---------------------------------------------------------------------

_SURGERY_ADJACENCY_M = 1.5        # hulls closer than this are data-adjacent
_SURGERY_CHAIN_SNAP_MAX_M = 1.25  # a seam's junctions must sit this
                                  # close to the pair's line to snap
_SURGERY_JUNCTION_CLAMP_M = 1.5   # a junction never moves further
_SURGERY_JF_MIN_LAM = 0.05        # junction-first (Phase 5j): the
                                  # incident lines' Gram matrix must
                                  # be at least this determined
_SURGERY_JF_RESID_MAX_M = 0.30    # junction-first: every incident
                                  # line must pass this close to the
                                  # solved junction (the seam gate)
_SURGERY_JF_MAX_MOVE_M = 6.0      # junction-first: a solved junction
                                  # further than this from its traced
                                  # vertex is not that junction
_SURGERY_JF_BAND_MAX_M = 2.0      # junction-first: a chain whose
                                  # snap depends on a big move of an
                                  # edge-determined junction must be
                                  # a coherent displaced copy of its
                                  # line (vertex distances to the
                                  # line within this band width)
_SURGERY_CHAIN_HAUSDORFF_MAX_M = 2.5
_SURGERY_MICRO_SEGMENT_M = 0.15   # graph-level micro-segment cleanup
_SURGERY_STRAIGHTEN_MIN_CHORD_RATIO = 0.5  # a labelled chain whose
                                  # chord spans less than half its
                                  # traced length doubles back on
                                  # itself and keeps its trace
_SURGERY_STRAIGHTEN_SPLIT_MIN_DEV_M = 0.5  # a bend sharper than this
                                  # is a real corner, not raster
                                  # noise: split the chain there
_SURGERY_STRAIGHTEN_MAX_DEV_M = 1.25      # a straightened piece may
                                  # deviate from its chord by at
                                  # most this (the snap guards'
                                  # own endpoint tolerance): a
                                  # longer bow is split, not chorded,
                                  # so its segment cannot amputate
                                  # the facet it bows around
_SURGERY_STRAIGHTEN_MAX_SPLIT_DEPTH = 2    # at most 4 straightened
                                  # pieces per labelled chain
# ---------------------------------------------------------------------
# Phase 5e: step pairs, junction clusters, and the tiling-level
# invented-adjacency count.
#
# A STEP pair is two facets whose planes are near-parallel (the
# same slope family, fitted independently) yet offset by a material
# height along their whole shared border, with the planes'
# intersection line sitting far from that border: the border is a
# physical STEP between two sections of one slope at different
# heights (Ave148's crossing face sits +1.19 m over the slope it
# crosses), not a plane intersection. Forcing the border onto the
# intersection line — tens of metres away — or classifying it by a
# chord test around that line invents geometry; the border is
# drawn where the tiling puts it and classified pitch_change.
_STEP_PAIR_GRAD_MAX = 0.05     # |Δgradient| at or below this is
                               # the same slope family (separates
                               # Ave148's step pair, 0.0249, and
                               # Francisco's stepped slopes, 0.0110,
                               # from Maria's closest real pair,
                               # 0.0645)
_STEP_OFFSET_MIN_M = 0.25      # the height offset along the shared
                               # border must reach at least this at
                               # EVERY border sample — the two
                               # surfaces never meet along the border
_STEP_LINE_MIN_DIST_M = 3.0    # and the intersection line must
                               # stay at least this far from every
                               # border sample (the Phase 3
                               # prototype's invented-adjacency
                               # distance, inverted)
# STEP FACETS ARE HELD (owner decision, 2026-11-28, after the
# Phase 5e gate): a discovered facet admitted by the Phase 5c/5d
# passes whose border is a step pair does not ship yet. The one
# measured admission (Ave148) reshuffled multipart resolution of
# its fragmented host facet and moved the drawing's eave/rake
# totals away from the pro report; the facet stays held until
# multipart resolution is stable under step-facet admission. The
# hold lives in the arbitration (_labelled_attempt_once computes
# `admits_step_facet`; _labelled_drawing_attempt treats such
# attempts as ineligible). The step CLASSIFICATION above still
# applies to a discovered facet's border when one ships as part
# of the baseline (Phase 4) facet set; fitted~fitted pairs keep
# their chord-test class (see _graph_edge_totals).
# Junction clusters — a Phase 5e mechanism that was BUILT,
# MEASURED, and deliberately NOT shipped; the record lives here
# so the next phase does not rebuild it blind. Where a junction's
# incident plane lines are near-parallel (a stepped slope's hip
# tips), the per-junction solve was hypothesised to chase fit
# noise, and a joint least-squares solve over the junction
# cluster (unnormalised height residuals + a weak anchor per
# junction) was implemented behind a border-fidelity A/B guard.
# Measured on the validation houses, the joint targets agree
# with the classic per-junction targets to within 0.04-0.36 m on
# every cluster, the first-attempt face losses it was meant to
# fix (Francisco's hip facet) occur under BOTH solves and are
# recovered by the existing veto ladder, and its only
# outcome-changing effect was a regression: on Ave148 a 0.04 m
# target difference flipped a bistable polygonize face at a step
# corner (facets 0/1 gained 34.7 ft of shared border the tiling
# gives to the step facet). The binding constraints at these
# junctions are the veto ladder and face assignment, not the
# junction solve's conditioning. (Phase 3's near-parallel merge
# lever met the same end: measured, never fired, not shipped.)
# Tiling-level invented adjacencies (the arbitration's second
# score): a facet pair sharing at least _INVENTED_MIN_SEAM_M of
# border whose plane-intersection line never comes within
# _STEP_LINE_MIN_DIST_M of that border is a border the planes
# disown — unless the pair is a step pair (above) or a curved
# pair whose surfaces demonstrably meet along the border.
_INVENTED_MIN_SEAM_M = 1.0
_INVENTED_CURVED_SURFACE_TOL_M = 0.35  # median |surface Δz| along
                                   # the border at or below this
                                   # means the surfaces meet (the
                                   # Phase 5d gate's tolerance)
_GRAPH_MIN_SEAM_M = 0.5           # shorter pair chains are corner noise
_FT_PER_M = 3.280839895


def _plane_intersection_line(
    first: tuple[float, float, float],
    second: tuple[float, float, float],
) -> tuple[float, float, float] | None:
    """(la, lb, lc) with la*x + lb*y + lc = 0 — the plan-view trace of
    two planes' intersection line; None for parallel planes."""
    la = first[0] - second[0]
    lb = first[1] - second[1]
    lc = first[2] - second[2]
    if math.hypot(la, lb) <= 1e-9:
        return None
    return la, lb, lc


def _tls_line(
    verts: list[tuple[float, float]],
) -> tuple[float, float, float] | None:
    """Total-least-squares line through a chain's vertices, in the
    (la, lb, lc) form of _plane_intersection_line: the line
    minimising the sum of squared perpendicular distances to the
    vertices. One trimming pass — vertices deviating more than
    three times the median deviation are dropped and the line is
    refit — keeps a single stray raster vertex from rotating the
    fit. None when the vertices determine no line: fewer than two
    distinct points, or a near-isotropic scatter (a blob loop or an
    L-bend, whose principal axis is meaningless — such a chain has
    no single trend to straighten onto)."""
    pts = np.asarray(verts, dtype=float)
    if len(pts) < 2:
        return None

    def fit(sample: np.ndarray) -> tuple[float, float, float] | None:
        centre = sample.mean(axis=0)
        centred = sample - centre
        cov = centred.T @ centred
        eigvals, eigvecs = np.linalg.eigh(cov)
        if eigvals[-1] <= 1e-12:
            return None
        if eigvals[0] > 0.25 * eigvals[-1]:
            return None
        nx, ny = eigvecs[:, 0]
        return (
            float(nx),
            float(ny),
            float(-(nx * centre[0] + ny * centre[1])),
        )

    line = fit(pts)
    if line is None or len(pts) < 4:
        return line
    la, lb, lc = line
    norm = math.hypot(la, lb)
    devs = np.abs(la * pts[:, 0] + lb * pts[:, 1] + lc) / norm
    median = float(np.median(devs))
    keep = devs <= 3.0 * median
    if keep.all() or int(keep.sum()) < 2:
        return line
    return fit(pts[keep]) or line


def _straighten_chain_pieces(
    chain: dict[str, Any],
) -> list[dict[str, Any]] | None:
    """Phase 5: break a snap-refused labelled seam chain into pieces
    that can each ship as one straight segment on the shared graph,
    or None when no piece can (the caller keeps the drawn chain).

    A piece qualifies when its trace does not double back on itself
    (chord at least _SURGERY_STRAIGHTEN_MIN_CHORD_RATIO of the traced
    length), its vertices determine a TLS trend line, and it deviates
    from its own chord by at most _SURGERY_STRAIGHTEN_MAX_DEV_M — a
    longer bow chorded in one segment would hand the whole bow to
    one side, which is how a straightened seam amputates the small
    facet it bows around. A chain that fails as a whole — the arc
    over a fragment blob, a boundary bending around a corner — is
    split at the vertex deviating most from its chord, recursively
    up to _SURGERY_STRAIGHTEN_MAX_SPLIT_DEPTH, but only while that
    deviation exceeds _SURGERY_STRAIGHTEN_SPLIT_MIN_DEV_M (a real
    corner, not raster noise). The split vertex is an ordinary graph
    vertex shared by both facets, so the pieces still meet exactly;
    it simply becomes the corner where the two straight segments
    join. Unqualifying pieces keep their traced vertices — the
    fallback is per piece, exactly as the veto ladder's is per
    chain."""

    def pieces_for(
        verts: list[tuple[float, float]], depth: int
    ) -> list[tuple[list[tuple[float, float]], Any]]:
        if len(verts) <= 2:
            return [(verts, None)]  # already a single segment
        traced = LineString(verts).length
        chord = math.hypot(
            verts[-1][0] - verts[0][0], verts[-1][1] - verts[0][1]
        )
        (x0, y0), (x1, y1) = verts[0], verts[-1]
        dx, dy = x1 - x0, y1 - y0
        split_at, worst = -1, 0.0
        for k in range(1, len(verts) - 1):
            x, y = verts[k]
            dev = (
                abs(dx * (y - y0) - dy * (x - x0)) / chord
                if chord > 1e-9
                else 0.0
            )
            if dev > worst:
                split_at, worst = k, dev
        line = None
        if traced > 0 and chord >= (
            _SURGERY_STRAIGHTEN_MIN_CHORD_RATIO * traced
        ):
            line = _tls_line(verts)
        if line is not None and worst <= _SURGERY_STRAIGHTEN_MAX_DEV_M:
            return [(verts, line)]
        if (
            depth >= _SURGERY_STRAIGHTEN_MAX_SPLIT_DEPTH
            or len(verts) < 4
            or split_at < 0
            or worst <= _SURGERY_STRAIGHTEN_SPLIT_MIN_DEV_M
        ):
            return [(verts, None)]
        return (
            pieces_for(verts[: split_at + 1], depth + 1)
            + pieces_for(verts[split_at:], depth + 1)
        )

    pieces = pieces_for(chain["verts"], 0)
    if not any(line is not None for _verts, line in pieces):
        return None
    result: list[dict[str, Any]] = []
    for verts, line in pieces:
        piece: dict[str, Any] = {
            "verts": verts,
            "pair": chain["pair"],
            "snap": False,
            "hausdorff": 0.0,
        }
        if line is not None:
            piece["hausdorff"] = LineString(verts).hausdorff_distance(
                LineString([verts[0], verts[-1]])
            )
            piece["line"] = line
            piece["snap"] = True
            piece["straightened"] = True
        result.append(piece)
    return result


def _graph_vertex(x: float, y: float) -> tuple[float, float]:
    return (round(x, 7), round(y, 7))


def _tiling_side_label(point: Point, labels: list[Polygon]) -> int:
    """Index of the tiling polygon owning ``point`` (-1 = outside the
    tiling). Hairline gaps between boolean-op neighbours resolve to
    the nearest label within 6 cm."""
    best, best_d = -1, 0.06
    for i, geom in enumerate(labels):
        if geom is None or geom.is_empty:
            continue
        if geom.covers(point):
            return i
        distance = geom.distance(point)
        if distance < best_d:
            best, best_d = i, distance
    return best


def _boundary_chains(
    polygons: list[Polygon], outline: Polygon
) -> dict[str, Any]:
    """Node a facet tiling into a planar boundary graph and group its
    atomic segments into maximal same-pair chains between junctions.

    Every boundary (the facets' and the outline's) is noded together.
    Each atomic segment is classified by what it separates — facet i
    on one side, facet j (or -1, the outside) on the other — sampled
    a few centimetres off its midpoint, while the segments still lie
    exactly on the rings. Micro-segments shorter than
    _SURGERY_MICRO_SEGMENT_M are then contracted on the SHARED graph
    (both endpoints merge to their midpoint, identically for every
    incident chain), so cleanup can never pull the two sides of a
    seam apart; the pair labels are sampled BEFORE contraction and
    carried through it by segment identity, because a contracted
    segment can sit centimetres off the true ring — further than the
    sampling offset — and would mislabel both its sides. A vertex is
    a junction when the segments meeting there do not all separate
    the same pair. Returns the chains (vertex lists with their pair),
    the per-segment pairs, the vertex → segments index, and the
    junction set."""
    from shapely.ops import unary_union

    noded = unary_union(
        [outline.boundary]
        + [geom.boundary for geom in polygons if not geom.is_empty]
    )
    segments: list[tuple[tuple[float, float], tuple[float, float]]] = []
    for component in _line_components(noded):
        coords = list(component.coords)
        for a, b in zip(coords, coords[1:]):
            ka, kb = _graph_vertex(*a), _graph_vertex(*b)
            if ka != kb:
                segments.append((ka, kb))

    outline_boundary = outline.boundary

    seg_pair: list[tuple[int, int]] = []
    for a, b in segments:
        mx, my = (a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0
        dx, dy = b[0] - a[0], b[1] - a[1]
        norm = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / norm * 0.01, dx / norm * 0.01
        mid = Point(mx, my)
        probes = (Point(mx + nx, my + ny), Point(mx - nx, my - ny))
        if outline_boundary.distance(mid) <= 0.005:
            # A segment lying ON the outline: the outside is -1 by
            # definition (the tiling-union boundary IS the outline).
            # The inside is the facet whose ring CONTAINS the segment
            # — distance zero from the midpoint — which stays exact
            # even when that facet is a centimetre-thin strip along
            # the eave whose 1 cm probe would overshoot into the
            # facet behind it (counting the strip's seam as that
            # facet's perimeter and the strip's own perimeter as
            # nobody's: the double-count trap Phase 1 documented on
            # sw139's tiling, which carries ~130 ft of such seams).
            inside = None
            best_distance = 0.02
            for idx, geom in enumerate(polygons):
                if geom.is_empty:
                    continue
                distance = geom.distance(mid)
                if distance < best_distance:
                    best_distance, inside = distance, idx
            pair = []
            for probe in probes:
                if not outline.covers(probe):
                    pair.append(-1)
                elif inside is not None:
                    pair.append(inside)
                else:
                    pair.append(_tiling_side_label(probe, polygons))
            seg_pair.append((pair[0], pair[1]))
        else:
            # An INTERIOR segment never borders the outside, even
            # when a probe overshoots a hairline strip facet and the
            # outline behind it: the nearest tiling label owns that
            # side.
            seg_pair.append((
                _tiling_side_label(probes[0], polygons),
                _tiling_side_label(probes[1], polygons),
            ))

    def pair_rank(pair: tuple[int, int]) -> int:
        labels = set(pair)
        if len(labels) == 2 and -1 not in labels:
            return 3  # a true seam
        if len(labels) == 2:
            return 2  # perimeter
        return 1 if -1 not in labels else 0

    # Micro-segment contraction on the shared graph. Each contraction
    # strictly reduces the vertex count, so the loop terminates.
    while True:
        deduped: list[tuple[tuple[float, float], tuple[float, float]]] = []
        deduped_pairs: list[tuple[int, int]] = []
        index_of: dict[Any, int] = {}
        for (a, b), pair in zip(segments, seg_pair):
            if a == b:
                continue
            key = (a, b) if a <= b else (b, a)
            if key in index_of:
                idx = index_of[key]
                if pair_rank(pair) > pair_rank(deduped_pairs[idx]):
                    deduped_pairs[idx] = pair
                continue
            index_of[key] = len(deduped)
            deduped.append((a, b))
            deduped_pairs.append(pair)
        segments, seg_pair = deduped, deduped_pairs
        target = None
        for idx, (a, b) in enumerate(segments):
            if math.hypot(a[0] - b[0], a[1] - b[1]) < _SURGERY_MICRO_SEGMENT_M:
                target = idx
                break
        if target is None:
            break
        a, b = segments[target]
        mid = _graph_vertex((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
        if mid == a or mid == b:
            del segments[target]
            del seg_pair[target]
        else:
            segments = [
                (
                    mid if seg[0] in (a, b) else seg[0],
                    mid if seg[1] in (a, b) else seg[1],
                )
                for seg in segments
            ]

    at_vertex: dict[tuple[float, float], list[int]] = {}
    for idx, (a, b) in enumerate(segments):
        at_vertex.setdefault(a, []).append(idx)
        at_vertex.setdefault(b, []).append(idx)

    def is_junction(vertex: tuple[float, float]) -> bool:
        segs = at_vertex[vertex]
        if len(segs) != 2:
            return True
        return len({frozenset(seg_pair[s]) for s in segs}) > 1

    seg_ends: dict[tuple[float, float], list[tuple[int, tuple[float, float]]]] = {}
    for idx, (a, b) in enumerate(segments):
        seg_ends.setdefault(a, []).append((idx, b))
        seg_ends.setdefault(b, []).append((idx, a))
    used: set[int] = set()
    chains: list[dict[str, Any]] = []
    for idx, (a, b) in enumerate(segments):
        if idx in used:
            continue
        pair = frozenset(seg_pair[idx])
        verts = [a, b]
        used.add(idx)
        for at_head in (True, False):
            while True:
                end_v = verts[0] if at_head else verts[-1]
                if is_junction(end_v) and len(verts) > 2:
                    break
                nxt = None
                for sidx, other in seg_ends[end_v]:
                    if sidx not in used and frozenset(seg_pair[sidx]) == pair:
                        nxt = (sidx, other)
                        break
                if nxt is None:
                    break
                used.add(nxt[0])
                if at_head:
                    verts.insert(0, nxt[1])
                else:
                    verts.append(nxt[1])
                if verts[0] == verts[-1]:
                    break  # closed loop (island facet ring)
        chains.append({
            "verts": verts, "pair": pair, "snap": False, "hausdorff": 0.0,
        })
    return {
        "chains": chains,
        "seg_pair": seg_pair,
        "at_vertex": at_vertex,
        "junctions": {v for v in at_vertex if is_junction(v)},
    }


def _simplify_boundary_chains(
    chains: list[dict[str, Any]],
    tol_m: float,
    protected: set[tuple[float, float]] | None = None,
) -> None:
    """Drop interior chain vertices that barely deviate from the
    chord between their kept neighbours (in place). Raster-derived
    tilings (Phase 4's DSM labelling) arrive with hundreds of
    per-cell staircase vertices; the staircase carries no
    information beyond the raster's own resolution, and the vertex
    flood starves the snap guards (every vertex is a potential
    junction sample) and the emission ring cap. The thinning runs
    on the SHARED graph — a chain is one object seen identically by
    both facets it separates — so it can never pull the two sides
    of a seam apart the way per-ring simplification provably does
    (Phase 1). Chain endpoints (junctions) never move."""
    for chain in chains:
        verts = chain["verts"]
        if len(verts) <= 2:
            continue
        kept = [verts[0]]
        for idx in range(1, len(verts) - 1):
            prev, point, nxt = kept[-1], verts[idx], verts[idx + 1]
            chord = (nxt[0] - prev[0], nxt[1] - prev[1])
            chord_len = math.hypot(*chord)
            deviation = (
                abs(
                    chord[0] * (point[1] - prev[1])
                    - chord[1] * (point[0] - prev[0])
                )
                / chord_len
                if chord_len > 1e-9
                else 0.0
            )
            if deviation > tol_m or (
                protected is not None and point in protected
            ):
                kept.append(point)
        kept.append(verts[-1])
        chain["verts"] = kept


def _facet_across_segment(
    polys: list[Polygon],
    mine: int,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    mid: Point,
) -> int | None:
    """Index of the facet directly across a boundary segment from
    facet ``mine``, or None. Probes 3 cm to each side of the
    segment midpoint; the side ``mine`` does not cover is outward,
    and the facet covering the outward probe is the one across.
    None when the outward probe lands in a gap (no facet across)
    or the segment is degenerate."""
    dx, dy = x1 - x0, y1 - y0
    seg = math.hypot(dx, dy)
    if seg <= 1e-9:
        return None
    nx, ny = -dy / seg, dx / seg
    for sign in (1.0, -1.0):
        probe = Point(mid.x + sign * nx * 0.03, mid.y + sign * ny * 0.03)
        if polys[mine].covers(probe):
            continue
        for k, poly in enumerate(polys):
            if k != mine and not poly.is_empty and poly.covers(probe):
                return k
        return None
    return None


def _seam_line_deviation_m(
    regions: list[Polygon],
    planes: list[tuple[float, float, float]],
) -> float:
    """Length-weighted mean distance (metres) of the regions'
    shared borders from their facet pairs' plane-intersection
    lines — the drawing-quality seam gate's measure, read on a
    candidate tiling in local coordinates. Pairs whose planes
    make no line (near-parallel: step pairs, whose borders are
    construction lines, not intersections) are skipped, as are
    borders under the graph's minimum seam length. A tiling whose
    seams sit on the lines scores ~0; a traced tiling whose
    borders wander off the lines scores their wander. Used by the
    surgery's candidate competition (round 9): the divergent
    ruler cannot arbitrate there — a traced border coincides with
    the facet across it by construction and scores a perfect 0.0
    divergent without being anywhere near the seam."""
    total_len = 0.0
    weighted = 0.0
    for i in range(len(regions)):
        if regions[i].is_empty:
            continue
        for j in range(i + 1, len(regions)):
            if regions[j].is_empty:
                continue
            shared_len = regions[i].boundary.intersection(
                regions[j].boundary
            ).length
            if shared_len < _GRAPH_MIN_SEAM_M:
                continue
            line = _plane_intersection_line(planes[i], planes[j])
            if line is None:
                continue
            la, lb, lc = line
            norm = math.hypot(la, lb)
            if norm <= 1e-12:
                continue
            samples = _shared_border_samples(regions[i], regions[j])
            if not samples:
                continue
            mean_dev = sum(
                abs(la * x + lb * y + lc) / norm for x, y in samples
            ) / len(samples)
            weighted += mean_dev * shared_len
            total_len += shared_len
    if total_len <= 0.0:
        return 0.0
    return weighted / total_len


def _divergent_seam_ft(
    polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    outline: Polygon,
    curved: dict[int, dict[str, Any]] | None = None,
) -> float:
    """Feet of facet boundary that runs near a neighbour WITHOUT
    coinciding with it — the doubled trace a roofer sees as two
    almost-parallel lines. A boundary segment counts when its
    midpoint sits within 0.75 m of the neighbour's polygon but more
    than 5 cm from the neighbour's boundary (and it is not perimeter).
    Ported from the Phase 1 prototype's diagnose().

    Phase 5e: the count is ACROSS-AWARE. The Phase 1 form asked
    only whether the segment was near SOME facet it did not
    coincide with — in a dense junction cluster or beside a step,
    a segment that coincides exactly with the boundary of the
    facet actually across it was still counted whenever a THIRD
    facet passed within 0.75 m on the far side, and counted twice
    (once from each side's pair loop). Measured on the Phase 5c/5d
    held attempts, every foot of the old count on an exact tiling
    was this proximity artifact: Francisco's 17.9 ft was two spots
    at the west hip's tips where facets passing 0.32-0.58 m away
    were blamed for segments shared coincidently by the facets
    across them; Ave148's 11.3 ft was one 5.65 ft segment shared
    by the step pair, counted twice against a facet 0.53 m away.
    A segment is now excused when the facet across it — probed at
    the midpoint — has its boundary within the same 5 cm
    coincidence tolerance. Segments facing a genuine gap or a
    genuinely displaced neighbour still count exactly as before."""
    polys = [p for p in polygons]
    boundaries = [p.boundary if not p.is_empty else None for p in polys]
    outline_boundary = outline.boundary
    divergent_m = 0.0
    for i in range(len(polys)):
        if polys[i].is_empty:
            continue
        for j in range(i + 1, len(polys)):
            if polys[j].is_empty or polys[i].distance(polys[j]) > 1.0:
                continue
            line = _plane_intersection_line(plane_models[i], plane_models[j])
            if line is None or math.hypot(line[0], line[1]) < 0.02:
                # Near-parallel planes: the intersection trace is
                # numerically meaningless and must not pollute metrics.
                # A pair involving a curved facet has no plane line
                # at all — its seam is real geometry and is always
                # measured.
                if not (curved and (i in curved or j in curved)):
                    continue
            for mine, theirs in ((i, j), (j, i)):
                # A facet's region can be several disjoint parts
                # (the DSM labelling legitimately assigns one plane
                # two separated patches); every part's ring carries
                # seams. Single-polygon facets iterate exactly as
                # before.
                rings = [
                    list(part.exterior.coords)
                    for part in _polygon_parts(polys[mine])
                ]
                for coords in rings:
                    for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
                        mid = Point((x0 + x1) / 2, (y0 + y1) / 2)
                        if outline_boundary.distance(mid) <= 0.05:
                            continue  # perimeter, not a seam
                        if boundaries[theirs] is not None and (
                            boundaries[theirs].distance(mid) <= 0.05
                        ):
                            continue  # coincident seam
                        if polys[theirs].distance(mid) > 0.75:
                            continue
                        across = _facet_across_segment(
                            polys, mine, x0, y0, x1, y1, mid
                        )
                        if (
                            across is not None
                            and across != theirs
                            and boundaries[across] is not None
                            and boundaries[across].distance(mid) <= 0.05
                        ):
                            # Coincident with the facet actually
                            # across it; `theirs` merely passes
                            # nearby (Phase 5e, see docstring).
                            continue
                        divergent_m += math.hypot(x1 - x0, y1 - y0)
    return round(divergent_m * _FT_PER_M, 1)


def _shared_border_samples(
    geom_i: Polygon, geom_j: Polygon, step_m: float = 0.25
) -> list[tuple[float, float]]:
    """Sample points along two polygons' shared boundary, roughly
    every ``step_m`` metres. Empty when the pair shares no border."""
    shared = geom_i.boundary.intersection(geom_j.boundary)
    if shared.is_empty:
        return []
    pts: list[tuple[float, float]] = []
    for comp in _line_components(shared):
        coords = list(comp.coords)
        for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
            seg = math.hypot(x1 - x0, y1 - y0)
            steps = max(1, int(seg / step_m))
            for s in range(steps + 1):
                t = s / steps
                pts.append((x0 + t * (x1 - x0), y0 + t * (y1 - y0)))
    return pts


def _pair_step_signature(
    geom_i: Polygon,
    plane_i: tuple[float, float, float],
    geom_j: Polygon,
    plane_j: tuple[float, float, float],
    *,
    slope_family_cap: float | None = _STEP_PAIR_GRAD_MAX,
) -> bool:
    """True when the pair's shared border is a STEP (Phase 5e, see
    the constants block): near-parallel planes whose height
    difference along the WHOLE shared border stays material —
    the surfaces never meet along the border — with the planes'
    intersection line far from every border sample. A border the
    line crosses, or where the offset pinches below
    _STEP_OFFSET_MIN_M, is an ordinary intersection seam and
    returns False.

    ``slope_family_cap`` is the |Δgradient| ceiling for "the same
    slope family". Production classification keeps the calibrated
    cap (it separates real pairs like Maria's 0.0645 from stepped
    slopes). The drawing-quality scorer passes None: its question
    is purely geometric — do these planes meet anywhere near this
    border at all — and a border the planes disown on the two
    direct tests (offset at EVERY sample, line at least
    _STEP_LINE_MIN_DIST_M from EVERY sample) is a step/wall
    junction whatever the two pitches are. A border the planes do
    meet along can never pass the direct tests, cap or no cap, so
    dropping the cap in the scorer cannot excuse a real seam."""
    la = plane_i[0] - plane_j[0]
    lb = plane_i[1] - plane_j[1]
    lc = plane_i[2] - plane_j[2]
    grad = math.hypot(la, lb)
    if slope_family_cap is not None and grad > slope_family_cap:
        return False
    shared = geom_i.boundary.intersection(geom_j.boundary)
    if shared.is_empty or shared.length < _GRAPH_MIN_SEAM_M:
        return False
    for x, y in _shared_border_samples(geom_i, geom_j):
        dz = abs(la * x + lb * y + lc)
        if dz < _STEP_OFFSET_MIN_M:
            return False
        if grad > 1e-9 and dz / grad < _STEP_LINE_MIN_DIST_M:
            return False
    return True


# D3 (pro-comparison 2026-12-08): a step pair's border is a
# vertical riser between two offset sections of one slope — a
# roof-to-wall junction, the only one the facet model can see.
# Roofers split that junction's flashing by the border's slope:
# a border running UP the slope is crossed by step flashing; a
# border running LEVEL along a contour is the base of a wall and
# takes wall (apron) flashing. "Level" reuses the service's own
# ridge/hip slope-along threshold (0.14, see _shared_edge_span):
# a seam whose height changes by at most that share of its plan
# length reads as level everywhere else in the classifier.
_STEP_WALL_LEVEL_SLOPE_MAX = 0.14


def _step_pair_class(
    geom_i: Polygon,
    plane_i: tuple[float, float, float],
    geom_j: Polygon,
    plane_j: tuple[float, float, float],
) -> str:
    """Step vs wall for a pair _pair_step_signature condemns as a
    step: the shared border's slope along its longest straight
    component, read with the two planes' average gradient. A
    border that climbs (slope along it past
    _STEP_WALL_LEVEL_SLOPE_MAX) is a `step`; a level border is a
    `wall`. Falls back to "step" — the signature's own name —
    when the pair shares no measurable border line."""
    shared = geom_i.boundary.intersection(geom_j.boundary)
    components = _line_components(shared) if not shared.is_empty else []
    if not components:
        return "step"
    longest = max(components, key=lambda comp: comp.length)
    coords = list(longest.coords)
    if len(coords) < 2:
        return "step"
    (x0, y0), (x1, y1) = coords[0], coords[-1]
    plan = math.hypot(x1 - x0, y1 - y0)
    if plan <= 1e-9:
        return "step"
    ux, uy = (x1 - x0) / plan, (y1 - y0) / plan
    slope_along = abs(
        ((plane_i[0] + plane_j[0]) / 2.0) * ux
        + ((plane_i[1] + plane_j[1]) / 2.0) * uy
    )
    return "wall" if slope_along <= _STEP_WALL_LEVEL_SLOPE_MAX else "step"


def _shared_border_length_m(
    geom_i: Polygon,
    plane_i: tuple[float, float, float],
    geom_j: Polygon,
    plane_j: tuple[float, float, float],
) -> float:
    """True 3D length (metres) of two polygons' shared border,
    measured ON the border itself with the two planes' average
    gradient — the measure a step/wall pair needs, because its
    planes' intersection line (the span seam _shared_edge_span
    reports) sits metres away from the border and its length is
    not the border's length."""
    shared = geom_i.boundary.intersection(geom_j.boundary)
    if shared.is_empty:
        return 0.0
    total = 0.0
    for component in _line_components(shared):
        coords = list(component.coords)
        for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
            dz = (
                ((plane_i[0] + plane_j[0]) / 2.0) * (x1 - x0)
                + ((plane_i[1] + plane_j[1]) / 2.0) * (y1 - y0)
            )
            total += math.hypot(math.hypot(x1 - x0, y1 - y0), dz)
    return total


def _curved_main_part(region: Any, surf: dict[str, Any] | None) -> Any:
    """The part of a curved facet's tiling region that the facet
    actually ships: for a cone, the part containing the fitted
    centre (the disc the rim was drawn on); otherwise the largest
    part. Satellite claim fragments are not the facet — see
    _tiling_invented_count."""
    parts = _polygon_parts(region)
    if len(parts) <= 1:
        return region
    if surf and surf.get("kind") == "cone" and surf.get("centre"):
        from shapely.geometry import Point

        centre = Point(surf["centre"])
        for part in parts:
            if part.covers(centre):
                return part
    return max(parts, key=lambda part: part.area)


def _tiling_invented_count(
    regions: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    curved: dict[int, dict[str, Any]] | None = None,
    tiling_regions: list[Polygon] | None = None,
) -> int:
    """Facet pairs whose shared border the planes disown (Phase
    5e: the Phase 3 prototype's invented-adjacency test, ported
    service-side as the facet-admission arbitration's second
    score): at least _INVENTED_MIN_SEAM_M of shared border whose
    intersection line never comes within _STEP_LINE_MIN_DIST_M of
    it. Two excuses, both physical: a STEP pair's border is owned
    by the step interpretation, not by an intersection line; and a
    curved pair whose two SURFACES meet along the border (median
    |Δz| over border samples at or below
    _INVENTED_CURVED_SURFACE_TOL_M — the Phase 5d gate's test on
    the cone's tangent pseudo-plane) is a real seam the plane-line
    test cannot see. A curved pair whose surfaces do not meet
    counts on its pseudo-plane's line, like any plane pair.

    A curved pair is judged on the TILING regions, not the
    multipart-resolved ones the other pairs are scored on.
    Resolution is polygon bookkeeping: it parks other facets'
    fragments inside the curved facet's label (Miramar 3062: the
    cone's region grew 16.6 -> 34.6 m^2), manufacturing borders
    metres outside the surface's support along which the cone is
    pure extrapolation and the DSM sits far from both surfaces —
    seams the curved facet never claimed, charged to it by the
    resolved geometry. The tiling region is the surface's own
    claim, the geometry the arbitration's other pair tests read;
    a curved pair that shares no real border there is a
    resolution artefact, not an adjacency. The curved side is
    further taken as its centre-containing part only: the final
    labelling can re-award the surface a few far cells by pure
    residual competition (a saddle fragment at r ~4 m on Miramar,
    past the fitted rim at 2.33 m), and those fragments are not
    the facet that ships — resolution and the surgery's face
    assignment hand their territory to neighbours, and the drawn
    facet is the disc around the centre. A pair that borders
    only a fragment shares no seam with the drawn facet."""
    count = 0
    for i in range(len(regions)):
        if regions[i].is_empty:
            continue
        for j in range(i + 1, len(regions)):
            if regions[j].is_empty:
                continue
            ri, rj = regions[i], regions[j]
            if (
                curved
                and tiling_regions is not None
                and (i in curved or j in curved)
            ):
                if tiling_regions[i].is_empty or tiling_regions[j].is_empty:
                    continue
                ri, rj = tiling_regions[i], tiling_regions[j]
                if i in curved:
                    ri = _curved_main_part(ri, curved[i])
                if j in curved:
                    rj = _curved_main_part(rj, curved[j])
            shared = ri.boundary.intersection(rj.boundary)
            if shared.is_empty or shared.length < _INVENTED_MIN_SEAM_M:
                continue
            if _pair_step_signature(
                ri, plane_models[i], rj, plane_models[j]
            ):
                continue
            samples = _shared_border_samples(ri, rj, 0.5)
            if not samples:
                continue
            if curved and (i in curved or j in curved):
                diffs = []
                for x, y in samples:
                    zi = (
                        float(_curved_surface_z(curved[i], x, y))
                        if i in curved
                        else plane_models[i][0] * x
                        + plane_models[i][1] * y
                        + plane_models[i][2]
                    )
                    zj = (
                        float(_curved_surface_z(curved[j], x, y))
                        if j in curved
                        else plane_models[j][0] * x
                        + plane_models[j][1] * y
                        + plane_models[j][2]
                    )
                    diffs.append(abs(zi - zj))
                if diffs and float(np.median(diffs)) <= (
                    _INVENTED_CURVED_SURFACE_TOL_M
                ):
                    continue
            line = _plane_intersection_line(plane_models[i], plane_models[j])
            if line is None:
                continue  # exactly parallel and not a step: the
                # prototype's "parallel" bucket, not invented
            la, lb, lc = line
            norm = math.hypot(la, lb)
            if norm < 1e-9:
                continue
            if min(
                abs(la * x + lb * y + lc) / norm for x, y in samples
            ) > _STEP_LINE_MIN_DIST_M:
                count += 1
    return count


def _surgery_partition_violation(
    regions: list[Polygon],
    graph_pairs: set[tuple[int, int]],
) -> str | None:
    """Partition-validity guard for a rebuilt tiling (Phase 3
    finding): the rebuilt rings must remain a clean partition of the
    SAME adjacency graph the surgery started from. Two violations:

    - overlap: two facets' regions overlap by more than a hairline
      (1e-6 m²) — the rebuild is not a partition at all;
    - phantom adjacency: two facets share a real edge (> 0.05 m of
      coincident boundary) although the boundary graph has no chain
      for that pair. Face recovery can manufacture such an edge —
      Phase 3's sw139 case: a 49.6 ft coincident facet-2/facet-4 edge
      in the rebuilt rings where the two facets never touch in the
      tiling (a third facet sits between them). The phantom edge is
      coincident in both rings, so the divergent-seam guard cannot
      see it; only this adjacency check can.

    Returns a short violation tag, or None when the rebuild is a
    valid partition of the graph's adjacency."""
    for i in range(len(regions)):
        if regions[i].is_empty:
            continue
        for j in range(i + 1, len(regions)):
            if regions[j].is_empty:
                continue
            if regions[i].intersection(regions[j]).area > 1e-6:
                return f"overlap_{i}_{j}"
            shared = regions[i].boundary.intersection(
                regions[j].boundary
            ).length
            if shared > 0.05 and (i, j) not in graph_pairs:
                return f"phantom_adjacency_{i}_{j}"
    return None


def _surgery_partition_boundaries(
    partition: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    outline: Polygon,
    simplify_tol_m: float = 0.0,
    curved: dict[int, dict[str, Any]] | None = None,
    reference_areas: list[float] | None = None,
) -> tuple[list[Polygon], dict[str, Any]]:
    """Boundary-graph surgery on the partition tiling (see the block
    comment above): shared seams become single straight segments of
    the facet pairs' true plane-intersection lines. Returns the
    rebuilt polygons (aligned with `partition`) and construction
    stats. On any structural doubt the whole house falls back to the
    input tiling, recorded in stats["fallback_reason"] — the surgery
    may degrade to today's drawing, never below it. Facets the
    partition erased (empty region) are excluded and stay empty, so
    the caller's fitted-polygon fallback still applies to them."""
    from shapely.ops import polygonize, unary_union

    stats: dict[str, Any] = {}
    active = [i for i, p in enumerate(partition) if not p.is_empty]
    if len(active) < 2:
        stats["fallback_reason"] = "fewer_than_two_partitioned_facets"
        return list(partition), stats
    labels = [partition[i] for i in active]
    planes = [plane_models[i] for i in active]
    count = len(active)
    ref_active: list[float] | None = None
    if reference_areas is not None and len(reference_areas) == len(partition):
        ref_active = [float(reference_areas[i]) for i in active]

    # Phase 5d: curved facets, translated into active indexing.
    # A curved facet has no plane-intersection line with anything
    # (its pair lines are voided below, so its chains never snap),
    # and a cone's rim chains are protected end to end: no
    # simplification, no straightening, and junction solutions
    # that would move a rim vertex are projected back onto the
    # fitted circle — the arc the tiling drew is the arc the
    # drawing ships.
    curved_active: dict[int, dict[str, Any]] = {}
    if curved:
        position = {orig: pos for pos, orig in enumerate(active)}
        curved_active = {
            position[i]: surf for i, surf in curved.items() if i in position
        }
    rim_circles: list[tuple[float, float, float]] = [
        (
            surf["centre"][0],
            surf["centre"][1],
            float(surf["rim_radius_m"]),
        )
        for surf in curved_active.values()
        if surf.get("kind") == "cone" and surf.get("rim_radius_m")
    ]

    def _on_rim(x: float, y: float) -> bool:
        return any(
            abs(math.hypot(x - cx, y - cy) - radius) <= 0.12
            for cx, cy, radius in rim_circles
        )

    def _is_rim_chain(chain: dict[str, Any]) -> bool:
        if not rim_circles or len(chain["pair"]) != 2:
            return False
        verts = chain["verts"]
        if not verts:
            return False
        for i in chain["pair"]:
            surf = curved_active.get(i)
            if (
                not surf
                or surf.get("kind") != "cone"
                or not surf.get("rim_radius_m")
            ):
                continue
            cx, cy = surf["centre"]
            radius = float(surf["rim_radius_m"])
            on = sum(
                1
                for x, y in verts
                if abs(math.hypot(x - cx, y - cy) - radius) <= 0.12
            )
            if on >= 0.5 * len(verts):
                return True
        return False

    def fallback(reason: str) -> tuple[list[Polygon], dict[str, Any]]:
        stats["fallback_reason"] = reason
        return list(partition), stats

    graph = _boundary_chains(labels, outline)
    chains = graph["chains"]
    if not chains:
        return fallback("no_chains")
    if simplify_tol_m > 0:
        # Raster tilings only (Phase 4): thin the staircase chains
        # on the shared graph before snap evaluation. Hull tilings
        # keep the Phase 2 behaviour exactly (tol 0 = no thinning).
        protected: set[tuple[float, float]] | None = None
        if rim_circles:
            cone_idx = {
                i
                for i, surf in curved_active.items()
                if surf.get("kind") == "cone"
            }
            protected = {
                vert
                for chain in chains
                if len(chain["pair"]) == 2
                and not chain["pair"].isdisjoint(cone_idx)
                for vert in chain["verts"]
                if _on_rim(vert[0], vert[1])
            }
        if curved_active:
            # A vertex carried by more than one chain (or twice by
            # one) is a graph node, not staircase detail: another
            # chain ends there, or passes through the same point,
            # and face recovery nodes the rebuilt graph at exactly
            # those shared points. Thinning one chain past a node
            # the others keep opens the loop of the facet the node
            # closes — measured on Miramar 3062, where the turret
            # cone's neighbour wedge (3.4 m^2) lost its face in
            # every surgery attempt because a T-node on its spike
            # was thinned out of the chain passing through it.
            # Curved surgeries only: a plain tiling's thinning is
            # production behaviour the other houses are scored
            # against, and a curved facet on the graph is what
            # puts a facet's loop at risk this way.
            counts: dict[tuple[float, float], int] = {}
            for chain in chains:
                for vertex in chain["verts"]:
                    counts[vertex] = counts.get(vertex, 0) + 1
            shared = {v for v, n in counts.items() if n >= 2}
            protected = shared if protected is None else protected | shared
        _simplify_boundary_chains(chains, simplify_tol_m, protected)
        stats["chains_simplified_tol_m"] = simplify_tol_m
    junctions = graph["junctions"]
    # The adjacency the rebuild must preserve: facet pairs that share
    # a chain in the tiling's own boundary graph (active indexing).
    graph_pairs: set[tuple[int, int]] = {
        tuple(sorted(chain["pair"]))
        for chain in chains
        if len(chain["pair"]) == 2 and -1 not in chain["pair"]
    }

    pair_lines: dict[frozenset, Any] = {}
    for chain in chains:
        pair = chain["pair"]
        if len(pair) == 2 and -1 not in pair and pair not in pair_lines:
            i, j = sorted(pair)
            pair_lines[pair] = _plane_intersection_line(planes[i], planes[j])
    if curved_active:
        # No plane-intersection line exists against a curved
        # surface; voiding the pair's line keeps its chains out of
        # the snap phase (and out of junction line constraints) on
        # exactly the terms parallel plane pairs already get.
        for pair in pair_lines:
            i, j = sorted(pair)
            if i in curved_active or j in curved_active:
                pair_lines[pair] = None
    pair_chains = 0
    snapped = 0
    for chain in chains:
        pair = chain["pair"]
        if len(pair) != 2 or -1 in pair:
            continue
        line = pair_lines.get(pair)
        if line is None:
            continue
        pair_chains += 1
        verts = chain["verts"]
        if verts[0] == verts[-1] or len(verts) < 2:
            continue  # a closed island ring is not one line segment
        la, lb, lc = line
        norm = math.hypot(la, lb)
        d_end = max(
            abs(la * x + lb * y + lc) / norm for x, y in (verts[0], verts[-1])
        )
        if d_end > _SURGERY_CHAIN_SNAP_MAX_M:
            continue
        chain["hausdorff"] = LineString(verts).hausdorff_distance(
            LineString([verts[0], verts[-1]])
        )
        if chain["hausdorff"] > _SURGERY_CHAIN_HAUSDORFF_MAX_M:
            continue
        chain["line"] = line
        chain["snap"] = True
        snapped += 1
    stats["pair_chains"] = pair_chains
    stats["chains_snapped"] = snapped
    # Junction-first snap (Phase 5j, pro-comparison-fix round 4):
    # the classic snap above refuses a labelled chain whose traced
    # junctions sit more than _SURGERY_CHAIN_SNAP_MAX_M from the
    # pair's line — but on raster tilings the junctions are exactly
    # what is misplaced (residual-competition borders meet where
    # the regions touch, not at the planes' triple point), so the
    # refusal is circular for the chains that need the line most
    # (Weston: borders 3.03/1.04/1.23 m off their lines, junctions
    # up to ~5 m off, planes clean to ±0.1 m). Solve the JUNCTIONS
    # first: a junction whose incident lines — every incident
    # pair's plane line, snapped or not, plus perimeter outline
    # lines — determine a point they all pass within the seam gate
    # of is corroborated by the plane geometry itself, and a chain
    # whose two junctions are both corroborated onto its line may
    # snap to that line between the solved junctions. The evidence
    # bars replace the endpoint-distance guard for these chains:
    #   * conditioning — the unit-normal Gram matrix's smallest
    #     eigenvalue clears _SURGERY_JF_MIN_LAM, so the solve is
    #     determined in both axes (the near-parallel extrapolations
    #     measured on the validation houses solve hundreds of
    #     metres away at lam <= 0.03; corroborated triple points
    #     sit at lam >= 0.37);
    #   * concurrence — every incident line passes within
    #     _SURGERY_JF_RESID_MAX_M (the seam gate) of the solved
    #     point, and the chain's own line passes within the same
    #     of both solved endpoints;
    #   * reach — the solved point stays within
    #     _SURGERY_JF_MAX_MOVE_M of the traced junction (a
    #     backstop: further than that, planes and tiling no
    #     longer describe the same junction, however clean the
    #     algebra — a measured well-conditioned triple point
    #     12.7 m from its traced junction is exactly that case).
    # A perimeter junction's outline evidence is the OUTLINE's
    # own edges through the junction (the edges the point sits
    # on), never a perimeter chain's first segment: a raster
    # chain's first step is not the eave line, and measured on
    # Francisco's hull it corroborated dragging an eave corner
    # 5.8 m onto the ridge line's extension — with the outline's
    # true edges the same junction fails concurrence by metres,
    # as it should: that chain is a ridge plus a gable-end rake,
    # not one seam. No span check is imposed on the solved
    # segment: measured on Weston, the corroborated segment
    # legitimately spans metres beyond the traced chain (the
    # whole junction cluster was displaced; every incident chain
    # re-solves to the same triple point) — the anti-
    # extrapolation role is carried by concurrence against the
    # true outline lines plus the attempt arbiters below.
    # Step pairs never junction-snap (their planes do not meet
    # along the border; the border is drawn where the tiling puts
    # it), and rim/curved chains keep their existing exclusions.
    # The attempt machinery below arbitrates the rebuild exactly
    # as for classic snaps — coverage, area drift, partition
    # validity and the divergent ruler all still judge it, and
    # the veto ladder can retire a junction-first chain by its
    # hausdorff like any other.
    jf_targets: dict[tuple[float, float], tuple[float, float]] = {}
    jf_displacements: dict[tuple[float, float], float] = {}
    jf_plane_determined: set[tuple[float, float]] = set()
    jf_junction_chains: dict[
        tuple[float, float], list[dict[str, Any]]
    ] = {}
    _jf_incident: dict[tuple[float, float], list[dict[str, Any]]] = {}
    for _ch in chains:
        _jf_incident.setdefault(_ch["verts"][0], []).append(_ch)
        if _ch["verts"][-1] != _ch["verts"][0]:
            _jf_incident.setdefault(_ch["verts"][-1], []).append(_ch)
    _outline_coords = list(outline.exterior.coords)
    _outline_edges = [
        (_outline_coords[k], _outline_coords[k + 1])
        for k in range(len(_outline_coords) - 1)
    ]

    def _jf_outline_lines(vertex):
        """The outline's own edge lines through a perimeter
        junction, and whether the junction is a true outline
        corner: every outline edge the point sits on (one
        mid-edge, two at a corner)."""
        vx, vy = vertex
        lines = []
        for (x1, y1), (x2, y2) in _outline_edges:
            dx, dy = x2 - x1, y2 - y1
            seg = dx * dx + dy * dy
            if seg < 1e-12:
                continue
            t = ((vx - x1) * dx + (vy - y1) * dy) / seg
            t = max(0.0, min(1.0, t))
            px, py = x1 + t * dx, y1 + t * dy
            if math.hypot(vx - px, vy - py) <= 0.05:
                la, lb = dy, -dx
                lines.append((la, lb, -(la * x1 + lb * y1)))
        corner = False
        for m in range(len(lines)):
            for n in range(m + 1, len(lines)):
                la1, lb1, _ = lines[m]
                la2, lb2, _ = lines[n]
                cross = abs(la1 * lb2 - la2 * lb1) / (
                    math.hypot(la1, lb1) * math.hypot(la2, lb2)
                )
                if cross > 0.25:
                    corner = True
        return lines, corner

    for _vertex, _chs in _jf_incident.items():
        if _vertex not in junctions:
            continue
        _unit_lines: list[tuple[float, float, float]] = []
        _has_perimeter = False
        for _ch in _chs:
            _pair = _ch["pair"]
            if len(_pair) == 2 and -1 not in _pair:
                _ln = pair_lines.get(_pair)
                if _ln is not None:
                    _unit_lines.append(_ln)
            elif len(_pair) == 2 and -1 in _pair:
                _has_perimeter = True
        _is_corner = False
        if _has_perimeter:
            _olines, _is_corner = _jf_outline_lines(_vertex)
            _unit_lines.extend(_olines)
        _pair_line_count = sum(
            1
            for _ch in _chs
            if len(_ch["pair"]) == 2
            and -1 not in _ch["pair"]
            and pair_lines.get(_ch["pair"]) is not None
        )
        _usable = []
        for _la, _lb, _lc in _unit_lines:
            _n2 = _la * _la + _lb * _lb
            if _n2 < 1e-12:
                continue
            _w = 1.0 / math.sqrt(_n2)
            _usable.append((_la * _w, _lb * _w, _lc * _w))
        if len(_usable) < 2:
            continue
        _ata = [[0.0, 0.0], [0.0, 0.0]]
        _atb = [0.0, 0.0]
        for _la, _lb, _lc in _usable:
            _ata[0][0] += _la * _la
            _ata[0][1] += _la * _lb
            _ata[1][0] += _la * _lb
            _ata[1][1] += _lb * _lb
            _atb[0] += -_la * _lc
            _atb[1] += -_lb * _lc
        _det = _ata[0][0] * _ata[1][1] - _ata[0][1] * _ata[1][0]
        _trace = _ata[0][0] + _ata[1][1]
        _disc = max(0.0, _trace * _trace / 4.0 - _det)
        _lam_min = _trace / 2.0 - math.sqrt(_disc)
        if _lam_min < _SURGERY_JF_MIN_LAM or abs(_det) < 1e-9:
            continue
        _tx = (_atb[0] * _ata[1][1] - _atb[1] * _ata[0][1]) / _det
        _ty = (_ata[0][0] * _atb[1] - _ata[1][0] * _atb[0]) / _det
        if max(
            abs(_la * _tx + _lb * _ty + _lc) for _la, _lb, _lc in _usable
        ) > _SURGERY_JF_RESID_MAX_M:
            continue
        if (
            math.hypot(_tx - _vertex[0], _ty - _vertex[1])
            > _SURGERY_JF_MAX_MOVE_M
        ):
            continue
        if _is_corner and (
            math.hypot(_tx - _vertex[0], _ty - _vertex[1])
            > _SURGERY_CHAIN_SNAP_MAX_M
        ):
            # A true outline corner is outline-determined: the
            # tiling's corner IS the outline vertex, and a seam
            # ending there ends at the corner. The pair line does
            # not get to slide it along one edge — measured on
            # Francisco's hull, the ridge line's extension meets
            # the west eave 5.8 m south of the corner the border
            # actually ends at (the border's tail is the gable-end
            # rake, not the ridge), and the slide amputated the
            # ridge. Mid-edge seam feet (one outline edge, or
            # collinear edges) keep the full reach: their traced
            # position is the raster's, and the line ∩ edge point
            # is the foot the planes describe (Weston's 4.0 m
            # eave slide is exactly that case).
            continue
        jf_targets[_vertex] = (_tx, _ty)
        jf_displacements[_vertex] = math.hypot(
            _tx - _vertex[0], _ty - _vertex[1]
        )
        if _pair_line_count >= 2:
            # Plane-determined: at least two of the meeting
            # planes' own lines fix this junction (a triple point,
            # or a seam crossing) — the strongest corroboration
            # the geometry offers, recorded for the chain test
            # below.
            jf_plane_determined.add(_vertex)
    jf_marked = 0
    jf_max_disp = 0.0
    for chain in chains:
        pair = chain["pair"]
        if (
            chain["snap"]
            or len(pair) != 2
            or -1 in pair
            or chain["verts"][0] == chain["verts"][-1]
            or len(chain["verts"]) < 2
            or _is_rim_chain(chain)
        ):
            continue
        line = pair_lines.get(pair)
        if line is None:
            continue
        _a_v, _b_v = chain["verts"][0], chain["verts"][-1]
        if _a_v not in jf_targets or _b_v not in jf_targets:
            continue
        _i, _j = sorted(pair)
        if _pair_step_signature(
            labels[_i], planes[_i], labels[_j], planes[_j]
        ):
            continue
        la, lb, lc = line
        norm = math.hypot(la, lb)
        _pa, _pb = jf_targets[_a_v], jf_targets[_b_v]
        if (
            abs(la * _pa[0] + lb * _pa[1] + lc) / norm
            > _SURGERY_JF_RESID_MAX_M
            or abs(la * _pb[0] + lb * _pb[1] + lc) / norm
            > _SURGERY_JF_RESID_MAX_M
        ):
            continue
        if any(
            _v not in jf_plane_determined
            and jf_displacements.get(_v, 0.0) > _SURGERY_CHAIN_SNAP_MAX_M
            for _v in (_a_v, _b_v)
        ):
            # The chain test, for a chain whose snap depends on a
            # big move of a merely line∩edge-determined junction:
            # the traced border must be a coherent displaced copy
            # of the line — its vertices' distances to the line
            # inside a band _SURGERY_JF_BAND_MAX_M wide. A border
            # that rides the line and then leaves it (Francisco's
            # hull ridge: distances 0.0 growing to 5.8 m — the
            # tail is the gable-end rake, where the two
            # territories abut at the wall and the planes never
            # meet) is a composite, and snapping it amputates the
            # part that was right. Weston's displaced borders
            # measure band widths of ~1.3 m. Chains whose big
            # moves are all plane-determined (or whose edge-
            # determined ends barely move — a fan spoke into a
            # fixed outline corner tapers by construction) are
            # exempt: their anchors are the planes' own meeting
            # points or the outline itself, so the segment
            # between them is the seam whatever the raster drew
            # in between.
            _devs = [
                abs(la * x + lb * y + lc) / norm
                for x, y in chain["verts"]
            ]
            if max(_devs) - min(_devs) > _SURGERY_JF_BAND_MAX_M:
                continue
        chain["hausdorff"] = LineString(chain["verts"]).hausdorff_distance(
            LineString([_pa, _pb])
        )
        chain["line"] = line
        chain["snap"] = True
        chain["junction_first"] = True
        jf_junction_chains.setdefault(_a_v, []).append(chain)
        jf_junction_chains.setdefault(_b_v, []).append(chain)
        jf_marked += 1
        jf_max_disp = max(
            jf_max_disp,
            math.hypot(_pa[0] - _a_v[0], _pa[1] - _a_v[1]),
            math.hypot(_pb[0] - _b_v[0], _pb[1] - _b_v[1]),
        )
    if jf_marked:
        stats["chains_junction_first"] = jf_marked
        stats["junctions_junction_first"] = len(jf_junction_chains)
        stats["junction_first_max_disp_m"] = round(jf_max_disp, 3)
    straightened = 0
    chains_split = 0
    if simplify_tol_m > 0:
        # Phase 5 straightening, labelled (raster) tilings only —
        # see the block comment above the surgery constants. A seam
        # chain the snap guards refused would ship its raster
        # staircase; instead it is broken into straightenable
        # pieces on the shared graph (corners split, never moved),
        # each piece marked for the same segment treatment as a
        # snapped chain but guided by the TLS line through its own
        # vertices. Hull tilings (tol 0) keep the Phase 2 behaviour
        # exactly. The graph's adjacency is unchanged — pieces share
        # their parent chain's pair — so graph_pairs above stands.
        rebuilt_chains: list[dict[str, Any]] = []
        for chain in chains:
            pair = chain["pair"]
            if (
                chain["snap"]
                or len(pair) != 2
                or -1 in pair
                or chain["verts"][0] == chain["verts"][-1]
                or len(chain["verts"]) < 3
                or _is_rim_chain(chain)
            ):
                rebuilt_chains.append(chain)
                continue
            pieces = _straighten_chain_pieces(chain)
            if pieces is None:
                rebuilt_chains.append(chain)
                continue
            if len(pieces) > 1:
                chains_split += 1
            straightened += sum(1 for p in pieces if p["snap"])
            rebuilt_chains.extend(pieces)
        chains = rebuilt_chains
    stats["chains_straightened"] = straightened
    if chains_split:
        stats["chains_split"] = chains_split

    incident: dict[tuple[float, float], list[dict[str, Any]]] = {}
    for chain in chains:
        incident.setdefault(chain["verts"][0], []).append(chain)
        if chain["verts"][-1] != chain["verts"][0]:
            incident.setdefault(chain["verts"][-1], []).append(chain)

    def solve_targets(clamp_m: float) -> tuple[dict, int]:
        targets: dict[tuple[float, float], tuple[float, float]] = {}
        moved = 0
        for vertex, chs in incident.items():
            if vertex not in junctions:
                continue
            lines: list[tuple[float, float, float]] = []
            for chain in chs:
                if chain["snap"]:
                    # A snapped chain contributes its pair's plane
                    # line; a straightened one (Phase 5) contributes
                    # the TLS line through its own vertices — both
                    # are recorded on the chain when it is marked.
                    line = chain.get("line") or pair_lines.get(
                        chain["pair"]
                    )
                    if line is not None:
                        lines.append(line)
                elif len(chain["pair"]) == 2 and -1 in chain["pair"]:
                    # Perimeter chain: constrain the junction to the
                    # outline edge line of its own first segment.
                    verts = chain["verts"]
                    if verts[0] == vertex:
                        (x1, y1), (x2, y2) = verts[0], verts[1]
                    else:
                        (x1, y1), (x2, y2) = verts[-1], verts[-2]
                    la, lb = y2 - y1, x1 - x2
                    lines.append((la, lb, -(la * x1 + lb * y1)))
            if not lines:
                targets[vertex] = vertex
                continue
            ata = [[0.0, 0.0], [0.0, 0.0]]
            atb = [0.0, 0.0]
            for la, lb, lc in lines:
                n2 = la * la + lb * lb
                if n2 < 1e-12:
                    continue
                w = 1.0 / math.sqrt(n2)
                la, lb, lc = la * w, lb * w, lc * w
                ata[0][0] += la * la
                ata[0][1] += la * lb
                ata[1][0] += la * lb
                ata[1][1] += lb * lb
                atb[0] += -la * lc
                atb[1] += -lb * lc
            det = ata[0][0] * ata[1][1] - ata[0][1] * ata[1][0]
            if abs(det) < 1e-9:
                # Project onto the first line with a usable normal.
                # A perimeter chain can carry a degenerate first
                # segment (zero-length, from graph contraction on
                # raster-derived tilings), whose "line" is (0, 0, c):
                # projecting onto it divided by zero and sank the
                # whole surgery. Lines with no normal carry no
                # constraint — the loop above already skips them.
                usable = [
                    line for line in lines
                    if line[0] * line[0] + line[1] * line[1] >= 1e-12
                ]
                if not usable:
                    targets[vertex] = vertex
                    continue
                la, lb, lc = usable[0]
                t = -(la * vertex[0] + lb * vertex[1] + lc) / (la * la + lb * lb)
                tx, ty = vertex[0] + la * t, vertex[1] + lb * t
            else:
                tx = (atb[0] * ata[1][1] - atb[1] * ata[0][1]) / det
                ty = (ata[0][0] * atb[1] - ata[1][0] * atb[0]) / det
            if math.hypot(tx - vertex[0], ty - vertex[1]) > clamp_m:
                tx, ty = vertex
            elif math.hypot(tx - vertex[0], ty - vertex[1]) > 0.01:
                moved += 1
            targets[vertex] = (tx, ty)
        return targets, moved


    def _repair_inversions(targets, clamp_m):
        """Joint re-solve of junction pairs whose independent targets
        invert the direction of a trace-keeping chain joining them.

        Two junctions a fraction of a metre apart can be dragged past
        each other by their own seams' lines (each junction solves
        against its incident lines alone). The connecting chain keeps
        its interior vertices, so swapped endpoints fold its trace;
        face recovery then manufactures a coincident border between
        the facets on either side — an adjacency the boundary graph
        does not have — and the partition guard vetoes the attempt,
        sacrificing unrelated snapped seams to the veto ladder. The
        pair is re-solved jointly against BOTH junctions' line sets
        with one added constraint: the solved separation along the
        chain's chord stays at least half the separation the tiling
        drew, so the trace can shorten but never fold. Pairs whose
        joint solution would travel further than the attempt clamp
        are left exactly as the independent solve put them."""

        def lines_at(vertex):
            lines = []
            for chain in incident.get(vertex, []):
                if chain["snap"]:
                    line = chain.get("line") or pair_lines.get(
                        chain["pair"])
                    if line is not None:
                        lines.append(line)
                elif len(chain["pair"]) == 2 and -1 in chain["pair"]:
                    verts = chain["verts"]
                    if verts[0] == vertex:
                        (x1, y1), (x2, y2) = verts[0], verts[1]
                    else:
                        (x1, y1), (x2, y2) = verts[-1], verts[-2]
                    la, lb = y2 - y1, x1 - x2
                    lines.append((la, lb, -(la * x1 + lb * y1)))
            return lines

        def joint_solve(u, v, tu0, tv0, min_sep):
            du = (v[0] - u[0], v[1] - u[1])
            span = math.hypot(du[0], du[1])
            d = (du[0] / span, du[1] / span)
            H = np.zeros((4, 4))
            g = np.zeros(4)
            for off, vertex in ((0, u), (2, v)):
                for la, lb, lc in lines_at(vertex):
                    n2 = la * la + lb * lb
                    if n2 < 1e-12:
                        continue
                    w = 1.0 / math.sqrt(n2)
                    nx, ny, e = la * w, lb * w, -lc * w
                    H[off][off] += nx * nx
                    H[off][off + 1] += nx * ny
                    H[off + 1][off] += nx * ny
                    H[off + 1][off + 1] += ny * ny
                    g[off] += nx * e
                    g[off + 1] += ny * e
            # A junction held by a single line leaves its block
            # rank-deficient; a vanishing anchor on the independent
            # targets completes it without moving a determined solve.
            delta = 1e-6
            for k in range(4):
                H[k][k] += delta
            g[0] += delta * tu0[0]
            g[1] += delta * tu0[1]
            g[2] += delta * tv0[0]
            g[3] += delta * tv0[1]
            C = np.array([-d[0], -d[1], d[0], d[1]])
            try:
                p = np.linalg.solve(H, g)
            except np.linalg.LinAlgError:
                return None
            if float(C @ p) >= min_sep:
                return (float(p[0]), float(p[1])), (float(p[2]),
                                                   float(p[3]))
            kkt = np.zeros((5, 5))
            kkt[:4, :4] = H
            kkt[:4, 4] = C
            kkt[4, :4] = C
            rhs = np.concatenate([g, [min_sep]])
            try:
                sol = np.linalg.solve(kkt, rhs)
            except np.linalg.LinAlgError:
                return None
            p = sol[:4]
            return (float(p[0]), float(p[1])), (float(p[2]), float(p[3]))

        pairs = []
        seen = set()
        for chain in chains:
            if chain["snap"]:
                continue
            u, v = chain["verts"][0], chain["verts"][-1]
            if u == v or u not in junctions or v not in junctions:
                continue
            key = (u, v) if u <= v else (v, u)
            if key in seen:
                continue
            seen.add(key)
            pairs.append((u, v))
        stuck = set()
        repairs = 0
        for _round in range(20):
            worst = None
            for u, v in pairs:
                key = (u, v) if u <= v else (v, u)
                if key in stuck:
                    continue
                tu = targets.get(u, u)
                tv = targets.get(v, v)
                du = (v[0] - u[0], v[1] - u[1])
                span = math.hypot(du[0], du[1])
                if span < 1e-9:
                    continue
                d = (du[0] / span, du[1] / span)
                sep = ((tv[0] - tu[0]) * d[0]
                       + (tv[1] - tu[1]) * d[1])
                if sep < 0.0 and (worst is None or sep < worst[0]):
                    worst = (sep, u, v, span)
            if worst is None:
                break
            _sep, u, v, span = worst
            key = (u, v) if u <= v else (v, u)
            solved = joint_solve(u, v, targets.get(u, u),
                                 targets.get(v, v), 0.5 * span)
            if solved is None:
                stuck.add(key)
                continue
            tu, tv = solved
            if (math.hypot(tu[0] - u[0], tu[1] - u[1]) > clamp_m
                    or math.hypot(tv[0] - v[0], tv[1] - v[1]) > clamp_m):
                stuck.add(key)
                continue
            targets[u] = tu
            targets[v] = tv
            repairs += 1
        if repairs:
            stats["junction_repairs"] = (
                stats.get("junction_repairs", 0) + repairs)
        return targets

    def attempt(clamp_m: float, use_ref_exception: bool = False):
        """One rebuild at the current snap set. Returns (regions,
        None) or (None, reason). `use_ref_exception` enables the
        fitted-reference exception in the area-drift check (see
        below); the standard ladder runs without it, and a
        with-exception rebuild competes with the ladder's result
        on the divergent ruler (see the ladder)."""
        targets, moved = solve_targets(clamp_m)
        if jf_targets:
            # Junction-first junctions keep their corroborated
            # solutions, exempt from this attempt's clamp — their
            # evidence bars (concurrence, conditioning, reach,
            # span) already arbitrated the move at marking time.
            # The override stands only while every junction-first
            # chain at the junction is still snapped: a vetoed
            # chain returns its junctions to the classic solve.
            for _vertex, _solved in jf_targets.items():
                _live = jf_junction_chains.get(_vertex) or []
                if _live and all(_ch["snap"] for _ch in _live):
                    targets[_vertex] = _solved
        if rim_circles:
            # A junction solution may move a rim vertex (its other
            # chains still carry line constraints); project the
            # moved target radially back onto the fitted circle so
            # the arc survives the solve.
            for vertex, target in list(targets.items()):
                if target == vertex:
                    continue
                for cx, cy, radius in rim_circles:
                    if abs(
                        math.hypot(vertex[0] - cx, vertex[1] - cy) - radius
                    ) > 0.12:
                        continue
                    dx, dy = target[0] - cx, target[1] - cy
                    norm = math.hypot(dx, dy)
                    if norm > 1e-9:
                        targets[vertex] = (
                            cx + radius * dx / norm,
                            cy + radius * dy / norm,
                        )
                    break
        targets = _repair_inversions(targets, clamp_m)
        rebuilt: list[LineString] = []
        for chain in chains:
            verts = chain["verts"]
            if chain["snap"]:
                a = targets.get(verts[0], verts[0])
                b = targets.get(verts[-1], verts[-1])
                if a != b:
                    rebuilt.append(LineString([a, b]))
            else:
                mapped = [
                    targets.get(v, v) if k in (0, len(verts) - 1) else v
                    for k, v in enumerate(verts)
                ]
                rebuilt.append(LineString(mapped))
        faces = [
            face for face in polygonize(unary_union(rebuilt + [outline.boundary]))
            if face.area > 1e-9 and outline.covers(face.representative_point())
        ]
        covered = sum(face.area for face in faces)
        if covered < 0.99 * outline.area:
            return None, f"faces_cover_{covered / outline.area:.3f}"
        buckets: list[list[Polygon]] = [[] for _ in range(count)]
        for face in faces:
            # Phase 5g (owner-approved 2026-11-28; diagnosed in
            # Phase 5f, results-phase5f/summary.md Workstream 2):
            # the owner is the tiling region covering the LARGEST
            # SHARE of the face, not the region that happens to
            # contain the face's representative point. A rebuilt
            # face can straddle several tiling regions, and a
            # hair-thin sliver face along an eave whose
            # representative point lands in a neighbour's thin
            # tiling strip hands the whole face — and a long
            # phantom border along the eave — to the wrong facet
            # (Maria: a 0.29 m2 sliver, 83% over facet 1's
            # territory, owned by facet 4, drawing a 9.1 m phantom
            # 1~4 valley). Largest-overlap is the assignment the
            # face's own geometry supports; the representative
            # point survives as the fallback for a face no region
            # overlaps.
            owner = -1
            best_overlap = 0.0
            for k in range(count):
                if labels[k].is_empty:
                    continue
                overlap = face.intersection(labels[k]).area
                if overlap > best_overlap:
                    best_overlap, owner = overlap, k
            if owner < 0:
                owner = _tiling_side_label(
                    face.representative_point(), labels
                )
            if owner < 0:
                return None, "unowned_face"
            buckets[owner].append(face)
        regions: list[Any] = [
            unary_union(buckets[i]) if buckets[i] else Polygon()
            for i in range(count)
        ]
        # A facet whose faces form disjoint parts cannot ship as one
        # ring. Reassign each smaller part to the neighbour sharing
        # its longest border (the union stays a single polygon and
        # the tiling stays exact); if that is impossible the attempt
        # fails and the veto ladder proceeds.
        for i in range(count):
            if regions[i].is_empty:
                continue
            parts = _polygon_parts(regions[i])
            if len(parts) <= 1:
                continue
            parts.sort(key=lambda part: -part.area)
            regions[i] = parts[0]
            for part in parts[1:]:
                best_k, best_len = -1, 0.0
                for k in range(count):
                    if k == i or regions[k].is_empty:
                        continue
                    shared_len = part.boundary.intersection(
                        regions[k].boundary
                    ).length
                    if shared_len > best_len:
                        best_len, best_k = shared_len, k
                if best_k < 0 or best_len <= 1e-9:
                    return None, "multipart_facet"
                merged_parts = _polygon_parts(
                    unary_union([regions[best_k], part])
                )
                if len(merged_parts) != 1:
                    return None, "multipart_facet"
                regions[best_k] = merged_parts[0]
                stats["parts_reassigned"] = stats.get("parts_reassigned", 0) + 1
        ratios = [
            round(regions[i].area / labels[i].area, 3) if regions[i] else 0.0
            for i in range(count)
        ]
        stats["area_ratios"] = ratios
        for i in range(count):
            if regions[i].is_empty:
                return None, f"facet_{active[i]}_lost_its_face"
            if ratios[i] < 0.6 or ratios[i] > 1.5:
                # Fitted-reference exception: the ratio band judges
                # the rebuild against the input tiling, but a tiling
                # can itself sit far from the fit (the labelling's
                # territory call is evidence, not ground truth). A
                # rebuild that fails the band yet lands no further
                # from the facet's fitted area than the tiling
                # already was is restoring the fit, not inventing
                # territory, and stands.
                if (
                    use_ref_exception
                    and ref_active is not None
                    and ref_active[i] > 0.0
                ):
                    if abs(regions[i].area - ref_active[i]) <= abs(
                        labels[i].area - ref_active[i]
                    ) + 1e-9:
                        continue
                return None, f"facet_{active[i]}_area_drift"
        stats["junctions_moved"] = moved
        stats["clamp_used_m"] = clamp_m
        # Partition-validity guard (Phase 3): the recovered faces —
        # including any multi-part reassignment above — must not
        # overlap and must not invent an adjacency the boundary graph
        # does not have. A violation fails this attempt like any
        # other, so the veto ladder proceeds and the house can still
        # fall back to today's tiling.
        violation = _surgery_partition_violation(regions, graph_pairs)
        if violation is not None:
            return None, violation
        result: list[Polygon] = list(partition)
        for i in range(count):
            result[active[i]] = regions[i]
        return result, None

    # Attempt order: full snap set at the standard clamp; then veto
    # the most-deviant snapped chain one at a time (a straightened
    # chord can amputate a small facet the chain bowed around, which
    # no junction clamp can fix — the chord, not the move, does the
    # damage); then smaller clamps. A rebuild that trades a true seam
    # for a longer doubled trace elsewhere is likewise vetoed.
    attempts: list[str] = []
    vetoed: list[str] = []
    result = None
    divergent_before = _divergent_seam_ft(labels, planes, outline)
    stats["divergent_before_ft"] = divergent_before
    # Round 9: a with-exception rebuild of the full snap set (see
    # attempt()) is a CANDIDATE, never a verdict on its own: the
    # area band can reject a rebuild that restores the fit
    # (Weston: the labelled tiling starves a facet the planes give
    # a third more territory, and the band reads the restoration
    # as drift), and it can also accept one whose seams land off
    # their lines (Francisco). The candidate therefore competes
    # with the standard ladder's result on the seam-line
    # deviation ruler (_seam_line_deviation_m — the drawing
    # gate's own measure; the divergent ruler cannot arbitrate
    # here, since a traced border scores a perfect 0.0 divergent
    # by construction), and the standard result wins ties: it is
    # the behaviour every house ships today. The candidate's
    # stats are snapshotted and only adopted if it wins.
    exc_candidate = None
    exc_stats: dict[str, Any] | None = None
    if ref_active is not None:
        import copy as _copy

        _saved_stats = _copy.deepcopy(stats)
        exc_candidate, _exc_reason = attempt(
            _SURGERY_JUNCTION_CLAMP_M, use_ref_exception=True
        )
        if exc_candidate is not None:
            exc_stats = _copy.deepcopy(stats)
        else:
            exc_candidate = None
        stats.clear()
        stats.update(_saved_stats)
    while True:
        result, reason = attempt(_SURGERY_JUNCTION_CLAMP_M)
        if result is not None:
            result_active = [result[i] for i in active]
            div_after = _divergent_seam_ft(result_active, planes, outline)
            stats["divergent_after_ft"] = div_after
            live = [ch for ch in chains if ch["snap"]]
            if div_after <= divergent_before + 2.0 or not live:
                break
            attempts.append(
                f"divergent_regressed {divergent_before} -> {div_after}"
            )
            result = None
        else:
            attempts.append(reason)
            live = [ch for ch in chains if ch["snap"]]
            if not live:
                break
        worst = max(live, key=lambda ch: ch["hausdorff"])
        worst["snap"] = False
        if worst.get("straightened"):
            stats["chains_straightened"] -= 1
        elif worst.get("junction_first"):
            stats["chains_junction_first"] -= 1
        else:
            stats["chains_snapped"] -= 1
        vetoed.append("+".join(str(active[k]) for k in sorted(worst["pair"])))
    if result is None:
        for clamp_m in (
            _SURGERY_JUNCTION_CLAMP_M / 2,
            _SURGERY_JUNCTION_CLAMP_M / 4,
        ):
            result, reason = attempt(clamp_m)
            if result is not None:
                break
            attempts.append(f"clamp {clamp_m}: {reason}")
    if vetoed:
        stats["chains_vetoed"] = vetoed
    if attempts:
        stats["earlier_attempts"] = attempts
    if exc_candidate is not None:
        exc_div = _seam_line_deviation_m(
            [exc_candidate[i] for i in active], planes
        )
        std_div = (
            _seam_line_deviation_m(
                [result[i] for i in active], planes
            )
            if result is not None
            else None
        )
        if std_div is None or exc_div < std_div:
            result = exc_candidate
            if exc_stats is not None:
                stats.clear()
                stats.update(exc_stats)
            stats["divergent_before_ft"] = divergent_before
            stats["divergent_after_ft"] = exc_div
            stats["reference_exception"] = True
            stats.pop("chains_vetoed", None)
            stats.pop("earlier_attempts", None)
    if result is None:
        return fallback("attempts_exhausted: " + "; ".join(attempts))
    return [_dedupe_ring_points(polygon) for polygon in result], stats


def _classify_pair_local_chord(
    geom_i: Polygon,
    plane_i: tuple[float, float, float],
    pitch_i: float,
    geom_j: Polygon,
    plane_j: tuple[float, float, float],
    pitch_j: float,
    allow_step: bool = True,
) -> str | None:
    """Classify a facet pair's shared edge with a LOCAL chord test
    (the Phase 1 prototype's classify_pair_local): the seam itself
    comes from _shared_edge_span, but the verdict is re-derived at
    the seam midpoint by stepping 1 m perpendicular into each facet —
    the side of the intersection line that facet actually occupies —
    and comparing the planes' heights there against the seam height.
    The verdict depends only on the two planes and the seam, not on
    either polygon's representative point, so a pair keeps its class
    when the polygons are rebuilt. (_shared_edge_span's own verdict
    steps toward each polygon's representative point, which made the
    same pair of planes flip class when a polygon changed shape:
    measured on Miramar, the valley the fitter reported at 59.6 ft
    classified as hip on the drawing partition.) The span's verdict
    survives only where the local test cannot be evaluated (parallel
    planes — a flat pair's pitch-change seam — or an indeterminate
    side). Returns None when the pair shares no span at all."""
    if allow_step and _pair_step_signature(geom_i, plane_i, geom_j, plane_j):
        # Phase 5e step pair: the border is a physical step between
        # two sections of the same slope at different heights, drawn
        # along the tiling border itself. The span seam
        # _shared_edge_span would report follows the planes'
        # intersection line — metres to tens of metres away for
        # this pair — and the chord test around it classifies a
        # line that is not the border (Ave148's step seams read as
        # phantom valley). The step class is the drawing model's
        # pitch_change; the caller still sums the pair's real
        # chain lengths.
        #
        # The step interpretation belongs to borders a DISCOVERED
        # facet owns: that border is a construction of the
        # labelling tiling, not a seam the fitter measured. A pair
        # of fitted facets keeps the chord classification it has
        # always shipped with — reclassifying fitted seams would
        # silently rewrite production totals (Ave148's fitted step
        # pair is part of its production valley figure). Callers
        # pass allow_step=False for fitted~fitted pairs (see
        # _graph_edge_totals' step_from_index).
        return "pitch_change"
    span = _shared_edge_span(
        geom_i, plane_i[0], plane_i[1], plane_i[2], pitch_i,
        geom_j, plane_j[0], plane_j[1], plane_j[2], pitch_j,
    )
    if span is None:
        return None
    _length_m, live_class, seam = span
    line = _plane_intersection_line(plane_i, plane_j)
    if line is None or seam is None or seam.is_empty:
        return live_class
    la, lb, lc = line
    norm = math.hypot(la, lb)
    nx, ny = la / norm, lb / norm
    (x0, y0), (x1, y1) = seam.coords[0], seam.coords[-1]
    mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    edge_z = plane_i[0] * mx + plane_i[1] * my + plane_i[2]
    chord = 0.0
    for geom, plane in ((geom_i, plane_i), (geom_j, plane_j)):
        # Which side of the line does this facet occupy? Probe both
        # sides: the occupied side's probe lands inside the facet.
        # (A plain distance threshold cannot decide this — a probe
        # 0.5 m across the seam is also within 0.5 m of THIS facet's
        # boundary, which flips the chord test's sign on symmetric
        # roofs.) Fall back to the nearer probe, then to the
        # representative point's side.
        probes = {}
        for sign in (1.0, -1.0):
            probe = Point(mx + sign * nx * 0.5, my + sign * ny * 0.5)
            probes[sign] = (geom.covers(probe), geom.distance(probe))
        covered = [sign for sign, (cov, _d) in probes.items() if cov]
        if len(covered) == 1:
            inside = covered[0]
        elif abs(probes[1.0][1] - probes[-1.0][1]) > 1e-9:
            inside = 1.0 if probes[1.0][1] < probes[-1.0][1] else -1.0
        else:
            rep = geom.representative_point()
            side = (rep.x - mx) * nx + (rep.y - my) * ny
            if abs(side) <= 1e-9:
                return live_class
            inside = 1.0 if side > 0 else -1.0
        px, py = mx + inside * nx * 1.0, my + inside * ny * 1.0
        chord += (plane[0] * px + plane[1] * py + plane[2]) / 2.0
    flat_pair = pitch_i < 5.0 and pitch_j < 5.0
    if flat_pair or abs(edge_z - chord) <= 0.03:
        return "pitch_change"
    if edge_z > chord:
        dz = plane_i[0] * plane_j[1] - plane_j[0] * plane_i[1]
        dx, dy = -plane_i[1] + plane_j[1], plane_i[0] - plane_j[0]
        horizontal = math.hypot(dx, dy)
        slope_along = abs(dz) / horizontal if horizontal > 1e-9 else 0.0
        return _peak_class(
            slope_along,
            math.hypot(plane_i[0], plane_i[1]),
            math.hypot(plane_j[0], plane_j[1]),
        )
    return "valley"


def _classify_pair_curved_chord(
    geom_c: Polygon,
    surf: dict[str, Any],
    plane_c: tuple[float, float, float],
    pitch_c: float,
    geom_o: Polygon,
    plane_o: tuple[float, float, float],
    pitch_o: float,
) -> str | None:
    """Classify a curved facet's shared edge with a plane facet.
    _shared_edge_span (run on the tangent pseudo-plane) supplies
    the seam geometry, but the verdict is re-derived from the
    SURFACE: the chord test steps 1 m perpendicular from the seam
    midpoint into each facet — surface height on the curved side,
    plane height on the other — and the ridge/hip split reads the
    slope along the seam from the two surfaces' own gradients at
    the midpoint, averaged exactly as the plane path averages the
    two planes' gradients. Mirrors _classify_pair_local_chord's
    verdicts on the terms a curved surface can honestly offer."""
    span = _shared_edge_span(
        geom_c, plane_c[0], plane_c[1], plane_c[2], pitch_c,
        geom_o, plane_o[0], plane_o[1], plane_o[2], pitch_o,
    )
    if span is None:
        return None
    _length_m, live_class, seam = span
    if seam is None or seam.is_empty:
        return live_class
    (x0, y0), (x1, y1) = seam.coords[0], seam.coords[-1]
    mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    seg_len = math.hypot(x1 - x0, y1 - y0)
    if seg_len <= 1e-9:
        return live_class
    ux, uy = (x1 - x0) / seg_len, (y1 - y0) / seg_len
    nx, ny = -uy, ux
    edge_z = (
        float(_curved_surface_z(surf, mx, my))
        + (plane_o[0] * mx + plane_o[1] * my + plane_o[2])
    ) / 2.0
    chord = 0.0
    for geom, is_curved in ((geom_c, True), (geom_o, False)):
        probes = {}
        for sign in (1.0, -1.0):
            probe = Point(mx + sign * nx * 0.5, my + sign * ny * 0.5)
            probes[sign] = (geom.covers(probe), geom.distance(probe))
        covered = [sign for sign, (cov, _d) in probes.items() if cov]
        if len(covered) == 1:
            inside = covered[0]
        elif abs(probes[1.0][1] - probes[-1.0][1]) > 1e-9:
            inside = 1.0 if probes[1.0][1] < probes[-1.0][1] else -1.0
        else:
            rep = geom.representative_point()
            side = (rep.x - mx) * nx + (rep.y - my) * ny
            if abs(side) <= 1e-9:
                return live_class
            inside = 1.0 if side > 0 else -1.0
        px, py = mx + inside * nx * 1.0, my + inside * ny * 1.0
        if is_curved:
            chord += float(_curved_surface_z(surf, px, py)) / 2.0
        else:
            chord += (plane_o[0] * px + plane_o[1] * py + plane_o[2]) / 2.0
    flat_pair = pitch_c < 5.0 and pitch_o < 5.0
    if flat_pair or abs(edge_z - chord) <= 0.03:
        return "pitch_change"
    if edge_z > chord:
        ga, gb = _curved_surface_grad(surf, mx, my)
        slope_along = abs(
            ((ga * ux + gb * uy) + (plane_o[0] * ux + plane_o[1] * uy)) / 2.0
        )
        return _peak_class(
            slope_along,
            math.hypot(ga, gb),
            math.hypot(plane_o[0], plane_o[1]),
        )
    return "valley"


# ---------------------------------------------------------------------
# Perimeter totals (Phase 5b): single-counting + eave/rake classes.
#
# Classification: a perimeter segment is an EAVE unless the facet's
# water runs ALONG it. Two tests, both read off the facet's fitted
# plane — no house-specific constants:
#
# * Parallel: the downslope direction's component along the segment
#   is at least half the downslope (|cos| >= 0.5, the cone the
#   totals have always used). Across-slope segments fail here and
#   are eaves.
# * Non-draining: the downslope's component along the segment's
#   OUTWARD normal is at most _PERIMETER_RAKE_MAX_OUTWARD_FLOW.
#   A true gable end's dip is parallel to its rake, so its outward
#   flow is ~0 (fitted planes put it within a few hundredths on
#   every validation house); an oblique hip facet whose bottom
#   edge the water DOES drain off — Miramar's big south-east slope
#   runs ~16 degrees off its eave line — sits at +0.23..+0.27.
#   The old alignment-only rule called those segments rakes
#   (Miramar rake 258.6 ft against a 7.9 ft pro figure); the flow
#   test is what separates them.
_PERIMETER_RAKE_MAX_OUTWARD_FLOW = 0.15

# How far off the outline a facet's perimeter chain may run and
# still claim that stretch of outline (see _perimeter_totals).
# Graph construction and micro-segment contraction displace a
# shipped chain by centimetres at most (Phase 5b measured 4.6 cm
# worst case); the tolerance must clear that, and overlapping
# claims resolve by chain distance, so a generous value cannot
# steal a neighbouring facet's stretch.
_PERIMETER_CLAIM_TOLERANCE_M = 0.10


def _outward_normal(
    polygon: Polygon, mx: float, my: float, ux: float, uy: float
) -> tuple[float, float]:
    """Unit normal of the segment through (mx, my) with direction
    (ux, uy), pointing AWAY from ``polygon``'s interior. Decided by
    probing 5 cm to each side and asking which side the polygon
    covers — coverage, not distance: a probe just across a hairline
    boundary is still within centimetres of the polygon, and a
    representative-point side test flips on concave polygons.
    Falls back to the representative point's side when both probes
    land on the same side (a neck thinner than the probe offset)."""
    px, py = -uy, ux
    plus = polygon.covers(Point(mx + px * 0.05, my + py * 0.05))
    minus = polygon.covers(Point(mx - px * 0.05, my - py * 0.05))
    if plus and not minus:
        return -px, -py
    if minus and not plus:
        return px, py
    rep = polygon.representative_point()
    side = (rep.x - mx) * px + (rep.y - my) * py
    return (-px, -py) if side > 0 else (px, py)


def _perimeter_edge_class(
    a: float, b: float, ux: float, uy: float, nx: float, ny: float
) -> str:
    """Eave/rake verdict for one perimeter segment of the facet
    whose plane gradient is (a, b): (ux, uy) is the segment's unit
    direction and (nx, ny) its outward unit normal. A flat facet's
    perimeter is all eave. Otherwise the segment is a RAKE only
    when the downslope runs along it without draining across it
    (a gable end); every segment the facet drains across —
    straight out or obliquely — is an EAVE."""
    gradient = math.hypot(a, b)
    if gradient <= 1e-6:
        return "eave"
    downslope_x, downslope_y = -a / gradient, -b / gradient
    alignment = abs(ux * downslope_x + uy * downslope_y)
    if alignment < 0.5:
        return "eave"
    outward_flow = downslope_x * nx + downslope_y * ny
    if outward_flow > _PERIMETER_RAKE_MAX_OUTWARD_FLOW:
        return "eave"
    # The inward side needs a bound too (D1 perimeter leak,
    # pro-comparison 2026-12-08): the old one-sided test let ANY
    # inward-flowing diagonal pass as a rake, and on near-flat
    # sections — whose fitted gradient direction is noise — that
    # is how Ballantrae's flat roof shipped 173 ft of rake
    # (cross-flow −0.65..−0.76 at alignment 0.65–0.76) and
    # Heron's flat section 16 ft (−0.36..−0.38 at 0.93), while
    # eave ran short at 7 of 9 houses. But the inward bound must
    # scale with alignment, not sit at the outward 0.15: a real
    # gable end whose plan is rotated against the slope direction
    # legitimately runs at cross-flow −0.27 with alignment 0.96
    # (Miramar's 4.3/12 gable chain; Francisco's cover edge sits
    # at −0.15/0.99). The bound below — the downslope may lean
    # at most ~19° inward off the segment line — separates the
    # two populations with room on both sides.
    if outward_flow < -0.35 * alignment:
        return "eave"
    return "rake"


def _perimeter_totals(
    by_pair: dict[frozenset, list[dict[str, Any]]],
    polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    outline: Polygon,
    curved: dict[int, dict[str, Any]] | None = None,
    intervals_out: list[dict[str, Any]] | None = None,
) -> dict[str, float]:
    """Eave/rake totals (feet) for the tiling's perimeter, each
    physical edge counted exactly once, measured ON THE OUTLINE.

    The boundary graph nodes every boundary it is given — the
    outline's and each facet ring's — so where a ring runs parallel
    to the outline a hair inside it, the graph carries TWO traces
    of one physical edge, both labelled {-1, i}: the outline's own
    trace and the ring's. Summing chain lengths counts the
    perimeter twice wherever that happens (the labelled path's
    straightened rings run micrometres inside the outline around
    whole houses — Phase 4 counted 115 m of Miramar perimeter
    against its 85.9 m outline, Phase 5a 169 m). The traces sit at
    micrometre-to-millimetre offsets, so no distance filter can
    separate the true trace from its echo; but both traces CLAIM
    the same stretch of outline. So the outline is cut at every
    point where any facet's claim starts or ends — a facet claims
    the stretches within _PERIMETER_CLAIM_TOLERANCE_M of its
    perimeter chains — and each atomic interval between cuts goes
    to the facet whose chains run nearest its midpoint. The
    interval's own outline geometry — a single trace, the survey
    line — is then measured and classified per segment with the
    owning facet's plane. An interval no chain claims (a ring the
    graph displaced past the tolerance) falls to the facet the
    tiling has just inside the outline there, so the counted
    perimeter still covers the outline exactly once.

    The assignment runs on linear references (project /
    interpolate / substring along the outline), never on line
    differences: claim geometry clipped from the outline differs
    from it by floating-point dust, and GEOS line difference
    silently fails to subtract such near-coincident lines —
    measured on Maria, a difference-based version recounted a
    third of the outline.

    When `intervals_out` is given, one record per COUNTED segment
    is appended (same segments, same order, same lengths as the
    totals above — the gutter derivation reads the shipped
    perimeter from here, never from a second measurement): the
    owning facet, the eave/rake class, the segment endpoints in
    local metres, its outline distances, plan and 3D lengths in
    feet, the facet-plane height at its midpoint, the downslope's
    outward flow across it (1 = water leaves straight out,
    0 = along the edge, negative = water enters across it), and
    the local pitch in degrees."""
    from shapely.ops import substring, unary_union

    totals = {"eave": 0.0, "rake": 0.0}
    outline_line = outline.boundary
    total_length = outline_line.length
    if total_length <= 0:
        return totals
    facet_chains: dict[int, Any] = {}
    cuts = {0.0, total_length}
    # No interval may cross an outline vertex: a corner-straddling
    # interval would be measured with one facet's plane while its
    # far piece lies on the neighbouring facet's edge (a square hip
    # roof grew 1.1 ft of phantom rake that way).
    for coord in outline_line.coords:
        cuts.add(outline_line.project(Point(coord)))
    for pair, pair_chains in by_pair.items():
        if -1 not in pair:
            continue
        i = next(k for k in pair if k != -1)
        chain_lines = [
            LineString(chain["verts"])
            for chain in pair_chains
            if len(chain["verts"]) >= 2
        ]
        if not chain_lines:
            continue
        chains_union = unary_union(chain_lines)
        facet_chains[i] = chains_union
        covered = outline_line.intersection(
            chains_union.buffer(_PERIMETER_CLAIM_TOLERANCE_M)
        )
        for component in _line_components(covered):
            if component.length <= 1e-9:
                continue
            for coord in (component.coords[0], component.coords[-1]):
                cuts.add(outline_line.project(Point(coord)))
    if not facet_chains:
        return totals
    ordered_cuts = sorted(cuts)
    intervals: list[tuple[float, float, int]] = []
    for start, end in zip(ordered_cuts, ordered_cuts[1:]):
        if end - start < 1e-9:
            continue
        mid_distance = (start + end) / 2.0
        midpoint = outline_line.interpolate(mid_distance)
        owner, best = -1, math.inf
        for i, chains_union in facet_chains.items():
            distance = chains_union.distance(midpoint)
            if distance < best:
                owner, best = i, distance
        if owner < 0 or best > _PERIMETER_CLAIM_TOLERANCE_M:
            owner = _tiling_side_label(
                _outline_interior_probe(outline, outline_line, mid_distance),
                polygons,
            )
        if owner >= 0:
            intervals.append((start, end, owner))
    # Group consecutive intervals of one facet into runs (the first
    # and last runs merge when the same facet owns both sides of
    # the outline's zero point). A run shorter than 0.3 m in total
    # is corner noise — a sliver claim at a junction — and does not
    # count. Within a run, the service's long-standing 0.3 m
    # segment floor applies as in _compute_edge_lengths: it drops
    # the claim-bleed slivers at corners (at most ~0.2 m per
    # corner) and the county outlines' shortest wiggle segments,
    # the same convention the chain totals used.
    runs: list[tuple[int, list[tuple[float, float]]]] = []
    for start, end, owner in intervals:
        if runs and runs[-1][0] == owner:
            runs[-1][1].append((start, end))
        else:
            runs.append((owner, [(start, end)]))
    if len(runs) > 1 and runs[0][0] == runs[-1][0]:
        runs[0][1].extend(runs[-1][1])
        runs.pop()
    for owner, spans in runs:
        if sum(end - start for start, end in spans) < 0.3:
            continue
        a, b, _c = plane_models[owner]
        surf = curved.get(owner) if curved else None
        for start, end in spans:
            piece = substring(outline_line, start, end)
            for component in _line_components(piece):
                coords = list(component.coords)
                for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
                    span = math.hypot(x1 - x0, y1 - y0)
                    if span < 0.3:
                        continue
                    ux, uy = (x1 - x0) / span, (y1 - y0) / span
                    nx, ny = _outward_normal(
                        outline, (x0 + x1) / 2.0, (y0 + y1) / 2.0, ux, uy
                    )
                    if surf is not None:
                        # A curved owner's downslope is local: the
                        # surface gradient at the segment midpoint.
                        ga, gb = _curved_surface_grad(
                            surf, (x0 + x1) / 2.0, (y0 + y1) / 2.0
                        )
                    else:
                        ga, gb = a, b
                    slope_along = ga * ux + gb * uy
                    length_ft = (
                        span * math.sqrt(1.0 + slope_along * slope_along)
                        * _FT_PER_M
                    )
                    cls = _perimeter_edge_class(ga, gb, ux, uy, nx, ny)
                    totals[cls] += length_ft
                    if intervals_out is not None:
                        grad = math.hypot(ga, gb)
                        if grad > 1e-6:
                            flow = (-ga / grad) * nx + (-gb / grad) * ny
                        else:
                            flow = 0.0
                        mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
                        if surf is not None:
                            z_mid = float(_curved_surface_z(surf, mx, my))
                            z0 = float(_curved_surface_z(surf, x0, y0))
                            z1 = float(_curved_surface_z(surf, x1, y1))
                        else:
                            c = plane_models[owner][2]
                            z_mid = a * mx + b * my + c
                            z0 = a * x0 + b * y0 + c
                            z1 = a * x1 + b * y1 + c
                        intervals_out.append({
                            "s0": outline_line.project(Point(x0, y0)),
                            "s1": outline_line.project(Point(x1, y1)),
                            "owner": owner,
                            "cls": cls,
                            "x0": x0, "y0": y0, "x1": x1, "y1": y1,
                            "plan_ft": span * _FT_PER_M,
                            "len3d_ft": length_ft,
                            "z_m": z_mid,
                            "z0_m": z0,
                            "z1_m": z1,
                            "flow": flow,
                            "pitch_deg": math.degrees(math.atan(grad)),
                        })
    return totals


def _outline_interior_probe(
    outline: Polygon, outline_line: Any, distance_along: float
) -> Point:
    """A point 2 cm INSIDE the outline at the given distance along
    its boundary: the probe _tiling_side_label reads to name the
    facet owning an unclaimed outline stretch. The inward side is
    decided by _outward_normal against the local boundary
    direction."""
    midpoint = outline_line.interpolate(distance_along)
    ahead = outline_line.interpolate(
        min(distance_along + 0.05, outline_line.length)
    )
    behind = outline_line.interpolate(max(distance_along - 0.05, 0.0))
    ux, uy = ahead.x - behind.x, ahead.y - behind.y
    norm = math.hypot(ux, uy)
    if norm <= 1e-9:
        return midpoint
    nx, ny = _outward_normal(outline, midpoint.x, midpoint.y, ux / norm, uy / norm)
    return Point(midpoint.x - nx * 0.02, midpoint.y - ny * 0.02)


def _graph_edge_totals(
    polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    outline: Polygon,
    curved: dict[int, dict[str, Any]] | None = None,
    step_from_index: int | None = None,
    intervals_out: list[dict[str, Any]] | None = None,
) -> dict[str, float]:
    """EagleView-style edge totals measured on the drawing's boundary
    graph itself: for each facet pair, the summed 3D length of the
    chains they share in the emitted tiling, classified once per pair
    by the local chord test (_classify_pair_local_chord); the
    perimeter is measured separately by _perimeter_totals, which
    counts each physical edge once on the outline itself and splits
    eave/rake with _perimeter_edge_class, as _compute_edge_lengths
    does. Measuring the graph —
    instead of re-running the polygon-sensitive _shared_edge_span on
    reshaped polygons — means the totals describe exactly the lines
    the drawing ships, and a pair's class cannot drift when a polygon
    is rebuilt. Chains shorter than _GRAPH_MIN_SEAM_M are corner
    noise and do not count toward a pair's total.

    `step_from_index` bounds the Phase 5e step classification:
    only a pair touching a facet at or beyond that index (the
    discovered facets, in the labelled tiling's index space) may
    classify as a step (pitch_change) — a pair of fitted facets
    keeps its chord-test class. The hull call passes its facet
    count (no discovered facets exist there); the labelled call
    passes the fitted-facet count. None leaves every pair
    eligible, the pre-gate behaviour.

    `intervals_out` is passed through to _perimeter_totals: the
    gutter derivation reads the counted perimeter segments from
    it, so gutter length and the shipped eave total are measured
    from the same segments by the same code."""
    totals = {
        "ridge": 0.0, "hip": 0.0, "valley": 0.0,
        "eave": 0.0, "rake": 0.0, "pitch_change": 0.0,
    }
    graph = _boundary_chains(polygons, outline)
    by_pair: dict[frozenset, list[dict[str, Any]]] = {}
    for chain in graph["chains"]:
        if len(chain["pair"]) == 2:
            by_pair.setdefault(chain["pair"], []).append(chain)

    def chain_plan_length(chain: dict[str, Any]) -> float:
        verts = chain["verts"]
        return sum(
            math.hypot(x1 - x0, y1 - y0)
            for (x0, y0), (x1, y1) in zip(verts, verts[1:])
        )

    for pair, pair_chains in by_pair.items():
        if -1 in pair:
            # Perimeter: measured once, on the outline, below —
            # summing these chains would count every edge whose
            # facet ring runs parallel to the outline twice (the
            # outline's trace plus the ring's; see _perimeter_totals).
            continue
        i, j = sorted(pair)
        surf_i = curved.get(i) if curved else None
        surf_j = curved.get(j) if curved else None
        if surf_i is not None or surf_j is not None:
            # Phase 5d: a curved pair is classified on the surface
            # (see _classify_pair_curved_chord), and each segment's
            # rise is the average of the two sides' own rises —
            # the surface's height difference on the curved side,
            # the plane's on the other — the same averaging the
            # plane path applies to the two gradients.
            if surf_i is not None:
                classification = _classify_pair_curved_chord(
                    polygons[i], surf_i, plane_models[i], pitches[i],
                    polygons[j], plane_models[j], pitches[j],
                )
            else:
                classification = _classify_pair_curved_chord(
                    polygons[j], surf_j, plane_models[j], pitches[j],
                    polygons[i], plane_models[i], pitches[i],
                )
            if classification is None:
                continue

            def _dz(k: int, surf: Any, x0: float, y0: float, x1: float, y1: float) -> float:
                if surf is not None:
                    return float(
                        _curved_surface_z(surf, x1, y1)
                    ) - float(_curved_surface_z(surf, x0, y0))
                a_k, b_k, _c_k = plane_models[k]
                return a_k * (x1 - x0) + b_k * (y1 - y0)

            length_m = 0.0
            for chain in pair_chains:
                if chain_plan_length(chain) < _GRAPH_MIN_SEAM_M:
                    continue
                verts = chain["verts"]
                for (x0, y0), (x1, y1) in zip(verts, verts[1:]):
                    dz = (
                        _dz(i, surf_i, x0, y0, x1, y1)
                        + _dz(j, surf_j, x0, y0, x1, y1)
                    ) / 2.0
                    length_m += math.hypot(math.hypot(x1 - x0, y1 - y0), dz)
            totals[classification] += length_m * _FT_PER_M
            continue
        classification = _classify_pair_local_chord(
            polygons[i], plane_models[i], pitches[i],
            polygons[j], plane_models[j], pitches[j],
            allow_step=(
                step_from_index is None
                or i >= step_from_index
                or j >= step_from_index
            ),
        )
        if classification is None:
            continue
        a_i, b_i, _ = plane_models[i]
        a_j, b_j, _ = plane_models[j]
        length_m = 0.0
        for chain in pair_chains:
            if chain_plan_length(chain) < _GRAPH_MIN_SEAM_M:
                continue
            verts = chain["verts"]
            for (x0, y0), (x1, y1) in zip(verts, verts[1:]):
                dx, dy = x1 - x0, y1 - y0
                dz = ((a_i + a_j) / 2.0) * dx + ((b_i + b_j) / 2.0) * dy
                length_m += math.hypot(math.hypot(dx, dy), dz)
        totals[classification] += length_m * _FT_PER_M
    perimeter = _perimeter_totals(
        by_pair, polygons, plane_models, outline, curved=curved,
        intervals_out=intervals_out,
    )
    totals["eave"] = perimeter["eave"]
    totals["rake"] = perimeter["rake"]
    return {key: round(value, 1) for key, value in totals.items()}


# ---------------------------------------------------------------------
# Emitted-geometry edge totals (Phase 5j — benchmark patterns P2/P3).
#
# Until 5j the shipped edge totals were measured on the tiling
# BEFORE emission conditioning (_condition_polygons_for_emission)
# and the converter-frame repair pass reshaped the rings, so the
# numbers and the picture described two slightly different roofs —
# and two emissions of one fit could disagree (the benchmark
# audit's P2: Maria's rake +598% at an exact eave+rake total;
# 2875's ridge 49.0 vs 72.5 across payloads). The engine below
# runs LAST, on the exact rings that ship (rebuilt from the final
# serialized boundary_latlon), so the totals, the per-edge classes
# emitted with each facet, and the drawing are one geometry by
# construction. It mirrors _graph_edge_totals' measurement
# conventions (same chain floors, same dz averaging, same
# perimeter engine) with ONE classifier for pair seams:
# _classify_emitted_pair. Areas stay plane-based, as they have
# always been — only the edge totals move to the emitted rings.
# ---------------------------------------------------------------------

# A facet counts as near-flat for the cover-junction test at the
# pipeline's own flat-pair threshold (see _shared_edge_span).
_COVER_JUNCTION_FLAT_PITCH_DEG = 5.0
# Drainage-flow evidence: a facet's downslope counts as flowing
# toward a seam only when its component along the seam's inward
# normal exceeds this share of the full downslope — below it the
# facet drains essentially along the seam, not into it.
_EMITTED_FLOW_TOWARD_MIN = 0.02
# A both-sides-drain-away seam is re-read as a peak (ridge/hip)
# only when the shipped seam actually lies on the two planes'
# intersection line; a border far from the line is a tiling
# border between sections, not a feature — a pitch change.
_EMITTED_PEAK_LINE_MAX_DIST_M = 1.0

# A ring segment whose midpoint sits within this distance of the
# union outline's boundary lies ON the outline (the hugging
# tolerance _segment_neighbours uses): it is a perimeter edge,
# classified eave/rake, never with a seam class (see
# _emitted_edge_classes).
_EMITTED_OUTLINE_TOL_M = 0.05

# An on-outline segment attributed to a pair keeps the pair's
# seam class when it lies on the pair's own intersection line
# (within this distance): the shipped rings are lat/lon roundings
# traced per facet, so a genuine seam can sit in a hairline crack
# along the union boundary of the rounded rings (Ave Maria
# 148th's main ridge: both traces hug the boundary, distance to
# the planes' line ~0). The gable-end traces the outline rule
# exists to catch sit 1.9-2.5 m off their pair's line (the two
# slopes' intersection is the ridge, not the gable line they
# both end at), so half a metre separates the populations.
_EMITTED_OUTLINE_SEAM_LINE_MAX_DIST_M = 0.5


def _on_outline(outline: Polygon, mx: float, my: float) -> bool:
    """True when the point lies on the outline's boundary, within
    the hugging tolerance."""
    return outline.boundary.distance(Point(mx, my)) <= _EMITTED_OUTLINE_TOL_M


def _on_pair_seam_line(
    plane_i: tuple[float, float, float],
    plane_j: tuple[float, float, float],
    mx: float,
    my: float,
) -> bool:
    """True when (mx, my) lies on the two planes' intersection
    line — the segment is (a rounding of) the pair's actual seam.
    Parallel planes have no line to check against; the seam
    reading stands. A pair involving a near-flat facet (below
    the flat-pair pitch, 5°) also stands: its intersection line
    with a pitched plane is an ill-conditioned contour line that
    can sit metres from the pair's actual border (Hialeah 839's
    pitched/flat ridge seam measures 1.57 m off it), so the line
    test has nothing to say there."""
    if min(
        math.hypot(plane_i[0], plane_i[1]),
        math.hypot(plane_j[0], plane_j[1]),
    ) < math.tan(math.radians(_COVER_JUNCTION_FLAT_PITCH_DEG)):
        return True
    line = _plane_intersection_line(plane_i, plane_j)
    if line is None:
        return True
    la, lb, lc = line
    dist = abs(la * mx + lb * my + lc) / math.hypot(la, lb)
    return dist <= _EMITTED_OUTLINE_SEAM_LINE_MAX_DIST_M


def _facet_side_sign(
    geom: Polygon, mx: float, my: float, nx: float, ny: float
) -> float | None:
    """Which side of the line through (mx, my) with unit normal
    (nx, ny) the facet occupies: +1.0 / -1.0, probing exactly as
    _classify_pair_local_chord does (a covered probe wins, then
    the nearer probe, then the representative point's side); None
    when even the representative point sits on the line."""
    probes = {}
    for sign in (1.0, -1.0):
        probe = Point(mx + sign * nx * 0.5, my + sign * ny * 0.5)
        probes[sign] = (geom.covers(probe), geom.distance(probe))
    covered = [sign for sign, (cov, _d) in probes.items() if cov]
    if len(covered) == 1:
        return covered[0]
    if abs(probes[1.0][1] - probes[-1.0][1]) > 1e-9:
        return 1.0 if probes[1.0][1] < probes[-1.0][1] else -1.0
    rep = geom.representative_point()
    side = (rep.x - mx) * nx + (rep.y - my) * ny
    if abs(side) <= 1e-9:
        return None
    return 1.0 if side > 0 else -1.0


def _flow_toward_seam(
    plane: tuple[float, float, float],
    inside_sign: float,
    nx: float,
    ny: float,
) -> float:
    """Signed drainage evidence for one facet at a seam: the
    facet's unit downslope projected on the seam's INWARD unit
    normal, negated — positive when the facet's water flows
    toward the seam, negative when it flows away from it, 0 for a
    dead-flat facet (no directed flow)."""
    a, b, _c = plane
    grad = math.hypot(a, b)
    if grad <= 1e-9:
        return 0.0
    down_x, down_y = -a / grad, -b / grad
    return -(down_x * inside_sign * nx + down_y * inside_sign * ny)


def _classify_emitted_pair(
    geom_i: Polygon,
    plane_i: tuple[float, float, float],
    pitch_i: float,
    geom_j: Polygon,
    plane_j: tuple[float, float, float],
    pitch_j: float,
    allow_step: bool = True,
) -> str | None:
    """The single geometric classifier for a SHIPPED seam (5j/P3).

    Verdict order: the Phase 5e step signature (D3, 2026-12-08:
    a step pair's border is a roof-to-wall riser and classifies
    as step or wall by _step_pair_class — the pro reports carry
    both as their own line items, and folding them into
    pitch_change, or into the chord class for fitted pairs, is
    what made edge_lengths_lf deny step/wall at every house);
    then the local chord verdict on the emitted
    polygons; then — for a valley verdict only — the drainage
    test. A valley is a channel: BOTH facets must drain into the
    seam. Where the chord test reads a seam as a valley but the
    flow disagrees, the seam is not a channel:

    * one facet drains across the seam and the other drains away
      from it (crossing flow): where a near-flat section dies
      into a slope — a patio cover against the main roof — that
      is a COVER JUNCTION; between two sloped sections it is a
      pitch change;
    * both facets drain away: the seam is a raised border — the
      planes' own peak (ridge/hip by the slope along the seam)
      when the shipped seam lies on their intersection line,
      else a pitch change.

    No Phase-3 gate constant is read or moved here; this is
    classification of geometry that already shipped."""
    if allow_step and _pair_step_signature(geom_i, plane_i, geom_j, plane_j):
        return _step_pair_class(geom_i, plane_i, geom_j, plane_j)
    base = _classify_pair_local_chord(
        geom_i, plane_i, pitch_i, geom_j, plane_j, pitch_j,
        allow_step=False,
    )
    if base != "valley":
        return base
    line = _plane_intersection_line(plane_i, plane_j)
    if line is None:
        return base
    span = _shared_edge_span(
        geom_i, plane_i[0], plane_i[1], plane_i[2], pitch_i,
        geom_j, plane_j[0], plane_j[1], plane_j[2], pitch_j,
    )
    if span is None or span[2] is None or span[2].is_empty:
        return base
    seam = span[2]
    (x0, y0), (x1, y1) = seam.coords[0], seam.coords[-1]
    mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    la, lb, lc = line
    norm = math.hypot(la, lb)
    nx, ny = la / norm, lb / norm
    flows: list[float] = []
    for geom, plane in ((geom_i, plane_i), (geom_j, plane_j)):
        inside = _facet_side_sign(geom, mx, my, nx, ny)
        if inside is None:
            return base
        flows.append(_flow_toward_seam(plane, inside, nx, ny))
    toward_i = flows[0] > _EMITTED_FLOW_TOWARD_MIN
    toward_j = flows[1] > _EMITTED_FLOW_TOWARD_MIN
    if toward_i and toward_j:
        return "valley"
    if not toward_i and not toward_j:
        # Both facets drain away from the seam: a raised border.
        # It is the planes' peak when the shipped seam lies on
        # their intersection line; otherwise it is a tiling border
        # between sections — a pitch change, not a channel and
        # not a peak.
        line_dist = abs(la * mx + lb * my + lc) / norm
        if line_dist > _EMITTED_PEAK_LINE_MAX_DIST_M:
            return "pitch_change"
        plan_len = math.hypot(x1 - x0, y1 - y0)
        if plan_len <= 1e-9:
            return "pitch_change"
        dz = (
            ((plane_i[0] + plane_j[0]) / 2.0) * (x1 - x0)
            + ((plane_i[1] + plane_j[1]) / 2.0) * (y1 - y0)
        )
        slope_along = abs(dz) / plan_len
        return _peak_class(
            slope_along,
            math.hypot(plane_i[0], plane_i[1]),
            math.hypot(plane_j[0], plane_j[1]),
        )
    # Crossing flow: one facet drains across the seam, the other
    # drains away from it. A near-flat section meeting a slope is
    # a cover junction; two sloped sections are a pitch change.
    flat_i = pitch_i < _COVER_JUNCTION_FLAT_PITCH_DEG
    flat_j = pitch_j < _COVER_JUNCTION_FLAT_PITCH_DEG
    if flat_i != flat_j:
        return "cover_junction"
    return "pitch_change"


def _segment_neighbours(
    polygons: list[Polygon],
) -> list[list[tuple[int, float]]]:
    """For every facet ring segment, the neighbour it borders and
    the share of its samples lying on that neighbour's boundary
    (segment k runs from ring vertex k to k+1; -1 when no
    neighbour qualifies). A candidate neighbour must pass two
    tests: (a) HUGGING — at least half the segment's samples lie
    within 5 cm of the candidate's boundary; (b) ACROSS — probe
    points offset to the segment's exterior side land inside the
    candidate for at least half the samples (offsets 0.05 m and
    0.2 m, either may pass, so hairline gaps and thin slivers
    still verify). Sampling a segment against the other facets'
    boundaries is
    the robust way to read sharing on EMITTED rings: conditioning
    and the converter-frame repair leave hairline gaps and
    overlaps between rings that defeat probe-based side
    labelling over graph chains (a probe across a gap lands in
    whichever facet is nearest, not the one across the seam —
    Miramar 3042's tiling-gap loop was attributed to a facet pair
    that shares no boundary at all). Hugging alone is not enough
    either: where a third facet's ring traces the same line
    (3042's mega-facet ring runs along its neighbours' boundary
    lines), the stretch hugs two candidates and would be counted
    for both pairs — the across test names the one facet truly
    on the other side."""
    neighbours: list[list[tuple[int, float]]] = []
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        # Emitted rings arrive in MIXED orientations (the
        # serializer does not normalize them), so the exterior
        # side is per-ring: positive signed area = CCW, interior
        # left of travel; negative = CW, interior right.
        signed = 0.5 * sum(
            x0 * y1 - x1 * y0
            for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1])
        )
        side = 1.0 if signed > 0 else -1.0
        facet_neighbours: list[tuple[int, float]] = []
        for k, (x0, y0) in enumerate(ring):
            x1, y1 = ring[(k + 1) % len(ring)]
            dx, dy = x1 - x0, y1 - y0
            span = math.hypot(dx, dy)
            if span <= 1e-9:
                facet_neighbours.append((-1, 0.0))
                continue
            steps = max(2, int(span / 0.5) + 1)
            ts = [s / (steps - 1) if steps > 1 else 0.0 for s in range(steps)]
            samples = [(x0 + dx * t, y0 + dy * t) for t in ts]
            candidates: list[tuple[float, int]] = []
            for j, other in enumerate(polygons):
                if j == i or other.is_empty:
                    continue
                inside = sum(
                    1
                    for (sx, sy) in samples
                    if other.boundary.distance(Point(sx, sy)) <= 0.05
                )
                fraction = inside / steps
                if fraction >= 0.5:
                    candidates.append((fraction, j))
            candidates.sort(reverse=True)
            # Exterior normal: the right-hand normal for a CCW
            # ring, mirrored for CW (see `side` above).
            nx, ny = side * dy / span, side * -dx / span
            best_j, best_fraction = -1, 0.0
            for fraction, j in candidates:
                other = polygons[j]
                # Across test: probes offset to the exterior
                # side must land inside the candidate for at
                # least half the samples (offsets 0.05 m and
                # 0.2 m — either may pass, so hairline gaps and
                # thin slivers still verify). The winner returns
                # its HUG share; the totals gate segments at
                # >= 0.5 and count them whole. (A per-sample
                # verified share consumed fractionally was tried
                # and rejected: junction/end samples fail probes
                # systematically, so every seam shrank.)
                across = 0.0
                for offset in (0.05, 0.2):
                    inside = sum(
                        1
                        for (sx, sy) in samples
                        if other.covers(
                            Point(sx + nx * offset, sy + ny * offset)
                        )
                    ) / steps
                    across = max(across, inside)
                if across >= 0.5:
                    best_j, best_fraction = j, fraction
                    break
            facet_neighbours.append((best_j, best_fraction))
        neighbours.append(facet_neighbours)
    return neighbours


# A peak chain classed ridge is re-read as a hip when it is not
# a top line of the roof (D1 ridge↔hip, pro-comparison
# 2026-12-08, Maria): the pair classifier sees only the two
# planes, and two planes can intersect along a level line well
# below both facets' real tops — Maria's west/northwest seam
# runs level at 7.7–7.9 m while the same facets' hip chains
# climb to the 8.2–8.3 m main ridge, and the pro classes that
# seam as a hip. A ridge is the top edge of BOTH facets it
# separates: measured on the shipped rings, each facet's seam
# chains have a highest point (on the facet's own plane), and a
# ridge chain must reach that height for the facet — within
# this tolerance, which absorbs the ~0.1 m plane disagreement
# at shared junctions. A chain falling short for either facet
# is a subordinate peak: a hip. The demotion applies only to
# near-LEVEL chains (see _EMITTED_RIDGE_DEMOTE_MAX_SLOPE): a
# seam that itself slopes materially is a peak-line question
# for _peak_class, not a subordination question — Ave 148th's
# (0, 4) seam descends 0.53 m along its own length toward a
# lower wing and is a genuine (if lower) ridge line, while
# Maria's demoted seam is level within 0.16 m end to end.
_EMITTED_RIDGE_TOP_TOL_M = 0.2
_EMITTED_RIDGE_DEMOTE_MAX_SLOPE = 0.05


def _demote_subordinate_ridges(
    polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    neighbours: list[list[tuple[int, float]]],
    pair_classes: dict[frozenset, str],
    curved: dict[int, dict[str, Any]] | None = None,
) -> None:
    """In-place ridge→hip demotion for _emitted_edge_totals:
    see _EMITTED_RIDGE_TOP_TOL_M above. Heights are read on each
    facet's own plane at its attributed seam segments'
    endpoints; pairs touching a curved facet are skipped (their
    class came from the surface chord test, and a tangent
    plane's heights are not the surface's).

    Round 3 (ridge↔hip convention study): the seam-top each
    facet is judged against is measured over its PEAK seams
    only (pairs classed ridge/hip) — a valley climbing to a
    ridge junction touches the roof's top without making the
    facet's own ridge subordinate (Weston's south facet: its
    valley to the main slope tops out above its own ridge, and
    the unguarded population demoted that ridge toward hip).
    Maria's pinned shoulder is unaffected: both its facets'
    tops there are set by peak seams.

    Round 10 (Weston ridge↔hip totals convention): the fitted
    path's demotion (_demote_fitted_subordinate_ridges) also
    carries the study's second guard — an OPPOSING pair (two
    slopes draining away from each other) is never demoted,
    because its level seam is a section ridge by the pros'
    convention however much higher a bigger section's ridge
    sits. This emitted demotion was missing that guard, so the
    two paths disagreed: at Weston the drawn totals demoted
    the (1,3) pair (azimuth difference 179.1°) to hip (drawn
    hip 82.3 / ridge 33.6 against the pro's 0.0 / 87.5) while
    the fitted totals and the drawing-quality scorer — whose
    chord test reads the same chain — classed it ridge. The
    guard is applied here with the emitted path's own floor
    (_EMITTED_RIDGE_DEMOTE_OPPOSING_AZIMUTH_DEG, calibrated on
    the emitted population), so drawn totals, fitted totals
    and the scorer read one convention."""
    if not any(cls == "ridge" for cls in pair_classes.values()):
        return
    seam_top: dict[int, float] = {}
    chain_top: dict[tuple[frozenset, int], float] = {}
    chain_low: dict[tuple[frozenset, int], float] = {}
    chain_len: dict[tuple[frozenset, int], float] = {}
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        a, b, c = plane_models[i]
        for k, (x0, y0) in enumerate(ring):
            j, fraction = neighbours[i][k]
            if j < 0 or fraction < 0.5:
                continue
            pair = frozenset((i, j))
            if pair not in pair_classes:
                continue
            x1, y1 = ring[(k + 1) % len(ring)]
            top = max(a * x0 + b * y0 + c, a * x1 + b * y1 + c)
            low = min(a * x0 + b * y0 + c, a * x1 + b * y1 + c)
            if pair_classes[pair] in ("ridge", "hip"):
                if top > seam_top.get(i, -math.inf):
                    seam_top[i] = top
            key = (pair, i)
            if top > chain_top.get(key, -math.inf):
                chain_top[key] = top
            if low < chain_low.get(key, math.inf):
                chain_low[key] = low
            chain_len[key] = chain_len.get(key, 0.0) + math.hypot(
                x1 - x0, y1 - y0
            )
    for pair, cls in list(pair_classes.items()):
        if cls != "ridge":
            continue
        i, j = sorted(pair)
        if curved and (i in curved or j in curved):
            continue
        if (
            _gradient_azimuth_diff_deg(plane_models[i], plane_models[j])
            >= _EMITTED_RIDGE_DEMOTE_OPPOSING_AZIMUTH_DEG
        ):
            # Opposing pair: a section ridge by the pros'
            # convention (round 3 study; see the docstring) —
            # never a subordinate shoulder.
            continue
        # Only near-level chains are demoted (see
        # _EMITTED_RIDGE_DEMOTE_MAX_SLOPE): the chain's own
        # height range over its plan length, per facet.
        level = True
        for facet in (i, j):
            key = (pair, facet)
            length = chain_len.get(key, 0.0)
            if length <= 1e-9:
                continue
            slope = (chain_top[key] - chain_low[key]) / length
            if slope > _EMITTED_RIDGE_DEMOTE_MAX_SLOPE:
                level = False
                break
        if not level:
            continue
        for facet in (i, j):
            top = chain_top.get((pair, facet))
            if top is None:
                continue
            if seam_top.get(facet, top) - top > _EMITTED_RIDGE_TOP_TOL_M:
                pair_classes[pair] = "hip"
                break


def _emitted_edge_totals(
    polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    outline: Polygon,
    curved: dict[int, dict[str, Any]] | None = None,
    step_from_index: int | None = None,
) -> tuple[dict[str, float], dict[frozenset, str]]:
    """Edge totals measured on the EMITTED rings (Phase 5j).

    Seams: each facet's ring segments are attributed to the
    neighbour whose boundary they hug (_segment_neighbours), each
    sharing pair is classified once by _classify_emitted_pair
    (curved pairs keep the surface chord test), and a pair's seam
    length is the smaller of the two sides' attributed 3D
    lengths — both rings describe the same physical seam; the
    smaller side is the honest measure where one ring
    over-claims along an overlap pathology. A segment hugging no neighbour is a
    perimeter segment or faces a tiling gap; gap edges are not
    seams and are never counted as one. Perimeter: measured by
    _perimeter_totals on the emitted outline (its claim intervals
    come from the boundary graph, used for claims only — the
    graph's probe pair labels are NOT trusted on emitted rings).
    Returns (totals, pair classes): the pair classes keyed by
    frozenset({i, j}) are what _emitted_edge_classes stamps onto
    each facet's ring segments, so the totals are the classified
    segments' sums by construction."""
    totals = {
        "ridge": 0.0, "hip": 0.0, "valley": 0.0,
        "eave": 0.0, "rake": 0.0, "pitch_change": 0.0,
        "cover_junction": 0.0, "step": 0.0, "wall": 0.0,
    }
    neighbours = _segment_neighbours(polygons)
    pairs: set[frozenset] = set()
    for i, facet_neighbours in enumerate(neighbours):
        for j, fraction in facet_neighbours:
            if j >= 0 and fraction >= 0.5:
                pairs.add(frozenset((i, j)))
    pair_classes: dict[frozenset, str] = {}
    for pair in pairs:
        i, j = sorted(pair)
        surf_i = curved.get(i) if curved else None
        surf_j = curved.get(j) if curved else None
        if surf_i is not None or surf_j is not None:
            if surf_i is not None:
                classification = _classify_pair_curved_chord(
                    polygons[i], surf_i, plane_models[i], pitches[i],
                    polygons[j], plane_models[j], pitches[j],
                )
            else:
                classification = _classify_pair_curved_chord(
                    polygons[j], surf_j, plane_models[j], pitches[j],
                    polygons[i], plane_models[i], pitches[i],
                )
        else:
            # D3 (2026-12-08): the step classification is NOT
            # gated on step_from_index here. That gate protected
            # the FITTED totals from being rewritten (Phase 5e);
            # the emitted totals are a separate, later measurement
            # of the exact rings that ship, and the pro reports'
            # step/wall line items describe those rings — Ave148's
            # step pair is a fitted pair, and gating it shipped
            # the seam as valley with step denied entirely. The
            # fitted-side gate stays where it belongs: in
            # _graph_edge_totals and _classify_pair_local_chord's
            # callers. step_from_index is retained in the
            # signature for those callers' symmetry and is
            # deliberately unused below.
            classification = _classify_emitted_pair(
                polygons[i], plane_models[i], pitches[i],
                polygons[j], plane_models[j], pitches[j],
                allow_step=True,
            )
        if classification is not None:
            pair_classes[pair] = classification
    _demote_subordinate_ridges(polygons, plane_models, neighbours, pair_classes, curved)

    def _side_dz(k: int, surf: Any, x0: float, y0: float, x1: float, y1: float) -> float:
        if surf is not None:
            return float(_curved_surface_z(surf, x1, y1)) - float(
                _curved_surface_z(surf, x0, y0)
            )
        a_k, b_k, _c_k = plane_models[k]
        return a_k * (x1 - x0) + b_k * (y1 - y0)

    side_lengths: dict[frozenset, dict[int, float]] = {}
    for i, facet_neighbours in enumerate(neighbours):
        ring = list(polygons[i].exterior.coords)[:-1]
        surf_i = curved.get(i) if curved else None
        for k, (j, fraction) in enumerate(facet_neighbours):
            if j < 0 or fraction < 0.5:
                continue
            pair = frozenset((i, j))
            if pair not in pair_classes:
                continue
            surf_j = curved.get(j) if curved else None
            x0, y0 = ring[k]
            x1, y1 = ring[(k + 1) % len(ring)]
            dz = (
                _side_dz(i, surf_i, x0, y0, x1, y1)
                + _side_dz(j, surf_j, x0, y0, x1, y1)
            ) / 2.0
            length_m = math.hypot(math.hypot(x1 - x0, y1 - y0), dz)
            sides = side_lengths.setdefault(pair, {})
            sides[i] = sides.get(i, 0.0) + length_m
    for pair, sides in side_lengths.items():
        present = [length for length in sides.values() if length > 0]
        if not present:
            continue
        # The seam's length is the SMALLER side's attributed
        # total: on a clean tiling the two sides agree, a
        # T-junction side still spans the full seam, and where
        # one ring over-claims (an overlap pathology — Miramar
        # 3042's mega-facet ring runs along 42 m of its
        # neighbour's boundary against a 23.6 m true seam) the
        # smaller side is the honest measure. (Averaging, tried
        # first, double-counted junction stretches two pairs
        # both claimed.)
        seam_m = min(present)
        if seam_m < _GRAPH_MIN_SEAM_M:
            continue
        totals[pair_classes[pair]] += seam_m * _FT_PER_M
    if outline.interiors:
        # _perimeter_totals iterates the outline boundary as a
        # single line (a holed boundary is a MultiLineString and
        # raises there); it gets the filled outline and a graph
        # built on it. The pre-emission outline it has always
        # consumed is hole-free by construction — a union pinhole
        # is a tiling gap, not a courtyard.
        outline = Polygon(outline.exterior)
    graph = _boundary_chains(polygons, outline)
    by_pair: dict[frozenset, list[dict[str, Any]]] = {}
    for chain in graph["chains"]:
        if len(chain["pair"]) == 2:
            by_pair.setdefault(chain["pair"], []).append(chain)
    perimeter = _perimeter_totals(
        by_pair, polygons, plane_models, outline, curved=curved,
    )
    totals["eave"] = perimeter["eave"]
    totals["rake"] = perimeter["rake"]
    return {key: round(value, 1) for key, value in totals.items()}, pair_classes


def _emitted_edge_classes(
    polygons: list[Polygon],
    pair_classes: dict[frozenset, str],
    plane_models: list[tuple[float, float, float]],
    outline: Polygon,
) -> list[list[str]]:
    """Per-facet edge classes aligned with each emitted ring's
    segments (segment k runs from ring vertex k to k+1): a segment
    hugging a neighbour's boundary takes that pair's class from
    _emitted_edge_totals; a segment hugging nothing is classified
    eave/rake with the owning facet's plane, the same verdict
    _perimeter_totals applies to the same stretch. The sharing
    test is the same one the CRM converter uses, so the two sides
    of a seam agree on its class."""
    neighbours = _segment_neighbours(polygons)
    classes: list[list[str]] = []
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        a, b, _c = plane_models[i]
        facet_classes: list[str] = []
        for k, (x0, y0) in enumerate(ring):
            x1, y1 = ring[(k + 1) % len(ring)]
            span = math.hypot(x1 - x0, y1 - y0)
            if span <= 1e-9:
                facet_classes.append("other")
                continue
            best_j, best_fraction = neighbours[i][k]
            attributed = best_j >= 0 and best_fraction >= 0.5
            cls = (
                pair_classes.get(frozenset((i, best_j))) if attributed else None
            )
            if cls is not None:
                mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
                if not _on_outline(outline, mx, my) or _on_pair_seam_line(
                    plane_models[i], plane_models[best_j], mx, my
                ):
                    facet_classes.append(cls)
                    continue
                # D1 fix: the segment hugs a neighbour but lies ON
                # the roof outline, OFF the pair's intersection
                # line — it is a perimeter edge, not a seam: the
                # roof has only one side there. Two facets' rings
                # can both trace the same outline stretch (the two
                # slopes of a gable both end at the gable-end line
                # in plan, and an oversized facet's ring can run
                # along the outline past its neighbours), so the
                # hugging test alone stamps those stretches with
                # the pair's seam class — that is the ridge↔rake
                # swap of the 2026-12-08 pro comparison
                # (Francisco's four gable-side edges, Weston's and
                # NW60's gable ends: perimeter the pro classes
                # RAKE shipped as RIDGE). A segment that DOES lie
                # on the pair's line keeps the seam class even on
                # the outline: the shipped rings are per-facet
                # lat/lon roundings, and a true seam can sit in a
                # hairline crack along the rounded rings' union
                # boundary (Ave 148th's ridge). Fall through to
                # the perimeter verdict below.
            elif attributed:
                facet_classes.append("other")
                continue
            ux, uy = (x1 - x0) / span, (y1 - y0) / span
            nx, ny = _outward_normal(
                outline, (x0 + x1) / 2.0, (y0 + y1) / 2.0, ux, uy
            )
            facet_classes.append(_perimeter_edge_class(a, b, ux, uy, nx, ny))
        classes.append(facet_classes)
    return classes


def _emitted_totals_and_classes(
    facets: list[dict[str, Any]],
    to_local: Transformer,
    surfaces: list[dict[str, Any] | None],
    step_from_index: int,
) -> tuple[dict[str, float], list[list[str]]] | None:
    """Rebuild the shipped rings in local metres and measure the
    final edge totals + per-edge classes on them (Phase 5j).
    Returns None on any doubt — the caller then ships the
    pre-emission totals and no per-edge classes, exactly the
    pre-5j behaviour."""
    try:
        polygons: list[Polygon] = []
        for facet in facets:
            ring = [
                to_local.transform(lon, lat)
                for lat, lon, _z in facet["boundary_latlon"][:-1]
            ]
            if len(ring) < 3:
                return None
            polygon = Polygon(ring)
            if polygon.is_empty or not polygon.is_valid:
                return None
            polygons.append(polygon)
        from shapely.ops import unary_union

        union = unary_union([p for p in polygons if not p.is_empty])
        outline = _largest_polygon_part(union)
        if outline is None or outline.is_empty:
            return None
        plane_models = [
            tuple(facet["plane_model"]["z_equals_ax_plus_by_plus_c"])
            for facet in facets
        ]
        pitches = [float(facet["pitch_degrees"]) for facet in facets]
        curved = {
            i: surf for i, surf in enumerate(surfaces) if surf is not None
        } or None
        totals, pair_classes = _emitted_edge_totals(
            polygons, plane_models, pitches, outline,
            curved=curved, step_from_index=step_from_index,
        )
        classes = _emitted_edge_classes(
            polygons, pair_classes, plane_models, outline
        )
        # Fix (d): one classification per physical line — resolve
        # any segment the two adjoining facets stamped differently
        # to the pair classification's single decision, then
        # re-measure ALL class totals from the final stamps as
        # per-line lengths (_class_totals_from_stamps), so the
        # shipped totals are the classified drawing's own sums by
        # construction. Both steps are best-effort: any failure
        # keeps the unreconciled classes and the boundary-graph
        # totals above rather than voiding the emitted path (the
        # label check will flag the payload visibly if the
        # fallback ever ships an inconsistency).
        try:
            classes, _resolved_conflicts = _reconcile_shared_segment_classes(
                polygons, classes, pair_classes
            )
            stamp_segments: list[tuple[Any, Any, str]] = []
            for i, polygon in enumerate(polygons):
                ring = list(polygon.exterior.coords)[:-1]
                a, b, _c = plane_models[i]
                surf = curved.get(i) if curved else None
                for k, (x0, y0) in enumerate(ring):
                    x1, y1 = ring[(k + 1) % len(ring)]
                    if surf is not None:
                        z0 = float(_curved_surface_z(surf, x0, y0))
                        z1 = float(_curved_surface_z(surf, x1, y1))
                    else:
                        z0 = a * x0 + b * y0
                        z1 = a * x1 + b * y1
                    stamp_segments.append(
                        ((x0, y0, z0), (x1, y1, z1), classes[i][k])
                    )
            stamp_totals = _class_totals_from_stamps(stamp_segments)
            for key in totals:
                totals[key] = stamp_totals.get(key, 0.0)
        except Exception:  # noqa: BLE001 — totals must never void a measurement
            pass
        # The classes must align with the serialized rings segment
        # for segment, or the consumer cannot use them.
        for facet, facet_classes in zip(facets, classes):
            if len(facet_classes) != len(facet["boundary_latlon"]) - 1:
                return None
        return totals, classes
    except Exception:  # noqa: BLE001 — totals must never void a measurement
        return None


# ---------------------------------------------------------------------
# Headline-from-rings + label correctness (baseline audit 2026-12-07,
# fixes (b) and (d)).
#
# The service used to carry two measurement systems: facet areas and
# the headline were summed from the FITTED geometry while the drawing
# shipped the tiling rings, so the printed per-facet areas described
# a different partition than the one drawn (errors up to +795 sq ft
# on a single facet) and the headline differed from the drawing sum
# on 5 of 7 audited houses. Now, when the drawing partition is ready
# and covers every facet, each facet's reported area is computed
# FROM its emitted drawing ring (plan area / cos(pitch) — the same
# method the CRM converter uses), so the headline equals the drawing
# sum by construction. The fitted-geometry area stays in the payload
# as the diagnostic `area_sqft_fitted`, and `area_source` names
# which system produced the reported number. Curved (cone) facets
# keep their true curved-surface area: a cone's surface is not its
# chord ring's plan area over cos(pitch).
#
# The same audit found one physical line carrying two different
# classes (one from each adjoining facet) and class totals that did
# not equal the sums of the classified segments. The emitted classes
# now pass through _reconcile_shared_segment_classes (one decision
# per shared line, taken from the pair classification that already
# drives the seam totals) and the perimeter totals are re-measured
# from the final stamps, so the totals are the classified segments'
# sums by construction. validate_roof_labels is the automated check
# that keeps all of this true on every finished payload.
# ---------------------------------------------------------------------

# Class priority when two pair classifications claim one physical
# segment (a T-junction where each side's best neighbour differs):
# the record with the larger hug fraction wins; this order only
# breaks exact ties, deterministically.
_SEGMENT_CLASS_PRIORITY = [
    "ridge", "valley", "hip", "pitch_change", "cover_junction",
    "step", "wall", "rake", "eave", "other",
]


def _segment_key(
    x0: float, y0: float, x1: float, y1: float
) -> tuple[tuple[float, float], tuple[float, float]]:
    """Identity of one physical line segment: its endpoints,
    unordered, rounded to the millimetre. Two facets sharing a
    segment in an exact tiling carry the same endpoints, so the
    key is how the two sides of one physical line find each other."""
    p = (round(float(x0), 3), round(float(y0), 3))
    q = (round(float(x1), 3), round(float(y1), 3))
    return (p, q) if p <= q else (q, p)


def _reconcile_shared_segment_classes(
    polygons: list[Polygon],
    classes: list[list[str]],
    pair_classes: dict[frozenset, str],
) -> tuple[list[list[str]], int]:
    """One classification per physical line (fix (d)).

    _emitted_edge_classes stamps each facet's segments from that
    facet's own point of view: a segment hugging a neighbour takes
    the pair's class, a segment hugging nothing takes a perimeter
    verdict from the owning facet's plane. Where the two sides of
    one physical line disagree about what they hug (a T-junction,
    a hairline offset), the same line shipped with two classes —
    rake from one facet, hip from the other (baseline audit:
    Miramar 2, Maria 1, Hialeah 839 2, 2280 NW 60th 1 shared
    segments). This pass groups every stamped segment by its
    physical endpoints and resolves each disagreeing group to a
    single class: a pair classification (the single source the
    seam totals already use) beats a perimeter verdict; among
    competing pair classifications the side that hugs the line
    most wins, with _SEGMENT_CLASS_PRIORITY breaking ties; a
    purely perimeter disagreement falls to the lowest-index
    facet's verdict, deterministically. Returns the reconciled
    classes and the number of physical segments whose stamps
    disagreed."""
    neighbours = _segment_neighbours(polygons)
    # D1 note: the outline decision is made upstream in
    # _emitted_edge_classes, with the planes in hand (a segment
    # on the outline but off its pair's intersection line already
    # carries a perimeter stamp when it arrives here; a segment
    # on the outline AND on the pair's line is a true seam in a
    # rounding crack and keeps its pair class). This pass only
    # unifies the two sides of a line; the overlap pass below
    # additionally refuses to sweep a cluster with a pair class
    # when any member is unattributed (see the guard there) — a
    # gable-end line is collinear with the ridge chain it
    # terminates, which is how Weston's and Francisco's
    # perimeter segments were forced to ridge by the unguarded
    # overlap pass.
    groups: dict[tuple, list[tuple[int, int]]] = {}
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        for k, (x0, y0) in enumerate(ring):
            x1, y1 = ring[(k + 1) % len(ring)]
            if math.hypot(x1 - x0, y1 - y0) <= 1e-9:
                continue
            groups.setdefault(_segment_key(x0, y0, x1, y1), []).append((i, k))
    resolved = 0
    out = [list(facet_classes) for facet_classes in classes]
    for members in groups.values():
        if len(members) < 2 or len({i for i, _k in members}) < 2:
            # A physical line needs two carriers to disagree; a
            # group from one facet alone is a conditioning
            # micro-loop, not a shared segment.
            continue
        stamps = {out[i][k] for i, k in members}
        if len(stamps) < 2:
            continue
        resolved += 1
        pair_stamps: list[tuple[float, int, str]] = []
        for i, k in members:
            best_j, best_fraction = neighbours[i][k]
            if best_j >= 0 and best_fraction >= 0.5:
                cls = pair_classes.get(frozenset((i, best_j)))
                if cls is not None:
                    pair_stamps.append((best_fraction, i, cls))
        if pair_stamps:
            pair_stamps.sort(
                key=lambda item: (
                    -item[0],
                    _SEGMENT_CLASS_PRIORITY.index(item[2])
                    if item[2] in _SEGMENT_CLASS_PRIORITY
                    else len(_SEGMENT_CLASS_PRIORITY),
                )
            )
            winner = pair_stamps[0][2]
        else:
            first_i, first_k = min(members)
            winner = out[first_i][first_k]
        for i, k in members:
            out[i][k] = winner
    # Overlap pass: exact endpoint keys miss a shared line whose
    # sides' vertices drifted a centimetre apart in conditioning
    # (NW 4th 2875: one side stamped the line ridge, the others
    # cover_junction, endpoints 0.01 m apart). Segments from
    # different facets that run along the same line (collinear,
    # overlapping over half the shorter segment) form one
    # cluster — one physical line — and the cluster is resolved
    # ONCE: the pair classification with the most carriers wins,
    # ties break on hug fraction, then on class priority. (A
    # per-segment forcing pass let two pairs fight over a
    # triple-junction segment, last writer winning, and the
    # conflict survived.)
    records: list[tuple[int, int, float, float, float, float]] = []
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        for k, (x0, y0) in enumerate(ring):
            x1, y1 = ring[(k + 1) % len(ring)]
            if math.hypot(x1 - x0, y1 - y0) <= 1e-9:
                continue
            records.append((i, k, x0, y0, x1, y1))
    parent = list(range(len(records)))

    def _find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a in range(len(records)):
        ia, _ka, ax0, ay0, ax1, ay1 = records[a]
        len_a = math.hypot(ax1 - ax0, ay1 - ay0)
        for b in range(a + 1, len(records)):
            ib, _kb, bx0, by0, bx1, by1 = records[b]
            if ia == ib:
                continue
            len_b = math.hypot(bx1 - bx0, by1 - by0)
            overlap = _collinear_overlap_m(
                (ax0, ay0), (ax1, ay1), (bx0, by0), (bx1, by1)
            )
            if overlap > 0.5 * min(len_a, len_b):
                ra, rb = _find(a), _find(b)
                if ra != rb:
                    parent[ra] = rb
    clusters: dict[int, list[int]] = {}
    for idx in range(len(records)):
        clusters.setdefault(_find(idx), []).append(idx)
    for members in clusters.values():
        facets_in = {records[m][0] for m in members}
        stamps = {out[records[m][0]][records[m][1]] for m in members}
        if len(facets_in) < 2 or len(stamps) < 2:
            continue
        # D1 guard: a pair classification may only sweep a
        # cluster when EVERY member is genuinely attributed to
        # another facet in the cluster (a two-sided seam whose
        # sides drifted apart). A cluster that also contains an
        # unattributed member — a perimeter segment that merely
        # runs along the same line as a seam (a gable-end line is
        # collinear with the ridge chain it terminates) — is a
        # pair-vs-perimeter disagreement, and forcing the pair's
        # class onto the perimeter member is the ridge↔rake swap:
        # leave every member's stamp as it stands.
        if any(
            neighbours[records[m][0]][records[m][1]][0] not in facets_in
            or neighbours[records[m][0]][records[m][1]][1] < 0.5
            for m in members
        ):
            continue
        claims: dict[str, list[float]] = {}
        for m in members:
            i, k = records[m][0], records[m][1]
            best_j, best_fraction = neighbours[i][k]
            if best_j >= 0 and best_fraction >= 0.5:
                cls = pair_classes.get(frozenset((i, best_j)))
                if cls is not None:
                    claims.setdefault(cls, []).append(best_fraction)
        if claims:
            winner = max(
                claims.items(),
                key=lambda kv: (
                    len(kv[1]),
                    max(kv[1]),
                    -(
                        _SEGMENT_CLASS_PRIORITY.index(kv[0])
                        if kv[0] in _SEGMENT_CLASS_PRIORITY
                        else len(_SEGMENT_CLASS_PRIORITY)
                    ),
                ),
            )[0]
        else:
            first = min(members, key=lambda m: (records[m][0], records[m][1]))
            winner = out[records[first][0]][records[first][1]]
        for m in members:
            out[records[m][0]][records[m][1]] = winner
        resolved += 1
    return out, resolved


def _collinear_overlap_m(
    p0: tuple[float, float],
    p1: tuple[float, float],
    q0: tuple[float, float],
    q1: tuple[float, float],
    tol_m: float = 0.05,
) -> float:
    """Length of q's projection onto p's line that overlaps p,
    when q runs along the same line (both endpoints within
    tol_m of p's line and the directions aligned); 0 otherwise."""
    px, py = p1[0] - p0[0], p1[1] - p0[1]
    span = math.hypot(px, py)
    if span <= 1e-9:
        return 0.0
    ux, uy = px / span, py / span
    qx, qy = q1[0] - q0[0], q1[1] - q0[1]
    q_span = math.hypot(qx, qy)
    if q_span <= 1e-9 or abs((qx * ux + qy * uy) / q_span) < 0.999:
        return 0.0
    for qx_pt, qy_pt in (q0, q1):
        # Perpendicular distance from the point to p's line.
        if abs((qy_pt - p0[1]) * ux - (qx_pt - p0[0]) * uy) > tol_m:
            return 0.0
    t0 = (q0[0] - p0[0]) * ux + (q0[1] - p0[1]) * uy
    t1 = (q1[0] - p0[0]) * ux + (q1[1] - p0[1]) * uy
    lo, hi = min(t0, t1), max(t0, t1)
    return max(0.0, min(span, hi) - max(0.0, lo))


def _class_totals_from_stamps(
    segments: list[tuple[tuple[float, float, float], tuple[float, float, float], str]],
) -> dict[str, float]:
    """Class totals (feet) as the drawing's per-line lengths:
    the stamped segments grouped into physical lines and each
    line measured once.

    The two rings of a seam do not always trace it coincidently:
    conditioning leaves echo traces offset by centimetres, with
    different segmentation on each side (Francisco's ridge: one
    side traces 13.5+46.7+15.8 ft, the other 15.7+46.7+13.4 ft
    along the same line). Endpoint-key dedup double-counts such
    echoes; pair attribution under-counts them (a stretch whose
    samples fall just outside the hugging tolerance is attributed
    on neither side — the engine's min-side seam total for that
    ridge was 46.7 ft against ~76 ft of drawn ridge). So segments
    sharing a class are grouped by collinear overlap (the same
    line, within 15 cm), each group's intervals are unioned along
    its axis, and the union is measured once in 3D (each atomic
    interval takes the slope rate of a segment covering it).
    Contiguous collinear segments of one facet (a perimeter chain
    split at a corner vertex) merge the same way. This is the
    single measuring rule behind both the shipped totals and the
    label validation, so the two cannot diverge."""
    from collections import defaultdict

    by_class: dict[str, list[tuple[tuple[float, float, float], tuple[float, float, float]]]] = defaultdict(list)
    for p0, p1, cls in segments:
        if not cls or cls == "other":
            continue
        if math.dist(p0, p1) <= 1e-9:
            continue
        by_class[cls].append((p0, p1))
    totals: dict[str, float] = {}
    for cls, segs in by_class.items():
        n = len(segs)
        parent = list(range(n))

        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for a in range(n):
            for b in range(a + 1, n):
                if _collinear_overlap_m(
                    segs[a][0][:2], segs[a][1][:2],
                    segs[b][0][:2], segs[b][1][:2],
                    tol_m=0.15,
                ) > 0:
                    ra, rb = find(a), find(b)
                    if ra != rb:
                        parent[ra] = rb
        groups: dict[int, list[int]] = defaultdict(list)
        for i in range(n):
            groups[find(i)].append(i)
        total_m = 0.0
        for idxs in groups.values():
            base = max(idxs, key=lambda i: math.dist(segs[i][0], segs[i][1]))
            (bx0, by0, _bz), (bx1, by1, _bz2) = segs[base]
            span = math.hypot(bx1 - bx0, by1 - by0)
            if span <= 1e-9:
                continue
            ux, uy = (bx1 - bx0) / span, (by1 - by0) / span
            intervals: list[tuple[float, float, float]] = []
            for i in idxs:
                (x0, y0, z0), (x1, y1, z1) = segs[i]
                plan = math.hypot(x1 - x0, y1 - y0)
                rate = (z1 - z0) / plan if plan > 1e-9 else 0.0
                t0 = (x0 - bx0) * ux + (y0 - by0) * uy
                t1 = (x1 - bx0) * ux + (y1 - by0) * uy
                intervals.append((min(t0, t1), max(t0, t1), rate))
            cuts = sorted({t for lo, hi, _r in intervals for t in (lo, hi)})
            for s, e in zip(cuts, cuts[1:]):
                if e - s <= 1e-9:
                    continue
                mid = (s + e) / 2.0
                rate = next(
                    (r for lo, hi, r in intervals if lo - 1e-9 <= mid <= hi + 1e-9),
                    0.0,
                )
                total_m += (e - s) * math.hypot(1.0, rate)
        totals[cls] = round(total_m * _FT_PER_M, 1)
    return totals


def _perimeter_totals_from_stamps(
    polygons: list[Polygon],
    classes: list[list[str]],
    plane_models: list[tuple[float, float, float]],
) -> dict[str, float]:
    """Eave/rake totals (feet) as the sum of the final stamped
    perimeter segments, each physical segment counted once (its
    3D length averaged over the facets carrying it — the two
    sides of a shared perimeter stretch sit on different planes).
    This replaces the boundary-graph perimeter measurement on the
    emitted path so the shipped totals and the shipped stamps are
    one system: the audit found rake totals diverging from the
    segment sums by up to 13.8 lf (Miramar) when the totals were
    measured on outline claim intervals whose owning facet could
    differ from the ring segment's own facet."""
    seen: dict[tuple, tuple[str, list[float]]] = {}
    for i, polygon in enumerate(polygons):
        ring = list(polygon.exterior.coords)[:-1]
        a, b, _c = plane_models[i]
        for k, (x0, y0) in enumerate(ring):
            cls = classes[i][k]
            if cls not in ("eave", "rake"):
                continue
            x1, y1 = ring[(k + 1) % len(ring)]
            dz = a * (x1 - x0) + b * (y1 - y0)
            length_m = math.hypot(math.hypot(x1 - x0, y1 - y0), dz)
            key = _segment_key(x0, y0, x1, y1)
            if key in seen:
                seen[key][1].append(length_m)
            else:
                seen[key] = (cls, [length_m])
    totals = {"eave": 0.0, "rake": 0.0}
    for cls, lengths in seen.values():
        totals[cls] += sum(lengths) / len(lengths)
    return {key: round(value * _FT_PER_M, 1) for key, value in totals.items()}


def _emitted_ring_area_sqft(
    facet: dict[str, Any], to_local: Transformer
) -> float | None:
    """One facet's surface area (sq ft) derived from its EMITTED
    ring: the ring's plan area over cos(pitch) — the same method
    the CRM converter uses to read the drawing, so a facet's
    printed area describes exactly the facet that is drawn.
    Returns None when the ring cannot carry an area (too few
    points, degenerate plan area, unusable pitch); the caller
    then keeps the fitted-geometry area as the named fallback."""
    ring = facet.get("boundary_latlon") or []
    if len(ring) < 4:
        return None
    try:
        pts = [
            to_local.transform(lon, lat) for lat, lon, _z in ring[:-1]
        ]
        plan_m2 = 0.0
        for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
            plan_m2 += x0 * y1 - x1 * y0
        plan_m2 = abs(plan_m2) / 2.0
        pitch = float(facet["pitch_degrees"])
        cos_pitch = math.cos(math.radians(pitch))
        if plan_m2 <= 0 or cos_pitch <= 1e-6:
            return None
        return plan_m2 / cos_pitch * _SQFT_PER_SQM
    except Exception:  # noqa: BLE001 — area fallback must never void a measurement
        return None


def _supported_ring_area_sqft(
    facet: dict[str, Any], to_local: Transformer, hull_union: Any
) -> float | None:
    """One facet's surface area (sq ft) from its EMITTED ring
    clipped to the fitted hulls' union (dilated by the seam
    tolerance in the caller) — the drawn headline's hull
    discipline (pro-comparison fix round 4, item 3). The shipped
    rings tile the point-cloud-grown outline, whose growth band
    carries no fitted points: at Francisco the ring sum reads
    +3.9% over the fitted hulls the pro report agrees with
    (+0.3%). Clipping each ring to the hull union keeps the
    drawing's own seam partition — every square foot is still
    attributed by the shipped lines — while the total is held
    to the point-supported territory, the footprint-plan
    convention the pro reports measure. Returns None when the
    clip cannot carry an area; the caller then keeps the plain
    ring area."""
    ring = facet.get("boundary_latlon") or []
    if len(ring) < 4 or hull_union is None:
        return None
    try:
        pts = [
            to_local.transform(lon, lat) for lat, lon, _z in ring[:-1]
        ]
        ring_poly = Polygon(pts)
        if not ring_poly.is_valid:
            ring_poly = ring_poly.buffer(0)
        clipped = ring_poly.intersection(hull_union)
        if clipped.is_empty:
            return None
        pitch = float(facet["pitch_degrees"])
        cos_pitch = math.cos(math.radians(pitch))
        if cos_pitch <= 1e-6 or clipped.area <= 0:
            return None
        return clipped.area / cos_pitch * _SQFT_PER_SQM
    except Exception:  # noqa: BLE001 — area fallback must never void a measurement
        return None


# ---------------------------------------------------------------------
# Detachable sections (Fredy's scope decision, 2026-12-07): patio
# covers, sheds and separate buildings are ALWAYS separated from
# the main house — the headline (roof.area_sqft) is the main house
# only, and each detachable section ships with its own subtotal so
# the roofer can include it deliberately. Never silently merged,
# never silently dropped.
#
# The split keys on the STRUCTURAL RELATIONSHIP to the house body,
# never on roof type (refinement, 2026-12-07 15:16 EST): a flat or
# low-slope section that is part of the house stays in the headline
# (an integral flat section over part of the home is HOUSE). A
# section splits only when the geometry shows an appended cover:
#   * it is near-flat (a candidate screen only — pitch alone is
#     never the reason);
#   * EVERY seam it shares with the house is a cover junction —
#     it connects to the house roof system exclusively by dying
#     into a slope, with no ridge/valley/hip/pitch-change seam
#     tying it into the house's drainage system; and
#   * its whole surface sits at or below the house surface WHERE
#     THEY JOIN — the house side of the cover-junction seams,
#     within the seam tolerance. The junction IS the eave line
#     for this attachment: a cover dying into a slope partway up
#     joins the house above the house's far-side eave by
#     construction, so the section's top must be read against
#     the junction height, never against the touched facets'
#     global height band.
# The known cases check out on this evidence: Hialeah 2602's
# patio cover (cover-junction seams only, top at 4.13 m vs a
# 4.11-4.30 m junction) splits; Francisco's cover (top 4.94 m,
# junction at its house facet's eave 4.94-4.97 m) and SW302's
# (top 4.35 m, junction 4.34-4.50 m) split; Hialeah 839's flat
# sections (cover-junction seams only — the pitch-change seams
# run between the two flat facets themselves — top 5.04 m vs a
# 4.95 m junction) split the same way; Heron's flat facet-1
# (cover-junction seams only, top 5.31 m vs a 5.47 m junction)
# splits too. Miramar's flat facet (ridge + valley seams) and
# West Park's low section (valley seams) are integral and stay.
# CORRECTION (pro-comparison 2026-12-08, REPORT D7): the earlier
# implementation compared the section's top against the touched
# facets' LOWEST point anywhere (their global height band), so
# 839 and Heron — whose covers join partway up a slope — were
# kept in the house while Francisco and SW302, joining at the
# eave, split: the same junction geometry, opposite verdicts.
# The junction-local test above is the Stage A test; a section
# whose top rises well above the junction (a roof in its own
# right stacked over the join, not a cover hanging under it)
# still fails it. Anything ambiguous — a near-flat section with
# a cover-junction seam that fails one of the tests — stays IN
# the house and raises the payload's scope_review flag with the
# evidence, per the doubt rule. Separate buildings are handled
# upstream by _classify_detached_structures and ship as their
# own structures; this pass covers sections inside one
# structure's facet set.
# ---------------------------------------------------------------------

# How far a cover's top may sit above the house surface at the
# junction and still read as hanging under it. Two independently
# fitted planes disagree along a shared seam by up to the drawing
# seam gate (0.30 m), so the tolerance matches that gate: below
# it the height difference is fit noise, not structure.
_DETACHABLE_JUNCTION_TOLERANCE_M = 0.30

# Corroboration bar for the detachable split (pro-comparison fix
# round 3, 2026-12-09): WHERE on the house slope the junction
# sits. A patio cover fastens to the house at its EAVE line — the
# junction seam runs along the bottom of the slope it joins, so
# the seam's house-side top stays in the slope's lower band. A
# near-flat section of the house's own roof (a flat deck the
# slopes die into partway up) joins its slope mid-height: the
# seam climbs well up the joined facet's height band. The split
# therefore requires, per joined house facet, the junction top
# to sit within this share of that facet's own height band
# (ring-z min..max). Measured on the round-2 payloads: the true
# covers sit at 0.01 (Francisco), 0.13 (Hialeah 839) and 0.27
# (SW302) of the joined facet's band; Heron's flat section —
# 1,210.8 sq ft of main house the fitted-path junction reading
# split off as a "patio cover" in round 2 (PR #475) — sits at
# 0.45. A joined facet whose band is too flat to judge (< 0.25 m
# of rise) corroborates trivially: its whole surface is at eave
# level by construction.
_DETACHABLE_JUNCTION_BAND_MAX_RATIO = 0.35
_DETACHABLE_JUNCTION_BAND_MIN_RISE_M = 0.25


def _facet_segment_keys(facet: dict[str, Any]) -> list[tuple]:
    """Physical-line keys for one facet's ring segments, from the
    serialized lat/lon ring: segment k's endpoints, unordered.
    Two facets sharing a segment carry identical endpoints."""
    ring = facet.get("boundary_latlon") or []
    keys = []
    for k in range(len(ring) - 1):
        p = (ring[k][0], ring[k][1])
        q = (ring[k + 1][0], ring[k + 1][1])
        keys.append((p, q) if p <= q else (q, p))
    return keys


# Point-population height evidence for the scope tagger (round
# 10, item 2): the tagger's height tests (the section's top, the
# junction's house-side top, the joined facet's height band) were
# read on the shipped rings' vertices — each facet's own PLANE
# evaluated at tiling vertices. A tiling vertex can sit past the
# physical section (the tiling fills to hull corners), so the
# plane reading extrapolates upslope past the roof that exists:
# round 8's hull-evidence tagger died of exactly this (a 62%
# band reading on geometry the scan never saw), and round 9's
# span front-end inherited it through heights. The LiDAR points
# assigned to a facet cannot extrapolate — they stop where the
# surface stops — so the same three quantities are also measured
# on the point population: a point belongs to the facet whose
# ring (plus a small edge tolerance, since returns stop short of
# the true edge) contains it and whose plane it lies on within
# the service's standing evidence residual, choosing the closest
# plane when several facets claim it. Heights are the points'
# own z, never a plane evaluation. The junction top per seam
# reads the OUTSIDE facet's plane at the border projections of
# its assigned points near the shared border — the border
# itself from the shipped rings' shared boundary (the
# labelling tiling's adjacency, not hull spans). The plane is
# evaluated only where points actually are: a tiling seam that
# runs past the physical junction has no points voting there,
# so the reading cannot extrapolate along it; and a point's
# own z is NOT used for the seam top, because a corridor of
# points beside the line includes returns up the slope past it
# (at SW302 a raw corridor maximum read the junction 0.13 m
# high and refused a corroborated split). Where a facet or
# seam has no assigned points, the tagger falls back to the
# ring reading for that quantity, so the point evidence can
# only replace an extrapolation with a measurement, never
# remove evidence.
_TAGGER_POINT_RING_TOLERANCE_M = 0.30
_TAGGER_SEAM_CORRIDOR_M = 0.75
_TAGGER_MIN_SHARED_BORDER_M = 0.5


def _attach_point_height_evidence(
    facets: list[dict[str, Any]],
    points: np.ndarray | None,
    to_local: Any,
) -> None:
    """Measure the tagger's height evidence on the LiDAR point
    population and stash it on the facets (in place): `_point_z`
    = (lo, hi) of the facet's assigned points' own z,
    `_point_count` = how many points were assigned, and
    `_seam_point_zmax` = {other facet index: highest assigned
    point of THIS facet within the seam corridor of their shared
    border}. See the constants above. Best-effort: a failure in
    the range assignment leaves the facets untouched and the
    tagger reads the rings exactly as before; a failure in one
    pair's seam tops costs only that pair's tops (round 17 — the
    seam loop no longer discards the ranges)."""
    if points is None or len(points) == 0 or len(facets) < 2:
        return
    try:
        from shapely import contains_xy

        rings: list[Any] = []
        planes: list[tuple[float, float, float] | None] = []
        for facet in facets:
            ring = facet.get("boundary_latlon") or []
            model = (facet.get("plane_model") or {}).get(
                "z_equals_ax_plus_by_plus_c"
            )
            if len(ring) < 3 or not model:
                rings.append(None)
                planes.append(None)
                continue
            local_ring = [
                to_local.transform(float(lon), float(lat))
                for lat, lon, *_z in ring
            ]
            rings.append(Polygon(local_ring))
            planes.append(
                (float(model[0]), float(model[1]), float(model[2]))
            )
        xs = np.asarray(points[:, 0], dtype=float)
        ys = np.asarray(points[:, 1], dtype=float)
        zs = np.asarray(points[:, 2], dtype=float)
        # Assignment: among facets whose ring (+ tolerance)
        # contains the point and whose plane it lies on within
        # the evidence residual, the closest plane owns it.
        best_resid = np.full(len(points), np.inf)
        owner = np.full(len(points), -1, dtype=int)
        for i, (ring_poly, plane) in enumerate(zip(rings, planes)):
            if ring_poly is None or plane is None:
                continue
            a, b, c = plane
            resid = np.abs(zs - (a * xs + b * ys + c))
            inside = contains_xy(
                ring_poly.buffer(_TAGGER_POINT_RING_TOLERANCE_M), xs, ys
            )
            claim = (
                inside
                & (resid <= COVERAGE_EVIDENCE_RESIDUAL_M)
                & (resid < best_resid)
            )
            owner[claim] = i
            best_resid[claim] = resid[claim]
        for i, facet in enumerate(facets):
            mine = owner == i
            if not mine.any():
                continue
            facet["_point_z"] = (
                float(zs[mine].min()),
                float(zs[mine].max()),
            )
            # Round 12: the assigned-point count rides along so
            # the tagger's margin report can show how much point
            # population stands behind each height reading.
            facet["_point_count"] = int(mine.sum())
    except Exception:  # noqa: BLE001 — evidence is best-effort
        for facet in facets:
            facet.pop("_point_z", None)
            facet.pop("_point_count", None)
            facet.pop("_seam_point_zmax", None)
        return
    # Junction tops: per pair sharing a real border, each side's
    # highest assigned point within the corridor. Round 17: the
    # shared boundary of two rings can mix points with segments
    # (the rings touch at a point as well as along a border), and
    # projecting onto such a mixed geometry raises inside GEOS —
    # the pre-round-17 code let that exception reach the outer
    # handler, which discarded the ENTIRE point evidence (ranges
    # included) and silently left the tagger reading rings on
    # houses whose rings merely touch at a point. The seam tops
    # are now computed per pair from the intersection's lineal
    # parts only, and one pair's failure costs only that pair's
    # seam tops — the facet ranges above stand.
    try:
        from shapely import contains_xy

        for i in range(len(facets)):
            if rings[i] is None:
                continue
            for j in range(i + 1, len(facets)):
                if rings[j] is None:
                    continue
                try:
                    shared = rings[i].boundary.intersection(
                        rings[j].boundary
                    )
                    lines = [
                        line
                        for line in _lineal_parts(shared)
                        if line.length >= _TAGGER_MIN_SHARED_BORDER_M
                    ]
                    if not lines:
                        continue
                    from shapely.ops import unary_union

                    corridor = unary_union(lines).buffer(
                        _TAGGER_SEAM_CORRIDOR_M
                    )
                    near = contains_xy(corridor, xs, ys)
                    for side, other in ((i, j), (j, i)):
                        sel = np.where(near & (owner == side))[0]
                        if not len(sel):
                            continue
                        plane = planes[side]
                        if plane is None:
                            continue
                        a, b, c = plane
                        top = -math.inf
                        for idx in sel:
                            pt = Point(
                                float(xs[idx]), float(ys[idx])
                            )
                            nearest_line = min(
                                lines, key=lambda line: line.distance(pt)
                            )
                            proj = nearest_line.interpolate(
                                nearest_line.project(pt)
                            )
                            top = max(top, a * proj.x + b * proj.y + c)
                        if top > -math.inf:
                            facets[side].setdefault(
                                "_seam_point_zmax", {}
                            )[other] = float(top)
                except Exception:  # noqa: BLE001 — one pair only
                    continue
    except Exception:  # noqa: BLE001 — seam tops are best-effort
        for facet in facets:
            facet.pop("_seam_point_zmax", None)


def _tag_detachable_sections(facets: list[dict[str, Any]]) -> None:
    """Tag every facet with its structure membership (in place):
    `structure` ("main_house" | "detachable"), `section_id` and
    `section_label` on all facets; `section_reason` on facets
    whose classification carries evidence worth surfacing (a
    split's structural reason, or why an ambiguous near-flat
    section stayed in the house). Runs on the finished facets —
    after ring areas (fix (b)) and after the reconciled edge
    classes (fix (d)) — because the seam classes ARE the
    structural evidence. Without edge classes there is no
    evidence, so nothing splits (the doubt rule).

    Appendage exception (round 6, item 1): a facet marked
    `appendage_cover` exists because _scout_appendage_planes
    detected its near-flat plane in returns no fitted plane
    explains — independent structural evidence, gathered before
    any seam was classified. For a component made of such facets,
    the house junction is read from that plane evidence plus the
    geometric junction tests (below-eaves and the eave band,
    unchanged): a perimeter stamp (rake/eave) on a seam the seam
    table itself records as SHARED with a house facet is a
    hugging artefact, not a roof-system tie — a perimeter class
    describes an unshared border by definition. Measured at
    SW302: the pipeline is deterministic within an environment,
    but cross-environment float jitter (ring samples 310 vs 314
    on identical inputs) flipped one ~3.0 lf sliver seam from
    cover_junction to rake on the deployed box, and the split
    the local run ships was refused there on that single stamp.
    A real tie (ridge/valley/hip/pitch-change/step/wall) still
    blocks the split, and the corroboration bars are untouched:
    Heron's protection never rested on the class labels alone.

    Round 12: every evaluated near-flat component also leaves a
    `tagger_margin` record on its member facets — the verdict, how
    far the junction band ratio and the below-eaves test sit from
    their bars, the class evidence, the assigned-point counts
    behind the height readings, and whether each height came from
    the point population or the rings. Observability only: no
    verdict input changes."""
    for facet in facets:
        facet["structure"] = "main_house"
        facet["section_id"] = "main"
        facet["section_label"] = "Main house"
    if len(facets) < 2 or any(
        not facet.get("edge_classes") for facet in facets
    ):
        return
    keys_per_facet = [_facet_segment_keys(facet) for facet in facets]
    # Physical line -> [(facet index, class, segment top z)] for
    # shared lines. The z is THIS facet's own height at the segment
    # (the higher endpoint of its side of the line): the junction
    # test below reads the house side of a cover junction, and the
    # two sides' planes disagree slightly along the same line.
    shared: dict[tuple, list[tuple[int, str, float | None]]] = {}
    for i, keys in enumerate(keys_per_facet):
        classes = facets[i].get("edge_classes") or []
        ring = facets[i].get("boundary_latlon") or []
        for k, key in enumerate(keys):
            if k < len(classes):
                zs = [
                    float(p[2])
                    for p in (ring[k], ring[k + 1])
                    if len(p) > 2
                ]
                shared.setdefault(key, []).append(
                    (i, classes[k], max(zs) if zs else None)
                )
    # Facet pair -> {"classes": seam classes, "zmax": per-facet
    # segment top z} for every shared physical line.
    seams: dict[tuple[int, int], dict[str, Any]] = {}
    for members in shared.values():
        ids = sorted({i for i, _cls, _z in members})
        if len(ids) < 2:
            continue
        for a in range(len(ids)):
            for b in range(a + 1, len(ids)):
                entry = seams.setdefault(
                    (ids[a], ids[b]), {"classes": set(), "zmax": {}}
                )
                for i, cls, zmax in members:
                    if i in (ids[a], ids[b]):
                        entry["classes"].add(cls)
                        if zmax is not None:
                            entry["zmax"][i] = max(
                                zmax, entry["zmax"].get(i, zmax)
                            )
    # Round 10, item 2: where the point population measured a
    # seam's per-side top, it replaces the ring-vertex reading in
    # the seam table (the ring z is the facet's plane evaluated at
    # tiling vertices, which extrapolates past the physical
    # section; the points cannot — see
    # _attach_point_height_evidence). Round 12: which (side, other)
    # tops the points supplied is remembered so the margin report
    # can name the source of each junction height.
    point_sourced_junctions: set[tuple[int, int]] = set()
    for (i, j), entry in seams.items():
        for side, other in ((i, j), (j, i)):
            zmax_map = facets[side].get("_seam_point_zmax") or {}
            if other in zmax_map:
                entry["zmax"][side] = float(zmax_map[other])
                point_sourced_junctions.add((side, other))
    flat = [
        i
        for i, facet in enumerate(facets)
        if float(facet.get("pitch_degrees") or 0.0)
        < _COVER_JUNCTION_FLAT_PITCH_DEG
    ]
    if not flat:
        return
    # Connected components of near-flat facets (a cover can be
    # drawn as several adjoining flat facets).
    parent = {i: i for i in flat}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for (i, j) in seams:
        if i in parent and j in parent:
            ri, rj = find(i), find(j)
            if ri != rj:
                parent[ri] = rj
    components: dict[int, list[int]] = {}
    for i in flat:
        components.setdefault(find(i), []).append(i)

    def _ring_zs(i: int) -> list[float]:
        return [
            float(p[2])
            for p in (facets[i].get("boundary_latlon") or [])
            if len(p) > 2
        ]

    def _facet_z_range(i: int) -> tuple[float, float] | None:
        # The facet's height band: the point population's own
        # (lo, hi) when measured (round 10, item 2 — points stop
        # where the surface stops), else the ring vertices' range.
        point_z = facets[i].get("_point_z")
        if point_z is not None:
            return float(point_z[0]), float(point_z[1])
        zs = _ring_zs(i)
        if not zs:
            return None
        return min(zs), max(zs)

    def _source_summary(sources: list[str]) -> str | None:
        # Round 12 margin reporting: collapse per-reading height
        # sources ("points" = the LiDAR point population measured
        # it, "rings" = the tiling ring vertices supplied it).
        if not sources:
            return None
        if all(s == "points" for s in sources):
            return "points"
        if all(s == "rings" for s in sources):
            return "rings"
        return "mixed"

    section_no = 0
    for members in components.values():
        member_set = set(members)
        # Round 6, item 1: an appendage component — every member
        # built on the scouted appendage plane (see the docstring).
        appendage_component = bool(members) and all(
            facets[i].get("appendage_cover") for i in members
        )
        external: dict[int, set[str]] = {}
        junction_max_z: float | None = None
        junction_zmax_by_outside: dict[int, float] = {}
        junction_source_by_outside: dict[int, str] = {}
        for (i, j), seam in seams.items():
            classes = seam["classes"]
            if i in member_set and j not in member_set:
                external.setdefault(j, set()).update(classes)
                outside = j
            elif j in member_set and i not in member_set:
                external.setdefault(i, set()).update(classes)
                outside = i
            else:
                continue
            if "cover_junction" in classes or appendage_component:
                # The house surface where the section joins it:
                # the house facet's own height along the junction
                # seam (its segment top z), NOT the facet's global
                # low point — a cover dying into a slope joins
                # partway up, above the far-side eave.
                zmax = seam["zmax"].get(outside)
                if zmax is not None:
                    junction_max_z = (
                        zmax
                        if junction_max_z is None
                        else max(junction_max_z, zmax)
                    )
                    if zmax >= junction_zmax_by_outside.get(
                        outside, zmax
                    ):
                        member = i if outside == j else j
                        junction_source_by_outside[outside] = (
                            "points"
                            if (outside, member)
                            in point_sourced_junctions
                            else "rings"
                        )
                    junction_zmax_by_outside[outside] = max(
                        zmax,
                        junction_zmax_by_outside.get(outside, zmax),
                    )
        external_classes = (
            set().union(*external.values()) if external else set()
        )
        comp_max_z = max(
            (
                zr[1]
                for i in members
                if (zr := _facet_z_range(i)) is not None
            ),
            default=None,
        )
        below_eaves = (
            comp_max_z is not None
            and junction_max_z is not None
            and comp_max_z <= junction_max_z + _DETACHABLE_JUNCTION_TOLERANCE_M
        )
        # Corroboration (round 3): the junction must sit at the
        # EAVE of every house facet it joins — the seam top within
        # the lower band of that facet's own height range (see
        # _DETACHABLE_JUNCTION_BAND_MAX_RATIO). The junction
        # classification alone no longer splits a main-house
        # section: at Heron the fitted path's live classifier read
        # a flat house section's borders as cover junctions, and
        # on that single reading a 1,210.8 sq ft section left the
        # headline. The worst (highest) ratio across the joined
        # facets is the component's evidence; it rides into the
        # scope-review reason when it is what keeps the section in.
        junction_band_worst: float | None = None
        for outside, seam_top in junction_zmax_by_outside.items():
            z_range = _facet_z_range(outside)
            if z_range is None:
                continue
            band_lo, band_hi = z_range
            rise = band_hi - band_lo
            ratio = (
                0.0
                if rise < _DETACHABLE_JUNCTION_BAND_MIN_RISE_M
                else (seam_top - band_lo) / rise
            )
            junction_band_worst = (
                ratio
                if junction_band_worst is None
                else max(junction_band_worst, ratio)
            )
        junction_at_eave = (
            junction_band_worst is not None
            and junction_band_worst
            <= _DETACHABLE_JUNCTION_BAND_MAX_RATIO
        )
        # Round 6, item 1: for an appendage component, perimeter
        # stamps (rake/eave) on seams the seam table records as
        # shared are hugging artefacts, not roof-system ties (see
        # the docstring) — the verdict reads the remaining classes
        # plus the appendage-plane evidence. Every other component
        # reads the stamps exactly as stamped (effective ==
        # external), so no other house's verdict path changes.
        effective_classes = external_classes
        if appendage_component:
            effective_classes = external_classes - {"rake", "eave"}
        only_cover_junctions = effective_classes == {
            "cover_junction"
        } or (
            appendage_component
            and bool(external)
            and not effective_classes
        )
        splits = (
            len(member_set) < len(facets)
            and bool(external)
            and only_cover_junctions
            and below_eaves
            and junction_at_eave
        )
        has_cover_junction = "cover_junction" in effective_classes or (
            appendage_component
            and bool(external)
            and not effective_classes
        )
        for i in members:
            facet = facets[i]
            if splits:
                continue  # tagged below, once per component
            if has_cover_junction:
                # Ambiguous: some appended-cover evidence, but
                # the structural tests did not all pass — the
                # section stays in the house and the payload
                # raises scope_review with this reason.
                reasons = []
                if not only_cover_junctions:
                    reasons.append(
                        "it also shares "
                        + "/".join(sorted(effective_classes - {"cover_junction"}))
                        + " seams with the house roof system"
                    )
                if not below_eaves and comp_max_z is not None and junction_max_z is not None:
                    reasons.append(
                        f"its surface (up to {comp_max_z:.2f} m) rises "
                        f"above the house roof where they join (the "
                        f"cover junction sits at {junction_max_z:.2f} m), "
                        "so it drains as part of the house roof"
                    )
                if not junction_at_eave and junction_band_worst is not None:
                    reasons.append(
                        f"the junction climbs to "
                        f"{junction_band_worst:.0%} of the height of "
                        "the house slope it joins — a cover fastens "
                        "at the eave line, so the junction reading "
                        "alone does not make it an appendage"
                    )
                facet["section_label"] = "Main house — flat section"
                facet["section_reason"] = (
                    "Near-flat section kept in the main house: it "
                    "meets the house at a cover junction, but "
                    + ("; ".join(reasons) if reasons else "the evidence is incomplete")
                    + ". Flagged for scope review; not split on a guess."
                )
            elif external_classes:
                facet["section_label"] = "Main house — flat section"
                facet["section_reason"] = (
                    "Flat section of the main house: it is tied "
                    "into the house roof system by "
                    + "/".join(sorted(effective_classes))
                    + " seams and is measured in the headline."
                )
        if splits:
            section_no += 1
            section_id = f"detachable-{section_no}"
            reason = (
                "Appended cover structure: it connects to the "
                "house roof only through cover-junction seams (no "
                "ridge/valley/hip/pitch-change seam ties it into "
                "the house drainage system) and its whole surface "
                f"sits at or below the main roof's eave line where "
                f"they join (top {comp_max_z:.2f} m vs "
                f"{junction_max_z:.2f} m at the cover junction). "
                "Emitted as a detachable section with its own "
                "subtotal; not part of the headline."
                + (
                    " The junction is read from the appendage "
                    "plane the scout detected for this section, "
                    "not from the seam stamps alone."
                    if appendage_component
                    else ""
                )
            )
            for i in members:
                facets[i]["structure"] = "detachable"
                facets[i]["section_id"] = section_id
                facets[i]["section_label"] = (
                    "Patio cover — detachable structure"
                )
                facets[i]["section_reason"] = reason
        # Round 12: margin reporting (observability only — the
        # verdict above is computed exactly as before; this record
        # only measures how far the component's evidence sits from
        # each corroboration bar, so a future regression shows its
        # distance from the line before it crosses it). Stashed on
        # every member facet as `tagger_margin`; it survives to the
        # payload like section_reason does.
        comp_sources = [
            "points" if facets[i].get("_point_z") is not None else "rings"
            for i in members
            if _facet_z_range(i) is not None
        ]
        band_sources = [
            "points" if facets[o].get("_point_z") is not None else "rings"
            for o in junction_zmax_by_outside
            if _facet_z_range(o) is not None
        ]
        margin = {
            "verdict": "detachable" if splits else "main_house",
            "member_indices": sorted(member_set),
            "appendage_component": appendage_component,
            "band_ratio": (
                round(junction_band_worst, 3)
                if junction_band_worst is not None
                else None
            ),
            "band_bar": _DETACHABLE_JUNCTION_BAND_MAX_RATIO,
            "band_margin": (
                round(
                    _DETACHABLE_JUNCTION_BAND_MAX_RATIO
                    - junction_band_worst,
                    3,
                )
                if junction_band_worst is not None
                else None
            ),
            "below_eaves_margin_m": (
                round(
                    junction_max_z
                    + _DETACHABLE_JUNCTION_TOLERANCE_M
                    - comp_max_z,
                    3,
                )
                if comp_max_z is not None and junction_max_z is not None
                else None
            ),
            "component_top_m": (
                round(comp_max_z, 3) if comp_max_z is not None else None
            ),
            "junction_top_m": (
                round(junction_max_z, 3)
                if junction_max_z is not None
                else None
            ),
            "external_classes": sorted(external_classes),
            "effective_classes": sorted(effective_classes),
            "only_cover_junctions": only_cover_junctions,
            "point_counts": {
                str(i): int(facets[i].get("_point_count") or 0)
                for i in sorted(
                    member_set | set(junction_zmax_by_outside)
                )
            },
            "height_sources": {
                "component_top": _source_summary(comp_sources),
                "junction_top": _source_summary(
                    list(junction_source_by_outside.values())
                ),
                "facet_bands": _source_summary(band_sources),
            },
        }
        for i in members:
            facets[i]["tagger_margin"] = margin


def _scope_verdict_snapshot(
    facets: list[dict[str, Any]],
) -> list[tuple[str, str, str, str | None]]:
    """The per-facet scope verdicts _tag_detachable_sections reached
    (structure, section_id, section_label, section_reason), in facet
    order — captured so a later fallback that strips the evidence
    the verdicts rest on (the emitted edge classes) can restore
    them instead of re-deciding without evidence."""
    return [
        (
            str(facet.get("structure") or "main_house"),
            str(facet.get("section_id") or "main"),
            str(facet.get("section_label") or "Main house"),
            facet.get("section_reason"),
        )
        for facet in facets
    ]


def _restore_scope_verdicts(
    facets: list[dict[str, Any]],
    snapshot: list[tuple[str, str, str, str | None]],
) -> None:
    """Restore verdicts captured by _scope_verdict_snapshot (same
    facet order). A facet whose snapshot carries no reason loses
    any reason a no-evidence re-tag invented."""
    for facet, (structure, section_id, section_label, reason) in zip(
        facets, snapshot
    ):
        facet["structure"] = structure
        facet["section_id"] = section_id
        facet["section_label"] = section_label
        if reason is None:
            facet.pop("section_reason", None)
        else:
            facet["section_reason"] = reason




def _main_house_facets(
    facets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """The facets that make up the headline: everything not
    tagged detachable. Untagged facets (fallback paths) are main
    house by default."""
    main = [f for f in facets if f.get("structure") != "detachable"]
    return main or list(facets)


def _detachable_sections_payload(
    facets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """roof.detachable_sections, derived from the facet tags:
    one entry per detachable section with its ring-derived
    subtotal (the facets' areas are already ring-derived when
    the drawing is ready) and its facet ids, so the renderer can
    label the section and price it separately."""
    sections: dict[str, dict[str, Any]] = {}
    for facet in facets:
        if facet.get("structure") != "detachable":
            continue
        section = sections.setdefault(
            facet["section_id"],
            {
                "section_id": facet["section_id"],
                "label": facet.get("section_label"),
                "area_sqft": 0.0,
                "facet_ids": [],
                "reason": facet.get("section_reason"),
            },
        )
        section["area_sqft"] += float(facet["area_sqft"])
        section["facet_ids"].append(facet["id"])
    out = []
    for section in sections.values():
        section["area_sqft"] = round(section["area_sqft"], 1)
        section["squares"] = round(section["area_sqft"] / 100.0, 3)
        out.append(section)
    return out


def _scope_review_payload(
    facets: list[dict[str, Any]],
    extra_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """roof.scope_review: raised when a near-flat section stayed
    in the main house on ambiguous structural evidence (the
    doubt rule) — visible in the payload, never a silent merge.
    `extra_items` carries analysis-level scope evidence that is
    not tied to one facet (footprint extent, unmeasured footprint
    territory, a detected-but-unmeasured separate building), in
    the same {facet_id, reason} item shape with facet_id None.
    None when nothing needs a scope decision."""
    reasons = [
        {
            "facet_id": facet["id"],
            "reason": facet["section_reason"],
        }
        for facet in facets
        if facet.get("structure") != "detachable"
        and facet.get("section_reason")
        and "Flagged for scope review" in facet["section_reason"]
    ]
    reasons.extend(extra_items or [])
    if not reasons:
        return None
    return {"needed": True, "items": reasons}


# Footprint-coverage review (pro-comparison 2026-12-08, NW60): an
# attached section can fail BEFORE the split rule ever sees it —
# at NW60 a ~120 sq ft attached rectangle inside the footprint
# was never drawn at all (no facet claimed that territory), so it
# triggered neither a detachable section nor a scope flag and the
# payload simply measured less building than the footprint holds.
# Facet admission from a shadowed point cloud cannot be fixed by
# guessing a plane, but the GAP is measurable exactly: footprint
# territory outside every drawn facet ring. A gap this size is a
# missing section, not overhang noise (validation payloads: fully
# partitioned houses leave <1% uncovered; NW60 left ~7%).
COVERAGE_REVIEW_MIN_UNCOVERED_SQFT = 100.0
COVERAGE_REVIEW_MIN_UNCOVERED_FRACTION = 0.05


def _footprint_coverage_review(
    footprint: Polygon, facets: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """Scope evidence that part of the selected footprint has no
    measured facet. Returns a scope_review item dict, or None
    when the drawn facets cover the footprint. Pure geometry on
    the serialized rings — no provider or LiDAR calls."""
    from shapely.ops import unary_union

    drawn: list[Polygon] = []
    for facet in facets:
        ring = facet.get("boundary_latlon") or []
        points = [(float(p[1]), float(p[0])) for p in ring if len(p) >= 2]
        if len(points) < 4:
            continue
        try:
            polygon = Polygon(points)
        except Exception:  # noqa: BLE001 — a malformed ring is not evidence
            continue
        if not polygon.is_empty and polygon.is_valid and polygon.area > 0:
            drawn.append(polygon)
    if not drawn:
        return None
    uncovered = footprint.difference(unary_union(drawn))
    uncovered_sqft = sum(
        _polygon_area_sqft(part) for part in _polygon_parts(uncovered)
    )
    footprint_sqft = _polygon_area_sqft(footprint)
    if uncovered_sqft < COVERAGE_REVIEW_MIN_UNCOVERED_SQFT:
        return None
    if (
        footprint_sqft > 0
        and uncovered_sqft / footprint_sqft
        < COVERAGE_REVIEW_MIN_UNCOVERED_FRACTION
    ):
        return None
    return {
        "facet_id": None,
        "uncovered_sqft": round(uncovered_sqft, 1),
        "reason": (
            f"Part of the selected footprint has no measured roof "
            f"facet: {uncovered_sqft:,.0f} sq ft "
            f"({uncovered_sqft / footprint_sqft:.0%} of the "
            f"{footprint_sqft:,.0f} sq ft footprint) lies inside the "
            "building outline but outside every drawn facet — a "
            "section of the building (for example an attached cover) "
            "may have been missed entirely. Flagged for scope "
            "review; not measured on a guess."
        ),
    }


# Label validation tolerances (baseline audit fix (d)): a facet's
# printed area may differ from its ring-derived area by at most
# 0.5%; the headline must equal the facet sum to 0.1 sq ft; class
# totals must equal the classified segments' sums to 1 lf; a
# printed pitch may differ from its plane model's pitch by at
# most 0.05 rise-per-12.
_LABEL_AREA_TOLERANCE = 0.005
_LABEL_HEADLINE_TOLERANCE_SQFT = 0.1
_LABEL_CLASS_TOTAL_TOLERANCE_LF = 1.0
_LABEL_PITCH_TOLERANCE = 0.05


def validate_roof_labels(
    facets: list[dict[str, Any]],
    edge_lengths_lf: dict[str, Any] | None,
    headline_sqft: float | None = None,
    detachable_sections: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Automated label validation for a finished roof payload
    (fix (d)): every printed label must describe the drawing that
    ships. FAILS (passed=False, with the reasons in `failures`)
    when:
      (i)   a facet's printed area differs from its ring-derived
            area (plan / cos(pitch), the CRM converter's method)
            by more than 0.5% — curved facets are exempt, their
            printed area is the true curved-surface area;
      (ii)  the headline differs from the sum of MAIN-HOUSE facet
            areas by more than 0.1 sq ft — a detachable-tagged
            facet's area inside the headline is a failure, as is
            a detachable section without a label or a subtotal
            that disagrees with its facets (scope decision
            2026-12-07: the headline is the main house only);
      (iii) a shared segment carries two different classes;
      (iv)  a class total in edge_lengths_lf differs from the sum
            of the drawing's per-line lengths by class — seams
            attributed to their facet pair and counted once at
            the smaller side's length, perimeter lines counted
            once, the service's own measuring rules re-applied to
            the serialized rings — by more than 1 lf;
      (vii) a line type present in the geometry (ridge, hip,
            valley, eave, rake, pitch_change, cover_junction,
            step, wall — step/wall added by D3, 2026-12-08: a
            drawing that stamps step segments while the totals
            deny them is the Ave148 failure) is
            missing from the totals or totaled at 0, or a totaled
            class does not exist in the geometry;
      (v)   a facet is missing a pitch or an area label, or a ring
            segment is missing a class;
      (vi)  a printed pitch differs from the plane-model pitch by
            more than 0.05/12.
    The check is pure payload arithmetic in an equirectangular
    local frame around the roof (the audit's frame): it needs no
    service state, so it runs identically on live payloads and on
    stored fixtures. Segment identity rounds endpoints to 0.1 m,
    the audit's convention."""
    failures: list[str] = []
    details: dict[str, Any] = {"facets_checked": len(facets)}
    if not facets:
        return {"passed": False, "failures": ["no facets to check"], "details": details}
    lats = [p[0] for f in facets for p in (f.get("boundary_latlon") or [])]
    lons = [p[1] for f in facets for p in (f.get("boundary_latlon") or [])]
    if not lats or not lons:
        return {
            "passed": False,
            "failures": ["facets carry no boundary rings"],
            "details": details,
        }
    lat0 = sum(lats) / len(lats)
    lon0 = sum(lons) / len(lons)
    kx = 111319.49 * math.cos(math.radians(lat0))
    ky = 111132.92

    def _local(p: Any) -> tuple[float, float, float]:
        return (
            (float(p[1]) - lon0) * kx,
            (float(p[0]) - lat0) * ky,
            float(p[2]) if len(p) > 2 else 0.0,
        )

    rings_local: list[list[tuple[float, float, float]]] = []
    facet_sum = 0.0
    main_sum = 0.0
    detachable_sum = 0.0
    worst_area_pct = 0.0
    worst_pitch_delta = 0.0
    segments: dict[tuple, dict[str, Any]] = {}
    for fi, facet in enumerate(facets):
        rings_local.append([])
        fid = facet.get("id") or f"facet-{fi + 1}"
        ring_ll = facet.get("boundary_latlon") or []
        area = facet.get("area_sqft")
        pitch_rise = facet.get("pitch_rise_per_12")
        pitch_deg = facet.get("pitch_degrees")
        if area is None or pitch_rise is None or pitch_deg is None:
            failures.append(f"{fid}: missing pitch or area label")
            continue
        facet_sum += float(area)
        if facet.get("structure") == "detachable":
            detachable_sum += float(area)
        else:
            main_sum += float(area)
        if not facet.get("section_id") or not facet.get("section_label"):
            failures.append(f"{fid}: missing structure/section tag")
        ring = [_local(p) for p in ring_ll[:-1]] if len(ring_ll) > 1 else []
        rings_local[fi] = ring
        # (vi) printed pitch vs the plane model's pitch.
        model = (facet.get("plane_model") or {}).get(
            "z_equals_ax_plus_by_plus_c"
        )
        if model is not None:
            plane_pitch = math.hypot(float(model[0]), float(model[1])) * 12.0
            delta = abs(plane_pitch - float(pitch_rise))
            worst_pitch_delta = max(worst_pitch_delta, delta)
            if delta > _LABEL_PITCH_TOLERANCE:
                failures.append(
                    f"{fid}: printed pitch {pitch_rise}/12 differs from "
                    f"plane-model pitch {round(plane_pitch, 2)}/12"
                )
        # (i) printed area vs ring-derived area.
        if facet.get("curved") is None and len(ring) >= 3:
            plan_m2 = 0.0
            for (x0, y0, _z0), (x1, y1, _z1) in zip(ring, ring[1:] + ring[:1]):
                plan_m2 += x0 * y1 - x1 * y0
            plan_m2 = abs(plan_m2) / 2.0
            cos_pitch = math.cos(math.radians(float(pitch_deg)))
            if plan_m2 > 0 and cos_pitch > 1e-6:
                ring_area = plan_m2 / cos_pitch * _SQFT_PER_SQM
                pct = abs(float(area) - ring_area) / ring_area
                worst_area_pct = max(worst_area_pct, pct)
                if pct > _LABEL_AREA_TOLERANCE:
                    failures.append(
                        f"{fid}: printed area {area} sq ft differs from "
                        f"ring-derived {round(ring_area, 1)} sq ft "
                        f"by {round(pct * 100.0, 2)}%"
                    )
        # (iii)/(iv)/(v): per-segment classes.
        classes = facet.get("edge_classes")
        n_segments = max(len(ring_ll) - 1, 0)
        if classes is None or len(classes) < n_segments:
            failures.append(f"{fid}: ring segments missing classes")
            classes = classes or []
        for k in range(min(len(classes), n_segments)):
            cls = classes[k]
            if not cls:
                failures.append(f"{fid}: segment {k} missing a class")
                continue
            p, q = ring[k], ring[(k + 1) % len(ring)]
            key = (
                (round(p[0], 1), round(p[1], 1)),
                (round(q[0], 1), round(q[1], 1)),
            )
            key = (key[0], key[1]) if key[0] <= key[1] else (key[1], key[0])
            length_m = math.dist(p, q)
            record = segments.setdefault(
                key, {"classes": set(), "lengths_m": [], "facets": set()}
            )
            record["classes"].add(cls)
            record["lengths_m"].append(length_m)
            record["facets"].add(fi)
    details["facet_area_sum_sqft"] = round(facet_sum, 1)
    details["main_house_area_sum_sqft"] = round(main_sum, 1)
    details["detachable_area_sum_sqft"] = round(detachable_sum, 1)
    details["worst_facet_area_delta_pct"] = round(worst_area_pct * 100.0, 3)
    details["worst_pitch_delta_per_12"] = round(worst_pitch_delta, 4)
    # (ii) headline vs MAIN-HOUSE facet sum (scope decision
    # 2026-12-07): detachable sections are never in the headline.
    if headline_sqft is not None:
        details["headline_sqft"] = headline_sqft
        if detachable_sum > 0 and abs(
            float(headline_sqft) - facet_sum
        ) <= _LABEL_HEADLINE_TOLERANCE_SQFT:
            failures.append(
                f"headline {headline_sqft} sq ft includes detachable-"
                f"section area ({round(detachable_sum, 1)} sq ft); the "
                "headline must be the main house only"
            )
        elif abs(float(headline_sqft) - main_sum) > _LABEL_HEADLINE_TOLERANCE_SQFT:
            failures.append(
                f"headline {headline_sqft} sq ft differs from main-house "
                f"facet sum {round(main_sum, 1)} sq ft"
            )
    # Detachable sections: each must carry a label and a subtotal
    # that matches its facets, and every detachable facet must be
    # claimed by exactly one section.
    if detachable_sections is not None:
        claimed: dict[str, int] = {}
        for section in detachable_sections:
            sid = section.get("section_id")
            if not section.get("label"):
                failures.append(f"detachable section {sid}: missing label")
            subtotal = section.get("area_sqft")
            facet_ids = section.get("facet_ids") or []
            expected = sum(
                float(f["area_sqft"])
                for f in facets
                if f.get("id") in facet_ids
                and f.get("structure") == "detachable"
            )
            if subtotal is None:
                failures.append(
                    f"detachable section {sid}: missing subtotal"
                )
            elif abs(float(subtotal) - expected) > 0.2:
                failures.append(
                    f"detachable section {sid}: subtotal {subtotal} sq ft "
                    f"differs from its facets' sum {round(expected, 1)} sq ft"
                )
            for fid2 in facet_ids:
                claimed[fid2] = claimed.get(fid2, 0) + 1
        for facet in facets:
            if facet.get("structure") == "detachable" and claimed.get(
                facet.get("id"), 0
            ) != 1:
                failures.append(
                    f"{facet.get('id')}: detachable facet not claimed by "
                    "exactly one detachable section"
                )
    # (iii) one class per physical line. A group carried by a
    # single facet alone is a conditioning micro-loop (centimetre
    # segments rounding onto one key), not a shared line.
    conflicts = [
        key
        for key, rec in segments.items()
        if len(rec["classes"]) > 1 and len(rec["facets"]) > 1
    ]
    details["shared_segment_class_conflicts"] = len(conflicts)
    if conflicts:
        failures.append(
            f"{len(conflicts)} shared segment(s) carry two different classes"
        )
    # (iv) class totals vs the classified segments' sums,
    # measured as per-line lengths on the serialized rings with
    # the very rule the shipped totals use
    # (_class_totals_from_stamps: collinear echo traces and
    # subdivided seams unioned into physical lines, each line
    # measured once). Any failure falls back to the endpoint-key
    # sums, so the check degrades, never vanishes.
    segment_sums: dict[str, float] = {}
    try:
        _stamp_segments: list[tuple[Any, Any, str]] = []
        for i, facet in enumerate(facets):
            _classes = facet.get("edge_classes") or []
            _ring = rings_local[i]
            for k in range(min(len(_classes), len(_ring))):
                if not _classes[k]:
                    continue
                _stamp_segments.append(
                    (_ring[k], _ring[(k + 1) % len(_ring)], _classes[k])
                )
        segment_sums = _class_totals_from_stamps(_stamp_segments)
        details["class_total_method"] = "per_line_union"
    except Exception as exc:  # noqa: BLE001 — fall back to key-dedup sums
        details["class_total_method"] = (
            f"key_dedup_fallback ({type(exc).__name__}: {exc})"
        )
        segment_sums = {}
        for rec in segments.values():
            if len(rec["classes"]) != 1:
                continue
            cls = next(iter(rec["classes"]))
            mean_m = sum(rec["lengths_m"]) / len(rec["lengths_m"])
            segment_sums[cls] = segment_sums.get(cls, 0.0) + mean_m * _FT_PER_M
    class_deltas: dict[str, float] = {}
    if edge_lengths_lf:
        for cls in sorted(set(segment_sums) | set(edge_lengths_lf)):
            printed = edge_lengths_lf.get(cls)
            if printed is None:
                continue
            delta = abs(segment_sums.get(cls, 0.0) - float(printed))
            class_deltas[cls] = round(delta, 2)
            if delta > _LABEL_CLASS_TOTAL_TOLERANCE_LF:
                failures.append(
                    f"class total {cls}: printed {printed} lf differs from "
                    f"classified-segment sum {round(segment_sums.get(cls, 0.0), 1)} lf"
                )
    details["class_total_deltas_lf"] = class_deltas
    # (vii) class-presence completeness (Fredy's acceptance
    # criterion, 2026-12-07): every line type present in the
    # geometry — ridge, hip, valley, eave, rake, pitch_change,
    # cover_junction — must be present in the totals with its
    # measured length, and every totaled class must exist in the
    # geometry. A class silently dropped to 0 or omitted (the
    # Hialeah 2602 pitch_change failure: 28.85 lf in the drawing,
    # 0.0 in the totals, so the PDF row vanished) is a failure,
    # and so is a total for a line the drawing does not contain.
    presence: dict[str, Any] = {}
    named_classes = {
        "ridge", "hip", "valley", "eave", "rake",
        "pitch_change", "cover_junction", "step", "wall",
    }
    for cls in sorted(named_classes | set(segment_sums)):
        if cls not in named_classes:
            continue
        geo_lf = segment_sums.get(cls, 0.0)
        printed = (edge_lengths_lf or {}).get(cls)
        presence[cls] = {
            "geometry_lf": round(geo_lf, 1),
            "printed_lf": printed,
        }
        if geo_lf > _LABEL_CLASS_TOTAL_TOLERANCE_LF and (
            printed is None or float(printed) <= _LABEL_CLASS_TOTAL_TOLERANCE_LF
        ):
            failures.append(
                f"class presence: {cls} is present in the drawing "
                f"({round(geo_lf, 1)} lf) but its total is "
                f"{'missing' if printed is None else str(printed) + ' lf'}"
            )
        elif (
            printed is not None
            and float(printed) > _LABEL_CLASS_TOTAL_TOLERANCE_LF
            and geo_lf <= _LABEL_CLASS_TOTAL_TOLERANCE_LF
        ):
            failures.append(
                f"class presence: {cls} totals {printed} lf but no "
                "such line exists in the drawing"
            )
    details["class_presence"] = presence
    return {
        "passed": not failures,
        "failures": failures,
        "details": details,
    }


def _label_check_for_payload(
    facets: list[dict[str, Any]],
    edge_lengths_lf: Any,
    headline_sqft: float | None,
    detachable_sections: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """The payload's `label_check` field: validate_roof_labels on
    the finished payload, with any internal error surfaced as a
    visible failure rather than swallowed — a check that cannot
    run must never read as a check that passed."""
    try:
        return validate_roof_labels(
            facets, edge_lengths_lf, headline_sqft, detachable_sections
        )
    except Exception as exc:  # noqa: BLE001 — the failure must be visible
        return {
            "passed": False,
            "failures": [f"label check could not run: {type(exc).__name__}: {exc}"],
            "details": {},
        }


# ---------------------------------------------------------------------
# Gutters and downspouts (proposed rule v1 — owner approval pending).
#
# THE RULE, exactly as proposed for Fredy's approval:
#
# Gutter length
#   Every eave the service already measures carries a gutter, with
#   two exclusions, both reported separately so the numbers
#   reconcile exactly to the shipped eave total:
#   - FLAT eaves: a facet pitched under 5 degrees (the service's
#     own flat-pair threshold) does not get a gutter — a near-flat
#     roof drains through scuppers or internal drains, not a
#     gutter. Its eave length is reported as flat_eave_lf.
#   - HEAD eaves: an eave segment water flows INTO across (the top
#     edge of a single-slope facet, where the downslope points
#     back into the roof) carries no gutter — water never leaves
#     the roof there. Reported as head_eave_lf.
#   All other eaves count — including porch and entry eaves: the
#   service has no wall or entry data, so it cannot tell an entry
#   eave from any other, and a porch roof sheds water like any
#   roof. If Fredy wants entries excluded, that is a placement
#   decision for him, not a measurement the geometry can prove.
#   Gutter length is the HORIZONTAL length of the counted eaves
#   (gutters are installed level); the 3D length on the facet
#   plane is reported alongside and reconciles to the shipped
#   eave total: gutter_3d + flat_3d + head_3d == shipped eave.
#   Eaves at different heights are separate runs: a run is one
#   facet's counted eave at one stretch of the outline, broken
#   wherever the owning facet changes, a rake intervenes, or the
#   outline jumps. Two runs never share a gutter — a height step
#   or a corner joint breaks the water path.
#
# Downspouts (one per run, at least)
#   - CORNER: one at each end of every run and at every outline
#     corner the run turns through (over 30 degrees) — corners
#     are where water from two directions meets and where a
#     downspout needs the fewest elbows.
#   - VALLEY: one where a valley seam meets the eave — valleys
#     concentrate two planes' runoff into one spot.
#   - A corner shared by two runs takes ONE downspout, not two:
#     downspouts within 1 m of each other are merged.
#   - SPACING: no two downspouts on a run more than 40 ft apart
#     (the common 30-40 ft rule of thumb for 5-inch residential
#     gutters; SMACNA treats about 50 ft as the practical
#     maximum). Extra downspouts are added at the largest gap's
#     midpoint until the rule holds.
#   - CAPACITY: a standard 2x3-inch downspout drains about
#     600 sq ft of roof, so a run also gets at least
#     ceil(drainage_area / 600) downspouts, where the drainage
#     area is the owning facet's reported area split across its
#     runs by gutter length. The larger of the spacing count and
#     the capacity count governs.
#   Downspout positions are the local-metre points the drawing
#   ships, converted to lat/lon by the caller; each carries the
#   run it serves, its distance along that run, the eave height,
#   and the reason it is there (corner / valley / spacing /
#   capacity), so a roofer can find it on the drawing.
#
# JUDGMENT CALLS (not measurements — see the PR body):
#   the 40 ft spacing, the 600 sq ft per 2x3 downspout, the 5
#   degree flat threshold, the 1 m corner merge, and counting
#   every eave including porches. None of these is a price: the
#   payload carries lengths and counts only.
# ---------------------------------------------------------------------
_GUTTER_MAX_SPACING_FT = 40.0
_GUTTER_SQFT_PER_DOWNSPOUT = 600.0
_GUTTER_FLAT_PITCH_DEG = 5.0
_GUTTER_CORNER_TURN_DEG = 30.0
_GUTTER_MERGE_M = 1.0
_GUTTER_MOUTH_SNAP_M = 0.5


def _gutters_empty_dict() -> dict[str, Any]:
    """The `gutters` payload shape with zero values, for a tiling
    with no counted eave at all."""
    return {
        "rule_version": "proposed-v1",
        "gutter_length_lf": 0.0,
        "gutter_length_3d_lf": 0.0,
        "flat_eave_lf": 0.0,
        "head_eave_lf": 0.0,
        "measured_edge_totals_lf": {},
        "runs": [],
        "downspout_count": 0,
        "downspouts": [],
        "valley_mouths": [],
        "unmatched_valley_mouths": [],
        "parameters": {
            "max_spacing_ft": _GUTTER_MAX_SPACING_FT,
            "sqft_per_downspout": _GUTTER_SQFT_PER_DOWNSPOUT,
            "flat_pitch_deg": _GUTTER_FLAT_PITCH_DEG,
        },
    }


def _gutter_merge_detail(existing: str, new: str) -> str:
    """Join two downspout detail strings without repeating a
    fragment: a corner that is both a seam foot and a valley
    mouth is "valley foot; valley 1~5 mouth", not the same
    fragment twice."""
    parts = [part for part in existing.split("; ") if part] if existing else []
    for part in new.split("; "):
        if part and part not in parts:
            parts.append(part)
    return "; ".join(parts)


def _gutter_run_projection(
    runs: list[dict[str, Any]], x: float, y: float
) -> tuple[int, float, float] | None:
    """Nearest run to (x, y): (run index, distance along in
    metres, distance to the run in metres)."""
    best: tuple[int, float, float] | None = None
    for ri, run in enumerate(runs):
        verts = run["verts"]
        for k in range(len(verts) - 1):
            ax, ay, _az = verts[k]
            bx, by, _bz = verts[k + 1]
            dx, dy = bx - ax, by - ay
            seg_len = math.hypot(dx, dy)
            if seg_len <= 0:
                continue
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / (seg_len * seg_len)))
            px, py = ax + t * dx, ay + t * dy
            dist = math.hypot(x - px, y - py)
            if best is None or dist < best[2]:
                best = (ri, run["cum_m"][k] + t * seg_len, dist)
    return best


def _gutters_payload(
    runs: list[dict[str, Any]],
    downspouts: list[dict[str, Any]],
    mouths: list[dict[str, Any]],
    unmatched: list[dict[str, Any]],
    flat_3d: float,
    head_3d: float,
    measured_totals: dict[str, float],
    pitches: list[float],
) -> dict[str, Any]:
    """The `gutters` payload dict from finished runs and
    downspouts. Run lengths stay unrounded internally; the
    payload rounds the summed totals, so the reconciliation
    (gutter 3D + flat + head against the shipped eave total)
    can sit at most 0.2 ft off from the three roundings."""
    for run in runs:
        run.pop("_records", None)
    gutter_3d = round(sum(run["len3d_ft"] for run in runs), 1)
    gutter_plan = round(sum(run["plan_ft"] for run in runs), 1)
    return {
        "rule_version": "proposed-v1",
        "gutter_length_lf": gutter_plan,
        "gutter_length_3d_lf": gutter_3d,
        "flat_eave_lf": round(flat_3d, 1),
        "head_eave_lf": round(head_3d, 1),
        "measured_edge_totals_lf": measured_totals,
        "runs": [
            {
                "run": ri,
                "facet": f"facet-{run['facet'] + 1}",
                "pitch_deg": round(pitches[run["facet"]], 2),
                "length_lf": round(run["plan_ft"], 1),
                "length_3d_lf": round(run["len3d_ft"], 1),
                "eave_z_m": [run["z_min"], run["z_max"]],
                "drainage_sqft": run["drainage_sqft"],
                "downspouts": sum(
                    1 for d in downspouts if ri in d["runs"]
                ),
            }
            for ri, run in enumerate(runs)
        ],
        "downspout_count": len(downspouts),
        "downspouts": downspouts,
        "valley_mouths": [
            {
                "run": m["run"],
                "distance_along_run_ft": round(m["s_m"] * _FT_PER_M, 1),
                "pair": m["pair"],
            }
            for m in mouths
        ],
        "unmatched_valley_mouths": unmatched,
        "parameters": {
            "max_spacing_ft": _GUTTER_MAX_SPACING_FT,
            "sqft_per_downspout": _GUTTER_SQFT_PER_DOWNSPOUT,
            "flat_pitch_deg": _GUTTER_FLAT_PITCH_DEG,
        },
    }


def _compute_gutters_on_tiling(
    polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    facet_areas_sqft: list[float] | None,
    outline: Polygon,
    curved: dict[int, dict[str, Any]] | None = None,
    step_from_index: int | None = None,
) -> dict[str, Any]:
    """Gutter runs and downspouts for one roof tiling, measured
    from the SAME geometry the shipped edge totals describe.

    The counted perimeter comes from _graph_edge_totals' own
    interval records (see _perimeter_totals), so the eave
    partition is exact by construction: gutter 3D + flat 3D +
    head 3D == the shipped eave total. Valley mouths come from
    the same boundary graph, classifying each pair exactly as
    _graph_edge_totals does. Nothing here moves a line, changes
    an area, or touches a total — it only reads the tiling.

    `facet_areas_sqft` is the reported (plane-based) area per
    facet, in result order; when None it is derived from the
    polygons' plan area at their own pitch. Downspout positions
    are local metres here; the caller converts them to lat/lon.

    Returns the `gutters` payload dict (see the rule block
    above), or a zero-valued dict when the tiling has no counted
    eave at all."""
    empty: dict[str, Any] = {
        "rule_version": "proposed-v1",
        "gutter_length_lf": 0.0,
        "gutter_length_3d_lf": 0.0,
        "flat_eave_lf": 0.0,
        "head_eave_lf": 0.0,
        "measured_edge_totals_lf": {},
        "runs": [],
        "downspout_count": 0,
        "downspouts": [],
        "valley_mouths": [],
        "unmatched_valley_mouths": [],
        "parameters": {
            "max_spacing_ft": _GUTTER_MAX_SPACING_FT,
            "sqft_per_downspout": _GUTTER_SQFT_PER_DOWNSPOUT,
            "flat_pitch_deg": _GUTTER_FLAT_PITCH_DEG,
        },
    }
    if not polygons or not plane_models or len(polygons) != len(plane_models):
        return empty
    if facet_areas_sqft is None:
        facet_areas_sqft = []
        for polygon, pitch in zip(polygons, pitches):
            cos_pitch = max(math.cos(math.radians(pitch)), 1e-6)
            facet_areas_sqft.append(
                polygon.area / cos_pitch * _SQFT_PER_SQM
            )
    if len(facet_areas_sqft) != len(polygons):
        return empty

    intervals: list[dict[str, Any]] = []
    totals = _graph_edge_totals(
        polygons, plane_models, pitches, outline,
        curved=curved, step_from_index=step_from_index,
        intervals_out=intervals,
    )

    # --- bucket the counted eave segments ---
    flat_3d = 0.0
    head_3d = 0.0
    gutter_records: list[dict[str, Any]] = []
    for record in intervals:
        if record["cls"] != "eave":
            continue
        if record["pitch_deg"] < _GUTTER_FLAT_PITCH_DEG:
            flat_3d += record["len3d_ft"]
        elif record["flow"] <= 0.0:
            head_3d += record["len3d_ft"]
        else:
            gutter_records.append(record)

    # --- chain consecutive records of one facet into runs ---
    # Records arrive in outline order. A run breaks wherever the
    # owning facet changes, a rake intervenes (rake records are
    # simply not eave records, so the chain breaks), or the
    # outline distance jumps by more than a dropped sliver
    # (the 0.3 m segment floor can drop a corner sliver between
    # two kept records of one run).
    runs: list[dict[str, Any]] = []
    current: list[dict[str, Any]] = []

    def flush() -> None:
        if not current:
            return
        runs.append(_gutter_run_from_records(current))

    for record in gutter_records:
        if current:
            prev = current[-1]
            gap = record["s0"] - prev["s1"]
            if record["owner"] != prev["owner"] or gap > 0.35 or gap < -0.01:
                flush()
                current = []
        current.append(record)
    flush()
    # A run that wraps the outline's zero point was split by the
    # interval order: merge first and last runs of one facet.
    if (
        len(runs) > 1
        and runs[0]["facet"] == runs[-1]["facet"]
        and not runs[0]["closed"]
        and not runs[-1]["closed"]
    ):
        head = runs[0]
        tail = runs.pop()
        # The tail owns the outline's end, the head its start:
        # in walk order the tail's records come first.
        merged_records = tail.pop("_records") + head.pop("_records")
        runs[0] = _gutter_run_from_records(merged_records)

    # Drainage area per run: the owning facet's reported area
    # split across its runs by gutter length.
    facet_gutter_plan: dict[int, float] = {}
    for run in runs:
        facet_gutter_plan[run["facet"]] = (
            facet_gutter_plan.get(run["facet"], 0.0) + run["plan_ft"]
        )
    for run in runs:
        total = facet_gutter_plan[run["facet"]]
        run["drainage_sqft"] = (
            round(facet_areas_sqft[run["facet"]] * run["plan_ft"] / total, 1)
            if total > 0
            else 0.0
        )

    # --- valley mouths: valley seams meeting the outline ---
    graph = _boundary_chains(polygons, outline)
    by_pair: dict[frozenset, list[dict[str, Any]]] = {}
    for chain in graph["chains"]:
        if len(chain["pair"]) == 2:
            by_pair.setdefault(frozenset(chain["pair"]), []).append(chain)
    seam_ends: list[tuple[float, float, str]] = []
    valley_pairs: set[tuple[int, int]] = set()
    for pair, pair_chains in by_pair.items():
        if -1 in pair:
            continue
        i, j = sorted(pair)
        plan_len = sum(
            sum(
                math.hypot(x1 - x0, y1 - y0)
                for (x0, y0), (x1, y1) in zip(
                    chain["verts"], chain["verts"][1:]
                )
            )
            for chain in pair_chains
        )
        if plan_len < _GRAPH_MIN_SEAM_M:
            continue
        surf_i = curved.get(i) if curved else None
        surf_j = curved.get(j) if curved else None
        if surf_i is not None or surf_j is not None:
            if surf_i is not None:
                classification = _classify_pair_curved_chord(
                    polygons[i], surf_i, plane_models[i], pitches[i],
                    polygons[j], plane_models[j], pitches[j],
                )
            else:
                classification = _classify_pair_curved_chord(
                    polygons[j], surf_j, plane_models[j], pitches[j],
                    polygons[i], plane_models[i], pitches[i],
                )
        else:
            classification = _classify_pair_local_chord(
                polygons[i], plane_models[i], pitches[i],
                polygons[j], plane_models[j], pitches[j],
                allow_step=(
                    step_from_index is None
                    or i >= step_from_index
                    or j >= step_from_index
                ),
            )
        for chain in pair_chains:
            for vx, vy in (chain["verts"][0], chain["verts"][-1]):
                seam_ends.append((vx, vy, classification or "unknown"))
        if classification == "valley":
            valley_pairs.add((i, j))
    outline_line = outline.boundary

    mouths: list[dict[str, Any]] = []
    unmatched: list[dict[str, Any]] = []
    for (i, j) in sorted(valley_pairs):
        for chain in by_pair[frozenset((i, j))]:
            for vx, vy in (chain["verts"][0], chain["verts"][-1]):
                if outline_line.distance(Point(vx, vy)) > 0.05:
                    continue  # interior end of the valley
                proj = _gutter_run_projection(runs, vx, vy)
                if proj is not None and proj[2] <= _GUTTER_MOUTH_SNAP_M:
                    ri, s_m, _d = proj
                    mouths.append({
                        "run": ri, "s_m": s_m, "x": vx, "y": vy,
                        "pair": f"{i}~{j}",
                    })
                else:
                    unmatched.append({
                        "x": round(vx, 2), "y": round(vy, 2),
                        "pair": f"{i}~{j}",
                        "nearest_run_m": None if proj is None else round(proj[2], 2),
                    })

    downspouts = _gutter_place_downspouts(
        runs, mouths, intervals, seam_ends
    )
    return _gutters_payload(
        runs, downspouts, mouths, unmatched,
        flat_3d, head_3d, totals, pitches,
    )


def _compute_gutters_from_facets(
    facets: list[dict[str, Any]],
    frozen_pair_classes: dict[tuple[int, int], str] | None = None,
    measured_totals: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Gutter runs and downspouts for FITTED facet hulls — the
    fallback path, used when no drawing shipped (see
    _facets_from_local_points).

    The drawing path reads its eave segments off the outline
    (_perimeter_totals), which only works when the polygons tile
    the outline. Fitted hulls do not tile it: they leave gaps,
    so the outline method counts barely half the eave (measured
    on West Park: 58.6 ft against the shipped 111.9 ft). This
    path therefore mirrors _compute_edge_lengths instead — the
    same loop, the same 0.75 m neighbour buffer, the same 0.3 m
    segment floor, the same _perimeter_edge_class verdict — and
    keeps the segments instead of summing them, so its eave
    partition reconciles against the _compute_edge_lengths
    totals the hull path ships by construction. Shared edges
    come from _shared_edge_span with the same fitted pair
    classification _compute_edge_lengths uses
    (_fitted_pair_classification), so a valley mouth here
    is the same valley the totals count.

    Eave segments are chained into runs by endpoint
    connectivity (a run breaks where a rake or a shared seam
    intervenes, since those segments are not in the chain);
    drainage, valley mouths, downspout placement and the
    payload are the same code as the drawing path
    (_gutter_place_downspouts, _gutters_payload). A curved
    discovered facet is measured on its tangent pseudo-plane,
    exactly as _compute_edge_lengths measures it — the shipped
    totals use the same plane, so the reconciliation holds.

    Returns the `gutters` payload dict, or a zero-valued dict
    when the facets have no counted eave at all."""
    from shapely.ops import unary_union

    if not facets:
        return _gutters_empty_dict()
    polygons: list[Polygon] = []
    for facet in facets:
        polygon = Polygon(facet["boundary_xy"])
        if not polygon.is_valid:
            fixed = make_valid(polygon)
            parts = (
                [fixed] if fixed.geom_type == "Polygon"
                else [part for part in getattr(fixed, "geoms", []) if part.geom_type == "Polygon"]
            )
            if not parts:
                return _gutters_empty_dict()
            polygon = max(parts, key=lambda part: part.area)
        polygons.append(polygon)
    planes = [
        tuple(facet["plane_model"]["z_equals_ax_plus_by_plus_c"])
        for facet in facets
    ]
    pitches = [float(facet["pitch_degrees"]) for facet in facets]
    areas = [float(facet["area_sqft"]) for facet in facets]
    if measured_totals is None:
        measured_totals = _compute_edge_lengths(
            facets, frozen_pair_classes=frozen_pair_classes
        ) or {}

    # --- shared edges: seams, valley pairs, seam endpoints ---
    seam_ends: list[tuple[float, float, str]] = []
    valley_pairs: set[tuple[int, int]] = set()
    valley_seams: dict[tuple[int, int], Any] = {}
    for i in range(len(facets)):
        for j in range(i + 1, len(facets)):
            a_i, b_i, c_i = planes[i]
            a_j, b_j, c_j = planes[j]
            span = _shared_edge_span(
                polygons[i], a_i, b_i, c_i, pitches[i],
                polygons[j], a_j, b_j, c_j, pitches[j],
            )
            if span is None:
                continue
            _length_m, _live_class, seam = span
            # N2: the same fitted classification the totals use
            # (_fitted_pair_classification), so a valley mouth here
            # is the same valley the totals count — the frozen
            # verdict no longer overrides the live one on either
            # path.
            classification = _fitted_pair_classification(
                polygons[i], planes[i], pitches[i],
                polygons[j], planes[j], pitches[j],
                span,
                (frozen_pair_classes or {}).get((i, j)),
            )
            if classification is None:
                continue
            for component in _line_components(seam):
                coords = list(component.coords)
                if len(coords) < 2:
                    continue
                seam_ends.append((coords[0][0], coords[0][1], classification))
                seam_ends.append((coords[-1][0], coords[-1][1], classification))
            if classification == "valley":
                valley_pairs.add((i, j))
                valley_seams[(i, j)] = seam

    # --- unshared perimeter, per facet, per straight segment ---
    # Verbatim the _compute_edge_lengths loop, keeping segments.
    records: list[dict[str, Any]] = []
    for i, facet in enumerate(facets):
        others = [polygons[j].buffer(0.75) for j in range(len(facets)) if j != i]
        if others:
            perimeter = polygons[i].boundary.difference(unary_union(others))
        else:
            perimeter = polygons[i].boundary
        a, b, c = planes[i]
        grad = math.hypot(a, b)
        for component in _line_components(perimeter):
            coords = list(component.coords)
            for (x0, y0), (x1, y1) in zip(coords, coords[1:]):
                span = math.hypot(x1 - x0, y1 - y0)
                if span < 0.3:
                    continue
                ux, uy = (x1 - x0) / span, (y1 - y0) / span
                slope_along = a * ux + b * uy
                length_ft = span * math.sqrt(1.0 + slope_along * slope_along) * _FT_PER_M
                nx, ny = _outward_normal(
                    polygons[i], (x0 + x1) / 2.0, (y0 + y1) / 2.0, ux, uy
                )
                cls = _perimeter_edge_class(a, b, ux, uy, nx, ny)
                if grad > 1e-6:
                    flow = (-a / grad) * nx + (-b / grad) * ny
                else:
                    flow = 0.0
                mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
                records.append({
                    "s0": 0.0, "s1": 0.0,
                    "owner": i, "cls": cls,
                    "x0": x0, "y0": y0, "x1": x1, "y1": y1,
                    "plan_ft": span * _FT_PER_M,
                    "len3d_ft": length_ft,
                    "z_m": a * mx + b * my + c,
                    "z0_m": a * x0 + b * y0 + c,
                    "z1_m": a * x1 + b * y1 + c,
                    "flow": flow,
                    "pitch_deg": pitches[i],
                })

    # --- bucket the counted eave segments ---
    flat_3d = 0.0
    head_3d = 0.0
    gutter_records: list[dict[str, Any]] = []
    for record in records:
        if record["cls"] != "eave":
            continue
        if record["pitch_deg"] < _GUTTER_FLAT_PITCH_DEG:
            flat_3d += record["len3d_ft"]
        elif record["flow"] <= 0.0:
            head_3d += record["len3d_ft"]
        else:
            gutter_records.append(record)

    # --- chain one facet's segments into runs by endpoints ---
    # Segments arrive in no particular order (the difference
    # returns components arbitrarily), so each run is grown from
    # both ends until no unvisited segment touches it. A run
    # breaks where a rake or a shared seam intervenes — those
    # segments are simply not in the chain — and at a corner
    # sliver the 0.3 m floor dropped. _gutter_run_from_records
    # flips a backwards record onto the walk itself.
    runs: list[dict[str, Any]] = []
    by_owner: dict[int, list[dict[str, Any]]] = {}
    for record in gutter_records:
        by_owner.setdefault(record["owner"], []).append(record)
    for owner in sorted(by_owner):
        remaining = list(by_owner[owner])
        while remaining:
            chain = [remaining.pop(0)]
            grew = True
            while grew:
                grew = False
                head_x, head_y = chain[0]["x0"], chain[0]["y0"]
                tail_x, tail_y = chain[-1]["x1"], chain[-1]["y1"]
                for k, rec in enumerate(remaining):
                    d_head_start = math.hypot(rec["x0"] - head_x, rec["y0"] - head_y)
                    d_head_end = math.hypot(rec["x1"] - head_x, rec["y1"] - head_y)
                    d_tail_start = math.hypot(rec["x0"] - tail_x, rec["y0"] - tail_y)
                    d_tail_end = math.hypot(rec["x1"] - tail_x, rec["y1"] - tail_y)
                    if min(d_head_start, d_head_end) <= 0.05:
                        chain.insert(0, rec)
                        remaining.pop(k)
                        grew = True
                        break
                    if min(d_tail_start, d_tail_end) <= 0.05:
                        chain.append(rec)
                        remaining.pop(k)
                        grew = True
                        break
            runs.append(_gutter_run_from_records(chain))

    # Drainage area per run: the owning facet's reported area
    # split across its runs by gutter length.
    facet_gutter_plan: dict[int, float] = {}
    for run in runs:
        facet_gutter_plan[run["facet"]] = (
            facet_gutter_plan.get(run["facet"], 0.0) + run["plan_ft"]
        )
    for run in runs:
        total = facet_gutter_plan[run["facet"]]
        run["drainage_sqft"] = (
            round(areas[run["facet"]] * run["plan_ft"] / total, 1)
            if total > 0
            else 0.0
        )

    # --- valley mouths: valley seams meeting the outer boundary ---
    union_boundary = unary_union(polygons).boundary
    mouths: list[dict[str, Any]] = []
    unmatched: list[dict[str, Any]] = []
    for (i, j) in sorted(valley_pairs):
        seam = valley_seams[(i, j)]
        for component in _line_components(seam):
            coords = list(component.coords)
            if len(coords) < 2:
                continue
            for vx, vy in (coords[0], coords[-1]):
                if union_boundary.distance(Point(vx, vy)) > 0.05:
                    continue  # interior end of the valley
                proj = _gutter_run_projection(runs, vx, vy)
                if proj is not None and proj[2] <= _GUTTER_MOUTH_SNAP_M:
                    ri, s_m, _d = proj
                    mouths.append({
                        "run": ri, "s_m": s_m, "x": vx, "y": vy,
                        "pair": f"{i}~{j}",
                    })
                else:
                    unmatched.append({
                        "x": round(vx, 2), "y": round(vy, 2),
                        "pair": f"{i}~{j}",
                        "nearest_run_m": None if proj is None else round(proj[2], 2),
                    })

    downspouts = _gutter_place_downspouts(
        runs, mouths, records, seam_ends
    )
    return _gutters_payload(
        runs, downspouts, mouths, unmatched,
        flat_3d, head_3d, measured_totals, pitches,
    )


def _gutter_run_from_records(
    records: list[dict[str, Any]],
) -> dict[str, Any]:
    """One gutter run from consecutive outline-interval records
    of one facet: ordered vertices with heights, cumulative
    plan distances, plan and 3D lengths. The records follow the
    outline, so each record starts where the previous ended
    (up to a dropped corner sliver); a record that arrives
    backwards is flipped onto the walk."""
    verts: list[tuple[float, float, float]] = []
    cum: list[float] = [0.0]
    len3d = 0.0
    zs: list[float] = []
    for record in records:
        a = (record["x0"], record["y0"])
        b = (record["x1"], record["y1"])
        z_a = record["z0_m"]
        z_b = record["z1_m"]
        if not verts:
            verts.append((a[0], a[1], z_a))
            verts.append((b[0], b[1], z_b))
            cum.append(record["plan_ft"] / _FT_PER_M)
        else:
            last = verts[-1]
            d_a = math.hypot(a[0] - last[0], a[1] - last[1])
            d_b = math.hypot(b[0] - last[0], b[1] - last[1])
            if d_a <= d_b:
                verts.append((b[0], b[1], z_b))
                cum.append(cum[-1] + record["plan_ft"] / _FT_PER_M)
            else:
                verts.append((a[0], a[1], z_a))
                cum.append(cum[-1] + record["plan_ft"] / _FT_PER_M)
        len3d += record["len3d_ft"]
        zs.append(record["z_m"])
    closed = (
        len(verts) >= 3
        and math.hypot(verts[0][0] - verts[-1][0], verts[0][1] - verts[-1][1]) <= 0.01
    )
    # Lengths stay unrounded here: the payload rounds the summed
    # totals, and rounding per run first would drift the
    # reconciliation by up to 0.05 ft per run.
    return {
        "facet": records[0]["owner"],
        "verts": verts,
        "cum_m": cum,
        "plan_ft": cum[-1] * _FT_PER_M,
        "len3d_ft": len3d,
        "z_min": round(min(zs), 2),
        "z_max": round(max(zs), 2),
        "closed": closed,
        "_records": records,
    }


def _gutter_place_downspouts(
    runs: list[dict[str, Any]],
    mouths: list[dict[str, Any]],
    intervals: list[dict[str, Any]],
    seam_ends: list[tuple[float, float, str]],
) -> list[dict[str, Any]]:
    """Downspout positions (local metres) for the runs: corners,
    valley mouths, then spacing/capacity infill; shared corners
    merged across runs. Returns one dict per downspout with
    local x/y, the runs it serves, its distance along the first
    of them, the eave height there, and why it is there."""
    # Rake endpoints, for "rake junction" run-end labels.
    rake_points: list[tuple[float, float]] = []
    for record in intervals:
        if record["cls"] == "rake":
            rake_points.append((record["x0"], record["y0"]))
            rake_points.append((record["x1"], record["y1"]))

    def endpoint_kind(x: float, y: float) -> str:
        for rx, ry in rake_points:
            if math.hypot(x - rx, y - ry) <= 0.05:
                return "rake junction"
        for sx, sy, cls in seam_ends:
            if math.hypot(x - sx, y - sy) <= 0.3:
                return "valley foot" if cls == "valley" else "seam foot"
        return "outline corner"

    def z_at(run: dict[str, Any], s_m: float) -> float:
        verts, cum = run["verts"], run["cum_m"]
        if s_m <= 0:
            return verts[0][2]
        if s_m >= cum[-1]:
            return verts[-1][2]
        for k in range(len(cum) - 1):
            if cum[k] <= s_m <= cum[k + 1]:
                if cum[k + 1] == cum[k]:
                    return verts[k][2]
                t = (s_m - cum[k]) / (cum[k + 1] - cum[k])
                return verts[k][2] + t * (verts[k + 1][2] - verts[k][2])
        return verts[-1][2]

    def point_at(run: dict[str, Any], s_m: float) -> tuple[float, float]:
        verts, cum = run["verts"], run["cum_m"]
        if s_m <= 0:
            return verts[0][0], verts[0][1]
        if s_m >= cum[-1]:
            return verts[-1][0], verts[-1][1]
        for k in range(len(cum) - 1):
            if cum[k] <= s_m <= cum[k + 1]:
                if cum[k + 1] == cum[k]:
                    return verts[k][0], verts[k][1]
                t = (s_m - cum[k]) / (cum[k + 1] - cum[k])
                return (
                    verts[k][0] + t * (verts[k + 1][0] - verts[k][0]),
                    verts[k][1] + t * (verts[k + 1][1] - verts[k][1]),
                )
        return verts[-1][0], verts[-1][1]

    placed: list[dict[str, Any]] = []
    for ri, run in enumerate(runs):
        length_m = run["cum_m"][-1]
        length_ft = length_m * _FT_PER_M
        need = max(
            1, math.ceil(run["drainage_sqft"] / _GUTTER_SQFT_PER_DOWNSPOUT)
        ) if run["drainage_sqft"] > 0 else 1
        if run["closed"]:
            count = max(2, math.ceil(length_ft / _GUTTER_MAX_SPACING_FT), need)
            pts = [k * length_m / count for k in range(count)]
            reasons = {
                s: ("spacing", "closed-loop even spacing") for s in pts
            }
        else:
            fixed: list[tuple[float, str, str]] = []
            x0, y0, _z0 = run["verts"][0]
            x1, y1, _z1 = run["verts"][-1]
            fixed.append((0.0, "corner", endpoint_kind(x0, y0)))
            fixed.append((length_m, "corner", endpoint_kind(x1, y1)))
            # Interior outline corners the run turns through.
            turn_min = math.cos(math.radians(_GUTTER_CORNER_TURN_DEG))
            for k in range(1, len(run["verts"]) - 1):
                ax, ay, _az = run["verts"][k - 1]
                bx, by, _bz = run["verts"][k]
                cx, cy, _cz = run["verts"][k + 1]
                v1x, v1y = bx - ax, by - ay
                v2x, v2y = cx - bx, cy - by
                n1 = math.hypot(v1x, v1y)
                n2 = math.hypot(v2x, v2y)
                if n1 <= 0 or n2 <= 0:
                    continue
                if (v1x * v2x + v1y * v2y) / (n1 * n2) < turn_min:
                    fixed.append((run["cum_m"][k], "corner", "outline corner"))
            for mouth in mouths:
                if mouth["run"] == ri:
                    fixed.append((mouth["s_m"], "valley", f"valley {mouth['pair']} mouth"))
            fixed.sort()
            merged: list[list[Any]] = []
            for s_m, reason, detail in fixed:
                if merged and abs(s_m - merged[-1][0]) <= 0.5:
                    prev = merged[-1]
                    reasons_set = set(prev[1].split("+")) | {reason}
                    prev[1] = "+".join(sorted(reasons_set))
                    prev[2] = _gutter_merge_detail(prev[2], detail)
                else:
                    merged.append([s_m, reason, detail])
            pts = [m[0] for m in merged]
            reasons = {m[0]: (m[1], m[2]) for m in merged}
            guard = 0
            while guard < 50:
                guard += 1
                ordered = sorted(pts)
                gaps = [(b - a, a, b) for a, b in zip(ordered, ordered[1:])]
                max_gap_ft = (
                    max(g for g, _a, _b in gaps) * _FT_PER_M if gaps else 0.0
                )
                if len(ordered) >= need and max_gap_ft <= _GUTTER_MAX_SPACING_FT:
                    break
                if not gaps:
                    break
                _g, a, b = max(gaps)
                mid = (a + b) / 2.0
                pts.append(mid)
                reasons[mid] = (
                    ("capacity", "capacity")
                    if len(ordered) < need
                    else ("spacing", "largest-gap midpoint")
                )
            pts = sorted(pts)
        for s_m in pts:
            x, y = point_at(run, s_m)
            reason, detail = reasons.get(s_m, ("spacing", ""))
            placed.append({
                "run": ri, "s_m": s_m, "x": x, "y": y, "z_m": z_at(run, s_m),
                "reason": reason, "detail": detail,
            })

    # Shared corners serve two runs with one downspout.
    final: list[dict[str, Any]] = []
    for d in sorted(placed, key=lambda d: (d["run"], d["s_m"])):
        dup = None
        for f in final:
            if math.hypot(d["x"] - f["x"], d["y"] - f["y"]) <= _GUTTER_MERGE_M:
                dup = f
                break
        if dup is None:
            final.append({
                "x": round(d["x"], 2), "y": round(d["y"], 2),
                "z_m": round(d["z_m"], 2),
                "runs": [d["run"]],
                "s_ft": round(d["s_m"] * _FT_PER_M, 1),
                "reason": d["reason"], "detail": d["detail"],
            })
        else:
            if d["run"] not in dup["runs"]:
                dup["runs"].append(d["run"])
            reasons_set = set(dup["reason"].split("+")) | set(d["reason"].split("+"))
            dup["reason"] = "+".join(sorted(reasons_set))
            dup["detail"] = _gutter_merge_detail(dup["detail"], d["detail"])
    final.sort(key=lambda d: (min(d["runs"]), d["s_ft"]))
    return final


def _dedupe_ring_points(polygon: Polygon) -> Polygon:
    """Drop consecutive ring vertices that duplicate (within 0.1 mm)
    the previous kept vertex, and a closing vertex that repeats the
    first. Polygonized faces can carry a point twice in a row where
    the boundary graph contracted a micro-segment, and noding leaves
    hairline-apart vertex pairs (micrometres) at junctions; neither
    carries geometry, but both trip the emission ring checks
    (minimum consecutive-vertex distance) and the converter's
    duplicate-point rejection. Returns the input unchanged when
    nothing is dropped or the rebuild is not a faithful copy (same
    validity, area within 0.1%).

    Out-and-back spurs are dropped the same way: a vertex that
    returns to (within 0.1 mm of) an earlier vertex of the same ring,
    with exactly one vertex between them, more than 1 m from the
    base, is the tip of a spur the polygonize walk left behind — the
    walk went out to a distant corner and straight back (Miramar
    facet-7, Dec 2026: a 17 m spur to the roof's far corner and back,
    base 68 nm apart). The spur encloses no area, but serializing the ring
    to the 7 dp lat/lon grid collapses its base exactly, the ring
    goes invalid in the converter's frame, and the converter repair
    then rebuilds it as a triangle inside the neighbouring facet
    (a 624 sq ft hole in the sketch plus a doubled facet). Dropping
    the spur's tip and return together removes the defect at the
    source; the fidelity check below refuses the removal whenever
    the excursion encloses real area."""
    if polygon.is_empty or polygon.geom_type != "Polygon":
        return polygon
    ring = _ring_coords(polygon)
    deduped: list[tuple[float, float]] = []
    for point in ring:
        if deduped and math.hypot(
            point[0] - deduped[-1][0], point[1] - deduped[-1][1]
        ) <= 1e-4:
            continue
        deduped.append(point)
    while len(deduped) > 1 and math.hypot(
        deduped[-1][0] - deduped[0][0], deduped[-1][1] - deduped[0][1]
    ) <= 1e-4:
        deduped.pop()
    # Out-and-back spurs: a vertex that returns to (within 0.1 mm
    # of) an earlier vertex of the same ring, with exactly ONE vertex
    # between them, more than 1 m from the base — the polygonize walk
    # went out to a distant corner and straight back. Miramar facet-7
    # (Dec 2026) carried exactly this: a 17 m spur out to the roof's
    # far corner and back, its base 68 nm apart. The spur encloses no
    # area, but serializing the ring to the 7 dp lat/lon grid
    # collapses its base exactly, the ring goes invalid in the
    # converter's frame, and the converter repair then rebuilds it as
    # a triangle inside the neighbouring facet (a 624 sq ft hole in
    # the sketch plus a doubled facet). Dropping the spur's tip and
    # return together removes the defect at the source; the fidelity
    # check below refuses the removal whenever it moves real area.
    #
    # The rule is deliberately narrow — one tip vertex, far from the
    # base — because the wider form (any repeat, any excursion)
    # fires on real geometry elsewhere and moves validated totals
    # away from the pro reports: multi-vertex excursions between
    # repeats are hairline sliver lobes (real facet regions, e.g.
    # Maria's 19 m excursion), and a tip at the base is a
    # zero-length micro-spike the converter repair already
    # sanitizes. Only the far single-tip needle is removed here; a
    # multi-vertex spur that ever reaches the converter is still
    # caught by the fidelity guard in _repair_boundaries_for_converter.
    changed = True
    while changed and len(deduped) > 3:
        changed = False
        count = len(deduped)
        for i in range(count):
            j = i + 2
            if j >= count:
                continue
            if i == 0 and j == count - 1:
                continue  # the ring's own closure, not a spur
            if math.hypot(
                deduped[i][0] - deduped[j][0],
                deduped[i][1] - deduped[j][1],
            ) > 1e-4:
                continue
            if math.hypot(
                deduped[i + 1][0] - deduped[i][0],
                deduped[i + 1][1] - deduped[i][1],
            ) <= 1.0:
                continue  # micro-spike, not a far corner-and-back
            del deduped[i + 1 : j + 1]
            changed = True
            break
    if len(deduped) == len(ring) or len(deduped) < 3:
        return polygon
    rebuilt = Polygon(deduped)
    if (
        rebuilt.is_empty
        or rebuilt.is_valid != polygon.is_valid
        or abs(rebuilt.area - polygon.area) > 0.001 * max(polygon.area, 1e-9)
    ):
        return polygon
    return rebuilt


def _chain_is_smooth_arc(verts: list[tuple[float, float]]) -> bool:
    """True when a chain bends smoothly in one direction — a curved
    feature (a cone turret's rim arc), not a staircase or a straight
    run. The emission step has no access to the fitter's curved-surface
    info, so the arc is recognised geometrically: every non-trivial
    turn has the same sign and none is sharp, and the chain turns at
    least 25 degrees end to end. A raster staircase turns ~90 degrees
    with alternating signs; a straight run turns ~0 end to end; a
    real corner has one sharp turn. All three simplify; only the arc
    is left exactly as drawn (its vertices sit on the fitted circle,
    and chorded arc segments would visibly facet it)."""
    if len(verts) < 4:
        return False
    turns: list[float] = []
    for a, b, c in zip(verts, verts[1:], verts[2:]):
        v1 = (b[0] - a[0], b[1] - a[1])
        v2 = (c[0] - b[0], c[1] - b[1])
        n1, n2 = math.hypot(*v1), math.hypot(*v2)
        if n1 < 1e-9 or n2 < 1e-9:
            continue
        cosang = max(
            -1.0, min(1.0, (v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2))
        )
        cross = v1[0] * v2[1] - v1[1] * v2[0]
        turns.append(
            math.copysign(math.degrees(math.acos(cosang)), cross)
            if cross != 0
            else 0.0
        )
    nonzero = [t for t in turns if abs(t) > 1e-9]
    if not nonzero:
        return False
    if any(t * nonzero[0] < 0 for t in nonzero):
        return False  # turns alternate: a staircase, not an arc
    if max(abs(t) for t in nonzero) > 25.0:
        return False  # a sharp corner, not a smooth arc
    return abs(sum(nonzero)) >= 25.0


def _simplify_tiling_chains(
    chains: list[dict[str, Any]], tol_m: float
) -> bool:
    """Douglas-Peucker simplification of boundary chains on the SHARED
    graph, in place; True when any chain changed. A chain is one
    object seen identically by both facets it separates, so dropping
    its interior vertices can never pull the two sides of a seam
    apart the way per-ring simplification provably does (Phase 1).
    Chain endpoints (junctions) never move — Douglas-Peucker keeps
    the first and last vertex — and closed island rings are left
    untouched. Smooth arcs (cone rims, see _chain_is_smooth_arc)
    ship exactly as drawn.

    Only raster-staircase vertices may be dropped: a vertex whose
    two original adjacent segments are both cell-scale (see
    EMISSION_STAIRCASE_MAX_SEG_M). The length gate is what separates
    a staircase step from a real feature: the DSM cell is at most
    0.50 m, so a staircase step is short, while a jog in the outline
    or a corner sits between long segments — Maria's eave jogs
    deviate only ~0.2 m from their chord but sit between 4-7 m
    segments, and dropping them would straighten a real edge. A
    non-staircase vertex always forces a split (it is kept, however
    small its deviation); a staircase-only stretch collapses to its
    chord only when every vertex in it deviates within ``tol_m`` —
    the Douglas-Peucker guarantee, so no shipped point moves farther
    than ``tol_m`` from the drawn line it replaces."""
    changed = False
    for chain in chains:
        verts = chain["verts"]
        if len(verts) <= 2 or verts[0] == verts[-1]:
            continue  # already a segment; closed island rings untouched
        if _chain_is_smooth_arc(verts):
            continue
        stair = [False] * len(verts)
        for idx in range(1, len(verts) - 1):
            seg_in = math.hypot(
                verts[idx][0] - verts[idx - 1][0],
                verts[idx][1] - verts[idx - 1][1],
            )
            seg_out = math.hypot(
                verts[idx + 1][0] - verts[idx][0],
                verts[idx + 1][1] - verts[idx][1],
            )
            stair[idx] = (
                seg_in <= EMISSION_STAIRCASE_MAX_SEG_M
                and seg_out <= EMISSION_STAIRCASE_MAX_SEG_M
            )
        if not any(stair):
            continue

        def deviation(point, a, b):
            chord = (b[0] - a[0], b[1] - a[1])
            chord_len = math.hypot(*chord)
            return (
                abs(
                    chord[0] * (point[1] - a[1])
                    - chord[1] * (point[0] - a[0])
                )
                / chord_len
                if chord_len > 1e-9
                else 0.0
            )

        def simplify(span: list[int]) -> list[int]:
            if len(span) <= 2:
                return span
            first, last = span[0], span[-1]
            a, b = verts[first], verts[last]
            protected = [
                (deviation(verts[i], a, b), i)
                for i in span[1:-1]
                if not stair[i]
            ]
            if protected:
                _, split = max(protected)
                return (
                    simplify(span[: span.index(split) + 1])
                    + simplify(span[span.index(split):])[1:]
                )
            worst, split = max(
                (deviation(verts[i], a, b), i) for i in span[1:-1]
            )
            if worst <= tol_m:
                return [first, last]
            return (
                simplify(span[: span.index(split) + 1])
                + simplify(span[span.index(split):])[1:]
            )

        kept_idx = simplify(list(range(len(verts))))
        if len(kept_idx) == len(verts):
            continue
        chain["verts"] = [verts[i] for i in kept_idx]
        changed = True
    return changed


def _staircase_cell_m(
    verts: list[tuple[float, float]],
) -> float | None:
    """The DSM cell size a seam chain's trace was polygonized on, or
    None when the chain does not carry the raster-staircase
    signature: at least EMISSION_STAIRCASE_AXIS_SHARE of its segments
    axis-aligned (the polygonize step emits cell edges, axis-parallel
    in the local frame), and those segments' lengths whole multiples
    — within 3 cm — of one cell in the DSM range. The cell is
    estimated from the segment lengths themselves: the smallest
    in-range length whose multiples explain the rest, refined by the
    mean of length/multiplicity so serialization rounding cannot
    bias it. Genuine geometry — hull borders, surgery output, a bent
    seam of long segments — has no such cell and is refused: this
    estimator is what keeps the straightener below from ever
    touching a drawn line that is not a raster trace."""
    components: list[float] = []
    segments = 0
    for (x0, y0), (x1, y1) in zip(verts, verts[1:]):
        dx, dy = x1 - x0, y1 - y0
        length = math.hypot(dx, dy)
        if length < 1e-9:
            continue
        segments += 1
        if min(abs(dx), abs(dy)) <= 0.02 * length:
            components.append(max(abs(dx), abs(dy)))
    if segments == 0 or len(components) < (
        EMISSION_STAIRCASE_AXIS_SHARE * segments
    ):
        return None
    candidates = sorted({
        round(c, 2)
        for c in components
        if EMISSION_STAIRCASE_CELL_MIN_M
        <= c
        <= EMISSION_STAIRCASE_CELL_MAX_M
    })
    for cell in candidates:
        ks = [max(1, round(c / cell)) for c in components]
        explained = sum(
            1
            for c, k in zip(components, ks)
            if abs(c - k * cell) <= 0.03
        )
        if explained < 0.9 * len(components):
            continue
        refined = (
            sum(c / k for c, k in zip(components, ks)) / len(components)
        )
        if (
            EMISSION_STAIRCASE_CELL_MIN_M
            <= refined
            <= EMISSION_STAIRCASE_CELL_MAX_M
        ):
            return refined
    return None


def _straighten_staircase_chains(
    chains: list[dict[str, Any]],
) -> bool:
    """Straighten raster-staircase SEAM chains on the shared graph,
    in place; True when any chain changed (defect D2, pro comparison
    2026-12-08: the drawing polygons produced by _drawing_partition
    carry raster-trace chains instead of single straight segments
    per seam — Francisco's facets 4/5 share an 18-vertex chain of
    0.39 m grid steps, Heron's facets 1/3 a 27-vertex chain of
    0.50 m steps).

    The Douglas-Peucker pass above cannot do this: its tolerance
    (0.30 m) is a guarantee about the DRAWN trace, and a staircase
    corner sits up to a cell diagonal (0.55-0.71 m at these
    densities) off the crease the trace follows, so the recursion
    keeps the corners; on Heron the small thinning it did achieve
    was then discarded wholesale because the polygonize rebuild did
    not reduce the total vertex count. The surgery's Phase 5
    straightening works on the same traces but is per-chain
    vetoable — a vetoed chain ships its raw trace, and until now
    nothing at the emission gate caught it.

    A chain qualifies only with the polygonize signature
    (_staircase_cell_m). It is then verified against the crease
    evidence the trace itself carries: the trace is the DSM's
    residual-crossing border — where the point cloud stops
    supporting one plane and starts supporting the other — so a
    total-least-squares line through the trace's own vertices (the
    _tls_line fit, with its outlier trimming and isotropy refusal)
    is a fit to that evidence, and a piece ships as one straight
    segment only when every traced vertex sits within one cell
    diagonal of the fit. The pair's plane-intersection line is
    deliberately NOT the target: per playbook §6 a drawn seam
    answers to the point-cloud crease, not to the planes, and the
    D6 crease correction moves seams upstream of here — this pass
    keeps the chain's own junction vertices exactly where the
    tiling put them (junctions never move at emission) and only
    removes the raster vertices between them, projecting an
    interior split point onto its piece's fitted line when it sits
    within the band of it, so the shipped segment follows the
    trace's trend rather than the chord between two opposite
    staircase teeth (the chord's systematic area bias is what the
    projection removes — measured on Heron's shipped tiling, the
    raw chord moved 8.4 m^2 between facets, the projected segment
    1.2 m^2). A piece that fits no line, or deviates beyond the
    band, is split at its worst chord deviation and retried; a
    genuine bend — a corner where the trend changes — therefore
    keeps its vertex, and a piece that still fits nothing keeps
    its traced vertices. Perimeter chains are not seams and are
    never touched (the outline is other work's geometry), and
    smooth arcs keep every vertex, as in _simplify_tiling_chains.
    The rebuild and its guards in _condition_tiling_for_emission
    arbitrate the result exactly as for the DP pass."""
    changed = False
    for chain in chains:
        verts = chain["verts"]
        pair = chain["pair"]
        if (
            len(pair) != 2
            or -1 in pair
            or len(verts) < 5
            or verts[0] == verts[-1]
            or _chain_is_smooth_arc(verts)
        ):
            continue
        cell = _staircase_cell_m(verts)
        if cell is None:
            continue
        band = math.sqrt(2.0) * cell + EMISSION_STAIRCASE_BAND_SLACK_M

        def deviation(
            point: tuple[float, float],
            line: tuple[float, float, float],
        ) -> float:
            la, lb, lc = line
            return (
                abs(la * point[0] + lb * point[1] + lc)
                / math.hypot(la, lb)
            )

        def project(
            point: tuple[float, float],
            line: tuple[float, float, float],
        ) -> tuple[float, float]:
            la, lb, lc = line
            t = -(la * point[0] + lb * point[1] + lc) / (la * la + lb * lb)
            return (point[0] + la * t, point[1] + lb * t)

        def pieces_for(
            piece_verts: list[tuple[float, float]], depth: int
        ) -> list[tuple[list[tuple[float, float]], Any]]:
            if len(piece_verts) <= 2:
                return [(piece_verts, None)]
            traced = LineString(piece_verts).length
            chord = math.hypot(
                piece_verts[-1][0] - piece_verts[0][0],
                piece_verts[-1][1] - piece_verts[0][1],
            )
            line = None
            if traced > 0 and chord >= 0.5 * traced:
                line = _tls_line(piece_verts)
            if line is not None and max(
                deviation(v, line) for v in piece_verts
            ) <= band:
                # The trend fits — but the shipped segment runs
                # between the piece's endpoints (junctions do not
                # move), so the chord must not stray from the
                # evidence either: a short sharp corner can sit
                # close to its own least-squares line while standing
                # far off its chord, and straightening it would cut
                # a real corner. The chord bound is the surgery's
                # own straightening limit — the same deviation
                # _straighten_chain_pieces already accepts on this
                # path's traces.
                (x0, y0), (x1, y1) = piece_verts[0], piece_verts[-1]
                dx, dy = x1 - x0, y1 - y0
                chord_dev = max(
                    abs(dx * (y - y0) - dy * (x - x0)) / chord
                    for x, y in piece_verts
                )
                if chord_dev <= max(band, _SURGERY_STRAIGHTEN_MAX_DEV_M):
                    return [(piece_verts, line)]
            (x0, y0), (x1, y1) = piece_verts[0], piece_verts[-1]
            dx, dy = x1 - x0, y1 - y0
            split_at, worst = -1, 0.0
            for k in range(1, len(piece_verts) - 1):
                x, y = piece_verts[k]
                dev = (
                    abs(dx * (y - y0) - dy * (x - x0)) / chord
                    if chord > 1e-9
                    else 0.0
                )
                if dev > worst:
                    split_at, worst = k, dev
            if (
                depth >= 3
                or len(piece_verts) < 4
                or split_at < 0
                or worst <= band
            ):
                return [(piece_verts, None)]
            return (
                pieces_for(piece_verts[: split_at + 1], depth + 1)
                + pieces_for(piece_verts[split_at:], depth + 1)
            )

        pieces = pieces_for(verts, 0)
        if not any(line is not None for _pv, line in pieces):
            continue
        # A boundary between two straightened pieces whose fitted
        # trends differ materially is a genuine bend in the seam:
        # the shared vertex is the corner where the crease turns,
        # and neither side may project it onto its own line (the
        # projection would drag the corner along the other trend).
        bend_boundaries: set[int] = set()
        for idx in range(1, len(pieces)):
            prev_line, line = pieces[idx - 1][1], pieces[idx][1]
            if prev_line is None or line is None:
                continue
            d_prev = (-prev_line[1], prev_line[0])
            d_cur = (-line[1], line[0])
            dot = abs(
                d_prev[0] * d_cur[0] + d_prev[1] * d_cur[1]
            ) / (
                math.hypot(*d_prev) * math.hypot(*d_cur)
            )
            if math.degrees(math.acos(min(1.0, dot))) > 10.0:
                bend_boundaries.add(idx)
        out: list[tuple[float, float]] = []
        for idx, (piece_verts, line) in enumerate(pieces):
            if line is None:
                seg = list(piece_verts)
            else:
                a, b = piece_verts[0], piece_verts[-1]
                if (
                    idx > 0
                    and idx not in bend_boundaries
                    and deviation(a, line) <= band
                ):
                    a = project(a, line)
                if (
                    idx < len(pieces) - 1
                    and idx + 1 not in bend_boundaries
                    and deviation(b, line) <= band
                ):
                    b = project(b, line)
                seg = [a, b]
            if not out:
                out = seg
                continue
            # The vertex shared by two pieces: each straightened
            # piece may carry its own projection of it. Prefer a
            # projection over the traced point (a projection is the
            # trend-corrected position); when both pieces projected
            # it, the longer piece's trend wins.
            traced_shared = piece_verts[0]
            prev_end, cur_start = out[-1], seg[0]
            if cur_start != traced_shared and prev_end == traced_shared:
                out[-1] = cur_start
            elif (
                cur_start != traced_shared
                and prev_end != traced_shared
                and LineString(piece_verts).length
                >= LineString(pieces[idx - 1][0]).length
            ):
                out[-1] = cur_start
            out.extend(seg[1:])
        if len(out) < len(verts):
            chain["verts"] = out
            changed = True
    return changed


def _condition_tiling_for_emission(
    polygons: list[Polygon],
) -> list[Polygon] | None:
    """Coincidence-preserving conditioning for an exact facet tiling
    (the surgery's output): the rings already tile exactly — shared
    edges coincident, junctions single points — so the legacy
    conditioning passes (per-ring sparsify, conflation, overlap
    subtraction across an EMISSION_GAP_M hairline) must NOT run: each
    of them moves or cuts one side of a seam without the other and
    would re-introduce the divergent traces the surgery removed.
    What remains is validity repair (a no-op on polygonized faces),
    the same per-facet destruction guard the legacy path applies,
    and shared-graph ring simplification (see _simplify_tiling_chains
    and _straighten_staircase_chains): raster tilings arrive with a
    staircase vertex every DSM cell along every seam, and the rings
    ship that staircase to the sketch — the simplification drops it
    on the shared graph, so both facets see the same straightened
    line and the tiling stays exact. When no chain changes, the
    tiling ships exactly as repaired. Returns
    None when the tiling cannot be conditioned without breaking
    coincidence; the caller then falls back to the legacy
    conditioning, today's behaviour."""
    if not polygons:
        return list(polygons)
    originals = list(polygons)
    repaired = [
        _dedupe_ring_points(_repaired_polygon(polygon)) for polygon in originals
    ]
    for original, candidate in zip(originals, repaired):
        if (
            candidate.is_empty
            or not candidate.is_valid
            or candidate.area
            < MIN_FACET_REMAINING_FRACTION * original.area - 1e-9
            or candidate.area > 1.10 * original.area + 1e-9
        ):
            return None
    # The premise of this path is an exact tiling: verify the rings
    # really are pairwise disjoint before trusting them as one.
    for i in range(len(repaired)):
        for j in range(i + 1, len(repaired)):
            if repaired[i].intersection(repaired[j]).area > 1e-6:
                return None

    def within_limits(rings: list[Polygon]) -> bool:
        for polygon in rings:
            ring = _ring_coords(polygon)
            if len(ring) > EMISSION_MAX_RING_POINTS:
                return False
            for a, b in zip(ring, ring[1:] + ring[:1]):
                # Only a literal zero-length segment is rejected
                # here. Closer-than-a-centimetre vertex pairs are
                # real tiling micro-geometry (junction pinches tens
                # of micrometres apart, load-bearing for the ring's
                # validity); moving them apart on one ring would
                # break coincidence, and the converter-frame repair
                # downstream already merges micro-clusters
                # (<= 0.25 ft) identically across rings before the
                # converter sees them — that sanitation exists for
                # exactly this partition output.
                if math.hypot(a[0] - b[0], a[1] - b[1]) == 0.0:
                    return False
        return True

    # Ring simplification on the shared graph (see
    # _simplify_tiling_chains and _straighten_staircase_chains).
    # When no chain changes, the tiling
    # ships exactly as repaired — the rebuild below is only attempted
    # on a changed graph, and its guards (face coverage, owner
    # assignment, per-facet area limits, final within_limits) decide
    # whether the simplified tiling is trustworthy. The rebuild can
    # also clear sub-centimetre junction pairs the graph's own
    # micro-segment contraction merged while the chains were built —
    # the pair's endpoints are junctions, not interior points, so
    # vertex thinning alone cannot touch them.
    from shapely.ops import polygonize, unary_union

    outline = _largest_polygon_part(unary_union(repaired))
    if outline is None:
        return None
    graph = _boundary_chains(repaired, outline)
    straightened = _straighten_staircase_chains(graph["chains"])
    thinned = _simplify_tiling_chains(
        graph["chains"], EMISSION_CHAIN_SIMPLIFY_TOL_M
    )
    if not straightened and not thinned:
        return repaired
    linework = [
        LineString(chain["verts"])
        for chain in graph["chains"]
        if len(chain["verts"]) >= 2
    ]
    faces = [
        face for face in polygonize(unary_union(linework + [outline.boundary]))
        if face.area > 1e-9 and outline.covers(face.representative_point())
    ]
    if sum(face.area for face in faces) < 0.99 * outline.area:
        return None
    buckets: list[list[Polygon]] = [[] for _ in repaired]
    for face in faces:
        owner = _tiling_side_label(face.representative_point(), repaired)
        if owner < 0:
            return None
        buckets[owner].append(face)
    thinned: list[Polygon] = []
    for index, bucket in enumerate(buckets):
        if not bucket:
            return None
        region = unary_union(bucket)
        parts = _polygon_parts(region)
        if len(parts) != 1:
            return None
        # The union of polygonized faces re-nodes shared junctions and
        # can leave micrometre-apart vertex pairs along the seams;
        # drop them (they carry no geometry) before the ring checks.
        candidate = _dedupe_ring_points(parts[0])
        original = originals[index]
        if (
            candidate.is_empty
            or not candidate.is_valid
            or candidate.area
            < MIN_FACET_REMAINING_FRACTION * original.area - 1e-9
            or candidate.area > 1.10 * original.area + 1e-9
        ):
            return None
        thinned.append(candidate)
    if not within_limits(thinned):
        return None
    # The rebuild re-nodes rings at every graph vertex and can ADD
    # vertices a clean tiling never carried (a T-junction landing on
    # a straight run, a micro-cluster at a junction pinch); accept
    # the simplified tiling only when it actually ships fewer
    # vertices than the repaired one. When it does not, the repaired
    # tiling ships unchanged — provided it is within the vertex cap;
    # otherwise the caller falls back to the legacy conditioning,
    # today's behaviour for an over-cap tiling.
    thinned_total = sum(len(_ring_coords(p)) for p in thinned)
    repaired_total = sum(len(_ring_coords(p)) for p in repaired)
    if thinned_total > repaired_total and within_limits(repaired):
        return repaired
    return thinned



# ---------------------------------------------------------------------
# Crease-verified seam placement (D6 correction half, pro comparison
# round 2, 2026-12-08): a drawn seam answers to the point-cloud
# crease — the locus where the measured surface stops supporting
# one plane and starts supporting the other — not to the planes'
# intersection line and not to the raster border the labelling
# happened to trace. The merge guard (#459) stopped compromise
# planes and the gate (#454) vetoes bad drawings honestly, but the
# seams themselves were still inherited: hull-partition traces and
# DSM-labelling borders, never corrected against the crease the
# points themselves mark. This pass makes that correction on the
# shared boundary graph, in the fitted frame, before totals are
# measured: for each scored seam chain (the drawing-quality
# scorer's own set — ridge/hip/valley pairs, no step borders, no
# curved pairs), the points in a corridor around the chain are
# labelled by the plane that best explains them; along the chain,
# in arc-length bins, the offset where the best-plane label flips
# from one side to the other is the crease's measured position
# relative to the drawn chain, and the chain is repositioned onto
# it. The correction is evidence-bounded by construction:
#
# * a bin moves only when both sides' points are actually present
#   in it (at least _CREASE_MIN_BIN_SIDE_POINTS each) and a single
#   offset threshold separates the two labels cleanly (at most
#   _CREASE_MAX_BIN_MISCLASSIFY_SHARE mislabelled) — interleaved
#   or one-sided bins are ambiguous and the seam stays;
# * a bin whose flip sits further than _CREASE_MAX_MOVE_M from
#   the drawn chain is not evidence for THIS seam — a crease that
#   far away belongs to another border (facet territory error,
#   which seam movement must not paper over), so the bin abstains;
# * a chain moves only when evidenced bins cover at least
#   _CREASE_MIN_EVIDENCE_SHARE of its length and the evidenced
#   move is at least _CREASE_MIN_MOVE_M somewhere — and only when
#   the corrected chain actually sits closer to its corridor's
#   evidence points than the drawn one did;
# * junctions never move (the profile is anchored at offset 0 at
#   both ends, tapering through the end bins), so a moved seam
#   cannot tear the tiling at a corner; a long evidence-free gap
#   (over _CREASE_MAX_GAP_BINS bins) is anchored at 0 too — the
#   seam stays where it was drawn where the points say nothing.
# * the move must satisfy BOTH rulers: the corridor's label
#   separation must improve (the crease evidence) AND the
#   corrected chain must sit no further from the pair's
#   plane-intersection line than the drawn chain did, without
#   lengthening materially (the gate's ruler). The support flip
#   is a biased crease estimator when a plane's fit is offset
#   from its surface — measured on the golden captures, unguarded
#   flip-chasing moved SW139's exact seams off their lines and
#   over the gate — while the metres-off chains at the complex
#   houses abstain on evidence (their corridors are owned by
#   third planes or the flip sits beyond _CREASE_MAX_MOVE_M):
#   those are plane/territory failures, and this pass honestly
#   does not rescue them.
#
# The rebuild follows _condition_tiling_for_emission's arbitration
# exactly: corrected chains plus the untouched outline are
# re-polygonized, every face must land on its original owner, the
# faces must cover the outline, and every facet's area must move
# by no more than the evidenced transfers its borders carry — any
# doubt returns the tiling unchanged. Nothing here loosens a gate: the drawing-quality
# scorer still judges the shipped rings against the planes, and a
# seam the crease evidence cannot support keeps its veto.
_CREASE_CORRIDOR_M = 2.0        # evidence corridor half-width
_CREASE_BIN_M = 0.75            # arc-length bin along a seam chain
_CREASE_MIN_BIN_SIDE_POINTS = 3  # points per side for a bin verdict
_CREASE_MAX_BIN_MISCLASSIFY_SHARE = 0.25
_CREASE_POINT_RESID_M = 0.30    # a point is explained by a plane
                                # (the labelling tolerance)
_CREASE_MIN_EVIDENCE_SHARE = 0.5
_CREASE_MIN_MOVE_M = 0.10
_CREASE_MAX_MOVE_M = 2.0
_CREASE_MAX_GAP_BINS = 2


def _crease_correct_seam_tiling(
    polygons: list[Polygon],
    planes: list[tuple[float, float, float]],
    pitches: list[float],
    points: np.ndarray | None,
    outline: Polygon,
    curved: dict[int, Any] | None = None,
    step_from_index: int | None = None,
) -> list[Polygon]:
    """Reposition interior seam chains onto the point-cloud crease
    (see the block comment above). Returns the corrected tiling, or
    the input tiling unchanged when no chain carries correctable
    evidence or the rebuild cannot be arbitrated. Never raises."""
    try:
        return _crease_correct_seam_tiling_inner(
            polygons, planes, pitches, points, outline,
            curved or {}, step_from_index,
        )
    except Exception:  # noqa: BLE001 — correction must never break a drawing
        return polygons


def _crease_correct_seam_tiling_inner(
    polygons: list[Polygon],
    planes: list[tuple[float, float, float]],
    pitches: list[float],
    points: np.ndarray | None,
    outline: Polygon,
    curved: dict[int, Any],
    step_from_index: int | None,
) -> list[Polygon]:
    from shapely import STRtree
    from shapely.ops import polygonize, unary_union

    if (
        points is None
        or len(points) == 0
        or len(polygons) < 2
        or len(planes) != len(polygons)
        or outline is None
        or outline.is_empty
    ):
        return polygons
    graph = _boundary_chains(polygons, outline)
    chains = graph["chains"]
    expected_delta = [0.0] * len(polygons)
    point_geoms = [Point(float(p[0]), float(p[1])) for p in points]
    tree = STRtree(point_geoms)

    def chain_tangent(
        verts: list[tuple[float, float]], arc: float, cum: list[float]
    ) -> tuple[float, float]:
        for k in range(len(verts) - 1):
            if cum[k] <= arc <= cum[k + 1] or k == len(verts) - 2:
                dx = verts[k + 1][0] - verts[k][0]
                dy = verts[k + 1][1] - verts[k][1]
                norm = math.hypot(dx, dy)
                if norm > 1e-9:
                    return dx / norm, dy / norm
        return 1.0, 0.0

    changed = False
    for chain in chains:
        verts = [tuple(v) for v in chain["verts"]]
        pair = chain["pair"]
        if (
            len(pair) != 2
            or -1 in pair
            or len(verts) < 2
            or verts[0] == verts[-1]
        ):
            continue
        i, j = sorted(pair)
        if i in curved or j in curved:
            continue
        if _pair_step_signature(
            polygons[i], planes[i], polygons[j], planes[j]
        ):
            continue
        pair_class = _classify_pair_local_chord(
            polygons[i], planes[i], pitches[i],
            polygons[j], planes[j], pitches[j],
            allow_step=(
                step_from_index is not None
                and (i >= step_from_index or j >= step_from_index)
            ),
        )
        if pair_class not in ("ridge", "hip", "valley"):
            continue
        line_str = LineString(verts)
        length = line_str.length
        if length < _GRAPH_MIN_SEAM_M:
            continue
        cum = [0.0]
        for a, b in zip(verts, verts[1:]):
            cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        # Corridor evidence: points near the chain, labelled by the
        # plane that best explains them (over ALL planes — a bin
        # owned by a third plane is territory evidence, and it
        # abstains below by simply not voting for either side).
        idx = tree.query(
            line_str.buffer(_CREASE_CORRIDOR_M), predicate="contains"
        )
        if len(idx) == 0:
            continue
        near = points[np.unique(idx)]
        residuals = np.column_stack([
            np.abs(
                near[:, 2]
                - (a * near[:, 0] + b * near[:, 1] + c)
            )
            for a, b, c in planes
        ])
        best = np.argmin(residuals, axis=1)
        best_resid = residuals[np.arange(len(near)), best]
        explained = best_resid <= _CREASE_POINT_RESID_M
        votes = explained & ((best == i) | (best == j))
        if int(explained.sum()) == 0 or int(votes.sum()) == 0:
            continue
        # The pair must own the corridor's explained points: when a
        # third plane explains most of them, the border between
        # these two territories is not the crease here at all.
        if int(votes.sum()) < 0.5 * int(explained.sum()):
            continue
        ev = near[votes]
        ev_best = best[votes]
        arcs = np.array([line_str.project(Point(p[0], p[1])) for p in ev])
        # Signed perpendicular offset from the drawn chain, with
        # the normal oriented toward facet j's side.
        offsets = np.zeros(len(ev))
        for k, p in enumerate(ev):
            arc = float(arcs[k])
            base = line_str.interpolate(arc)
            tx, ty = chain_tangent(verts, arc, cum)
            nx, ny = -ty, tx
            probe = Point(base.x + 0.05 * nx, base.y + 0.05 * ny)
            if not polygons[j].covers(probe):
                nx, ny = -nx, -ny
            offsets[k] = (p[0] - base.x) * nx + (p[1] - base.y) * ny
        n_bins = max(1, int(math.ceil(length / _CREASE_BIN_M)))
        bin_of = np.minimum(
            (arcs / _CREASE_BIN_M).astype(int), n_bins - 1
        )
        # Per-bin crease offset: the threshold that best separates
        # the i-labelled offsets (expected negative side) from the
        # j-labelled ones (positive side).
        evidence: dict[int, float] = {}
        for bidx in range(n_bins):
            in_bin = bin_of == bidx
            off_i = offsets[in_bin & (ev_best == i)]
            off_j = offsets[in_bin & (ev_best == j)]
            if (
                len(off_i) < _CREASE_MIN_BIN_SIDE_POINTS
                or len(off_j) < _CREASE_MIN_BIN_SIDE_POINTS
            ):
                continue
            cand = np.unique(np.concatenate([off_i, off_j]))
            if len(cand) < 2:
                continue
            thresholds = (cand[:-1] + cand[1:]) / 2.0
            errors = [
                float((off_i > t).sum() + (off_j <= t).sum())
                / (len(off_i) + len(off_j))
                for t in thresholds
            ]
            best_err = min(errors)
            # Among the thresholds that separate best, take the
            # middle one and centre it in the gap between the two
            # label clouds it separates: the crease sits between
            # the last point one plane explains and the first
            # point the other does, not on either cloud's edge.
            good = [
                float(t)
                for t, err in zip(thresholds, errors)
                if err <= best_err + 1e-9
            ]
            mid_t = good[len(good) // 2]
            below_i = off_i[off_i <= mid_t]
            above_j = off_j[off_j > mid_t]
            if len(below_i) and len(above_j):
                best_t = float(
                    (below_i.max() + above_j.min()) / 2.0
                )
            else:
                best_t = mid_t
            if (
                best_t is None
                or best_err is None
                or best_err > _CREASE_MAX_BIN_MISCLASSIFY_SHARE
                or abs(best_t) > _CREASE_MAX_MOVE_M
            ):
                continue
            evidence[bidx] = best_t
        if not evidence:
            continue
        if len(evidence) / n_bins < _CREASE_MIN_EVIDENCE_SHARE:
            continue
        if max(abs(t) for t in evidence.values()) < _CREASE_MIN_MOVE_M:
            continue
        # Offset profile over arc length: junctions anchored at 0,
        # evidence bin centres at their measured offset, long
        # evidence-free gaps anchored at 0 (the seam stays).
        profile: list[tuple[float, float]] = [(0.0, 0.0)]
        ordered = sorted(evidence)
        prev = None
        for bidx in ordered:
            centre = (bidx + 0.5) * _CREASE_BIN_M
            if (
                prev is not None
                and bidx - prev > _CREASE_MAX_GAP_BINS + 1
            ):
                gap_mid = (prev + 0.5 + bidx + 0.5) / 2.0 * _CREASE_BIN_M
                profile.append((gap_mid, 0.0))
            profile.append((centre, evidence[bidx]))
            prev = bidx
        profile.append((length, 0.0))
        profile.sort()

        def offset_at(arc: float) -> float:
            if arc <= profile[0][0]:
                return profile[0][1]
            for (a0, t0), (a1, t1) in zip(profile, profile[1:]):
                if a0 <= arc <= a1:
                    if a1 - a0 < 1e-9:
                        return t1
                    frac = (arc - a0) / (a1 - a0)
                    return t0 + frac * (t1 - t0)
            return profile[-1][1]

        def moved_point(arc: float) -> tuple[float, float]:
            base = line_str.interpolate(arc)
            tx, ty = chain_tangent(verts, arc, cum)
            nx, ny = -ty, tx
            probe = Point(base.x + 0.05 * nx, base.y + 0.05 * ny)
            if not polygons[j].covers(probe):
                nx, ny = -nx, -ny
            t = offset_at(arc)
            return (base.x + t * nx, base.y + t * ny)

        new_verts: list[tuple[float, float]] = [verts[0]]
        samples: list[tuple[float, tuple[float, float]]] = []
        for k, v in enumerate(verts[1:-1], start=1):
            samples.append((cum[k], moved_point(cum[k])))
        for bidx in ordered:
            centre = min((bidx + 0.5) * _CREASE_BIN_M, length)
            samples.append((centre, moved_point(centre)))
        samples.sort(key=lambda item: item[0])
        for _arc, point in samples:
            if math.hypot(
                point[0] - new_verts[-1][0], point[1] - new_verts[-1][1]
            ) > 0.05:
                new_verts.append(point)
        new_verts.append(verts[-1])
        if len(new_verts) == len(verts) and all(
            math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9
            for a, b in zip(new_verts, verts)
        ):
            continue
        # The corrected chain must separate its own evidence
        # points better than the drawn chain did: a corridor point
        # belongs on the side of the seam whose plane explains it,
        # and moving the seam is only an improvement when more of
        # the points land on their own plane's side.
        def separation_accuracy(target: LineString) -> float:
            jx, jy = polygons[j].centroid.coords[0]
            correct = 0
            for p, label in zip(ev, ev_best):
                pt = Point(float(p[0]), float(p[1]))
                arc = target.project(pt)
                base = target.interpolate(arc)
                ahead = target.interpolate(
                    min(target.length, arc + 0.05)
                )
                behind = target.interpolate(max(0.0, arc - 0.05))
                tx, ty = ahead.x - behind.x, ahead.y - behind.y
                norm = math.hypot(tx, ty)
                if norm < 1e-9:
                    continue
                nx, ny = -ty / norm, tx / norm
                if (jx - base.x) * nx + (jy - base.y) * ny < 0:
                    nx, ny = -nx, -ny
                side_j = (
                    (p[0] - base.x) * nx + (p[1] - base.y) * ny
                ) > 0
                if side_j == bool(label == j):
                    correct += 1
            return correct / max(1, len(ev))

        if not (
            separation_accuracy(LineString(new_verts))
            > separation_accuracy(line_str)
        ):
            continue
        # Dual-ruler acceptance (measured necessity, fix round 2):
        # the support flip is a BIASED crease estimator when one
        # plane's fit is offset from the surface it names — the
        # flip then sits inside the neighbour's territory, and
        # chasing it drags the seam off the line its own planes
        # make. Measured on the golden captures before this guard:
        # SW139's 3-5 chain sat 0.013 m from its intersection line
        # and the flip-chasing move put it 0.248 m off (and swung
        # the house's eave total by 25 ft through the rebuild);
        # Ave148's 0-4 ridge went 0.280 -> 0.743 m and lengthened
        # 4.5 -> 7.8 m. For honest planes the crease and the
        # intersection coincide, so a credible crease move must
        # ALSO satisfy the gate's own ruler: the corrected chain
        # sits no further from the pair's intersection line (the
        # drawing-quality scorer's deviation, same sampling) than
        # the drawn chain did, and it does not lengthen beyond
        # what its own evidenced move explains — the anchored end
        # tapers cost sqrt(taper^2 + offset^2) - taper at each
        # end, plus a tenth of the drawn length for bin-to-bin
        # profile grain; length past that is the chain wandering
        # after flip noise, not following a crease.
        inter = _plane_intersection_line(planes[i], planes[j])
        if inter is None:
            continue
        la, lb, lc = inter
        lnorm = math.hypot(la, lb)
        if lnorm < 1e-9:
            continue

        def mean_line_deviation(target: LineString) -> float:
            n = max(2, int(target.length / 0.1) + 1)
            total = 0.0
            for s in range(n):
                x, y = target.interpolate(
                    s / (n - 1), normalized=True
                ).coords[0]
                total += abs(la * x + lb * y + lc) / lnorm
            return total / n

        corrected_str = LineString(new_verts)
        first_bin, last_bin = ordered[0], ordered[-1]
        taper_head = (first_bin + 0.5) * _CREASE_BIN_M
        taper_tail = length - (last_bin + 0.5) * _CREASE_BIN_M
        length_allowance = (
            math.hypot(taper_head, evidence[first_bin]) - taper_head
            + math.hypot(taper_tail, evidence[last_bin]) - taper_tail
            + 0.10 * length
        )
        if (
            mean_line_deviation(corrected_str)
            > mean_line_deviation(line_str) + 1e-9
            or corrected_str.length > length + length_allowance
        ):
            continue
        # The evidenced territory transfer this chain carries
        # (signed: positive offset toward j hands j's strip to i),
        # integrated over the offset profile — the rebuild guard
        # below checks each facet's area change against the sum of
        # its chains' transfers, so an evidence move may change a
        # facet's area by exactly what the evidence measured, and
        # no more.
        transfer = 0.0
        for (a0, t0), (a1, t1) in zip(profile, profile[1:]):
            transfer += 0.5 * (t0 + t1) * (a1 - a0)
        expected_delta[i] += transfer
        expected_delta[j] -= transfer
        chain["verts"] = new_verts
        changed = True
    if not changed:
        return polygons
    # Rebuild on the shared graph, arbitrated exactly as in
    # _condition_tiling_for_emission: faces must cover the outline,
    # every face must land on its original owner, and every facet
    # must keep its area within the emission limits.
    linework = [
        LineString(chain["verts"])
        for chain in chains
        if len(chain["verts"]) >= 2
    ]
    faces = [
        face
        for face in polygonize(
            unary_union(linework + [outline.boundary])
        )
        if face.area > 1e-9
        and outline.covers(face.representative_point())
    ]
    if sum(face.area for face in faces) < 0.99 * outline.area:
        return polygons
    buckets: list[list[Polygon]] = [[] for _ in polygons]
    for face in faces:
        owner = _tiling_side_label(face.representative_point(), polygons)
        if owner < 0:
            return polygons
        buckets[owner].append(face)
    corrected_polygons: list[Polygon] = []
    for index, bucket in enumerate(buckets):
        if not bucket:
            return polygons
        region = unary_union(bucket)
        parts = _polygon_parts(region)
        if len(parts) != 1:
            return polygons
        candidate = _dedupe_ring_points(parts[0])
        original = polygons[index]
        if (
            candidate.is_empty
            or not candidate.is_valid
            or candidate.area
            < MIN_FACET_REMAINING_FRACTION * original.area - 1e-9
            # The facet's area may move by the evidenced transfer
            # its borders carry (see expected_delta) — a seam
            # correction IS a territory transfer — but by no more
            # than that plus the rebuild fidelity tolerance the
            # emission guard uses.
            or abs(
                candidate.area
                - (original.area + expected_delta[index])
            )
            > 0.10 * original.area + 0.25
            or len(_ring_coords(candidate)) > EMISSION_MAX_RING_POINTS
        ):
            return polygons
        corrected_polygons.append(candidate)
    return corrected_polygons


# ---------------------------------------------------------------------
# DSM-residual labelling (Phase 4): build the drawing tiling from the
# LiDAR point cloud's own evidence instead of the fitted facets'
# convex hulls. Phase 1 proved the worst sketches are wrong because
# the hull tiling asserts contacts the fitted planes themselves
# disown (invented adjacencies: pairs whose intersection line sits
# metres from their drawn seam). Phase 3 validated the fix offline:
# rasterize the drawing outline at the point cloud's density, take
# the median pool height per cell as a DSM, and assign every cell to
# the plane with the smallest absolute residual — territory follows
# point-cloud evidence, so a seam can only appear where the two
# planes actually compete for the surface. Cells no plane explains
# (best residual > 0.30 m) form connected components; a component
# with enough raw points earns a NEW plane (bounded discovery, gates
# below) and the labelling repeats — that is what segments a face
# the RANSAC stage folded into a neighbour. The labelled tiling then
# feeds the Phase 2 boundary-graph surgery unchanged, and edge
# totals come from the graph as before.
#
# The discovery gates are the Phase 3 prototype's, byte-identical:
# every one of them exists because a looser variant produced a
# visible failure during Phase 3 validation (unmasked discovery
# stealing distant patches, a 0.20 m seeding tolerance diluting
# components into rejection). They are constants here, not knobs.
# The near-parallel fragment merge from the same prototype is
# deliberately NOT ported: it never fired legitimately on the
# seven-house validation set (fragments are either exactly identical
# — already merged — or genuinely different faces), so only the
# exact-equality collapse it generalised is applied, and only to
# group identical planes for labelling (their members split the
# group's region afterwards through the hull partition).
#
# Reported area stays plane-based: production facets keep their
# fitted areas, except that territory a discovered plane wins is
# transferred — each source facet is debited the sloped area of its
# overlap with the discovered region at its own pitch, and the
# discovered facet is credited exactly the debited total — so a
# discovery never moves the house's reported area, and the total is
# never re-faced from the rings.
# ---------------------------------------------------------------------

_LAB_UNEXPLAINED_TOL_M = 0.30     # best residual above this: no plane fits
_LAB_DISC_SEED_TOL_M = 0.30       # discovery seeding tolerance
_LAB_DISC_MIN_AREA_M2 = 2.0       # smallest component that can earn a plane
_LAB_DISC_MIN_POINTS = 40         # smallest point pool for a discovered plane
_LAB_DISC_MAX_RMSE_M = 0.08       # discovered plane must fit this well
_LAB_DISC_MAX_PITCH_DEG = 55.0
_LAB_DISC_MAX_ROUNDS = 3
_LAB_EVIDENCE_RESID_M = 0.20      # a plane's evidence: cells won this well
_LAB_EVIDENCE_DILATE_CELLS = 3
_LAB_POTTS_LAMBDA = 0.05          # label-smoothing prior (metres)
_LAB_DEAD_FACET_AREA_M2 = 0.5     # a label owning less is not a facet
# Small-facet tier (Dec 8 pro comparison): a real facet can be as
# small as ~10 sq ft (0.93 m^2) — below the discovery minimum area
# and, at survey point density, below the 40-point floor — so the
# standard gates structurally erase exactly the facets Fredy's
# precision rule protects (Ave148's 10 sq ft facet, Hialeah839's
# 70 sq ft pair). A component/claim below the standard area may
# still earn a plane, but only on STRICTER evidence: fewer points
# are excused by area, never by fit quality — the trimmed rmse bar
# tightens to 0.05 m and the claim must carry survey-density point
# support. That asymmetry is also the clutter discriminator
# (REPORT D9): rooftop equipment fails the fit/support bars, a
# real small facet passes them.
_LAB_SMALL_MIN_AREA_M2 = 0.5      # = the dead-facet floor
_LAB_SMALL_MIN_POINTS = 16
_LAB_SMALL_MAX_RMSE_M = 0.035
_LAB_SMALL_MIN_DENSITY = 8.0      # supporting points per m^2 claimed
# Drawing admission audit for discovered facets (see
# _lab_phantom_facets): a discovered plane whose region's measured
# points are mostly explained by OTHER planes — while the region is
# explained — is a phantom: it won territory through evidence-mask
# gaps, not through a surface the cloud measures, and its borders
# draw seams no roof has. The verdict reuses the evidence tolerance
# above; the shares are majority rules, not tuned margins.
_LAB_PHANTOM_MAX_SELF_SHARE = 0.5      # own plane must be the best
                                       # explanation for the majority
                                       # of its region's points
_LAB_PHANTOM_MIN_EXPLAINED_SHARE = 0.5  # region mostly explained
                                        # (by any plane) — unexplained
                                        # territory keeps its facet
_LAB_PHANTOM_MIN_POINTS = 10           # too few points: no verdict
_LAB_SLIVER_COMPONENT_M2 = 0.75   # label components smaller dissolve
_LAB_DSM_FILL_RADIUS_M = 1.5      # nearest-measured fill for empty cells
_LAB_CHAIN_SIMPLIFY_TOL_M = 0.15  # graph chain thinning for raster tilings
# Phase 5c fitter-stage passes. These run AFTER bounded discovery,
# whose gates above are unchanged; each new pass has its own gates,
# documented at its function. Both passes propose planes by
# deterministic RANSAC over a component's raw points and judge the
# proposal by the discovery acceptance numbers (inliers, trimmed
# rmse, pitch, residual cut) applied to the territory the plane
# actually claims, plus a near-refit guard: a candidate almost
# parallel to an existing plane and within _LAB_REFIT_OFFSET_M of
# it over its claim is that same face re-measured, not a new face.
_LAB_RANSAC_TOL_M = 0.10          # RANSAC inlier band for proposals
_LAB_RANSAC_SEEDS = (0, 1, 2, 3, 4, 5)
_LAB_RANSAC_MAX_TRIALS = 250
_LAB_CLAIM_TOL_M = 0.12           # a plane claims cells it fits this well
_LAB_CLAIM_MAIN_SHARE = 0.8       # the claim's largest connected piece
                                  # must hold this share of it (a real
                                  # face is one territory; a RANSAC slab
                                  # through scatter is not)
_LAB_REFIT_ANGLE_DEG = 5.0        # below this, two planes are one face...
_LAB_REFIT_OFFSET_M = 0.45        # ...when this close over the claim
_LAB_SPLIT_MAX_ACCEPTED = 4       # split-pass planes per house
                                  # (Phase 5f: raised from 3 — a
                                  # mega-component's sub-faces could
                                  # exhaust the budget before a real
                                  # outlying face was judged; measured
                                  # on Miramar, whose east wing's
                                  # step-parallel face passed every
                                  # acceptance gate but was never
                                  # reached at 3. The arbitration, not
                                  # this budget, decides what ships.)
_LAB_BOUNDARY_TOL_M = 0.12        # boundary pass seeds above this...
_LAB_BOUNDARY_MAX_ACCEPTED = 3    # boundary-pass planes per house
_LAB_BOUNDARY_MIN_ANGLE_DEG = 8.0  # vs the planes it displaces
# Phase 5d curved pass. Some real roof sections are not planes at
# all — a turret's half-cone, a barrel vault — and the plane model
# can only flatten them into ill-fitting pieces (Miramar's turret:
# the labelling left its rim unexplained and the Phase 5c core
# faces fragmented around it). After the boundary pass, components
# still unexplained at the discovery seed tolerance are tested
# against two curved surface families — a cone (height a linear
# function of radial distance from one centre) and a cylinder
# (height a function of distance from one axis line) — fitted by
# least squares over the component's points. Acceptance is at
# least as strict as discovery's, plus the two guards a curved
# family needs because it has more freedom than a plane:
#   * WIN MARGIN: the best plane refit on the same inlier points
#     must itself FAIL discovery's rmse bar and be at least
#     _LAB_CURVED_PLANE_WIN_FACTOR times worse than the surface —
#     a curved fit that merely ties a plane is a plane.
#   * INCUMBENT MEDIAN: the median incumbent residual over the
#     claimed cells must clear _LAB_CURVED_MIN_INCUMBENT_MEDIAN_M —
#     the territory must be genuinely poorly explained today, not
#     a re-tiling of cells some plane already fits (the failure
#     mode of fitting a shallow "cone" through the seam lines
#     radiating from a valley convergence: those points ARE
#     radial, but the planes own their cells at centimetre
#     residuals, so the median test refuses the claim).
# An accepted surface enters the labelling as one more facet: it
# competes by its true surface residual (its plane slot holds the
# tangent pseudo-plane at the claim centroid, for the consumers
# that need coefficients), its reported area is the TRUE curved
# area integrated over its region (the plane-scheme debits are
# scaled so they sum to it — see _dsm_labelling_tiling), and a
# cone's region rim is redrawn onto the fitted circle before the
# surgery runs (see _lab_apply_cone_rims).
_LAB_CURVED_SEED_TOL_M = 0.30        # seeds where discovery seeds
_LAB_CURVED_CLAIM_TOL_M = _LAB_CLAIM_TOL_M      # 0.12, as discovery
_LAB_CURVED_MAX_RMSE_M = _LAB_DISC_MAX_RMSE_M   # 0.08, as discovery
_LAB_CURVED_MIN_INLIERS = _LAB_DISC_MIN_POINTS  # 40, as discovery
_LAB_CURVED_MIN_CLAIM_SQM = _LAB_DISC_MIN_AREA_M2  # 2.0, as discovery
_LAB_CURVED_MIN_CLAIM_MAIN_SHARE = _LAB_CLAIM_MAIN_SHARE  # 0.8
_LAB_CURVED_MIN_PITCH_DEG = 12.0     # shallower is a plane's job
_LAB_CURVED_MAX_PITCH_DEG = _LAB_DISC_MAX_PITCH_DEG  # 55, as discovery
_LAB_CURVED_PLANE_WIN_FACTOR = 2.0
_LAB_CURVED_MIN_INCUMBENT_MEDIAN_M = 0.15
# Section-ness (judged on the claim): a curved SECTION contains
# its own centre — a turret's claim wraps its apex, a barrel's
# claim reaches its crown line. A tangent patch does not: two hip
# planes meeting at a hip approximate a cone arbitrarily well in
# an annulus sector around a centre metres away (measured on
# Miramar: a "cone" centred on the ridge, radius 7 m, fitting the
# north-east hip faces at rmse 0.06). So the claim's nearest cell
# must sit within _LAB_CURVED_MAX_CENTRE_GAP_M of the centre (the
# axis, for a cylinder), and a cone's explained territory must
# wrap at least _LAB_CURVED_MIN_SPAN_DEG around its centre — a
# section presents an arc, not a wedge sliver. A third mirage
# shape survives both tests: a cone fitted over the saddle
# between a real section and a neighbouring slope — its claim
# hugs the centre and wraps it, but the centre is no summit: the
# measured surface climbs away from the "apex" toward the taller
# neighbour (measured on Miramar: a saddle cone south of the
# turret whose disc the turret's flank crosses, rising ~0.9 m
# above the fitted apex inside the support radius, while the
# turret's own cone is nowhere exceeded by more than 0.11 m).
# So the measured surface inside the cone's support disc may
# nowhere rise above the fitted apex by more than the seed
# tolerance: an apex the roof itself contradicts is not an apex.
# The judge raises the summit veto for such a candidate and the
# pass sets its claim aside (the cells leave the seed), which
# splits any component the mirage was bridging — a real section
# sharing the component is then fitted on its own pool.
_LAB_CURVED_MAX_CENTRE_GAP_M = 1.0
_LAB_CURVED_MIN_SPAN_DEG = 100.0
_LAB_CURVED_MAX_ACCEPTED = 2         # curved facets per house
_LAB_CURVED_RIM_BAND_M = 0.7         # rim redraw band half-width
_LAB_CURVED_MAX_SUPPORT_M = 7.0      # a section's fit is local: pool
                                  # points farther than this from the
                                  # centre (or axis) cannot belong to
                                  # it — a turret or barrel is a local
                                  # surface, and an unbounded fit lets
                                  # the majority planes drag the scan
                                  # onto a roof-wide compromise cone
_SQFT_PER_SQM = 10.7639104167


def _curved_surface_z(
    surf: dict[str, Any], xs: Any, ys: Any
) -> Any:
    """Height of a fitted curved surface (Phase 5d) at plan
    positions — vectorized over numpy arrays, scalar-friendly.
    Cone: apex_z - slope * r about the centre. Cylinder: the upper
    arc about the axis line (n . p = offset), axis_z + sqrt(R^2 -
    d^2), clamped flat outside the arc's reach (residuals there
    are large by construction — the clamp only keeps the function
    total)."""
    if surf["kind"] == "cone":
        cx, cy = surf["centre"]
        return surf["apex_z"] - surf["slope"] * np.hypot(
            np.asarray(xs, dtype=float) - cx,
            np.asarray(ys, dtype=float) - cy,
        )
    nx, ny = surf["normal"]
    d = np.asarray(xs, dtype=float) * nx + np.asarray(ys, dtype=float) * ny - surf["offset"]
    radius = surf["radius_m"]
    return surf["axis_z"] + np.sqrt(
        np.maximum(radius * radius - d * d, 0.0)
    )


def _curved_surface_grad(
    surf: dict[str, Any], x: float, y: float
) -> tuple[float, float]:
    """Plan gradient (dz/dx, dz/dy) of a curved surface at a point:
    a cone's points radially outward at its slope; a cylinder's
    points across its axis, steepening toward the arc's edges."""
    if surf["kind"] == "cone":
        cx, cy = surf["centre"]
        r = math.hypot(x - cx, y - cy)
        if r <= 1e-9:
            return 0.0, 0.0
        return (
            -surf["slope"] * (x - cx) / r,
            -surf["slope"] * (y - cy) / r,
        )
    nx, ny = surf["normal"]
    d = x * nx + y * ny - surf["offset"]
    radius = surf["radius_m"]
    rise = math.sqrt(max(radius * radius - d * d, 1e-6))
    slope_across = -d / rise
    return slope_across * nx, slope_across * ny


def _curved_surface_factor(
    surf: dict[str, Any], xs: Any, ys: Any
) -> Any:
    """Sloped-area factor sqrt(1 + |grad z|^2) of a curved surface
    at plan positions: constant sqrt(1 + slope^2) for a cone (its
    true area is exactly plan area times this), R / rise for a
    cylinder."""
    if surf["kind"] == "cone":
        return np.full(
            np.broadcast(
                np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)
            ).shape,
            math.sqrt(1.0 + surf["slope"] ** 2),
        )
    nx, ny = surf["normal"]
    d = np.asarray(xs, dtype=float) * nx + np.asarray(ys, dtype=float) * ny - surf["offset"]
    radius = surf["radius_m"]
    rise = np.sqrt(np.maximum(radius * radius - d * d, 1e-6))
    return radius / rise


def _fit_plane_lsq(
    points: np.ndarray,
) -> tuple[float, float, float, float]:
    """Least-squares z = a x + b y + c over xyz points; (a, b, c, rmse)."""
    design = np.column_stack(
        (points[:, 0], points[:, 1], np.ones(len(points)))
    )
    coef, *_ = np.linalg.lstsq(design, points[:, 2], rcond=None)
    resid = points[:, 2] - design @ coef
    return (
        float(coef[0]),
        float(coef[1]),
        float(coef[2]),
        float(np.sqrt(np.mean(resid**2))),
    )


class _DsmGrid:
    """Raster over the outline bbox: DSM height = median fit-pool
    height per cell; participating cells with no points are filled
    from the nearest measured cell within _LAB_DSM_FILL_RADIUS_M
    (flagged interpolated). Cell size follows point density
    (0.30–0.50 m), as in the Phase 3 prototype."""

    def __init__(self, points: np.ndarray, outline: Polygon):
        area = max(outline.area, 1.0)
        density = len(points) / area
        self.cell = float(min(0.50, max(0.30, math.sqrt(1.44 / density))))
        minx, miny, maxx, maxy = outline.bounds
        self.x0, self.y0 = minx, miny
        self.nx = int(math.ceil((maxx - minx) / self.cell)) + 1
        self.ny = int(math.ceil((maxy - miny) / self.cell)) + 1
        z = np.full((self.ny, self.nx), np.nan)
        counts = np.zeros((self.ny, self.nx), dtype=int)
        ix = np.floor((points[:, 0] - self.x0) / self.cell).astype(int)
        iy = np.floor((points[:, 1] - self.y0) / self.cell).astype(int)
        ok = (ix >= 0) & (ix < self.nx) & (iy >= 0) & (iy < self.ny)
        self.point_cell = (ix, iy, ok)
        flat = iy[ok] * self.nx + ix[ok]
        order = np.lexsort((points[ok][:, 2], flat))
        keys = flat[order]
        zs = points[ok][:, 2][order]
        bounds = np.searchsorted(keys, np.arange(self.nx * self.ny + 1))
        for k in range(self.nx * self.ny):
            lo, hi = bounds[k], bounds[k + 1]
            if hi > lo:
                z.flat[k] = float(np.median(zs[lo:hi]))
                counts.flat[k] = hi - lo
        self.z_measured = z
        self.counts = counts
        # Participating cells: the cell square intersects the outline.
        from shapely.geometry import box
        from shapely.prepared import prep

        prepared = prep(outline)
        inside = np.zeros((self.ny, self.nx), dtype=bool)
        for gy in range(self.ny):
            for gx in range(self.nx):
                cell_box = box(
                    self.x0 + gx * self.cell,
                    self.y0 + gy * self.cell,
                    self.x0 + (gx + 1) * self.cell,
                    self.y0 + (gy + 1) * self.cell,
                )
                if prepared.intersects(cell_box):
                    inside[gy, gx] = True
        self.inside = inside
        filled = z.copy()
        interpolated = np.zeros_like(inside)
        measured_idx = np.argwhere(~np.isnan(z))
        if len(measured_idx):
            from scipy.spatial import cKDTree

            tree = cKDTree(measured_idx[:, ::-1].astype(float))
            empty = np.argwhere(inside & np.isnan(z))
            if len(empty):
                dist, near = tree.query(empty[:, ::-1].astype(float), k=1)
                for row, d, n in zip(empty, dist, near):
                    if d * self.cell <= _LAB_DSM_FILL_RADIUS_M:
                        src = measured_idx[n]
                        filled[row[0], row[1]] = z[src[0], src[1]]
                        interpolated[row[0], row[1]] = True
        self.z = filled
        self.interpolated = interpolated

    def centres(self) -> tuple[np.ndarray, np.ndarray]:
        xs = self.x0 + (np.arange(self.nx) + 0.5) * self.cell
        ys = self.y0 + (np.arange(self.ny) + 0.5) * self.cell
        return np.meshgrid(xs, ys)


def _lab_resid_stack(
    planes: list[tuple[float, float, float]],
    grid: _DsmGrid,
    masks: list[np.ndarray | None] | None = None,
    curved: dict[int, dict[str, Any]] | None = None,
) -> np.ndarray:
    """Per-index absolute-residual layers over the DSM grid — the
    shared currency of the labelling competition (label grid,
    smoothing, cleanup all read residuals through here so they can
    never disagree about what a facet explains). An index carrying
    a mask competes only inside it. Phase 5d: an index present in
    `curved` competes by its fitted SURFACE's residual, not its
    tangent pseudo-plane's — the pseudo-plane exists only so
    plane-shaped consumers have coefficients to hold; the
    labelling itself must judge the true surface."""
    xs, ys = grid.centres()
    layers = []
    for i, (a, b, c) in enumerate(planes):
        if curved is not None and i in curved:
            layer = np.abs(_curved_surface_z(curved[i], xs, ys) - grid.z)
        else:
            layer = np.abs(a * xs + b * ys + c - grid.z)
        if masks is not None and masks[i] is not None:
            layer = np.where(masks[i], layer, np.inf)
        layers.append(layer)
    return np.stack(layers)


def _lab_label_grid(
    planes: list[tuple[float, float, float]],
    grid: _DsmGrid,
    masks: list[np.ndarray | None] | None = None,
    curved: dict[int, dict[str, Any]] | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """(labels, best_residual): each participating cell takes the
    plane with the smallest absolute residual at the cell centre
    against the DSM height; -1 where no DSM height exists. A plane
    carrying a mask competes only inside it — a plane fitted to one
    component must not win scattered cells across the roof where it
    happens to pass near the surface."""
    labels = np.full(grid.z.shape, -1, dtype=int)
    best = np.full(grid.z.shape, np.inf)
    valid = grid.inside & ~np.isnan(grid.z)
    if not planes or not valid.any():
        return labels, best
    resid = _lab_resid_stack(planes, grid, masks, curved)
    choice = np.argmin(resid, axis=0)
    best_vals = np.min(resid, axis=0)
    labels[valid] = choice[valid]
    best[valid] = best_vals[valid]
    return labels, best


def _lab_accepts(
    area_m2: float,
    n_points: int,
    rmse_m: float,
    pool_points: int | None = None,
) -> bool:
    """Plane-acceptance gates, standard and small-facet tiers (see
    the _LAB_SMALL_* constants): standard — area >= the discovery
    minimum, >= 40 inliers, rmse <= the discovery bar; small —
    area down to the dead-facet floor, but rmse strictly tighter
    and point support at survey density for the claimed area."""
    if (
        area_m2 >= _LAB_DISC_MIN_AREA_M2
        and n_points >= _LAB_DISC_MIN_POINTS
        and rmse_m <= _LAB_DISC_MAX_RMSE_M
    ):
        return True
    return (
        area_m2 >= _LAB_SMALL_MIN_AREA_M2
        and n_points >= _LAB_SMALL_MIN_POINTS
        and rmse_m <= _LAB_SMALL_MAX_RMSE_M
        and n_points >= _LAB_SMALL_MIN_DENSITY * area_m2
        and (pool_points is None or n_points >= 0.8 * pool_points)
    )


def _lab_pool_floor(area_m2: float) -> int:
    """Smallest point pool worth fitting for a component of this
    area: the standard floor, or the small-tier floor when the
    component is below the standard minimum area."""
    return _LAB_SMALL_MIN_POINTS


def _lab_discover_planes(
    planes: list[tuple[float, float, float]],
    grid: _DsmGrid,
    points: np.ndarray,
    labels: np.ndarray,
    best: np.ndarray,
) -> tuple[
    list[tuple[float, float, float]],
    list[dict[str, Any]],
    np.ndarray,
    np.ndarray,
    list[np.ndarray | None],
]:
    """Grow the plane set from unexplained territory: connected
    components of cells whose best residual exceeds the tolerance,
    large enough to matter, get a trimmed-LSQ plane fitted to the
    raw fit-pool points inside them. Accepted planes join the set
    and the labelling repeats (at most _LAB_DISC_MAX_ROUNDS rounds).
    Each accepted plane carries a competition mask (its component,
    dilated by one cell) so it can only win territory near the
    evidence that created it. Returns (planes, discovered, labels,
    best, masks) — masks aligned with planes, None for the planes
    the caller started with. The acceptance gates are Phase 3's,
    unchanged."""
    from scipy import ndimage
    from shapely.geometry import box
    from shapely.ops import unary_union

    planes = list(planes)
    masks: list[np.ndarray | None] = [None] * len(planes)
    discovered: list[dict[str, Any]] = []
    ix, iy, ok = grid.point_cell
    point_flat = np.where(ok, iy * grid.nx + ix, -1)
    structure = np.ones((3, 3), dtype=int)
    for _round in range(_LAB_DISC_MAX_ROUNDS):
        unexplained = grid.inside & (labels >= 0) & (best > _LAB_DISC_SEED_TOL_M)
        if not unexplained.any():
            break
        comps, n = ndimage.label(unexplained, structure=structure)
        sizes = (
            ndimage.sum(unexplained, comps, index=np.arange(1, n + 1))
            * grid.cell**2
        )
        order = np.argsort(-sizes)
        accepted_any = False
        for comp_idx in order:
            area_m2 = float(sizes[comp_idx])
            if area_m2 < _LAB_SMALL_MIN_AREA_M2:
                break
            comp = comps == (comp_idx + 1)
            cell_ids = set(np.where(comp.ravel())[0].tolist())
            sel = np.array([f in cell_ids for f in point_flat])
            pool = points[sel & (point_flat >= 0)]
            if len(pool) < _lab_pool_floor(area_m2):
                continue
            keep = pool
            a = b = c = float("nan")
            for _trim in range(3):
                a, b, c, _rmse = _fit_plane_lsq(keep)
                resid = np.abs(
                    a * pool[:, 0] + b * pool[:, 1] + c - pool[:, 2]
                )
                keep = pool[resid <= 0.12]
                if len(keep) < _lab_pool_floor(area_m2):
                    break
            if len(keep) < _lab_pool_floor(area_m2):
                continue
            a2, b2, c2, rmse2 = _fit_plane_lsq(keep)
            if not _lab_accepts(area_m2, len(keep), rmse2, len(pool)):
                continue
            pitch = math.degrees(math.atan(math.hypot(a2, b2)))
            if pitch > _LAB_DISC_MAX_PITCH_DEG:
                continue
            # The new plane must actually explain the component: it
            # has to at least halve the component's mean residual.
            xs_g, ys_g = grid.centres()
            new_resid = np.abs(
                a2 * xs_g[comp] + b2 * ys_g[comp] + c2 - grid.z[comp]
            )
            if float(np.mean(new_resid)) > 0.5 * float(np.mean(best[comp])):
                continue
            ys_c, xs_c = np.where(comp)
            region = unary_union([
                box(
                    grid.x0 + gx * grid.cell,
                    grid.y0 + gy * grid.cell,
                    grid.x0 + (gx + 1) * grid.cell,
                    grid.y0 + (gy + 1) * grid.cell,
                )
                for gy, gx in zip(ys_c, xs_c)
            ])
            planes.append((a2, b2, c2))
            masks.append(
                ndimage.binary_dilation(comp, structure=structure)
                & grid.inside
            )
            discovered.append({
                "plane": (a2, b2, c2),
                "pitch_degrees": pitch,
                "point_count": int(len(keep)),
                "fit_rmse_m": float(rmse2),
                "region": region,
            })
            accepted_any = True
            break  # relabel before judging the next component
        labels, best = _lab_label_grid(planes, grid, masks)
        if not accepted_any:
            break
    return planes, discovered, labels, best, masks


def _lab_ransac_propose(
    pool: np.ndarray, excluded: np.ndarray | None = None
) -> np.ndarray | None:
    """Deterministic RANSAC plane proposal over a point pool: the
    service's own RANSAC shape (3-point minimal samples, fixed
    seeds, best inlier set wins). Returns the inlier mask over
    `pool` for the strongest hypothesis, or None. `excluded` drops
    points from consideration before proposing (used to re-propose
    past a rejected hypothesis without re-finding it)."""
    from sklearn.linear_model import LinearRegression, RANSACRegressor

    avail = np.ones(len(pool), dtype=bool)
    if excluded is not None:
        avail &= ~excluded
    pts = pool[avail]
    if len(pts) < _LAB_SMALL_MIN_POINTS:
        return None
    best_inliers: np.ndarray | None = None
    for seed in _LAB_RANSAC_SEEDS:
        estimator = RANSACRegressor(
            estimator=LinearRegression(),
            min_samples=3,
            residual_threshold=_LAB_RANSAC_TOL_M,
            max_trials=_LAB_RANSAC_MAX_TRIALS,
            random_state=seed,
        )
        try:
            estimator.fit(pts[:, :2], pts[:, 2])
        except (ValueError, FloatingPointError):
            continue
        inliers = estimator.inlier_mask_
        if inliers is None:
            continue
        if best_inliers is None or int(inliers.sum()) > int(
            best_inliers.sum()
        ):
            best_inliers = inliers
    if best_inliers is None:
        return None
    out = np.zeros(len(pool), dtype=bool)
    out[np.where(avail)[0][best_inliers]] = True
    return out


def _lab_trimmed_refit(
    pool: np.ndarray, seed_inliers: np.ndarray
) -> tuple[tuple[float, float, float], int, float] | None:
    """Discovery's trimmed-LSQ procedure, seeded from a RANSAC
    inlier set instead of the whole pool: fit on the seed, then
    re-keep the pool at <= 0.12 m and refit (three rounds). A raw
    component pool is a mixture of faces, so discovery's
    whole-pool seed converges on a compromise; the RANSAC seed
    starts the same trim on one face's own points. Returns
    (plane, inlier count, trimmed rmse) or None."""
    keep = pool[seed_inliers]
    if len(keep) < _LAB_SMALL_MIN_POINTS:
        return None
    a = b = c = float("nan")
    for _trim in range(3):
        a, b, c, _rmse = _fit_plane_lsq(keep)
        resid = np.abs(a * pool[:, 0] + b * pool[:, 1] + c - pool[:, 2])
        keep = pool[resid <= 0.12]
        if len(keep) < _LAB_SMALL_MIN_POINTS:
            return None
    a2, b2, c2, rmse2 = _fit_plane_lsq(keep)
    return (a2, b2, c2), int(len(keep)), float(rmse2)


def _lab_plane_angle_deg(
    first: tuple[float, float, float], second: tuple[float, float, float]
) -> float:
    """Angle between two planes' normals, degrees."""
    n1 = np.array([-first[0], -first[1], 1.0])
    n2 = np.array([-second[0], -second[1], 1.0])
    cos = float(n1 @ n2) / (np.linalg.norm(n1) * np.linalg.norm(n2))
    return math.degrees(math.acos(max(-1.0, min(1.0, cos))))


def _lab_split_cell_mask(
    mask: np.ndarray, grid: _DsmGrid
) -> list[np.ndarray]:
    """Split a component's cells into two halves along its longer
    axis at the median cell centre; [] when the component is too
    thin to split (span under two cells on both axes)."""
    ys_c, xs_c = np.where(mask)
    if len(ys_c) < 2:
        return []
    xs_g, ys_g = grid.centres()
    cx = xs_g[ys_c, xs_c]
    cy = ys_g[ys_c, xs_c]
    span_x = float(cx.max() - cx.min())
    span_y = float(cy.max() - cy.min())
    if max(span_x, span_y) < 2 * grid.cell:
        return []
    halves = []
    if span_x >= span_y:
        med = float(np.median(cx))
        for side in (cx <= med, cx > med):
            half = np.zeros_like(mask)
            half[ys_c[side], xs_c[side]] = True
            halves.append(half)
    else:
        med = float(np.median(cy))
        for side in (cy <= med, cy > med):
            half = np.zeros_like(mask)
            half[ys_c[side], xs_c[side]] = True
            halves.append(half)
    return [h for h in halves if h.any()]


def _lab_hypotheses(
    pool: np.ndarray,
    pool_cells: np.ndarray,
    comp: np.ndarray,
    grid: _DsmGrid,
):
    """Yield trimmed-refit hypotheses (plane, inliers, rmse) for
    one component, strongest evidence first:

    1. whole-pool RANSAC, re-proposing past each hypothesis's
       inliers (a rejected dominant plane must not end the search);
    2. RANSAC seeded on spatial sub-pools — the component split
       into halves, then quarters. A mixture component's dominant
       face can starve a smaller real face out of every whole-pool
       proposal (the pool's points interleave), but a sub-pool the
       smaller face dominates proposes it directly. Refits and all
       gate statistics always run on the FULL component pool; a
       sub-pool only chooses the hypothesis.
    Duplicate hypotheses (same plane to 1e-6) are yielded once.
    """
    seen: set[tuple[int, int, int]] = set()

    def fresh(refit):
        if refit is None:
            return None
        key = tuple(round(v, 6) for v in refit[0])
        if key in seen:
            return None
        seen.add(key)
        return refit

    excluded: np.ndarray | None = None
    for _ in range(3):
        inliers = _lab_ransac_propose(pool, excluded)
        if inliers is None:
            break
        refit = fresh(_lab_trimmed_refit(pool, inliers))
        if refit is not None:
            yield refit
        excluded = inliers if excluded is None else (excluded | inliers)
    frontier = [comp]
    for _depth in range(2):
        nxt: list[np.ndarray] = []
        for sub in frontier:
            for half in _lab_split_cell_mask(sub, grid):
                nxt.append(half)
                ids = set(np.where(half.ravel())[0].tolist())
                sel = np.array([f in ids for f in pool_cells])
                sub_pool = pool[sel]
                if len(sub_pool) < _LAB_DISC_MIN_POINTS:
                    continue
                local = _lab_ransac_propose(sub_pool)
                if local is None:
                    continue
                inliers = np.zeros(len(pool), dtype=bool)
                inliers[np.where(sel)[0][local]] = True
                refit = fresh(_lab_trimmed_refit(pool, inliers))
                if refit is not None:
                    yield refit
        frontier = nxt


def _lab_judge_candidate(
    pool: np.ndarray,
    pool_cells: np.ndarray,
    comp: np.ndarray,
    grid: _DsmGrid,
    best: np.ndarray,
    planes: list[tuple[float, float, float]],
    angle_gate: list[tuple[float, float, float]] | None = None,
) -> tuple[
    tuple[float, float, float], np.ndarray, dict[str, Any]
] | None:
    """Judge a component's hypotheses (see _lab_hypotheses) by the
    Phase 5c gates; returns (plane, claim cells, descriptor) for
    the first hypothesis that passes all of them, else None.

    Gates (the discovery acceptance numbers, applied to the
    territory the plane claims rather than the whole component —
    a split plane by definition explains only part of its
    component):
    - trimmed refit gathers >= _LAB_DISC_MIN_POINTS inliers at
      rmse <= _LAB_DISC_MAX_RMSE_M and pitch <= _LAB_DISC_MAX_PITCH_DEG;
    - the claim (component cells the plane fits within
      _LAB_CLAIM_TOL_M on the DSM) covers >= _LAB_DISC_MIN_AREA_M2
      and the plane at least halves the claim's mean residual —
      discovery's >= 50% residual cut, localized to the claim;
    - claim coherence: the claim's largest connected component
      holds >= _LAB_CLAIM_MAIN_SHARE of it and becomes the claim
      (a real face is one territory; a RANSAC "densest slab"
      through scattered points peppers cells everywhere and has
      no dominant piece);
    - near-refit guard: a candidate within _LAB_REFIT_ANGLE_DEG of
      an existing plane and within _LAB_REFIT_OFFSET_M of it over
      the claim centroid is that face re-measured, not a new face;
    - `angle_gate`, when given, lists planes the candidate must
      differ from by >= _LAB_BOUNDARY_MIN_ANGLE_DEG (the boundary
      pass's displaced faces): a hip is a genuinely different
      surface from the slopes it displaces, and anything more
      parallel is a refit of one of them.
    """
    from shapely.geometry import box
    from shapely.ops import unary_union

    xs_g, ys_g = grid.centres()
    for (a, b, c), n_inliers, rmse in _lab_hypotheses(
        pool, pool_cells, comp, grid
    ):
        pitch = math.degrees(math.atan(math.hypot(a, b)))
        if rmse > _LAB_DISC_MAX_RMSE_M or pitch > _LAB_DISC_MAX_PITCH_DEG:
            continue
        claim = comp & (
            np.abs(a * xs_g + b * ys_g + c - grid.z) <= _LAB_CLAIM_TOL_M
        )
        if not _lab_accepts(
            float(claim.sum()) * grid.cell**2, n_inliers, rmse,
            len(pool),
        ):
            continue
        # Claim coherence: a real face's claim is one territory.
        # RANSAC can also find a "densest slab" through scattered
        # points (noise, vegetation, mixed pixels) whose fitting
        # cells pepper the whole component — such a claim has no
        # dominant connected piece and is refused. The claim is
        # trimmed to its largest connected component either way.
        from scipy import ndimage

        claim_parts, n_parts = ndimage.label(
            claim, structure=np.ones((3, 3), int)
        )
        if n_parts > 1:
            part_sizes = ndimage.sum(
                claim, claim_parts, index=np.arange(1, n_parts + 1)
            )
            largest = int(np.argmax(part_sizes)) + 1
            if float(part_sizes[largest - 1]) < _LAB_CLAIM_MAIN_SHARE * float(
                claim.sum()
            ):
                continue
            claim = claim_parts == largest
            if not _lab_accepts(
                float(claim.sum()) * grid.cell**2, n_inliers, rmse,
                len(pool),
            ):
                continue
        if (
            float(np.mean(np.abs(a * xs_g[claim] + b * ys_g[claim] + c - grid.z[claim])))
            > 0.5 * float(np.mean(best[claim]))
        ):
            continue
        centroid = (
            float(xs_g[claim].mean()),
            float(ys_g[claim].mean()),
        )
        refit_of_existing = False
        for existing in planes:
            if _lab_plane_angle_deg((a, b, c), existing) >= _LAB_REFIT_ANGLE_DEG:
                continue
            offset = abs(
                (a - existing[0]) * centroid[0]
                + (b - existing[1]) * centroid[1]
                + (c - existing[2])
            )
            if offset < _LAB_REFIT_OFFSET_M:
                refit_of_existing = True
                break
        if refit_of_existing:
            continue
        if angle_gate is not None and any(
            _lab_plane_angle_deg((a, b, c), other) < _LAB_BOUNDARY_MIN_ANGLE_DEG
            for other in angle_gate
        ):
            continue
        ys_c, xs_c = np.where(claim)
        region = unary_union([
            box(
                grid.x0 + gx * grid.cell,
                grid.y0 + gy * grid.cell,
                grid.x0 + (gx + 1) * grid.cell,
                grid.y0 + (gy + 1) * grid.cell,
            )
            for gy, gx in zip(ys_c, xs_c)
        ])
        descriptor = {
            "plane": (a, b, c),
            "pitch_degrees": pitch,
            "point_count": n_inliers,
            "fit_rmse_m": rmse,
            "region": region,
        }
        return (a, b, c), claim, descriptor
    return None


def _lab_ransac_stage(
    planes: list[tuple[float, float, float]],
    discovered: list[dict[str, Any]],
    labels: np.ndarray,
    best: np.ndarray,
    masks: list[np.ndarray | None],
    grid: _DsmGrid,
    points: np.ndarray,
    *,
    band: Any,
    max_accepted: int,
    boundary: bool,
) -> tuple[
    list[tuple[float, float, float]],
    list[dict[str, Any]],
    np.ndarray,
    np.ndarray,
    list[np.ndarray | None],
]:
    """One Phase 5c growth stage: while acceptances remain, take
    the largest candidate component in `band` (a boolean mask over
    the grid, recomputed after every acceptance), judge its point
    pool with _lab_judge_candidate, and on acceptance append the
    plane with a discovery-style competition mask (its claim,
    dilated one cell) and relabel. Mirrors the discovery loop's
    shape — largest first, one acceptance per pass, relabel before
    judging the next component — so the new planes enter the
    labelling on exactly the same terms as discovered ones. With
    `boundary=True`, each component's dominant current owners
    (>= 20% of its cells) form the candidate's angle gate."""
    from scipy import ndimage

    planes = list(planes)
    masks = list(masks)
    discovered = list(discovered)
    ix, iy, ok = grid.point_cell
    point_flat = np.where(ok, iy * grid.nx + ix, -1)
    structure = np.ones((3, 3), dtype=int)
    accepted = 0
    while accepted < max_accepted:
        seed = band(labels, best, grid)
        if not seed.any():
            break
        comps, n = ndimage.label(seed, structure=structure)
        sizes = (
            ndimage.sum(seed, comps, index=np.arange(1, n + 1))
            * grid.cell**2
        )
        first_cell = np.full(n, np.inf)
        flat_idx = np.arange(comps.size)
        for idx in range(n):
            cells = flat_idx[comps.ravel() == idx + 1]
            if len(cells):
                first_cell[idx] = cells.min()
        order = sorted(
            range(n), key=lambda i: (-sizes[i], first_cell[i])
        )
        progressed = False
        for comp_idx in order:
            if float(sizes[comp_idx]) < _LAB_SMALL_MIN_AREA_M2:
                break
            comp = comps == (comp_idx + 1)
            cell_ids = set(np.where(comp.ravel())[0].tolist())
            sel = np.array([f in cell_ids for f in point_flat])
            pool_mask = sel & (point_flat >= 0)
            pool = points[pool_mask]
            pool_cells = point_flat[pool_mask]
            if len(pool) < _lab_pool_floor(float(sizes[comp_idx])):
                continue
            angle_gate = None
            if boundary:
                owners, counts = np.unique(
                    labels[comp][labels[comp] >= 0], return_counts=True
                )
                angle_gate = [
                    planes[int(owner)]
                    for owner, count in zip(owners, counts)
                    if count >= 0.2 * counts.sum()
                ]
            judged = _lab_judge_candidate(
                pool, pool_cells, comp, grid, best, planes, angle_gate
            )
            if judged is None:
                continue
            plane, claim, descriptor = judged
            planes.append(plane)
            masks.append(
                ndimage.binary_dilation(claim, structure=structure)
                & grid.inside
            )
            discovered.append(descriptor)
            labels, best = _lab_label_grid(planes, grid, masks)
            accepted += 1
            progressed = True
            break
        if not progressed:
            break
    return planes, discovered, labels, best, masks


def _lab_split_planes(
    planes: list[tuple[float, float, float]],
    discovered: list[dict[str, Any]],
    labels: np.ndarray,
    best: np.ndarray,
    masks: list[np.ndarray | None],
    grid: _DsmGrid,
    points: np.ndarray,
) -> tuple[
    list[tuple[float, float, float]],
    list[dict[str, Any]],
    np.ndarray,
    np.ndarray,
    list[np.ndarray | None],
]:
    """Phase 5c split pass: multi-plane splitting of the
    unexplained components discovery refused. A component that no
    single plane fits (Miramar's valley-convergence core, Ave
    148's crossing surface) can still hold real faces — discovery's
    whole-pool trim converges on a compromise and correctly
    refuses, but a RANSAC proposal seeded on one face's points
    passes the same acceptance numbers on the territory that face
    claims. The pass works the same components discovery seeds
    from (best residual > _LAB_DISC_SEED_TOL_M); the discovery
    gates themselves are untouched."""

    def band(labels_: np.ndarray, best_: np.ndarray, grid_: _DsmGrid):
        return grid_.inside & (labels_ >= 0) & (best_ > _LAB_DISC_SEED_TOL_M)

    return _lab_ransac_stage(
        planes, discovered, labels, best, masks, grid, points,
        band=band, max_accepted=_LAB_SPLIT_MAX_ACCEPTED, boundary=False,
    )


def _lab_boundary_planes(
    planes: list[tuple[float, float, float]],
    discovered: list[dict[str, Any]],
    labels: np.ndarray,
    best: np.ndarray,
    masks: list[np.ndarray | None],
    grid: _DsmGrid,
    points: np.ndarray,
) -> tuple[
    list[tuple[float, float, float]],
    list[dict[str, Any]],
    np.ndarray,
    np.ndarray,
    list[np.ndarray | None],
]:
    """Phase 5c boundary pass: faces the seeding tolerance hides.
    A hip triangle at a roof end sits within ~0.3 m of the two
    slopes it joins over most of its small area, so its cells never
    cross the discovery seed and no component forms — but the
    cells ARE systematically worse-explained than their
    surroundings. This pass seeds components from the moderately
    explained band (_LAB_BOUNDARY_TOL_M < best residual <= the
    discovery seed) and holds each RANSAC proposal to the same
    acceptance numbers, plus an angle gate: the candidate must
    differ by >= _LAB_BOUNDARY_MIN_ANGLE_DEG from every plane
    owning a fifth or more of its component — a hip is a genuinely
    different surface from the slopes it displaces, and a
    near-parallel winner is a refit of one of them, which the
    near-refit guard also refuses."""

    def band(labels_: np.ndarray, best_: np.ndarray, grid_: _DsmGrid):
        return (
            grid_.inside
            & (labels_ >= 0)
            & (best_ > _LAB_BOUNDARY_TOL_M)
            & (best_ <= _LAB_DISC_SEED_TOL_M)
        )

    return _lab_ransac_stage(
        planes, discovered, labels, best, masks, grid, points,
        band=band, max_accepted=_LAB_BOUNDARY_MAX_ACCEPTED, boundary=True,
    )


def _cone_lsq(
    xs: np.ndarray, ys: np.ndarray, zs: np.ndarray, cx: float, cy: float
) -> tuple[float, float] | None:
    """Least-squares cone z = apex - slope * r about a FIXED centre
    (two parameters, closed form)."""
    u = -np.hypot(xs - cx, ys - cy)
    um = float(u.mean())
    zm = float(zs.mean())
    var = float(((u - um) ** 2).sum())
    if var <= 1e-12:
        return None
    slope = float(((u - um) * (zs - zm)).sum() / var)
    return zm - slope * um, slope


def _cone_trimmed_fit(
    xs: np.ndarray, ys: np.ndarray, zs: np.ndarray, cx: float, cy: float,
    init: tuple[float, float] | None = None,
) -> tuple[float, float, np.ndarray, float] | None:
    """Iteratively trimmed cone fit about a fixed centre: refit on
    the points within the claim tolerance until the inlier set is
    stable. Returns (apex_z, slope, inlier_mask, inlier_rmse).
    `init` seeds (apex, slope) directly — the RANSAC start below:
    a whole-population least-squares start is dragged by the
    neighbouring surfaces sharing the support disc (on Miramar
    the main slope sits ABOVE the turret cone's extension and the
    lower roof below it), and trimming from a dragged start
    converges to a compromise, not the section."""
    if init is not None:
        apex, slope = init
    else:
        fit = _cone_lsq(xs, ys, zs, cx, cy)
        if fit is None:
            return None
        apex, slope = fit
    inliers: np.ndarray | None = None
    for _ in range(3):
        resid = np.abs(zs - (apex - slope * np.hypot(xs - cx, ys - cy)))
        inliers = resid <= _LAB_CURVED_CLAIM_TOL_M
        if int(inliers.sum()) < _LAB_CURVED_MIN_INLIERS:
            return None
        fit = _cone_lsq(xs[inliers], ys[inliers], zs[inliers], cx, cy)
        if fit is None:
            return None
        apex, slope = fit
    assert inliers is not None
    resid = np.abs(
        zs[inliers] - (apex - slope * np.hypot(xs[inliers] - cx, ys[inliers] - cy))
    )
    rmse = float(np.sqrt(np.mean(resid**2))) if len(resid) else math.inf
    return apex, slope, inliers, rmse


def _cone_ransac_start(
    zs: np.ndarray, radii: np.ndarray
) -> tuple[float, float] | None:
    """A RANSAC (apex, slope) start for the trimmed cone fit about
    a fixed centre: two points at well-separated radii define a
    cone's parameters exactly, so deterministic pair sampling
    (fixed-seed, like the split pass's RANSAC) finds the section's
    own parameters even when its points are a minority of the
    support disc. Scored by inliers over the whole disc."""
    n = len(zs)
    if n < _LAB_CURVED_MIN_INLIERS:
        return None
    min_slope = math.tan(math.radians(_LAB_CURVED_MIN_PITCH_DEG))
    max_slope = math.tan(math.radians(_LAB_CURVED_MAX_PITCH_DEG))
    rng = np.random.default_rng(20261128)
    best: tuple[int, float, float] | None = None
    for _ in range(150):
        i, j = int(rng.integers(0, n)), int(rng.integers(0, n))
        if abs(radii[j] - radii[i]) < 0.8:
            continue
        slope = (zs[i] - zs[j]) / (radii[j] - radii[i])
        if not min_slope <= slope <= max_slope:
            continue
        apex = zs[i] + slope * radii[i]
        resid = np.abs(zs - (apex - slope * radii))
        count = int((resid <= _LAB_CURVED_CLAIM_TOL_M).sum())
        if best is None or count > best[0]:
            best = (count, apex, slope)
    if best is None or best[0] < _LAB_CURVED_MIN_INLIERS:
        return None
    return best[1], best[2]


def _cone_trimmed_at(
    xs: np.ndarray, ys: np.ndarray, zs: np.ndarray, cx: float, cy: float
) -> tuple[int, float, float, float] | None:
    """The trimmed cone fit about one centre, with the pitch and
    rmse gates applied. Returns (inliers, apex, slope, rmse) or
    None. The fit is tried at nested support radii, from both a
    least-squares start and a RANSAC start, and the best passing
    fit wins: a section is local — at the full support radius the
    neighbouring planes outnumber its points — and a dragged
    least-squares start converges to a compromise surface, while
    the RANSAC start begins on the section itself."""
    min_slope = math.tan(math.radians(_LAB_CURVED_MIN_PITCH_DEG))
    max_slope = math.tan(math.radians(_LAB_CURVED_MAX_PITCH_DEG))
    radii = np.hypot(xs - cx, ys - cy)
    best: tuple[int, float, float, float] | None = None
    for support in (4.0, 5.5, _LAB_CURVED_MAX_SUPPORT_M):
        local = radii <= support
        if int(local.sum()) < _LAB_CURVED_MIN_INLIERS:
            continue
        lx, ly, lz = xs[local], ys[local], zs[local]
        starts: list[tuple[float, float] | None] = [None]
        ransac = _cone_ransac_start(lz, radii[local])
        if ransac is not None:
            starts.append(ransac)
        for init in starts:
            result = _cone_trimmed_fit(lx, ly, lz, cx, cy, init=init)
            if result is None:
                continue
            apex, slope, inliers, rmse = result
            if not min_slope <= slope <= max_slope or rmse > _LAB_CURVED_MAX_RMSE_M:
                continue
            cand = (int(inliers.sum()), apex, slope, rmse)
            if best is None or (cand[0], -cand[3]) > (best[0], -best[3]):
                best = cand
    return best


def _cone_polish(
    xs: np.ndarray, ys: np.ndarray, zs: np.ndarray, cx: float, cy: float
) -> tuple[int, float, float, float, float, float, float] | None:
    """Polish one proposed centre: trimmed fits on a 0.25 m
    walking grid around it, keeping the best (inliers, rmse).
    Returns (inliers, -rmse, cx, cy, apex, slope, rmse) or None."""
    centre = (cx, cy)
    best: tuple[int, float, float, float, float, float] | None = None
    tried: set[tuple[float, float]] = set()
    for _round in range(3):
        improved = False
        offsets = (0.0,) if _round == 0 else (-0.25, 0.0, 0.25)
        for dx in offsets:
            for dy in offsets:
                key = (round(centre[0] + dx, 3), round(centre[1] + dy, 3))
                if key in tried:
                    continue
                tried.add(key)
                result = _cone_trimmed_at(xs, ys, zs, key[0], key[1])
                if result is None:
                    continue
                n_in, apex, slope, rmse = result
                if best is None or (n_in, -rmse) > (best[0], -best[5]):
                    best = (n_in, key[0], key[1], apex, slope, rmse)
                    centre = key
                    improved = True
        if not improved:
            break
    if best is None:
        return None
    n_in, bx, by, apex, slope, rmse = best
    return n_in, -rmse, bx, by, apex, slope, rmse


def _cone_scan_centres(
    xs: np.ndarray, ys: np.ndarray, zs: np.ndarray
) -> list[tuple[float, float]]:
    """Coarse centre proposals from a plain least-squares scan:
    centres on a 0.5 m grid over the points' extent (plus a metre
    of margin — a turret's apex can sit just outside the
    unexplained cells that seeded the search), ranked by
    single-fit inliers. Only a proposal mechanism: on a merged
    component the scan's winners are compromise centres, which is
    why the gradient vote below exists and why every proposal is
    polished and judged before it can ship."""
    min_slope = math.tan(math.radians(_LAB_CURVED_MIN_PITCH_DEG))
    max_slope = math.tan(math.radians(_LAB_CURVED_MAX_PITCH_DEG))
    scored: list[tuple[int, float, float]] = []
    for cx in np.arange(xs.min() - 1.0, xs.max() + 1.0 + 1e-9, 0.5):
        for cy in np.arange(ys.min() - 1.0, ys.max() + 1.0 + 1e-9, 0.5):
            radii = np.hypot(xs - cx, ys - cy)
            local = radii <= _LAB_CURVED_MAX_SUPPORT_M
            if int(local.sum()) < _LAB_CURVED_MIN_INLIERS:
                continue
            fit = _cone_lsq(xs[local], ys[local], zs[local], float(cx), float(cy))
            if fit is None:
                continue
            apex, slope = fit
            if not min_slope <= slope <= max_slope:
                continue
            resid = np.abs(zs[local] - (apex - slope * radii[local]))
            scored.append(
                (int((resid <= _LAB_CURVED_CLAIM_TOL_M).sum()), float(cx), float(cy))
            )
    scored.sort(key=lambda item: -item[0])
    return [(cx, cy) for _n, cx, cy in scored]


def _cone_centre_votes(
    grid: _DsmGrid, region_cells: np.ndarray
) -> list[tuple[float, float]]:
    """Centre proposals by gradient convergence (a Hough vote):
    on a cone, every surface cell's uphill direction points at
    the centre, so rays cast uphill from the component's measured
    DSM cells accumulate at the true centre even when the cone's
    points are a minority of the pool. Plane faces vote with
    parallel rays that disperse (their crossings are broad and
    weak next to a radial surface's focus). Returns up to six
    peak centres, strongest first."""
    xs_g, ys_g = grid.centres()
    grad_y, grad_x = np.gradient(grid.z, grid.cell, grid.cell)
    mag = np.hypot(grad_x, grad_y)
    voters = (
        region_cells
        & (grid.counts > 0)
        & np.isfinite(grid.z)
        & (mag >= 0.15)
        & (mag <= 1.8)
    )
    ys_c, xs_c = np.where(voters)
    if len(ys_c) < 10:
        return []
    # Uphill IS the gradient direction (the gradient points at
    # increasing height): on a cone z = apex - slope * r, the
    # gradient is -slope * r_hat — it aims at the centre.
    ux = grad_x[voters] / mag[voters]
    uy = grad_y[voters] / mag[voters]
    px = xs_g[voters]
    py = ys_g[voters]
    bin_m = 0.25
    origin_x, origin_y = grid.x0 - 1.0, grid.y0 - 1.0
    width = int((grid.nx * grid.cell + 2.0) / bin_m) + 1
    height = int((grid.ny * grid.cell + 2.0) / bin_m) + 1
    hist = np.zeros((height, width))
    for t in np.arange(0.25, _LAB_CURVED_MAX_SUPPORT_M, 0.25):
        vx = px + ux * t
        vy = py + uy * t
        ix = ((vx - origin_x) / bin_m).astype(int)
        iy = ((vy - origin_y) / bin_m).astype(int)
        ok = (ix >= 0) & (ix < width) & (iy >= 0) & (iy < height)
        np.add.at(hist, (iy[ok], ix[ok]), 1.0)
    centres: list[tuple[float, float]] = []
    work = hist.copy()
    suppress = int(1.0 / bin_m)
    for _ in range(6):
        flat = int(np.argmax(work))
        if work.flat[flat] < 5.0:
            break
        iy, ix = np.unravel_index(flat, work.shape)
        centres.append(
            (origin_x + (ix + 0.5) * bin_m, origin_y + (iy + 0.5) * bin_m)
        )
        work[
            max(0, iy - suppress): iy + suppress + 1,
            max(0, ix - suppress): ix + suppress + 1,
        ] = 0.0
    return centres


def _lab_fit_cone_candidates(
    pool: np.ndarray,
    grid: _DsmGrid | None = None,
    pool_cells: np.ndarray | None = None,
) -> list[dict[str, Any]]:
    """Cone hypotheses for a candidate component's point pool, best
    first: up to six mutually distinct candidates (centres at
    least 2 m apart). Centres are PROPOSED two ways — the gradient
    convergence vote over the component's DSM cells (the robust
    channel: it finds a radial surface's centre even when the
    surface is a minority of a merged component) and the top of a
    plain least-squares centre scan — then each proposal is
    polished by trimmed refits on the full pool. Proposals only
    propose: every candidate is judged against the full component
    (see _lab_judge_curved). A component can hold both a
    tangent-patch mirage and the real section — the judge, not
    the fit, decides which ships. Ranking is by inlier count,
    which systematically favours wide mirage cones over a compact
    real section; the candidate cap is therefore generous and the
    judge's section-ness gates do the actual sorting."""
    xs, ys, zs = pool[:, 0], pool[:, 1], pool[:, 2]
    seeds: list[tuple[float, float]] = []
    if grid is not None and pool_cells is not None:
        seeds.extend(_cone_centre_votes(grid, pool_cells))
    seeds.extend(_cone_scan_centres(xs, ys, zs)[:3])
    refined: list[tuple[int, float, float, float, float, float, float]] = []
    tried: list[tuple[float, float]] = []
    for cx, cy in seeds:
        if any(math.hypot(cx - tx, cy - ty) < 0.5 for tx, ty in tried):
            continue
        tried.append((cx, cy))
        result = _cone_polish(xs, ys, zs, cx, cy)
        if result is not None:
            refined.append(result)
    refined.sort(key=lambda item: (item[0], item[1]), reverse=True)
    candidates: list[dict[str, Any]] = []
    for n_in, _neg, cx, cy, apex, slope, rmse in refined:
        if any(
            math.hypot(cx - c["centre"][0], cy - c["centre"][1]) < 2.0
            for c in candidates
        ):
            continue
        radii = np.hypot(xs - cx, ys - cy)
        local = radii <= _LAB_CURVED_MAX_SUPPORT_M
        resid = np.abs(zs[local] - (apex - slope * radii[local]))
        inliers = resid <= _LAB_CURVED_CLAIM_TOL_M
        candidates.append({
            "kind": "cone",
            "centre": (float(cx), float(cy)),
            "apex_z": float(apex),
            "slope": float(slope),
            "radius_m": (
                float(radii[local][inliers].max()) if inliers.any() else 0.0
            ),
            "point_count": int(n_in),
            "fit_rmse_m": float(rmse),
        })
        if len(candidates) >= 6:
            break
    return candidates


def _cylinder_lsq(
    zs: np.ndarray, d: np.ndarray
) -> tuple[float, float] | None:
    """Linearized least-squares cylinder about a FIXED axis line:
    with d the signed distance from the axis, the arc satisfies
    (z - axis_z)^2 + d^2 = R^2, i.e. z^2 + d^2 = 2*axis_z*z +
    (R^2 - axis_z^2) — linear in (axis_z, R^2 - axis_z^2)."""
    design = np.column_stack((2.0 * zs, np.ones_like(zs)))
    target = zs * zs + d * d
    coef, *_ = np.linalg.lstsq(design, target, rcond=None)
    axis_z = float(coef[0])
    radius_sq = float(coef[1]) + axis_z * axis_z
    if radius_sq <= 0.25:
        return None
    return axis_z, math.sqrt(radius_sq)


def _cylinder_trimmed_fit(
    xs: np.ndarray, ys: np.ndarray, zs: np.ndarray,
    nx: float, ny: float, offset: float,
) -> tuple[float, float, np.ndarray, float] | None:
    """Trimmed cylinder fit about a fixed axis line, mirroring
    _cone_trimmed_fit. Returns (axis_z, radius, inliers, rmse,
    inlier_d) with the mask and distances over the near-axis
    subset the fit actually used."""
    d = xs * nx + ys * ny - offset
    # Locality, as for the cone: points farther across the axis
    # than a section can span do not belong to this barrel and
    # must not drag its fit.
    near = np.abs(d) <= _LAB_CURVED_MAX_SUPPORT_M
    if int(near.sum()) < _LAB_CURVED_MIN_INLIERS:
        return None
    xs, ys, zs, d = xs[near], ys[near], zs[near], d[near]
    fit = _cylinder_lsq(zs, d)
    if fit is None:
        return None
    axis_z, radius = fit
    inliers: np.ndarray | None = None
    for _ in range(3):
        z_hat = axis_z + np.sqrt(np.maximum(radius * radius - d * d, 0.0))
        inliers = (np.abs(d) < radius) & (np.abs(zs - z_hat) <= _LAB_CURVED_CLAIM_TOL_M)
        if int(inliers.sum()) < _LAB_CURVED_MIN_INLIERS:
            return None
        fit = _cylinder_lsq(zs[inliers], d[inliers])
        if fit is None:
            return None
        axis_z, radius = fit
    assert inliers is not None
    z_hat = axis_z + np.sqrt(
        np.maximum(radius * radius - d[inliers] * d[inliers], 0.0)
    )
    resid = np.abs(zs[inliers] - z_hat)
    rmse = float(np.sqrt(np.mean(resid**2))) if len(resid) else math.inf
    return axis_z, radius, inliers, rmse, d[inliers]


def _lab_fit_cylinder(pool: np.ndarray) -> dict[str, Any] | None:
    """Fit a barrel (cylinder) section: scan axis directions every
    15 degrees and axis offsets across the pool's across-axis
    extent, trimmed-refit each, keep the best by inliers then
    rmse. The pitch gate reads the arc's slope at the inliers'
    outer support — a barrel's crown is flat by nature, so the
    gate is on the slope the section actually reaches, not the
    crown's."""
    xs, ys, zs = pool[:, 0], pool[:, 1], pool[:, 2]
    best: tuple[int, float, dict[str, Any]] | None = None
    for theta_deg in range(0, 180, 15):
        theta = math.radians(theta_deg)
        nx, ny = -math.sin(theta), math.cos(theta)
        d0 = xs * nx + ys * ny
        for offset in np.quantile(d0, [0.15, 0.3, 0.45, 0.6, 0.75]):
            result = _cylinder_trimmed_fit(xs, ys, zs, nx, ny, float(offset))
            if result is None:
                continue
            axis_z, radius, inliers, rmse, d_inliers = result
            if radius < 0.8 or rmse > _LAB_CURVED_MAX_RMSE_M:
                continue
            d_in = np.abs(d_inliers)
            outer = float(np.quantile(d_in, 0.9)) if len(d_in) else 0.0
            outer = min(outer, radius * 0.999)
            edge_slope = outer / math.sqrt(radius * radius - outer * outer)
            edge_pitch = math.degrees(math.atan(edge_slope))
            if not _LAB_CURVED_MIN_PITCH_DEG <= edge_pitch <= _LAB_CURVED_MAX_PITCH_DEG:
                continue
            cand = (int(inliers.sum()), -rmse, {
                "kind": "cylinder",
                "normal": (float(nx), float(ny)),
                "offset": float(offset),
                "axis_z": float(axis_z),
                "radius_m": float(radius),
                "point_count": int(inliers.sum()),
                "fit_rmse_m": float(rmse),
            })
            if best is None or cand[:2] > best[:2]:
                best = cand
    return best[2] if best is not None else None


def _lab_judge_curved(
    surf: dict[str, Any],
    pool: np.ndarray,
    grid: _DsmGrid,
    pool_cells: np.ndarray,
    best: np.ndarray,
) -> np.ndarray | None:
    """Judge a fitted curved surface on the territory it would
    actually claim — the discovery discipline, plus the curved
    guards documented at the Phase 5d constants. Returns the claim
    (a boolean grid mask, restricted to its largest connected
    component) or None.

    * win margin: the best plane refit on the surface's own
      inlier points must fail discovery's rmse bar AND be at
      least _LAB_CURVED_PLANE_WIN_FACTOR times the surface's
      inlier rmse;
    * claim: cells in the component's dilated mask where the
      surface fits within the claim tolerance AND strictly beats
      the incumbent residual; at least the discovery minimum
      area, one coherent territory (largest component at least
      _LAB_CURVED_MIN_CLAIM_MAIN_SHARE of the raw claim);
    * incumbent median: the median incumbent residual over the
      claim must clear _LAB_CURVED_MIN_INCUMBENT_MEDIAN_M;
    * section-ness: the claim must contain the surface's centre
      (see the constants block): nearest claim cell within
      _LAB_CURVED_MAX_CENTRE_GAP_M of the cone's centre (the
      cylinder's axis), and the cone's explained territory — the
      cells the surface fits within the claim tolerance,
      contiguous with the claim — must wrap at least
      _LAB_CURVED_MIN_SPAN_DEG around the centre. (The territory,
      not just the claim: a section's interior can already be
      claimed, badly, by a plane, leaving the curved pass only
      its rim to win — the arc the surface explains is the honest
      span.) A cone must also be a summit: the measured surface
      inside its support disc may nowhere rise above the fitted
      apex by more than the seed tolerance — when it does, the
      candidate is refused by raising _CurvedSummitVeto with the
      claim, so the pass can set the claim's cells aside (a
      saddle mirage can bridge a real section's component; the
      veto is what lets the pass split them apart)."""
    from scipy import ndimage

    px, py, pz = pool[:, 0], pool[:, 1], pool[:, 2]
    p_resid = np.abs(pz - _curved_surface_z(surf, px, py))
    inliers = p_resid <= _LAB_CURVED_CLAIM_TOL_M
    if int(inliers.sum()) < _LAB_CURVED_MIN_INLIERS:
        return None
    surf_rmse = float(np.sqrt(np.mean(p_resid[inliers] ** 2)))
    _a, _b, _c, plane_rmse = _fit_plane_lsq(pool[inliers])
    if not (
        plane_rmse > _LAB_CURVED_MAX_RMSE_M
        and plane_rmse >= _LAB_CURVED_PLANE_WIN_FACTOR * surf_rmse
    ):
        return None
    xs_g, ys_g = grid.centres()
    surf_resid = np.abs(_curved_surface_z(surf, xs_g, ys_g) - grid.z)
    claim = (
        pool_cells
        & np.isfinite(grid.z)
        & (surf_resid <= _LAB_CURVED_CLAIM_TOL_M)
        & (surf_resid < best)
    )
    if surf["kind"] == "cone":
        cx, cy = surf["centre"]
        claim &= (
            np.hypot(xs_g - cx, ys_g - cy)
            <= surf["radius_m"] + grid.cell
        )
    if not claim.any():
        return None
    structure = np.ones((3, 3), dtype=int)
    comps, n = ndimage.label(claim, structure=structure)
    if n == 0:
        return None
    sizes = ndimage.sum(claim, comps, index=np.arange(1, n + 1))
    core = int(np.argmax(sizes)) + 1
    if float(sizes[core - 1]) / float(claim.sum()) < _LAB_CURVED_MIN_CLAIM_MAIN_SHARE:
        return None
    claim = comps == core
    if float(claim.sum()) * grid.cell**2 < _LAB_CURVED_MIN_CLAIM_SQM:
        return None
    if float(np.median(best[claim])) < _LAB_CURVED_MIN_INCUMBENT_MEDIAN_M:
        return None
    # Section-ness: the claim must contain the surface's centre
    # (a tangent patch on a hip roof's convergence fails both
    # tests; a turret's claim wraps its own apex).
    ys_c, xs_c = np.where(claim)
    cell_x = xs_g[ys_c, xs_c]
    cell_y = ys_g[ys_c, xs_c]
    if surf["kind"] == "cone":
        cx, cy = surf["centre"]
        dists = np.hypot(cell_x - cx, cell_y - cy)
        if float(dists.min()) > _LAB_CURVED_MAX_CENTRE_GAP_M:
            return None
        explained = (
            np.isfinite(grid.z)
            & (surf_resid <= _LAB_CURVED_CLAIM_TOL_M)
            & (
                np.hypot(xs_g - cx, ys_g - cy)
                <= surf["radius_m"] + grid.cell
            )
        )
        sup_comps, _n = ndimage.label(explained, structure=structure)
        claim_ids = {
            int(v) for v in np.unique(sup_comps[claim]) if v > 0
        }
        territory = (
            np.isin(sup_comps, list(claim_ids))
            if claim_ids
            else claim
        )
        tys, txs = np.where(territory)
        angs = np.sort(
            np.arctan2(ys_g[tys, txs] - cy, xs_g[tys, txs] - cx)
        )
        if len(angs) > 1:
            gaps = np.diff(np.concatenate([angs, angs[:1] + 2.0 * math.pi]))
            span = 2.0 * math.pi - float(gaps.max())
        else:
            span = 0.0
        if span < math.radians(_LAB_CURVED_MIN_SPAN_DEG):
            return None
        # Summit: the fitted apex must be the section's summit —
        # the measured surface inside the support disc may
        # nowhere rise above it by more than the seed tolerance.
        # A saddle mirage's centre is contradicted by the taller
        # neighbour its disc crosses (see the constants block).
        disc = (
            np.isfinite(grid.z)
            & (
                np.hypot(xs_g - cx, ys_g - cy)
                <= surf["radius_m"] + grid.cell
            )
        )
        if disc.any() and float(grid.z[disc].max()) > (
            float(surf["apex_z"]) + _LAB_CURVED_SEED_TOL_M
        ):
            raise _CurvedSummitVeto(claim)
    else:
        nx, ny = surf["normal"]
        d_claim = np.abs(cell_x * nx + cell_y * ny - surf["offset"])
        if float(d_claim.min()) > _LAB_CURVED_MAX_CENTRE_GAP_M:
            return None
    return claim


class _CurvedSummitVeto(Exception):
    """A cone candidate whose fitted apex the measured surface
    contradicts (see the section-ness constants): carries the
    candidate's claim so the curved pass can set those cells
    aside and re-derive its seed components without it."""

    def __init__(self, claim: np.ndarray):
        super().__init__("curved summit veto")
        self.claim = claim


def _lab_curved_pass(
    planes: list[tuple[float, float, float]],
    discovered: list[dict[str, Any]],
    labels: np.ndarray,
    best: np.ndarray,
    masks: list[np.ndarray | None],
    grid: _DsmGrid,
    points: np.ndarray,
) -> tuple[
    list[tuple[float, float, float]],
    list[dict[str, Any]],
    np.ndarray,
    np.ndarray,
    list[np.ndarray | None],
    dict[int, dict[str, Any]],
]:
    """Phase 5d curved pass: after the boundary pass, seed from
    the components still unexplained at the discovery seed
    tolerance and test each (largest first) against the cone and
    cylinder families. An accepted surface is appended exactly
    like a discovered plane — (pseudo-plane, competition mask,
    descriptor) — except its labelling residual is the surface's
    own (the returned curved map, keyed by plane index, is how
    every downstream residual read knows). Mirrors the other
    stages' loop shape: one acceptance per pass, relabel, repeat,
    at most _LAB_CURVED_MAX_ACCEPTED per house.

    Seeding differs from the plane stages in one principled way:
    a seed cell must carry fit-pool points (grid.counts > 0). A
    surface fit is a claim about points; the DSM's interpolated
    cells (nearest-measured fills, up to 1.5 m away) carry no
    evidence of their own, and left in the seed they bridge
    separate unexplained areas — a turret, a valley band, an
    eave-margin strip the outline overhangs — into one giant
    component whose point pool no single surface explains
    (measured on Miramar: a 33 m^2 bridged component). The claim
    and judging still read the full DSM grid; only the seed is
    restricted to evidenced cells.

    A summit-vetoed cone (see _lab_judge_curved) has its claim
    set aside — the cells leave the seed — and the component
    derivation runs again without them: a saddle mirage can
    bridge a real section's unexplained cells into its own
    component, and only removing the mirage's territory lets
    the section be fitted on a pool of its own. Each veto
    removes at least the discovery minimum area from the seed,
    so the loop still terminates."""
    from scipy import ndimage
    from shapely.geometry import box
    from shapely.ops import unary_union

    planes = list(planes)
    discovered = list(discovered)
    masks = list(masks)
    labels = labels.copy()
    best = best.copy()
    curved: dict[int, dict[str, Any]] = {}
    structure = np.ones((3, 3), dtype=int)
    ix, iy, ok = grid.point_cell
    point_flat = np.where(ok, iy * grid.nx + ix, -1)
    accepted = 0
    vetoed = np.zeros(labels.shape, dtype=bool)
    while accepted < _LAB_CURVED_MAX_ACCEPTED:
        seed = (
            grid.inside
            & (labels >= 0)
            & (best > _LAB_CURVED_SEED_TOL_M)
            & (grid.counts > 0)
            & ~vetoed
        )
        if not seed.any():
            break
        comps, n = ndimage.label(seed, structure=structure)
        sizes = (
            ndimage.sum(seed, comps, index=np.arange(1, n + 1))
            * grid.cell**2
        )
        first_cell = np.full(n, np.inf)
        flat_idx = np.arange(comps.size)
        for idx in range(n):
            cells = flat_idx[comps.ravel() == idx + 1]
            if len(cells):
                first_cell[idx] = cells.min()
        order = sorted(range(n), key=lambda i: (-sizes[i], first_cell[i]))
        progressed = False
        for comp_idx in order:
            if float(sizes[comp_idx]) < _LAB_DISC_MIN_AREA_M2:
                break
            comp = comps == (comp_idx + 1)
            pool_cells = (
                ndimage.binary_dilation(comp, structure=structure, iterations=2)
                & grid.inside
            )
            cell_ids = set(np.where(pool_cells.ravel())[0].tolist())
            sel = np.array([f in cell_ids for f in point_flat])
            pool = points[sel & (point_flat >= 0)]
            if len(pool) < _LAB_CURVED_MIN_INLIERS:
                continue
            # Judge each distinct hypothesis in turn: a component
            # can hold both a tangent-patch mirage and the real
            # section, and only the judge can tell them apart.
            surf: dict[str, Any] | None = None
            claim: np.ndarray | None = None
            hypotheses = _lab_fit_cone_candidates(pool, grid, pool_cells)
            cylinder = _lab_fit_cylinder(pool)
            if cylinder is not None:
                hypotheses.append(cylinder)
            veto_hit = False
            for cand in hypotheses:
                try:
                    judged_claim = _lab_judge_curved(
                        cand, pool, grid, pool_cells, best
                    )
                except _CurvedSummitVeto as veto:
                    # The mirage's claim leaves the seed and the
                    # components are re-derived without it (see
                    # the docstring): nothing else on this
                    # component is judged this round.
                    vetoed |= veto.claim
                    veto_hit = True
                    break
                if judged_claim is not None:
                    surf, claim = cand, judged_claim
                    break
            if veto_hit:
                progressed = True
                break
            if surf is None or claim is None:
                continue
            # The pseudo-plane: tangent to the surface at the
            # claim's centroid. It is what plane-shaped consumers
            # (serialization, pitch/azimuth fields, the converter)
            # hold; the labelling never judges it.
            xs_g, ys_g = grid.centres()
            cen_x = float(xs_g[claim].mean())
            cen_y = float(ys_g[claim].mean())
            ga, gb = _curved_surface_grad(surf, cen_x, cen_y)
            cen_z = float(_curved_surface_z(surf, cen_x, cen_y))
            pseudo = (ga, gb, cen_z - ga * cen_x - gb * cen_y)
            pitch = math.degrees(math.atan(math.hypot(ga, gb)))
            ys_c, xs_c = np.where(claim)
            region = unary_union([
                box(
                    grid.x0 + gx * grid.cell,
                    grid.y0 + gy * grid.cell,
                    grid.x0 + (gx + 1) * grid.cell,
                    grid.y0 + (gy + 1) * grid.cell,
                )
                for gy, gx in zip(ys_c, xs_c)
            ])
            index = len(planes)
            planes.append(pseudo)
            masks.append(
                ndimage.binary_dilation(claim, structure=structure)
                & grid.inside
            )
            discovered.append({
                "plane": pseudo,
                "pitch_degrees": pitch,
                "point_count": int(surf["point_count"]),
                "fit_rmse_m": float(surf["fit_rmse_m"]),
                "region": region,
                "curved": surf,
                "_claim_rc": (ys_c, xs_c),
            })
            curved[index] = surf
            labels, best = _lab_label_grid(planes, grid, masks, curved)
            accepted += 1
            progressed = True
            break
        if not progressed:
            break
    return planes, discovered, labels, best, masks, curved


def _curved_region_true_area_sqft(
    region: Any, surf: dict[str, Any], cell_m: float
) -> float:
    """A curved facet's TRUE surface area: the integral of
    sqrt(1 + |grad z|^2) over its region, sampled on a half-cell
    grid (the region is small; the sampling error is far below
    the measurement noise). For a cone the factor is constant, so
    this is exactly plan area x sqrt(1 + slope^2) up to the
    sampling of the region's edge."""
    if region is None or region.is_empty:
        return 0.0
    step = max(cell_m / 2.0, 0.05)
    minx, miny, maxx, maxy = region.bounds
    xs = np.arange(minx + step / 2.0, maxx, step)
    ys = np.arange(miny + step / 2.0, maxy, step)
    if len(xs) == 0 or len(ys) == 0:
        rep = region.representative_point()
        factor = float(_curved_surface_factor(surf, rep.x, rep.y))
        return region.area * factor * _SQFT_PER_SQM
    gx, gy = np.meshgrid(xs, ys)
    flat_x, flat_y = gx.ravel(), gy.ravel()
    try:
        import shapely

        inside = shapely.contains(region, flat_x, flat_y)
    except Exception:  # noqa: BLE001 — older shapely: point loop
        inside = np.array(
            [region.contains(Point(x, y)) for x, y in zip(flat_x, flat_y)]
        )
    if not inside.any():
        rep = region.representative_point()
        factor = float(_curved_surface_factor(surf, rep.x, rep.y))
        return region.area * factor * _SQFT_PER_SQM
    factors = _curved_surface_factor(surf, flat_x[inside], flat_y[inside])
    return float(step * step * float(factors.sum()) * _SQFT_PER_SQM)


def _lab_apply_cone_rims(
    regions: list[Any],
    discovered: list[dict[str, Any]],
    n_fitted: int,
    outline: Polygon,
    grid: _DsmGrid,
) -> list[Any]:
    """Redraw each accepted cone facet's rim onto its fitted
    circle, on the tiling itself (so every neighbour moves
    complementarily and the tiling stays exact).

    The polygonized region's outer boundary is a raster staircase
    around the true rim. Within a band of +/- _LAB_CURVED_RIM_BAND_M
    around the rim radius — restricted to the claim's angular
    span, so only the arc the evidence supports is redrawn —
    territory is reassigned by the fitted circle: inside the disc
    belongs to the cone, outside it to whichever neighbour shares
    the longest border with each outside piece (the codebase's
    remainder rule). The disc is a 64-gon: at turret radii its
    chords run ~0.3 m with a sagitta of millimetres — the drawing
    reads as a smooth arc, every vertex sits on the circle within
    the chord error, and the chords stay above the surgery's
    micro-segment contraction. The fitted rim radius (robust
    per-direction outer claim radius + half a cell) is recorded
    on the surface descriptor for the surgery's rim
    protections."""
    from shapely.geometry import Point as _Point
    from shapely.ops import unary_union

    regions = list(regions)
    xs_g, ys_g = grid.centres()
    for di, desc in enumerate(discovered):
        surf = desc.get("curved")
        claim_rc = desc.get("_claim_rc")
        if not surf or surf.get("kind") != "cone" or claim_rc is None:
            continue
        index = n_fitted + di
        region = regions[index]
        if region is None or region.is_empty:
            continue
        ys_c, xs_c = claim_rc
        px = xs_g[ys_c, xs_c]
        py = ys_g[ys_c, xs_c]
        cx, cy = surf["centre"]
        radii = np.hypot(px - cx, py - cy)
        angles = np.arctan2(py - cy, px - cx)
        # Robust rim radius: the outermost claim radius per
        # 15-degree direction bin, median across bins, plus half
        # a cell. A single far claim cell — where a neighbouring
        # plane crosses the cone's extension and also fits within
        # tolerance — must not drag the drawn arc off the
        # surface's true edge (Miramar: the z-profile steps down
        # at r ~3.25 m while one crossing cell sits at 3.8 m).
        bins = np.floor(
            (angles + math.pi) / math.radians(15.0)
        ).astype(int) % 24
        outer = np.full(24, -np.inf)
        np.maximum.at(outer, bins, radii)
        seen = outer[np.isfinite(outer)]
        if len(seen) >= 3:
            rim = float(np.median(seen)) + 0.5 * grid.cell
        else:
            rim = float(radii.max()) + 0.5 * grid.cell
        mean_dir = math.atan2(
            float(np.sin(angles).mean()), float(np.cos(angles).mean())
        )
        rel = (angles - mean_dir + math.pi) % (2.0 * math.pi) - math.pi
        pad = math.atan2(0.5 * grid.cell, max(rim, 0.5)) + 0.02
        a0 = mean_dir + float(rel.min()) - pad
        a1 = mean_dir + float(rel.max()) + pad
        surf["rim_radius_m"] = rim
        band_r = _LAB_CURVED_RIM_BAND_M
        disc = _Point(cx, cy).buffer(rim, resolution=16)
        outer = _Point(cx, cy).buffer(rim + band_r, resolution=16)
        inner = _Point(cx, cy).buffer(max(rim - band_r, 0.05), resolution=16)
        steps = max(2, int(math.ceil((a1 - a0) / math.radians(5.0))))
        fan = [(cx, cy)] + [
            (
                cx + (rim + band_r) * math.cos(a0 + (a1 - a0) * k / steps),
                cy + (rim + band_r) * math.sin(a0 + (a1 - a0) * k / steps),
            )
            for k in range(steps + 1)
        ]
        band = (
            outer.difference(inner)
            .intersection(Polygon(fan))
            .intersection(outline)
        )
        if band.is_empty or band.area <= 1e-9:
            continue
        inside_disc = disc.intersection(band)
        outside = band.difference(disc)
        adjusted = [
            r.difference(band)
            if r is not None and not r.is_empty
            else r
            for r in regions
        ]
        if adjusted[index].is_empty:
            adjusted[index] = inside_disc
        elif not inside_disc.is_empty:
            adjusted[index] = unary_union([adjusted[index], inside_disc])
        for piece in _polygon_parts(outside):
            best_k, best_key = -1, None
            for k, orig in enumerate(regions):
                if k == index or orig is None or orig.is_empty:
                    continue
                shared = orig.boundary.intersection(piece.boundary).length
                key = (shared, -orig.distance(piece))
                if best_key is None or key > best_key:
                    best_k, best_key = k, key
            if best_k < 0:
                adjusted[index] = unary_union([adjusted[index], piece])
            elif adjusted[best_k].is_empty:
                adjusted[best_k] = piece
            else:
                adjusted[best_k] = unary_union([adjusted[best_k], piece])
        regions = adjusted
    return regions


def _lab_evidence_masks(
    labels: np.ndarray,
    best: np.ndarray,
    grid: _DsmGrid,
    masks: list[np.ndarray | None],
) -> list[np.ndarray | None]:
    """Competition masks for every plane: a plane may only claim
    territory near its own point evidence (cells it wins with a
    residual <= _LAB_EVIDENCE_RESID_M, dilated by three cells).
    Without this, a plane extended across the map wins strips where
    its height merely coincides with another surface (Phase 3's type
    case: a flat patio plane claiming the eave strip whose edge
    height matches it). Discovered planes keep their tighter
    component masks; a plane with no evidence cells stays unmasked."""
    from scipy import ndimage

    out: list[np.ndarray | None] = []
    for i in range(len(masks)):
        if masks[i] is not None:
            out.append(masks[i])
            continue
        ev = (labels == i) & (best <= _LAB_EVIDENCE_RESID_M)
        if ev.any():
            out.append(
                ndimage.binary_dilation(
                    ev,
                    structure=np.ones((3, 3), int),
                    iterations=_LAB_EVIDENCE_DILATE_CELLS,
                )
                & grid.inside
            )
        else:
            out.append(None)
    return out


def _lab_smooth_labels(
    planes: list[tuple[float, float, float]],
    labels: np.ndarray,
    grid: _DsmGrid,
    masks: list[np.ndarray | None] | None = None,
    curved: dict[int, dict[str, Any]] | None = None,
) -> np.ndarray:
    """One Potts-style smoothing round: each cell's cost becomes its
    plane residual plus _LAB_POTTS_LAMBDA times the fraction of its
    8 neighbours carrying a different label, and the cell is
    relabelled by the new argmin. Cells where the point-cloud
    evidence is strong keep their label (a 0.05 m prior cannot
    override a real residual gap); cells in noisy tie zones settle
    onto the locally dominant plane, which removes isolated flips
    and straightens seams before polygonizing."""
    resid = _lab_resid_stack(planes, grid, masks, curved)
    padded = np.pad(labels, 1, constant_values=-2)
    disagree = np.zeros_like(resid)
    for i in range(len(planes)):
        neigh = np.stack([
            padded[dy:dy + labels.shape[0], dx:dx + labels.shape[1]]
            for dy in (0, 1, 2)
            for dx in (0, 1, 2)
            if not (dy == 1 and dx == 1)
        ])
        disagree[i] = np.mean((neigh != i) & (neigh >= 0), axis=0)
    cost = resid + _LAB_POTTS_LAMBDA * disagree
    choice = np.argmin(cost, axis=0)
    out = labels.copy()
    valid = grid.inside & (labels >= 0)
    out[valid] = choice[valid]
    return out


def _lab_fallback_grid(
    prior_regions: list[Polygon], grid: _DsmGrid
) -> np.ndarray:
    """Rasterize the prior (hull partition) tiling onto the grid —
    only used for cells the DSM cannot speak for."""
    out = np.full(grid.z.shape, -1, dtype=int)
    xs, ys = grid.centres()
    for gy in range(grid.ny):
        for gx in range(grid.nx):
            if not grid.inside[gy, gx]:
                continue
            pt = Point(xs[gy, gx], ys[gy, gx])
            for i, geom in enumerate(prior_regions):
                if (
                    geom is not None
                    and not geom.is_empty
                    and geom.covers(pt)
                ):
                    out[gy, gx] = i
                    break
    return out


def _lab_cleanup_labels(
    labels: np.ndarray,
    planes: list[tuple[float, float, float]],
    grid: _DsmGrid,
    fallback_labels: np.ndarray,
    masks: list[np.ndarray | None] | None = None,
    curved: dict[int, dict[str, Any]] | None = None,
) -> np.ndarray:
    """Deterministic label hygiene (Phase 3's, unchanged): fill
    unfilled cells from the prior tiling (or the nearest label),
    flip isolated cells (two passes, so noisy boundaries settle),
    and dissolve small components into their best neighbouring
    label: any component under _LAB_SLIVER_COMPONENT_M2, and any
    non-core component under the discovery minimum area (a facet's
    largest component is its core and is never dissolved here — the
    facet-death rule judges it later). Masked facets never receive
    cells outside their mask."""
    from scipy import ndimage
    from scipy.spatial import cKDTree

    labels = labels.copy()
    inside = grid.inside
    missing = inside & (labels < 0)
    if missing.any():
        labels[missing] = fallback_labels[missing]
        still = np.argwhere(inside & (labels < 0))
        if len(still):
            known = np.argwhere(inside & (labels >= 0))
            tree = cKDTree(known[:, ::-1].astype(float))
            _d, near = tree.query(still[:, ::-1].astype(float), k=1)
            for row, n in zip(still, near):
                src = known[n]
                labels[row[0], row[1]] = labels[src[0], src[1]]
    stack = _lab_resid_stack(planes, grid, masks, curved)
    resid = {i: stack[i] for i in range(len(planes))}
    # Isolated-cell flip: at least 6 of 8 neighbours share one other
    # label and that label's residual is nearly as good here.
    for _pass in range(2):
        padded = np.pad(labels, 1, constant_values=-2)
        own = labels.copy()
        for gy in range(labels.shape[0]):
            for gx in range(labels.shape[1]):
                if not inside[gy, gx] or own[gy, gx] < 0:
                    continue
                neigh = np.delete(padded[gy:gy + 3, gx:gx + 3].ravel(), 4)
                neigh = neigh[neigh >= 0]
                others = neigh[neigh != own[gy, gx]]
                if len(others) >= 6 and len(set(others.tolist())) == 1:
                    cand = int(others[0])
                    if resid[cand][gy, gx] <= resid[own[gy, gx]][gy, gx] + 0.05:
                        labels[gy, gx] = cand
    # Dissolve small components.
    structure = np.ones((3, 3), dtype=int)
    for li in range(len(planes)):
        mask = labels == li
        if not mask.any():
            continue
        comps, n = ndimage.label(mask, structure=structure)
        sizes = (
            ndimage.sum(mask, comps, index=np.arange(1, n + 1))
            * grid.cell**2
        )
        core = int(np.argmax(sizes)) + 1 if n else -1
        for comp in range(1, n + 1):
            cells = comps == comp
            area_m2 = float(sizes[comp - 1])
            if area_m2 >= _LAB_DISC_MIN_AREA_M2 or (
                comp == core and area_m2 >= _LAB_SLIVER_COMPONENT_M2
            ):
                continue
            dilated = ndimage.binary_dilation(cells, structure=structure)
            ring = labels[dilated & ~cells & inside]
            ring = ring[ring >= 0]
            if len(ring) == 0:
                continue
            cands_all = [int(v) for v in set(ring.tolist()) if v != li]
            if not cands_all:
                continue
            # Crease evidence overrides the size rule: a small
            # component its own plane explains well and every
            # neighbour explains badly is a real facet territory
            # bounded by a crease (a same-plane section across a
            # cross-gable, a small hip triangle), not noise — the
            # Ave148/Hialeah839 small facets died exactly here.
            own_mean = float(np.mean(resid[li][cells]))
            best_neighbour = min(
                float(np.mean(resid[cand][cells])) for cand in cands_all
            )
            if own_mean <= 0.06 and best_neighbour >= own_mean + 0.10:
                continue
            ys_c, xs_c = np.where(cells)
            for gy, gx in zip(ys_c, xs_c):
                labels[gy, gx] = min(
                    cands_all, key=lambda cand: resid[cand][gy, gx]
                )
    return labels


def _lab_polygonize(
    labels: np.ndarray, grid: _DsmGrid, outline: Polygon, n_planes: int
) -> list[Any]:
    """Per-plane region = union of its cells' squares, clipped to
    the outline (so the regions tile the outline exactly)."""
    from shapely.geometry import box
    from shapely.ops import unary_union

    regions: list[Polygon] = []
    for li in range(n_planes):
        ys_c, xs_c = np.where(labels == li)
        if len(ys_c) == 0:
            regions.append(Polygon())
            continue
        squares = [
            box(
                grid.x0 + gx * grid.cell,
                grid.y0 + gy * grid.cell,
                grid.x0 + (gx + 1) * grid.cell,
                grid.y0 + (gy + 1) * grid.cell,
            )
            for gy, gx in zip(ys_c, xs_c)
        ]
        region = unary_union(squares).intersection(outline)
        regions.append(region)
    return regions


def _exact_plane_groups(
    plane_models: list[tuple[float, float, float]],
) -> list[list[int]]:
    """Group facet indices carrying the identical fitted plane
    (RANSAC fragments of one physical face). Identical planes are
    indistinguishable to a residual labelling — their cells would
    all land on the first — so they label as one group and split
    the group's region afterwards. Greedy first-match, the Phase 1
    prototype's criterion (coefficients equal within 1e-9)."""
    groups: list[list[int]] = []
    representatives: list[tuple[float, float, float]] = []
    for index, plane in enumerate(plane_models):
        match = None
        for gi, rep in enumerate(representatives):
            if (
                abs(rep[0] - plane[0]) < 1e-9
                and abs(rep[1] - plane[1]) < 1e-9
                and abs(rep[2] - plane[2]) < 1e-9
            ):
                match = gi
                break
        if match is None:
            representatives.append(plane)
            groups.append([index])
        else:
            groups[match].append(index)
    return groups


def _lab_complete_labels(labels: np.ndarray, grid: _DsmGrid) -> np.ndarray:
    """Fill any still-unlabelled participating cell from its nearest
    labelled cell. Rim cells the DSM cannot speak for (no measured
    or filled height — the scan stops at the wall) and whose centres
    fall outside the outline defeat both the residual labelling and
    the centre-based fallback grid; left unlabelled, their squares
    leave sub-cell gaps along the perimeter, the regions no longer
    tile the outline, and the surgery's face recovery meets faces
    no region owns (its unowned_face veto). Completion is purely
    geometric — a rim cell joins its nearest labelled neighbour,
    exactly what any exact tiling does with such slivers — and it
    runs after cleanup, so it cannot affect discovery, smoothing,
    or facet survival."""
    from scipy import ndimage

    missing = grid.inside & (labels < 0)
    if not missing.any() or not (labels >= 0).any():
        return labels
    out = labels.copy()
    _, indices = ndimage.distance_transform_edt(
        out < 0, return_indices=True
    )
    rows, cols = np.where(missing)
    out[rows, cols] = out[indices[0][rows, cols], indices[1][rows, cols]]
    return out


def _lab_phantom_facets(
    regions: list[Polygon],
    planes_all: list[tuple[float, float, float]],
    discovered: list[dict[str, Any]],
    n_groups: int,
    points: np.ndarray | None,
) -> list[int]:
    """Drawing-admission audit for discovered facets: the indices
    (in planes_all space) of discovered facets whose drawn region
    the point cloud does not support as a surface of their own.

    A facet earns its lines by being the best explanation for the
    measured points inside its region. A discovered facet whose
    own plane wins only a minority of its region's points — while
    the region is mostly explained by the surviving planes — is a
    phantom: discovery fitted the plane to a sparse component, but
    the labelling then handed it territory (through evidence-mask
    gaps in the planes that truly own it) where no seam exists, so
    every border it draws is an invented line. 2602 W 71st Pl's
    east "lower-pitch section" is the type specimen: 89 measured
    points inside its region, 19% best explained by its own plane,
    58% by the cross-gable's south face it was carved from, 97%
    explained overall — its two long borders crossed that face as
    a fan of diagonals no aerial shows.

    The verdict is deliberately asymmetric. A facet whose region
    is largely UNexplained keeps its lines (it may be a real
    surface the other planes cannot express), a curved facet is
    never judged (its pseudo-plane is not its surface), and a
    region with too few measured points earns no verdict at all.
    Production facets are never audited — a fitted facet the
    cloud assigns no territory fails the whole attempt instead
    (see _dsm_labelling_tiling's facet-death rule). Dissolving a
    phantom reuses the facet-death remap: its cells go to the
    surviving plane that best explains each one, so the territory
    returns to its true owners along their own intersection
    lines, and the area accounting never sees the phantom (its
    region is never debited from the facets that lent it)."""
    if points is None or len(planes_all) <= n_groups:
        return []
    pts = np.asarray(points, dtype=float)
    if pts.ndim != 2 or len(pts) < _LAB_PHANTOM_MIN_POINTS:
        return []
    resid = np.vstack([
        np.abs(pts[:, 2] - (a * pts[:, 0] + b * pts[:, 1] + c))
        for a, b, c in planes_all
    ])
    best = np.argmin(resid, axis=0)
    explained = resid[best, np.arange(len(pts))] <= _LAB_EVIDENCE_RESID_M
    phantom: list[int] = []
    for k in range(n_groups, len(planes_all)):
        if discovered[k - n_groups].get("curved"):
            continue
        region = regions[k]
        if region.is_empty:
            continue
        inside = contains_xy(region, pts[:, 0], pts[:, 1])
        n = int(inside.sum())
        if n < _LAB_PHANTOM_MIN_POINTS:
            continue
        own = best[inside]
        expl = explained[inside]
        self_share = float(np.mean((own == k) & expl))
        explained_share = float(np.mean(expl))
        if (
            self_share < _LAB_PHANTOM_MAX_SELF_SHARE
            and explained_share >= _LAB_PHANTOM_MIN_EXPLAINED_SHARE
        ):
            phantom.append(k)
    return phantom


def _dsm_labelling_tiling(
    fitted_polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    facet_areas_sqft: list[float],
    points: np.ndarray,
    outline: Polygon,
    prior_partition: list[Polygon],
    max_discovered: int | None = None,
    strip: Polygon | None = None,
) -> dict[str, Any] | None:
    """The Phase 4 tiling: DSM-residual labelling + bounded
    discovery over the fitted planes, as validated in Phase 3.
    Returns the extended facet geometry — regions aligned with
    `plane_models` plus one entry per discovered plane, the
    extended planes/pitches, the plane-based areas with discovery
    transfers applied, and the discovered facets' descriptors — or
    None when the labelling cannot be trusted for this house (a
    production facet's label died: the fitter measured a face the
    point cloud assigns almost no territory, a contradiction this
    path must not silently resolve by erasing a measured facet).
    Any exception is the caller's signal to fall back as well."""
    from shapely.ops import unary_union

    groups = _exact_plane_groups(plane_models)
    group_planes = [plane_models[g[0]] for g in groups]
    group_prior: list[Polygon] = []
    for g in groups:
        members = [
            prior_partition[i]
            for i in g
            if not prior_partition[i].is_empty
        ]
        group_prior.append(
            unary_union(members) if members else Polygon()
        )

    grid = _DsmGrid(points, outline)
    labels, best = _lab_label_grid(group_planes, grid)
    planes_all, discovered, labels, best, masks = _lab_discover_planes(
        group_planes, grid, points, labels, best
    )
    # Phase 5c fitter-stage passes: split the components discovery
    # refused into their real faces, then look for boundary faces
    # (hip triangles) hiding under the seeding tolerance. Both
    # append (plane, mask, descriptor) on discovery's terms, so
    # everything downstream treats their facets as discovered.
    n_discovery = len(discovered)
    planes_all, discovered, labels, best, masks = _lab_split_planes(
        planes_all, discovered, labels, best, masks, grid, points
    )
    n_split = len(discovered) - n_discovery
    planes_all, discovered, labels, best, masks = _lab_boundary_planes(
        planes_all, discovered, labels, best, masks, grid, points
    )
    n_boundary = len(discovered) - n_discovery - n_split
    # Phase 5d curved pass: sections no plane can express (a
    # turret's cone, a barrel vault) fitted as surfaces over the
    # still-unexplained components. Appended last, so arbitration
    # truncation withdraws a curved facet before any Phase 5c
    # admission, and the ladder can still try every suffix down to
    # the Phase 4 set.
    planes_all, discovered, labels, best, masks, curved_map = (
        _lab_curved_pass(
            planes_all, discovered, labels, best, masks, grid, points
        )
    )
    n_curved = len(discovered) - n_discovery - n_split - n_boundary
    if max_discovered is not None and len(discovered) > max_discovered:
        # Facet-admission arbitration (see _labelled_drawing_attempt):
        # rebuild the tiling as if the most recently accepted
        # discovered facets had never been admitted. Their planes,
        # competition masks and descriptors are dropped and the
        # label grid is recomputed from the surviving planes, so
        # the evidence masks below derive exactly as they would
        # have had the stages stopped at that facet. Discovery's
        # facets are never dropped here (the caller floors the
        # ladder at the discovery count) — only the Phase 5c
        # split/boundary admissions are arbitrated.
        keep = len(groups) + max_discovered
        planes_all = planes_all[:keep]
        discovered = discovered[:max_discovered]
        masks = masks[:keep]
        # Relabel WITH the surviving stage masks: the stages'
        # returned grid is itself a masked relabel over the full
        # plane set, so this reproduces — bit for bit — the state
        # the pipeline would have reached had the stages stopped
        # at the kept facet.
        labels, best = _lab_label_grid(planes_all, grid, masks)
        n_split = min(n_split, max(0, max_discovered - n_discovery))
        n_boundary = max(0, max_discovered - n_discovery - n_split)
        # A truncated curved facet is simply gone (it sits last in
        # the discovered order); a surviving one keeps its surface.
        curved_map = {
            i: surf for i, surf in curved_map.items() if i < keep
        }
        n_curved = len(discovered) - n_discovery - n_split - n_boundary
    masks = _lab_evidence_masks(labels, best, grid, masks)
    labels, best = _lab_label_grid(planes_all, grid, masks, curved_map)
    labels = _lab_smooth_labels(planes_all, labels, grid, masks, curved_map)
    fallback = _lab_fallback_grid(group_prior, grid)
    labels = _lab_cleanup_labels(
        labels, planes_all, grid, fallback, masks, curved_map
    )
    regions = _lab_polygonize(
        _lab_complete_labels(labels, grid), grid, outline, len(planes_all)
    )

    n_groups = len(groups)
    # Facet death: a label owning less than _LAB_DEAD_FACET_AREA_M2
    # of the outline is not a facet. A dead PRODUCTION group fails
    # the whole attempt (see the docstring); a dead discovered plane
    # is simply dropped, its cells remapped to the best surviving
    # plane exactly as Phase 3 remapped them.
    for k in range(n_groups):
        if regions[k].area < _LAB_DEAD_FACET_AREA_M2:
            return None
    dead = [
        k
        for k in range(n_groups, len(planes_all))
        if regions[k].area < _LAB_DEAD_FACET_AREA_M2
    ]
    # Drawing admission: a discovered facet can also die by
    # evidence — its region is real territory, but the point cloud
    # inside it belongs to other planes (see _lab_phantom_facets).
    # It dissolves through the same remap as an area-dead facet:
    # its cells go to the surviving plane that best explains each
    # one, its borders vanish, and the area accounting below never
    # debits its territory from the facets that truly own it.
    phantom = _lab_phantom_facets(
        regions, planes_all, discovered, n_groups, points
    )
    if phantom:
        dead = sorted(set(dead) | set(phantom))
    if dead:
        survivors = [k for k in range(len(planes_all)) if k not in dead]
        # A phantom facet dissolves into its tiling neighbours by
        # pure residual, not by the evidence masks the label remap
        # below otherwise honours: a mask gap is how the phantom
        # won its territory in the first place, and remapping by
        # mask would hand its far cells to whichever neighbour's
        # mask happens to cover them — drawing a new invented
        # border (at 2602 the dissolved facet's south cells went
        # to the north face, and the "ridge" between them dove
        # diagonally across the bump). Pure residual over the
        # neighbours puts the new border where the measured
        # surface actually crosses from one plane to the other.
        phantom_neighbours: dict[int, list[int]] = {}
        for k in phantom:
            neighbours = [
                s
                for s in survivors
                if regions[k].boundary.intersection(
                    regions[s].boundary
                ).length
                > 1e-9
            ]
            phantom_neighbours[k] = neighbours or survivors
        xs_g, ys_g = grid.centres()
        remapped = labels.copy()
        for k in dead:
            ys_c, xs_c = np.where(labels == k)
            for gy, gx in zip(ys_c, xs_c):
                def death_resid(s: int) -> float:
                    if k in phantom_neighbours:
                        if s not in phantom_neighbours[k]:
                            return math.inf
                    elif masks[s] is not None and not masks[s][gy, gx]:
                        return math.inf
                    if not np.isfinite(grid.z[gy, gx]):
                        return 0.0
                    if s in curved_map:
                        return abs(
                            float(
                                _curved_surface_z(
                                    curved_map[s],
                                    xs_g[gy, gx],
                                    ys_g[gy, gx],
                                )
                            )
                            - grid.z[gy, gx]
                        )
                    a, b, c = planes_all[s]
                    return abs(
                        a * xs_g[gy, gx] + b * ys_g[gy, gx] + c
                        - grid.z[gy, gx]
                    )

                remapped[gy, gx] = min(survivors, key=death_resid)
        new_index = {old: k for k, old in enumerate(survivors)}
        labels_final = np.full(labels.shape, -1, dtype=int)
        for gy in range(labels.shape[0]):
            for gx in range(labels.shape[1]):
                v = remapped[gy, gx]
                if v in new_index:
                    labels_final[gy, gx] = new_index[v]
        planes_all = [planes_all[s] for s in survivors]
        discovered = [
            discovered[s - n_groups]
            for s in survivors
            if s >= n_groups
        ]
        curved_map = {
            new_index[s]: surf
            for s, surf in curved_map.items()
            if s in new_index
        }
        regions = _lab_polygonize(
            _lab_complete_labels(labels_final, grid),
            grid,
            outline,
            len(planes_all),
        )
        for k in range(n_groups):
            if regions[k].area < _LAB_DEAD_FACET_AREA_M2:
                return None

    group_regions = regions[:n_groups]
    disc_regions = regions[n_groups:]

    # Expand identical-plane groups back to their member facets: the
    # members split the group's region through the hull partition
    # (their seams are pitch changes on one physical plane — the
    # hull traces there are what production ships today).
    raw_regions: list[Polygon] = [Polygon()] * len(fitted_polygons)
    for g, group_region in zip(groups, group_regions):
        if len(g) == 1:
            raw_regions[g[0]] = group_region
        else:
            sub = _partition_facets_to_outline(
                [fitted_polygons[i] for i in g], group_region
            )
            # The hull partition's own gap handling can drop a
            # disjoint piece of the group region (its largest-part
            # reduction): territory the labelling assigned to this
            # plane but no member's hull reaches. The labelled
            # tiling must stay exact, so any uncovered remainder
            # goes to the member sharing its longest border (the
            # nearest member when it touches none).
            covered = unary_union([s for s in sub if not s.is_empty])
            gap = group_region.difference(covered)
            if not gap.is_empty and gap.area > 1e-9:
                for piece in _polygon_parts(gap):
                    best_i, best_key = 0, None
                    for k, region in enumerate(sub):
                        if region.is_empty:
                            key = (0.0, -1e18)
                        else:
                            shared = region.boundary.intersection(
                                piece.boundary
                            ).length
                            key = (shared, -region.distance(piece))
                        if best_key is None or key > best_key:
                            best_i, best_key = k, key
                    sub[best_i] = unary_union([sub[best_i], piece])
            for i, region in zip(g, sub):
                raw_regions[i] = region
    regions_ext = raw_regions + disc_regions
    # Phase 5d: redraw accepted cones' rims onto their fitted
    # circles, on the tiling (neighbours move complementarily).
    regions_ext = _lab_apply_cone_rims(
        regions_ext, discovered, len(fitted_polygons), outline, grid
    )
    for desc in discovered:
        desc.pop("_claim_rc", None)
    planes_ext = list(plane_models) + [d["plane"] for d in discovered]
    pitches_ext = list(pitches) + [
        d["pitch_degrees"] for d in discovered
    ]

    # Plane-based areas with discovery transfers (see the block
    # comment): every production facet whose fitted polygon
    # overlaps a discovered facet's region is debited the overlap's
    # sloped area at ITS pitch — the territory was inside its
    # hull — and the discovered facet is credited exactly the
    # debited total, so discovery never moves the house's reported
    # area: the measurement stays the fitted facets' own, and the
    # discovered facet's area is the carved territory measured in
    # the same accounting. (Crediting the region at the discovered
    # plane's own pitch instead would let the pitch-factor spread
    # between the two planes drift the total by fractions of a
    # percent for no measured reason.) A region overlapping no
    # fitted polygon at all — territory no hull ever claimed — is
    # credited at its own pitch: there is nothing to debit.
    areas_ext = list(facet_areas_sqft)
    ext_disc_regions = regions_ext[len(fitted_polygons):]
    for desc, region in zip(discovered, ext_disc_regions):
        if desc.get("curved"):
            # Phase 5d: the curved facet is credited its TRUE
            # surface area (integrated over its region), and the
            # plane-scheme debits — the overlaps measured at each
            # source facet's pitch, exactly as for a discovery —
            # are scaled so they sum to that credit. The bookkeeping
            # stays total-preserving (the house's reported area
            # moves only by the difference between the curved
            # surface's true area and the flat accounting of the
            # same territory, which is the measurement the surface
            # fit exists to make), and a region overlapping no
            # fitted polygon is credited its true area outright,
            # mirroring the discovery fallback.
            true_area = _curved_region_true_area_sqft(
                region, desc["curved"], grid.cell
            )
            debits: list[tuple[int, float]] = []
            debited = 0.0
            for i, fitted in enumerate(fitted_polygons):
                if fitted.is_empty or region.is_empty:
                    continue
                overlap = region.intersection(fitted).area
                if overlap > 1e-9:
                    cos_i = max(math.cos(math.radians(pitches[i])), 1e-6)
                    debit = overlap / cos_i * _SQFT_PER_SQM
                    debits.append((i, debit))
                    debited += debit
            if debited > 0:
                scale = true_area / debited
                for i, debit in debits:
                    areas_ext[i] -= debit * scale
            desc["area_sqft"] = true_area
            # The true-area credit covers the facet's whole region
            # (Phase 5h: including any outline-strip territory) —
            # flagged so the strip-credit pass below does not
            # count that territory a second time.
            desc["_region_fully_credited"] = True
            areas_ext.append(true_area)
            continue
        debited = 0.0
        for i, fitted in enumerate(fitted_polygons):
            if fitted.is_empty or region.is_empty:
                continue
            overlap = region.intersection(fitted).area
            if overlap > 1e-9:
                cos_i = max(math.cos(math.radians(pitches[i])), 1e-6)
                debit = overlap / cos_i * _SQFT_PER_SQM
                areas_ext[i] -= debit
                debited += debit
        if debited > 0:
            desc_area = debited
        else:
            pitch_d = desc["pitch_degrees"]
            cos_d = max(math.cos(math.radians(pitch_d)), 1e-6)
            desc_area = region.area / cos_d * _SQFT_PER_SQM
            # The whole region was credited at the facet's own
            # pitch (Phase 5h: including any outline-strip
            # territory) — flagged against double counting below.
            desc["_region_fully_credited"] = True
        desc["area_sqft"] = desc_area
        areas_ext.append(desc_area)

    # Phase 5h strip credits: when the outline was grown to the
    # point cloud's measured roof edge (see _point_cloud_outline),
    # the strip between the base outline and the grown one is roof
    # surface the fitted polygons never claimed (they were clipped
    # at the base outline). Each facet is credited the sloped area
    # of the strip territory its final region owns beyond the
    # fitted union, at its own pitch — the discovery fallback's
    # accounting for unclaimed territory, applied to the outline
    # growth. The credit measures only region territory inside
    # the strip and outside every fitted polygon, so no surface
    # is counted twice; a discovered facet whose transfer-loop
    # credit already covers its whole region (a curved facet's
    # true area, or a discovery credited at its own pitch because
    # no fitted polygon overlapped it) is skipped — flagged
    # _region_fully_credited in the loop above.
    strip_credit_total = 0.0
    if (
        strip is not None
        and not strip.is_empty
        and OUTLINE_AREA_CREDIT
    ):
        fitted_union = unary_union(
            [p for p in fitted_polygons if not p.is_empty]
        )
        for k, region in enumerate(regions_ext):
            if region.is_empty:
                continue
            if k >= len(fitted_polygons) and discovered[
                k - len(fitted_polygons)
            ].get("_region_fully_credited"):
                continue
            claim = region.intersection(strip).difference(fitted_union)
            if claim.is_empty or claim.area <= 1e-9:
                continue
            cos_k = max(
                math.cos(math.radians(pitches_ext[k])), 1e-6
            )
            credit = claim.area / cos_k * _SQFT_PER_SQM
            areas_ext[k] += credit
            strip_credit_total += credit
            if k >= len(fitted_polygons):
                discovered[k - len(fitted_polygons)]["area_sqft"] = (
                    discovered[k - len(fitted_polygons)]["area_sqft"]
                    + credit
                )
    for desc in discovered:
        desc.pop("_region_fully_credited", None)

    return {
        "regions": regions_ext,
        "planes": planes_ext,
        "pitches": pitches_ext,
        "areas_sqft": areas_ext,
        "discovered": discovered,
        "stats": {
            "cell_m": round(grid.cell, 3),
            "groups": len(groups),
            "discovered": len(discovered),
            "phantom_dissolved": len(phantom),
            "split": n_split,
            "boundary": n_boundary,
            "curved": n_curved,
            "interpolated_cells": int(
                (grid.inside & grid.interpolated).sum()
            ),
            "outline_strip_credit_sqft": round(strip_credit_total, 1),
        },
    }


def _tiling_max_overlap_sqft(regions: list[Polygon]) -> float:
    """Largest pairwise plan overlap between tiling regions, in sq ft.

    A drawing is a tiling: its regions must be disjoint. The CRM's
    drawing validator rejects any pair overlapping by more than
    0.1 sq ft, so a shipped drawing that overlaps by more is a
    measurement that can never save — Miramar's southern footprint
    shipped facet-7 entirely inside facet-1 (558.7 sq ft) with
    drawing_ready=True, because the labelled attempt's arbitration
    ranks invented adjacencies below the divergent-seam score and
    nothing checks the shipped tiling itself. Measured here, in the
    partition's own metre frame, so acceptance can refuse a tiling
    the consumer cannot use. Shared seams touch with zero area and
    never count."""
    worst = 0.0
    for i in range(len(regions)):
        if regions[i].is_empty:
            continue
        for j in range(i + 1, len(regions)):
            if regions[j].is_empty:
                continue
            overlap = regions[i].intersection(regions[j]).area
            if overlap > worst:
                worst = overlap
    return worst * _SQFT_PER_SQM


def _drawing_partition(
    fitted_polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    footprint: Polygon,
    footprint_provider: str | None,
    pitches: list[float] | None = None,
    totals_out: dict[str, float] | None = None,
    points: np.ndarray | None = None,
    facet_areas_sqft: list[float] | None = None,
    extension_out: dict[str, Any] | None = None,
    gutters_out: dict[str, Any] | None = None,
    edge_review_out: dict[str, Any] | None = None,
    exact_boundary: bool = False,
) -> tuple[list[Polygon], bool]:
    """The drawing's facet geometry: the fitted facets re-rendered as
    an exact partition of the roof outline whose shared seams are the
    fitted planes' own intersection lines (see _drawing_outline,
    _partition_facets_to_outline, _surgery_partition_boundaries).
    This is a RENDERING of the fitted facets for the sketch — the
    service's reported pitches are computed from the fitted polygons
    themselves; the reported areas derive from this partition's
    emitted rings when it covers every facet (fix (b), see
    _facets_from_local_points), with the fitted-polygon area kept
    as the diagnostic `area_sqft_fitted`. Any failure or
    sanity breach falls back to the fitted polygons unchanged, so the
    drawing can degrade to hull geometry but never break the response.

    When every facet's drawing polygon came from the partition, the
    drawing's edge totals are measured on the partition's boundary
    graph (_graph_edge_totals) and written into `totals_out` when the
    caller provides it: the totals then describe exactly the lines
    the drawing ships, classified by a chord test that depends only
    on the two planes and their seam. The gutters are measured on
    the same tiling by the same call (see
    _compute_gutters_on_tiling) and written into `gutters_out`
    when the caller provides it — the hull drawing's gutters when
    the hull ships, the labelled attempt's when it ships. When
    the partition is not fully partitioned, neither dict is
    filled: the caller falls back to the fitted hulls, whose
    shipped totals come from _compute_edge_lengths, not from here.

    The boolean reports whether EVERY facet's drawing polygon came
    from the partition (no fitted-polygon fallback anywhere): the
    response advertises it as `drawing_ready`, and the CRM converter
    trusts flagged geometry enough to skip its own snap/trim surgery,
    which would otherwise introduce micro-defects (junction spikes,
    sliver overlaps) into an already exact tiling.

    Phase 4: when the caller supplies the fit pool (`points`) and
    the fitted areas, a fully-partitioned hull drawing is upgraded
    to the DSM-residual labelling tiling (_dsm_labelling_tiling):
    territory assigned by point-cloud evidence instead of hulls,
    plus any planes bounded discovery recovered. The upgrade is
    accepted only when it too partitions every facet (including the
    discovered ones) AND its shipped-ring divergent seam is no
    worse than the hull drawing's under the same ruler — a
    per-house fallback expressed as a relative comparison, with no
    house-specific constants. Acceptance also requires the shipped
    tiling to be disjoint (see _tiling_max_overlap_sqft): the
    arbitration ranks invented adjacencies below the divergent
    score, and never runs when no Phase 5c admissions exist, so a
    core invented adjacency — one facet's region inside another's
    — would otherwise ship as a drawing the consumer's validator
    cannot save. A tiling that overlaps falls back to the hull
    drawing, and a hull drawing that overlaps is not
    drawing_ready either. Phase 5c adds facet-admission
    arbitration inside the attempt: when the full facet set
    rebuilds worse than the hull, the newest (split/boundary)
    facets are withdrawn one at a time down to the Phase 4 set
    and the best-scoring variant is what faces the comparison.
    The extended facet set's
    planes/pitches/areas and the discovered facets' descriptors
    are then written into `extension_out` for the caller to
    serialize. Houses the hull path cannot fully partition still
    engage the labelling: the direction-aware gate's veto now
    routes to a labelled attempt against the base outline under
    the same acceptance rules instead of returning early
    (benchmark audit P6 — engagement is decoupled from hull-
    partition success, since the vetoed houses are the ones whose
    missing sections only discovery can recover). A labelling
    failure on the normal path keeps the hull drawing, and on
    the veto path keeps the veto, so the response can degrade to
    Phase 2 behaviour but never below it.

    Phase 5h: when the caller supplies the fit pool, the outline
    itself is grown from the base outline to the roof edge the
    point cloud measures (see _point_cloud_outline), and both
    drawing paths tile the grown outline exactly. The strip the
    growth adds is real roof surface no fitted polygon ever
    claimed (the fitted facets were clipped at the base outline
    for roof-outline providers), so each facet is credited the
    sloped area of the strip territory its shipped region owns
    beyond the fitted union, at its own pitch — the same
    accounting the Phase 4 discovery fallback applies to
    unclaimed territory. On the labelled path the credits land
    in the tiling's areas (see _dsm_labelling_tiling); on the
    hull path they are written into `extension_out` as an
    areas-only extension (no discovered facets), the caller's
    signal to serialize the credited areas. The credits are
    gated by ROOF_OUTLINE_AREA_CREDIT (default off — the Phase 5h
    gate found the credits overshoot the pro reports' areas,
    which are footprint-plan based) so the outline policy and
    the area policy can be evaluated independently."""
    try:
        base_outline = _drawing_outline(
            footprint, fitted_polygons, footprint_provider
        )
        partition = _partition_facets_to_outline(fitted_polygons, base_outline)
        from shapely.ops import unary_union

        fitted_union = unary_union(
            [p for p in fitted_polygons if not p.is_empty]
        )
        partition_union = unary_union([p for p in partition if not p.is_empty])
        if fitted_union.area <= 0:
            return fitted_polygons, False
        # The sanity gate is DIRECTION-AWARE. The symmetric 10% test
        # it replaces vetoed the drawing whenever the partition and
        # the fitted union differed by more than a tenth in EITHER
        # direction — including the benign one: the fitter's hulls
        # under-read the outline (an eave band whose returns thin
        # out, a lower attached surface the fitter demoted), the
        # fitted facets sit INSIDE the outline, and the partition
        # tiles that outline exactly, assigning the band to the
        # facets it borders. 2602 W 71st Pl failed exactly there:
        # partition 196.65 m² vs fitted 174.56 m² (+12.7%) with the
        # fitted spill outside the outline at 0.0% — a real roof
        # (with hip faces the DSM labelling then recovers) shipped
        # drawing_ready=False, the same failure class as West Park.
        # The veto now fires only on the signatures that mean the
        # partition cannot be trusted as a rendering of the fit:
        # fitted geometry spilling materially OUTSIDE the outline
        # it will be drawn on, or a partition that comes out much
        # SMALLER than the fitted union (fitted area the tiling
        # lost — the overshoot/mismatch direction). The under-read
        # direction is tolerated: the partition's gap-fill owns the
        # band, and the labelled attempt downstream still has to
        # beat the hull drawing on the divergent-seam ruler before
        # anything ships.
        spill_outside = fitted_union.difference(base_outline).area
        gate_vetoed = (
            spill_outside > 0.10 * fitted_union.area
            or partition_union.area < 0.90 * fitted_union.area
        )
        if gate_vetoed:
            # Discovery engagement is decoupled from the hull gate
            # (benchmark audit P6): a vetoed hull partition must not
            # switch off the DSM labelling — the houses whose hulls
            # fail the sanity gate are exactly the houses whose
            # missing sections only the labelling can recover (West
            # Park's absorbed low section was blocked this way, not
            # by any discovery gate). The engagement is limited to
            # the partition-smaller veto signature (the tiling lost
            # fitted area to hull overlap while the fit itself sits
            # inside the outline): a spill-driven veto means the fit
            # and the outline do not describe the same building —
            # the wrong-footprint signature — and stands untouched,
            # so the gate's protection is unchanged there. The
            # labelled attempt runs against the BASE outline and
            # partition and must pass the same acceptance as on the
            # normal path — divergent seam no worse than the hull
            # baseline scored from that same base partition, shipped
            # regions disjoint — plus the tiling's own refusal to
            # let a production facet lose its territory. Any doubt
            # returns the fitted polygons with drawing_ready=False,
            # exactly as the gate alone did before the decoupling.
            if (
                spill_outside <= 0.10 * fitted_union.area
                and points is not None
                and facet_areas_sqft is not None
            ):
                if pitches is None:
                    pitches = [
                        math.degrees(math.atan(math.hypot(a, b)))
                        for a, b, _c in plane_models
                    ]
                veto_surgeried, _veto_stats = _surgery_partition_boundaries(
                    partition, plane_models, pitches, base_outline
                )
                if len(veto_surgeried) == len(fitted_polygons) and all(
                    not region.is_empty for region in veto_surgeried
                ):
                    veto_hull_divergent = _divergent_seam_ft(
                        veto_surgeried, plane_models, base_outline
                    )
                    veto_labelled = _labelled_drawing_attempt(
                        fitted_polygons,
                        plane_models,
                        pitches,
                        facet_areas_sqft,
                        points,
                        base_outline,
                        partition,
                        hull_divergent=veto_hull_divergent,
                        strip=Polygon(),
                    )
                    if veto_labelled is not None:
                        (
                            lab_result,
                            lab_totals,
                            lab_extension,
                            lab_divergent,
                            lab_gutters,
                        ) = veto_labelled
                        if (
                            lab_divergent <= veto_hull_divergent
                            and _tiling_max_overlap_sqft(lab_result) <= 0.1
                        ):
                            if totals_out is not None:
                                totals_out.update(lab_totals)
                            if extension_out is not None:
                                extension_out.update(lab_extension)
                            if gutters_out is not None:
                                gutters_out.update(lab_gutters)
                            return lab_result, True
            return fitted_polygons, False
        # Phase 5h: grow the outline to the point cloud's measured
        # roof edge (see _point_cloud_outline). The legacy sanity
        # check above runs on the BASE partition exactly as before;
        # the grown partition must instead tile the grown outline
        # (its union is the outline by construction, checked to
        # 1%). Any doubt keeps the base outline and its partition.
        outline = base_outline
        strip = Polygon()
        if points is not None and OUTLINE_POLICY_CLOUD and not exact_boundary:
            grown, grown_strip = _point_cloud_outline(
                base_outline, partition, plane_models, points
            )
            if not grown_strip.is_empty:
                # The strip is tiled by evidence, not by the hull
                # partition's whole-gap rule (see _grown_partition);
                # the plain hull partition of the grown outline is
                # the fallback when the evidence tiling doubts.
                grown_partition = _grown_partition(
                    partition, plane_models, points, grown, grown_strip
                )
                if grown_partition is None:
                    grown_partition = _partition_facets_to_outline(
                        fitted_polygons, grown
                    )
                grown_union = unary_union(
                    [p for p in grown_partition if not p.is_empty]
                )
                if abs(grown_union.area - grown.area) <= 0.01 * grown.area:
                    outline, partition, strip = (
                        grown,
                        grown_partition,
                        grown_strip,
                    )
        # Edge-support audit: whichever source produced the outline
        # (county footprint, area-matched buffer, point-cloud
        # growth), a stretch the chained on-plane points do not
        # support past the egregious-overshoot tolerance is flagged
        # for the caller (see _outline_edge_support_review), which
        # surfaces it in the payload's drawing_quality block. The
        # audit never moves the outline: the re-tile a pull would
        # need was measured to scramble the shipped seam graph.
        if points is not None and OUTLINE_POLICY_CLOUD and OUTLINE_EDGE_AUDIT:
            edge_review = _outline_edge_support_review(
                outline, partition, plane_models, points
            )
            if edge_review is not None and edge_review_out is not None:
                edge_review_out.update(edge_review)
        if pitches is None:
            pitches = [
                math.degrees(math.atan(math.hypot(a, b)))
                for a, b, _c in plane_models
            ]
        surgeried, _stats = _surgery_partition_boundaries(
            partition, plane_models, pitches, outline
        )
        # The surgery's faces are recovered by polygonizing the
        # rebuilt graph together with the outline boundary, so its
        # output already tiles the outline exactly — no re-tiling
        # pass is needed (the re-partition the old endpoint-matching
        # snap required would re-introduce hull-traced boundaries).
        result: list[Polygon] = []
        fully_partitioned = True
        for fitted, region in zip(fitted_polygons, surgeried):
            # A facet the partition erased (fully covered by a larger
            # neighbour inside the outline) keeps its fitted polygon —
            # dropping a measured facet from the drawing would be worse
            # than the overlap it causes.
            if region.is_empty:
                fully_partitioned = False
                result.append(fitted)
            else:
                result.append(region)
        if fully_partitioned and totals_out is not None:
            totals_out.update(
                _graph_edge_totals(
                    result, plane_models, pitches, outline,
                    # The fitted drawing has no discovered facets:
                    # no pair may take the step classification.
                    step_from_index=len(plane_models),
                )
            )
        hull_gutters: dict[str, Any] = {}
        if fully_partitioned and gutters_out is not None:
            try:
                hull_gutters = _compute_gutters_on_tiling(
                    result, plane_models, pitches, facet_areas_sqft,
                    outline, step_from_index=len(plane_models),
                )
            except Exception:  # noqa: BLE001 — gutters never void a drawing
                hull_gutters = {}
        if (
            fully_partitioned
            and points is not None
            and facet_areas_sqft is not None
        ):
            # Per-house fallback, the Phase 4 gate in general
            # form: the labelled drawing ships only when its
            # shipped-ring divergent seam is no worse than the
            # hull drawing it would replace — same ruler, both
            # geometries, no house-specific constants. A house
            # whose evidence-based tiling rebuilds worse keeps
            # the hull drawing (and its production facet set:
            # the extension is discarded with the drawing). The
            # hull's score is computed first so the attempt can
            # arbitrate its Phase 5c facet admissions against it
            # (see _labelled_drawing_attempt).
            hull_divergent = _divergent_seam_ft(
                result, plane_models, outline
            )
            labelled = _labelled_drawing_attempt(
                fitted_polygons,
                plane_models,
                pitches,
                facet_areas_sqft,
                points,
                outline,
                partition,
                hull_divergent=hull_divergent,
                strip=strip,
            )
            if labelled is not None:
                lab_result, lab_totals, extension, lab_divergent, lab_gutters = labelled
                # The divergent comparison alone cannot refuse a
                # tiling whose invented adjacency no rung excludes:
                # the arbitration ranks invented adjacencies below
                # the divergent score, and when no Phase 5c
                # admissions exist it never runs at all — so a core
                # invented adjacency ships whenever the labelled
                # tiling rebuilds no worse than the hull. A tiling
                # that overlaps in plan is not a drawing the CRM can
                # save (its validator rejects overlaps over 0.1 sq
                # ft), so the upgrade is accepted only when its
                # regions are disjoint; otherwise the hull drawing
                # below stands, exactly as for a worse divergent
                # seam.
                if (
                    lab_divergent <= hull_divergent
                    and _tiling_max_overlap_sqft(lab_result) <= 0.1
                ):
                    # The outline growth above ran before the
                    # labelling discovered its facets, so a chain
                    # fronted only by a discovered facet was
                    # measured against the wrong plane and never
                    # grew (2602's south chain). Retry the growth
                    # with the full plane set; any doubt keeps the
                    # accepted drawing as-is.
                    regrown = _regrown_labelled_attempt(
                        fitted_polygons, plane_models, pitches,
                        facet_areas_sqft, points, base_outline,
                        outline, lab_result, extension,
                        hull_divergent, lab_divergent,
                    )
                    if regrown is not None:
                        (
                            lab_result, lab_totals, extension,
                            lab_divergent, lab_gutters,
                        ) = regrown
                    if totals_out is not None:
                        totals_out.clear()
                        totals_out.update(lab_totals)
                    if extension_out is not None:
                        extension_out.update(extension)
                    if gutters_out is not None:
                        gutters_out.update(lab_gutters)
                    return lab_result, True
        # The hull drawing is a tiling too: if its regions overlap
        # in plan, it is not drawing-ready either. Demoting it keeps
        # the strip credits (computed from the broken tiling) out of
        # the extension and returns the drawing with
        # drawing_ready=False, so the consumer's own trim runs
        # instead of trusting the flag.
        if fully_partitioned and _tiling_max_overlap_sqft(result) > 0.1:
            fully_partitioned = False
        if (
            fully_partitioned
            and not strip.is_empty
            and OUTLINE_AREA_CREDIT
            and facet_areas_sqft is not None
            and extension_out is not None
        ):
            # Phase 5h hull-path strip credits (see the docstring):
            # the hull drawing ships over the grown outline, so the
            # strip territory its regions own beyond the fitted
            # union is credited at each facet's own pitch, written
            # as an areas-only extension for the caller to
            # serialize.
            credited = list(facet_areas_sqft)
            total_credit = 0.0
            for index, region in enumerate(result):
                if region.is_empty:
                    continue
                claim = region.intersection(strip).difference(fitted_union)
                if claim.is_empty or claim.area <= 1e-9:
                    continue
                cos_i = max(math.cos(math.radians(pitches[index])), 1e-6)
                credit = claim.area / cos_i * _SQFT_PER_SQM
                credited[index] += credit
                total_credit += credit
            if total_credit > 0:
                extension_out.update({
                    "areas_sqft": credited,
                    "discovered": [],
                    "stats": {
                        "outline_strip_credit_sqft": round(total_credit, 1),
                    },
                    "outline_policy": "point_cloud",
                })
        if gutters_out is not None:
            gutters_out.update(hull_gutters)
        return result, fully_partitioned
    except Exception:  # noqa: BLE001 — drawing geometry must never break a response
        return fitted_polygons, False


def _resolve_multipart_regions(
    regions: list[Any],
) -> tuple[list[Any], int]:
    """Make every facet's region a single polygon before the
    surgery, using the surgery's own reassignment rule: a facet
    keeps its largest part; each smaller part goes to the neighbour
    sharing its longest border. Raster labellings legitimately
    assign one plane several disjoint patches (a fragmented slope,
    the same face on both sides of a crossing gable), but the
    drawing schema ships one ring per facet, and the surgery's
    in-attempt reassignment cannot merge a part into a neighbour
    that is itself still multi-part — a case hull tilings never
    produce. Resolving on the input tiling keeps the boundary
    graph the phantom guard checks against identical to the tiling
    the surgery actually receives. Reported areas are plane-based
    and unaffected; only drawing territory moves. A part with no
    edge-sharing neighbour stays with its facet (the surgery's own
    reassignment, working on rebuilt faces, gets the final say).
    Returns (regions, parts_reassigned)."""
    from shapely.ops import unary_union

    regions = list(regions)
    reassigned = 0
    while True:
        moved = False
        for i, region in enumerate(regions):
            parts = _polygon_parts(region)
            if len(parts) <= 1:
                continue
            parts.sort(key=lambda part: -part.area)
            regions[i] = parts[0]
            for part in parts[1:]:
                best_k, best_len = -1, 0.0
                for k, other in enumerate(regions):
                    if k == i or other.is_empty:
                        continue
                    shared = part.boundary.intersection(other.boundary).length
                    if shared > best_len:
                        best_len, best_k = shared, k
                if best_k < 0 or best_len <= 1e-9:
                    regions[i] = unary_union([regions[i], part])
                else:
                    regions[best_k] = unary_union([regions[best_k], part])
                    reassigned += 1
                    moved = True
        if not moved:
            return regions, reassigned


_SLIVER_EXCISE_RADIUS_M = 0.03
_SLIVER_PROXIMITY_M = 0.06
_SLIVER_MIN_CONTACT_M = 1.0
_SLIVER_MIN_AREA_SQM = 0.02
_SLIVER_MAX_DONOR_SHARE = 0.05
_SLIVER_MIN_CORE_SEPARATION_M = 0.15


def _excise_outline_slivers(
    regions: list[Polygon], outline: Polygon
) -> list[Polygon]:
    """Excise hair-thin outline spikes from labelled regions
    (round 9).

    A raster-labelled region can carry a spike a centimetre or
    two wide that runs along the outline on top of a neighbour's
    territory: the labelling's per-cell call at the eave line.
    Both of the spike's edges then belong to the donor, so the
    boundary graph chains the spike's inner edge into the seam
    chain between the two real facets, and the shipped chain runs
    metres off the pair's plane line, tracing the outline. The
    spike is not a seam: deleting it from the donor leaves the
    neighbour's own edge standing as perimeter there, and the
    pair's genuine border becomes the only seam chain between
    them.

    Morphological opening at a small radius isolates everything
    thinner than twice that radius. A leftover part is excised
    only when it is a real sliver (area and length floors), runs
    along the outline on its far side (proximity — the labelled
    regions share borders only to within a hairline, never
    exactly), and faces exactly one neighbour across its inner
    edge over a real contact length. The donor must stay a single
    polygon and never gives up more than a small share of its
    area; anything else is left exactly as labelled."""
    result = list(regions)
    outline_band = outline.boundary.buffer(_SLIVER_PROXIMITY_M)
    for i, region in enumerate(result):
        if region.is_empty or region.geom_type != "Polygon":
            continue
        opened = region.buffer(-_SLIVER_EXCISE_RADIUS_M).buffer(
            _SLIVER_EXCISE_RADIUS_M
        )
        if opened.is_empty or opened.geom_type != "Polygon":
            continue
        leftover = region.difference(opened)
        donor_area = region.area
        lost = 0.0
        for part in _polygon_parts(leftover):
            if (
                part.is_empty
                or part.geom_type != "Polygon"
                or part.area < _SLIVER_MIN_AREA_SQM
            ):
                continue
            rect = part.minimum_rotated_rectangle
            if rect is None or rect.is_empty:
                continue
            coords = list(rect.exterior.coords)
            sides = sorted(
                math.hypot(
                    coords[k + 1][0] - coords[k][0],
                    coords[k + 1][1] - coords[k][1],
                )
                for k in range(4)
            )
            long_side = sides[-1]
            if long_side < _SLIVER_MIN_CONTACT_M:
                continue
            on_outline = part.boundary.intersection(outline_band).length
            if on_outline < 0.5 * long_side:
                continue
            # Peninsula test: a spike stands OFF its donor's opened
            # core — the core reaches the outline somewhere else,
            # and most of the spike's length is separated from the
            # core by the neighbour's territory it overlays. A
            # hairline crescent of the donor's own eave edge hugs
            # the core along its whole length (samples sit within
            # centimetres of it) and is not a spike, however thin:
            # deleting one at Hialeah839 (0.13 m2 over two facets)
            # flipped the drawing arbitration to a tiling whose
            # ring areas inflated the combined total by eleven
            # points. The median sample distance to the core must
            # clear a real separation.
            samples = _shared_border_samples(part, part, step_m=0.25)
            if not samples:
                continue
            from shapely.geometry import Point as _Point

            distances = sorted(
                _Point(x, y).distance(opened) for x, y in samples
            )
            median_distance = distances[len(distances) // 2]
            if median_distance < _SLIVER_MIN_CORE_SEPARATION_M:
                continue
            contacts = []
            total_contact = 0.0
            for j, other in enumerate(result):
                if j == i or other.is_empty:
                    continue
                contact = part.boundary.intersection(
                    other.boundary.buffer(_SLIVER_PROXIMITY_M)
                ).length
                if contact > 0.0:
                    total_contact += contact
                    contacts.append((contact, j))
            if len(contacts) != 1:
                continue
            contact, _j = contacts[0]
            if contact < _SLIVER_MIN_CONTACT_M:
                continue
            if contact < 0.8 * total_contact:
                continue
            if lost + part.area > _SLIVER_MAX_DONOR_SHARE * donor_area:
                continue
            donor_parts = _polygon_parts(result[i].difference(part))
            if len(donor_parts) != 1:
                continue
            result[i] = donor_parts[0]
            lost += part.area
    return result


def _labelled_attempt_once(
    fitted_polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    facet_areas_sqft: list[float],
    points: np.ndarray,
    outline: Polygon,
    partition: list[Polygon],
    max_discovered: int | None = None,
    strip: Polygon | None = None,
) -> tuple[list[Polygon], dict[str, float], dict[str, Any], float, dict[str, Any]] | None:
    """One labelled-drawing attempt at a given discovered-facet
    budget: label the outline from the point cloud, run the
    boundary-graph surgery over the labelled tiling, and accept
    only a fully-partitioned, single-polygon-per-facet result.
    Returns (polygons, graph totals, extension, divergent_seam_ft,
    gutters) or None. The surgery runs with graph-level chain
    simplification: raster tilings carry per-cell staircase chains
    that hull tilings never produce (see
    _simplify_boundary_chains). The gutters are measured on the
    same tiling and totals as the attempt ships (see
    _compute_gutters_on_tiling); a gutter failure degrades to an
    empty dict and never voids the attempt."""
    labelled = _dsm_labelling_tiling(
        fitted_polygons,
        plane_models,
        pitches,
        facet_areas_sqft,
        points,
        outline,
        partition,
        max_discovered=max_discovered,
        strip=strip,
    )
    if labelled is None:
        return None
    ext_planes = labelled["planes"]
    ext_pitches = labelled["pitches"]
    ext_fitted = list(fitted_polygons) + [
        desc["region"] for desc in labelled["discovered"]
    ]
    # Phase 5d: curved facets (index space of the regions list)
    # for the surgery's and totals' surface-aware paths.
    curved_map: dict[int, dict[str, Any]] = {}
    for di, desc in enumerate(labelled["discovered"]):
        if desc.get("curved"):
            curved_map[len(fitted_polygons) + di] = desc["curved"]
    resolved_regions, parts_moved = _resolve_multipart_regions(
        labelled["regions"]
    )
    # Phase 5e HOLD (owner decision, 2026-11-28): a STEP FACET
    # admitted by the arbitrated passes does not ship yet. A step
    # facet is a split/boundary/curved admission whose border with
    # another facet is a step pair — near-parallel planes offset
    # along the whole border, the surfaces never meeting (Ave148's
    # split facet sits +1.19 m over the slope it crosses). The
    # facet is real, but admitting it redraws its host's territory
    # through multipart resolution: on Ave148 the fragmented
    # crossing facet (9 raw parts) resolved 24.3 -> 15.2 m2, the
    # step facet picked up outline frontage the raw tiling gives
    # to another facet, and the drawing's eave/rake totals moved
    # AWAY from the pro report. Until multipart resolution is
    # stable under a step facet's admission, the arbitration
    # treats any attempt that admits one as ineligible and ships
    # the best rung without one. Phase 4 discovery facets are the
    # baseline facet set — never arbitrated, never held.
    tiling_stats = labelled["stats"]
    n_arbitrated = (
        int(tiling_stats.get("split", 0))
        + int(tiling_stats.get("boundary", 0))
        + int(tiling_stats.get("curved", 0))
    )
    first_arbitrated = len(labelled["discovered"]) - n_arbitrated
    admits_step_facet = False
    tiling_regions = labelled["regions"]
    for di in range(first_arbitrated, len(labelled["discovered"])):
        k = len(fitted_polygons) + di
        if tiling_regions[k].is_empty:
            continue
        for j, other in enumerate(tiling_regions):
            if j == k or other.is_empty:
                continue
            if k in curved_map or j in curved_map:
                # The step signature is a plane-plane test, and a
                # curved facet has no plane: its entry in
                # ext_planes is the tangent pseudo-plane, a
                # serialization construct the labelling never
                # judges (Phase 5d). A cone's tangent at the
                # claim's centroid is near-parallel to the host
                # slope it rises from and offset from it by the
                # section's own height, so the signature fires on
                # every real turret — it cannot tell a step facet
                # from a curved section. Curved pairs are judged
                # on their surfaces instead: the invented-
                # adjacency count excuses a pair whose surfaces
                # meet and counts one whose borders the surfaces
                # disown, and the divergent ruler reads curved
                # pairs through the surfaces themselves. The hold
                # therefore skips curved pairs and keeps its full
                # force on the planar admissions it was built for.
                continue
            if _pair_step_signature(
                tiling_regions[k], ext_planes[k], other, ext_planes[j]
            ):
                admits_step_facet = True
                break
        if admits_step_facet:
            break
    surgeried, surgery_stats = _surgery_partition_boundaries(
        resolved_regions,
        ext_planes,
        ext_pitches,
        outline,
        simplify_tol_m=_LAB_CHAIN_SIMPLIFY_TOL_M,
        curved=curved_map or None,
        reference_areas=[p.area for p in ext_fitted],
    )
    if surgery_stats.get("fallback_reason"):
        # Phase 5e: a surgery that fell back returns the raw
        # labelled tiling, raster staircases and all. Under the
        # across-aware ruler such a tiling scores a perfect 0.0
        # divergent — its segments coincide with the facets across
        # them by construction — and would beat the hull drawing
        # on a tie it has not earned (Annel's raw tiling carries
        # totals no straighter than its hull's and a valley figure
        # three times the pro report's). A fallback is not a
        # drawing candidate at all: the hull stands.
        return None
    result: list[Polygon] = []
    for fitted, region in zip(ext_fitted, surgeried):
        if region.is_empty or region.geom_type != "Polygon":
            # A facet the rebuild erased (or left as fragments)
            # voids the upgrade: the discovered facets have no
            # hull to fall back to, and a production facet
            # falling back would leave the totals describing a
            # different facet set than the areas do.
            return None
        result.append(region)
    # Crease-verified seam placement (D6 correction half): move the
    # surgery's seams onto the point-cloud crease where the points
    # support it, on the shared graph, before any total is measured
    # on this tiling — the totals, gutters and divergent score
    # below then all describe the corrected drawing.
    result = _crease_correct_seam_tiling(
        result, ext_planes, ext_pitches, points, outline,
        curved=curved_map or None,
        step_from_index=len(fitted_polygons),
    )
    # Round 9: excise outline-coincident sliver peninsulas before
    # any total is measured on this tiling (see
    # _excise_outline_slivers) — a sliver's inner edge is not a
    # seam and must not enter the graph totals or the shipped
    # rings.
    result = _excise_outline_slivers(result, outline)
    totals = _graph_edge_totals(
        result, ext_planes, ext_pitches, outline,
        curved=curved_map or None,
        # Tiling index space: fitted facets first, then the
        # discovered ones — only a discovered facet's border may
        # take the step classification.
        step_from_index=len(fitted_polygons),
    )
    try:
        gutters = _compute_gutters_on_tiling(
            result, ext_planes, ext_pitches, labelled["areas_sqft"],
            outline, curved=curved_map or None,
            step_from_index=len(fitted_polygons),
        )
    except Exception:  # noqa: BLE001 — gutters never void a drawing
        gutters = {}
    extension = {
        "areas_sqft": labelled["areas_sqft"],
        "discovered": labelled["discovered"],
        "stats": {
            **labelled["stats"],
            "multipart_parts_reassigned": parts_moved,
            "admits_step_facet": admits_step_facet,
            "tiling_invented": _tiling_invented_count(
                resolved_regions, ext_planes, curved=curved_map or None,
                tiling_regions=tiling_regions,
            ),
        },
    }
    divergent = _divergent_seam_ft(
        result, ext_planes, outline, curved=curved_map or None
    )
    return result, totals, extension, divergent, gutters


def _labelled_drawing_attempt(
    fitted_polygons: list[Polygon],
    plane_models: list[tuple[float, float, float]],
    pitches: list[float],
    facet_areas_sqft: list[float],
    points: np.ndarray,
    outline: Polygon,
    partition: list[Polygon],
    hull_divergent: float | None = None,
    strip: Polygon | None = None,
) -> tuple[list[Polygon], dict[str, float], dict[str, Any], float, dict[str, Any]] | None:
    """The Phase 4 attempt, with Phase 5c facet-admission
    arbitration. Returns (polygons, graph totals, extension,
    divergent_seam_ft, gutters) or None — any doubt at all keeps
    the hull drawing the caller already has. The gutters are the
    accepted attempt's own (see _labelled_attempt_once).

    The full attempt admits every discovered facet (Phase 4
    discovery plus the Phase 5c split/boundary passes). When the
    Phase 5c passes admitted facets, the attempt is retried with
    those facets withdrawn one at a time, most recent admission
    first, down to the Phase 4 facet set — a facet is only worth
    shipping if the drawing stays self-consistent with it in.
    Variants are ranked lexicographically (Phase 5e): shipped-ring
    divergent under the across-aware ruler, then the tiling's
    invented-adjacency count, then facet count. The caller's
    divergent comparison (`hull_divergent`, same ruler) still
    arbitrates labelled-vs-hull exactly as in Phase 4, so
    arbitration can improve the labelled candidate but never
    weaken the hull fallback. Houses with no Phase 5c admissions
    never pay for the ladder.

    Phase 5e hold: an attempt that admits a step facet (see
    _labelled_attempt_once's `admits_step_facet`) is INELIGIBLE,
    however it scores — step facets do not ship until multipart
    resolution is stable under their admission. The Phase 4 rung
    admits no arbitrated facet, so it is always eligible and the
    ladder always has a candidate when any attempt succeeds."""
    try:
        full = _labelled_attempt_once(
            fitted_polygons, plane_models, pitches, facet_areas_sqft,
            points, outline, partition, strip=strip,
        )
        if full is None:
            return None
        stats = full[2]["stats"]
        n_total = int(stats.get("discovered", 0))
        # The arbitrated admissions: Phase 5c's split/boundary
        # facets plus Phase 5d's curved facets (appended last, so
        # the suffix ladder withdraws a curved facet first).
        n_phase5c = (
            int(stats.get("split", 0))
            + int(stats.get("boundary", 0))
            + int(stats.get("curved", 0))
        )
        if n_phase5c == 0:
            return full

        def rung_key(candidate):
            # Phase 5e arbitration score, lexicographic: shipped-
            # ring divergent first (the across-aware ruler), then
            # the tiling's invented-adjacency count, then facet
            # count (more is better). The divergent term alone
            # cannot arbitrate any more: on an exact tiling the
            # fixed ruler reads 0.0 for held and shipped rungs
            # alike — what still separates Miramar's fuller rungs
            # from its shipped one is a tiling-level invented
            # adjacency in the core, while Francisco's fuller rung
            # ties its shipped one on both geometry scores and wins
            # on facet count — the win the old ruler's proximity
            # artifact was holding back.
            return (
                candidate[3],
                int(candidate[2]["stats"].get("tiling_invented", 0)),
                -len(candidate[2]["discovered"]),
            )

        def eligible(candidate):
            # The step-facet hold: an attempt admitting a step
            # facet is not a shipping candidate (see the hold note
            # in _labelled_attempt_once).
            return not candidate[2]["stats"].get(
                "admits_step_facet", False
            )

        best = full if eligible(full) else None
        best_key = rung_key(full) if best is not None else None
        for keep in range(n_total - 1, n_total - n_phase5c - 1, -1):
            candidate = _labelled_attempt_once(
                fitted_polygons, plane_models, pitches, facet_areas_sqft,
                points, outline, partition, max_discovered=keep,
                strip=strip,
            )
            if candidate is None or not eligible(candidate):
                continue
            key = rung_key(candidate)
            if best is None or key < best_key:
                best, best_key = candidate, key
                if best_key[0] <= 0.0 and best_key[1] <= 0:
                    break
        if best is None:
            return None
        if best is not full:
            best[2]["stats"]["arbitrated_to_discovered"] = len(
                best[2]["discovered"]
            )
        return best
    except Exception:  # noqa: BLE001 — the upgrade must never break a drawing
        return None


# ---------------------------------------------------------------------------
# Drawing quality (confidence inputs, Dec 2026): the totals cross-checks
# (service total check, Google referee) can all agree while the DRAWING
# itself is visibly flawed — seams sitting off the line where their two
# planes meet, a facet whose own plane does not describe the points
# inside its drawn polygon, an outline that wobbles around the real
# roof edge. Fredy's rule (2026-12-07): a confidence badge that says
# HIGH over such a drawing is worse than no badge, so the payload now
# carries the drawing-quality evidence the badge gates on. Everything
# below is measured on the EXACT rings that ship (post-conditioning,
# post-repair), with the Phase 5i audit method (see
# ~/workspace/roof-measurement-validation/results-miramar-audit-20261206):
# seam chains scored against their pair's plane-intersection line,
# facet residuals against the points inside the eroded drawn polygon,
# eave offsets from the point-supported surface extent. Scoring only —
# nothing here changes a facet, a total, or a line.
_DRAWING_QUALITY_SEAM_GATE_M = 0.30  # Fredy's seam gate (Phase 5i audits)
_DRAWING_QUALITY_FACET_RESIDUAL_GATE_M = 0.30  # a plane missing its own
# polygon's points by more than this at the median does not explain them
_DRAWING_QUALITY_FACET_EROSION_M = 0.30
_DRAWING_QUALITY_MIN_FACET_POINTS = 10
_DRAWING_QUALITY_EAVE_PLANE_TOL_M = 0.35
_DRAWING_QUALITY_PAIR_MAJORITY_MIN = 0.8  # a chain is re-paired to
# its length-majority adjacency pair only when that pair separates
# it along at least this share of its length (see the pairing
# resolution in _drawing_quality_measured)


def _drawing_quality(
    facets: list[dict[str, Any]],
    to_local: Transformer,
    points: np.ndarray | None,
    facets_fitted: int,
    step_from_index: int | None = None,
) -> dict[str, Any] | None:
    """Drawing-quality evidence for one shipped drawing, or None when
    there is nothing to measure. Never raises: a quality failure must
    not void a measurement (the gutters discipline) — the consumer
    reads a missing block as "drawing not quality-checked"."""
    try:
        return _drawing_quality_measured(
            facets, to_local, points, facets_fitted, step_from_index
        )
    except Exception:  # noqa: BLE001 — quality never voids a measurement
        return None


def _drawing_quality_veto(
    quality: dict[str, Any] | None,
) -> list[str]:
    """D6 (pro-comparison 2026-12-08): the readiness verdict on a
    measured drawing_quality block — the reasons the drawing must
    NOT ship as drawing_ready, empty when it may. Until this gate
    existed, drawing_quality was pure scoring: computed after
    readiness was decided and read by nothing, so Ave148 shipped
    ready with 5 of 7 seam chains over the seam gate
    (seam_mean_worst_m 2.013) and Weston shipped ready with all
    5 chains over gate (seam_mean_worst_m 3.639, wiggle_max_m
    4.658). The rule fires on the scorer's own gates, each of
    which already means "this part of the drawing is not where
    the evidence puts it":

    * any scored seam chain whose mean deviation from its
      planes' intersection line exceeds
      _DRAWING_QUALITY_SEAM_GATE_M (0.30 m) — the drawn seam is
      not the seam the planes make, so the converter must not
      trust the drawing enough to skip its own surgery;
    * any malformed facet ring — a ring that cannot be read
      cannot be trusted;
    * any facet whose plane does not explain the points inside
      its own drawn polygon (median residual over
      _DRAWING_QUALITY_FACET_RESIDUAL_GATE_M) — the drawn
      territory is not that plane's roof.

    One breach vetoes: each gate is a per-item verdict, not an
    average to be diluted (Ave148's worst chain sat 2.013 m off
    while its facet residuals were clean). Signals WITHOUT a
    principled gate in the scorer — wiggle, outline offsets —
    stay diagnostic and do not veto. A missing quality block is
    no evidence either way and never vetoes: houses the scorer
    cannot run on keep the partition's own verdict, exactly as
    before D6."""
    if not quality:
        return []
    reasons: list[str] = []
    malformed = int(quality.get("facets_malformed") or 0)
    if malformed > 0:
        reasons.append(
            f"{malformed} facet ring(s) are malformed"
        )
    over_gate = int(quality.get("seam_chains_over_gate") or 0)
    if over_gate > 0:
        worst = quality.get("seam_mean_worst_m")
        reasons.append(
            f"{over_gate} seam chain(s) sit over the "
            f"{_DRAWING_QUALITY_SEAM_GATE_M:.2f} m seam gate"
            + (f" (worst mean {worst} m)" if worst is not None else "")
        )
    unexplained = int(quality.get("facets_unexplained") or 0)
    if unexplained > 0:
        worst = quality.get("facet_residual_worst_m")
        reasons.append(
            f"{unexplained} facet(s) are not explained by their "
            "own planes"
            + (f" (worst residual {worst} m)" if worst is not None else "")
        )
    return reasons


def _chain_majority_pair(
    verts: list[tuple[float, float]],
    polygons: list[Polygon],
    outline: Polygon,
) -> tuple[frozenset, float]:
    """The pair a boundary chain PHYSICALLY separates, resolved
    from the chain's actual adjacency along its whole length —
    and the share of samples voting for it.

    _boundary_chains labels each atomic segment from probes 1 cm
    off its MIDPOINT only. That mislabels a seam whose two sides
    are drawn as near-coincident double traces (each facet's ring
    traces its own edge a hairline apart, the Phase 5i double
    trace): each trace's midpoint probes land in its OWN facet on
    both sides, the chain is attributed a singleton pair, and the
    scorer silently never scores a real seam (Maria's facet 0~2
    border: two traces of 5.35 m / 5.46 m, both singleton-labelled,
    majority-adjacent to facets 0 and 2 along 100% of their
    length; the same shape at Ave148 and Heron). Sampling both
    sides along the chain's whole length and taking the majority
    pair recovers the physical pairing. A probe outside the
    outline is the outside (-1) by definition — the same rule
    _boundary_chains' on-outline case applies — because the side
    labeler's hairline fallback would otherwise assign a probe a
    couple of centimetres outside the eave to whichever facet
    happens to touch the outline there, inventing a seam pair on
    a perimeter chain (Heron's east eave, where two facets' rings
    both end on the outline). Returns (frozenset(), 0.0) when no
    sample could be labelled."""
    from collections import Counter

    line_str = LineString(verts)
    if line_str.length <= 1e-9:
        return frozenset(), 0.0
    n_samples = max(4, int(line_str.length / 0.1) + 1)
    votes: Counter = Counter()
    labelled = 0
    for s in range(n_samples):
        t = s / (n_samples - 1)
        p = line_str.interpolate(t, normalized=True)
        p_prev = line_str.interpolate(max(0.0, t - 0.02), normalized=True)
        p_next = line_str.interpolate(min(1.0, t + 0.02), normalized=True)
        dx, dy = p_next.x - p_prev.x, p_next.y - p_prev.y
        norm = math.hypot(dx, dy)
        if norm < 1e-9:
            continue
        nx, ny = -dy / norm * 0.02, dx / norm * 0.02
        sides = []
        for sign in (1.0, -1.0):
            probe = Point(p.x + sign * nx, p.y + sign * ny)
            sides.append(
                _tiling_side_label(probe, polygons)
                if outline.covers(probe)
                else -1
            )
        votes[frozenset(sides)] += 1
        labelled += 1
    if not labelled:
        return frozenset(), 0.0
    best, count = votes.most_common(1)[0]
    return best, count / labelled


def _drawing_quality_measured(
    facets: list[dict[str, Any]],
    to_local: Transformer,
    points: np.ndarray | None,
    facets_fitted: int,
    step_from_index: int | None = None,
) -> dict[str, Any] | None:
    from collections import Counter

    from shapely.ops import unary_union

    if not facets:
        return None
    polygons: list[Polygon] = []
    planes: list[tuple[float, float, float]] = []
    pitches: list[float] = []
    malformed = 0
    for facet in facets:
        ring = [
            to_local.transform(lon, lat)
            for lat, lon, _e in facet["boundary_latlon"][:-1]
        ]
        poly = Polygon(ring) if len(ring) >= 3 else Polygon()
        if poly.is_empty or not poly.is_valid or poly.area <= 0:
            malformed += 1
            poly = Polygon()
        polygons.append(poly)
        a, b, c = facet["plane_model"]["z_equals_ax_plus_by_plus_c"]
        planes.append((float(a), float(b), float(c)))
        pitches.append(float(facet["pitch_degrees"]))
    valid = [poly for poly in polygons if not poly.is_empty]
    if not valid:
        return None
    outline = unary_union(valid)
    if outline.geom_type == "MultiPolygon":
        outline = max(outline.geoms, key=lambda geom: geom.area)

    # Per-segment payload classes, keyed like the Phase 5i audit keys
    # them, for the label-consistency share and the worst seam's class.
    seg_classes: dict[tuple, list[str]] = {}
    local_rings: list[list[tuple[float, float]]] = []
    for facet, poly in zip(facets, polygons):
        ring = [
            to_local.transform(lon, lat)
            for lat, lon, _e in facet["boundary_latlon"][:-1]
        ]
        local_rings.append(ring)
        classes = facet.get("edge_classes") or []
        # edge_classes[k] classes the segment from ring vertex k to
        # k+1; the ring here is open (closure stripped), so the last
        # segment wraps back to vertex 0.
        for t in range(min(len(ring), len(classes))):
            p, q = ring[t], ring[(t + 1) % len(ring)]
            key = tuple(sorted((
                (round(p[0], 2), round(p[1], 2)),
                (round(q[0], 2), round(q[1], 2)),
            )))
            seg_classes.setdefault(key, []).append(classes[t])
    shared = {k: v for k, v in seg_classes.items() if len(v) >= 2}
    if shared:
        disagree_len = 0.0
        other_len = 0.0
        total_len = 0.0
        for (p, q), votes in shared.items():
            seg_len = math.hypot(q[0] - p[0], q[1] - p[1])
            total_len += seg_len
            if len(set(votes)) > 1:
                disagree_len += seg_len
            elif votes[0] == "other":
                other_len += seg_len
        label_disagreement = round(disagree_len / total_len, 4) if total_len else None
        label_other = round(other_len / total_len, 4) if total_len else None
    else:
        label_disagreement = None
        label_other = None

    def pair_payload_class(i: int, j: int) -> str | None:
        keys_i = {}
        ring_i = local_rings[i]
        for t in range(len(ring_i)):
            p, q = ring_i[t], ring_i[(t + 1) % len(ring_i)]
            keys_i[tuple(sorted((
                (round(p[0], 2), round(p[1], 2)),
                (round(q[0], 2), round(q[1], 2)),
            )))] = t
        votes: Counter = Counter()
        facet_j = facets[j]
        classes_j = facet_j.get("edge_classes") or []
        ring_j = local_rings[j]
        for t in range(min(len(ring_j), len(classes_j))):
            p, q = ring_j[t], ring_j[(t + 1) % len(ring_j)]
            key = tuple(sorted((
                (round(p[0], 2), round(p[1], 2)),
                (round(q[0], 2), round(q[1], 2)),
            )))
            if key in keys_i:
                votes[classes_j[t]] += 1
        return votes.most_common(1)[0][0] if votes else None

    # Seam chains + perimeter chains from the shipped rings' own
    # boundary graph (the audit's graph, the service's own builder).
    graph = _boundary_chains(polygons, outline)
    seam_mean_worst: float | None = None
    seam_max_worst: float | None = None
    seam_worst_pair: list[int] | None = None
    seam_chains = 0
    seam_over_gate = 0
    step_chains = 0
    unscored_chains = 0
    wiggle_max: float | None = None
    eave_offsets: list[float] = []
    tree = None
    if points is not None and len(points):
        from scipy.spatial import cKDTree

        tree = cKDTree(points[:, :2])
    for chain in graph["chains"]:
        verts = [tuple(v) for v in chain["verts"]]
        line_str = LineString(verts)
        if line_str.length < _GRAPH_MIN_SEAM_M:
            continue
        pair = chain["pair"]
        # Pairing resolution (N4, pro-comparison-fix round 2): the
        # graph's pair comes from segment-midpoint probes only,
        # which misattribute chains whose physical pairing differs
        # from what one midpoint sees — near-coincident double
        # traces label as singletons and their seams go unscored.
        # When the chain's length-majority adjacency is a clean
        # two-facet pair along essentially the WHOLE chain (at
        # least _DRAWING_QUALITY_PAIR_MAJORITY_MIN of the samples;
        # the remainder is junction/end noise), that physical pair
        # is the pair scored. Anything weaker keeps the graph's
        # attribution untouched: a chain that is a seam along only
        # part of its length (Heron's east traces run part seam,
        # part perimeter — 60/40 sample split) is not one seam,
        # and a split vote must not invent one.
        majority_pair, majority_share = _chain_majority_pair(
            verts, polygons, outline
        )
        if (
            len(majority_pair) == 2
            and -1 not in majority_pair
            and majority_share >= _DRAWING_QUALITY_PAIR_MAJORITY_MIN
            and majority_pair != pair
        ):
            pair = majority_pair
        if -1 in pair:
            # Perimeter: eave chains carry the outline-alignment
            # evidence (the point-supported surface extent vs the
            # drawn line, Phase 5i stage-2 method).
            if tree is None or points is None:
                continue
            owner = next((p for p in pair if p != -1), -1)
            if owner < 0:
                # An outline stretch no facet touches (the tiling
                # does not cover the whole outline): no facet plane
                # to judge its alignment against.
                continue
            a, b, _c = planes[owner]
            votes: Counter = Counter()
            nseg = max(2, int(line_str.length / 0.4))
            for s in range(nseg):
                p0 = np.array(line_str.interpolate(s / nseg, normalized=True).coords[0])
                p1 = np.array(line_str.interpolate((s + 1) / nseg, normalized=True).coords[0])
                u = p1 - p0
                un = float(np.linalg.norm(u))
                if un < 1e-9:
                    continue
                u = u / un
                n = np.array([-u[1], u[0]])
                mid = (p0 + p1) / 2.0
                cent = np.array(polygons[owner].centroid.coords[0])
                if np.dot(mid + 0.05 * n - cent, n) < np.dot(mid - cent, n):
                    n = -n
                votes[_perimeter_edge_class(a, b, u[0], u[1], n[0], n[1])] += 1
            if not votes or votes.most_common(1)[0][0] != "eave":
                continue
            step = 0.25
            nsteps = max(2, int(line_str.length / step))
            for s in range(nsteps + 1):
                t = s / nsteps
                p = np.array(line_str.interpolate(t, normalized=True).coords[0])
                p_prev = np.array(
                    line_str.interpolate(max(0.0, t - 0.02), normalized=True).coords[0]
                )
                p_next = np.array(
                    line_str.interpolate(min(1.0, t + 0.02), normalized=True).coords[0]
                )
                tvec = p_next - p_prev
                tn = float(np.linalg.norm(tvec))
                if tn < 1e-9:
                    continue
                tvec = tvec / tn
                n = np.array([-tvec[1], tvec[0]])
                cent = np.array(polygons[owner].centroid.coords[0])
                if np.dot(p + 0.05 * n - cent, n) < np.dot(p - cent, n):
                    n = -n
                best: float | None = None
                for ci in tree.query_ball_point(p, 1.0):
                    q = points[ci]
                    rel = q[:2] - p
                    if abs(float(rel @ tvec)) > 0.6:
                        continue
                    if abs(q[2] - (a * q[0] + b * q[1] + planes[owner][2])) > (
                        _DRAWING_QUALITY_EAVE_PLANE_TOL_M
                    ):
                        continue
                    off = float(rel @ n)
                    if best is None or off > best:
                        best = off
                if best is not None:
                    eave_offsets.append(best)
            continue
        if len(pair) != 2:
            continue
        i, j = sorted(pair)
        if facets[i].get("curved") or facets[j].get("curved"):
            # A curved facet's border is an arc by design, and its
            # plane is a tangent pseudo-plane: neither the seam-line
            # ruler nor the straightness ruler applies to it.
            unscored_chains += 1
            continue
        if _pair_step_signature(
            polygons[i], planes[i], polygons[j], planes[j]
        ) or _pair_step_signature(
            polygons[i], planes[i], polygons[j], planes[j],
            slope_family_cap=None,
        ):
            # A step border is drawn on the tiling border by design;
            # the two planes never meet along it, so there is no
            # intersection line to score it against. The second call
            # is the scorer's disowned-border test: the production
            # signature's slope-family cap exists to keep real
            # pairs (Maria's 0.0645) classified as seams for the
            # TOTALS, but a border whose planes stay offset along
            # its whole length with their intersection line metres
            # away is a step/wall junction at any pitch difference
            # — NW60's scout-extended section sits ~1.09 m below
            # the main slope along the whole junction (Δgradient
            # 0.066, just over the cap), and scoring its 0.69 m
            # junction chain against the planes' intersection line
            # 16.4 m away reported seam_mean_worst_m 16.428 for a
            # border that is not a seam at all. The deviation math
            # and the 0.30 m gate are untouched: a border the
            # planes meet along (offset pinching to ~0, line
            # nearby) fails both calls and is scored as before.
            step_chains += 1
            continue
        # Straightness is class-agnostic (a drawn border should be
        # one straight line whatever its class); curved borders are
        # already excluded above.
        if len(verts) > 2:
            chord = LineString([verts[0], verts[-1]])
            wiggle = max(chord.distance(Point(v)) for v in verts[1:-1])
        else:
            wiggle = 0.0
        if wiggle_max is None or wiggle > wiggle_max:
            wiggle_max = float(wiggle)
        pair_class = _classify_pair_local_chord(
            polygons[i], planes[i], pitches[i],
            polygons[j], planes[j], pitches[j],
            allow_step=(
                step_from_index is not None
                and (i >= step_from_index or j >= step_from_index)
            ),
        )
        if pair_class not in ("ridge", "hip", "valley"):
            # The Phase 5i ruler only scores ridge/hip/valley seams:
            # a pitch-change (or unclassifiable) border is a tiling
            # border between sections whose planes are not expected
            # to meet along it — the facet-residual and totals
            # signals are its check, not the intersection line.
            unscored_chains += 1
            continue
        line = _plane_intersection_line(planes[i], planes[j])
        if line is None:
            unscored_chains += 1
            continue
        la, lb, lc = line
        norm = math.hypot(la, lb)
        n_samples = max(2, int(line_str.length / 0.1) + 1)
        devs = []
        for s in range(n_samples):
            x, y = line_str.interpolate(s / (n_samples - 1), normalized=True).coords[0]
            devs.append(abs(la * x + lb * y + lc) / norm)
        mean_dev = float(np.mean(devs))
        max_dev = float(np.max(devs))
        seam_chains += 1
        if mean_dev > _DRAWING_QUALITY_SEAM_GATE_M:
            seam_over_gate += 1
        if seam_mean_worst is None or mean_dev > seam_mean_worst:
            seam_mean_worst = mean_dev
            seam_worst_pair = [i + 1, j + 1]
        if seam_max_worst is None or max_dev > seam_max_worst:
            seam_max_worst = max_dev
        # (Straightness was scored above, before the class gate.)

    # Facet residuals: does each facet's plane explain the points
    # inside its own drawn polygon (eroded, so border points owned
    # by a neighbour cannot convict it)? Curved facets are skipped —
    # their surface is not a plane, so a plane residual is not a
    # verdict on them.
    facet_residuals: list[float | None] = []
    unexplained = 0
    worst_residual: float | None = None
    worst_facet: int | None = None
    for k, facet in enumerate(facets):
        residual: float | None = None
        if (
            points is not None
            and len(points)
            and not facet.get("curved")
            and not polygons[k].is_empty
        ):
            core = polygons[k].buffer(-_DRAWING_QUALITY_FACET_EROSION_M)
            if core.is_empty:
                core = polygons[k]
            inside = contains_xy(core, points[:, 0], points[:, 1])
            if int(inside.sum()) >= _DRAWING_QUALITY_MIN_FACET_POINTS:
                a, b, c = planes[k]
                res = np.abs(
                    points[inside, 2]
                    - (a * points[inside, 0] + b * points[inside, 1] + c)
                )
                residual = float(np.median(res))
        facet_residuals.append(
            round(residual, 3) if residual is not None else None
        )
        if residual is not None:
            if residual > _DRAWING_QUALITY_FACET_RESIDUAL_GATE_M:
                unexplained += 1
            if worst_residual is None or residual > worst_residual:
                worst_residual = residual
                worst_facet = k + 1

    offsets = np.array(eave_offsets) if eave_offsets else None
    return {
        "facets_fitted": int(facets_fitted),
        "facets_drawn": len(facets),
        "facets_malformed": int(malformed),
        "seam_chains": int(seam_chains),
        "seam_step_chains": int(step_chains),
        "seam_unscored_chains": int(unscored_chains),
        "seam_mean_worst_m": (
            round(seam_mean_worst, 3) if seam_mean_worst is not None else None
        ),
        "seam_max_worst_m": (
            round(seam_max_worst, 3) if seam_max_worst is not None else None
        ),
        "seam_chains_over_gate": int(seam_over_gate),
        "seam_worst_pair": seam_worst_pair,
        "seam_worst_class": (
            pair_payload_class(seam_worst_pair[0] - 1, seam_worst_pair[1] - 1)
            if seam_worst_pair
            else None
        ),
        "wiggle_max_m": round(wiggle_max, 3) if wiggle_max is not None else None,
        "facet_residual_worst_m": (
            round(worst_residual, 3) if worst_residual is not None else None
        ),
        "facet_residual_worst_facet": worst_facet,
        "facet_residuals_m": facet_residuals,
        "facets_unexplained": int(unexplained),
        "outline_offset_median_m": (
            round(float(np.median(offsets)), 3) if offsets is not None else None
        ),
        "outline_offset_p90_abs_m": (
            round(float(np.percentile(np.abs(offsets), 90)), 3)
            if offsets is not None
            else None
        ),
        "outline_samples": int(len(eave_offsets)),
        "label_disagreement_share": label_disagreement,
        "label_other_share": label_other,
    }
# Drawing registration: placing the emitted drawing on the aerial imagery.
#
# Diagnosis (2026-12-07, results-registration/ in the validation folder):
# the emitted drawing is offset from the roof in the aerial by a
# HOUSE-VARYING translation - measured best-fit shifts of the drawing
# outline against image edges ranged over both signs on both axes
# across the validation set (e.g. 2602 W 71st Pl: -0.8 m E / +0.6 m N
# against Esri z21, with outline and seams agreeing and the chamfer
# residual falling to ~0.10 m after the shift; 18100 SW 139th Ct:
# +0.95 m E / +0.4 m N; Maria: ~0.35 m; Hialeah 839: ~0.2 m). No single
# systematic emission bias exists to fix at the transform (H1 rejected);
# the offset lives in each house's drawing frame versus the imagery
# (H2/H3). The correction is therefore estimated per house, at
# emission time, by edge-matching the drawing outline against the
# SAME imagery the CRM renders under the drawing (the Sketch Editor's
# layers, mirrored from src/lib/satellite-map.ts: Broward County
# Aerials2026_V2 inside its extent, Esri World Imagery elsewhere) and
# applied as a rigid translation of placement only.
#
# Safety contract:
# - AUTOMATIC: no per-house constants; the shift is estimated fresh
#   from the imagery for every measurement.
# - BOUNDED: a shift is applied only when its magnitude is at most
#   REGISTRATION_MAX_SHIFT_M. A confident match LARGER than the bound
#   is not applied - it is flagged in the payload as a registration
#   warning, because a large offset means something else is wrong.
# - CONFIDENCE = SELF-CONSISTENCY (revised 2026-12-08): the first
#   version gated on the chamfer score improving by >= 20%. Fresh
#   measurements on the merged pipeline (results-alignment-fix/ in
#   the validation folder) showed that ratio measures the wrong
#   thing: it stays high whenever the house was already close (the
#   score cannot fall 20% for a 0.35 m correction) or when part of
#   the outline SHAPE is wrong (the wrong section's points sit far
#   from every edge at every shift), so the gate abstained on
#   exactly the houses that needed the correction (Maria est.
#   0.41 m, ratio 0.90; West Park est. 0.44 m, ratio 0.87; Miramar
#   est. 0.95 m, ratio 0.93) while the estimates themselves were
#   accurate. The confidence signal that separated every true
#   placement from every ambiguous one was split-half agreement:
#   fit two interleaved halves of the outline samples separately;
#   on every validation house the halves agreed with the full fit
#   to within 0.08 m when the placement signal was real. A shift
#   is therefore applied when the halves agree with the full
#   estimate within REGISTRATION_MAX_HALF_DISAGREEMENT_M; when
#   they disagree the placement is genuinely ambiguous and the
#   drawing is left alone with status "no_confident_match".
# - MAIN HOUSE ONLY: the fit runs on the main house's outline.
#   Near-flat appendage polygons (pitch below the cover-junction
#   threshold - patio covers and other detachable sections, the
#   same population _tag_detachable_sections splits out of the
#   headline) are excluded from the fit when the pitched house
#   still supplies at least half the drawn area: at Francisco the
#   drawn patio cover sits ~2 m from its own imagery edges and
#   dragged the whole-drawing estimate to (-0.82, -1.72), while
#   the main house alone fits (-0.54, -0.24) with split-half
#   agreement of 0.02 m. Excluded polygons are still translated
#   rigidly with the house; only the estimate ignores them.
# - FIT AND VERIFIED ON THE SHIPPED RINGS (revised 2026-12-09,
#   N3): the fit itself now runs on the final serialized rings —
#   the exact geometry that ships — not on the pre-conditioning
#   tiling, and an applied correction is re-estimated against
#   those same rings (translated) before the payload is built; if
#   the shipped drawing's own residual placement need exceeds
#   REGISTRATION_VERIFY_TOLERANCE_M, the translation is reverted
#   and the payload records "reverted_unverified" (see the
#   registration block in _facets_from_local_points for the Maria
#   stage-by-stage evidence: conditioning's simplification changed
#   the sample population enough to move the optimum 0.8 m on
#   Maria's near-flat chamfer surface, so a tiling fit could never
#   verify on the rings that ship).
# - SAME POPULATION, SAME QUANTITY (revised 2026-12-08, second
#   pass): the first verification round still failed on Maria and
#   Ave148 and abstained on Francisco, because fit and verification
#   were NOT measuring the same thing. The fit ran on the tiling
#   polygons, whose shared seams vanish into the union outline, so
#   it sampled the OUTLINE ONLY, with per-segment sampling whose
#   weights depended on each ring's vertex segmentation. The
#   verification ran on the serialized facet rings, which emission
#   conditioning separates by a hairline gap and sparsifies, so the
#   union "outline" leaked interior seam edges (Ave148: 90.7 m of
#   union exterior for a ~53 m outline) under different weights.
#   The two estimates legitimately disagreed: Maria fit (0.08,
#   -0.40) vs shipped-ring total need (-0.24, +0.24); Ave148 fit
#   (1.31, -0.13) vs (1.60, +0.30); Francisco's halves - each given
#   an independent GLOBAL search on a sparse half-sample - basin-
#   hopped in a repetitive tile field and disagreed by 0.30 m,
#   tripping the (unchanged) 0.25 m gate on a sane estimate. The
#   estimator now samples EVERY fit polygon's ring (outline AND
#   interior seams - the seams are real imagery features and pin
#   the placement where a generic outline repeats on neighbouring
#   houses) at uniform arc-length spacing, so fit and verification
#   see the same population up to the centimetres conditioning
#   moves vertices, and split-half agreement is measured by a
#   local search anchored at the full fit instead of two more
#   global searches. Replayed on the four recorded payloads, the
#   unified estimator reproduces the independent all-ring chamfer
#   on every house (Maria 0.32 m vs 0.34; Ave148 1.61 vs 1.63;
#   Francisco 0.85 vs 0.84; Weston residual 0.19 vs 0.24) with
#   split-half agreement <= 0.15 m and post-shift residuals
#   <= 0.05 m - fit and verification now agree by construction.
#   The same replay covers the run's three abstentions: Heron's
#   recorded estimate was already right (-1.0, +0.83) vs an
#   independent 1.28 m need and only its global half searches
#   disagreed (0.33 m); the anchored halves agree to 0.04 m and it
#   applies. sw302's recorded estimate was a WRONG BASIN - (0.77,
#   +2.39) against an independent (0.98, -2.56): the symmetric hip
#   outline alone ties north/south, and the seam population breaks
#   the tie - the unified estimator estimates (0.92, -2.56),
#   halves agreeing to 0.15 m, and the 2.72 m magnitude is then
#   honestly flagged_large_offset instead of silently abstained.
#   NW60 (the weak-ratio house the old chamfer-ratio gate would
#   have rejected at 0.803) keeps its correction and improves it:
#   the unified estimate on its shipped rings is the residual the
#   old verification missed, (-0.01, +0.71) vs independent
#   (+0.02, +0.74), leaving a 0.03 m post-shift residual. One
#   honest limit: Heron's FIT now applies its correct estimate,
#   but its drawing's shape is so wrong (worst seam 5.4 m off,
#   chamfer 19 px at best) that a verification replay on its
#   shifted rings still finds the shipped geometry unverifiable -
#   there the revert, if it fires, is the safety contract judging
#   a genuinely broken drawing, not the old population mismatch:
#   fit and verification at least now disagree about the same
#   quantity, and the fit estimate recorded in the payload is the
#   trustworthy one either way.
# - NON-DISTORTING: the translation is applied to the drawing
#   polygons after every total (areas, edge lengths, gutter lengths)
#   has been measured on the untranslated geometry, and a rigid
#   translation cannot change lengths, areas or pitches anyway.
# - FAIL-SAFE: any failure (no network, no tiles, undecodable image)
#   leaves the drawing exactly as it was and records status
#   "unavailable" in the registration info.
# ---------------------------------------------------------------------------
REGISTRATION_MAX_SHIFT_M = float(os.getenv("REGISTRATION_MAX_SHIFT_M", "2.5"))
REGISTRATION_SEARCH_M = 2.5
REGISTRATION_MAX_HALF_DISAGREEMENT_M = 0.25
REGISTRATION_ALIGNED_TOLERANCE_M = 0.10
# Spacing of the chamfer samples along each facet ring (see the
# population note in _estimate_registration_shift): samples are laid
# by cumulative arc length, so the spacing - never the ring's vertex
# segmentation - decides the sample population.
REGISTRATION_SAMPLE_SPACING_M = 0.4
# Split-half agreement is measured by a LOCAL search anchored at the
# full fit (see _registration_local_shift): each half may re-settle
# within this radius of the full estimate, but may not basin-hop to
# a different roof in a repetitive edge field.
REGISTRATION_HALF_ANCHOR_RADIUS_M = 0.75
# An applied correction is verified against the shipped rings (see
# the verification block in _facets_from_local_points): it is kept
# only when the shipped drawing's own residual placement need is at
# most this. 0.25 m is the split-half agreement scale - a residual
# larger than the estimator's own self-consistency means the
# correction cannot be trusted on the geometry that ships.
REGISTRATION_VERIFY_TOLERANCE_M = 0.25
REGISTRATION_ESRI_TILE_URL = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/"
    "World_Imagery/MapServer/tile/{z}/{y}/{x}"
)
REGISTRATION_ESRI_ZOOM = 21
REGISTRATION_BROWARD_TILE_URL = (
    "https://tiles.arcgis.com/tiles/JMAJrTsHNLrSsWf5/arcgis/rest/services/"
    "Aerials2026_V2/MapServer/tile/{z}/{y}/{x}"
)
REGISTRATION_BROWARD_ZOOM = 20
# Broward County aerial extent, mirrored from src/lib/satellite-map.ts
# (BROWARD_AERIAL_EXTENT): inside it the CRM tries the county layer
# first, so registration must be measured against the same layer.
REGISTRATION_BROWARD_EXTENT = (25.9567, 26.3638, -80.4590, -80.0700)


def _mercator_global_px(lon: float, lat: float, zoom: int) -> tuple[float, float]:
    scale = 256.0 * (2 ** zoom)
    x = (lon + 180.0) / 360.0 * scale
    lat_rad = math.radians(lat)
    y = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * scale
    return x, y


def _registration_source(lat: float, lon: float) -> tuple[str, int, str]:
    """The tile layer the CRM renders under the drawing at this point."""
    min_lat, max_lat, min_lon, max_lon = REGISTRATION_BROWARD_EXTENT
    if min_lat <= lat <= max_lat and min_lon <= lon <= max_lon:
        return REGISTRATION_BROWARD_TILE_URL, REGISTRATION_BROWARD_ZOOM, "broward_county"
    return REGISTRATION_ESRI_TILE_URL, REGISTRATION_ESRI_ZOOM, "esri_world_imagery"


def _registration_edge_dt(
    template: str, zoom: int, lat: float, lon: float, half_m: float
) -> tuple[Any, float, float, float] | None:
    """Stitch the imagery window around (lat, lon) and return
    (distance transform of strong image edges, origin global px x,
    origin global px y, metres per pixel). None on any failure."""
    from io import BytesIO

    from PIL import Image
    from scipy import ndimage

    mpp = 156543.03392 * math.cos(math.radians(lat)) / (2 ** zoom)
    half_px = int(half_m / mpp) + 40
    cx, cy = _mercator_global_px(lon, lat, zoom)
    x0, y0, x1, y1 = cx - half_px, cy - half_px, cx + half_px, cy + half_px
    tx0, ty0 = int(x0 // 256), int(y0 // 256)
    tx1, ty1 = int(x1 // 256), int(y1 // 256)
    canvas = Image.new("L", ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256))
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            url = template.format(z=zoom, y=ty, x=tx)
            response = httpx.get(
                url, timeout=15.0, follow_redirects=True,
                headers={"User-Agent": USER_AGENT},
            )
            response.raise_for_status()
            tile = Image.open(BytesIO(response.content)).convert("L")
            if tile.size != (256, 256):
                return None
            canvas.paste(tile, ((tx - tx0) * 256, (ty - ty0) * 256))
    img = canvas.crop((int(x0 - tx0 * 256), int(y0 - ty0 * 256),
                       int(x1 - tx0 * 256), int(y1 - ty0 * 256)))
    gray = np.asarray(img, dtype=float)
    grad = np.hypot(ndimage.sobel(gray, axis=1), ndimage.sobel(gray, axis=0))
    edges = grad > np.percentile(grad, 92)
    if edges.sum() < 200:
        return None
    return ndimage.distance_transform_edt(~edges), x0, y0, mpp


def _registration_best_shift(dt: Any, pts_px: Any, mpp: float) -> tuple[float, float, float, float]:
    """Grid-search the translation (metres east, metres north) that
    minimises the mean distance from the sampled drawing points to
    the nearest strong image edge. Returns
    (dx_m, dy_m, score_at_zero_px, score_at_best_px)."""
    from scipy import ndimage

    def score(dx_m: float, dy_m: float) -> float:
        xs = pts_px[:, 0] + dx_m / mpp
        ys = pts_px[:, 1] - dy_m / mpp
        vals = ndimage.map_coordinates(dt, [ys, xs], order=1, mode="constant", cval=20.0)
        return float(vals.mean())

    score0 = score(0.0, 0.0)
    best = (0.0, 0.0, score0)
    step = 0.15
    grid = np.arange(-REGISTRATION_SEARCH_M, REGISTRATION_SEARCH_M + 1e-9, step)
    for dx_m in grid:
        for dy_m in grid:
            s = score(float(dx_m), float(dy_m))
            if s < best[2]:
                best = (float(dx_m), float(dy_m), s)
    bx, by, bs = best
    for dx_m in np.arange(bx - step, bx + step + 1e-9, 0.03):
        for dy_m in np.arange(by - step, by + step + 1e-9, 0.03):
            s = score(float(dx_m), float(dy_m))
            if s < bs:
                bx, by, bs = float(dx_m), float(dy_m), s
    return bx, by, score0, bs


def _registration_ring_samples(
    ring: list[tuple[float, float]], spacing_m: float
) -> list[tuple[float, float]]:
    """Sample a closed ring uniformly by arc length: one sample
    every spacing_m metres of perimeter, starting at the first
    vertex, regardless of how the ring is segmented into vertices.
    The same geometric ring therefore yields the same sample
    population (up to the starting phase) whether it arrives as a
    tiling polygon with shared junction vertices or as a serialized
    facet ring that emission conditioning sparsified and separated
    by its hairline gap - the property that lets the placement fit
    and the shipped-ring verification measure the same quantity."""
    if len(ring) < 2 or spacing_m <= 0:
        return []
    perimeter = 0.0
    segments: list[tuple[float, float, float, float, float]] = []
    for (ax, ay), (bx, by) in zip(ring, ring[1:]):
        length = math.hypot(bx - ax, by - ay)
        if length <= 0:
            continue
        segments.append((ax, ay, bx, by, length))
        perimeter += length
    if perimeter <= 0:
        return []
    n = max(8, int(perimeter / spacing_m))
    samples: list[tuple[float, float]] = []
    seg_idx = 0
    seg_start = 0.0  # arc length at the start of segments[seg_idx]
    for i in range(n):
        target = perimeter * i / n
        while (
            seg_idx < len(segments) - 1
            and seg_start + segments[seg_idx][4] < target
        ):
            seg_start += segments[seg_idx][4]
            seg_idx += 1
        ax, ay, bx, by, length = segments[seg_idx]
        frac = (target - seg_start) / length if length > 0 else 0.0
        frac = min(1.0, max(0.0, frac))
        samples.append((ax + (bx - ax) * frac, ay + (by - ay) * frac))
    return samples


def _registration_local_shift(
    dt: Any, pts_px: Any, mpp: float,
    anchor: tuple[float, float], radius_m: float,
) -> tuple[float, float]:
    """The best shift for a sample subset WITHIN radius_m of an
    anchor shift, by pattern search with shrinking steps. Split-half
    agreement is measured this way - anchored at the full fit -
    because the question the gate asks is whether each half of the
    samples supports the SAME basin the full fit chose. Two more
    independent global searches answer a different, harder question
    (can a sparse half find the basin alone in a repetitive edge
    field?) and basin-hop on exactly the houses whose full fit is
    sound: on Maria's shipped rings the old global halves landed
    2.7 m apart while the full estimate sat 0.05 m from the
    independent chamfer. A half whose local optimum still walks to
    the edge of the anchor radius is genuinely unsupported, and its
    distance from the full fit still trips the agreement gate."""
    from scipy import ndimage

    def score(dx_m: float, dy_m: float) -> float:
        xs = pts_px[:, 0] + dx_m / mpp
        ys = pts_px[:, 1] - dy_m / mpp
        vals = ndimage.map_coordinates(dt, [ys, xs], order=1, mode="constant", cval=20.0)
        return float(vals.mean())

    bx, by = float(anchor[0]), float(anchor[1])
    bs = score(bx, by)
    step = 0.15
    while step >= 0.02:
        improved = False
        for ddx, ddy in (
            (step, 0.0), (-step, 0.0), (0.0, step), (0.0, -step),
            (step, step), (step, -step), (-step, step), (-step, -step),
        ):
            nx, ny = bx + ddx, by + ddy
            if abs(nx - anchor[0]) > radius_m or abs(ny - anchor[1]) > radius_m:
                continue
            s = score(nx, ny)
            if s < bs - 1e-9:
                bx, by, bs = nx, ny, s
                improved = True
                break
        if not improved:
            step /= 2.0
    return bx, by


def _registration_fit_polygons(
    drawing_polygons: list[Polygon],
    polygon_pitches: list[float] | None,
) -> tuple[list[Polygon], int]:
    """The polygons whose outline drives the placement fit: the main
    house only. Near-flat appendage polygons (pitch below the
    cover-junction threshold) are excluded when the remaining
    polygons still supply at least half the total drawn area - a
    flat-roofed house keeps its full fit. Returns (fit polygons,
    number excluded). Any doubt (no pitches, length mismatch, no
    pitched majority) fits everything."""
    valid = [p for p in drawing_polygons if p is not None and not p.is_empty]
    if (
        polygon_pitches is None
        or len(polygon_pitches) != len(drawing_polygons)
    ):
        return valid, 0
    pairs = [
        (p, polygon_pitches[i])
        for i, p in enumerate(drawing_polygons)
        if p is not None and not p.is_empty
    ]
    steep = [
        p for p, pitch in pairs
        if pitch is None or float(pitch) >= _COVER_JUNCTION_FLAT_PITCH_DEG
    ]
    n_flat = len(pairs) - len(steep)
    if not n_flat or not steep:
        return valid, 0
    total_area = sum(p.area for p, _ in pairs)
    steep_area = sum(p.area for p in steep)
    if total_area > 0 and steep_area >= 0.5 * total_area:
        return steep, n_flat
    return valid, 0


def _registration_fetch_dt(
    template: str, zoom: int, lat: float, lon: float, half_m: float,
    dt_cache: dict[str, Any] | None,
) -> tuple[Any, float, float, float] | None:
    """The edge-DT fetch behind _estimate_registration_shift, with a
    caller-owned one-entry cache: the placement fit and its
    verification run seconds apart on the same house, and the second
    fetch of the same tiles is pure waste (and a second chance for
    the tile CDN to answer differently). Reuse requires the same
    layer and a centre within a few metres - the two fits' outlines
    differ by the applied shift and centimetres of conditioning."""
    if dt_cache is not None and dt_cache.get("fetched") is not None:
        (ct, cz, clat, clon, chalf), fetched = dt_cache["fetched"]
        if (
            (ct, cz) == (template, zoom)
            and abs(clat - lat) < 5e-5
            and abs(clon - lon) < 7e-5
            and chalf >= half_m - 1.0
        ):
            return fetched
    fetched = _registration_edge_dt(template, zoom, lat, lon, half_m)
    if dt_cache is not None and fetched is not None:
        dt_cache["fetched"] = ((template, zoom, lat, lon, half_m), fetched)
    return fetched


def _estimate_registration_shift(
    drawing_polygons: list[Polygon], from_local: Transformer,
    polygon_pitches: list[float] | None = None,
    dt_cache: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Estimate the rigid placement correction for a finished drawing.

    Returns an info dict; "applied" is True only when a bounded,
    confident correction was found, with dx_m/dy_m (local-frame
    metres: +x east, +y north) to translate the drawing by. Never
    raises: every failure mode degrades to no shift."""
    info: dict[str, Any] = {
        "status": "not_run", "applied": False, "dx_m": 0.0, "dy_m": 0.0,
        "magnitude_m": 0.0, "warning": None,
    }
    try:
        if os.getenv("ROOF_REGISTRATION_CORRECTION", "1") == "0":
            info["status"] = "disabled"
            return info
        from shapely.ops import unary_union

        valid = [p for p in drawing_polygons if p is not None and not p.is_empty]
        if not valid:
            info["status"] = "no_drawing"
            return info
        fit_polygons, n_excluded = _registration_fit_polygons(
            drawing_polygons, polygon_pitches
        )
        info["fit_polygon_count"] = len(fit_polygons)
        info["excluded_near_flat_polygons"] = n_excluded
        outline = unary_union(fit_polygons)
        # Sample EVERY fit polygon's ring - the outline AND the
        # interior seams - uniformly by arc length. This population
        # is the quantity both the placement fit and the shipped-ring
        # verification measure: the tiling polygons and the
        # serialized facet rings carry the same rings, and uniform
        # arc-length sampling makes the population independent of
        # each ring's vertex segmentation and of the hairline gaps
        # emission conditioning cuts between facets (see the design
        # comment above for the fit/verify disagreement this fixes).
        samples_local: list[tuple[float, float]] = []
        for part in fit_polygons:
            samples_local.extend(
                _registration_ring_samples(
                    list(part.exterior.coords), REGISTRATION_SAMPLE_SPACING_M
                )
            )
        info["sample_count"] = len(samples_local)
        info["sample_population"] = "facet_rings"
        if len(samples_local) < 40:
            info["status"] = "insufficient_outline"
            return info
        centroid = outline.centroid
        clon, clat = from_local.transform(centroid.x, centroid.y)
        template, zoom, source = _registration_source(float(clat), float(clon))
        info["source"] = source
        info["zoom"] = zoom
        minx, miny, maxx, maxy = outline.bounds
        half_m = max(maxx - minx, maxy - miny) / 2.0 + 12.0
        fetched = _registration_fetch_dt(
            template, zoom, float(clat), float(clon), half_m, dt_cache
        )
        if fetched is None:
            info["status"] = "unavailable"
            return info
        dt, origin_x, origin_y, mpp = fetched
        pts = []
        for x, y in samples_local:
            lon, lat = from_local.transform(x, y)
            gx, gy = _mercator_global_px(lon, lat, zoom)
            pts.append((gx - origin_x, gy - origin_y))
        pts_px = np.array(pts)
        dx_m, dy_m, score0, score_best = _registration_best_shift(dt, pts_px, mpp)
        magnitude = math.hypot(dx_m, dy_m)
        info.update({
            "score_before_px": round(score0, 2),
            "score_after_px": round(score_best, 2),
            "score_ratio": round(score_best / score0, 3) if score0 > 0 else None,
            "estimated_dx_m": round(dx_m, 2),
            "estimated_dy_m": round(dy_m, 2),
            "estimated_magnitude_m": round(magnitude, 2),
        })
        if magnitude <= REGISTRATION_ALIGNED_TOLERANCE_M:
            info["status"] = "aligned"
            return info
        # Confidence: split-half self-consistency. The samples run
        # sequentially around the facet rings, so the even/odd halves
        # are two spatially interleaved measurements of the same
        # placement; a real offset reproduces in both, an ambiguous
        # edge field does not. Each half is re-settled by a LOCAL
        # search anchored at the full fit (see
        # _registration_local_shift): agreement measures whether
        # both halves support the full fit's basin, not whether a
        # sparse half can find that basin alone in a repetitive
        # edge field - the old global half searches basin-hopped on
        # Maria (halves 2.7 m apart on a sound full fit) and on
        # Francisco (0.30 m, tripping this gate on a sane estimate).
        half_disagreement = None
        if len(pts_px) >= 80:
            ex, ey = _registration_local_shift(
                dt, pts_px[0::2], mpp, (dx_m, dy_m),
                REGISTRATION_HALF_ANCHOR_RADIUS_M,
            )
            ox, oy = _registration_local_shift(
                dt, pts_px[1::2], mpp, (dx_m, dy_m),
                REGISTRATION_HALF_ANCHOR_RADIUS_M,
            )
            half_disagreement = max(
                math.hypot(dx_m - ex, dy_m - ey),
                math.hypot(dx_m - ox, dy_m - oy),
            )
            info["half_disagreement_m"] = round(half_disagreement, 3)
        if (
            half_disagreement is not None
            and half_disagreement > REGISTRATION_MAX_HALF_DISAGREEMENT_M
        ):
            info["status"] = "no_confident_match"
            return info
        if magnitude > REGISTRATION_MAX_SHIFT_M:
            info["status"] = "flagged_large_offset"
            info["warning"] = (
                f"Registration offset estimated at {magnitude:.2f} m exceeds the "
                f"{REGISTRATION_MAX_SHIFT_M:.1f} m safe bound; drawing left "
                "unshifted for review."
            )
            return info
        info["status"] = "applied"
        info["applied"] = True
        info["dx_m"] = round(dx_m, 3)
        info["dy_m"] = round(dy_m, 3)
        info["magnitude_m"] = round(magnitude, 2)
        return info
    except Exception:  # noqa: BLE001 - registration must never break a measurement
        info["status"] = "unavailable"
        info["applied"] = False
        info["dx_m"] = 0.0
        info["dy_m"] = 0.0
        return info


def _translate_drawing_geometry(
    drawing_polygons: list[Polygon],
    raw_facets: list[dict[str, Any]],
    drawing_extension: dict[str, Any],
    drawing_gutters: dict[str, Any],
    dx: float,
    dy: float,
) -> list[Polygon]:
    """Rigidly translate every local-frame geometry that feeds the
    lat/lon emission by (dx, dy) metres. Totals were measured before
    this runs and a translation cannot change them; only placement
    moves. Returns the translated drawing polygons."""
    from shapely.affinity import translate

    moved = [
        translate(p, xoff=dx, yoff=dy) if p is not None and not p.is_empty else p
        for p in drawing_polygons
    ]
    for facet in raw_facets:
        facet["boundary_xy"] = [
            [round(float(x) + dx, 3), round(float(y) + dy, 3)]
            for x, y in facet.get("boundary_xy", [])
        ]
    for desc in drawing_extension.get("discovered", []):
        region = desc.get("region")
        if region is not None and not region.is_empty:
            desc["region"] = translate(region, xoff=dx, yoff=dy)
        curved = desc.get("curved")
        if curved and curved.get("centre") is not None:
            cx, cy = curved["centre"]
            curved["centre"] = (cx + dx, cy + dy)
    for downspout in drawing_gutters.get("downspouts", []):
        if "x" in downspout and "y" in downspout:
            downspout["x"] = float(downspout["x"]) + dx
            downspout["y"] = float(downspout["y"]) + dy
    return moved


def _shift_serialized_facets(
    all_facets: list[dict[str, Any]],
    gutters: dict[str, Any] | None,
    to_local: Transformer,
    from_local: Transformer,
    dx: float,
    dy: float,
) -> None:
    """Rigidly shift the SERIALIZED facets by (dx, dy) local metres:
    every emitted lat/lon ring and gutter downspout position moves,
    elevations, areas and totals are untouched — a rigid translation
    never changes them. This is the only translation the shipped
    drawing ever receives: registration is estimated on these rings
    (see the registration block in _facets_from_local_points), so
    the geometry the estimator judges and the geometry that ships
    are the same rings, before and after this shift."""

    def shift(lat: float, lon: float) -> tuple[float, float]:
        x, y = to_local.transform(lon, lat)
        nlon, nlat = from_local.transform(x + dx, y + dy)
        return round(float(nlat), 7), round(float(nlon), 7)

    for facet in all_facets:
        ring = facet.get("boundary_latlon") or []
        shifted = []
        for point in ring:
            nlat, nlon = shift(float(point[0]), float(point[1]))
            shifted.append([nlat, nlon, *point[2:]])
        facet["boundary_latlon"] = shifted
    if gutters:
        for downspout in gutters.get("downspouts", []):
            if "lat" in downspout and "lon" in downspout:
                nlat, nlon = shift(
                    float(downspout["lat"]), float(downspout["lon"])
                )
                downspout["lat"] = nlat
                downspout["lon"] = nlon


def _revert_registration_translation(
    all_facets: list[dict[str, Any]],
    gutters: dict[str, Any] | None,
    to_local: Transformer,
    from_local: Transformer,
    dx: float,
    dy: float,
) -> None:
    """Undo an applied registration translation on the SERIALIZED
    facets: shift every emitted lat/lon back by (dx, dy) local
    metres, gutter downspout positions included. Elevations, areas
    and totals are untouched - a rigid translation never changed
    them, and neither does its reversal."""
    _shift_serialized_facets(all_facets, gutters, to_local, from_local, -dx, -dy)


def _facets_from_local_points(
    unique_points: np.ndarray,
    polygon: Polygon,
    to_local: Transformer,
    from_local: Transformer,
    ring_points: np.ndarray | None = None,
    footprint_provider: str | None = None,
    registration: bool = False,
    registration_out: dict[str, Any] | None = None,
    scout_points: np.ndarray | None = None,
    scout_out: dict[str, Any] | None = None,
    fit_clip_m: float = 0.75,
    allow_scout_extension: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, float] | None, bool, dict[str, Any] | None, dict[str, Any] | None]:
    """Fit roof planes to deduplicated local-metric points and express each
    facet boundary back in lat/lon with modeled elevations. Ring points
    (already in local coordinates) never enter fitting; they only evidence
    overhang growth in _fit_facets. The footprint provider decides whether
    that growth may fire (see ROOF_OUTLINE_PROVIDERS). Returns
    (facets, edge_lengths, drawing_ready, gutters): the gutters are
    measured on the shipped drawing when one exists, else on the
    fitted hulls (see _compute_gutters_from_facets); None when the
    gutter measurement itself failed, which never voids the facets
    or the totals."""
    footprint_local = _transform_polygon(polygon, to_local)
    pair_classes: dict[tuple[int, int], str] = {}
    raw_facets = _fit_facets(
        unique_points, footprint_local, ring_points=ring_points,
        footprint_provider=footprint_provider,
        pair_classes_out=pair_classes,
        fit_clip_m=fit_clip_m,
    )
    # Scout extension (NW60): the first fit's planes are the
    # evidence standard for the scout pool (see
    # _scout_footprint_extension). When they evidence a truncated
    # footprint, the working footprint extends over the patch, the
    # pools are re-split against it — fit pool inside extended
    # + 0.75 m, ring pool out to extended + 1.5 m, exactly the
    # split the gathering paths apply to an untruncated footprint
    # — and the fit is redone on the extended footprint. Everything
    # downstream (drawing partition, registration, gutters) then
    # works on the extended footprint and pools. Unaccepted scout
    # points never join either pool.
    # Round 5, item 2: appendage growth measured in the scout
    # block below, applied after the drawing partition (the
    # partition must run on the first fit exactly as the
    # no-extension run's did).
    appendage_growth: tuple | None = None
    # A parcel-bounded footprint (round 7) is an exact legal
    # boundary, not a truncated trace: the roof surface continuing
    # past it is the neighbour's unit, and the scout extension —
    # built for footprints the providers truncated — would read
    # the continuation as a truncation and undo the bound (at
    # Ballantrae it re-extended the 1,669.5 sq ft unit share by
    # 1,136.7 sq ft of the strip). The caller disables it there.
    if allow_scout_extension and scout_points is not None and len(scout_points) and raw_facets:
        planes = [
            tuple(facet["plane_model"]["z_equals_ax_plus_by_plus_c"])
            for facet in raw_facets
        ]
        # Appendage evidence (round 4): a near-flat attached
        # structure the footprint truncates (SW302's patio cover)
        # is explained by no fitted plane, so the general
        # extension cannot see its territory. The general
        # extension runs first, exactly as before; only when it
        # finds nothing does the appendage path try the planes
        # _scout_appendage_planes detected in the out-of-footprint
        # pools, each through _appendage_footprint_extension.
        appendage_planes = _scout_appendage_planes(
            footprint_local, unique_points, ring_points, scout_points,
            planes,
        )
        extension = _scout_footprint_extension(
            footprint_local, unique_points, ring_points, scout_points,
            planes,
        )
        appendage_plane_used = None
        if extension is None:
            for app_plane, app_centroid in appendage_planes:
                extension = _appendage_footprint_extension(
                    footprint_local, unique_points, ring_points,
                    scout_points, app_plane, app_centroid,
                )
                if extension is not None:
                    appendage_plane_used = app_plane
                    break
        if extension is not None:
            effective, accepted_scout = extension
            parts = [
                part
                for part in (unique_points, ring_points, accepted_scout)
                if part is not None and len(part)
            ]
            combined = _deduplicate_lidar_points(np.vstack(parts))
            # Round 5, item 2: when the APPENDAGE path produced the
            # extension and its territory measures cleanly on the
            # plane's own evidence, grow only the appendage facet
            # (applied after the drawing partition, see
            # _apply_appendage_growth) and leave the main house's
            # fit, pools and footprint exactly as first measured —
            # round 4's whole-roof refit on the extended footprint
            # re-segmented the main house it had already measured
            # correctly (SW302 main +45.5 sq ft). The general scout
            # extension (NW60's truncated footprint) still refits:
            # there the FOOTPRINT was wrong, not one facet's
            # territory.
            growth_parts: list = []
            if appendage_plane_used is not None:
                growth_parts = _appendage_growth_parts(
                    combined,
                    effective,
                    planes,
                    [Polygon(facet["boundary_xy"]) for facet in raw_facets],
                    appendage_plane_used,
                )
            if growth_parts:
                appendage_growth = (growth_parts, appendage_plane_used)
                if scout_out is not None:
                    scout_out.update({
                        "extended": True,
                        "appendage_planes": len(appendage_planes),
                        "patch_area_sqft": round(
                            (effective.area - footprint_local.area)
                            * _SQFT_PER_SQM,
                            1,
                        ),
                        "accepted_points": int(len(accepted_scout)),
                        "footprint_area_sqft": round(
                            footprint_local.area * _SQFT_PER_SQM, 1
                        ),
                        "effective_area_sqft": round(
                            effective.area * _SQFT_PER_SQM, 1
                        ),
                        "appendage_growth_sqft": round(
                            sum(surface for _p, surface, _pts in growth_parts),
                            1,
                        ),
                        "appendage_growth_parts": len(growth_parts),
                    })
            else:
                fit_mask = contains_xy(
                    effective.buffer(0.75), combined[:, 0], combined[:, 1]
                )
                ring_mask = contains_xy(
                    effective.buffer(OVERHANG_RING_M),
                    combined[:, 0],
                    combined[:, 1],
                ) & ~fit_mask
                if fit_mask.any():
                    if scout_out is not None:
                        scout_out.update({
                            "extended": True,
                            "appendage_planes": len(appendage_planes),
                            "patch_area_sqft": round(
                                (effective.area - footprint_local.area)
                                * _SQFT_PER_SQM,
                                1,
                            ),
                            "accepted_points": int(len(accepted_scout)),
                            "footprint_area_sqft": round(
                                footprint_local.area * _SQFT_PER_SQM, 1
                            ),
                            "effective_area_sqft": round(
                                effective.area * _SQFT_PER_SQM, 1
                            ),
                        })
                    footprint_local = effective
                    unique_points = combined[fit_mask]
                    ring_points = combined[ring_mask]
                    pair_classes = {}
                    raw_facets = _fit_facets(
                        unique_points, footprint_local, ring_points=ring_points,
                        footprint_provider=footprint_provider,
                        pair_classes_out=pair_classes,
                        fit_clip_m=fit_clip_m,
                    )
    # Phase 5j: the emitted-totals engine's step gate indexes the
    # final facet list exactly as the drawing attempts indexed
    # theirs — fitted facets first, discovered facets appended —
    # so the fitted count is captured before the Phase 4 extension
    # below appends the discovered ones.
    n_fitted_facets = len(raw_facets)
    edge_lengths = _compute_edge_lengths(
        raw_facets, frozen_pair_classes=pair_classes
    )
    # D6: the fitted-geometry totals are the not-ready fallback
    # (see the quality veto at the end of this function): keep
    # them untouched by the drawing-path replacements below.
    fitted_edge_lengths = edge_lengths
    # Serialize the boundary from drawing-conditioned copies of the
    # facet rings (see _condition_polygons_for_emission): the pitches
    # above come from the fitted geometry, and the lat/lon rendering
    # of the rings is conditioned so the CRM drawing path accepts it
    # as emitted. The rendering itself is the exact-shape partition
    # of the roof outline (see _drawing_partition): the sketch shows
    # the footprint outline tiled by the facets with straight
    # plane-intersection seams, not LiDAR hull traces. When the
    # partition covers every facet, the edge totals are re-measured
    # on the drawing's boundary graph (the totals then describe the
    # shipped lines, classified by the local chord test) and replace
    # the fitted-geometry totals above — and, since the baseline
    # audit (2026-12-07, fix (b)), the reported AREA derives from
    # the emitted rings too: each facet's area is recomputed from
    # its shipped ring below, so the headline summed in
    # _structure_roof_payload equals the drawing sum by
    # construction. The fitted-geometry area survives as the
    # diagnostic `area_sqft_fitted`.
    fitted_polygons = [Polygon(facet["boundary_xy"]) for facet in raw_facets]
    drawing_totals: dict[str, float] = {}
    drawing_extension: dict[str, Any] = {}
    drawing_gutters: dict[str, Any] = {}
    drawing_edge_review: dict[str, Any] = {}
    drawing_polygons, drawing_ready = _drawing_partition(
        fitted_polygons,
        [
            tuple(facet["plane_model"]["z_equals_ax_plus_by_plus_c"])
            for facet in raw_facets
        ],
        footprint_local,
        footprint_provider,
        pitches=[float(facet["pitch_degrees"]) for facet in raw_facets],
        totals_out=drawing_totals,
        points=unique_points,
        facet_areas_sqft=[float(facet["area_sqft"]) for facet in raw_facets],
        extension_out=drawing_extension,
        gutters_out=drawing_gutters,
        edge_review_out=drawing_edge_review,
        # The scout extension and the cloud outline growth are the
        # two stages that reach past the footprint for more roof;
        # both are disabled together for an exact (parcel-bounded)
        # boundary, which the caller signals by withholding the
        # scout extension.
        exact_boundary=not allow_scout_extension,
    )
    if drawing_ready and drawing_totals:
        edge_lengths = drawing_totals
    # Registration is DEFERRED until after emission conditioning,
    # serialization and the converter-frame repair (see the
    # registration block below): the fit must judge the exact rings
    # that ship. Estimating here, on the pre-conditioning tiling,
    # judged a different sample population than the shipped rings —
    # conditioning's shared-graph simplification cuts corners on
    # some facets (Maria: facet perimeters 35.85→33.44 m and
    # 21.91→18.48 m, individual ring samples displaced up to
    # 1.58 m, 386→368 samples), and on Maria's near-flat chamfer
    # surface that population change alone moved the estimator's
    # optimum by (−0.54, −0.57) m: the tiling fit applied
    # (−0.19, +0.20) while the shipped rings still needed
    # (−0.92, −0.17), so verification reverted the correction and
    # the payload shipped 0.95 m off. Every total above was measured
    # on the untranslated geometry, and the translation applied
    # below is rigid, so no area, length or pitch can move.
    reg_dt_cache: dict[str, Any] = {}
    reg_info: dict[str, Any] = {}
    if drawing_extension:
        # Phase 4 upgrade accepted: apply the discovery area
        # transfers to the carved facets and serialize the
        # discovered planes as facets in their own right (same
        # schema the fitter emits; their boundary_xy is the
        # labelling region, used only as the conditioning fallback
        # ring — the drawing polygon itself is the surgeried one).
        for index, area in enumerate(
            drawing_extension["areas_sqft"][: len(raw_facets)]
        ):
            if abs(area - raw_facets[index]["area_sqft"]) > 1e-9:
                raw_facets[index]["area_sqft"] = round(float(area), 1)
                raw_facets[index]["squares"] = round(float(area) / 100.0, 3)
        for desc in drawing_extension["discovered"]:
            a, b, c = desc["plane"]
            region_part = _largest_polygon_part(desc["region"])
            ring_source = region_part if region_part is not None else desc["region"]
            raw_facets.append({
                "id": "facet-disc",
                "point_count": desc["point_count"],
                "fit_rmse_m": round(float(desc["fit_rmse_m"]), 4),
                "pitch_degrees": round(float(desc["pitch_degrees"]), 2),
                "pitch_rise_per_12": round(math.hypot(a, b) * 12.0, 2),
                "azimuth_degrees": round(
                    (math.degrees(math.atan2(-a, -b)) + 360.0) % 360.0, 1
                ),
                "area_sqft": round(float(desc["area_sqft"]), 1),
                "squares": round(float(desc["area_sqft"]) / 100.0, 3),
                "plane_model": {
                    "z_equals_ax_plus_by_plus_c": [
                        float(a), float(b), float(c)
                    ]
                },
                "boundary_xy": [
                    [round(float(x), 3), round(float(y), 3)]
                    for x, y in ring_source.exterior.coords
                ],
            })
            if desc.get("curved"):
                # Phase 5d: the facet ships its arc-chord polygon
                # (shape-correct in the segment-based drawing) plus
                # a compact curved descriptor. The drawing model
                # has no curved flag today; a future one would let
                # the CRM render the rim as a true arc and label
                # the facet's pitch as a cone's constant slope
                # rather than the tangent pseudo-plane's azimuth.
                surf = desc["curved"]
                public: dict[str, Any] = {"kind": surf["kind"]}
                if surf["kind"] == "cone":
                    clon, clat = from_local.transform(*surf["centre"])
                    public["centre_lat"] = round(float(clat), 7)
                    public["centre_lon"] = round(float(clon), 7)
                    public["slope"] = round(float(surf["slope"]), 3)
                public["radius_m"] = round(float(surf["radius_m"]), 2)
                raw_facets[-1]["curved"] = public
                raw_facets[-1]["_surface"] = surf
    if drawing_extension.get("discovered"):
        # N2 (fix round 2): the fitted totals above were measured
        # before the drawing partition appended its discovered
        # facets, so every seam and perimeter stretch involving a
        # discovered facet was invisible to them — and on a vetoed
        # drawing those totals are what ships. Measured on the
        # fix-round-1 fresh runs: Francisco fitted only 3 of its 6
        # shipped facets (hip 0.0 shipped against a pro 56.5 — the
        # hip seams all touch discovered facets) and SW302 only 2
        # of 5 (valley 0.0 against a pro 26.5). Re-measure the
        # fitted fallback over the full facet set (fitted +
        # discovered, the discovered ones on their region rings
        # and planes, exactly as the gutter mirror already reads
        # them); the drawing-ready path keeps its own totals.
        _refitted = _compute_edge_lengths(
            raw_facets, frozen_pair_classes=pair_classes
        )
        if _refitted is not None:
            fitted_edge_lengths = _refitted
            if not drawing_ready:
                edge_lengths = _refitted
    # Gutters: the drawing's own when one shipped, else the fitted
    # hulls' (the hull path ships _compute_edge_lengths totals, so
    # its gutters reconcile against those, not against graph
    # totals — _compute_gutters_from_facets mirrors that loop
    # segment for segment, where the outline-interval method
    # undercounts hulls that do not tile the outline. The
    # reconciliation below records the difference either way).
    # A gutter failure degrades to None and never touches the
    # facets or the totals.
    gutters: dict[str, Any] | None = None
    try:
        if drawing_ready and drawing_gutters:
            gutters = drawing_gutters
        else:
            gutters = _compute_gutters_from_facets(
                raw_facets,
                frozen_pair_classes=pair_classes,
                measured_totals=edge_lengths,
            )
    except Exception:  # noqa: BLE001 — gutters never void a measurement
        gutters = None
    if gutters:
        for downspout in gutters.get("downspouts", []):
            lon, lat = from_local.transform(downspout.pop("x"), downspout.pop("y"))
            downspout["lon"] = round(float(lon), 7)
            downspout["lat"] = round(float(lat), 7)
        shipped_eave = (
            float(edge_lengths["eave"])
            if edge_lengths and edge_lengths.get("eave") is not None
            else None
        )
        gutters["shipped_eave_lf"] = shipped_eave
        if shipped_eave is not None:
            gutters["reconciliation_ft"] = round(
                gutters["gutter_length_3d_lf"]
                + gutters["flat_eave_lf"]
                + gutters["head_eave_lf"]
                - shipped_eave,
                1,
            )
    boundary_polygons = _condition_polygons_for_emission(
        drawing_polygons, exact_tiling=drawing_ready
    )
    # Phase 5j: _serialize_facet_boundaries pops each facet's
    # curved surface; the emitted-totals engine still needs them
    # (a curved pair is classified on its surface), so capture
    # them first, in final facet order.
    facet_surfaces = [facet.get("_surface") for facet in raw_facets]
    all_facets = _serialize_facet_boundaries(raw_facets, boundary_polygons, from_local)
    # Verify the serialized rings survive the consumer's own
    # re-projection (see _repair_boundaries_for_converter).
    _repair_boundaries_for_converter(
        all_facets,
        float(polygon.centroid.y),
        float(polygon.centroid.x),
        to_local,
    )
    # Registration (2026-12-09, N3 fix): estimate, apply and verify
    # against the FINAL serialized rings — the exact geometry that
    # ships. Until now the fit ran on the pre-conditioning tiling
    # and only the verification saw the shipped rings; the two
    # populations legitimately disagreed at Maria (measured
    # stage-by-stage on the round-1 code): emission conditioning's
    # shared-graph simplification moved the union centroid only
    # 0.041 m, but it cut corners on individual facets — facet
    # perimeters 35.85→33.44 m and 21.91→18.48 m, ring samples
    # displaced up to 1.03 m and 1.58 m, sample count 386→368 —
    # and Maria's chamfer surface is near-flat (best-vs-zero margin
    # 0.08–0.22 px on a repetitive tile field), so that population
    # change alone moved the optimum by (−0.54, −0.57) m: the
    # tiling fit applied (−0.19, +0.20), verification on the
    # shipped rings then estimated a further (−0.73, −0.37)
    # residual, the correction was reverted as unverified, and the
    # payload shipped with 0.95 m of placement need still in it
    # (round 0: 0.34 m). The converter-frame repair and the lat/lon
    # round trip were measured innocent (centroid moves of
    # 0.011 m and 0.001 m; the optimum is unchanged across them).
    # Estimating HERE makes fit and verification judge the same
    # rings by construction: the fit's population is the shipped
    # population, an applied shift translates these serialized
    # facets rigidly, and verification re-estimates on the
    # translated rings — kept only when the shipped drawing's own
    # residual placement need is within
    # REGISTRATION_VERIFY_TOLERANCE_M; otherwise the translation is
    # reverted, the measurement ships unshifted exactly as it would
    # have without registration, and the payload records status
    # "reverted_unverified" with the verification estimate for
    # diagnosis. All gates are unchanged (split-half 0.25 m, verify
    # tolerance, max shift). Polygon pitches come from the finished
    # facets in shipped order, so the fit still excludes near-flat
    # appendage polygons (see _registration_fit_polygons).
    if registration:
        def _shipped_ring_polygons() -> tuple[list[Polygon], list[float]]:
            polygons: list[Polygon] = []
            pitches: list[float] = []
            for facet in all_facets:
                ring_xy = [
                    to_local.transform(float(p[1]), float(p[0]))
                    for p in facet.get("boundary_latlon", [])
                    if len(p) >= 2
                ]
                if len(ring_xy) >= 3:
                    polygons.append(Polygon(ring_xy))
                    pitches.append(
                        float(facet.get("pitch_degrees") or 0.0)
                    )
            return polygons, pitches

        fit_polygons, fit_pitches = _shipped_ring_polygons()
        reg_info = _estimate_registration_shift(
            fit_polygons, from_local,
            polygon_pitches=fit_pitches, dt_cache=reg_dt_cache,
        )
        if registration_out is not None:
            registration_out.update(reg_info)
        if reg_info.get("applied"):
            _shift_serialized_facets(
                all_facets, gutters, to_local, from_local,
                float(reg_info["dx_m"]), float(reg_info["dy_m"]),
            )
            verify_info: dict[str, Any] | None = None
            try:
                verify_polygons, verify_pitches = _shipped_ring_polygons()
                verify_info = _estimate_registration_shift(
                    verify_polygons, from_local,
                    polygon_pitches=verify_pitches, dt_cache=reg_dt_cache,
                )
            except Exception:  # noqa: BLE001 - verification must never break a measurement
                verify_info = None
            reg_info["verification"] = (
                None
                if verify_info is None
                else {
                    "status": verify_info.get("status"),
                    "estimated_dx_m": verify_info.get("estimated_dx_m"),
                    "estimated_dy_m": verify_info.get("estimated_dy_m"),
                    "estimated_magnitude_m": verify_info.get(
                        "estimated_magnitude_m"
                    ),
                    "half_disagreement_m": verify_info.get("half_disagreement_m"),
                }
            )
            verified = (
                verify_info is not None
                and verify_info.get("status") in ("applied", "aligned")
                and float(verify_info.get("estimated_magnitude_m") or 0.0)
                <= REGISTRATION_VERIFY_TOLERANCE_M
            )
            if not verified:
                _revert_registration_translation(
                    all_facets, gutters, to_local, from_local,
                    float(reg_info["dx_m"]), float(reg_info["dy_m"]),
                )
                reg_info["status"] = "reverted_unverified"
                reg_info["applied"] = False
                reg_info["dx_m"] = 0.0
                reg_info["dy_m"] = 0.0
                reg_info["magnitude_m"] = 0.0
            if registration_out is not None:
                registration_out.update(reg_info)
    # Fix (b) — headline from the emitted rings (baseline audit
    # 2026-12-07): when the drawing partition is ready and covers
    # every facet, each facet's reported area is recomputed from
    # the exact ring that ships (plan area / cos(pitch), the CRM
    # converter's method), so the per-facet labels describe the
    # drawn facets and the headline summed downstream equals the
    # drawing sum by construction. The fitted-geometry area is
    # preserved on every facet as `area_sqft_fitted`, and
    # `area_source` names the system behind the reported number:
    # "emitted_ring" here, "curved_surface" for cone facets (their
    # true curved-surface area is not the chord ring's plan area
    # over cos(pitch), so they keep the fitted path), and
    # "fitted_geometry" as the named fallback whenever the drawing
    # is not ready or a ring cannot carry an area.
    # Hull discipline for the drawn headline (round 4, item 3):
    # a fitted facet's ring area is measured on the ring clipped
    # to the fitted hulls' union, dilated by the seam tolerance
    # (see _supported_ring_area_sqft), when the clip keeps at
    # least half the ring and the ring is not itself the
    # starved-hull pattern (below). Discovered facets (index
    # beyond the fitted list) have no fitted hull in this
    # union's terms and keep the ring area. Measured at
    # Francisco: main 2,248.2 (+3.8% vs pro) → 2,187.0 (+1.0%)
    # with the detachable subtotal untouched at 159.0.
    hull_union = None
    if drawing_ready:
        try:
            from shapely.ops import unary_union

            # Dilated by the seam tolerance: adjacent hulls wobble
            # across their shared seam and leave uncovered slivers
            # the drawing's continuous tiling assigns to a facet,
            # and a hull's edge under-reads its points' spacing.
            # The growth band the discipline exists to remove is
            # the outline growth beyond the points (0.3–0.7 m per
            # edge at the audit houses), which the dilation only
            # partly restores.
            hull_union = unary_union(fitted_polygons).buffer(0.30)
        except Exception:  # noqa: BLE001 — discipline must never void a measurement
            hull_union = None
    for facet_index, (facet, surface) in enumerate(
        zip(all_facets, facet_surfaces)
    ):
        facet["area_sqft_fitted"] = facet["area_sqft"]
        facet["area_source"] = "fitted_geometry"
        if not drawing_ready:
            continue
        if surface is not None:
            facet["area_source"] = "curved_surface"
            continue
        ring_area = _emitted_ring_area_sqft(facet, to_local)
        if ring_area is None:
            continue
        if hull_union is not None and facet_index < len(fitted_polygons):
            supported = _supported_ring_area_sqft(facet, to_local, hull_union)
            # Starved-hull skip: when the ring outgrows the
            # facet's fitted area by more than 7%, the hull is
            # the starved side (an appendage facet discovered
            # over a sliver — Francisco's cover, ring 159.0 vs
            # fitted 138.5) and clipping toward it would punish
            # the facet for the hull's starvation; the ring
            # stands. The discipline targets the opposite
            # pattern (ring ≈ fitted, total inflated by the
            # outline growth band shared by all facets).
            if (
                supported is not None
                and supported >= 0.5 * ring_area
                and ring_area <= 1.07 * facet["area_sqft_fitted"]
            ):
                facet["area_sqft"] = round(supported, 1)
                facet["squares"] = round(supported / 100.0, 3)
                facet["area_source"] = "emitted_ring_supported"
                continue
        facet["area_sqft"] = round(ring_area, 1)
        facet["squares"] = round(ring_area / 100.0, 3)
        facet["area_source"] = "emitted_ring"
    if drawing_ready:
        # Phase 5j (benchmark P2/P3): the totals above were
        # measured on the tiling BEFORE conditioning and the
        # converter-frame repair reshaped the rings — re-measure
        # them on the exact rings that ship, with the single
        # geometric seam classifier, and stamp each facet's ring
        # segments with their classes so the CRM converter
        # consumes the service's classification instead of
        # re-deriving it. Any doubt keeps the pre-emission totals
        # and emits no classes (the pre-5j behaviour).
        emitted = _emitted_totals_and_classes(
            all_facets, to_local, facet_surfaces,
            step_from_index=n_fitted_facets,
        )
        if emitted is not None:
            emitted_totals, emitted_classes = emitted
            edge_lengths = emitted_totals
            for facet, facet_classes in zip(all_facets, emitted_classes):
                facet["edge_classes"] = facet_classes
            if gutters:
                # The gutter pass reconciled its eave partition
                # against the pre-emission eave; point its
                # reconciliation at the shipped eave so the
                # recorded difference is the true one.
                gutters["shipped_eave_lf"] = float(emitted_totals["eave"])
                gutters["reconciliation_ft"] = round(
                    gutters["gutter_length_3d_lf"]
                    + gutters["flat_eave_lf"]
                    + gutters["head_eave_lf"]
                    - emitted_totals["eave"],
                    1,
                )
    if appendage_growth is not None:
        # Round 6, item 1: mark the facet(s) built on the scouted
        # appendage plane, so the scope tagger can read their house
        # junction from the appendage-plane evidence itself (see
        # _tag_detachable_sections). The growth application below
        # finds the same facet(s) by the same test.
        _appendage_plane = appendage_growth[1]
        for facet in all_facets:
            if _facet_plane_matches(facet, _appendage_plane, to_local):
                facet["appendage_cover"] = True
    # Scope decision (2026-12-07): tag detachable sections on the
    # finished facets — the reconciled seam classes and the ring
    # heights are the structural evidence, so this runs last. The
    # headline downstream sums main-house facets only.
    # Round 10, item 2: the tagger's height tests are measured on
    # the LiDAR point population first (points cannot extrapolate
    # past the physical section the way plane-evaluated ring
    # vertices can); the ring readings remain the fallback. The
    # evidence is consumed by the tag call and popped — it is
    # working state, not payload.
    _attach_point_height_evidence(all_facets, unique_points, to_local)
    _tag_detachable_sections(all_facets)
    for facet in all_facets:
        facet.pop("_point_z", None)
        facet.pop("_point_count", None)
        facet.pop("_seam_point_zmax", None)
    # Drawing quality, measured on the exact rings that ship (after
    # conditioning, converter repair and the emitted-totals pass):
    # the confidence badge's drawing-side evidence. None when it
    # cannot be measured.
    drawing_quality = _drawing_quality(
        all_facets, to_local, unique_points, len(raw_facets),
        step_from_index=n_fitted_facets,
    )
    if drawing_edge_review and drawing_quality is not None:
        # The edge-support audit's flag (see
        # _outline_edge_support_review): outline stretches the
        # chained on-plane points do not support, surfaced with
        # the drawing's other quality evidence.
        drawing_quality["outline_edge_support_review"] = drawing_edge_review
    # D6 (pro-comparison 2026-12-08): the quality verdict gates
    # readiness. Until now the block above was scoring only —
    # computed after drawing_ready was decided and read by
    # nothing — so Ave148 (5 of 7 seam chains over gate, worst
    # mean 2.013 m) and Weston (all 5 chains over gate, worst
    # mean 3.639 m) shipped drawing_ready=True on drawings their
    # own scorer condemned. A vetoed drawing falls back EXACTLY
    # as a partition-vetoed one does (the _drawing_partition
    # not-ready path above): the fitted-geometry totals and
    # areas ship, no per-edge classes are emitted, and the
    # gutters are re-measured on the fitted path. The scope
    # verdicts are the one thing the fallback must NOT re-decide:
    # they were reached above WITH the emitted edge classes (the
    # structural evidence), and re-tagging without them can only
    # return the no-evidence verdict — silently merging a
    # detachable section back into the main-house headline,
    # which Fredy's scope rule (2026-12-07) forbids. The
    # verdicts are therefore snapshotted before the classes are
    # stripped and restored after the re-tag below; a split the
    # evidence made ships as a split, at its fitted area. The
    # drawing itself still ships — only the trust flag falls —
    # and the veto reasons ride in
    # drawing_quality["readiness_veto"] so the payload says why.
    # The veto judges the drawing's INTRINSIC quality (its seams
    # against its own planes, its planes against the points under
    # its facets), not its placement: a registration translation
    # is a rigid placement move — the service's contract is that
    # it moves placement only, never totals, areas or readiness —
    # but the shipped rings sit (dx, dy) away from the fitted
    # planes, so scoring them as shipped would let a placement
    # correction veto an intrinsically sound drawing (and the
    # unshifted twin of the same drawing would pass). When a
    # verified shift was applied, the veto is therefore measured
    # on the rings translated back into the fitted frame, against
    # the original points; placement itself is judged by the
    # registration verification above, not by this gate. The
    # payload's drawing_quality block stays the as-shipped
    # measurement either way.
    veto_quality = drawing_quality
    if drawing_ready and registration and reg_info.get("applied"):
        _dx = float(reg_info.get("dx_m") or 0.0)
        _dy = float(reg_info.get("dy_m") or 0.0)
        if _dx or _dy:
            try:
                unshifted_facets = []
                for facet in all_facets:
                    ring = []
                    for lat, lon, *rest in facet["boundary_latlon"]:
                        x, y = to_local.transform(lon, lat)
                        ulon, ulat = from_local.transform(x - _dx, y - _dy)
                        ring.append([round(ulat, 7), round(ulon, 7), *rest])
                    unshifted_facets.append(
                        {**facet, "boundary_latlon": ring}
                    )
                adjusted_quality = _drawing_quality(
                    unshifted_facets, to_local, unique_points,
                    len(raw_facets), step_from_index=n_fitted_facets,
                )
                if adjusted_quality is not None:
                    veto_quality = adjusted_quality
            except Exception:  # noqa: BLE001 — fall back to the shipped scoring
                veto_quality = drawing_quality
    veto_reasons = _drawing_quality_veto(veto_quality) if drawing_ready else []
    if veto_reasons:
        drawing_ready = False
        if drawing_quality is not None:
            drawing_quality["readiness_veto"] = veto_reasons
        edge_lengths = fitted_edge_lengths
        scope_snapshot = _scope_verdict_snapshot(all_facets)
        for facet in all_facets:
            facet["area_sqft"] = facet["area_sqft_fitted"]
            facet["squares"] = round(facet["area_sqft_fitted"] / 100.0, 3)
            facet["area_source"] = "fitted_geometry"
            facet.pop("edge_classes", None)
            facet.pop("section_reason", None)
        _tag_detachable_sections(all_facets)
        _restore_scope_verdicts(all_facets, scope_snapshot)
        # Gutters on the fitted path, as the not-ready branch
        # above computes them. Serialization popped the raw
        # facets' boundary_xy, so the gutter engine gets shallow
        # copies of the finished facets carrying their fitted
        # areas and their shipped rings in local metres; the
        # reconciliation below records any difference against
        # the shipped (fitted) eave, as on that path.
        try:
            gutter_facets = []
            for facet in all_facets:
                local_ring = [
                    list(to_local.transform(lon, lat))
                    for lat, lon, _z in facet["boundary_latlon"]
                ]
                gutter_facets.append({
                    **facet,
                    "boundary_xy": local_ring,
                    "area_sqft": facet["area_sqft_fitted"],
                })
            gutters = _compute_gutters_from_facets(
                gutter_facets,
                frozen_pair_classes=pair_classes,
                measured_totals=edge_lengths,
            )
            if gutters:
                for downspout in gutters.get("downspouts", []):
                    lon, lat = from_local.transform(
                        downspout.pop("x"), downspout.pop("y")
                    )
                    downspout["lon"] = round(float(lon), 7)
                    downspout["lat"] = round(float(lat), 7)
                shipped_eave = (
                    float(edge_lengths["eave"])
                    if edge_lengths and edge_lengths.get("eave") is not None
                    else None
                )
                gutters["shipped_eave_lf"] = shipped_eave
                if shipped_eave is not None:
                    gutters["reconciliation_ft"] = round(
                        gutters["gutter_length_3d_lf"]
                        + gutters["flat_eave_lf"]
                        + gutters["head_eave_lf"]
                        - shipped_eave,
                        1,
                    )
        except Exception:  # noqa: BLE001 — gutters never void a measurement
            gutters = None
    # D3 schema stability: whichever totals path produced the
    # shipped dict (the graph totals carry no step/wall keys —
    # their key set is golden-pinned), edge_lengths_lf always
    # carries both keys.
    if edge_lengths is not None:
        for _key in ("step", "wall"):
            edge_lengths.setdefault(_key, 0.0)
    if appendage_growth is not None and not drawing_ready:
        # Round 5, item 2: the appendage facet's grown territory
        # replaces its sliver record (see _apply_appendage_growth).
        # Only here is the ship decision final; a shipped drawing
        # keeps its own accounting untouched. The scope tags were
        # computed above on the same facet positions, and the
        # appended records inherit the sliver's tags by copy.
        _growth_parts, _growth_plane = appendage_growth
        _shift = (
            (float(reg_info.get("dx_m") or 0.0), float(reg_info.get("dy_m") or 0.0))
            if reg_info.get("applied")
            else (0.0, 0.0)
        )
        _apply_appendage_growth(
            all_facets,
            n_fitted_facets,
            drawing_polygons,
            _growth_parts,
            _growth_plane,
            to_local,
            from_local,
            shift_xy=_shift,
        )
    return all_facets, edge_lengths, drawing_ready, gutters, drawing_quality


def _serialize_facet_boundaries(
    raw_facets: list[dict[str, Any]],
    boundary_polygons: list[Any],
    from_local: Transformer,
) -> list[dict[str, Any]]:
    """Serialize conditioned facet polygons to closed lat/lon rings.

    Each facet keeps its fitted plane model (elevations come from the
    plane, or the curved surface when present); only the ring's
    rendering is conditioned. The schema's ring is closed: the first
    point repeats at the end.

    A conditioned polygon can end on its own first vertex — a
    zero-length edge left by a boolean op (Francisco facet-3, live
    Dec 2026: the emitted ring carried its start point twice, and
    the CRM converter rejects the duplicate outright). The loop's
    consecutive-duplicate guard cannot see it (the repeated vertex
    differs from its predecessor), so the trailing point is dropped
    here before the closure is appended. It carries no geometry:
    the ring's shape, area and edge totals are unchanged. The same
    guard lives in _repair_boundaries_for_converter's serialize().
    """
    all_facets: list[dict[str, Any]] = []
    for facet, boundary_polygon in zip(raw_facets, boundary_polygons):
        facet["id"] = f"facet-{len(all_facets) + 1}"
        model_a, model_b, model_c = facet["plane_model"]["z_equals_ax_plus_by_plus_c"]
        surface = facet.pop("_surface", None)
        fitted_ring = facet.pop("boundary_xy")
        ring = _ring_coords(boundary_polygon) if not boundary_polygon.is_empty else []
        if len(ring) < 3:
            # Conditioning produced nothing usable for this facet (the
            # per-facet guard normally prevents this); fall back to the
            # fitted ring rather than emit a degenerate boundary. The
            # fitted ring carries its closing point; drop it here — it
            # is re-appended below in lat/lon form.
            ring = [tuple(point) for point in fitted_ring[:-1]]
        facet["boundary_latlon"] = []
        for xy in ring:
            lon, lat = from_local.transform(xy[0], xy[1])
            rounded_lat, rounded_lon = round(lat, 7), round(lon, 7)
            # No consecutive duplicates at emission precision (the
            # converter rejects them); a vertex that rounds onto its
            # predecessor carries no geometry.
            if (
                facet["boundary_latlon"]
                and facet["boundary_latlon"][-1][0] == rounded_lat
                and facet["boundary_latlon"][-1][1] == rounded_lon
            ):
                continue
            facet["boundary_latlon"].append([
                rounded_lat,
                rounded_lon,
                round(
                    float(_curved_surface_z(surface, xy[0], xy[1]))
                    if surface is not None
                    else model_a * xy[0] + model_b * xy[1] + model_c,
                    3,
                ),
            ])
        # The conditioned ring may already end on its first vertex
        # (zero-length closing edge); appending the first point again
        # would emit a consecutive duplicate. Drop the repeated
        # vertex — the ring is already closed without it.
        if (
            len(facet["boundary_latlon"]) > 1
            and facet["boundary_latlon"][-1][0] == facet["boundary_latlon"][0][0]
            and facet["boundary_latlon"][-1][1] == facet["boundary_latlon"][0][1]
        ):
            facet["boundary_latlon"].pop()
        # The schema's ring is closed: repeat the first point at the end.
        if facet["boundary_latlon"]:
            facet["boundary_latlon"].append(facet["boundary_latlon"][0])
        all_facets.append(facet)
    return all_facets


def _repair_boundaries_for_converter(
    facets: list[dict[str, Any]],
    origin_lat: float,
    origin_lon: float,
    to_local: Transformer,
) -> None:
    """Final validity pass over the serialized boundaries, in the CRM
    converter's own frame.

    Conditioning works in this service's projected CRS, but the
    consumer re-projects the lat/lon ring (rounded to 7 dp) through
    its own fixed constants (111320/110540 m per degree, feet). That
    round-trip can push a vertex across a nearby edge where a facet
    boundary runs through a narrow neck — Miramar's largest facet
    arrived with a self-crossing spike between two near-touching
    edges, which the drawing path rejects. So each emitted ring is
    re-projected exactly as the converter projects it, and any ring
    that is invalid there, or that overlaps a larger neighbour there
    by more than a sliver, is repaired in that frame (largest valid
    part; overlaps trimmed largest-first with a centimetre margin)
    and re-serialized, with elevations recomputed on the facet's
    plane. Facets that pass untouched keep their serialized ring
    byte-for-byte."""
    feet_per_degree_lon = 111320.0 * math.cos(math.radians(origin_lat)) / 0.3048
    feet_per_degree_lat = 110540.0 / 0.3048

    def to_feet(lat: float, lon: float) -> tuple[float, float]:
        return (
            (lon - origin_lon) * feet_per_degree_lon,
            (origin_lat - lat) * feet_per_degree_lat,
        )

    def to_latlon(x_ft: float, z_ft: float) -> tuple[float, float]:
        return (
            origin_lat - z_ft / feet_per_degree_lat,
            origin_lon + x_ft / feet_per_degree_lon,
        )

    projected: list[Polygon] = []
    # The serialized rings as received, for the fidelity guard at the
    # end: a repair that rebuilds a ring must never leave it worse
    # than it arrived (see below).
    original_boundaries: list[list[list[float]]] = [
        [list(point) for point in facet["boundary_latlon"]] for facet in facets
    ]
    for facet in facets:
        ring = [to_feet(lat, lon) for lat, lon, _elev in facet["boundary_latlon"][:-1]]
        projected.append(Polygon(ring))

    # Sanitation: partition junctions can leave a vertex smeared into
    # a micro-cluster (several points a centimetre apart at one
    # corner) or a spike (the ring returns to within millimetres of
    # an earlier vertex). The converter rejects both (duplicate-point
    # check; edge-crossing check). Merge every vertex within 0.25 ft
    # of another — across AND within rings, diameter-capped, to the
    # cluster centroid, identically in every ring that carries it —
    # then drop cyclically-consecutive duplicates. On partition
    # geometry (sparse rings, real vertices feet apart) this can only
    # ever merge true junction smears. Facets whose ring changed are
    # re-serialized below even when no repair was needed.
    dirty: set[int] = set()
    vertex_refs: list[tuple[int, int]] = []
    vertex_points: list[tuple[float, float]] = []
    rings_ft: list[list[tuple[float, float]]] = []
    for facet_index, polygon in enumerate(projected):
        ring = _ring_coords(polygon)
        rings_ft.append(ring)
        for vertex_index, point in enumerate(ring):
            vertex_refs.append((facet_index, vertex_index))
            vertex_points.append(point)
    parent = list(range(len(vertex_points)))

    def find_root(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    pairs: list[tuple[float, int, int]] = []
    for a in range(len(vertex_points)):
        for b in range(a + 1, len(vertex_points)):
            distance = math.hypot(
                vertex_points[a][0] - vertex_points[b][0],
                vertex_points[a][1] - vertex_points[b][1],
            )
            if distance <= 0.25:
                pairs.append((distance, a, b))
    pairs.sort()
    members: dict[int, list[int]] = {i: [i] for i in range(len(vertex_points))}
    for _distance, a, b in pairs:
        root_a, root_b = find_root(a), find_root(b)
        if root_a == root_b:
            continue
        merged = members[root_a] + members[root_b]
        if all(
            math.hypot(
                vertex_points[i][0] - vertex_points[j][0],
                vertex_points[i][1] - vertex_points[j][1],
            )
            <= 0.25
            for i in merged
            for j in merged
        ):
            parent[root_a] = root_b
            members[root_b] = merged
            del members[root_a]
    centroids: dict[int, tuple[float, float]] = {}
    for root, cluster in members.items():
        if len(cluster) > 1:
            centroids[root] = (
                sum(vertex_points[i][0] for i in cluster) / len(cluster),
                sum(vertex_points[i][1] for i in cluster) / len(cluster),
            )
    ref_root = {ref: find_root(i) for i, ref in enumerate(vertex_refs)}
    for facet_index, ring in enumerate(rings_ft):
        rewritten: list[tuple[float, float]] = []
        for vertex_index, point in enumerate(ring):
            centroid = centroids.get(ref_root[(facet_index, vertex_index)])
            rewritten.append(centroid if centroid is not None else point)
        # Drop a vertex that repeats an earlier kept one within
        # a centimetre — consecutive duplicates from the merge above,
        # and spikes (A -> B -> A'), which the converter's
        # duplicate-point check rejects just the same — but ONLY when
        # dropping it cannot move the ring. The area change of
        # dropping a vertex is the triangle it forms with its ring
        # neighbours, and a repeated vertex can carry real geometry:
        # a pinched ring visits one point twice, and dropping the
        # second visit un-pinches the ring across the notch. (The
        # validity check below does NOT catch that: the un-pinched
        # ring is valid, just 66.9 sq ft bigger — on Miramar facet-3
        # that grew the facet by 6.2 sq m and let the trim below
        # amputate its neighbours.) A repeat whose triangle is at
        # most CONVERTER_DEDUP_MAX_TRIANGLE_SQFT carries no geometry;
        # anything bigger is kept, and the validity check below
        # (make_valid largest part) handles the pinched ring it
        # leaves behind.
        deduped: list[tuple[float, float]] = []
        for pos, point in enumerate(rewritten):
            duplicate = any(
                math.hypot(point[0] - kept[0], point[1] - kept[1]) <= 0.01
                for kept in deduped
            )
            if duplicate:
                prev_pt = rewritten[pos - 1]
                next_pt = rewritten[(pos + 1) % len(rewritten)]
                triangle = abs(
                    (
                        prev_pt[0] * (point[1] - next_pt[1])
                        + point[0] * (next_pt[1] - prev_pt[1])
                        + next_pt[0] * (prev_pt[1] - point[1])
                    )
                    / 2.0
                )
                if triangle <= CONVERTER_DEDUP_MAX_TRIANGLE_SQFT:
                    continue
            deduped.append(point)
        if len(deduped) < 3:
            continue
        changed = len(deduped) != len(ring) or any(
            math.hypot(p[0] - q[0], p[1] - q[1]) > 0.001
            for p, q in zip(deduped, ring)
        )
        if not changed:
            continue
        candidate = Polygon(deduped)
        if not candidate.is_valid:
            largest = _largest_polygon_part(make_valid(candidate))
            candidate = largest if largest is not None else candidate
        if candidate.is_empty or not candidate.is_valid:
            continue
        projected[facet_index] = candidate
        dirty.add(facet_index)

    order = sorted(range(len(facets)), key=lambda k: -projected[k].area)
    accepted: list[Polygon] = list(projected)
    claimed: Any = None
    for index in order:
        polygon = projected[index]
        repaired = polygon
        try:
            if not repaired.is_valid:
                largest = _largest_polygon_part(make_valid(repaired))
                repaired = largest if largest is not None else repaired
            if (
                claimed is not None
                and repaired.is_valid
                and repaired.intersects(claimed.buffer(0.03))
            ):
                overlap = repaired.intersection(claimed).area
                if overlap > 0.05:
                    remainder = _largest_polygon_part(
                        repaired.difference(claimed.buffer(0.03))
                    )
                    if remainder is not None and not remainder.is_empty:
                        # Same anti-amputation guard as the metric-frame
                        # resolver: a buffered cut that splits the facet
                        # and drops a lobe loses to the unbuffered cut.
                        plain = _largest_polygon_part(repaired.difference(claimed))
                        if plain is not None and remainder.area < 0.98 * plain.area:
                            remainder = plain
                        repaired = remainder
        except Exception:  # noqa: BLE001 — repair is best-effort only
            # A partition facet with a narrow neck can round-trip into
            # a shape GEOS refuses to boolean (side-location conflict).
            # The repair exists to help the converter; it must never
            # take the whole measurement down with it — the facet
            # keeps its serialized ring and the converter's own
            # trim remains as the next line of defence.
            repaired = polygon
        accepted[index] = repaired
        if not repaired.is_empty and repaired.is_valid:
            from shapely.ops import unary_union

            claimed = repaired if claimed is None else unary_union([claimed, repaired])
    def serialize(polygon: Polygon, facet: dict[str, Any]) -> list[list[float]]:
        model_a, model_b, model_c = facet["plane_model"]["z_equals_ax_plus_by_plus_c"]
        boundary: list[list[float]] = []
        for x_ft, z_ft in _ring_coords(polygon):
            lat, lon = to_latlon(x_ft, z_ft)
            rounded_lat, rounded_lon = round(lat, 7), round(lon, 7)
            # Validity repairs (make_valid, difference) leave cut
            # vertices millimetres apart along a pinched waist; at the
            # 7 dp emission grid they serialize as consecutive
            # duplicate points, which the converter rejects outright.
            # Such a point carries no geometry — drop it.
            if boundary and boundary[-1][0] == rounded_lat and boundary[-1][1] == rounded_lon:
                continue
            local_x, local_y = to_local.transform(lon, lat)
            boundary.append([
                rounded_lat,
                rounded_lon,
                round(model_a * local_x + model_b * local_y + model_c, 3),
            ])
        if (
            len(boundary) > 1
            and boundary[-1][0] == boundary[0][0]
            and boundary[-1][1] == boundary[0][1]
        ):
            boundary.pop()
        if len(boundary) >= 3:
            boundary.append(boundary[0])
        return boundary

    for index, facet in enumerate(facets):
        if accepted[index] is projected[index] and index not in dirty:
            boundary = facet["boundary_latlon"]
        else:
            boundary = serialize(accepted[index], facet)
        # Verify the round trip, for every facet: a repair can be
        # valid in this frame yet serialize into a self-crossing ring
        # — quantizing a hairline waist to the 7 dp grid pushes one
        # edge across the other (Ave148's largest facet). If the
        # emitted ring is not a valid polygon here, rebuild it from
        # the valid largest part of the round-tripped geometry
        # itself, whose boundaries are genuine cuts, not hairlines.
        ring_ft = (
            [to_feet(lat, lon) for lat, lon, _e in boundary[:-1]]
            if len(boundary) >= 4
            else []
        )
        if len(ring_ft) >= 3 and not Polygon(ring_ft).is_valid:
            largest = _largest_polygon_part(make_valid(Polygon(ring_ft)))
            if largest is not None and not largest.is_empty:
                boundary = serialize(largest, facet)
        if len(boundary) >= 4:
            facet["boundary_latlon"] = boundary

    # Fidelity guard (Miramar facet-7, Dec 2026): the sanitation
    # above once rebuilt a spurred ring into a triangle sitting
    # entirely inside its neighbour — a 624 sq ft hole in the sketch
    # plus a doubled facet — and the trim loop kept it, because a
    # facet with no remainder outside the claimed union has nothing
    # to trim to. A repair exists to remove hairline defects, not to
    # redraw facets: in the converter's own frame, a facet whose
    # final ring overlaps a neighbour by more than the CRM
    # validator's 0.1 sq ft, or is invalid where its original ring
    # was valid, is reverted to the ring it arrived with. The
    # reverted ring may still carry the defect that brought it here
    # (the converter's own trim remains the next line of defence),
    # but it can never be a ring in the wrong place. Overlaps are
    # measured on make_valid parts: a raw overlay of a self-touching
    # ring is meaningless (GEOS reads the Miramar spur ring as
    # overlapping its neighbour by the whole neighbour).
    def _overlap_sqft(a: Polygon, b: Polygon) -> float:
        try:
            left = make_valid(a) if not a.is_valid else a
            right = make_valid(b) if not b.is_valid else b
            return left.intersection(right).area
        except Exception:  # noqa: BLE001 — best-effort guard
            return 0.0

    final_rings: list[Polygon] = []
    for facet in facets:
        ring = (
            [to_feet(lat, lon) for lat, lon, _e in facet["boundary_latlon"][:-1]]
            if len(facet["boundary_latlon"]) >= 4
            else []
        )
        final_rings.append(Polygon(ring) if len(ring) >= 3 else Polygon())
    original_rings: list[Polygon] = []
    for boundary in original_boundaries:
        ring = (
            [to_feet(lat, lon) for lat, lon, _e in boundary[:-1]]
            if len(boundary) >= 4
            else []
        )
        original_rings.append(Polygon(ring) if len(ring) >= 3 else Polygon())
    for index, facet in enumerate(facets):
        final = final_rings[index]
        original = original_rings[index]
        if final.is_empty:
            continue
        final_overlap = 0.0
        for other_index, other in enumerate(final_rings):
            if other_index == index or other.is_empty:
                continue
            final_overlap = max(final_overlap, _overlap_sqft(final, other))
        original_overlap = 0.0
        for other_index, other in enumerate(original_rings):
            if other_index == index or other.is_empty:
                continue
            original_overlap = max(
                original_overlap, _overlap_sqft(original, other)
            )
        overlaps = final_overlap > 0.1 and original_overlap <= 0.1
        invalidated = not final.is_valid and original.is_valid
        if overlaps or invalidated:
            facet["boundary_latlon"] = original_boundaries[index]


def _copc_item_horizontal_crs(item: Any) -> CRS | None:
    """Resolve a COPC item's horizontal CRS from its STAC projection fields.

    Items published with an explicit EPSG code (proj:epsg / proj:code)
    resolve exactly as they always have. A large share of the USGS
    LAS_2019 conversions, however, publish ONLY proj:projjson — a compound
    CRS (horizontal + NAVD88 height) with no EPSG code at all — and the
    horizontal CRS must be read out of it. Skipping those items silently
    zeroed every measurement under them (observed in Broward: a footprint
    whose only COPC item was projjson-only read as stac_items=1,
    tiles_used=0, 0 building points). Returns None only when no
    projection field yields a CRS.
    """
    properties = getattr(item, "properties", None) or {}
    epsg_value = properties.get("proj:epsg") or properties.get("proj:code")
    if epsg_value:
        try:
            return CRS.from_user_input(str(epsg_value))
        except Exception:  # noqa: BLE001 — fall through to projjson
            pass
    projjson = properties.get("proj:projjson")
    if projjson:
        try:
            crs = CRS.from_json(json.dumps(projjson))
        except Exception:  # noqa: BLE001 — unresolvable CRS: caller skips
            return None
        if crs.is_compound and crs.sub_crs_list:
            return crs.sub_crs_list[0]
        return crs
    return None


def _read_lidar_facets(
    polygon: Polygon, footprint_provider: str | None = None, fit_clip_m: float = 0.75,
    allow_scout_extension: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    catalog = Client.open(STAC_URL)
    # Search footprint bbox, not the full city. Multiple COPC tiles may overlap.
    # Determinism (round 5): pin the tile order to the items' own ids —
    # the catalogue's result order is not a contract, and tile order
    # fixes the order points concatenate in downstream.
    items = sorted(
        catalog.search(collections=[STAC_COLLECTION], bbox=list(polygon.bounds), max_items=MAX_STAC_ITEMS).items(),
        key=lambda item: str(item.id),
    )
    if not items:
        return [], {"stac_items": 0, "reason": "No 3DEP COPC coverage intersected the building footprint."}

    center = polygon.representative_point()
    local_crs = CRS.from_proj4(
        f"+proj=aeqd +lat_0={center.y} +lon_0={center.x} +datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", local_crs, always_xy=True)
    from_local = Transformer.from_crs(local_crs, "EPSG:4326", always_xy=True)
    tile_points: list[np.ndarray] = []
    tile_ring_points: list[np.ndarray] = []
    tile_scout_points: list[np.ndarray] = []
    used_items = 0
    used_tile_ids: list[str] = []
    raw_point_count = 0
    tiles_missing_vertical_units = 0
    vertical_unit_factors: set[float] = set()

    for item in items:
        tile_crs = _copc_item_horizontal_crs(item)
        if tile_crs is None:
            continue
        to_tile = Transformer.from_crs("EPSG:4326", tile_crs, always_xy=True)
        projected_polygon = _transform_polygon(polygon, to_tile)
        meters_per_unit = tile_crs.axis_info[0].unit_conversion_factor if tile_crs.axis_info else 1.0
        if not meters_per_unit or not math.isfinite(meters_per_unit):
            continue
        # Include class-6 roof returns just beyond the ground footprint so
        # ordinary eave overhang is not discarded before facet fitting.
        # Returns in the wider ring out to OVERHANG_RING_M are gathered
        # too, but kept apart: they never enter fitting and only evidence
        # overhang growth (see _grow_into_overhang_ring).
        lidar_query_polygon = projected_polygon.buffer(OVERHANG_RING_M / meters_per_unit)
        scout_polygon = projected_polygon.buffer(SCOUT_RING_M / meters_per_unit)
        fit_polygon = projected_polygon.buffer(0.75 / meters_per_unit)
        asset = item.assets.get("data") or item.assets.get("copc") or next(
            (candidate for candidate in item.assets.values() if "copc" in candidate.href.lower() or candidate.href.lower().endswith(".laz")),
            None,
        )
        if asset is None:
            continue
        href = planetary_computer.sign(asset.href)
        minx, miny, maxx, maxy = scout_polygon.bounds
        try:
            with laspy.CopcReader.open(href) as reader:
                z_to_meters = _vertical_unit_to_meters(reader.header)
                if z_to_meters is None:
                    # A tile without an explicit vertical unit cannot safely
                    # contribute elevations to pitch or roof-plane fitting.
                    tiles_missing_vertical_units += 1
                    continue
                vertical_unit_factors.add(round(z_to_meters, 12))
                cloud = reader.query(
                    bounds=laspy.Bounds(
                        mins=np.array([minx, miny]),
                        maxs=np.array([maxx, maxy]),
                    )
                )
            x = np.asarray(cloud.x)
            y = np.asarray(cloud.y)
            z = np.asarray(cloud.z) * z_to_meters
            classifications = np.asarray(cloud.classification)
            # ASPRS class 6 is building. Do not treat generic unclassified points as roof evidence.
            mask = (classifications == 6) & np.isfinite(x) & np.isfinite(y) & np.isfinite(z)
            if not mask.any():
                continue
            coords = np.column_stack((x[mask], y[mask], z[mask]))
            inside = np.array([scout_polygon.covers(Point(px, py)) for px, py in coords[:, :2]])
            coords = coords[inside]
            in_fit = np.array([fit_polygon.covers(Point(px, py)) for px, py in coords[:, :2]])
            in_query = np.array([lidar_query_polygon.covers(Point(px, py)) for px, py in coords[:, :2]])
            fit_coords = coords[in_fit]
            ring_coords = coords[in_query & ~in_fit]
            scout_coords = coords[~in_query]
            if len(fit_coords) < MIN_ROOF_POINTS:
                continue

            # Convert every tile into one local metric coordinate system before
            # combining. This lets overlapping tiles be deduplicated and avoids
            # counting the same roof facet once per COPC tile.
            to_wgs84 = Transformer.from_crs(tile_crs, "EPSG:4326", always_xy=True)
            lon, lat = to_wgs84.transform(fit_coords[:, 0], fit_coords[:, 1])
            local_x, local_y = to_local.transform(lon, lat)
            tile_points.append(np.column_stack((local_x, local_y, fit_coords[:, 2])))
            if len(ring_coords):
                ring_lon, ring_lat = to_wgs84.transform(ring_coords[:, 0], ring_coords[:, 1])
                ring_x, ring_y = to_local.transform(ring_lon, ring_lat)
                tile_ring_points.append(np.column_stack((ring_x, ring_y, ring_coords[:, 2])))
            if len(scout_coords):
                scout_lon, scout_lat = to_wgs84.transform(scout_coords[:, 0], scout_coords[:, 1])
                scout_x, scout_y = to_local.transform(scout_lon, scout_lat)
                tile_scout_points.append(np.column_stack((scout_x, scout_y, scout_coords[:, 2])))
            raw_point_count += len(fit_coords)
            used_items += 1
            used_tile_ids.append(str(item.id))
        except Exception:
            # One unavailable/corrupt tile must not prevent other intersecting tiles being used.
            continue

    if not tile_points:
        return [], {
            "stac_items": len(items),
            "tiles_used": 0,
            "building_class_points": 0,
            "tiles_missing_vertical_units": tiles_missing_vertical_units,
        }

    combined = np.vstack(tile_points)
    unique_points = _deduplicate_lidar_points(combined)
    unique_ring_points = (
        _deduplicate_lidar_points(np.vstack(tile_ring_points))
        if tile_ring_points
        else np.empty((0, 3))
    )
    unique_scout_points = (
        _deduplicate_lidar_points(np.vstack(tile_scout_points))
        if tile_scout_points
        else np.empty((0, 3))
    )
    registration_info: dict[str, Any] = {}
    scout_info: dict[str, Any] = {}
    all_facets, edge_lengths, drawing_ready, gutters, drawing_quality = _facets_from_local_points(
        unique_points, polygon, to_local, from_local,
        ring_points=unique_ring_points, footprint_provider=footprint_provider,
        registration=True, registration_out=registration_info,
        scout_points=unique_scout_points, scout_out=scout_info,
        fit_clip_m=fit_clip_m, allow_scout_extension=allow_scout_extension,
    )

    return all_facets, {
        "edge_lengths_lf": edge_lengths,
        "gutters": gutters,
        "drawing_ready": drawing_ready,
        "drawing_quality": drawing_quality,
        "registration": registration_info,
        "footprint_provider": footprint_provider,
        "roof_outline_footprint": footprint_provider in ROOF_OUTLINE_PROVIDERS,
        "overhang_ring_m": OVERHANG_RING_M,
        "scout_points": len(unique_scout_points),
        "footprint_scout_extension": scout_info or None,
        "stac_items": len(items),
        "tiles_used": used_items,
        "tile_ids_used": used_tile_ids,
        "building_class_points": len(unique_points),
        "overhang_ring_points": len(unique_ring_points),
        "raw_building_class_points": raw_point_count,
        "duplicate_points_removed": raw_point_count - len(unique_points),
        "tiles_missing_vertical_units": tiles_missing_vertical_units,
        "vertical_unit_to_meters_factors": sorted(vertical_unit_factors),
    }

def _plan_ranges(size: int, chunks: int) -> list[tuple[int, int]]:
    """Split [0, size) into at most `chunks` contiguous inclusive byte ranges."""
    if size <= 0 or chunks <= 1:
        return [(0, size - 1)] if size > 0 else []
    count = min(chunks, size)
    step = size // count
    ranges: list[tuple[int, int]] = []
    start = 0
    for index in range(count):
        end = size - 1 if index == count - 1 else start + step - 1
        ranges.append((start, end))
        start = end + 1
    return ranges


async def _download_tile_single_stream(
    url: str,
    dest: Path,
    on_progress: Callable[[int, "int | None"], None] | None = None,
) -> None:
    """Stream a LAZ tile into the local cache; a partial file is never kept.

    USGS rate-limits aggressive clients (HTTP 429) and occasionally answers
    with an HTML interstitial instead of the file, so transient failures are
    retried with backoff. A LAZ always starts with the LASF signature;
    anything else must never enter the cache.
    """
    tmp = dest.with_suffix(dest.suffix + ".part")
    last_error: Exception | None = None
    for attempt in range(3):
        if attempt:
            await asyncio.sleep(20 * attempt)
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(900.0, connect=15.0),
                follow_redirects=True,
                headers={"User-Agent": USER_AGENT},
            ) as client:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    headers = getattr(response, "headers", None) or {}
                    total_header = headers.get("content-length") if hasattr(headers, "get") else None
                    total = int(total_header) if total_header and str(total_header).isdigit() else None
                    downloaded = 0
                    with open(tmp, "wb") as handle:
                        async for chunk in response.aiter_bytes(1 << 20):
                            handle.write(chunk)
                            downloaded += len(chunk)
                            if on_progress:
                                on_progress(downloaded, total)
            with open(tmp, "rb") as handle:
                signature = handle.read(4)
            if signature != b"LASF":
                raise ValueError(f"Downloaded tile did not have a LASF signature: {url}")
            tmp.rename(dest)
            return
        except (httpx.HTTPStatusError, httpx.TransportError, ValueError) as exc:
            last_error = exc
            tmp.unlink(missing_ok=True)
            if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code not in (
                429,
                500,
                502,
                503,
                504,
            ):
                raise
    raise last_error if last_error else RuntimeError(f"Tile download failed: {url}")


async def _download_tile_ranged(
    url: str,
    dest: Path,
    size: int,
    on_progress: Callable[[int, "int | None"], None] | None = None,
) -> None:
    """Fetch a tile as parallel byte ranges and reassemble it in order.

    The USGS download host throttles per connection, so one stream crawls;
    ranges multiply throughput. Every chunk is retried on transient errors,
    the assembled file must match the advertised size and carry the LASF
    signature, and no partial file is ever left where the cache can see it.
    """
    ranges = _plan_ranges(size, TILE_DOWNLOAD_CHUNKS)
    part_paths = [
        dest.with_suffix(dest.suffix + f".part{index}") for index in range(len(ranges))
    ]
    downloaded_per_chunk = [0] * len(ranges)

    def report_chunk_progress() -> None:
        if on_progress:
            on_progress(sum(downloaded_per_chunk), size)

    async def fetch_chunk(index: int, start: int, end: int) -> None:
        expected = end - start + 1
        last_error: Exception | None = None
        # Stagger chunk starts: the USGS front door answers bursts of
        # simultaneous connections with an HTML interstitial challenge
        # (observed live: parallel requests got a 476-byte spinner page
        # while a single request seconds later got real bytes). A small
        # per-chunk offset plus backoff retries ride out the challenge
        # instead of tripping it repeatedly.
        if index:
            await asyncio.sleep(1.0 * index)
        for attempt in range(3):
            if attempt:
                await asyncio.sleep(10 * attempt)
            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(900.0, connect=15.0),
                    follow_redirects=True,
                    headers={"User-Agent": USER_AGENT, "Range": f"bytes={start}-{end}"},
                ) as client:
                    async with client.stream("GET", url) as response:
                        if response.status_code != 206:
                            raise httpx.HTTPStatusError(
                                f"Range request answered {response.status_code}, expected 206",
                                request=response.request,
                                response=response,
                            )
                        written = 0
                        with open(part_paths[index], "wb") as handle:
                            async for chunk in response.aiter_bytes(1 << 20):
                                handle.write(chunk)
                                written += len(chunk)
                                downloaded_per_chunk[index] = written
                                report_chunk_progress()
                if written != expected:
                    raise ValueError(
                        f"Range {start}-{end} delivered {written} of {expected} bytes"
                    )
                return
            except (httpx.HTTPStatusError, httpx.TransportError, ValueError) as exc:
                last_error = exc
                downloaded_per_chunk[index] = 0
                part_paths[index].unlink(missing_ok=True)
                # A non-206 answer from a host whose HEAD advertised ranges
                # is the USGS interstitial challenge (HTTP 200 + HTML) or a
                # transient throttle — both decay, so both are retried with
                # backoff. Only a hard client error (the tile is gone or
                # forbidden) aborts the chunk immediately.
                if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (
                    400,
                    401,
                    403,
                    404,
                    410,
                ):
                    raise
        raise last_error if last_error else RuntimeError(f"Range download failed: {url}")

    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        # A TaskGroup, not a bare gather: when one chunk fails, gather
        # would raise while its sibling chunks kept downloading detached
        # — writing into part files the cleanup below had already
        # unlinked and inflating the reported progress with bytes going
        # nowhere (observed live on the first cold Annel run). TaskGroup
        # cancels the siblings and waits for them before propagating.
        async with asyncio.TaskGroup() as group:
            for index, (start, end) in enumerate(ranges):
                group.create_task(fetch_chunk(index, start, end))
        with open(tmp, "wb") as out:
            for part in part_paths:
                with open(part, "rb") as handle:
                    while block := handle.read(1 << 22):
                        out.write(block)
        if tmp.stat().st_size != size:
            raise ValueError(f"Assembled tile is {tmp.stat().st_size} bytes, expected {size}")
        with open(tmp, "rb") as handle:
            if handle.read(4) != b"LASF":
                raise ValueError(f"Downloaded tile did not have a LASF signature: {url}")
        tmp.rename(dest)
    finally:
        for part in part_paths:
            part.unlink(missing_ok=True)
        if dest.exists():
            tmp.unlink(missing_ok=True)


def _tile_file_valid(path: Path) -> bool:
    """A cached tile is usable only when it exists and starts with the
    LAZ signature — the same check ensure_tile applies before trusting
    a file already in the cache."""
    try:
        with open(path, "rb") as handle:
            return handle.read(4) == b"LASF"
    except OSError:
        return False


async def _download_tile_shared(
    url: str,
    dest: Path,
    on_progress: Callable[[int, "int | None"], None] | None = None,
) -> None:
    """Download a tile once, even when several concurrent jobs need it.

    Two jobs measuring neighbouring houses usually need the same
    survey tile. Before this, each downloaded it into the same cache
    part files (`.part`, `.part0`…) and raced: interleaved writes
    corrupted the assembly, the size check failed, and both jobs paid
    for the same ~180 MB download twice. The first caller for a URL
    becomes the owner and downloads; the others wait on the owner's
    event — polling with asyncio.sleep so their own event loops stay
    responsive and their progress keeps flowing — then use the file
    the owner left. If the owner's download fails, the next waiter
    becomes the owner and tries itself (bounded by ensure_tile's own
    retry loop), so a failed fetch never strands the waiters.
    """
    while True:
        with _TILE_FETCH_LOCK:
            entry = _TILE_FETCHES.get(url)
            if entry is None:
                entry = {"event": threading.Event(), "error": None}
                _TILE_FETCHES[url] = entry
                owner = True
            else:
                owner = False
        if owner:
            break
        while not entry["event"].is_set():
            await asyncio.sleep(0.25)
        if entry["error"] is None and _tile_file_valid(dest):
            return
        # The owner's download failed or left no valid file: loop and
        # try to become the owner ourselves.
    try:
        await _download_tile(url, dest, on_progress)
    except Exception as exc:
        with _TILE_FETCH_LOCK:
            entry["error"] = exc
        raise
    finally:
        entry["event"].set()
        with _TILE_FETCH_LOCK:
            if _TILE_FETCHES.get(url) is entry:
                _TILE_FETCHES.pop(url, None)


async def _download_tile(
    url: str,
    dest: Path,
    on_progress: Callable[[int, "int | None"], None] | None = None,
) -> None:
    """Download a LAZ tile into the cache, ranged-parallel when possible.

    A HEAD probe decides: when the host advertises byte ranges and the tile
    is large enough for per-connection throttling to dominate, fetch it in
    parallel ranges; any failure in that path (or a host without range
    support) falls back to the single-stream download, so the ranged path
    can only ever make a download faster, never fail one that would have
    succeeded slowly.
    """
    size: int | None = None
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=10.0),
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT},
        ) as client:
            head = await client.head(url)
        length = head.headers.get("content-length", "")
        if (
            head.status_code == 200
            and "bytes" in head.headers.get("accept-ranges", "").lower()
            and length.isdigit()
        ):
            size = int(length)
    except Exception:  # noqa: BLE001 — the probe is best-effort; any failure means "stream it"
        size = None
    if size is not None and size >= TILE_DOWNLOAD_RANGED_MIN_BYTES and TILE_DOWNLOAD_CHUNKS > 1:
        # Two ranged attempts: a chunk failure is usually the USGS
        # interstitial challenge, which decays over seconds, so one
        # paused retry is worthwhile before giving up to the slow stream.
        for attempt in range(2):
            if attempt:
                await asyncio.sleep(20)
            try:
                await _download_tile_ranged(url, dest, size, on_progress)
                return
            except Exception:  # noqa: BLE001 — ranged failure must never fail the download
                dest.with_suffix(dest.suffix + ".part").unlink(missing_ok=True)
    await _download_tile_single_stream(url, dest, on_progress)


def _select_building_points(
    coords: np.ndarray,
    classifications: np.ndarray,
    ground_z_median: float | None,
) -> tuple[np.ndarray, str | None]:
    """Pick roof points from one tile's in-footprint points.

    Prefers ASPRS class 6 (building). Some USGS county deliveries (for
    example the 2024 Miami-Dade LPC project) ship only ground/unclassified
    separation and contain no class 6 points at all; for those, fall back
    to non-ground points at least 2 m above the local ground level inside
    the footprint. The facet fitter's plane segmentation still has to
    agree with the selected points before anything is reported.
    """
    empty = np.empty((0, 3))
    if len(coords) == 0:
        return empty, None
    building = coords[classifications == 6]
    if len(building) >= MIN_ROOF_POINTS:
        return building, "asprs_class_6"
    pool = coords[~np.isin(classifications, [2, 7, 18])]
    if len(pool) < MIN_ROOF_POINTS:
        return empty, None
    ground = (
        ground_z_median
        if ground_z_median is not None
        else float(np.percentile(pool[:, 2], 5))
    )
    elevated = pool[pool[:, 2] >= ground + 2.0]
    if len(elevated) >= MIN_ROOF_POINTS:
        return elevated, "elevated_non_ground"
    return empty, None


def _tnm_points_local(
    polygon: Polygon, tile_paths: list[Path], footprint_provider: str | None = None,
    fit_clip_m: float = 0.75, allow_scout_extension: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Read roof points from downloaded USGS LAZ tiles and fit facets.

    Mirrors the COPC path's discipline: explicit vertical units required,
    points deduplicated across tiles in one local metric CRS. Point
    selection prefers ASPRS class 6 and falls back to elevated non-ground
    points for county deliveries that carry no building classification
    (see _select_building_points).
    """
    center = polygon.representative_point()
    local_crs = CRS.from_proj4(
        f"+proj=aeqd +lat_0={center.y} +lon_0={center.x} +datum=WGS84 +units=m +no_defs"
    )
    to_local = Transformer.from_crs("EPSG:4326", local_crs, always_xy=True)
    from_local = Transformer.from_crs(local_crs, "EPSG:4326", always_xy=True)
    tile_points: list[np.ndarray] = []
    tile_ring_points: list[np.ndarray] = []
    tile_scout_points: list[np.ndarray] = []
    used_items = 0
    used_tile_ids: list[str] = []
    raw_point_count = 0
    tiles_missing_vertical_units = 0
    vertical_unit_factors: set[float] = set()
    point_sources: set[str] = set()

    for path in tile_paths:
        try:
            with laspy.open(str(path)) as reader:
                header = reader.header
                tile_crs = header.parse_crs()
                if tile_crs is None:
                    continue
                z_to_meters = _vertical_unit_to_meters(header)
                if z_to_meters is None:
                    tiles_missing_vertical_units += 1
                    continue
                vertical_unit_factors.add(round(z_to_meters, 12))
                meters_per_unit = (
                    tile_crs.axis_info[0].unit_conversion_factor if tile_crs.axis_info else 1.0
                )
                if not meters_per_unit or not math.isfinite(meters_per_unit):
                    continue
                to_tile = Transformer.from_crs("EPSG:4326", tile_crs, always_xy=True)
                projected_polygon = _transform_polygon(polygon, to_tile)
                # The read window reaches out to the scout ring (see
                # SCOUT_RING_M): the fitting pool still ends at the
                # footprint + 0.75 m clip, ring returns stop at
                # +OVERHANG_RING_M, and returns beyond that are kept
                # apart as the scout pool — they can only extend a
                # truncated footprint through the chaining test in
                # _facets_from_local_points, never fit directly.
                query_polygon = projected_polygon.buffer(OVERHANG_RING_M / meters_per_unit)
                scout_polygon = projected_polygon.buffer(SCOUT_RING_M / meters_per_unit)
                fit_polygon = projected_polygon.buffer(0.75 / meters_per_unit)
                q_minx, q_miny, q_maxx, q_maxy = scout_polygon.bounds
                ground_polygon = projected_polygon.buffer(10.0 / meters_per_unit)
                g_minx, g_miny, g_maxx, g_maxy = ground_polygon.bounds
                kept: list[np.ndarray] = []
                kept_classes: list[np.ndarray] = []
                ground_zs: list[np.ndarray] = []
                for chunk in reader.chunk_iterator(1_000_000):
                    x = np.asarray(chunk.x)
                    y = np.asarray(chunk.y)
                    z = np.asarray(chunk.z) * z_to_meters
                    classifications = np.asarray(chunk.classification)
                    finite = np.isfinite(x) & np.isfinite(y) & np.isfinite(z)
                    ground_mask = (
                        finite
                        & (classifications == 2)
                        & (x >= g_minx) & (x <= g_maxx)
                        & (y >= g_miny) & (y <= g_maxy)
                    )
                    if ground_mask.any():
                        gx, gy, gz = x[ground_mask], y[ground_mask], z[ground_mask]
                        g_inside = contains_xy(ground_polygon, gx, gy)
                        if g_inside.any():
                            ground_zs.append(gz[g_inside])
                    mask = (
                        finite
                        & (x >= q_minx) & (x <= q_maxx)
                        & (y >= q_miny) & (y <= q_maxy)
                    )
                    if not mask.any():
                        continue
                    xs, ys, zs = x[mask], y[mask], z[mask]
                    inside = contains_xy(scout_polygon, xs, ys)
                    if not inside.any():
                        continue
                    kept.append(np.column_stack((xs[inside], ys[inside], zs[inside])))
                    kept_classes.append(classifications[mask][inside])
            if not kept:
                continue
            ground_median = (
                float(np.median(np.concatenate(ground_zs)))
                if sum(len(part) for part in ground_zs) >= 10
                else None
            )
            coords, source = _select_building_points(
                np.vstack(kept), np.concatenate(kept_classes), ground_median
            )
            if source is None or len(coords) < MIN_ROOF_POINTS:
                continue
            in_fit = contains_xy(fit_polygon, coords[:, 0], coords[:, 1])
            in_query = contains_xy(query_polygon, coords[:, 0], coords[:, 1])
            fit_coords = coords[in_fit]
            ring_coords = coords[in_query & ~in_fit]
            scout_coords = coords[~in_query]
            if len(fit_coords) < MIN_ROOF_POINTS:
                continue
            point_sources.add(source)
            to_wgs84 = Transformer.from_crs(tile_crs, "EPSG:4326", always_xy=True)
            lon, lat = to_wgs84.transform(fit_coords[:, 0], fit_coords[:, 1])
            local_x, local_y = to_local.transform(lon, lat)
            tile_points.append(np.column_stack((local_x, local_y, fit_coords[:, 2])))
            if len(ring_coords):
                ring_lon, ring_lat = to_wgs84.transform(ring_coords[:, 0], ring_coords[:, 1])
                ring_x, ring_y = to_local.transform(ring_lon, ring_lat)
                tile_ring_points.append(np.column_stack((ring_x, ring_y, ring_coords[:, 2])))
            if len(scout_coords):
                scout_lon, scout_lat = to_wgs84.transform(scout_coords[:, 0], scout_coords[:, 1])
                scout_x, scout_y = to_local.transform(scout_lon, scout_lat)
                tile_scout_points.append(np.column_stack((scout_x, scout_y, scout_coords[:, 2])))
            raw_point_count += len(fit_coords)
            used_items += 1
            used_tile_ids.append(path.name)
        except Exception:
            # One unavailable/corrupt tile must not prevent other tiles being used.
            continue

    if not tile_points:
        return [], {
            "tiles_used": 0,
            "building_class_points": 0,
            "tiles_missing_vertical_units": tiles_missing_vertical_units,
            "reason": "No USGS LAZ tile yielded enough building-classified or elevated non-ground points for this footprint.",
        }

    combined = np.vstack(tile_points)
    unique_points = _deduplicate_lidar_points(combined)
    unique_ring_points = (
        _deduplicate_lidar_points(np.vstack(tile_ring_points))
        if tile_ring_points
        else np.empty((0, 3))
    )
    unique_scout_points = (
        _deduplicate_lidar_points(np.vstack(tile_scout_points))
        if tile_scout_points
        else np.empty((0, 3))
    )
    registration_info: dict[str, Any] = {}
    scout_info: dict[str, Any] = {}
    all_facets, edge_lengths, drawing_ready, gutters, drawing_quality = _facets_from_local_points(
        unique_points, polygon, to_local, from_local,
        ring_points=unique_ring_points, footprint_provider=footprint_provider,
        registration=True, registration_out=registration_info,
        scout_points=unique_scout_points, scout_out=scout_info,
        fit_clip_m=fit_clip_m, allow_scout_extension=allow_scout_extension,
    )
    return all_facets, {
        "edge_lengths_lf": edge_lengths,
        "gutters": gutters,
        "drawing_ready": drawing_ready,
        "drawing_quality": drawing_quality,
        "registration": registration_info,
        "footprint_provider": footprint_provider,
        "roof_outline_footprint": footprint_provider in ROOF_OUTLINE_PROVIDERS,
        "overhang_ring_m": OVERHANG_RING_M,
        "scout_points": len(unique_scout_points),
        "footprint_scout_extension": scout_info or None,
        "tiles_used": used_items,
        "tile_ids_used": used_tile_ids,
        "building_class_points": len(unique_points),
        "overhang_ring_points": len(unique_ring_points),
        "raw_building_class_points": raw_point_count,
        "duplicate_points_removed": raw_point_count - len(unique_points),
        "tiles_missing_vertical_units": tiles_missing_vertical_units,
        "vertical_unit_to_meters_factors": sorted(vertical_unit_factors),
        "points_source": (
            point_sources.pop() if len(point_sources) == 1 else "mixed"
        ),
    }


def _tnm_project_key(item: dict[str, Any]) -> str:
    parts = str(item.get("title", "")).split()
    return parts[4] if len(parts) > 4 else ""


def _tnm_project_groups(
    laz_items: list[dict[str, Any]],
) -> list[tuple[str, list[dict[str, Any]]]]:
    """Group TNM LAZ items into survey projects, newest project first.

    Tiles from different surveys of the same ground must never be mixed
    into one point set, so each project is attempted on its own. Within a
    project the established discipline applies unchanged: tiles over the
    download size limit are excluded and at most MAX_TNM_TILES are used.
    A project whose tiles are all over the limit groups to an empty list.
    """
    by_project: dict[str, list[dict[str, Any]]] = {}
    for item in laz_items:
        by_project.setdefault(_tnm_project_key(item), []).append(item)

    def project_newest(group: list[dict[str, Any]]) -> str:
        return max(str(item.get("dateCreated") or "") for item in group)

    groups: list[tuple[str, list[dict[str, Any]]]] = []
    for project, group in sorted(
        by_project.items(),
        key=lambda entry: (project_newest(entry[1]), entry[0]),
        reverse=True,
    ):
        # Determinism (round 5): the API's item order is not a
        # contract — it has been observed to vary between calls, and
        # the tile order fixes both which tiles survive the cap and
        # the order their points concatenate in, which the seeded
        # fitters downstream read positionally. Pin the order to the
        # tiles' own identities so the same search result always
        # assembles the same pool.
        usable = sorted(
            (
                item
                for item in group
                if float(item.get("sizeInBytes") or 0) <= MAX_TNM_TILE_MB * 1_000_000
            ),
            key=lambda item: (
                str(item.get("title") or ""),
                str(item.get("downloadURL") or ""),
            ),
        )[:MAX_TNM_TILES]
        groups.append((project, usable))
    return groups


def _tnm_search_retry_delay(retry_index: int) -> float:
    """Exponential backoff between TNM product-search attempts.

    `retry_index` is 0-based (0 = the pause before the second attempt):
    base, 2x base, 4x base, ... capped at the configured maximum.
    """
    return min(
        TNM_SEARCH_RETRY_BASE_DELAY_S * (2**max(0, retry_index)),
        TNM_SEARCH_RETRY_MAX_DELAY_S,
    )


def _tnm_search_failure_message(
    last_status: int | None, attempts_made: int, *, retryable: bool
) -> str:
    """Plain-language terminal error for a TNM product search that did
    not return tiles. No URL, no exception repr: this string becomes the
    job error the CRM shows, so it must read as a sentence a homeowner's
    roofer can act on. The technical detail stays in the exception chain
    for the server logs."""
    if not retryable and last_status is not None:
        return (
            "The USGS National Map elevation service rejected the tile search "
            f"(HTTP {last_status}). No measurement was made — this address may "
            "be outside the published elevation coverage."
        )
    if last_status is not None:
        cause = f"it kept returning HTTP {last_status} after {attempts_made} attempts"
    else:
        cause = f"it could not be reached after {attempts_made} attempts"
    return (
        "The USGS National Map elevation service is temporarily down "
        f"({cause}). No measurement was made — please retry in a few minutes."
    )


def _tile_sidecar_path(tile_path: Path) -> Path:
    """Sidecar file holding a cached tile's TNM identity and the
    footprint search box that discovered it: `<tile>.laz.tnm.json`."""
    return Path(str(tile_path) + ".tnm.json")


def _write_tile_sidecar(
    tile_path: Path,
    item: dict[str, Any],
    discovery_bbox: tuple[float, float, float, float],
) -> None:
    """Record a cached tile's TNM identity so it can be found again
    while the TNM search is down (see _cached_tnm_tile_groups).
    Best-effort by design: a sidecar that fails to write never fails
    the measurement — the tile is still usable once a live search
    names it."""
    try:
        sidecar = {
            "downloadURL": str(item.get("downloadURL", "")),
            "title": str(item.get("title", "")),
            "project": _tnm_project_key(item),
            "dateCreated": str(item.get("dateCreated") or ""),
            "sizeInBytes": item.get("sizeInBytes"),
            "discovery_bbox": [float(value) for value in discovery_bbox],
            "written_at": epoch_seconds(),
        }
        _tile_sidecar_path(tile_path).write_text(json.dumps(sidecar), encoding="utf-8")
    except Exception:  # noqa: BLE001 — sidecars are advisory, never load-bearing
        pass


def _cached_tnm_tile_groups(
    polygon: Polygon,
) -> list[tuple[str, list[dict[str, Any]]]]:
    """Cached tiles that cover this footprint, grouped by survey project
    newest first — the same shape _tnm_project_groups returns, but
    sourced from the local cache + sidecars instead of the TNM search.

    A tile counts as covering when the footprint sits inside the
    discovery box its sidecar recorded, expanded by
    TNM_CACHE_FALLBACK_MARGIN_M. Tiles cached before sidecars existed
    have no sidecar and cannot be found this way; they are still used
    normally once a live search names them. A cached file whose LASF
    signature is gone is skipped here (ensure_tile would drop it too).
    """
    if not LIDAR_CACHE_DIR.is_dir():
        return []
    minx, miny, maxx, maxy = polygon.bounds
    margin_lat = TNM_CACHE_FALLBACK_MARGIN_M / 111_320.0
    margin_lon = TNM_CACHE_FALLBACK_MARGIN_M / max(
        111_320.0 * math.cos(math.radians((miny + maxy) / 2.0)), 1.0
    )
    covering: list[dict[str, Any]] = []
    for sidecar_path in sorted(LIDAR_CACHE_DIR.glob("*.laz.tnm.json")):
        tile_name = sidecar_path.name[: -len(".tnm.json")]
        tile_path = LIDAR_CACHE_DIR / tile_name
        if not tile_path.is_file():
            continue
        try:
            with open(tile_path, "rb") as handle:
                if handle.read(4) != b"LASF":
                    continue
            sidecar = json.loads(sidecar_path.read_text(encoding="utf-8"))
            discovery = [float(value) for value in sidecar["discovery_bbox"]]
            if len(discovery) != 4:
                continue
        except (OSError, ValueError, KeyError, TypeError):
            continue
        dminx, dminy, dmaxx, dmaxy = discovery
        if (
            dminx - margin_lon <= minx
            and dminy - margin_lat <= miny
            and maxx <= dmaxx + margin_lon
            and maxy <= dmaxy + margin_lat
        ):
            covering.append(
                {
                    "title": sidecar.get("title", ""),
                    "dateCreated": sidecar.get("dateCreated", ""),
                    "sizeInBytes": sidecar.get("sizeInBytes"),
                    "downloadURL": sidecar.get("downloadURL", ""),
                }
            )
    return _tnm_project_groups(covering)


class _RetryableLidarFailure(RuntimeError):
    """A LiDAR source failed transiently — USGS throttling, a tile
    download that never landed, a cache race between concurrent jobs.

    Transient failure carries no information about whether a survey
    covers the footprint, so it must never be read as "no data": the
    measurement fails retryably (HTTP 503, a failed job the CRM
    resubmits) instead of reporting the address unmeasurable or
    substituting an older, poorer survey's numbers. Only a tile that
    was downloaded and read, yet yielded no roof points, is evidence
    a survey does not cover the footprint.
    """


async def _read_lidar_facets_tnm(
    polygon: Polygon,
    footprint_provider: str | None = None,
    report: ProgressReporter | None = None,
    fit_clip_m: float = 0.75, allow_scout_extension: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fallback LiDAR source: USGS Lidar Point Cloud tiles via The National Map.

    Planetary Computer's COPC conversion has no coverage for parts of South
    Florida (Miami-Dade and Broward included), while the same USGS surveys are
    published as LAZ tiles through TNM. Tiles are large, so they are cached on
    disk and reused for every nearby address.
    """
    minx, miny, maxx, maxy = polygon.bounds

    async def search_tiles(bbox: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        # Bounded retries with exponential backoff: the product search
        # answers transient 429/5xx under load (and flapped to a
        # sustained HTTP 500 on 2026-11-30), and an unretried HTTP error
        # here zeroes the whole measurement. A hands-off pipeline absorbs
        # the transient instead of surfacing it. Only retryable statuses
        # and transport errors are retried; a hard client error fails
        # fast. After the budget is exhausted the failure is terminal
        # and plain-language — a transient USGS failure, never evidence
        # that no tiles are published.
        last_error: Exception | None = None
        last_status: int | None = None
        attempts_made = 0
        payload: dict[str, Any] = {}
        succeeded = False
        for attempt in range(TNM_SEARCH_ATTEMPTS):
            # Report every attempt: a search that stays down burns its
            # whole retry budget (up to 4 × 30 s plus backoff) in
            # silence, and a polling client must not read that silence
            # as a stalled job.
            if report is not None:
                report(
                    "lidar",
                    f"Checking USGS tile coverage — attempt {attempt + 1} "
                    f"of {TNM_SEARCH_ATTEMPTS}",
                    None,
                )
            if attempt:
                await asyncio.sleep(_tnm_search_retry_delay(attempt - 1))
            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(30.0, connect=10.0),
                    headers={"User-Agent": USER_AGENT},
                ) as client:
                    response = await client.get(
                        TNM_PRODUCTS_URL,
                        params={
                            "datasets": "Lidar Point Cloud (LPC)",
                            "bbox": bbox,
                            "max": 12,
                            "outputFormat": "JSON",
                        },
                    )
                    response.raise_for_status()
                    payload = response.json()
                succeeded = True
                break
            except (httpx.HTTPStatusError, httpx.TransportError) as exc:
                attempts_made = attempt + 1
                last_error = exc
                if isinstance(exc, httpx.HTTPStatusError):
                    last_status = exc.response.status_code
                    if last_status not in TNM_RETRYABLE_STATUSES:
                        break
        if not succeeded:
            raise _RetryableLidarFailure(
                _tnm_search_failure_message(
                    last_status,
                    attempts_made,
                    retryable=last_status is None
                    or last_status in TNM_RETRYABLE_STATUSES,
                )
            ) from last_error
        items = payload.get("items", [])
        laz = [
            item for item in items
            if str(item.get("downloadURL", "")).lower().endswith(".laz")
        ]
        return laz, payload

    # The TNM search can stay down through its whole retry budget while
    # tiles for this area are already in the local cache (downloaded for
    # a nearby address earlier in this service lifetime). Fall back to
    # those cached tiles instead of failing the measurement; when no
    # cached tile covers the footprint, the retryable failure stands and
    # the CRM shows its plain-language message with a retry.
    tnm_search_failed = False
    items: list[dict[str, Any]] = []
    groups: list[tuple[str, list[dict[str, Any]]]] = []
    try:
        laz_items, payload = await search_tiles(f"{minx},{miny},{maxx},{maxy}")
        items = payload.get("items", [])
        if not laz_items:
            # TNM's product search is unreliable for building-sized
            # bounding boxes: it intermittently answers HTTP 200 with an
            # error envelope and no items, so a small footprint reads as
            # "no tiles published" even where tiles exist (Annel's
            # Miami-Dade D23 tiles, for one). Retry with the box padded to
            # a ~450 m span, up to two more attempts — the search only
            # discovers candidate tiles; the points are clipped to the
            # footprint later, and a tile is far larger than the padding.
            # Addresses whose first search already works are untouched.
            span_x = max(maxx - minx, 0.004)
            span_y = max(maxy - miny, 0.004)
            center_x, center_y = (minx + maxx) / 2.0, (miny + maxy) / 2.0
            padded = (
                f"{center_x - span_x / 2},{center_y - span_y / 2},"
                f"{center_x + span_x / 2},{center_y + span_y / 2}"
            )
            for _attempt in range(2):
                laz_items, payload = await search_tiles(padded)
                items = payload.get("items", [])
                if laz_items:
                    break
    except _RetryableLidarFailure:
        tnm_search_failed = True
        groups = _cached_tnm_tile_groups(polygon)
        if not any(tiles for _project, tiles in groups):
            raise
        if report is not None:
            report(
                "lidar",
                "The USGS tile search is down — reusing tiles already "
                "downloaded for this area",
                None,
            )
        laz_items = [item for _project, tiles in groups for item in tiles]
        items = laz_items
    if not tnm_search_failed:
        if not laz_items:
            reason = "No USGS Lidar Point Cloud tiles are published for this footprint."
            if payload.get("error"):
                reason = f"USGS TNM product search returned an error: {payload['error']}"
            return [], {
                "tnm_products": len(items),
                "reason": reason,
            }
        # Prefer the newest survey project; older legacy tiles of the same
        # ground must not be mixed into one point set. Projects are attempted
        # newest first, one at a time (see the attempt loop below).
        groups = _tnm_project_groups(laz_items)
    if not any(tiles for _project, tiles in groups):
        return [], {
            "tnm_products": len(items),
            "reason": "USGS Lidar tiles for this footprint exceed the download size limit.",
        }

    LIDAR_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    # Tiles are fetched concurrently: each tile's download is independent,
    # and the USGS host throttles per connection, so serial downloads of a
    # two-tile footprint multiply the cold-cache wait for no reason.
    download_progress: dict[str, tuple[int, int | None]] = {}
    last_reported_fraction = -1.0

    def tile_progress(url: str, downloaded: int, total: int | None) -> None:
        nonlocal last_reported_fraction
        if report is None:
            return
        download_progress[url] = (downloaded, total)
        done = sum(done for done, _ in download_progress.values())
        known_total = sum(total for _, total in download_progress.values() if total)
        fraction = (done / known_total) if known_total else None
        if fraction is not None and fraction - last_reported_fraction < 0.01 and fraction < 1.0:
            return
        if fraction is not None:
            last_reported_fraction = fraction
        report(
            "downloading_tiles",
            f"Downloading USGS LiDAR tiles — {done / 1_000_000:.0f} MB"
            + (f" of {known_total / 1_000_000:.0f} MB" if known_total else ""),
            fraction,
        )

    async def ensure_tile(
        item: dict[str, Any],
        discovery_bbox: tuple[float, float, float, float] | None = None,
    ) -> Path:
        url = str(item["downloadURL"])
        dest = LIDAR_CACHE_DIR / url.rsplit("/", 1)[-1]
        last_error: Exception | None = None
        for attempt in range(ENSURE_TILE_ATTEMPTS):
            if attempt:
                await asyncio.sleep(ENSURE_TILE_RETRY_DELAY_S * attempt)
            try:
                if dest.exists():
                    # Self-healing cache: a tile that entered the cache before
                    # the LASF check existed (or was truncated by a crashed
                    # write) must not poison every future analysis of this
                    # area — drop it and download a fresh copy instead of
                    # failing the request. Nobody babysits the cache.
                    try:
                        with open(dest, "rb") as handle:
                            if handle.read(4) != b"LASF":
                                dest.unlink(missing_ok=True)
                    except FileNotFoundError:
                        # A concurrent job replaced the file between the
                        # existence check and the read; the download below
                        # (or its own finished copy) settles it.
                        pass
                if not dest.exists():
                    # Shared across concurrent jobs: two jobs needing
                    # this tile download it once (see _download_tile_shared).
                    await _download_tile_shared(
                        url,
                        dest,
                        on_progress=lambda done, total: tile_progress(url, done, total),
                    )
                # Record the tile's identity and the footprint search box
                # that discovered it, so a later measurement can reuse
                # this tile from the cache while the TNM search is down.
                if discovery_bbox is not None:
                    _write_tile_sidecar(dest, item, discovery_bbox)
                return dest
            except Exception as exc:  # noqa: BLE001 — retried below, then re-raised
                last_error = exc
                # A hard client error means the tile itself is gone or
                # forbidden; retrying cannot change that answer.
                if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (
                    400,
                    401,
                    403,
                    404,
                    410,
                ):
                    raise
        raise last_error if last_error else RuntimeError(f"Tile download failed: {url}")

    # A tile that fails to download must not zero the measurement when a
    # sibling tile already covers the footprint (points are clipped to the
    # footprint later, and most footprints need only one of their tiles).
    #
    # Projects are attempted newest first and never mixed. A survey whose
    # tile grid covers the footprint on paper can still yield no roof
    # points for it — a neighbouring county's tile bbox spills across the
    # county line while its flown coverage stops at the border (observed
    # with a Miami-Dade D23 tile over a Broward footprint in West Park,
    # where the 2018 Southeast survey covers the house fully). When a
    # project yields no facets, the next survey is tried instead of
    # reporting the address unmeasurable while a covering survey sits
    # unused.
    #
    # "Yields no facets" has a strict meaning, though: every tile of the
    # project was downloaded and read, and the points simply were not
    # there. A project whose tiles failed to download — all of them, or
    # some of them while the rest yielded nothing — is UNREADABLE, not
    # empty: the missing tile may be exactly the one covering the
    # footprint (observed in production at Miramar, where a transient
    # FileNotFoundError on the 2018 survey's tile let the chain fall
    # through to the coarse 2007 county scan and produce a deformed
    # measurement of a validated address). An unreadable project stops
    # the chain and raises a retryable failure: no older, poorer survey
    # may be substituted on the strength of a download error.
    projects_tried: list[str] = []
    attempt_metas: list[dict[str, Any]] = []
    blocked_project: str | None = None
    blocked_error: BaseException | None = None
    for project, tiles in groups:
        if not tiles:
            continue
        projects_tried.append(project)
        gathered = await asyncio.gather(
            *[
                ensure_tile(item, discovery_bbox=(minx, miny, maxx, maxy))
                for item in tiles
            ],
            return_exceptions=True,
        )
        tile_paths: list[Path] = []
        download_errors: list[str] = []
        first_error: BaseException | None = None
        for item, outcome in zip(tiles, gathered):
            if isinstance(outcome, Path):
                tile_paths.append(outcome)
            else:
                if first_error is None and isinstance(outcome, BaseException):
                    first_error = outcome
                download_errors.append(
                    f"{str(item['downloadURL']).rsplit('/', 1)[-1]}: {type(outcome).__name__}"
                )
        if not tile_paths:
            blocked_project, blocked_error = project, first_error
            attempt_metas.append(
                {"tnm_project": project, "tile_download_failures": download_errors}
            )
            break
        if report is not None:
            report("fitting_planes", "Fitting roof planes to the LiDAR points", None)
        # Same conditional-call discipline as _measure_footprint:
        # the exactness positionals are appended only when they
        # depart from the defaults, keeping the historical
        # three-argument shape for test doubles of _tnm_points_local.
        points_extras: dict[str, Any] = {}
        if fit_clip_m != 0.75:
            points_extras["fit_clip_m"] = fit_clip_m
        if not allow_scout_extension:
            points_extras["allow_scout_extension"] = allow_scout_extension
        facets, meta = _tnm_points_local(polygon, tile_paths, footprint_provider, **points_extras)
        if facets:
            return facets, {
                "source": "USGS National Map (TNM) Lidar Point Cloud LAZ",
                "tnm_project": project,
                "tnm_products": len(items),
                **(
                    {"tnm_search_failed": True, "tnm_cache_fallback": True}
                    if tnm_search_failed
                    else {}
                ),
                **(
                    {"tnm_projects_tried": projects_tried}
                    if len(projects_tried) > 1
                    else {}
                ),
                **({"tile_download_failures": download_errors} if download_errors else {}),
                **meta,
            }
        attempt_metas.append(
            {
                "tnm_project": project,
                **meta,
                **({"tile_download_failures": download_errors} if download_errors else {}),
            }
        )
        if download_errors:
            blocked_project, blocked_error = project, first_error
            break

    if blocked_project is not None:
        raise _RetryableLidarFailure(
            f"USGS LiDAR project {blocked_project} could not be downloaded "
            f"({blocked_error}); whether it covers this footprint is unknown, "
            "so no older survey was substituted. Retry the measurement."
        )
    return [], {
        "tnm_products": len(items),
        "tnm_projects_attempted": attempt_metas,
        **(
            {"tnm_search_failed": True, "tnm_cache_fallback": True}
            if tnm_search_failed
            else {}
        ),
        "reason": (
            "No USGS Lidar survey project yielded enough building-classified "
            "or elevated non-ground points for this footprint."
        ),
    }


@app.get("/health")
def health():
    with _JOBS_LOCK:
        queued = sum(1 for job in _JOBS.values() if job["status"] == "queued")
        running = sum(1 for job in _JOBS.values() if job["status"] == "running")
    cached_tiles = (
        len(list(LIDAR_CACHE_DIR.glob("*.laz"))) if LIDAR_CACHE_DIR.is_dir() else 0
    )
    return {
        "status": "ok",
        "service": APP_NAME,
        "lidar_collection": STAC_COLLECTION,
        "jobs_queued": queued,
        "jobs_running": running,
        "cached_tiles": cached_tiles,
    }


def _analysis_cache_key(request: AnalyzeRequest) -> str:
    key = (
        request.street_address.strip().casefold()
        if request.street_address
        else f"{float(request.lat):.6f},{float(request.lon):.6f}"
    ) + (f":candidate:{request.footprint_candidate_id}" if request.footprint_candidate_id else "")
    # A pin-steered run can select a different building than the plain
    # address run, so it must never share the plain run's cache entry.
    if request.pin_lat is not None and request.pin_lon is not None:
        key += f":pin:{float(request.pin_lat):.6f},{float(request.pin_lon):.6f}"
    # A multi-structure run returns extra payload the plain run does
    # not have; the two must never share a cache entry either.
    if request.include_outbuilding:
        key += ":structures"
    return key


async def _measure_footprint(
    footprint: Polygon,
    footprint_provider: Any,
    report: ProgressReporter | None = None,
    fit_clip_m: float = 0.75, allow_scout_extension: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, Any], Any, Any]:
    """Measure one building footprint with the LiDAR facet pipeline:
    the COPC path first, the USGS TNM LAZ tiles as fallback — the
    exact sequence the main structure has always used, shared so a
    detached structure is measured identically to the main house.
    Returns (facets, lidar_meta, edge_lengths_lf, gutters); the edge
    totals and the gutters are popped out of the metadata exactly as
    the single-structure flow did."""
    # The COPC catalogue search and point-cloud read run synchronously
    # and can take minutes with no other progress tick — report the
    # step so a polling client does not read the silence as a stall.
    if report is not None:
        report("lidar", "Searching the 3DEP point-cloud catalogue for this footprint", None)
    # The exactness options (round 7) are passed to the readers only
    # when they depart from the defaults: the historical two-argument
    # call shape is what test doubles for these readers are written
    # against, and a parcel-bounded footprint is the only caller that
    # ever departs.
    reader_extras: dict[str, Any] = {}
    if fit_clip_m != 0.75:
        reader_extras["fit_clip_m"] = fit_clip_m
    if not allow_scout_extension:
        reader_extras["allow_scout_extension"] = allow_scout_extension
    try:
        facets, lidar_meta = _read_lidar_facets(footprint, footprint_provider, **reader_extras)
    except Exception as exc:
        facets, lidar_meta = [], {"reason": f"3DEP lookup failed: {type(exc).__name__}"}
    if not facets:
        # The COPC path produced no facets. That covers both "no COPC items
        # intersect the footprint" (true for most of Miami-Dade) and the
        # subtler case where an item intersects the search bbox yet yields no
        # usable roof points (observed in Broward: stac_items=1, tiles_used=0).
        # Either way, fall back to the same USGS surveys published as LAZ
        # tiles via The National Map.
        if report is not None:
            report("lidar", "No 3DEP coverage here — checking USGS National Map tiles", None)
        try:
            if report is not None:
                tnm_facets, tnm_meta = await _read_lidar_facets_tnm(
                    footprint, footprint_provider, report=report, **reader_extras,
                )
            else:
                tnm_facets, tnm_meta = await _read_lidar_facets_tnm(
                    footprint, footprint_provider, **reader_extras,
                )
        except _RetryableLidarFailure as exc:
            # Transient acquisition failure: fail the request retryably
            # (a failed job the CRM resubmits, a 503 on the sync path)
            # instead of letting the address read as unmeasurable.
            raise HTTPException(503, str(exc)) from exc
        except Exception as exc:
            tnm_facets, tnm_meta = [], {"reason": f"TNM lookup failed: {type(exc).__name__}"}
        if tnm_facets:
            facets, lidar_meta = tnm_facets, tnm_meta
        else:
            lidar_meta = {**lidar_meta, "tnm_fallback": tnm_meta}
    edge_lengths_lf = lidar_meta.pop("edge_lengths_lf", None)
    gutters = lidar_meta.pop("gutters", None)
    return facets, lidar_meta, edge_lengths_lf, gutters


def _structure_roof_payload(
    facets: list[dict[str, Any]], lidar_meta: dict[str, Any], edge_lengths_lf: Any,
    gutters: Any = None, drawing_quality: Any = None,
) -> dict[str, Any]:
    """The `roof` object for one structure, shaped exactly like the
    top-level response's roof object. The headline (area_sqft /
    total_squares) is the MAIN HOUSE only (scope decision
    2026-12-07): detachable sections ship separately in
    `detachable_sections` with their own subtotals, and
    `combined_area_sqft` keeps the all-sections total visible so
    nothing is silently dropped."""
    main_facets = _main_house_facets(facets)
    area = sum(facet["area_sqft"] for facet in main_facets)
    total_area = sum(facet["area_sqft"] for facet in facets)
    sections = _detachable_sections_payload(facets)
    return {
        "facet_count": len(facets),
        "area_sqft": round(area, 1) if facets else None,
        "total_squares": round(area / 100.0, 3) if facets else None,
        "combined_area_sqft": round(total_area, 1) if sections else None,
        "detachable_sections": sections,
        "scope_review": _scope_review_payload(facets) if facets else None,
        "dominant_pitch_rise_per_12": (
            max(main_facets, key=lambda facet: facet["area_sqft"])["pitch_rise_per_12"]
            if facets
            else None
        ),
        "facets": facets,
        "edge_lengths_lf": edge_lengths_lf if facets else None,
        "gutters": gutters if facets else None,
        "drawing_ready": bool(lidar_meta.get("drawing_ready")) if facets else False,
        "drawing_quality": drawing_quality if facets else None,
        "label_check": (
            _label_check_for_payload(
                facets, edge_lengths_lf, round(area, 1), sections
            )
            if facets
            else None
        ),
    }


def _structure_footprint_payload(polygon: Polygon, meta: dict[str, Any]) -> dict[str, Any]:
    """The `footprint` object for one structure, shaped exactly like
    the top-level response's footprint object."""
    return {
        "source": meta.get("provider", "Unknown public footprint source"),
        "source_id": meta.get("source_id"),
        "osm_way_id": meta.get("source_id") if meta.get("provider") == "OpenStreetMap" else None,
        "area_sqft": round(_polygon_area_sqft(polygon), 1),
        **_footprint_match_fields(meta),
        "polygon_geojson": mapping(polygon),
        "building_tags": meta.get("building_tags", {}),
    }


async def _run_analysis(
    request: AnalyzeRequest, report: ProgressReporter | None = None
) -> dict[str, Any]:
    """The full address → measurement pipeline behind both analyze APIs.

    The synchronous endpoint awaits this inline; the jobs API runs it on a
    worker thread. `report` receives coarse progress (stage, detail,
    download fraction) so a polling client can show what a long cold-cache
    run is doing instead of a silent spinner.
    """
    cache_key = _analysis_cache_key(request)
    cached = _RESPONSE_CACHE.get(cache_key)
    if cached and cached[0] > monotonic():
        return cached[1]
    if report is not None:
        report("geocoding", "Locating the address", None)
    if request.street_address:
        lat, lon, matched_address, address_provenance = await geocode_with_provenance(request.street_address)
    else:
        lat, lon = float(request.lat), float(request.lon)
        matched_address = f"{lat:.7f}, {lon:.7f}"
        address_provenance = {"source": "User-provided coordinates"}
    # Pin steering: with a street address AND a user pin, the pin —
    # not the geocoded address point — is the point footprint search
    # and auto-selection score against (containment first, then
    # distance), which is what makes the CRM's movable pin meaningful.
    # The footprint match fields in the response then describe the pin
    # point, and the response location stays the geocoded point.
    pin_used = bool(
        request.street_address and request.pin_lat is not None and request.pin_lon is not None
    )
    selection_lat, selection_lon = (
        (float(request.pin_lat), float(request.pin_lon)) if pin_used else (lat, lon)
    )
    if report is not None:
        report("footprint", "Matching the building footprint", None)
    footprint, footprint_meta = await get_footprint(selection_lat, selection_lon, request.street_address, request.footprint_candidate_id)
    # Internal multi-structure evidence (see get_footprint); popped
    # unconditionally so it can never leak into a response.
    candidate_pool = footprint_meta.pop("_candidate_pool", [])
    footprint_sqft = _polygon_area_sqft(footprint)
    footprint_provider = footprint_meta.get("provider")
    if report is not None:
        report("lidar", "Reading public LiDAR coverage for the building", None)
    facets, lidar_meta, edge_lengths_lf, gutters = await _measure_footprint(
        footprint,
        footprint_provider,
        report,
        fit_clip_m=(
            PARCEL_BOUNDED_FIT_CLIP_M
            if footprint_meta.get("parcel_unit_bounding")
            else 0.75
        ),
        allow_scout_extension=not footprint_meta.get("parcel_unit_bounding"),
    )
    drawing_quality = lidar_meta.pop("drawing_quality", None)
    lidar_area = sum(facet["area_sqft"] for facet in facets)
    # Headline = main house only (scope decision 2026-12-07);
    # detachable sections ship in roof.detachable_sections.
    main_facets = _main_house_facets(facets)
    lidar_area = sum(facet["area_sqft"] for facet in main_facets)
    total_area = sum(facet["area_sqft"] for facet in facets)
    sections = _detachable_sections_payload(facets)
    # Analysis-level scope evidence (pro-comparison 2026-12-08,
    # REPORT D7/D8): scope failures that are not tied to one facet
    # must still surface in roof.scope_review — never silently
    # ship. (1) The selected footprint's extent signature (a
    # multi-unit strip measured whole). (2) Footprint territory no
    # drawn facet covers (a section never measured, NW60). (3) A
    # separate building the detached-structure classification
    # accepts on this property: with include_outbuilding it is
    # measured below and ships in `structures`; without it, it is
    # flagged here instead of vanishing from the payload (Heron).
    scope_extra_items: list[dict[str, Any]] = []
    extent_review = footprint_meta.get("extent_review")
    if isinstance(extent_review, dict) and extent_review.get("reason"):
        scope_extra_items.append(
            {"facet_id": None, "reason": extent_review["reason"]}
        )
    if facets:
        coverage_item = _footprint_coverage_review(footprint, facets)
        if coverage_item is not None:
            scope_extra_items.append(coverage_item)
        if not request.include_outbuilding and candidate_pool:
            detected, _classification_audit = _classify_detached_structures(
                footprint, footprint_meta, candidate_pool,
                request.street_address,
            )
            for gap_m, _s_polygon, s_meta in detected:
                scope_extra_items.append(
                    {
                        "facet_id": None,
                        "reason": (
                            "Separate building detected on the same "
                            f"property ({float(s_meta.get('area_sqft') or 0.0):,.0f} sq ft "
                            f"footprint, {gap_m:.1f} m from the main "
                            "house): under the scope rule it is a "
                            "detachable structure that must be measured "
                            "and quoted as its own section. It was not "
                            "measured in this run (multi-structure "
                            "measurement is off), so it is flagged for "
                            "scope review instead of being silently "
                            "dropped."
                        ),
                    }
                )
    scope_review = (
        _scope_review_payload(facets, scope_extra_items)
        if facets
        else (
            {"needed": True, "items": scope_extra_items}
            if scope_extra_items
            else None
        )
    )
    status = "lidar_facets" if facets else "footprint_only"
    result = {
        "status": status,
        "verification": "unverified_public_data",
        "matched_address": matched_address,
        "address_match": address_provenance,
        "location": {"lat": lat, "lon": lon},
        "footprint": {
            "source": footprint_meta.get("provider", "Unknown public footprint source"),
            "source_id": footprint_meta.get("source_id"),
            "osm_way_id": footprint_meta.get("source_id") if footprint_meta.get("provider") == "OpenStreetMap" else None,
            "area_sqft": round(footprint_sqft, 1),
            **_footprint_match_fields(footprint_meta),
            **(
                {
                    "point_hint": {
                        "lat": round(selection_lat, 7),
                        "lon": round(selection_lon, 7),
                        "source": "user_pin",
                    }
                }
                if pin_used
                else {}
            ),
            "polygon_geojson": mapping(footprint),
            "building_tags": footprint_meta.get("building_tags", {}),
        },
        "lidar": {"source": "Microsoft Planetary Computer / USGS 3DEP COPC", **lidar_meta},
        "roof": {
            "facet_count": len(facets),
            "area_sqft": round(lidar_area, 1) if facets else None,
            "total_squares": round(lidar_area / 100.0, 3) if facets else None,
            "combined_area_sqft": round(total_area, 1) if sections else None,
            "detachable_sections": sections,
            "scope_review": scope_review,
            "dominant_pitch_rise_per_12": (
                max(main_facets, key=lambda facet: facet["area_sqft"])["pitch_rise_per_12"] if facets else None
            ),
            "facets": facets,
            "edge_lengths_lf": edge_lengths_lf if facets else None,
            "gutters": gutters if facets else None,
            "drawing_ready": bool(lidar_meta.get("drawing_ready")) if facets else False,
            "drawing_quality": drawing_quality if facets else None,
            "label_check": (
                _label_check_for_payload(
                    facets, edge_lengths_lf, round(lidar_area, 1), sections
                )
                if facets
                else None
            ),
        },
        "fallback": {
            "available": not bool(facets),
            "mode": "manual_pitch_and_facet_review" if not facets else None,
            "footprint_area_sqft": round(footprint_sqft, 1),
            "message": (
                "No adequate classified roof point cloud was available. The footprint is a ground outline, "
                "not a roof surface. Enter or trace roof planes and pitch before producing a measured report."
                if not facets else None
            ),
        },
        "disclaimer": (
            "Automated public-data output is preliminary and not a survey, engineering certification, "
            "or site-verified takeoff. Confirm geometry and quantities before ordering materials or submitting permits."
        ),
    }
    if request.include_outbuilding:
        # Multi-structure mode: the top-level payload above always
        # describes the main structure; this additive block identifies
        # the detached structures on the same property from the
        # footprint candidate pool, measures each with the same
        # pipeline, and reports every structure in the same shape so
        # the CRM can swap between them without re-measuring.
        detached, classification_audit = _classify_detached_structures(
            footprint, footprint_meta, candidate_pool, request.street_address
        )
        selection = footprint_meta.get("selection")
        structures: list[dict[str, Any]] = [
            {
                "role": "main",
                "label": "Main house",
                "candidate_id": footprint_meta.get("candidate_id"),
                "status": result["status"],
                "provider": footprint_provider,
                "selection_basis": (
                    selection.get("basis", []) if isinstance(selection, dict) else []
                ),
                "distance_to_main_m": 0.0,
                "location": {
                    "lat": round(float(footprint.centroid.y), 7),
                    "lon": round(float(footprint.centroid.x), 7),
                },
                "footprint": result["footprint"],
                "lidar": result["lidar"],
                "roof": result["roof"],
            }
        ]
        audit_by_candidate = {
            entry.get("candidate_id"): entry for entry in classification_audit
        }
        for index, (gap_m, structure_polygon, structure_meta) in enumerate(detached, start=1):
            if report is not None:
                report(
                    "fitting_planes",
                    f"Measuring detached structure {index} of {len(detached)}",
                    None,
                )
            s_facets, s_lidar_meta, s_edges, s_gutters = await _measure_footprint(
                structure_polygon, structure_meta.get("provider"), report
            )
            s_drawing_quality = s_lidar_meta.pop("drawing_quality", None)
            audit_entry = audit_by_candidate.get(structure_meta.get("candidate_id")) or {}
            structures.append(
                {
                    "role": "detached",
                    "label": f"Detached structure {index}",
                    "candidate_id": structure_meta.get("candidate_id"),
                    "status": "lidar_facets" if s_facets else "footprint_only",
                    "provider": structure_meta.get("provider"),
                    "selection_basis": audit_entry.get("reasons", []),
                    "distance_to_main_m": round(gap_m, 2),
                    "location": {
                        "lat": round(float(structure_polygon.centroid.y), 7),
                        "lon": round(float(structure_polygon.centroid.x), 7),
                    },
                    "footprint": _structure_footprint_payload(
                        structure_polygon, structure_meta
                    ),
                    "lidar": {
                        "source": "Microsoft Planetary Computer / USGS 3DEP COPC",
                        **s_lidar_meta,
                    },
                    "roof": _structure_roof_payload(
                        s_facets, s_lidar_meta, s_edges, s_gutters, s_drawing_quality
                    ),
                }
            )
        result["structures"] = structures
        result["structures_audit"] = {
            "method": "same_property_footprint_classification",
            "main_candidate_id": footprint_meta.get("candidate_id"),
            "candidates_considered": len(classification_audit),
            "detached_max_gap_m": DETACHED_MAX_GAP_M,
            "detached_max_centroid_m": DETACHED_MAX_CENTROID_M,
            "detached_max_structures": DETACHED_MAX_STRUCTURES,
            "detached_max_area_sqft": DETACHED_MAX_AREA_SQFT,
            "detached_max_area_fraction": DETACHED_MAX_AREA_FRACTION,
            "candidates": classification_audit,
        }
    # Only successful measurements are cached. A footprint_only
    # result usually means a transient provider failure (a USGS
    # throttle or 5xx during tile download); caching it for the full
    # TTL would keep the address broken for a day and force a human
    # to notice — the hands-off flow must heal on the next request.
    if facets:
        if len(_RESPONSE_CACHE) >= MAX_RESPONSE_CACHE:
            expired_or_oldest = min(_RESPONSE_CACHE, key=lambda key: _RESPONSE_CACHE[key][0])
            _RESPONSE_CACHE.pop(expired_or_oldest, None)
        _RESPONSE_CACHE[cache_key] = (monotonic() + CACHE_TTL_SECONDS, result)
    return result


@app.post("/v1/roof/locate")
async def locate_building(request: LocateRequest):
    """Resolve a point/address to the building footprint the
    measurement pipeline would select for it — lookup only, no LiDAR
    and no measurement.

    Runs the exact candidate lookup + deterministic auto-selection
    behind `get_footprint` (the same code `_run_analysis` calls), so
    the returned candidate is the one a measurement of this point
    would measure. The CRM measurement-order form uses the returned
    centroid as its pin: geocoders land on the street in front of the
    lot, while the centroid sits on the house itself, which is both
    the honest visual and the stronger steering hint. A point with no
    eligible footprint nearby answers 200 {"status": "not_found"} so
    the form can fall back to the geocoded point; provider outages
    keep the 503 contract of the underlying lookup. The request runs
    against an overall deadline (LOCATE_DEADLINE_S): the footprint
    providers are queried concurrently and, if the budget runs out,
    the lookup answers from whichever providers already responded —
    it never hangs past the deadline into a proxy 502.
    """
    # The whole lookup — geocoding plus the footprint fan-out — runs
    # against one overall deadline (LOCATE_DEADLINE_S). The geocoder
    # chain is a fallback sequence and stays sequential, but it is
    # bounded by the same budget; the footprint lookup spends whatever
    # budget remains and answers from a partial provider pool rather
    # than hanging past the proxy limit.
    deadline = monotonic() + LOCATE_DEADLINE_S
    matched_address: str | None = None
    if request.lat is not None and request.lon is not None:
        lat, lon = float(request.lat), float(request.lon)
        matched_address = request.street_address
    else:
        try:
            lat, lon, matched_address, _provenance = await asyncio.wait_for(
                geocode_with_provenance(str(request.street_address)),
                timeout=max(deadline - monotonic(), 0.0),
            )
        except asyncio.TimeoutError:
            raise HTTPException(
                status_code=503,
                detail={
                    "code": "building_footprint_provider_unavailable",
                    "message": "The free building-footprint providers could not be reached. No roof measurement was generated. Retry later or use the CRM's manual footprint tracing tool.",
                    "providers_tried": 5,
                    "provider_errors": ["geocoding: overall deadline exceeded"],
                },
            )
    try:
        polygon, metadata = await get_footprint(
            lat, lon, request.street_address,
            overall_deadline_s=max(deadline - monotonic(), 0.0),
        )
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {}
        if exc.status_code == 404 and detail.get("code") == "building_footprint_not_found":
            return {
                "status": "not_found",
                "location": {"lat": round(lat, 7), "lon": round(lon, 7)},
                "matched_address": matched_address,
            }
        raise
    # Internal multi-structure evidence (see get_footprint); never
    # serialised into a response.
    metadata.pop("_candidate_pool", None)
    return {
        "status": "found",
        "location": {"lat": round(lat, 7), "lon": round(lon, 7)},
        "matched_address": matched_address,
        "footprint": {
            "provider": metadata.get("provider"),
            "source_id": metadata.get("source_id"),
            "area_sqft": metadata.get("area_sqft"),
            "centroid": metadata.get("centroid"),
            **_footprint_match_fields(metadata),
            "polygon_geojson": mapping(polygon),
        },
    }


@app.post("/v1/roof/analyze")
async def analyze_roof(request: AnalyzeRequest):
    return await _run_analysis(request)


def _job_record_path(job_id: str) -> Path:
    return JOB_QUEUE_DIR / f"{job_id}.json"


def _persist_job(job: dict[str, Any]) -> None:
    """Write one job record through to disk, atomically and best-effort.

    Every status/progress update lands here (via _update_job) so the
    record on disk always matches the in-memory job. A write that
    fails — a read-only filesystem, a full /tmp — must never fail the
    measurement itself: the job keeps running in memory and the
    404/resubmit contract covers a restart, exactly as before.
    """
    try:
        JOB_QUEUE_DIR.mkdir(parents=True, exist_ok=True)
        record = {
            "job_id": job["job_id"],
            "cache_key": job.get("cache_key"),
            "request": job.get("request"),
            "status": job["status"],
            "stage": job["stage"],
            "detail": job["detail"],
            "download_fraction": job["download_fraction"],
            "created_at": job["created_at"],
            "updated_at": job["updated_at"],
            "result": job.get("result"),
            "error": job.get("error"),
            "error_status": job.get("error_status"),
            "error_detail": job.get("error_detail"),
            "interruptions": int(job.get("interruptions") or 0),
        }
        tmp = _job_record_path(job["job_id"]).with_suffix(".json.tmp")
        with _JOB_PERSIST_LOCK:
            tmp.write_text(json.dumps(record), encoding="utf-8")
            tmp.replace(_job_record_path(job["job_id"]))
    except Exception:  # noqa: BLE001 — persistence is advisory, never load-bearing
        pass


def _forget_persisted_job(job_id: str) -> None:
    try:
        _job_record_path(job_id).unlink(missing_ok=True)
    except Exception:  # noqa: BLE001 — a stale record is swept on the next restart
        pass


def _record_to_job(record: dict[str, Any]) -> dict[str, Any] | None:
    """Validate one persisted record back into a job dict, or None when
    the record is corrupt or from an incompatible shape. A corrupt
    record is skipped, never allowed to wedge the restore."""
    try:
        if not isinstance(record.get("job_id"), str) or not record["job_id"]:
            return None
        if record.get("status") not in ("queued", "running", "complete", "failed"):
            return None
        return {
            "job_id": record["job_id"],
            "cache_key": record.get("cache_key"),
            "request": record.get("request")
            if isinstance(record.get("request"), dict)
            else None,
            "status": record["status"],
            "stage": record.get("stage") or record["status"],
            "detail": record.get("detail"),
            "download_fraction": record.get("download_fraction"),
            "created_at": float(record.get("created_at") or epoch_seconds()),
            "updated_at": float(record.get("updated_at") or epoch_seconds()),
            "result": record.get("result"),
            "error": record.get("error"),
            "error_status": record.get("error_status"),
            "error_detail": record.get("error_detail"),
            "interruptions": int(record.get("interruptions") or 0),
        }
    except (TypeError, ValueError, KeyError):
        return None


def _start_job_thread(job: dict[str, Any]) -> bool:
    """Start the worker thread for a job record. Returns False when the
    record carries no usable request (nothing to run) — the caller
    then fails or drops it instead of starting a thread that would
    crash on construction."""
    try:
        request = AnalyzeRequest(**(job.get("request") or {}))
    except Exception:  # noqa: BLE001 — a bad record must not take the restore down
        return False
    thread = threading.Thread(target=_execute_job, args=(job["job_id"], request), daemon=True)
    thread.start()
    return True


def _restore_persisted_jobs() -> dict[str, int]:
    """Reload job records written before a process restart.

    Called once at startup. Queued jobs are re-queued; a job that was
    running is resumed from scratch under the same id (its
    interruption count rises, and past JOB_QUEUE_MAX_INTERRUPTIONS it
    fails terminally instead of crash-looping the service); finished
    jobs come back with their results so a poll landing just after
    the restart still gets its answer. Expired finished jobs and
    records too corrupt to read are dropped. Returns counts by
    outcome, for the startup log.
    """
    counts = {"restored": 0, "resumed": 0, "failed": 0, "dropped": 0}
    if not JOB_QUEUE_DIR.is_dir():
        return counts
    records: list[dict[str, Any]] = []
    for path in sorted(JOB_QUEUE_DIR.glob("*.json")):
        try:
            job = _record_to_job(json.loads(path.read_text(encoding="utf-8")))
        except Exception:  # noqa: BLE001 — one bad file must not block the rest
            job = None
        if job is None:
            counts["dropped"] += 1
            try:
                path.unlink(missing_ok=True)
            except Exception:  # noqa: BLE001 — best-effort cleanup
                pass
            continue
        records.append(job)
    now = epoch_seconds()
    # One live job per request: two records for the same submission
    # (a resubmit racing a restart) collapse onto the newest.
    by_cache_key: dict[str, dict[str, Any]] = {}
    for job in records:
        key = job.get("cache_key") or job["job_id"]
        previous = by_cache_key.get(key)
        if previous is None or job["updated_at"] >= previous["updated_at"]:
            if previous is not None:
                counts["dropped"] += 1
                _forget_persisted_job(previous["job_id"])
            by_cache_key[key] = job
        else:
            counts["dropped"] += 1
            _forget_persisted_job(job["job_id"])
    for job in by_cache_key.values():
        if job["status"] in ("complete", "failed"):
            if now - job["updated_at"] > JOB_TTL_SECONDS:
                counts["dropped"] += 1
                _forget_persisted_job(job["job_id"])
                continue
            with _JOBS_LOCK:
                _JOBS[job["job_id"]] = job
            counts["restored"] += 1
            continue
        if not job.get("request"):
            # A queued/running job without its request cannot be run.
            counts["dropped"] += 1
            _forget_persisted_job(job["job_id"])
            continue
        if job["status"] == "running":
            job["interruptions"] += 1
            if job["interruptions"] > JOB_QUEUE_MAX_INTERRUPTIONS:
                job.update(
                    status="failed",
                    stage="failed",
                    detail=None,
                    error=(
                        "The measurement service restarted several times while "
                        "this measurement was running. Nothing was measured — "
                        "please use Retry."
                    ),
                    error_status=None,
                    error_detail=None,
                )
                with _JOBS_LOCK:
                    _JOBS[job["job_id"]] = job
                _persist_job(job)
                counts["failed"] += 1
                continue
        job.update(status="queued", stage="queued", detail="Resuming after a service restart")
        with _JOBS_LOCK:
            _JOBS[job["job_id"]] = job
        _persist_job(job)
        if _start_job_thread(job):
            counts["resumed"] += 1
        else:
            counts["dropped"] += 1
            with _JOBS_LOCK:
                _JOBS.pop(job["job_id"], None)
            _forget_persisted_job(job["job_id"])
    _sweep_jobs()
    return counts


# Job-queue restore runs from the lifespan handler above (defined
# before the app is constructed); nothing else is needed here.


def _job_envelope(job: dict[str, Any]) -> dict[str, Any]:
    envelope: dict[str, Any] = {
        "job_id": job["job_id"],
        "status": job["status"],
        "stage": job["stage"],
        "detail": job["detail"],
        "download_fraction": job["download_fraction"],
        "created_at": job["created_at"],
        "updated_at": job["updated_at"],
        "elapsed_seconds": round(job["updated_at"] - job["created_at"], 1),
    }
    if job["status"] == "complete":
        envelope["result"] = job["result"]
    if job["status"] == "failed":
        envelope["error"] = job["error"]
        envelope["error_status"] = job["error_status"]
        envelope["error_detail"] = job["error_detail"]
    return envelope


def _sweep_jobs() -> None:
    """Drop finished jobs past their TTL and cap the store's size.

    Queued/running jobs are never swept — only finished ones can expire.
    A swept job id answers 404 job_not_found, which the CRM treats as
    "lost, resubmit automatically" (the same contract as a job lost to an
    instance restart), so expiry never needs a human either.
    """
    now = epoch_seconds()
    with _JOBS_LOCK:
        expired = [
            job_id
            for job_id, job in _JOBS.items()
            if job["status"] in ("complete", "failed")
            and now - job["updated_at"] > JOB_TTL_SECONDS
        ]
        for job_id in expired:
            _JOBS.pop(job_id, None)
            _forget_persisted_job(job_id)
        if len(_JOBS) > MAX_STORED_JOBS:
            finished = sorted(
                (job for job in _JOBS.values() if job["status"] in ("complete", "failed")),
                key=lambda job: job["updated_at"],
            )
            for job in finished[: len(_JOBS) - MAX_STORED_JOBS]:
                _JOBS.pop(job["job_id"], None)
                _forget_persisted_job(job["job_id"])


def _update_job(job_id: str, **fields: Any) -> None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job is None:
            return
        snapshot = dict(job)
        snapshot.update(fields)
        snapshot["updated_at"] = epoch_seconds()
    # Persist BEFORE the in-memory update, still outside the lock (a
    # disk write must never block other jobs' progress updates): any
    # poll that then sees the new status is guaranteed the record on
    # disk already carries it, so a restart in this window cannot
    # resurrect the previous status (a completed job re-running, or a
    # failed job re-queuing) from the stale record.
    _persist_job(snapshot)
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job is None:
            return
        job.update(fields)
        job["updated_at"] = snapshot["updated_at"]


def _job_reporter(job_id: str) -> ProgressReporter:
    def report(stage: str, detail: str | None, download_fraction: float | None) -> None:
        _update_job(
            job_id, stage=stage, detail=detail, download_fraction=download_fraction
        )

    return report


def _execute_job(job_id: str, request: AnalyzeRequest) -> None:
    """Run one analysis job on its own thread with its own event loop.

    A dedicated thread keeps the server's event loop free for health
    checks and status polls while the pipeline blocks on CPU fitting and
    long downloads, and asyncio.run gives the job's httpx clients a loop
    of their own. The semaphore caps how many heavyweight analyses run at
    once on the small free-tier instance; the rest stay visibly queued —
    and a queued job heartbeats while it waits (its detail text names
    how many jobs are ahead and how long it has waited, so the
    caller's stall clock — no stage/detail change for 10 minutes —
    keeps resetting instead of declaring a queued-behind-a-40-minute-
    cold-download job stalled).
    """
    acquired = False
    try:
        while not _JOB_SEMAPHORE.acquire(timeout=JOB_QUEUE_HEARTBEAT_S):
            with _JOBS_LOCK:
                job = _JOBS.get(job_id)
                if job is None:
                    return
                ahead = sum(
                    1
                    for other in _JOBS.values()
                    if other["job_id"] != job_id
                    and (
                        other["status"] == "running"
                        or (
                            other["status"] == "queued"
                            and other["created_at"] < job["created_at"]
                        )
                    )
                )
                waited_min = int((epoch_seconds() - job["created_at"]) // 60)
            noun = "job" if ahead == 1 else "jobs"
            _update_job(
                job_id,
                stage="queued",
                detail=(
                    f"Waiting for a worker — {ahead} {noun} ahead · "
                    f"waiting {waited_min} min"
                ),
            )
        acquired = True
        _update_job(job_id, status="running", stage="starting", detail="Analysis started")
        try:
            result = asyncio.run(_run_analysis(request, report=_job_reporter(job_id)))
        except HTTPException as exc:
            detail = exc.detail if isinstance(exc.detail, (str, dict, list)) else str(exc.detail)
            _update_job(
                job_id,
                status="failed",
                stage="failed",
                detail=None,
                error=detail if isinstance(detail, str) else "Analysis request was rejected.",
                error_status=exc.status_code,
                error_detail=detail,
            )
        except Exception as exc:  # noqa: BLE001 — the job must fail loudly, never hang
            _update_job(
                job_id,
                status="failed",
                stage="failed",
                detail=None,
                error=f"{type(exc).__name__}: {exc}",
                error_status=None,
                error_detail=None,
            )
        else:
            _update_job(
                job_id,
                status="complete",
                stage="complete",
                detail="Measurement complete",
                download_fraction=None,
                result=result,
            )
    finally:
        if acquired:
            _JOB_SEMAPHORE.release()


@app.post("/v1/roof/analyze/jobs", status_code=202)
async def submit_analysis_job(request: AnalyzeRequest):
    """Submit an analysis to run outside this request's lifecycle.

    Returns 202 immediately with a job id. Identical submissions dedupe
    onto the job already queued or running for them, and a submission
    whose result is already in the response cache completes on the first
    poll — the client flow is identical either way: submit, poll, read
    the result from the completed job.
    """
    _sweep_jobs()
    cache_key = _analysis_cache_key(request)
    with _JOBS_LOCK:
        for job in _JOBS.values():
            if job["cache_key"] == cache_key and job["status"] in ("queued", "running"):
                return _job_envelope(job)
        job_id = uuid.uuid4().hex
        now = epoch_seconds()
        job = {
            "job_id": job_id,
            "cache_key": cache_key,
            # The request rides with the record so a restart can
            # resume this job from scratch under the same id (see
            # _restore_persisted_jobs); it is never serialised into
            # a response — _job_envelope picks its fields explicitly.
            "request": request.model_dump(mode="json"),
            "status": "queued",
            "stage": "queued",
            "detail": "Waiting for a worker",
            "download_fraction": None,
            "created_at": now,
            "updated_at": now,
            "result": None,
            "error": None,
            "error_status": None,
            "error_detail": None,
            "interruptions": 0,
        }
        _JOBS[job_id] = job
        envelope = _job_envelope(job)
    _persist_job(job)
    _start_job_thread(job)
    return envelope


@app.get("/v1/roof/analyze/jobs/{job_id}")
async def get_analysis_job(job_id: str):
    """Report a job's progress, or its result once complete.

    An unknown id — never submitted, expired, or lost when the
    container was replaced or redeployed (job records survive a
    process restart, but the free tier has no durable disk) — answers
    404 with code job_not_found so the client resubmits automatically
    instead of waiting on a job that will never finish.
    """
    _sweep_jobs()
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job is None:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "job_not_found",
                    "message": (
                        "This analysis job no longer exists (it expired or the "
                        "service restarted). Resubmit the address to start a new one."
                    ),
                },
            )
        return _job_envelope(job)

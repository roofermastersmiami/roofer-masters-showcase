# Roofer Masters public-data roof detection API

A keyless FastAPI service using OpenStreetMap Nominatim/Overpass plus county building-footprint layers (Broward County and Miami-Dade County official ArcGIS services) for address and ground-footprint discovery, and free USGS LiDAR point clouds for roof planes: the Microsoft Planetary Computer `3dep-lidar-copc` STAC collection where it has coverage, with a fallback to the same USGS surveys published as LAZ tiles through The National Map (TNM) whenever the COPC path yields no roof facets — notably Miami-Dade and Broward, which have effectively no usable COPC coverage (a COPC item may intersect the search area yet contain no usable roof points). TNM tiles are large, so they are downloaded once into a disk cache (`LIDAR_CACHE_DIR`, default `/tmp/roof-lidar-cache`; at most `MAX_TNM_TILES` tiles of `MAX_TNM_TILE_MB` MB per lookup) and reused for every nearby address. Downloads are verified against the LAZ `LASF` signature so an HTML error page can never enter the cache.

### TNM outages, retries, and the tile cache on Render's free tier

The National Map product search is flaky: on 2026-11-30 it returned HTTP 500 at 21:58 UTC and HTTP 200 eight minutes later. The service absorbs that in three layers:

- **Retry with backoff.** The product search is retried with exponential backoff (`TNM_SEARCH_ATTEMPTS`, default 4; `TNM_SEARCH_RETRY_BASE_DELAY_S`, default 5; `TNM_SEARCH_RETRY_MAX_DELAY_S`, default 60) on retryable statuses (429/5xx) and transport errors. A non-retryable client error fails fast. After the budget is exhausted the measurement fails terminally with a plain-language error ("The USGS National Map elevation service is temporarily down…") — no raw URL — which the CRM shows as-is with a retry.
- **Cached-tile fallback.** Every tile acquired through the TNM path writes a sidecar (`<tile>.laz.tnm.json`) recording the tile's TNM identity and the footprint search box that discovered it. When the search stays down, the service reuses cached tiles whose recorded box (expanded by `TNM_CACHE_FALLBACK_MARGIN_M`, default 500 m) covers the footprint, grouped by survey project newest-first under the same one-project discipline as the live path; the result metadata carries `tnm_cache_fallback: true`. A tile that does not actually cover the footprint yields no facets and the measurement fails cleanly — the fallback can delay a failure, never invent a measurement. Tiles cached before sidecars existed cannot be found this way.
- **Cache lifetime (the hard limit).** Render's free tier has no persistent disk: the filesystem is wiped on every spin-down (after 15 idle minutes), restart, and redeploy, so the tile cache — and with it the outage fallback — only survives within one service lifetime. That is the documented limit of the free tier, not a bug in the cache. The same applies to the job-queue records (`JOB_QUEUE_DIR`): they survive a _process_ restart inside one container lifetime, not a redeploy. The durable fix is a paid Render instance with a persistent disk and `LIDAR_CACHE_DIR` (plus `JOB_QUEUE_DIR`) pointed at the mount; the exact costs and what each tier fixes are in `PAID_TIER_PROPOSAL.md` — that costs money and needs the owner's explicit approval, so it is **not** switched on here. Until then, expect the first measurement after a quiet period to re-download its tiles from TNM, and a TNM outage during a cold cache to fail with the plain-language error above.
- **Shared tile downloads.** Two concurrent jobs needing the same tile download it once: the first caller fetches, the others wait and reuse the file. Before this, each downloaded into the same cache part files and raced, corrupting the assembly and paying for the same ~180 MB twice.

## Run locally

```bash
cd services/roof-detection
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

Health: `GET /health`

Analyze: `POST /v1/roof/analyze`

```json
{ "street_address": "1600 Pennsylvania Ave NW, Washington, DC" }
```

Or pass coordinates:

```json
{ "lat": 38.8977, "lon": -77.0365 }
```

Locate: `POST /v1/roof/locate` — footprint lookup only (no LiDAR, no measurement). Accepts the same point/address inputs and runs the same candidate lookup + auto-selection as analyze, returning the selected building's centroid so the CRM's measurement-order form can drop its pin on the house instead of the geocoded street point. Answers `{ "status": "found", "footprint": { "candidate_id", "centroid": { "lat", "lon" }, "polygon_geojson", ... } }`, or `{ "status": "not_found" }` when no eligible footprint is near the point. Address inputs are geocoded by a provenance-carrying chain — Broward County Address Points, then Miami-Dade County Address Points (the county GeoAddress layer), then OpenStreetMap Nominatim, then the US Census geocoder — and both answer shapes carry `geocode_source` / `geocode_source_id` naming the resolver that produced the point and its record id where it has one (county ADDRESSID/folio, Nominatim place_id), so the form can tell a rooftop-grade county point from a street-grade interpolation.

```json
{ "lat": 25.980179, "lon": -80.399509, "street_address": "3062 SW 189th Ave, Miramar, FL 33029" }
```

### Asynchronous jobs (cold-cache safe)

A cold-cache analysis is dominated by USGS tile downloads (~180 MB at throttled per-connection speeds) and can outlast the free tier's ~271 s request window, which kills a synchronous `POST /v1/roof/analyze` mid-download. The jobs API runs the same pipeline outside the request lifecycle:

- `POST /v1/roof/analyze/jobs` — same request body as analyze; answers `202` immediately with `{ job_id, status: "queued", ... }`. Identical submissions dedupe onto the job already running for them.
- `GET /v1/roof/analyze/jobs/{job_id}` — `{ status: queued | running | complete | failed, stage, detail, download_fraction, ... }`; a completed job carries `result`, the exact payload the synchronous endpoint returns. A failed job carries `error` plus, when the pipeline rejected the request itself, `error_status` / `error_detail` (for example a building-candidate list).
- Job state is in-memory first, with a write-through record per job in `JOB_QUEUE_DIR` (default a sibling of the tile cache). A process restart inside one container lifetime no longer loses the queue: queued jobs re-queue, a running job resumes from scratch under the same id (up to `JOB_QUEUE_MAX_INTERRUPTIONS`, default 2 — past that it fails terminally instead of crash-looping the service), and a completed job's result survives so a poll landing just after the restart still gets its answer. A container replacement or redeploy still wipes the records — then the job answers `404` with `detail.code = "job_not_found"` and clients resubmit automatically (the CRM does), so a lost job never needs a human retry. Finished jobs expire after `JOB_TTL_SECONDS` (default 1800); at most `MAX_CONCURRENT_JOBS` (default 2) analyses run at once. A job waiting for a worker slot heartbeats every `JOB_QUEUE_HEARTBEAT_S` (default 30 s) with how many jobs are ahead and how long it has waited, so a client that calls a job stalled after 10 minutes without progress never mistakes queueing for a stall.

Tile downloads attack the cold latency directly: tiles for one footprint are fetched concurrently, and each large tile is fetched as parallel HTTP byte ranges (`TILE_DOWNLOAD_CHUNKS`, default 4) because the USGS host throttles per connection — with automatic fallback to the original single-stream download whenever ranges are unavailable or fail. Chunk starts are staggered and non-206 answers are retried with backoff, because the USGS front door answers request bursts with an HTML interstitial challenge that decays over seconds.

## Free deployment with Render

The repository includes a `render.yaml` Blueprint for the roof-detection service.

1. In Render, choose **New → Blueprint** and connect this GitHub repository.
2. Select the `render.yaml` Blueprint. It creates the Docker web service on Render's free plan.
3. When prompted, set `CORS_ORIGINS` to the exact public origin of the CRM frontend (scheme + hostname, no trailing path). Do not use `*` in production.
4. Deploy. Wait for the service health check to pass, then open `https://YOUR-SERVICE.onrender.com/health`.
5. Copy the service origin (without `/health`) into the frontend host's `VITE_ROOF_DETECTION_API_URL` environment variable and redeploy the frontend.

The CRM environment variable is configured in the frontend hosting provider, not in the Render service. A service URL cannot be supplied until Render creates the service. No API keys or paid data APIs are required.

The free host may sleep and cold-start; public data providers can throttle requests. This API intentionally returns `footprint_only` when LiDAR coverage or sufficient building-classified points are unavailable. It does not manufacture pitch or edge quantities from a 2D footprint.

## Accuracy and operating limits

- OSM building geometry is a ground/building footprint, not a roof outline.
- The COPC path uses ASPRS class 6 building points only. The TNM fallback prefers class 6 too, but some county deliveries (for example the 2024 Miami-Dade LPC project) contain no building classification at all — only ground/unclassified separation. For those tiles the service falls back to non-ground points at least 2 m above the local ground level inside the footprint, and the response metadata reports `points_source` (`asprs_class_6`, `elevated_non_ground`, or `mixed`) so the weaker evidence is never silent. Plane fitting still has to agree with the selected points before any facet is reported.
- RANSAC fits local planes to the available building-classified points. Fitting is tight-first (`RANSAC_RESIDUAL_THRESHOLD_M`, default 0.10 m): a loose tolerance lets one fit gather points from two faces meeting at a hip or ridge and settle on a shallow compromise plane between them, corrupting pitch; a plane that cannot gather enough inliers at the tight threshold is retried once at the fallback tolerance (`RANSAC_RESIDUAL_THRESHOLD_FALLBACK_M`, default 0.20 m) so sparse or noisy tiles still yield facets. Small, occluded, complex, or low-density facets may be missed.
- Facet surface area is derived from the fitted plane and point-cloud convex hull. Before resolution, plane candidates that are fragments of one physical face — normals within 4°, planes within ~0.35 ft of each other where their hulls meet, and hulls that overlap or nearly touch — are merged: their inlier points are pooled, one plane is refit, and one hull is rebuilt, so a face split across RANSAC passes enters resolution whole instead of losing pieces as "duplicates". Clipped hulls are then resolved largest-first and each hull gives up any area an earlier facet already claimed, so overlapping detections tile the roof instead of double-counting shared area; a facet whose remainder is a sliver (< 25 sq ft) or mostly claimed (< 35% of its hull) is dropped as a duplicate — unless the dropped candidate is a genuinely different plane facing the same way over the same section, proven by at least 150 of its own points that fit its plane while every accepted plane misses them: then the contested ground is split along the planes' intersection lines and both planes survive (two real surfaces at different pitches can share one roof section, and the shallower first fit must not erase the steeper one). Because hulls end where inlier points end, a coverage-completion pass then grows the facets across the parts of the clipped footprint region that still hold unclaimed points the facet's own plane predicts (seams along hips, ridges and eaves, dropped detections' fringes), splitting each gap between adjacent facets along the planes' intersection lines; margins with no fitting points in them stay unclaimed. Both LiDAR paths can also gather building points in an overhang ring past the footprint (`OVERHANG_RING_M`, default 1.5 m), kept out of plane fitting: a facet may grow into the ring only where ring points lie on its own plane, chain back to it in steps of at most 1 m, and stay below its own highest fitted elevation. The growth is provenance-gated: validation against professional reports showed it completes wall-outline footprints (Broward) but annexes same-pitch non-roof surface beyond the eave where the footprint already traces the roof outline, so it never fires for the Miami-Dade County footprint layer — that layer's polygons are LiDAR-traced roof outlines, and facets measured against one are instead clipped to the traced outline itself. Growth is also clipped out of corridors around the valley seams the facets already share, so it cannot pave over the concave corner a valley runs out through. A further outline-completion pass tiles whatever part of the footprint the facets still leave bare, splitting each patch between the adjacent facets along the planes' intersection lines, so facet outer edges follow the footprint's true outline (the notches and corners of an L-shaped plan included) rather than the smoother hull line; near-coincident boundaries of adjacent facets are then snapped onto shared lines, with the snap accepted only when the boundary survives the millimetre rounding applied at emission. Finally, each pair's edge classification (ridge, hip, valley, pitch change) is decided once, when coverage completion establishes the facet structure, and is not re-derived from the reshaped polygons afterwards: the chord test's margin on real seams can be a few centimetres, smaller than the sampling drift the geometry passes induce, and re-classifying flipped a measured valley to a hip purely because its facets had grown. Facet point counts and fit RMSE always describe the points actually fitted. It remains preliminary until checked against imagery and/or on-site measurements.
- Ridge/hip/valley/eave/rake totals (`roof.edge_lengths_lf`) are computed from the fitted facets' shared-boundary topology: each pair of adjacent planes contributes their true intersection line, classified by a cross-section chord test (peak = ridge when level, hip when sloped; trough = valley), and unshared facet boundary is split into eaves (across the slope) and rakes (along it). Totals are preliminary like the facet areas — they are estimates from public LiDAR, not verified linework, and remain subject to imagery and on-site review.
- Public services have fair-use limits. The service currently caches completed responses in process memory; restarts clear that cache.

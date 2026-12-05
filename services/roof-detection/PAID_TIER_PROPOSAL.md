# Paid Render tier — costed proposal (decision document, NOT activated)

**Status: proposal only. Nothing here has been switched on, deployed, or
paid for. The service still runs entirely on Render's free tier.**

Prices below are Render list prices from render.com/pricing, checked
against multiple secondary sources on 2026-12-05 (all citing Render's
own pricing page; re-check at decision time — Render repriced its plans
on 2026-08-01 and can change them again). The workspace is on Render's
**Hobby plan ($0/month)**; no workspace upgrade is needed for either
option below.

## What the free tier costs us today (the problem this would fix)

| Limitation                                                        | Effect in production                                                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spins down after 15 idle minutes                                  | First measurement after a quiet period waits for a cold start, then re-downloads its LiDAR tiles (Maria's production job took ~40 min, almost all a 239 MB tile download) |
| No persistent disk (`/tmp` wiped on spin-down, restart, redeploy) | The tile cache and the job-queue records survive only inside one container lifetime; every redeploy starts cold                                                           |
| 0.1 CPU / 512 MB, one instance                                    | At most 2 analyses at a time; a third waits in line and can hit the CRM's 10-minute no-progress stall while queued                                                        |
| Free proxy flakiness                                              | Intermittent 502s mid-poll (the CRM resubmits, but the homeowner waits)                                                                                                   |

The free hardening already shipped (durable in-lifetime job queue,
queued-job heartbeat, shared tile downloads, per-attempt progress
reporting) removes the _failure modes_ — a queued job no longer reads
as stalled, a restart no longer loses the queue, two jobs no longer
download the same tile twice. It cannot remove the _cold-cache cost_:
after a spin-down or redeploy the tiles must still be downloaded again.

## Option A — minimum: Starter + 10 GB disk (recommended first step)

| Line                                                          | Cost              |
| ------------------------------------------------------------- | ----------------- |
| Starter instance (0.5 CPU / 512 MB, always on — no spin-down) | **$7.00 / month** |
| Persistent disk, 10 GB at $0.25/GB/month                      | **$2.50 / month** |
| **Total**                                                     | **$9.50 / month** |

What it fixes: no spin-down (the service is always warm); the tile
cache (~1.1 GB today, so 10 GB is ample headroom) and the job-queue
records survive restarts _and_ redeploys; the first measurement after a
quiet period reads tiles from disk instead of re-downloading ~180–240 MB.
What it does **not** fix: compute is the same size as free (0.5 CPU /
512 MB), so concurrency stays at 2 analyses at a time and fitting speed
is unchanged.

## Option B — throughput: Standard + 10 GB disk

| Line                                            | Cost               |
| ----------------------------------------------- | ------------------ |
| Standard instance (1 CPU / 2 GB RAM, always on) | **$25.00 / month** |
| Persistent disk, 10 GB at $0.25/GB/month        | **$2.50 / month**  |
| **Total**                                       | **$27.50 / month** |

Everything in Option A, plus: 4× the RAM and 2× the CPU, so
`MAX_CONCURRENT_JOBS` can rise from 2 to 3–4 and plane fitting runs
faster; two cold jobs can proceed in parallel instead of queueing
behind each other.

## What stays free under either option

- **All data sources are keyless and free**: USGS LiDAR (TNM + 3DEP
  COPC), OpenStreetMap, the Miami-Dade and Broward county footprint
  layers. There is no per-measurement fee from any provider.
- **No workspace upgrade**: the Hobby workspace ($0) already allows a
  paid service; Pro ($25/month) is only needed for teams, preview
  environments, or autoscaling — none of which this service needs.
- **Bandwidth**: 5 GB/month is included on Hobby; tile downloads are
  _inbound_ to Render and the service's outbound traffic is small
  JSON payloads, so no bandwidth overage ($0.15/GB past the allowance)
  is expected.

## What activation would involve (when Fredy says go)

1. In the Render dashboard, change the service plan (Starter or
   Standard) and add a 10 GB persistent disk.
2. Set `LIDAR_CACHE_DIR` to the disk mount path (e.g.
   `/var/lib/roof-lidar-cache`) and `JOB_QUEUE_DIR` to a sibling path
   on the same disk. The code already reads both from the environment;
   no code change is needed.
3. Optionally raise `MAX_CONCURRENT_JOBS` (Option B only) — 3 to start,
   measured, not guessed.
4. Redeploy once; the first measurement after that warms the disk
   cache, and every measurement after it reuses it.

## Recommendation

**Option A ($9.50/month)** when paying customers are close: it removes
the single most expensive failure — the cold-cache re-download after
every quiet period — for the price of two coffees. **Option B
($27.50/month)** when several paying roofers are measuring at once and
queueing becomes the complaint. Do not buy Pro ($85/month, 2 CPU /
4 GB) until the Standard tier is measurably saturated.

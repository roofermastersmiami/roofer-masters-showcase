# Google referee — Building Insights as the measurement cross-check

Wired 2026-12-06 from the benchmark in
`~/workspace/roof-measurement-validation/google-solar-benchmark-20261206.md`
(Google mean |error| 4.0% vs LiDAR 4.8% against pro reports on 7
houses, with independent errors). The verdict that benchmark
reached is the design: **Google is a flag-and-explain referee on
the service total check — never a geometry source, never a totals
oracle.** LiDAR draws every roof; Google only cross-checks totals.

## How it runs

1. A measurement completes in the server-side finisher
   (`src/lib/server-finisher.ts` → `maybeRunReferee`): a fresh
   finish, a PDF regeneration for a saved drawing, or a refresh
   re-measurement. The hook is best-effort — it runs after the
   report is finished and can never fail, retry or delay it.
2. `src/lib/google-referee.server.ts` fetches Building Insights
   once for the property (coordinates from the drawing's
   geo-reference when present — no geocode call — otherwise one
   geocode call; quality fallback HIGH → MEDIUM → LOW, like the
   benchmark helper).
3. `src/lib/google-referee.ts` judges it: **like-for-like pitched
   scope** (segments/planes at ≥ 2/12) plus dominant-pitch
   agreement. Segment counts are never compared.
4. The verdict is stored in `roof_referee_checks` (migration
   0099), one row per drawing revision, and the report card's
   confidence badge picks it up as an `extraVotes` vote
   (`src/lib/report-confidence.ts`). Report views never call
   Google.

## The verdicts

- **backs** — pitched totals within ~3% and dominant pitch within
  1/12, with no scope gap: the verdict casts a supporting vote
  with the pitched-scope delta.
- **flag** — anything else: a scope flag for human review. The
  explanation names the disagreement in plain words — a low-slope
  scope gap ("Google counts about 126 sq ft more low-slope roof
  than the drawing — a patio cover or flat section the two
  measurements count differently"), a pitched-total gap, or a
  pitch dispute — and the vote carries the relevant delta (the
  total-scope delta when the flag is about scope, so the badge
  escalates on the number the human must resolve). Google NEVER
  overwrites or adjusts a stored measurement number.
- **stale** — Google's imagery for the property is older than 6
  years (Miramar's was from 2017): the referee abstains and the
  card says why. No vote.
- **unavailable** — no coverage, an API failure, or no imagery
  date: the referee abstains. No vote.

A low-slope scope gap only counts as a scope story at ≥ 100 sq ft
AND ≥ 3% of the drawing's total; smaller splits are segmentation
noise (the benchmark's Francisco split differed by 20 sq ft).

## Free-tier discipline (hard rule)

The Solar API sits on a free trial / free monthly allowance
(Building Insights 10,000 calls/month) and must never be able to
charge. There is **no paid upgrade path** anywhere in this design:

- One fetch per completed measurement, cached per drawing
  revision in `roof_referee_checks` — a drawing with a fresh
  verdict is never re-fetched; a re-measurement (new revision) is
  what refreshes a verdict.
- Every HTTP call (geocode + each Building Insights attempt) is
  counted in `roof_referee_usage` (one row per UTC month). The
  referee checks the counter before every call and **hard-stops**
  at the monthly cap — default **2,000** calls, a fifth of the
  free allowance — for the rest of the month. At the cap, or
  without a key, the referee is simply off and the badge falls
  back to the LiDAR-side votes. Stored verdicts from earlier in
  the month keep working.
- `GOOGLE_SOLAR_REFEREE=off` disables the referee outright.
- The tick summary returned to the cron log lists the verdicts
  stored each tick (`summary.referee`), and the month's running
  count is always readable in `roof_referee_usage`.

## Terms of service

Google's terms require Solar data used on an ongoing basis to be
re-downloaded every 30 days. Accordingly:

- Only the verdict, the comparison deltas and the imagery stamp
  are stored — never Google's segment dataset.
- A stored verdict stops being used 30 days after `fetched_at`
  (`refereeCheckIsFresh`): the badge and the card note ignore it
  until a re-measurement refreshes it.
- The verdict cache is deliberately **excluded from the nightly
  data export** (improvement #2): it is Google-derived, expires by
  design, and is re-created by the next measurement. When the
  generated database types are next regenerated and the export
  registry's completeness test asks about `roof_referee_checks`,
  the answer is this paragraph: exclude it, on purpose.

## Go-live steps

Migration 0099 is written into the repo but **not applied** (per
the standing GitHub-only rule). To turn the referee on:

1. Apply migration 0099 through the approved database path and
   publish the merged build (the usual Lovable publish step).
2. Set the server-side environment variable **`GOOGLE_SOLAR_API_KEY`**
   to the restricted Solar API key (project "Roofer Masters
   Solar"; the key itself lives in the Secure Vault under the
   `custom.google-solar` connector — never commit it, never expose
   it to the browser). Without it the referee stays silently off.
3. Optional: `GOOGLE_SOLAR_REFEREE_MONTHLY_CAP` (default 2000,
   clamped to the 10,000 free allowance) and
   `GOOGLE_SOLAR_REFEREE=off` as a kill switch.
4. Watch the first days in `roof_referee_usage` and the finisher
   tick summaries; realistic volume is one call per measurement.

## Not in this wiring (deliberate)

- The measurement workspace badge does not consume verdicts yet —
  cards are where reports are judged before ordering; the
  workspace displays a drawing that may be mid-edit, while a
  verdict belongs to the exact saved revision.
- The report PDF's SERVICE TOTAL CHECK section is unchanged: it
  prints at finish time, before the referee runs. The badge and
  the card note are the referee's surfaces.
- No Data Layers calls, no geometry use, no segment-count
  comparisons — per the benchmark's conditions.

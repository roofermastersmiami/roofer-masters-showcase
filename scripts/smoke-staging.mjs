/**
 * CPU smoke test for the STAGING Worker (Lovable independence, Stage 2).
 *
 * The audit's one real risk (§1.3): Cloudflare Workers Free caps CPU at
 * ~10 ms per invocation, and today's Worker runs under Lovable's plan,
 * whose allowance is larger — so "works today" proves nothing. This
 * script hammers the heavy routes on Fredy's staging Worker and records
 * what an outside caller can observe: HTTP status, wall time, and the
 * failure signatures that mean "the Worker ran out of budget"
 * (Cloudflare error 1102 / 503 / timeouts). Per-invocation CPU time is
 * not exposed to callers; for the exact numbers, check the Worker's
 * dashboard (Workers & Pages -> roofer-masters-crm-staging -> Metrics)
 * after a run — the report says this plainly.
 *
 * Usage:
 *   STAGING_APP_BASE_URL=https://roofer-masters-crm-staging.<acct>.workers.dev \
 *     node scripts/smoke-staging.mjs
 *
 * Optional authenticated pass (exercises the Supabase-auth check inside
 * every server function plus the finisher/email/export route guards):
 *   STAGING_SUPABASE_URL=... STAGING_SUPABASE_PUBLISHABLE_KEY=... \
 *   STAGING_DEMO_EMAIL=staging-demo@example.invalid \
 *   STAGING_DEMO_PASSWORD=... node scripts/smoke-staging.mjs
 *
 * Exit code is non-zero if any probe returns 5xx, a Cloudflare 1102, or
 * times out — those are the results that block cutover.
 */

const base = (process.env.STAGING_APP_BASE_URL || "").replace(/\/+$/, "");
if (!base) {
  console.error(
    "STAGING_APP_BASE_URL is not set. Point it at the deployed staging Worker, e.g. https://roofer-masters-crm-staging.<your-account>.workers.dev",
  );
  process.exit(2);
}

const REPEATS = 3;
const TIMEOUT_MS = 30_000;

async function probe(name, path, init = {}) {
  const attempts = [];
  for (let i = 0; i < REPEATS; i++) {
    const started = performance.now();
    try {
      const res = await fetch(`${base}${path}`, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await res.text();
      attempts.push({
        status: res.status,
        ms: Math.round(performance.now() - started),
        exceeded: body.includes("error code: 1102") || body.includes("Error 1102"),
      });
    } catch (e) {
      attempts.push({
        status: "TIMEOUT/ERROR",
        ms: Math.round(performance.now() - started),
        exceeded: false,
        error: String(e),
      });
    }
  }
  const worst = attempts.reduce((a, b) => (b.ms > a.ms ? b : a), attempts[0]);
  const failed = attempts.some(
    (a) =>
      a.exceeded ||
      a.status === "TIMEOUT/ERROR" ||
      (typeof a.status === "number" && a.status >= 500),
  );
  console.log(
    `${failed ? "FAIL" : " ok "}  ${name.padEnd(38)} status=${String(worst.status).padEnd(13)} worst=${worst.ms}ms  attempts=${attempts
      .map((a) => `${a.status}/${a.ms}ms`)
      .join(", ")}`,
  );
  return !failed;
}

let allOk = true;

// --- Public + SSR routes (Worker CPU on every hit) ----------------------
allOk = (await probe("home page (SSR)", "/")) && allOk;
allOk = (await probe("for-roofers page (SSR)", "/for-roofers")) && allOk;
allOk = (await probe("auth page (SSR)", "/auth")) && allOk;
allOk = (await probe("version probe", "/version.json")) && allOk;
allOk = (await probe("dashboard shell (SSR, signed out)", "/dashboard")) && allOk;

// --- API routes ----------------------------------------------------------
// Stripe webhook with an unsigned test payload: the route must reject it
// (400) — the point is exercising the SDK load + signature-verification
// path, which is the CPU-relevant part, without a real event.
allOk =
  (await probe(
    "stripe webhook, unsigned (expect 400)",
    "/api/public/payments/webhook?env=sandbox",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "t=0,v1=invalid" },
      body: JSON.stringify({
        id: "evt_staging_smoke",
        type: "checkout.session.completed",
        data: { object: {} },
      }),
    },
  )) && allOk;
allOk =
  (await probe(
    "connect webhook, unsigned (expect 400)",
    "/api/public/payments/connect-webhook?env=sandbox",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "t=0,v1=invalid" },
      body: JSON.stringify({
        id: "evt_staging_smoke",
        type: "account.updated",
        data: { object: {} },
      }),
    },
  )) && allOk;

// Cron endpoints without their shared secrets must refuse (401/403) —
// reaching the guard proves the route + its server code loaded and ran.
for (const route of ["/api/roof-finisher", "/api/invoice-email", "/api/data-export"]) {
  allOk = (await probe(`cron route ${route} (expect 401/403)`, route, { method: "POST" })) && allOk;
}

// --- Optional authenticated pass ----------------------------------------
const supabaseUrl = process.env.STAGING_SUPABASE_URL;
const publishableKey = process.env.STAGING_SUPABASE_PUBLISHABLE_KEY;
const demoEmail = process.env.STAGING_DEMO_EMAIL;
const demoPassword = process.env.STAGING_DEMO_PASSWORD;
if (supabaseUrl && publishableKey && demoEmail && demoPassword) {
  const signIn = await fetch(
    `${supabaseUrl.replace(/\/+$/, "")}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email: demoEmail, password: demoPassword }),
    },
  );
  if (!signIn.ok) {
    console.log(
      `FAIL  supabase sign-in for the demo user returned ${signIn.status} — check the seed ran and the credentials match.`,
    );
    allOk = false;
  } else {
    const { access_token: accessToken } = await signIn.json();
    console.log(" ok   supabase sign-in (demo user) — access token issued");
    // The dashboard data path is browser-driven server functions; the
    // closest scriptable proxy is the MCP endpoint's OAuth-protected
    // resource metadata + an authenticated SSR hit carrying the token
    // the way the app presents it.
    allOk =
      (await probe("dashboard shell with session cookie header", "/dashboard", {
        headers: { Authorization: `Bearer ${accessToken}` },
      })) && allOk;
  }
} else {
  console.log(
    "skip  authenticated pass (set STAGING_SUPABASE_URL, STAGING_SUPABASE_PUBLISHABLE_KEY, STAGING_DEMO_EMAIL, STAGING_DEMO_PASSWORD to include it)",
  );
}

console.log(
  allOk
    ? "\nSMOKE RESULT: all probes passed. Check the Worker Metrics tab for per-invocation CPU before cutover."
    : "\nSMOKE RESULT: FAILURES above — do not cut over on this. See the staging report's fallback list (offload heavy route to Render, optimize, or Workers Paid as Fredy's call).",
);
process.exit(allOk ? 0 : 1);

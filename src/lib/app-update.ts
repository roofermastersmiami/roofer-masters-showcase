import { toast } from "sonner";

/**
 * Automatic app updates.
 *
 * The CRM is a single-page app: signing out and back in never reloads
 * the JavaScript bundle, and an installed PWA's webview can stay alive
 * in memory for days, resuming the old bundle on every open. Without a
 * checker, a fix can be live for hours while the owner still sees the
 * old app — that is exactly what happened with the material photos.
 *
 * Every build is stamped with a unique id (vite.build-version.ts),
 * injected into the bundle as __APP_BUILD_ID__ and published at
 * /version.json. This checker polls that stamp — on start, whenever
 * the app becomes visible or regains focus, and on an interval — and
 * reloads the page once when the served build no longer matches the
 * running one. The owner never has to refresh, log out, or force-close
 * anything: the next deploy simply arrives.
 */

export const VERSION_JSON_URL = "/version.json";
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 1000;
export const UPDATE_DEFER_RETRY_MS = 30 * 1000;
export const UPDATE_RELOAD_DELAY_MS = 900;
export const UPDATE_RELOAD_COOLDOWN_MS = 2 * 60 * 1000;

const RELOADED_FOR_KEY = "rm-app-update:reloaded-for";
const RELOADED_AT_KEY = "rm-app-update:reloaded-at";

/** Build id of the bundle that is running right now ("dev" outside a stamped build). */
export const RUNNING_BUILD_ID: string =
  typeof __APP_BUILD_ID__ !== "undefined" && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : "dev";

export function parseServedBuildId(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const build = (data as { build?: unknown }).build;
  return typeof build === "string" && build.length > 0 ? build : null;
}

export function isUpdateAvailable(runningBuildId: string, servedBuildId: string | null): boolean {
  return servedBuildId !== null && servedBuildId !== runningBuildId;
}

export type UpdateReloadClaim = "claimed" | "already-reloaded" | "cooldown";

/**
 * Bounds automatic reloads so a bad deploy can never loop the app:
 * at most one reload per served build, and never two reloads inside
 * the cooldown window even across different builds.
 */
export function claimUpdateReload(
  storage: Pick<Storage, "getItem" | "setItem">,
  servedBuildId: string,
  now: number,
): UpdateReloadClaim {
  try {
    if (storage.getItem(RELOADED_FOR_KEY) === servedBuildId) return "already-reloaded";
    const last = Number(storage.getItem(RELOADED_AT_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < UPDATE_RELOAD_COOLDOWN_MS) {
      return "cooldown";
    }
    storage.setItem(RELOADED_FOR_KEY, servedBuildId);
    storage.setItem(RELOADED_AT_KEY, String(now));
    return "claimed";
  } catch {
    // Without storage the reload cannot be bounded safely — the same
    // stance module-load-recovery takes.
    return "already-reloaded";
  }
}

/** A modal (signature pad, editor dialog…) must never be yanked away mid-use. */
export function hasBlockingDialog(doc: Pick<Document, "querySelector">): boolean {
  try {
    return doc.querySelector('[role="dialog"]') !== null;
  } catch {
    return false;
  }
}

export interface AppUpdateEnv {
  fetchVersion: () => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
  reload: () => void;
  storage: Pick<Storage, "getItem" | "setItem">;
  hasBlockingDialog: () => boolean;
  isVisible: () => boolean;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  setInterval: (callback: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
  onBeforeReload?: () => void;
}

export function startAppUpdateChecker(
  env: AppUpdateEnv,
  runningBuildId: string = RUNNING_BUILD_ID,
): () => void {
  let stopped = false;
  let checking = false;
  let pendingBuildId: string | null = null;
  let deferTimer: unknown = null;
  let reloadTimer: unknown = null;

  const clearDeferTimer = () => {
    if (deferTimer !== null) {
      env.clearTimeout(deferTimer);
      deferTimer = null;
    }
  };

  function deferReload() {
    clearDeferTimer();
    deferTimer = env.setTimeout(() => {
      deferTimer = null;
      attemptReload();
    }, UPDATE_DEFER_RETRY_MS);
  }

  function attemptReload() {
    if (stopped || pendingBuildId === null) return;
    if (env.hasBlockingDialog()) {
      deferReload();
      return;
    }
    const claim = claimUpdateReload(env.storage, pendingBuildId, env.now());
    if (claim === "cooldown") {
      deferReload();
      return;
    }
    if (claim === "already-reloaded") {
      // We already reloaded for this exact build and are still running
      // the old one — reloading again would only loop.
      pendingBuildId = null;
      return;
    }
    pendingBuildId = null;
    clearDeferTimer();
    env.onBeforeReload?.();
    reloadTimer = env.setTimeout(() => {
      reloadTimer = null;
      if (!stopped) env.reload();
    }, UPDATE_RELOAD_DELAY_MS);
  }

  const check = async () => {
    if (stopped || checking) return;
    checking = true;
    try {
      const response = await env.fetchVersion();
      if (!response.ok) return;
      const servedBuildId = parseServedBuildId(await response.json());
      if (!isUpdateAvailable(runningBuildId, servedBuildId)) return;
      pendingBuildId = servedBuildId;
      attemptReload();
    } catch {
      // Offline, or no stamp (dev server): the next trigger retries.
    } finally {
      checking = false;
    }
  };

  const onVisibilityChange = () => {
    if (env.isVisible()) void check();
  };
  const onFocus = () => {
    void check();
  };

  void check();
  const interval = env.setInterval(() => {
    void check();
  }, UPDATE_CHECK_INTERVAL_MS);
  env.addEventListener("visibilitychange", onVisibilityChange);
  env.addEventListener("focus", onFocus);

  return () => {
    stopped = true;
    env.clearInterval(interval);
    clearDeferTimer();
    if (reloadTimer !== null) {
      env.clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    env.removeEventListener("visibilitychange", onVisibilityChange);
    env.removeEventListener("focus", onFocus);
  };
}

export type ManualUpdateCheckResult =
  | "reloading"
  | "current"
  | "deferred-dialog"
  | "deferred-cooldown"
  | "already-reloaded"
  | "unavailable";

function attemptManualReload(env: AppUpdateEnv, servedBuildId: string): ManualUpdateCheckResult {
  if (env.hasBlockingDialog()) {
    // Same stance as the periodic checker: never yank a modal away
    // mid-use — retry shortly and reload once it has closed.
    env.setTimeout(() => {
      attemptManualReload(env, servedBuildId);
    }, UPDATE_DEFER_RETRY_MS);
    return "deferred-dialog";
  }
  const claim = claimUpdateReload(env.storage, servedBuildId, env.now());
  if (claim === "cooldown") {
    env.setTimeout(() => {
      attemptManualReload(env, servedBuildId);
    }, UPDATE_DEFER_RETRY_MS);
    return "deferred-cooldown";
  }
  if (claim === "already-reloaded") return "already-reloaded";
  env.onBeforeReload?.();
  env.setTimeout(() => {
    env.reload();
  }, UPDATE_RELOAD_DELAY_MS);
  return "reloading";
}

/**
 * One-shot update check for the manual Refresh control. It runs the
 * exact same claim/cooldown/dialog guards as the periodic checker —
 * a hand refresh can never loop the app or interrupt a dialog — it
 * just doesn't wait for the next poll, visibility change, or focus.
 */
export async function checkAppUpdateOnce(
  env: AppUpdateEnv,
  runningBuildId: string = RUNNING_BUILD_ID,
): Promise<ManualUpdateCheckResult> {
  let servedBuildId: string | null;
  try {
    const response = await env.fetchVersion();
    if (!response.ok) return "unavailable";
    servedBuildId = parseServedBuildId(await response.json());
  } catch {
    // Offline, or no stamp (dev server): report and let the caller
    // carry on with the data refresh it already did.
    return "unavailable";
  }
  if (!isUpdateAvailable(runningBuildId, servedBuildId)) return "current";
  return attemptManualReload(env, servedBuildId as string);
}

function productionAppUpdateEnv(): AppUpdateEnv {
  return {
    fetchVersion: () => fetch(VERSION_JSON_URL, { cache: "no-store" }),
    reload: () => window.location.reload(),
    storage: window.sessionStorage,
    hasBlockingDialog: () => hasBlockingDialog(document),
    isVisible: () => document.visibilityState === "visible",
    addEventListener: (type, listener) => {
      (type === "visibilitychange" ? document : window).addEventListener(type, listener);
    },
    removeEventListener: (type, listener) => {
      (type === "visibilitychange" ? document : window).removeEventListener(type, listener);
    },
    setInterval: (callback, ms) => window.setInterval(callback, ms),
    clearInterval: (handle) => window.clearInterval(handle as number),
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
    now: () => Date.now(),
    onBeforeReload: () => {
      toast("Updating to the latest version…");
    },
  };
}

/** Production one-shot check, wired exactly like the periodic checker. */
export function checkForAppUpdateNow(): Promise<ManualUpdateCheckResult> {
  if (!import.meta.env.PROD) return Promise.resolve("unavailable");
  if (typeof window === "undefined") return Promise.resolve("unavailable");
  return checkAppUpdateOnce(productionAppUpdateEnv());
}

/**
 * Production wiring: checks /version.json with no-store so neither the
 * browser cache nor the service worker can hand back a stale stamp.
 * The service worker deliberately never intercepts /version.json.
 */
export function installAppUpdateChecker(): () => void {
  if (!import.meta.env.PROD) return () => {};
  if (typeof window === "undefined") return () => {};
  return startAppUpdateChecker(productionAppUpdateEnv());
}

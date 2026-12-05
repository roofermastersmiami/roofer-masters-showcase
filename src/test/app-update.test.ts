import { describe, expect, it, vi } from "vitest";
import {
  checkAppUpdateOnce,
  claimUpdateReload,
  hasBlockingDialog,
  isUpdateAvailable,
  parseServedBuildId,
  startAppUpdateChecker,
  UPDATE_DEFER_RETRY_MS,
  UPDATE_RELOAD_COOLDOWN_MS,
  UPDATE_RELOAD_DELAY_MS,
  type AppUpdateEnv,
} from "@/lib/app-update";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    map,
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

interface FakeTimeout {
  callback: () => void;
  ms: number;
  cleared: boolean;
}

function createHarness(
  options: {
    servedBuild?: string | null;
    fetchFails?: boolean;
    dialogOpen?: boolean;
    visible?: boolean;
    now?: number;
    storage?: ReturnType<typeof memoryStorage>;
  } = {},
) {
  const storage = options.storage ?? memoryStorage();
  let now = options.now ?? 1_000_000;
  let dialogOpen = options.dialogOpen ?? false;
  let visible = options.visible ?? true;
  const servedBuild: string | null =
    options.servedBuild === undefined ? "build-b" : options.servedBuild;
  let fetchCount = 0;
  const timeouts: FakeTimeout[] = [];
  let intervalCallback: (() => void) | null = null;
  let intervalCleared = false;
  const listeners = new Map<string, Set<() => void>>();
  const reload = vi.fn();
  const onBeforeReload = vi.fn();

  const env: AppUpdateEnv = {
    fetchVersion: async () => {
      fetchCount += 1;
      if (options.fetchFails) throw new Error("offline");
      if (servedBuild === null) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ build: servedBuild }) };
    },
    reload,
    storage,
    hasBlockingDialog: () => dialogOpen,
    isVisible: () => visible,
    addEventListener: (type, listener) => {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
    setInterval: (callback) => {
      intervalCallback = callback;
      return 1;
    },
    clearInterval: () => {
      intervalCleared = true;
    },
    setTimeout: (callback, ms) => {
      const timer: FakeTimeout = { callback, ms, cleared: false };
      timeouts.push(timer);
      return timer;
    },
    clearTimeout: (handle) => {
      (handle as FakeTimeout).cleared = true;
    },
    now: () => now,
    onBeforeReload,
  };

  return {
    env,
    reload,
    onBeforeReload,
    storage,
    timeouts,
    fetchCount: () => fetchCount,
    setDialogOpen: (value: boolean) => {
      dialogOpen = value;
    },
    setVisible: (value: boolean) => {
      visible = value;
    },
    advanceNow: (ms: number) => {
      now += ms;
    },
    runTimeout: (index: number) => {
      const timer = timeouts[index];
      if (timer && !timer.cleared) timer.callback();
    },
    tickInterval: () => {
      intervalCallback?.();
    },
    emit: (type: string) => {
      listeners.get(type)?.forEach((listener) => listener());
    },
    intervalWasCleared: () => intervalCleared,
  };
}

describe("parseServedBuildId", () => {
  it("reads the build field from a version stamp", () => {
    expect(parseServedBuildId({ build: "m3abc-x1" })).toBe("m3abc-x1");
  });

  it("rejects anything that is not a stamped object", () => {
    expect(parseServedBuildId(null)).toBeNull();
    expect(parseServedBuildId("build-b")).toBeNull();
    expect(parseServedBuildId({})).toBeNull();
    expect(parseServedBuildId({ build: 42 })).toBeNull();
    expect(parseServedBuildId({ build: "" })).toBeNull();
  });
});

describe("isUpdateAvailable", () => {
  it("is true only when the served build differs from the running one", () => {
    expect(isUpdateAvailable("build-a", "build-b")).toBe(true);
    expect(isUpdateAvailable("build-a", "build-a")).toBe(false);
    expect(isUpdateAvailable("build-a", null)).toBe(false);
  });
});

describe("claimUpdateReload", () => {
  it("claims the first reload for a build, then refuses repeats", () => {
    const storage = memoryStorage();
    expect(claimUpdateReload(storage, "build-b", 1_000)).toBe("claimed");
    expect(claimUpdateReload(storage, "build-b", 2_000)).toBe("already-reloaded");
  });

  it("holds a different build inside the cooldown, then allows it", () => {
    const storage = memoryStorage();
    expect(claimUpdateReload(storage, "build-b", 1_000)).toBe("claimed");
    expect(claimUpdateReload(storage, "build-c", 1_000 + UPDATE_RELOAD_COOLDOWN_MS - 1)).toBe(
      "cooldown",
    );
    expect(claimUpdateReload(storage, "build-c", 1_000 + UPDATE_RELOAD_COOLDOWN_MS + 1)).toBe(
      "claimed",
    );
  });

  it("refuses when storage is unavailable, so reloads stay bounded", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(claimUpdateReload(broken, "build-b", 1_000)).toBe("already-reloaded");
  });
});

describe("hasBlockingDialog", () => {
  it("detects an open dialog and tolerates a document without one", () => {
    expect(hasBlockingDialog({ querySelector: () => null })).toBe(false);
    expect(hasBlockingDialog({ querySelector: () => ({}) as unknown as Element })).toBe(true);
  });
});

describe("startAppUpdateChecker", () => {
  it("does nothing while the served build matches the running build", async () => {
    const harness = createHarness({ servedBuild: "build-a" });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    harness.tickInterval();
    await flush();
    harness.emit("focus");
    await flush();
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.onBeforeReload).not.toHaveBeenCalled();
    expect(harness.timeouts).toHaveLength(0);
    stop();
  });

  it("reloads once when a newer build is served", async () => {
    const harness = createHarness({ servedBuild: "build-b" });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    expect(harness.onBeforeReload).toHaveBeenCalledTimes(1);
    expect(harness.timeouts).toHaveLength(1);
    expect(harness.timeouts[0]?.ms).toBe(UPDATE_RELOAD_DELAY_MS);
    harness.runTimeout(0);
    expect(harness.reload).toHaveBeenCalledTimes(1);
    // A later check still sees the same newer build, but the reload for
    // it has already been claimed — no second reload, no loop.
    harness.tickInterval();
    await flush();
    expect(harness.reload).toHaveBeenCalledTimes(1);
    stop();
  });

  it("waits out an open dialog, then reloads once it closes", async () => {
    const harness = createHarness({ servedBuild: "build-b", dialogOpen: true });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.onBeforeReload).not.toHaveBeenCalled();
    expect(harness.timeouts).toHaveLength(1);
    expect(harness.timeouts[0]?.ms).toBe(UPDATE_DEFER_RETRY_MS);
    harness.setDialogOpen(false);
    harness.runTimeout(0);
    expect(harness.onBeforeReload).toHaveBeenCalledTimes(1);
    expect(harness.timeouts).toHaveLength(2);
    harness.runTimeout(1);
    expect(harness.reload).toHaveBeenCalledTimes(1);
    stop();
  });

  it("never reloads twice for the same build across sessions", async () => {
    const storage = memoryStorage({
      "rm-app-update:reloaded-for": "build-b",
      "rm-app-update:reloaded-at": "500",
    });
    const harness = createHarness({ servedBuild: "build-b", storage, now: 10_000_000 });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.onBeforeReload).not.toHaveBeenCalled();
    stop();
  });

  it("stays quiet when the stamp cannot be fetched", async () => {
    const harness = createHarness({ fetchFails: true });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    harness.tickInterval();
    await flush();
    expect(harness.reload).not.toHaveBeenCalled();
    stop();
  });

  it("checks again when the app becomes visible, but not while hidden", async () => {
    const harness = createHarness({ servedBuild: "build-a", visible: false });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    const afterStart = harness.fetchCount();
    harness.emit("visibilitychange");
    await flush();
    expect(harness.fetchCount()).toBe(afterStart);
    harness.setVisible(true);
    harness.emit("visibilitychange");
    await flush();
    expect(harness.fetchCount()).toBe(afterStart + 1);
    stop();
  });

  it("stops checking and never reloads after teardown", async () => {
    const harness = createHarness({ servedBuild: "build-b", dialogOpen: true });
    const stop = startAppUpdateChecker(harness.env, "build-a");
    await flush();
    stop();
    expect(harness.intervalWasCleared()).toBe(true);
    harness.setDialogOpen(false);
    harness.runTimeout(0);
    expect(harness.reload).not.toHaveBeenCalled();
    const fetches = harness.fetchCount();
    harness.emit("focus");
    await flush();
    expect(harness.fetchCount()).toBe(fetches);
  });
});

describe("checkAppUpdateOnce (manual refresh)", () => {
  it("reloads once when a newer build is served", async () => {
    const harness = createHarness({ servedBuild: "build-b" });
    const result = await checkAppUpdateOnce(harness.env, "build-a");
    expect(result).toBe("reloading");
    expect(harness.onBeforeReload).toHaveBeenCalledTimes(1);
    expect(harness.timeouts).toHaveLength(1);
    expect(harness.timeouts[0]?.ms).toBe(UPDATE_RELOAD_DELAY_MS);
    harness.runTimeout(0);
    expect(harness.reload).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when the running build is already current", async () => {
    const harness = createHarness({ servedBuild: "build-a" });
    const result = await checkAppUpdateOnce(harness.env, "build-a");
    expect(result).toBe("current");
    expect(harness.onBeforeReload).not.toHaveBeenCalled();
    expect(harness.timeouts).toHaveLength(0);
    expect(harness.reload).not.toHaveBeenCalled();
  });

  it("reports unavailable when the stamp cannot be fetched", async () => {
    const harness = createHarness({ fetchFails: true });
    const result = await checkAppUpdateOnce(harness.env, "build-a");
    expect(result).toBe("unavailable");
    expect(harness.reload).not.toHaveBeenCalled();
  });

  it("defers while a dialog is open, then reloads once it closes", async () => {
    const harness = createHarness({ servedBuild: "build-b", dialogOpen: true });
    const result = await checkAppUpdateOnce(harness.env, "build-a");
    expect(result).toBe("deferred-dialog");
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.onBeforeReload).not.toHaveBeenCalled();
    expect(harness.timeouts).toHaveLength(1);
    expect(harness.timeouts[0]?.ms).toBe(UPDATE_DEFER_RETRY_MS);
    harness.setDialogOpen(false);
    harness.runTimeout(0);
    expect(harness.onBeforeReload).toHaveBeenCalledTimes(1);
    expect(harness.timeouts).toHaveLength(2);
    expect(harness.timeouts[1]?.ms).toBe(UPDATE_RELOAD_DELAY_MS);
    harness.runTimeout(1);
    expect(harness.reload).toHaveBeenCalledTimes(1);
  });

  it("respects a reload already claimed for the same build", async () => {
    const storage = memoryStorage({
      "rm-app-update:reloaded-for": "build-b",
      "rm-app-update:reloaded-at": "500",
    });
    const harness = createHarness({ servedBuild: "build-b", storage, now: 10_000_000 });
    const result = await checkAppUpdateOnce(harness.env, "build-a");
    expect(result).toBe("already-reloaded");
    expect(harness.onBeforeReload).not.toHaveBeenCalled();
    expect(harness.reload).not.toHaveBeenCalled();
  });

  it("defers inside the reload cooldown instead of looping", async () => {
    const storage = memoryStorage({
      "rm-app-update:reloaded-for": "build-x",
      "rm-app-update:reloaded-at": "999000",
    });
    const harness = createHarness({ servedBuild: "build-b", storage, now: 1_000_000 });
    const result = await checkAppUpdateOnce(harness.env, "build-a");
    expect(result).toBe("deferred-cooldown");
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.timeouts).toHaveLength(1);
    expect(harness.timeouts[0]?.ms).toBe(UPDATE_DEFER_RETRY_MS);
    // Once the cooldown has passed, the deferred retry claims and reloads.
    harness.advanceNow(UPDATE_RELOAD_COOLDOWN_MS + 1);
    harness.runTimeout(0);
    expect(harness.onBeforeReload).toHaveBeenCalledTimes(1);
    harness.runTimeout(1);
    expect(harness.reload).toHaveBeenCalledTimes(1);
  });
});

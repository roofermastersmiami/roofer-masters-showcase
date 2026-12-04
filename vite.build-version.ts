import { createHash } from "node:crypto";
import type { Plugin } from "vite";

/**
 * Stamps every build with a unique id and publishes it at /version.json
 * so a running app can notice it has been superseded and reload itself
 * (see src/lib/app-update.ts). The same id is injected into the bundle
 * as the __APP_BUILD_ID__ define, so the stamp the client compares
 * against is always the one from its own build — never a hand-maintained
 * constant that can drift from what is actually served.
 */
export function createBuildId(now: number = Date.now()): string {
  const entropy = createHash("sha256")
    .update(`${now}-${Math.random()}-${process.pid}`)
    .digest("hex")
    .slice(0, 10);
  return `${now.toString(36)}-${entropy}`;
}

export function buildVersionPlugin(): Plugin {
  const buildId = createBuildId();
  return {
    name: "rm-build-version",
    config() {
      return { define: { __APP_BUILD_ID__: JSON.stringify(buildId) } };
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ build: buildId }),
      });
    },
  };
}

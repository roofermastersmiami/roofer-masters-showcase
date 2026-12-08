import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { REVIEW_REQUEST_BANNED_PATTERNS } from "@/lib/review-request";

/**
 * WS6 — installable PWA contract.
 *
 * The installability pieces landed across PR #425 (app icons + manifest +
 * service worker) and the canonical-logo icon rebuild (touch icon v3,
 * cache rm-crm-v5); the CRM product-logo round replaced the icon art
 * with Fredy's approved product tile (touch icon v4, cache rm-crm-v6).
 * This suite pins the whole contract so a future change
 * cannot silently break home-screen installs or regress the icon
 * delivery:
 *
 *  - the manifest carries everything Chrome/Android requires (name,
 *    standalone display, start_url inside scope, theme color, 192 + 512
 *    "any" icons and a maskable icon) and its theme color matches the
 *    root document meta;
 *  - every icon the manifest and the root document reference exists in
 *    public/ at exactly the pixel size it declares (PNG IHDR);
 *  - the root document links the manifest and the CURRENT product
 *    touch icon (v4) — never the deleted v3 or v2 URLs;
 *  - the service worker stays on the reviewed rm-crm-v6 cache, precaches
 *    the shell + manifest + icons, and keeps its never-cache rules
 *    (cross-origin, /api/, PDFs, /version.json, non-GET) — authenticated
 *    CRM data is never cached;
 *  - the worker is registered from the root route, production only;
 *  - the in-app install entry point (InstallAppButton) stays in the CRM
 *    shell, and the manifest copy carries no banned claims.
 */

const publicDir = resolve(process.cwd(), "public");
const manifest = JSON.parse(readFileSync(resolve(publicDir, "manifest.webmanifest"), "utf8")) as {
  name: string;
  short_name: string;
  description: string;
  display: string;
  start_url: string;
  scope: string;
  id: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; sizes: string; purpose: string; type: string }[];
};
const serviceWorker = readFileSync(resolve(publicDir, "sw.js"), "utf8");
const rootRoute = readFileSync(resolve(process.cwd(), "src/routes/__root.tsx"), "utf8");
const registerSw = readFileSync(resolve(process.cwd(), "src/lib/register-sw.ts"), "utf8");
const crmShell = readFileSync(
  resolve(process.cwd(), "src/components/dashboard/CrmShell.tsx"),
  "utf8",
);

function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  // PNG IHDR: width and height are big-endian uint32 at bytes 16 and 20.
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("installable PWA (WS6)", () => {
  it("manifest carries the required installability fields", () => {
    expect(manifest.name).toBe("Roofer Masters CRM");
    expect(manifest.short_name.length).toBeGreaterThan(0);
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/dashboard");
    expect(manifest.scope).toBe("/");
    expect(manifest.id).toBe(manifest.start_url);
    expect(manifest.theme_color).toBe("#003F6A");
    expect(manifest.background_color).toBe("#ffffff");
    const purposes = manifest.icons.map((icon) => `${icon.purpose}:${icon.sizes}`);
    expect(purposes).toContain("any:192x192");
    expect(purposes).toContain("any:512x512");
    expect(purposes).toContain("maskable:512x512");
  });

  it("manifest copy carries no banned claims", () => {
    const copy = `${manifest.name} ${manifest.description}`;
    for (const pattern of REVIEW_REQUEST_BANNED_PATTERNS) {
      expect(copy).not.toMatch(pattern);
    }
  });

  it("every manifest icon exists on disk at its declared size", () => {
    for (const icon of manifest.icons) {
      const path = resolve(publicDir, icon.src.replace(/^\//, ""));
      expect(existsSync(path), icon.src).toBe(true);
      const [width, height] = icon.sizes.split("x").map(Number);
      expect(pngSize(path), icon.src).toEqual({ width, height });
    }
  });

  it("root document links the manifest, theme color and the v4 touch icon", () => {
    expect(rootRoute).toContain('{ rel: "manifest", href: "/manifest.webmanifest" }');
    expect(rootRoute).toContain(`{ name: "theme-color", content: "${manifest.theme_color}" }`);
    expect(rootRoute).toContain('href: "/apple-touch-icon-v4.png"');
    expect(rootRoute).toContain('{ name: "apple-mobile-web-app-capable", content: "yes" }');
    // The superseded icon URLs stay deleted.
    expect(rootRoute).not.toContain("apple-touch-icon-v3");
    expect(rootRoute).not.toContain("apple-touch-icon-v2");
    const touchIcon = resolve(publicDir, "apple-touch-icon-v4.png");
    expect(existsSync(touchIcon)).toBe(true);
    expect(pngSize(touchIcon)).toEqual({ width: 180, height: 180 });
    expect(existsSync(resolve(publicDir, "apple-touch-icon-v3.png"))).toBe(false);
    expect(existsSync(resolve(publicDir, "apple-touch-icon-v2.png"))).toBe(false);
  });

  it("service worker precaches the shell on the reviewed v6 cache", () => {
    expect(serviceWorker).toContain('const VERSION = "rm-crm-v6"');
    for (const url of [
      "/manifest.webmanifest",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/icons/maskable-512.png",
      "/apple-touch-icon.png",
      "/apple-touch-icon-v4.png",
      "/favicon.png",
    ]) {
      expect(serviceWorker, url).toContain(`"${url}"`);
      expect(existsSync(resolve(publicDir, url.replace(/^\//, ""))), url).toBe(true);
    }
  });

  it("service worker never caches data, APIs, documents or the build stamp", () => {
    // Non-GET and cross-origin requests pass straight through.
    expect(serviceWorker).toContain('if (request.method !== "GET") return;');
    expect(serviceWorker).toContain("if (url.origin !== self.location.origin) return;");
    expect(serviceWorker).toContain('if (url.pathname.startsWith("/api/")) return;');
    expect(serviceWorker).toContain('if (url.pathname.toLowerCase().endsWith(".pdf")) return;');
    expect(serviceWorker).toContain('if (url.pathname === "/version.json") return;');
    // Navigations are network-first; the cache is only an offline fallback.
    const navigateBranch = serviceWorker.slice(
      serviceWorker.indexOf('request.mode === "navigate"'),
    );
    expect(navigateBranch.indexOf("fetch(request)")).toBeGreaterThanOrEqual(0);
    expect(navigateBranch.indexOf("fetch(request)")).toBeLessThan(
      navigateBranch.indexOf("caches.match"),
    );
  });

  it("worker registration is production-only and the install button stays in the shell", () => {
    expect(registerSw).toContain('navigator.serviceWorker.register("/sw.js")');
    expect(registerSw).toContain("if (!import.meta.env.PROD) return;");
    expect(rootRoute).toContain("registerServiceWorker()");
    expect(crmShell).toContain("<InstallAppButton");
  });
});

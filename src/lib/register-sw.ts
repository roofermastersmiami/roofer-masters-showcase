/**
 * Registers the CRM service worker (public/sw.js) so the app can be
 * installed on phones and tablets. Production only — a dev-server
 * worker would fight Vite's HMR — and only where the platform
 * supports it. Registration failures are silent: the app must work
 * exactly the same with no worker at all.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Installability is a bonus, never a requirement to use the CRM.
    });
  });
}

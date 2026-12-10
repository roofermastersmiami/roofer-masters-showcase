import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ProductHeader } from "@/components/site/ProductHeader";
import { ProductFooter } from "@/components/site/ProductFooter";

const ROOT = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("CRM product frame — source pins", () => {
  it("the root route gives /for-roofers its own product frame", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).toContain("PRODUCT_FRAME");
    expect(root).toContain('"/for-roofers"');
    expect(root).toContain("<ProductHeader />");
    expect(root).toContain("<ProductFooter />");
  });

  it("the consumer frame stays intact for the homeowner website", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).toContain("<SiteHeader />");
    expect(root).toContain("<SiteFooter />");
    expect(root).toContain("<ChatWidget />");
    expect(root).toContain("<MobileActionBar />");
  });

  it("the public document-signing page is app-only like its sibling token pages", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).toContain('"/sign/"');
  });

  it("the product header carries no consumer navigation", () => {
    const header = read("src/components/site/ProductHeader.tsx");
    expect(header).not.toContain("NAV");
    expect(header).not.toContain("Services");
    expect(header).not.toContain("Our Work");
    expect(header).not.toContain("Instant estimate");
    expect(header).not.toContain("ChatWidget");
    expect(header).toContain("Sign in");
    expect(header).toContain("30-day trial");
  });

  it("the product footer has product links and support only — no services columns", () => {
    const footer = read("src/components/site/ProductFooter.tsx");
    expect(footer).not.toContain("SERVICES");
    expect(footer).not.toContain("AREAS");
    expect(footer).not.toContain("SocialLinks");
    expect(footer).not.toContain("Hablamos");
    expect(footer).toContain("Pricing");
    expect(footer).toContain("Sign in");
    expect(footer).toContain("Support");
  });

  it("the selling page no longer carries the homeowner job-showcase cinema band", () => {
    const page = read("src/routes/for-roofers.tsx");
    expect(page).not.toContain("Shot on real Roofer Masters jobs");
    expect(page).not.toContain("reel-wash");
    expect(page).not.toContain("reel-tearoff");
    // The rest of the selling page stays.
    expect(page).toContain('id="pricing"');
    expect(page).toContain("Built by roofers, not a software company");
    expect(page).toContain("Create your account");
  });

  it("the comparison covers Roofr and RoofSnap against the CRM", () => {
    const page = read("src/routes/for-roofers.tsx");
    expect(page).toContain("RoofSnap");
    // RoofSnap's published pricing shape: per-user subscriptions, and
    // ordered reports priced per report on top of them.
    expect(page).toContain("$105/mo per user");
    expect(page).toContain("$10–$37 each for subscribers");
    expect(page).toContain("their public pricing pages, checked December 2026");
  });

  it("the two job reels still live on the consumer gallery", () => {
    const gallery = read("src/routes/gallery.tsx");
    expect(gallery).toContain("reel-wash.mp4");
    expect(gallery).toContain("reel-tearoff.mp4");
  });

  it("the auth page no longer links back to the consumer website", () => {
    const auth = read("src/routes/auth.tsx");
    expect(auth).not.toContain("Back to website");
    expect(auth).toContain("See what the CRM does");
  });
});

describe("CRM product logo — source pins", () => {
  it("the product frame wears the approved CRM product logo, not the company mark", () => {
    const header = read("src/components/site/ProductHeader.tsx");
    expect(header).toContain('from "./CrmLogo"');
    // One lockup, worn as a single unit: the primary stacked lockup at
    // every size — never the wide horizontal lockup or the app tile,
    // which read as the mark and the name pulled apart.
    expect(header).toContain('variant="stacked"');
    expect(header).not.toContain('variant="horizontal"');
    expect(header).not.toContain('variant="tile"');
    expect(header).not.toContain("LogoMark");

    const footer = read("src/components/site/ProductFooter.tsx");
    expect(footer).toContain('from "./CrmLogo"');
    expect(footer).toContain('variant="reversed"');
    expect(footer).not.toContain("LogoMark");
  });

  it("CrmLogo renders the approved vector masters", () => {
    const crmLogo = read("src/components/site/CrmLogo.tsx");
    for (const asset of [
      "crm-logo-horizontal.svg",
      "crm-logo-stacked.svg",
      "crm-logo-reversed.svg",
      "crm-app-tile.svg",
    ]) {
      expect(crmLogo, asset).toContain(asset);
      expect(existsSync(join(ROOT, "src/assets", asset)), asset).toBe(true);
    }
  });

  it("the auth and account-flow pages identify the product, not the company", () => {
    for (const route of [
      "src/routes/auth.tsx",
      "src/routes/reset-password.tsx",
      "src/routes/stripe-connect.return.tsx",
      "src/routes/stripe-connect.refresh.tsx",
      "src/routes/[.]lovable.oauth.consent.tsx",
    ]) {
      const source = read(route);
      expect(source, route).toContain("CrmLogo");
      expect(source, route).not.toContain('from "@/components/site/Logo"');
    }
  });

  it("the consumer website keeps the company logo", () => {
    const siteHeader = read("src/components/site/SiteHeader.tsx");
    expect(siteHeader).toContain('from "./Logo"');
    expect(siteHeader).not.toContain("CrmLogo");
  });
});

describe("CRM product frame — rendered", () => {
  afterEach(() => {
    cleanup();
  });

  function renderFrame() {
    const rootRoute = createRootRoute({
      component: () => (
        <>
          <ProductHeader />
          <Outlet />
          <ProductFooter />
        </>
      ),
    });
    const forRoofersRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/for-roofers",
      component: () => <p>Selling page body</p>,
    });
    const authRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/auth",
      component: () => <p>Auth body</p>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([forRoofersRoute, authRoute]),
      history: createMemoryHistory({ initialEntries: ["/for-roofers"] }),
    });
    return render(<RouterProvider router={router} />);
  }

  it("renders brand, sign-in and the trial CTA — and no consumer menu", async () => {
    renderFrame();
    await screen.findByText("Selling page body");

    // Product furniture is present.
    expect(screen.getByText(/Start your 30-day trial/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("link", { name: /Roofer Masters CRM/ }).getAttribute("href")).toContain(
      "/for-roofers",
    );
    expect(screen.getByText("Support")).toBeTruthy();

    // Consumer furniture is nowhere on the page.
    expect(screen.queryByText("Services")).toBeNull();
    expect(screen.queryByText("Our Work")).toBeNull();
    expect(screen.queryByText("About")).toBeNull();
    expect(screen.queryByText("Reviews")).toBeNull();
    expect(screen.queryByText("Areas")).toBeNull();
    expect(screen.queryByText("Contact")).toBeNull();
    expect(screen.queryByText("Instant estimate")).toBeNull();
    expect(screen.queryByRole("button", { name: /open menu/i })).toBeNull();
    expect(screen.queryByText("Call Now")).toBeNull();
    expect(screen.queryByText("WhatsApp")).toBeNull();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";

import { supabase } from "@/integrations/supabase/client";
import { Toaster } from "@/components/ui/sonner";
import { SiteHeader } from "@/components/site/SiteHeader";
import { SiteFooter } from "@/components/site/SiteFooter";
import { ProductHeader } from "@/components/site/ProductHeader";
import { ProductFooter } from "@/components/site/ProductFooter";
import { MobileActionBar } from "@/components/site/MobileActionBar";
import { ChatWidget } from "@/components/site/ChatWidget";
import { IntroLoader } from "@/components/site/IntroLoader";
import { siteContentQuery } from "@/lib/content.functions";
import { registerServiceWorker } from "@/lib/register-sw";
import { installAppUpdateChecker } from "@/lib/app-update";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { recoverModuleLoadError, isModuleLoadError } from "@/lib/module-load-recovery";
import { Button } from "@/components/ui/button";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    if (recoverModuleLoadError(window, error)) return;
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button
            onClick={() => {
              if (isModuleLoadError(error)) {
                window.location.reload();
                return;
              }
              void router.invalidate();
              reset();
            }}
          >
            Try again
          </Button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    // Replace these placeholders with the app's name and description when first building the app.
    // Each content route, / included, must still set its own head(). Never add og:image or
    // twitter:image here: every page without its own would inherit the root's preview image.
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "theme-color", content: "#003F6A" },
      // Installable-app metadata (PWA): the manifest + iOS standalone
      // tags. iOS ignores the manifest, so the apple-* tags carry the
      // Add to Home Screen experience there.
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "RM CRM" },
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
      { title: "Roofer Masters | Roofing Company Miami-Dade & Broward" },
      {
        name: "description",
        content:
          "Roofer Masters is a Homestead, FL roofing company serving Miami-Dade and Broward: metal, tile, shingle and flat roofs, replacements, repairs and gutters.",
      },
      { name: "author", content: "Roofer Masters" },
      { property: "og:site_name", content: "Roofer Masters" },
      { property: "og:title", content: "Roofer Masters | Roofing Company Miami-Dade & Broward" },
      {
        property: "og:description",
        content: "Storm-ready roofing for South Florida. Your Roof, Our Masterpiece.",
      },
      { property: "og:type", content: "website" },
      { property: "og:locale", content: "en_US" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", type: "image/png", href: "/favicon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon-v4.png" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100..125,500..900&family=Manrope:wght@400..800&display=swap",
      },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(siteContentQuery),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

const APP_ONLY = [
  "/dashboard",
  "/auth",
  "/reset-password",
  "/proposal/",
  "/invoice/",
  "/client-portal/",
  "/sign/",
  "/api/",
  "/lovable/",
];

// Software-buyer pages wear their own minimal product frame (ProductHeader /
// ProductFooter) — never the consumer website's header, footer, chat widget
// or mobile call bar. The CRM is sold to roofing companies; the homeowner
// site's services menu and job-showcase furniture do not belong here.
const PRODUCT_FRAME = ["/for-roofers"];

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const appOnly = APP_ONLY.some((p) => pathname.startsWith(p));
  const productFrame =
    !appOnly && PRODUCT_FRAME.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  useEffect(() => {
    registerServiceWorker();
  }, []);

  // Reloads the app on its own when a newer build is served, so an
  // update never waits on a manual refresh or a sign-out/in cycle.
  useEffect(() => installAppUpdateChecker(), []);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      router.invalidate();
      if (event !== "SIGNED_OUT") queryClient.invalidateQueries();
    });
    return () => data.subscription.unsubscribe();
  }, [router, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {appOnly ? (
        <Outlet />
      ) : productFrame ? (
        <>
          <ProductHeader />
          <main>
            <Outlet />
          </main>
          <ProductFooter />
        </>
      ) : (
        <>
          <IntroLoader />
          <SiteHeader />
          <main>
            {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
            <Outlet />
          </main>
          <SiteFooter />
          <MobileActionBar />
          <ChatWidget />
        </>
      )}
      <Toaster richColors position="top-center" />
    </QueryClientProvider>
  );
}

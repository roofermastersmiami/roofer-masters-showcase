import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { CrmLogo } from "./CrmLogo";
import { Button } from "@/components/ui/button";

/**
 * The CRM product frame header — the only header the software-buyer pages
 * (/for-roofers) wear. Deliberately NOT the consumer SiteHeader: a roofer
 * shopping for software gets the product brand, a sign-in link and the
 * trial CTA — no homeowner navigation, no services menu, no estimate or
 * call buttons.
 */
export function ProductHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border bg-card/90 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link
          to="/for-roofers"
          aria-label="Roofer Masters CRM — what it does"
          className="flex min-w-0 items-center"
        >
          {/* The approved CRM product lockup. On small screens the app
              tile carries the brand alone so the trial CTA never gets
              squeezed off the bar. */}
          <CrmLogo variant="tile" decorative className="h-9 w-9 shrink-0 sm:hidden" />
          <CrmLogo
            variant="horizontal"
            decorative
            className="hidden h-9 w-auto shrink-0 sm:block lg:h-10"
          />
        </Link>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Link
            to="/auth"
            className="rounded-lg px-3 py-2 text-sm font-semibold text-foreground/75 transition hover:bg-accent hover:text-accent-foreground"
          >
            Sign in
          </Link>
          <Button asChild size="sm" className="h-10 rounded-xl">
            <Link to="/auth">
              Start your 30-day trial <ArrowRight />
            </Link>
          </Button>
        </div>
      </div>
    </header>
  );
}

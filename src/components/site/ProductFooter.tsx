import { Link } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { LogoMark } from "./Logo";
import { BUSINESS } from "@/lib/site";

/**
 * The minimal product footer for the software-buyer pages (/for-roofers).
 * Product links and the support contact only — no consumer services
 * columns, no service-area lists, no homeowner navigation.
 */
export function ProductFooter() {
  return (
    <footer className="bg-gradient-navy text-navy-foreground">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
        <div className="flex flex-col gap-10 md:flex-row md:items-start md:justify-between">
          <div className="max-w-sm">
            <div className="flex items-center gap-2.5">
              <span className="inline-block rounded-xl bg-card p-2 shadow-elegant">
                <LogoMark className="h-7" />
              </span>
              <span className="font-display text-lg font-extrabold tracking-tight">
                Roofer Masters <span className="text-primary-glow">CRM</span>
              </span>
            </div>
            <p className="mt-4 text-sm leading-relaxed text-navy-foreground/75">
              The CRM built by a working roofing company: measurements, proposals, permits and
              payments in one workspace.
            </p>
          </div>

          <nav aria-label="Product" className="flex flex-col gap-2.5 text-sm">
            <span className="eyebrow text-navy-foreground/60">Product</span>
            <Link to="/for-roofers" className="text-navy-foreground/85 hover:text-navy-foreground">
              What it does
            </Link>
            <Link
              to="/for-roofers"
              hash="pricing"
              className="text-navy-foreground/85 hover:text-navy-foreground"
            >
              Pricing
            </Link>
            <Link to="/auth" className="text-navy-foreground/85 hover:text-navy-foreground">
              Sign in
            </Link>
          </nav>

          <div className="text-sm">
            <span className="eyebrow text-navy-foreground/60">Support</span>
            <a
              href={`mailto:${BUSINESS.email}`}
              className="mt-2.5 flex items-center gap-2 text-navy-foreground/85 hover:text-navy-foreground"
            >
              <Mail className="size-4 text-primary-glow" /> {BUSINESS.email}
            </a>
          </div>
        </div>

        <div className="mt-12 border-t border-navy-foreground/10 pt-6 text-xs text-navy-foreground/55">
          <p>© {new Date().getFullYear()} Roofer Masters CRM. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}

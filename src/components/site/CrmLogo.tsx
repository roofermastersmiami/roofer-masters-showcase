import crmAppTile from "@/assets/crm-app-tile.svg";
import crmLogoHorizontal from "@/assets/crm-logo-horizontal.svg";
import crmLogoReversed from "@/assets/crm-logo-reversed.svg";
import crmLogoStacked from "@/assets/crm-logo-stacked.svg";
import { cn } from "@/lib/utils";

/**
 * The Roofer Masters CRM product logo — Fredy's approved product lockup
 * (his real roof mark over ROOFER MASTERS with the thin navy CRM bar),
 * applied ONLY where the product identifies itself: the /for-roofers
 * product frame, the auth/account flow and the installable app.
 *
 * This is deliberately separate from ./Logo (the roofing company's
 * canonical lockup): the consumer website and per-company branding keep
 * the company logo, and a customer's own branding inside the CRM is
 * theirs. The artwork is the vector master built from Fredy's original
 * roof mark (navy #01416A), text converted to outlines so it renders
 * identically everywhere.
 *
 * Variants:
 *  - "stacked"    — the primary lockup (navy on light); the header wears
 *                   this one, as a single unit at every screen size.
 *  - "horizontal" — the wide side-by-side lockup (navy on light), kept
 *                   for wide placements; not used in the header, where
 *                   its spread read as two separate pieces.
 *  - "reversed"   — the stacked lockup in white, for navy surfaces.
 *  - "tile"       — the app tile (white mark + CRM on the navy tile),
 *                   the same artwork as the PWA/home-screen icons.
 */
const VARIANTS = {
  horizontal: { src: crmLogoHorizontal, width: 1319, height: 322 },
  stacked: { src: crmLogoStacked, width: 1300, height: 678 },
  reversed: { src: crmLogoReversed, width: 1300, height: 678 },
  tile: { src: crmAppTile, width: 1000, height: 1000 },
} as const;

export type CrmLogoVariant = keyof typeof VARIANTS;

export function CrmLogo({
  variant = "stacked",
  className,
  decorative = false,
}: {
  variant?: CrmLogoVariant;
  className?: string;
  /** True when nearby text already names the product (alt becomes ""). */
  decorative?: boolean;
}) {
  const art = VARIANTS[variant];
  return (
    <img
      src={art.src}
      alt={decorative ? "" : "Roofer Masters CRM"}
      aria-hidden={decorative || undefined}
      width={art.width}
      height={art.height}
      loading="lazy"
      decoding="async"
      className={cn("select-none", className)}
    />
  );
}

import { cn } from "@/lib/utils";
import type { CompanyBranding } from "@/lib/company-branding";

/**
 * The issuing company's brand for customer-facing pages (portals, shared
 * invoice / proposal, signing): the company's own uploaded logo when it
 * has one, its name as clean text when it does not. Renders nothing when
 * the company is unknown (e.g. an expired link) — the platform's logo is
 * never substituted for another company's brand.
 */
export function CompanyBrand({
  branding,
  className,
}: {
  branding: CompanyBranding | null | undefined;
  className?: string;
}) {
  if (!branding?.name) return null;
  if (branding.logoUrl)
    return (
      <img
        src={branding.logoUrl}
        alt={branding.name}
        loading="lazy"
        decoding="async"
        className={cn("h-12 w-auto max-w-[260px] select-none object-contain", className)}
      />
    );
  return (
    <span
      className={cn(
        "inline-flex items-center font-display text-2xl font-black tracking-tight text-foreground",
        className,
      )}
    >
      {branding.name}
    </span>
  );
}

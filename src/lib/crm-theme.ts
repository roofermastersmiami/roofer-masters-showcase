import { CRM_THEME_COLORS, getCrmAccent, isCrmAccentId } from "./crm-accent";

export const CRM_THEME_IDS = [
  "executive-berry",
  "modern-enterprise",
  "canyon-corporate",
  "midnight-teal",
  "ocean-slate",
  "royal-indigo",
  "emerald-ledger",
  "copperstone",
  "arctic-blue",
  "graphite-gold",
  "crimson-executive",
  "sage-stone",
  "cobalt-professional",
  "plum-luxe",
  "monochrome-pro",
] as const;

export type CrmThemeId = "default" | (typeof CRM_THEME_IDS)[number];

const CRM_THEME_ID_SET: ReadonlySet<string> = new Set(["default", ...CRM_THEME_IDS]);

export function isCrmThemeId(value: unknown): value is CrmThemeId {
  return typeof value === "string" && CRM_THEME_ID_SET.has(value);
}

/** The accent that means "no override": the original Roofer Masters navy/blue. */
export const CRM_BRAND_ACCENT = "navy";

export const CRM_SIDEBAR_APPEARANCES = [
  "navy",
  "light",
  "accent",
  "charcoal",
  "gradient",
  "steel",
] as const;
export type CrmSidebarAppearance = (typeof CRM_SIDEBAR_APPEARANCES)[number];
export function isCrmSidebarAppearance(value: unknown): value is CrmSidebarAppearance {
  return (
    typeof value === "string" && (CRM_SIDEBAR_APPEARANCES as readonly string[]).includes(value)
  );
}

/** Every palette class the shell may have put on <html>, including retired ones. */
export const CRM_THEME_CLASSNAMES = [
  ...["ocean", "slate", "emerald", "sunset", "violet"],
  ...CRM_THEME_IDS,
].map((id) => `crm-theme-${id}`);

export type CrmAppearance = {
  theme: CrmThemeId;
  /** One of the 20 accent ids; CRM_BRAND_ACCENT means no accent override. */
  accent: string;
  /** Value of the appearance selector: `theme:<id>` or `color:<accent>`. */
  choice: string;
};

export const CRM_DEFAULT_APPEARANCE: CrmAppearance = {
  theme: "default",
  accent: CRM_BRAND_ACCENT,
  choice: "theme:default",
};

/**
 * Turn a stored palette + accent into what the CRM shows. Anything unknown
 * falls back to the original brand rather than to some other palette.
 */
export function resolveAppearance(
  palette: unknown,
  accent: unknown,
  isAccent: (value: unknown) => boolean,
): CrmAppearance {
  const theme: CrmThemeId = isCrmThemeId(palette) ? palette : "default";
  const safeAccent = typeof accent === "string" && isAccent(accent) ? accent : CRM_BRAND_ACCENT;
  if (theme !== "default") return { theme, accent: safeAccent, choice: `theme:${theme}` };
  if (safeAccent === CRM_BRAND_ACCENT) return CRM_DEFAULT_APPEARANCE;
  return { theme, accent: safeAccent, choice: `color:${safeAccent}` };
}

/** Apply a selector value. Choosing Default drops both the palette and the accent override. */
export function appearanceFromChoice(
  choice: string,
  currentAccent: string,
  isAccent: (value: unknown) => boolean,
): CrmAppearance | null {
  if (choice.startsWith("color:")) {
    const accent = choice.slice("color:".length);
    return isAccent(accent) ? resolveAppearance("default", accent, isAccent) : null;
  }
  if (!choice.startsWith("theme:")) return null;
  const theme = choice.slice("theme:".length);
  if (!isCrmThemeId(theme)) return null;
  return theme === "default"
    ? CRM_DEFAULT_APPEARANCE
    : resolveAppearance(theme, currentAccent, isAccent);
}

/** True only when an accent colour should replace the brand colours. */
export function hasAccentOverride(theme: string, accent: string) {
  return theme === "default" && accent !== CRM_BRAND_ACCENT;
}

/**
 * The ONE brand colour a customer-facing page wears for a company,
 * resolved from the same stored palette + accent the shell reads: the
 * palette's primary colour when a palette is chosen, else the accent
 * override's colour, else null. Null is the original brand — customer
 * pages already wear it by default, so no override is applied and the
 * page renders exactly as it does without branding. This mirrors how
 * the shell layers the stored values (palette class first; the accent
 * overrides only on the default palette).
 */
export function resolveBrandColor(palette: unknown, accent: unknown): string | null {
  const appearance = resolveAppearance(palette, accent, isCrmAccentId);
  if (appearance.theme !== "default")
    return CRM_THEME_COLORS.find(({ id }) => id === appearance.theme)?.value ?? null;
  if (hasAccentOverride(appearance.theme, appearance.accent))
    return getCrmAccent(appearance.accent)?.value ?? null;
  return null;
}

export type BrandingSync = "loading" | "synced" | "load-failed" | "save-failed";

/** Warning shown while the account copy of the branding is out of step with this browser. */
export function brandingSyncNotice(status: BrandingSync): string | null {
  if (status === "load-failed")
    return "Your account's saved branding could not be loaded. The appearance shown is saved in this browser only, and changes are not being synced to your account. Reload to try again.";
  if (status === "save-failed")
    return "This appearance is saved in this browser only — saving it to your account failed, so other devices still show the previous branding.";
  return null;
}

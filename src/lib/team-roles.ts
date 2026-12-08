export const TEAM_ROLES = [
  "admin",
  "office",
  "sales",
  "production_manager",
  "crew",
  "accounting",
] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
export const ROLE_LABELS: Record<TeamRole, string> = {
  admin: "Owner",
  office: "Office",
  sales: "Sales",
  production_manager: "Production manager",
  crew: "Crew",
  accounting: "Accounting",
};
type R = Exclude<TeamRole, "admin">;
/** Canonical route IDs shared by the router, sidebar, and authorization tests. */
export const CRM_SECTION_IDS = [
  "",
  "detailed-estimator",
  "prices",
  "expenses",
  "financials",
  "roof-reports",
  "appointments",
  "measurements",
  "permitting",
  "pipeline",
  "submissions",
  "customers",
  "chat",
  "proposals",
  "pdf-tools",
  "estimates",
  "jobs",
  "day-sheet",
  "invoices",
  "followups",
  "sales",
  "content",
  "instant",
  "team",
  "billing",
  "suggestions",
  "my-jobs",
] as const;
/** Which roles (besides the owner, who sees everything) may open each CRM section. Mirrors database rules. */
export const SECTION_ROLES: Record<string, readonly R[]> = {
  "": ["office", "sales", "production_manager", "accounting"],
  pipeline: ["office", "sales"],
  submissions: ["office", "sales"],
  chat: ["office", "sales"],
  customers: ["office", "sales", "production_manager", "accounting"],
  followups: ["office", "sales", "production_manager"],
  appointments: ["office", "sales", "production_manager"],
  "roof-reports": ["office", "sales", "production_manager"],
  measurements: ["office", "sales", "production_manager"],
  // Office staff may view the company permit-status overview. Permit record mutations
  // remain owner/admin-only until a separate read-only permit projection is implemented.
  permitting: ["office"],
  estimates: ["office", "sales"],
  proposals: ["office", "sales"],
  "pdf-tools": ["office", "sales", "production_manager"],
  "detailed-estimator": ["accounting"],
  prices: ["accounting"],
  jobs: ["office", "production_manager", "accounting"],
  // The day sheet reads the same job rows as Projects & production,
  // so it opens for exactly the roles that can read jobs client-side.
  "day-sheet": ["office", "production_manager", "accounting"],
  invoices: ["accounting"],
  sales: ["accounting"],
  expenses: ["accounting"],
  financials: ["accounting"],
  instant: [],
  content: [],
  team: [],
  // Plan & billing is the owner's page, like team management: it shows the
  // company's subscription state (read-only — billing is not live).
  billing: [],
  // The suggestions board is the whole team's channel to the platform:
  // anyone who works in the CRM (not just the owner) may read and post.
  suggestions: ["office", "sales", "production_manager", "accounting"],
  "my-jobs": ["crew"],
};
export function canOpen(roles: readonly string[], section: string) {
  // Reject unknown section IDs before the owner shortcut. This keeps future or
  // attacker-supplied navigation IDs closed until explicitly added here.
  if (!Object.hasOwn(SECTION_ROLES, section)) return false;
  if (roles.includes("admin")) return section !== "my-jobs";
  return (SECTION_ROLES[section] ?? []).some((r) => roles.includes(r));
}
export const seesMoney = (roles: readonly string[]) =>
  roles.includes("admin") || roles.includes("accounting");

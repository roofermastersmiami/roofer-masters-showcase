import { createFileRoute, notFound } from "@tanstack/react-router";
import { CrmSection, CRM_SECTIONS } from "@/components/dashboard/CrmSection";
import { pageMeta } from "@/lib/seo";

/**
 * Browser-tab titles use the same words as the sidebar navigation
 * (CrmShell's groups), so the tab matches the section the roofer
 * clicked. The old title interpolated the raw URL slug — ids use
 * hyphens, so tabs read "detailed-estimator | Roofer Masters CRM".
 */
const SECTION_TITLES: Record<string, string> = {
  "detailed-estimator": "Detailed estimator",
  prices: "Material & labor prices",
  expenses: "Expenses & receipts",
  financials: "Financial analytics",
  "roof-reports": "Roof reports",
  appointments: "Appointment calendar",
  measurements: "Roof measurements",
  permitting: "Permitting",
  pipeline: "Leads",
  submissions: "Website submissions",
  customers: "Customers",
  chat: "Customer messages",
  proposals: "Estimates & proposals",
  "pdf-tools": "PDF studio",
  estimates: "Quick estimator",
  jobs: "Projects & production",
  "day-sheet": "Crew day sheet",
  invoices: "Invoices & payments",
  followups: "Tasks & follow-ups",
  sales: "Sales reporting",
  content: "Website settings",
  instant: "Pricing & materials",
  team: "Team & access",
  billing: "Plan & billing",
  suggestions: "Suggestions",
  "my-jobs": "My assigned jobs",
};

function sectionTitle(section: string): string {
  const known = SECTION_TITLES[section];
  if (known) return known;
  const words = section.replaceAll(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Dashboard";
}

export const Route = createFileRoute("/_authenticated/dashboard/$section")({
  beforeLoad: ({ params }) => {
    if (!CRM_SECTIONS.some((s) => s === params.section)) throw notFound();
  },
  head: ({ params }) => ({
    meta: [
      ...pageMeta(
        `${sectionTitle(params.section)} | Roofer Masters CRM`,
        "Manage your private Roofer Masters customer and roofing business records.",
      ),
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: Section,
});
function Section() {
  const { section } = Route.useParams();
  return <CrmSection key={section} section={section} />;
}

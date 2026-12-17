import { useRoles } from "./RolesContext";
import { PlatformOwnerContext } from "./platform-owner-context";
import {
  CRM_BRAND_ACCENT,
  CRM_THEME_CLASSNAMES,
  appearanceFromChoice,
  hasAccentOverride,
  isCrmSidebarAppearance,
  resolveAppearance,
  type BrandingSync,
} from "@/lib/crm-theme";
import { CRM_ACCENT_COLORS, getCrmAccent, isCrmAccentId } from "@/lib/crm-accent";
import { canOpen } from "@/lib/team-roles";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  LayoutDashboard,
  KanbanSquare,
  Users,
  MapPin,
  Calculator,
  CalendarDays,
  FileText,
  ClipboardCheck,
  ClipboardList,
  HardHat,
  Receipt,
  CreditCard,
  Clock,
  TrendingUp,
  MessageSquare,
  Lightbulb,
  Settings,
  Inbox,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Bell,
  Sun,
  Moon,
  RefreshCw,
  ExternalLink,
  LogOut,
  ChevronRight,
  Palette,
  Languages,
  ImagePlus,
  LoaderCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { PLATFORM_COMPANY_SLUG } from "@/lib/suggestions";
import { CrmContext } from "./CrmContext";
import { LeadSheet } from "./LeadSheet";
import { InstallAppButton } from "./InstallAppButton";
import { MeasurementActivityButton } from "./MeasurementActivity";
import { useMeasurementRunner } from "./use-measurement-runner";
import { TrialBanner } from "./TrialBanner";
import { setMeasurementReadyAction } from "@/lib/measurement-activity";
import { PullToRefresh } from "./PullToRefresh";
import { refreshCrmData } from "@/lib/manual-refresh";
import { checkForAppUpdateNow } from "@/lib/app-update";
import { chatAttentionQuery, leadsQuery, formatWhen } from "./data";
import { countChatsAwaitingReply } from "@/lib/chat-attention";
import { formatMeasurementAddress } from "@/lib/roof-address-display";
import { tasksQuery } from "./operations-data";
import { customersQuery, propertiesQuery } from "./foundation-data";
import { cn } from "@/lib/utils";
import { useWebMCP } from "use-webmcp-tool";
import { runWebMCPTool } from "@/lib/webmcp-telemetry";
import { requireVisibleSection } from "@/lib/webmcp-navigation";
import {
  fillUiText,
  parseUiLanguage,
  readStoredUiLanguage,
  storeUiLanguage,
  uiText,
  type UiLanguage,
  type UiStringKey,
} from "@/lib/ui-language";
const readWorkspaceSchema = {
  type: "object" as const,
  properties: {},
  additionalProperties: false,
};
const openSectionSchema = {
  type: "object" as const,
  properties: {
    section: {
      type: "string" as const,
      description:
        "Section ID returned by read_crm_navigation. An empty string opens the dashboard.",
    },
  },
  required: ["section"],
  additionalProperties: false,
};
const readAnnotations = { readOnlyHint: true };
// crm_user_preferences arrives with migration 0114; the generated
// Supabase types pick it up when types are regenerated after the
// migration is applied. Until then these reads/writes go through the
// same scoped untyped handle Billing uses for its 0100 tables.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const groups: {
  labelKey: UiStringKey;
  items: { id: string; labelKey: UiStringKey; icon: typeof LayoutDashboard }[];
}[] = [
  {
    labelKey: "navGroupWorkspace",
    items: [
      { id: "", labelKey: "navDashboard", icon: LayoutDashboard },
      { id: "pipeline", labelKey: "navLeads", icon: KanbanSquare },
      { id: "customers", labelKey: "navCustomers", icon: Users },
    ],
  },
  {
    labelKey: "navGroupSales",
    items: [
      { id: "roof-reports", labelKey: "navRoofReports", icon: FileText },
      { id: "measurements", labelKey: "navMeasurements", icon: MapPin },
      { id: "permitting", labelKey: "navPermitting", icon: ClipboardCheck },
      { id: "estimates", labelKey: "navQuickEstimator", icon: Calculator },
      { id: "detailed-estimator", labelKey: "navDetailedEstimator", icon: Calculator },
      { id: "prices", labelKey: "navPrices", icon: Settings },
      { id: "proposals", labelKey: "navProposals", icon: FileText },
      { id: "pdf-tools", labelKey: "navPdfStudio", icon: FileText },
      { id: "jobs", labelKey: "navJobs", icon: HardHat },
      { id: "day-sheet", labelKey: "navDaySheet", icon: ClipboardList },
      { id: "followups", labelKey: "navFollowups", icon: Clock },
      { id: "appointments", labelKey: "navAppointments", icon: CalendarDays },
    ],
  },
  {
    labelKey: "navGroupFinance",
    items: [
      { id: "invoices", labelKey: "navInvoices", icon: Receipt },
      { id: "sales", labelKey: "navSales", icon: TrendingUp },
      { id: "expenses", labelKey: "navExpenses", icon: Receipt },
      { id: "financials", labelKey: "navFinancials", icon: TrendingUp },
    ],
  },
  {
    labelKey: "navGroupBusiness",
    items: [
      { id: "my-jobs", labelKey: "navMyJobs", icon: HardHat },
      { id: "team", labelKey: "navTeam", icon: Users },
      { id: "billing", labelKey: "navBilling", icon: CreditCard },
      { id: "suggestions", labelKey: "navSuggestions", icon: Lightbulb },
      { id: "chat", labelKey: "navChat", icon: MessageSquare },
      { id: "submissions", labelKey: "navSubmissions", icon: Inbox },
      { id: "instant", labelKey: "navInstant", icon: Calculator },
      { id: "content", labelKey: "navContent", icon: Settings },
    ],
  },
];
/**
 * Nav entries that only make sense in the platform company's own
 * workspace: "Website settings" edits the public Roofer Masters
 * site text, and site_content writes are locked to the platform
 * company in the database (migration 0120), so for any other
 * company the entry would open an editor whose saves can only
 * fail. The sidebar's "View website" entry is gated the same way
 * (it opens that same public site).
 */
export const PLATFORM_ONLY_NAV_IDS: ReadonlySet<string> = new Set(["content"]);

/** The sidebar groups a signed-in user actually sees: role access
 * (canOpen) plus the platform-only gate above. */
export function visibleNavGroups(roles: readonly string[], platformOwner: boolean) {
  return groups
    .map((g) => ({
      ...g,
      items: g.items.filter(
        (i) => canOpen(roles, i.id) && (platformOwner || !PLATFORM_ONLY_NAV_IDS.has(i.id)),
      ),
    }))
    .filter((g) => g.items.length);
}
export function CrmShell({
  children,
  email,
  onSignOut,
}: {
  children: ReactNode;
  email: string;
  onSignOut: () => void;
}) {
  const roles = useRoles();
  // The signed-in company's slug, read with its branding below.
  // Until it loads (and if it cannot be read) the platform-only
  // surfaces stay hidden — fail closed, like Billing's platform
  // check (companySlug === PLATFORM_COMPANY_SLUG).
  const [companySlug, setCompanySlug] = useState<string | null>(null);
  const platformOwner = companySlug === PLATFORM_COMPANY_SLUG;
  const visibleGroups = visibleNavGroups(roles, platformOwner);
  // Interface language (WS5): this browser's stored choice paints
  // first; the account copy in crm_user_preferences (0114) is read in
  // the branding load below and wins unless the user has already
  // flipped the toggle in this session. Flipping the toggle updates
  // the render, the browser mirror and the account copy together —
  // either direction, as often as the user likes.
  const [language, setLanguage] = useState<UiLanguage>("en");
  const languageTouchedRef = useRef(false);
  const t = (key: UiStringKey) => uiText(language, key);
  const changeLanguage = (next: UiLanguage) => {
    languageTouchedRef.current = true;
    setLanguage(next);
    storeUiLanguage(next);
    void (async () => {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return;
        const { error: saveError } = await db
          .from("crm_user_preferences")
          .upsert(
            { user_id: user.id, ui_language: next, updated_at: new Date().toISOString() },
            { onConflict: "user_id" },
          );
        if (saveError)
          console.error("[CRM preferences] Interface language save failed.", saveError);
      } catch (error) {
        console.error("[CRM preferences] Interface language save failed.", error);
      }
    })();
  };
  const { data: leads = [], isPending, error } = useQuery(leadsQuery);
  const chatAttention = useQuery(chatAttentionQuery);
  const chatsAwaitingReply = countChatsAwaitingReply(leads, chatAttention.data ?? []);
  const tasks = useQuery(tasksQuery);
  const customers = useQuery(customersQuery);
  const properties = useQuery(propertiesQuery);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const section = pathname.split("/")[2] ?? "";
  const [collapsed, setCollapsed] = useState(false),
    [sidebarVisible, setSidebarVisible] = useState(true),
    [mobile, setMobile] = useState(false),
    [dark, setDark] = useState(false),
    [theme, setTheme] = useState("default"),
    [accent, setAccent] = useState<string>(CRM_BRAND_ACCENT),
    [themeChoice, setThemeChoice] = useState("theme:default"),
    [sidebarAppearance, setSidebarAppearance] = useState<string>("navy"),
    [sidebarPreferencesLoaded, setSidebarPreferencesLoaded] = useState(false),
    [brandingCompanyId, setBrandingCompanyId] = useState<string | null>(null),
    [brandingRole, setBrandingRole] = useState<string | null>(null),
    [brandingSync, setBrandingSync] = useState<BrandingSync>("loading"),
    [brandingEdits, setBrandingEdits] = useState(0),
    [appearanceRestored, setAppearanceRestored] = useState(false),
    [logoPath, setLogoPath] = useState<string | null>(null),
    [logoUrl, setLogoUrl] = useState(""),
    [logoUploading, setLogoUploading] = useState(false),
    [logoSize, setLogoSize] = useState(112),
    [brandingError, setBrandingError] = useState(""),
    [query, setQuery] = useState(""),
    [notifications, setNotifications] = useState(false),
    [openId, setOpenId] = useState<string | null>(null),
    [proposalLeadId, setProposalLeadId] = useState<string | null>(null),
    [roofReportRequest, setRoofReportRequest] = useState<{
      propertyId: string;
      customerId: string;
      address: string;
    } | null>(null),
    [selectedRoofReportId, setSelectedRoofReportId] = useState<string | null>(null),
    [pdfStudioRequest, setPdfStudioRequest] = useState<{
      doc: { name: string; bytes: Uint8Array } | null;
    } | null>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  // Roof measurements run as background jobs for the whole session:
  // they keep finishing while the user works anywhere in the CRM,
  // and completions surface in the header's measurement activity.
  // An open report workspace claims its own report with the engine
  // (the workspace registers the claim itself — see
  // use-auto-finish's claim registry), so the runner never races it.
  useMeasurementRunner();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  // The one manual-refresh routine, shared by the header Refresh
  // button and pull-to-refresh: refetch every query, then run the
  // one-shot app-update check (which reloads under the same
  // loop guards as the periodic checker when a newer build is live).
  const runManualRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshCrmData(queryClient);
      const update = await checkForAppUpdateNow();
      if (update !== "reloading" && update !== "deferred-dialog" && update !== "deferred-cooldown")
        toast.success(t("refreshedToast"));
    } finally {
      setRefreshing(false);
    }
  };
  // Foreground convergence: an installed webview can sit in memory
  // for days, and iOS standalone webviews do not reliably fire
  // window focus on resume — visibilitychange is the dependable
  // signal, so returning to the app refetches everything.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshCrmData(queryClient);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [queryClient]);
  useEffect(() => {
    let cancelled = false;
    // The language in effect while this load runs: the browser mirror
    // first, then the account preference once it has been read. The
    // `t` closure belongs to the first render, so load-time messages
    // are composed through this local instead.
    let loadLanguage: UiLanguage = "en";
    const loadBranding = async () => {
      try {
        setDark(localStorage.getItem("crm-theme") === "dark");
        loadLanguage = readStoredUiLanguage();
        setLanguage(loadLanguage);
        const savedLogoSize = Number(localStorage.getItem("crm-logo-size"));
        if (Number.isFinite(savedLogoSize) && savedLogoSize >= 48 && savedLogoSize <= 220)
          setLogoSize(savedLogoSize);
        const savedSidebarVisibility = localStorage.getItem("crm-sidebar-visible");
        if (savedSidebarVisibility !== null) setSidebarVisible(savedSidebarVisibility !== "false");
        const storedAccent = localStorage.getItem("crm-accent-color");
        // Before appearance version 2, "magenta" was stored for everyone and never
        // meant a deliberate choice, so it maps to the original brand.
        const local = resolveAppearance(
          localStorage.getItem("crm-theme-preset"),
          localStorage.getItem("crm-appearance-version") === "2" || storedAccent !== "magenta"
            ? storedAccent
            : CRM_BRAND_ACCENT,
          isCrmAccentId,
        );
        setTheme(local.theme);
        setAccent(local.accent);
        setThemeChoice(local.choice);
        // Nothing is written back to this browser until its saved appearance was read.
        setAppearanceRestored(true);
        const fallbackSidebar = localStorage.getItem("crm-sidebar-appearance");
        if (isCrmSidebarAppearance(fallbackSidebar)) setSidebarAppearance(fallbackSidebar);
      } catch {
        // Browser storage may be disabled; use the in-memory defaults.
      }
      let brandingStage = "session";
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (cancelled) return;
        if (user) {
          // The account's interface-language preference (0114). A
          // missing table (migration not yet applied to this backend)
          // or a missing row simply leaves the browser's choice in
          // place — English when there is none. A choice the user
          // already made in this session is never overwritten.
          try {
            const { data: preference } = await db
              .from("crm_user_preferences")
              .select("ui_language")
              .eq("user_id", user.id)
              .maybeSingle();
            if (!cancelled && preference && !languageTouchedRef.current) {
              const saved = parseUiLanguage(preference.ui_language);
              loadLanguage = saved;
              setLanguage(saved);
              storeUiLanguage(saved);
            }
          } catch {
            // The preference is an enhancement; the shell loads either way.
          }
          brandingStage = "company memberships";
          const { data: memberships, error: membershipError } = await supabase
            .from("crm_company_memberships")
            .select("company_id, role")
            .eq("user_id", user.id);
          if (membershipError) throw membershipError;
          const officeMemberships = (memberships ?? []).filter((item) => item.role === "office");
          const selectedMembership =
            officeMemberships.length === 1
              ? officeMemberships[0]
              : memberships?.length === 1
                ? memberships[0]
                : null;
          if (!selectedMembership?.company_id)
            throw new Error(
              "Choose one company workspace for branding; this account has multiple eligible company memberships.",
            );
          const companyId = selectedMembership.company_id as string;
          setBrandingCompanyId(companyId);
          setBrandingRole(selectedMembership.role as string);
          // The company's slug decides the platform-only surfaces
          // (Website settings / View website). A failed read leaves
          // the slug unknown and those surfaces hidden; it must
          // never break the branding load itself.
          try {
            const { data: companyRow } = await supabase
              .from("crm_companies")
              .select("slug")
              .eq("id", companyId)
              .maybeSingle();
            if (!cancelled) setCompanySlug((companyRow?.slug as string | null | undefined) ?? null);
          } catch {
            // Platform-only surfaces stay hidden for this session.
          }
          brandingStage = "company branding settings";
          const { data, error: loadError } = await supabase
            .from("crm_company_branding")
            .select("logo_path, theme_palette, theme_accent, sidebar_appearance")
            .eq("company_id", companyId)
            .maybeSingle();
          if (loadError) throw loadError;
          if (data) {
            const saved = resolveAppearance(data.theme_palette, data.theme_accent, isCrmAccentId);
            setTheme(saved.theme);
            setAccent(saved.accent);
            setThemeChoice(saved.choice);
            if (isCrmSidebarAppearance(data.sidebar_appearance))
              setSidebarAppearance(data.sidebar_appearance);
            setLogoPath(data.logo_path);
            if (data.logo_path) {
              brandingStage = "company logo signed URL";
              const { data: signedLogo, error: signedUrlError } = await supabase.storage
                .from("crm-company-branding")
                .createSignedUrl(data.logo_path, 60 * 60);
              if (signedUrlError) {
                console.error("[CRM branding] Company logo could not be opened.", signedUrlError);
                if (!cancelled) setBrandingError(uiText(loadLanguage, "logoLoadFailed"));
              } else if (!cancelled) setLogoUrl(signedLogo.signedUrl);
            } else {
              setLogoUrl("");
            }
          }
          if (!cancelled) setBrandingSync("synced");
        }
      } catch (error) {
        console.error(`[CRM branding] Failed during ${brandingStage}.`, error);
        // The account copy is unknown, so nothing is written to it until a reload succeeds.
        if (!cancelled) setBrandingSync("load-failed");
      } finally {
        if (!cancelled) setSidebarPreferencesLoaded(true);
      }
    };
    void loadBranding();
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!sidebarPreferencesLoaded) return;
    try {
      localStorage.setItem("crm-sidebar-visible", String(sidebarVisible));
    } catch {
      // Keep the selected visibility for this session when storage is unavailable.
    }
  }, [sidebarVisible, sidebarPreferencesLoaded]);

  useEffect(() => {
    if (!sidebarPreferencesLoaded) return;
    try {
      localStorage.setItem("crm-sidebar-appearance", sidebarAppearance);
    } catch {
      // Keep the selected appearance for this session when storage is unavailable.
    }
  }, [sidebarAppearance, sidebarPreferencesLoaded]);

  useEffect(() => {
    if (!logoPath) return;
    let cancelled = false;
    const refreshSignedLogoUrl = async () => {
      const { data, error: signedUrlError } = await supabase.storage
        .from("crm-company-branding")
        .createSignedUrl(logoPath, 60 * 60);
      if (!cancelled && !signedUrlError && data?.signedUrl) setLogoUrl(data.signedUrl);
    };
    const interval = window.setInterval(
      () => {
        void refreshSignedLogoUrl();
      },
      45 * 60 * 1000,
    );
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [logoPath]);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove(...CRM_THEME_CLASSNAMES);
    if (theme !== "default") root.classList.add(`crm-theme-${theme}`);
    try {
      if (appearanceRestored) localStorage.setItem("crm-theme-preset", theme);
    } catch {
      // The active theme remains applied to the current session.
    }
  }, [theme, appearanceRestored]);
  useEffect(() => {
    const selected = getCrmAccent(accent);
    const root = document.documentElement;
    if (selected && hasAccentOverride(theme, accent)) {
      root.style.setProperty("--primary", selected.value);
      root.style.setProperty("--primary-glow", selected.value);
      root.style.setProperty("--ring", selected.value);
      root.style.setProperty("--accent", "color-mix(in srgb, " + selected.value + " 13%, white)");
      root.style.setProperty("--accent-foreground", selected.value);
    }
    try {
      if (appearanceRestored) {
        localStorage.setItem("crm-accent-color", accent);
        localStorage.setItem("crm-appearance-version", "2");
      }
    } catch {
      // The accent remains active for this session when storage is unavailable.
    }
    return () => {
      root.style.removeProperty("--primary");
      root.style.removeProperty("--primary-glow");
      root.style.removeProperty("--ring");
      root.style.removeProperty("--accent");
      root.style.removeProperty("--accent-foreground");
    };
  }, [accent, theme, appearanceRestored]);
  useEffect(() => {
    // Only a change made here is written, and only once the account copy was read:
    // a failed load must never be overwritten with this browser's local appearance.
    if (
      !brandingEdits ||
      brandingSync === "loading" ||
      brandingSync === "load-failed" ||
      !brandingCompanyId ||
      !["owner", "admin"].includes(brandingRole ?? "")
    )
      return;
    let cancelled = false;
    void supabase
      .from("crm_company_branding")
      .upsert(
        {
          company_id: brandingCompanyId,
          logo_path: logoPath,
          theme_palette: theme,
          theme_accent: accent,
          sidebar_appearance: sidebarAppearance,
        },
        { onConflict: "company_id" },
      )
      .then(({ error: saveError }) => {
        if (saveError) console.error("[CRM branding] Account save failed.", saveError);
        if (!cancelled) setBrandingSync(saveError ? "save-failed" : "synced");
      });
    return () => {
      cancelled = true;
    };
    // The write is driven by brandingEdits; the values are read as they are at that edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandingEdits]);
  async function uploadCompanyLogo(file: File) {
    setBrandingError("");
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setBrandingError(t("logoFileTypeError"));
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setBrandingError(t("logoSizeError"));
      return;
    }
    setLogoUploading(true);
    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();
      if (authError || !user) throw authError ?? new Error(t("logoSignInRequired"));
      const extension =
        file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const companyId = brandingCompanyId;
      if (!companyId) throw new Error(t("logoWorkspaceLoading"));
      const path = `${companyId}/company-logo.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from("crm-company-branding")
        .upload(path, file, { upsert: true, contentType: file.type, cacheControl: "3600" });
      if (uploadError) throw uploadError;
      setLogoPath(path);
      setBrandingEdits((count) => count + 1);
      const { data: signedLogo, error: signedUrlError } = await supabase.storage
        .from("crm-company-branding")
        .createSignedUrl(path, 60 * 60);
      if (signedUrlError) throw signedUrlError;
      // The signed address changes on every upload, so a replaced logo shows at once.
      setLogoUrl(signedLogo.signedUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : t("logoUploadFailed");
      setBrandingError(
        /bucket not found|bucket does not exist/i.test(message) ? t("logoStorageMissing") : message,
      );
    } finally {
      setLogoUploading(false);
    }
  }
  useEffect(() => {
    document.documentElement.classList.toggle("crm-dark", dark);
    document.documentElement.classList.toggle("dark", dark);
    return () => {
      document.documentElement.classList.remove("crm-dark", "dark");
    };
  }, [dark]);
  async function go(value: string) {
    const id = requireVisibleSection(
      value,
      visibleGroups.flatMap((g) => g.items.map((i) => i.id)),
    );
    setMobile(false);
    setNotifications(false);
    setQuery("");
    if (id) await navigate({ to: "/dashboard/$section", params: { section: id } });
    else await navigate({ to: "/dashboard" });
  }
  // The "Open" action on a "Roof report ready" toast lands on that
  // report's measurement workspace, same as the activity list does.
  useEffect(() => {
    setMeasurementReadyAction((reportId) => {
      setSelectedRoofReportId(reportId);
      void go("measurements");
    });
    return () => setMeasurementReadyAction(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useWebMCP({
    name: "read_crm_navigation",
    description:
      "Read the current CRM section and the available sidebar sections for this signed-in user.",
    inputSchema: readWorkspaceSchema,
    annotations: readAnnotations,
    execute: () =>
      runWebMCPTool(
        "read_crm_navigation",
        () =>
          `Current section: ${section || "dashboard"}. Available sections: ${visibleGroups.flatMap((g) => g.items.map((i) => `${i.id || "(empty string)"}: ${t(i.labelKey)}`)).join("; ")}`,
      ),
  });
  useWebMCP({
    name: "open_crm_section",
    description:
      "Open a CRM section available in the current sidebar. Use read_crm_navigation to obtain an allowed section ID.",
    inputSchema: openSectionSchema,
    execute: ({ section: target }: { section: string }) =>
      runWebMCPTool("open_crm_section", async () => {
        await go(target);
        return "CRM section opened.";
      }),
  });
  const openLead = leads.find((l) => l.id === openId) ?? null;
  const due = (tasks.data ?? []).filter(
    (t) => !t.completed_at && Date.parse(t.due_at) <= Date.now() + 86400000,
  );
  const normalizedQuery = query.trim().toLowerCase();
  const leadResults = normalizedQuery
    ? leads
        .filter((l) =>
          `${l.name} ${l.phone ?? ""} ${l.email ?? ""} ${l.address ?? ""}`
            .toLowerCase()
            .includes(normalizedQuery),
        )
        .slice(0, 5)
        .map((lead) => ({
          key: `lead-${lead.id}`,
          kind: "lead" as const,
          title: lead.name,
          detail: lead.email || lead.phone || lead.address || t("customerRecordFallback"),
          lead,
        }))
    : [];
  const propertyResults = normalizedQuery
    ? (properties.data ?? [])
        .filter((property) => {
          const customer = customers.data?.find((item) => item.id === property.customer_id);
          return `${property.label} ${property.address} ${customer?.name ?? ""}`
            .toLowerCase()
            .includes(normalizedQuery);
        })
        .slice(0, 8)
        .map((property) => ({
          key: `property-${property.id}`,
          kind: "property" as const,
          title: formatMeasurementAddress(property.address),
          detail: `${customers.data?.find((item) => item.id === property.customer_id)?.name ?? t("customerFallback")} · ${t("searchOpenMeasurements")}`,
          property,
        }))
    : [];
  const results = [...propertyResults, ...leadResults].slice(0, 10);
  const current = groups.flatMap((g) => g.items).find((i) => i.id === section);
  const sidebarIsLight = sidebarAppearance === "light" || sidebarAppearance === "steel";
  const sidebarSurface =
    sidebarAppearance === "light"
      ? "border-border bg-card text-foreground"
      : sidebarAppearance === "accent"
        ? "border-transparent bg-primary text-primary-foreground"
        : sidebarAppearance === "charcoal"
          ? "border-transparent bg-slate-900 text-slate-100"
          : sidebarAppearance === "gradient"
            ? "border-transparent bg-gradient-to-b from-slate-900 via-blue-950 to-slate-950 text-white"
            : sidebarAppearance === "steel"
              ? "border-border bg-slate-100 text-slate-800"
              : "border-transparent bg-navy text-navy-foreground";
  const sidebarMutedText = sidebarIsLight ? "text-foreground/80" : "text-white/80";
  const sidebarHover = sidebarIsLight
    ? "hover:bg-muted hover:text-foreground"
    : "hover:bg-white/10 hover:text-white";
  const sidebarActive = sidebarIsLight
    ? "bg-accent text-accent-foreground"
    : "bg-white/15 text-white";
  // The branding sync notice, worded by status in the active
  // language (the English entries are the exact strings
  // brandingSyncNotice in crm-theme.ts has always produced).
  const brandingNotice =
    brandingSync === "load-failed"
      ? t("brandingLoadFailed")
      : brandingSync === "save-failed"
        ? t("brandingSaveFailed")
        : null;
  function navigation(compact: boolean) {
    return (
      <div className="flex h-full flex-col">
        <div
          className={cn(
            "flex shrink-0 items-start border-b px-3 py-3",
            sidebarIsLight ? "border-border" : "border-white/15",
          )}
        >
          <div className="group/logo relative inline-flex max-w-full">
            <Button
              type="button"
              variant="ghost"
              className={cn(
                "h-auto max-w-full justify-start rounded-none bg-transparent p-0 hover:bg-transparent",
                sidebarHover,
              )}
              title={logoUrl ? t("changeLogo") : t("addLogoTitle")}
              aria-label={logoUrl ? t("changeCompanyLogo") : t("addCompanyLogo")}
              disabled={logoUploading || !["owner", "admin"].includes(brandingRole ?? "")}
              onClick={() => logoInputRef.current?.click()}
            >
              {logoUploading ? (
                <LoaderCircle className="size-6 animate-spin" />
              ) : logoUrl ? (
                <img
                  src={logoUrl}
                  alt={t("companyLogoAlt")}
                  style={{
                    width: compact ? Math.min(logoSize, 48) : logoSize,
                    height: compact ? Math.min(logoSize, 48) : logoSize,
                  }}
                  className="max-w-full shrink-0 object-contain"
                />
              ) : (
                <ImagePlus className="size-7" />
              )}
            </Button>
            {!compact && (
              <div
                className="pointer-events-none absolute inset-x-1 bottom-1 z-10 flex translate-y-1 items-center rounded-full bg-black/55 px-2 py-1 opacity-0 shadow-sm backdrop-blur-sm transition-all duration-200 group-hover/logo:pointer-events-auto group-hover/logo:translate-y-0 group-hover/logo:opacity-100 group-focus-within/logo:pointer-events-auto group-focus-within/logo:translate-y-0 group-focus-within/logo:opacity-100"
                onClick={(event) => event.stopPropagation()}
              >
                <input
                  type="range"
                  min={48}
                  max={220}
                  step={4}
                  value={logoSize}
                  aria-label={t("adjustLogoSize")}
                  title={fillUiText(t("logoSizeTitle"), { size: logoSize })}
                  className="h-3 w-full cursor-ew-resize accent-white"
                  onChange={(event) => {
                    const nextSize = Number(event.currentTarget.value);
                    setLogoSize(nextSize);
                    try {
                      localStorage.setItem("crm-logo-size", String(nextSize));
                    } catch {
                      // Keep the selected size for this session if browser storage is unavailable.
                    }
                  }}
                />
              </div>
            )}
          </div>
        </div>
        <nav aria-label={t("crmNavigation")} className="min-h-0 flex-1 overflow-y-auto px-3 py-5">
          {visibleGroups.map((g) => (
            <div key={g.labelKey} className="mb-6">
              {!compact && (
                <p
                  className={cn(
                    "mb-2 px-3 text-[10px] font-bold uppercase",
                    sidebarIsLight ? "text-muted-foreground" : "text-white/55",
                  )}
                >
                  {t(g.labelKey)}
                </p>
              )}
              <div className="grid gap-1">
                {g.items.map((item) => (
                  <Button
                    key={item.id}
                    variant="ghost"
                    asChild
                    title={t(item.labelKey)}
                    className={cn(
                      "h-10 justify-start rounded-md",
                      `${sidebarMutedText} ${sidebarHover}`,
                      item.id === "permitting" &&
                        "ml-6 w-[calc(100%-1.5rem)] border-l border-white/20 pl-3",
                      compact && "justify-center px-0",
                      section === item.id && sidebarActive,
                    )}
                  >
                    <Link
                      {...(item.id
                        ? { to: "/dashboard/$section" as const, params: { section: item.id } }
                        : { to: "/dashboard" as const })}
                      onClick={() => setMobile(false)}
                      aria-label={t(item.labelKey)}
                      aria-current={section === item.id ? "page" : undefined}
                    >
                      <item.icon className="size-[18px] shrink-0" />
                      {!compact && <span className="truncate text-[13px]">{t(item.labelKey)}</span>}
                      {item.id === "chat" && chatsAwaitingReply > 0 && (
                        <span
                          role="status"
                          aria-label={fillUiText(
                            t(chatsAwaitingReply === 1 ? "chatsWaitingOne" : "chatsWaitingMany"),
                            { count: chatsAwaitingReply },
                          )}
                          className={cn(
                            "shrink-0 rounded-full bg-destructive font-bold leading-none text-destructive-foreground",
                            compact ? "size-2 p-0" : "ml-auto px-1.5 py-0.5 text-[10px]",
                          )}
                        >
                          {!compact && chatsAwaitingReply}
                        </span>
                      )}
                    </Link>
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div
          className={cn(
            "border-t p-3",
            sidebarAppearance === "light" ? "border-border" : "border-primary-foreground/15",
          )}
        >
          {platformOwner && (
            <Button
              variant="ghost"
              className={cn("w-full justify-start", sidebarMutedText, sidebarHover)}
              asChild
              title={t("viewWebsite")}
            >
              <Link to="/">
                <ExternalLink className="size-4" />
                {!compact && t("viewWebsite")}
              </Link>
            </Button>
          )}
          <InstallAppButton
            buttonClassName={cn("w-full justify-start", sidebarMutedText, sidebarHover)}
            compact={compact}
          />
          {!compact && (
            <p
              className={cn(
                "px-3 pt-3 text-[10px]",
                sidebarIsLight ? "text-muted-foreground" : "text-white/50",
              )}
            >
              {t("companyWorkspace")}
            </p>
          )}
        </div>
      </div>
    );
  }
  return (
    <CrmContext.Provider
      value={{
        leads,
        language,
        t,
        roofReportRequest,
        clearRoofReportRequest: () => setRoofReportRequest(null),
        selectedRoofReportId,
        openRoofMeasurements: (reportId) => {
          setSelectedRoofReportId(reportId);
          void go("measurements");
        },
        onOpen: (l) => setOpenId(l.id),
        openProposals: (id) => {
          setProposalLeadId(id ?? null);
          setOpenId(null);
          go("proposals");
        },
        proposalLeadId,
        clearProposalLead: () => setProposalLeadId(null),
        pdfStudioRequest,
        openPdfStudio: (doc) => {
          setPdfStudioRequest({ doc });
          setOpenId(null);
          go("pdf-tools");
        },
        clearPdfStudioRequest: () => setPdfStudioRequest(null),
        go,
      }}
    >
      <div className="flex min-h-dvh bg-background text-foreground">
        {sidebarVisible && (
          <aside
            className={cn(
              "sticky top-0 hidden h-dvh shrink-0 border-r transition-colors lg:block",
              sidebarSurface,
              collapsed ? "w-20" : "w-60",
            )}
          >
            {navigation(collapsed)}
          </aside>
        )}
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border bg-card px-4 sm:px-7">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("openMenu")}
              className="lg:hidden"
              onClick={() => setMobile(true)}
            >
              <Menu />
            </Button>
            {sidebarVisible && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={collapsed ? t("expandSidebar") : t("collapseSidebar")}
                title={collapsed ? t("expandSidebar") : t("collapseSidebar")}
                className="hidden lg:flex"
                onClick={() => setCollapsed(!collapsed)}
              >
                {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={sidebarVisible ? t("hideSidebar") : t("showSidebar")}
              title={sidebarVisible ? t("hideSidebar") : t("showSidebar")}
              className="hidden lg:flex"
              onClick={() => setSidebarVisible((visible) => !visible)}
            >
              {sidebarVisible ? <PanelLeftClose /> : <PanelLeftOpen />}
            </Button>
            <div className="hidden items-center gap-2 text-xs text-muted-foreground xl:flex">
              <span>{t("workspaceCrumb")}</span>
              <ChevronRight className="size-3" />
              <span className="text-foreground">
                {current ? t(current.labelKey) : t("navDashboard")}
              </span>
            </div>
            <div className="relative ml-auto w-full max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
              <Input
                className="h-9 border-0 bg-muted pl-9 text-base sm:text-xs"
                aria-label={t("searchAria")}
                placeholder={t("searchPlaceholder")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <div className="absolute inset-x-0 top-11 z-40 max-h-80 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-card">
                  {results.map((result) => (
                    <Button
                      key={result.key}
                      variant="ghost"
                      className="h-auto w-full justify-start py-3 text-left"
                      onClick={() => {
                        if (result.kind === "property") {
                          setRoofReportRequest({
                            propertyId: result.property.id,
                            customerId: result.property.customer_id,
                            address: result.property.address,
                          });
                          setOpenId(null);
                          setSelectedRoofReportId(null);
                          void go("measurements");
                        } else {
                          setOpenId(result.lead.id);
                        }
                        setQuery("");
                      }}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{result.title}</p>
                        <p className="truncate text-xs text-muted-foreground">{result.detail}</p>
                      </div>
                    </Button>
                  ))}
                  {!results.length && (
                    <p className="p-3 text-xs text-muted-foreground">{t("searchNoMatches")}</p>
                  )}
                </div>
              )}
            </div>
            <label
              className="hidden shrink-0 items-center gap-1 rounded-md border border-border bg-background px-1.5 sm:gap-1.5 sm:px-2 md:flex"
              title={t("appearanceTitle")}
            >
              <Palette className="size-4 text-muted-foreground" />
              <span className="sr-only">{t("appearanceAria")}</span>
              <select
                aria-label={t("appearanceAria")}
                value={themeChoice}
                onChange={(event) => {
                  const next = appearanceFromChoice(event.target.value, accent, isCrmAccentId);
                  if (!next) return;
                  setTheme(next.theme);
                  setAccent(next.accent);
                  setThemeChoice(next.choice);
                  setBrandingEdits((count) => count + 1);
                }}
                className="h-8 max-w-28 bg-transparent text-[11px] outline-none sm:max-w-40 sm:text-xs"
              >
                <option value="theme:default">{t("defaultTheme")}</option>
                <option value="theme:executive-berry">Executive Berry</option>
                <option value="theme:modern-enterprise">Modern Enterprise</option>
                <option value="theme:canyon-corporate">Canyon Corporate</option>
                <option value="theme:midnight-teal">Midnight Teal</option>
                <option value="theme:ocean-slate">Ocean Slate</option>
                <option value="theme:royal-indigo">Royal Indigo</option>
                <option value="theme:emerald-ledger">Emerald Ledger</option>
                <option value="theme:copperstone">Copperstone</option>
                <option value="theme:arctic-blue">Arctic Blue</option>
                <option value="theme:graphite-gold">Graphite Gold</option>
                <option value="theme:crimson-executive">Crimson Executive</option>
                <option value="theme:sage-stone">Sage & Stone</option>
                <option value="theme:cobalt-professional">Cobalt Professional</option>
                <option value="theme:plum-luxe">Plum Luxe</option>
                <option value="theme:monochrome-pro">Monochrome Pro</option>
                {CRM_ACCENT_COLORS.map((color) => (
                  <option key={color.id} value={`color:${color.id}`}>
                    {color.label}
                  </option>
                ))}
              </select>
            </label>
            <label
              className="hidden items-center gap-1.5 rounded-md border border-border bg-background px-2 xl:flex"
              title={t("sidebarTitle")}
            >
              <span className="text-[11px] text-muted-foreground">{t("sidebarLabel")}</span>
              <select
                aria-label={t("sidebarAria")}
                value={sidebarAppearance}
                onChange={(event) => {
                  if (!isCrmSidebarAppearance(event.target.value)) return;
                  setSidebarAppearance(event.target.value);
                  setBrandingEdits((count) => count + 1);
                }}
                className="h-8 max-w-20 bg-transparent text-xs outline-none"
              >
                <option value="navy">{t("sidebarNavy")}</option>
                <option value="light">{t("sidebarLight")}</option>
                <option value="accent">{t("sidebarAccent")}</option>
                <option value="charcoal">{t("sidebarCharcoal")}</option>
                <option value="gradient">{t("sidebarGradient")}</option>
                <option value="steel">{t("sidebarSteel")}</option>
              </select>
            </label>
            <label
              className="hidden shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 md:flex"
              title={t("languageTitle")}
            >
              <Languages className="size-4 text-muted-foreground" />
              <span className="sr-only">{t("languageLabel")}</span>
              <select
                aria-label={t("languageLabel")}
                value={language}
                onChange={(event) => changeLanguage(parseUiLanguage(event.target.value))}
                className="h-8 bg-transparent text-xs outline-none"
              >
                <option value="en">English</option>
                <option value="es">Español</option>
              </select>
            </label>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-label={t("uploadLogoAria")}
              disabled={!["owner", "admin"].includes(brandingRole ?? "")}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void uploadCompanyLogo(file);
                event.currentTarget.value = "";
              }}
            />
            <Button
              variant="ghost"
              size="icon"
              className="size-11"
              title={t("refresh")}
              aria-label={t("refresh")}
              disabled={refreshing}
              onClick={() => void runManualRefresh()}
            >
              <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              title={dark ? t("lightMode") : t("darkMode")}
              aria-label={dark ? t("switchToLight") : t("switchToDark")}
              onClick={() => {
                setDark(!dark);
                try {
                  localStorage.setItem("crm-theme", !dark ? "dark" : "light");
                } catch {
                  // Dark mode still changes for the current session.
                }
              }}
            >
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
            <MeasurementActivityButton />
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              title={t("notifications")}
              aria-label={t("notifications")}
              onClick={() => setNotifications(true)}
            >
              <Bell className="size-4" />
              {due.length > 0 && (
                <span className="absolute right-1 top-1 size-1.5 rounded-full bg-destructive" />
              )}
            </Button>
            <Button
              variant="outline"
              size="icon"
              title={fillUiText(t("signOutTitle"), { email })}
              aria-label={t("signOut")}
              onClick={onSignOut}
            >
              <LogOut className="size-4" />
            </Button>
          </header>
          {brandingNotice && (
            <p
              role="alert"
              className="border-b border-border bg-muted px-4 py-2 text-xs font-semibold text-destructive"
            >
              {brandingNotice}
            </p>
          )}
          {brandingError && (
            <p
              role="status"
              className="border-b border-border bg-muted px-4 py-2 text-right text-xs text-destructive"
            >
              {brandingError}
            </p>
          )}
          <TrialBanner />
          <main className="mx-auto max-w-[1600px] p-4 sm:p-7 lg:p-9">
            <PullToRefresh onRefresh={runManualRefresh}>
              {error ? (
                <p role="alert" className="text-destructive">
                  {t("recordsLoadFailed")}
                </p>
              ) : isPending ? (
                <p className="py-20 text-center text-muted-foreground">{t("loadingWorkspace")}</p>
              ) : (
                <PlatformOwnerContext.Provider value={platformOwner}>
                  {children}
                </PlatformOwnerContext.Provider>
              )}
            </PullToRefresh>
          </main>
        </div>
      </div>
      <Sheet open={mobile} onOpenChange={setMobile}>
        <SheetContent side="left" className={cn("w-72 border-0 p-0", sidebarSurface)}>
          <SheetHeader className="sr-only">
            <SheetTitle>{t("companyNavigation")}</SheetTitle>
            <SheetDescription>{t("businessWorkspace")}</SheetDescription>
          </SheetHeader>
          {navigation(false)}
        </SheetContent>
      </Sheet>
      <Dialog open={notifications} onOpenChange={setNotifications}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("notificationCenter")}</DialogTitle>
            <DialogDescription>{t("notificationsDescription")}</DialogDescription>
          </DialogHeader>
          {tasks.error ? (
            <p className="text-destructive">{t("notificationsLoadFailed")}</p>
          ) : due.length ? (
            due.map((t) => (
              <Button
                key={t.id}
                variant="ghost"
                className="h-auto justify-start text-left"
                onClick={() => go("followups")}
              >
                <Clock className="size-4" />
                <div>
                  <p>{t.title}</p>
                  <p className="text-xs text-muted-foreground">{formatWhen(t.due_at)}</p>
                </div>
              </Button>
            ))
          ) : (
            <p className="py-5 text-sm text-muted-foreground">{t("notificationsEmpty")}</p>
          )}
        </DialogContent>
      </Dialog>
      <LeadSheet
        lead={openLead}
        onClose={() => setOpenId(null)}
        onOpenChat={() => {
          setOpenId(null);
          go("chat");
        }}
        onOpenProposals={(id) => {
          setProposalLeadId(id);
          setOpenId(null);
          go("proposals");
        }}
      />
    </CrmContext.Provider>
  );
}

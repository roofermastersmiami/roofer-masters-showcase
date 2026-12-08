import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ArrowRight,
  Receipt,
  HardHat,
  Users,
  Clock,
  Wallet,
  CalendarDays,
  SlidersHorizontal,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
} from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dashboardLedger, stageOf } from "@/lib/crm-foundation";
import { money } from "@/lib/crm-schema";
import { getStripeEnvironment } from "@/lib/stripe";
import {
  invoicesQuery,
  paymentsQuery,
  jobsQuery,
  tasksQuery,
  estimatesQuery,
  allSharesQuery,
} from "./operations-data";
import { activityQuery } from "./foundation-data";
import { formatAddressesInText } from "@/lib/roof-address-display";
import { ProcessOverview } from "./ProcessOverview";
import { Choice } from "./CrmControls";
import { useCrm } from "./CrmContext";
import { fillUiText, type UiStringKey } from "@/lib/ui-language";
import { formatWhen } from "./data";
import { CRM_ALL_THEME_COLORS } from "@/lib/crm-accent";
import { supabase } from "@/integrations/supabase/client";
import {
  LEGACY_DASHBOARD_LAYOUT_KEY,
  dashboardLayoutKey,
  moveItem,
  moveVisibleBy,
  restoreOrder,
} from "@/lib/dashboard-layout";
import { ReorderGroup, ReorderHandle, ReorderItem } from "./Reorderable";
const DASHBOARD_CARD_LABELS = [
  "Payments received",
  "Outstanding balance",
  "Active projects",
  "New leads",
];
const dateValue = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
type DashboardPanelId = "revenue" | "sales" | "tasks" | "inspections" | "activity";
const DASHBOARD_PANEL_IDS: DashboardPanelId[] = [
  "revenue",
  "sales",
  "tasks",
  "inspections",
  "activity",
];
export function CrmOverview() {
  const { leads, go, onOpen, t, language } = useCrm();
  // The English card/panel labels are layout-storage keys (saved in
  // the browser layout) — they never change; only their rendering
  // goes through the UI string table (WS5).
  const cardLabel = (label: string) =>
    label === "Payments received"
      ? t("ovCardPayments")
      : label === "Outstanding balance"
        ? t("ovCardOutstanding")
        : label === "Active projects"
          ? t("ovCardActiveProjects")
          : label === "New leads"
            ? t("ovCardNewLeads")
            : label;
  const panelLabel = (id: DashboardPanelId) =>
    t(
      (
        {
          revenue: "ovPanelRevenue",
          sales: "ovPanelSales",
          tasks: "ovPanelTasks",
          inspections: "ovPanelInspections",
          activity: "ovPanelActivity",
        } as Record<DashboardPanelId, UiStringKey>
      )[id],
    );
  const invoices = useQuery(invoicesQuery),
    payments = useQuery(paymentsQuery),
    jobs = useQuery(jobsQuery),
    tasks = useQuery(tasksQuery),
    estimates = useQuery(estimatesQuery),
    shares = useQuery(allSharesQuery),
    activity = useQuery(activityQuery);
  const [customize, setCustomize] = useState(false),
    [accent, setAccent] = useState("#2563eb"),
    [density, setDensity] = useState<"comfortable" | "compact">("comfortable"),
    [cardStyle, setCardStyle] = useState<"outlined" | "soft" | "elevated">("outlined"),
    [cardOrder, setCardOrder] = useState([
      "Payments received",
      "Outstanding balance",
      "Active projects",
      "New leads",
    ]),
    [hiddenCards, setHiddenCards] = useState<string[]>([]),
    [hiddenPanels, setHiddenPanels] = useState<string[]>([]),
    [panelOrder, setPanelOrder] = useState<DashboardPanelId[]>(DASHBOARD_PANEL_IDS),
    [layoutKey, setLayoutKey] = useState(LEGACY_DASHBOARD_LAYOUT_KEY),
    [preferencesLoaded, setPreferencesLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      // Each account keeps its own layout; a layout saved before accounts had
      // separate layouts is used once as the starting point.
      let key = LEGACY_DASHBOARD_LAYOUT_KEY;
      try {
        const { data } = await supabase.auth.getSession();
        key = dashboardLayoutKey(data.session?.user.id);
      } catch {
        // Without a readable session the shared device layout is used.
      }
      if (cancelled) return;
      restore(key);
      setLayoutKey(key);
      setPreferencesLoaded(true);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);
  function restore(key: string) {
    try {
      const saved = JSON.parse(
        localStorage.getItem(key) ?? localStorage.getItem(LEGACY_DASHBOARD_LAYOUT_KEY) ?? "{}",
      );
      if (typeof saved.accent === "string" && /^#[0-9a-f]{6}$/i.test(saved.accent))
        setAccent(saved.accent);
      if (saved.density === "compact" || saved.density === "comfortable") setDensity(saved.density);
      if (
        saved.cardStyle === "outlined" ||
        saved.cardStyle === "soft" ||
        saved.cardStyle === "elevated"
      )
        setCardStyle(saved.cardStyle);
      const allowedCards = DASHBOARD_CARD_LABELS;
      const allowedPanels = DASHBOARD_PANEL_IDS;
      setCardOrder(restoreOrder(saved.cardOrder, allowedCards));
      setPanelOrder(restoreOrder(saved.panelOrder, allowedPanels));
      if (Array.isArray(saved.hiddenPanels)) {
        setHiddenPanels(
          saved.hiddenPanels.filter(
            (item: unknown): item is string =>
              typeof item === "string" && allowedPanels.includes(item as DashboardPanelId),
          ),
        );
      }
      if (Array.isArray(saved.hiddenCards)) {
        setHiddenCards(
          saved.hiddenCards.filter(
            (item: unknown): item is string =>
              typeof item === "string" && allowedCards.includes(item),
          ),
        );
      }
    } catch {
      /* Keep defaults if saved preferences are unavailable. */
    }
  }
  useEffect(() => {
    if (preferencesLoaded) {
      try {
        localStorage.setItem(
          layoutKey,
          JSON.stringify({
            accent,
            density,
            cardStyle,
            cardOrder,
            hiddenCards,
            hiddenPanels,
            panelOrder,
          }),
        );
      } catch {
        // Storage can be disabled or full; dashboard customization still works for this session.
      }
    }
  }, [
    accent,
    density,
    cardStyle,
    cardOrder,
    hiddenCards,
    hiddenPanels,
    panelOrder,
    layoutKey,
    preferencesLoaded,
  ]);
  const [period, setPeriod] = useState("month"),
    [fromDate, setFromDate] = useState(
      dateValue(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
    ),
    [toDate, setToDate] = useState(dateValue(new Date()));
  const now = new Date();
  const year = now.getFullYear();
  let from = new Date(year, now.getMonth(), 1).getTime();
  let to = now.getTime();
  if (period === "today") from = new Date(year, now.getMonth(), now.getDate()).getTime();
  if (period === "week")
    from = new Date(year, now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)).getTime();
  if (period === "year") from = new Date(year, 0, 1).getTime();
  if (period === "custom") {
    from = new Date(`${fromDate}T00:00:00`).getTime();
    to = new Date(`${toDate}T23:59:59.999`).getTime();
  }
  let env = "";
  try {
    env = getStripeEnvironment();
  } catch {
    env = "unavailable";
  }
  const unavailable = !!(
    invoices.error ||
    payments.error ||
    jobs.error ||
    tasks.error ||
    estimates.error ||
    shares.error
  );
  const loading = invoices.isPending || payments.isPending || jobs.isPending;
  const ledger = dashboardLedger(invoices.data ?? [], payments.data ?? [], env, from, to);
  const validRange = Number.isFinite(from) && Number.isFinite(to) && from <= to;
  const yearLedger = dashboardLedger(
    invoices.data ?? [],
    payments.data ?? [],
    env,
    new Date(year, 0, 1).getTime(),
    now.getTime(),
  );
  const monthLedger = dashboardLedger(
    invoices.data ?? [],
    payments.data ?? [],
    env,
    new Date(year, now.getMonth(), 1).getTime(),
    now.getTime(),
  );
  const chart = Array.from({ length: 12 }, (_, m) => {
    const start = new Date(year, m, 1).getTime(),
      end = new Date(year, m + 1, 1).getTime() - 1;
    return {
      month: new Date(year, m, 1).toLocaleDateString(language === "es" ? "es" : "en-US", {
        month: "short",
      }),
      revenue:
        dashboardLedger(invoices.data ?? [], payments.data ?? [], env, start, end).collected / 100,
    };
  });
  const selectedLeads = leads.filter(
    (l) => Date.parse(l.created_at) >= from && Date.parse(l.created_at) <= to,
  );
  const converted = selectedLeads.filter((l) =>
    [
      "approved",
      "contract_signed",
      "project_scheduled",
      "in_progress",
      "completed",
      "paid",
    ].includes(stageOf(l)),
  );
  const activeJobs = (jobs.data ?? []).filter((j) => j.status !== "completed");
  const upcoming = (jobs.data ?? [])
    .filter((j) => j.inspection_at && Date.parse(j.inspection_at) >= Date.now())
    .sort((a, b) => Date.parse(a.inspection_at ?? "") - Date.parse(b.inspection_at ?? ""));
  const due = (tasks.data ?? [])
    .filter((t) => !t.completed_at)
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
  const signed = new Set((shares.data ?? []).filter((s) => s.signed_at).map((s) => s.proposal_id));
  const value = (n: number) =>
    loading ? "…" : unavailable || !validRange ? t("ovUnavailable") : money(n);
  // Counts follow the same honesty rule as the money values: while the
  // source query is still loading show "…", and when any record set
  // failed to load say so instead of printing a confident 0.
  const count = (n: number, pending: boolean) =>
    pending ? "…" : unavailable ? t("ovUnavailable") : String(n);
  const metricCards = [
    {
      label: "Payments received",
      value: value(ledger.collected),
      icon: Wallet,
      section: "invoices",
      note: t("ovNoteSelectedPeriod"),
    },
    {
      label: "Outstanding balance",
      value: value(ledger.outstanding),
      icon: Receipt,
      section: "invoices",
      note: t("ovNoteAllInvoices"),
    },
    {
      label: "Active projects",
      value: jobs.isPending ? "…" : jobs.error ? t("ovUnavailable") : String(activeJobs.length),
      icon: HardHat,
      section: "jobs",
      note: fillUiText(t("ovNoteCompleted"), {
        count: jobs.data?.filter((j) => j.status === "completed").length ?? 0,
      }),
    },
    {
      label: "New leads",
      value: String(selectedLeads.length),
      icon: Users,
      section: "pipeline",
      note: fillUiText(t("ovNoteConversion"), {
        percent: selectedLeads.length
          ? Math.round((converted.length / selectedLeads.length) * 100)
          : 0,
      }),
    },
  ].sort((a, b) => {
    const ai = cardOrder.indexOf(a.label),
      bi = cardOrder.indexOf(b.label);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  const movePanelBy = (id: DashboardPanelId, offset: -1 | 1) =>
    setPanelOrder((current) =>
      moveVisibleBy(current, hiddenPanels as DashboardPanelId[], id, offset),
    );
  const panelControls = (id: DashboardPanelId) => {
    const visible = panelOrder.filter((item) => !hiddenPanels.includes(item));
    const index = visible.indexOf(id);
    return (
      <span
        className="inline-flex shrink-0 items-center gap-0.5"
        aria-label={fillUiText(t("ovReorderPanel"), { id })}
      >
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={fillUiText(t("ovMovePanelEarlier"), { id })}
          title={fillUiText(t("ovMovePanelEarlier"), { id })}
          disabled={index <= 0}
          onClick={() => movePanelBy(id, -1)}
        >
          <ArrowUp className="size-3.5" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={fillUiText(t("ovMovePanelLater"), { id })}
          title={fillUiText(t("ovMovePanelLater"), { id })}
          disabled={index < 0 || index >= visible.length - 1}
          onClick={() => movePanelBy(id, 1)}
        >
          <ArrowDown className="size-3.5" />
        </Button>
        <ReorderHandle />
      </span>
    );
  };
  const moveCardBy = (label: string, offset: -1 | 1) =>
    setCardOrder((current) => moveVisibleBy(current, hiddenCards, label, offset));
  return (
    <div>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
            {t("ovEyebrow")}
          </p>
          <h1 className="text-3xl font-bold text-foreground">{t("ovTitle")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {now.toLocaleDateString(language === "es" ? "es" : "en-US", {
              weekday: "long",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Button
            variant="outline"
            onClick={() => setCustomize((open) => !open)}
            aria-expanded={customize}
          >
            <SlidersHorizontal className="mr-2 size-4" /> {t("ovCustomize")}
          </Button>
          <div className="w-44">
            <Choice
              label={t("ovPeriodLabel")}
              value={period}
              onChange={setPeriod}
              options={[
                { value: "today", label: t("ovPeriodToday") },
                { value: "week", label: t("ovPeriodWeek") },
                { value: "month", label: t("ovPeriodMonth") },
                { value: "year", label: t("ovPeriodYear") },
                { value: "custom", label: t("ovPeriodCustom") },
              ]}
            />
          </div>
        </div>
      </div>
      <ProcessOverview />
      {customize && (
        <section
          className="mb-6 rounded-xl border border-border bg-card p-5"
          aria-label={t("ovCustomizeAria")}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">{t("ovCustomizeTitle")}</h2>
              <p className="text-sm text-muted-foreground">{t("ovCustomizeHelp")}</p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setAccent("#2563eb");
                setDensity("comfortable");
                setCardStyle("outlined");
                setCardOrder(DASHBOARD_CARD_LABELS);
                setHiddenCards([]);
                setHiddenPanels([]);
                setPanelOrder(DASHBOARD_PANEL_IDS);
              }}
            >
              {t("ovResetLayout")}
            </Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-5">
            <div>
              <p className="mb-2 text-xs font-semibold text-muted-foreground">
                {t("ovCardAccent")}
              </p>
              <div className="flex max-w-2xl flex-wrap gap-2">
                {CRM_ALL_THEME_COLORS.map((color) => (
                  <button
                    key={color.id}
                    type="button"
                    aria-label={fillUiText(t("ovApplyAccent"), { name: color.label })}
                    title={color.label}
                    aria-pressed={accent.toLowerCase() === color.value.toLowerCase()}
                    onClick={() => setAccent(color.value)}
                    className="size-8 rounded-full border-2 border-background transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{
                      backgroundColor: color.value,
                      outline:
                        accent.toLowerCase() === color.value.toLowerCase()
                          ? `2px solid ${color.value}`
                          : "none",
                    }}
                  />
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold text-muted-foreground">
                {t("ovShowHideCards")}
              </p>
              <div className="flex flex-wrap gap-2">
                {["Payments received", "Outstanding balance", "Active projects", "New leads"].map(
                  (label) => (
                    <Button
                      key={label}
                      size="sm"
                      variant={hiddenCards.includes(label) ? "outline" : "secondary"}
                      onClick={() =>
                        setHiddenCards((current) =>
                          current.includes(label)
                            ? current.filter((item) => item !== label)
                            : [...current, label],
                        )
                      }
                    >
                      {hiddenCards.includes(label) ? (
                        <EyeOff className="mr-1 size-3" />
                      ) : (
                        <Eye className="mr-1 size-3" />
                      )}
                      {cardLabel(label)}
                    </Button>
                  ),
                )}
              </div>
            </div>
            <div className="min-w-full">
              <p className="mb-2 text-xs font-semibold text-muted-foreground">
                {t("ovPanelsHeading")}
              </p>
              <div className="flex flex-wrap gap-2">
                {(
                  ["revenue", "sales", "tasks", "inspections", "activity"] as DashboardPanelId[]
                ).map((id) => (
                  <Button
                    key={id}
                    size="sm"
                    variant={hiddenPanels.includes(id) ? "outline" : "secondary"}
                    onClick={() =>
                      setHiddenPanels((current) =>
                        current.includes(id)
                          ? current.filter((item) => item !== id)
                          : [...current, id],
                      )
                    }
                  >
                    {hiddenPanels.includes(id) ? (
                      <EyeOff className="mr-1 size-3" />
                    ) : (
                      <Eye className="mr-1 size-3" />
                    )}
                    {panelLabel(id)}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold text-muted-foreground">
                {t("ovCardSpacing")}
              </p>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={density === "comfortable" ? "default" : "outline"}
                  onClick={() => setDensity("comfortable")}
                >
                  {t("ovComfortable")}
                </Button>
                <Button
                  size="sm"
                  variant={density === "compact" ? "default" : "outline"}
                  onClick={() => setDensity("compact")}
                >
                  {t("ovCompact")}
                </Button>
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold text-muted-foreground">{t("ovCardStyle")}</p>
              <div className="flex flex-wrap gap-2">
                {(["outlined", "soft", "elevated"] as const).map((style) => (
                  <Button
                    key={style}
                    size="sm"
                    variant={cardStyle === style ? "default" : "outline"}
                    onClick={() => setCardStyle(style)}
                  >
                    {t(
                      style === "outlined"
                        ? "ovStyleOutlined"
                        : style === "soft"
                          ? "ovStyleSoft"
                          : "ovStyleElevated",
                    )}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
      {period === "custom" && (
        <div className="mb-5 flex flex-wrap gap-3">
          <label className="text-sm">
            {t("ovFrom")}
            <Input
              aria-label={t("ovReportFrom")}
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </label>
          <label className="text-sm">
            {t("ovTo")}
            <Input
              aria-label={t("ovReportTo")}
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </label>
        </div>
      )}
      {(!validRange || unavailable) && (
        <p
          role="alert"
          className="mb-5 border-l-2 border-destructive pl-3 text-sm text-destructive"
        >
          {!validRange ? t("ovInvalidRange") : t("ovRecordsFailed")}
        </p>
      )}
      <ReorderGroup
        id="crm-dashboard-cards"
        onMove={(from, to) => setCardOrder((current) => moveItem(current, from, to))}
      >
        <div
          className={`grid ${density === "compact" ? "gap-2" : "gap-4"} sm:grid-cols-2 xl:grid-cols-4`}
        >
          {metricCards.filter((card) => !hiddenCards.includes(card.label)).length === 0 ? (
            <div className="col-span-full rounded-lg border border-dashed border-border p-8 text-center">
              <p className="font-semibold text-foreground">{t("ovCardsHiddenTitle")}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t("ovCardsHiddenBody")}</p>
              <Button className="mt-4" variant="outline" onClick={() => setHiddenCards([])}>
                <Eye className="mr-2 size-4" /> {t("ovShowAllCards")}
              </Button>
            </div>
          ) : (
            metricCards
              .filter((card) => !hiddenCards.includes(card.label))
              .map((card) => (
                <ReorderItem
                  as="article"
                  id={card.label}
                  label={fillUiText(t("ovCardItemLabel"), { label: cardLabel(card.label) })}
                  key={card.label}
                  role="group"
                  aria-label={fillUiText(t("ovCardAria"), { label: cardLabel(card.label) })}
                  aria-roledescription="reorderable dashboard card"
                  className={`rounded-lg ${cardStyle === "outlined" ? "border border-border bg-card" : cardStyle === "soft" ? "border border-transparent bg-muted/70" : "border border-border bg-card shadow-lg"} ${density === "compact" ? "p-3" : "p-5"}`}
                  style={{ borderTop: `3px solid ${accent}` }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-muted-foreground">
                      {cardLabel(card.label)}
                    </span>
                    <span className="flex items-center gap-1">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={fillUiText(t("ovMoveCardEarlier"), {
                          label: cardLabel(card.label),
                        })}
                        title={fillUiText(t("ovMoveCardEarlier"), {
                          label: cardLabel(card.label),
                        })}
                        disabled={
                          metricCards
                            .filter((item) => !hiddenCards.includes(item.label))
                            .findIndex((item) => item.label === card.label) === 0
                        }
                        onClick={() => moveCardBy(card.label, -1)}
                      >
                        <ArrowUp className="size-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={fillUiText(t("ovMoveCardLater"), {
                          label: cardLabel(card.label),
                        })}
                        title={fillUiText(t("ovMoveCardLater"), {
                          label: cardLabel(card.label),
                        })}
                        disabled={
                          metricCards
                            .filter((item) => !hiddenCards.includes(item.label))
                            .findIndex((item) => item.label === card.label) ===
                          metricCards.filter((item) => !hiddenCards.includes(item.label)).length - 1
                        }
                        onClick={() => moveCardBy(card.label, 1)}
                      >
                        <ArrowDown className="size-3.5" />
                      </Button>
                      <ReorderHandle />
                      <card.icon className="size-5" style={{ color: accent }} />
                    </span>
                  </div>
                  <p className="mt-4 break-words text-3xl font-bold">{card.value}</p>
                  <div className="mt-4 flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">{card.note}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      title={fillUiText(t("ovViewCard"), {
                        label: cardLabel(card.label).toLowerCase(),
                      })}
                      aria-label={fillUiText(t("ovViewCard"), {
                        label: cardLabel(card.label).toLowerCase(),
                      })}
                      onClick={() => go(card.section)}
                    >
                      <ArrowUpRight className="size-4" />
                    </Button>
                  </div>
                </ReorderItem>
              ))
          )}
        </div>
      </ReorderGroup>
      {DASHBOARD_PANEL_IDS.some((id) => !hiddenPanels.includes(id)) && (
        <ReorderGroup
          id="crm-dashboard-panels"
          onMove={(from, to) =>
            setPanelOrder((current) =>
              moveItem(current, from as DashboardPanelId, to as DashboardPanelId),
            )
          }
        >
          <div className="mt-8 grid grid-cols-1 gap-8 border-b border-border pb-8 md:grid-cols-2 xl:grid-cols-6">
            {!hiddenPanels.includes("revenue") && (
              <ReorderItem
                as="div"
                id="revenue"
                label={fillUiText(t("ovSectionItemLabel"), { label: panelLabel("revenue") })}
                style={{ order: panelOrder.indexOf("revenue") }}
                className={"min-w-0 xl:col-span-4"}
              >
                <div className="mb-6 flex items-center justify-between">
                  <div>
                    <h2 className="text-xl font-bold">{t("ovRevenueTitle")}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {year} · {env === "sandbox" ? t("ovTestPayments") : t("ovRecordedPayments")}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <p className="text-xl font-bold">{value(yearLedger.collected)}</p>
                    {panelControls("revenue")}
                  </div>
                </div>
                <div className="h-64 w-full min-w-0">
                  {!unavailable ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chart} margin={{ top: 10, right: 5, left: 0, bottom: 0 }}>
                        <CartesianGrid vertical={false} stroke="var(--border)" />
                        <XAxis
                          dataKey="month"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                          tickFormatter={(n) => `$${n >= 1000 ? `${n / 1000}k` : n}`}
                        />
                        <Tooltip
                          formatter={(v) => money(Number(v) * 100)}
                          contentStyle={{
                            background: "var(--popover)",
                            borderColor: "var(--border)",
                            color: "var(--foreground)",
                            borderRadius: 8,
                          }}
                          cursor={{ fill: "var(--muted)" }}
                        />
                        <Bar
                          dataKey="revenue"
                          name={t("ovCollected")}
                          fill="var(--primary)"
                          radius={[4, 4, 0, 0]}
                          maxBarSize={28}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="py-20 text-center text-muted-foreground">
                      {t("ovRevenueUnavailable")}
                    </p>
                  )}
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  {ledger.received.length ? t("ovReceiptsOnly") : t("ovNoPayments")}
                </p>
              </ReorderItem>
            )}
            {!hiddenPanels.includes("sales") && (
              <ReorderItem
                as="div"
                id="sales"
                label={fillUiText(t("ovSectionItemLabel"), { label: panelLabel("sales") })}
                style={{ order: panelOrder.indexOf("sales") }}
                className={
                  "border-t border-border pt-6 xl:col-span-2 xl:border-l xl:border-t-0 xl:pl-8 xl:pt-0 "
                }
              >
                <div className="mb-5 flex items-center justify-between">
                  <h2 className="text-xl font-bold">{t("ovSalesTitle")}</h2>
                  {panelControls("sales")}
                </div>
                <dl className="grid gap-5">
                  {[
                    [t("ovThisMonthCollected"), value(monthLedger.collected)],
                    [t("ovIssuedSales"), value(ledger.sales)],
                    [t("ovSignedProposals"), count(signed.size, shares.isPending)],
                    [
                      t("ovSavedEstimates"),
                      count(estimates.data?.length ?? 0, estimates.isPending),
                    ],
                    [t("ovUnfinishedFollowups"), count(due.length, tasks.isPending)],
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      className="flex justify-between gap-3 border-b border-border pb-3 text-sm"
                    >
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="font-bold">{v}</dd>
                    </div>
                  ))}
                </dl>
                <Button variant="outline" className="mt-5 w-full" onClick={() => go("sales")}>
                  {t("ovSalesReport")} <ArrowRight />
                </Button>
              </ReorderItem>
            )}

            {!hiddenPanels.includes("tasks") && (
              <ReorderItem
                as="section"
                id="tasks"
                label={fillUiText(t("ovSectionItemLabel"), { label: panelLabel("tasks") })}
                style={{ order: panelOrder.indexOf("tasks") }}
                className={"xl:col-span-2"}
              >
                <div className="mb-5 flex items-center justify-between">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="flex items-center gap-2 text-lg font-bold">
                      <Clock className="size-4 text-primary" /> {t("ovTasksTitle")}
                    </h2>
                    {panelControls("tasks")}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    title={t("ovViewFollowups")}
                    aria-label={t("ovViewFollowups")}
                    onClick={() => go("followups")}
                  >
                    <ArrowRight className="size-4" />
                  </Button>
                </div>
                {due.slice(0, 5).map((t) => (
                  <div key={t.id} className="border-b border-border py-3">
                    <p className="text-sm font-semibold">{t.title}</p>
                    <p
                      className={`mt-1 text-xs ${Date.parse(t.due_at) < Date.now() ? "text-destructive" : "text-muted-foreground"}`}
                    >
                      {formatWhen(t.due_at)}
                    </p>
                  </div>
                ))}
                {!due.length && (
                  <p className="text-sm text-muted-foreground">{t("ovNoPendingTasks")}</p>
                )}
              </ReorderItem>
            )}
            {!hiddenPanels.includes("inspections") && (
              <ReorderItem
                as="section"
                id="inspections"
                label={fillUiText(t("ovSectionItemLabel"), { label: panelLabel("inspections") })}
                style={{ order: panelOrder.indexOf("inspections") }}
                className={"xl:col-span-2"}
              >
                <div className="mb-5 flex items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-lg font-bold">
                    <CalendarDays className="size-4 text-primary" /> {t("ovInspectionsTitle")}
                  </h2>
                  {panelControls("inspections")}
                </div>
                {upcoming.slice(0, 5).map((j) => (
                  <Button
                    key={j.id}
                    variant="ghost"
                    className="h-auto w-full items-start justify-start border-b border-border py-3 text-left"
                    onClick={() => go("jobs")}
                  >
                    <div>
                      <p className="text-sm font-semibold">{j.title}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {formatWhen(j.inspection_at ?? "")}
                      </p>
                    </div>
                  </Button>
                ))}
                {!upcoming.length && (
                  <p className="text-sm text-muted-foreground">{t("ovNoInspections")}</p>
                )}
              </ReorderItem>
            )}
            {!hiddenPanels.includes("activity") && (
              <ReorderItem
                as="section"
                id="activity"
                label={fillUiText(t("ovSectionItemLabel"), { label: panelLabel("activity") })}
                style={{ order: panelOrder.indexOf("activity") }}
                className={"xl:col-span-2"}
              >
                <div className="mb-5 flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold">{t("ovActivityTitle")}</h2>
                  {panelControls("activity")}
                </div>
                {activity.data?.slice(0, 5).map((a) => {
                  const lead = leads.find((l) => l.id === a.lead_id);
                  const body = (
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">
                        {formatAddressesInText(a.body)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {formatWhen(a.created_at)}
                      </p>
                    </div>
                  );
                  // Activity whose lead no longer resolves is history,
                  // not a button: render it as plain text so a row that
                  // does nothing doesn't look tappable.
                  if (!lead)
                    return (
                      <div key={a.id} className="border-b border-border py-3">
                        {body}
                      </div>
                    );
                  return (
                    <Button
                      key={a.id}
                      variant="ghost"
                      className="h-auto w-full justify-start border-b border-border py-3 text-left"
                      onClick={() => onOpen(lead)}
                    >
                      {body}
                    </Button>
                  );
                })}
                {!activity.data?.length && (
                  <p className="text-sm text-muted-foreground">{t("ovNoActivity")}</p>
                )}
              </ReorderItem>
            )}
          </div>
        </ReorderGroup>
      )}
    </div>
  );
}

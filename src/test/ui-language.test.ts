import { describe, expect, it } from "vitest";
import {
  UI_STRINGS,
  fillUiText,
  jobStatusLabel,
  leadSourceLabel,
  leadStatusLabel,
  parseUiLanguage,
  pipelineLabel,
  readStoredUiLanguage,
  storeUiLanguage,
  uiText,
} from "@/lib/ui-language";
import { JOB_STATUSES, PIPELINE_STAGES } from "@/lib/crm-foundation";
import { LEAD_SOURCES, LEAD_STATUSES } from "@/lib/lead-schema";
import {
  AUTOMATION_LABELS,
  PROCESS_STAGE_DEFS,
  automationLabel,
  buildProcessStages,
  type ProcessData,
} from "@/lib/process-stages";
import { REVIEW_REQUEST_BANNED_PATTERNS } from "@/lib/review-request";

const SPANISH_BANNED_PATTERNS: readonly RegExp[] = [
  /\bgratis\b/i,
  /inspecci[oó]n gratuita/i,
  /estimado gratuito/i,
  /presupuesto gratuito/i,
  /licencia/i,
  /asegurado/i,
  /a[ñn]os de experiencia/i,
];

/** Spanish renderings that are legitimately identical to the English
 * (language names are shown in their own language on the toggle). */
const IDENTICAL_BY_DESIGN = new Set<string>([]);

describe("UI language table (WS5)", () => {
  it("has exactly the same keys in Spanish as in English, none blank", () => {
    const enKeys = Object.keys(UI_STRINGS.en).sort();
    const esKeys = Object.keys(UI_STRINGS.es).sort();
    expect(esKeys).toEqual(enKeys);
    for (const language of ["en", "es"] as const) {
      for (const [key, value] of Object.entries(UI_STRINGS[language])) {
        expect(value.trim(), `${language}.${key}`).not.toBe("");
        // A raw key can never be what renders: values are sentences,
        // never the camelCase key itself.
        expect(value, `${language}.${key}`).not.toBe(key);
      }
    }
  });

  it("actually translates: Spanish differs from English except by design", () => {
    for (const key of Object.keys(UI_STRINGS.en) as (keyof typeof UI_STRINGS.en)[]) {
      if (IDENTICAL_BY_DESIGN.has(key)) continue;
      expect(UI_STRINGS.es[key], key).not.toBe(UI_STRINGS.en[key]);
    }
  });

  it("carries no banned claim in either language", () => {
    for (const text of Object.values(UI_STRINGS.es)) {
      for (const pattern of [...REVIEW_REQUEST_BANNED_PATTERNS, ...SPANISH_BANNED_PATTERNS]) {
        expect(pattern.test(text), `${pattern} in "${text}"`).toBe(false);
      }
    }
    for (const text of Object.values(UI_STRINGS.en)) {
      for (const pattern of REVIEW_REQUEST_BANNED_PATTERNS) {
        expect(pattern.test(text), `${pattern} in "${text}"`).toBe(false);
      }
    }
  });

  it("pins the historic English strings byte-for-byte", () => {
    // English output is the product's existing behavior; these
    // literals are what the shell has always printed.
    expect(uiText("en", "navDashboard")).toBe("Dashboard");
    expect(uiText("en", "navLeads")).toBe("Leads");
    expect(uiText("en", "navBilling")).toBe("Plan & billing");
    expect(uiText("en", "searchPlaceholder")).toBe("Search customers…");
    expect(uiText("en", "loadingWorkspace")).toBe("Loading your workspace…");
    expect(uiText("en", "pipelineTitle")).toBe("Pipeline");
    expect(uiText("en", "dropLeadsHere")).toBe("Drop leads here");
    expect(uiText("en", "ovTitle")).toBe("Your business at a glance");
    expect(uiText("en", "ovUnavailable")).toBe("Unavailable");
    expect(uiText("en", "signOut")).toBe("Sign out");
    expect(uiText("en", "refreshedToast")).toBe("Refreshed — everything is up to date.");
  });

  it("labels the day sheet tab plainly — it is a sheet you read, not one you create", () => {
    expect(uiText("en", "navDaySheet")).toBe("Day Sheet");
    expect(uiText("es", "navDaySheet")).toBe("Hoja del día");
  });

  it("parses only the exact value 'es' as Spanish", () => {
    expect(parseUiLanguage("es")).toBe("es");
    expect(parseUiLanguage("en")).toBe("en");
    expect(parseUiLanguage(null)).toBe("en");
    expect(parseUiLanguage(undefined)).toBe("en");
    expect(parseUiLanguage("ES")).toBe("en");
    expect(parseUiLanguage("spanish")).toBe("en");
    expect(parseUiLanguage(7)).toBe("en");
  });

  it("fills placeholders and leaves unknown tokens untouched", () => {
    expect(fillUiText(uiText("en", "chatsWaitingOne"), { count: 1 })).toBe(
      "1 chat conversation waiting for a reply",
    );
    expect(fillUiText(uiText("es", "chatsWaitingMany"), { count: 3 })).toBe(
      "3 conversaciones de chat en espera de respuesta",
    );
    expect(fillUiText("{count} of {total}", { count: 2 })).toBe("2 of {total}");
  });

  it("round-trips the browser mirror and defaults to English", () => {
    storeUiLanguage("es");
    expect(readStoredUiLanguage()).toBe("es");
    storeUiLanguage("en");
    expect(readStoredUiLanguage()).toBe("en");
  });
});

describe("shared vocabularies in Spanish (WS5)", () => {
  it("labels every pipeline stage, differing from English", () => {
    for (const stage of PIPELINE_STAGES) {
      const es = pipelineLabel(stage, "es");
      expect(es.trim(), stage).not.toBe("");
      expect(es, stage).not.toBe(pipelineLabel(stage, "en"));
    }
    expect(pipelineLabel("new", "es")).toBe("Cliente nuevo");
    expect(pipelineLabel("estimate_sent", "es")).toBe("Estimado enviado");
    expect(pipelineLabel("new", "en")).toBe("New lead");
  });

  it("labels every job status, lead status and lead source", () => {
    for (const status of JOB_STATUSES) {
      expect(jobStatusLabel(status, "es"), status).not.toBe(jobStatusLabel(status, "en"));
    }
    for (const status of LEAD_STATUSES) {
      expect(leadStatusLabel(status, "es"), status).not.toBe(leadStatusLabel(status, "en"));
    }
    for (const source of LEAD_SOURCES) {
      expect(leadSourceLabel(source, "es"), source).not.toBe(leadSourceLabel(source, "en"));
    }
    expect(jobStatusLabel("on_hold", "es")).toBe("En pausa");
    expect(leadStatusLabel("won", "es")).toBe("Ganado");
    expect(leadSourceLabel("door_knock", "es")).toBe("Visita puerta a puerta");
  });

  it("keeps the Spanish vocabulary free of banned claims", () => {
    const spanish = [
      ...PIPELINE_STAGES.map((s) => pipelineLabel(s, "es")),
      ...JOB_STATUSES.map((s) => jobStatusLabel(s, "es")),
      ...LEAD_STATUSES.map((s) => leadStatusLabel(s, "es")),
      ...LEAD_SOURCES.map((s) => leadSourceLabel(s, "es")),
    ];
    for (const text of spanish) {
      for (const pattern of [...REVIEW_REQUEST_BANNED_PATTERNS, ...SPANISH_BANNED_PATTERNS]) {
        expect(pattern.test(text), `${pattern} in "${text}"`).toBe(false);
      }
    }
  });
});

const EMPTY_PROCESS_DATA: ProcessData = {
  leads: [],
  orders: [],
  estimates: [],
  proposals: [],
  shares: [],
  jobs: [],
  permits: [],
  invoices: [],
  tasks: [],
};

describe("process stages in Spanish (WS5)", () => {
  it("defaults to the exact English stage copy", () => {
    const stages = buildProcessStages(EMPTY_PROCESS_DATA);
    expect(stages.map((s) => s.name)).toEqual(PROCESS_STAGE_DEFS.map((d) => d.name));
    expect(stages[0]?.countLabel).toBe("new leads waiting");
    expect(automationLabel("automated", "en")).toBe(AUTOMATION_LABELS.automated);
  });

  it("renders stage names, automation labels and count phrases in Spanish", () => {
    const stages = buildProcessStages(EMPTY_PROCESS_DATA, "es");
    expect(stages.map((s) => s.name)).toContain("Medición del techo");
    expect(stages.map((s) => s.name)).toContain("Llega un cliente potencial");
    expect(stages[0]?.countLabel).toBe("clientes potenciales nuevos en espera");
    expect(stages.find((s) => s.id === "production")?.countLabel).toBe(
      "trabajos en el techo ahora",
    );
    expect(automationLabel("automated", "es")).toBe("Automático");
    expect(automationLabel("manual", "es")).toBe("Manual por ahora");
    // The automation STATUS itself never changes with language.
    expect(stages.map((s) => s.automation)).toEqual(PROCESS_STAGE_DEFS.map((d) => d.automation));
  });
});

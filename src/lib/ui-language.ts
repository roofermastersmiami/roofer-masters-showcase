import {
  JOB_STATUS_LABELS,
  PIPELINE_LABELS,
  type JobStatus,
  type PipelineStage,
} from "./crm-foundation";
import {
  LEAD_SOURCE_LABELS,
  LEAD_STATUS_LABELS,
  type LeadSource,
  type LeadStatus,
} from "./lead-schema";

/**
 * CRM interface language (Options program WS5, migration 0114).
 *
 * The whole CRM chrome renders in English (the default — byte-for-byte
 * the interface the product has always shown) or Spanish, chosen by
 * the signed-in user from the always-available header toggle. The
 * choice is PER-USER: it persists on the account in
 * crm_user_preferences (own-row RLS, migration 0114), mirrored in this
 * browser's localStorage so the shell paints in the right language
 * immediately, and it can be flipped back and forth instantly, as
 * often as the user likes — the initial choice never locks anything.
 *
 * Switching language changes ONLY how the interface renders. It never
 * touches business data, and it is fully independent of the
 * per-document language on proposals and invoices
 * (src/lib/document-language.ts, migration 0098): a user can run the
 * CRM in Spanish while a proposal prints in English, or the reverse.
 *
 * The string table below is the single source for every translated
 * interface string. The English record is the type source, so a key
 * missing from the Spanish record is a compile error, and the test
 * suite additionally pins that no Spanish entry is blank, that the
 * two key sets are identical at runtime, and that neither language
 * carries a banned claim (no free-offer wording, no years of
 * experience, no licensed/insured claims — in either language).
 * Components render ONLY through uiText(), so a raw key can never
 * reach the screen.
 *
 * Coverage is phased and reported honestly (see the WS5 PR): this
 * table covers the CRM shell (navigation, header, notifications),
 * the shared status/source/stage vocabularies, the dashboard
 * overview, the leads pipeline and the suggestions board (0116). Screens not yet covered keep
 * rendering their English strings until their phase lands.
 */
export const UI_LANGUAGES = ["en", "es"] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/** Anything that is not exactly "es" is English — users with no
 * preference row (or a row read while migration 0114 is not yet
 * applied) get the historic default. */
export function parseUiLanguage(value: unknown): UiLanguage {
  return value === "es" ? "es" : "en";
}

/** Browser mirror of the account preference (same key style as the
 * other crm-* shell preferences in CrmShell). */
export const UI_LANGUAGE_STORAGE_KEY = "crm-ui-language";

export function readStoredUiLanguage(): UiLanguage {
  try {
    return parseUiLanguage(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY));
  } catch {
    return "en";
  }
}

export function storeUiLanguage(language: UiLanguage): void {
  try {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Storage may be unavailable; the account copy still persists.
  }
}

const en = {
  // Navigation groups (CrmShell sidebar)
  navGroupWorkspace: "Workspace",
  navGroupSales: "Sales & production",
  navGroupFinance: "Finance",
  navGroupBusiness: "Business",
  // Navigation items (CrmShell sidebar)
  navDashboard: "Dashboard",
  navLeads: "Leads",
  navCustomers: "Customers",
  navRoofReports: "Roof reports",
  navMeasurements: "Roof measurements",
  navPermitting: "Permitting",
  navQuickEstimator: "Quick estimator",
  navDetailedEstimator: "Detailed estimator",
  navPrices: "Material & labor prices",
  navProposals: "Estimates & proposals",
  navPdfStudio: "PDF studio",
  navJobs: "Projects & production",
  navDaySheet: "Crew day sheet",
  navFollowups: "Tasks & follow-ups",
  navAppointments: "Appointment calendar",
  navInvoices: "Invoices & payments",
  navSales: "Sales reporting",
  navExpenses: "Expenses & receipts",
  navFinancials: "Financial analytics",
  navMyJobs: "My assigned jobs",
  navTeam: "Team & access",
  navBilling: "Plan & billing",
  navSuggestions: "Suggestions",
  navChat: "Customer messages",
  navSubmissions: "Website submissions",
  navInstant: "Pricing & materials",
  navContent: "Website settings",
  viewWebsite: "View website",
  companyWorkspace: "Company workspace",
  companyLogoAlt: "Company logo",
  crmNavigation: "CRM navigation",
  companyNavigation: "Company navigation",
  businessWorkspace: "Business workspace",
  // Header chrome (CrmShell)
  openMenu: "Open CRM menu",
  expandSidebar: "Expand sidebar",
  collapseSidebar: "Collapse sidebar",
  hideSidebar: "Hide sidebar",
  showSidebar: "Show sidebar",
  workspaceCrumb: "Workspace",
  searchAria: "Search CRM customers",
  searchPlaceholder: "Search customers…",
  customerRecordFallback: "Customer record",
  customerFallback: "Customer",
  searchOpenMeasurements: "Open roof measurements",
  searchNoMatches: "No matching customers or properties.",
  appearanceTitle: "Choose one of 35 CRM themes",
  appearanceAria: "CRM appearance",
  defaultTheme: "Default — Roofer Masters",
  sidebarLabel: "Sidebar",
  sidebarTitle: "Choose sidebar appearance",
  sidebarAria: "Sidebar appearance",
  sidebarNavy: "Navy",
  sidebarLight: "Light",
  sidebarAccent: "Accent",
  sidebarCharcoal: "Charcoal",
  sidebarGradient: "Midnight gradient",
  sidebarSteel: "Steel",
  languageLabel: "Language",
  languageTitle: "Interface language",
  refresh: "Refresh",
  refreshedToast: "Refreshed — everything is up to date.",
  lightMode: "Light mode",
  darkMode: "Dark mode",
  switchToLight: "Switch to light mode",
  switchToDark: "Switch to dark mode",
  notifications: "Notifications",
  notificationCenter: "Notification center",
  notificationsDescription: "Upcoming and overdue follow-ups",
  notificationsLoadFailed: "Notifications could not load.",
  notificationsEmpty: "No follow-ups due in the next 24 hours.",
  signOut: "Sign out",
  signOutTitle: "Sign out {email}",
  brandingLoadFailed:
    "Your account's saved branding could not be loaded. The appearance shown is saved in this browser only, and changes are not being synced to your account. Reload to try again.",
  brandingSaveFailed:
    "This appearance is saved in this browser only — saving it to your account failed, so other devices still show the previous branding.",
  changeLogo: "Change company logo",
  addLogoTitle: "Add your company logo",
  addCompanyLogo: "Add company logo",
  changeCompanyLogo: "Change company logo",
  uploadLogoAria: "Upload company logo",
  adjustLogoSize: "Adjust company logo size",
  logoSizeTitle: "Logo size: {size}px",
  logoFileTypeError: "Choose a PNG, JPG, or WebP image.",
  logoSizeError: "Company logos must be 2 MB or smaller.",
  logoLoadFailed: "Your company logo could not be loaded. Reload to try again.",
  logoUploadFailed: "The company logo could not be uploaded.",
  logoSignInRequired: "Sign in to upload a company logo.",
  logoWorkspaceLoading: "Company workspace is still loading. Refresh and try again.",
  logoStorageMissing:
    "Company logo storage is not configured yet. The CRM administrator must create the private 'crm-company-branding' bucket before logos can be uploaded. No public bucket is used.",
  loadingWorkspace: "Loading your workspace…",
  recordsLoadFailed: "Customer records could not load. Refresh to try again.",
  chatsWaitingOne: "{count} chat conversation waiting for a reply",
  chatsWaitingMany: "{count} chat conversations waiting for a reply",
  // Install-app button + iOS guidance (InstallAppButton.tsx)
  installApp: "Install app",
  installAppTitle: "Install the CRM as an app",
  installDialogTitle: "Install Roofer Masters CRM",
  installDialogBody:
    "Add the CRM to your Home Screen so it opens like an app — full screen, one tap from your measurements and reports.",
  installStep1a: "Tap the",
  installStep1b: "Share button in Safari's toolbar.",
  installStep2: "Scroll down and tap “Add to Home Screen”.",
  installStep3: "Tap “Add” — the Roofer Masters CRM icon lands on your Home Screen.",
  // Measurement activity header popover (MeasurementActivity.tsx);
  // entry details/messages are server-provided text and stay as sent.
  maTitle: "Roof measurements",
  maRunning: "Roof measurements — {count} running",
  maMeasuring: "Measuring automatically · {percent}%",
  maMeasuringFallback: "Measuring automatically…",
  maProgressFor: "Measurement progress for {address}",
  maReady: "Roof report ready",
  maFailed: "Measurement failed",
  maAttention: "Needs attention",
  maEmpty: "No measurements running. Reports that finish in the background will appear here.",
  maNotify: "Notify me when a measurement is ready",
  maNotifyUnsupported:
    "This browser does not support notifications; finished reports still appear here and as an in-app message.",
  maNotifyBlocked:
    "The browser did not allow notifications. You can allow them in the browser's site settings; finished reports still appear here and as an in-app message.",
  maNotifyHint:
    "Browser notifications arrive when this tab is in the background; in-app messages cover the rest.",
  // Leads pipeline (Pipeline.tsx)
  pipelineTitle: "Pipeline",
  dropLeadsHere: "Drop leads here",
  addLead: "Add lead",
  // Lead sheet contact editor (LeadSheet.tsx): empty contact fields
  // invite completion in place; filled ones offer an edit affordance.
  leadAddName: "Add name",
  leadAddPhone: "Add phone",
  leadAddEmail: "Add email",
  leadAddAddress: "Add address",
  leadAddService: "Add service",
  leadEditField: "Edit {label}",
  leadContactSaved: "Contact details saved",
  leadServiceNone: "Not specified",
  // Dashboard overview (CrmOverview.tsx) — the card/panel English
  // labels double as layout-storage keys there; only the rendered
  // text goes through this table.
  ovEyebrow: "Business overview",
  ovTitle: "Your business at a glance",
  ovCustomize: "Customize workspace",
  ovPeriodLabel: "Reporting period",
  ovPeriodToday: "Today",
  ovPeriodWeek: "This week",
  ovPeriodMonth: "This month",
  ovPeriodYear: "This year",
  ovPeriodCustom: "Custom range",
  ovCustomizeAria: "Dashboard customization",
  ovCustomizeTitle: "Your workspace, your way",
  ovCustomizeHelp:
    "Drag a card or section by its grip handle — with a mouse, or press and hold it with your finger on iPhone and iPad — or use the up/down arrows. Your layout is saved for your account in this browser.",
  ovResetLayout: "Reset layout",
  ovCardAccent: "CARD ACCENT COLOR",
  ovApplyAccent: "Apply {name} accent color to dashboard cards",
  ovShowHideCards: "SHOW / HIDE SUMMARY CARDS",
  ovPanelsHeading: "DASHBOARD PANELS",
  ovCardSpacing: "CARD SPACING",
  ovComfortable: "Comfortable",
  ovCompact: "Compact",
  ovCardStyle: "CARD STYLE",
  ovStyleOutlined: "Outlined",
  ovStyleSoft: "Soft",
  ovStyleElevated: "Elevated",
  ovFrom: "From",
  ovTo: "To",
  ovReportFrom: "Report from",
  ovReportTo: "Report to",
  ovInvalidRange: "Choose a valid date range.",
  ovRecordsFailed: "Some records could not load. Totals are unavailable until records load.",
  ovUnavailable: "Unavailable",
  ovCardsHiddenTitle: "Your summary cards are hidden",
  ovCardsHiddenBody: "Restore the cards to bring your business metrics back to the dashboard.",
  ovShowAllCards: "Show all summary cards",
  ovCardPayments: "Payments received",
  ovCardOutstanding: "Outstanding balance",
  ovCardActiveProjects: "Active projects",
  ovCardNewLeads: "New leads",
  ovPanelRevenue: "Revenue chart",
  ovPanelSales: "Sales snapshot",
  ovPanelTasks: "Tasks",
  ovPanelInspections: "Inspections",
  ovPanelActivity: "Customer activity",
  ovNoteSelectedPeriod: "Selected period",
  ovNoteAllInvoices: "All issued invoices",
  ovNoteCompleted: "{count} completed",
  ovNoteConversion: "{percent}% lead conversion",
  ovMoveCardEarlier: "Move {label} earlier",
  ovMoveCardLater: "Move {label} later",
  ovViewCard: "View {label}",
  ovCardAria:
    "Dashboard card: {label}. Drag the grip handle or use the move earlier and move later buttons to reorder.",
  ovCardItemLabel: "{label} card",
  ovSectionItemLabel: "{label} section",
  ovReorderPanel: "Reorder {id} panel",
  ovMovePanelEarlier: "Move {id} panel earlier",
  ovMovePanelLater: "Move {id} panel later",
  ovRevenueTitle: "Revenue collected",
  ovTestPayments: "Test payments",
  ovRecordedPayments: "Recorded payments",
  ovRevenueUnavailable: "Revenue records unavailable.",
  ovReceiptsOnly: "Confirmed and manually recorded receipts only.",
  ovNoPayments: "No payments recorded in the selected period.",
  ovCollected: "Collected",
  ovSalesTitle: "Sales snapshot",
  ovThisMonthCollected: "This month collected",
  ovIssuedSales: "Issued sales in period",
  ovSignedProposals: "Signed proposals",
  ovSavedEstimates: "Saved estimates",
  ovUnfinishedFollowups: "Unfinished follow-ups",
  ovSalesReport: "Sales report",
  ovTasksTitle: "Tasks requiring attention",
  ovViewFollowups: "View follow-ups",
  ovNoPendingTasks: "No pending tasks.",
  ovInspectionsTitle: "Upcoming inspections",
  ovNoInspections: "No inspections scheduled.",
  ovActivityTitle: "Recent customer activity",
  ovNoActivity: "No recent activity recorded.",
  // Process overview on the dashboard home (ProcessOverview.tsx);
  // the stage names/descriptions/count phrases live with the stage
  // builder in process-stages.ts, which takes the language directly.
  procAria: "How the process works",
  procEyebrow: "The process, top to bottom",
  procTitle: "How a job flows through your business",
  procIntro:
    "Every customer moves through these nine steps, from the first call to the final follow-up. Each step says what the automation does there, how automated it honestly is today, and what is sitting in it right now.",
  procLoadFailed: "Could not load",
  procEmpty: "Nothing here right now.",
  procOpen: "Open {label}",
  // Suggestions board (Suggestions.tsx, migration 0115). Suggestion
  // titles/bodies are user text and are never translated; only this
  // chrome goes through the table.
  suggIntro:
    "Tell the Roofer Masters team what to build next. Post what your company needs, and vote on what other roofing companies posted — the suggestions with the most votes are what we build first. When we act on one, its status shows here for everyone to see.",
  suggReviewerBannerTitle: "Platform review view.",
  suggReviewerBanner:
    "You see every company's suggestions sorted by votes. Set a status on any of them — Planned, Built or Not planned — so roofers can see what's coming. Changing a status only updates this board; nobody is emailed.",
  suggFormTitle: "Suggest something",
  suggTitlePlaceholder: "What should we build?",
  suggTitleAria: "Suggestion title",
  suggKindAria: "Suggestion kind",
  suggDetailsPlaceholder: "Details — what would it do, and how would it help your company?",
  suggDetailsAria: "Suggestion details",
  suggPost: "Post suggestion",
  suggPosting: "Posting…",
  suggPostedToast: "Suggestion posted — it's on the board for every company to vote on.",
  suggStatusUpdatedToast: "Status updated on the board.",
  suggShow: "Show",
  suggStatusFilter: "Status",
  suggFilterAll: "Everything",
  suggFilterAnyStatus: "Any status",
  suggLoading: "Loading the board…",
  suggLoadFailed: "The suggestions board could not load. Refresh to try again.",
  suggEmptyFiltered: "Nothing matches those filters yet.",
  suggEmptyBoard:
    "No suggestions yet — be the first to tell us what to build. The most-voted ideas are what we work on next.",
  suggVoteOne: "vote",
  suggVoteMany: "votes",
  suggYourSuggestion: "Your suggestion",
  suggOwnBadgeTitle: "Your suggestion — posting it is your vote",
  suggVoteAria: "Vote for “{title}”",
  suggUnvoteAria: "Remove your vote from “{title}”",
  suggVoteTitle: "Vote for this",
  suggUnvoteTitle: "Click to take your vote back",
  suggStatusLabel: "Status",
  suggStatusAria: "Status for “{title}”",
  suggKindFeature: "Feature request",
  suggKindQuestion: "Question",
  suggKindOther: "Other",
  suggStatusNew: "New",
  suggStatusPlanned: "Planned",
  suggStatusBuilt: "Built",
  suggStatusNotPlanned: "Not planned",
} as const;

export type UiStringKey = keyof typeof en;

const es: Record<UiStringKey, string> = {
  navGroupWorkspace: "Espacio de trabajo",
  navGroupSales: "Ventas y producción",
  navGroupFinance: "Finanzas",
  navGroupBusiness: "Negocio",
  navDashboard: "Panel principal",
  navLeads: "Clientes potenciales",
  navCustomers: "Clientes",
  navRoofReports: "Informes de techo",
  navMeasurements: "Mediciones de techo",
  navPermitting: "Permisos",
  navQuickEstimator: "Estimador rápido",
  navDetailedEstimator: "Estimador detallado",
  navPrices: "Precios de materiales y mano de obra",
  navProposals: "Estimados y propuestas",
  navPdfStudio: "Estudio PDF",
  navJobs: "Proyectos y producción",
  navDaySheet: "Hoja diaria del equipo",
  navFollowups: "Tareas y seguimientos",
  navAppointments: "Calendario de citas",
  navInvoices: "Facturas y pagos",
  navSales: "Informe de ventas",
  navExpenses: "Gastos y recibos",
  navFinancials: "Análisis financiero",
  navMyJobs: "Mis trabajos asignados",
  navTeam: "Equipo y acceso",
  navBilling: "Plan y facturación",
  navSuggestions: "Sugerencias",
  navChat: "Mensajes de clientes",
  navSubmissions: "Envíos del sitio web",
  navInstant: "Precios y materiales",
  navContent: "Ajustes del sitio web",
  viewWebsite: "Ver sitio web",
  companyWorkspace: "Espacio de trabajo de la empresa",
  companyLogoAlt: "Logo de la empresa",
  crmNavigation: "Navegación del CRM",
  companyNavigation: "Navegación de la empresa",
  businessWorkspace: "Espacio de trabajo del negocio",
  openMenu: "Abrir el menú del CRM",
  expandSidebar: "Expandir la barra lateral",
  collapseSidebar: "Contraer la barra lateral",
  hideSidebar: "Ocultar la barra lateral",
  showSidebar: "Mostrar la barra lateral",
  workspaceCrumb: "Espacio de trabajo",
  searchAria: "Buscar clientes del CRM",
  searchPlaceholder: "Buscar clientes…",
  customerRecordFallback: "Registro de cliente",
  customerFallback: "Cliente",
  searchOpenMeasurements: "Abrir mediciones de techo",
  searchNoMatches: "No se encontraron clientes ni propiedades.",
  appearanceTitle: "Elija uno de los 35 temas del CRM",
  appearanceAria: "Apariencia del CRM",
  defaultTheme: "Predeterminado — Roofer Masters",
  sidebarLabel: "Barra lateral",
  sidebarTitle: "Elija la apariencia de la barra lateral",
  sidebarAria: "Apariencia de la barra lateral",
  sidebarNavy: "Azul marino",
  sidebarLight: "Claro",
  sidebarAccent: "Acento",
  sidebarCharcoal: "Carbón",
  sidebarGradient: "Degradado de medianoche",
  sidebarSteel: "Acero",
  languageLabel: "Idioma",
  languageTitle: "Idioma de la interfaz",
  refresh: "Actualizar",
  refreshedToast: "Actualizado: todo está al día.",
  lightMode: "Modo claro",
  darkMode: "Modo oscuro",
  switchToLight: "Cambiar a modo claro",
  switchToDark: "Cambiar a modo oscuro",
  notifications: "Notificaciones",
  notificationCenter: "Centro de notificaciones",
  notificationsDescription: "Seguimientos próximos y vencidos",
  notificationsLoadFailed: "No se pudieron cargar las notificaciones.",
  notificationsEmpty: "No hay seguimientos pendientes en las próximas 24 horas.",
  signOut: "Cerrar sesión",
  signOutTitle: "Cerrar sesión de {email}",
  brandingLoadFailed:
    "No se pudo cargar la personalización guardada de su cuenta. La apariencia mostrada está guardada solo en este navegador y los cambios no se están sincronizando con su cuenta. Recargue la página para intentarlo de nuevo.",
  brandingSaveFailed:
    "Esta apariencia está guardada solo en este navegador: no se pudo guardar en su cuenta, así que los demás dispositivos siguen mostrando la personalización anterior.",
  changeLogo: "Cambiar el logo de la empresa",
  addLogoTitle: "Agregue el logo de su empresa",
  addCompanyLogo: "Agregar el logo de la empresa",
  changeCompanyLogo: "Cambiar el logo de la empresa",
  uploadLogoAria: "Subir el logo de la empresa",
  adjustLogoSize: "Ajustar el tamaño del logo de la empresa",
  logoSizeTitle: "Tamaño del logo: {size}px",
  logoFileTypeError: "Elija una imagen PNG, JPG o WebP.",
  logoSizeError: "Los logos de empresa deben pesar 2 MB o menos.",
  logoLoadFailed:
    "No se pudo cargar el logo de su empresa. Recargue la página para intentarlo de nuevo.",
  logoUploadFailed: "No se pudo subir el logo de la empresa.",
  logoSignInRequired: "Inicie sesión para subir un logo de empresa.",
  logoWorkspaceLoading:
    "El espacio de trabajo de la empresa aún se está cargando. Actualice la página e inténtelo de nuevo.",
  logoStorageMissing:
    "El almacenamiento de logos de empresa aún no está configurado. El administrador del CRM debe crear el depósito privado «crm-company-branding» antes de que se puedan subir logos. No se usa ningún depósito público.",
  loadingWorkspace: "Cargando su espacio de trabajo…",
  recordsLoadFailed:
    "No se pudieron cargar los registros de clientes. Actualice la página para intentarlo de nuevo.",
  chatsWaitingOne: "{count} conversación de chat en espera de respuesta",
  chatsWaitingMany: "{count} conversaciones de chat en espera de respuesta",
  installApp: "Instalar la aplicación",
  installAppTitle: "Instale el CRM como aplicación",
  installDialogTitle: "Instale Roofer Masters CRM",
  installDialogBody:
    "Agregue el CRM a su pantalla de inicio para que se abra como una aplicación: a pantalla completa y a un toque de sus mediciones e informes.",
  installStep1a: "Toque el botón",
  installStep1b: "Compartir en la barra de herramientas de Safari.",
  installStep2: "Desplácese hacia abajo y toque «Agregar a pantalla de inicio».",
  installStep3:
    "Toque «Agregar»: el ícono de Roofer Masters CRM aparecerá en su pantalla de inicio.",
  maTitle: "Mediciones de techo",
  maRunning: "Mediciones de techo: {count} en curso",
  maMeasuring: "Midiendo automáticamente · {percent}%",
  maMeasuringFallback: "Midiendo automáticamente…",
  maProgressFor: "Progreso de la medición de {address}",
  maReady: "Informe de techo listo",
  maFailed: "La medición falló",
  maAttention: "Requiere atención",
  maEmpty:
    "No hay mediciones en curso. Los informes que terminen en segundo plano aparecerán aquí.",
  maNotify: "Avíseme cuando una medición esté lista",
  maNotifyUnsupported:
    "Este navegador no admite notificaciones; los informes terminados seguirán apareciendo aquí y como mensaje dentro de la aplicación.",
  maNotifyBlocked:
    "El navegador no permitió las notificaciones. Puede permitirlas en los ajustes del sitio del navegador; los informes terminados seguirán apareciendo aquí y como mensaje dentro de la aplicación.",
  maNotifyHint:
    "Las notificaciones del navegador llegan cuando esta pestaña está en segundo plano; los mensajes dentro de la aplicación cubren el resto.",
  pipelineTitle: "Embudo de ventas",
  dropLeadsHere: "Suelte los clientes potenciales aquí",
  addLead: "Agregar cliente potencial",
  leadAddName: "Agregar nombre",
  leadAddPhone: "Agregar teléfono",
  leadAddEmail: "Agregar correo electrónico",
  leadAddAddress: "Agregar dirección",
  leadAddService: "Agregar servicio",
  leadEditField: "Editar {label}",
  leadContactSaved: "Datos de contacto guardados",
  leadServiceNone: "Sin especificar",
  ovEyebrow: "Resumen del negocio",
  ovTitle: "Su negocio de un vistazo",
  ovCustomize: "Personalizar el espacio de trabajo",
  ovPeriodLabel: "Período del informe",
  ovPeriodToday: "Hoy",
  ovPeriodWeek: "Esta semana",
  ovPeriodMonth: "Este mes",
  ovPeriodYear: "Este año",
  ovPeriodCustom: "Rango personalizado",
  ovCustomizeAria: "Personalización del panel",
  ovCustomizeTitle: "Su espacio de trabajo, a su manera",
  ovCustomizeHelp:
    "Arrastre una tarjeta o sección por su asa: con el mouse, o manteniéndola presionada con el dedo en iPhone y iPad; o use las flechas hacia arriba y hacia abajo. Su diseño se guarda para su cuenta en este navegador.",
  ovResetLayout: "Restablecer el diseño",
  ovCardAccent: "COLOR DE ACENTO DE LAS TARJETAS",
  ovApplyAccent: "Aplicar el color de acento {name} a las tarjetas del panel",
  ovShowHideCards: "MOSTRAR / OCULTAR TARJETAS DE RESUMEN",
  ovPanelsHeading: "SECCIONES DEL PANEL PRINCIPAL",
  ovCardSpacing: "ESPACIADO DE LAS TARJETAS",
  ovComfortable: "Cómodo",
  ovCompact: "Compacto",
  ovCardStyle: "ESTILO DE LAS TARJETAS",
  ovStyleOutlined: "Con borde",
  ovStyleSoft: "Suave",
  ovStyleElevated: "Elevado",
  ovFrom: "Desde",
  ovTo: "Hasta",
  ovReportFrom: "Informe desde",
  ovReportTo: "Informe hasta",
  ovInvalidRange: "Elija un rango de fechas válido.",
  ovRecordsFailed:
    "Algunos registros no se pudieron cargar. Los totales no estarán disponibles hasta que los registros carguen.",
  ovUnavailable: "No disponible",
  ovCardsHiddenTitle: "Sus tarjetas de resumen están ocultas",
  ovCardsHiddenBody:
    "Restaure las tarjetas para volver a ver las métricas de su negocio en el panel.",
  ovShowAllCards: "Mostrar todas las tarjetas de resumen",
  ovCardPayments: "Pagos recibidos",
  ovCardOutstanding: "Saldo pendiente",
  ovCardActiveProjects: "Proyectos activos",
  ovCardNewLeads: "Clientes potenciales nuevos",
  ovPanelRevenue: "Gráfico de ingresos",
  ovPanelSales: "Resumen de ventas",
  ovPanelTasks: "Tareas",
  ovPanelInspections: "Inspecciones",
  ovPanelActivity: "Actividad de clientes",
  ovNoteSelectedPeriod: "Período seleccionado",
  ovNoteAllInvoices: "Todas las facturas emitidas",
  ovNoteCompleted: "{count} completados",
  ovNoteConversion: "{percent}% de conversión de clientes potenciales",
  ovMoveCardEarlier: "Mover {label} antes",
  ovMoveCardLater: "Mover {label} después",
  ovViewCard: "Ver {label}",
  ovCardAria:
    "Tarjeta del panel: {label}. Arrastre el asa o use los botones de mover antes y mover después para reordenarla.",
  ovCardItemLabel: "Tarjeta de {label}",
  ovSectionItemLabel: "Sección de {label}",
  ovReorderPanel: "Reordenar el panel {id}",
  ovMovePanelEarlier: "Mover el panel {id} antes",
  ovMovePanelLater: "Mover el panel {id} después",
  ovRevenueTitle: "Ingresos cobrados",
  ovTestPayments: "Pagos de prueba",
  ovRecordedPayments: "Pagos registrados",
  ovRevenueUnavailable: "Registros de ingresos no disponibles.",
  ovReceiptsOnly: "Solo recibos confirmados y registrados manualmente.",
  ovNoPayments: "No se registraron pagos en el período seleccionado.",
  ovCollected: "Cobrado",
  ovSalesTitle: "Resumen de ventas",
  ovThisMonthCollected: "Cobrado este mes",
  ovIssuedSales: "Ventas emitidas en el período",
  ovSignedProposals: "Propuestas firmadas",
  ovSavedEstimates: "Estimados guardados",
  ovUnfinishedFollowups: "Seguimientos sin terminar",
  ovSalesReport: "Informe de ventas",
  ovTasksTitle: "Tareas que requieren atención",
  ovViewFollowups: "Ver seguimientos",
  ovNoPendingTasks: "No hay tareas pendientes.",
  ovInspectionsTitle: "Próximas inspecciones",
  ovNoInspections: "No hay inspecciones programadas.",
  ovActivityTitle: "Actividad reciente de clientes",
  ovNoActivity: "No se registró actividad reciente.",
  procAria: "Cómo funciona el proceso",
  procEyebrow: "El proceso, de principio a fin",
  procTitle: "Cómo fluye un trabajo por su negocio",
  procIntro:
    "Cada cliente pasa por estos nueve pasos, desde la primera llamada hasta el seguimiento final. Cada paso dice qué hace la automatización allí, qué tan automático es hoy en realidad y qué está esperando en él ahora mismo.",
  procLoadFailed: "No se pudo cargar",
  procEmpty: "No hay nada aquí ahora mismo.",
  procOpen: "Abrir {label}",
  suggIntro:
    "Dile al equipo de Roofer Masters qué construir a continuación. Publica lo que tu empresa necesita y vota por lo que publicaron otras empresas de techos: las sugerencias con más votos son las que construimos primero. Cuando actuamos sobre una, su estado se muestra aquí para que todos lo vean.",
  suggReviewerBannerTitle: "Vista de revisión de la plataforma.",
  suggReviewerBanner:
    "Ves las sugerencias de todas las empresas ordenadas por votos. Asigna un estado a cualquiera de ellas — Planeado, Construido o No planeado — para que los techadores vean lo que viene. Cambiar un estado solo actualiza este tablero; no se envía ningún correo a nadie.",
  suggFormTitle: "Sugiere algo",
  suggTitlePlaceholder: "¿Qué deberíamos construir?",
  suggTitleAria: "Título de la sugerencia",
  suggKindAria: "Tipo de sugerencia",
  suggDetailsPlaceholder: "Detalles: qué haría y cómo ayudaría a tu empresa.",
  suggDetailsAria: "Detalles de la sugerencia",
  suggPost: "Publicar sugerencia",
  suggPosting: "Publicando…",
  suggPostedToast: "Sugerencia publicada: ya está en el tablero para que todas las empresas voten.",
  suggStatusUpdatedToast: "Estado actualizado en el tablero.",
  suggShow: "Mostrar",
  suggStatusFilter: "Estado",
  suggFilterAll: "Todo",
  suggFilterAnyStatus: "Cualquier estado",
  suggLoading: "Cargando el tablero…",
  suggLoadFailed:
    "El tablero de sugerencias no se pudo cargar. Actualiza la página para intentarlo de nuevo.",
  suggEmptyFiltered: "Nada coincide con esos filtros todavía.",
  suggEmptyBoard:
    "Todavía no hay sugerencias: sé el primero en decirnos qué construir. Las ideas con más votos son en las que trabajamos primero.",
  suggVoteOne: "voto",
  suggVoteMany: "votos",
  suggYourSuggestion: "Tu sugerencia",
  suggOwnBadgeTitle: "Tu sugerencia: publicarla es tu voto",
  suggVoteAria: "Votar por «{title}»",
  suggUnvoteAria: "Quitar tu voto de «{title}»",
  suggVoteTitle: "Vota por esto",
  suggUnvoteTitle: "Haz clic para quitar tu voto",
  suggStatusLabel: "Estado",
  suggStatusAria: "Estado de «{title}»",
  suggKindFeature: "Solicitud de función",
  suggKindQuestion: "Pregunta",
  suggKindOther: "Otro",
  suggStatusNew: "Nuevo",
  suggStatusPlanned: "Planeado",
  suggStatusBuilt: "Construido",
  suggStatusNotPlanned: "No planeado",
};

export const UI_STRINGS: Record<UiLanguage, Record<UiStringKey, string>> = { en, es };

/** One interface string in the user's chosen language. */
export function uiText(language: UiLanguage, key: UiStringKey): string {
  return UI_STRINGS[language][key];
}

/** Fill {token} placeholders in a UI string (counts, names, sizes). */
export function fillUiText(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

/**
 * Spanish labels for the CRM's shared vocabularies. These values are
 * CRM-generated (fixed enums the user picks from), never user-typed
 * text, so they translate with the interface. English keeps the exact
 * historic records from crm-foundation / lead-schema.
 */
export const PIPELINE_LABELS_ES: Record<PipelineStage, string> = {
  new: "Cliente nuevo",
  contacted: "Contactado",
  appointment_scheduled: "Cita programada",
  inspection_completed: "Inspección completada",
  estimate_sent: "Estimado enviado",
  follow_up: "Seguimiento",
  approved: "Aprobado",
  contract_signed: "Contrato firmado",
  project_scheduled: "Proyecto programado",
  in_progress: "En curso",
  completed: "Completado",
  paid: "Pagado",
  lost: "Perdido",
};

export function pipelineLabel(stage: PipelineStage, language: UiLanguage): string {
  return language === "es" ? PIPELINE_LABELS_ES[stage] : PIPELINE_LABELS[stage];
}

export const JOB_STATUS_LABELS_ES: Record<JobStatus, string> = {
  scheduled: "Programado",
  in_progress: "En curso",
  on_hold: "En pausa",
  completed: "Completado",
};

export function jobStatusLabel(status: JobStatus, language: UiLanguage): string {
  return language === "es" ? JOB_STATUS_LABELS_ES[status] : JOB_STATUS_LABELS[status];
}

export const LEAD_STATUS_LABELS_ES: Record<LeadStatus, string> = {
  new: "Nuevo",
  contacted: "Contactado",
  estimate_sent: "Estimado enviado",
  won: "Ganado",
  lost: "Perdido",
};

export function leadStatusLabel(status: LeadStatus, language: UiLanguage): string {
  return language === "es" ? LEAD_STATUS_LABELS_ES[status] : LEAD_STATUS_LABELS[status];
}

export const LEAD_SOURCE_LABELS_ES: Record<LeadSource, string> = {
  callback: "Solicitud de llamada",
  contact: "Formulario de contacto",
  quote: "Solicitud de estimado",
  chat: "Chat del sitio web",
  referral: "Recomendación",
  door_knock: "Visita puerta a puerta",
  phone_call: "Llamada telefónica",
  website: "Sitio web",
  other: "Otro",
};

export function leadSourceLabel(source: LeadSource, language: UiLanguage): string {
  return language === "es" ? LEAD_SOURCE_LABELS_ES[source] : LEAD_SOURCE_LABELS[source];
}

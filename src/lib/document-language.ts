import { ROOF_CATEGORIES } from "./proposal-schema";

/**
 * Customer-document language (CRM improvement #7).
 *
 * A proposal or invoice carries ONE language choice — English (the
 * default, byte-for-byte what the product has always produced) or
 * Spanish. The choice switches only what the CRM itself generates:
 * document headings, labels, totals lines, the customer share/sign
 * pages and the starter scope boilerplate. Text the roofer typed —
 * proposal titles, scope and terms they edited, invoice line-item
 * descriptions and notes — is the roofer's own wording and is NEVER
 * machine-translated or rewritten; it prints exactly as written in
 * both languages, and the composer UI says so next to the toggle.
 *
 * The string table is the single source for every customer-facing
 * generated string. The English record is the type source, so a key
 * missing from the Spanish record is a compile error, and the test
 * suite additionally pins that no Spanish entry is blank, that the
 * two key sets are identical at runtime, and that neither language
 * carries a banned claim (no free-offer wording, no years of
 * experience, no licensed/insured claims — in either language).
 */
export const DOCUMENT_LANGUAGES = ["en", "es"] as const;
export type DocumentLanguage = (typeof DOCUMENT_LANGUAGES)[number];

/** Anything that is not exactly "es" is English — rows written before
 * migration 0098 (or read while it is not yet applied) have no
 * language value at all, and English is the historic default. */
export function parseDocumentLanguage(value: unknown): DocumentLanguage {
  return value === "es" ? "es" : "en";
}

const en = {
  // Proposal PDF chrome (src/lib/proposal-pdf.ts)
  preparedFor: "Prepared for",
  scopeHeading: "SCOPE OF WORK",
  scopeFallback: "Scope to be confirmed.",
  proposalTotal: "Proposal total",
  termsHeading: "TERMS & EXCLUSIONS",
  // Invoice PDF + shared invoice page chrome
  invoiceWord: "INVOICE",
  invoiceSubjectWord: "Invoice",
  billTo: "Bill to",
  due: "Due",
  subtotal: "Subtotal",
  includedTax: "Tax",
  invoiceTotal: "Invoice total",
  depositRequested: "Deposit requested",
  paymentsRecorded: "Payments recorded",
  balanceDue: "Balance due",
  // Shared invoice page (src/routes/invoice.$token.tsx)
  invoiceUnavailableTitle: "Invoice unavailable",
  // Dead-link text: the token resolved to nothing, so no company
  // identity exists to name — the wording stays company-neutral.
  invoiceUnavailableBody: "This link may be expired or the invoice was withdrawn.",
  confirmingPayment: "Confirming payment…",
  paymentConfirmed: "Payment confirmed. Thank you!",
  paymentProcessing: "Payment is processing; your balance will update after confirmation.",
  paymentConfirmFailed: "Could not confirm payment",
  downloadInvoice: "Download invoice",
  downloadFailed: "Could not download invoice",
  paidInFull: "Paid in full",
  payDeposit: "Pay deposit",
  payBalance: "Pay balance",
  payByBank: "Pay by bank",
  bankPaymentNote:
    "You'll approve this payment on your bank provider's secure page. Your bank details never pass through us.",
  // Draw schedule (phase 2) — the schedule's names are the roofer's
  // own words and print as written; only this chrome translates.
  drawSchedule: "Payment schedule",
  payInstallment: "Pay",
  installmentPaid: "Paid",
  installmentPartPaid: "Part paid",
  installmentDue: "Due",
  installmentOverdue: "Overdue",
  securePayment: "Secure payment",
  close: "Close",
  paymentLoadFailed: "Could not load payment",
  checkoutUnavailable: "Payment checkout unavailable",
  // Invoice share drafts composed in the CRM (mailto / WhatsApp openers)
  emailGreeting: "Hello",
  // Automated invoice email (phase 3): CRM-generated lines only —
  // amounts, dates and the invoice's own title fill in around them.
  reminderSubjectStart: "Payment reminder",
  reminderBodyLine:
    "This is a friendly reminder that this invoice is still open. You can view it and pay online here:",
  receiptSubjectStart: "Payment receipt",
  receiptBodyLine: "Thank you — we received your payment. Your updated invoice is here:",
  amountReceived: "Amount received",
  invoiceReadyLine: "Your roofing invoice is ready:",
  // Shared proposal page + sign-off (src/routes/proposal.$token.tsx)
  signedBy: "Signed by",
  signedOn: "on",
  acceptAndSign: "Accept and sign",
  signInstructions:
    "To accept this proposal, enter your full name and draw your signature below. The date is recorded automatically.",
  fullName: "Full name",
  fullNamePlaceholder: "Your full name",
  signatureLabel: "Signature",
  drawSignature: "Draw signature",
  clear: "Clear",
  useSignature: "Use signature",
  signatureCaptured: "Signature captured — ready to sign.",
  signProposal: "Sign proposal",
  enterFullName: "Enter your full name",
  drawSignatureError: "Draw your signature and tap Use signature",
  signedToast: "Proposal signed — thank you!",
  signError: "Could not record your signature",
  // Native signing flow (migration 0108): option tiers, ESIGN consent,
  // typed signature and the signed-copy download.
  chooseOption: "Choose your option",
  chooseOptionHelp:
    "Pick the option you want, then sign below. Only the option you choose becomes your agreement.",
  selectedOption: "Selected option",
  typeSignature: "Type signature",
  drawSignatureTab: "Draw",
  typeSignatureTab: "Type",
  typedSignatureHelp:
    "Type your full name exactly as it appears above — it becomes your signature.",
  consentRequired: "Please check the consent box to sign electronically",
  chooseOptionRequired: "Please choose an option first",
  downloadSignedCopy: "Download signed copy",
  signedOptionLine: "Option chosen",
  // Financing display slot (WS7): the lead-in for the company's own
  // lender line. Only the lead-in is CRM text — the lender name and
  // terms that follow are the company's own words, shown verbatim,
  // and the whole line renders only when the company configured both.
  financingAvailable: "Financing available through",
  viewedAwaiting: "Waiting for the customer to open the link",
  // Homeowner portal (migration 0109): the per-job customer page —
  // progress stages in plain language, schedule, photos, documents
  // and invoice balances. Internal pipeline names never reach here.
  portalWelcome: "Welcome",
  portalTitle: "Your roof project",
  portalUnavailableTitle: "Portal link unavailable",
  // Dead-link text (see invoiceUnavailableBody): company-neutral.
  portalUnavailableBody: "This link has expired or been revoked.",
  portalProgress: "Project progress",
  portalSchedule: "Schedule",
  portalPhotos: "Project photos",
  portalDocuments: "Documents",
  portalStageScheduled: "Scheduled",
  portalStagePermit: "Permit in progress",
  portalStageUnderway: "Work underway",
  portalStageFinalSteps: "Final steps",
  portalStageCompleted: "Completed",
  portalStageOnHold: "On hold — we will update you soon",
  portalStartDate: "Start date",
  portalInspection: "Inspection",
  portalNotScheduled: "Not scheduled yet",
  portalMilestones: "Milestones",
  portalNoPhotos: "Photos will appear here as work progresses.",
  portalSignedProposal: "Signed proposal",
  portalViewDocument: "View document",
  portalNoDocuments: "Your proposal will appear here when it is ready.",
  portalNoInvoices: "No invoices yet.",
  portalViewPayInvoice: "View & pay invoice",
  portalViewInvoice: "View invoice",

  openPdf: "Open / download PDF",
  proposalUnavailableTitle: "Proposal link unavailable",
  // Dead-link text (see invoiceUnavailableBody): company-neutral.
  proposalUnavailableBody: "This link has expired or been revoked.",
} as const;

export type DocumentStringKey = keyof typeof en;

const es: Record<DocumentStringKey, string> = {
  preparedFor: "Preparado para",
  scopeHeading: "ALCANCE DEL TRABAJO",
  scopeFallback: "Alcance por confirmar.",
  proposalTotal: "Total de la propuesta",
  termsHeading: "TÉRMINOS Y EXCLUSIONES",
  invoiceWord: "FACTURA",
  invoiceSubjectWord: "Factura",
  billTo: "Facturar a",
  due: "Vence",
  subtotal: "Subtotal",
  includedTax: "Impuesto",
  invoiceTotal: "Total de la factura",
  depositRequested: "Depósito solicitado",
  paymentsRecorded: "Pagos registrados",
  balanceDue: "Saldo pendiente",
  invoiceUnavailableTitle: "Factura no disponible",
  invoiceUnavailableBody:
    "Es posible que este enlace haya vencido o que la factura haya sido retirada.",
  confirmingPayment: "Confirmando su pago…",
  paymentConfirmed: "Pago confirmado. ¡Gracias!",
  paymentProcessing:
    "Su pago se está procesando; su saldo se actualizará después de la confirmación.",
  paymentConfirmFailed: "No se pudo confirmar el pago",
  downloadInvoice: "Descargar factura",
  downloadFailed: "No se pudo descargar la factura",
  paidInFull: "Pagado en su totalidad",
  payDeposit: "Pagar depósito",
  payBalance: "Pagar saldo",
  payByBank: "Pagar con su banco",
  bankPaymentNote:
    "Aprobará este pago en la página segura de su proveedor bancario. Sus datos bancarios nunca pasan por nosotros.",
  drawSchedule: "Calendario de pagos",
  payInstallment: "Pagar",
  installmentPaid: "Pagado",
  installmentPartPaid: "Pago parcial",
  installmentDue: "Pendiente",
  installmentOverdue: "Vencido",
  securePayment: "Pago seguro",
  close: "Cerrar",
  paymentLoadFailed: "No se pudo cargar el pago",
  checkoutUnavailable: "El pago en línea no está disponible",
  emailGreeting: "Hola",
  reminderSubjectStart: "Recordatorio de pago",
  reminderBodyLine:
    "Este es un recordatorio amable de que esta factura aún está pendiente. Puede verla y pagarla en línea aquí:",
  receiptSubjectStart: "Recibo de pago",
  receiptBodyLine: "Gracias: recibimos su pago. Su factura actualizada está aquí:",
  amountReceived: "Cantidad recibida",
  invoiceReadyLine: "Su factura de techado está lista:",
  signedBy: "Firmado por",
  signedOn: "el",
  acceptAndSign: "Aceptar y firmar",
  signInstructions:
    "Para aceptar esta propuesta, escriba su nombre completo y dibuje su firma a continuación. La fecha se registra automáticamente.",
  fullName: "Nombre completo",
  fullNamePlaceholder: "Su nombre completo",
  signatureLabel: "Firma",
  drawSignature: "Dibuje su firma",
  clear: "Borrar",
  useSignature: "Usar firma",
  signatureCaptured: "Firma capturada: lista para firmar.",
  signProposal: "Firmar propuesta",
  enterFullName: "Escriba su nombre completo",
  drawSignatureError: "Dibuje su firma y toque «Usar firma»",
  signedToast: "Propuesta firmada. ¡Gracias!",
  signError: "No se pudo registrar su firma",
  chooseOption: "Elija su opción",
  chooseOptionHelp:
    "Elija la opción que desea y firme a continuación. Solo la opción elegida formará parte de su acuerdo.",
  selectedOption: "Opción seleccionada",
  typeSignature: "Escriba su firma",
  drawSignatureTab: "Dibujar",
  typeSignatureTab: "Escribir",
  typedSignatureHelp:
    "Escriba su nombre completo exactamente como aparece arriba: se convertirá en su firma.",
  consentRequired: "Marque la casilla de consentimiento para firmar electrónicamente",
  chooseOptionRequired: "Primero elija una opción",
  downloadSignedCopy: "Descargar copia firmada",
  signedOptionLine: "Opción elegida",
  financingAvailable: "Financiamiento disponible a través de",
  viewedAwaiting: "En espera de que el cliente abra el enlace",
  portalWelcome: "Le damos la bienvenida",
  portalTitle: "Su proyecto de techo",
  portalUnavailableTitle: "Enlace del portal no disponible",
  portalUnavailableBody: "Este enlace ha vencido o ha sido revocado.",
  portalProgress: "Avance del proyecto",
  portalSchedule: "Calendario",
  portalPhotos: "Fotos del proyecto",
  portalDocuments: "Documentos",
  portalStageScheduled: "Programado",
  portalStagePermit: "Permiso en trámite",
  portalStageUnderway: "Trabajo en curso",
  portalStageFinalSteps: "Pasos finales",
  portalStageCompleted: "Terminado",
  portalStageOnHold: "En pausa: le avisaremos pronto",
  portalStartDate: "Fecha de inicio",
  portalInspection: "Inspección",
  portalNotScheduled: "Aún no programado",
  portalMilestones: "Hitos",
  portalNoPhotos: "Las fotos aparecerán aquí a medida que avance el trabajo.",
  portalSignedProposal: "Propuesta firmada",
  portalViewDocument: "Ver documento",
  portalNoDocuments: "Su propuesta aparecerá aquí cuando esté lista.",
  portalNoInvoices: "Aún no hay facturas.",
  portalViewPayInvoice: "Ver y pagar la factura",
  portalViewInvoice: "Ver la factura",

  openPdf: "Abrir / descargar el PDF",
  proposalUnavailableTitle: "Enlace de propuesta no disponible",
  proposalUnavailableBody: "Este enlace ha vencido o ha sido revocado.",
};

export const DOCUMENT_STRINGS: Record<DocumentLanguage, Record<DocumentStringKey, string>> = {
  en,
  es,
};

/** One generated customer-facing string in the document's language. */
export function docText(language: DocumentLanguage, key: DocumentStringKey): string {
  return DOCUMENT_STRINGS[language][key];
}

// ---------------------------------------------------------------------------
// Company-identity strings (white-label sweep, Dec 14 2026).
//
// A handful of generated strings name the SENDING company or its
// phone. Those cannot live in the static table above — the table is
// per-language only, and baking one company's name/phone into it put
// the platform operator's details on every subscriber's documents.
// These builders take the sending company's own identity (see
// src/lib/company-identity.ts) and omit the name/phone segment
// cleanly when the company has not set it. Dead-link strings (a
// token that resolved to nothing, so no company is known) stay in
// the table in company-neutral wording instead.
// ---------------------------------------------------------------------------

const cleanIdentityPart = (value: string | null | undefined): string =>
  typeof value === "string" ? value.trim() : "";

/** "Online payment is not yet available…" with the company's own phone. */
export function onlinePaymentUnavailable(
  language: DocumentLanguage,
  phone: string | null | undefined,
): string {
  const p = cleanIdentityPart(phone);
  if (language === "es")
    return p
      ? `El pago en línea aún no está disponible. Llame al ${p} para coordinar el pago.`
      : "El pago en línea aún no está disponible.";
  return p
    ? `Online payment is not yet available. Call ${p} to arrange payment.`
    : "Online payment is not yet available.";
}

/** "Online payment is not ready yet…" with the company's own phone. */
export function paymentSetupIncomplete(
  language: DocumentLanguage,
  phone: string | null | undefined,
): string {
  const p = cleanIdentityPart(phone);
  if (language === "es")
    return p
      ? `El pago en línea aún no está listo. La empresa debe completar la dirección de su cuenta de pagos. Llame al ${p} para coordinar el pago.`
      : "El pago en línea aún no está listo. La empresa debe completar la dirección de su cuenta de pagos.";
  return p
    ? `Online payment is not ready yet. The business needs to complete its payment account address setup. Call ${p} to arrange payment.`
    : "Online payment is not ready yet. The business needs to complete its payment account address setup.";
}

/** The WhatsApp invoice opener, naming the sending company. */
export function whatsappInvoiceLine(
  language: DocumentLanguage,
  companyName: string | null | undefined,
): string {
  const name = cleanIdentityPart(companyName);
  if (language === "es") return name ? `Su factura de ${name}:` : "Su factura:";
  return name ? `Your ${name} invoice:` : "Your invoice:";
}

/** The post-signing follow-up line, naming the sending company. */
export function signedFollowUp(
  language: DocumentLanguage,
  companyName: string | null | undefined,
): string {
  const name = cleanIdentityPart(companyName);
  if (language === "es")
    return name
      ? `${name} se comunicará con usted para coordinar los próximos pasos.`
      : "Su empresa de techos se comunicará con usted para coordinar los próximos pasos.";
  return name
    ? `${name} will be in touch about next steps.`
    : "Your roofing company will be in touch about next steps.";
}

/**
 * The ESIGN consent sentence. The call-to-paper-copy clause carries
 * the sending company's name and phone; each part drops out cleanly
 * when the company has not set it.
 */
export function consentLabel(
  language: DocumentLanguage,
  companyName: string | null | undefined,
  phone: string | null | undefined,
): string {
  const name = cleanIdentityPart(companyName);
  const p = cleanIdentityPart(phone);
  if (language === "es") {
    const call =
      name && p
        ? `llamar a ${name} al ${p} para solicitar una copia en papel.`
        : name
          ? `llamar a ${name} para solicitar una copia en papel.`
          : p
            ? `llamar al ${p} para solicitar una copia en papel.`
            : "solicitar una copia en papel.";
    return `Acepto firmar esta propuesta electrónicamente. Entiendo que mi firma electrónica es el equivalente legal de mi firma manuscrita, que recibiré una copia firmada y que puedo ${call}`;
  }
  const call =
    name && p
      ? `call ${name} at ${p} to request a paper copy instead.`
      : name
        ? `call ${name} to request a paper copy instead.`
        : p
          ? `call ${p} to request a paper copy instead.`
          : "request a paper copy instead.";
  return `I agree to sign this proposal electronically. I understand my electronic signature is the legal equivalent of my handwritten signature, that I will receive a signed copy, and that I can ${call}`;
}

/**
 * Spanish labels for the CRM's own roof categories. The category is a
 * CRM-generated value (a fixed enum the roofer picks from), not
 * roofer-typed text, so it translates with the document. Unknown
 * values pass through untouched.
 */
export const ROOF_CATEGORY_LABELS_ES: Record<(typeof ROOF_CATEGORIES)[number], string> = {
  "Metal Roof": "Techo de metal",
  "Tile Roof": "Techo de teja",
  "Shingle Roof": "Techo de tejas asfálticas",
  TPO: "TPO",
  "Flat Roof": "Techo plano",
  "Roof Replacement": "Reemplazo de techo",
  "Roof Repairs": "Reparaciones de techo",
  Gutters: "Canales de lluvia",
  Other: "Otro",
};

export function categoryLabel(category: string, language: DocumentLanguage): string {
  if (language === "en") return category;
  return (ROOF_CATEGORY_LABELS_ES as Record<string, string>)[category] ?? category;
}

/**
 * A YYYY-MM-DD document date. English keeps the exact historic
 * rendering (the raw ISO date the PDFs and pages have always shown);
 * Spanish renders the long form a Miami homeowner expects, e.g.
 * "14 de diciembre de 2026". Unparseable input passes through as-is.
 */
export function formatDocumentDate(isoDate: string, language: DocumentLanguage): string {
  if (language === "en") return isoDate;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat("es", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * A full timestamp (the proposal sign-off date). English keeps the
 * exact historic rendering (the viewer's default locale string);
 * Spanish renders in Spanish.
 */
export function formatDocumentDateTime(iso: string, language: DocumentLanguage): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return language === "es" ? date.toLocaleString("es") : date.toLocaleString();
}

/**
 * Spanish twin of starterScope (proposal-schema): the same
 * CRM-generated boilerplate in Spanish, headed by the category's
 * Spanish label. The closing line still invites the roofer's own
 * project-specific wording — text they type is never translated.
 */
export function starterScopeEs(category: string) {
  return `${categoryLabel(category, "es")}\n\nAlcance del proyecto\n• Medición del techo y evaluación del techo existente\n• Sistema de techado propuesto y especificaciones de materiales\n• Detalles de la base, los tapajuntas y la ventilación\n• Alcance de la instalación y limpieza del sitio\n\nAgregue las cantidades, exclusiones y selecciones de materiales específicas del proyecto.`;
}

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { measureDrawing, type RoofDrawing } from "@/lib/roof-geometry";
import type { PermitChecklistResult } from "@/lib/permit-jurisdiction-checklists";

export interface PermitPacketData {
  company?: {
    companyName?: string | null;
    legalName?: string | null;
    addressLine?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
    qualifierName?: string | null;
    cccLicenseNumber?: string | null;
    phone?: string | null;
    email?: string | null;
    qualifierPhone?: string | null;
    qualifierEmail?: string | null;
  };
  ownerName?: string | null;
  ownerEmail?: string | null;
  ownerPhone?: string | null;
  ownerMailingAddress?: string | null;
  folioNumber?: string | null;
  legalDescription?: string | null;
  processNumber?: string | null;
  roofSystem?: string | null;
  underlayment?: string | null;
  attachmentMethod?: string | null;
  contractValueCents?: number | null;
  roofSquares?: number | null;
  roofPitchSummary?: string | null;
  /** Plain-language list of required information still missing, if computed. */
  missingInfo?: string[];
  roofDrawing?: RoofDrawing | null;
  jurisdictionChecklist?: Pick<
    PermitChecklistResult,
    "items" | "requiredRoofingSections" | "authorityConfirmed" | "codeReferenceCurrent" | "warnings"
  > | null;
  officialFormNames?: string[];
  officialFormSources?: string[];
  jobTitle: string;
  propertyAddress: string;
  jurisdiction: string;
  permitType: string;
  permitNumber?: string | null;
  status: string;
  portalUrl?: string | null;
  submittedAt?: string | null;
  issuedAt?: string | null;
  expiresAt?: string | null;
  feeCents?: number | null;
  applicationNotes?: string | null;
  documents?: string[];
  productApprovals?: Array<{
    kind: string;
    number: string;
    manufacturer: string;
    productName: string;
    status: string;
    expiresOn?: string | null;
    hvhzStatus?: string | null;
    codeEdition?: string | null;
  }>;
  /** The roof assembly named on the application (roof_assemblies), with its
   *  bill of materials resolved against the material catalog. Absent for
   *  applications that carry no assembly — those packets render as before. */
  assembly?: {
    name: string;
    system: string;
    description?: string | null;
    items: Array<{
      item: string;
      unit: string;
      qtyRule: string;
      waste: boolean;
      note?: string | null;
      /** Product-approval / NOA text carried in the catalog description. */
      approvalInfo?: string | null;
    }>;
  } | null;
  noticeOfCommencement?: {
    assessmentStatus: string;
    recordingStatus: string;
    contractValueCents?: number | null;
    thresholdAmountCents?: number | null;
    recordingCounty?: string | null;
    instrumentNumber?: string | null;
    recordedOn?: string | null;
    assessmentBasis?: string | null;
  } | null;
  /** Approval references the materials catalog carries for this job's products. */
  catalogApprovals?: Array<{
    kind: string;
    number: string;
    item: string;
    system: string;
  }>;
  /** Verified official links for this permit (portal only when recorded). */
  officialLinks?: {
    portalUrl?: string | null;
    floridaProductApprovalSearchUrl: string;
    miamiDadeNoaSearchUrl: string;
    recordsSearch?: { label: string; url: string } | null;
  } | null;
  /** Human-confirmed status lines for the two signable papers. */
  documentStatuses?: {
    noticeOfCommencement: string;
    nailingAffidavit: string;
  } | null;
  inspections: Array<{
    type: string;
    status: string;
    scheduledAt?: string | null;
    completedAt?: string | null;
    confirmationNumber?: string | null;
    notes?: string | null;
  }>;
}

function display(value?: string | null) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/**
 * Permit expiration dates are PostgreSQL DATE values, not timestamps.
 * Parse their calendar components directly so the date cannot shift to the
 * previous day when a browser is in a timezone west of UTC.
 */
export function displayPermitDate(value?: string | null) {
  if (!value) return "Not recorded";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day), 12);
  if (
    date.getFullYear() !== Number(year) ||
    date.getMonth() !== Number(month) - 1 ||
    date.getDate() !== Number(day)
  )
    return value;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

export async function createPermitPacketPdf(data: PermitPacketData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageSize: [number, number] = [612, 792];
  const margin = 48;
  const lineHeight = 16;
  let page = pdf.addPage(pageSize);
  let y = page.getHeight() - margin;

  const addPage = () => {
    page = pdf.addPage(pageSize);
    y = page.getHeight() - margin;
  };
  const ensureSpace = (height = lineHeight) => {
    if (y - height < margin) addPage();
  };
  const write = (
    value: string,
    options: { strong?: boolean; size?: number; color?: ReturnType<typeof rgb> } = {},
  ) => {
    const size = options.size ?? 10;
    const font = options.strong ? bold : regular;
    const maxWidth = page.getWidth() - margin * 2;
    const tokens = value.split(/\s+/).flatMap((word) => {
      if (font.widthOfTextAtSize(word, size) <= maxWidth) return [word];
      const chunks: string[] = [];
      let chunk = "";
      for (const character of word) {
        const candidate = chunk + character;
        if (chunk && font.widthOfTextAtSize(candidate, size) > maxWidth) {
          chunks.push(chunk);
          chunk = character;
        } else {
          chunk = candidate;
        }
      }
      if (chunk) chunks.push(chunk);
      return chunks;
    });
    let line = "";
    for (const token of tokens) {
      const candidate = line ? line + " " + token : token;
      if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
        ensureSpace(size + 5);
        page.drawText(line, {
          x: margin,
          y,
          size,
          font,
          color: options.color ?? rgb(0.12, 0.16, 0.22),
        });
        y -= lineHeight;
        line = token;
      } else line = candidate;
    }
    ensureSpace(size + 5);
    page.drawText(line, {
      x: margin,
      y,
      size,
      font,
      color: options.color ?? rgb(0.12, 0.16, 0.22),
    });
    y -= lineHeight;
  };
  const gap = (amount = 8) => {
    y -= amount;
  };

  write("ROOFER MASTERS | PERMIT RECORD SUMMARY", { strong: true, size: 16 });
  write(
    "Summary made by the CRM — NOT an official city or county permit, approval, or inspection certificate.",
    {
      strong: true,
      size: 9,
      color: rgb(0.65, 0.16, 0.12),
    },
  );
  gap(10);
  write("ROOFING CONTRACTOR / QUALIFIER", { strong: true, size: 12 });
  write(`Company: ${data.company?.legalName || data.company?.companyName || "Not recorded"}`);
  const companyAddress = [
    data.company?.addressLine,
    [data.company?.city, data.company?.state].filter(Boolean).join(", "),
    data.company?.zip,
  ]
    .filter((part) => part && part.trim())
    .join(" ");
  write(`Company address: ${companyAddress || "Not recorded"}`);
  write(
    `Company phone: ${data.company?.phone || "Not recorded"} | Company email: ${data.company?.email || "Not recorded"}`,
  );
  write(`Qualifier: ${data.company?.qualifierName || "Not recorded"}`);
  write(`Florida CCC license: ${data.company?.cccLicenseNumber || "Not recorded"}`);
  write(
    `Qualifier phone: ${data.company?.qualifierPhone || "Not recorded"} | Qualifier email: ${data.company?.qualifierEmail || "Not recorded"}`,
  );
  gap();
  write("PROPERTY & JOB", { strong: true, size: 12 });
  write(`Job: ${data.jobTitle || "Not recorded"}`);
  write(`Property address: ${data.propertyAddress || "Not recorded"}`);
  write(`Property owner: ${data.ownerName || "Not recorded"}`);
  write(
    `Owner phone: ${data.ownerPhone || "Not recorded"} | Owner email: ${data.ownerEmail || "Not recorded"}`,
  );
  write(`Owner mailing address: ${data.ownerMailingAddress || "Not recorded"}`);
  write(`Folio number: ${data.folioNumber || "Not recorded"}`);
  write(`Legal description: ${data.legalDescription || "Not recorded"}`);
  gap();
  write("PERMIT APPLICATION", { strong: true, size: 12 });
  write(`Jurisdiction: ${data.jurisdiction}`);
  write(`Permit type: ${data.permitType}`);
  write(`Permit number: ${data.permitNumber || "Not recorded"}`);
  write(`Process number: ${data.processNumber || "Not recorded"}`);
  write(`Roofing system: ${data.roofSystem || "Not recorded"}`);
  write(`Underlayment: ${data.underlayment || "Not recorded"}`);
  write(`Attachment method: ${data.attachmentMethod || "Not recorded"}`);
  write(
    `Roof squares (measured): ${data.roofSquares == null ? "Not recorded" : data.roofSquares.toFixed(2)}`,
  );
  write(`Roof pitch (measured): ${data.roofPitchSummary || "Not recorded"}`);
  write(
    `Contract value: ${data.contractValueCents == null ? "Not recorded" : (data.contractValueCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}`,
  );
  write(`CRM status: ${data.status.replaceAll("_", " ")}`);
  write(`Submission recorded: ${display(data.submittedAt)}`);
  write(`Issue date recorded: ${display(data.issuedAt)}`);
  write(`Expiration date: ${displayPermitDate(data.expiresAt)}`);
  write(
    `Fee recorded: ${data.feeCents == null ? "Not recorded" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(data.feeCents / 100)}`,
  );
  write(`Portal URL entered: ${data.portalUrl || "Not recorded"}`);
  gap();
  write("PRODUCT APPROVAL EVIDENCE", { strong: true, size: 12 });
  if (!data.productApprovals?.length && !data.catalogApprovals?.length)
    write("No product approval references attached.");
  for (const approval of data.productApprovals ?? []) {
    write(`${approval.kind.replaceAll("_", " ")} — ${approval.number}`, { strong: true });
    write(`Product: ${approval.manufacturer} ${approval.productName}`);
    write(
      `Recorded status: ${approval.status.replaceAll("_", " ")} | HVHZ: ${approval.hvhzStatus || "Not recorded"} | Code edition: ${approval.codeEdition || "Not recorded"}`,
    );
    write(`Expiration: ${displayPermitDate(approval.expiresOn)}`);
  }
  if (data.catalogApprovals?.length) {
    gap(4);
    write("From the materials catalog (check against the official search before filing):", {
      strong: true,
    });
    for (const reference of data.catalogApprovals) {
      write(
        `${reference.kind.replaceAll("_", " ")} — ${reference.number} · ${reference.item} (${reference.system})`,
      );
    }
  }
  if (data.assembly) {
    gap();
    write("ROOF ASSEMBLY — BILL OF MATERIALS", { strong: true, size: 12 });
    write(`Assembly: ${data.assembly.name} (${data.assembly.system})`, { strong: true });
    if (data.assembly.description) write(data.assembly.description);
    for (const line of data.assembly.items) {
      write(`• ${line.item}${line.unit ? ` (${line.unit})` : ""}`, { strong: true });
      write(`Quantity rule: ${line.qtyRule}${line.waste ? " + waste" : ""}`);
      if (line.note) write(`Note: ${line.note}`);
      if (line.approvalInfo) write(`Product information: ${line.approvalInfo}`);
    }
    if (!data.assembly.items.length) write("No materials are listed on this assembly yet.");
  }
  gap();
  write("NOTICE OF COMMENCEMENT", { strong: true, size: 12 });
  if (!data.noticeOfCommencement) write("No NOC assessment record attached.");
  else {
    const noc = data.noticeOfCommencement;
    write(
      `Assessment: ${noc.assessmentStatus.replaceAll("_", " ")} | Recording: ${noc.recordingStatus.replaceAll("_", " ")}`,
    );
    write(
      `Contract value: ${noc.contractValueCents == null ? "Not recorded" : (noc.contractValueCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}`,
    );
    write(
      `Recorded threshold: ${noc.thresholdAmountCents == null ? "Not recorded" : (noc.thresholdAmountCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}`,
    );
    write(
      `County: ${noc.recordingCounty || "Not recorded"} | Instrument: ${noc.instrumentNumber || "Not recorded"} | Recorded: ${displayPermitDate(noc.recordedOn)}`,
    );
    if (noc.assessmentBasis) write(`Assessment basis: ${noc.assessmentBasis}`);
  }
  if (data.documentStatuses) {
    gap();
    write("SIGNABLE DOCUMENTS — STATUS", { strong: true, size: 12 });
    write(`Notice of Commencement: ${data.documentStatuses.noticeOfCommencement}`);
    write(`Roof deck nailing affidavit: ${data.documentStatuses.nailingAffidavit}`);
    write(
      "Statuses are recorded only when staff confirm them. The CRM prepares and tracks these papers; it does not sign, notarize, or record them.",
      { size: 9 },
    );
  }
  gap();
  write("ATTACHED DOCUMENTS", { strong: true, size: 12 });
  if (!data.documents?.length) write("No permit documents attached.");
  for (const documentName of data.documents ?? []) write(`• ${documentName}`);
  gap();
  write("INSPECTIONS", { strong: true, size: 12 });
  if (!data.inspections.length) write("No inspection records are attached to this application.");
  for (const item of data.inspections) {
    write(`${item.type} — ${item.status.replaceAll("_", " ")}`, { strong: true });
    write(`Scheduled: ${display(item.scheduledAt)} | Completed: ${display(item.completedAt)}`);
    write(`Confirmation number: ${item.confirmationNumber || "Not recorded"}`);
    if (item.notes) write(`Notes: ${item.notes}`);
    gap(4);
  }
  gap();
  write("APPLICATION NOTES", { strong: true, size: 12 });
  write(data.applicationNotes || "No application notes recorded.");
  if (data.jurisdictionChecklist) {
    gap(10);
    write("JURISDICTION SUBMITTAL CHECKLIST", { strong: true, size: 12 });
    write(
      `Authority confirmed in CRM: ${data.jurisdictionChecklist.authorityConfirmed ? "Yes" : "No — verify parcel / municipality"}`,
    );
    write(
      `Code reference current: ${data.jurisdictionChecklist.codeReferenceCurrent ? "Yes" : "No — verify current code and forms"}`,
    );
    if (data.jurisdictionChecklist.requiredRoofingSections.length)
      write(
        `Required roofing sections: ${data.jurisdictionChecklist.requiredRoofingSections.join(", ")}`,
      );
    for (const warning of data.jurisdictionChecklist.warnings) write(`WARNING: ${warning}`);
    for (const item of data.jurisdictionChecklist.items) {
      write(`• ${item.label}`, { strong: true });
      write(item.detail);
      write(`Applies when: ${item.appliesWhen}`);
      write(`Official source: ${item.sourceUrl}`, { size: 8 });
    }
  }
  if (data.officialFormNames?.length || data.officialFormSources?.length) {
    gap(10);
    write("OFFICIAL CITY / COUNTY FORMS TO COMPLETE / UPLOAD", { strong: true, size: 12 });
    write(
      "These are the official forms for this city or county and this roof work. Download the ones that apply, fill them out, and upload the finished copies. This summary does not replace them.",
    );
    for (const formName of data.officialFormNames ?? []) write(`• ${formName}`);
    for (const sourceUrl of data.officialFormSources ?? [])
      write(`Official form source: ${sourceUrl}`, { size: 8 });
  }
  if (data.officialLinks) {
    gap(10);
    write("OFFICIAL LINKS", { strong: true, size: 12 });
    write(`Official portal: ${data.officialLinks.portalUrl || "Not recorded"}`, { size: 9 });
    write(
      `Florida Product Approval search: ${data.officialLinks.floridaProductApprovalSearchUrl}`,
      {
        size: 9,
      },
    );
    write(`Miami-Dade NOA search: ${data.officialLinks.miamiDadeNoaSearchUrl}`, { size: 9 });
    if (data.officialLinks.recordsSearch)
      write(`${data.officialLinks.recordsSearch.label}: ${data.officialLinks.recordsSearch.url}`, {
        size: 9,
      });
  }
  if (data.missingInfo?.length) {
    gap(10);
    write("MISSING INFORMATION — COMPLETE BEFORE SUBMITTING", {
      strong: true,
      size: 12,
      color: rgb(0.65, 0.16, 0.12),
    });
    write(
      "The items below were blank when this packet was made. They are listed as missing — nothing was made up.",
    );
    for (const item of data.missingInfo) write(`• ${item}`);
  }
  gap(12);
  write("ROOF PLAN STATUS", { strong: true, size: 12 });
  write(
    data.roofDrawing
      ? "Measured roof diagram included from the saved roof drawing."
      : "No roof diagram included: link a saved measured roof drawing to this job before submitting.",
  );
  gap(12);
  write(`Generated from the Roofer Masters CRM on ${new Date().toLocaleString()}.`, { size: 8 });
  write(
    "Double-check all permit numbers, dates, fees, and inspection results against the building department's own records.",
    { size: 8 },
  );
  return pdf.save();
}

/**
 * Adds a true plan-view drawing from the saved measured roof planes.
 * Coordinates are projected from each plane's measured local-foot geometry;
 * no synthetic roof outline or inferred dimensions are generated.
 */
async function appendMeasuredRoofDiagram(pdf: PDFDocument, drawing: RoofDrawing) {
  const measured = measureDrawing(drawing);
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const margin = 48;
  page.drawText("MEASURED ROOF PLAN", {
    x: margin,
    y: 744,
    size: 16,
    font: bold,
    color: rgb(0.08, 0.16, 0.28),
  });
  page.drawText(
    "Drawing made by the CRM from the saved roof measurements — check it against the real roof and the building department's requirements.",
    {
      x: margin,
      y: 725,
      size: 8,
      font,
      color: rgb(0.35, 0.38, 0.42),
    },
  );

  const points = drawing.planes.flatMap((plane) => plane.points);
  if (!points.length) throw new Error("A measured roof diagram requires at least one roof plane.");
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minZ = Math.min(...points.map((point) => point.z));
  const maxZ = Math.max(...points.map((point) => point.z));
  const spanX = Math.max(maxX - minX, 0.01);
  const spanZ = Math.max(maxZ - minZ, 0.01);
  const plot = { x: 76, y: 300, width: 460, height: 390 };
  const scale = Math.min(plot.width / spanX, plot.height / spanZ);
  const offsetX = plot.x + (plot.width - spanX * scale) / 2;
  const offsetY = plot.y + (plot.height - spanZ * scale) / 2;
  const project = (point: { x: number; z: number }) => ({
    x: offsetX + (point.x - minX) * scale,
    y: offsetY + (point.z - minZ) * scale,
  });

  const palette: Record<string, ReturnType<typeof rgb>> = {
    eave: rgb(0.08, 0.35, 0.62),
    rake: rgb(0.16, 0.48, 0.72),
    ridge: rgb(0.72, 0.22, 0.16),
    hip: rgb(0.12, 0.48, 0.3),
    valley: rgb(0.62, 0.35, 0.12),
    other: rgb(0.35, 0.35, 0.38),
  };

  drawing.planes.forEach((plane) => {
    const vertices = plane.points.map(project);
    for (let i = 0; i < vertices.length; i++) {
      const start = vertices[i]!;
      const end = vertices[(i + 1) % vertices.length]!;
      const edgeType = plane.edges[i] ?? "other";
      page.drawLine({
        start,
        end,
        thickness: 2.2,
        color: palette[edgeType] ?? palette["other"]!,
      });
      const sourceStart = plane.points[i]!;
      const sourceEnd = plane.points[(i + 1) % plane.points.length]!;
      const planLength = Math.hypot(sourceEnd.x - sourceStart.x, sourceEnd.z - sourceStart.z);
      const dimensionLabel = planLength.toFixed(1) + " ft";
      const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 + 4 };
      page.drawText(dimensionLabel, {
        x: midpoint.x - font.widthOfTextAtSize(dimensionLabel, 6) / 2,
        y: midpoint.y,
        size: 6,
        font,
        color: rgb(0.22, 0.25, 0.29),
      });
    }
    const center = vertices.reduce(
      (acc, point) => ({
        x: acc.x + point.x / vertices.length,
        y: acc.y + point.y / vertices.length,
      }),
      { x: 0, y: 0 },
    );
    const detail = measured.planes.find((item) => item.id === plane.id);
    page.drawText(plane.name.slice(0, 28), {
      x: center.x - 30,
      y: center.y + 5,
      size: 8,
      font: bold,
      color: rgb(0.12, 0.16, 0.22),
    });
    if (detail) {
      page.drawText(`${detail.area.toFixed(1)} sq ft | ${detail.pitch.toFixed(1)}:12`, {
        x: center.x - 34,
        y: center.y - 7,
        size: 7,
        font,
        color: rgb(0.2, 0.24, 0.3),
      });
    }
  });

  page.drawText(
    `Measured area: ${measured.area.toFixed(1)} sq ft   |   ${measured.squares.toFixed(2)} squares   |   Waste: ${drawing.waste}%`,
    {
      x: margin,
      y: 270,
      size: 10,
      font: bold,
      color: rgb(0.08, 0.16, 0.28),
    },
  );
  page.drawText(
    `With waste: ${(measured.withWaste / 100).toFixed(2)} squares   |   Plan perimeter: ${measured.perimeter.toFixed(1)} LF`,
    {
      x: margin,
      y: 252,
      size: 9,
      font,
      color: rgb(0.2, 0.24, 0.3),
    },
  );
  page.drawText("EDGE LEGEND", { x: margin, y: 224, size: 9, font: bold });
  const edgeTypes = ["eave", "rake", "ridge", "hip", "valley", "other"] as const;
  edgeTypes.forEach((type, index) => {
    const x = margin + (index % 3) * 170;
    const y = 204 - Math.floor(index / 3) * 18;
    page.drawLine({
      start: { x, y: y + 3 },
      end: { x: x + 20, y: y + 3 },
      thickness: 3,
      color: palette[type]!,
    });
    page.drawText(`${type}: ${measured.edges[type].toFixed(1)} LF`, {
      x: x + 26,
      y,
      size: 8,
      font,
    });
  });
  page.drawText(
    `Roof type: ${drawing.roof_type} | Measurement basis: ${drawing.accuracy ?? "not specified"} | Site verified: ${drawing.verified ? "Yes" : "No"}`,
    {
      x: margin,
      y: 158,
      size: 8,
      font,
      color: rgb(0.25, 0.28, 0.32),
    },
  );
  page.drawText(
    "This is a top-down diagram of the roof measurements saved in the CRM. It is not a signed and sealed engineering drawing.",
    {
      x: margin,
      y: 140,
      size: 8,
      font,
      color: rgb(0.65, 0.16, 0.12),
    },
  );
  page.drawText(
    "Section B may also require drains, scuppers, parapets, elevated pressure zones, and signed/sealed plans. None of those are shown or guessed here.",
    {
      x: margin,
      y: 122,
      size: 7,
      font,
      color: rgb(0.35, 0.38, 0.42),
    },
  );
}

export interface PermitPacketAttachment {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

/**
 * Creates a single filing bundle: CRM preparation cover sheet followed by
 * the measured roof plan (when saved geometry is available), then the actual
 * uploaded PDF/JPEG/PNG source documents in upload order. It never fabricates
 * official municipality forms or missing roof measurements.
 */
export async function assemblePermitPacketPdf(
  data: PermitPacketData,
  attachments: PermitPacketAttachment[],
): Promise<Uint8Array> {
  const coverBytes = await createPermitPacketPdf(data);
  const output = await PDFDocument.load(coverBytes);
  if (data.roofDrawing) await appendMeasuredRoofDiagram(output, data.roofDrawing);
  for (const attachment of attachments) {
    const type = attachment.contentType.toLowerCase();
    if (type === "application/pdf" || attachment.name.toLowerCase().endsWith(".pdf")) {
      const source = await PDFDocument.load(attachment.bytes);
      const pages = await output.copyPages(source, source.getPageIndices());
      pages.forEach((page) => output.addPage(page));
      continue;
    }
    const page = output.addPage([612, 792]);
    const image =
      type === "image/png" || /\.png$/i.test(attachment.name)
        ? await output.embedPng(attachment.bytes)
        : type === "image/jpeg" || type === "image/jpg" || /\.jpe?g$/i.test(attachment.name)
          ? await output.embedJpg(attachment.bytes)
          : null;
    if (!image) throw new Error(`Unsupported permit attachment: ${attachment.name}`);
    const maxWidth = 516;
    const maxHeight = 696;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawText(attachment.name.slice(0, 100), { x: 48, y: 744, size: 10 });
    page.drawImage(image, { x: (612 - width) / 2, y: (792 - height) / 2 - 12, width, height });
  }
  return output.save();
}

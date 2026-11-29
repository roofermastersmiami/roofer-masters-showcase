import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { measureDrawing, type RoofDrawing } from "@/lib/roof-geometry";
import type { PermitChecklistResult } from "@/lib/permit-jurisdiction-checklists";

export interface PermitPacketData {
  company?: { companyName?: string | null; qualifierName?: string | null; cccLicenseNumber?: string | null; phone?: string | null; email?: string | null };
  roofDrawing?: RoofDrawing | null;
  jurisdictionChecklist?: Pick<PermitChecklistResult, "items" | "requiredRoofingSections" | "authorityConfirmed" | "codeReferenceCurrent" | "warnings"> | null;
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
    "CRM-generated summary — NOT an official municipal permit, approval, or inspection certificate.",
    {
      strong: true,
      size: 9,
      color: rgb(0.65, 0.16, 0.12),
    },
  );
  gap(10);
  write("ROOFING CONTRACTOR / QUALIFIER", { strong: true, size: 12 });
  write(`Company: ${data.company?.companyName || "Roofer Masters"}`);
  write(`Qualifier: ${data.company?.qualifierName || "Not recorded"}`);
  write(`Florida CCC license: ${data.company?.cccLicenseNumber || "Not recorded"}`);
  write(`Phone: ${data.company?.phone || "Not recorded"} | Email: ${data.company?.email || "Not recorded"}`);
  gap();
  write("PROPERTY & JOB", { strong: true, size: 12 });
  write(`Job: ${data.jobTitle || "Not recorded"}`);
  write(`Property address: ${data.propertyAddress || "Not recorded"}`);
  gap();
  write("PERMIT APPLICATION", { strong: true, size: 12 });
  write(`Jurisdiction: ${data.jurisdiction}`);
  write(`Permit type: ${data.permitType}`);
  write(`Permit number: ${data.permitNumber || "Not recorded"}`);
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
  if (!data.productApprovals?.length) write("No product approval references attached.");
  for (const approval of data.productApprovals ?? []) {
    write(`${approval.kind.replaceAll("_", " ")} — ${approval.number}`, { strong: true });
    write(`Product: ${approval.manufacturer} ${approval.productName}`);
    write(
      `Recorded status: ${approval.status.replaceAll("_", " ")} | HVHZ: ${approval.hvhzStatus || "Not recorded"} | Code edition: ${approval.codeEdition || "Not recorded"}`,
    );
    write(`Expiration: ${displayPermitDate(approval.expiresOn)}`);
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
    write(`Authority confirmed in CRM: ${data.jurisdictionChecklist.authorityConfirmed ? "Yes" : "No — verify parcel / municipality"}`);
    write(`Code reference current: ${data.jurisdictionChecklist.codeReferenceCurrent ? "Yes" : "No — verify current code and forms"}`);
    if (data.jurisdictionChecklist.requiredRoofingSections.length)
      write(`Required roofing sections: ${data.jurisdictionChecklist.requiredRoofingSections.join(", ")}`);
    for (const warning of data.jurisdictionChecklist.warnings) write(`WARNING: ${warning}`);
    for (const item of data.jurisdictionChecklist.items) {
      write(`• ${item.label}`, { strong: true });
      write(item.detail);
      write(`Applies when: ${item.appliesWhen}`);
      write(`Official source: ${item.sourceUrl}`, { size: 8 });
    }
  }
  gap(12);
  write("ROOF PLAN STATUS", { strong: true, size: 12 });
  write(data.roofDrawing ? "Measured roof diagram included from the saved roof drawing." : "No roof diagram included: link a saved measured roof drawing to this job before submitting.");
  gap(12);
  write(`Generated from the Roofer Masters CRM on ${new Date().toLocaleString()}.`, { size: 8 });
  write(
    "Verify all permit numbers, dates, fees, and inspection outcomes against the issuing authority's original records.",
    { size: 8 },
  );
  return pdf.save();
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
    const image = type === "image/png" || /\.png$/i.test(attachment.name)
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

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/**
 * The two signable papers of a roofing permit, generated pre-filled from
 * CRM data: the Florida Notice of Commencement and the HVHZ roof deck
 * nailing affidavit.
 *
 * Honesty rules, enforced here:
 * - A value the CRM does not hold prints as a blank line to complete by
 *   hand — never as an invented value. (The packet summary and the
 *   readiness panel are where missing data is flagged as "Not recorded".)
 * - No license number, folio, legal description, NOA number, or recording
 *   detail is ever fabricated; qualifier fields print exactly what the
 *   company permit settings hold.
 * - These PDFs are CRM-prepared documents in the statutory / code form.
 *   They are not official county forms and not legal advice; the official
 *   municipal application forms stay linked, never cloned.
 */

export interface PermitDocumentData {
  companyName?: string | null;
  companyAddress?: string | null;
  companyPhone?: string | null;
  companyEmail?: string | null;
  qualifierName?: string | null;
  cccLicenseNumber?: string | null;
  ownerName?: string | null;
  ownerMailingAddress?: string | null;
  propertyAddress?: string | null;
  legalDescription?: string | null;
  folioNumber?: string | null;
  permitNumber?: string | null;
  jurisdictionName?: string | null;
  /** County the property sits in (for the State/County lines). */
  county?: string | null;
  permitType?: string | null;
  roofSystem?: string | null;
  underlayment?: string | null;
}

const BLANK = "______________________________";
const SHORT_BLANK = "________________";

function fill(value?: string | null, blank: string = BLANK): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : blank;
}

/** Minimal wrapped-text writer shared by the two documents. */
async function createWriter(pdf: PDFDocument) {
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageSize: [number, number] = [612, 792];
  const margin = 54;
  const lineHeight = 15;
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
    options: {
      strong?: boolean;
      size?: number;
      center?: boolean;
      color?: ReturnType<typeof rgb>;
    } = {},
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
        } else chunk = candidate;
      }
      if (chunk) chunks.push(chunk);
      return chunks;
    });
    let line = "";
    const flush = (text: string) => {
      ensureSpace(size + 5);
      const x = options.center
        ? margin + (maxWidth - font.widthOfTextAtSize(text, size)) / 2
        : margin;
      page.drawText(text, {
        x,
        y,
        size,
        font,
        color: options.color ?? rgb(0.1, 0.12, 0.16),
      });
      y -= lineHeight;
    };
    for (const token of tokens) {
      const candidate = line ? `${line} ${token}` : token;
      if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
        flush(line);
        line = token;
      } else line = candidate;
    }
    flush(line);
  };
  const gap = (amount = 8) => {
    y -= amount;
  };
  const rule = () => {
    gap(2);
    ensureSpace(10);
    page.drawLine({
      start: { x: margin, y },
      end: { x: page.getWidth() - margin, y },
      thickness: 0.75,
      color: rgb(0.55, 0.58, 0.62),
    });
    y -= 12;
  };
  return { write, gap, rule };
}

type DocumentWrite = (
  value: string,
  options?: { strong?: boolean; size?: number; center?: boolean },
) => void;

function notarySealLine(write: DocumentWrite) {
  write("Personally Known __________  OR  Produced Identification __________");
  write(`Type of Identification Produced: ${BLANK}`);
  write("[ NOTARIAL SEAL ]");
}

/**
 * Notice of Commencement in the statutory form of Fla. Stat. § 713.13(1)(d),
 * filled with CRM data. The owner signs personally (§ 713.13(1)(g)); the
 * signed, notarized original is recorded with the Clerk of Court and a
 * certified copy is posted at the job site before the first inspection.
 */
export async function createNoticeOfCommencementPdf(data: PermitDocumentData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { write, gap, rule } = await createWriter(pdf);

  write(`Permit No. ${fill(data.permitNumber, SHORT_BLANK)}`, { size: 10 });
  write(`Tax Folio No. ${fill(data.folioNumber, SHORT_BLANK)}`, { size: 10 });
  gap(6);
  write("NOTICE OF COMMENCEMENT", { strong: true, size: 15, center: true });
  gap(4);
  write("State of Florida", { center: true });
  write(`County of ${fill(data.county, SHORT_BLANK)}`, { center: true });
  gap(8);
  write(
    "The undersigned hereby gives notice that improvement will be made to certain real property, and in accordance with Chapter 713, Florida Statutes, the following information is provided in this Notice of Commencement.",
  );
  gap(6);
  write(`1. Description of property: ${fill(data.legalDescription)}`, { strong: false });
  write(`   Street address: ${fill(data.propertyAddress)}`);
  const improvement =
    [
      data.permitType?.trim(),
      data.roofSystem?.trim() ? `${data.roofSystem.trim()} roof system` : null,
      data.underlayment?.trim() ? `underlayment: ${data.underlayment.trim()}` : null,
    ]
      .filter(Boolean)
      .join(" — ") || null;
  write(`2. General description of improvement: ${fill(improvement)}`);
  write("3. Owner information:");
  write(`   a. Name and address: ${fill(data.ownerName)}`);
  if (data.ownerMailingAddress?.trim()) write(`      Mailing address: ${data.ownerMailingAddress}`);
  write(`   b. Interest in property: ${BLANK}`);
  write(`   c. Name and address of fee simple titleholder (if other than Owner): ${BLANK}`);
  write(
    `4. a. Contractor: ${fill(data.companyName)}${data.companyAddress ? `, ${data.companyAddress}` : ""}`,
  );
  write(`   b. Contractor's phone number: ${fill(data.companyPhone, SHORT_BLANK)}`);
  write("5. Surety (if any):");
  write(`   a. Name and address: ${BLANK}`);
  write(`   b. Phone number: ${SHORT_BLANK}   c. Amount of bond: $ ${SHORT_BLANK}`);
  write(`6. a. Lender: ${BLANK}`);
  write(`   b. Lender's phone number: ${SHORT_BLANK}`);
  write(
    "7. Persons within the State of Florida designated by Owner upon whom notices or other documents may be served:",
  );
  write(`   a. Name and address: ${BLANK}`);
  write(`   b. Phone numbers of designated persons: ${SHORT_BLANK}`);
  write(
    "8. a. In addition to himself or herself, Owner designates the following person to receive a copy of the Lienor's Notice as provided in Section 713.13(1)(b), Florida Statutes:",
  );
  write(`   Name and address: ${BLANK}`);
  write(`   b. Phone number of person or entity designated by owner: ${SHORT_BLANK}`);
  write(
    "9. Expiration date of notice of commencement (the expiration date is 1 year from the date of recording unless a different date is specified):",
  );
  write(`   ${BLANK}`);
  gap(6);
  write(
    "WARNING TO OWNER: ANY PAYMENTS MADE BY THE OWNER AFTER THE EXPIRATION OF THE NOTICE OF COMMENCEMENT ARE CONSIDERED IMPROPER PAYMENTS UNDER CHAPTER 713, PART I, SECTION 713.13, FLORIDA STATUTES, AND CAN RESULT IN YOUR PAYING TWICE FOR IMPROVEMENTS TO YOUR PROPERTY. A NOTICE OF COMMENCEMENT MUST BE RECORDED AND POSTED ON THE JOB SITE BEFORE THE FIRST INSPECTION. IF YOU INTEND TO OBTAIN FINANCING, CONSULT WITH YOUR LENDER OR AN ATTORNEY BEFORE COMMENCING WORK OR RECORDING YOUR NOTICE OF COMMENCEMENT.",
    { size: 9, strong: true },
  );
  gap(10);
  write(
    "Under Florida law (Fla. Stat. 713.13(1)(g)), the owner must sign this Notice of Commencement personally; no one else may sign in the owner's stead.",
    { size: 9 },
  );
  gap(14);
  write(`${BLANK}`);
  write(
    "Signature of Owner or Lessee, or Owner's or Lessee's Authorized Officer/Director/Partner/Manager",
  );
  gap(8);
  write(`${fill(data.ownerName)}    Title/Office: ${SHORT_BLANK}`);
  write("Printed name of signatory");
  gap(12);
  rule();
  write(
    "The foregoing instrument was acknowledged before me by means of [ ] physical presence or [ ] online notarization, this __________ day of ____________________, 20______, by ______________________________, as ______________________________ (type of authority), for ______________________________ (name of party on behalf of whom the instrument was executed).",
  );
  gap(14);
  write(`${BLANK}`);
  write("Signature of Notary Public — State of Florida");
  gap(8);
  write(`${BLANK}`);
  write("Print, Type, or Stamp Commissioned Name of Notary Public");
  gap(6);
  notarySealLine(write);
  gap(10);
  rule();
  write(
    "Prepared from Roofer Masters CRM permit records. This document follows the statutory form of Fla. Stat. 713.13(1)(d) with CRM data filled in; it is not legal advice. Record the signed, notarized original with the Clerk of Court in the county where the property is located, and post a certified copy at the job site before the first inspection.",
    { size: 8 },
  );
  return pdf.save();
}

/**
 * Affidavit of Compliance with Roof Decking Attachment and Secondary Water
 * Barrier — the HVHZ "nailing affidavit". The qualifying agent certifies
 * the deck attachment (FBC Existing Building 706.7.1.1 / 706.7.1.2) and the
 * secondary water barrier (706.7.2), signs before a notary (jurat), and the
 * affidavit is given to the roofing inspector at the first inspection.
 */
export async function createNailingAffidavitPdf(data: PermitDocumentData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { write, gap, rule } = await createWriter(pdf);

  write("AFFIDAVIT OF COMPLIANCE WITH ROOF DECKING ATTACHMENT", {
    strong: true,
    size: 13,
    center: true,
  });
  write("AND SECONDARY WATER BARRIER", { strong: true, size: 13, center: true });
  write("(Roof deck nailing affidavit — High-Velocity Hurricane Zone)", {
    size: 9,
    center: true,
  });
  gap(10);
  write(`To: Building Official, ${fill(data.jurisdictionName)}`);
  gap(4);
  write(`Permit No.: ${fill(data.permitNumber, SHORT_BLANK)}`);
  write(`Jobsite address: ${fill(data.propertyAddress)}`);
  write(`Contractor: ${fill(data.companyName)}`);
  write(
    `Qualifying agent: ${fill(data.qualifierName)}   Florida CCC license no.: ${fill(data.cccLicenseNumber, SHORT_BLANK)}`,
  );
  write(
    `Roof system: ${fill(data.roofSystem, SHORT_BLANK)}   Underlayment / secondary water barrier: ${fill(data.underlayment, SHORT_BLANK)}`,
  );
  gap(10);
  write(
    `I, ${fill(data.qualifierName)}, the qualifying agent for ${fill(data.companyName)}, certify that the roof decking attachment and fasteners at the jobsite above have been strengthened and corrected in accordance with the Florida Building Code, Existing Building, Sections 706.7.1.1 or 706.7.1.2, and that a secondary water barrier has been provided in accordance with Section 706.7.2 of the Florida Building Code, Existing Building.`,
  );
  gap(16);
  write(`${BLANK}`);
  write("Signature of Qualifying Agent");
  gap(8);
  write(`${fill(data.qualifierName)}    Date: ${SHORT_BLANK}`);
  write("Printed name of Qualifying Agent");
  gap(12);
  rule();
  write("STATE OF FLORIDA");
  write(`COUNTY OF ${fill(data.county, SHORT_BLANK)}`);
  gap(6);
  write(
    "Sworn to (or affirmed) and subscribed before me by means of [ ] physical presence or [ ] online notarization, this __________ day of ____________________, 20______, by ______________________________, who is personally known to me or who has produced ______________________________ as identification.",
  );
  gap(14);
  write(`${BLANK}`);
  write("Signature of Notary Public — State of Florida");
  gap(8);
  write(`${BLANK}`);
  write("Print, Type, or Stamp Commissioned Name of Notary Public");
  gap(6);
  notarySealLine(write);
  gap(10);
  rule();
  write(
    "Prepared from Roofer Masters CRM permit records; this is a CRM-prepared affidavit, not an official county form. Give the signed, notarized affidavit to the roofing inspector at the first (roof deck / nailing) inspection.",
    { size: 8 },
  );
  return pdf.save();
}

/** The documents package: NOC first, then the nailing affidavit. */
export async function assemblePermitDocumentsPackagePdf(
  data: PermitDocumentData,
): Promise<Uint8Array> {
  const [nocBytes, affidavitBytes] = await Promise.all([
    createNoticeOfCommencementPdf(data),
    createNailingAffidavitPdf(data),
  ]);
  const output = await PDFDocument.create();
  for (const bytes of [nocBytes, affidavitBytes]) {
    const source = await PDFDocument.load(bytes);
    const pages = await output.copyPages(source, source.getPageIndices());
    pages.forEach((page) => output.addPage(page));
  }
  return output.save();
}

/** File names the generated documents use in the permit-documents bucket. */
export const PERMIT_DOCUMENT_FILE_NAMES = {
  noticeOfCommencement: "notice-of-commencement.pdf",
  nailingAffidavit: "roof-deck-nailing-affidavit.pdf",
  package: "permit-documents-package.pdf",
} as const;

/* ------------------------------------------------------------------ */
/* Sign → notarize → record status tracking                            */
/* ------------------------------------------------------------------ */

export type NocDocumentStatus = "not_started" | "prepared" | "signed" | "notarized" | "recorded";

export const NOC_DOCUMENT_STEPS: Array<{ status: NocDocumentStatus; label: string }> = [
  { status: "prepared", label: "Prepared" },
  { status: "signed", label: "Signed" },
  { status: "notarized", label: "Notarized" },
  { status: "recorded", label: "Recorded" },
];

export interface NocDocumentTrackingLike {
  recording_status: string;
  signed_on?: string | null;
  notarized_on?: string | null;
}

/**
 * Derive the NOC paper's place in Prepared → Signed → Notarized → Recorded
 * from human-confirmed tracking data only. "Recorded" comes solely from the
 * NOC tracking record, whose database guards require the clerk's county,
 * instrument number, and recording date — generation alone never advances
 * a document past "Prepared".
 */
export function nocDocumentStatus(
  noc: NocDocumentTrackingLike | null | undefined,
  packageGenerated: boolean,
): NocDocumentStatus {
  if (noc?.recording_status === "recorded") return "recorded";
  if (noc?.notarized_on) return "notarized";
  if (noc?.signed_on) return "signed";
  if (noc?.recording_status === "draft" || packageGenerated) return "prepared";
  return "not_started";
}

export type AffidavitDocumentStatus =
  | "not_prepared"
  | "prepared"
  | "signed"
  | "notarized"
  | "filed";

export const AFFIDAVIT_DOCUMENT_STEPS: Array<{
  status: Exclude<AffidavitDocumentStatus, "not_prepared">;
  label: string;
}> = [
  { status: "prepared", label: "Prepared" },
  { status: "signed", label: "Signed" },
  { status: "notarized", label: "Notarized" },
  { status: "filed", label: "Filed with inspector" },
];

export const AFFIDAVIT_STATUS_ORDER: AffidavitDocumentStatus[] = [
  "not_prepared",
  "prepared",
  "signed",
  "notarized",
  "filed",
];

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { documentHashInput, type ProposalOption } from "./proposal-signing";

/**
 * Server-only helpers for native proposal signing (migration 0108):
 * SHA-256 hashing (WebCrypto, available in the server runtime) and the
 * stamped signed-PDF generation. Never import from browser code.
 */

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return bytesToHex(new Uint8Array(digest));
}

/** Hash of the exact document version being signed (see documentHashInput). */
export async function proposalDocumentHash(parts: {
  proposalId: string;
  title: string;
  category: string;
  scope: string;
  terms: string;
  amount: string | number | null;
  filePath: string;
  pdfBytes: Uint8Array;
  option: ProposalOption | null;
}): Promise<string> {
  const pdfSha256 = await sha256Hex(parts.pdfBytes);
  return sha256Hex(documentHashInput({ ...parts, pdfSha256 }));
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const ink = rgb(0.1, 0.12, 0.15);
const muted = rgb(0.38, 0.42, 0.47);
const brand = rgb(0, 0.247, 0.416);

function money(cents: number): string {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

/**
 * The signed copy: the proposal PDF exactly as signed, plus a final
 * signature page carrying the signature image (drawn, or the typed
 * name rendered in script), the chosen option, and the audit summary
 * (signer, timestamp, method, consent, document hash). Additive only —
 * the original pages are never modified, so the signed copy always
 * shows the document the hash was computed over.
 */
export async function buildSignedProposalPdf(parts: {
  pdfBytes: Uint8Array;
  signerName: string;
  signedAtIso: string;
  method: "typed" | "drawn";
  signatureDataUrl: string;
  option: ProposalOption | null;
  documentHash: string;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.load(parts.pdfBytes);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const script = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const page = doc.addPage([612, 792]);
  let y = 738;
  page.drawText("SIGNED COPY", { x: 50, y, font: bold, size: 18, color: brand });
  y -= 26;
  page.drawText("This proposal was signed electronically through the Roofer Masters CRM.", {
    x: 50,
    y,
    font: regular,
    size: 10,
    color: muted,
  });
  y -= 34;
  if (parts.option) {
    page.drawText("Option selected", { x: 50, y, font: bold, size: 11, color: ink });
    y -= 18;
    page.drawText(`${parts.option.name} — ${money(parts.option.total_cents)}`, {
      x: 50,
      y,
      font: regular,
      size: 11,
      color: ink,
    });
    y -= 30;
  }
  page.drawText("Signature", { x: 50, y, font: bold, size: 11, color: ink });
  y -= 58;
  if (parts.method === "typed") {
    page.drawText(parts.signerName, { x: 54, y: y + 14, font: script, size: 28, color: ink });
  } else {
    const image = await doc.embedPng(dataUrlToBytes(parts.signatureDataUrl));
    const fit = image.scaleToFit(280, 52);
    page.drawImage(image, { x: 54, y, width: fit.width, height: fit.height });
  }
  page.drawLine({
    start: { x: 50, y: y - 6 },
    end: { x: 350, y: y - 6 },
    thickness: 0.75,
    color: muted,
  });
  y -= 44;
  const lines: Array<[string, string]> = [
    ["Signed by", parts.signerName],
    ["Signed at", new Date(parts.signedAtIso).toUTCString()],
    ["Signature method", parts.method === "typed" ? "Typed" : "Drawn"],
    [
      "Electronic consent",
      "Given before signing (ESIGN/UETA consent text shown on the signing page)",
    ],
    ["Document SHA-256", parts.documentHash],
  ];
  page.drawText("Audit summary", { x: 50, y, font: bold, size: 11, color: ink });
  y -= 20;
  for (const [label, value] of lines) {
    page.drawText(`${label}:`, { x: 50, y, font: bold, size: 9.5, color: ink });
    // The hash is 64 chars; draw it smaller so it fits the page width.
    const size = value.length > 60 ? 8 : 9.5;
    page.drawText(value, { x: 170, y, font: regular, size, color: ink });
    y -= 17;
  }
  return doc.save();
}

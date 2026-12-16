import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { reviewCopyIsClean } from "./review-request";

/**
 * The printable one-page neighbor flyer (Neighbor Marketing,
 * migration 0111): the no-email path of the same-street campaign.
 * The owner prints it and hands it out on the street where the crew
 * just finished a roof — it works fully with email off, which is
 * the live state today.
 *
 * Content comes from the company's own branding inputs (company
 * name + phone, as stored for the company) and the completed job's
 * street/area. The copy obeys the same hard claim bans as every
 * customer-facing message the CRM composes (no years-of-experience
 * claim, no free-offer wording, no licensed/insured claim) and is
 * checked against the shared ban list before a page is drawn — a
 * company or street name carrying a banned claim fails the build
 * instead of printing it.
 */

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const LEFT = 56;
const RIGHT = PAGE_WIDTH - 56;
const NAVY = rgb(0.055, 0.16, 0.27);
const BLUE = rgb(0.08, 0.32, 0.52);
const MUTED = rgb(0.4, 0.45, 0.5);
const INK = rgb(0.13, 0.17, 0.21);

function safeText(value: string) {
  return value.replace(/[\u2013\u2014\u2022\u00a0]/g, "-").replace(/[^\x20-\x7e]/g, "");
}

export type NeighborFlyerInput = {
  companyName?: string;
  companyPhone?: string;
  /** The completed job's street, without the house number ("SW 139th Ct"). */
  streetLabel: string;
  city?: string;
};

export async function neighborFlyerPdf(input: NeighborFlyerInput): Promise<Uint8Array> {
  // White-label rule (Dec 14 2026): the flyer carries the SENDING
  // company's own name and phone. No platform fallback — an unset
  // name reads as a plain "your roofing company", and an unset phone
  // turns the call-out into a say-hello line and drops the footer
  // phone instead of printing another company's number.
  const company = (input.companyName ?? "").trim() || "your roofing company";
  const phone = (input.companyPhone ?? "").trim();
  const street = input.streetLabel.trim().replace(/\s+/g, " ");
  if (!street) throw new Error("The flyer needs the completed job's street");
  const city = (input.city ?? "").trim().replace(/\s+/g, " ");

  const headline = "We just finished a new roof on your street";
  const intro = `Hello from ${company} — we just finished a new roof for one of your neighbors on ${street}${city ? ` in ${city}` : ""}. While our work is right here on the street to see, we wanted to introduce ourselves.`;
  const body =
    "If you pass by, take a look — that is the standard we bring to every home we work on. If your own roof is getting older, leaking, or just due for a professional look, we would be glad to come by and talk through what it needs, in person and with no pressure.";
  const callout = phone
    ? `Thinking about your roof? Call us at ${phone} and mention you're on ${street}.`
    : `Thinking about your roof? Say hello when you see our crew on ${street}.`;
  for (const text of [company, headline, intro, body, callout]) {
    if (!reviewCopyIsClean(text)) throw new Error("Flyer copy failed the banned-claims check");
  }

  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);

  const wrap = (value: string, maxWidth: number, size: number, font = regular) => {
    const words = safeText(value).split(/\s+/).filter(Boolean);
    const rows: string[] = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(candidate, size) > maxWidth) {
        rows.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) rows.push(line);
    return rows;
  };

  // Header band with the company branding.
  page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 110, width: PAGE_WIDTH, height: 110, color: NAVY });
  page.drawText(safeText(company).slice(0, 60), {
    x: LEFT,
    y: PAGE_HEIGHT - 58,
    size: 24,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(`Roofing for ${city ? `${city} and` : "your"} neighborhood`, {
    x: LEFT,
    y: PAGE_HEIGHT - 84,
    size: 11,
    font: regular,
    color: rgb(0.88, 0.92, 0.95),
  });

  let y = PAGE_HEIGHT - 170;
  for (const line of wrap(headline, RIGHT - LEFT, 26, bold)) {
    page.drawText(line, { x: LEFT, y, size: 26, font: bold, color: INK });
    y -= 34;
  }
  y -= 10;
  for (const line of wrap(intro, RIGHT - LEFT, 13)) {
    page.drawText(line, { x: LEFT, y, size: 13, font: regular, color: INK });
    y -= 21;
  }
  y -= 12;
  for (const line of wrap(body, RIGHT - LEFT, 13)) {
    page.drawText(line, { x: LEFT, y, size: 13, font: regular, color: INK });
    y -= 21;
  }

  // Call-to-action band.
  y -= 26;
  page.drawRectangle({
    x: LEFT,
    y: y - 18,
    width: RIGHT - LEFT,
    height: 64,
    color: rgb(0.94, 0.96, 0.98),
  });
  const calloutLines = wrap(callout, RIGHT - LEFT - 32, 14, bold);
  let cy = y + 22;
  for (const line of calloutLines.slice(0, 2)) {
    page.drawText(line, { x: LEFT + 16, y: cy, size: 14, font: bold, color: BLUE });
    cy -= 20;
  }

  page.drawText(phone ? `${safeText(company)} · ${safeText(phone)}` : safeText(company), {
    x: LEFT,
    y: 56,
    size: 10,
    font: regular,
    color: MUTED,
  });

  return pdf.save();
}

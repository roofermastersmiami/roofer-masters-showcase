/**
 * Edit Text engine: real in-place editing of existing text in
 * born-digital PDFs, the way Acrobat's editor works at line level.
 *
 * How a save works:
 *  1. The page's content streams are tokenized (pdf-content-stream)
 *     and every text-showing operator (Tj / TJ) is decoded with its
 *     font's encoding — WinAnsi for simple fonts, the font's embedded
 *     ToUnicode map when one is present.
 *  2. The decoded operators are aligned, in order, against the lines
 *     pdf.js extracted from the same page (pdf-text-lines). The
 *     alignment is positional over whitespace-stripped text, so two
 *     identical lines on a page still pair with the right operators.
 *  3. The operators covering the edited line are excised from their
 *     streams (byte-exact ranges, rewritten in place), and the line —
 *     plus any neighbouring line that shared one of those operators —
 *     is redrawn at its original position with pdf-lib, in the
 *     original font (mapped to the matching standard font), size and
 *     color. The replacement is real text: selectable, searchable,
 *     and present in the file after download and reopen.
 *
 * When the structure does not allow a safe removal — the page is
 * rotated, the operators cannot be paired with the extraction, an
 * operator flows into a neighbour with no positioning break, or the
 * text lives inside a Form XObject — the engine falls back to
 * covering the line with a white box and drawing the new text over
 * it, and says so in the result (`method: "cover"`): the old words
 * may still sit in the file's text layer under the box. The panel
 * shows that honestly instead of pretending.
 *
 * Everything here is pdf-lib (MIT) plus hand-rolled parsing — no new
 * dependency, no copyleft component.
 */

import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
  rgb,
  type PDFDict,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import {
  bytesToLatin1,
  exciseRanges,
  getPageContentStreams,
  getPageResources,
  rewriteStreamContents,
  tokenizeContentStream,
  tokenStringBytes,
  type ContentToken,
} from "./pdf-content-stream";
import type { PdfTextLine } from "./pdf-text-lines";

export type PdfRgb = { r: number; g: number; b: number };

export type ReplaceTextOptions = {
  /** Override the redraw font (default: the line's matched font). */
  font?: StandardFonts;
  /** Override the redraw size in points (default: the line's size). */
  size?: number;
  /** Override the redraw color (default: the line's color). */
  color?: PdfRgb;
  /** Move: draw the line with its baseline starting at this x. */
  x?: number;
  /** Move: draw the line with its baseline at this y. */
  y?: number;
};

export type ReplaceTextResult = {
  bytes: Uint8Array;
  /**
   * "stream" — the original operators were removed from the content
   * stream and the text redrawn; the old words are gone from the
   * file. "cover" — the line was covered with a white box and the
   * new text drawn over it; the old words may remain in the text
   * layer underneath.
   */
  method: "stream" | "cover";
  /** Base font name of the edited line's original font, when known. */
  fontName: string | null;
  /** True when the redraw used a substitute standard font. */
  fontSubstituted: boolean;
  /** Lines redrawn (the edited line plus any that shared an operator). */
  redrawnLines: number;
};

export type PdfLineStyle = {
  fontName: string;
  standardFont: StandardFonts | null;
  size: number;
  color: PdfRgb;
};

/* ------------------------------------------------------------------ */
/* Font decoding                                                       */
/* ------------------------------------------------------------------ */

const WINANSI_80_9F = [
  "€",
  "",
  "‚",
  "ƒ",
  "„",
  "…",
  "†",
  "‡",
  "ˆ",
  "‰",
  "Š",
  "‹",
  "Œ",
  "",
  "Ž",
  "",
  "",
  "‘",
  "’",
  "“",
  "”",
  "•",
  "–",
  "—",
  "˜",
  "™",
  "š",
  "›",
  "œ",
  "",
  "ž",
  "Ÿ",
];

function winAnsiDecode(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    if (byte >= 0x80 && byte <= 0x9f) out += WINANSI_80_9F[byte - 0x80];
    else out += String.fromCharCode(byte);
  }
  return out;
}

type CMapInfo = { codeLength: number; map: Map<number, string> };

function cmapHexToString(hex: string): string {
  let out = "";
  for (let index = 0; index + 4 <= hex.length; index += 4) {
    out += String.fromCharCode(parseInt(hex.slice(index, index + 4), 16));
  }
  return out;
}

function parseToUnicodeCMap(text: string): CMapInfo | null {
  const map = new Map<number, string>();
  let codeLength = 1;
  let foundCodespace = false;
  const codespacePattern = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*begincodespacerange/g;
  let match: RegExpExecArray | null;
  while ((match = codespacePattern.exec(text))) {
    codeLength = Math.max(codeLength, (match[1] ?? "").length / 2);
    foundCodespace = true;
  }
  const bfcharPattern = /beginbfchar([\s\S]*?)endbfchar/g;
  while ((match = bfcharPattern.exec(text))) {
    const pairPattern = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let pair: RegExpExecArray | null;
    while ((pair = pairPattern.exec(match[1] ?? ""))) {
      map.set(parseInt(pair[1] ?? "0", 16), cmapHexToString(pair[2] ?? ""));
    }
  }
  const bfrangePattern = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((match = bfrangePattern.exec(text))) {
    const rangePattern = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)/g;
    let range: RegExpExecArray | null;
    while ((range = rangePattern.exec(match[1] ?? ""))) {
      const low = parseInt(range[1] ?? "0", 16);
      const high = parseInt(range[2] ?? "0", 16);
      const dest = range[3] ?? "";
      if (dest.startsWith("[")) {
        const dests = [...dest.matchAll(/<([0-9A-Fa-f]+)>/g)].map((entry) => entry[1] ?? "");
        dests.forEach((destHex, offset) => {
          if (low + offset <= high) map.set(low + offset, cmapHexToString(destHex));
        });
      } else {
        const destHex = dest.slice(1, -1);
        const prefix = destHex.slice(0, -4);
        const base = parseInt(destHex.slice(-4) || "0", 16);
        for (let code = low; code <= high; code++) {
          const suffix = (base + (code - low)).toString(16).padStart(4, "0");
          map.set(code, cmapHexToString(prefix + suffix));
        }
      }
    }
  }
  if (!foundCodespace && map.size === 0) return null;
  return { codeLength: Math.max(1, codeLength), map };
}

function cmapDecoder(cmap: CMapInfo): (bytes: Uint8Array) => string | null {
  return (bytes) => {
    let out = "";
    const length = cmap.codeLength;
    for (let index = 0; index + length <= bytes.length; index += length) {
      let code = 0;
      for (let part = 0; part < length; part++) code = code * 256 + (bytes[index + part] ?? 0);
      const mapped = cmap.map.get(code);
      if (mapped === undefined) return null;
      out += mapped;
    }
    return out;
  };
}

/** Map a font's BaseFont name to the closest pdf-lib standard font. */
export function standardFontForBaseFont(baseFont: string): StandardFonts | null {
  const name = baseFont.replace(/^[A-Z]{6}\+/, "").toLowerCase();
  const bold = /bold|black|heavy/.test(name);
  const italic = /italic|oblique/.test(name);
  if (name.includes("helvetica") || name.includes("arial") || name.includes("sans")) {
    if (bold && italic) return StandardFonts.HelveticaBoldOblique;
    if (bold) return StandardFonts.HelveticaBold;
    if (italic) return StandardFonts.HelveticaOblique;
    return StandardFonts.Helvetica;
  }
  if (name.includes("times") || name.includes("serif") || name.includes("roman")) {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (name.includes("courier") || name.includes("mono")) {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (name === "symbol") return StandardFonts.Symbol;
  if (name.includes("zapfdingbats")) return StandardFonts.ZapfDingbats;
  return null;
}

type FontInfo = {
  baseFont: string;
  decode: ((bytes: Uint8Array) => string | null) | null;
  standard: StandardFonts | null;
};

function collectFonts(doc: PDFDocument, page: PDFPage): Map<string, FontInfo> {
  const context = doc.context;
  const fonts = new Map<string, FontInfo>();
  const resources = getPageResources(context, page);
  if (!resources) return fonts;
  const fontDict = context.lookup(resources.get(PDFName.of("Font")));
  if (!fontDict || typeof fontDict !== "object") return fonts;
  const dict = fontDict as PDFDict;
  if (typeof dict.entries !== "function") return fonts;
  for (const [nameObject, refOrObject] of dict.entries()) {
    const fontObject = context.lookup(refOrObject);
    if (!fontObject || typeof fontObject !== "object") continue;
    const font = fontObject as PDFDict;
    if (typeof font.get !== "function") continue;
    const baseNameObject = context.lookup(font.get(PDFName.of("BaseFont")));
    const baseFont =
      baseNameObject && typeof baseNameObject === "object" && "asString" in baseNameObject
        ? String((baseNameObject as { asString: () => string }).asString()).replace(/^\//, "")
        : "";
    let decode: FontInfo["decode"] = null;
    const toUnicode = context.lookup(font.get(PDFName.of("ToUnicode")));
    let cmap: CMapInfo | null = null;
    if (toUnicode instanceof PDFRawStream) {
      try {
        cmap = parseToUnicodeCMap(bytesToLatin1(decodePDFRawStream(toUnicode).decode()));
      } catch {
        cmap = null;
      }
    }
    if (cmap) {
      decode = cmapDecoder(cmap);
    } else {
      const subtypeObject = context.lookup(font.get(PDFName.of("Subtype")));
      const subtype =
        subtypeObject && typeof subtypeObject === "object" && "asString" in subtypeObject
          ? String((subtypeObject as { asString: () => string }).asString())
          : "";
      if (subtype !== "/Type0") decode = (bytes) => winAnsiDecode(bytes);
    }
    fonts.set(nameObject.asString().replace(/^\//, ""), {
      baseFont,
      decode,
      standard: standardFontForBaseFont(baseFont),
    });
  }
  return fonts;
}

/* ------------------------------------------------------------------ */
/* Show-operator parsing                                               */
/* ------------------------------------------------------------------ */

export type ShowOp = {
  streamIndex: number;
  /** Byte range of the operator INCLUDING its operands. */
  start: number;
  end: number;
  text: string;
  decodable: boolean;
  fontName: string | null;
  fontSize: number;
  color: PdfRgb;
  /**
   * Removal is safe when no later show operator in the same text
   * block flows on from this one without an intervening positioning
   * operator — removing a flowed operator would strand the glyphs
   * that were positioned relative to it.
   */
  safe: boolean;
  block: number;
  order: number;
};

type ParsedPage = {
  streams: Array<{ stream: PDFRawStream; decoded: Uint8Array; decodedOk: boolean }>;
  ops: ShowOp[];
  fonts: Map<string, FontInfo>;
};

const POSITIONING_OPS = new Set(["Tm", "Td", "TD", "T*"]);

export function parsePageShowOps(doc: PDFDocument, page: PDFPage): ParsedPage {
  const fonts = collectFonts(doc, page);
  const rawStreams = getPageContentStreams(doc, page);
  const streams = rawStreams.map((stream) => {
    try {
      const decoded = decodePDFRawStream(stream).decode();
      return { stream, decoded, decodedOk: true };
    } catch {
      return { stream, decoded: new Uint8Array(0), decodedOk: false };
    }
  });
  const ops: ShowOp[] = [];
  let inText = false;
  let block = -1;
  let fontName: string | null = null;
  let fontSize = 0;
  let color: PdfRgb = { r: 0, g: 0, b: 0 };
  const gstateStack: Array<{ fontName: string | null; fontSize: number; color: PdfRgb }> = [];
  let lastShow: ShowOp | null = null;
  let movedSinceShow = true;

  streams.forEach(({ decoded, decodedOk }, streamIndex) => {
    if (!decodedOk) return;
    const tokens = tokenizeContentStream(bytesToLatin1(decoded));
    let operands: ContentToken[] = [];
    const numbers = () =>
      operands.filter((token) => token.kind === "number").map((token) => parseFloat(token.raw));
    for (const token of tokens) {
      if (token.kind !== "op") {
        operands.push(token);
        continue;
      }
      const operator = token.raw;
      if (operator === "BT") {
        inText = true;
        block++;
        lastShow = null;
        movedSinceShow = true;
      } else if (operator === "ET") {
        inText = false;
      } else if (operator === "q") {
        gstateStack.push({ fontName, fontSize, color });
      } else if (operator === "Q") {
        const previous = gstateStack.pop();
        if (previous) {
          fontName = previous.fontName;
          fontSize = previous.fontSize;
          color = previous.color;
        }
      } else if (operator === "Tf") {
        const nameToken = operands.find((entry) => entry.kind === "name");
        const sizeToken = operands.filter((entry) => entry.kind === "number").pop();
        if (nameToken) fontName = nameToken.raw;
        if (sizeToken) fontSize = parseFloat(sizeToken.raw);
      } else if (operator === "rg") {
        const values = numbers();
        if (values.length >= 3) color = { r: values[0]!, g: values[1]!, b: values[2]! };
      } else if (operator === "g") {
        const values = numbers();
        if (values.length >= 1) color = { r: values[0]!, g: values[0]!, b: values[0]! };
      } else if (operator === "k") {
        const values = numbers();
        if (values.length >= 4) {
          const [c, m, y, k] = values as [number, number, number, number];
          color = { r: (1 - c) * (1 - k), g: (1 - m) * (1 - k), b: (1 - y) * (1 - k) };
        }
      } else if (POSITIONING_OPS.has(operator)) {
        movedSinceShow = true;
      } else if (inText && (operator === "Tj" || operator === "'" || operator === '"')) {
        const stringToken = operands.find(
          (entry) => entry.kind === "string" || entry.kind === "hexstring",
        );
        if (stringToken && operands.length > 0) {
          const info = fontName ? fonts.get(fontName) : undefined;
          const decodedText = info?.decode ? info.decode(tokenStringBytes(stringToken)) : null;
          const show: ShowOp = {
            streamIndex,
            start: operands[0]!.start,
            end: token.end,
            text: decodedText ?? "",
            decodable: decodedText !== null,
            fontName,
            fontSize,
            color: { ...color },
            safe: operator === "Tj",
            block,
            order: ops.length,
          };
          if (lastShow && lastShow.block === block && !movedSinceShow) lastShow.safe = false;
          ops.push(show);
          lastShow = show;
          movedSinceShow = false;
        }
      } else if (inText && operator === "TJ") {
        if (operands.length > 0) {
          const info = fontName ? fonts.get(fontName) : undefined;
          let combined = "";
          let decodable = info?.decode != null;
          const arrayStart = operands.findIndex((entry) => entry.kind === "arrayStart");
          const parts = arrayStart >= 0 ? operands.slice(arrayStart + 1) : operands;
          for (const part of parts) {
            if (part.kind === "string" || part.kind === "hexstring") {
              const decodedPart = info?.decode ? info.decode(tokenStringBytes(part)) : null;
              if (decodedPart === null) decodable = false;
              else combined += decodedPart;
            }
          }
          const show: ShowOp = {
            streamIndex,
            start: operands[0]!.start,
            end: token.end,
            text: combined,
            decodable,
            fontName,
            fontSize,
            color: { ...color },
            safe: true,
            block,
            order: ops.length,
          };
          if (lastShow && lastShow.block === block && !movedSinceShow) lastShow.safe = false;
          ops.push(show);
          lastShow = show;
          movedSinceShow = false;
        }
      }
      operands = [];
    }
  });

  return { streams, ops, fonts };
}

/* ------------------------------------------------------------------ */
/* Alignment between content-stream operators and extracted items      */
/* ------------------------------------------------------------------ */

type Alignment = {
  itemToOps: Map<number, number[]>;
  opToItems: Map<number, number[]>;
};

/**
 * Pair show operators with extracted items positionally: walk both
 * sequences accumulating whitespace-stripped text until the running
 * totals meet — that closes a group. Whitespace is stripped because
 * pdf.js splits wide space runs into their own items while a content
 * stream carries them inside one string; positions and glyph order
 * are what pair them, never the raw string boundaries. Returns null
 * when the totals never reconcile (text the parser cannot see —
 * e.g. inside a Form XObject — or an encoding it cannot decode).
 */
export function alignOpsToItems(ops: ShowOp[], items: Array<{ text: string }>): Alignment | null {
  const strip = (value: string) => value.replace(/\s+/g, "");
  const opTexts = ops.map((op) => strip(op.text));
  const itemTexts = items.map((item) => strip(item.text));
  if (opTexts.join("") !== itemTexts.join("")) return null;
  const itemToOps = new Map<number, number[]>();
  const opToItems = new Map<number, number[]>();
  let opIndex = 0;
  let itemIndex = 0;
  while (opIndex < ops.length || itemIndex < items.length) {
    const groupOps: number[] = [];
    const groupItems: number[] = [];
    let opAcc = "";
    let itemAcc = "";
    do {
      if (opAcc.length <= itemAcc.length && opIndex < ops.length) {
        groupOps.push(opIndex);
        opAcc += opTexts[opIndex];
        opIndex++;
      } else if (itemIndex < items.length) {
        groupItems.push(itemIndex);
        itemAcc += itemTexts[itemIndex];
        itemIndex++;
      } else if (opIndex < ops.length) {
        groupOps.push(opIndex);
        opAcc += opTexts[opIndex];
        opIndex++;
      } else break;
    } while (opAcc !== itemAcc);
    if (opAcc !== itemAcc) return null;
    if (groupOps.length === 0 && groupItems.length === 0) return null;
    for (const item of groupItems) itemToOps.set(item, groupOps);
    for (const op of groupOps) opToItems.set(op, groupItems);
  }
  return { itemToOps, opToItems };
}

/* ------------------------------------------------------------------ */
/* Replacement                                                         */
/* ------------------------------------------------------------------ */

function sanitizeReplacement(text: string): string {
  return text.replace(/[\r\n]+/g, " ").slice(0, 500);
}

async function coverReplace(
  doc: PDFDocument,
  page: PDFPage,
  line: PdfTextLine,
  newText: string,
  options: ReplaceTextOptions,
): Promise<ReplaceTextResult> {
  const size = options.size ?? line.size;
  const font = await doc.embedFont(options.font ?? StandardFonts.Helvetica);
  const color = options.color ?? { r: 0, g: 0, b: 0 };
  page.drawRectangle({
    x: line.x - 1,
    y: line.y - size * 0.28,
    width: line.width + 2,
    height: size * 1.3,
    color: rgb(1, 1, 1),
  });
  if (newText) {
    page.drawText(newText, {
      x: options.x ?? line.x,
      y: options.y ?? line.y,
      size,
      font,
      color: rgb(color.r, color.g, color.b),
    });
  }
  return {
    bytes: await doc.save(),
    method: "cover",
    fontName: null,
    fontSubstituted: !options.font,
    redrawnLines: 1,
  };
}

/**
 * Replace one extracted line's text in the document. `pageLines` must
 * be every line extracted from the same page (the alignment pairs
 * against the whole page). Pass an empty `newText` to delete the
 * line. Options can restyle the redraw or move the line.
 */
export async function replacePdfTextLine(
  bytes: Uint8Array,
  pageIndex: number,
  line: PdfTextLine,
  pageLines: PdfTextLine[],
  newText: string,
  options: ReplaceTextOptions = {},
): Promise<ReplaceTextResult> {
  const cleanText = sanitizeReplacement(newText);
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  if (page.getRotation().angle % 360 !== 0) {
    return coverReplace(doc, page, line, cleanText, options);
  }
  const parsed = parsePageShowOps(doc, page);
  const flatItems = pageLines.flatMap((entry) => entry.items);
  const itemLineIds = pageLines.flatMap((entry) => entry.items.map(() => entry.id));
  const alignment = parsed.ops.length > 0 ? alignOpsToItems(parsed.ops, flatItems) : null;
  if (!alignment) return coverReplace(doc, page, line, cleanText, options);

  const targetItemIndexes: number[] = [];
  flatItems.forEach((_, index) => {
    if (itemLineIds[index] === line.id) targetItemIndexes.push(index);
  });
  if (targetItemIndexes.length === 0) return coverReplace(doc, page, line, cleanText, options);
  const opSet = new Set<number>();
  for (const index of targetItemIndexes) {
    for (const opIndex of alignment.itemToOps.get(index) ?? []) opSet.add(opIndex);
  }
  if (opSet.size === 0) return coverReplace(doc, page, line, cleanText, options);
  const affectedLineIds = new Set<string>();
  for (const opIndex of opSet) {
    for (const itemIndex of alignment.opToItems.get(opIndex) ?? []) {
      const lineId = itemLineIds[itemIndex];
      if (lineId) affectedLineIds.add(lineId);
    }
  }
  const selectedOps = [...opSet].map((opIndex) => parsed.ops[opIndex]!);
  if (selectedOps.some((op) => !op.safe || !op.decodable)) {
    return coverReplace(doc, page, line, cleanText, options);
  }

  // Excise the operators from their streams, in place.
  const rangesByStream = new Map<number, Array<{ start: number; end: number }>>();
  for (const op of selectedOps) {
    const ranges = rangesByStream.get(op.streamIndex) ?? [];
    ranges.push({ start: op.start, end: op.end });
    rangesByStream.set(op.streamIndex, ranges);
  }
  for (const [streamIndex, ranges] of rangesByStream) {
    const entry = parsed.streams[streamIndex];
    if (!entry || !entry.decodedOk) return coverReplace(doc, page, line, cleanText, options);
    rewriteStreamContents(doc, entry.stream, exciseRanges(entry.decoded, ranges));
  }

  // Redraw the edited line and every line that shared an operator.
  const lineById = new Map(pageLines.map((entry) => [entry.id, entry]));
  const primaryOpFor = (lineId: string): ShowOp | undefined => {
    let best: ShowOp | undefined;
    for (const opIndex of opSet) {
      const covered = alignment.opToItems.get(opIndex) ?? [];
      if (covered.some((itemIndex) => itemLineIds[itemIndex] === lineId)) {
        const candidate = parsed.ops[opIndex]!;
        if (!best || candidate.order < best.order) best = candidate;
      }
    }
    return best;
  };
  const fontCache = new Map<string, PDFFont>();
  const embed = async (standard: StandardFonts): Promise<PDFFont> => {
    const cached = fontCache.get(standard);
    if (cached) return cached;
    const embedded = await doc.embedFont(standard);
    fontCache.set(standard, embedded);
    return embedded;
  };
  let fontSubstituted = false;
  let targetFontName: string | null = null;
  for (const lineId of affectedLineIds) {
    const affected = lineById.get(lineId);
    if (!affected) continue;
    const isTarget = lineId === line.id;
    const primary = primaryOpFor(lineId);
    const info = primary?.fontName ? parsed.fonts.get(primary.fontName) : undefined;
    if (isTarget) targetFontName = info?.baseFont || null;
    const standard = isTarget && options.font ? options.font : (info?.standard ?? null);
    if (!standard) fontSubstituted = true;
    const font = await embed(standard ?? StandardFonts.Helvetica);
    const size =
      isTarget && options.size
        ? options.size
        : primary && primary.fontSize > 0
          ? primary.fontSize
          : affected.size;
    const color =
      isTarget && options.color ? options.color : (primary?.color ?? { r: 0, g: 0, b: 0 });
    const text = isTarget ? cleanText : affected.text;
    if (text) {
      page.drawText(text, {
        x: isTarget && options.x !== undefined ? options.x : affected.x,
        y: isTarget && options.y !== undefined ? options.y : affected.y,
        size,
        font,
        color: rgb(color.r, color.g, color.b),
      });
    }
  }
  return {
    bytes: await doc.save(),
    method: "stream",
    fontName: targetFontName,
    fontSubstituted,
    redrawnLines: affectedLineIds.size,
  };
}

/**
 * The style a redraw of this line would use — the panel seeds its
 * font/size/color controls from it. Null when the line cannot be
 * paired with its operators (the cover fallback would apply).
 */
export async function getPdfLineStyle(
  bytes: Uint8Array,
  pageIndex: number,
  line: PdfTextLine,
  pageLines: PdfTextLine[],
): Promise<PdfLineStyle | null> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  if (page.getRotation().angle % 360 !== 0) return null;
  const parsed = parsePageShowOps(doc, page);
  const flatItems = pageLines.flatMap((entry) => entry.items);
  const itemLineIds = pageLines.flatMap((entry) => entry.items.map(() => entry.id));
  const alignment = parsed.ops.length > 0 ? alignOpsToItems(parsed.ops, flatItems) : null;
  if (!alignment) return null;
  let primary: ShowOp | undefined;
  flatItems.forEach((_, index) => {
    if (itemLineIds[index] !== line.id) return;
    for (const opIndex of alignment.itemToOps.get(index) ?? []) {
      const candidate = parsed.ops[opIndex]!;
      if (!primary || candidate.order < primary.order) primary = candidate;
    }
  });
  if (!primary) return null;
  const info = primary.fontName ? parsed.fonts.get(primary.fontName) : undefined;
  return {
    fontName: info?.baseFont || "Unknown font",
    standardFont: info?.standard ?? null,
    size: primary.fontSize > 0 ? primary.fontSize : line.size,
    color: primary.color,
  };
}

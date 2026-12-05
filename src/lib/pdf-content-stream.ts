/**
 * Shared low-level access to PDF page content streams, used by the
 * Edit Text engine (pdf-text-replace) and the element tools
 * (pdf-elements). Everything here works on the DECODED bytes of a
 * page's content streams with byte-exact offsets, so callers can
 * excise operator ranges and write the stream back in place — the
 * same object, so no orphaned copy of the old content survives in
 * the saved file.
 */

import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFRawStream,
  type PDFContext,
  type PDFDocument,
  type PDFPage,
} from "pdf-lib";

/** Bytes → string with exactly one char per byte (offsets stay byte-exact). */
export function bytesToLatin1(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 8192;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return out;
}

/** Inverse of bytesToLatin1. */
export function latin1ToBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index) & 0xff;
  return bytes;
}

export type ContentToken = {
  kind:
    | "number"
    | "name"
    | "string"
    | "hexstring"
    | "arrayStart"
    | "arrayEnd"
    | "dictStart"
    | "dictEnd"
    | "op";
  /** Byte offset of the token's first character in the decoded stream. */
  start: number;
  /** Byte offset just past the token's last character. */
  end: number;
  /**
   * Token text: for names, the name without the leading slash; for
   * strings, the raw inner bytes (escapes intact); for hex strings,
   * the hex digits; for numbers and operators, the literal word.
   */
  raw: string;
};

const DELIMITERS = new Set(["(", ")", "<", ">", "[", "]", "{", "}", "/", "%"]);

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\0";
}

/**
 * Tokenize a decoded content stream. Strings are consumed atomically
 * (a `%` or delimiter inside a string is data, not syntax), literal
 * strings honor backslash escapes and balanced parentheses.
 */
export function tokenizeContentStream(text: string): ContentToken[] {
  const tokens: ContentToken[] = [];
  const length = text.length;
  let index = 0;
  while (index < length) {
    const ch = text[index]!;
    if (isWhitespace(ch)) {
      index++;
      continue;
    }
    if (ch === "%") {
      while (index < length && text[index] !== "\n" && text[index] !== "\r") index++;
      continue;
    }
    if (ch === "(") {
      let depth = 1;
      let cursor = index + 1;
      while (cursor < length && depth > 0) {
        const inner = text[cursor]!;
        if (inner === "\\") {
          cursor += 2;
          continue;
        }
        if (inner === "(") depth++;
        else if (inner === ")") depth--;
        cursor++;
      }
      tokens.push({
        kind: "string",
        start: index,
        end: cursor,
        raw: text.slice(index + 1, Math.max(index + 1, cursor - 1)),
      });
      index = cursor;
      continue;
    }
    if (ch === "<") {
      if (text[index + 1] === "<") {
        tokens.push({ kind: "dictStart", start: index, end: index + 2, raw: "<<" });
        index += 2;
        continue;
      }
      let cursor = index + 1;
      while (cursor < length && text[cursor] !== ">") cursor++;
      const end = Math.min(cursor + 1, length);
      tokens.push({ kind: "hexstring", start: index, end, raw: text.slice(index + 1, cursor) });
      index = end;
      continue;
    }
    if (ch === ">" && text[index + 1] === ">") {
      tokens.push({ kind: "dictEnd", start: index, end: index + 2, raw: ">>" });
      index += 2;
      continue;
    }
    if (ch === "[") {
      tokens.push({ kind: "arrayStart", start: index, end: index + 1, raw: "[" });
      index++;
      continue;
    }
    if (ch === "]") {
      tokens.push({ kind: "arrayEnd", start: index, end: index + 1, raw: "]" });
      index++;
      continue;
    }
    if (ch === "/") {
      let cursor = index + 1;
      while (cursor < length && !isWhitespace(text[cursor]!) && !DELIMITERS.has(text[cursor]!))
        cursor++;
      tokens.push({ kind: "name", start: index, end: cursor, raw: text.slice(index + 1, cursor) });
      index = cursor;
      continue;
    }
    if (ch === "{" || ch === "}" || ch === ">") {
      index++;
      continue;
    }
    let cursor = index;
    while (cursor < length && !isWhitespace(text[cursor]!) && !DELIMITERS.has(text[cursor]!))
      cursor++;
    if (cursor === index) {
      index++;
      continue;
    }
    const word = text.slice(index, cursor);
    const kind = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) ? "number" : "op";
    tokens.push({ kind, start: index, end: cursor, raw: word });
    index = cursor;
  }
  return tokens;
}

/** Decode a literal-string token's raw inner bytes (escapes processed). */
export function literalStringBytes(raw: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < raw.length; index++) {
    const ch = raw[index]!;
    if (ch !== "\\") {
      bytes.push(ch.charCodeAt(0) & 0xff);
      continue;
    }
    const next = raw[index + 1];
    if (next === undefined) break;
    if (next === "n") bytes.push(10);
    else if (next === "r") bytes.push(13);
    else if (next === "t") bytes.push(9);
    else if (next === "b") bytes.push(8);
    else if (next === "f") bytes.push(12);
    else if (next === "(" || next === ")" || next === "\\") bytes.push(next.charCodeAt(0));
    else if (next === "\n") {
      index++;
      continue;
    } else if (next === "\r") {
      index++;
      if (raw[index + 1] === "\n") index++;
      continue;
    } else if (next >= "0" && next <= "7") {
      let octal = next;
      let digits = 1;
      while (digits < 3) {
        const digit = raw[index + 1 + digits];
        if (digit && digit >= "0" && digit <= "7") {
          octal += digit;
          digits++;
        } else break;
      }
      bytes.push(parseInt(octal, 8) & 0xff);
      index += digits;
      continue;
    } else bytes.push(next.charCodeAt(0) & 0xff);
    index++;
  }
  return Uint8Array.from(bytes);
}

/** Decode a hex-string token's raw digits. */
export function hexStringBytes(raw: string): Uint8Array {
  const hex = raw.replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(padded.slice(index * 2, index * 2 + 2), 16) || 0;
  }
  return bytes;
}

/** The raw bytes carried by a string or hex-string token. */
export function tokenStringBytes(token: ContentToken): Uint8Array {
  return token.kind === "hexstring" ? hexStringBytes(token.raw) : literalStringBytes(token.raw);
}

/**
 * The page's content streams, in Contents order. Only raw streams are
 * returned (after a normal load, page content is always raw streams).
 */
export function getPageContentStreams(doc: PDFDocument, page: PDFPage): PDFRawStream[] {
  const context = doc.context;
  const contents = context.lookup(page.node.get(PDFName.of("Contents")));
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFArray) {
    for (let index = 0; index < contents.size(); index++) {
      const stream = context.lookup(contents.get(index));
      if (stream instanceof PDFRawStream) streams.push(stream);
    }
  } else if (contents instanceof PDFRawStream) {
    streams.push(contents);
  }
  return streams;
}

/** The page's Resources dict, following the Pages-tree inheritance chain. */
export function getPageResources(context: PDFContext, page: PDFPage): PDFDict | null {
  let node: unknown = page.node;
  while (node instanceof PDFDict) {
    const resources = context.lookup(node.get(PDFName.of("Resources")));
    if (resources instanceof PDFDict) return resources;
    node = context.lookup(node.get(PDFName.of("Parent")));
  }
  return null;
}

/**
 * Replace a content stream's decoded bytes in place: the new content
 * is flate-compressed into the SAME stream object, so the saved file
 * carries the edited stream under the original object number and no
 * orphaned copy of the old content remains. (pdf-lib recomputes the
 * stream Length from the contents when serializing.)
 */
export function rewriteStreamContents(
  doc: PDFDocument,
  stream: PDFRawStream,
  decoded: Uint8Array,
): void {
  const compressed = doc.context.flateStream(decoded);
  (stream as unknown as { contents: Uint8Array }).contents = compressed.getContents();
  stream.dict.set(PDFName.of("Filter"), PDFName.of("FlateDecode"));
  stream.dict.delete(PDFName.of("DecodeParms"));
}

/**
 * Excise byte ranges from a byte array. Ranges are [start, end)
 * offsets; they may arrive in any order and must not overlap.
 */
export function exciseRanges(
  bytes: Uint8Array,
  ranges: Array<{ start: number; end: number }>,
): Uint8Array {
  if (ranges.length === 0) return bytes;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const parts: Uint8Array[] = [];
  let cursor = 0;
  for (const range of sorted) {
    if (range.start > cursor) parts.push(bytes.subarray(cursor, range.start));
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < bytes.length) parts.push(bytes.subarray(cursor));
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

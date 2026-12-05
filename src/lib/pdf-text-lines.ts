/**
 * Text-line model for PDF Studio's Edit Text mode.
 *
 * pdf.js reports a page's text as individual items (roughly: one item
 * per font run) with a transform placing each item's baseline origin in
 * PDF user space (points, y measured from the bottom of the page).
 * Acrobat-style editing works on lines, so this module groups the raw
 * items of one page into lines: items sharing a baseline (within a
 * small tolerance) belong to the same line unless a wide horizontal
 * gap separates them into distinct segments (columns, table cells).
 *
 * The grouping is pure and deterministic — the same items always
 * produce the same lines — because the content-stream editor pairs
 * lines back to the document by replaying this exact grouping.
 */

export type PdfTextItem = {
  /** The item's text exactly as extracted (may be a single space). */
  text: string;
  /** Left edge of the item, PDF points from the page's left edge. */
  x: number;
  /** Baseline of the item, PDF points from the page's bottom edge. */
  y: number;
  /** Advance width of the item, PDF points. */
  width: number;
  /** Font size of the item, PDF points. */
  size: number;
};

export type PdfTextLine = {
  /** Stable id within one extraction: `${pageIndex}:${lineIndex}`. */
  id: string;
  /** 0-based page index. */
  page: number;
  /**
   * Display text: the line's items joined, with a single space
   * inserted at wide seams where neither side carries whitespace.
   * The raw item texts are preserved in `items` — the content-stream
   * editor pairs against those, never against this display string.
   */
  text: string;
  /** Left edge of the line, PDF points. */
  x: number;
  /** Baseline of the line, PDF points from the bottom. */
  y: number;
  /** Total advance width of the line, PDF points. */
  width: number;
  /** Font size of the line's longest item, PDF points. */
  size: number;
  /** The raw items making up the line, in extraction order. */
  items: PdfTextItem[];
};

/** The subset of a pdf.js text-content item this module consumes. */
export type PdfJsTextItem = {
  str: string;
  transform: number[];
  width: number;
  height: number;
};

/**
 * Normalize one pdf.js text item, or return null when the item cannot
 * take part in line editing: empty items (pdf.js emits them as line
 * breaks) and rotated items (vertical or angled text — line editing
 * assumes horizontal runs).
 */
export function pdfJsItemToTextItem(item: PdfJsTextItem): PdfTextItem | null {
  if (!item.str) return null;
  const transform = item.transform;
  if (!transform || transform.length < 6) return null;
  const [, b, c, d, e, f] = transform as [number, number, number, number, number, number];
  if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) return null;
  const size = Math.abs(d) > 0 ? Math.abs(d) : Math.abs(item.height);
  if (!(size > 0)) return null;
  return { text: item.str, x: e, y: f, width: Math.max(0, item.width), size };
}

function joinLineText(items: PdfTextItem[]): string {
  let text = "";
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (index > 0) {
      const prev = items[index - 1]!;
      const gap = item.x - (prev.x + prev.width);
      const seamSpace = gap > item.size * 0.28;
      if (seamSpace && !/\s$/.test(text) && !/^\s/.test(item.text)) text += " ";
    }
    text += item.text;
  }
  return text.trim();
}

/**
 * Group one page's normalized items into lines. Items must arrive in
 * pdf.js extraction order (content-stream order); grouping never
 * reorders them.
 */
export function buildTextLines(pageIndex: number, items: PdfTextItem[]): PdfTextLine[] {
  const lines: PdfTextLine[] = [];
  let current: PdfTextItem[] = [];
  let baseline = 0;
  let size = 0;

  const flush = () => {
    if (current.length === 0) return;
    const first = current[0]!;
    const last = current[current.length - 1]!;
    const longest = current.reduce((a, b) => (b.text.length > a.text.length ? b : a), first);
    lines.push({
      id: `${pageIndex}:${lines.length}`,
      page: pageIndex,
      text: joinLineText(current),
      x: first.x,
      y: first.y,
      width: Math.max(last.x + last.width, ...current.map((item) => item.x + item.width)) - first.x,
      size: longest.size,
      items: current,
    });
    current = [];
  };

  for (const item of items) {
    if (current.length === 0) {
      current = [item];
      baseline = item.y;
      size = item.size;
      continue;
    }
    const baselineTolerance = Math.max(1.25, size * 0.2);
    const prev = current[current.length - 1]!;
    const gap = item.x - (prev.x + prev.width);
    const gapLimit = Math.max(18, size * 2);
    if (Math.abs(item.y - baseline) > baselineTolerance || gap > gapLimit) {
      flush();
      current = [item];
      baseline = item.y;
      size = item.size;
      continue;
    }
    current.push(item);
  }
  flush();
  return lines;
}

/**
 * Trim transparent borders off a canvas.
 *
 * Why this exists instead of `react-signature-canvas`'s getTrimmedCanvas():
 * that method calls `trim-canvas`, whose default import breaks in the
 * production browser bundle — `require("trim-canvas")` returns the object
 * `{ default: fn }` (its webpack-built UMD sets `exports.default`), and
 * esbuild's `__toESM` interop then makes the imported default the exports
 * object itself, so the call throws `(0, Zw.default) is not a function`
 * (live, 2026-12-04; the unit suite never saw it because the pad is mocked
 * there and vitest resolves the import differently). Trimming here, on a
 * copy of the pad's raw canvas, removes that dependency from the sign
 * path entirely. The source canvas is never mutated — setting
 * `canvas.width` would clear the pad the user just drew on.
 *
 * The scan is the same transparent-pixel algorithm trim-canvas uses:
 * a pixel counts as content when its alpha channel is non-zero.
 */

/**
 * Minimal canvas surface: a real HTMLCanvasElement or a test canvas.
 * Members use method syntax (not function properties) so the DOM types
 * stay assignable under strictFunctionTypes.
 */
export type TrimmableCanvas = {
  width: number;
  height: number;
  getContext(type: "2d"): TrimmableContext | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
};

export type TrimmableContext = {
  getImageData(
    x: number,
    y: number,
    width: number,
    height: number,
  ): { data: Uint8ClampedArray; width: number; height: number };
  drawImage(image: unknown, dx: number, dy: number): void;
  putImageData(
    data: { data: Uint8ClampedArray; width: number; height: number },
    dx: number,
    dy: number,
  ): void;
};

export type CanvasFactory = (width: number, height: number) => TrimmableCanvas;

let canvasFactory: CanvasFactory | null = null;

/**
 * Point trimming at a specific canvas implementation. Used by the Node
 * test suite (where `document.createElement("canvas")` has no 2d context)
 * — the same seam `src/lib/pdf-tools-browser.ts` provides for PDF
 * rendering. Pass null to restore the browser default.
 */
export function setTrimCanvasFactory(factory: CanvasFactory | null): void {
  canvasFactory = factory;
}

function createCanvas(width: number, height: number): TrimmableCanvas {
  if (canvasFactory) return canvasFactory(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function alphaAt(data: Uint8ClampedArray, width: number, x: number, y: number): number {
  return data[(width * y + x) * 4 + 3] ?? 0;
}

function scanY(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  fromTop: boolean,
): number | null {
  const step = fromTop ? 1 : -1;
  for (let y = fromTop ? 0 : height - 1; fromTop ? y < height : y > -1; y += step) {
    for (let x = 0; x < width; x++) {
      if (alphaAt(data, width, x, y)) return y;
    }
  }
  return null;
}

function scanX(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  fromLeft: boolean,
): number | null {
  const step = fromLeft ? 1 : -1;
  for (let x = fromLeft ? 0 : width - 1; fromLeft ? x < width : x > -1; x += step) {
    for (let y = 0; y < height; y++) {
      if (alphaAt(data, width, x, y)) return x;
    }
  }
  return null;
}

/**
 * Return a new canvas holding only the non-transparent content of
 * `source`, or null when the canvas is empty (or has no 2d context).
 * `source` is left untouched.
 */
export function trimCanvasCopy(source: TrimmableCanvas): TrimmableCanvas | null {
  const { width, height } = source;
  if (width <= 0 || height <= 0) return null;
  const copy = createCanvas(width, height);
  const copyCtx = copy.getContext("2d");
  if (!copyCtx) return null;
  copyCtx.drawImage(source, 0, 0);
  const data = copyCtx.getImageData(0, 0, width, height).data;
  const top = scanY(data, width, height, true);
  const bottom = scanY(data, width, height, false);
  const left = scanX(data, width, height, true);
  const right = scanX(data, width, height, false);
  if (top === null || bottom === null || left === null || right === null) return null;
  const trimmedWidth = right - left + 1;
  const trimmedHeight = bottom - top + 1;
  const trimmedData = copyCtx.getImageData(left, top, trimmedWidth, trimmedHeight);
  const out = createCanvas(trimmedWidth, trimmedHeight);
  const outCtx = out.getContext("2d");
  if (!outCtx) return null;
  outCtx.putImageData(trimmedData, 0, 0);
  return out;
}

/** OOXML measurement helpers. Everything is converted to CSS points (pt). */

/** Twentieths of a point ("dxa"/twips), used for indents, spacing, page size. */
export const twipsToPt = (v: number | string | undefined): number => num(v) / 20;
export const ptToTwips = (pt: number): number => Math.round(pt * 20);

/** Half-points, used for font sizes. */
export const halfPtToPt = (v: number | string | undefined): number => num(v) / 2;
export const ptToHalfPt = (pt: number): number => Math.round(pt * 2);

/** Eighths of a point, used for border widths. */
export const eighthPtToPt = (v: number | string | undefined): number => num(v) / 8;

/** English Metric Units, used by DrawingML. 12700 EMU = 1pt. */
export const emuToPt = (v: number | string | undefined): number => num(v) / 12700;
export const ptToEmu = (pt: number): number => Math.round(pt * 12700);

/** Table widths may be dxa, pct (fiftieths of a percent, or "50%"), auto or nil. */
export function tableWidth(w: string | undefined, type: string | undefined): { pt?: number; pct?: number } | null {
  if (w === undefined) return null;
  if (type === "pct") {
    if (w.endsWith("%")) return { pct: parseFloat(w) };
    return { pct: num(w) / 50 };
  }
  if (type === "dxa" || type === undefined) return { pt: twipsToPt(w) };
  return null; // auto / nil
}

function num(v: number | string | undefined): number {
  if (v === undefined) return 0;
  if (typeof v === "number") return v;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

/** OOXML measurement helpers. Everything is converted to CSS points (pt). */

/** Twentieths of a point ("dxa"/twips), used for indents, spacing, page size. */
export const twipsToPt = (v: number | string | undefined): number => universalPt(v) ?? num(v) / 20;
export const ptToTwips = (pt: number): number => Math.round(pt * 20);

/** Half-points, used for font sizes. */
export const halfPtToPt = (v: number | string | undefined): number => universalPt(v) ?? num(v) / 2;
export const ptToHalfPt = (pt: number): number => Math.round(pt * 2);

/** Eighths of a point, used for border widths. */
export const eighthPtToPt = (v: number | string | undefined): number => num(v) / 8;

/** English Metric Units, used by DrawingML. 12700 EMU = 1pt. */
export const emuToPt = (v: number | string | undefined): number => num(v) / 12700;
export const ptToEmu = (pt: number): number => Math.round(pt * 12700);

/** Table widths may be dxa, pct (fiftieths of a percent, or "50%"), auto or nil. */
export function tableWidth(w: string | undefined, type: string | undefined): { pt?: number; pct?: number } | null {
  if (typeof w !== "string") return null;
  if (type !== undefined && typeof type !== "string") return null;
  if (type === "pct") {
    if (w.endsWith("%")) return { pct: parseFloat(w) };
    return { pct: num(w) / 50 };
  }
  if (type === "dxa" || type === undefined) return { pt: twipsToPt(w) };
  return null; // auto / nil
}

const UNIT_PT: Record<string, number> = { pt: 1, in: 72, mm: 72 / 25.4, cm: 72 / 2.54, pc: 12, pi: 12 };

/**
 * A universal measure ("612pt", "8.5in", "21cm"...), which Strict OOXML and
 * some writers use where transitional files have twips or half-points.
 */
function universalPt(v: number | string | undefined): number | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)(mm|cm|in|pt|pc|pi)\s*$/.exec(v);
  return m ? parseFloat(m[1]) * UNIT_PT[m[2]] : undefined;
}

function num(v: number | string | undefined): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v !== "string") return 0;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

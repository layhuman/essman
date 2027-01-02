/**
 * Pure conversions from WordprocessingML properties to CSS declarations.
 *
 * Theme fonts become CSS variables (`--essman-font-minorHAnsi`, ...) which the
 * editor defines from the document's theme, so these functions need no
 * document context and can run inside ProseMirror `toDOM`.
 */
import { type PropList, type XElement, getProp, attr, isElement, onOff, twipsToPt, halfPtToPt, eighthPtToPt, child, elements } from "@essman/ooxml";

export type CssDecls = Record<string, string>;

export function cssText(d: CssDecls): string {
  return Object.entries(d)
    .map(([k, v]) => `${k}:${v}`)
    .join(";");
}

/**
 * `s` as a quoted CSS string. This is the only way a text may reach generated
 * CSS: a style sheet, a `style` attribute or an attribute selector. Special
 * characters become escapes, which a browser reads as the same characters.
 */
export function cssString(s: string): string {
  return `"${s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"\\<>{};]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;
}

/** The entry of a fixed table, never something every object inherits: `name` comes from a document. */
export function lookUp<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

export const HIGHLIGHT_COLORS: Record<string, string> = {
  black: "#000000", blue: "#0000FF", cyan: "#00FFFF", green: "#00FF00", magenta: "#FF00FF",
  red: "#FF0000", yellow: "#FFFF00", white: "#FFFFFF", darkBlue: "#000080", darkCyan: "#008080",
  darkGreen: "#008000", darkMagenta: "#800080", darkRed: "#800000", darkYellow: "#808000",
  darkGray: "#808080", lightGray: "#C0C0C0",
};

const hex = (v: string | undefined): string | undefined => (typeof v === "string" && v !== "auto" && /^[0-9A-Fa-f]{6}$/.test(v) ? "#" + v : undefined);

/**
 * Metric-compatible substitutes for common Office fonts. When the original
 * font is missing, these keep line breaks (and therefore pagination) close
 * to Word's.
 */
const METRIC_FALLBACKS: Record<string, string[]> = {
  calibri: ["Carlito"],
  cambria: ["Caladea"],
  "times new roman": ["Liberation Serif", "Tinos", "Times"],
  arial: ["Liberation Sans", "Arimo", "Helvetica"],
  "courier new": ["Liberation Mono", "Cousine", "Courier"],
  georgia: ["Gelasio"],
  "book antiqua": ["Palatino Linotype", "Palatino", "TeX Gyre Pagella"],
  garamond: ["EB Garamond"],
  "century schoolbook": ["TeX Gyre Schola"],
};

const GENERIC: Record<string, string> = {
  "times new roman": "serif", cambria: "serif", georgia: "serif", garamond: "serif", "book antiqua": "serif",
  "century schoolbook": "serif", "courier new": "monospace", consolas: "monospace",
};

export function fontStack(name: string): string {
  if (typeof name !== "string") return "sans-serif";
  const clean = name.replace(/"/g, "");
  const key = clean.toLowerCase();
  const list = [clean, ...(lookUp(METRIC_FALLBACKS, key) ?? [])].map(cssString);
  return [...list, lookUp(GENERIC, key) ?? (/serif|roman|times|book|garamond|schoolbook/i.test(clean) && !/sans/i.test(clean) ? "serif" : "sans-serif")].join(", ");
}

/** The theme fonts of w:rFonts (ST_Theme). Each has a CSS variable, `--essman-font-<name>`. */
export const THEME_FONTS: readonly string[] = ["majorHAnsi", "majorAscii", "majorBidi", "majorEastAsia", "minorHAnsi", "minorAscii", "minorBidi", "minorEastAsia"];

/** CSS font-family for a w:rFonts element. */
export function fontFamilyCss(rFonts: XElement | undefined): string | undefined {
  if (!isElement(rFonts)) return undefined;
  const direct = attr(rFonts, "w:ascii") ?? attr(rFonts, "w:hAnsi");
  const theme = attr(rFonts, "w:asciiTheme") ?? attr(rFonts, "w:hAnsiTheme");
  // Theme attributes take precedence over explicit names in Word. An unknown one counts as absent.
  if (theme && THEME_FONTS.includes(theme)) return `var(--essman-font-${theme}${direct ? `, ${fontStack(direct)}` : ""})`;
  if (direct) return fontStack(direct);
  return undefined;
}

export function borderCss(b: XElement | undefined): string | undefined {
  if (!isElement(b)) return undefined;
  const val = attr(b, "w:val") ?? "single";
  if (val === "nil" || val === "none") return "none";
  const w = Math.max(0.5, eighthPtToPt(attr(b, "w:sz") ?? "4"));
  const color = hex(attr(b, "w:color")) ?? "currentColor";
  const style = val === "double" ? "double" : val.includes("dot") && !val.includes("Dash") ? "dotted" : val.includes("dash") || val.includes("Dash") ? "dashed" : "solid";
  return `${style === "double" ? Math.max(w * 3, 2.25) : w}pt ${style} ${color}`;
}

/** Run properties → CSS. */
export function rPrCss(rPr: PropList | null | undefined): CssDecls {
  const d: CssDecls = {};
  if (!Array.isArray(rPr) || rPr.length === 0) return d;
  const ff = fontFamilyCss(getProp(rPr, "w:rFonts"));
  if (ff) d["font-family"] = ff;
  const b = onOff(rPr, "w:b");
  if (b !== undefined) d["font-weight"] = b ? "bold" : "normal";
  const i = onOff(rPr, "w:i");
  if (i !== undefined) d["font-style"] = i ? "italic" : "normal";
  if (onOff(rPr, "w:caps")) d["text-transform"] = "uppercase";
  else if (onOff(rPr, "w:caps") === false) d["text-transform"] = "none";
  if (onOff(rPr, "w:smallCaps")) d["font-variant"] = "small-caps";

  const lines: string[] = [];
  const u = getProp(rPr, "w:u");
  const uVal = attr(u, "w:val") ?? (u ? "single" : undefined);
  if (uVal && uVal !== "none") {
    lines.push("underline");
    if (uVal === "double") d["text-decoration-style"] = "double";
    else if (uVal.startsWith("dotted") || uVal === "dotDash" || uVal === "dotDotDash") d["text-decoration-style"] = "dotted";
    else if (uVal.startsWith("dash")) d["text-decoration-style"] = "dashed";
    else if (uVal.startsWith("wav")) d["text-decoration-style"] = "wavy";
    if (uVal === "thick") d["text-decoration-thickness"] = "2px";
    const uc = hex(attr(u, "w:color"));
    if (uc) d["text-decoration-color"] = uc;
  }
  if (onOff(rPr, "w:strike")) lines.push("line-through");
  if (onOff(rPr, "w:dstrike")) {
    lines.push("line-through");
    d["text-decoration-style"] = "double";
  }
  if (lines.length) d["text-decoration-line"] = [...new Set(lines)].join(" ");
  else if (uVal === "none" || onOff(rPr, "w:strike") === false) d["text-decoration-line"] = "none";

  const color = hex(attr(getProp(rPr, "w:color"), "w:val"));
  if (color) d.color = color;
  const sz = attr(getProp(rPr, "w:sz"), "w:val");
  if (sz) d["font-size"] = `${halfPtToPt(sz)}pt`;
  const hl = attr(getProp(rPr, "w:highlight"), "w:val");
  const highlight = hl && lookUp(HIGHLIGHT_COLORS, hl);
  if (highlight) d["background-color"] = highlight;
  else {
    const shd = hex(attr(getProp(rPr, "w:shd"), "w:fill"));
    if (shd) d["background-color"] = shd;
  }
  const va = attr(getProp(rPr, "w:vertAlign"), "w:val");
  if (va === "superscript" || va === "subscript") {
    d["vertical-align"] = va === "superscript" ? "super" : "sub";
    d["font-size"] = sz ? `${halfPtToPt(sz) * 0.65}pt` : "0.65em";
  }
  const pos = attr(getProp(rPr, "w:position"), "w:val");
  if (pos && pos !== "0") d["vertical-align"] = `${halfPtToPt(pos)}pt`;
  const sp = attr(getProp(rPr, "w:spacing"), "w:val");
  if (sp && sp !== "0") d["letter-spacing"] = `${twipsToPt(sp)}pt`;
  const bdr = borderCss(getProp(rPr, "w:bdr"));
  if (bdr && bdr !== "none") d.border = bdr;
  if (onOff(rPr, "w:vanish")) {
    d["text-decoration-line"] = "underline";
    d["text-decoration-style"] = "dotted";
    d.opacity = "0.55";
  }
  return d;
}

/**
 * Paragraph properties → CSS. Word draws a paragraph's side borders outside its
 * text, where they move nothing; a CSS border takes room from the text. So the
 * editor's stylesheet (BASE_CSS) drops the side borders and draws all four
 * around the text from the `--pb-*` (border) and `--pi-*` (indent) variables.
 * The ordinary properties stay, for HTML that is copied to another program.
 */
export function pPrCss(pPr: PropList | null | undefined): CssDecls {
  const d: CssDecls = {};
  if (!Array.isArray(pPr) || pPr.length === 0) return d;
  const jc = attr(getProp(pPr, "w:jc"), "w:val");
  if (jc) {
    d["text-align"] =
      jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : jc === "left" || jc === "start" ? "left" : "justify";
  }
  Object.assign(d, indCss(getProp(pPr, "w:ind")));
  const sp = getProp(pPr, "w:spacing");
  if (sp) {
    const before = attr(sp, "w:before");
    const after = attr(sp, "w:after");
    if (attr(sp, "w:beforeAutospacing") === "1") d["padding-top"] = "14pt";
    else if (before !== undefined) d["padding-top"] = `${twipsToPt(before)}pt`;
    if (attr(sp, "w:afterAutospacing") === "1") d["padding-bottom"] = "14pt";
    else if (after !== undefined) d["padding-bottom"] = `${twipsToPt(after)}pt`;
    const lh = lineHeightCss(attr(sp, "w:line"), attr(sp, "w:lineRule"));
    if (lh) d["line-height"] = lh;
  }
  const shd = hex(attr(getProp(pPr, "w:shd"), "w:fill"));
  if (shd) d["background-color"] = d["--ps"] = shd;
  const pBdr = getProp(pPr, "w:pBdr");
  if (pBdr) {
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const x = child(pBdr, `w:${side}`) ?? (side === "left" ? child(pBdr, "w:start") : side === "right" ? child(pBdr, "w:end") : undefined);
      const b = borderCss(x);
      if (!b) continue;
      if (b !== "none") Object.assign(d, { "--pb": '""', "--pb-on": "1" }); // the drawn box's content: without it, there is no box
      d[`border-${side}`] = d[`--pb-${side}`] = b;
      d[`--pb-${side}-w`] = `${parseFloat(b) || 0}pt`;
      if (side === "top" && b !== "none") d["--pb-top-c"] = "transparent"; // hides the line of a page break before
      // Points, up to 31 (17.3.4). Only the sides: the space above and below is not laid out.
      const space = parseFloat(attr(x, "w:space") ?? "0");
      if (side === "left" || side === "right") d[`--pb-${side}-s`] = b === "none" || !(space > 0) ? "0pt" : `${Math.min(31, space)}pt`;
    }
  }
  return d;
}

export function indCss(ind: XElement | undefined): CssDecls {
  const d: CssDecls = {};
  if (!isElement(ind)) return d;
  const left = attr(ind, "w:left") ?? attr(ind, "w:start");
  const right = attr(ind, "w:right") ?? attr(ind, "w:end");
  const first = attr(ind, "w:firstLine");
  const hanging = attr(ind, "w:hanging");
  if (left !== undefined) d["padding-left"] = `${twipsToPt(left)}pt`;
  if (right !== undefined) d["padding-right"] = `${twipsToPt(right)}pt`;
  // A negative indent is not laid out: a browser ignores such a padding. The border then stays with the text.
  if (left !== undefined && twipsToPt(left) >= 0) d["--pi-left"] = `${twipsToPt(left)}pt`;
  if (right !== undefined && twipsToPt(right) >= 0) d["--pi-right"] = `${twipsToPt(right)}pt`;
  // Side borders stand left of a hanging first line.
  if (hanging !== undefined || first !== undefined) d["--pi-hang"] = `${Math.max(0, twipsToPt(hanging ?? 0))}pt`;
  if (hanging !== undefined) d["text-indent"] = `${-twipsToPt(hanging)}pt`;
  else if (first !== undefined) d["text-indent"] = `${twipsToPt(first)}pt`;
  return d;
}

/** Word "auto" line spacing is a multiple of the font's natural line height. */
export const SINGLE_LINE = 1.15;

export function lineHeightCss(line: string | undefined, rule: string | undefined): string | undefined {
  if (typeof line !== "string") return undefined;
  if (rule !== undefined && typeof rule !== "string") return undefined;
  const v = parseFloat(line);
  if (!Number.isFinite(v)) return undefined;
  if (!rule || rule === "auto") return String(+((v / 240) * SINGLE_LINE).toFixed(3));
  if (rule === "exact") return `${twipsToPt(v)}pt`;
  return `max(${twipsToPt(v)}pt, ${SINGLE_LINE}em)`; // atLeast
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const BORDER_SIDES = ["top", "left", "bottom", "right", "insideH", "insideV"] as const;

/** Table-level borders → CSS custom properties consumed by the table stylesheet. */
export function tableBorderVars(tblBorders: XElement | undefined): CssDecls {
  const d: CssDecls = {};
  if (!isElement(tblBorders)) return d;
  for (const side of BORDER_SIDES) {
    const e = child(tblBorders, `w:${side}`) ?? (side === "left" ? child(tblBorders, "w:start") : side === "right" ? child(tblBorders, "w:end") : undefined);
    const b = borderCss(e);
    if (b) d[`--tb-${side}`] = b;
  }
  return d;
}

export function cellMarginVars(mar: XElement | undefined): CssDecls {
  const d: CssDecls = {};
  if (!isElement(mar)) return d;
  for (const side of ["top", "left", "bottom", "right"]) {
    const e = child(mar, `w:${side}`) ?? (side === "left" ? child(mar, "w:start") : side === "right" ? child(mar, "w:end") : undefined);
    if (e && (attr(e, "w:type") ?? "dxa") === "dxa") d[`--tc-pad-${side}`] = `${twipsToPt(attr(e, "w:w"))}pt`;
  }
  return d;
}

export function tcPrCss(tcPr: PropList | null | undefined): CssDecls {
  const d: CssDecls = {};
  if (!Array.isArray(tcPr)) return d;
  const shd = hex(attr(getProp(tcPr, "w:shd"), "w:fill"));
  if (shd) d["background-color"] = shd;
  const va = attr(getProp(tcPr, "w:vAlign"), "w:val");
  if (va) d["vertical-align"] = va === "center" ? "middle" : va === "bottom" ? "bottom" : "top";
  const bd = getProp(tcPr, "w:tcBorders");
  for (const e of elements(bd)) {
    const side = e.n.slice(2);
    const css = side === "start" ? "left" : side === "end" ? "right" : side;
    if (["top", "left", "bottom", "right"].includes(css)) {
      const b = borderCss(e);
      if (b) d[`border-${css}`] = b;
    }
  }
  Object.assign(d, cellMarginVars(getProp(tcPr, "w:tcMar")));
  return d;
}

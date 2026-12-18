/** word/styles.xml: style definitions and inheritance resolution. */
import { type XElement, child, attr, elements } from "./xml.js";
import { type PropList, PPR_ORDER, RPR_ORDER, TBLPR_ORDER, TCPR_ORDER, mergeProps } from "./props.js";

export type StyleType = "paragraph" | "character" | "table" | "numbering";

export interface StyleDef {
  id: string;
  type: StyleType;
  name: string;
  basedOn?: string;
  next?: string;
  link?: string;
  isDefault: boolean;
  hidden: boolean;
  /** Shown in the style gallery (w:qFormat). */
  quickFormat: boolean;
  uiPriority?: number;
  pPr: PropList;
  rPr: PropList;
  tblPr: PropList;
  tcPr: PropList;
}

export interface StyleSheet {
  defaultRPr: PropList;
  defaultPPr: PropList;
  styles: Map<string, StyleDef>;
  defaultParagraphStyle?: string;
  defaultCharacterStyle?: string;
  defaultTableStyle?: string;
}

export const EMPTY_STYLESHEET: StyleSheet = { defaultRPr: [], defaultPPr: [], styles: new Map() };

const props = (e: XElement | undefined): PropList => elements(e);

export function parseStyles(root: XElement | undefined): StyleSheet {
  if (!root) return EMPTY_STYLESHEET;
  const dd = child(root, "w:docDefaults");
  const sheet: StyleSheet = {
    defaultRPr: props(child(child(dd, "w:rPrDefault"), "w:rPr")),
    defaultPPr: props(child(child(dd, "w:pPrDefault"), "w:pPr")),
    styles: new Map(),
  };
  for (const s of elements(root, "w:style")) {
    const id = attr(s, "w:styleId");
    if (!id) continue;
    const type = (attr(s, "w:type") ?? "paragraph") as StyleType;
    const isDefault = ["1", "true", "on"].includes(attr(s, "w:default") ?? "");
    const def: StyleDef = {
      id,
      type,
      name: attr(child(s, "w:name"), "w:val") ?? id,
      basedOn: attr(child(s, "w:basedOn"), "w:val"),
      next: attr(child(s, "w:next"), "w:val"),
      link: attr(child(s, "w:link"), "w:val"),
      isDefault,
      hidden: !!child(s, "w:hidden") || !!child(s, "w:semiHidden"),
      quickFormat: !!child(s, "w:qFormat"),
      uiPriority: num(attr(child(s, "w:uiPriority"), "w:val")),
      pPr: props(child(s, "w:pPr")),
      rPr: props(child(s, "w:rPr")),
      tblPr: props(child(s, "w:tblPr")),
      tcPr: props(child(s, "w:tcPr")),
    };
    sheet.styles.set(id, def);
    if (isDefault) {
      if (type === "paragraph") sheet.defaultParagraphStyle = id;
      if (type === "character") sheet.defaultCharacterStyle = id;
      if (type === "table") sheet.defaultTableStyle = id;
    }
  }
  return sheet;
}

export interface ResolvedStyle {
  pPr: PropList;
  rPr: PropList;
  tblPr: PropList;
  tcPr: PropList;
}

const resolvedCache = new WeakMap<StyleSheet, Map<string, ResolvedStyle>>();

/**
 * The effective properties of a style after walking its `basedOn` chain
 * (not including document defaults). Results are cached per stylesheet.
 */
export function resolveStyle(sheet: StyleSheet, id: string | undefined, seen = new Set<string>()): ResolvedStyle {
  const empty: ResolvedStyle = { pPr: [], rPr: [], tblPr: [], tcPr: [] };
  if (!id || seen.has(id)) return empty;
  let cache = resolvedCache.get(sheet);
  if (!cache) resolvedCache.set(sheet, (cache = new Map()));
  const hit = cache.get(id);
  if (hit) return hit;
  const out = resolveUncached(sheet, id, seen);
  cache.set(id, out);
  return out;
}

function resolveUncached(sheet: StyleSheet, id: string, seen: Set<string>): ResolvedStyle {
  const empty: ResolvedStyle = { pPr: [], rPr: [], tblPr: [], tcPr: [] };
  const s = sheet.styles.get(id);
  if (!s) return empty;
  seen.add(id);
  const base = resolveStyle(sheet, s.basedOn, seen);
  return {
    pPr: mergeProps(base.pPr, s.pPr, PPR_ORDER),
    rPr: mergeProps(base.rPr, s.rPr, RPR_ORDER),
    tblPr: mergeProps(base.tblPr, s.tblPr, TBLPR_ORDER),
    tcPr: mergeProps(base.tcPr, s.tcPr, TCPR_ORDER),
  };
}

/** Find a style id by its display name (case-insensitive), e.g. "heading 1". */
export function styleIdByName(sheet: StyleSheet, name: string): string | undefined {
  const lc = name.toLowerCase();
  for (const s of sheet.styles.values()) if (s.name.toLowerCase() === lc) return s.id;
  return undefined;
}

function num(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}

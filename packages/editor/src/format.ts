/** Effective (resolved) formatting, the way Word computes it. */
import type { Node as PMNode, Mark } from "prosemirror-model";
import { type PropList, PPR_ORDER, RPR_ORDER, mergeProps, resolveStyle, getProp, getPropVal, attr, child, elements, twipsToPt } from "@essman/ooxml";
import type { DocumentContext } from "@essman/docx";

export function runRPr(marks: readonly Mark[]): PropList {
  const m = marks.find((x) => x.type.name === "run");
  return m && Array.isArray(m.attrs.rPr) ? (m.attrs.rPr as PropList) : [];
}

export function paragraphPPr(p: PMNode): PropList {
  return Array.isArray(p.attrs.pPr) ? (p.attrs.pPr as PropList) : [];
}

/** Paragraph properties after docDefaults → style chain → direct. */
export function effectivePPr(ctx: DocumentContext, p: PMNode): PropList {
  const pPr = paragraphPPr(p);
  const styleId = getPropVal(pPr, "w:pStyle") ?? ctx.styles.defaultParagraphStyle;
  return mergeProps(mergeProps(ctx.styles.defaultPPr, resolveStyle(ctx.styles, styleId).pPr, PPR_ORDER), pPr, PPR_ORDER);
}

/** Run properties after docDefaults → paragraph style → character style → direct. */
export function effectiveRPr(ctx: DocumentContext, p: PMNode | null, marks: readonly Mark[]): PropList {
  const direct = runRPr(marks);
  const pStyle = (p && getPropVal(paragraphPPr(p), "w:pStyle")) ?? ctx.styles.defaultParagraphStyle;
  let r = mergeProps(ctx.styles.defaultRPr, resolveStyle(ctx.styles, pStyle).rPr, RPR_ORDER);
  const rStyle = getPropVal(direct, "w:rStyle");
  if (rStyle) r = mergeProps(r, resolveStyle(ctx.styles, rStyle).rPr, RPR_ORDER);
  return mergeProps(r, direct, RPR_ORDER);
}

export interface NumPr {
  numId: string;
  ilvl: number;
}

/** A paragraph's numbering: direct w:numPr, else inherited from its style chain. */
export function paragraphNumPr(ctx: DocumentContext, p: PMNode): NumPr | null {
  const direct = getProp(paragraphPPr(p), "w:numPr");
  const fromStyle = (): ReturnType<typeof getProp> => {
    const styleId = getPropVal(paragraphPPr(p), "w:pStyle") ?? ctx.styles.defaultParagraphStyle;
    return getProp(resolveStyle(ctx.styles, styleId).pPr, "w:numPr");
  };
  const styleNum = fromStyle();
  const numId = attr(child(direct, "w:numId"), "w:val") ?? attr(child(styleNum, "w:numId"), "w:val");
  if (!numId || numId === "0") return null;
  const ilvl = attr(child(direct, "w:ilvl"), "w:val") ?? attr(child(styleNum, "w:ilvl"), "w:val") ?? "0";
  return { numId, ilvl: parseInt(ilvl, 10) || 0 };
}

/** The numId a numbering style (w:numStyleLink target) points at. */
export function numIdOfStyle(ctx: DocumentContext, styleId: string): string | undefined {
  const numPr = getProp(resolveStyle(ctx.styles, styleId).pPr, "w:numPr");
  return attr(child(numPr, "w:numId"), "w:val");
}

export interface TabStop {
  /** Position from the paragraph's margin, in points. */
  pos: number;
  /** left | center | right | decimal | bar | num */
  align: string;
  /** none | dot | hyphen | underscore | heavy | middleDot */
  leader: string;
}

/**
 * Custom tab stops: the style chain's stops with the paragraph's own stops
 * applied on top (`w:val="clear"` removes an inherited stop).
 */
export function paragraphTabStops(ctx: DocumentContext, p: PMNode): TabStop[] {
  const styleId = getPropVal(paragraphPPr(p), "w:pStyle") ?? ctx.styles.defaultParagraphStyle;
  const fromStyle = elements(getProp(resolveStyle(ctx.styles, styleId).pPr, "w:tabs"));
  const direct = elements(getProp(paragraphPPr(p), "w:tabs"));
  const stops = new Map<number, TabStop>();
  for (const t of [...fromStyle, ...direct]) {
    const pos = parseInt(attr(t, "w:pos") ?? "", 10);
    if (!Number.isFinite(pos)) continue;
    const align = attr(t, "w:val") ?? "left";
    if (align === "clear") stops.delete(pos);
    else stops.set(pos, { pos: twipsToPt(pos), align: align === "start" ? "left" : align === "end" ? "right" : align, leader: attr(t, "w:leader") ?? "none" });
  }
  return [...stops.values()].filter((s) => s.align !== "bar").sort((a, b) => a.pos - b.pos);
}

/**
 * Floating pictures (wp:anchor): how a DrawingML anchor is positioned and how
 * text wraps around it, and the CSS that approximates that in a browser.
 *
 * The approximation:
 * - square / tight / through wrapping becomes a CSS float, so text flows around
 *   the picture's bounding box (tight/through wrap to the box, not the outline);
 * - top-and-bottom wrapping becomes a block on its own line;
 * - no wrapping ("in front of text" / "behind text") becomes an absolutely
 *   positioned box relative to the anchoring paragraph.
 *
 * Vertical positions relative to the page or margins need to know where the
 * paragraph landed on its page: `anchorCss` places them at the paragraph's top,
 * and the editor moves them once laid out, using `anchorPageTopPt`.
 */
import { type XElement, attr, child, elements, findDeep, emuToPt, textContent } from "@essman/ooxml";
import type { CssDecls } from "./css.js";

export type AnchorWrap = "square" | "topAndBottom" | "none";

export interface AnchorAxis {
  /** wp:positionH/@relativeFrom or wp:positionV/@relativeFrom. */
  relativeFrom: string;
  /** wp:align (left, right, center, inside, outside, top, bottom). */
  align?: string;
  /** wp:posOffset in points. */
  offsetPt?: number;
}

export interface AnchorPlacement {
  wrap: AnchorWrap;
  /** wrapSquare/@wrapText: bothSides, left, right or largest. */
  wrapText?: string;
  behind: boolean;
  h: AnchorAxis;
  v: AnchorAxis;
  /** Wrap distances, in points. */
  dist: { t: number; b: number; l: number; r: number };
  widthPt: number;
  heightPt: number;
}

function axis(pos: XElement | undefined, dflt: string): AnchorAxis {
  const a: AnchorAxis = { relativeFrom: attr(pos, "relativeFrom") ?? dflt };
  const align = child(pos, "wp:align");
  if (align) a.align = textContent(align).trim();
  const off = child(pos, "wp:posOffset");
  if (off) a.offsetPt = emuToPt(textContent(off).trim());
  return a;
}

/** The placement of a floating picture, or null when the element is not anchored. */
export function anchorPlacement(x: XElement): AnchorPlacement | null {
  const anchor = x.n === "wp:anchor" ? x : findDeep(x, "wp:anchor");
  if (!anchor) return null;
  const kids = elements(anchor);
  const wrapEl = kids.find((k) => k.n.startsWith("wp:wrap"));
  let wrap: AnchorWrap = "none";
  if (wrapEl?.n === "wp:wrapTopAndBottom") wrap = "topAndBottom";
  else if (wrapEl && wrapEl.n !== "wp:wrapNone") wrap = "square";
  const extent = child(anchor, "wp:extent");
  const d = (name: string) => emuToPt(attr(anchor, name) ?? 0);
  return {
    wrap,
    wrapText: wrap === "square" ? attr(wrapEl, "wrapText") ?? "bothSides" : undefined,
    behind: attr(anchor, "behindDoc") === "1" || attr(anchor, "behindDoc") === "true",
    h: axis(child(anchor, "wp:positionH"), "column"),
    v: axis(child(anchor, "wp:positionV"), "paragraph"),
    dist: { t: d("distT"), b: d("distB"), l: d("distL"), r: d("distR") },
    widthPt: emuToPt(attr(extent, "cx") ?? 0),
    heightPt: emuToPt(attr(extent, "cy") ?? 0),
  };
}

export interface AnchorFrame {
  /** Width of the text column, in points. */
  contentWidthPt: number;
  /** Left page margin, in points (for positions relative to the page edge). */
  marginLeftPt: number;
  /** Page width, in points. */
  pageWidthPt: number;
}

const pt = (v: number) => `${+v.toFixed(2)}pt`;

/** Horizontal offset of the picture's left edge from the column's left edge. */
export function anchorLeftPt(p: AnchorPlacement, f: AnchorFrame): number {
  const { relativeFrom, align, offsetPt } = p.h;
  const fromPage = relativeFrom === "page";
  // The reference box, expressed in column coordinates.
  let start = 0;
  let width = f.contentWidthPt;
  if (fromPage) {
    start = -f.marginLeftPt;
    width = f.pageWidthPt;
  } else if (relativeFrom === "leftMargin") {
    start = -f.marginLeftPt;
    width = f.marginLeftPt;
  } else if (relativeFrom === "rightMargin") {
    start = f.contentWidthPt;
    width = f.pageWidthPt - f.marginLeftPt - f.contentWidthPt;
  }
  if (align === "right" || align === "outside") return start + width - p.widthPt;
  if (align === "center") return start + (width - p.widthPt) / 2;
  if (align === "left" || align === "inside") return start;
  return start + (offsetPt ?? 0);
}

/** Vertical offset from the top of the anchoring paragraph (see the module note). */
export function anchorTopPt(p: AnchorPlacement): number {
  const { relativeFrom, offsetPt } = p.v;
  if (relativeFrom === "paragraph" || relativeFrom === "line") return offsetPt ?? 0;
  return 0;
}

/**
 * CSS for the box that holds the picture. `className` is one of
 * essman-anchor-float / essman-anchor-block / essman-anchor-abs.
 */
export function anchorCss(p: AnchorPlacement, f: AnchorFrame): { className: string; css: CssDecls } {
  const left = anchorLeftPt(p, f);
  const top = anchorTopPt(p);
  const css: CssDecls = { width: pt(p.widthPt), height: pt(p.heightPt) };
  if (p.wrap === "none") {
    css.left = pt(left);
    css.top = pt(top);
    css["z-index"] = p.behind ? "-1" : "2";
    return { className: "essman-anchor-abs", css };
  }
  if (p.wrap === "topAndBottom") {
    css["margin-left"] = pt(Math.max(0, left));
    css["margin-top"] = pt(Math.max(0, top) + p.dist.t);
    css["margin-bottom"] = pt(p.dist.b);
    return { className: "essman-anchor-block", css };
  }
  // A float: pick the side it sits closest to, unless the wrap text forces one.
  const right = f.contentWidthPt - left - p.widthPt;
  let side: "left" | "right" =
    p.h.align === "right" || p.h.align === "outside" ? "right"
      : p.h.align === "left" || p.h.align === "inside" ? "left"
        : right < left ? "right" : "left";
  if (p.wrapText === "left") side = "right"; // text only on the left of the picture
  if (p.wrapText === "right") side = "left";
  css.float = side;
  css["margin-top"] = pt(Math.max(0, top) + p.dist.t);
  css["margin-bottom"] = pt(p.dist.b);
  if (side === "left") {
    css["margin-left"] = pt(Math.max(0, left));
    css["margin-right"] = pt(p.dist.r);
  } else {
    css["margin-right"] = pt(Math.max(0, right));
    css["margin-left"] = pt(p.dist.l);
  }
  return { className: "essman-anchor-float", css };
}

export interface AnchorPage {
  heightPt: number;
  marginTopPt: number;
  marginBottomPt: number;
}

/**
 * For a picture positioned vertically relative to the page or its margins:
 * the distance from the top of the paper to the picture's top edge, in
 * points. Null for paragraph- and line-relative positions.
 */
export function anchorPageTopPt(p: AnchorPlacement, page: AnchorPage): number | null {
  const { relativeFrom, align, offsetPt } = p.v;
  let start: number;
  let height: number;
  switch (relativeFrom) {
    case "page":
      [start, height] = [0, page.heightPt];
      break;
    case "margin":
      [start, height] = [page.marginTopPt, page.heightPt - page.marginTopPt - page.marginBottomPt];
      break;
    case "topMargin":
      [start, height] = [0, page.marginTopPt];
      break;
    case "bottomMargin":
      [start, height] = [page.heightPt - page.marginBottomPt, page.marginBottomPt];
      break;
    default:
      return null;
  }
  if (align === "bottom" || align === "outside") return start + height - p.heightPt;
  if (align === "center") return start + (height - p.heightPt) / 2;
  if (align === "top" || align === "inside") return start;
  return start + (offsetPt ?? 0);
}

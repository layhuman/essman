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
import { type XElement, attr, child, clone, el, elements, findDeep, emuToPt, isElement, ptToEmu, textContent } from "@essman/ooxml";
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
  if (!isElement(x)) return null;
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

// ---------------------------------------------------------------------------
// Picture layout inspection and rewriting
// ---------------------------------------------------------------------------

export interface PictureAlign<A> {
  align: A;
  relativeTo: "page" | "margin";
}

export interface PictureLayout {
  placement: "inline" | "behind" | "front" | "wrapped";
  horizontal: PictureAlign<"left" | "center" | "right"> | null;
  vertical: PictureAlign<"top" | "center" | "bottom"> | null;
  pageWide: boolean;
}

export interface PictureLayoutChange {
  placement?: "inline" | "behind" | "front";
  horizontal?: PictureAlign<"left" | "center" | "right">;
  vertical?: PictureAlign<"top" | "center" | "bottom">;
  pageWide?: true;
}

const H_ALIGNS = new Set(["left", "center", "right"]);
const V_ALIGNS = new Set(["top", "center", "bottom"]);
const REL_TARGETS = new Set(["page", "margin"]);
const PLACEMENTS = new Set(["inline", "behind", "front"]);
const DIST_ATTRS = ["distT", "distB", "distL", "distR"] as const;
const INLINE_CHILDREN = ["wp:extent", "wp:effectExtent", "wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"] as const;
const DEFAULT_RELATIVE_HEIGHT = "251658240";

function plainPictureBox(x: XElement | null | undefined): { box: XElement; pic: XElement } | null {
  if (!isElement(x) || x.n !== "w:drawing") return null;
  const kids = elements(x);
  if (kids.length !== 1) return null;
  const box = kids[0];
  if (box.n !== "wp:inline" && box.n !== "wp:anchor") return null;
  const graphic = child(box, "a:graphic");
  const data = child(graphic, "a:graphicData");
  const dataKids = elements(data);
  if (dataKids.length !== 1 || dataKids[0].n !== "pic:pic") return null;
  return { box, pic: dataKids[0] };
}

function readAlign<A extends string>(
  a: AnchorAxis,
  allowedAligns: Set<string>,
  mapRelative: (r: string) => "page" | "margin" | null,
): PictureAlign<A> | null {
  const relativeTo = mapRelative(a.relativeFrom);
  if (!relativeTo || !a.align || !allowedAligns.has(a.align)) return null;
  return { align: a.align as A, relativeTo };
}

function validAlign(v: unknown, allowedAligns: Set<string>): boolean {
  if (!v || typeof v !== "object") return false;
  const o = v as { align?: unknown; relativeTo?: unknown };
  return typeof o.align === "string" && allowedAligns.has(o.align) && typeof o.relativeTo === "string" && REL_TARGETS.has(o.relativeTo);
}

function validChange(change: unknown): change is PictureLayoutChange {
  if (!change || typeof change !== "object") return false;
  const c = change as Record<string, unknown>;
  if (c.placement !== undefined && (typeof c.placement !== "string" || !PLACEMENTS.has(c.placement))) return false;
  if (c.horizontal !== undefined && !validAlign(c.horizontal, H_ALIGNS)) return false;
  if (c.vertical !== undefined && !validAlign(c.vertical, V_ALIGNS)) return false;
  if (c.pageWide !== undefined && c.pageWide !== true) return false;
  return true;
}

function scaleBox(box: XElement, pic: XElement, targetWidthPt: number): boolean {
  const extent = child(box, "wp:extent");
  if (!extent) return false;
  const cx = Number(attr(extent, "cx") ?? 0);
  const cy = Number(attr(extent, "cy") ?? 0);
  if (!(cx > 0) || !Number.isFinite(cy)) return false;
  const newCx = ptToEmu(targetWidthPt);
  const factor = newCx / cx;
  const newCy = Math.round(cy * factor);
  extent.a = { ...extent.a, cx: String(newCx), cy: String(newCy) };
  const ext = child(child(child(pic, "pic:spPr"), "a:xfrm"), "a:ext");
  if (ext) {
    const ecx = Number(attr(ext, "cx") ?? 0);
    const ecy = Number(attr(ext, "cy") ?? 0);
    if (ecx > 0 && Number.isFinite(ecy)) {
      ext.a = { ...ext.a, cx: String(Math.round(ecx * factor)), cy: String(Math.round(ecy * factor)) };
    }
  }
  if (box.c) {
    box.c = box.c.filter((n) => typeof n === "string" || (n.n !== "wp14:sizeRelH" && n.n !== "wp14:sizeRelV"));
  }
  return true;
}

function holdsPosition(node: XElement | string, name: "wp:positionH" | "wp:positionV"): boolean {
  if (typeof node === "string") return false;
  if (node.n === name) return true;
  if (node.n !== "mc:AlternateContent") return false;
  return elements(node).some((branch) => (branch.n === "mc:Choice" || branch.n === "mc:Fallback") && child(branch, name) !== undefined);
}

function setPositionAlign(anchor: XElement, name: "wp:positionH" | "wp:positionV", target: PictureAlign<string>) {
  const pos = el(name, { relativeFrom: target.relativeTo }, [el("wp:align", null, [target.align])]);
  const c = anchor.c ?? [];
  const idx = c.findIndex((n) => holdsPosition(n, name));
  if (idx >= 0) {
    c[idx] = pos;
  } else {
    let insertAt = -1;
    if (name === "wp:positionV") {
      const hIdx = c.findIndex((n) => holdsPosition(n, "wp:positionH"));
      if (hIdx >= 0) insertAt = hIdx + 1;
    }
    if (insertAt < 0) {
      const spIdx = c.findIndex((n) => typeof n !== "string" && n.n === "wp:simplePos");
      if (spIdx >= 0) insertAt = spIdx + 1;
    }
    if (insertAt < 0) {
      const afterIdx = c.findIndex(
        (n) =>
          typeof n !== "string" &&
          (holdsPosition(n, "wp:positionV") ||
            n.n === "wp:extent" ||
            n.n === "wp:effectExtent" ||
            n.n.startsWith("wp:wrap") ||
            n.n === "wp:docPr" ||
            n.n === "wp:cNvGraphicFramePr" ||
            n.n === "a:graphic"),
      );
      insertAt = afterIdx >= 0 ? afterIdx : 0;
    }
    c.splice(insertAt, 0, pos);
  }
  anchor.c = c;
  if (attr(anchor, "simplePos") === "1" || attr(anchor, "simplePos") === "true") {
    anchor.a = { ...anchor.a, simplePos: "0" };
  }
}

/**
 * The layout of a plain picture (`w:drawing` holding one `pic:pic` directly
 * inside `wp:inline` or `wp:anchor`), or `null` for anything else.
 */
export function pictureLayout(x: XElement, frame: AnchorFrame): PictureLayout | null {
  const found = plainPictureBox(x);
  if (!found) return null;
  if (found.box.n === "wp:inline") {
    return { placement: "inline", horizontal: null, vertical: null, pageWide: false };
  }
  const p = anchorPlacement(found.box)!;
  const placement = p.wrap !== "none" ? "wrapped" : p.behind ? "behind" : "front";
  const horizontal = readAlign<"left" | "center" | "right">(
    p.h,
    H_ALIGNS,
    (r) => (r === "page" ? "page" : r === "margin" || r === "column" ? "margin" : null),
  );
  const vertical = readAlign<"top" | "center" | "bottom">(
    p.v,
    V_ALIGNS,
    (r) => (r === "page" ? "page" : r === "margin" ? "margin" : null),
  );
  return {
    placement,
    horizontal,
    vertical,
    pageWide: Math.abs(p.widthPt - frame.pageWidthPt) <= 0.5,
  };
}

/**
 * Return a copy of `x` with `change` applied, or `null` if `x` is not a plain
 * picture, `change` has an invalid value, or a position / page width is asked
 * for on a picture that ends up in line or wrapped. Never mutates `x`.
 */
export function withPictureLayout(x: XElement, change: PictureLayoutChange, frame: AnchorFrame): XElement | null {
  if (!validChange(change)) return null;
  const orig = plainPictureBox(x);
  if (!orig) return null;
  const curPlacement: PictureLayout["placement"] =
    orig.box.n === "wp:inline"
      ? "inline"
      : (() => {
          const p = anchorPlacement(orig.box)!;
          return p.wrap !== "none" ? "wrapped" : p.behind ? "behind" : "front";
        })();
  const nextPlacement = change.placement ?? curPlacement;
  const hasPositionOrWidth = change.horizontal !== undefined || change.vertical !== undefined || change.pageWide !== undefined;
  if (hasPositionOrWidth && (nextPlacement === "inline" || nextPlacement === "wrapped")) {
    return null;
  }

  const next = clone(x);
  const { box, pic } = plainPictureBox(next)!;

  if (nextPlacement === "inline") {
    if (box.n === "wp:anchor") {
      const a: Record<string, string> = {};
      for (const k of DIST_ATTRS) a[k] = attr(box, k) ?? "0";
      for (const [k, v] of Object.entries(box.a ?? {})) {
        if (k.startsWith("wp14:") || k === "xmlns" || k.startsWith("xmlns:")) a[k] = v;
      }
      const kids: XElement[] = [];
      for (const name of INLINE_CHILDREN) {
        const k = child(box, name);
        if (k) kids.push(k);
      }
      const inline = el("wp:inline", a, kids);
      const extent = child(inline, "wp:extent");
      if (extent && emuToPt(attr(extent, "cx") ?? 0) > frame.contentWidthPt) {
        if (!scaleBox(inline, pic, frame.contentWidthPt)) return null;
      }
      next.c = [inline];
    }
    return next;
  }

  let anchor: XElement;
  if (box.n === "wp:inline") {
    const a: Record<string, string> = {
      distT: attr(box, "distT") ?? "0",
      distB: attr(box, "distB") ?? "0",
      distL: attr(box, "distL") ?? "0",
      distR: attr(box, "distR") ?? "0",
      simplePos: "0",
      relativeHeight: DEFAULT_RELATIVE_HEIGHT,
      behindDoc: nextPlacement === "behind" ? "1" : "0",
      locked: "0",
      layoutInCell: "1",
      allowOverlap: "1",
    };
    for (const [k, v] of Object.entries(box.a ?? {})) {
      if (!(k in a)) a[k] = v;
    }
    const kids: XElement[] = [
      el("wp:simplePos", { x: "0", y: "0" }),
      el("wp:positionH", { relativeFrom: "column" }, [el("wp:posOffset", null, ["0"])]),
      el("wp:positionV", { relativeFrom: "paragraph" }, [el("wp:posOffset", null, ["0"])]),
    ];
    const extent = child(box, "wp:extent");
    if (extent) kids.push(extent);
    kids.push(child(box, "wp:effectExtent") ?? el("wp:effectExtent", { l: "0", t: "0", r: "0", b: "0" }));
    kids.push(el("wp:wrapNone"));
    const docPr = child(box, "wp:docPr");
    if (docPr) kids.push(docPr);
    const framePr = child(box, "wp:cNvGraphicFramePr");
    if (framePr) kids.push(framePr);
    const graphic = child(box, "a:graphic");
    if (graphic) kids.push(graphic);
    anchor = el("wp:anchor", a, kids);
    next.c = [anchor];
  } else {
    anchor = box;
    if (change.placement === "behind" || change.placement === "front") {
      anchor.a = { ...anchor.a, behindDoc: change.placement === "behind" ? "1" : "0" };
      const c = anchor.c ?? [];
      const wrapIdx = c.findIndex((n) => typeof n !== "string" && n.n.startsWith("wp:wrap"));
      if (wrapIdx >= 0) {
        c[wrapIdx] = el("wp:wrapNone");
      } else {
        const afterIdx = c.findIndex((n) => typeof n !== "string" && (n.n === "wp:docPr" || n.n === "wp:cNvGraphicFramePr" || n.n === "a:graphic"));
        c.splice(afterIdx >= 0 ? afterIdx : c.length, 0, el("wp:wrapNone"));
      }
      anchor.c = c;
    }
  }

  if (change.pageWide && !scaleBox(anchor, pic, frame.pageWidthPt)) {
    return null;
  }
  const hTarget = change.pageWide ? { align: "left", relativeTo: "page" as const } : change.horizontal;
  if (hTarget) setPositionAlign(anchor, "wp:positionH", hTarget);
  if (change.vertical) setPositionAlign(anchor, "wp:positionV", change.vertical);

  return next;
}

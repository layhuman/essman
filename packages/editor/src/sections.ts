/**
 * Sections with different page sizes, orientations or margins.
 *
 * The body is one column, so pages of different widths are centred over a
 * single page element as wide as the widest page (as Word's print layout
 * centres them), and each top-level block is inset by its section's offsets
 * from that column (`--es-l` / `--es-r`).
 */
import type { Node as PMNode } from "prosemirror-model";
import { getProp, type PropList, type XElement } from "@essman/ooxml";
import { sectionGeometry, type PageGeometry } from "./stylesheet.js";

/** Section properties in document order (paragraph-level ones, then the final one). */
export function documentSections(doc: PMNode, finalSectPr: XElement | undefined): (XElement | undefined)[] {
  const out: (XElement | undefined)[] = [];
  doc.forEach((n) => {
    if (n.type.name !== "paragraph") return;
    const s = getProp(n.attrs.pPr as PropList | null, "w:sectPr");
    if (s) out.push(s);
  });
  out.push(finalSectPr);
  return out;
}

export interface ColumnFrame {
  /** Width of the page element: the widest page. */
  widthPt: number;
  /** The body column's insets in the page element. */
  leftPt: number;
  rightPt: number;
  /** Top margin of the first page (where the body starts). */
  topPt: number;
  /** Per section: how far its text column is inset from the body column. */
  insets: { left: number; right: number }[];
  /** Whether any section is inset (sections differ horizontally). */
  varies: boolean;
}

export function columnFrame(sections: (XElement | undefined)[]): ColumnFrame {
  const geos: PageGeometry[] = sections.map(sectionGeometry);
  const widthPt = Math.max(...geos.map((g) => g.widthPt));
  const lefts = geos.map((g) => (widthPt - g.widthPt) / 2 + g.marginLeftPt);
  const rights = geos.map((g) => (widthPt - g.widthPt) / 2 + g.marginRightPt);
  const leftPt = Math.min(...lefts);
  const rightPt = Math.min(...rights);
  const insets = geos.map((_, i) => ({ left: lefts[i] - leftPt, right: rights[i] - rightPt }));
  return { widthPt, leftPt, rightPt, topPt: geos[0].marginTopPt, insets, varies: insets.some((x) => x.left > 0.01 || x.right > 0.01) };
}

/** The section index of each top-level block (a block ending a section belongs to it). */
export function blockSections(doc: PMNode): number[] {
  const out: number[] = [];
  let s = 0;
  doc.forEach((n) => {
    out.push(s);
    if (n.type.name === "paragraph" && getProp(n.attrs.pPr as PropList | null, "w:sectPr")) s++;
  });
  return out;
}

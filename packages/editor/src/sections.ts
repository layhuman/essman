/**
 * Sections with different page sizes, orientations or margins.
 *
 * The body is one column, so pages of different widths are centred over a
 * single page element as wide as the widest page (as Word's print layout
 * centres them), and each block is inset by its section's offsets
 * from that column (`--es-l` / `--es-r`) — blocks inside a content control
 * included, the control itself never (stylesheet.ts).
 */
import type { Node as PMNode } from "prosemirror-model";
import { attr, getProp, isElement, type PropList, type XElement } from "@essman/ooxml";
import type { AnchorFrame } from "@essman/model";
import { sectionGeometry, type PageGeometry } from "./stylesheet.js";

/** Section properties in document order (paragraph-level ones, then the final one). */
export function documentSections(doc: PMNode, finalSectPr: XElement | undefined): (XElement | undefined)[] {
  const out: (XElement | undefined)[] = [];
  for (const b of bodyBlocks(doc)) {
    if (b.node.type.name !== "paragraph") continue;
    const s = getProp(b.node.attrs.pPr as PropList | null, "w:sectPr");
    if (s) out.push(s);
  }
  out.push(finalSectPr);
  return out;
}

/**
 * Inline content that takes no space in its line: range markers, comment
 * anchors and soft hyphens (drawn as nothing). A comment reference still draws
 * its mark, out of the line's flow. A field's end is unshown too (isUnshown).
 */
const UNSHOWN = new Set([
  "w:bookmarkStart",
  "w:bookmarkEnd",
  "w:commentRangeStart",
  "w:commentRangeEnd",
  "w:commentReference",
  "w:permStart",
  "w:permEnd",
  "w:moveFromRangeStart",
  "w:moveFromRangeEnd",
  "w:moveToRangeStart",
  "w:moveToRangeEnd",
  "w:customXmlInsRangeStart",
  "w:customXmlInsRangeEnd",
  "w:customXmlDelRangeStart",
  "w:customXmlDelRangeEnd",
  "w:customXmlMoveFromRangeStart",
  "w:customXmlMoveFromRangeEnd",
  "w:customXmlMoveToRangeStart",
  "w:customXmlMoveToRangeEnd",
  "w:softHyphen",
]);

/** Whether an inline node takes no space in its line (see UNSHOWN). */
export function isUnshown(n: PMNode): boolean {
  if (n.type.name !== "opaque_inline") return false;
  const x = n.attrs.x as XElement;
  if (!isElement(x)) return false;
  // Only a field's end: the rest of a field leads to its result, which shows.
  return UNSHOWN.has(x.n) || (x.n === "w:fldChar" && attr(x, "w:fldCharType") === "end");
}

/**
 * Whether a paragraph only marks the end of a section: it carries the section
 * break (its own w:sectPr) and has nothing to show. Word gives such a
 * paragraph no page of its own after a page break, and no list number.
 */
export function endsSectionOnly(p: PMNode): boolean {
  if (!getProp(p.attrs.pPr as PropList | null, "w:sectPr")) return false;
  for (let i = 0; i < p.childCount; i++) {
    if (!isUnshown(p.child(i))) return false;
  }
  return true;
}

export interface BodyBlock {
  /** The block node (a paragraph, table or opaque block — never a control). */
  node: PMNode;
  /** The block's position in the document. */
  pos: number;
  /** The content control around it, or null at the body's top level. */
  control: PMNode | null;
  /** The block's index within its parent. */
  index: number;
  /** The section the block belongs to (a block ending a section belongs to it). */
  section: number;
}

/**
 * The body's blocks in document order, descending into content controls
 * (`sdt_block`) at any depth — but not into tables or opaque blocks. The one
 * walk behind documentSections, the section insets, pagination and the
 * header/footer search.
 */
export function bodyBlocks(doc: PMNode): BodyBlock[] {
  const out: BodyBlock[] = [];
  let section = 0;
  const walk = (parent: PMNode, start: number, control: PMNode | null) => {
    parent.forEach((node, offset, index) => {
      const pos = start + offset;
      if (node.type.name === "sdt_block") {
        walk(node, pos + 1, node);
        return;
      }
      out.push({ node, pos, control, index, section });
      if (node.type.name === "paragraph" && getProp(node.attrs.pPr as PropList | null, "w:sectPr")) section++;
    });
  };
  walk(doc, 0, null);
  return out;
}

/** The text column and page that floating pictures are placed against. */
export function anchorFrameOf(g: PageGeometry): AnchorFrame {
  return { contentWidthPt: g.widthPt - g.marginLeftPt - g.marginRightPt, marginLeftPt: g.marginLeftPt, pageWidthPt: g.widthPt };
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

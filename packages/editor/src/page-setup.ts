/** Page size, orientation and margins of sections: presets, reading and checking. */
import { attr, elements, getProp, twipsToPt, type XElement } from "@essman/ooxml";
import type { PageSetup } from "@essman/docx";
import { sectionGeometry } from "./stylesheet.js";

/** Common paper sizes, upright, in points. */
export const PAGE_SIZES = {
  letter: { widthPt: 612, heightPt: 792 },
  legal: { widthPt: 612, heightPt: 1008 },
  a4: { widthPt: 595.3, heightPt: 841.9 },
  a5: { widthPt: 419.55, heightPt: 595.3 },
} as const satisfies Record<string, Pick<PageSetup, "widthPt" | "heightPt">>;

const margins = (vertical: number, horizontal: number) =>
  ({ marginTopPt: vertical, marginRightPt: horizontal, marginBottomPt: vertical, marginLeftPt: horizontal });

/** Word's margin presets, in points. */
export const PAGE_MARGINS = {
  normal: margins(72, 72),
  narrow: margins(36, 36),
  moderate: margins(72, 54),
  wide: margins(72, 144),
};

/** Word's limits for a side of the page: 0.5 to 22 inches. */
const MIN_SIDE = 36;
const MAX_SIDE = 1584;
/** The least width and height left for text: one inch. */
const MIN_TEXT = 72;

/** The page setup of a section. */
export function readPageSetup(sectPr: XElement | undefined): PageSetup {
  const g = sectionGeometry(sectPr);
  const gutter = attr(getProp(elements(sectPr), "w:pgMar"), "w:gutter");
  return {
    widthPt: g.widthPt,
    heightPt: g.heightPt,
    orientation: g.widthPt > g.heightPt ? "landscape" : "portrait",
    marginTopPt: g.marginTopPt,
    marginRightPt: g.marginRightPt,
    marginBottomPt: g.marginBottomPt,
    marginLeftPt: g.marginLeftPt - (gutter === undefined ? 0 : twipsToPt(gutter)),
  };
}

/** Whether the values of a change can be used at all, whatever the section. */
export function isValidChange(c: Partial<PageSetup>): boolean {
  if (c.orientation !== undefined && c.orientation !== "portrait" && c.orientation !== "landscape") return false;
  const within = (v: unknown, min: number) => v === undefined || (typeof v === "number" && v >= min && v <= MAX_SIDE);
  return [c.widthPt, c.heightPt].every((v) => within(v, MIN_SIDE)) &&
    [c.marginTopPt, c.marginRightPt, c.marginBottomPt, c.marginLeftPt].every((v) => within(v, 0));
}

/** Whether a section leaves room for text between its margins, the gutter included. */
export function hasRoomForText(sectPr: XElement | undefined): boolean {
  const g = sectionGeometry(sectPr);
  return g.widthPt - g.marginLeftPt - g.marginRightPt >= MIN_TEXT && g.heightPt - g.marginTopPt - g.marginBottomPt >= MIN_TEXT;
}

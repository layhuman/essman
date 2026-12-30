/**
 * Everything outside the body that is needed to render a document:
 * styles, numbering, theme, page setup and media.
 */
import {
  type Numbering, type StyleSheet, type Theme, type XElement,
  REL_TYPES, parseNumbering, parseStyles, parseTheme, child, elements, attr, twipsToPt,
  EMPTY_NUMBERING, EMPTY_STYLESHEET, EMPTY_THEME, blankDocx, type BlankOptions,
} from "@essman/ooxml";
import { type EssmanDocument, fromPackage } from "./import.js";

export interface DocumentContext {
  styles: StyleSheet;
  numbering: Numbering;
  theme: Theme;
  /** The body's final section properties (page size, margins, headers). */
  sectPr?: XElement;
  defaultTabStopPt: number;
  /** settings.xml w:evenAndOddHeaders. */
  evenAndOddHeaders: boolean;
  /** settings.xml w:trackRevisions. */
  trackRevisions: boolean;
  stylesPart?: string;
  numberingPart?: string;
  footnotesPart?: string;
  endnotesPart?: string;
  commentsPart?: string;
  /** Footnote numbering (settings.xml, overridden by the final section's w:footnotePr). */
  footnotePr: NotePr;
  endnotePr: NotePr;
}

export interface NotePr {
  /** w:numFmt (decimal, lowerRoman, upperLetter, chicago...). */
  numFmt: string;
  numStart: number;
  /** w:numRestart: continuous, eachSect or eachPage. */
  numRestart: string;
  /** w:pos: where notes are placed; for endnotes "docEnd" or "sectEnd". */
  pos?: string;
}

function notePr(defaults: NotePr, ...sources: (XElement | undefined)[]): NotePr {
  const out = { ...defaults };
  for (const src of sources) {
    if (!src) continue;
    const fmt = attr(child(src, "w:numFmt"), "w:val");
    const start = attr(child(src, "w:numStart"), "w:val");
    const restart = attr(child(src, "w:numRestart"), "w:val");
    if (fmt) out.numFmt = fmt;
    if (start && Number.isFinite(parseInt(start, 10))) out.numStart = parseInt(start, 10);
    if (restart) out.numRestart = restart;
    const pos = attr(child(src, "w:pos"), "w:val");
    if (pos) out.pos = pos;
  }
  return out;
}

export function loadContext(d: EssmanDocument): DocumentContext {
  const { pkg, mainPart } = d;
  const stylesPart = pkg.relatedPart(mainPart, REL_TYPES.styles);
  const numberingPart = pkg.relatedPart(mainPart, REL_TYPES.numbering);
  const themePart = pkg.relatedPart(mainPart, REL_TYPES.theme);
  const settingsPart = pkg.relatedPart(mainPart, REL_TYPES.settings);
  const settings = settingsPart ? pkg.getXml(settingsPart)?.root : undefined;
  const tab = attr(child(settings, "w:defaultTabStop"), "w:val");
  const body = child(pkg.getXml(mainPart)?.root, "w:body");
  const kids = elements(body);
  const last = kids[kids.length - 1];
  const settingOn = (name: string) => {
    const e = child(settings, name);
    return !!e && attr(e, "w:val") !== "0" && attr(e, "w:val") !== "false";
  };
  return {
    styles: stylesPart ? parseStyles(pkg.getXml(stylesPart)?.root) : EMPTY_STYLESHEET,
    numbering: numberingPart ? parseNumbering(pkg.getXml(numberingPart)?.root) : EMPTY_NUMBERING,
    theme: themePart ? parseTheme(pkg.getXml(themePart)?.root) : EMPTY_THEME,
    sectPr: last?.n === "w:sectPr" ? last : undefined,
    defaultTabStopPt: tab ? twipsToPt(tab) : 36,
    evenAndOddHeaders: settingOn("w:evenAndOddHeaders"),
    trackRevisions: settingOn("w:trackRevisions"),
    stylesPart,
    numberingPart,
    footnotesPart: pkg.relatedPart(mainPart, REL_TYPES.footnotes),
    endnotesPart: pkg.relatedPart(mainPart, REL_TYPES.endnotes),
    commentsPart: pkg.relatedPart(mainPart, REL_TYPES.comments),
    footnotePr: notePr({ numFmt: "decimal", numStart: 1, numRestart: "continuous" }, child(settings, "w:footnotePr"), child(last?.n === "w:sectPr" ? last : undefined, "w:footnotePr")),
    endnotePr: notePr({ numFmt: "lowerRoman", numStart: 1, numRestart: "continuous", pos: "docEnd" }, child(settings, "w:endnotePr"), child(last?.n === "w:sectPr" ? last : undefined, "w:endnotePr")),
  };
}

export interface MediaFile {
  part: string;
  bytes: Uint8Array;
  contentType: string;
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp",
  svg: "image/svg+xml", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff",
  emf: "image/emf", wmf: "image/wmf",
};

/** Resolve an image relationship (of the main part, or of `sourcePart`) to its bytes. */
export function getMedia(d: EssmanDocument, rId: string, sourcePart: string = d.mainPart): MediaFile | undefined {
  const rel = d.pkg.getRelationships(sourcePart).find((r) => r.id === rId);
  if (!rel || rel.targetMode === "External") return undefined;
  const part = d.pkg.resolveTarget(sourcePart, rel.target);
  const bytes = d.pkg.getBytes(part);
  if (!bytes) return undefined;
  const ext = part.slice(part.lastIndexOf(".") + 1).toLowerCase();
  return { part, bytes, contentType: MIME[ext] ?? "application/octet-stream" };
}

/** Add an image part to the package and return its relationship id (of the main part, or of `sourcePart`). */
export function addMedia(d: EssmanDocument, bytes: Uint8Array, ext: string, sourcePart: string = d.mainPart): string {
  const e = ext.toLowerCase().replace(/^\./, "");
  let i = 1;
  if (d.pkg.ids) i = d.pkg.ids.next((n) => d.pkg.has(`word/media/image${n}.${e}`));
  else while (d.pkg.has(`word/media/image${i}.${e}`)) i++;
  const part = `word/media/image${i}.${e}`;
  d.pkg.setBytes(part, bytes);
  d.pkg.ensureDefaultContentType(e, MIME[e] ?? "application/octet-stream");
  return relateMedia(d, part, sourcePart);
}

/** A relationship target for `targetPart`, relative to `sourcePart`'s folder when it is inside it. */
function relTarget(sourcePart: string, targetPart: string): string {
  // Part names are accepted with or without a leading slash.
  const source = sourcePart.replace(/^\/+/, "");
  const target = targetPart.replace(/^\/+/, "");
  const dir = source.slice(0, source.lastIndexOf("/") + 1);
  return target.startsWith(dir) ? target.slice(dir.length) : "/" + target;
}

/**
 * The relationship id (of the main part, or of `sourcePart`) for an image part
 * already in the package, adding the relationship if there is none.
 */
export function relateMedia(d: EssmanDocument, mediaPart: string, sourcePart: string = d.mainPart): string {
  return d.pkg.addRelationship(sourcePart, REL_TYPES.image, relTarget(sourcePart, mediaPart));
}

/** A new, empty document backed by a complete blank .docx package. */
export function createDocument(opts?: BlankOptions): EssmanDocument {
  return fromPackage(blankDocx(opts));
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export type HeaderFooterType = "default" | "first" | "even";

export interface SectionInfo {
  sectPr: XElement;
  /** Header part names by type (only those this section declares). */
  headers: Partial<Record<HeaderFooterType, string>>;
  footers: Partial<Record<HeaderFooterType, string>>;
  /** Different first page (w:titlePg). */
  titlePg: boolean;
  /** Section break type: nextPage (default), continuous, evenPage, oddPage, nextColumn. */
  type: string;
  /** w:pgNumType w:start. */
  pageNumberStart?: number;
  /** w:pgNumType w:fmt (decimal, lowerRoman, upperRoman, lowerLetter...). */
  pageNumberFormat: string;
}

export function sectionInfo(d: EssmanDocument, sectPr: XElement | undefined): SectionInfo {
  const out: SectionInfo = {
    sectPr: sectPr ?? { n: "w:sectPr" },
    headers: {},
    footers: {},
    titlePg: false,
    type: "nextPage",
    pageNumberFormat: "decimal",
  };
  if (!sectPr) return out;
  const rels = new Map(d.pkg.getRelationships(d.mainPart).map((r) => [r.id, r]));
  for (const e of elements(sectPr)) {
    if (e.n === "w:headerReference" || e.n === "w:footerReference") {
      const rel = rels.get(attr(e, "r:id") ?? "");
      if (!rel) continue;
      const type = (attr(e, "w:type") ?? "default") as HeaderFooterType;
      const part = d.pkg.resolveTarget(d.mainPart, rel.target);
      (e.n === "w:headerReference" ? out.headers : out.footers)[type] = part;
    }
  }
  const tp = child(sectPr, "w:titlePg");
  out.titlePg = !!tp && attr(tp, "w:val") !== "0" && attr(tp, "w:val") !== "false";
  out.type = attr(child(sectPr, "w:type"), "w:val") ?? "nextPage";
  const pg = child(sectPr, "w:pgNumType");
  const start = attr(pg, "w:start");
  if (start !== undefined) out.pageNumberStart = parseInt(start, 10);
  out.pageNumberFormat = attr(pg, "w:fmt") ?? "decimal";
  return out;
}

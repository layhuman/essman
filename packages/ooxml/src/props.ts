/**
 * Property lists: the children of `w:pPr`, `w:rPr`, `w:tcPr`, ... kept as an
 * ordered `XElement[]`.
 *
 * Word validates the order of these children against the schema, so every
 * mutation goes through `setProp`, which inserts at the schema position.
 */
import { type XElement, attr, isElement, xmlEqual } from "./xml.js";

export type PropList = XElement[];

const order = (names: string[]) => new Map(names.map((n, i) => ["w:" + n, i]));

/** CT_PPr child order (ISO/IEC 29500-1 §17.3.1.26). */
export const PPR_ORDER = order([
  "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr",
  "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
  "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd",
  "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc",
  "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr",
  "sectPr", "pPrChange",
]);

/** CT_RPr / CT_ParaRPr child order (§17.3.2.28). */
export const RPR_ORDER = order([
  "ins", "del", "moveFrom", "moveTo",
  "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline",
  "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing",
  "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText",
  "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath", "rPrChange",
]);

/** CT_TcPr child order (§17.4.70). */
export const TCPR_ORDER = order([
  "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap", "tcMar",
  "textDirection", "tcFitText", "vAlign", "hideMark", "headers", "cellIns", "cellDel", "cellMerge",
  "tcPrChange",
]);

/** CT_TblPr child order (§17.4.60). */
export const TBLPR_ORDER = order([
  "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize", "tblStyleColBandSize",
  "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout", "tblCellMar", "tblLook",
  "tblCaption", "tblDescription", "tblPrChange",
]);

/** CT_SectPr child order (§17.6.17). Header and footer references may interleave. */
export const SECTPR_ORDER = order([
  "headerReference", "footerReference", "footnotePr", "endnotePr", "type", "pgSz", "pgMar",
  "paperSrc", "pgBorders", "lnNumType", "pgNumType", "cols", "formProt", "vAlign", "noEndnote",
  "titlePg", "textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings", "sectPrChange",
]);

/** CT_Settings child order (§17.15.1.78). */
export const SETTINGS_ORDER = order([
  "writeProtection", "view", "zoom", "removePersonalInformation", "removeDateAndTime",
  "doNotDisplayPageBoundaries", "displayBackgroundShape", "printPostScriptOverText",
  "printFractionalCharacterWidth", "printFormsData", "embedTrueTypeFonts", "embedSystemFonts",
  "saveSubsetFonts", "saveFormsData", "mirrorMargins", "alignBordersAndEdges",
  "bordersDoNotSurroundHeader", "bordersDoNotSurroundFooter", "gutterAtTop", "hideSpellingErrors",
  "hideGrammaticalErrors", "activeWritingStyle", "proofState", "formsDesign", "attachedTemplate",
  "linkStyles", "stylePaneFormatFilter", "stylePaneSortMethod", "documentType", "mailMerge",
  "revisionView", "trackRevisions", "doNotTrackMoves", "doNotTrackFormatting", "documentProtection",
  "autoFormatOverride", "styleLockTheme", "styleLockQFSet", "defaultTabStop", "autoHyphenation",
  "consecutiveHyphenLimit", "hyphenationZone", "doNotHyphenateCaps", "showEnvelope",
  "summaryLength", "clickAndTypeStyle", "defaultTableStyle", "evenAndOddHeaders",
  "bookFoldRevPrinting", "bookFoldPrinting", "bookFoldPrintingSheets",
  "drawingGridHorizontalSpacing", "drawingGridVerticalSpacing", "displayHorizontalDrawingGridEvery",
  "displayVerticalDrawingGridEvery", "doNotUseMarginsForDrawingGridOrigin",
  "drawingGridHorizontalOrigin", "drawingGridVerticalOrigin", "doNotShadeFormData",
  "noPunctuationKerning", "characterSpacingControl", "printTwoOnOne", "strictFirstAndLastChars",
  "noLineBreaksAfter", "noLineBreaksBefore", "savePreviewPicture", "doNotValidateAgainstSchema",
  "saveInvalidXml", "ignoreMixedContent", "alwaysShowPlaceholderText", "doNotDemarcateInvalidXml",
  "saveXmlDataOnly", "useXSLTWhenSaving", "saveThroughXslt", "showXMLTags",
  "alwaysMergeEmptyNamespace", "updateFields", "hdrShapeDefaults", "footnotePr", "endnotePr",
  "compat", "docVars", "rsids", "mathPr", "attachedSchema", "themeFontLang", "clrSchemeMapping",
  "doNotIncludeSubdocsInStats", "doNotAutoCompressPictures", "forceUpgrade", "captions",
  "readModeInkLockDown", "smartTagType", "schemaLibrary", "shapeDefaults", "doNotEmbedSmartTags",
  "decimalSymbol", "listSeparator",
]);

export function getProp(list: PropList | null | undefined, name: string): XElement | undefined {
  if (!Array.isArray(list)) return undefined;
  for (const p of list) if (isElement(p) && p.n === name) return p;
  return undefined;
}

export function getPropVal(list: PropList | null | undefined, name: string): string | undefined {
  return attr(getProp(list, name), "w:val");
}

/**
 * Return a new list with `prop` set (replacing any element with the same name),
 * placed at its schema position. Unknown names go to the end.
 */
export function setProp(list: PropList | null | undefined, prop: XElement, schemaOrder: Map<string, number>): PropList {
  const without = (Array.isArray(list) ? list : []).filter((p) => isElement(p) && p.n !== prop.n);
  const rank = schemaOrder.get(prop.n) ?? Number.MAX_SAFE_INTEGER;
  let i = without.findIndex((p) => (schemaOrder.get(p.n) ?? Number.MAX_SAFE_INTEGER) > rank);
  if (i < 0) i = without.length;
  return [...without.slice(0, i), prop, ...without.slice(i)];
}

export function removeProp(list: PropList | null | undefined, name: string): PropList {
  return (Array.isArray(list) ? list : []).filter((p) => isElement(p) && p.n !== name);
}

const isPlainObject = (v: unknown): v is Record<string, string> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Overlay `top` onto `base`, element by element (a property in `top` replaces
 * the same-named property in `base`). Used to resolve style inheritance.
 * Attribute-level merging is applied for `w:spacing`, `w:ind`, `w:rFonts`.
 */
export function mergeProps(base: PropList | null | undefined, top: PropList | null | undefined, schemaOrder: Map<string, number>): PropList {
  let out = Array.isArray(base) ? base.filter(isElement) : [];
  const topList = Array.isArray(top) ? top.filter(isElement) : [];
  for (const p of topList) {
    const prev = getProp(out, p.n);
    if (prev && ATTR_MERGED.has(p.n)) {
      const a = { ...(isPlainObject(prev.a) ? prev.a : undefined), ...(isPlainObject(p.a) ? p.a : undefined) };
      out = setProp(out, { ...p, a }, schemaOrder);
    } else {
      out = setProp(out, p, schemaOrder);
    }
  }
  return out;
}

const ATTR_MERGED = new Set(["w:spacing", "w:ind", "w:rFonts", "w:numPr", "w:lang"]);

export function propsEqual(a: PropList | null | undefined, b: PropList | null | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (!xmlEqual(x[i], y[i])) return false;
  return true;
}

/**
 * Value of an OOXML "on/off" property (`<w:b/>`, `<w:b w:val="0"/>`).
 * Returns undefined when the property is absent.
 */
export function onOff(list: PropList | null | undefined, name: string): boolean | undefined {
  const p = getProp(list, name);
  if (!p) return undefined;
  const v = attr(p, "w:val");
  return !(v === "0" || v === "false" || v === "off");
}

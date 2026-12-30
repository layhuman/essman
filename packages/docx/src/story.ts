/**
 * Headers and footers as parts: creating them and referencing them from a
 * section. Editing their content goes through readStory / writeStory.
 */
import { type XElement, CT, REL_TYPES, ROOT_NS_ATTRS, SECTPR_ORDER, SETTINGS_ORDER, parseXml, child, elements, el, attr, getProp, setProp, removeProp, twipsToPt, ptToTwips } from "@essman/ooxml";
import type { EssmanDocument } from "./import.js";
import type { HeaderFooterType } from "./context.js";
import { ensureNamespaces } from "./namespaces.js";

export type StoryKind = "header" | "footer";

/** Word's built-in Header / Footer paragraph styles (centre and right tab stops). */
const STYLE_XML: Record<StoryKind, string> = {
  header: `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>`,
  footer: `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>`,
};

/**
 * Add an empty header or footer part (one paragraph in the Header / Footer
 * style, which is added to the styles part if missing) and its relationship
 * from the main part. Returns the part name and relationship id.
 */
export function addHeaderFooterPart(d: EssmanDocument, kind: StoryKind): { part: string; rId: string } {
  const { pkg } = d;
  let n = 1;
  if (pkg.ids) n = pkg.ids.next((i) => pkg.parts.has(`word/${kind}${i}.xml`));
  else while (pkg.parts.has(`word/${kind}${n}.xml`)) n++;
  const part = `word/${kind}${n}.xml`;
  const styleId = kind === "header" ? "Header" : "Footer";
  const ns = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
  const tag = kind === "header" ? "w:hdr" : "w:ftr";
  pkg.setText(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${tag} ${ns}><w:p><w:pPr><w:pStyle w:val="${styleId}"/></w:pPr></w:p></${tag}>`);
  pkg.ensureContentType(part, CT[kind]);
  const rId = pkg.addRelationship(d.mainPart, REL_TYPES[kind], `${kind}${n}.xml`);
  // The style, if the document does not have it.
  const stylesPart = pkg.relatedPart(d.mainPart, REL_TYPES.styles);
  const styles = stylesPart ? pkg.getXml(stylesPart) : undefined;
  if (stylesPart && styles && !elements(styles.root, "w:style").some((s) => s.a?.["w:styleId"] === styleId)) {
    styles.root.c = [...(styles.root.c ?? []), elements(parseXml(`<w:styles ${ns}>${STYLE_XML[kind]}</w:styles>`).root)[0]];
    pkg.setXml(stylesPart, styles);
  }
  return { part, rId };
}

/** A copy of `sectPr` referencing `rId` as its header/footer of `type` (replacing any). */
export function withStoryReference(sectPr: XElement | undefined, kind: StoryKind, type: HeaderFooterType, rId: string): XElement {
  const name = kind === "header" ? "w:headerReference" : "w:footerReference";
  const kids = elements(sectPr).filter((e) => !(e.n === name && (e.a?.["w:type"] ?? "default") === type));
  const ref = el(name, { "w:type": type, "r:id": rId });
  // References come first in a section's properties, headers before footers.
  const refs = kids.filter((e) => e.n === "w:headerReference" || e.n === "w:footerReference");
  const rest = kids.filter((e) => e.n !== "w:headerReference" && e.n !== "w:footerReference");
  const ordered = [...refs, ref].sort((a, b) => (a.n === b.n ? 0 : a.n === "w:headerReference" ? -1 : 1));
  return { n: "w:sectPr", a: sectPr?.a, c: [...ordered, ...rest] };
}

/** A copy of `sectPr` with "Different first page" (w:titlePg) on or off. */
export function withTitlePg(sectPr: XElement | undefined, on: boolean): XElement {
  const kids = elements(sectPr);
  return { n: "w:sectPr", a: sectPr?.a, c: on ? setProp(kids, el("w:titlePg"), SECTPR_ORDER) : removeProp(kids, "w:titlePg") };
}

/** Page size and margins of a section, in points. */
export interface PageSetup {
  /** The page as it is shown: in landscape, the width is the longer side. */
  widthPt: number;
  heightPt: number;
  orientation: "portrait" | "landscape";
  marginTopPt: number;
  marginRightPt: number;
  marginBottomPt: number;
  /** Without the gutter, which is kept apart (w:gutter). */
  marginLeftPt: number;
}

/**
 * A copy of `sectPr` with the page size, orientation or margins in `change`;
 * everything else stays, the gutter and the distances of the header and footer
 * included. Changes only what differs, and returns `sectPr` itself if nothing
 * does.
 *
 * `orientation` swaps the sides of a page that is not so already, and turns its
 * margins with it, as Word does. A size or margin in the same change is the one
 * of the turned page. A negative side margin becomes 0 at the top or bottom,
 * where a negative one means something else. The values are not checked.
 */
export function withPageSetup(sectPr: XElement | undefined, change: Partial<PageSetup>): XElement {
  const kids = elements(sectPr);
  const sz = getProp(kids, "w:pgSz");
  const mar = getProp(kids, "w:pgMar");
  const read = (v: string | undefined, dflt: number) => (v === undefined ? dflt : ptToTwips(twipsToPt(v)));
  const given = (pt: number | undefined) => (pt === undefined ? undefined : ptToTwips(pt));

  let w = read(attr(sz, "w:w"), 12240);
  let h = read(attr(sz, "w:h"), 15840);
  // Some files say landscape and give the sides of the upright page.
  if (attr(sz, "w:orient") === "landscape" && w < h) [w, h] = [h, w];
  const turned = change.orientation !== undefined && w !== h && change.orientation !== (w > h ? "landscape" : "portrait");
  let [newW, newH] = turned ? [h, w] : [w, h];
  newW = given(change.widthPt) ?? newW;
  newH = given(change.heightPt) ?? newH;
  if (change.orientation !== undefined && newW !== newH && change.orientation !== (newW > newH ? "landscape" : "portrait")) [newW, newH] = [newH, newW];

  let out = kids;
  if (newW !== w || newH !== h) {
    const a: Record<string, string> = { ...sz?.a, "w:w": String(newW), "w:h": String(newH) };
    if (newW > newH) a["w:orient"] = "landscape";
    else delete a["w:orient"];
    // The printer's code for the paper, which is another one now.
    if (Math.min(newW, newH) !== Math.min(w, h) || Math.max(newW, newH) !== Math.max(w, h)) delete a["w:code"];
    out = setProp(out, el("w:pgSz", a), SECTPR_ORDER);
  }

  const top = read(attr(mar, "w:top"), 1440);
  const right = read(attr(mar, "w:right"), 1440);
  const bottom = read(attr(mar, "w:bottom"), 1440);
  const left = read(attr(mar, "w:left"), 1440);
  const [t, r, b, l] = !turned
    ? [Math.abs(top), right, Math.abs(bottom), left]
    : change.orientation === "landscape"
      ? [Math.max(0, left), Math.abs(top), Math.max(0, right), Math.abs(bottom)]
      : [Math.max(0, right), Math.abs(bottom), Math.max(0, left), Math.abs(top)];
  // A negative top or bottom margin is an exact one: a tall header does not push the text down.
  const signed = (v: number, old: number) => (old < 0 ? -v : v);
  const margins: [string, number, number][] = [
    ["w:top", signed(given(change.marginTopPt) ?? t!, top), top],
    ["w:right", given(change.marginRightPt) ?? r!, right],
    ["w:bottom", signed(given(change.marginBottomPt) ?? b!, bottom), bottom],
    ["w:left", given(change.marginLeftPt) ?? l!, left],
  ];
  const changed = margins.filter(([, value, old]) => value !== old);
  if (changed.length) {
    // Word requires every attribute.
    const base = { "w:top": "1440", "w:right": "1440", "w:bottom": "1440", "w:left": "1440", "w:header": "720", "w:footer": "720", "w:gutter": "0" };
    out = setProp(out, el("w:pgMar", { ...base, ...mar?.a, ...Object.fromEntries(changed.map(([n, value]) => [n, String(value)])) }), SECTPR_ORDER);
  }
  return sectPr && out === kids ? sectPr : { n: "w:sectPr", a: sectPr?.a, c: out };
}

/**
 * Switch a boolean flag in the settings part (`w:evenAndOddHeaders`,
 * `w:trackRevisions`, ...). Switching it on creates the settings part if the
 * document has none.
 */
function setSettingsFlag(d: EssmanDocument, name: string, on: boolean): void {
  const { pkg, mainPart } = d;
  const related = pkg.relatedPart(mainPart, REL_TYPES.settings);
  const part = related ?? `${mainPart.slice(0, mainPart.lastIndexOf("/") + 1)}settings.xml`;
  let xml = pkg.getXml(part);
  if (!on && (!related || !xml)) return;
  if (!xml) {
    const ns = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
    xml = parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${ns}/>`);
  }
  const kids = elements(xml.root);
  xml.root.c = on ? setProp(kids, el(name), SETTINGS_ORDER) : removeProp(kids, name);
  pkg.setXml(part, xml);
  if (!related) {
    pkg.ensureContentType(part, CT.settings);
    pkg.addRelationship(mainPart, REL_TYPES.settings, "settings.xml");
  }
}

/**
 * Switch "Different odd and even pages" (w:evenAndOddHeaders in the settings
 * part, for the whole document). Switching it on creates the settings part if
 * the document has none.
 */
export function setEvenAndOddHeaders(d: EssmanDocument, on: boolean): void {
  setSettingsFlag(d, "w:evenAndOddHeaders", on);
}

/**
 * Switch "Track changes" (w:trackRevisions in the settings part, for the whole
 * document). Switching it on creates the settings part if the document has none.
 */
export function setTrackRevisions(d: EssmanDocument, on: boolean): void {
  setSettingsFlag(d, "w:trackRevisions", on);
}

/** Replace the body's final section properties in the main part. */
export function setFinalSectPr(d: EssmanDocument, sectPr: XElement): void {
  const xml = d.pkg.getXml(d.mainPart);
  const body = xml && child(xml.root, "w:body");
  if (!xml || !body) return;
  const kids = body.c ?? [];
  let i = kids.length - 1;
  while (i >= 0 && typeof kids[i] === "string") i--;
  const last = kids[i];
  if (last && typeof last !== "string" && last.n === "w:sectPr") kids[i] = sectPr;
  else kids.push(sectPr);
  body.c = kids;
  ensureNamespaces(xml.root);
  d.pkg.setXml(d.mainPart, xml);
}

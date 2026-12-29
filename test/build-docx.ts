/** Builds small .docx files from body XML, for tests (Node and browser). */
import { blankDocx, type OpcPackage, REL_TYPES, ROOT_NS_ATTRS } from "@essman/ooxml";

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ROOT_NS = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
/** A 1x1 red PNG; pictures are sized by wp:extent, not by their pixels. */
const PNG_1PX = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

/** Build a .docx from body XML (and optional header/footer XML). */
export function buildDocx(body: string, opts: { header?: string; footer?: string; firstHeader?: string; sectExtra?: string; footnotes?: Record<string, string>; endnotes?: Record<string, string>; settingsExtra?: string; links?: string[] } = {}): Uint8Array {
  const pkg: OpcPackage = blankDocx({ pageSize: "letter" });
  // "{IMG}" in any part stands for the relationship id (from that part) of a small PNG.
  const withImage = (part: string, xml: string) => {
    if (!xml.includes("{IMG}")) return xml;
    pkg.setBytes("word/media/image1.png", PNG_1PX);
    pkg.ensureContentType("word/media/image1.png", "image/png");
    return xml.replaceAll("{IMG}", pkg.addRelationship(part, REL_TYPES.image, "media/image1.png"));
  };
  // "{LINK0}", "{LINK1}"... in any part stand for the relationship ids (from that
  // part) of the external targets in `opts.links`, in order.
  const withLinks = (part: string, xml: string) => {
    if (!xml.includes("{LINK")) return xml;
    return xml.replaceAll(/\{LINK(\d+)\}/g, (_, i) => pkg.addRelationship(part, REL_TYPES.hyperlink, opts.links![Number(i)]!, true));
  };
  const decorate = (part: string, xml: string) => withLinks(part, withImage(part, xml));
  body = decorate("word/document.xml", body);
  let refs = "";
  const add = (name: string, xml: string, type: "header" | "footer", kind: string) => {
    const tag = type === "header" ? "hdr" : "ftr";
    pkg.setText(`word/${name}`, `${DECL}<w:${tag} ${ROOT_NS}>${decorate(`word/${name}`, xml)}</w:${tag}>`);
    pkg.ensureContentType(`word/${name}`, `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`);
    const id = pkg.addRelationship("word/document.xml", type === "header" ? REL_TYPES.header : REL_TYPES.footer, name);
    refs += `<w:${type}Reference w:type="${kind}" r:id="${id}"/>`;
  };
  // Word's standard separators, then each note's block XML (by id).
  const addNotes = (tag: "footnote" | "endnote", byId: Record<string, string>) => {
    const sep = (type: string, id: string) => `<w:${tag} w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${type}/></w:r></w:p></w:${tag}>`;
    const notes = Object.entries(byId).map(([id, xml]) => `<w:${tag} w:id="${id}">${xml}</w:${tag}>`).join("");
    const part = `word/${tag}s.xml`;
    pkg.setText(part, `${DECL}<w:${tag}s ${ROOT_NS}>${sep("separator", "-1")}${sep("continuationSeparator", "0")}${notes}</w:${tag}s>`);
    pkg.ensureContentType(part, `application/vnd.openxmlformats-officedocument.wordprocessingml.${tag}s+xml`);
    pkg.addRelationship("word/document.xml", tag === "footnote" ? REL_TYPES.footnotes : REL_TYPES.endnotes, `${tag}s.xml`);
  };
  if (opts.footnotes) addNotes("footnote", opts.footnotes);
  if (opts.endnotes) addNotes("endnote", opts.endnotes);
  if (opts.settingsExtra) {
    const settings = pkg.getText("word/settings.xml");
    if (!settings) throw new Error("blankDocx has no settings part");
    pkg.setText("word/settings.xml", settings.replace("</w:settings>", `${opts.settingsExtra}</w:settings>`));
  }
  if (opts.header) add("header1.xml", opts.header, "header", "default");
  if (opts.firstHeader) add("header2.xml", opts.firstHeader, "header", "first");
  if (opts.footer) add("footer1.xml", opts.footer, "footer", "default");
  const sect = `<w:sectPr>${refs}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${opts.sectExtra ?? ""}</w:sectPr>`;
  pkg.setText("word/document.xml", `${DECL}<w:document ${ROOT_NS}><w:body>${body}${sect}</w:body></w:document>`);
  return pkg.toZip();
}


const pic = (emu: number) =>
  `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
  `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="p.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
  `<pic:blipFill><a:blip r:embed="{IMG}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu}" cy="${emu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
  `</a:graphicData></a:graphic>`;

/** An inline picture run (square, 100pt by default) of the builder's {IMG} PNG. */
export function inlineRun(sizePt = 100): string {
  const emu = sizePt * 12700;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${emu}" cy="${emu}"/><wp:docPr id="2" name="Picture 2"/>${pic(emu)}</wp:inline></w:drawing></w:r>`;
}

/** A floating picture run (square, 100pt by default) of the builder's {IMG} PNG. */
export function anchorRun(o: { h?: string; v?: string; hFrom?: string; vFrom?: string; wrap?: string; behind?: boolean; sizePt?: number } = {}): string {
  const emu = (o.sizePt ?? 100) * 12700;
  return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="2" behindDoc="${o.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${o.hFrom ?? "column"}">${o.h ?? "<wp:align>right</wp:align>"}</wp:positionH>` +
    `<wp:positionV relativeFrom="${o.vFrom ?? "paragraph"}">${o.v ?? "<wp:posOffset>0</wp:posOffset>"}</wp:positionV>` +
    `<wp:extent cx="${emu}" cy="${emu}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${o.wrap ?? '<wp:wrapSquare wrapText="bothSides"/>'}<wp:docPr id="1" name="Picture 1"/>` +
    pic(emu) + `</wp:anchor></w:drawing></w:r>`;
}

/** A footnote's content as Word writes it: FootnoteText paragraph starting with the footnoteRef mark. */
export function footnoteXml(text: string): string {
  return `<w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${text}</w:t></w:r></w:p>`;
}

/** An endnote's content as Word writes it (see footnoteXml). */
export function endnoteXml(text: string): string {
  return `<w:p><w:pPr><w:pStyle w:val="EndnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${text}</w:t></w:r></w:p>`;
}

/** An endnote reference run. */
export function endnoteRefRun(id: string): string {
  return `<w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteReference w:id="${id}"/></w:r>`;
}

/** A footnote reference run. */
export function footnoteRefRun(id: string): string {
  return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
}

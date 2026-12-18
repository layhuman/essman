/** Builds small .docx files from body XML, for tests (Node and browser). */
import { blankDocx, type OpcPackage, REL_TYPES, ROOT_NS_ATTRS } from "@essman/ooxml";

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ROOT_NS = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
/** A 1x1 red PNG; pictures are sized by wp:extent, not by their pixels. */
const PNG_1PX = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** Build a .docx from body XML (and optional header/footer XML). */
export function buildDocx(body: string, opts: { header?: string; footer?: string; firstHeader?: string; sectExtra?: string } = {}): Uint8Array {
  const pkg: OpcPackage = blankDocx({ pageSize: "letter" });
  if (body.includes("{IMG}")) {
    // "{IMG}" in the body stands for the relationship id of a small PNG.
    pkg.setBytes("word/media/image1.png", PNG_1PX);
    pkg.ensureContentType("word/media/image1.png", "image/png");
    body = body.replaceAll("{IMG}", pkg.addRelationship("word/document.xml", REL_TYPES.image, "media/image1.png"));
  }
  let refs = "";
  const add = (name: string, xml: string, type: "header" | "footer", kind: string) => {
    pkg.setText(`word/${name}`, `${DECL}<w:${type === "header" ? "hdr" : "ftr"} ${W}>${xml}</w:${type === "header" ? "hdr" : "ftr"}>`);
    pkg.ensureContentType(`word/${name}`, `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`);
    const id = pkg.addRelationship("word/document.xml", type === "header" ? REL_TYPES.header : REL_TYPES.footer, name);
    refs += `<w:${type}Reference w:type="${kind}" r:id="${id}"/>`;
  };
  if (opts.header) add("header1.xml", opts.header, "header", "default");
  if (opts.firstHeader) add("header2.xml", opts.firstHeader, "header", "first");
  if (opts.footer) add("footer1.xml", opts.footer, "footer", "default");
  const sect = `<w:sectPr>${refs}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${opts.sectExtra ?? ""}</w:sectPr>`;
  pkg.setText("word/document.xml", `${DECL}<w:document ${ROOT_NS}><w:body>${body}${sect}</w:body></w:document>`);
  return pkg.toZip();
}


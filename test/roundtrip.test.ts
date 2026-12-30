import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirror } from "y-prosemirror";
import { OpcPackage, NumberingTracker, parseNumbering, el, attr, findDeep, REL_TYPES, NS, CT, type XElement } from "@essman/ooxml";
import { schema, restoreAtomMarks, safeLinkTarget, atom } from "@essman/model";
import {
  importDocx, exportDocx, exportPackage, createDocument, readStory, writeStory,
  addMedia, getMedia, loadContext, sectionInfo, withStoryReference, setFinalSectPr,
} from "@essman/docx";
import { legalAgreementDocx } from "../fixtures/samples.js";
import { canonicalize } from "./canonical.js";
import { buildDocx } from "./build-docx.js";

/** Assert that exporting an imported file changes nothing that matters. */
function assertLossless(bytes: Uint8Array) {
  const original = OpcPackage.fromZip(bytes);
  const d = importDocx(bytes);
  const out = OpcPackage.fromZip(exportDocx(d));

  expect([...out.parts.keys()].sort()).toEqual([...original.parts.keys()].sort());
  for (const [name, data] of original.parts) {
    if (name === d.mainPart) continue;
    expect(Buffer.from(out.getBytes(name)!).equals(Buffer.from(data)), `part ${name} unchanged`).toBe(true);
  }
  expect(canonicalize(out.getText(d.mainPart)!)).toBe(canonicalize(original.getText(d.mainPart)!));

  // Idempotent: exporting again changes nothing (repairs happen once).
  const first = out.getText(d.mainPart)!;
  const again = importDocx(out.toZip());
  expect(OpcPackage.fromZip(exportDocx(again)).getText(d.mainPart)).toBe(first);

  // Headers and footers survive editing as documents.
  for (const name of original.parts.keys()) {
    if (!/^word\/(header|footer)\d*\.xml$/.test(name)) continue;
    const xml = writeStory(readStory(original, name), original.clone(), name);
    const p = new OpcPackage();
    p.setXml(name, xml);
    expect(canonicalize(p.getText(name)!), `story ${name}`).toBe(canonicalize(original.getText(name)!));
  }
}

describe("DOCX round trip", () => {
  it("is lossless on the legal agreement fixture", () => {
    assertLossless(legalAgreementDocx());
  });

  it("is lossless on a blank document", () => {
    const blank = createDocument();
    assertLossless(exportDocx(blank));
  });

  it("brings a cell that ends with a control, and a control that ends with a table, back as they were", () => {
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const sdt = (id: string, inner: string) => `<w:sdt><w:sdtPr><w:id w:val="${id}"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const tbl = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p("first")}${sdt("9", p("control ends the cell"))}</w:tc></w:tr><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${sdt("8", p("inside") + `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p("table ends the control")}</w:tc></w:tr></w:tbl>`)}</w:tc></w:tr></w:tbl>`;
    assertLossless(buildDocx(tbl + p("after")));
  });

  it("brings nested controls, and bookmarks between a control's blocks, back as they were", () => {
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const sdt = (id: string, inner: string) => `<w:sdt><w:sdtPr><w:id w:val="${id}"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const body = sdt("1", sdt("2", p("nested")) + `<w:bookmarkStart w:id="3" w:name="M"/><w:bookmarkEnd w:id="3"/>` + p("last"));
    assertLossless(buildDocx(body + p("after")));
  });

  const privateDir = join(__dirname, "../fixtures/private");
  const corpus = existsSync(privateDir) ? (readdirSync(privateDir, { recursive: true }) as string[]).filter((f) => f.toLowerCase().endsWith(".docx")).sort() : [];
  // ESSMAN_CORPUS_PART="2/3" runs every third document, so parts can run side by side.
  const [part, parts] = (process.env.ESSMAN_CORPUS_PART ?? "1/1").split("/").map(Number);
  if (!(part >= 1 && part <= parts)) throw new Error(`ESSMAN_CORPUS_PART must look like "1/3", got "${process.env.ESSMAN_CORPUS_PART}"`);
  for (const f of corpus.filter((_, i) => i % parts === part - 1)) {
    it(`is lossless on fixtures/private/${f}`, () => {
      assertLossless(new Uint8Array(readFileSync(join(privateDir, f))));
    });
  }
});

describe("import", () => {
  const d = importDocx(legalAgreementDocx());

  it("maps paragraphs, tables and opaque blocks", () => {
    const types: string[] = [];
    d.doc.forEach((n) => types.push(n.type.name));
    expect(types).toContain("table");
    expect(types.filter((t) => t === "opaque_block").length).toBe(2); // 2 body-level bookmark tags
    expect(d.doc.textContent).toContain("MASTER SERVICES AGREEMENT");
    expect(d.doc.textContent).toContain("தமிழ்");
  });

  it("maps the body's block control to an editable sdt_block, a cell's too, and nested ones", () => {
    const body = (inner: string) =>
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${inner}</w:tc></w:tr></w:tbl>`;
    const sdt = (id: string, inner: string) => `<w:sdt><w:sdtPr><w:id w:val="${id}"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const docx = buildDocx(p("before") + sdt("1", sdt("2", p("nested"))) + body(sdt("3", p("in cell"))));
    const doc = importDocx(docx).doc;
    // The body control, with the nested one inside it and the paragraph inside each.
    let nested = 0;
    doc.descendants((n: any) => {
      if (n.type.name !== "sdt_block") return true;
      const id = n.attrs.sdtPr?.c?.find((e: any) => e.n === "w:id")?.a?.["w:val"];
      if (id === "1") {
        expect(n.childCount).toBe(1);
        expect(n.child(0).type.name).toBe("sdt_block");
        expect(n.child(0).child(0).type.name).toBe("paragraph");
        expect(n.child(0).child(0).textContent).toBe("nested");
        nested++;
      }
      if (id === "2") nested++;
      return true;
    });
    expect(nested).toBe(2);
    // A control as the last block of a cell becomes sdt_block as well.
    let inCell: any = null;
    doc.descendants((n: any) => {
      if (n.type.name === "table_cell") inCell = n.lastChild;
      return true;
    });
    expect(inCell.type.name).toBe("sdt_block");
    expect(inCell.child(0).textContent).toBe("in cell");
  });

  it("keeps bookmark tags between a control's blocks as invisible opaque blocks", () => {
    const sdt = `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>one</w:t></w:r></w:p><w:bookmarkStart w:id="1" w:name="M"/><w:bookmarkEnd w:id="1"/><w:p><w:r><w:t>two</w:t></w:r></w:p></w:sdtContent></w:sdt>`;
    const doc = importDocx(buildDocx(sdt)).doc;
    const control = doc.firstChild!;
    expect(control.type.name).toBe("sdt_block");
    expect(control.childCount).toBe(4);
    expect(control.child(1).type.name).toBe("opaque_block");
    expect((control.child(1).attrs.x as { n: string }).n).toBe("w:bookmarkStart");
    expect(control.child(2).type.name).toBe("opaque_block");
    expect((control.child(2).attrs.x as { n: string }).n).toBe("w:bookmarkEnd");
  });

  it("represents tracked changes and links as marks", () => {
    const marks = new Set<string>();
    d.doc.descendants((n) => {
      n.marks.forEach((m) => marks.add(m.type.name));
      return true;
    });
    expect(marks).toEqual(new Set(["run", "insertion", "deletion", "link", "field"]));
    let href: string | null = null;
    d.doc.descendants((n) => {
      const l = n.marks.find((m) => m.type.name === "link" && m.attrs.href);
      if (l) href = l.attrs.href;
      return true;
    });
    expect(href).toBe("https://example.com/terms");
  });

  it("keeps the final section properties out of the content", () => {
    let sect = 0;
    d.doc.descendants((n) => {
      if (n.type.name === "opaque_block" && (n.attrs.x as { n: string }).n === "w:sectPr") sect++;
      return true;
    });
    expect(sect).toBe(0);
  });
});

describe("export after editing", () => {
  it("adds relationships for new hyperlinks and repairs duplicate ids", () => {
    const d = importDocx(legalAgreementDocx());
    const link = schema.marks.link.create({ href: "https://essman.dev" });
    const first = d.doc.firstChild!;
    // Duplicate the first paragraph (same w14:paraId) and add a new link.
    const dup = schema.nodes.paragraph.create(first.attrs, schema.text("new link", [link]));
    const doc = d.doc.copy(d.doc.content.addToStart(dup));
    const pkg = exportPackage({ ...d, doc });
    const rels = pkg.getText("word/_rels/document.xml.rels")!;
    expect(rels).toContain('Target="https://essman.dev" TargetMode="External"');
    const xml = pkg.getText("word/document.xml")!;
    expect(xml.match(/w14:paraId="00000001"/g)?.length).toBe(1);
  });

  it("adds a picture's relationship to the part it is inserted in, relative to that part's folder", () => {
    const d = createDocument();
    const bytes = new Uint8Array([1, 2, 3]);
    const images = (part: string) => d.pkg.getRelationships(part).filter((r) => r.type === REL_TYPES.image);
    for (const [part, target] of [["word/header1.xml", "media/image1.png"], ["other/header1.xml", "/word/media/image2.png"]] as const) {
      const rId = addMedia(d, bytes, "png", part);
      expect(images(part).map((r) => [r.id, r.target])).toEqual([[rId, target]]);
      expect(getMedia(d, rId, part)?.bytes).toEqual(bytes);
    }
    expect(images(d.mainPart)).toEqual([]);
    const rId = addMedia(d, bytes, "png");
    expect(images(d.mainPart).map((r) => [r.id, r.target])).toEqual([[rId, "media/image3.png"]]);
  });

  it("writes text tabs and newlines as w:tab and w:br", () => {
    const d = createDocument();
    const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, schema.text("a\tb\nc "))]);
    const xml = exportPackage({ ...d, doc }).getText("word/document.xml")!;
    expect(xml).toContain('<w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t xml:space="preserve">c </w:t></w:r>');
  });

  it("keeps the w:id of an untouched content control and renumbers a pasted copy", () => {
    const sdtPr = (id: string) => el("w:sdtPr", null, [el("w:id", { "w:val": id })]);
    const control = (id: string) => schema.nodes.sdt_block.create({ sdtPr: sdtPr(id) }, schema.nodes.paragraph.create(null, schema.text("ctl")));
    const one = { ...createDocument(), doc: schema.nodes.doc.create(null, [control("7"), schema.nodes.paragraph.create(null, schema.text("x"))]) };
    expect(exportPackage(one).getText("word/document.xml")!.match(/<w:id w:val="7"\/>/g)?.length).toBe(1);
    // A copy carries the same w:id (as the clipboard hands the control back): the first keeps it, the copy gets a fresh one.
    const copied = { ...createDocument(), doc: one.doc.copy(one.doc.content.addToStart(one.doc.firstChild!)) };
    const ids = [...exportPackage(copied).getText("word/document.xml")!.matchAll(/<w:id w:val="(-?\d+)"\/>/g)].map((m) => m[1]);
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe("7");
    expect(ids[1]).not.toBe("7");
  });

  it("counts inline and opaque controls as users of an id without rewriting them", () => {    const inlineXml = el("w:sdt", null, [
      el("w:sdtPr", null, [el("w:id", { "w:val": "5" })]),
      el("w:sdtContent", null, [el("w:p", null, [el("w:r", null, [el("w:t", null, ["inline"])])])]),
    ]);
    const inline = atom("opaque_inline", { para: true, x: inlineXml }, []);
    const control = (id: string) => schema.nodes.sdt_block.create({ sdtPr: el("w:sdtPr", null, [el("w:id", { "w:val": id })]) }, schema.nodes.paragraph.create(null, schema.text("ctl")));
    const para = (kids: any[]) => schema.nodes.paragraph.create(null, kids);
    // The inline control comes first: the block control with the same id is renumbered.
    const xml = exportPackage({ ...createDocument(), doc: schema.nodes.doc.create(null, [para([schema.text("t "), inline]), control("5")]) }).getText("word/document.xml")!;
    const ids = [...xml.matchAll(/<w:id w:val="(-?\d+)"\/>/g)].map((m) => m[1]);
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe("5");
    expect(ids[1]).not.toBe("5");
    // The block control comes first: the later inline keeps its id.
    const xml2 = exportPackage({ ...createDocument(), doc: schema.nodes.doc.create(null, [control("5"), para([schema.text("t "), inline])]) }).getText("word/document.xml")!;
    expect([...xml2.matchAll(/<w:id w:val="(-?\d+)"\/>/g)].map((m) => m[1])).toEqual(["5", "5"]);
  });

  it("counts an opaque block as a user of an id, so a later control gets a fresh one", () => {
    const opaque = atom("opaque_block", { x: el("w:sdt", null, [el("w:sdtPr", null, [el("w:id", { "w:val": "7" })]), el("w:sdtContent", null, [el("w:p", null, [el("w:r", null, [el("w:t", null, ["opaque"])])])])]) }, []);
    const control = schema.nodes.sdt_block.create({ sdtPr: el("w:sdtPr", null, [el("w:id", { "w:val": "7" })]) }, schema.nodes.paragraph.create(null, schema.text("ctl")));
    // The opaque block comes first: the block control with the same id is renumbered.
    const xml = exportPackage({ ...createDocument(), doc: schema.nodes.doc.create(null, [opaque, control]) }).getText("word/document.xml")!;
    const ids = [...xml.matchAll(/<w:id w:val="(-?\d+)"\/>/g)].map((m) => m[1]);
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe("7");
    expect(ids[1]).not.toBe("7");
    // The block control comes first: the later opaque block keeps its id.
    const xml2 = exportPackage({ ...createDocument(), doc: schema.nodes.doc.create(null, [control, opaque]) }).getText("word/document.xml")!;
    expect([...xml2.matchAll(/<w:id w:val="(-?\d+)"\/>/g)].map((m) => m[1])).toEqual(["7", "7"]);
  });

  describe("declares missing XML namespaces on written parts (GH-52)", () => {
    const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const untouchedFooterXml = `${DECL}\n<w:ftr xmlns:w="${NS.w}"><!-- untouched bytes --><w:p><w:r><w:t>keep me</w:t></w:r></w:p></w:ftr>`;

    function minimalDocx(): Uint8Array {
      const pkg = createDocument().pkg;
      pkg.setText(
        "word/document.xml",
        `${DECL}<w:document xmlns:w="${NS.w}"><w:body><w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
      );
      pkg.setText("word/header1.xml", `${DECL}<w:hdr xmlns:w="${NS.w}"><w:p><w:r><w:t>header</w:t></w:r></w:p></w:hdr>`);
      pkg.ensureContentType("word/header1.xml", CT.header);
      pkg.setText("word/footer1.xml", `${DECL}<w:ftr xmlns:w="${NS.w}"><w:p><w:r><w:t>footer</w:t></w:r></w:p></w:ftr>`);
      pkg.ensureContentType("word/footer1.xml", CT.footer);
      pkg.setText("word/footer2.xml", untouchedFooterXml);
      pkg.ensureContentType("word/footer2.xml", CT.footer);
      return pkg.toZip();
    }

    function pictureNode(rId: string) {
      const cx = "952500";
      const cy = "952500";
      const x = el("w:drawing", null, [
        el("wp:inline", { distT: "0", distB: "0", distL: "0", distR: "0" }, [
          el("wp:extent", { cx, cy }),
          el("wp:docPr", { id: "1", name: "Picture 1" }),
          el("a:graphic", { "xmlns:a": NS.a }, [
            el("a:graphicData", { uri: NS.pic }, [
              el("pic:pic", { "xmlns:pic": NS.pic }, [
                el("pic:nvPicPr", null, [el("pic:cNvPr", { id: "0", name: "image.png" }), el("pic:cNvPicPr")]),
                el("pic:blipFill", null, [el("a:blip", { "r:embed": rId }), el("a:stretch", null, [el("a:fillRect")])]),
                el("pic:spPr", null, [
                  el("a:xfrm", null, [el("a:off", { x: "0", y: "0" }), el("a:ext", { cx, cy })]),
                  el("a:prstGeom", { prst: "rect" }, [el("a:avLst")]),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]);
      return atom("opaque_inline", { x, para: false }, []);
    }

    function firstEmbedId(doc: ReturnType<typeof readStory>): string | undefined {
      let id: string | undefined;
      doc.descendants((n) => {
        if (n.type.name === "opaque_inline") {
          const blip = findDeep(n.attrs.x as XElement, "a:blip");
          if (blip) id ??= attr(blip, "r:embed");
        }
        return id === undefined;
      });
      return id;
    }

    it("exports and reopens a picture inserted into a header declaring only xmlns:w", () => {
      const base = minimalDocx();
      const untouchedBefore = OpcPackage.fromZip(base).getBytes("word/footer2.xml")!;
      const d = importDocx(base);
      const hdrBytes = new Uint8Array([40, 50, 60]);

      const hdrRid = addMedia(d, hdrBytes, "png", "word/header1.xml");
      const hdrDoc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, [pictureNode(hdrRid)])]);
      d.pkg.setXml("word/header1.xml", writeStory(hdrDoc, d.pkg, "word/header1.xml"));

      const reopened = importDocx(exportDocx(d));
      const reopenedHdr = readStory(reopened.pkg, "word/header1.xml");
      const embed = firstEmbedId(reopenedHdr);
      expect(embed).toBe(hdrRid);
      expect(getMedia(reopened, embed!, "word/header1.xml")?.bytes).toEqual(hdrBytes);
      expect(reopened.pkg.getXml("word/header1.xml")!.root.a).toEqual({
        "xmlns:w": NS.w,
        "xmlns:wp": NS.wp,
        "xmlns:r": NS.r,
      });
      expect(Buffer.from(reopened.pkg.getBytes("word/footer2.xml")!).equals(Buffer.from(untouchedBefore))).toBe(true);
    });

    it("exports and reopens a picture inserted into a footer declaring only xmlns:w", () => {
      const base = minimalDocx();
      const untouchedBefore = OpcPackage.fromZip(base).getBytes("word/footer2.xml")!;
      const d = importDocx(base);
      const ftrBytes = new Uint8Array([70, 80, 90]);

      const ftrRid = addMedia(d, ftrBytes, "png", "word/footer1.xml");
      const ftrDoc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, [pictureNode(ftrRid)])]);
      d.pkg.setXml("word/footer1.xml", writeStory(ftrDoc, d.pkg, "word/footer1.xml"));

      const reopened = importDocx(exportDocx(d));
      const reopenedFtr = readStory(reopened.pkg, "word/footer1.xml");
      const embed = firstEmbedId(reopenedFtr);
      expect(embed).toBe(ftrRid);
      expect(getMedia(reopened, embed!, "word/footer1.xml")?.bytes).toEqual(ftrBytes);
      expect(reopened.pkg.getXml("word/footer1.xml")!.root.a).toEqual({
        "xmlns:w": NS.w,
        "xmlns:wp": NS.wp,
        "xmlns:r": NS.r,
      });
      expect(Buffer.from(reopened.pkg.getBytes("word/footer2.xml")!).equals(Buffer.from(untouchedBefore))).toBe(true);
    });

    it("exports and reopens a picture inserted into a body declaring only xmlns:w", () => {
      const base = minimalDocx();
      const untouchedBefore = OpcPackage.fromZip(base).getBytes("word/footer2.xml")!;
      const d = importDocx(base);
      const bodyBytes = new Uint8Array([10, 20, 30]);

      const bodyRid = addMedia(d, bodyBytes, "png");
      const bodyDoc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, [pictureNode(bodyRid)])]);

      const reopened = importDocx(exportDocx({ ...d, doc: bodyDoc }));
      const embed = firstEmbedId(reopened.doc);
      expect(embed).toBe(bodyRid);
      expect(getMedia(reopened, embed!)?.bytes).toEqual(bodyBytes);
      expect(reopened.pkg.getXml("word/document.xml")!.root.a).toEqual({
        "xmlns:w": NS.w,
        "xmlns:wp": NS.wp,
        "xmlns:r": NS.r,
      });
      expect(Buffer.from(reopened.pkg.getBytes("word/footer2.xml")!).equals(Buffer.from(untouchedBefore))).toBe(true);
    });

    function linksIn(doc: ReturnType<typeof readStory>): string[] {
      const out: string[] = [];
      doc.descendants((n) => {
        const m = n.marks.find((mk) => mk.type.name === "link" && mk.attrs.href);
        if (m) out.push(m.attrs.href as string);
        return true;
      });
      return out;
    }

    it("exports and reopens a hyperlink added in a body declaring only xmlns:w", () => {
      const dBody = importDocx(minimalDocx());
      const bodyLink = schema.marks.link.create({ href: "https://example.com/body" });
      const bodyDoc = schema.nodes.doc.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("body link", [bodyLink])]),
      ]);
      const reopenedBody = importDocx(exportDocx({ ...dBody, doc: bodyDoc }));
      expect(linksIn(reopenedBody.doc)).toEqual(["https://example.com/body"]);
    });

    it("exports and reopens a hyperlink added in a header declaring only xmlns:w", () => {
      const dHdr = importDocx(minimalDocx());
      const hdrLink = schema.marks.link.create({ href: "https://example.com/header" });
      const hdrDoc = schema.nodes.doc.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("header link", [hdrLink])]),
      ]);
      dHdr.pkg.setXml("word/header1.xml", writeStory(hdrDoc, dHdr.pkg, "word/header1.xml"));
      const reopenedHdr = importDocx(exportDocx(dHdr));
      expect(linksIn(readStory(reopenedHdr.pkg, "word/header1.xml"))).toEqual(["https://example.com/header"]);
    });

    it("declares xmlns:r when setFinalSectPr adds a header reference to a minimal document.xml", () => {
      const d = importDocx(minimalDocx());
      const untouchedBefore = d.pkg.getBytes("word/footer2.xml")!;
      const hdrRelId = d.pkg.addRelationship(d.mainPart, REL_TYPES.header, "header1.xml");
      const sectPr = withStoryReference(loadContext(d).sectPr, "header", "default", hdrRelId);
      setFinalSectPr(d, sectPr);

      const reopened = importDocx(exportDocx(d));
      expect(sectionInfo(reopened, loadContext(reopened).sectPr).headers.default).toBe("word/header1.xml");
      expect(reopened.pkg.getXml(reopened.mainPart)!.root.a).toEqual({
        "xmlns:w": NS.w,
        "xmlns:r": NS.r,
      });
      expect(Buffer.from(reopened.pkg.getBytes("word/footer2.xml")!).equals(Buffer.from(untouchedBefore))).toBe(true);
    });

    it("adds no extra root attributes to an unedited valid document (including xml:space and local xmlns:*)", () => {
      const d = importDocx(minimalDocx());
      // Include xml:space="preserve" and locally-scoped xmlns:a on a descendant.
      d.pkg.setText(
        "word/document.xml",
        `${DECL}<w:document xmlns:w="${NS.w}"><w:body><w:p><w:r><w:t xml:space="preserve"> spaced </w:t></w:r><w:r><a:graphic xmlns:a="${NS.a}"><a:graphicData uri="urn:test"/></a:graphic></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
      );
      const fresh = importDocx(d.pkg.toZip());
      const exported = exportPackage(fresh);
      expect(exported.getXml(fresh.mainPart)!.root.a).toEqual({ "xmlns:w": NS.w });

      // Legal agreement sample also gets no extra root attributes.
      const samplePkg = OpcPackage.fromZip(legalAgreementDocx());
      const origAttrs = { ...samplePkg.getXml("word/document.xml")!.root.a };
      const roundTripped = exportPackage(importDocx(legalAgreementDocx()));
      expect(roundTripped.getXml("word/document.xml")!.root.a).toEqual(origAttrs);
    });
  });
});

describe("link targets", () => {
  it("are live only for web, mail, phone and ftp URLs and in-document anchors", () => {
    const live = [
      "https://example.com/a?b=1#c",
      "http://example.com",
      "HTTPS://EXAMPLE.COM",
      "mailto:a@example.com",
      "tel:+15551234567",
      "ftp://example.com/",
      "#bookmark",
      " \thttps://example.com\n",
      "ht\ntps://example.com",
    ];
    for (const target of live) expect(safeLinkTarget(target), target).toBe(target);

    const dead = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      " javascript:alert(1)",
      "\u0001javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:MsgBox(1)",
      "file:///etc/passwd",
      "//example.com",
      "/relative/path",
      "example.com",
      "httpsx://example.com",
      "telnet://example.com",
      "ftp",
      "",
      " \t\n",
    ];
    for (const target of dead) expect(safeLinkTarget(target), target).toBeUndefined();
    expect(safeLinkTarget(null)).toBeUndefined();
    const t0 = performance.now();
    expect(safeLinkTarget(`x${" ".repeat(400_000)}x`)).toBeUndefined();
    expect(performance.now() - t0, "linear in the length").toBeLessThan(1000);
    expect(safeLinkTarget(undefined)).toBeUndefined();
  });

  it("that are not allowed round-trip unchanged", () => {
    const rels = "word/_rels/document.xml.rels";
    const pkg = OpcPackage.fromZip(legalAgreementDocx());
    pkg.setText(rels, pkg.getText(rels)!.replace('Target="https://example.com/terms"', 'Target="javascript:alert(1)"'));
    const bytes = pkg.toZip();

    const targets: unknown[] = [];
    importDocx(bytes).doc.descendants((n) => {
      const link = n.isText ? n.marks.find((m) => m.type.name === "link" && m.attrs.href) : null;
      if (link) targets.push(link.attrs.href);
      return true;
    });
    expect(targets).toEqual(["javascript:alert(1)"]);
    // Every other part comes back as it was, relationships included.
    assertLossless(bytes);
  });
});

describe("collaboration model", () => {
  it("survives a Yjs round trip unchanged", () => {
    const d = importDocx(legalAgreementDocx());
    const ydoc = new Y.Doc();
    const frag = ydoc.getXmlFragment("body");
    prosemirrorToYXmlFragment(d.doc, frag);
    // Sync to a second replica through the update protocol.
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(ydoc));
    const back = restoreAtomMarks(yXmlFragmentToProsemirror(schema, replica.getXmlFragment("body")));
    expect(back.eq(d.doc)).toBe(true);
  });
});

describe("numbering", () => {
  it("produces Word-style labels", () => {
    const pkg = OpcPackage.fromZip(legalAgreementDocx());
    const t = new NumberingTracker(parseNumbering(pkg.getXml("word/numbering.xml")!.root));
    const seq = [
      t.next("1", 0), t.next("1", 1), t.next("1", 1), t.next("1", 2), t.next("1", 2), t.next("1", 3),
      t.next("1", 2), t.next("1", 0), t.next("1", 1), t.next("3", 0), t.next("3", 0),
    ].map((l) => l?.text);
    expect(seq).toEqual(["1.", "1.1", "1.2", "(a)", "(b)", "(i)", "(c)", "2.", "2.1", "Schedule I", "Schedule II"]);
    expect(t.next("2", 0)?.text).toBe("\u2022");
  });
});

describe("number formats", () => {
  it("formats Word's non-Latin and text number formats", async () => {
    const { formatNumber } = await import("@essman/ooxml");
    expect([1, 2, 3].map((n) => formatNumber(n, "arabicAbjad"))).toEqual(["أ", "ب", "ج"]);
    expect([1, 2, 22, 23].map((n) => formatNumber(n, "hebrew2"))).toEqual(["א", "ב", "ת", "אא"]);
    expect([1, 15, 16, 21, 115].map((n) => formatNumber(n, "hebrew1"))).toEqual(["א", "טו", "טז", "כא", "קטו"]);
    expect(formatNumber(3, "decimalEnclosedCircle")).toBe("③");
    expect(formatNumber(21, "cardinalText")).toBe("Twenty-one");
    expect([1, 2, 3, 12, 20, 21].map((n) => formatNumber(n, "ordinalText"))).toEqual(["First", "Second", "Third", "Twelfth", "Twentieth", "Twenty-first"]);
    expect(formatNumber(42, "hindiNumbers")).toBe("٤٢");
  });
});

describe("units", () => {
  it("reads universal measures (Strict OOXML) as well as twips and half-points", async () => {
    const { twipsToPt, halfPtToPt } = await import("@essman/ooxml");
    expect(twipsToPt("1440")).toBe(72);
    expect(twipsToPt("612pt")).toBe(612);
    expect(twipsToPt("8.5in")).toBe(612);
    expect(twipsToPt("-36pt")).toBe(-36);
    expect(twipsToPt("2.54cm")).toBeCloseTo(72, 6);
    expect(halfPtToPt("24")).toBe(12);
    expect(halfPtToPt("11pt")).toBe(11);
  });
});

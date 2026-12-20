// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from "vitest";
import * as Y from "yjs";
import { TextSelection } from "prosemirror-state";
import { OpcPackage } from "@essman/ooxml";
import { schema } from "@essman/model";
import { EssmanEditor, importDocx, createDocument, commands } from "@essman/editor";

const tick = () => new Promise((r) => setTimeout(r, 0));
import { legalAgreementDocx } from "../fixtures/samples.js";

beforeAll(() => {
  // jsdom lacks these.
  URL.createObjectURL ??= () => "blob:essman-test";
  URL.revokeObjectURL ??= () => {};
  document.elementFromPoint ??= () => null;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} }) as DOMRect;
});

function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

function selectText(editor: EssmanEditor, text: string) {
  const { doc } = editor.view.state;
  let from = -1;
  doc.descendants((n, pos) => {
    if (from < 0 && n.isText && n.text!.includes(text)) from = pos + n.text!.indexOf(text);
    return from < 0;
  });
  if (from < 0) throw new Error(`text not found: ${text}`);
  editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(doc, from, from + text.length)));
}

function docXml(editor: EssmanEditor): string {
  return OpcPackage.fromZip(editor.exportDocx()).getText("word/document.xml")!;
}

/** An editor on a document with one linked word per paragraph: `link 0`, `link 1`, ... */
function linksEditor(links: Array<{ a?: Record<string, string>; href?: string }>): EssmanEditor {
  const doc = schema.nodes.doc.create(null, links.map(({ a, href }, i) =>
    schema.nodes.paragraph.create(null, schema.text(`link ${i}`, [schema.marks.link.create({ a: a ?? null, href: href ?? null })])),
  ));
  return new EssmanEditor(mount(), { document: { ...createDocument(), doc } });
}

const unsafeTargets = ["javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:MsgBox(1)", "file:///etc/passwd", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", " javascript:alert(1)", "\u0001javascript:alert(1)"];
const safeTargets = ["https://example.com/", "http://example.com", "mailto:a@example.com", "tel:+15551234567", "ftp://example.com/", "#bookmark"];

describe("link targets", () => {
  const hrefs = (editor: EssmanEditor) => [...editor.root.querySelectorAll("a.essman-link")].map((a) => a.getAttribute("href"));

  it("render a link live only for a web, mail, phone or anchor target", () => {
    const editor = linksEditor([
      ...unsafeTargets.map((href) => ({ href })),
      ...safeTargets.map((href) => ({ href })),
      { a: { "w:anchor": "bookmark" } },
      { a: { "w:history": "1" } },
      { href: "javascript:alert(1)", a: { "w:tooltip": "Read me" } },
    ]);
    expect(hrefs(editor)).toEqual([...unsafeTargets.map(() => null), ...safeTargets, "#bookmark", null, null]);
    // What is not live stays readable: the target, or the tooltip the file gives.
    const links = [...editor.root.querySelectorAll<HTMLElement>("a.essman-link")];
    expect(links[0].title).toBe("javascript:alert(1)");
    expect(links.at(-1)?.title).toBe("Read me");
    editor.destroy();
  });

  it("keep a file's links as they were", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    expect(hrefs(editor)).toEqual(["https://example.com/terms", "#_Ref_Client"]);
    editor.destroy();
  });

  it("leave a file's javascript: link off the page and write it back unchanged", () => {
    const pkg = OpcPackage.fromZip(legalAgreementDocx());
    const rels = "word/_rels/document.xml.rels";
    pkg.setText(rels, pkg.getText(rels)!.replace('Target="https://example.com/terms"', 'Target="javascript:alert(1)"'));
    const editor = new EssmanEditor(mount(), { document: importDocx(pkg.toZip()) });
    const link = editor.root.querySelector<HTMLElement>("a.essman-link")!;
    expect(link.hasAttribute("href")).toBe(false);
    expect(link.title).toBe("javascript:alert(1)");

    const out = OpcPackage.fromZip(editor.exportDocx());
    expect(out.getText(rels)).toBe(pkg.getText(rels));
    expect(out.getText("word/document.xml")).toMatch(/<w:hyperlink r:id="rIdLink1" w:history="1">/);
    editor.destroy();
  });

  it("keep an unsafe target through copy and paste", () => {
    const editor = linksEditor([{ href: "javascript:alert(1)", a: { "w:history": "1" } }]);
    selectText(editor, "link 0");
    const { dom } = editor.view.serializeForClipboard(editor.view.state.selection.content());
    const tr = editor.view.state.tr.insert(editor.view.state.doc.content.size, schema.nodes.paragraph.create());
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.doc.content.size - 1)));
    expect(editor.view.pasteHTML(dom.innerHTML, new Event("paste") as ClipboardEvent)).toBe(true);

    const pasted = editor.view.state.doc.lastChild!.firstChild!;
    expect(pasted.marks.find((m) => m.type.name === "link")?.attrs).toEqual({ a: { "w:history": "1" }, href: "javascript:alert(1)" });
    expect(hrefs(editor)).toEqual([null, null]);
    editor.destroy();
  });

  it("keep an unsafe link when the page changes the text inside it", async () => {
    const editor = linksEditor([{ href: "javascript:alert(1)", a: { "w:history": "1" } }]);
    const text = editor.root.querySelector("a.essman-link")!.firstChild as Text;
    text.data = "lin!k 0";
    await tick();
    const first = editor.view.state.doc.firstChild!.firstChild!;
    expect(first.text).toBe("lin!k 0");
    expect(first.marks.find((m) => m.type.name === "link")?.attrs).toEqual({ a: { "w:history": "1" }, href: "javascript:alert(1)" });
    editor.destroy();
  });

  it("are refused by setLink when they are not allowed, leaving the document as it was", () => {
    const editor = new EssmanEditor(mount(), { document: createDocument() });
    editor.view.dispatch(editor.view.state.tr.insertText("Payment"));
    selectText(editor, "Payment");
    const before = editor.view.state.doc;
    for (const href of ["javascript:alert(1)", " java\tscript:alert(1)", "file:///etc/passwd", "example.com", ""]) {
      expect(editor.commands.link(href), JSON.stringify(href)).toBe(false);
      expect(editor.view.state.doc.eq(before)).toBe(true);
    }
    expect(hrefs(editor)).toEqual([]);
    expect(editor.commands.link("https://essman.dev")).toBe(true);
    expect(hrefs(editor)).toEqual(["https://essman.dev"]);
    editor.destroy();
  });
});

describe("EssmanEditor", () => {
  it("renders Word numbering, styles, merged cells and pictures", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    const labels = [...editor.root.querySelectorAll(".essman-num")].map((n) => n.textContent);
    expect(labels).toEqual(["1.", "1.1", "1.2", "(a)", "(b)", "(i)", "(ii)", "2.", "\u2022", "o", "\u2022", "Schedule I "]);
    expect(editor.root.querySelector('p[data-pstyle="Title"]')?.textContent).toBe("MASTER SERVICES AGREEMENT");
    expect(editor.root.querySelector('td[rowspan="2"]')).not.toBeNull();
    expect(editor.root.querySelector("td.essman-vmerge-cont")).not.toBeNull();
    expect(editor.root.querySelector(".essman-picture img")).not.toBeNull();
    // A Letter section, then an A4 one with a 1800-twip left margin: the page
    // element is as wide as the widest page, and the A4 section's blocks are
    // inset to its text column (pages are centred).
    expect(editor.page.style.width).toBe("612pt");
    expect(editor.page.style.padding).toBe("72pt");
    const last = editor.view.dom.lastElementChild as HTMLElement;
    expect(last.style.getPropertyValue("--es-l")).toBe(`${((612 - 595.3) / 2 + 90 - 72).toFixed(2)}pt`);
    editor.destroy();
  });

  it("toggles bold the Word way and exports it", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    selectText(editor, "18 December 2026"); // already bold
    expect(editor.formatState().bold).toBe(true);
    editor.commands.bold();
    expect(editor.formatState().bold).toBe(false);
    selectText(editor, "Payment"); // Heading 1 → not bold by style here
    editor.commands.bold();
    editor.commands.italic();
    const xml = docXml(editor);
    expect(xml).toContain('<w:t xml:space="preserve">This Agreement is made on 18 December 2026 between </w:t>');
    expect(xml).not.toMatch(/<w:b\/><w:bCs\/><\/w:rPr><w:t>18 December 2026/);
    expect(xml).toMatch(/<w:rPr><w:b\/><w:bCs\/><w:i\/><w:iCs\/><\/w:rPr><w:t>Payment<\/w:t>/);
    editor.destroy();
  });

  it("writes w:val=0 when turning off style-inherited formatting", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    // Quote style is italic in the template.
    selectText(editor, "Bullet one");
    editor.commands.paragraphStyle("Quote");
    selectText(editor, "Bullet one");
    expect(editor.formatState().italic).toBe(true);
    editor.commands.italic();
    expect(editor.formatState().italic).toBe(false);
    expect(docXml(editor)).toContain('<w:i w:val="0"/><w:iCs w:val="0"/></w:rPr><w:t>Bullet one</w:t>');
    editor.destroy();
  });

  it("creates lists in numbering.xml and continues them", () => {
    const editor = new EssmanEditor(mount(), { document: createDocument() });
    editor.view.dispatch(editor.view.state.tr.insertText("First"));
    editor.commands.numberedList();
    // Enter at the end continues the list.
    editor.exec(commands.splitParagraph(editor));
    editor.view.dispatch(editor.view.state.tr.insertText("Second"));
    const labels = [...editor.root.querySelectorAll(".essman-num")].map((n) => n.textContent);
    expect(labels).toEqual(["1.", "2."]);
    const pkg = OpcPackage.fromZip(editor.exportDocx());
    expect(pkg.getText("word/numbering.xml")).toContain('<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>');
    expect(pkg.getText("word/document.xml")).toContain('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
    editor.destroy();
  });

  it("switches to the style's next style after a heading", () => {
    const editor = new EssmanEditor(mount(), { document: createDocument() });
    editor.view.dispatch(editor.view.state.tr.insertText("Title"));
    editor.commands.paragraphStyle("Heading1");
    editor.exec(commands.splitParagraph(editor));
    expect(editor.formatState().styleId).toBe("Normal");
    editor.destroy();
  });

  it("keeps two collaborating editors in sync, including package parts", async () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(b, u, "remote"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(a, u, "remote"));

    const e1 = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()), collab: { ydoc: a } });
    const e2 = new EssmanEditor(mount(), { collab: { ydoc: b } });
    await tick();
    expect(e2.view.state.doc.textContent).toBe(e1.view.state.doc.textContent);

    // Formatting an image-containing range on one side reaches the other with the atom's marks.
    selectText(e1, "page field and an image: ");
    e1.view.dispatch(e1.view.state.tr.setSelection(TextSelection.create(e1.view.state.doc, e1.view.state.selection.from, e1.view.state.selection.to + 1)));
    e1.commands.bold();
    // A new list on e2 changes numbering.xml, which must reach e1.
    selectText(e2, "Unicode");
    e2.commands.bulletList();
    await tick();

    const x1 = docXml(e1);
    const x2 = docXml(e2);
    expect(x1).toBe(x2);
    expect(x1).toMatch(/<w:r><w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t xml:space="preserve">page field and an image: <\/w:t><w:drawing>/);
    expect(OpcPackage.fromZip(e1.exportDocx()).getText("word/numbering.xml")).toBe(OpcPackage.fromZip(e2.exportDocx()).getText("word/numbering.xml"));
    e1.destroy();
    e2.destroy();
  });
});

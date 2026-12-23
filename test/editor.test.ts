// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from "vitest";
import * as Y from "yjs";
import { TextSelection } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";
import { OpcPackage, el, child, attr, ROOT_NS_ATTRS, type XElement } from "@essman/ooxml";
import { schema, atom } from "@essman/model";
import { EssmanEditor, importDocx, createDocument, commands } from "@essman/editor";
import { exportDocx, loadContext, withTitlePg, setEvenAndOddHeaders } from "@essman/docx";

const tick = () => new Promise((r) => setTimeout(r, 0));
import { legalAgreementDocx } from "../fixtures/samples.js";
import { buildDocx } from "./build-docx.js";

beforeAll(() => {
  // jsdom lacks these.
  URL.createObjectURL ??= () => "blob:essman-test";
  URL.revokeObjectURL ??= () => {};
  document.elementFromPoint ??= () => null;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} }) as DOMRect;
  (window as any).ClipboardEvent ??= class extends Event {
    clipboardData: any;
    constructor(type: string, init: any = {}) {
      super(type, init);
      this.clipboardData = init.clipboardData ?? { getData: () => "", setData: () => {}, types: [] };
    }
  };
});

function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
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

  it("keep a file's links when something outside the view changes an attribute on the link element", async () => {
    const editor = linksEditor([
      { href: "https://example.com/terms", a: { "w:history": "1", "w:id": "7", "w:tooltip": "Terms" } },
      { href: "javascript:alert(1)", a: { "w:history": "1", "w:id": "8" } },
      { a: { "w:anchor": "bookmark", "w:history": "1" } },
    ]);
    const mark = (i: number) => editor.view.state.doc.child(i)!.firstChild!.marks.find((m) => m.type.name === "link")!.attrs;
    // What a spell-checking extension or a host script does to an element.
    const poke = (v: string) => {
      for (const a of editor.root.querySelectorAll("a.essman-link")) {
        a.setAttribute("data-probe", v);
        a.setAttribute("spellcheck", "false");
      }
    };
    poke("1");
    await tick();
    poke("2");
    await tick();
    await new Promise((r) => setTimeout(r, 50));
    expect(mark(0)).toEqual({ a: { "w:history": "1", "w:id": "7", "w:tooltip": "Terms" }, href: "https://example.com/terms" });
    expect(mark(1)).toEqual({ a: { "w:history": "1", "w:id": "8" }, href: "javascript:alert(1)" });
    expect(mark(2)).toEqual({ a: { "w:anchor": "bookmark", "w:history": "1" }, href: null });
    // The page still renders as it did.
    expect(hrefs(editor)).toEqual(["https://example.com/terms", null, "#bookmark"]);
    // And nothing is lost on the way out: every hyperlink keeps its attributes,
    // the unsafe one keeps its element, the anchor stays an anchor.
    const links = (docXml(editor).match(/<w:hyperlink[^>]*>/g) ?? []).map((s) => s.replace(/ r:id="[^"]*"/, ""));
    expect(links.length).toBe(3);
    expect(links[0]).toContain('w:id="7"');
    expect(links[0]).toContain('w:tooltip="Terms"');
    expect(links[0]).toContain('w:history="1"');
    expect(links[1]).toContain('w:id="8"');
    expect(links[1]).toContain('w:history="1"');
    expect(links[2]).toContain('w:anchor="bookmark"');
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

// ---------------------------------------------------------------------------
// Content controls (sdt_block)
// ---------------------------------------------------------------------------

const para = (text = "", extra?: PMNode): PMNode => schema.nodes.paragraph.create(null, text ? [schema.text(text), ...(extra ? [extra] : [])] : extra ? [extra] : undefined);
const sdt = (sdtPr: XElement | null, ...kids: PMNode[]): PMNode => schema.nodes.sdt_block.create({ sdtPr }, kids);

const ID = (v: string) => el("w:id", { "w:val": v });
const LOCK = (v: string) => el("w:lock", { "w:val": v });
const sdtPrs = {
  open: el("w:sdtPr", null, [ID("10"), el("w:alias", { "w:val": "Open" })]),
  contentLocked: el("w:sdtPr", null, [ID("11"), el("w:alias", { "w:val": "Locked" }), LOCK("contentLocked")]),
  sdtLocked: el("w:sdtPr", null, [ID("12"), LOCK("sdtLocked")]),
  sdtContentLocked: el("w:sdtPr", null, [ID("13"), LOCK("sdtContentLocked")]),
  dataBound: el("w:sdtPr", null, [ID("14"), el("w:dataBinding", { "w:xpath": "/root/a", "w:storeItemID": "s1" })]),
  placeholder: el("w:sdtPr", null, [ID("15"), el("w:showingPlcHdr")]),
};

/** An editor over a body document built here, with or without controls. */
function controlEditor(...kids: PMNode[]): EssmanEditor {
  return new EssmanEditor(mount(), { document: { ...createDocument(), doc: schema.nodes.doc.create(null, kids) } });
}

function control(editor: EssmanEditor, id: string): { start: number; end: number; node: PMNode } {
  let found: { start: number; end: number; node: PMNode } | null = null;
  editor.view.state.doc.descendants((node, pos) => {
    if (!found && node.type.name === "sdt_block" && attr(child(node.attrs.sdtPr as XElement, "w:id"), "w:val") === id) {
      found = { start: pos, end: pos + node.nodeSize, node };
    }
    return !found;
  });
  if (!found) throw new Error(`no control ${id}`);
  return found;
}

function cursorAt(editor: EssmanEditor, pos: number) {
  editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, pos)));
}

function outline(doc: PMNode): string {
  const name = (n: PMNode) => (n.type.name === "sdt_block" ? "S" : n.type.name === "paragraph" ? "p" : n.type.name);
  const walk = (n: PMNode): string => (n.isText ? JSON.stringify(n.text) : name(n) + (n.content.size ? `[${(() => { const o: PMNode[] = []; n.forEach((c) => o.push(c)); return o.map(walk).join(","); })()}]` : ""));
  return walk(doc);
}

function nodesOf(doc: PMNode): PMNode[] {
  const out: PMNode[] = [];
  doc.descendants((n) => { out.push(n); return true; });
  return out;
}

/** Press a key through the real keymap chain. */
function press(editor: EssmanEditor, key: string): boolean {
  const view = editor.view;
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  return view.someProp("handleKeyDown", (f) => f(view, event) === true) ?? false;
}

describe("content controls", () => {
  it("refuses typing, deleting, pasting and bold in a content-locked and in a data-bound control, and allows them in an unlocked and an sdtLocked one", () => {
    const editor = controlEditor(
      para("outside"),
      sdt(sdtPrs.contentLocked, para("locked")),
      sdt(sdtPrs.sdtContentLocked, para("both")),
      sdt(sdtPrs.dataBound, para("bound")),
      sdt(sdtPrs.open, para("open")),
      sdt(sdtPrs.sdtLocked, para("sdtlocked")),
    );
    const inside = (id: string) => control(editor, id).start + 2;
    const itsText = (id: string) => {
      const c = control(editor, id);
      return TextSelection.create(editor.view.state.doc, c.start + 2, c.start + 2 + (c.node.firstChild!.textContent?.length ?? 0));
    };
    for (const [id, allowed] of [["11", false], ["13", false], ["14", false], ["10", true], ["12", true]] as const) {
      // Typing.
      let before = editor.view.state.doc;
      cursorAt(editor, inside(id));
      editor.view.dispatch(editor.view.state.tr.insertText("X"));
      expect(editor.view.state.doc.eq(before), `typing in ${id}`).toBe(!allowed);
      // Deleting.
      before = editor.view.state.doc;
      editor.view.dispatch(editor.view.state.tr.setSelection(itsText(id)).deleteSelection());
      expect(editor.view.state.doc.eq(before), `deleting in ${id}`).toBe(!allowed);
      // Pasting.
      before = editor.view.state.doc;
      cursorAt(editor, inside(id));
      editor.view.pasteText("P");
      expect(editor.view.state.doc.eq(before), `pasting in ${id}`).toBe(!allowed);
      // Bold.
      before = editor.view.state.doc;
      editor.view.dispatch(editor.view.state.tr.setSelection(itsText(id)));
      editor.commands.bold();
      expect(editor.view.state.doc.eq(before), `bold in ${id}`).toBe(!allowed);
      // Undo of an allowed change is not refused.
      if (allowed) {
        editor.commands.undo();
        expect(editor.view.state.doc.eq(before), `undo after bold in ${id}`).toBe(true);
        editor.commands.redo();
      }
    }
    editor.destroy();
  });

  it("deletes a whole control across it, unless the lock keeps the control", () => {
    for (const [pr, allowed] of [[sdtPrs.contentLocked, true], [sdtPrs.dataBound, true], [sdtPrs.open, true], [sdtPrs.sdtLocked, false], [sdtPrs.sdtContentLocked, false]] as const) {
      const editor = controlEditor(para("before"), sdt(pr, para("held")), para("after"));
      const id = attr(child(pr, "w:id"), "w:val")!;
      let startPos = -1;
      editor.view.state.doc.descendants((n, pos) => { if (startPos < 0 && n.isText && n.text === "before") startPos = pos + 1; });
      let endPos = -1;
      editor.view.state.doc.descendants((n, pos) => { if (endPos < 0 && n.isText && n.text === "after") endPos = pos; });
      editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, startPos, endPos)).deleteSelection());
      const stillThere = nodesOf(editor.view.state.doc).some((n) => n.type.name === "sdt_block");
      expect(stillThere, `whole deletion of ${id}`).toBe(!allowed);
      if (!allowed) expect(editor.view.state.doc.textContent).toBe("beforeheldafter");
      editor.destroy();
    }
  });

  it("applies a remote change inside a locked control, keeps marks on its atoms, and keeps two editors equal", async () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(b, u, "remote"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(a, u, "remote"));
    // The break's marks live only in its m attribute after a sync, so the atom-marks
    // follow-up transaction must pass the lock as bookkeeping.
    const br = atom("break", { a: { "w:type": "page" } }, [schema.marks.run.create({ rPr: [el("w:b")] })]);
    const e1 = new EssmanEditor(mount(), { document: { ...createDocument(), doc: schema.nodes.doc.create(null, [sdt(sdtPrs.contentLocked, para("locked", br))]) }, collab: { ydoc: a } });
    const e2 = new EssmanEditor(mount(), { collab: { ydoc: b } });
    await tick();
    expect(e2.view.state.doc.textContent).toBe(e1.view.state.doc.textContent);
    const firstBreak = (ed: EssmanEditor) => {
      let found: PMNode | null = null;
      ed.view.state.doc.descendants((n) => { if (!found && n.type.name === "break") found = n; return !found; });
      return found!;
    };
    expect(firstBreak(e1)!.marks.length).toBe(1);
    expect(firstBreak(e2)!.marks.length).toBe(1);
    // A change from a client that does not know the lock reaches both.
    const frag = b.getXmlFragment("body");
    const sdtY = frag.toArray().find((t) => (t as Y.XmlElement).nodeName === "sdt_block") as Y.XmlElement;
    const pY = sdtY.toArray().find((t) => (t as Y.XmlElement).nodeName === "paragraph") as Y.XmlElement;
    const textY = pY.toArray().find((t) => t instanceof Y.XmlText) as Y.XmlText;
    frag.doc!.transact(() => textY.insert(0, "remote "));
    await tick();
    expect(e1.view.state.doc.textContent).toBe("remote locked");
    expect(e2.view.state.doc.textContent).toBe("remote locked");
    expect(e1.view.state.doc.eq(e2.view.state.doc)).toBe(true);
    // A local change inside the locked control is still refused here.
    const before = e1.view.state.doc;
    cursorAt(e1, control(e1, "11").start + 2);
    e1.view.dispatch(e1.view.state.tr.insertText("X"));
    expect(e1.view.state.doc.eq(before)).toBe(true);
    e1.destroy();
    e2.destroy();
  });

  it("replaces the document on load although a locked control is in it", async () => {
    const ydoc = new Y.Doc();
    const editor = new EssmanEditor(mount(), { document: { ...createDocument(), doc: schema.nodes.doc.create(null, [sdt(sdtPrs.sdtContentLocked, para("one")), para("x")]) }, collab: { ydoc } });
    await tick();
    editor.load({ ...createDocument(), doc: schema.nodes.doc.create(null, [para("two")]) });
    expect(editor.view.state.doc.textContent).toBe("two");
    editor.destroy();
  });

  it("removes w:showingPlcHdr at the first edit and one undo restores text and property", async () => {
    for (const collab of [false, true]) {
      const editor = new EssmanEditor(mount(), {
        document: { ...createDocument(), doc: schema.nodes.doc.create(null, [sdt(sdtPrs.placeholder, para("Pick a value")), para("after")]) },
        ...(collab ? { collab: { ydoc: new Y.Doc() } } : {}),
      });
      await tick();
      const showing = () => !!child(control(editor, "15").node.attrs.sdtPr as XElement, "w:showingPlcHdr");
      expect(showing()).toBe(true);
      cursorAt(editor, control(editor, "15").start + 2);
      editor.view.dispatch(editor.view.state.tr.insertText("X "));
      expect(editor.view.state.doc.textContent).toContain("X Pick a value");
      expect(showing()).toBe(false);
      editor.commands.undo();
      expect(editor.view.state.doc.textContent).toBe("Pick a valueafter");
      expect(showing()).toBe(true);
      editor.destroy();
    }
  });

  it("keeps Enter inside and does not join across an edge, from either side", () => {
    const editor = controlEditor(para("before"), sdt(sdtPrs.open, para("a"), para(""), para("c")), para("after"));
    const structure = () => outline(editor.view.state.doc);
    // Enter in the empty paragraph in the middle: one control with one more paragraph.
    cursorAt(editor, control(editor, "10").start + 4);
    expect(press(editor, "Enter")).toBe(true);
    expect(structure()).toBe('doc[p["before"],S[p["a"],p,p,p["c"]],p["after"]]');
    // Backspace at the start of the first paragraph inside.
    cursorAt(editor, control(editor, "10").start + 2);
    expect(press(editor, "Backspace")).toBe(true);
    expect(structure()).toBe('doc[p["before"],S[p["a"],p,p,p["c"]],p["after"]]');
    // Delete at the end of the last paragraph inside.
    const last = control(editor, "10");
    cursorAt(editor, last.end - 2);
    expect(press(editor, "Delete")).toBe(true);
    expect(structure()).toBe('doc[p["before"],S[p["a"],p,p,p["c"]],p["after"]]');
    // Backspace at the start of the paragraph after the control.
    cursorAt(editor, last.end + 1);
    expect(press(editor, "Backspace")).toBe(true);
    expect(structure()).toBe('doc[p["before"],S[p["a"],p,p,p["c"]],p["after"]]');
    // Delete at the end of the paragraph before the control.
    cursorAt(editor, control(editor, "10").start - 1);
    expect(press(editor, "Delete")).toBe(true);
    expect(structure()).toBe('doc[p["before"],S[p["a"],p,p,p["c"]],p["after"]]');
    // Nothing was refused that should not be: a join inside the control still works.
    cursorAt(editor, control(editor, "10").start + 3);
    expect(press(editor, "Delete")).toBe(true);
    expect(structure()).toBe('doc[p["before"],S[p["a"],p,p["c"]],p["after"]]');
    editor.destroy();
  });

  it("undoes and redoes the insertion of a control that itself may not be deleted", () => {
    for (const pr of [sdtPrs.sdtContentLocked, sdtPrs.sdtLocked]) {
      const editor = controlEditor(para("one"), sdt(pr, para("held")));
      const id = attr(child(pr, "w:id"), "w:val")!;
      const controls = () => nodesOf(editor.view.state.doc).filter((n) => n.type.name === "sdt_block").length;
      // An allowed edit first, so there is something earlier to undo.
      cursorAt(editor, 1);
      editor.view.dispatch(editor.view.state.tr.insertText("X"));
      // Insert a copy of the control after the existing one.
      const c = control(editor, id);
      editor.view.dispatch(editor.view.state.tr.insert(c.end, c.node.copy(c.node.content)));
      expect(controls()).toBe(2);
      editor.commands.undo();
      expect(controls()).toBe(1);
      editor.commands.undo();
      expect(editor.view.state.doc.textContent).toBe("oneheld");
      editor.commands.redo();
      expect(editor.view.state.doc.textContent).toBe("Xoneheld");
      editor.commands.redo();
      expect(controls()).toBe(2);
      editor.destroy();
    }
  });

  it("removes an empty paragraph beside a control instead of joining with it, leaving the control unchanged", () => {
    // Delete at the end of the empty paragraph before the control.
    const a = controlEditor(para(""), sdt(sdtPrs.open, para("a")), para(""), para("z"));
    cursorAt(a, 1);
    expect(press(a, "Delete")).toBe(true);
    expect(outline(a.view.state.doc)).toBe('doc[S[p["a"]],p,p["z"]]');
    a.destroy();
    // Backspace at the start of the empty paragraph after the control.
    const b = controlEditor(para(""), sdt(sdtPrs.open, para("a")), para(""), para("z"));
    cursorAt(b, 8);
    expect(press(b, "Backspace")).toBe(true);
    expect(outline(b.view.state.doc)).toBe('doc[p,S[p["a"]],p["z"]]');
    b.destroy();
  });

  it("marks the control the cursor is in", () => {
    const editor = controlEditor(sdt(sdtPrs.open, para("a")), para("after"));
    const active = () => [...editor.view.dom.querySelectorAll(".essman-sdt.essman-sdt-active")].length;
    // The cursor starts at the document start, inside the control.
    expect(active()).toBe(1);
    cursorAt(editor, control(editor, "10").end + 2);
    expect(active()).toBe(0);
    cursorAt(editor, control(editor, "10").start + 2);
    expect(active()).toBe(1);
    editor.destroy();
  });

  it("drops contextual spacing across a control's edges, as Word does", () => {
    const spaced = () => schema.nodes.paragraph.create({ pPr: [el("w:contextualSpacing")] });
    const editor = controlEditor(spaced(), sdt(sdtPrs.open, spaced(), spaced()), spaced());
    const dropped = () =>
      [...editor.view.dom.querySelectorAll("p")].map((p) => `${p.classList.contains("essman-no-before") ? "0" : ""}/${p.classList.contains("essman-no-after") ? "0" : ""}`);
    // Every paragraph has the same (default) style: the pairs across the control's edges pair up too.
    expect(dropped()).toEqual(["/0", "0/0", "0/0", "0/"]);
    editor.destroy();
  });
});

// ---------------------------------------------------------------------------
// Content controls in the body (import, layout, numbering)
// ---------------------------------------------------------------------------

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");

/** A .docx whose numbering has numId 1 (1. 2. 3.) and numId 2 (the same, restarted). */
function withNumbering(bytes: Uint8Array): Uint8Array {
  const pkg = OpcPackage.fromZip(bytes);
  const lvl = `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`;
  pkg.setText(
    "word/numbering.xml",
    `${DECL}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvl}</w:abstractNum>` +
      `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num></w:numbering>`,
  );
  return pkg.toZip();
}

describe("content controls in the body", () => {
  const numbered = (t: string, numId = 1) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const bodyP = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t>${t}</w:t></w:r></w:p>`;
  const control = (inner: string) => `<w:sdt><w:sdtPr><w:id w:val="21"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

  it("numbers through a control, and a list started right after one ignores it", () => {
    const body = numbered("one") + control(numbered("two")) + numbered("three") + control(bodyP("plain")) + numbered("fresh", 2);
    const editor = new EssmanEditor(mount(), { document: importDocx(withNumbering(buildDocx(body))) });
    const labels = [...editor.root.querySelectorAll(".essman-num")].map((n) => n.textContent);
    // The control's paragraph counts (2.), the plain one does not, the new list starts at 1.
    expect(labels).toEqual(["1.", "2.", "3.", "1."]);
    editor.destroy();
  });

  it("gives an empty section-break paragraph no list number", () => {
    const sectionEnd = (inner: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:sectPr/></w:pPr>${inner}</w:p>`;
    const bookmark = `<w:bookmarkStart w:id="0" w:name="end"/><w:bookmarkEnd w:id="0"/>`;
    const body = sectionEnd("") + control(sectionEnd(bookmark)) + numbered("chapter") + sectionEnd("<w:r><w:t>text</w:t></w:r>") + numbered("next");
    const editor = new EssmanEditor(mount(), { document: importDocx(withNumbering(buildDocx(body))) });
    const labels = [...editor.root.querySelectorAll(".essman-num")].map((n) => n.textContent);
    expect(labels).toEqual(["1.", "2.", "3."]);
    editor.destroy();
  });

  it("insets a control's inner blocks to their section's column, never the control itself", () => {
    const sect = `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    // A landscape section, then a letter one (the final sectPr): the letter
    // section's blocks — the control's paragraph among them — are inset by the
    // difference to the widest (landscape) page.
    const body = bodyP("landscape") + bodyP("end of section one", sect) + control(bodyP("inside")) + bodyP("after");
    const editor = new EssmanEditor(mount(), { document: importDocx(buildDocx(body)) });
    const insetOf = (el: Element | null) => (el as HTMLElement | null)?.style.getPropertyValue("--es-l") ?? "";
    const wrapper = editor.view.dom.querySelector(".essman-sdt")!;
    expect(insetOf(wrapper)).toBe("");
    expect(insetOf(wrapper.querySelector("p"))).toBe("90.00pt");
    const paras = editor.view.dom.querySelectorAll(".ProseMirror > p");
    expect(insetOf(paras[1])).toBe(""); // the landscape section's own text is at the column
    expect(insetOf(paras[2])).toBe("90.00pt"); // the paragraph after the control is inset like the control's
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

// ---------------------------------------------------------------------------
// Different first page, odd and even pages
// ---------------------------------------------------------------------------

describe("different first page and odd/even pages", () => {
  const names = (e: XElement | undefined) => (e?.c ?? []).map((c) => (typeof c === "string" ? c : c.n));
  const settingsOf = (bytes: Uint8Array) => OpcPackage.fromZip(bytes).getXml("word/settings.xml")!.root;
  const p = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t>${t}</w:t></w:r></w:p>`;
  const sectPr = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`;
  /**
   * Three sections: the first ends at a paragraph, the second at one inside a
   * control, then the final one. The first declares the headers; the others
   * inherit them.
   */
  const threeSections = () => {
    const pkg = OpcPackage.fromZip(buildDocx(
      p("one", sectPr) + `<w:sdt><w:sdtPr><w:id w:val="31"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p("two", sectPr)}</w:sdtContent></w:sdt>` + p("three"),
      { header: p("DEFAULT"), firstHeader: p("FIRST") },
    ));
    const xml = pkg.getText("word/document.xml")!;
    const refs = xml.match(/<w:headerReference [^>]*\/>/g)!.join("");
    pkg.setText("word/document.xml", xml.replace(/<w:headerReference [^>]*\/>/g, "").replace("<w:sectPr>", `<w:sectPr>${refs}`));
    return importDocx(pkg.toZip());
  };
  const posOf = (editor: EssmanEditor, text: string) => {
    selectText(editor, text);
    return editor.view.state.selection.from;
  };
  const flags = (editor: EssmanEditor) => [0, 1, 2].map((s) => editor.differentFirstPage(s));
  const headerText = (editor: EssmanEditor) => editor.root.querySelector(".essman-frame .essman-header")?.textContent ?? "";

  it("sets w:titlePg in schema order and removes it, keeping everything else", () => {
    const before = el("w:sectPr", { "w:rsidR": "00AB" }, [
      el("w:headerReference", { "w:type": "first", "r:id": "rId9" }),
      el("w:footerReference", { "w:type": "default", "r:id": "rId8" }),
      el("w:pgSz"), el("w:cols"), el("w:docGrid"),
    ]);
    const on = withTitlePg(before, true);
    expect(names(on)).toEqual(["w:headerReference", "w:footerReference", "w:pgSz", "w:cols", "w:titlePg", "w:docGrid"]);
    expect(on.a).toEqual({ "w:rsidR": "00AB" });
    expect(withTitlePg(on, false)).toEqual(before);
    expect(names(withTitlePg(undefined, true))).toEqual(["w:titlePg"]);
  });

  it("sets w:evenAndOddHeaders in schema order and removes it", () => {
    const d = createDocument();
    setEvenAndOddHeaders(d, true);
    expect(names(d.pkg.getXml("word/settings.xml")!.root)).toEqual(["w:zoom", "w:defaultTabStop", "w:evenAndOddHeaders", "w:characterSpacingControl", "w:compat"]);
    expect(loadContext(d).evenAndOddHeaders).toBe(true);
    setEvenAndOddHeaders(d, false);
    expect(names(d.pkg.getXml("word/settings.xml")!.root)).toEqual(["w:zoom", "w:defaultTabStop", "w:characterSpacingControl", "w:compat"]);
  });

  it("creates the settings part only when switching on a document without one", () => {
    const d = createDocument();
    const rels = "word/_rels/document.xml.rels";
    d.pkg.setText(rels, d.pkg.getText(rels)!.replace(/<Relationship [^>]*Target="settings.xml"\/>/, ""));
    d.pkg.setText("[Content_Types].xml", d.pkg.getText("[Content_Types].xml")!.replace(/<Override PartName="\/word\/settings.xml"[^>]*\/>/, ""));
    d.pkg.parts.delete("word/settings.xml");
    setEvenAndOddHeaders(d, false);
    expect(d.pkg.has("word/settings.xml")).toBe(false);
    setEvenAndOddHeaders(d, true);
    expect(names(d.pkg.getXml("word/settings.xml")!.root)).toEqual(["w:evenAndOddHeaders"]);
    expect(d.pkg.getText(rels)).toContain('Target="settings.xml"');
    expect(d.pkg.getText("[Content_Types].xml")).toContain('PartName="/word/settings.xml"');
    expect(loadContext(importDocx(exportDocx(d))).evenAndOddHeaders).toBe(true);
  });

  it("reads w:evenAndOddHeaders with w:val 0 or false as off", () => {
    for (const [val, on] of [["0", false], ["false", false], ["1", true], ["true", true]] as const) {
      const d = createDocument();
      const xml = d.pkg.getText("word/settings.xml")!.replace("<w:characterSpacingControl", `<w:evenAndOddHeaders w:val="${val}"/><w:characterSpacingControl`);
      d.pkg.setText("word/settings.xml", xml);
      expect(loadContext(d).evenAndOddHeaders, val).toBe(on);
    }
  });

  it("switches the first page per section, inside a content control too, and survives export", () => {
    let changes = 0;
    let updates = 0;
    const editor = new EssmanEditor(mount(), { document: threeSections(), onChange: () => changes++, onUpdate: () => updates++ });
    expect(flags(editor)).toEqual([false, false, false]);
    for (const [section, text] of [[0, "one"], [1, "two"], [2, "three"]] as const) {
      cursorAt(editor, posOf(editor, text));
      changes = updates = 0;
      expect(editor.commands.differentFirstPage()).toBe(true);
      expect(flags(editor)).toEqual([0, 1, 2].map((s) => s <= section));
      expect(changes).toBeGreaterThan(0);
      expect(updates).toBeGreaterThan(0);
    }
    const back = new EssmanEditor(mount(), { document: importDocx(editor.exportDocx()) });
    expect(flags(back)).toEqual([true, true, true]);
    // References to the headers are still where they were.
    expect(docXml(back).match(/<w:headerReference /g)).toHaveLength(2);
    expect(back.commands.differentFirstPage(false, 1)).toBe(true);
    expect(flags(back)).toEqual([true, false, true]);
    expect(back.commands.differentFirstPage(false, 2)).toBe(true);
    const out = OpcPackage.fromZip(back.exportDocx());
    expect(out.getText("word/document.xml")!.match(/<w:titlePg\/>/g)).toHaveLength(1);
    expect(out.has("word/header1.xml") && out.has("word/header2.xml")).toBe(true);
    for (const bad of [-1, 3, 0.5]) expect(back.setDifferentFirstPage(true, bad), String(bad)).toBe(false);
    editor.destroy();
    back.destroy();
  });

  it("switches odd and even pages for the whole document and keeps the parts", () => {
    let changes = 0;
    const editor = new EssmanEditor(mount(), { document: threeSections(), onChange: () => changes++ });
    expect(editor.evenAndOddHeaders).toBe(false);
    expect(editor.commands.evenAndOddHeaders()).toBe(true);
    expect(editor.evenAndOddHeaders).toBe(true);
    expect(changes).toBe(1);
    expect(child(settingsOf(editor.exportDocx()), "w:evenAndOddHeaders")).toBeDefined();
    expect(importDocx(editor.exportDocx()).pkg.has("word/header2.xml")).toBe(true);
    expect(loadContext(importDocx(editor.exportDocx())).evenAndOddHeaders).toBe(true);
    expect(editor.commands.evenAndOddHeaders()).toBe(true);
    expect(editor.evenAndOddHeaders).toBe(false);
    expect(child(settingsOf(editor.exportDocx()), "w:evenAndOddHeaders")).toBeUndefined();
    editor.destroy();
  });

  it("does nothing in a read-only editor", () => {
    const editor = new EssmanEditor(mount(), { document: threeSections(), editable: false });
    expect(editor.setDifferentFirstPage(true, 0)).toBe(false);
    expect(editor.setEvenAndOddHeaders(true)).toBe(false);
    expect(editor.differentFirstPage(0)).toBe(false);
    expect(editor.evenAndOddHeaders).toBe(false);
    editor.destroy();
  });

  it("redraws the page and closes the open header only when its type changes", async () => {
    const editor = new EssmanEditor(mount(), { document: threeSections() });
    await editor.layoutSettled();
    expect(headerText(editor)).toBe("DEFAULT");
    cursorAt(editor, posOf(editor, "three"));
    expect(editor.editHeaderFooter("header", 0)).toBe(true);
    // Page 1 is odd: its header stays the default one.
    editor.setEvenAndOddHeaders(true);
    expect(editor.headerFooter).not.toBeNull();
    // Without a section, the open header's section is meant, not the cursor's.
    editor.setDifferentFirstPage();
    expect(flags(editor)).toEqual([true, false, false]);
    expect(editor.headerFooter).toBeNull();
    await editor.layoutSettled();
    expect(headerText(editor)).toBe("FIRST");
    editor.destroy();
  });

  it("reaches a collaborating editor's pages", async () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(b, u, "remote"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(a, u, "remote"));
    const e1 = new EssmanEditor(mount(), { document: threeSections(), collab: { ydoc: a } });
    const e2 = new EssmanEditor(mount(), { collab: { ydoc: b } });
    await tick();
    await e2.layoutSettled();
    expect(headerText(e2)).toBe("DEFAULT");
    // The first section ends at a paragraph: only the body changes, no package part.
    e1.setDifferentFirstPage(true, 0);
    await tick();
    await e2.layoutSettled();
    expect(e2.differentFirstPage(0)).toBe(true);
    expect(headerText(e2)).toBe("FIRST");
    e1.setEvenAndOddHeaders(true);
    await tick();
    expect(e2.evenAndOddHeaders).toBe(true);
    e1.destroy();
    e2.destroy();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from "vitest";
import * as Y from "yjs";
import { AllSelection, NodeSelection, TextSelection } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";
import { OpcPackage, el, child, attr, elements, ROOT_NS_ATTRS, type XElement } from "@essman/ooxml";
import { schema, atom } from "@essman/model";
import { EssmanEditor, importDocx, createDocument, commands, readSharedDocument, seedSharedDocument, PAGE_SIZES, PAGE_MARGINS, type PageSetup } from "@essman/editor";
import { exportDocx, loadContext, splitPart, mergePart, readComments, withTitlePg, withPageSetup, setEvenAndOddHeaders, setTrackRevisions } from "@essman/docx";

const tick = () => new Promise((r) => setTimeout(r, 0));
import { legalAgreementDocx } from "../fixtures/samples.js";
import { buildDocx, inlineRun, anchorRun } from "./build-docx.js";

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

describe("page setup", () => {
  const p = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t>${t}</w:t></w:r></w:p>`;
  const PORTRAIT = `<w:pgSz w:w="12240" w:h="15840" w:code="1"/><w:pgMar w:top="1440" w:right="1000" w:bottom="1200" w:left="1800" w:header="700" w:footer="600" w:gutter="200"/>`;
  const LANDSCAPE = `<w:pgSz w:w="15840" w:h="12240" w:orient="landscape" w:code="1"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="300" w:footer="400" w:gutter="0"/>`;
  const REST = `<w:pgNumType w:start="4"/><w:cols w:num="2" w:space="500"/><w:titlePg/><w:docGrid w:linePitch="360"/>`;
  const sect = (inner: string) => `<w:sectPr w:rsidR="00AB12CD"><w:type w:val="nextPage"/>${inner}${REST}</w:sectPr>`;
  /** A portrait section, a landscape one that ends inside a locked control, and a final portrait one. */
  const three = () => {
    const pkg = OpcPackage.fromZip(buildDocx(
      p("one", sect(PORTRAIT)) + `<w:sdt><w:sdtPr><w:id w:val="31"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p("two", sect(LANDSCAPE))}</w:sdtContent></w:sdt>` + p("three"),
      { header: p("HEAD") },
    ));
    const xml = pkg.getText("word/document.xml")!;
    const at = xml.lastIndexOf("<w:sectPr");
    const refs = xml.slice(at).match(/<w:headerReference [^>]*\/>/g)!.join("");
    pkg.setText("word/document.xml", xml.slice(0, at) + `<w:sectPr w:rsidR="00EF">${refs}${PORTRAIT}${REST}</w:sectPr></w:body></w:document>`);
    return importDocx(pkg.toZip());
  };
  const open = (options: object = {}) => new EssmanEditor(mount(), { document: three(), ...options });
  const setups = (e: EssmanEditor) => [0, 1, 2].map((s) => e.pageSetup(s));
  const mainXml = (e: EssmanEditor) => OpcPackage.fromZip(e.exportDocx()).getText("word/document.xml")!;
  /** The XML of each section's properties. */
  const sectXml = (e: EssmanEditor) => mainXml(e).match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g)!;
  const cursorAt = (e: EssmanEditor, text: string) => selectText(e, text);
  const first: PageSetup = { widthPt: 612, heightPt: 792, orientation: "portrait", marginTopPt: 72, marginRightPt: 50, marginBottomPt: 60, marginLeftPt: 90 };

  it("reads each section, by default the cursor's, without the gutter", () => {
    const e = open();
    expect(e.pageSetup(0)).toEqual(first);
    expect(e.pageSetup(1)).toEqual({ widthPt: 792, heightPt: 612, orientation: "landscape", marginTopPt: 36, marginRightPt: 36, marginBottomPt: 36, marginLeftPt: 36 });
    cursorAt(e, "two");
    expect(e.pageSetup()).toEqual(e.pageSetup(1));
    cursorAt(e, "three");
    expect(e.pageSetup()).toEqual(first);
    e.destroy();
  });

  it("changes the cursor's section as \"current\"", () => {
    const e = open();
    const before = setups(e);
    cursorAt(e, "two");
    expect(e.setPageSetup({ marginLeftPt: 80 }, "current")).toBe(true);
    expect(setups(e)).toEqual([before[0], { ...before[1], marginLeftPt: 80 }, before[2]]);
    e.destroy();
  });

  it("changes one section, inside a locked control too, and nothing else in the file", () => {
    for (const [section, old, now] of [
      [0, 'w:w="12240" w:h="15840" w:code="1"', 'w:w="11906" w:h="16838"'],
      [1, 'w:w="15840" w:h="12240" w:orient="landscape" w:code="1"', 'w:w="11906" w:h="16838"'],
      [2, 'w:w="12240" w:h="15840" w:code="1"', 'w:w="11906" w:h="16838"'],
    ] as const) {
      const e = open();
      const before = sectXml(e);
      const whole = mainXml(e);
      expect(e.setPageSetup({ ...PAGE_SIZES.a4, marginRightPt: 80 }, section)).toBe(true);
      const expected = before.map((x, i) => (i === section ? x.replace(old, now).replace(/w:right="\d+"/, 'w:right="1600"') : x));
      expect(expected[section]).not.toBe(before[section]);
      expect(sectXml(e)).toEqual(expected);
      const strip = (x: string) => x.replace(/<w:sectPr[\s\S]*?<\/w:sectPr>/g, "");
      expect(strip(mainXml(e))).toBe(strip(whole));
      const back = new EssmanEditor(mount(), { document: importDocx(e.exportDocx()) });
      expect(setups(back)).toEqual(setups(e));
      expect(back.pageSetup(section)).toMatchObject({ widthPt: 595.3, heightPt: 841.9, marginRightPt: 80 });
      e.destroy();
      back.destroy();
    }
  });

  it("changes only the given values in all sections", () => {
    const e = open();
    const before = setups(e);
    expect(e.setPageSetup({ marginTopPt: 100 })).toBe(true);
    expect(setups(e)).toEqual(before.map((s) => ({ ...s, marginTopPt: 100 })));
    expect(sectXml(e).every((x) => x.includes('w:code="1"'))).toBe(true);
    e.destroy();
  });

  it("keeps landscape sections landscape when all get another paper", () => {
    const e = open();
    const before = setups(e);
    expect(e.setPageSetup(PAGE_SIZES.a4)).toBe(true);
    expect(setups(e)).toEqual([
      { ...before[0], widthPt: 595.3, heightPt: 841.9 },
      { ...before[1], widthPt: 841.9, heightPt: 595.3 },
      { ...before[2], widthPt: 595.3, heightPt: 841.9 },
    ]);
    // One section takes the size as it is given.
    expect(e.setPageSetup(PAGE_SIZES.a4, 1)).toBe(true);
    expect(e.pageSetup(1)).toMatchObject({ widthPt: 595.3, heightPt: 841.9, orientation: "portrait" });
    e.destroy();
  });

  it("turns the pages that are not so already, their margins with them, and back", () => {
    const e = open();
    const before = sectXml(e);
    expect(e.setPageSetup({ orientation: "landscape" })).toBe(true);
    const turned: PageSetup = { widthPt: 792, heightPt: 612, orientation: "landscape", marginTopPt: 90, marginRightPt: 72, marginBottomPt: 50, marginLeftPt: 60 };
    expect(e.pageSetup(0)).toEqual(turned);
    expect(e.pageSetup(2)).toEqual(turned);
    expect(sectXml(e)[1]).toBe(before[1]);
    // The paper is the same: its code stays.
    expect(sectXml(e)[0]).toMatch(/<w:pgSz w:w="15840" w:h="12240" (w:orient="landscape" w:code="1"|w:code="1" w:orient="landscape")\/>/);
    expect(e.setPageSetup({ orientation: "portrait" }, 0)).toBe(true);
    expect(sectXml(e)[0]).toBe(before[0]);
    // An upright preset with an orientation, and margins that are those of the turned page.
    expect(e.setPageSetup({ ...PAGE_SIZES.legal, orientation: "landscape", ...PAGE_MARGINS.moderate })).toBe(true);
    expect(setups(e)).toEqual([0, 1, 2].map(() => ({ widthPt: 1008, heightPt: 612, orientation: "landscape", ...PAGE_MARGINS.moderate })));
    e.destroy();
  });

  it("keeps exact margins exact, and completes properties a section does not have", () => {
    const exact = el("w:sectPr", null, [el("w:pgMar", { "w:top": "-1440", "w:right": "720", "w:bottom": "1440", "w:left": "720", "w:header": "1", "w:footer": "2", "w:gutter": "3" }), el("w:cols")]);
    expect(withPageSetup(exact, { marginTopPt: 36 }).c![0]).toEqual(el("w:pgMar", { "w:top": "-720", "w:right": "720", "w:bottom": "1440", "w:left": "720", "w:header": "1", "w:footer": "2", "w:gutter": "3" }));
    expect(withPageSetup(exact, { marginTopPt: 72 })).toBe(exact);
    expect(withPageSetup(undefined, { ...PAGE_SIZES.a5, marginLeftPt: 36 }).c).toEqual([
      el("w:pgSz", { "w:w": "8391", "w:h": "11906" }),
      el("w:pgMar", { "w:top": "1440", "w:right": "1440", "w:bottom": "1440", "w:left": "720", "w:header": "720", "w:footer": "720", "w:gutter": "0" }),
    ]);
  });

  it("adds no section properties to a body without them unless they change", () => {
    const pkg = OpcPackage.fromZip(buildDocx(p("one", sect(PORTRAIT)) + p("two")));
    const xml = pkg.getText("word/document.xml")!;
    pkg.setText("word/document.xml", xml.slice(0, xml.lastIndexOf("<w:sectPr")) + "</w:body></w:document>");
    let updates = 0;
    const e = new EssmanEditor(mount(), { document: importDocx(pkg.toZip()), onUpdate: () => updates++ });
    const before = mainXml(e);
    updates = 0;
    expect(e.setPageSetup({})).toBe(true);
    expect(e.setPageSetup(PAGE_SIZES.letter)).toBe(true);
    expect(updates).toBe(0);
    expect(mainXml(e)).toBe(before);
    // The first section changes; the last one has these margins already.
    expect(e.setPageSetup(PAGE_MARGINS.normal)).toBe(true);
    expect(mainXml(e).match(/<w:sectPr\b/g)).toHaveLength(1);
    expect(e.setPageSetup(PAGE_SIZES.a4)).toBe(true);
    expect(sectXml(e)).toHaveLength(2);
    e.destroy();
  });

  it("does not turn a negative side margin into an exact top or bottom one", () => {
    const outside = el("w:sectPr", null, [el("w:pgMar", { "w:top": "1440", "w:right": "1000", "w:bottom": "1200", "w:left": "-300", "w:header": "1", "w:footer": "2", "w:gutter": "0" })]);
    const margins = (s: XElement) => elements(s).find((e) => e.n === "w:pgMar")!.a;
    const turned = withPageSetup(outside, { orientation: "landscape" });
    expect(margins(turned)).toMatchObject({ "w:top": "0", "w:right": "1440", "w:bottom": "1000", "w:left": "1200" });
    expect(margins(withPageSetup(turned, { orientation: "portrait" }))).toMatchObject({ "w:top": "1440", "w:right": "1000", "w:bottom": "1200", "w:left": "0" });
  });

  it("refuses what leaves no room, sections that are not there and a read-only editor, and then changes nothing", () => {
    let updates = 0;
    const e = open({ onUpdate: () => updates++ });
    const before = mainXml(e);
    updates = 0;
    const bad: [Partial<PageSetup>, (number | "all")?][] = [
      [{ widthPt: 35 }], [{ heightPt: 1585 }], [{ widthPt: NaN }], [{ heightPt: Infinity }], [{ marginTopPt: -1 }], [{ marginLeftPt: NaN }],
      [{ orientation: "sideways" as never }], [{ marginTopPt: null as never }], [{ widthPt: "700" as never }],
      // 612 - 400 - 90 - 10 (gutter) leaves 112 pt; 442 leaves 70.
      [{ marginRightPt: 442 }, 0],
      // Enough room in the upright sections, not in the landscape one between them.
      [{ marginTopPt: 520 }],
      [{ marginTopPt: 80 }, 3], [{ marginTopPt: 80 }, -1], [{ marginTopPt: 80 }, 0.5],
    ];
    for (const [change, section] of bad) expect(e.setPageSetup(change, section), JSON.stringify([change, section])).toBe(false);
    expect(mainXml(e)).toBe(before);
    expect(e.setPageSetup({ marginRightPt: 440 }, 0)).toBe(true);
    expect(updates).toBeGreaterThan(0);
    updates = 0;
    expect(e.setPageSetup({ marginRightPt: 440 }, 0)).toBe(true);
    expect(e.setPageSetup({})).toBe(true);
    expect(updates).toBe(0);
    e.destroy();

    const locked = open({ editable: false });
    expect(locked.setPageSetup({ marginTopPt: 80 })).toBe(false);
    expect(mainXml(locked)).toBe(before);
    expect(locked.pageSetup(0)).toEqual(first);
    locked.destroy();
  });

  it("is not undone by Undo, nor recorded as a tracked change", () => {
    const e = open({ trackChanges: true });
    e.setPageSetup(PAGE_SIZES.a4);
    e.commands.undo();
    expect(e.pageSetup(0).widthPt).toBe(595.3);
    expect(mainXml(e)).not.toMatch(/w:(sectPrChange|pPrChange|ins|del)\b/);
    e.destroy();
  });

  it("reaches a collaborating editor, for the last section and for earlier ones", async () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(b, u, "remote"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(a, u, "remote"));
    const e1 = open({ collab: { ydoc: a } });
    const e2 = new EssmanEditor(mount(), { collab: { ydoc: b } });
    await tick();
    for (const section of [2, 0, 1, "all"] as const) {
      const change = { marginTopPt: 80 + (section === "all" ? 9 : section) };
      expect(e1.setPageSetup(change, section)).toBe(true);
      await tick();
      expect(setups(e2), String(section)).toEqual(setups(e1));
      expect(e2.pageSetup(section === "all" ? 1 : section).marginTopPt).toBe(change.marginTopPt);
    }
    expect(e2.pageGeometry().marginTopPt).toBe(89);
    e1.destroy();
    e2.destroy();
  });
});

describe("tracked changes (GH-13 / GH-14)", () => {
  const settingsOf = (bytes: Uint8Array) => OpcPackage.fromZip(bytes).getXml("word/settings.xml")?.root;
  const bodyPara = (text: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const cursorAt = (editor: EssmanEditor, pos: number) =>
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, pos)));
  const posOf = (editor: EssmanEditor, text: string) => {
    let found = -1;
    editor.view.state.doc.descendants((n, pos) => {
      if (found < 0 && n.isText && n.text!.includes(text)) found = pos + n.text!.indexOf(text);
      return found < 0;
    });
    if (found < 0) throw new Error(`not found: ${text}`);
    return found;
  };
  const typeText = (editor: EssmanEditor, text: string) => {
    const { from, to } = editor.view.state.selection;
    editor.view.dispatch(editor.view.state.tr.insertText(text, from, to));
  };
  const pressDelete = (editor: EssmanEditor, dir: "back" | "forward") => {
    const { from, to, empty } = editor.view.state.selection;
    if (!empty) editor.view.dispatch(editor.view.state.tr.delete(from, to));
    else if (dir === "back" && from > 1) editor.view.dispatch(editor.view.state.tr.delete(from - 1, from));
    else if (dir === "forward" && to < editor.view.state.doc.content.size - 1) editor.view.dispatch(editor.view.state.tr.delete(to, to + 1));
  };

  it("reads and persists w:trackRevisions in settings.xml and syncs across Yjs peers", async () => {
    const doc = importDocx(buildDocx(bodyPara("Hello world")));
    expect(loadContext(doc).trackRevisions).toBe(false);
    setTrackRevisions(doc, true);
    expect(loadContext(doc).trackRevisions).toBe(true);

    const reopened = importDocx(exportDocx(doc));
    expect(loadContext(reopened).trackRevisions).toBe(true);
    const editor = new EssmanEditor(mount(), { document: reopened, author: "Alice" });
    expect(editor.trackChanges).toBe(true);
    expect(editor.formatState().trackChanges).toBe(true);

    expect(editor.setTrackChanges(false)).toBe(true);
    expect(editor.trackChanges).toBe(false);
    expect(child(settingsOf(editor.exportDocx()), "w:trackRevisions")).toBeUndefined();

    expect(editor.setTrackChanges(true)).toBe(true);
    expect(child(settingsOf(editor.exportDocx()), "w:trackRevisions")).toBeDefined();
    editor.destroy();

    // Read-only editor refuses toggling.
    const ro = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Locked"))), editable: false });
    expect(ro.setTrackChanges(true)).toBe(false);
    expect(ro.trackChanges).toBe(false);
    ro.destroy();

    // Syncs settings.xml flag across Yjs peers.
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(b, u, "remote"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(a, u, "remote"));
    const e1 = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Peer"))), collab: { ydoc: a } });
    const e2 = new EssmanEditor(mount(), { collab: { ydoc: b } });
    await tick();
    expect(e2.trackChanges).toBe(false);
    e1.setTrackChanges(true);
    await tick();
    expect(e2.trackChanges).toBe(true);
    e1.destroy();
    e2.destroy();
  });

  it("records insertions, coalesces same-author typing, and handles deletions like Word", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Hello world"))), trackChanges: true, author: "Alice" });
    // Type at end of "Hello " -> coalesced into one w:ins by Alice.
    cursorAt(editor, posOf(editor, "world"));
    typeText(editor, "big ");
    typeText(editor, "wide ");
    const afterIns = editor.trackedChanges();
    expect(afterIns).toHaveLength(1);
    expect(afterIns[0]).toMatchObject({ kind: "insertion", tag: "w:ins", author: "Alice", text: "big wide" });

    // Deleting own insertion removes it outright rather than nesting w:del inside w:ins.
    selectText(editor, "wide ");
    pressDelete(editor, "back");
    expect(editor.view.state.doc.textContent).toBe("Hello big world");
    expect(editor.trackedChanges()).toHaveLength(1);
    expect(editor.trackedChanges()[0].text).toBe("big");

    // Backspacing plain text marks it w:del and moves caret left so repeated Backspace walks backward.
    cursorAt(editor, posOf(editor, "world") + 5);
    pressDelete(editor, "back"); // 'd'
    pressDelete(editor, "back"); // 'l'
    const dels = editor.trackedChanges().filter((c) => c.kind === "deletion");
    expect(dels).toHaveLength(1);
    expect(dels[0]).toMatchObject({ kind: "deletion", tag: "w:del", author: "Alice", text: "ld" });
    expect(editor.view.state.selection.from).toBe(dels[0].from);

    // Forward Delete marks plain text w:del and moves caret right past it.
    cursorAt(editor, posOf(editor, "Hello"));
    pressDelete(editor, "forward"); // 'H'
    const firstDel = editor.trackedChanges().find((c) => c.text === "H")!;
    expect(firstDel).toMatchObject({ kind: "deletion", author: "Alice" });
    expect(editor.view.state.selection.from).toBe(firstDel.to);

    // Another author deleting Alice's insertion nests w:del inside w:ins.
    editor.setAuthor("Bob");
    selectText(editor, "big ");
    pressDelete(editor, "back");
    const bobDel = editor.trackedChanges().find((c) => c.kind === "deletion" && c.author === "Bob");
    expect(bobDel).toMatchObject({ text: "big" });

    // Typing inside deleted text inserts w:ins without inheriting deletion mark.
    cursorAt(editor, firstDel.from + 1);
    typeText(editor, "X");
    const bobIns = editor.trackedChanges().find((c) => c.kind === "insertion" && c.author === "Bob");
    expect(bobIns).toMatchObject({ text: "X" });

    // Export writes valid OOXML w:ins / w:del with w:delText and round-trips cleanly.
    const xml = docXml(editor);
    expect(xml).toContain("<w:ins ");
    expect(xml).toContain("<w:del ");
    expect(xml).toContain("<w:delText");
    const reopened = importDocx(editor.exportDocx());
    expect(reopened.doc.textContent).toBe(editor.view.state.doc.textContent);
    editor.destroy();
  });

  it("records selection replacement, paragraph splits/joins, and run/paragraph formatting revisions", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Alpha beta") + bodyPara("Gamma"))), trackChanges: true, author: "Alice" });

    // Replace selection: old marked deleted, new marked inserted.
    selectText(editor, "beta");
    typeText(editor, "omega");
    expect(editor.view.state.doc.textContent).toContain("Alpha betaomega");
    expect(editor.trackedChanges().some((c) => c.kind === "deletion" && c.text === "beta")).toBe(true);
    expect(editor.trackedChanges().some((c) => c.kind === "insertion" && c.text === "omega")).toBe(true);

    // Run formatting records w:rPrChange on non-own text, and skips it on own insertion.
    selectText(editor, "Alpha");
    editor.commands.bold();
    const fmt = editor.trackedChanges().find((c) => c.kind === "format");
    expect(fmt).toMatchObject({ kind: "format", tag: "w:rPrChange", author: "Alice", text: "Alpha" });
    // Toggling bold back off reverts to original rPr and clears w:rPrChange.
    selectText(editor, "Alpha");
    editor.commands.bold();
    expect(editor.trackedChanges().find((c) => c.kind === "format")).toBeUndefined();
    // Apply bold again so we can test accept/reject below.
    selectText(editor, "Alpha");
    editor.commands.bold();

    // Paragraph formatting records w:pPrChange.
    cursorAt(editor, posOf(editor, "Alpha"));
    editor.commands.align("center");
    const pFmt = editor.trackedChanges().find((c) => c.kind === "paragraphFormat");
    expect(pFmt).toMatchObject({ kind: "paragraphFormat", tag: "w:pPrChange", author: "Alice" });

    // Enter records an inserted paragraph break (w:pPr/w:rPr/w:ins).
    cursorAt(editor, posOf(editor, "Gamma") + 2);
    editor.exec(commands.splitParagraph(editor));
    expect(editor.view.state.doc.childCount).toBe(3);
    const insBreak = editor.trackedChanges().find((c) => c.kind === "paragraphBreak" && c.tag === "w:ins");
    expect(insBreak).toBeDefined();

    // Deleting across the first paragraph boundary marks w:pPr/w:rPr/w:del without joining.
    const p1End = editor.view.state.doc.child(0).nodeSize - 1;
    editor.view.dispatch(editor.view.state.tr.delete(p1End, p1End + 2));
    expect(editor.view.state.doc.childCount).toBe(3);
    const delBreak = editor.trackedChanges().find((c) => c.kind === "paragraphBreak" && c.tag === "w:del");
    expect(delBreak).toBeDefined();

    // Export preserves rPrChange, pPrChange, and paragraph-mark ins/del.
    const xml = docXml(editor);
    expect(xml).toContain("<w:rPrChange ");
    expect(xml).toContain("<w:pPrChange ");

    // Undo works cleanly while Track Changes is on without recording extra revisions.
    const beforeUndo = editor.trackedChanges().length;
    editor.commands.undo();
    expect(editor.trackedChanges().length).toBeLessThan(beforeUndo);
    editor.destroy();
  });

  it("navigates, accepts, and rejects individual changes of every kind and undoes cleanly", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Alpha beta") + bodyPara("Gamma"))), trackChanges: true, author: "Alice" });
    selectText(editor, "beta");
    typeText(editor, "omega");
    selectText(editor, "Alpha");
    editor.commands.bold();
    cursorAt(editor, posOf(editor, "Gamma"));
    editor.commands.align("right");
    cursorAt(editor, posOf(editor, "Gamma") + 5);
    editor.exec(commands.splitParagraph(editor));
    // Also mark first paragraph break as deleted.
    const p1End = editor.view.state.doc.child(0).nodeSize - 1;
    editor.view.dispatch(editor.view.state.tr.delete(p1End, p1End + 2));

    const all = editor.trackedChanges();
    expect(all.length).toBeGreaterThanOrEqual(6);

    // Navigate forward and backward (wrapping cleanly).
    cursorAt(editor, 1);
    expect(editor.commands.nextChange()).toBe(true);
    const firstId = editor.trackedChangeAtSelection()?.id;
    expect(firstId).toBeDefined();
    expect(editor.commands.nextChange()).toBe(true);
    expect(editor.trackedChangeAtSelection()?.id).not.toBe(firstId);
    expect(editor.commands.previousChange()).toBe(true);
    expect(editor.trackedChangeAtSelection()?.id).toBe(firstId);

    // Reject the run formatting change -> Alpha is no longer bold.
    const fmt = editor.trackedChanges().find((c) => c.kind === "format")!;
    expect(editor.commands.rejectChange(fmt.id)).toBe(true);
    selectText(editor, "Alpha");
    expect(editor.formatState().bold).toBe(false);

    // Reject the paragraph formatting change -> Gamma is back to left align.
    const pFmt = editor.trackedChanges().find((c) => c.kind === "paragraphFormat")!;
    expect(editor.commands.rejectChange(pFmt.id)).toBe(true);
    cursorAt(editor, posOf(editor, "Gamma"));
    expect(editor.formatState().align).toBe("left");

    // Accept the insertion ("omega") and accept the deletion ("beta").
    const ins = editor.trackedChanges().find((c) => c.kind === "insertion")!;
    expect(editor.commands.acceptChange(ins.id)).toBe(true);
    const del = editor.trackedChanges().find((c) => c.kind === "deletion")!;
    expect(editor.commands.acceptChange(del.id)).toBe(true);
    expect(editor.view.state.doc.child(0).textContent).toBe("Alpha omega");

    // Undo restores the accepted deletion without re-tracking it.
    editor.commands.undo();
    expect(editor.trackedChanges().some((c) => c.kind === "deletion" && c.text === "beta")).toBe(true);
    editor.commands.redo();
    expect(editor.view.state.doc.child(0).textContent).toBe("Alpha omega");

    // Accept deleted paragraph break -> joins paragraphs 0 and 1.
    const delBrk = editor.trackedChanges().find((c) => c.kind === "paragraphBreak" && c.tag === "w:del")!;
    expect(editor.commands.acceptChange(delBrk.id)).toBe(true);
    expect(editor.view.state.doc.child(0).textContent).toBe("Alpha omegaGamma");

    // Reject inserted paragraph break -> joins the empty trailing paragraph back in.
    const insBrk = editor.trackedChanges().find((c) => c.kind === "paragraphBreak" && c.tag === "w:ins")!;
    expect(editor.commands.rejectChange(insBrk.id)).toBe(true);
    expect(editor.view.state.doc.childCount).toBe(1);
    expect(editor.trackedChanges()).toEqual([]);
    editor.destroy();
  });

  it("acceptAllChanges and rejectAllChanges resolve legalAgreementDocx cleanly in one undo step", () => {
    const eAccept = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    expect(eAccept.trackedChanges().length).toBe(2);
    expect(eAccept.commands.acceptAllChanges()).toBe(true);
    expect(eAccept.trackedChanges()).toEqual([]);
    expect(eAccept.view.state.doc.textContent).toContain("means all non-public  information");
    expect(eAccept.view.state.doc.textContent).not.toContain("any information");
    // Exported docx has zero w:ins / w:del elements.
    const acceptXml = docXml(eAccept);
    expect(acceptXml).not.toMatch(/<w:ins[\s/>]/);
    expect(acceptXml).not.toMatch(/<w:del[\s/>]/);
    // Single undo restores both changes.
    eAccept.commands.undo();
    expect(eAccept.trackedChanges().length).toBe(2);
    eAccept.destroy();

    const eReject = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    expect(eReject.commands.rejectAllChanges()).toBe(true);
    expect(eReject.trackedChanges()).toEqual([]);
    expect(eReject.view.state.doc.textContent).toContain("means any information");
    expect(eReject.view.state.doc.textContent).not.toContain("all non-public");
    const rejectXml = docXml(eReject);
    expect(rejectXml).not.toMatch(/<w:ins[\s/>]/);
    expect(rejectXml).not.toMatch(/<w:del[\s/>]/);
    eReject.destroy();
  });

  it("respects locked content controls while tracking changes and skips them in acceptAllChanges", () => {
    const locked = `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:p><w:ins w:id="1" w:author="Other" w:date="2026-12-01T10:00:00Z"><w:r><w:t>Locked ins</w:t></w:r></w:ins></w:p></w:sdtContent></w:sdt>`;
    const unlocked = `<w:p><w:ins w:id="2" w:author="Other" w:date="2026-12-01T10:00:00Z"><w:r><w:t>Open ins</w:t></w:r></w:ins></w:p>`;
    const editor = new EssmanEditor(mount(), { document: importDocx(buildDocx(locked + unlocked)), trackChanges: true, author: "Alice" });
    cursorAt(editor, posOf(editor, "Locked"));
    typeText(editor, "Nope");
    expect(editor.view.state.doc.textContent).toContain("Locked ins");
    expect(editor.view.state.doc.textContent).not.toContain("Nope");

    // Accepting a change inside a locked SDT returns false.
    const lockedChange = editor.trackedChanges().find((c) => c.text.includes("Locked"))!;
    expect(editor.commands.acceptChange(lockedChange.id)).toBe(false);

    // acceptAllChanges resolves unlocked changes while leaving the locked change intact.
    expect(editor.commands.acceptAllChanges()).toBe(true);
    expect(editor.trackedChanges().map((c) => c.text)).toEqual(["Locked ins"]);
    editor.destroy();
  });

  it("handles Enter with selection, Ctrl+A delete, typing inside w:rPrChange, overlapping navigation, nested revisions, atoms, sectPr, and Yjs remote edits", async () => {
    // 1. Enter with a non-empty selection does not throw and splits cleanly.
    const e1 = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Hello world!"))), trackChanges: true, author: "Alice" });
    selectText(e1, "world");
    expect(e1.exec(commands.splitParagraph(e1))).toBe(true);
    expect(e1.view.state.doc.childCount).toBe(2);
    expect(e1.trackedChanges().some((c) => c.kind === "deletion" && c.text === "world")).toBe(true);
    expect(e1.trackedChanges().some((c) => c.kind === "paragraphBreak" && c.tag === "w:ins")).toBe(true);
    e1.destroy();

    // 2. AllSelection (Ctrl+A) + deleteSelection marks text deleted without appending an extra empty paragraph or bogus trailing w:del break.
    const e2 = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("First") + bodyPara("Second"))), trackChanges: true, author: "Alice" });
    e2.view.dispatch(e2.view.state.tr.setSelection(new AllSelection(e2.view.state.doc)));
    e2.view.dispatch(e2.view.state.tr.deleteSelection());
    expect(e2.view.state.doc.childCount).toBe(2);
    expect(e2.trackedChanges().filter((c) => c.kind === "paragraphBreak")).toHaveLength(1);
    expect(e2.commands.rejectAllChanges()).toBe(true);
    expect(e2.view.state.doc.childCount).toBe(2);
    expect(e2.view.state.doc.textContent).toBe("FirstSecond");
    e2.destroy();

    // 3. Typing inside/after a run with w:rPrChange does not leak w:rPrChange onto newly inserted text.
    const e3 = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Hello world"))), trackChanges: true, author: "Alice" });
    selectText(e3, "Hello");
    e3.commands.bold();
    cursorAt(e3, posOf(e3, "Hello") + 3);
    typeText(e3, "XYZ");
    const fmt = e3.trackedChanges().filter((c) => c.kind === "format");
    expect(fmt.every((c) => !c.text.includes("XYZ"))).toBe(true);
    e3.destroy();

    // 4. Overlapping changes (paragraphFormat + inline insertion + nested deletion + touching paragraphBreak) navigate through every change without looping.
    const e4 = new EssmanEditor(mount(), {
      document: importDocx(buildDocx(
        `<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:ins w:id="50" w:author="A" w:date="2026-12-01T10:00:00Z"/></w:rPr><w:pPrChange w:id="51" w:author="A" w:date="2026-12-01T10:00:00Z"><w:pPr/></w:pPrChange></w:pPr>` +
        `<w:ins w:id="52" w:author="A" w:date="2026-12-01T10:00:00Z"><w:r><w:t>keep </w:t></w:r><w:del w:id="53" w:author="B" w:date="2026-12-01T10:01:00Z"><w:r><w:delText>drop</w:delText></w:r></w:del></w:ins></w:p>` +
        bodyPara("Next"),
      )),
    });
    const expectedIds = e4.trackedChanges().map((c) => c.id);
    expect(expectedIds).toHaveLength(4);
    cursorAt(e4, 1);
    const visited: string[] = [];
    for (let i = 0; i < expectedIds.length; i++) {
      expect(e4.commands.nextChange()).toBe(true);
      visited.push(e4.trackedChangeAtSelection()!.id);
    }
    expect(new Set(visited)).toEqual(new Set(expectedIds));
    // Accept nested w:del individually -> removes "drop", keeps "keep " insertion.
    const nestedDel = e4.trackedChanges().find((c) => c.kind === "deletion")!;
    expect(e4.commands.acceptChange(nestedDel.id)).toBe(true);
    expect(e4.view.state.doc.child(0).textContent).toBe("keep ");
    expect(e4.trackedChanges().some((c) => c.kind === "insertion")).toBe(true);
    e4.destroy();

    // 5. Inline atom (page break) preserves mirrored `m` marks across tracked insert, accept, and reject.
    const e5 = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("AB"))), trackChanges: true, author: "Alice" });
    cursorAt(e5, posOf(e5, "B"));
    e5.commands.pageBreak();
    const brkNode = e5.view.state.doc.child(0).child(1);
    expect(brkNode.type.name).toBe("break");
    expect(brkNode.marks.some((m) => m.type.name === "insertion")).toBe(true);
    expect(JSON.stringify(brkNode.attrs.m)).toContain("insertion");
    expect(e5.commands.acceptAllChanges()).toBe(true);
    const acceptedBrk = e5.view.state.doc.child(0).child(1);
    expect(acceptedBrk.marks.some((m) => m.type.name === "insertion")).toBe(false);
    expect(acceptedBrk.attrs.m).toBeNull();
    e5.destroy();

    // 6. Rejecting w:pPrChange and rejecting w:ins paragraph break both preserve w:sectPr.
    const sectXml = `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>`;
    const e6 = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Sec1", sectXml) + bodyPara("Sec2"))), trackChanges: true, author: "Alice" });
    cursorAt(e6, posOf(e6, "Sec1"));
    e6.commands.align("center");
    expect(e6.commands.rejectAllChanges()).toBe(true);
    expect(docXml(e6)).toContain('w:orient="landscape"');
    e6.destroy();

    // 7. Remote Yjs edits bypass local trackChanges: true.
    const ya = new Y.Doc();
    const yb = new Y.Doc();
    ya.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(yb, u, "remote"));
    yb.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(ya, u, "remote"));
    const ea = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Shared"))), collab: { ydoc: ya }, trackChanges: false });
    const eb = new EssmanEditor(mount(), { collab: { ydoc: yb }, trackChanges: true, author: "Bob" });
    await tick();
    cursorAt(ea, posOf(ea, "Shared") + 6);
    typeText(ea, " remote");
    await tick();
    expect(eb.view.state.doc.textContent).toBe("Shared remote");
    expect(eb.trackedChanges()).toEqual([]);
    ea.destroy();
    eb.destroy();

    // 8. Export renumbers duplicate w:rPrChange / w:pPrChange w:ids cleanly.
    const dupDoc = importDocx(buildDocx(
      `<w:p><w:pPr><w:pPrChange w:id="7" w:author="A" w:date="2026-12-01T10:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>One</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:pPrChange w:id="7" w:author="A" w:date="2026-12-01T10:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>Two</w:t></w:r></w:p>`,
    ));
    const dupXml = OpcPackage.fromZip(exportDocx(dupDoc)).getText("word/document.xml")!;
    const ids = [...dupXml.matchAll(/<w:pPrChange[^>]*w:id="(\d+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("comments (GH-15)", () => {
  const bodyPara = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

  it("reads existing comments from legalAgreementDocx, adds, replies, resolves, deletes, and survives DOCX export/reopen", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()), author: "Alice" });
    const initial = editor.comments();
    expect(initial).toHaveLength(1);
    expect(initial[0]).toMatchObject({ id: "0", author: "Reviewer", text: "Should this be mutual?", resolved: false });
    expect(initial[0]!.quote).toContain("by either party");

    // Reply to existing comment -> creates commentsExtended.xml and links w15:paraIdParent.
    const reply = editor.replyToComment("0", "Yes, let us make it mutual.");
    expect(reply).not.toBeNull();
    expect(editor.comments()[0]!.replies).toHaveLength(1);
    expect(editor.comments()[0]!.replies[0]!.text).toBe("Yes, let us make it mutual.");

    // Resolve and reopen the thread.
    expect(editor.resolveComment("0", true)).toBe(true);
    expect(editor.comments()[0]!.resolved).toBe(true);
    expect(editor.resolveComment("0", false)).toBe(true);
    expect(editor.comments()[0]!.resolved).toBe(false);
    expect(editor.resolveComment("0")).toBe(true);
    expect(editor.comments()[0]!.resolved).toBe(true);

    // Add a new comment anchored on a selection (even with Track Changes on, anchors bypass tracking).
    editor.setTrackChanges(true);
    selectText(editor, "Acme Legal LLP");
    const added = editor.addComment("Confirm registered name.");
    expect(added).not.toBeNull();
    expect(added!.quote).toBe("Acme Legal LLP");
    expect(editor.comments()).toHaveLength(2);
    expect(editor.trackedChanges().some((c) => c.author === "Alice")).toBe(false);

    // Export and reopen -> comments, replies, resolved state, and anchors all round-trip.
    const bytes = editor.exportDocx();
    const reopened = new EssmanEditor(mount(), { document: importDocx(bytes) });
    const threads = reopened.comments();
    expect(threads).toHaveLength(2);
    const t0 = threads.find((t) => t.id === "0")!;
    expect(t0.resolved).toBe(true);
    expect(t0.replies.map((r) => r.text)).toEqual(["Yes, let us make it mutual."]);
    const tNew = threads.find((t) => t.text === "Confirm registered name.")!;
    expect(tNew.quote).toBe("Acme Legal LLP");

    // Delete thread 0 -> removes comment, its reply, and body commentRangeStart/End/Reference anchors.
    expect(reopened.deleteComment("0")).toBe(true);
    expect(reopened.comments()).toHaveLength(1);
    const afterXml = docXml(reopened);
    expect(afterXml).not.toContain('w:commentRangeStart w:id="0"');
    expect(afterXml).not.toContain('w:commentReference w:id="0"');

    reopened.destroy();
    editor.destroy();
  });

  it("creates comments.xml on a blank document, syncs over Yjs, and refuses read-only or locked SDT", async () => {
    const ya = new Y.Doc();
    const yb = new Y.Doc();
    ya.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(yb, u, "remote"));
    yb.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(ya, u, "remote"));
    const ea = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Review this clause"))), collab: { ydoc: ya }, author: "Alice" });
    const eb = new EssmanEditor(mount(), { collab: { ydoc: yb }, author: "Bob" });
    await tick();

    selectText(ea, "this clause");
    const c = ea.addComment("Clarify timeline.");
    expect(c).not.toBeNull();
    await tick();
    expect(eb.comments()).toHaveLength(1);
    expect(eb.comments()[0]!.text).toBe("Clarify timeline.");

    eb.replyToComment(c!.id, "Updated to 30 days.");
    await tick();
    expect(ea.comments()[0]!.replies).toHaveLength(1);

    ea.destroy();
    eb.destroy();

    const ro = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Read only"))), editable: false });
    expect(ro.addComment("Nope")).toBeNull();
    ro.destroy();

    const locked = `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${bodyPara("Locked")}</w:sdtContent></w:sdt>`;
    const lockedEd = new EssmanEditor(mount(), { document: importDocx(buildDocx(locked)) });
    selectText(lockedEd, "Locked");
    expect(lockedEd.addComment("Nope")).toBeNull();
    expect(lockedEd.comments()).toEqual([]);
    lockedEd.destroy();
  });

  it("adds xmlns:w14 on minimal comments.xml, attaches reply commentReference, validates nonexistent parent, checks locked end anchors, and supports non-destructive selectComment", () => {
    // 1. Minimal comments.xml without xmlns:w14 -> resolving & replying ensures xmlns:w14 and round-trips cleanly.
    const pkg = OpcPackage.fromZip(buildDocx(
      `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Clause text</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
    ));
    pkg.setText("word/comments.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Old"><w:p><w:r><w:t>Original</w:t></w:r></w:p></w:comment></w:comments>`);
    pkg.ensureContentType("word/comments.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml");
    pkg.addRelationship("word/document.xml", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments", "comments.xml");
    const ed = new EssmanEditor(mount(), { document: importDocx(pkg.toZip()), author: "Alice" });
    expect(ed.resolveComment("0", true)).toBe(true);
    const rep = ed.replyToComment("0", "Reply text");
    expect(rep).not.toBeNull();
    const exported = OpcPackage.fromZip(ed.exportDocx());
    expect(exported.getText("word/comments.xml")).toContain("xmlns:w14=");
    expect(exported.getText("word/document.xml")).toContain(`w:commentReference w:id="${rep!.id}"`);
    // selectComment({ selectRange: false }) highlights without overwriting the caret.
    ed.view.dispatch(ed.view.state.tr.setSelection(TextSelection.create(ed.view.state.doc, 4)));
    expect(ed.selectComment("0", { selectRange: false })).toBe(true);
    expect(ed.activeCommentId).toBe("0");
    expect(ed.view.state.selection.from).toBe(4);
    expect(ed.view.state.selection.empty).toBe(true);
    // selectComment() with default selectRange selects the range.
    expect(ed.selectComment("0")).toBe(true);
    expect(ed.view.state.selection.empty).toBe(false);
    ed.destroy();

    // 2. Replying to a nonexistent parent on a blank doc does not create comments.xml.
    const blankEd = new EssmanEditor(mount(), { document: importDocx(buildDocx(bodyPara("Blank"))) });
    expect(blankEd.replyToComment("999", "Orphan")).toBeNull();
    expect(OpcPackage.fromZip(blankEd.exportDocx()).has("word/comments.xml")).toBe(false);
    blankEd.destroy();

    // 3. Deleting a comment whose end anchor lies inside a locked SDT returns false without mutating comments.xml.
    const splitPkg = OpcPackage.fromZip(buildDocx(
      `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Open</w:t></w:r></w:p>` +
      `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Locked</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p></w:sdtContent></w:sdt>`,
    ));
    splitPkg.setText("word/comments.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Old"><w:p><w:r><w:t>Span</w:t></w:r></w:p></w:comment></w:comments>`);
    splitPkg.ensureContentType("word/comments.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml");
    splitPkg.addRelationship("word/document.xml", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments", "comments.xml");
    const splitEd = new EssmanEditor(mount(), { document: importDocx(splitPkg.toZip()) });
    expect(splitEd.deleteComment("0")).toBe(false);
    expect(splitEd.comments()).toHaveLength(1);
    splitEd.destroy();
  });
});

describe("cross-references, defined terms and clause tools (GH-16)", () => {
  it("lists clauses (excluding bullets), detects complex REF fields and defined terms on legalAgreementDocx", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    const clauses = editor.clauses();
    expect(clauses.some((c) => c.number === "1." && c.text === "Definitions")).toBe(true);
    expect(clauses.some((c) => c.number === "1.1")).toBe(true);
    expect(clauses.some((c) => c.number === "2." && c.text === "Payment")).toBe(true);
    expect(clauses.some((c) => c.text === "Bullet one")).toBe(false);

    // Complex REF field `REF _Ref_Client \h` -> resolved to "Client Pvt. Ltd.".
    const refs = editor.crossReferences();
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ target: "_Ref_Client", mode: "text", text: "Client Pvt. Ltd.", resolved: "Client Pvt. Ltd.", broken: false, stale: false });

    // Defined terms: "Service Provider" (parenthetical) and "Confidential Information" (quoted + means), even with comment markers inside.
    const terms = editor.definedTerms();
    expect(terms.map((t) => t.term)).toContain("Service Provider");
    expect(terms.map((t) => t.term)).toContain("Confidential Information");
    editor.destroy();
  });

  it("inserts a REF cross-reference, moves a clause up/down updating live REFs (also with Track Changes on), refuses section-break moves, and resists ReDoS", () => {
    const editor = new EssmanEditor(mount(), { document: importDocx(legalAgreementDocx()) });
    const c11Init = editor.clauses().find((c) => c.number === "1.1")!;
    const c12Init = editor.clauses().find((c) => c.number === "1.2")!;

    // Insert a numbered cross-reference to clause 1.1 at the end of clause 1.2 (and test collapsed caret at target start too).
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, c12Init.end - 1)));
    expect(editor.commands.insertCrossReference(c11Init.pos, "number")).toBe(true);
    expect(editor.crossReferences().find((r) => r.mode === "number")).toMatchObject({ text: "1.1", resolved: "1.1", stale: false, broken: false });

    // Move clause 1.1 down past clause 1.2 (and its sub-clauses) with Track Changes ON -> no duplicate clauses, REF updates 1.1 -> 1.2!
    editor.setTrackChanges(true);
    const c11 = editor.clauses().find((c) => c.number === "1.1")!;
    const totalBefore = editor.clauses().length;
    expect(editor.commands.moveClause(c11.pos, "down")).toBe(true);
    expect(editor.clauses().length).toBe(totalBefore);
    const reordered = editor.clauses().filter((c) => c.level === 1);
    expect(reordered[0]!.text).toContain("Services are described");
    expect(reordered[1]!.text).toContain("Confidential Information");
    expect(editor.crossReferences().find((r) => r.mode === "number")!.text).toBe("1.2");

    // Move it back up -> REF updates 1.2 -> 1.1!
    const movedDown = editor.clauses().find((c) => c.text.includes("Confidential Information"))!;
    expect(editor.commands.moveClause(movedDown.pos, "up")).toBe(true);
    expect(editor.crossReferences().find((r) => r.mode === "number")!.text).toBe("1.1");
    editor.setTrackChanges(false);

    // Inserting a cross-reference with caret at the very start of the target paragraph does not crash with RangeError.
    const payClause = editor.clauses().find((c) => c.text === "Payment")!;
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, payClause.pos + 1)));
    expect(editor.commands.insertCrossReference(payClause.pos, "number")).toBe(true);

    // Edit the bookmarked text "_Ref_Client" so the complex REF becomes stale, then refresh it.
    selectText(editor, "Client Pvt. Ltd.");
    const { from, to } = editor.view.state.selection;
    editor.view.dispatch(editor.view.state.tr.insertText("Client Corp.", from, to));
    const staleRef = editor.crossReferences().find((r) => r.target === "_Ref_Client")!;
    expect(staleRef.stale).toBe(true);
    expect(staleRef.resolved).toBe("Client Corp.");
    expect(editor.commands.updateCrossReferences()).toBe(true);
    expect(editor.crossReferences().find((r) => r.target === "_Ref_Client")!.text).toBe("Client Corp.");

    // Insert a sub-clause under Definitions -> creates a new level-1 numbered paragraph.
    const defAfter = editor.clauses().find((c) => c.text === "Definitions")!;
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, defAfter.pos + 1)));
    const countBefore = editor.clauses().length;
    expect(editor.commands.insertSubClause()).toBe(true);
    expect(editor.clauses().length).toBe(countBefore + 1);

    // goToRange jumps selection into range.
    expect(editor.goToRange(defAfter.pos + 1, defAfter.pos + 5)).toBe(true);
    expect(editor.view.state.selection.from).toBe(defAfter.pos + 1);

    // Refuses to move a clause across a paragraph-level w:sectPr.
    const sectBody =
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>SecOne</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>SecTwo</w:t></w:r></w:p>`;
    const sectEd = new EssmanEditor(mount(), { document: importDocx(buildDocx(sectBody)) });
    expect(sectEd.commands.moveClause(sectEd.clauses()[0]!.pos, "down")).toBe(false);
    sectEd.destroy();

    // Broken REF field is flagged broken: true and decorated with .essman-broken-ref.
    const brokenDoc = importDocx(buildDocx(`<w:p><w:fldSimple w:instr=" REF _Missing_Clause \\r "><w:r><w:t>9.9</w:t></w:r></w:fldSimple></w:p>`));
    const brokenEd = new EssmanEditor(mount(), { document: brokenDoc });
    const bRefs = brokenEd.crossReferences();
    expect(bRefs).toHaveLength(1);
    expect(bRefs[0]).toMatchObject({ target: "_Missing_Clause", broken: true, resolved: null });
    expect(brokenEd.root.querySelector(".essman-broken-ref")).not.toBeNull();
    brokenEd.destroy();

    // Export and reopen to verify inserted bookmarks, simple/complex REF fields, and clause edits round-trip cleanly.
    const saved = editor.exportDocx();
    const reopened = new EssmanEditor(mount(), { document: importDocx(saved) });
    expect(reopened.crossReferences().find((r) => r.target === "_Ref_Client")?.text).toBe("Client Corp.");
    expect(reopened.crossReferences().filter((r) => r.mode === "number").length).toBeGreaterThanOrEqual(2);
    expect(reopened.clauses().length).toBe(countBefore + 1);
    reopened.destroy();

    // Defined terms handles adversarial ReDoS inputs in linear time and ignores embedded bookmarks/comments splitting runs.
    const evilPrefix = `(${"each  ".repeat(40)}x) (${"each a ".repeat(40)}x) (${"collectively the ".repeat(40)}x) “Acme” means `;
    const t0 = Date.now();
    const evilEd = new EssmanEditor(mount(), {
      document: importDocx(buildDocx(
        `<w:p><w:r><w:t xml:space="preserve">${evilPrefix}</w:t></w:r><w:r><w:t>Ac</w:t></w:r><w:bookmarkStart w:id="1" w:name="b"/><w:r><w:t>me</w:t></w:r><w:bookmarkEnd w:id="1"/><w:r><w:t>.</w:t></w:r></w:p>`,
      )),
    });
    const dt = evilEd.definedTerms();
    expect(Date.now() - t0).toBeLessThan(500);
    expect(dt.find((t) => t.term === "Acme")?.usages.length).toBe(1);
    evilEd.destroy();
    editor.destroy();
  });
});

describe("concurrent edits to one part (ADR-0004)", () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
  const HEADER = "word/header1.xml";

  /** A document with a header, "Draft contract", on every page. */
  const withHeader = () => {
    const seed = new EssmanEditor(mount(), { document: importDocx(buildDocx("<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>")) });
    return seed.layoutSettled().then(() => {
      seed.editHeaderFooter("header", 0);
      type(seed, "Draft contract");
      const bytes = seed.exportDocx();
      seed.destroy();
      return importDocx(bytes);
    });
  };
  const type = (ed: EssmanEditor, text: string, at?: number) => {
    const v = ed.activeView;
    v.dispatch(v.state.tr.insertText(text, at ?? v.state.doc.content.size - 1));
  };

  /** Editors that are offline from each other until `sync`. */
  async function peers(document = importDocx(buildDocx("<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>")), count = 2) {
    const docs = Array.from({ length: count }, () => new Y.Doc());
    const editors: EssmanEditor[] = [];
    const sync = async () => {
      // Twice, as what one peer writes after an update must reach the others too.
      for (let round = 0; round < 2; round++) for (const from of docs) for (const to of docs) if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), "remote");
      await tick();
      for (const e of editors) await e.layoutSettled();
    };
    for (const ydoc of docs) {
      editors.push(new EssmanEditor(mount(), { document: editors.length ? undefined : document, collab: { ydoc } }));
      await editors.at(-1)!.layoutSettled();
      await sync();
    }
    return { docs, editors, sync };
  }
  /** Every peer, a server and a peer that joins now see the same package. */
  function expectSame({ docs, editors }: Awaited<ReturnType<typeof peers>>) {
    const parts = (pkg: OpcPackage) => Object.fromEntries([...pkg.parts.keys()].sort().map((k) => [k, Buffer.from(pkg.getBytes(k)!).toString("latin1")]));
    const first = parts(editors[0]!.getDocument().pkg);
    for (const e of editors.slice(1)) expect(parts(e.getDocument().pkg)).toEqual(first);
    for (const d of docs) expect(parts(readSharedDocument(d)!.pkg)).toEqual(first);
  }
  const headerPart = (ed: EssmanEditor) => ed.getDocument().pkg.getText(ed.getDocument().pkg.relatedPart("word/document.xml", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header")!)!;
  const textOf = (xml: string) => xml.replace(/<[^>]+>/g, "").replace(/^[\r\n]+/, "");
  const drawn = (ed: EssmanEditor) => ed.root.querySelector(".essman-header:not(.essman-hf-editing)")?.textContent;

  it("merges what two people type into one header, also when both open it for the first time at once", async () => {
    const p = await peers(await withHeader());
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    a.editHeaderFooter("header", 0);
    b.editHeaderFooter("header", 0);
    type(a, "A: ", 1);
    type(b, " (B)");
    await p.sync();
    for (const e of [a, b]) {
      expect(e.activeView.state.doc.textContent).toBe("A: Draft contract (B)");
      expect(textOf(headerPart(e))).toBe("A: Draft contract (B)");
    }
    expectSame(p);
    // And again, now that both are bound to the same text.
    type(a, "!", 3);
    type(b, "?");
    await p.sync();
    expect(a.activeView.state.doc.textContent).toBe("A:! Draft contract (B)?");
    expect(b.activeView.state.doc.textContent).toBe("A:! Draft contract (B)?");
    expectSame(p);
    for (const e of p.editors) e.destroy();
  });

  it("undoes only one's own changes in a shared header", async () => {
    const p = await peers(await withHeader());
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    a.editHeaderFooter("header", 0);
    b.editHeaderFooter("header", 0);
    type(a, "A: ", 1);
    await p.sync();
    type(b, " (B)");
    await p.sync();
    expect(a.formatState().canUndo).toBe(true);
    a.commands.undo();
    await p.sync();
    for (const e of [a, b]) expect(textOf(headerPart(e))).toBe("Draft contract (B)");
    a.commands.redo();
    await p.sync();
    for (const e of [a, b]) expect(textOf(headerPart(e))).toBe("A: Draft contract (B)");
    expectSame(p);
    for (const e of p.editors) e.destroy();
  });

  it("shows a header changed elsewhere on the pages of somebody who is not editing it, and to who joins later", async () => {
    const p = await peers(await withHeader());
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    a.editHeaderFooter("header", 0);
    type(a, " v2");
    await p.sync();
    expect(drawn(b)).toBe("Draft contract v2");
    a.closeHeaderFooter();
    const late = new Y.Doc();
    Y.applyUpdate(late, Y.encodeStateAsUpdate(p.docs[0]!));
    const c = new EssmanEditor(mount(), { collab: { ydoc: late } });
    await c.layoutSettled();
    expect(drawn(c)).toBe("Draft contract v2");
    expect(textOf(OpcPackage.fromZip(c.exportDocx()).getText(HEADER)!)).toBe("Draft contract v2");
    for (const e of [...p.editors, c]) e.destroy();
  });

  it("keeps a link that somebody adds to a shared header", async () => {
    const p = await peers(await withHeader());
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    for (const [e, host] of [[a, "a"], [b, "b"]] as const) {
      e.editHeaderFooter("header", 0);
      const v = e.activeView;
      const [from, to] = host === "a" ? [1, 6] : [7, 15];
      v.dispatch(v.state.tr.addMark(from, to, schema.marks.link.create({ href: `https://${host}.example/` })));
    }
    await p.sync();
    expectSame(p);
    const pkg = b.getDocument().pkg;
    const rels = new Map(pkg.getRelationships(HEADER).map((r) => [r.id, r.target]));
    const targets = [...headerPart(b).matchAll(/<w:hyperlink [^>]*r:id="([^"]+)"/g)].map((m) => rels.get(m[1]!));
    expect(targets).toEqual(["https://a.example/", "https://b.example/"]);
    for (const e of p.editors) e.destroy();
  });

  it("keeps both lists that two people start at once, each with its own number", async () => {
    const p = await peers();
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    selectText(a, "one");
    a.commands.numberedList();
    selectText(b, "two");
    b.commands.bulletList();
    await p.sync();
    expectSame(p);
    for (const e of p.editors) {
      const ids: string[] = [];
      e.view.state.doc.forEach((n) => ids.push(attr(child((n.attrs.pPr as XElement[]).find((x) => x.n === "w:numPr"), "w:numId"), "w:val")!));
      expect(new Set(ids).size).toBe(2);
      const { nums, abstracts } = loadContext(e.getDocument()).numbering;
      const format = (id: string) => abstracts.get(nums.get(id)!.abstractNumId)!.levels.get(0)!.numFmt;
      expect(ids.map(format)).toEqual(["decimal", "bullet"]);
      // Word needs every w:abstractNum before every w:num.
      const root = e.getDocument().pkg.getXml("word/numbering.xml")!.root;
      const names = elements(root).map((x) => x.n);
      expect(names.lastIndexOf("w:abstractNum")).toBeLessThan(names.indexOf("w:num"));
    }
    for (const e of p.editors) e.destroy();
  });

  it("keeps comments, a reply and a resolved flag that are made at once", async () => {
    const p = await peers(undefined, 3);
    const [a, b, c] = p.editors as [EssmanEditor, EssmanEditor, EssmanEditor];
    selectText(a, "one");
    a.addComment("From A");
    selectText(b, "two");
    b.addComment("From B");
    await p.sync();
    expectSame(p);
    const threads = c.comments();
    expect(threads.map((t) => t.text).sort()).toEqual(["From A", "From B"]);
    const id = threads.find((t) => t.text === "From A")!.id;
    b.replyToComment(id, "Reply");
    selectText(c, "two");
    c.addComment("From C");
    await p.sync();
    expectSame(p);
    b.replyToComment(id, "Second reply");
    c.resolveComment(id, true);
    await p.sync();
    expectSame(p);
    for (const e of p.editors) {
      const all = readComments(e.getDocument());
      expect(all).toHaveLength(5);
      for (const text of ["Reply", "Second reply"]) expect(all.find((x) => x.text === text)!.parentId).toBe(id);
      expect(all.find((x) => x.id === id)!.resolved).toBe(true);
    }
    // A deleted one stays deleted when somebody else adds one at the same moment.
    a.deleteComment(threads.find((t) => t.text === "From B")!.id);
    selectText(b, "one");
    b.addComment("Another");
    await p.sync();
    expectSame(p);
    expect(readComments(c.getDocument()).map((x) => x.text).sort()).toEqual(["Another", "From A", "From C", "Reply", "Second reply"]);
    for (const e of p.editors) e.destroy();
  });

  it("keeps two pictures, and two settings, that are added at once", async () => {
    const p = await peers();
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    const ids = [a.addImage(PNG, "png"), b.addImage(Uint8Array.from([...PNG, 1]), "png")];
    a.setEvenAndOddHeaders(true);
    b.setTrackChanges(true);
    await p.sync();
    expectSame(p);
    expect(new Set(ids).size).toBe(2);
    for (const e of p.editors) {
      const d = e.getDocument();
      const sizes = ids.map((id) => d.pkg.getBytes(d.pkg.resolveTarget("word/document.xml", d.pkg.getRelationships("word/document.xml").find((r) => r.id === id)!.target))!.length);
      expect(sizes).toEqual([4, 5]);
      expect(loadContext(d)).toMatchObject({ evenAndOddHeaders: true, trackRevisions: true });
    }
    for (const e of p.editors) e.destroy();
  });

  it("writes parts that nobody edited back byte for byte, also after opening a header", async () => {
    const source = importDocx(exportDocx(await withHeader()));
    const p = await peers(source);
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    a.editHeaderFooter("header", 0);
    a.closeHeaderFooter();
    await p.sync();
    for (const e of [a, b]) for (const [name, bytes] of source.pkg.parts) if (name !== "word/document.xml") expect(Buffer.from(e.getDocument().pkg.getBytes(name)!).equals(Buffer.from(bytes)), name).toBe(true);
    for (const e of p.editors) e.destroy();
  });

  describe("with an essman that knows only bytes", () => {
    /** What an older version does: rewrite the whole part from the bytes it sees. */
    const oldWrite = (ydoc: Y.Doc, part: string, change: (xml: string) => string) => {
      const map = ydoc.getMap<Uint8Array>("parts");
      map.set(part, Uint8Array.from(new TextEncoder().encode(change(new TextDecoder().decode(map.get(part)!)))));
    };

    it("opens a document that it shared, and it sees what is written now", async () => {
      const ydoc = new Y.Doc();
      const source = await withHeader();
      const map = ydoc.getMap<Uint8Array>("parts");
      for (const [name, bytes] of source.pkg.parts) map.set(name, Uint8Array.from(bytes));
      const a = new EssmanEditor(mount(), { collab: { ydoc } });
      await a.layoutSettled();
      expect(drawn(a)).toBe("Draft contract");
      a.editHeaderFooter("header", 0);
      type(a, " v2");
      a.closeHeaderFooter();
      a.setEvenAndOddHeaders(true);
      const text = (part: string) => new TextDecoder().decode(map.get(part)!);
      expect(textOf(text(HEADER))).toBe("Draft contract v2");
      expect(text("word/settings.xml")).toContain("<w:evenAndOddHeaders/>");
      a.destroy();
    });

    it("takes its change to a header and to an entry, and keeps the entries that it did not know", async () => {
      const p = await peers(await withHeader());
      const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
      a.editHeaderFooter("header", 0);
      type(a, " v2");
      a.setEvenAndOddHeaders(true);
      await p.sync();
      const c = new Y.Doc();
      Y.applyUpdate(c, Y.encodeStateAsUpdate(p.docs[0]!));
      p.docs.push(c);
      b.setTrackChanges(true);
      oldWrite(c, HEADER, (x) => x.replace("v2", "v3"));
      await p.sync();
      oldWrite(c, "word/settings.xml", (x) => x.replace("<w:trackRevisions/>", "").replace("<w:evenAndOddHeaders/>", '<w:evenAndOddHeaders w:val="0"/>'));
      await p.sync();
      expectSame(p);
      // The header that was open is closed, as its text was replaced.
      expect(a.headerFooter).toBeNull();
      for (const e of [a, b]) {
        expect(textOf(headerPart(e))).toBe("Draft contract v3");
        expect(loadContext(e.getDocument())).toMatchObject({ evenAndOddHeaders: false, trackRevisions: true });
      }
      // Editing goes on from its version.
      b.editHeaderFooter("header", 0);
      type(b, "!");
      a.editHeaderFooter("header", 0);
      type(a, "A ", 1);
      await p.sync();
      expect(textOf(headerPart(a))).toBe("A Draft contract v3!");
      expectSame(p);
      for (const e of p.editors) e.destroy();
    });
  });

  it("keeps what an older essman writes over an entry that was deleted", async () => {
    const p = await peers();
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    const old = new Y.Doc();
    p.docs.push(old);
    const oldWrite = (part: string, change: (xml: string) => string) => {
      const map = old.getMap<Uint8Array>("parts");
      map.set(part, Uint8Array.from(new TextEncoder().encode(change(new TextDecoder().decode(map.get(part)!)))));
    };
    a.setEvenAndOddHeaders(true);
    a.setEvenAndOddHeaders(false);
    selectText(a, "one");
    const deleted = a.addComment("First")!.id;
    a.deleteComment(deleted);
    await p.sync();
    expect(readComments(b.getDocument())).toEqual([]);
    oldWrite("word/settings.xml", (x) => x.replace(/<w:evenAndOddHeaders[^>]*>/, "").replace(/(<w:settings[^>]*>)/, "$1<w:evenAndOddHeaders/>"));
    // It numbers comments by the ones it sees, so it can take the deleted one's number.
    oldWrite("word/comments.xml", (x) => x.replace(/<w:comments([^>]*?)\/?>(<\/w:comments>)?/, `<w:comments$1><w:comment w:id="${deleted}" w:author="Old"><w:p><w:r><w:t>Theirs</w:t></w:r></w:p></w:comment></w:comments>`));
    await p.sync();
    expectSame(p);
    expect(readComments(b.getDocument()).map((c) => c.text)).toEqual(["Theirs"]);
    expect(loadContext(b.getDocument()).evenAndOddHeaders).toBe(true);
    // Also after the next change by somebody who knows the format.
    b.setTrackChanges(true);
    await p.sync();
    expectSame(p);
    expect(loadContext(a.getDocument())).toMatchObject({ evenAndOddHeaders: true, trackRevisions: true });
    for (const e of p.editors) e.destroy();
  });

  it("shares a header again after the same document is loaded again", async () => {
    const source = exportDocx(await withHeader());
    const p = await peers(importDocx(source));
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    a.editHeaderFooter("header", 0);
    type(a, " v2");
    await p.sync();
    a.load(source);
    await p.sync();
    for (const e of [a, b]) {
      expect(drawn(e)).toBe("Draft contract");
      e.editHeaderFooter("header", 0);
    }
    type(a, "A ", 1);
    type(b, " B");
    await p.sync();
    for (const e of [a, b]) expect(textOf(headerPart(e))).toBe("A Draft contract B");
    a.commands.undo();
    await p.sync();
    for (const e of [a, b]) expect(textOf(headerPart(e))).toBe("Draft contract B");
    expectSame(p);
    for (const e of p.editors) e.destroy();
  });

  it("shares a header whose part has a bar in its name", async () => {
    const source = await withHeader();
    const name = "word/hea|der1.xml";
    source.pkg.setBytes(name, source.pkg.getBytes(HEADER)!);
    source.pkg.parts.delete(HEADER);
    for (const part of ["word/_rels/document.xml.rels", "[Content_Types].xml"]) source.pkg.setText(part, source.pkg.getText(part)!.replace("header1.xml", "hea|der1.xml"));
    const p = await peers(source);
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    a.editHeaderFooter("header", 0);
    type(a, " v2");
    await p.sync();
    for (const e of [a, b]) expect(textOf(e.getDocument().pkg.getText(name)!)).toBe("Draft contract v2");
    expectSame(p);
    for (const e of p.editors) e.destroy();
  });

  it("opens the text that is shown after an older essman restores the header's first bytes", async () => {
    const p = await peers(await withHeader());
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    const map = p.docs[0]!.getMap<Uint8Array>("parts");
    const first = Uint8Array.from(map.get(HEADER)!);
    a.editHeaderFooter("header", 0);
    type(a, " v2");
    await p.sync();
    map.set(HEADER, first);
    await p.sync();
    for (const e of [a, b]) {
      e.editHeaderFooter("header", 0);
      expect(e.activeView.state.doc.textContent).toBe("Draft contract");
    }
    expectSame(p);
    for (const e of p.editors) e.destroy();
  });

  it("opens a document whose shared header cannot be read, and leaves the header as it was", async () => {
    const damage: Record<string, (stories: Y.Map<any>, key: string) => void> = {
      "an unknown node": (s, k) => s.get(k).insert(0, [new Y.XmlElement("hologram")]),
      "text without a paragraph": (s, k) => s.get(k).insert(0, [new Y.XmlText("loose")]),
      "attributes of the wrong form": (s, k) => (s.get(k).get(0) as Y.XmlElement).setAttribute("pPr", 5 as never),
      "pPr element with non-string attrs": (s, k) => (s.get(k).get(0) as Y.XmlElement).setAttribute("pPr", [{ n: "w:pStyle", a: 5 }] as never),
      "opaque_inline with null x": (s, k) => {
        const inline = new Y.XmlElement("opaque_inline");
        inline.setAttribute("x", null as never);
        (s.get(k).get(0) as Y.XmlElement).insert(0, [inline]);
      },
      "opaque_inline with malformed x.c": (s, k) => {
        const inline = new Y.XmlElement("opaque_inline");
        inline.setAttribute("x", { n: "w:drawing", c: "bad" } as never);
        (s.get(k).get(0) as Y.XmlElement).insert(0, [inline]);
      },
      "opaque_inline with unknown mark in m": (s, k) => {
        const inline = new Y.XmlElement("opaque_inline");
        inline.setAttribute("x", { n: "w:noBreakHyphen" } as never);
        inline.setAttribute("m", [{ type: "no-such-mark" }] as never);
        (s.get(k).get(0) as Y.XmlElement).insert(0, [inline]);
      },
      "a map": (s, k) => s.set(k, new Y.Map()),
      "a string": (s, k) => s.set(k, "x"),
    };
    for (const [what, change] of Object.entries(damage)) {
      const p = await peers(await withHeader());
      const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
      a.editHeaderFooter("header", 0);
      type(a, " v2");
      a.closeHeaderFooter();
      await p.sync();
      const outside = new Y.Doc();
      Y.applyUpdate(outside, Y.encodeStateAsUpdate(p.docs[0]!));
      const stories = outside.getMap<any>("parts.stories");
      change(stories, [...stories.keys()][0]!);
      p.docs.push(outside);
      await p.sync();
      const late = new EssmanEditor(mount(), { collab: { ydoc: outside } });
      await late.layoutSettled();
      for (const e of [a, b, late]) {
        expect(textOf(headerPart(e)), what).toBe("Draft contract v2");
        expect(e.editHeaderFooter("header", 0), what).toBe(false);
        expect(e.view.state.doc.textContent, what).toBe("onetwo");
      }
      for (const e of [...p.editors, late]) e.destroy();
    }
  });

  it("keeps a shared header table with w:tblPrEx openable via story()", async () => {
    const tblPrEx = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tblPrEx><w:tblBorders><w:top w:val="single" w:sz="4"/></w:tblBorders></w:tblPrEx><w:tc><w:p><w:r><w:t>ExCell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const source = await withHeader();
    source.pkg.setText(HEADER, source.pkg.getText(HEADER)!.replace(/<w:p[ >]/, (p) => tblPrEx + p));
    const p = await peers(importDocx(exportDocx(source)));
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    expect(a.editHeaderFooter("header", 0)).not.toBe(false);
    type(a, " ok");
    a.closeHeaderFooter();
    await p.sync();
    expect(b.editHeaderFooter("header", 0)).not.toBe(false);
    expect(b.activeView.state.doc.textContent).toContain("ExCell");
    b.closeHeaderFooter();
    for (const e of p.editors) e.destroy();
  });

  it("merges two deletions that together empty a cell or a table, whether or not the text is open", async () => {
    const cell = (...texts: string[]) => `<w:tc>${texts.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join("")}</w:tc>`;
    const table = (...rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows.map((r) => `<w:tr>${r}</w:tr>`).join("")}</w:tbl>`;
    const cases = [
      { xml: table(cell("first", "second") + cell("other")), left: "otherDraft contract A B" },
      { xml: table(cell("first"), cell("second")), left: "Draft contract A B" },
    ];
    /** Delete the paragraph with this text, or its row if it is alone in it. */
    const remove = (v: EssmanEditor["activeView"], text: string) => {
      v.state.doc.descendants((n, pos) => {
        if (n.type.name !== "paragraph" || n.textContent !== text) return;
        const $p = v.state.doc.resolve(pos);
        const alone = $p.parent.childCount === 1;
        v.dispatch(alone ? v.state.tr.delete($p.before($p.depth - 1), $p.after($p.depth - 1)) : v.state.tr.delete(pos, pos + n.nodeSize));
        return false;
      });
    };
    for (const { xml, left } of cases) {
      for (const where of ["closed header", "open header", "body"]) {
        const source = await withHeader();
        const target = where === "body" ? "word/document.xml" : HEADER;
        source.pkg.setText(target, source.pkg.getText(target)!.replace(/<w:p[ >]/, (p) => xml + p));
        const p = await peers(importDocx(exportDocx(where === "body" ? importDocx(source.pkg.toZip()) : source)));
        for (const [i, e] of p.editors.entries()) {
          if (where !== "body") expect(e.editHeaderFooter("header", 0)).not.toBe(false);
          remove(e.activeView, ["first", "second"][i]!);
          type(e, [" A", " B"][i]!);
          if (where === "closed header") e.closeHeaderFooter();
        }
        // What a server sees before any view has repaired it.
        const server = new Y.Doc();
        for (const d of p.docs) Y.applyUpdate(server, Y.encodeStateAsUpdate(d));
        const read = readSharedDocument(server)!;
        const xmlOf = (d: Parameters<typeof exportDocx>[0]) => OpcPackage.fromZip(exportDocx(d)).getText(target)!;
        expect(xmlOf(read), where).not.toMatch(/<w:(tc|tr|tbl)>(<w:(tcPr|trPr)[^>]*\/>)?<\/w:/);
        await p.sync();
        expectSame(p);
        for (const e of p.editors) {
          expect(textOf(xmlOf(e.getDocument())), where).toBe(textOf(xmlOf(read)));
          if (where === "body") continue;
          expect([left, left.replace("A B", "B A")].map((s) => s.replace(/ /g, "")), where).toContain(textOf(headerPart(e)).replace(/ /g, ""));
          expect(e.editHeaderFooter("header", 0), where).not.toBe(false);
        }
        for (const e of p.editors) e.destroy();
      }
    }
  });

  it("splits a part into entries only when they can be told apart, and lays changes over them in a fixed order", () => {
    const parse = (inner: string, root = "w:settings") => {
      const pkg = new OpcPackage();
      pkg.setText("x.xml", `<${root} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</${root}>`);
      return pkg.getXml("x.xml")!;
    };
    const names = (xml: ReturnType<typeof parse>) => elements(xml.root).map((x) => x.n);
    const lang = (l: string) => `<w:activeWritingStyle w:lang="${l}" w:vendorID="64" w:dllVersion="6"/>`;
    expect(splitPart(parse(lang("en-US") + lang("en-GB")))!.size).toBe(2);
    expect(splitPart(parse(lang("en-US") + lang("en-US")))).toBeNull();
    expect(splitPart(parse("<w:zoom/><w:zoom/>"))).toBeNull();
    expect(splitPart(parse(`<w:num/>`, "w:numbering"))).toBeNull();
    expect(splitPart(parse("<w:p/>", "w:hdr"))).toBeNull();
    const base = parse(`<w:zoom w:percent="100"/><w:unknownThing/><w:defaultTabStop w:val="720"/>`);
    const change = new Map([["w:trackRevisions", JSON.stringify({ n: "w:trackRevisions" })], ["w:zoom", ""]]);
    expect(names(mergePart(base, change)!)).toContain("w:unknownThing");
    expect(names(mergePart(base, change)!)).not.toContain("w:zoom");
    expect(names(mergePart(base, new Map([...change].reverse()))!)).toEqual(names(mergePart(base, change)!));
    expect(names(mergePart(base, change, true)!)).toContain("w:zoom");
    expect(mergePart(base, new Map())).toBeNull();
    expect(() => mergePart(base, new Map([["w:zoom", "{"]]))).toThrow();
  });

  it("replaces everything when another document is loaded", async () => {
    const p = await peers(await withHeader());
    const [a, b] = p.editors as [EssmanEditor, EssmanEditor];
    b.editHeaderFooter("header", 0);
    type(b, " v2");
    b.setEvenAndOddHeaders(true);
    await p.sync();
    a.load(buildDocx("<w:p><w:r><w:t>new</w:t></w:r></w:p>"));
    await p.sync();
    expectSame(p);
    expect(b.headerFooter).toBeNull();
    expect(b.view.state.doc.textContent).toBe("new");
    expect(b.getDocument().pkg.has(HEADER)).toBe(false);
    expect(loadContext(b.getDocument()).evenAndOddHeaders).toBe(false);
    for (const e of p.editors) e.destroy();
  });
});

// ---------------------------------------------------------------------------
// Picture layout commands
// ---------------------------------------------------------------------------

describe("picture layout commands", () => {
  const selectPic = (editor: EssmanEditor): number => {
    const view = editor.activeView;
    let found = -1;
    view.state.doc.descendants((n, pos) => {
      if (found < 0 && n.type.name === "opaque_inline") found = pos;
      return found < 0;
    });
    if (found < 0) throw new Error("no picture found");
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, found)));
    return found;
  };
  const drawingOf = (bytes: Uint8Array, part = "word/document.xml"): XElement => {
    const root = OpcPackage.fromZip(bytes).getXml(part)!.root;
    const found: XElement[] = [];
    const walk = (e: XElement) => {
      if (e.n === "w:drawing") found.push(e);
      for (const c of e.c ?? []) if (typeof c !== "string") walk(c);
    };
    walk(root);
    return found[0];
  };
  const p = (inner: string) => `<w:p>${inner}</w:p>`;
  const r = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;

  it("round-trips the drawing with schema child order, keeps selection/marks, and leaves other parts unchanged", () => {
    const body = p(`<w:r><w:rPr><w:b/></w:rPr><w:t>X</w:t></w:r>` + inlineRun(100).replace("<w:r>", "<w:r><w:rPr><w:b/></w:rPr>"));
    const pkgBefore = OpcPackage.fromZip(buildDocx(body, { header: p(r("H")) }));
    const headerBefore = pkgBefore.getText("word/header1.xml");
    const editor = new EssmanEditor(mount(), { document: importDocx(pkgBefore.toZip()) });
    const pos = selectPic(editor);
    expect(editor.formatState().picture).toEqual({ placement: "inline", horizontal: null, vertical: null, pageWide: false });

    const ok = editor.commands.pictureLayout({
      placement: "behind",
      pageWide: true,
      vertical: { align: "top", relativeTo: "page" },
    });
    expect(ok).toBe(true);
    const sel = editor.view.state.selection;
    expect(sel instanceof NodeSelection).toBe(true);
    expect(sel.from).toBe(pos);
    expect((sel as NodeSelection).node.marks.some((m) => m.type.name === "run")).toBe(true);

    // No-op returns true without changing undo state / dispatching a doc change.
    const beforeState = editor.view.state;
    expect(editor.commands.pictureLayout({ placement: "behind" })).toBe(true);
    expect(editor.view.state).toBe(beforeState);

    const layoutBeforeExport = editor.formatState().picture;
    const exported = editor.exportDocx();
    const pkgAfter = OpcPackage.fromZip(exported);
    expect(pkgAfter.getText("word/header1.xml")).toBe(headerBefore);

    const inEditor = (editor.view.state.doc.nodeAt(pos)!.attrs.x as XElement);
    const afterRoundTrip = drawingOf(exported);
    expect(elements(afterRoundTrip)[0].n).toBe("wp:anchor");
    expect(elements(elements(afterRoundTrip)[0]).map((c) => c.n)).toEqual([
      "wp:simplePos",
      "wp:positionH",
      "wp:positionV",
      "wp:extent",
      "wp:effectExtent",
      "wp:wrapNone",
      "wp:docPr",
      "a:graphic",
    ]);
    expect(afterRoundTrip).toEqual(inEditor);

    const reopened = new EssmanEditor(mount(), { document: importDocx(exported) });
    selectPic(reopened);
    expect(reopened.formatState().picture).toEqual(layoutBeforeExport);
    reopened.destroy();

    // Undo restores inline in one step.
    expect(editor.commands.undo()).toBe(true);
    expect(editor.formatState().picture!.placement).toBe("inline");
    editor.destroy();
  });

  it("refuses read-only, locked content controls, non-pictures, shapes/VML, and invalid inline/wrapped changes", () => {
    const body = p(inlineRun(100) + r("Text"));
    const ro = new EssmanEditor(mount(), { document: importDocx(buildDocx(body)), editable: false });
    selectPic(ro);
    expect(ro.commands.pictureLayout({ placement: "behind" })).toBe(false);
    ro.destroy();

    const lockedBody = `<w:sdt><w:sdtPr><w:id w:val="1"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${body}</w:sdtContent></w:sdt>`;
    const locked = new EssmanEditor(mount(), { document: importDocx(buildDocx(lockedBody)) });
    selectPic(locked);
    expect(locked.commands.pictureLayout({ placement: "behind" })).toBe(false);
    locked.destroy();

    const noSel = new EssmanEditor(mount(), { document: importDocx(buildDocx(body)) });
    expect(noSel.formatState().picture).toBeNull();
    expect(noSel.commands.pictureLayout({ placement: "behind" })).toBe(false);
    selectPic(noSel);
    expect(noSel.commands.pictureLayout({ horizontal: { align: "center", relativeTo: "page" } })).toBe(false);
    noSel.destroy();

    const shapeBody = p(`<w:r><w:drawing><wp:anchor behindDoc="0"><wp:extent cx="1" cy="1"/><wp:wrapNone/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`);
    const sh = new EssmanEditor(mount(), { document: importDocx(buildDocx(shapeBody)) });
    selectPic(sh);
    expect(sh.formatState().picture).toBeNull();
    expect(sh.commands.pictureLayout({ placement: "behind" })).toBe(false);
    sh.destroy();

    const vmlBody = p(`<w:r><w:pict/></w:r>`);
    const vml = new EssmanEditor(mount(), { document: importDocx(buildDocx(vmlBody)) });
    selectPic(vml);
    expect(vml.formatState().picture).toBeNull();
    expect(vml.commands.pictureLayout({ placement: "behind" })).toBe(false);
    vml.destroy();

    const wrappedBody = p(anchorRun({ wrap: '<wp:wrapSquare wrapText="bothSides"/>' }));
    const wr = new EssmanEditor(mount(), { document: importDocx(buildDocx(wrappedBody)) });
    selectPic(wr);
    expect(wr.commands.pictureLayout({ pageWide: true })).toBe(false);
    wr.destroy();
  });

  it("keeps one picture and records no tracked change when trackChanges is on", () => {
    const editor = new EssmanEditor(mount(), {
      document: importDocx(buildDocx(p(inlineRun(100) + r("Text")))),
      trackChanges: true,
    });
    selectPic(editor);
    expect(editor.commands.pictureLayout({ placement: "behind", horizontal: { align: "center", relativeTo: "page" } })).toBe(true);
    expect(editor.trackedChanges()).toHaveLength(0);
    let pics = 0;
    editor.view.state.doc.descendants((n) => {
      if (n.type.name === "opaque_inline") pics++;
    });
    expect(pics).toBe(1);
    editor.destroy();
  });

  it("syncs picture layout changes and single-step Undo across collaborating editors in body and header", async () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(b, u, "remote"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(a, u, "remote"));

    const doc = importDocx(buildDocx(p(inlineRun(100) + r("Body")), { header: p(inlineRun(80) + r("Hdr")) }));
    const e1 = new EssmanEditor(mount(), { document: doc, collab: { ydoc: a } });
    const e2 = new EssmanEditor(mount(), { collab: { ydoc: b } });
    await tick();

    const checkSequence = async (base: string, part: string) => {
      const typeEnd = (t: string) => {
        const v = e1.activeView;
        v.dispatch(v.state.tr.insertText(t, v.state.doc.content.size - 1));
      };
      const drawingTag = (ed: EssmanEditor) => elements(drawingOf(ed.exportDocx(), part))[0];

      // 1. Type, 2. behind, 3. front, 4. type again — all without a pause.
      typeEnd("A");
      selectPic(e1);
      expect(e1.commands.pictureLayout({ placement: "behind", pageWide: true, vertical: { align: "top", relativeTo: "page" } })).toBe(true);
      expect(e1.commands.pictureLayout({ placement: "front", horizontal: { align: "right", relativeTo: "margin" } })).toBe(true);
      typeEnd("B");
      await tick();

      expect(e1.activeView.state.doc.textContent).toBe(`${base}AB`);
      expect(e2.activeView.state.doc.textContent).toBe(`${base}AB`);
      expect(drawingOf(e2.exportDocx(), part)).toEqual(drawingOf(e1.exportDocx(), part));
      expect(drawingTag(e1).n).toBe("wp:anchor");
      expect(drawingTag(e1).a?.behindDoc).toBe("0");

      // Undo 1: removes "B", keeps front.
      expect(e1.commands.undo()).toBe(true);
      await tick();
      for (const ed of [e1, e2]) {
        expect(ed.activeView.state.doc.textContent).toBe(`${base}A`);
        expect(drawingTag(ed).n).toBe("wp:anchor");
        expect(drawingTag(ed).a?.behindDoc).toBe("0");
      }

      // Undo 2: back to behind, keeps "A".
      expect(e1.commands.undo()).toBe(true);
      await tick();
      for (const ed of [e1, e2]) {
        expect(ed.activeView.state.doc.textContent).toBe(`${base}A`);
        expect(drawingTag(ed).n).toBe("wp:anchor");
        expect(drawingTag(ed).a?.behindDoc).toBe("1");
      }

      // Undo 3: back to inline, keeps "A".
      expect(e1.commands.undo()).toBe(true);
      await tick();
      for (const ed of [e1, e2]) {
        expect(ed.activeView.state.doc.textContent).toBe(`${base}A`);
        expect(drawingTag(ed).n).toBe("wp:inline");
      }

      // Undo 4: removes "A", back to initial state.
      expect(e1.commands.undo()).toBe(true);
      await tick();
      for (const ed of [e1, e2]) {
        expect(ed.activeView.state.doc.textContent).toBe(base);
        expect(drawingTag(ed).n).toBe("wp:inline");
      }
    };

    await checkSequence("Body", "word/document.xml");

    // In header
    expect(e1.editHeaderFooter("header", 0)).toBe(true);
    expect(e2.editHeaderFooter("header", 0)).toBe(true);
    await tick();
    await checkSequence("Hdr", "word/header1.xml");

    e1.destroy();
    e2.destroy();
  });

  it("opens a shared document whose body holds unknown values without rewriting it", async () => {
    const mkBodyDoc = async (mutate: (frag: Y.XmlFragment) => { target: Y.XmlElement; attr: string; value: unknown }[]) => {
      const ydoc = new Y.Doc();
      const base = importDocx(
        buildDocx(
          `<w:p><w:r><w:t>Intro</w:t></w:r></w:p>` +
          `<w:p><w:hyperlink r:id="rId1" w:tooltip="tip"><w:r><w:rPr><w:b/></w:rPr><w:t>Click</w:t></w:r></w:hyperlink></w:p>` +
          `<w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:br w:type="page"/></w:r><w:ins w:id="1" w:author="A"><w:r><w:t>Added</w:t></w:r></w:ins><w:del w:id="2" w:author="B"><w:r><w:delText>Gone</w:delText></w:r></w:del><w:r><w:noBreakHyphen/></w:r></w:p>` +
          `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>CellText</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:t>SdtText</w:t></w:r></w:p></w:sdtContent></w:sdt>`,
        ),
      );
      seedSharedDocument(ydoc, base);
      const frag = ydoc.getXmlFragment("body");
      const checks = mutate(frag);
      const beforeUpdate = Y.encodeStateAsUpdate(ydoc);
      const rawBefore = checks.map((c) => c.target.getAttribute(c.attr));

      const updates: Uint8Array[] = [];
      const onUpdate = (u: Uint8Array) => updates.push(u);
      ydoc.on("update", onUpdate);

      const ed = new EssmanEditor(mount(), { collab: { ydoc } });
      await ed.layoutSettled();

      expect(updates).toHaveLength(0);
      expect(Y.encodeStateAsUpdate(ydoc)).toEqual(beforeUpdate);
      checks.forEach((c, i) => expect(c.target.getAttribute(c.attr)).toEqual(rawBefore[i]));

      const text = ed.view.state.doc.textContent;
      expect(text).toContain("Intro");
      expect(text).toContain("Click");
      expect(text).toContain("CellText");
      expect(text).toContain("SdtText");
      expect(() => ed.formatState()).not.toThrow();

      // A remote peer's edit still arrives and is shown.
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(ydoc));
      const pFrag = peer.getXmlFragment("body");
      const firstPara = pFrag.get(0) as Y.XmlElement;
      const firstText = firstPara.get(0) as Y.XmlText;
      firstText.insert(firstText.length, " remote");
      Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(peer));
      await ed.layoutSettled();
      expect(ed.view.state.doc.textContent).toContain("Intro remote");

      ydoc.off("update", onUpdate);
      ed.destroy();
      peer.destroy();
      ydoc.destroy();
    };

    const set = (target: Y.XmlElement, attr: string, value: unknown) => {
      target.setAttribute(attr, value as never);
      return { target, attr, value };
    };

    const cases: [string, (frag: Y.XmlFragment) => { target: Y.XmlElement; attr: string; value: unknown }[]][] = [
      ["paragraph pPr/xa", (f) => [set(f.get(0) as Y.XmlElement, "pPr", 5), set(f.get(0) as Y.XmlElement, "xa", "bad")]],
      ["paragraph pPr malformed array", (f) => [set(f.get(0) as Y.XmlElement, "pPr", [1, "bad", { n: 123 }])]],
      ["run rPr", (f) => {
        const txt = (f.get(1) as Y.XmlElement).get(0) as Y.XmlText;
        txt.format(0, txt.length, { run: { rPr: { v: 2 } } });
        return [];
      }],
      ["link href/a", (f) => {
        const txt = (f.get(1) as Y.XmlElement).get(0) as Y.XmlText;
        txt.format(0, txt.length, { link: { href: 42, a: "bad" } });
        return [];
      }],
      ["table tblPr/tblGrid/xa", (f) => {
        const tbl = f.get(3) as Y.XmlElement;
        return [set(tbl, "tblPr", "bad"), set(tbl, "tblGrid", [1, { n: 9 }]), set(tbl, "xa", true)];
      }],
      ["row trPr/tblPrEx/xa", (f) => {
        const row = (f.get(3) as Y.XmlElement).get(0) as Y.XmlElement;
        return [set(row, "trPr", { v: 2 }), set(row, "tblPrEx", 7), set(row, "xa", [1])];
      }],
      ["cell tcPr/xa", (f) => {
        const cell = ((f.get(3) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
        return [set(cell, "tcPr", 123), set(cell, "xa", false)];
      }],
      ["picture/opaque_inline x/para/m", (f) => {
        const p = f.get(2) as Y.XmlElement;
        const inline = p.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === "opaque_inline") as Y.XmlElement;
        return [set(inline, "x", { n: 123 }), set(inline, "para", "yes"), set(inline, "m", { v: 2 })];
      }],
      ["sdt_block sdtPr", (f) => [set(f.get(4) as Y.XmlElement, "sdtPr", 5)]],
      ["opaque_block x", (f) => {
        const ob = new Y.XmlElement("opaque_block");
        ob.setAttribute("x", "not-an-element" as never);
        f.insert(f.length, [ob]);
        return [{ target: ob, attr: "x", value: "not-an-element" }];
      }],
      ["break a/m", (f) => {
        const p = f.get(2) as Y.XmlElement;
        const br = p.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === "break") as Y.XmlElement;
        return [set(br, "a", 9), set(br, "m", [{ type: "no-such-mark" }])];
      }],
      ["field/insertion/deletion marks", (f) => {
        const p = f.get(2) as Y.XmlElement;
        for (const item of p.toArray()) {
          if (item instanceof Y.XmlText) {
            item.format(0, item.length, {
              field: { a: 12 },
              insertion: { n: 5, a: "bad" },
              deletion: { n: true, a: [1, 2] },
            });
          }
        }
        return [];
      }],
    ];

    for (const [label, mutate] of cases) {
      await mkBodyDoc(mutate).catch((err) => {
        throw new Error(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  });

  it("preserves unknown-form atom m attribute during unrelated local edits", async () => {
    const cases: [string, unknown][] = [
      ["non-array object", { v: 2, future: ["x"] }],
      ["extra key in known mark", [{ type: "run", attrs: { rPr: [], extra: 1 } }]],
      ["malformed attr in known mark", [{ type: "link", attrs: { href: 42 } }]],
      ["prototype mark type", [{ type: "constructor" }]],
    ];
    for (const [label, unknownM] of cases) {
      const ydoc = new Y.Doc();
      const base = importDocx(buildDocx(`<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:noBreakHyphen/></w:r></w:p>`));
      seedSharedDocument(ydoc, base);
      const frag = ydoc.getXmlFragment("body");
      const p = frag.get(0) as Y.XmlElement;
      const inline = p.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === "opaque_inline") as Y.XmlElement;
      inline.setAttribute("m", unknownM as never);

      const ed = new EssmanEditor(mount(), { collab: { ydoc } });
      await ed.layoutSettled();
      expect(inline.getAttribute("m"), label).toEqual(unknownM);

      // Local edit elsewhere in the same paragraph.
      ed.view.dispatch(ed.view.state.tr.insertText("!", 1));
      await ed.layoutSettled();
      expect(ed.view.state.doc.textContent, label).toContain("!Hello");
      expect(inline.getAttribute("m"), label).toEqual(unknownM);

      ed.destroy();
      ydoc.destroy();
    }
  });

  it("opens real wp:anchor and wp:inline pictures with malformed inner attrs and handles prototype keys", async () => {
    for (const kind of ["anchor", "inline"] as const) {
      const ydoc = new Y.Doc();
      const inner =
        kind === "anchor"
          ? `<wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:posOffset>12700</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV><wp:extent cx="914400" cy="457200"/><wp:wrapSquare wrapText="bothSides"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor>`
          : `<wp:inline><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline>`;
      const base = importDocx(buildDocx(`<w:p><w:r><w:t>Before</w:t></w:r><w:r><w:drawing>${inner}</w:drawing></w:r><w:r><w:t>After</w:t></w:r></w:p>`));
      seedSharedDocument(ydoc, base);
      const frag = ydoc.getXmlFragment("body");
      const p = frag.get(0) as Y.XmlElement;
      const drawing = p.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === "opaque_inline") as Y.XmlElement;
      const badX =
        kind === "anchor"
          ? {
              n: "w:drawing",
              c: [
                {
                  n: "wp:anchor",
                  a: { behindDoc: 5 },
                  c: [
                    { n: "wp:positionH", c: [{ n: "wp:posOffset", c: [{ n: 123 }] }] },
                    { n: "wp:positionV", c: "bad" },
                    { n: "wp:extent", a: { cx: true, cy: null } },
                    { n: "wp:wrapSquare", a: 9 },
                    { n: "a:graphic", c: [{ n: "a:graphicData", c: [{ n: "pic:pic", c: [{ n: "pic:blipFill", c: [{ n: "a:blip", a: { "r:embed": 42 } }] }] }] }] },
                  ],
                },
              ],
            }
          : {
              n: "w:drawing",
              c: [
                {
                  n: "wp:inline",
                  c: [
                    { n: "wp:extent", a: { cx: {}, cy: [] } },
                    { n: "a:graphic", c: [{ n: "a:graphicData", c: [{ n: "pic:pic", c: [{ n: "pic:blipFill", c: [{ n: "a:blip", a: "bad" }] }] }] }] },
                  ],
                },
              ],
            };
      drawing.setAttribute("x", badX as never);

      const updates: Uint8Array[] = [];
      ydoc.on("update", (u) => updates.push(u));
      const before = Y.encodeStateAsUpdate(ydoc);

      const ed = new EssmanEditor(mount(), { collab: { ydoc } });
      await ed.layoutSettled();
      expect(updates).toHaveLength(0);
      expect(Y.encodeStateAsUpdate(ydoc)).toEqual(before);
      expect(drawing.getAttribute("x")).toEqual(badX);

      // Select the picture node itself and verify formatState() does not throw.
      let picPos = -1;
      ed.view.state.doc.descendants((node, pos) => {
        if (node.type.name === "opaque_inline") {
          picPos = pos;
          return false;
        }
        return true;
      });
      expect(picPos).toBeGreaterThan(0);
      ed.view.dispatch(ed.view.state.tr.setSelection(NodeSelection.create(ed.view.state.doc, picPos)));
      expect(() => ed.formatState()).not.toThrow();

      ed.destroy();
      ydoc.destroy();
    }

    // Prototype keys and explicit nulls where non-null is expected.
    const ydoc = new Y.Doc();
    const base = importDocx(
      buildDocx(
        `<w:p><w:r><w:t>Proto</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:noBreakHyphen/></w:r></w:p>`,
      ),
    );
    seedSharedDocument(ydoc, base);
    const frag = ydoc.getXmlFragment("body");
    const p = frag.get(0) as Y.XmlElement;
    p.setAttribute("xa", JSON.parse('{"toString":2,"__proto__":3}') as never);
    const br = p.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === "break") as Y.XmlElement;
    br.setAttribute("a", JSON.parse('{"toString":5,"__proto__":true}') as never);
    br.setAttribute("m", [{ type: "constructor" }, { type: "toString" }, { type: "__proto__" }] as never);
    const inline = p.toArray().find((n) => n instanceof Y.XmlElement && n.nodeName === "opaque_inline") as Y.XmlElement;
    inline.setAttribute("x", null as never);
    inline.setAttribute("para", null as never);

    const ed = new EssmanEditor(mount(), { collab: { ydoc } });
    await ed.layoutSettled();
    expect(ed.view.state.doc.textContent).toContain("Proto");
    expect(() => ed.formatState()).not.toThrow();

    ed.destroy();
    ydoc.destroy();
  });
});

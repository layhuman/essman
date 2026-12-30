/**
 * essman document → DOCX.
 *
 * Rewrites only the body of the main document part; all other parts are
 * copied through unchanged. New hyperlink targets get relationships, and ids
 * that editing may have duplicated (paragraph ids, revision ids) are repaired.
 */
import { type Node as PMNode, type Mark } from "prosemirror-model";
import { type XElement, type XNode, type ParsedXml, OpcPackage, REL_TYPES, child, elements, el, attr } from "@essman/ooxml";
import type { EssmanDocument } from "./import.js";
import { ensureNamespaces } from "./namespaces.js";

const SDT_ID = /^-?\d+$/;

export function exportDocx(d: EssmanDocument): Uint8Array {
  return exportPackage(d).toZip();
}

/** Produce the updated package (useful for tests and server-side pipelines). */
export function exportPackage(d: EssmanDocument): OpcPackage {
  const pkg = d.pkg.clone();
  const shell = pkg.getXml(d.mainPart);
  if (!shell) throw new Error(`Missing main document part ${d.mainPart}`);
  const xml = writeDocumentXml(d.doc, shell, pkg, d.mainPart);
  pkg.setXml(d.mainPart, xml);
  return pkg;
}

/**
 * The XML of a story part (header or footer) from its edited document (see
 * readStory): the part's root element and its attributes are kept, its
 * content replaced. New hyperlinks get relationships from `part`.
 */
export function writeStory(doc: PMNode, pkg: OpcPackage, part: string): ParsedXml {
  const shell = pkg.getXml(part);
  if (!shell) throw new Error(`Missing story part ${part}`);
  const root: XElement = {
    ...shell.root,
    ...(shell.root.a ? { a: { ...shell.root.a } } : {}),
    c: writeBlocks(doc, new ExportContext(doc, pkg, part)),
  };
  ensureNamespaces(root);
  return { declaration: shell.declaration, root };
}

/** Build the new document.xml tree, using `shell` for everything outside the body. */
export function writeDocumentXml(doc: PMNode, shell: ParsedXml, pkg: OpcPackage, mainPart: string): ParsedXml {
  const root: XElement = JSON.parse(JSON.stringify(shell.root));
  let body = child(root, "w:body");
  if (!body) {
    body = el("w:body");
    root.c = [...(root.c ?? []), body];
  }
  const bodyKids = elements(body);
  const last = bodyKids[bodyKids.length - 1];
  const sectPr = last?.n === "w:sectPr" ? last : undefined;

  const ctx = new ExportContext(doc, pkg, mainPart);
  const blocks = writeBlocks(doc, ctx);
  body.c = sectPr ? [...blocks, sectPr] : blocks;
  ensureNamespaces(root);
  return { declaration: shell.declaration, root };
}

class ExportContext {
  private relsByTarget = new Map<string, string>();
  private relTargets = new Map<string, string>();
  private seenParaIds = new Set<string>();
  private seenChangeIds = new Set<string>();
  private nextChangeId: number;
  /** Every w:id of every content control in the document, so fresh ids cannot collide. */
  private usedSdtIds = new Set<string>();
  /** The ids written so far: the first user of an id keeps it. */
  private seenSdtIds = new Set<string>();
  private nextSdtId: number;

  constructor(doc: PMNode, private pkg: OpcPackage, private mainPart: string) {
    for (const r of pkg.getRelationships(mainPart)) {
      if (r.type === REL_TYPES.hyperlink) {
        this.relTargets.set(r.id, r.target);
        if (!this.relsByTarget.has(r.target)) this.relsByTarget.set(r.target, r.id);
      }
    }
    let max = 0;
    let maxSdt = 0;
    const REV_TAGS = new Set([
      "w:ins", "w:del", "w:moveFrom", "w:moveTo",
      "w:rPrChange", "w:pPrChange", "w:tblPrChange", "w:trPrChange", "w:tcPrChange", "w:sectPrChange",
      "w:cellIns", "w:cellDel", "w:cellMerge",
    ]);
    const noteRevId = (raw: string | undefined) => {
      const id = parseInt(raw ?? "", 10);
      if (Number.isFinite(id)) max = Math.max(max, id);
    };
    const scanRevIds = (x: XNode | undefined) => {
      if (!x || typeof x === "string") return;
      if (REV_TAGS.has(x.n)) noteRevId(x.a?.["w:id"]);
      for (const c of x.c ?? []) scanRevIds(c);
    };
    doc.descendants((n) => {
      for (const m of n.marks) {
        noteRevId((m.attrs.a as Record<string, string> | null)?.["w:id"]);
        if (m.type.name === "run") {
          for (const p of (m.attrs.rPr as XElement[] | null) ?? []) scanRevIds(p);
        }
      }
      for (const listName of ["pPr", "tblPr", "trPr", "tcPr"] as const) {
        const list = n.attrs[listName];
        if (Array.isArray(list)) for (const p of list as XElement[]) scanRevIds(p);
      }
      for (const name of ["x", "sdtPr"] as const) {
        const v = n.attrs[name];
        if (!v || typeof v !== "object") continue;
        scanRevIds(v as XNode);
        for (const id of sdtIdsIn(v as XNode)) {
          this.usedSdtIds.add(id);
          const num = Number(id);
          if (Number.isFinite(num)) maxSdt = Math.max(maxSdt, num);
        }
      }
      return true;
    });
    this.nextChangeId = max + 1000;
    this.nextSdtId = maxSdt + 1;
  }

  hyperlinkRel(href: string, currentId: string | undefined): string {
    if (currentId && this.relTargets.get(currentId) === href) return currentId;
    const existing = this.relsByTarget.get(href);
    if (existing) return existing;
    const id = this.pkg.addRelationship(this.mainPart, REL_TYPES.hyperlink, href, true);
    this.relsByTarget.set(href, id);
    this.relTargets.set(id, href);
    return id;
  }

  /** Paragraph attributes with duplicate w14:paraId values removed. */
  paragraphAttrs(xa: Record<string, string> | null): Record<string, string> | null {
    if (!xa) return null;
    const id = xa["w14:paraId"];
    if (!id) return xa;
    if (!this.seenParaIds.has(id)) {
      this.seenParaIds.add(id);
      return xa;
    }
    const { ["w14:paraId"]: _p, ["w14:textId"]: _t, ...rest } = xa;
    return rest;
  }

  /** Revision attributes, renumbering ids that now appear on separate spans. */
  changeAttrs(mark: Mark): Record<string, string> | null {
    return this.claimChangeId(mark.attrs.a as Record<string, string> | null);
  }

  /** Claim a revision w:id or allocate a fresh one when an earlier element already used it. */
  claimChangeId(a: Record<string, string> | null | undefined): Record<string, string> | null {
    const id = a?.["w:id"];
    if (!a || id === undefined) return a ?? null;
    if (!this.seenChangeIds.has(id)) {
      this.seenChangeIds.add(id);
      return a;
    }
    const fresh = String(this.nextChangeId++);
    this.seenChangeIds.add(fresh);
    return { ...a, "w:id": fresh };
  }

  /** Paragraph properties with duplicate revision w:ids on w:pPrChange and w:rPr/(w:ins|w:del) repaired. */
  paragraphProps(pPr: XElement[]): XElement[] {
    let changed = false;
    const out = pPr.map((p) => {
      if (p.n === "w:pPrChange") {
        const nextA = this.claimChangeId(p.a);
        if (nextA !== (p.a ?? null)) {
          changed = true;
          return { ...p, ...(nextA ? { a: nextA } : {}) };
        }
      } else if (p.n === "w:rPr" && p.c) {
        let rChanged = false;
        const rKids = p.c.map((k) => {
          if (typeof k !== "string" && (k.n === "w:ins" || k.n === "w:del" || k.n === "w:moveFrom" || k.n === "w:moveTo")) {
            const nextA = this.claimChangeId(k.a);
            if (nextA !== (k.a ?? null)) {
              rChanged = true;
              return { ...k, ...(nextA ? { a: nextA } : {}) };
            }
          }
          return k;
        });
        if (rChanged) {
          changed = true;
          return { ...p, c: rKids };
        }
      }
      return p;
    });
    return changed ? out : pPr;
  }

  /** Run properties with duplicate revision w:ids on w:rPrChange repaired. */
  runProps(rPr: XElement[]): XElement[] {
    let changed = false;
    const out = rPr.map((p) => {
      if (p.n === "w:rPrChange") {
        const nextA = this.claimChangeId(p.a);
        if (nextA !== (p.a ?? null)) {
          changed = true;
          return { ...p, ...(nextA ? { a: nextA } : {}) };
        }
      }
      return p;
    });
    return changed ? out : rPr;
  }

  /** Note the control ids inside verbatim content: inline and opaque controls are users of an id but are not rewritten. */
  useSdtIds(x: XNode | undefined): void {
    for (const id of sdtIdsIn(x)) this.seenSdtIds.add(id);
  }

  /** The properties of a block content control; a w:id used before gets a fresh unique one. */
  sdtProperties(sdtPr: XElement | null): XElement | null {
    if (!sdtPr) return null;
    const idEl = child(sdtPr, "w:id");
    const id = attr(idEl, "w:val");
    if (!idEl || id === undefined || !SDT_ID.test(id)) return sdtPr;
    if (!this.seenSdtIds.has(id)) {
      this.seenSdtIds.add(id);
      return sdtPr;
    }
    const fresh = String(this.freshSdtId());
    return { ...sdtPr, c: (sdtPr.c ?? []).map((k) => (typeof k !== "string" && k === idEl ? { ...k, a: { ...k.a, "w:val": fresh } } : k)) };
  }

  private freshSdtId(): number {
    let id = this.nextSdtId;
    while (this.usedSdtIds.has(String(id))) id++;
    this.nextSdtId = id + 1;
    this.usedSdtIds.add(String(id));
    return id;
  }
}

/** The w:id of every w:sdt inside `x`, in document order. */
function sdtIdsIn(x: XNode | undefined, out: string[] = []): string[] {
  if (!x || typeof x === "string") return out;
  if (x.n === "w:sdt") {
    const id = attr(child(child(x, "w:sdtPr"), "w:id"), "w:val");
    if (id !== undefined && SDT_ID.test(id)) out.push(id);
  }
  for (const c of x.c ?? []) sdtIdsIn(c, out);
  return out;
}

function writeBlocks(parent: PMNode, ctx: ExportContext): XElement[] {
  const out: XElement[] = [];
  parent.forEach((node) => out.push(writeBlock(node, ctx)));
  return out;
}

function writeBlock(node: PMNode, ctx: ExportContext): XElement {
  switch (node.type.name) {
    case "paragraph":
      return writeParagraph(node, ctx);
    case "table":
      return writeTable(node, ctx);
    case "opaque_block":
      // Its w:sdt ids count as users, but the verbatim content is not rewritten.
      ctx.useSdtIds(node.attrs.x as XElement);
      return node.attrs.x as XElement;
    case "sdt_block": {
      const kids: XElement[] = [];
      const sdtPr = ctx.sdtProperties(node.attrs.sdtPr as XElement | null);
      if (sdtPr) kids.push(sdtPr);
      if (node.attrs.sdtEndPr) kids.push(node.attrs.sdtEndPr as XElement);
      kids.push(el("w:sdtContent", null, writeBlocks(node, ctx)));
      return el("w:sdt", node.attrs.xa as Record<string, string> | null, kids);
    }
    default:
      throw new Error(`Cannot export block node ${node.type.name}`);
  }
}

// ---------------------------------------------------------------------------
// Paragraphs
// ---------------------------------------------------------------------------

/** Container marks, outermost first. Must match valid OOXML nesting. */
const CONTAINERS = ["field", "link", "insertion", "deletion"] as const;

interface Item {
  node: PMNode;
  marks: readonly Mark[];
}

export function writeParagraph(node: PMNode, ctx: ExportContext): XElement {
  const pPr = node.attrs.pPr as XElement[] | null;
  const kids: XNode[] = [];
  if (pPr) kids.push({ n: "w:pPr", ...(pPr.length ? { c: ctx.paragraphProps(pPr) } : {}) });
  const items: Item[] = [];
  node.forEach((c) => items.push({ node: c, marks: c.marks }));
  kids.push(...writeLevel(items, 0, ctx, false));
  return el("w:p", ctx.paragraphAttrs(node.attrs.xa as Record<string, string> | null), kids);
}
function markOf(item: Item, type: string): Mark | undefined {
  return item.marks.find((m) => m.type.name === type);
}

function sameMark(a: Mark | undefined, b: Mark | undefined): boolean {
  if (!a || !b) return a === b;
  return a.eq(b);
}

function writeLevel(items: Item[], level: number, ctx: ExportContext, deleted: boolean): XElement[] {
  if (level === CONTAINERS.length) return writeRuns(items, deleted, ctx);
  const type = CONTAINERS[level];
  const out: XElement[] = [];
  let i = 0;
  while (i < items.length) {
    const m = markOf(items[i], type);
    let j = i + 1;
    while (j < items.length && sameMark(markOf(items[j], type), m)) j++;
    const seg = items.slice(i, j);
    if (!m) out.push(...writeLevel(seg, level + 1, ctx, deleted));
    else out.push(el(containerName(m), containerAttrs(m, ctx), writeLevel(seg, level + 1, ctx, deleted || (type === "deletion" && m.attrs.n !== "w:moveFrom"))));
    i = j;
  }
  return out;
}

function containerName(m: Mark): string {
  switch (m.type.name) {
    case "field": return "w:fldSimple";
    case "link": return "w:hyperlink";
    default: return m.attrs.n as string;
  }
}

function containerAttrs(m: Mark, ctx: ExportContext): Record<string, string> | null {
  switch (m.type.name) {
    case "link": {
      const a = { ...((m.attrs.a as Record<string, string> | null) ?? {}) };
      const href = m.attrs.href as string | null;
      if (href) a["r:id"] = ctx.hyperlinkRel(href, a["r:id"]);
      else delete a["r:id"];
      return a;
    }
    case "insertion":
    case "deletion":
      return ctx.changeAttrs(m);
    default:
      return (m.attrs.a as Record<string, string> | null) ?? null;
  }
}

function isRunLevel(n: PMNode): boolean {
  return n.isText || n.type.name === "break" || (n.type.name === "opaque_inline" && !n.attrs.para);
}

function writeRuns(items: Item[], deleted: boolean, ctx: ExportContext): XElement[] {
  const out: XElement[] = [];
  let run: XElement | null = null;
  let runMark: Mark | undefined;
  for (const item of items) {
    const n = item.node;
    if (!n.isText && n.type.name !== "break") ctx.useSdtIds(n.attrs.x as XElement);
    if (!isRunLevel(n)) {
      run = null;
      out.push(n.attrs.x as XElement);
      continue;
    }
    const rm = markOf(item, "run");
    if (!run || !sameMark(rm, runMark)) {
      const rPr = rm ? ctx.runProps(rm.attrs.rPr as XElement[]) : [];
      run = el("w:r", null, rPr.length ? [el("w:rPr", null, rPr)] : []);
      runMark = rm;
      out.push(run);
    }
    run.c = run.c ?? [];
    run.c.push(...runContent(n, deleted));
  }
  return out;
}

function runContent(n: PMNode, deleted: boolean): XElement[] {
  if (!n.isText) {
    switch (n.type.name) {
      case "break": return [el("w:br", n.attrs.a as Record<string, string> | null)];
      default: return [n.attrs.x as XElement];
    }
  }
  // Text may contain tabs/newlines from paste; Word needs them as elements.
  const out: XElement[] = [];
  const tName = deleted ? "w:delText" : "w:t";
  for (const part of n.text!.split(/(\t|\n)/)) {
    if (part === "") continue;
    if (part === "\t") out.push(el("w:tab"));
    else if (part === "\n") out.push(el("w:br"));
    else out.push(el(tName, needsPreserve(part) ? { "xml:space": "preserve" } : null, [part]));
  }
  return out;
}

function needsPreserve(s: string): boolean {
  return /^\s|\s$|\s\s/.test(s);
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function writeTable(node: PMNode, ctx: ExportContext): XElement {
  const tblPr = node.attrs.tblPr as XElement[];
  const grid = (node.attrs.tblGrid as XElement | null) ?? defaultGrid(node);
  const rows: XElement[] = [];
  node.forEach((row) => {
    const kids: XElement[] = [];
    if (row.attrs.tblPrEx) kids.push(row.attrs.tblPrEx as XElement);
    const trPr = row.attrs.trPr as XElement[] | null;
    if (trPr) kids.push(el("w:trPr", null, trPr));
    row.forEach((cell) => {
      const tcPr = cell.attrs.tcPr as XElement[] | null;
      const blocks = writeBlocks(cell, ctx);
      // A cell must end with a paragraph (or a content control holding one); Word rejects a cell ending in a table.
      const last = blocks[blocks.length - 1];
      if (!last || last.n === "w:tbl") blocks.push(el("w:p"));
      kids.push(el("w:tc", cell.attrs.xa as Record<string, string> | null, [...(tcPr ? [el("w:tcPr", null, tcPr)] : []), ...blocks]));
    });
    rows.push(el("w:tr", row.attrs.xa as Record<string, string> | null, kids));
  });
  return el("w:tbl", node.attrs.xa as Record<string, string> | null, [el("w:tblPr", null, tblPr), grid, ...rows]);
}

function defaultGrid(table: PMNode): XElement {
  let cols = 0;
  table.firstChild?.forEach((cell) => {
    const span = parseInt(attr((cell.attrs.tcPr as XElement[] | null)?.find((p) => p.n === "w:gridSpan"), "w:val") ?? "1", 10);
    cols += span;
  });
  const w = Math.floor(9360 / Math.max(1, cols));
  return el("w:tblGrid", null, Array.from({ length: cols }, () => el("w:gridCol", { "w:w": String(w) })));
}

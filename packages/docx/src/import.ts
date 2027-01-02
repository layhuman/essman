/**
 * DOCX → essman document.
 *
 * Only the body of the main document part becomes ProseMirror content. Every
 * other part (styles, numbering, headers, footers, footnotes, comments, media,
 * settings...) stays in the package untouched, and so does the shell of
 * document.xml (root namespaces, background, final section properties).
 */
import { type Node as PMNode, type Mark } from "prosemirror-model";
import { type XElement, type XNode, OpcPackage, REL_TYPES, child, elements, isElement } from "@essman/ooxml";
import { schema, atom, lookUp } from "@essman/model";

export interface EssmanDocument {
  /** The editable content. */
  doc: PMNode;
  /** The OPC package: every part of the original file. */
  pkg: OpcPackage;
  /** Main document part name, normally `word/document.xml`. */
  mainPart: string;
}

export function importDocx(data: Uint8Array | ArrayBuffer): EssmanDocument {
  return fromPackage(OpcPackage.fromZip(data));
}

export function fromPackage(pkg: OpcPackage): EssmanDocument {
  const mainPart = pkg.mainDocumentPart();
  const xml = pkg.getXml(mainPart);
  if (!xml) throw new Error(`Missing main document part ${mainPart}`);
  const body = child(xml.root, "w:body");
  const hyperlinks = new Map<string, string>();
  for (const r of pkg.getRelationships(mainPart)) {
    if (r.type === REL_TYPES.hyperlink) hyperlinks.set(r.id, r.target);
  }
  const ctx: ImportContext = { hyperlinks, sdtBlocks: true };
  const last = lastElement(body);
  // The body's trailing w:sectPr stays in the package shell.
  const kids = elements(body).filter((e) => !(e === last && e.n === "w:sectPr"));
  const blocks = convertBlocks(kids, ctx);
  if (blocks.length === 0) blocks.push(schema.nodes.paragraph.create());
  return { doc: schema.nodes.doc.create(null, blocks), pkg, mainPart };
}

export interface ImportContext {
  hyperlinks: Map<string, string>;
  /** Convert block-level content controls to editable `sdt_block` nodes (otherwise they stay opaque). */
  sdtBlocks?: boolean;
}

/**
 * A story part (header or footer) as an editable document, losslessly:
 * write it back with `writeStory`. Block-level content controls become
 * `sdt_block` nodes.
 */
export function readStory(pkg: OpcPackage, part: string): PMNode {
  const xml = pkg.getXml(part);
  const hyperlinks = new Map<string, string>();
  for (const r of pkg.getRelationships(part)) if (r.type === REL_TYPES.hyperlink) hyperlinks.set(r.id, r.target);
  const blocks = xml ? convertBlocks(elements(xml.root), { hyperlinks, sdtBlocks: true }) : [];
  if (blocks.length === 0) blocks.push(schema.nodes.paragraph.create());
  return schema.nodes.doc.create(null, blocks);
}

/**
 * Convert the block content of any story part (header, footer, footnote...)
 * for display. Block-level content controls and custom XML wrappers are
 * unwrapped (Word's "Page X of Y" gallery puts page numbers in nested
 * content controls), so this is not for round-tripping: the part's own XML
 * is what gets saved.
 */
export function convertPartBlocks(pkg: OpcPackage, part: string): PMNode[] {
  const xml = pkg.getXml(part);
  if (!xml) return [];
  const hyperlinks = new Map<string, string>();
  for (const r of pkg.getRelationships(part)) if (r.type === REL_TYPES.hyperlink) hyperlinks.set(r.id, r.target);
  return convertBlocks(unwrapBlockContainers(elements(xml.root)), { hyperlinks });
}

/**
 * Convert one note of a footnotes/endnotes part for display: the w:footnote
 * (or w:endnote) with the given id, or with the given w:type ("separator",
 * "continuationSeparator"). Null when there is no such note.
 */
export function convertNoteBlocks(pkg: OpcPackage, part: string, which: { id: string } | { type: string }): PMNode[] | null {
  const xml = pkg.getXml(part);
  if (!xml) return null;
  const note = elements(xml.root).find((n) =>
    "id" in which ? n.a?.["w:id"] === which.id && !n.a?.["w:type"]?.toLowerCase().includes("separator") : n.a?.["w:type"] === which.type,
  );
  if (!note) return null;
  const hyperlinks = new Map<string, string>();
  for (const r of pkg.getRelationships(part)) if (r.type === REL_TYPES.hyperlink) hyperlinks.set(r.id, r.target);
  return convertBlocks(unwrapBlockContainers(elements(note)), { hyperlinks });
}

/** Replace w:sdt (by its w:sdtContent) and w:customXml block wrappers with their content. */
function unwrapBlockContainers(els: XElement[]): XElement[] {
  return els.flatMap((e) => {
    if (e.n === "w:sdt") return unwrapBlockContainers(elements(child(e, "w:sdtContent")));
    if (e.n === "w:customXml") return unwrapBlockContainers(elements(e).filter((c) => c.n !== "w:customXmlPr"));
    return [e];
  });
}

function lastElement(el: XElement | undefined): XElement | undefined {
  const all = elements(el);
  return all[all.length - 1];
}

export function convertBlocks(els: XElement[], ctx: ImportContext): PMNode[] {
  const out: PMNode[] = [];
  for (const e of els) {
    if (e.n === "w:p") out.push(convertParagraph(e, ctx));
    else if (e.n === "w:tbl") out.push(convertTable(e, ctx));
    else if (e.n === "w:sdt" && ctx.sdtBlocks) out.push(convertSdtBlock(e, ctx));
    else out.push(schema.nodes.opaque_block.create({ x: e }));
  }
  return out;
}

/** A block-level w:sdt: editable when it is properties plus block content. */
function convertSdtBlock(sdt: XElement, ctx: ImportContext): PMNode {
  const kids = elements(sdt);
  const content = child(sdt, "w:sdtContent");
  const known = kids.every((k) => k.n === "w:sdtPr" || k.n === "w:sdtEndPr" || k.n === "w:sdtContent");
  const blocks = content ? convertBlocks(elements(content), ctx) : [];
  if (!known || !blocks.length || hasText(content!)) return schema.nodes.opaque_block.create({ x: sdt });
  return schema.nodes.sdt_block.create({ sdtPr: child(sdt, "w:sdtPr") ?? null, sdtEndPr: child(sdt, "w:sdtEndPr") ?? null, xa: sdt.a ?? null }, blocks);
}

/** Whether an element has non-whitespace text directly inside it. */
function hasText(e: XElement): boolean {
  return (e.c ?? []).some((c) => typeof c === "string" && c.trim() !== "");
}

// ---------------------------------------------------------------------------
// Paragraphs
// ---------------------------------------------------------------------------

/** Elements dropped on import: pure layout/proofing caches Word regenerates. */
const DROPPED = new Set(["w:proofErr", "w:lastRenderedPageBreak"]);

const CONTAINER_MARKS: Record<string, (e: XElement, ctx: ImportContext) => Mark> = {
  "w:hyperlink": (e, ctx) => schema.marks.link.create({ a: e.a ?? null, href: (e.a?.["r:id"] && ctx.hyperlinks.get(e.a["r:id"])) || null }),
  "w:ins": (e) => schema.marks.insertion.create({ n: e.n, a: e.a ?? null }),
  "w:moveTo": (e) => schema.marks.insertion.create({ n: e.n, a: e.a ?? null }),
  "w:del": (e) => schema.marks.deletion.create({ n: e.n, a: e.a ?? null }),
  "w:moveFrom": (e) => schema.marks.deletion.create({ n: e.n, a: e.a ?? null }),
  "w:fldSimple": (e) => schema.marks.field.create({ a: e.a ?? null }),
};

export function convertParagraph(p: XElement, ctx: ImportContext): PMNode {
  const pPrEl = child(p, "w:pPr");
  const inline: PMNode[] = [];
  walkParagraphContent(p.c ?? [], [], ctx, inline);
  return schema.nodes.paragraph.create(
    { pPr: pPrEl ? elements(pPrEl) : null, xa: p.a ?? null },
    mergeText(inline),
  );
}

function walkParagraphContent(children: XNode[], marks: readonly Mark[], ctx: ImportContext, out: PMNode[]): void {
  for (const c of children) {
    if (!isElement(c)) continue;
    if (c.n === "w:pPr" || DROPPED.has(c.n)) continue;
    if (c.n === "w:r") {
      convertRun(c, marks, out);
      continue;
    }
    const container = lookUp(CONTAINER_MARKS, c.n);
    // A fldSimple/hyperlink that contains anything but runs and tracked runs stays opaque.
    if (container && containsOnlyEditable(c)) {
      const m = container(c, ctx);
      walkParagraphContent(c.c ?? [], m.addToSet(marks), ctx, out);
      continue;
    }
    out.push(atom("opaque_inline", { x: c, para: true }, marks));
  }
}

const EDITABLE_INLINE = new Set(["w:r", "w:hyperlink", "w:ins", "w:del", "w:moveTo", "w:moveFrom", "w:fldSimple", "w:proofErr", "w:bookmarkStart", "w:bookmarkEnd", "w:commentRangeStart", "w:commentRangeEnd", "w:permStart", "w:permEnd"]);

function containsOnlyEditable(e: XElement): boolean {
  // w:fldSimple may carry w:fldData, hyperlinks never carry non-content children.
  return elements(e).every((k) => EDITABLE_INLINE.has(k.n) || DROPPED.has(k.n));
}

function convertRun(r: XElement, containerMarks: readonly Mark[], out: PMNode[]): void {
  const rPr = elements(child(r, "w:rPr"));
  const marks = rPr.length ? schema.marks.run.create({ rPr }).addToSet(containerMarks) : containerMarks;
  for (const c of r.c ?? []) {
    if (!isElement(c)) continue;
    switch (c.n) {
      case "w:rPr":
        break;
      case "w:t":
      case "w:delText": {
        const text = (c.c ?? []).filter((x): x is string => typeof x === "string").join("");
        if (text) out.push(schema.text(text, marks));
        break;
      }
      case "w:tab":
        out.push(schema.text("\t", marks));
        break;
      case "w:br":
        if (!c.a) out.push(schema.text("\n", marks));
        else out.push(atom("break", { a: c.a }, marks));
        break;
      default:
        if (DROPPED.has(c.n)) break;
        out.push(atom("opaque_inline", { x: c, para: false }, marks));
    }
  }
}

function mergeText(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (last && last.isText && n.isText && last.sameMarkup(n)) {
      out[out.length - 1] = schema.text(last.text! + n.text!, last.marks);
    } else out.push(n);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export function convertTable(tbl: XElement, ctx: ImportContext): PMNode {
  const opaque = () => schema.nodes.opaque_block.create({ x: tbl });
  const rows: PMNode[] = [];
  for (const e of elements(tbl)) {
    if (e.n === "w:tblPr" || e.n === "w:tblGrid") continue;
    if (e.n !== "w:tr") return opaque();
    const cells: PMNode[] = [];
    for (const c of elements(e)) {
      if (c.n === "w:tblPrEx" || c.n === "w:trPr") continue;
      if (c.n !== "w:tc") return opaque();
      const blocks = convertBlocks(elements(c).filter((k) => k.n !== "w:tcPr"), ctx);
      if (blocks.length === 0) blocks.push(schema.nodes.paragraph.create());
      const tcPr = child(c, "w:tcPr");
      cells.push(schema.nodes.table_cell.create({ tcPr: tcPr ? elements(tcPr) : null, xa: c.a ?? null }, blocks));
    }
    if (cells.length === 0) return opaque();
    const trPr = child(e, "w:trPr");
    rows.push(
      schema.nodes.table_row.create(
        { trPr: trPr ? elements(trPr) : null, tblPrEx: child(e, "w:tblPrEx") ?? null, xa: e.a ?? null },
        cells,
      ),
    );
  }
  if (rows.length === 0) return opaque();
  return schema.nodes.table.create(
    { tblPr: elements(child(tbl, "w:tblPr")), tblGrid: child(tbl, "w:tblGrid") ?? null, xa: tbl.a ?? null },
    rows,
  );
}

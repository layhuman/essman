/**
 * Footnote and endnote numbering, as Word does it: notes are numbered in
 * the order their references appear, in the format and from the start value
 * of w:footnotePr / w:endnotePr, restarting at each section when asked to.
 * (Restarting on each page needs pagination and is not done yet: such notes
 * are numbered continuously.)
 */
import type { Node as PMNode } from "prosemirror-model";
import { formatNumber, getProp, type PropList, type XElement } from "@essman/ooxml";
import { noteReference, type NoteRef } from "@essman/model";
import type { DocumentContext, NotePr } from "@essman/docx";

export interface NoteLabels {
  /** Label shown for each footnote id ("" for custom marks). */
  footnotes: Map<string, string>;
  endnotes: Map<string, string>;
}

/** Word's "chicago" sequence: *, †, ‡, §, then doubled, tripled... */
const CHICAGO = ["*", "\u2020", "\u2021", "\u00a7"];

export function formatNoteNumber(n: number, numFmt: string): string {
  if (numFmt === "chicago") {
    const sym = CHICAGO[(n - 1) % CHICAGO.length];
    return sym.repeat(Math.floor((n - 1) / CHICAGO.length) + 1);
  }
  return formatNumber(n, numFmt);
}

export function noteLabels(doc: PMNode, ctx: DocumentContext): NoteLabels {
  const out: NoteLabels = { footnotes: new Map(), endnotes: new Map() };
  const counters = { footnote: ctx.footnotePr.numStart, endnote: ctx.endnotePr.numStart };
  const pr: Record<NoteRef["kind"], NotePr> = { footnote: ctx.footnotePr, endnote: ctx.endnotePr };
  const label = (x: XElement) => {
    const ref = noteReference(x);
    if (!ref) return;
    const map = ref.kind === "footnote" ? out.footnotes : out.endnotes;
    if (ref.custom) map.set(ref.id, "");
    else if (!map.has(ref.id)) map.set(ref.id, formatNoteNumber(counters[ref.kind]++, pr[ref.kind].numFmt));
  };
  doc.descendants((node) => {
    if (node.type.name !== "paragraph") return true;
    node.forEach((n) => {
      if (n.type.name === "opaque_inline") label(n.attrs.x as XElement);
    });
    // A paragraph-level sectPr ends a section after this paragraph.
    if (getProp(node.attrs.pPr as PropList | null, "w:sectPr")) {
      for (const kind of ["footnote", "endnote"] as const) if (pr[kind].numRestart === "eachSect") counters[kind] = pr[kind].numStart;
    }
    return false;
  });
  return out;
}

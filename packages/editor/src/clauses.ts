/**
 * Legal drafting tools (GH-16 / T4):
 *  - Clause outline, navigation, moving a clause together with its nested
 *    sub-clauses, and inserting a nested sub-clause.
 *  - Cross-references (`REF` fields, both `w:fldSimple` and complex `w:fldChar`
 *    fields): listing, inserting (creating an OOXML bookmark on the target if
 *    needed), refreshing stale results, and highlighting broken references.
 *  - Defined terms: detecting legal definitions and locating every usage.
 */
import { Plugin, PluginKey, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { Fragment, type Node as PMNode } from "prosemirror-model";
import {
  NumberingTracker, PPR_ORDER, type PropList, type XElement,
  attr, el, getProp, getPropVal, isElement, setProp,
} from "@essman/ooxml";
import { atom, schema } from "@essman/model";
import type { DocumentContext } from "@essman/docx";
import { effectivePPr, numIdOfStyle, paragraphNumPr, paragraphPPr } from "./format.js";
import { endsSectionOnly } from "./sections.js";
import { isContentLockedAt } from "./sdt.js";
import { bypassTrackChanges } from "./track-changes.js";
import { REFRESH_LAYOUT } from "./layout.js";

const BROKEN_REF_KEY = new PluginKey("essman-broken-refs");

export interface ClauseInfo {
  /** Paragraph start position in the ProseMirror document. */
  pos: number;
  /** Paragraph end position (`pos + node.nodeSize`). */
  end: number;
  /** Live rendered clause number (e.g. `"1."`, `"1.1"`, `"(a)"`), or `""` for unnumbered headings. */
  number: string;
  /** Nesting level (0-based `ilvl`, or heading outline level). */
  level: number;
  /** Trimmed paragraph text. */
  text: string;
  /** Existing non-internal bookmark name on this paragraph, if any. */
  bookmark?: string;
}

export interface CrossReference {
  /** Target bookmark name referenced by the `REF` field. */
  target: string;
  /** `"number"` when a numbering switch (`\r`, `\n`, `\w`) is present; otherwise `"text"`. */
  mode: "number" | "text";
  /** Start and end positions of the field's displayed result in the document. */
  from: number;
  to: number;
  /** Currently displayed text of the field. */
  text: string;
  /** Live resolved value from the bookmark target, or `null` when broken. */
  resolved: string | null;
  /** True when the target bookmark is missing. */
  broken: boolean;
  /** True when the target exists but displayed text differs from `resolved`. */
  stale: boolean;
}

export interface DefinedTerm {
  /** Defined term string (e.g. `"Confidential Information"`). */
  term: string;
  /** Document range of the definition's term occurrence. */
  defFrom: number;
  defTo: number;
  /** Every case-sensitive whole-word occurrence across the document (excluding the definition itself). */
  usages: { from: number; to: number }[];
}

// ---------------------------------------------------------------------------
// Bookmarks & clause numbering
// ---------------------------------------------------------------------------

interface BookmarkTarget {
  name: string;
  text: string;
  number: string;
  paraPos: number;
}

function paragraphHeadingLevel(p: PMNode, ctx: DocumentContext): number | null {
  const eff = effectivePPr(ctx, p);
  const out = getPropVal(eff, "w:outlineLvl");
  if (out !== undefined) {
    const n = parseInt(out, 10);
    if (Number.isFinite(n) && n >= 0 && n <= 8) return n;
  }
  const styleId = getPropVal(paragraphPPr(p), "w:pStyle") ?? "";
  const m = /^Heading([1-6])$/i.exec(styleId);
  return m ? parseInt(m[1]!, 10) - 1 : null;
}

function firstBookmarkIn(p: PMNode): string | undefined {
  let found: string | undefined;
  p.forEach((c) => {
    if (found || c.type.name !== "opaque_inline") return;
    const x = c.attrs.x as XElement | undefined;
    if (isElement(x) && x.n === "w:bookmarkStart") {
      const name = attr(x, "w:name");
      if (name && name !== "_GoBack") found = name;
    }
  });
  return found;
}

function maxBookmarkId(doc: PMNode): number {
  let max = 0;
  doc.descendants((node) => {
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (isElement(x) && (x.n === "w:bookmarkStart" || x.n === "w:bookmarkEnd")) {
      const id = parseInt(attr(x, "w:id") ?? "", 10);
      if (Number.isFinite(id)) max = Math.max(max, id);
    }
    return false;
  });
  return max;
}

function usedBookmarkNames(doc: PMNode): Set<string> {
  const names = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (isElement(x) && x.n === "w:bookmarkStart") {
      const name = attr(x, "w:name");
      if (name) names.add(name);
    }
    return false;
  });
  return names;
}

/** Walk the document once to collect live clause numbers and bookmark targets. */
function scanDocumentClausesAndBookmarks(doc: PMNode, ctx: DocumentContext): {
  clauses: ClauseInfo[];
  bookmarks: Map<string, BookmarkTarget>;
} {
  const tracker = new NumberingTracker(ctx.numbering, (s) => numIdOfStyle(ctx, s));
  const clauses: ClauseInfo[] = [];
  const bookmarks = new Map<string, BookmarkTarget>();
  const openStarts = new Map<string, { name: string; pos: number; paraPos: number; number: string }>();

  doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return true;
    const numPr = paragraphNumPr(ctx, node);
    let rendered = "";
    let level: number | null = null;
    const headingLvl = paragraphHeadingLevel(node, ctx);
    if (numPr && !endsSectionOnly(node)) {
      const label = tracker.next(numPr.numId, numPr.ilvl);
      if (label && (label.level.numFmt !== "bullet" || headingLvl !== null)) {
        rendered = label.text.trim();
        level = numPr.ilvl;
      }
    }
    if (level === null && headingLvl !== null) level = headingLvl;

    const text = node.textContent.trim();
    const bm = firstBookmarkIn(node);
    if (level !== null && (rendered || text)) {
      clauses.push({
        pos,
        end: pos + node.nodeSize,
        number: rendered,
        level,
        text,
        ...(bm ? { bookmark: bm } : {}),
      });
    }

    // Track bookmark start/end spans inside paragraphs (also spans across paragraphs).
    node.forEach((child, offset) => {
      if (child.type.name !== "opaque_inline") return;
      const x = child.attrs.x as XElement | undefined;
      if (!isElement(x)) return;
      const id = attr(x, "w:id");
      if (id === undefined) return;
      const abs = pos + 1 + offset;
      if (x.n === "w:bookmarkStart") {
        const name = attr(x, "w:name");
        if (name) openStarts.set(id, { name, pos: abs + child.nodeSize, paraPos: pos, number: rendered });
      } else if (x.n === "w:bookmarkEnd") {
        const st = openStarts.get(id);
        if (st) {
          openStarts.delete(id);
          const spanText = st.pos < abs ? doc.textBetween(st.pos, abs, " ").trim() : text;
          bookmarks.set(st.name, { name: st.name, text: spanText, number: st.number, paraPos: st.paraPos });
        }
      }
    });
    return false;
  });

  // Fallback for any unclosed bookmarkStart (e.g. malformed docx).
  for (const st of openStarts.values()) {
    if (bookmarks.has(st.name)) continue;
    const p = doc.nodeAt(st.paraPos);
    bookmarks.set(st.name, { name: st.name, text: p?.textContent.trim() ?? "", number: st.number, paraPos: st.paraPos });
  }

  return { clauses, bookmarks };
}

/** List every numbered clause and heading in `doc` with live rendered numbers. */
export function listClauses(doc: PMNode, ctx: DocumentContext): ClauseInfo[] {
  return scanDocumentClausesAndBookmarks(doc, ctx).clauses;
}

// ---------------------------------------------------------------------------
// Cross-references (`REF` fields)
// ---------------------------------------------------------------------------

function parseRefInstr(instr: string): { target: string; mode: "number" | "text" } | null {
  const m = /^\s*REF\s+"?([^\s"\\]+)"?(.*)$/i.exec(instr);
  if (!m) return null;
  const target = m[1]!;
  const rest = m[2] ?? "";
  const isNumber = /(?:^|\s)\\[rnw](?:\s|$)/i.test(rest);
  return { target, mode: isNumber ? "number" : "text" };
}

function resolveBookmarkValue(bm: BookmarkTarget | undefined, mode: "number" | "text"): string | null {
  if (!bm) return null;
  if (mode === "number") {
    const clean = bm.number.replace(/\.$/, "").trim();
    return clean || bm.text;
  }
  return bm.text;
}

/** List every simple (`w:fldSimple`) and complex (`w:fldChar`) `REF` cross-reference in `doc`. */
export function listCrossReferences(doc: PMNode, ctx: DocumentContext): CrossReference[] {
  const { bookmarks } = scanDocumentClausesAndBookmarks(doc, ctx);
  const out: CrossReference[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return true;

    // 1. Simple REF fields (`field` mark).
    let openSimple: { instr: string; from: number; to: number; text: string } | null = null;
    const flushSimple = () => {
      if (!openSimple) return;
      const parsed = parseRefInstr(openSimple.instr);
      if (parsed) {
        const resolved = resolveBookmarkValue(bookmarks.get(parsed.target), parsed.mode);
        out.push({
          target: parsed.target,
          mode: parsed.mode,
          from: openSimple.from,
          to: openSimple.to,
          text: openSimple.text,
          resolved,
          broken: resolved === null,
          stale: resolved !== null && resolved !== openSimple.text,
        });
      }
      openSimple = null;
    };

    // 2. Complex REF fields (`w:fldChar begin` .. `w:instrText` .. `separate` .. `end`).
    interface ComplexAcc {
      depth: number;
      phase: "instr" | "result";
      instr: string;
      resFrom: number | null;
      resTo: number | null;
      resText: string;
    }
    let complex: ComplexAcc | null = null;

    let offset = pos + 1;
    node.forEach((child) => {
      const start = offset;
      const end = offset + child.nodeSize;
      offset = end;

      // Simple field tracking.
      const fm = child.marks.find((m) => m.type.name === "field");
      const rawA = fm?.attrs.a;
      const instr = rawA && typeof rawA === "object" && !Array.isArray(rawA) && Object.hasOwn(rawA, "w:instr") && typeof (rawA as Record<string, unknown>)["w:instr"] === "string"
        ? ((rawA as Record<string, unknown>)["w:instr"] as string)
        : undefined;
      if (fm && instr) {
        const txt = child.isText ? child.text! : "";
        if (openSimple && openSimple.to === start && openSimple.instr === instr) {
          openSimple.to = end;
          openSimple.text += txt;
        } else {
          flushSimple();
          openSimple = { instr, from: start, to: end, text: txt };
        }
      } else {
        flushSimple();
      }

      // Complex field tracking.
      const rawX = child.type.name === "opaque_inline" ? (child.attrs.x as XElement | undefined) : undefined;
      const x = isElement(rawX) ? rawX : undefined;
      if (x?.n === "w:fldChar") {
        const ftype = attr(x, "w:fldCharType");
        if (ftype === "begin") {
          if (!complex) complex = { depth: 1, phase: "instr", instr: "", resFrom: null, resTo: null, resText: "" };
          else complex.depth++;
        } else if (ftype === "separate" && complex && complex.depth === 1) {
          complex.phase = "result";
          complex.resFrom = end;
          complex.resTo = end;
        } else if (ftype === "end" && complex) {
          complex.depth--;
          if (complex.depth === 0) {
            const parsed = parseRefInstr(complex.instr);
            if (parsed && complex.resFrom !== null && complex.resTo !== null) {
              const resolved = resolveBookmarkValue(bookmarks.get(parsed.target), parsed.mode);
              out.push({
                target: parsed.target,
                mode: parsed.mode,
                from: complex.resFrom,
                to: complex.resTo,
                text: complex.resText,
                resolved,
                broken: resolved === null,
                stale: resolved !== null && resolved !== complex.resText,
              });
            }
            complex = null;
          }
        }
      } else if (complex && complex.depth === 1) {
        if (complex.phase === "instr" && x?.n === "w:instrText") {
          complex.instr += (Array.isArray(x.c) ? x.c : []).filter((c): c is string => typeof c === "string").join("");
        } else if (complex.phase === "result") {
          if (complex.resFrom === null) complex.resFrom = start;
          complex.resTo = end;
          if (child.isText) complex.resText += child.text!;
        }
      }
    });
    flushSimple();
    return false;
  });

  out.sort((a, b) => a.from - b.from);
  return out;
}

/** Rewrite every stale unlocked `REF` field result in `tr` to its live bookmark value. Returns the number updated. */
export function applyCrossReferenceUpdates(tr: Transaction, ctx: DocumentContext): number {
  const refs = listCrossReferences(tr.doc, ctx)
    .filter((r) => r.stale && r.resolved !== null && !isContentLockedAt(tr.doc, r.from))
    .sort((a, b) => b.from - a.from);
  let count = 0;
  for (const r of refs) {
    // Preserve any non-text opaque inline anchors (e.g. bookmarks, comments) inside the result range.
    const keptAtoms: PMNode[] = [];
    let hasFieldMark = false;
    let firstTextMarks: readonly import("prosemirror-model").Mark[] | null = null;
    if (r.from < r.to) {
      tr.doc.nodesBetween(r.from, r.to, (node) => {
        if (!node.isInline) return true;
        if (node.marks.some((m) => m.type.name === "field")) hasFieldMark = true;
        if (node.isText && !firstTextMarks) firstTextMarks = node.marks;
        else if (!node.isText) keptAtoms.push(node);
        return false;
      });
    }
    // Never delete a w:fldSimple mark when its target paragraph became empty.
    if (!r.resolved && hasFieldMark) continue;
    const $f = tr.doc.resolve(r.from);
    const sampleMarks = firstTextMarks ?? (r.from < r.to ? ($f.nodeAfter?.marks ?? []) : ($f.nodeBefore?.marks ?? []).filter((m) => m.type.name === "run"));
    const replacement: PMNode[] = [];
    if (r.resolved) replacement.push(schema.text(r.resolved, sampleMarks));
    replacement.push(...keptAtoms);
    if (replacement.length) tr.replaceWith(r.from, r.to, replacement);
    else if (r.from < r.to) tr.delete(r.from, r.to);
    count++;
  }
  return count;
}

/** Command: refresh all stale `REF` cross-references in a single undoable transaction. */
export function updateCrossReferences(ctx: DocumentContext): Command {
  return (state, dispatch) => {
    const tr = bypassTrackChanges(state.tr);
    if (!applyCrossReferenceUpdates(tr, ctx)) return false;
    if (dispatch) dispatch(tr.scrollIntoView());
    return true;
  };
}

/**
 * Command: insert a `w:fldSimple` `REF` cross-reference at the cursor pointing
 * to the paragraph at `targetPos` (creating a `_Ref_<id>` bookmark on that
 * paragraph if it does not already have one).
 */
export function insertCrossReference(ctx: DocumentContext, targetPos: number, mode: "number" | "text" = "number"): Command {
  return (state, dispatch) => {
    const target = state.doc.nodeAt(targetPos);
    if (!target || target.type.name !== "paragraph") return false;
    const { from, to } = state.selection;
    if (isContentLockedAt(state.doc, from) || isContentLockedAt(state.doc, to)) return false;
    const existingBm = firstBookmarkIn(target);
    if (!existingBm && isContentLockedAt(state.doc, targetPos)) return false;
    if (!dispatch) return true;

    const tr = bypassTrackChanges(state.tr);
    let bmName = existingBm;
    if (!bmName) {
      const bmId = maxBookmarkId(state.doc) + 1;
      const used = usedBookmarkNames(state.doc);
      let candidate = `_Ref_${bmId}`;
      let suffix = 1;
      while (used.has(candidate)) candidate = `_Ref_${bmId}_${suffix++}`;
      bmName = candidate;
      const startAtom = atom("opaque_inline", { x: el("w:bookmarkStart", { "w:id": String(bmId), "w:name": bmName }), para: true }, []);
      const endAtom = atom("opaque_inline", { x: el("w:bookmarkEnd", { "w:id": String(bmId) }), para: true }, []);
      // Insert end before start so targetPos + 1 does not shift.
      tr.insert(targetPos + target.nodeSize - 1, endAtom);
      tr.insert(targetPos + 1, startAtom);
    }

    const { bookmarks } = scanDocumentClausesAndBookmarks(tr.doc, ctx);
    const display = resolveBookmarkValue(bookmarks.get(bmName), mode) ?? target.textContent.trim();
    const instr = mode === "number" ? ` REF ${bmName} \\r \\h ` : ` REF ${bmName} \\h `;
    const fieldMark = schema.marks.field.create({ a: { "w:instr": instr } });
    const insFrom = tr.mapping.map(from, 1);
    const insTo = from === to ? insFrom : Math.max(insFrom, tr.mapping.map(to, -1));
    const baseMarks = (state.storedMarks ?? state.selection.$from.marks()).filter((m) => m.type.name === "run");
    tr.replaceWith(insFrom, insTo, schema.text(display || bmName, fieldMark.addToSet(baseMarks)));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

// ---------------------------------------------------------------------------
// Clause tools (move clause + sub-clauses, insert sub-clause)
// ---------------------------------------------------------------------------

interface ChildSpan {
  index: number;
  pos: number;
  end: number;
  clause?: ClauseInfo;
}

/**
 * Move the clause at `clausePos` together with all immediately following
 * nested sub-clauses (higher `level`) up before its previous sibling clause or
 * down past its next sibling clause, refreshing cross-references in the same
 * undo step.
 */
export function moveClause(ctx: DocumentContext, clausePos: number, direction: "up" | "down"): Command {
  return (state, dispatch) => {
    const clauses = listClauses(state.doc, ctx);
    const byPos = new Map(clauses.map((c) => [c.pos, c]));
    const target = byPos.get(clausePos);
    if (!target) return false;
    const $pos = state.doc.resolve(clausePos);
    const parent = $pos.parent;
    const parentStart = $pos.depth === 0 ? 0 : $pos.start($pos.depth);
    if (isContentLockedAt(state.doc, clausePos)) return false;

    // Map every direct child of `parent` to its position and optional ClauseInfo.
    const children: ChildSpan[] = [];
    let p = parentStart;
    for (let i = 0; i < parent.childCount; i++) {
      const ch = parent.child(i);
      children.push({ index: i, pos: p, end: p + ch.nodeSize, clause: byPos.get(p) });
      p += ch.nodeSize;
    }

    const startIdx = children.findIndex((c) => c.pos === clausePos);
    if (startIdx < 0) return false;

    // Group the target clause with its immediately following sub-clauses (level > target.level).
    const groupEndOf = (idx: number, lvl: number): number => {
      let endIdx = idx;
      for (let k = idx + 1; k < children.length; k++) {
        const cl = children[k]!.clause;
        if (!cl) break;
        if (cl.level <= lvl) break;
        endIdx = k;
      }
      return endIdx;
    };

    const endIdx = groupEndOf(startIdx, target.level);

    // Find the adjacent sibling clause at the exact same level without crossing a parent clause.
    let swapStart = -1;
    let swapEnd = -1;
    if (direction === "up") {
      for (let k = startIdx - 1; k >= 0; k--) {
        const cl = children[k]!.clause;
        if (!cl) break;
        if (cl.level < target.level) break;
        if (cl.level === target.level) {
          swapStart = k;
          swapEnd = groupEndOf(k, cl.level);
          break;
        }
      }
    } else {
      const nextIdx = endIdx + 1;
      if (nextIdx < children.length) {
        const cl = children[nextIdx]!.clause;
        if (cl && cl.level === target.level) {
          swapStart = nextIdx;
          swapEnd = groupEndOf(nextIdx, cl.level);
        }
      }
    }
    if (swapStart < 0) return false;

    const firstStart = Math.min(startIdx, swapStart);
    const secondEnd = Math.max(endIdx, swapEnd);
    const rangeFrom = children[firstStart]!.pos;
    const rangeTo = children[secondEnd]!.end;
    if (isContentLockedAt(state.doc, rangeFrom) || isContentLockedAt(state.doc, rangeTo - 1)) return false;

    // Never move a clause across a paragraph-level section break (w:sectPr).
    for (let i = firstStart; i <= secondEnd; i++) {
      const ch = parent.child(i);
      if (ch.type.name === "paragraph" && getProp(ch.attrs.pPr as PropList | null, "w:sectPr")) return false;
    }

    if (!dispatch) return true;

    const targetNodes: PMNode[] = [];
    for (let i = startIdx; i <= endIdx; i++) targetNodes.push(parent.child(i));
    const swapNodes: PMNode[] = [];
    for (let i = swapStart; i <= swapEnd; i++) swapNodes.push(parent.child(i));

    const reordered = direction === "up" ? [...targetNodes, ...swapNodes] : [...swapNodes, ...targetNodes];
    const tr = bypassTrackChanges(state.tr.replaceWith(rangeFrom, rangeTo, Fragment.fromArray(reordered)));
    const newTargetPos = direction === "up"
      ? rangeFrom
      : rangeFrom + swapNodes.reduce((sum, n) => sum + n.nodeSize, 0);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(newTargetPos + 1, tr.doc.content.size))));
    // Refresh any cross-references affected by the renumbering.
    applyCrossReferenceUpdates(tr, ctx);
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Insert a new numbered sub-clause (one level deeper, capped at 8) right after the current clause. */
export function insertSubClause(ctx: DocumentContext): Command {
  return (state, dispatch) => {
    const { $from } = state.selection;
    if ($from.parent.type.name !== "paragraph") return false;
    const para = $from.parent;
    const paraPos = $from.before($from.depth);
    const numPr = paragraphNumPr(ctx, para);
    if (!numPr || isContentLockedAt(state.doc, paraPos)) return false;
    if (!dispatch) return true;

    const nextLevel = Math.min(8, numPr.ilvl + 1);
    const numEl = el("w:numPr", null, [
      el("w:ilvl", { "w:val": String(nextLevel) }),
      el("w:numId", { "w:val": numPr.numId }),
    ]);
    const pPr = setProp([], numEl, PPR_ORDER);
    const newPara = schema.nodes.paragraph.create({ pPr });
    const insertAt = paraPos + para.nodeSize;
    const tr = state.tr.insert(insertAt, newPara);
    tr.setSelection(TextSelection.create(tr.doc, insertAt + 1));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

// ---------------------------------------------------------------------------
// Defined terms
// ---------------------------------------------------------------------------

const VERB_DEF_RE = /[“"]([^”"\n]{2,60})[”"]\s+(?:means|shall\s+mean|refers\s+to|has\s+the\s+meaning)\b/g;
const PAREN_DEF_RE = /\(\s*(?:(?:each|collectively),?\s+)?(?:hereinafter(?:\s+referred\s+to\s+as)?\s+)?(?:(?:the|a|an)\s+)?[“"]([^”"\n]{2,60})[”"]\s*\)/gi;

const ZERO_WIDTH_ATOMS = new Set([
  "w:bookmarkStart", "w:bookmarkEnd", "w:commentRangeStart", "w:commentRangeEnd",
  "w:commentReference", "w:permStart", "w:permEnd", "w:fldChar", "w:instrText",
]);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface ParaTextMap {
  text: string;
  /** Document position for each UTF-16 code unit in `text`. */
  positions: number[];
}

function paragraphTextMap(p: PMNode, paraPos: number): ParaTextMap {
  let text = "";
  const positions: number[] = [];
  let offset = paraPos + 1;
  p.forEach((child) => {
    if (child.isText) {
      const t = child.text!;
      for (let i = 0; i < t.length; i++) positions.push(offset + i);
      text += t;
    } else if (child.type.name === "opaque_inline" && isElement(child.attrs.x as XElement | undefined) && ZERO_WIDTH_ATOMS.has((child.attrs.x as XElement).n)) {
      // Zero-width markers (comments, bookmarks, field delimiters) do not break words.
    } else {
      positions.push(offset);
      text += "\uFFFC";
    }
    offset += child.nodeSize;
  });
  return { text, positions };
}

/** Detect defined terms in `doc` and locate every case-sensitive whole-word usage. */
export function listDefinedTerms(doc: PMNode): DefinedTerm[] {
  const maps: ParaTextMap[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "paragraph") {
      maps.push(paragraphTextMap(node, pos));
      return false;
    }
    return true;
  });

  const defs = new Map<string, { defFrom: number; defTo: number }>();
  for (const pm of maps) {
    const record = (re: RegExp) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(pm.text)) !== null) {
        const rawCap = m[1]!;
        const term = rawCap.trim();
        if (!term || defs.has(term)) continue;
        const quoteIdx = m[0].search(/[“"]/);
        const leadWs = rawCap.length - rawCap.trimStart().length;
        const startIdx = m.index + (quoteIdx >= 0 ? quoteIdx + 1 : 0) + leadWs;
        const endIdx = startIdx + term.length - 1;
        const defFrom = pm.positions[startIdx];
        const defTo = (pm.positions[endIdx] ?? defFrom) + 1;
        if (defFrom !== undefined) defs.set(term, { defFrom, defTo });
      }
    };
    record(VERB_DEF_RE);
    record(PAREN_DEF_RE);
  }

  const out: DefinedTerm[] = [];
  for (const [term, { defFrom, defTo }] of defs) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(term)}(?![A-Za-z0-9_])`, "g");
    const usages: { from: number; to: number }[] = [];
    for (const pm of maps) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(pm.text)) !== null) {
        const from = pm.positions[m.index];
        const to = (pm.positions[m.index + term.length - 1] ?? from) + 1;
        if (from === undefined) continue;
        if (from === defFrom && to === defTo) continue;
        usages.push({ from, to });
      }
    }
    out.push({ term, defFrom, defTo, usages });
  }

  return out;
}

/** Zero-layout-impact decoration highlighting broken `REF` cross-references. */
export function brokenRefPlugin(getContext: () => DocumentContext): Plugin<DecorationSet> {
  const compute = (doc: PMNode) => {
    const broken = listCrossReferences(doc, getContext()).filter((r) => r.broken && r.from < r.to);
    if (!broken.length) return DecorationSet.empty;
    return DecorationSet.create(
      doc,
      broken.map((r) =>
        Decoration.inline(r.from, r.to, {
          class: "essman-broken-ref",
          title: `Broken cross-reference: bookmark "${r.target}" not found`,
        }),
      ),
    );
  };
  return new Plugin<DecorationSet>({
    key: BROKEN_REF_KEY,
    state: {
      init: (_, state) => compute(state.doc),
      apply(tr, prev, _old, next) {
        if (!tr.docChanged && !tr.getMeta(REFRESH_LAYOUT)) return prev;
        return compute(next.doc);
      },
    },
    props: {
      decorations(state: EditorState) {
        return BROKEN_REF_KEY.getState(state);
      },
    },
  });
}

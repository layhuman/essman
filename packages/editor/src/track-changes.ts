/**
 * Tracked changes (OOXML revisions): recording edits while tracking is on,
 * listing changes, navigating between them, and accepting or rejecting them.
 *
 * Representation stays 100% OOXML-shaped (ADR-0001) and plain-JSON Yjs-safe:
 *  - Inline insertions / deletions use the existing `insertion` (w:ins /
 *    w:moveTo) and `deletion` (w:del / w:moveFrom) marks.
 *  - Run formatting revisions store the previous properties in `w:rPrChange`
 *    inside `run.attrs.rPr` (at its RPR_ORDER slot).
 *  - Paragraph formatting revisions store the previous properties in
 *    `w:pPrChange` inside `paragraph.attrs.pPr` (at its PPR_ORDER slot).
 *  - Paragraph-break insertions and deletions live in `w:pPr/w:rPr/w:ins` and
 *    `w:pPr/w:rPr/w:del`, matching WordprocessingML §17.13.5.
 */
import { Plugin, PluginKey, Selection, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { Fragment, Slice, type Mark, type Node as PMNode } from "prosemirror-model";
import {
  AddMarkStep, AddNodeMarkStep, AttrStep, Mapping, RemoveMarkStep, RemoveNodeMarkStep,
  ReplaceAroundStep, ReplaceStep, StepMap, type Step,
} from "prosemirror-transform";
import { ySyncPluginKey, yUndoPluginKey } from "y-prosemirror";
import {
  type PropList, type XElement, type XNode, PPR_ORDER, RPR_ORDER,
  attr, child, el, elements, getProp, isElement, propsEqual, removeProp, setProp, xmlEqual,
} from "@essman/ooxml";
import { ATOM_MARKS_ATTR, hasAtomMarks, marksToJSON, schema } from "@essman/model";
import { isContentLockedAt } from "./sdt.js";

const BYPASS_KEY = new PluginKey("essman-track-bypass");
const PLUGIN_KEY = new PluginKey<{ activeId: string | null }>("essman-track-changes");

/** Mark a transaction as not being a tracked user edit (accept/reject, load, undo/redo). */
export function bypassTrackChanges(tr: Transaction): Transaction {
  return tr.setMeta(BYPASS_KEY, true);
}

/** True when a transaction should pass through untouched even while Track Changes is on. */
export function isTrackBypassed(tr: Transaction): boolean {
  return (
    !tr.docChanged ||
    tr.getMeta(BYPASS_KEY) === true ||
    tr.getMeta(ySyncPluginKey) !== undefined ||
    tr.getMeta(yUndoPluginKey) !== undefined ||
    tr.getMeta("history$") !== undefined
  );
}

export interface TrackOptions {
  /** Author name written to w:author. */
  author: string;
  /** Optional clock for deterministic timestamps in tests. */
  now?: () => Date;
}

export type TrackedChangeKind =
  | "insertion"
  | "deletion"
  | "format"
  | "paragraphFormat"
  | "paragraphBreak";

export interface TrackedChange {
  /** Stable handle within the current document snapshot. */
  id: string;
  /** OOXML w:id attribute when present. */
  revId?: string;
  kind: TrackedChangeKind;
  /** Original OOXML tag (w:ins, w:del, w:moveTo, w:moveFrom, w:rPrChange, w:pPrChange). */
  tag: string;
  author?: string;
  date?: string;
  /** Start position in the ProseMirror document. */
  from: number;
  /** End position in the ProseMirror document. */
  to: number;
  /** Short human-readable preview of the changed content. */
  text: string;
}

// ---------------------------------------------------------------------------
// Helpers: revision metadata, property lists, inline atom mark syncing
// ---------------------------------------------------------------------------

function formatDate(now?: () => Date): string {
  return (now ? now() : new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
}

const ALL_REV_TAGS = new Set([
  "w:ins", "w:del", "w:moveFrom", "w:moveTo",
  "w:rPrChange", "w:pPrChange", "w:tblPrChange", "w:trPrChange", "w:tcPrChange", "w:sectPrChange",
  "w:cellIns", "w:cellDel", "w:cellMerge",
]);

function strAttr(obj: unknown, key: string): string | undefined {
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || !Object.hasOwn(obj, key)) return undefined;
  const v = (obj as Record<string, unknown>)[key];
  return typeof v === "string" ? v : undefined;
}

function maxRevId(doc: PMNode): number {
  let max = 0;
  const note = (raw: string | undefined) => {
    const n = parseInt(raw ?? "", 10);
    if (Number.isFinite(n)) max = Math.max(max, n);
  };
  const scan = (x: XNode | undefined) => {
    if (!isElement(x)) return;
    if (ALL_REV_TAGS.has(x.n)) note(attr(x, "w:id"));
    if (Array.isArray(x.c)) for (const c of x.c) scan(c);
  };
  doc.descendants((node) => {
    for (const m of node.marks) {
      note(strAttr(m.attrs.a, "w:id"));
      if (m.type.name === "run" && Array.isArray(m.attrs.rPr)) {
        for (const p of m.attrs.rPr as PropList) scan(p);
      }
    }
    for (const listName of ["pPr", "tblPr", "trPr", "tcPr"] as const) {
      const list = node.attrs[listName];
      if (Array.isArray(list)) for (const p of list as XElement[]) scan(p);
    }
    for (const objName of ["x", "sdtPr"] as const) {
      const v = node.attrs[objName];
      if (isElement(v as XNode)) scan(v as XNode);
    }
    return true;
  });
  return max;
}

function isParaRevTag(n: string): boolean {
  return n === "w:ins" || n === "w:del" || n === "w:moveFrom" || n === "w:moveTo";
}

function markAuthor(m: Mark | undefined): string | undefined {
  return strAttr(m?.attrs.a, "w:author");
}

function isOwnInsertion(marks: readonly Mark[], author: string): boolean {
  const ins = marks.find((m) => m.type.name === "insertion");
  if (!ins || ins.attrs.n !== "w:ins") return false;
  return markAuthor(ins) === author;
}

function hasDeletion(marks: readonly Mark[]): boolean {
  return marks.some((m) => m.type.name === "deletion");
}

function withMarks(node: PMNode, marks: readonly Mark[]): PMNode {
  if (hasAtomMarks(node)) {
    return node.type.create({ ...node.attrs, [ATOM_MARKS_ATTR]: marksToJSON(marks) }, null, marks);
  }
  return node.mark(marks);
}

/** Strip `w:rPrChange` from any `run` mark in `marks` so newly inserted text never inherits prior formatting revisions. */
function stripRPrChange(marks: readonly Mark[]): readonly Mark[] {
  const run = marks.find((m) => m.type.name === "run");
  if (!run) return marks;
  const rPr = (run.attrs.rPr as PropList | null) ?? [];
  if (!getProp(rPr, "w:rPrChange")) return marks;
  const cleaned = removeProp(rPr, "w:rPrChange");
  const rest = schema.marks.run.removeFromSet(marks);
  return cleaned.length ? schema.marks.run.create({ rPr: cleaned }).addToSet(rest) : rest;
}

/** Add `insMark` (and strip any `deletion` mark or `w:rPrChange`) on every inline node inside `frag`. */
function markInsertedFragment(frag: Fragment, insMark: Mark): Fragment {
  const out: PMNode[] = [];
  frag.forEach((child) => {
    if (child.isInline) {
      let marks = stripRPrChange(schema.marks.deletion.removeFromSet(child.marks));
      marks = insMark.addToSet(marks);
      out.push(withMarks(child, marks));
    } else if (child.childCount > 0) {
      const attrs = child.type.name === "paragraph" ? cleanSplitParagraphAttrs(child.attrs) : child.attrs;
      out.push(child.type.create(attrs, markInsertedFragment(child.content, insMark), child.marks));
    } else {
      const attrs = child.type.name === "paragraph" ? cleanSplitParagraphAttrs(child.attrs) : child.attrs;
      out.push(child.type.create(attrs, null, child.marks));
    }
  });
  return Fragment.fromArray(out);
}

/** Strip carried-over paragraph-level revision markers when creating a fresh split paragraph. */
function cleanSplitParagraphAttrs(attrs: Record<string, unknown>): Record<string, unknown> {
  const pPr = attrs.pPr as PropList | null;
  if (!pPr) return attrs;
  let next = removeProp(pPr, "w:pPrChange");
  const rPr = getProp(next, "w:rPr");
  if (rPr) {
    const cleaned = elements(rPr).filter((c) => !isParaRevTag(c.n));
    next = cleaned.length ? setProp(next, el("w:rPr", rPr.a ?? null, cleaned), PPR_ORDER) : removeProp(next, "w:rPr");
  }
  return { ...attrs, pPr: next.length ? next : null };
}

/** Find an adjacent insertion/deletion mark by `author` touching `[from, to]` inside the same paragraph to coalesce typing/backspacing. */
function adjacentMark(doc: PMNode, from: number, to: number, kind: "insertion" | "deletion", author: string): Mark | null {
  const tag = kind === "insertion" ? "w:ins" : "w:del";
  const $f = doc.resolve(from);
  const $t = doc.resolve(to);
  if ($f.parent.type.name !== "paragraph") return null;
  const neighbors = [$f.nodeBefore, $f.nodeAfter, $t.nodeAfter];
  for (const neighbor of neighbors) {
    if (!neighbor) continue;
    const m = neighbor.marks.find((x) => x.type.name === kind);
    if (m && m.attrs.n === tag && markAuthor(m) === author) return m;
  }
  return null;
}

/** Read the paragraph-mark revision element (`w:pPr/w:rPr/(w:ins|w:del|w:moveFrom|w:moveTo)`). */
function paraBreakRevs(pPr: PropList | null | undefined): XElement[] {
  const rPr = getProp(pPr, "w:rPr");
  return rPr ? elements(rPr).filter((c) => isParaRevTag(c.n)) : [];
}

/** Set or replace a paragraph-mark revision (`w:ins` or `w:del`) inside `pPr/w:rPr`. */
function withParaBreakRev(pPr: PropList | null | undefined, tag: "w:ins" | "w:del", revAttrs: Record<string, string>): PropList {
  const base = pPr ?? [];
  const rPr = getProp(base, "w:rPr");
  const rKids = setProp(elements(rPr), el(tag, revAttrs), RPR_ORDER);
  return setProp(base, el("w:rPr", rPr?.a ?? null, rKids), PPR_ORDER);
}

/** Remove one paragraph-mark revision tag from `pPr/w:rPr`. */
function withoutParaBreakRev(pPr: PropList | null | undefined, tag: string): PropList | null {
  if (!pPr) return null;
  const rPr = getProp(pPr, "w:rPr");
  if (!rPr) return pPr;
  const rKids = elements(rPr).filter((c) => c.n !== tag);
  const next = rKids.length ? setProp(pPr, el("w:rPr", rPr.a ?? null, rKids), PPR_ORDER) : removeProp(pPr, "w:rPr");
  return next.length ? next : null;
}

/** Strip `w:sectPr` and `w:pPrChange` from a `pPr` list for storing inside `<w:pPrChange><w:pPr>`. */
function comparablePPr(pPr: PropList | null | undefined): PropList {
  if (!pPr) return [];
  const out: PropList = [];
  for (const p of pPr) {
    if (p.n === "w:pPrChange" || p.n === "w:sectPr") continue;
    if (p.n === "w:rPr") {
      const cleaned = elements(p).filter((c) => !isParaRevTag(c.n));
      if (cleaned.length) out.push(el("w:rPr", p.a ?? null, cleaned));
      continue;
    }
    out.push(p);
  }
  return out;
}

function comparableRPr(rPr: PropList | null | undefined): PropList {
  return removeProp(rPr, "w:rPrChange");
}

function runMarkOf(rPr: PropList): Mark | null {
  return rPr.length ? schema.marks.run.create({ rPr }) : null;
}

function setNodeRunMark(tr: Transaction, pos: number, node: PMNode, from: number, to: number, nextMark: Mark | null) {
  if (node.isText) {
    const s = Math.max(pos, from);
    const e = Math.min(pos + node.nodeSize, to);
    if (s >= e) return;
    if (nextMark) tr.addMark(s, e, nextMark);
    else tr.removeMark(s, e, schema.marks.run);
  } else {
    if (nextMark) tr.addNodeMark(pos, nextMark);
    else tr.removeNodeMark(pos, schema.marks.run);
  }
}

/** Apply a run-property change across `[from, to]` in `out`, recording `w:rPrChange` except on own insertions. */
function applyTrackedRunChange(
  out: Transaction,
  from: number,
  to: number,
  nextRawRPr: PropList | null,
  author: string,
  allocAttrs: () => Record<string, string>,
) {
  const targets: { node: PMNode; pos: number }[] = [];
  out.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline) return true;
    targets.push({ node, pos });
    return false;
  });
  const targetClean = comparableRPr(nextRawRPr);
  for (const { node, pos } of targets) {
    if (isOwnInsertion(node.marks, author) && !hasDeletion(node.marks)) {
      setNodeRunMark(out, pos, node, from, to, runMarkOf(targetClean));
      continue;
    }
    const curRun = node.marks.find((m) => m.type.name === "run");
    const curRPr = (curRun?.attrs.rPr as PropList | undefined) ?? [];
    const existing = getProp(curRPr, "w:rPrChange");
    const origRPr = existing ? elements(child(existing, "w:rPr")) : comparableRPr(curRPr);
    if (propsEqual(origRPr, targetClean)) {
      setNodeRunMark(out, pos, node, from, to, runMarkOf(targetClean));
      continue;
    }
    const rPrChange = el("w:rPrChange", allocAttrs(), [el("w:rPr", null, origRPr)]);
    const merged = setProp(targetClean, rPrChange, RPR_ORDER);
    setNodeRunMark(out, pos, node, from, to, runMarkOf(merged));
  }
}

/** Apply a paragraph-property update at `pos` in `out`, recording previous properties in `w:pPrChange`. */
function applyTrackedParagraphProps(
  out: Transaction,
  pos: number,
  nextAttrs: Record<string, unknown>,
  allocAttrs: () => Record<string, string>,
) {
  const cur = out.doc.nodeAt(pos);
  if (!cur || cur.type.name !== "paragraph") return;
  const curPPr = (cur.attrs.pPr as PropList | null) ?? [];
  const nextPPr = (nextAttrs.pPr as PropList | null) ?? [];
  const existing = getProp(curPPr, "w:pPrChange");
  const origPPr = existing ? elements(child(existing, "w:pPr")) : comparablePPr(curPPr);
  const nextClean = comparablePPr(nextPPr);
  let finalPPr = removeProp(nextPPr, "w:pPrChange");
  if (!propsEqual(origPPr, nextClean)) {
    const pPrChange = el("w:pPrChange", allocAttrs(), [el("w:pPr", null, origPPr)]);
    finalPPr = setProp(finalPPr, pPrChange, PPR_ORDER);
  }
  out.setNodeMarkup(pos, undefined, { ...nextAttrs, pPr: finalPPr.length ? finalPPr : null });
}

/**
 * Mark or delete inline content in `[from, to]` within a single paragraph.
 * Same-author insertions are deleted outright; already-deleted nodes are left
 * untouched; everything else gets `delMark`. Returns `{ from, to }` mapped to
 * the updated `out.doc`.
 */
function markOrDeleteInline(
  out: Transaction,
  from: number,
  to: number,
  author: string,
  delMarkFor: (from: number, to: number) => Mark,
): { from: number; to: number } {
  if (from >= to) return { from, to };
  const actions: { start: number; end: number; node: PMNode; op: "delete" | "del" }[] = [];
  out.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline) return true;
    const start = Math.max(pos, from);
    const end = Math.min(pos + node.nodeSize, to);
    if (start >= end) return false;
    if (hasDeletion(node.marks)) return false;
    if (isOwnInsertion(node.marks, author)) actions.push({ start, end, node, op: "delete" });
    else actions.push({ start, end, node, op: "del" });
    return false;
  });
  let endAfter = to;
  // Apply right-to-left so earlier positions stay valid.
  for (let i = actions.length - 1; i >= 0; i--) {
    const a = actions[i];
    if (a.op === "delete") {
      out.delete(a.start, a.end);
      endAfter -= a.end - a.start;
    } else {
      const m = delMarkFor(a.start, a.end);
      if (a.node.isText) out.addMark(a.start, a.end, m);
      else out.addNodeMark(a.start, m);
    }
  }
  return { from, to: endAfter };
}

/** Compute surviving `pPr` when joining `first` (whose own break revision is already stripped) with `next`. */
function mergeJoinedPPr(firstCleaned: PropList | null, nextPPr: PropList | null, adoptNext: boolean): PropList | null {
  if (adoptNext) return nextPPr;
  let target: PropList | null = firstCleaned;
  const nextSect = getProp(nextPPr, "w:sectPr");
  if (nextSect && !getProp(target, "w:sectPr")) target = setProp(target, nextSect, PPR_ORDER);
  const nextRevs = paraBreakRevs(nextPPr);
  if (nextRevs.length) {
    const rPr = getProp(target, "w:rPr");
    let rKids = elements(rPr);
    for (const rev of nextRevs) rKids = setProp(rKids, rev, RPR_ORDER);
    target = setProp(target, el("w:rPr", rPr?.a ?? null, rKids), PPR_ORDER);
  }
  return target && target.length ? target : null;
}

/**
 * Mark or delete an arbitrary range `[from, to]` that may cross paragraph
 * boundaries. Returns `{ from, to }` mapped to the updated `out.doc`.
 */
function markOrDeleteRange(
  out: Transaction,
  from: number,
  to: number,
  author: string,
  delMarkFor: (from: number, to: number) => Mark,
  allocAttrs: () => Record<string, string>,
): { from: number; to: number } {
  if (from >= to) return { from, to };
  const $f = out.doc.resolve(from);
  const $t = out.doc.resolve(to);

  // Fast path: within a single paragraph.
  if ($f.sameParent($t) && $f.parent.type.name === "paragraph") {
    return markOrDeleteInline(out, from, to, author, delMarkFor);
  }

  // Exact paragraph-boundary join (Backspace at start of P2 or Delete at end of P1).
  if (
    $f.parent.type.name === "paragraph" &&
    $t.parent.type.name === "paragraph" &&
    $f.parentOffset === $f.parent.content.size &&
    $t.parentOffset === 0 &&
    $f.depth === $t.depth &&
    $f.node($f.depth - 1) === $t.node($t.depth - 1) &&
    $f.index($f.depth - 1) + 1 === $t.index($t.depth - 1)
  ) {
    const p1Pos = $f.before($f.depth);
    const p1 = $f.parent;
    const p2 = $t.parent;
    const pPr = (p1.attrs.pPr as PropList | null) ?? [];
    const ownIns = paraBreakRevs(pPr).find((e) => e.n === "w:ins" && attr(e, "w:author") === author);
    if (ownIns) {
      // Removing own inserted paragraph break joins the paragraphs, keeping p2's sectPr/break revisions.
      const cleaned = withoutParaBreakRev(pPr, "w:ins");
      const targetPPr = mergeJoinedPPr(cleaned, p2.attrs.pPr as PropList | null, false);
      out.setNodeMarkup(p1Pos, undefined, { ...p1.attrs, pPr: targetPPr });
      out.join(p1Pos + p1.nodeSize);
      return { from, to: from };
    }
    if (!paraBreakRevs(pPr).some((e) => e.n === "w:del")) {
      out.setNodeMarkup(p1Pos, undefined, { ...p1.attrs, pPr: withParaBreakRev(pPr, "w:del", allocAttrs()) });
    }
    return { from, to };
  }

  // General cross-paragraph range: walk paragraphs inside/overlapping [from, to] in reverse order.
  const paras: { pos: number; node: PMNode }[] = [];
  out.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "paragraph") {
      paras.push({ pos, node });
      return false;
    }
    return true;
  });
  let endAfter = to;
  for (let i = paras.length - 1; i >= 0; i--) {
    const { pos, node } = paras[i];
    const pStart = pos + 1;
    const pEnd = pos + node.nodeSize - 1;
    const s = Math.max(pStart, from);
    const e = Math.min(pEnd, to);
    const beforeSize = out.doc.content.size;
    if (s < e) markOrDeleteInline(out, s, e, author, delMarkFor);
    endAfter += out.doc.content.size - beforeSize;
    // Mark the closing paragraph break as deleted only when a following sibling paragraph
    // exists in the same container and is also reached by the selection.
    if (pEnd < to) {
      const cur = out.doc.nodeAt(pos);
      if (cur && cur.type.name === "paragraph") {
        const afterPos = pos + cur.nodeSize;
        const nextSibling = afterPos <= out.doc.content.size ? out.doc.resolve(afterPos).nodeAfter : null;
        if (nextSibling?.type.name === "paragraph" && afterPos < endAfter) {
          const pPr = (cur.attrs.pPr as PropList | null) ?? [];
          if (!paraBreakRevs(pPr).some((r) => r.n === "w:del")) {
            out.setNodeMarkup(pos, undefined, { ...cur.attrs, pPr: withParaBreakRev(pPr, "w:del", allocAttrs()) });
          }
        }
      }
    }
  }
  return { from, to: endAfter };
}

function isEmptyStepMap(sm: StepMap): boolean {
  let empty = true;
  sm.forEach(() => {
    empty = false;
  });
  return empty;
}

/** Compose `m` (origBefore -> outBefore) with `origMap` and `outMaps` to get origAfter -> outAfter. */
function advanceMapping(m: Mapping, origMap: StepMap, outMaps: StepMap[]): Mapping {
  const nonEmptyOut = outMaps.filter((sm) => !isEmptyStepMap(sm));
  const origEmpty = isEmptyStepMap(origMap);
  if (origEmpty && nonEmptyOut.length === 0) return m;
  if (m.maps.length === 0 && !origEmpty && nonEmptyOut.length === 1) {
    let origRange: [number, number, number] | null = null;
    let origCount = 0;
    origMap.forEach((a, b, _c, d) => {
      origCount++;
      origRange = [a, b - a, d - a];
    });
    let outRange: [number, number, number] | null = null;
    let outCount = 0;
    nonEmptyOut[0].forEach((a, b, _c, d) => {
      outCount++;
      outRange = [a, b - a, d - a];
    });
    if (origCount === 1 && outCount === 1 && origRange && outRange && origRange[0] === outRange[0] && origRange[1] === outRange[1] && origRange[2] === outRange[2]) {
      return m;
    }
  }
  const next = new Mapping();
  if (!origEmpty) next.appendMap(origMap.invert());
  for (const sm of m.maps) next.appendMap(sm);
  for (const sm of nonEmptyOut) next.appendMap(sm);
  return next;
}

/**
 * Rewrite a local editing transaction so its changes are recorded as OOXML
 * tracked changes. Returns the original transaction unchanged when tracking
 * does not apply.
 */
export function trackTransaction(oldState: EditorState, tr: Transaction, opts: TrackOptions): Transaction {
  if (isTrackBypassed(tr)) return tr;
  const author = opts.author || "Author";
  const date = formatDate(opts.now);
  let nextId = maxRevId(oldState.doc) + 1;
  const allocAttrs = (): Record<string, string> => ({ "w:id": String(nextId++), "w:author": author, "w:date": date });

  const out = oldState.tr;
  let origToOut = new Mapping();
  let customSelection: { pos: number; bias: 1 | -1 } | null = null;

  const insMarkFor = (pos: number) =>
    adjacentMark(out.doc, pos, pos, "insertion", author) ?? schema.marks.insertion.create({ n: "w:ins", a: allocAttrs() });
  const delMarkFor = (from: number, to: number) =>
    adjacentMark(out.doc, from, to, "deletion", author) ?? schema.marks.deletion.create({ n: "w:del", a: allocAttrs() });

  for (let i = 0; i < tr.steps.length; i++) {
    const step: Step = tr.steps[i];
    const origMap = step.getMap();
    const outStepsBefore = out.steps.length;
    // A subsequent step supersedes any custom cursor from an earlier step.
    customSelection = null;

    if (step instanceof ReplaceStep) {
      const { from, to, slice } = step;
      const outFrom = origToOut.map(from, 1);
      const outTo = from === to ? outFrom : origToOut.map(to, -1);
      const isEmptyParaDelete =
        from < to &&
        slice.openStart === 0 &&
        slice.openEnd === 0 &&
        slice.content.childCount === 1 &&
        slice.content.firstChild!.type.name === "paragraph" &&
        slice.content.firstChild!.content.size === 0;

      if (from < to && (slice.size === 0 || isEmptyParaDelete)) {
        // Pure deletion (including AllSelection + deleteSelection, which replaces the doc with one empty paragraph).
        const isBackspace = i === 0 && oldState.selection.empty && oldState.selection.from === to;
        const isForwardDel = i === 0 && oldState.selection.empty && oldState.selection.from === from;
        const res = markOrDeleteRange(out, outFrom, outTo, author, delMarkFor, allocAttrs);
        const caretPos = isForwardDel ? res.to : res.from;
        customSelection = { pos: Math.min(Math.max(0, caretPos), out.doc.content.size), bias: isBackspace ? -1 : 1 };
      } else if (from === to && slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount > 0 && slice.content.firstChild!.isInline) {
        // Pure inline insertion.
        const insMark = insMarkFor(outFrom);
        const marked = markInsertedFragment(slice.content, insMark);
        out.replace(outFrom, outFrom, new Slice(marked, 0, 0));
      } else if (from === to && slice.openStart === 1 && slice.openEnd === 1 && slice.content.childCount === 2 && slice.content.firstChild!.type.name === "paragraph" && slice.content.lastChild!.type.name === "paragraph") {
        // Paragraph split (Enter).
        const $p = out.doc.resolve(outFrom);
        const insMark = insMarkFor(outFrom);
        const marked = markInsertedFragment(slice.content, insMark);
        out.replace(outFrom, outFrom, new Slice(marked, 1, 1));
        if ($p.parent.type.name === "paragraph") {
          const pPos = $p.before($p.depth);
          const pNode = out.doc.nodeAt(pPos);
          if (pNode && pNode.type.name === "paragraph") {
            const pPr = (pNode.attrs.pPr as PropList | null) ?? [];
            out.setNodeMarkup(pPos, undefined, { ...pNode.attrs, pPr: withParaBreakRev(pPr, "w:ins", allocAttrs()) });
          }
        }
      } else if (from < to && slice.size > 0) {
        // Replacement: delete/mark [outFrom, outTo], then insert marked slice at the end of the deleted span.
        const res = markOrDeleteRange(out, outFrom, outTo, author, delMarkFor, allocAttrs);
        const insertAt = res.to;
        const insMark = insMarkFor(insertAt);
        const marked = markInsertedFragment(slice.content, insMark);
        const $ins = out.doc.resolve(insertAt);
        if (slice.openStart === 0 && slice.openEnd === 0 && marked.childCount > 0 && marked.firstChild!.isInline && $ins.parent.type.name === "paragraph") {
          out.replace(insertAt, insertAt, new Slice(marked, 0, 0));
          const endPos = insertAt + marked.size;
          customSelection = { pos: Math.min(endPos, out.doc.content.size), bias: -1 };
        } else {
          const stepsBeforeReplace = out.steps.length;
          out.replaceRange(insertAt, insertAt, new Slice(marked, slice.openStart, slice.openEnd));
          if (slice.openStart >= 1 && slice.openEnd >= 1 && $ins.parent.type.name === "paragraph") {
            const pPos = $ins.before($ins.depth);
            const pNode = out.doc.nodeAt(pPos);
            if (pNode && pNode.type.name === "paragraph") {
              const pPr = (pNode.attrs.pPr as PropList | null) ?? [];
              out.setNodeMarkup(pPos, undefined, { ...pNode.attrs, pPr: withParaBreakRev(pPr, "w:ins", allocAttrs()) });
            }
          }
          const mappedEnd = out.mapping.slice(stepsBeforeReplace).map(insertAt, 1);
          customSelection = { pos: Math.min(mappedEnd, out.doc.content.size), bias: -1 };
        }
      } else {
        // Other insertions (e.g. block paste / insertTable): mark inline content inside as inserted.
        const insMark = insMarkFor(outFrom);
        const marked = markInsertedFragment(slice.content, insMark);
        const mapped = new ReplaceStep(outFrom, outTo, new Slice(marked, slice.openStart, slice.openEnd));
        out.maybeStep(mapped);
      }
    } else if (step instanceof AddMarkStep && step.mark.type.name === "run") {
      applyTrackedRunChange(out, origToOut.map(step.from, 1), origToOut.map(step.to, -1), step.mark.attrs.rPr as PropList, author, allocAttrs);
    } else if (step instanceof RemoveMarkStep && step.mark.type.name === "run") {
      applyTrackedRunChange(out, origToOut.map(step.from, 1), origToOut.map(step.to, -1), null, author, allocAttrs);
    } else if (step instanceof AddNodeMarkStep && step.mark.type.name === "run") {
      const p = origToOut.map(step.pos, 1);
      const n = out.doc.nodeAt(p);
      if (n) applyTrackedRunChange(out, p, p + n.nodeSize, step.mark.attrs.rPr as PropList, author, allocAttrs);
    } else if (step instanceof RemoveNodeMarkStep && step.mark.type.name === "run") {
      const p = origToOut.map(step.pos, 1);
      const n = out.doc.nodeAt(p);
      if (n) applyTrackedRunChange(out, p, p + n.nodeSize, null, author, allocAttrs);
    } else if (step instanceof AttrStep && step.attr === "pPr") {
      const p = origToOut.map(step.pos, 1);
      const cur = out.doc.nodeAt(p);
      if (cur && cur.type.name === "paragraph") {
        applyTrackedParagraphProps(out, p, { ...cur.attrs, pPr: step.value }, allocAttrs);
      } else {
        const mapped = step.map(origToOut);
        if (mapped) out.maybeStep(mapped);
      }
    } else if (
      step instanceof ReplaceAroundStep &&
      step.gapFrom === step.from + 1 &&
      step.gapTo === step.to - 1 &&
      step.slice.content.childCount === 1 &&
      step.slice.content.firstChild!.type.name === "paragraph"
    ) {
      const p = origToOut.map(step.from, 1);
      applyTrackedParagraphProps(out, p, step.slice.content.firstChild!.attrs, allocAttrs);
    } else {
      const mapped = step.map(origToOut);
      if (mapped) out.maybeStep(mapped);
    }

    const addedMaps = out.mapping.maps.slice(outStepsBefore);
    origToOut = advanceMapping(origToOut, origMap, addedMaps);
  }

  // Carry over selection (preferring explicit tracked-deletion cursor positioning),
  // stored marks (without deletion/rPrChange), scroll flag, and ProseMirror metadata.
  if (customSelection) {
    out.setSelection(TextSelection.near(out.doc.resolve(Math.min(Math.max(0, customSelection.pos), out.doc.content.size)), customSelection.bias));
  } else if (tr.selectionSet) {
    const mappedSel = tr.selection.map(out.doc, origToOut);
    out.setSelection(mappedSel);
  }
  if (tr.storedMarksSet) {
    const sm = tr.storedMarks ? stripRPrChange(schema.marks.deletion.removeFromSet(tr.storedMarks)) : tr.storedMarks;
    out.setStoredMarks(sm);
  }
  for (const key of ["addToHistory", "composition", "paste", "uiEvent", "pointer"] as const) {
    const v = tr.getMeta(key);
    if (v !== undefined) out.setMeta(key, v);
  }
  if (tr.scrolledIntoView) out.scrollIntoView();
  return out;
}

// ---------------------------------------------------------------------------
// Listing & navigating tracked changes
// ---------------------------------------------------------------------------

function snippet(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}

/** List every tracked change in `doc` in document order, coalescing contiguous spans of the same revision. */
export function listTrackedChanges(doc: PMNode): TrackedChange[] {
  const out: TrackedChange[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return true;
    const pPr = node.attrs.pPr as PropList | null;
    const pPrChange = getProp(pPr, "w:pPrChange");
    if (pPrChange) {
      out.push({
        id: `ppr:${pos}`,
        revId: attr(pPrChange, "w:id"),
        kind: "paragraphFormat",
        tag: "w:pPrChange",
        author: attr(pPrChange, "w:author"),
        date: attr(pPrChange, "w:date"),
        from: pos,
        to: pos + node.nodeSize,
        text: snippet(node.textContent) || "(paragraph formatting)",
      });
    }

    // Coalesce contiguous inline spans of insertion, deletion, and w:rPrChange.
    interface RunAcc {
      from: number;
      to: number;
      text: string;
      mark?: Mark;
      rPrChange?: XElement;
    }
    let curIns: RunAcc | null = null;
    let curDel: RunAcc | null = null;
    let curFmt: RunAcc | null = null;
    const inline: TrackedChange[] = [];

    const flushIns = () => {
      if (!curIns) return;
      const rawN = curIns.mark!.attrs.n;
      inline.push({
        id: `ins:${curIns.from}-${curIns.to}`,
        revId: strAttr(curIns.mark!.attrs.a, "w:id"),
        kind: "insertion",
        tag: typeof rawN === "string" && rawN ? rawN : "w:ins",
        author: strAttr(curIns.mark!.attrs.a, "w:author"),
        date: strAttr(curIns.mark!.attrs.a, "w:date"),
        from: curIns.from,
        to: curIns.to,
        text: snippet(curIns.text),
      });
      curIns = null;
    };
    const flushDel = () => {
      if (!curDel) return;
      const rawN = curDel.mark!.attrs.n;
      inline.push({
        id: `del:${curDel.from}-${curDel.to}`,
        revId: strAttr(curDel.mark!.attrs.a, "w:id"),
        kind: "deletion",
        tag: typeof rawN === "string" && rawN ? rawN : "w:del",
        author: strAttr(curDel.mark!.attrs.a, "w:author"),
        date: strAttr(curDel.mark!.attrs.a, "w:date"),
        from: curDel.from,
        to: curDel.to,
        text: snippet(curDel.text),
      });
      curDel = null;
    };
    const flushFmt = () => {
      if (!curFmt) return;
      const ch = curFmt.rPrChange!;
      inline.push({
        id: `rpr:${curFmt.from}-${curFmt.to}`,
        revId: attr(ch, "w:id"),
        kind: "format",
        tag: "w:rPrChange",
        author: attr(ch, "w:author"),
        date: attr(ch, "w:date"),
        from: curFmt.from,
        to: curFmt.to,
        text: snippet(curFmt.text),
      });
      curFmt = null;
    };

    let offset = pos + 1;
    node.forEach((child) => {
      const start = offset;
      const end = offset + child.nodeSize;
      offset = end;
      const txt = child.isText ? child.text! : " ";
      const ins = child.marks.find((m) => m.type.name === "insertion");
      const del = child.marks.find((m) => m.type.name === "deletion");
      const run = child.marks.find((m) => m.type.name === "run");
      const rCh = run ? getProp(run.attrs.rPr as PropList | null, "w:rPrChange") : undefined;

      if (ins) {
        if (curIns && curIns.to === start && curIns.mark!.eq(ins)) {
          curIns.to = end;
          curIns.text += txt;
        } else {
          flushIns();
          curIns = { from: start, to: end, text: txt, mark: ins };
        }
      } else flushIns();

      if (del) {
        if (curDel && curDel.to === start && curDel.mark!.eq(del)) {
          curDel.to = end;
          curDel.text += txt;
        } else {
          flushDel();
          curDel = { from: start, to: end, text: txt, mark: del };
        }
      } else flushDel();

      if (rCh) {
        if (curFmt && curFmt.to === start && xmlEqual(curFmt.rPrChange!, rCh)) {
          curFmt.to = end;
          curFmt.text += txt;
        } else {
          flushFmt();
          curFmt = { from: start, to: end, text: txt, rPrChange: rCh };
        }
      } else flushFmt();
    });
    flushIns();
    flushDel();
    flushFmt();

    const order: Record<TrackedChangeKind, number> = { insertion: 0, deletion: 1, format: 2, paragraphBreak: 3, paragraphFormat: 4 };
    inline.sort((a, b) => a.from - b.from || order[a.kind] - order[b.kind]);
    out.push(...inline);

    for (const rev of paraBreakRevs(pPr)) {
      const end = pos + node.nodeSize - 1;
      out.push({
        id: `pbrk:${pos}:${rev.n}`,
        revId: attr(rev, "w:id"),
        kind: "paragraphBreak",
        tag: rev.n,
        author: attr(rev, "w:author"),
        date: attr(rev, "w:date"),
        from: end,
        to: end,
        text: rev.n === "w:del" || rev.n === "w:moveFrom" ? "Deleted paragraph break" : "Inserted paragraph break",
      });
    }
    return false;
  });

  return out;
}

function matchesSelection(c: TrackedChange, sel: Selection): boolean {
  const { from, to, empty } = sel;
  if (c.kind === "paragraphFormat") return from >= c.from && to <= c.to;
  if (c.kind === "paragraphBreak") return empty ? from === c.from : from <= c.from && to >= c.to;
  return empty ? from >= c.from && from <= c.to : from < c.to && to > c.from;
}

/** Find the tracked change touching the current selection (preferring navigated active change, else inline revisions over enclosing paragraph formatting). */
export function trackedChangeAtSelection(state: EditorState): TrackedChange | null {
  const changes = listTrackedChanges(state.doc);
  if (!changes.length) return null;
  const activeId = PLUGIN_KEY.getState(state)?.activeId ?? null;
  if (activeId) {
    const pinned = changes.find((c) => c.id === activeId);
    if (pinned && matchesSelection(pinned, state.selection)) return pinned;
  }
  const { from, empty } = state.selection;
  const priority: Record<TrackedChangeKind, number> = { insertion: 0, deletion: 0, format: 1, paragraphBreak: 2, paragraphFormat: 3 };
  const matches = changes.filter((c) => matchesSelection(c, state.selection));
  if (!matches.length) return null;
  matches.sort((a, b) => {
    if (empty) {
      const aStrict = a.from < from && from < a.to ? 0 : 1;
      const bStrict = b.from < from && from < b.to ? 0 : 1;
      if (aStrict !== bStrict) return aStrict - bStrict;
    }
    return priority[a.kind] - priority[b.kind] || a.from - b.from;
  });
  return matches[0];
}

function selectChange(state: EditorState, c: TrackedChange): TextSelection {
  if (c.kind === "paragraphFormat") {
    const p = state.doc.nodeAt(c.from);
    if (p && p.type.name === "paragraph") {
      return TextSelection.create(state.doc, c.from + 1, c.from + 1 + p.content.size);
    }
  }
  const f = Math.min(Math.max(0, c.from), state.doc.content.size);
  const t = Math.min(Math.max(f, c.to), state.doc.content.size);
  return TextSelection.create(state.doc, f, t);
}

/** Move the selection to the next or previous tracked change (wrapping around). */
export function navigateTrackedChange(dir: 1 | -1): Command {
  return (state, dispatch) => {
    const changes = listTrackedChanges(state.doc);
    if (!changes.length) return false;
    const cur = trackedChangeAtSelection(state);
    let target: TrackedChange;
    if (cur) {
      const idx = changes.findIndex((c) => c.id === cur.id);
      target = changes[(idx + dir + changes.length) % changes.length];
    } else if (dir > 0) {
      target = changes.find((c) => c.from > state.selection.from) ?? changes[0];
    } else {
      const before = [...changes].reverse().find((c) => c.from < state.selection.from);
      target = before ?? changes[changes.length - 1];
    }
    dispatch?.(state.tr.setSelection(selectChange(state, target)).setMeta(PLUGIN_KEY, target.id).scrollIntoView());
    return true;
  };
}

// ---------------------------------------------------------------------------
// Accepting and rejecting tracked changes
// ---------------------------------------------------------------------------

function resolveOne(tr: Transaction, change: TrackedChange, action: "accept" | "reject"): boolean {
  switch (change.kind) {
    case "insertion": {
      if (action === "accept") {
        tr.doc.nodesBetween(change.from, change.to, (node, pos) => {
          if (!node.isInline) return true;
          const m = node.marks.find((x) => x.type.name === "insertion");
          if (!m) return false;
          if (node.isText) tr.removeMark(Math.max(pos, change.from), Math.min(pos + node.nodeSize, change.to), schema.marks.insertion);
          else tr.removeNodeMark(pos, schema.marks.insertion);
          return false;
        });
      } else {
        tr.delete(change.from, change.to);
      }
      return true;
    }
    case "deletion": {
      if (action === "accept") {
        tr.delete(change.from, change.to);
      } else {
        tr.doc.nodesBetween(change.from, change.to, (node, pos) => {
          if (!node.isInline) return true;
          const m = node.marks.find((x) => x.type.name === "deletion");
          if (!m) return false;
          if (node.isText) tr.removeMark(Math.max(pos, change.from), Math.min(pos + node.nodeSize, change.to), schema.marks.deletion);
          else tr.removeNodeMark(pos, schema.marks.deletion);
          return false;
        });
      }
      return true;
    }
    case "format": {
      const nodes: { node: PMNode; pos: number }[] = [];
      tr.doc.nodesBetween(change.from, change.to, (node, pos) => {
        if (!node.isInline) return true;
        nodes.push({ node, pos });
        return false;
      });
      for (const { node, pos } of nodes) {
        const run = node.marks.find((m) => m.type.name === "run");
        if (!run) continue;
        const rPr = (run.attrs.rPr as PropList | null) ?? [];
        const rCh = getProp(rPr, "w:rPrChange");
        if (!rCh) continue;
        const nextRPr = action === "accept" ? removeProp(rPr, "w:rPrChange") : elements(child(rCh, "w:rPr"));
        setNodeRunMark(tr, pos, node, change.from, change.to, runMarkOf(nextRPr));
      }
      return true;
    }
    case "paragraphFormat": {
      const p = tr.doc.nodeAt(change.from);
      if (!p || p.type.name !== "paragraph") return false;
      const pPr = (p.attrs.pPr as PropList | null) ?? [];
      const pCh = getProp(pPr, "w:pPrChange");
      if (!pCh) return false;
      let nextPPr: PropList;
      if (action === "accept") {
        nextPPr = removeProp(pPr, "w:pPrChange");
      } else {
        // Restore prior paragraph properties while preserving section breaks and paragraph-mark revisions.
        const restored = elements(child(pCh, "w:pPr"));
        const sectPr = getProp(pPr, "w:sectPr");
        const breakRevs = paraBreakRevs(pPr);
        nextPPr = restored;
        if (sectPr) nextPPr = setProp(nextPPr, sectPr, PPR_ORDER);
        if (breakRevs.length) {
          const rPr = getProp(nextPPr, "w:rPr");
          let rKids = elements(rPr);
          for (const rev of breakRevs) rKids = setProp(rKids, rev, RPR_ORDER);
          nextPPr = setProp(nextPPr, el("w:rPr", rPr?.a ?? null, rKids), PPR_ORDER);
        }
      }
      tr.setNodeMarkup(change.from, undefined, { ...p.attrs, pPr: nextPPr.length ? nextPPr : null });
      return true;
    }
    case "paragraphBreak": {
      const pPos = parseInt(change.id.split(":")[1] ?? "", 10);
      const p = tr.doc.nodeAt(pPos);
      if (!p || p.type.name !== "paragraph") return false;
      const isDel = change.tag === "w:del" || change.tag === "w:moveFrom";
      const shouldJoin = (action === "accept" && isDel) || (action === "reject" && !isDel);
      const cleaned = withoutParaBreakRev(p.attrs.pPr as PropList | null, change.tag);
      const nextPos = pPos + p.nodeSize;
      const $next = tr.doc.resolve(nextPos);
      const nextNode = $next.nodeAfter;
      if (shouldJoin && nextNode && nextNode.type.name === "paragraph") {
        // Accepting a deleted paragraph break adopts the following paragraph's pPr (Word);
        // rejecting an inserted break keeps the first paragraph's pPr (preserving sectPr and break revisions from nextNode).
        const targetPPr = mergeJoinedPPr(cleaned, nextNode.attrs.pPr as PropList | null, isDel);
        tr.setNodeMarkup(pPos, undefined, { ...p.attrs, pPr: targetPPr });
        tr.join(nextPos);
      } else {
        tr.setNodeMarkup(pPos, undefined, { ...p.attrs, pPr: cleaned });
      }
      return true;
    }
  }
}

/** Accept or reject a specific change (by id) or the change at the current selection. */
export function resolveTrackedChange(action: "accept" | "reject", id?: string): Command {
  return (state, dispatch) => {
    const target = id ? listTrackedChanges(state.doc).find((c) => c.id === id) ?? null : trackedChangeAtSelection(state);
    if (!target || isContentLockedAt(state.doc, target.from)) return false;
    if (!dispatch) return true;
    const tr = bypassTrackChanges(state.tr);
    if (!resolveOne(tr, target, action)) return false;
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Accept or reject every unlocked tracked change in the document in a single undoable transaction. */
export function resolveAllTrackedChanges(action: "accept" | "reject"): Command {
  return (state, dispatch) => {
    const unlocked = (doc: PMNode) => listTrackedChanges(doc).filter((c) => !isContentLockedAt(doc, c.from));
    const initial = unlocked(state.doc);
    if (!initial.length) return false;
    if (!dispatch) return true;
    const tr = bypassTrackChanges(state.tr);

    // 1. Delete content that disappears (deletions on accept, insertions on reject) right-to-left.
    const dropKind: TrackedChangeKind = action === "accept" ? "deletion" : "insertion";
    const keepKind: TrackedChangeKind = action === "accept" ? "insertion" : "deletion";
    const toDrop = initial.filter((c) => c.kind === dropKind).sort((a, b) => b.from - a.from);
    for (const c of toDrop) {
      const f = tr.mapping.map(c.from, 1);
      const t = tr.mapping.map(c.to, -1);
      if (f < t) tr.delete(f, t);
    }

    // 2. Strip kept revision marks and resolve run/paragraph format revisions.
    for (const c of unlocked(tr.doc)) {
      if (c.kind === keepKind || c.kind === "format" || c.kind === "paragraphFormat") {
        resolveOne(tr, c, action);
      }
    }

    // 3. Resolve paragraph-break revisions right-to-left so joins never invalidate earlier positions.
    const breaks = unlocked(tr.doc)
      .filter((c) => c.kind === "paragraphBreak")
      .sort((a, b) => b.from - a.from);
    for (const c of breaks) {
      resolveOne(tr, c, action);
    }

    dispatch(tr.scrollIntoView());
    return true;
  };
}

// ---------------------------------------------------------------------------
// Visual decorations (zero-layout-impact)
// ---------------------------------------------------------------------------

function revTooltip(el: XElement, verb: string): string {
  const who = attr(el, "w:author") ? ` by ${attr(el, "w:author")}` : "";
  const when = attr(el, "w:date") ? ` on ${attr(el, "w:date")!.slice(0, 10)}` : "";
  return `${verb}${who}${when}`;
}

/**
 * Decorations for tracked changes that do not have their own DOM tags:
 * zero-width paragraph-break markers (`¶`), run formatting change cues,
 * and a thin margin change bar on paragraphs containing tracked changes.
 */
export function trackChangesPlugin(): Plugin<{ activeId: string | null }> {
  return new Plugin<{ activeId: string | null }>({
    key: PLUGIN_KEY,
    state: {
      init: () => ({ activeId: null }),
      apply(tr, prev) {
        const next = tr.getMeta(PLUGIN_KEY) as string | null | undefined;
        if (next !== undefined) return { activeId: next };
        if (tr.selectionSet || tr.docChanged) return { activeId: null };
        return prev;
      },
    },
    props: {
      decorations(state) {
        const decos: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type.name !== "paragraph") return true;
          const pPr = node.attrs.pPr as PropList | null;
          let hasChange = !!getProp(pPr, "w:pPrChange");

          let offset = pos + 1;
          node.forEach((child) => {
            const start = offset;
            const end = offset + child.nodeSize;
            offset = end;
            if (child.marks.some((m) => m.type.name === "insertion" || m.type.name === "deletion")) {
              hasChange = true;
            }
            const run = child.marks.find((m) => m.type.name === "run");
            const rCh = run ? getProp(run.attrs.rPr as PropList | null, "w:rPrChange") : undefined;
            if (rCh) {
              hasChange = true;
              decos.push(Decoration.inline(start, end, { class: "essman-fmt-change", title: revTooltip(rCh, "Formatted") }));
            }
          });

          for (const rev of paraBreakRevs(pPr)) {
            hasChange = true;
            const isDel = rev.n === "w:del" || rev.n === "w:moveFrom";
            const end = pos + node.nodeSize - 1;
            decos.push(
              Decoration.widget(
                end,
                () => {
                  const span = document.createElement("span");
                  span.className = isDel ? "essman-para-rev essman-para-rev-del" : "essman-para-rev essman-para-rev-ins";
                  span.title = revTooltip(rev, isDel ? "Deleted paragraph break" : "Inserted paragraph break");
                  span.textContent = "¶";
                  return span;
                },
                { side: 1, key: `pbrk-${pos}-${rev.n}` },
              ),
            );
          }

          if (hasChange) {
            const pCh = getProp(pPr, "w:pPrChange");
            decos.push(
              Decoration.node(pos, pos + node.nodeSize, {
                class: pCh ? "essman-has-change essman-pfmt-change" : "essman-has-change",
                ...(pCh ? { title: revTooltip(pCh, "Paragraph formatted") } : {}),
              }),
            );
          }
          return false;
        });
        return decos.length ? DecorationSet.create(state.doc, decos) : null;
      },
    },
  });
}

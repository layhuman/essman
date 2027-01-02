/**
 * Block-level content controls (`sdt_block`, w:sdt): Word's editing rules.
 *
 *  - **Locked content.** A control with `w:lock` `contentLocked` or
 *    `sdtContentLocked`, or with `w:dataBinding`, takes no local change to its
 *    content, formatting included: Word refills a bound control from its XML
 *    when it opens the file, so an edit made here would vanish there. Changes
 *    from collaborators and from loading a document pass. A control may be
 *    deleted as a whole, by selecting across it, unless it is `sdtLocked` or
 *    `sdtContentLocked`.
 *  - **Placeholder.** While `w:showingPlcHdr` is set, Word treats the content as
 *    placeholder text and replaces all of it at the first keystroke. The first
 *    local change inside the control removes the property, in the same undo step.
 *  - **Edges.** Backspace at a control's start and Delete at its end do not
 *    join across the edge, from either side (the base keymap would lift the
 *    first paragraph out of the control and pull the next one in).
 *  - **Look.** A thin outline marks the control under the pointer and the one
 *    the cursor is in (stylesheet.ts). An outline takes no space and is not printed.
 */
import { Plugin, PluginKey, type Command, type EditorState, type Transaction, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { AddMarkStep, AddNodeMarkStep, AttrStep, Mapping, RemoveMarkStep, RemoveNodeMarkStep, ReplaceAroundStep, ReplaceStep, type Step } from "prosemirror-transform";
import { ySyncPluginKey } from "y-prosemirror";
import { type XElement, attr, child, elements, isElement, onOff } from "@essman/ooxml";
import { restoreAtomMarks } from "@essman/model";

const SDT = "sdt_block";
const ACTIVE = "essman-sdt-active";

export interface SdtRules {
  /** Local changes to the content are refused: contentLocked, sdtContentLocked, or bound to custom XML. */
  contentLocked: boolean;
  /** The control may be deleted: neither sdtLocked nor sdtContentLocked. */
  deletable: boolean;
  /** w:showingPlcHdr: the content is placeholder text. */
  placeholder: boolean;
}

/** What the properties (w:sdtPr) of a content control forbid. */
export function sdtRules(sdtPr: XElement | null | undefined): SdtRules {
  if (!isElement(sdtPr)) {
    return { contentLocked: false, deletable: true, placeholder: false };
  }
  const lock = (attr(child(sdtPr, "w:lock"), "w:val") ?? "").toLowerCase();
  return {
    contentLocked: lock === "contentlocked" || lock === "sdtcontentlocked" || !!child(sdtPr, "w:dataBinding"),
    deletable: lock !== "sdtlocked" && lock !== "sdtcontentlocked",
    placeholder: onOff(elements(sdtPr), "w:showingPlcHdr") === true,
  };
}

const key = new PluginKey("essman-sdt");

const pass = (tr: Transaction) => tr.setMeta(key, true);

/** Loading a document replaces it rather than editing the controls already in it. */
export const allowLockedContent = pass;

/** Undo and redo reverse changes that were accepted when they were made; they may remove or restore controls. */
export const allowUndoRedo = pass;

/** The change was not made in this editor: it comes from collaborators (y-prosemirror), or replaces or undoes the document. */
const notAnEdit = (tr: Transaction) => tr.getMeta(key) === true || tr.getMeta(ySyncPluginKey) !== undefined;

interface RestrictedControl {
  pos: number;
  node: PMNode;
  rules: SdtRules;
}

/** True when position `pos` lies inside a content-locked or data-bound content control. */
export function isContentLockedAt(doc: PMNode, pos: number): boolean {
  const $pos = doc.resolve(Math.min(Math.max(0, pos), doc.content.size));
  for (let d = $pos.depth; d > 0; d--) {
    const n = $pos.node(d);
    if (n.type.name === SDT && sdtRules(n.attrs.sdtPr).contentLocked) return true;
  }
  return false;
}

/** The controls that restrict editing, with their positions. No control is inside a textblock. */
function restrictedControls(doc: PMNode): RestrictedControl[] {
  const out: RestrictedControl[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== SDT) return !node.isTextblock;
    const rules = sdtRules(node.attrs.sdtPr);
    if (rules.contentLocked || !rules.deletable) out.push({ pos, node, rules });
    return true;
  });
  return out;
}

/** The document range a step changes: what it replaces, or the node it changes at `pos`. Null for a step this editor does not know. */
function touched(step: Step): { from: number; to: number } | null {
  if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep || step instanceof AddMarkStep || step instanceof RemoveMarkStep) return step;
  if (step instanceof AddNodeMarkStep || step instanceof RemoveNodeMarkStep || step instanceof AttrStep) return { from: step.pos, to: step.pos };
  return null;
}

/**
 * Whether the transaction edits the control in a way its properties forbid.
 * Each step is compared with the control where that step finds it.
 */
function violates(tr: Transaction, { pos, node, rules }: RestrictedControl): boolean {
  let start = pos;
  let end = pos + node.nodeSize;
  let inside = false;
  let whole = false;
  let rewrapped = false;
  let across = false;
  for (const step of tr.steps) {
    const r = touched(step);
    // A step of an unknown kind may change anything.
    if (!r) return true;
    if (r.from <= start && r.to >= end) {
      // setNodeMarkup replaces a node's own bounds and keeps its content in the step's gap.
      if (step instanceof ReplaceAroundStep && step.gapFrom <= start + 1 && step.gapTo >= end - 1) rewrapped = true;
      else whole = true;
    } else if (r.from >= start + 1 && r.to <= end - 1) inside = true;
    else if (r.from < end && r.to > start) across = true;
    const map = step.getMap();
    start = map.map(start, 1);
    end = map.map(end, -1);
  }
  if (whole) return !rules.deletable;
  const after = tr.doc.nodeAt(tr.mapping.map(pos, 1));
  const same = !!after && after.type === node.type && restoreAtomMarks(after).eq(restoreAtomMarks(node));
  if (!rules.deletable) {
    // sdtLocked and sdtContentLocked: the control itself has to stay. A range that crosses one of its edges may remove it, and so may turning it into another node.
    if (across || (rewrapped && after?.type !== node.type)) return true;
  }
  return rules.contentLocked && (inside || across || rewrapped) && !same;
}

/** A change this editor made to a control it restricts: the reason it was refused, for `appendTransaction`. */
function refused(tr: Transaction): boolean {
  return restrictedControls(tr.before).some((control) => violates(tr, control));
}

function without(node: XElement, name: string): XElement {
  const c = (Array.isArray(node.c) ? node.c : []).filter((k) => !isElement(k) || k.n !== name);
  const out: XElement = { n: node.n, a: node.a };
  if (c.length) out.c = c;
  return out;
}

/** Remove w:showingPlcHdr from every placeholder control whose content the transactions changed. */
function clearPlaceholders(trs: readonly Transaction[], old: EditorState, state: EditorState): Transaction | null {
  if (!trs.some((t) => t.docChanged) || trs.some(notAnEdit)) return null;
  const pending: { pos: number; node: PMNode }[] = [];
  old.doc.descendants((node, pos) => {
    if (node.type.name !== SDT) return !node.isTextblock;
    if (sdtRules(node.attrs.sdtPr).placeholder) pending.push({ pos, node });
    return true;
  });
  if (!pending.length) return null;
  const mapping = new Mapping();
  for (const t of trs) for (const s of t.steps) mapping.appendMap(s.getMap());
  const tr = state.tr;
  let changed = false;
  for (const { pos, node } of pending) {
    const at = mapping.mapResult(pos, 1);
    const after = at.deleted ? null : state.doc.nodeAt(at.pos);
    if (!after || after.type !== node.type || after.content.eq(node.content)) continue;
    tr.setNodeMarkup(at.pos, undefined, { ...after.attrs, sdtPr: without(after.attrs.sdtPr, "w:showingPlcHdr") });
    changed = true;
  }
  return changed ? tr : null;
}

/** The control the cursor is in (the innermost one), so it can show its outline. */
function activeControl(state: EditorState): DecorationSet | null {
  const { $head } = state.selection;
  for (let d = $head.depth; d > 0; d--) {
    if ($head.node(d).type.name !== SDT) continue;
    return DecorationSet.create(state.doc, [Decoration.node($head.before(d), $head.after(d), { class: ACTIVE })]);
  }
  return null;
}

export function sdtPlugin(): Plugin {
  return new Plugin({
    key,
    filterTransaction: (tr) => !tr.docChanged || notAnEdit(tr) || !refused(tr),
    appendTransaction: clearPlaceholders,
    props: { decorations: activeControl },
  });
}

/**
 * Whether Backspace (dir -1) or Delete (dir 1) at the start or the end of the
 * cursor's textblock would cross the edge of a control: the block joined with
 * is inside one, or the block is the first or the last child of one
 * (prosemirror-commands would then lift it out).
 */
function crossesControl($pos: ResolvedPos, dir: 1 | -1): boolean {
  for (let d = $pos.depth - 1; d >= 0; d--) {
    if ($pos.node(d + 1).type.name === SDT) return true;
    const parent = $pos.node(d);
    if (parent.type.spec.isolating) return false;
    const i = $pos.index(d);
    if (dir < 0 ? i > 0 : i + 1 < parent.childCount) return parent.child(dir < 0 ? i - 1 : i + 1).type.name === SDT;
  }
  return false;
}

function atControlEdge(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, dir: 1 | -1): boolean {
  const sel = state.selection instanceof TextSelection ? state.selection : null;
  const $cursor = sel ? sel.$cursor : null;
  if (!$cursor || (dir < 0 ? $cursor.parentOffset > 0 : $cursor.parentOffset < $cursor.parent.content.size)) return false;
  if (!crossesControl($cursor, dir)) return false;
  // An empty paragraph beside a control cannot join with it: remove it, and leave the control unchanged.
  const parent = $cursor.node($cursor.depth - 1);
  const i = $cursor.index($cursor.depth - 1);
  const beside = dir < 0 ? (i > 0 ? parent.child(i - 1) : null) : (i + 1 < parent.childCount ? parent.child(i + 1) : null);
  if (!$cursor.parent.content.size && beside?.type.name === SDT) {
    if (dispatch) dispatch(state.tr.delete($cursor.before(), $cursor.after()).scrollIntoView());
    return true;
  }
  return true;
}

/** Backspace at the start of a control, or of the block after one: do nothing rather than join across the edge; an empty paragraph beside one is removed. */
export const stopAtControlStart: Command = (state, dispatch) => atControlEdge(state, dispatch, -1);

/** Delete at the end of a control, or of the block before one: do nothing rather than join across the edge; an empty paragraph beside one is removed. */
export const stopAtControlEnd: Command = (state, dispatch) => atControlEdge(state, dispatch, 1);

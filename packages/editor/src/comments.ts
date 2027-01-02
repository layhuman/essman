/**
 * Comments engine: maps `word/comments.xml` + `word/commentsExtended.xml`
 * threads onto body anchor ranges (`w:commentRangeStart` / `w:commentRangeEnd`
 * / `w:commentReference`), provides zero-layout-impact range highlight
 * decorations, and inserts/removes anchor atoms safely.
 */
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { attr, el, isElement, type XElement } from "@essman/ooxml";
import { atom, schema } from "@essman/model";
import type { DocxComment } from "@essman/docx";
import { bypassTrackChanges } from "./track-changes.js";
import { isContentLockedAt } from "./sdt.js";
import { REFRESH_LAYOUT } from "./layout.js";

export const REFRESH_COMMENTS = "essman-refresh-comments";
const COMMENTS_KEY = new PluginKey<DecorationSet>("essman-comments");

export interface CommentItem {
  id: string;
  author: string;
  date?: string;
  initials?: string;
  text: string;
}

export interface CommentThread {
  id: string;
  author: string;
  date?: string;
  initials?: string;
  text: string;
  resolved: boolean;
  replies: CommentItem[];
  /** Document anchor range `[from, to]` in the body, when present. */
  from?: number;
  to?: number;
  /** Quoted text inside the comment range. */
  quote: string;
}

interface AnchorSpan {
  from: number;
  to: number;
}

/** Find comment anchor ranges (`w:commentRangeStart` .. `w:commentRangeEnd`, falling back to `w:commentReference`) in `doc`. */
export function findCommentAnchors(doc: PMNode): Map<string, AnchorSpan> {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  const refs = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (!isElement(x)) return false;
    const id = attr(x, "w:id");
    if (id === undefined) return false;
    if (x.n === "w:commentRangeStart" && !starts.has(id)) starts.set(id, pos + node.nodeSize);
    else if (x.n === "w:commentRangeEnd") ends.set(id, pos);
    else if (x.n === "w:commentReference" && !refs.has(id)) refs.set(id, pos);
    return false;
  });

  const out = new Map<string, AnchorSpan>();
  const allIds = new Set([...starts.keys(), ...ends.keys(), ...refs.keys()]);
  for (const id of allIds) {
    const s = starts.get(id);
    const e = ends.get(id);
    if (s !== undefined && e !== undefined && s <= e) {
      out.set(id, { from: s, to: e });
    } else {
      const r = refs.get(id);
      if (r !== undefined) out.set(id, { from: r, to: Math.min(r + 1, doc.content.size) });
    }
  }
  return out;
}

function clipQuote(s: string): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 77)}…` : clean;
}

/** Assemble flat OOXML comments into root threads with nested replies and body anchor ranges. */
export function buildCommentThreads(doc: PMNode, raw: DocxComment[]): CommentThread[] {
  if (!raw.length) return [];
  const byId = new Map(raw.map((c) => [c.id, c]));
  const rootOf = (c: DocxComment): string => {
    const seen = new Set<string>([c.id]);
    let cur = c;
    while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
      seen.add(cur.parentId);
      cur = byId.get(cur.parentId)!;
    }
    return cur.id;
  };

  const anchors = findCommentAnchors(doc);
  const threads = new Map<string, CommentThread>();

  for (const c of raw) {
    if (rootOf(c) !== c.id) continue;
    const span = anchors.get(c.id);
    const quote = span && span.from < span.to ? clipQuote(doc.textBetween(span.from, span.to, " ")) : "";
    threads.set(c.id, {
      id: c.id,
      author: c.author,
      date: c.date,
      initials: c.initials,
      text: c.text,
      resolved: c.resolved,
      replies: [],
      ...(span ? { from: span.from, to: span.to } : {}),
      quote,
    });
  }

  for (const c of raw) {
    const rootId = rootOf(c);
    if (rootId === c.id) continue;
    const thread = threads.get(rootId);
    if (!thread) continue;
    thread.replies.push({ id: c.id, author: c.author, date: c.date, initials: c.initials, text: c.text });
  }

  return [...threads.values()].sort((a, b) => {
    const af = a.from ?? Number.MAX_SAFE_INTEGER;
    const bf = b.from ?? Number.MAX_SAFE_INTEGER;
    return af - bf;
  });
}

/** True when `[from, to]` can safely accept comment anchor atoms (inside textblocks and not content-locked). */
export function canAnchorComment(doc: PMNode, from: number, to: number): boolean {
  const $f = doc.resolve(Math.min(Math.max(0, from), doc.content.size));
  const $t = doc.resolve(Math.min(Math.max(0, to), doc.content.size));
  if (!$f.parent.isTextblock || !$t.parent.isTextblock) return false;
  return !isContentLockedAt(doc, from) && !isContentLockedAt(doc, to);
}

/** All comment ids referenced by any anchor atom in `doc`. */
export function allCommentAnchorIds(doc: PMNode): Set<string> {
  const ids = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (isElement(x) && (x.n === "w:commentRangeStart" || x.n === "w:commentRangeEnd" || x.n === "w:commentReference")) {
      const id = attr(x, "w:id");
      if (id !== undefined) ids.add(id);
    }
    return false;
  });
  return ids;
}

/** True when any anchor atom belonging to `ids` lies inside a content-locked SDT. */
export function hasLockedCommentAnchor(doc: PMNode, ids: ReadonlySet<string>): boolean {
  let locked = false;
  doc.descendants((node, pos) => {
    if (locked) return false;
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (
      isElement(x) &&
      (x.n === "w:commentRangeStart" || x.n === "w:commentRangeEnd" || x.n === "w:commentReference") &&
      ids.has(attr(x, "w:id") ?? "") &&
      isContentLockedAt(doc, pos)
    ) {
      locked = true;
    }
    return false;
  });
  return locked;
}

/** Insert `w:commentReference` for a reply right after its parent comment's `w:commentReference` (required by Word Desktop). */
export function insertReplyReference(tr: Transaction, parentId: string, replyId: string): Transaction {
  let afterPos = -1;
  tr.doc.descendants((node, pos) => {
    if (afterPos >= 0) return false;
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (isElement(x) && x.n === "w:commentReference" && attr(x, "w:id") === parentId && !isContentLockedAt(tr.doc, pos)) {
      afterPos = pos + node.nodeSize;
    }
    return false;
  });
  if (afterPos >= 0) {
    const refMark = schema.marks.run.create({ rPr: [el("w:rStyle", { "w:val": "CommentReference" })] });
    const refAtom = atom("opaque_inline", { x: el("w:commentReference", { "w:id": replyId }), para: false }, [refMark]);
    tr.insert(afterPos, refAtom);
  }
  return bypassTrackChanges(tr).setMeta("addToHistory", false);
}

/** Insert `w:commentRangeStart`, `w:commentRangeEnd`, and `w:commentReference` atoms around `[from, to]`. */
export function insertCommentAnchors(tr: Transaction, from: number, to: number, id: string): Transaction {
  const startAtom = atom("opaque_inline", { x: el("w:commentRangeStart", { "w:id": id }), para: true }, []);
  const endAtom = atom("opaque_inline", { x: el("w:commentRangeEnd", { "w:id": id }), para: true }, []);
  const refMark = schema.marks.run.create({ rPr: [el("w:rStyle", { "w:val": "CommentReference" })] });
  const refAtom = atom("opaque_inline", { x: el("w:commentReference", { "w:id": id }), para: false }, [refMark]);
  // Insert end + reference before start so `from` does not shift.
  tr.insert(to, [endAtom, refAtom]);
  tr.insert(from, startAtom);
  return bypassTrackChanges(tr).setMeta("addToHistory", false);
}

/** Remove all `w:commentRangeStart`, `w:commentRangeEnd`, and `w:commentReference` atoms for `ids`. */
export function removeCommentAnchors(tr: Transaction, ids: ReadonlySet<string>): Transaction {
  const positions: number[] = [];
  tr.doc.descendants((node, pos) => {
    if (node.type.name !== "opaque_inline") return true;
    const x = node.attrs.x as XElement | undefined;
    if (!isElement(x)) return false;
    if (
      (x.n === "w:commentRangeStart" || x.n === "w:commentRangeEnd" || x.n === "w:commentReference") &&
      ids.has(attr(x, "w:id") ?? "") &&
      !isContentLockedAt(tr.doc, pos)
    ) {
      positions.push(pos);
    }
    return false;
  });
  for (let i = positions.length - 1; i >= 0; i--) {
    const p = positions[i]!;
    const n = tr.doc.nodeAt(p);
    if (n) tr.delete(p, p + n.nodeSize);
  }
  return bypassTrackChanges(tr).setMeta("addToHistory", false);
}

/** Zero-layout-impact highlight decorations for anchored comment ranges and comment pins (cached in plugin state). */
export function commentsPlugin(getThreads: (doc: PMNode) => CommentThread[], getActiveId: () => string | null): Plugin<DecorationSet> {
  const compute = (doc: PMNode): DecorationSet => {
    const threads = getThreads(doc);
    if (!threads.length) return DecorationSet.empty;
    const activeId = getActiveId();
    const byId = new Map(threads.map((t) => [t.id, t]));
    const decos: Decoration[] = [];
    for (const t of threads) {
      if (t.from === undefined || t.to === undefined || t.from >= t.to) continue;
      const classes = ["essman-comment-range"];
      if (t.resolved) classes.push("essman-comment-resolved");
      if (t.id === activeId) classes.push("essman-comment-active");
      decos.push(Decoration.inline(t.from, t.to, { class: classes.join(" "), "data-comment": t.id }));
    }
    // Tag commentReference pin atoms with data-comment so clicking a caret-anchored pin opens its thread.
    doc.descendants((node, pos) => {
      if (node.type.name !== "opaque_inline") return true;
      const x = node.attrs.x as XElement | undefined;
      if (isElement(x) && x.n === "w:commentReference") {
        const id = attr(x, "w:id");
        if (id && byId.has(id)) decos.push(Decoration.node(pos, pos + node.nodeSize, { "data-comment": id }));
      }
      return false;
    });
    return decos.length ? DecorationSet.create(doc, decos) : DecorationSet.empty;
  };
  return new Plugin<DecorationSet>({
    key: COMMENTS_KEY,
    state: {
      init: (_, state) => compute(state.doc),
      apply(tr, prev, _old, next) {
        if (!tr.docChanged && !tr.getMeta(REFRESH_COMMENTS) && !tr.getMeta(REFRESH_LAYOUT)) return prev;
        return compute(next.doc);
      },
    },
    props: {
      decorations(state) {
        return COMMENTS_KEY.getState(state);
      },
    },
  });
}

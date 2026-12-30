/**
 * OOXML comments parts: `word/comments.xml` (comment bodies, authors, dates)
 * and `word/commentsExtended.xml` (Word 2013+ w15 replies and resolved flags).
 *
 * Reading never mutates the package; writes go through `OpcPackage.setXml` so
 * collaborative sessions share them automatically.
 */
import {
  type IdSource, type ParsedXml, type XElement, CT, REL_TYPES, ROOT_NS_ATTRS,
  attr, el, elements, parseXml, textContent,
} from "@essman/ooxml";
import type { EssmanDocument } from "./import.js";
import { ensureNamespaces } from "./namespaces.js";

export interface DocxComment {
  id: string;
  author: string;
  date?: string;
  initials?: string;
  text: string;
  paraId?: string;
  parentId?: string;
  resolved: boolean;
}

export interface AddCommentOptions {
  text: string;
  author: string;
  date?: string;
  initials?: string;
  parentId?: string;
  /** Additional comment ids already referenced in the document body to avoid collisions. */
  existingIds?: ReadonlySet<string>;
}

const COMMENT_REF_STYLE =
  `<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>`;

function nsHeader(): string {
  return Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
}

function defaultInitials(author: string): string {
  const parts = author.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "A";
  return parts.map((p) => p[0]!.toUpperCase()).join("").slice(0, 3);
}

function commentParaId(c: XElement): string | undefined {
  const ps = elements(c, "w:p");
  const last = ps[ps.length - 1];
  return attr(last, "w14:paraId");
}

function commentText(c: XElement): string {
  const ps = elements(c, "w:p");
  if (!ps.length) return textContent(c);
  return ps.map((p) => textContent(p)).join("\n");
}

/** Read all comments (with reply links and resolved flags from commentsExtended.xml if present). */
export function readComments(d: EssmanDocument): DocxComment[] {
  const { pkg, mainPart } = d;
  const cPart = pkg.relatedPart(mainPart, REL_TYPES.comments);
  const cXml = cPart ? pkg.getXml(cPart) : undefined;
  if (!cXml) return [];

  const extPart = pkg.relatedPart(mainPart, REL_TYPES.commentsExtended);
  const extXml = extPart ? pkg.getXml(extPart) : undefined;
  const extByPara = new Map<string, { parentParaId?: string; done: boolean }>();
  if (extXml) {
    for (const ex of elements(extXml.root, "w15:commentEx")) {
      const pid = attr(ex, "w15:paraId");
      if (!pid) continue;
      const parentPid = attr(ex, "w15:paraIdParent");
      extByPara.set(pid.toUpperCase(), {
        parentParaId: parentPid ? parentPid.toUpperCase() : undefined,
        done: attr(ex, "w15:done") === "1" || attr(ex, "w15:done") === "true",
      });
    }
  }

  const raw = elements(cXml.root, "w:comment").map((c) => {
    const id = attr(c, "w:id") ?? "";
    const paraId = commentParaId(c);
    const ext = paraId ? extByPara.get(paraId.toUpperCase()) : undefined;
    return {
      id,
      author: attr(c, "w:author") ?? "Author",
      date: attr(c, "w:date"),
      initials: attr(c, "w:initials"),
      text: commentText(c),
      paraId,
      parentParaId: ext?.parentParaId,
      resolved: ext?.done ?? false,
    };
  });

  const idByPara = new Map<string, string>();
  for (const item of raw) {
    if (item.paraId) idByPara.set(item.paraId.toUpperCase(), item.id);
  }

  return raw.map(({ parentParaId, ...rest }) => ({
    ...rest,
    ...(parentParaId && idByPara.has(parentParaId) ? { parentId: idByPara.get(parentParaId) } : {}),
  }));
}

function partDir(mainPart: string): string {
  const i = mainPart.lastIndexOf("/");
  return i >= 0 ? mainPart.slice(0, i + 1) : "";
}

function ensureCommentsPart(d: EssmanDocument): { part: string; xml: ParsedXml } {
  const { pkg, mainPart } = d;
  const related = pkg.relatedPart(mainPart, REL_TYPES.comments);
  const part = related ?? `${partDir(mainPart)}comments.xml`;
  let xml = pkg.getXml(part);
  if (!xml) {
    xml = parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${nsHeader()}/>`);
    pkg.setXml(part, xml);
  }
  if (!related) {
    pkg.ensureContentType(part, CT.comments);
    pkg.addRelationship(mainPart, REL_TYPES.comments, "comments.xml");
  }
  // Ensure CommentReference character style exists so Word renders the marker cleanly.
  const stylesPart = pkg.relatedPart(mainPart, REL_TYPES.styles);
  const styles = stylesPart ? pkg.getXml(stylesPart) : undefined;
  if (stylesPart && styles && !elements(styles.root, "w:style").some((s) => attr(s, "w:styleId") === "CommentReference")) {
    const parsed = parseXml(`<w:styles ${nsHeader()}>${COMMENT_REF_STYLE}</w:styles>`);
    styles.root.c = [...(styles.root.c ?? []), elements(parsed.root)[0]!];
    pkg.setXml(stylesPart, styles);
  }
  return { part, xml };
}

function ensureCommentsExPart(d: EssmanDocument): { part: string; xml: ParsedXml } {
  const { pkg, mainPart } = d;
  const related = pkg.relatedPart(mainPart, REL_TYPES.commentsExtended);
  const part = related ?? `${partDir(mainPart)}commentsExtended.xml`;
  let xml = pkg.getXml(part);
  if (!xml) {
    xml = parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx ${nsHeader()}/>`);
    pkg.setXml(part, xml);
  }
  if (!related) {
    pkg.ensureContentType(part, CT.commentsExtended);
    pkg.addRelationship(mainPart, REL_TYPES.commentsExtended, "commentsExtended.xml");
  }
  return { part, xml };
}

function usedParaIds(commentsXml: ParsedXml, extXml?: ParsedXml): Set<string> {
  const used = new Set<string>(["00000000", "FFFFFFFF"]);
  for (const c of elements(commentsXml.root, "w:comment")) {
    for (const p of elements(c, "w:p")) {
      const id = attr(p, "w14:paraId");
      if (id) used.add(id.toUpperCase());
    }
  }
  if (extXml) {
    for (const ex of elements(extXml.root, "w15:commentEx")) {
      const id = attr(ex, "w15:paraId");
      if (id) used.add(id.toUpperCase());
    }
  }
  return used;
}

const paraIdHex = (n: number) => n.toString(16).toUpperCase().padStart(8, "0");

function allocParaId(used: Set<string>, id?: (taken: (n: number) => boolean) => number): string {
  if (id) {
    const hex = paraIdHex(id((n) => used.has(paraIdHex(n))));
    used.add(hex);
    return hex;
  }
  // Deterministic progression starting above 0x10000001 avoids collisions without relying on crypto.
  let n = 0x10000001 + used.size * 0x0101;
  while (used.has(n.toString(16).toUpperCase().padStart(8, "0"))) n++;
  const hex = n.toString(16).toUpperCase().padStart(8, "0");
  used.add(hex);
  return hex;
}

function ensureCommentParaId(c: XElement, used: Set<string>, ids?: IdSource): string {
  // Two people who answer or resolve one comment must give it the same id.
  const own = ids && ((taken: (n: number) => boolean) => ids.stable(`comment ${attr(c, "w:id")}`, taken));
  const ps = elements(c, "w:p");
  if (!ps.length) {
    const pid = allocParaId(used, own);
    c.c = [...(c.c ?? []), el("w:p", { "w14:paraId": pid })];
    return pid;
  }
  const last = ps[ps.length - 1]!;
  const existing = attr(last, "w14:paraId");
  if (existing) return existing;
  const pid = allocParaId(used, own);
  last.a = { ...(last.a ?? {}), "w14:paraId": pid };
  return pid;
}

function upsertCommentEx(extXml: ParsedXml, paraId: string, patch: { parentParaId?: string; done?: boolean }): void {
  const key = paraId.toUpperCase();
  const existing = elements(extXml.root, "w15:commentEx").find((e) => (attr(e, "w15:paraId") ?? "").toUpperCase() === key);
  if (existing) {
    const a: Record<string, string> = { ...(existing.a ?? {}), "w15:paraId": attr(existing, "w15:paraId") ?? paraId };
    if (patch.parentParaId !== undefined) a["w15:paraIdParent"] = patch.parentParaId;
    if (patch.done !== undefined) a["w15:done"] = patch.done ? "1" : "0";
    existing.a = a;
  } else {
    const a: Record<string, string> = { "w15:paraId": paraId };
    if (patch.parentParaId !== undefined) a["w15:paraIdParent"] = patch.parentParaId;
    a["w15:done"] = patch.done ? "1" : "0";
    extXml.root.c = [...(extXml.root.c ?? []), el("w15:commentEx", a)];
  }
}

/** Add a comment (or reply when `parentId` is set) to `word/comments.xml` (+ `commentsExtended.xml`). */
export function addCommentPart(d: EssmanDocument, opts: AddCommentOptions): DocxComment | null {
  const text = opts.text.trim();
  if (!text) return null;

  // Validate parentId before creating/mutating any package part.
  if (opts.parentId !== undefined) {
    const existingPart = d.pkg.relatedPart(d.mainPart, REL_TYPES.comments);
    const existingXml = existingPart ? d.pkg.getXml(existingPart) : undefined;
    if (!existingXml || !elements(existingXml.root, "w:comment").some((c) => attr(c, "w:id") === opts.parentId)) {
      return null;
    }
  }

  const { part: cPart, xml: cXml } = ensureCommentsPart(d);
  const extPartExisting = d.pkg.relatedPart(d.mainPart, REL_TYPES.commentsExtended);
  const extXmlExisting = extPartExisting ? d.pkg.getXml(extPartExisting) : undefined;
  const used = usedParaIds(cXml, extXmlExisting);

  let parentParaId: string | undefined;
  if (opts.parentId !== undefined) {
    const parentEl = elements(cXml.root, "w:comment").find((c) => attr(c, "w:id") === opts.parentId);
    if (!parentEl) return null;
    parentParaId = ensureCommentParaId(parentEl, used, d.pkg.ids);
  }

  const usedIds = new Set(opts.existingIds);
  let maxId = -1;
  for (const c of elements(cXml.root, "w:comment")) {
    usedIds.add(attr(c, "w:id") ?? "");
    const n = parseInt(attr(c, "w:id") ?? "", 10);
    if (Number.isFinite(n)) maxId = Math.max(maxId, n);
  }
  for (const rawId of opts.existingIds ?? []) {
    const n = parseInt(rawId, 10);
    if (Number.isFinite(n)) maxId = Math.max(maxId, n);
  }
  const id = String(d.pkg.ids ? d.pkg.ids.next((n) => usedIds.has(String(n))) : maxId + 1);
  const author = opts.author.trim() || "Author";
  const date = opts.date ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const initials = opts.initials ?? defaultInitials(author);

  const lines = text.split(/\r?\n/);
  let lastParaId = "";
  const paraEls = lines.map((line) => {
    lastParaId = allocParaId(used, d.pkg.ids && ((taken) => d.pkg.ids!.next(taken)));
    const tAttrs = /^\s|\s$|\s\s/.test(line) ? { "xml:space": "preserve" } : null;
    const run = line ? [el("w:r", null, [el("w:t", tAttrs, [line])])] : [];
    return el("w:p", { "w14:paraId": lastParaId }, run);
  });

  const commentEl = el("w:comment", { "w:id": id, "w:author": author, "w:date": date, "w:initials": initials }, paraEls);
  cXml.root.c = [...(cXml.root.c ?? []), commentEl];
  ensureNamespaces(cXml.root);
  d.pkg.setXml(cPart, cXml);

  if (parentParaId !== undefined || extXmlExisting) {
    const { part: extPart, xml: extXml } = ensureCommentsExPart(d);
    if (parentParaId !== undefined && !elements(extXml.root, "w15:commentEx").some((e) => (attr(e, "w15:paraId") ?? "").toUpperCase() === parentParaId!.toUpperCase())) {
      upsertCommentEx(extXml, parentParaId, { done: false });
    }
    upsertCommentEx(extXml, lastParaId, { parentParaId, done: false });
    ensureNamespaces(extXml.root);
    d.pkg.setXml(extPart, extXml);
  }

  return {
    id,
    author,
    date,
    initials,
    text,
    paraId: lastParaId,
    ...(opts.parentId !== undefined ? { parentId: opts.parentId } : {}),
    resolved: false,
  };
}

/** Set a comment's resolved state (`w15:done="1"` or `"0"`) in `word/commentsExtended.xml`. */
export function setCommentResolved(d: EssmanDocument, id: string, resolved: boolean): boolean {
  const cPart = d.pkg.relatedPart(d.mainPart, REL_TYPES.comments);
  const cXml = cPart ? d.pkg.getXml(cPart) : undefined;
  if (!cPart || !cXml) return false;
  const target = elements(cXml.root, "w:comment").find((c) => attr(c, "w:id") === id);
  if (!target) return false;

  const { part: extPart, xml: extXml } = ensureCommentsExPart(d);
  const used = usedParaIds(cXml, extXml);
  const hadParaId = !!commentParaId(target);
  const paraId = ensureCommentParaId(target, used, d.pkg.ids);
  if (!hadParaId) {
    ensureNamespaces(cXml.root);
    d.pkg.setXml(cPart, cXml);
  }

  upsertCommentEx(extXml, paraId, { done: resolved });
  ensureNamespaces(extXml.root);
  d.pkg.setXml(extPart, extXml);
  return true;
}

/** Delete a comment and any nested replies from `word/comments.xml` and `commentsExtended.xml`. Returns all deleted comment ids. */
export function deleteCommentPart(d: EssmanDocument, id: string): string[] {
  const all = readComments(d);
  if (!all.some((c) => c.id === id)) return [];

  // Collect target plus all transitive replies.
  const toDelete = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of all) {
      if (c.parentId && toDelete.has(c.parentId) && !toDelete.has(c.id)) {
        toDelete.add(c.id);
        grew = true;
      }
    }
  }
  const deletedParaIds = new Set(all.filter((c) => toDelete.has(c.id) && c.paraId).map((c) => c.paraId!.toUpperCase()));

  const cPart = d.pkg.relatedPart(d.mainPart, REL_TYPES.comments);
  const cXml = cPart ? d.pkg.getXml(cPart) : undefined;
  if (cPart && cXml) {
    cXml.root.c = (cXml.root.c ?? []).filter((n) => typeof n === "string" || n.n !== "w:comment" || !toDelete.has(attr(n, "w:id") ?? ""));
    d.pkg.setXml(cPart, cXml);
  }

  const extPart = d.pkg.relatedPart(d.mainPart, REL_TYPES.commentsExtended);
  const extXml = extPart ? d.pkg.getXml(extPart) : undefined;
  if (extPart && extXml && deletedParaIds.size) {
    extXml.root.c = (extXml.root.c ?? []).filter((n) => typeof n === "string" || n.n !== "w15:commentEx" || !deletedParaIds.has((attr(n, "w15:paraId") ?? "").toUpperCase()));
    d.pkg.setXml(extPart, extXml);
  }

  return [...toDelete];
}

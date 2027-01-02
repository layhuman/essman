/**
 * The package of a shared (Yjs) document. ADR-0004 describes the format.
 *
 * - "parts": the complete bytes of every part, as before.
 * - "parts.entries": changed entries of parts that are lists of things, laid
 *   over the bytes ("<part>|<entry>" → JSON, "" for a deleted entry).
 * - "parts.stories": a Y.XmlFragment for each header or footer that was opened
 *   for editing ("<part>|<hash of the bytes it was made from>.<Yjs id of the
 *   write that put them there>").
 * - "parts.stamps": who wrote the bytes last. If the hash does not match them,
 *   it was a version of essman that does not know this format.
 */
import * as Y from "yjs";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirror } from "y-prosemirror";
import { type IdSource, OpcPackage, child, elements } from "@essman/ooxml";
import { hasUnknownAtomMarks, restoreAtomMarks, schema } from "@essman/model";
import { Fragment, type Node as PMNode } from "prosemirror-model";
import { type EssmanDocument, fromPackage, mergePart, readStory, splitPart, writeStory } from "@essman/docx";

export interface SharedNames {
  /** Name of the Y.XmlFragment holding the body. Default "body". */
  fragment?: string;
  /** Name of the Y.Map holding package parts. Default "parts". */
  parts?: string;
}

interface Stamp {
  /** Hash of the bytes that were written with this stamp. */
  h: string;
  /** Key of the story fragment that they were written from. */
  g?: string;
}

/** FNV-1a. */
function hash32(data: Uint8Array | string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) h = Math.imul(h ^ (typeof data === "string" ? data.charCodeAt(i) : data[i]!), 0x01000193);
  return h >>> 0;
}

const hashOf = (bytes: Uint8Array) => `${hash32(bytes).toString(36)}.${bytes.length.toString(36)}`;

const relsOf = (part: string) => OpcPackage.relsPathFor(part);

/** Ids for things created in this session (ADR-0004, point 6). */
class SessionIds implements IdSource {
  private block = 0;
  private used = 1024;

  next(taken: (id: number) => boolean): number {
    for (;;) {
      if (this.used === 1024) {
        this.block = 1 + Math.floor(Math.random() * (2 ** 20 - 1));
        this.used = 0;
      }
      const id = this.block * 1024 + this.used++;
      if (!taken(id)) return id;
    }
  }

  stable(what: string, taken: (id: number) => boolean): number {
    let id = hash32(what) % 2 ** 30 || 1;
    while (taken(id)) id = (id % (2 ** 30 - 1)) + 1;
    return id;
  }
}

/** Yjs type-checks binary content against this realm's Uint8Array. */
function toYBytes(b: Uint8Array): Uint8Array {
  return b.constructor === Uint8Array ? b : new Uint8Array(b);
}

/** document.xml with an empty body (keeping the final w:sectPr). */
function shellOnly(pkg: OpcPackage, part: string): Uint8Array {
  const xml = pkg.getXml(part)!;
  const body = child(xml.root, "w:body");
  if (body) {
    const kids = elements(body);
    const last = kids[kids.length - 1];
    body.c = last?.n === "w:sectPr" ? [last] : [];
  }
  const p = new OpcPackage();
  p.setXml(part, xml);
  return p.getBytes(part)!;
}

/**
 * What a fragment holds, as an open view shows it. Two people who each delete
 * one of a cell's two paragraphs leave an empty cell: the binding of a view
 * removes such a node, and so does this, so that it makes no difference whether
 * anybody has the text open.
 */
function docOf(fragment: Y.XmlFragment): PMNode {
  const withoutEmpty = (node: PMNode): PMNode => {
    if (node.isLeaf || node.isTextblock) return node;
    const kids: PMNode[] = [];
    node.forEach((c) => {
      const kid = withoutEmpty(c);
      if (kid.childCount || kid.type.validContent(Fragment.empty)) kids.push(kid);
    });
    return node.copy(Fragment.from(kids));
  };
  const doc = restoreAtomMarks(withoutEmpty(yXmlFragmentToProsemirror(schema, fragment)));
  return doc.childCount ? doc : schema.nodes.doc.create(null, [schema.nodes.paragraph.create()]);
}

export class SharedPackage {
  /** The package as everybody sees it, kept up to date. Changes made to it are shared. */
  readonly pkg = new OpcPackage();
  /** Called after parts were changed by somebody else, or by an edit of a story fragment. */
  onChange?: (parts: string[]) => void;

  private readonly parts: Y.Map<Uint8Array>;
  private readonly entries: Y.Map<string>;
  private readonly stories: Y.Map<Y.XmlFragment>;
  private readonly stamps: Y.Map<Stamp>;
  /** The package is being brought up to date: do not share what changes in it. */
  private updating = false;
  /** The story that is being written from its fragment. */
  private writingStory?: { part: string; key: string };

  constructor(private readonly ydoc: Y.Doc, name = "parts") {
    this.parts = ydoc.getMap(name);
    this.entries = ydoc.getMap(`${name}.entries`);
    this.stories = ydoc.getMap(`${name}.stories`);
    this.stamps = ydoc.getMap(`${name}.stamps`);
    this.pkg.ids = new SessionIds();
    this.update(this.parts.keys());
    this.pkg.onChange = (part, data) => this.write(part, data);
    ydoc.on("afterTransaction", this.afterTransaction);
  }

  destroy() {
    this.ydoc.off("afterTransaction", this.afterTransaction);
    this.pkg.onChange = undefined;
  }

  /** Replace every part by those of `d`, without its body. */
  replace(d: EssmanDocument) {
    this.ydoc.transact(() => {
      for (const map of [this.parts, this.entries, this.stories, this.stamps]) map.clear();
      for (const [part, bytes] of d.pkg.parts) this.parts.set(part, toYBytes(part === d.mainPart ? shellOnly(d.pkg, part) : bytes));
    }, this);
    this.updating = true;
    this.pkg.parts.clear();
    for (const [part, bytes] of this.parts.entries()) this.pkg.parts.set(part, bytes);
    this.updating = false;
  }

  // -- reading ---------------------------------------------------------------

  /** Bring parts of the package up to date with the shared document. */
  private update(parts: Iterable<string>) {
    const overlays = new Map<string, Map<string, string>>();
    for (const [key, value] of this.entries.entries()) {
      const at = key.indexOf("|");
      const part = key.slice(0, at);
      if (!overlays.has(part)) overlays.set(part, new Map());
      overlays.get(part)!.set(key.slice(at + 1), value);
    }
    this.updating = true;
    try {
      const names = [...parts];
      for (const part of names) {
        const bytes = this.parts.get(part);
        if (bytes) this.pkg.parts.set(part, this.merged(part, bytes, overlays.get(part)));
        else this.pkg.parts.delete(part);
      }
      // Stories need the relationships of their part, so they come second.
      for (const part of names) if (this.storyOf(part)) this.writeFromFragment(part);
    } finally {
      this.updating = false;
    }
  }

  private merged(part: string, bytes: Uint8Array, changes: Map<string, string> | undefined): Uint8Array {
    if (!changes) return bytes;
    try {
      const p = new OpcPackage();
      p.parts.set(part, bytes);
      const xml = p.getXml(part)!;
      if (!splitPart(xml)) return bytes;
      const merged = mergePart(xml, changes, !this.isOurs(part, bytes));
      if (!merged) return bytes;
      p.setXml(part, merged);
      return p.getBytes(part)!;
    } catch {
      return bytes; // Not XML, or damaged entries: what was written last.
    }
  }

  /** Whether the bytes were written together with their stamp, or never since the document was shared. */
  private isOurs(part: string, bytes: Uint8Array): boolean {
    const stamp = this.stamps.get(part);
    return !!stamp && stamp.h === hashOf(bytes);
  }

  /** The key of the fragment that the part is written from, if somebody edited it. */
  private storyOf(part: string): string | undefined {
    const bytes = this.parts.get(part);
    const key = bytes && this.isOurs(part, bytes) ? this.stamps.get(part)!.g : undefined;
    return key && this.stories.has(key) ? key : undefined;
  }

  /** The content of a story fragment; null if this version cannot read it. It is shared data: a newer essman or a faulty program may have written it. */
  private readFragment(key: string): PMNode | null {
    const fragment: unknown = this.stories.get(key);
    if (!(fragment instanceof Y.XmlFragment) || fragment instanceof Y.XmlElement) return null;
    try {
      const doc = docOf(fragment);
      return hasValidStoryAttrs(doc) ? doc : null;
    } catch {
      return null;
    }
  }

  /** Write a part from its fragment. If that cannot be read, the part keeps the bytes that were written last. */
  private writeFromFragment(part: string, key = this.storyOf(part)) {
    const doc = key && this.pkg.has(part) ? this.readFragment(key) : null;
    if (!doc) return;
    this.writingStory = { part, key: key! };
    try {
      doc.check();
      this.pkg.setXml(part, writeStory(doc, this.pkg, part));
    } catch {
      // Attributes of the wrong form: the same.
    } finally {
      this.writingStory = undefined;
    }
  }

  private readonly afterTransaction = (tr: Y.Transaction) => {
    if (tr.origin === this) return;
    const names = new Set<string>();
    const edited = new Map<string, string>();
    const keysOf = (map: Y.AbstractType<any>) => [...(tr.changed.get(map) ?? [])].filter((k): k is string => k !== null);
    for (const k of [...keysOf(this.parts), ...keysOf(this.stamps)]) names.add(k);
    for (const k of keysOf(this.entries)) names.add(k.slice(0, k.indexOf("|")));
    for (const k of keysOf(this.stories)) names.add(storyPart(k));
    for (const type of tr.changedParentTypes.keys()) {
      const key = type.parent === (this.stories as unknown) ? type._item?.parentSub : null;
      if (key) edited.set(storyPart(key), key);
    }
    if (tr.local) {
      // An edit or an undo of a header or footer here: write the part, and share it.
      for (const [part, key] of edited) if (key === this.storyKey(part)) this.writeFromFragment(part, key);
    } else {
      for (const part of edited.keys()) names.add(part);
    }
    // A story refers to its relationships.
    for (const part of [...this.stamps.keys()]) if (names.has(relsOf(part))) names.add(part);
    if (names.size) this.update(names);
    for (const part of edited.keys()) names.add(part);
    if (names.size) this.onChange?.([...names]);
  };

  // -- writing ---------------------------------------------------------------

  /** Share a change that was made to the package. */
  private write(part: string, data: Uint8Array | undefined) {
    if (this.updating) return;
    this.ydoc.transact(() => {
      const prefix = `${part}|`;
      const stored = new Map<string, string>();
      for (const [key, value] of this.entries.entries()) if (key.startsWith(prefix)) stored.set(key.slice(prefix.length), value);
      const before = this.parts.get(part);
      const now = data && !part.includes("|") ? split(part, data) : null;
      const old = now && before ? split(part, this.merged(part, before, stored)) : null;
      if (now && (old || !before)) {
        for (const [key, value] of now) if (old?.get(key) !== value || (stored.has(key) && stored.get(key) !== value)) this.entries.set(prefix + key, value);
        for (const key of new Set([...(old?.keys() ?? []), ...stored.keys()])) if (!now.has(key) && stored.get(key) !== "") this.entries.set(prefix + key, "");
      } else {
        for (const key of stored.keys()) this.entries.delete(prefix + key);
      }
      // Writing a story can also add relationships, which are another part.
      const story = this.writingStory?.part === part ? this.writingStory.key : undefined;
      if (data) {
        const bytes = toYBytes(data);
        this.parts.set(part, bytes);
        if (now || story) this.stamps.set(part, { h: hashOf(bytes), ...(story ? { g: story } : {}) });
        else this.stamps.delete(part);
      } else {
        this.parts.delete(part);
        this.stamps.delete(part);
      }
    }, this);
  }

  // -- headers and footers ---------------------------------------------------

  /** The key of the fragment that holds, or will hold, the part's content. */
  private storyKey(part: string): string | undefined {
    const bytes = this.parts.get(part);
    if (!bytes) return undefined;
    // The same bytes can be written again later, after the fragment was edited or removed: that needs a new one.
    const { client, clock } = this.parts._map.get(part)!.id;
    return this.storyOf(part) ?? `${part}|${hashOf(bytes)}.${client}.${clock}`;
  }

  /** The shared content of a header or footer, for editing; undefined if this version cannot read it. */
  story(part: string): Y.XmlFragment | undefined {
    const key = this.storyKey(part);
    if (!key) throw new Error(`Missing story part ${part}`);
    if (!this.stories.has(key)) {
      const doc = readStory(this.pkg, part);
      // Everybody who opens this part makes the same update, which counts once.
      const build = (client: number) => {
        const temp = new Y.Doc();
        temp.clientID = client;
        const fragment = new Y.XmlFragment();
        temp.getMap(this.nameOf(this.stories)).set(key, fragment);
        prosemirrorToYXmlFragment(doc, fragment);
        const update = Y.encodeStateAsUpdate(temp);
        temp.destroy();
        return update;
      };
      Y.applyUpdate(this.ydoc, build(hash32(build(1)) || 1), this);
    }
    const doc = this.readFragment(key);
    if (!doc) return undefined;
    try {
      // What the view and export will do with each node and mark: attributes of the wrong form throw here, and not in it.
      doc.check();
      if (!hasValidStoryAttrs(doc)) return undefined;
      doc.descendants((node) => {
        node.type.spec.toDOM?.(node);
        for (const mark of node.marks) mark.type.spec.toDOM?.(mark, node.isInline);
      });
      writeStory(doc, this.pkg.clone(), part);
    } catch {
      return undefined;
    }
    return this.stories.get(key);
  }

  /** Whether `fragment` still holds the part's content. An older essman, or loading another document, replaces it. */
  isCurrent(part: string, fragment: Y.XmlFragment | undefined): boolean {
    const key = this.storyKey(part);
    return !!fragment && !!key && this.stories.get(key) === fragment;
  }

  /** Whether the part is written from a shared fragment. */
  isStory(part: string): boolean {
    return this.storyOf(part) !== undefined;
  }

  private nameOf(type: Y.AbstractType<any>): string {
    for (const [name, t] of this.ydoc.share) if (t === type) return name;
    throw new Error("Not a shared type of this document");
  }
}

/** The part that a key of "parts.stories" belongs to. A part's name can hold a bar itself; what follows it here cannot. */
const storyPart = (key: string) => key.slice(0, key.lastIndexOf("|"));

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStrRecord = (v: unknown): v is Record<string, string> =>
  isPlainObject(v) && Object.values(v).every((x) => typeof x === "string");
const isXEl = (v: unknown): v is Record<string, unknown> => {
  if (!isPlainObject(v) || typeof v.n !== "string") return false;
  if ("a" in v && v.a !== undefined && !isStrRecord(v.a)) return false;
  if ("c" in v && v.c !== undefined) {
    if (!Array.isArray(v.c)) return false;
    for (const c of v.c) {
      if (typeof c !== "string" && !isXEl(c)) return false;
    }
  }
  return true;
};
const isPropList = (v: unknown) => v === null || (Array.isArray(v) && v.every(isXEl));
const isStrMap = (v: unknown) => v === null || isStrRecord(v);

function hasValidStoryAttrs(doc: PMNode): boolean {
  let ok = true;
  doc.descendants((node) => {
    if (!ok) return false;
    const a = node.attrs;
    for (const k of ["pPr", "tblPr", "trPr", "tcPr"]) {
      if (k in a && !isPropList(a[k])) { ok = false; return false; }
    }
    for (const k of ["x", "tblGrid", "tblPrEx", "sdtPr", "sdtEndPr"]) {
      if (k in a && a[k] !== null && !isXEl(a[k])) { ok = false; return false; }
    }
    if ((node.type.name === "opaque_block" || node.type.name === "opaque_inline") && !isXEl(a.x)) {
      ok = false;
      return false;
    }
    for (const k of ["xa", "a"]) {
      if (k in a && !isStrMap(a[k])) { ok = false; return false; }
    }
    if ("para" in a && typeof a.para !== "boolean") { ok = false; return false; }
    if ("m" in a && hasUnknownAtomMarks(node)) { ok = false; return false; }
    for (const mark of node.marks) {
      const ma = mark.attrs;
      if ("rPr" in ma && !isPropList(ma.rPr)) { ok = false; return false; }
      if ("a" in ma && !isStrMap(ma.a)) { ok = false; return false; }
      if ("href" in ma && ma.href !== null && typeof ma.href !== "string") { ok = false; return false; }
      if ("n" in ma && typeof ma.n !== "string") { ok = false; return false; }
    }
    return true;
  });
  return ok;
}

function split(part: string, bytes: Uint8Array): Map<string, string> | null {
  if (!/\.(xml|rels)$/i.test(part)) return null;
  const p = new OpcPackage();
  p.parts.set(part, bytes);
  try {
    return splitPart(p.getXml(part)!);
  } catch {
    return null;
  }
}

/** Put a document into a Yjs document, unless that already holds one. */
export function seedSharedDocument(ydoc: Y.Doc, d: EssmanDocument, names: SharedNames = {}): void {
  const fragment = ydoc.getXmlFragment(names.fragment ?? "body");
  const parts = ydoc.getMap<Uint8Array>(names.parts ?? "parts");
  if (parts.size) return;
  ydoc.transact(() => {
    // Share every part; the body lives in the fragment, so strip it from document.xml.
    for (const [name, bytes] of d.pkg.parts) parts.set(name, toYBytes(name === d.mainPart ? shellOnly(d.pkg, name) : bytes));
    if (fragment.length === 0) prosemirrorToYXmlFragment(d.doc, fragment);
  });
}

/**
 * The document that a Yjs document holds, ready for `exportDocx`; null if it
 * holds none. Works without a DOM, so a server can export what is being edited.
 */
export function readSharedDocument(ydoc: Y.Doc, names: SharedNames = {}): EssmanDocument | null {
  const shared = new SharedPackage(ydoc, names.parts);
  shared.destroy();
  shared.pkg.ids = undefined;
  if (!shared.pkg.parts.size) return null;
  return { ...fromPackage(shared.pkg), doc: docOf(ydoc.getXmlFragment(names.fragment ?? "body")) };
}

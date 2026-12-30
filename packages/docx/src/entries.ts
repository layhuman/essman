/**
 * Package parts that are lists of independent things (numbering, comments,
 * relationships, styles...) as keyed entries, so that two people's changes to
 * one part can be merged entry by entry. See ADR-0004.
 */
import { type ParsedXml, type XElement, type XNode, SETTINGS_ORDER, attr } from "@essman/ooxml";
import { ensureNamespaces } from "./namespaces.js";

interface PartKind {
  /** The attributes that identify an entry, by element name. Others are identified by their name alone. */
  ids: Record<string, string | string[]>;
  /** Where an element belongs among its siblings: a lower rank comes first. */
  rank?: (name: string) => number;
}

const byOrder = (...names: string[]) => (name: string) => {
  const i = names.indexOf(name);
  return i < 0 ? names.length : i;
};

/** Splittable parts, by their root element. */
const KINDS: Record<string, PartKind> = {
  "w:numbering": {
    ids: { "w:numPicBullet": "w:numPicBulletId", "w:abstractNum": "w:abstractNumId", "w:num": "w:numId" },
    rank: byOrder("w:numPicBullet", "w:abstractNum", "w:num"),
  },
  "w:comments": { ids: { "w:comment": "w:id" } },
  "w15:commentsEx": { ids: { "w15:commentEx": "w15:paraId" } },
  "w:styles": { ids: { "w:style": "w:styleId" }, rank: byOrder("w:docDefaults", "w:latentStyles") },
  "w:settings": {
    // The settings that can be there more than once.
    ids: { "w:activeWritingStyle": ["w:lang", "w:vendorID", "w:dllVersion"], "w:attachedSchema": "w:val", "w:smartTagType": ["w:namespaceuri", "w:name"] },
    rank: (name) => SETTINGS_ORDER.get(name) ?? SETTINGS_ORDER.size,
  },
  Relationships: { ids: { Relationship: "Id" } },
  Types: { ids: { Default: "Extension", Override: "PartName" }, rank: byOrder("Default") },
};
/** Ids that mean the same in upper and lower case. */
const CASELESS = new Set(["w15:paraId", "Extension", "PartName"]);

function entryKey(kind: PartKind, e: XElement): string | null {
  const idAttr = Object.prototype.hasOwnProperty.call(kind.ids, e.n) ? kind.ids[e.n]! : undefined;
  if (!idAttr) return e.n;
  if (typeof idAttr !== "string") return `${e.n}:${JSON.stringify(idAttr.map((a) => attr(e, a) ?? null))}`;
  const id = attr(e, idAttr);
  return id === undefined ? null : `${e.n}:${CASELESS.has(idAttr) ? id.toLowerCase() : id}`;
}

/**
 * The entries of a part, by key, as JSON. Null if it is not a part of this
 * sort, or if its entries cannot be told apart.
 */
export function splitPart(xml: ParsedXml): Map<string, string> | null {
  const kind = Object.prototype.hasOwnProperty.call(KINDS, xml.root.n) ? KINDS[xml.root.n]! : undefined;
  if (!kind) return null;
  const out = new Map<string, string>();
  for (const c of xml.root.c ?? []) {
    const key = typeof c === "string" ? null : entryKey(kind, c);
    if (key === null || out.has(key)) return null;
    out.set(key, JSON.stringify(c));
  }
  return out;
}

/**
 * Lay `changes` (entries as JSON, "" for a deleted one) over a part that
 * `splitPart` can split. Returns the changed part, or null if nothing changed.
 * With `keepOwn`, an entry that the part has stays as it is there, also if
 * `changes` deletes it.
 */
export function mergePart(xml: ParsedXml, changes: ReadonlyMap<string, string>, keepOwn = false): ParsedXml | null {
  const kind = KINDS[xml.root.n]!;
  const rank = kind.rank ?? (() => 0);
  const left = new Map(changes);
  let changed = false;
  const kids: XNode[] = [];
  for (const c of xml.root.c ?? []) {
    const key = entryKey(kind, c as XElement)!;
    const change = left.get(key);
    left.delete(key);
    if (change === undefined || keepOwn || change === JSON.stringify(c)) {
      kids.push(c);
      continue;
    }
    changed = true;
    if (change !== "") kids.push(JSON.parse(change) as XElement);
  }
  // Everybody must arrive at the same order, whoever added what first.
  for (const key of [...left.keys()].sort()) {
    if (left.get(key) === "") continue;
    const e = JSON.parse(left.get(key)!) as XElement;
    let at = kids.length;
    while (at > 0 && rank((kids[at - 1] as XElement).n) > rank(e.n)) at--;
    kids.splice(at, 0, e);
    changed = true;
  }
  if (!changed) return null;
  const root: XElement = { ...xml.root, ...(xml.root.a ? { a: { ...xml.root.a } } : {}), c: kids };
  ensureNamespaces(root);
  return { declaration: xml.declaration, root };
}

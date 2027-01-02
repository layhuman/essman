/**
 * A tiny, lossless, JSON-friendly XML tree.
 *
 * essman keeps every piece of WordprocessingML it does not understand as an
 * `XNode`, so it can be written back byte-for-byte equivalent. XNodes are plain
 * JSON, which means they can live inside ProseMirror attributes and Yjs
 * documents without any custom serialization.
 */
import { DOMParser } from "@xmldom/xmldom";

/** An XML element: name (with prefix), attributes and children. */
export interface XElement {
  /** Qualified name, e.g. `w:p`. */
  n: string;
  /** Attributes by qualified name, in document order. */
  a?: Record<string, string>;
  /** Child nodes. Strings are text nodes. */
  c?: XNode[];
}

export type XNode = XElement | string;

export interface ParsedXml {
  /** The XML declaration, e.g. `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`. */
  declaration: string | null;
  root: XElement;
}

const DECL_RE = /^\uFEFF?\s*(<\?xml[^?]*\?>)/;

export function parseXml(source: string): ParsedXml {
  const declMatch = DECL_RE.exec(source);
  const doc = new DOMParser({
    onError: (level: string, msg: string) => {
      if (level === "fatalError") throw new Error(`XML parse error: ${msg}`);
    },
  }).parseFromString(source, "text/xml");
  const rootEl = doc.documentElement;
  if (!rootEl) throw new Error("XML has no root element");
  return { declaration: declMatch ? declMatch[1] : null, root: convert(rootEl) as XElement };
}

// Minimal structural view of the DOM nodes xmldom gives us.
interface DomLike {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  attributes?: { length: number; item(i: number): { nodeName: string; nodeValue: string | null } | null };
  childNodes: { length: number; item(i: number): DomLike | null };
}

function convert(node: DomLike): XNode | null {
  if (node.nodeType === 3 || node.nodeType === 4) return node.nodeValue ?? "";
  if (node.nodeType !== 1) return null; // comments, processing instructions
  const out: XElement = { n: node.nodeName };
  const attrs = node.attributes;
  if (attrs && attrs.length) {
    out.a = {};
    for (let i = 0; i < attrs.length; i++) {
      const at = attrs.item(i)!;
      out.a[at.nodeName] = at.nodeValue ?? "";
    }
  }
  const kids: XNode[] = [];
  let hasElement = false;
  for (let i = 0; i < node.childNodes.length; i++) {
    const k = convert(node.childNodes.item(i)!);
    if (k === null) continue;
    if (typeof k !== "string") hasElement = true;
    kids.push(k);
  }
  // Whitespace between elements is formatting, not content. Text inside a
  // text-only element (e.g. `<w:t> </w:t>`) is always kept.
  const filtered = hasElement ? kids.filter((k) => typeof k !== "string" || k.trim() !== "") : kids;
  if (filtered.length) out.c = mergeText(filtered);
  return out;
}

function mergeText(nodes: XNode[]): XNode[] {
  const out: XNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (typeof n === "string" && typeof last === "string") out[out.length - 1] = last + n;
    else out.push(n);
  }
  return out;
}

export function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;")
    .replace(/\t/g, "&#9;");
}

export function serializeNode(node: XNode): string {
  if (typeof node === "string") return escapeText(node);
  let s = "<" + node.n;
  if (node.a) for (const k in node.a) s += ` ${k}="${escapeAttr(node.a[k])}"`;
  if (!node.c || node.c.length === 0) return s + "/>";
  s += ">";
  for (const c of node.c) s += serializeNode(c);
  return s + "</" + node.n + ">";
}

export function serializeXml(parsed: ParsedXml): string {
  const decl = parsed.declaration ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return decl + "\r\n" + serializeNode(parsed.root);
}

// ---------------------------------------------------------------------------
// Query & construction helpers
// ---------------------------------------------------------------------------

export function isElement(n: XNode | undefined | null): n is XElement {
  return !!n && typeof n === "object" && !Array.isArray(n) && typeof (n as XElement).n === "string";
}

export function elements(el: XElement | undefined | null, name?: string): XElement[] {
  if (!isElement(el) || !Array.isArray(el.c)) return [];
  return el.c.filter((c): c is XElement => isElement(c) && (name === undefined || c.n === name));
}

export function child(el: XElement | undefined | null, name: string): XElement | undefined {
  if (!isElement(el) || !Array.isArray(el.c)) return undefined;
  for (const c of el.c) if (isElement(c) && c.n === name) return c;
  return undefined;
}

/** Find the first descendant (depth-first) matching a name or predicate. */
export function findDeep(el: XElement, pred: string | ((e: XElement) => boolean)): XElement | undefined {
  if (!isElement(el) || !Array.isArray(el.c)) return undefined;
  const test = typeof pred === "string" ? (e: XElement) => e.n === pred : pred;
  for (const c of el.c) {
    if (!isElement(c)) continue;
    if (test(c)) return c;
    const r = findDeep(c, test);
    if (r) return r;
  }
  return undefined;
}

export function attr(el: XElement | undefined | null, name: string): string | undefined {
  if (!isElement(el)) return undefined;
  const a = el.a;
  if (!a || typeof a !== "object" || Array.isArray(a) || !Object.hasOwn(a, name)) return undefined;
  const v = a[name];
  return typeof v === "string" ? v : undefined;
}

/** Concatenated text of all descendants. */
export function textContent(node: XNode): string {
  if (typeof node === "string") return node;
  if (!isElement(node) || !Array.isArray(node.c)) return "";
  return node.c.map(textContent).join("");
}

export function el(n: string, a?: Record<string, string | undefined | null> | null, c?: XNode[]): XElement {
  const out: XElement = { n };
  if (a) {
    const clean: Record<string, string> = {};
    let any = false;
    for (const k in a) {
      const v = a[k];
      if (v !== undefined && v !== null) {
        clean[k] = v;
        any = true;
      }
    }
    if (any) out.a = clean;
  }
  if (c && c.length) out.c = c;
  return out;
}

export function clone<T extends XNode>(n: T): T {
  return JSON.parse(JSON.stringify(n)) as T;
}

/** Structural equality of two XNodes (attribute order-insensitive). */
export function xmlEqual(a: XNode | undefined, b: XNode | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (!isElement(a) || !isElement(b)) return false;
  if (a.n !== b.n) return false;
  const aa = a.a && typeof a.a === "object" && !Array.isArray(a.a) ? a.a : {};
  const ba = b.a && typeof b.a === "object" && !Array.isArray(b.a) ? b.a : {};
  const ak = Object.keys(aa);
  if (ak.length !== Object.keys(ba).length) return false;
  for (const k of ak) if (!Object.hasOwn(ba, k) || aa[k] !== ba[k]) return false;
  const ac = Array.isArray(a.c) ? a.c : [];
  const bc = Array.isArray(b.c) ? b.c : [];
  if (ac.length !== bc.length) return false;
  for (let i = 0; i < ac.length; i++) if (!xmlEqual(ac[i], bc[i])) return false;
  return true;
}

/**
 * XML namespace repair on export: ensures every known namespace prefix used by
 * an element or attribute in a written XML tree is declared on the root when no
 * ancestor already declares it.
 */
import { type XElement, ROOT_NS_ATTRS } from "@essman/ooxml";

export function ensureNamespaces(root: XElement): void {
  const missing = new Set<string>();
  walk(root, new Set<string>(), missing);
  for (const p of missing) {
    const attrName = "xmlns:" + p;
    if (Object.prototype.hasOwnProperty.call(ROOT_NS_ATTRS, attrName)) {
      (root.a ??= {})[attrName] = ROOT_NS_ATTRS[attrName];
    }
  }
}

function walk(e: XElement, declared: Set<string>, missing: Set<string>): void {
  let scope = declared;
  if (e.a) {
    for (const k in e.a) {
      if (k.startsWith("xmlns:")) {
        const p = k.slice(6);
        if (p && !scope.has(p)) {
          if (scope === declared) scope = new Set(declared);
          scope.add(p);
        }
      }
    }
  }

  checkPrefix(e.n, scope, missing);
  if (e.a) {
    for (const k in e.a) checkPrefix(k, scope, missing);
  }

  if (e.c) {
    for (const c of e.c) {
      if (typeof c !== "string") walk(c, scope, missing);
    }
  }
}

function checkPrefix(qname: string, scope: Set<string>, missing: Set<string>): void {
  const colon = qname.indexOf(":");
  if (colon <= 0) return;
  const p = qname.slice(0, colon);
  if (p === "xmlns" || p === "xml" || scope.has(p)) return;
  missing.add(p);
}

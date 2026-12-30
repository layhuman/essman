/**
 * Open Packaging Conventions (the zip container behind .docx).
 *
 * `OpcPackage` holds every part as raw bytes. essman only rewrites the parts it
 * edits (usually just `word/document.xml`); everything else is written back
 * untouched, which is the foundation of lossless round-tripping.
 */
import { unzipSync, zipSync, strFromU8, strToU8, type Zippable } from "fflate";
import { type ParsedXml, type XElement, parseXml, serializeXml, elements, attr, el } from "./xml.js";

export const REL_TYPES = {
  officeDocument: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  styles: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
  numbering: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
  theme: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme",
  settings: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings",
  fontTable: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable",
  hyperlink: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  header: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
  footer: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
  footnotes: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes",
  endnotes: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes",
  comments: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
  commentsExtended: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
} as const;

export interface Relationship {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

/**
 * Where a package takes new ids from. A shared document needs ids that two
 * people creating something at the same moment do not both choose.
 */
export interface IdSource {
  /** An unused id that nobody else gets. */
  next(taken: (id: number) => boolean): number;
  /** The id for something that everybody must give the same id, described by `what`. */
  stable(what: string, taken: (id: number) => boolean): number;
}

export class OpcPackage {
  /** Part name (no leading slash, e.g. `word/document.xml`) → bytes. Insertion order is zip order. */
  readonly parts = new Map<string, Uint8Array>();

  /** Called after a part is written or deleted (used to share parts with collaborators). */
  onChange?: (partName: string, data: Uint8Array | undefined) => void;

  /** Set for shared documents; otherwise new ids count on from those in use. */
  ids?: IdSource;

  static fromZip(data: Uint8Array | ArrayBuffer): OpcPackage {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const files = unzipSync(bytes);
    const pkg = new OpcPackage();
    for (const name of Object.keys(files)) {
      if (name.endsWith("/")) continue; // directory entries
      pkg.parts.set(name, files[name]);
    }
    if (!pkg.parts.has("[Content_Types].xml")) throw new Error("Not an OPC package: missing [Content_Types].xml");
    return pkg;
  }

  toZip(): Uint8Array {
    const z: Zippable = {};
    // [Content_Types].xml first, as Office does.
    const ct = this.parts.get("[Content_Types].xml");
    if (ct) z["[Content_Types].xml"] = [ct, { level: 6 }];
    for (const [name, data] of this.parts) {
      if (name === "[Content_Types].xml") continue;
      const stored = /\.(png|jpe?g|gif|emf|wmf|tiff?|bmp|svg|webp)$/i.test(name);
      z[name] = [data, { level: stored ? 0 : 6 }];
    }
    return zipSync(z);
  }

  clone(): OpcPackage {
    const p = new OpcPackage();
    for (const [k, v] of this.parts) p.parts.set(k, v);
    return p;
  }

  has(name: string): boolean {
    return this.parts.has(stripSlash(name));
  }

  getBytes(name: string): Uint8Array | undefined {
    return this.parts.get(stripSlash(name));
  }

  getText(name: string): string | undefined {
    const b = this.getBytes(name);
    return b ? strFromU8(b) : undefined;
  }

  getXml(name: string): ParsedXml | undefined {
    const t = this.getText(name);
    return t === undefined ? undefined : parseXml(t);
  }

  setBytes(name: string, data: Uint8Array): void {
    const n = stripSlash(name);
    this.parts.set(n, data);
    this.onChange?.(n, data);
  }

  deletePart(name: string): void {
    const n = stripSlash(name);
    if (this.parts.delete(n)) this.onChange?.(n, undefined);
  }

  setText(name: string, text: string): void {
    this.setBytes(name, strToU8(text));
  }

  setXml(name: string, xml: ParsedXml): void {
    this.setText(name, serializeXml(xml));
  }

  // -- relationships ---------------------------------------------------------

  /** Path of the .rels part for a given source part (`""` for the package). */
  static relsPathFor(partName: string): string {
    const p = stripSlash(partName);
    if (!p) return "_rels/.rels";
    const i = p.lastIndexOf("/");
    return `${p.slice(0, i + 1)}_rels/${p.slice(i + 1)}.rels`;
  }

  getRelationships(partName: string): Relationship[] {
    const x = this.getXml(OpcPackage.relsPathFor(partName));
    if (!x) return [];
    return elements(x.root, "Relationship").map((r) => ({
      id: attr(r, "Id")!,
      type: attr(r, "Type")!,
      target: attr(r, "Target")!,
      targetMode: attr(r, "TargetMode"),
    }));
  }

  /** Add a relationship and return its id. Reuses an identical existing one. */
  addRelationship(partName: string, type: string, target: string, external = false): string {
    const relsPath = OpcPackage.relsPathFor(partName);
    const x =
      this.getXml(relsPath) ??
      ({
        declaration: null,
        root: el("Relationships", { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" }),
      } as ParsedXml);
    const rels = elements(x.root, "Relationship");
    const existing = rels.find(
      (r) => attr(r, "Type") === type && attr(r, "Target") === target && (attr(r, "TargetMode") === "External") === external,
    );
    if (existing) return attr(existing, "Id")!;
    const used = new Set(rels.map((r) => attr(r, "Id")));
    let n = rels.length + 1;
    if (this.ids) n = this.ids.stable(`${type}|${target}|${external}`, (i) => used.has(`rId${i}`));
    else while (used.has(`rId${n}`)) n++;
    const id = `rId${n}`;
    x.root.c = [...(x.root.c ?? []), el("Relationship", { Id: id, Type: type, Target: target, TargetMode: external ? "External" : undefined })];
    this.setXml(relsPath, x);
    return id;
  }

  /** Resolve a relationship target to a part name. */
  resolveTarget(sourcePart: string, target: string): string {
    if (target.startsWith("/")) return target.slice(1);
    const base = stripSlash(sourcePart);
    const dir = base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : "";
    const segs = (dir + target).split("/");
    const out: string[] = [];
    for (const s of segs) {
      if (s === "..") out.pop();
      else if (s !== "." && s !== "") out.push(s);
    }
    return out.join("/");
  }

  /** Part name of the main document (`word/document.xml` normally). */
  mainDocumentPart(): string {
    const rel = this.getRelationships("").find((r) => r.type === REL_TYPES.officeDocument || r.type.endsWith("/officeDocument"));
    if (!rel) throw new Error("Package has no officeDocument relationship");
    return this.resolveTarget("", rel.target);
  }

  /** Find a part related to `source` by relationship type. */
  relatedPart(source: string, type: string): string | undefined {
    const rel = this.getRelationships(source).find((r) => r.type === type && r.targetMode !== "External");
    return rel ? this.resolveTarget(source, rel.target) : undefined;
  }

  /** Make sure a content type exists for the part (by extension default or override). */
  ensureContentType(partName: string, contentType: string): void {
    const x = this.getXml("[Content_Types].xml")!;
    const name = "/" + stripSlash(partName);
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    const kids = elements(x.root);
    if (kids.some((k) => k.n === "Override" && attr(k, "PartName") === name)) return;
    if (kids.some((k) => k.n === "Default" && attr(k, "Extension")?.toLowerCase() === ext && attr(k, "ContentType") === contentType)) return;
    x.root.c = [...(x.root.c ?? []), el("Override", { PartName: name, ContentType: contentType })];
    this.setXml("[Content_Types].xml", x);
  }

  ensureDefaultContentType(ext: string, contentType: string): void {
    const x = this.getXml("[Content_Types].xml")!;
    const kids = elements(x.root);
    if (kids.some((k) => k.n === "Default" && attr(k, "Extension")?.toLowerCase() === ext.toLowerCase())) return;
    const d = el("Default", { Extension: ext, ContentType: contentType });
    // Defaults must come before Overrides.
    const firstOverride = (x.root.c ?? []).findIndex((k) => typeof k !== "string" && k.n === "Override");
    const c = [...(x.root.c ?? [])];
    c.splice(firstOverride < 0 ? c.length : firstOverride, 0, d);
    x.root.c = c;
    this.setXml("[Content_Types].xml", x);
  }
}

function stripSlash(s: string): string {
  return s.startsWith("/") ? s.slice(1) : s;
}

export type { XElement };

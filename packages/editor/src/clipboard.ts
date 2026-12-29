/**
 * The clipboard serializer and parser both views (body, header/footer) share.
 *
 * Serializing for the clipboard runs `withClipboardData`, so the copied HTML
 * carries the raw OOXML attributes (`data-essman`) and a paste is lossless — a
 * run's or paragraph's formatting and a link whose target is not live survive.
 *
 * A picture's relationship id belongs to one part of one package. So the copied
 * HTML also carries the image itself (`data-essman-media`, clipboard only, never
 * in the model), and pasting gives the target part its own relationship to it.
 * A reference that cannot be resolved is removed, so it never shows another
 * picture.
 */
import { DOMSerializer, DOMParser, Fragment, type ParseOptions, type Slice } from "prosemirror-model";
import { schema, withClipboardData } from "@essman/model";
import { type EssmanDocument, getMedia, addMedia, relateMedia } from "@essman/docx";
import type { OpcPackage, XElement } from "@essman/ooxml";

export interface ClipboardHost {
  document(): EssmanDocument;
  /** The part the view edits. */
  part(): string;
}

interface MediaEntry {
  mediaPart?: unknown;
  ext?: unknown;
  data?: unknown;
}

interface MediaData {
  doc?: unknown;
  part?: unknown;
  refs?: Record<string, MediaEntry>;
}

const PICTURES = "span.essman-opaque[data-essman]";
const IMAGE_EXT = /^(png|jpe?g|gif|bmp|svg|webp|tiff?|emf|wmf)$/i;

/** Tells a package from any other, for as long as the page lives. */
const tokens = new WeakMap<OpcPackage, string>();
function pkgToken(pkg: OpcPackage): string {
  let token = tokens.get(pkg);
  if (!token) tokens.set(pkg, (token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)));
  return token;
}

/** Every image reference in an element tree (there may be several, as in mc:AlternateContent). */
function imageRefs(x: XElement, out: { el: XElement; name: string; rId: string }[] = []) {
  const name = x.n === "a:blip" ? "r:embed" : x.n === "v:imagedata" ? "r:id" : undefined;
  const rId = name && x.a?.[name];
  if (name && rId) out.push({ el: x, name, rId });
  if (Array.isArray(x.c)) for (const c of x.c) if (c && typeof c === "object") imageRefs(c, out);
  return out;
}

/** In chunks: one call with every byte as an argument overflows the stack. */
function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function base64ToBytes(data: string): Uint8Array {
  const s = atob(data);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

function pictureSpans(dom: Node): Element[] {
  // No `instanceof`: the node may come from another window, and may be a fragment.
  const found = "querySelectorAll" in dom ? [...(dom as ParentNode & Node).querySelectorAll(PICTURES)] : [];
  if (dom.nodeType === 1 && (dom as Element).matches(PICTURES)) found.unshift(dom as Element);
  return found;
}

/** The attribute's JSON object, or undefined when it is missing or not valid. */
function jsonAttr<T>(el: Element, name: string): T | undefined {
  try {
    const value: unknown = JSON.parse(el.getAttribute(name) ?? "");
    return value && typeof value === "object" ? (value as T) : undefined;
  } catch {
    return undefined;
  }
}

function attachMedia(dom: Node, host: ClipboardHost) {
  const d = host.document();
  const part = host.part();
  for (const span of pictureSpans(dom)) {
    // Serializing a node's content calls the serializer again: tag each span once.
    if (span.hasAttribute("data-essman-media")) continue;
    const x = jsonAttr<{ x?: XElement }>(span, "data-essman")?.x;
    const found = x ? imageRefs(x) : [];
    if (!found.length) continue;
    const refs: Record<string, MediaEntry> = {};
    for (const { rId } of found) {
      if (Object.hasOwn(refs, rId)) continue;
      const media = getMedia(d, rId, part);
      if (media) refs[rId] = { mediaPart: media.part, ext: media.part.slice(media.part.lastIndexOf(".") + 1), data: bytesToBase64(media.bytes) };
    }
    span.setAttribute("data-essman-media", JSON.stringify({ doc: pkgToken(d.pkg), part, refs }));
  }
}

/** The relationship id, in the target part, of the picture copied as `rId`; undefined when it cannot be told. */
function resolveRef(host: ClipboardHost, meta: MediaData | undefined, rId: string): string | undefined {
  const d = host.document();
  const part = host.part();
  const entry = meta?.refs && Object.hasOwn(meta.refs, rId) ? meta.refs[rId] : undefined;
  const data = entry?.data;
  if (!entry || typeof data !== "string" || !data) return undefined;
  if (meta!.doc === pkgToken(d.pkg)) {
    // The package may have changed since the copy, so the bytes must still match.
    const same = (bytes: Uint8Array | undefined) => !!bytes && bytesToBase64(bytes) === data;
    if (meta!.part === part && same(getMedia(d, rId, part)?.bytes)) return rId;
    const mediaPart = entry.mediaPart;
    if (typeof mediaPart === "string" && same(d.pkg.getBytes(mediaPart))) return relateMedia(d, mediaPart, part);
  }
  // Clipboard HTML is untrusted: `ext` becomes part of a part name.
  if (typeof entry.ext !== "string" || !IMAGE_EXT.test(entry.ext)) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(data);
  } catch {
    return undefined;
  }
  return addMedia(d, bytes, entry.ext, part);
}

/** Point the pasted pictures at relationships of the target part. */
function adoptMedia(dom: Node, host: ClipboardHost) {
  for (const span of pictureSpans(dom)) {
    const attrs = jsonAttr<{ x?: XElement }>(span, "data-essman");
    const meta = jsonAttr<MediaData>(span, "data-essman-media");
    span.removeAttribute("data-essman-media");
    if (!attrs?.x) continue;
    const found = imageRefs(attrs.x);
    if (!found.length) continue;
    // One picture referenced twice is added once.
    const resolved = new Map<string, string | undefined>();
    for (const { el, name, rId } of found) {
      if (!resolved.has(rId)) resolved.set(rId, resolveRef(host, meta, rId));
      const now = resolved.get(rId);
      if (now) el.a![name] = now;
      else delete el.a![name];
    }
    span.setAttribute("data-essman", JSON.stringify(attrs));
  }
}

export function clipboardSerializer(host?: ClipboardHost): DOMSerializer {
  const base = DOMSerializer.fromSchema(schema);
  return new (class extends DOMSerializer {
    override serializeFragment(fragment: Fragment, options?: { document?: Document }, target?: HTMLElement | DocumentFragment) {
      const out = withClipboardData(() => super.serializeFragment(fragment, options, target));
      if (host) attachMedia(out, host);
      return out;
    }
  })(base.nodes, base.marks);
}

export function clipboardParser(host: ClipboardHost): DOMParser {
  const base = DOMParser.fromSchema(schema);
  return new (class extends DOMParser {
    override parseSlice(dom: Node, options?: ParseOptions): Slice {
      adoptMedia(dom, host);
      return super.parseSlice(dom, options);
    }
  })(base.schema, base.rules);
}

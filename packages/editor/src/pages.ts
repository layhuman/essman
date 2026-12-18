/**
 * Page frames behind the text: white pages, headers and footers.
 *
 * Headers/footers are read-only renders of their parts (header1.xml, ...)
 * with PAGE / NUMPAGES fields filled in per page.
 */
import { DOMSerializer, type Node as PMNode, Fragment } from "prosemirror-model";
import { formatNumber, type XElement, attr, textContent, getProp, twipsToPt } from "@essman/ooxml";
import { schema, findImageRef } from "@essman/model";
import { type EssmanDocument, type DocumentContext, type HeaderFooterType, type SectionInfo, sectionInfo, convertPartBlocks, getMedia } from "@essman/docx";
import type { LayoutResult } from "./pagination.js";
import type { PageGeometry } from "./stylesheet.js";
import { paragraphTabStops, effectivePPr } from "./format.js";
import { TAB_DATA_ATTR, fitTabs, type TabData } from "./tabs.js";
import { BROWSER_IMAGE, applyAnchor } from "./nodeviews.js";

export interface FramesHost {
  document(): EssmanDocument;
  context(): DocumentContext;
  geometry(): PageGeometry;
  gapPx(): number;
  tabSheet(): CSSStyleSheet;
  tabScope: string;
}

const PX = 96 / 72;

export class PageFrames {
  readonly el: HTMLElement;
  private frames: HTMLElement[] = [];
  private partCache = new Map<string, PMNode[]>();
  private mediaUrls = new Map<string, string>();
  private lastKey = "";

  constructor(private surface: HTMLElement, private host: FramesHost) {
    this.el = surface.ownerDocument.createElement("div");
    this.el.className = "essman-frames";
    this.el.dataset.tabScope = host.tabScope;
    this.el.setAttribute("aria-hidden", "true");
    surface.prepend(this.el);
  }

  /** Forget cached header/footer content (after the package changes). */
  invalidate() {
    this.partCache.clear();
    for (const u of this.mediaUrls.values()) URL.revokeObjectURL(u);
    this.mediaUrls.clear();
    this.lastKey = "";
  }

  render(layout: LayoutResult) {
    const g = this.host.geometry();
    const gap = this.host.gapPx();
    const pageH = g.heightPt * PX;
    const P = pageH + gap;
    const n = layout.pages.length;
    this.surface.style.minHeight = `${n * P - gap}px`;

    const d = this.host.document();
    const ctx = this.host.context();
    const infos = layout.sections.map((s) => sectionInfo(d, s));
    const numbers = pageNumbers(layout, infos);
    const key = JSON.stringify([n, gap, g, layout.pages, numbers, layout.sections.length]);
    if (key === this.lastKey) return;
    this.lastKey = key;

    while (this.frames.length < n) {
      const f = this.surface.ownerDocument.createElement("div");
      f.className = "essman-frame";
      this.el.appendChild(f);
      this.frames.push(f);
    }
    while (this.frames.length > n) this.frames.pop()!.remove();

    this.frames.forEach((f, i) => {
      Object.assign(f.style, { top: `${i * P}px`, height: `${pageH}px` });
      f.replaceChildren();
      const page = layout.pages[i];
      const fields = { page: numbers[i], numPages: String(n) };
      for (const kind of ["header", "footer"] as const) {
        const part = pickPart(infos, page.section, kind, page.sectionStart, ctx.evenAndOddHeaders, parseInt(numbers[i], 10) || i + 1);
        if (!part) continue;
        const box = this.surface.ownerDocument.createElement("div");
        box.className = `essman-hf essman-${kind}`;
        const dist = distance(infos[page.section]?.sectPr, kind);
        Object.assign(box.style, {
          left: `${g.marginLeftPt}pt`,
          right: `${g.marginRightPt}pt`,
          [kind === "header" ? "top" : "bottom"]: `${dist}pt`,
        });
        box.appendChild(this.renderPart(part, fields, ctx));
        f.appendChild(box);
      }
    });
    fitTabs(this.el, this.host.tabSheet());
  }

  private renderPart(part: string, fields: { page: string; numPages: string }, ctx: DocumentContext): Node {
    let blocks = this.partCache.get(part);
    if (!blocks) {
      blocks = convertPartBlocks(this.host.document().pkg, part);
      this.partCache.set(part, blocks);
    }
    const filled = blocks.map((b) => fillFields(b, fields));
    const serializer = new DOMSerializer(
      {
        ...DOMSerializer.nodesFromSchema(schema),
        opaque_inline: (node: PMNode) => this.renderInline(node, part),
      },
      DOMSerializer.marksFromSchema(schema),
    );
    const frag = serializer.serializeFragment(Fragment.fromArray(filled), { document: this.surface.ownerDocument });
    // Tabs: wrap "\t" and attach each paragraph's stops, as in the body.
    const paras = [...frag.querySelectorAll("p")];
    const allParas: PMNode[] = [];
    for (const b of filled) {
      if (b.type.name === "paragraph") allParas.push(b);
      else b.descendants((n) => (n.type.name === "paragraph" ? (allParas.push(n), false) : true));
    }
    paras.forEach((p, i) => {
      const node = allParas[i];
      if (!node || !p.textContent?.includes("\t")) return;
      wrapTabs(p);
      const ind = getProp(effectivePPr(ctx, node), "w:ind");
      const data: TabData = {
        stops: paragraphTabStops(ctx, node),
        defaultStop: ctx.defaultTabStopPt,
        hangingStop: attr(ind, "w:hanging") ? twipsToPt(attr(ind, "w:left") ?? "0") : undefined,
      };
      p.setAttribute(TAB_DATA_ATTR, JSON.stringify(data));
    });
    return frag;
  }

  private renderInline(node: PMNode, part: string): HTMLElement {
    const x = node.attrs.x as XElement;
    const doc = this.surface.ownerDocument;
    const ref = findImageRef(x);
    if (ref) {
      const key = `${part}#${ref.rId}`;
      let url = this.mediaUrls.get(key);
      if (!url) {
        const media = getMedia(this.host.document(), ref.rId, part);
        if (media && BROWSER_IMAGE.test(media.contentType)) {
          url = URL.createObjectURL(new Blob([media.bytes as BlobPart], { type: media.contentType }));
          this.mediaUrls.set(key, url);
        }
      }
      const img = doc.createElement("img");
      if (url) img.src = url;
      if (ref.widthPt) img.style.width = `${ref.widthPt}pt`;
      if (ref.heightPt) img.style.height = `${ref.heightPt}pt`;
      const span = doc.createElement("span");
      span.className = "essman-opaque essman-picture";
      span.appendChild(img);
      const g = this.host.geometry();
      applyAnchor(span, x, { contentWidthPt: g.widthPt - g.marginLeftPt - g.marginRightPt, marginLeftPt: g.marginLeftPt, pageWidthPt: g.widthPt });
      return span;
    }
    const { dom } = DOMSerializer.renderSpec(doc, node.type.spec.toDOM!(node));
    return dom as HTMLElement;
  }

  destroy() {
    this.invalidate();
    this.el.remove();
  }
}

let headerTabIds = 0;

function wrapTabs(root: HTMLElement) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) if ((n.textContent ?? "").includes("\t")) texts.push(n as Text);
  for (const t of texts) {
    const parts = t.data.split(/(\t)/);
    const frag = root.ownerDocument.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      if (part === "\t") {
        const s = root.ownerDocument.createElement("span");
        s.className = "essman-tab";
        s.dataset.tab = `hf${++headerTabIds}`;
        s.textContent = "\t";
        frag.appendChild(s);
      } else frag.appendChild(root.ownerDocument.createTextNode(part));
    }
    t.replaceWith(frag);
  }
}

function distance(sectPr: XElement | undefined, kind: "header" | "footer"): number {
  const mar = (sectPr?.c ?? []).find((c): c is XElement => typeof c !== "string" && c.n === "w:pgMar");
  const v = attr(mar, kind === "header" ? "w:header" : "w:footer");
  return v ? twipsToPt(v) : 36;
}

/** Choose the header/footer part for a page, with Word's inheritance between sections. */
function pickPart(infos: SectionInfo[], section: number, kind: "header" | "footer", firstOfSection: boolean, evenOdd: boolean, pageNumber: number): string | undefined {
  const info = infos[section];
  if (!info) return undefined;
  let type: HeaderFooterType = "default";
  if (info.titlePg && firstOfSection) type = "first";
  else if (evenOdd && pageNumber % 2 === 0) type = "even";
  for (let s = section; s >= 0; s--) {
    const refs = kind === "header" ? infos[s].headers : infos[s].footers;
    if (refs[type]) return refs[type];
  }
  return undefined;
}

/** Displayed page numbers, honouring w:pgNumType start and format per section. */
function pageNumbers(layout: LayoutResult, infos: SectionInfo[]): string[] {
  const out: string[] = [];
  let n = 0;
  layout.pages.forEach((p) => {
    const info = infos[p.section];
    if (p.sectionStart && info?.pageNumberStart !== undefined) n = info.pageNumberStart;
    else n++;
    out.push(formatNumber(n, info?.pageNumberFormat ?? "decimal"));
  });
  return out;
}

/** Replace the results of PAGE / NUMPAGES fields in a block. */
export function fillFields(block: PMNode, fields: { page: string; numPages: string }): PMNode {
  if (block.type.name !== "paragraph") {
    if (block.isLeaf) return block;
    const kids: PMNode[] = [];
    block.forEach((c) => kids.push(fillFields(c, fields)));
    return block.copy(Fragment.fromArray(kids));
  }
  const valueFor = (instr: string): string | undefined => {
    const name = instr.trim().split(/\s+/)[0]?.toUpperCase();
    if (name === "PAGE") return fields.page;
    if (name === "NUMPAGES" || name === "SECTIONPAGES") return fields.numPages;
    return undefined;
  };
  const out: PMNode[] = [];
  // Complex fields: begin → instrText... → separate → result → end.
  let state: "none" | "instr" | "result" = "none";
  let instr = "";
  let replaced = false;
  let depth = 0;
  block.forEach((child) => {
    if (child.type.name === "opaque_inline") {
      const x = child.attrs.x as XElement;
      if (x.n === "w:fldChar") {
        const t = attr(x, "w:fldCharType");
        if (t === "begin") {
          depth++;
          if (depth === 1) {
            state = "instr";
            instr = "";
            replaced = false;
          }
        } else if (t === "separate" && depth === 1) state = "result";
        else if (t === "end") {
          depth = Math.max(0, depth - 1);
          if (depth === 0) {
            if (state !== "none" && !replaced) {
              // A field with no result yet: insert one.
              const v = valueFor(instr);
              if (v !== undefined) out.push(schema.text(v, child.marks));
            }
            state = "none";
          }
        }
      } else if (x.n === "w:instrText" && state === "instr" && depth === 1) {
        instr += textContent(x);
      }
      out.push(child);
      return;
    }
    if (child.isText && state === "result" && depth === 1) {
      const v = valueFor(instr);
      if (v !== undefined) {
        if (!replaced) out.push(schema.text(v, child.marks));
        replaced = true;
        return;
      }
    }
    if (child.isText) {
      const simple = child.marks.find((m) => m.type.name === "field");
      const v = simple ? valueFor((simple.attrs.a as Record<string, string> | null)?.["w:instr"] ?? "") : undefined;
      if (v !== undefined) {
        // Only the first text node of a simple field carries the value.
        const prev = out[out.length - 1];
        if (prev && prev.isText && simple!.isInSet(prev.marks)) return;
        out.push(schema.text(v, child.marks));
        return;
      }
    }
    out.push(child);
  });
  return block.copy(Fragment.fromArray(out));
}

/** Standalone print / PDF document for paginated output. */
import type { PageInfo } from "./pagination.js";
import { PIXELS, bytesToBase64, pictureDataUrl } from "./picture-url.js";

const PX = 96 / 72;

/** Consecutive pages of one size: printed as one named page size. */
export interface PrintRun {
  widthPt: number;
  heightPt: number;
  /** Top of the run's first page and the run's height, in CSS px of the gapless layout. */
  topPx: number;
  heightPx: number;
  pages: number;
}

/** Group the laid-out pages into runs of equal size. */
export function printRuns(pages: PageInfo[]): PrintRun[] {
  const runs: PrintRun[] = [];
  for (const p of pages) {
    const { widthPt, heightPt } = p.geometry;
    const last = runs[runs.length - 1];
    if (last && Math.abs(last.widthPt - widthPt) < 0.5 && Math.abs(last.heightPt - heightPt) < 0.5) {
      last.heightPx = p.top + heightPt * PX - last.topPx;
      last.pages++;
    } else runs.push({ widthPt, heightPt, topPx: p.top, heightPx: heightPt * PX, pages: 1 });
  }
  return runs;
}

/**
 * Print CSS. With one page size the gapless page stack prints as it is; with
 * several, the stack's blocks carry data-essman-run (see stampRuns) and each
 * run of equal pages prints on a CSS named page of its size, so one document
 * mixes portrait and landscape sheets. The stack is as wide as the widest
 * page, which Chromium counts as horizontal overflow and answers by shrinking
 * the whole print (first-page width over widest-page width, Chromium 1208);
 * the root's overflow-x:hidden stops the shrink.
 */
export function printCss(runs: PrintRun[]): string {
  const total = runs.reduce((h, r) => Math.max(h, r.topPx + r.heightPx), 0);
  const pageRule = runs.length === 1 ? `@page{size:${runs[0].widthPt}pt ${runs[0].heightPt}pt;margin:0}` : `@page{margin:0}\n${runs.map((r, i) => `@page essman-run-${i}{size:${r.widthPt}pt ${r.heightPt}pt}`).join("\n")}`;
  const runRules = runs.length > 1 ? runs.map((_, i) => `[data-essman-run="${i}"]{page:essman-run-${i}}`).join("") : "";
  return `
${pageRule}
html,body{margin:0;padding:0;background:#fff;overflow-x:hidden}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.essman-root{padding:0!important;margin:0!important;overflow:visible!important;height:auto!important;background:#fff!important}
.essman-page{margin:0!important;height:${total}px!important;min-height:0!important;overflow:hidden!important}
${runRules}
.essman-frame{box-shadow:none!important;clip-path:inset(1px 0 0 0);left:0!important;right:auto!important}
.essman-hf{opacity:1!important}
.ProseMirror-gapcursor,.ProseMirror-yjs-cursor,.essman-page-break,.essman-column-break{display:none!important}
.ProseMirror-selectednode{outline:none!important}
.essman-root table{clip-path:none!important}
.essman-table-covers{display:block!important}
`;
}

/**
 * Stamp the stack's flow blocks with the run (printRuns) each prints on, so
 * Chromium fragments the one stack into the runs' named page sizes, and shift
 * each block's text column into its run's page box (pages are centred on the
 * stack as wide as the widest page; the box shows the box-width slice from
 * the stack's left edge, so the column moves left by the centring offset and
 * its right margin grows by the same amount — the column keeps its width and
 * nothing re-wraps). Blocks are measured against the stack: at a zero gap the
 * papers tile exactly, so raw offsets line up with the runs' tops. A block
 * that reaches into the next run — a content control across a section change
 * — passes the stamp and the shift down to its children, each of which starts
 * inside one run. No-op for a single run. Returns the undo.
 */
export function stampRuns(stack: HTMLElement, flow: HTMLElement, runs: PrintRun[]): () => void {
  if (runs.length < 2) return () => {};
  const stackWidthPt = Math.max(...runs.map((r) => r.widthPt));
  const stackTop = stack.getBoundingClientRect().top;
  const scale = flow.offsetHeight ? flow.getBoundingClientRect().height / flow.offsetHeight || 1 : 1;
  const undo: (() => void)[] = [];
  const runAt = (y: number): number => {
    let i = 0;
    for (let k = 0; k < runs.length; k++) if (runs[k].topPx <= y + 0.5) i = k;
    return i;
  };
  const stamp = (el: HTMLElement, depth: number) => {
    const r = el.getBoundingClientRect();
    const top = (r.top - stackTop) / scale;
    const from = runAt(top);
    // Name by the run of the element's tail: a block that crosses a boundary
    // (a page-filling spacer, a control across a section change) continues
    // into the next box, which then opens exactly at the paper tile where the
    // previous box is full — naming it by its head would break mid-page.
    const run = runAt((r.bottom - stackTop) / scale - 2);
    el.setAttribute("data-essman-run", String(run));
    // An empty page filler is not fragmented: Chromium moves an empty box
    // whole to the next page, which shifts everything after it by the
    // filler's height. A zero strut inside makes the filler breakable, and
    // it is then cut at the tile like any other block: its head stays on the
    // page it fills, its tail rides at the top of the next one, invisibly.
    if (run !== from && el.classList.contains("essman-spacer") && !el.firstElementChild) {
      const strut = el.ownerDocument.createElement("span");
      strut.textContent = "​";
      strut.style.cssText = "display:block;height:0;font-size:0;line-height:0";
      el.appendChild(strut);
      undo.push(() => strut.remove());
    }
    const c = (stackWidthPt - runs[run].widthPt) / 2;
    if (c > 0.01) {
      for (const name of ["--es-l", "--es-r"] as const) {
        const had = el.style.getPropertyValue(name);
        const value = parseFloat(had);
        if (!had || Number.isNaN(value)) continue;
        el.style.setProperty(name, `${(value + (name === "--es-l" ? -c : c)).toFixed(2)}pt`);
        undo.push(() => el.style.setProperty(name, had));
      }
    }
    if (depth < 32 && run !== from) {
      for (const child of el.children) if (child instanceof HTMLElement) stamp(child, depth + 1);
    }
  };
  for (const child of flow.children) if (child instanceof HTMLElement) stamp(child, 0);
  undo.push(() => {
    for (const el of flow.querySelectorAll<HTMLElement>("[data-essman-run]")) el.removeAttribute("data-essman-run");
  });
  return () => undo.reverse().forEach((f) => f());
}

/** Nothing in the print page runs, and nothing is loaded from elsewhere. */
const PRINT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** The print document around `pageHtml` (see printSnapshot). */
export function printDocumentHtml(pageHtml: string, css: string, scopeClass: string, runs: PrintRun[]): string {
  const styles = `${css}\n${printCss(runs)}`.replace(/</g, "\\3c ");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}"><title>Document</title><style>${styles}</style></head><body><div class="essman-root essman-paged essman-printing ${scopeClass}">${pageHtml}</div></body></html>`;
}

/**
 * The page's HTML for the print document, without editing attributes and with
 * data: URLs for the pictures' blob: URLs, so that it is self-contained and
 * outlives them. Edit it as a tree, never as text.
 */
export async function printSnapshot(page: HTMLElement): Promise<string> {
  // In a document without a window, the copied pictures are not loaded again.
  const copy = page.ownerDocument.implementation.createHTMLDocument("").importNode(page, true);
  for (const el of [copy, ...copy.querySelectorAll("[contenteditable], [spellcheck]")]) {
    el.removeAttribute("contenteditable");
    el.removeAttribute("spellcheck");
  }
  const data = new Map<string, string | undefined>();
  for (const img of copy.querySelectorAll('img[src^="blob:"]')) {
    const url = img.getAttribute("src")!;
    if (!data.has(url)) data.set(url, pictureDataUrl(url) ?? (await fetchPicture(url)));
    img.setAttribute("src", data.get(url) ?? "");
  }
  return copy.outerHTML;
}

/** A picture that a host's plugin put on the page. Undefined when it cannot be read, or is not made of pixels. */
async function fetchPicture(url: string): Promise<string | undefined> {
  try {
    const blob = await (await fetch(url)).blob();
    return PIXELS.test(blob.type) ? `data:${blob.type};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}` : undefined;
  } catch {
    return undefined;
  }
}

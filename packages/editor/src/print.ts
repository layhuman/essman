/** Standalone print / PDF document for paginated output. */
import type { PageInfo } from "./pagination.js";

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
 * several, each run of equal pages is a copy of the stack (see printRunsHtml)
 * on a CSS named page of its size.
 */
export function printCss(runs: PrintRun[]): string {
  const total = runs.reduce((h, r) => Math.max(h, r.topPx + r.heightPx), 0);
  const pageRule = runs.length === 1 ? `@page{size:${runs[0].widthPt}pt ${runs[0].heightPt}pt;margin:0}` : `@page{margin:0}\n${runs.map((r, i) => `@page essman-run-${i}{size:${r.widthPt}pt ${r.heightPt}pt}`).join("\n")}`;
  return `
${pageRule}
html,body{margin:0;padding:0;background:#fff}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.essman-root{padding:0!important;margin:0!important;overflow:visible!important;height:auto!important;background:#fff!important}
.essman-page{margin:0!important;height:${total}px!important;min-height:0!important;overflow:hidden!important}
.essman-print-run{position:relative;overflow:hidden}
.essman-frame{box-shadow:none!important;clip-path:inset(1px 0 0 0)}
.essman-hf{opacity:1!important}
.ProseMirror-gapcursor,.ProseMirror-yjs-cursor,.essman-page-break,.essman-column-break{display:none!important}
.ProseMirror-selectednode{outline:none!important}
.essman-root table{-webkit-mask-image:none!important;mask-image:none!important}
.essman-table-covers{display:block!important}
`;
}

/** The style of run i's container, and of the wrapper that shifts the page stack into it. */
export function runStyles(r: PrintRun, i: number, pageWidthPt: number): { container: string; shift: string } {
  return {
    container: `page:essman-run-${i};width:${r.widthPt}pt;height:${r.heightPx}px`,
    shift: `margin-top:${-r.topPx}px;margin-left:${-(pageWidthPt - r.widthPt) / 2}pt`,
  };
}

export function printDocumentHtml(pageHtml: string, css: string, scopeClass: string, runs: PrintRun[], pageWidthPt: number): string {
  // Strip editing affordances from the snapshot.
  const page = pageHtml.replace(/\scontenteditable="(true|false)"/g, "").replace(/\sspellcheck="[^"]*"/g, "");
  const body = runs.length === 1
    ? page
    : runs.map((r, i) => {
        const st = runStyles(r, i, pageWidthPt);
        return `<div class="essman-print-run" style="${st.container}"><div style="${st.shift}">${page}</div></div>`;
      }).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Document</title><style>${css}\n${printCss(runs)}</style></head><body><div class="essman-root essman-paged essman-printing ${scopeClass}">${body}</div></body></html>`;
}

/**
 * Replace blob: URLs (pictures from the package) with data: URLs, so the
 * print document is self-contained and outlives the editor's object URLs.
 */
export async function inlineBlobUrls(html: string): Promise<string> {
  const urls = [...new Set(html.match(/blob:[^"'\s)]+/g) ?? [])];
  const data = new Map<string, string>();
  await Promise.all(
    urls.map(async (url) => {
      try {
        const blob = await (await fetch(url)).blob();
        data.set(url, await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        }));
      } catch {
        // A revoked URL: leave it; the picture is missing either way.
      }
    }),
  );
  return html.replace(/blob:[^"'\s)]+/g, (u) => data.get(u) ?? u);
}

/** Standalone print / PDF document for paginated output. */
import type { PageGeometry } from "./stylesheet.js";

export function printCss(g: PageGeometry, pages: number): string {
  return `
@page{size:${g.widthPt}pt ${g.heightPt}pt;margin:0}
html,body{margin:0;padding:0;background:#fff}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.essman-root{padding:0!important;margin:0!important;overflow:visible!important;height:auto!important;background:#fff!important}
.essman-page{margin:0!important;height:${g.heightPt * pages}pt!important;min-height:0!important;overflow:hidden!important}
.essman-frame{box-shadow:none!important}
.essman-hf{opacity:1!important}
.ProseMirror-gapcursor,.ProseMirror-yjs-cursor,.essman-page-break,.essman-column-break{display:none!important}
.ProseMirror-selectednode{outline:none!important}
`;
}

export function printDocumentHtml(pageHtml: string, css: string, scopeClass: string, g: PageGeometry, pages: number): string {
  // Strip editing affordances from the snapshot.
  const body = pageHtml.replace(/\scontenteditable="(true|false)"/g, "").replace(/\sspellcheck="[^"]*"/g, "");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Document</title><style>${css}\n${printCss(g, pages)}</style></head><body><div class="essman-root essman-paged essman-printing ${scopeClass}">${body}</div></body></html>`;
}

/** Bundled into the test page: exposes essman to page.evaluate(). */
import { EssmanEditor, importDocx, createDocument, bodyBlocks } from "@essman/editor";
import { buildDocx, anchorRun, inlineRun, footnoteRefRun, footnoteXml } from "../build-docx";
import { legalAgreementDocx } from "../../fixtures/samples";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";

(window as unknown as Record<string, unknown>).essman = { EssmanEditor, importDocx, createDocument, buildDocx, anchorRun, inlineRun, footnoteRefRun, footnoteXml, legalAgreementDocx, bodyBlocks, Y, Awareness, applyAwarenessUpdate, encodeAwarenessUpdate };

interface Line { top: number; bottom: number; block: number; page: number }

/** Measure laid-out lines (relative to the first page's body top) and check them against page bodies. */
function inspect(editor: EssmanEditor) {
  const pm = editor.view.dom as HTMLElement;
  const pmTop = pm.getBoundingClientRect().top;
  const g = editor.pageGeometry();
  const px = 96 / 72;
  const P = g.heightPt * px + editor.pageGap;
  const bodyH = (g.heightPt - g.marginTopPt - g.marginBottomPt) * px;
  // Each page's body, relative to the body's top (pages may differ in size).
  const geos = editor.pageGeometries();
  const frames = [...editor.root.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect().top - pmTop);
  const bodies = geos.map((pg, k) => ({ top: frames[k] + pg.marginTopPt * px, bottom: frames[k] + (pg.heightPt - pg.marginBottomPt) * px, paper: frames[k] }));
  const spacerRects = [...pm.querySelectorAll(".essman-spacer")].map((s) => s.getBoundingClientRect());
  const isSpacer = (r: DOMRect) => spacerRects.some((s) => Math.abs(s.top - r.top) < 0.5 && Math.abs(s.height - r.height) < 0.5);
  const lines: Line[] = [];
  const violations: string[] = [];
  const place = (top: number, bottom: number, block: number, what: string) => {
    let page = bodies.length - 1;
    while (page > 0 && bodies[page].paper > top + 1) page--;
    const b = bodies[page] ?? { top: page * P, bottom: page * P + bodyH };
    const ok = top >= b.top - 1 && bottom <= b.bottom + 1;
    if (!ok) violations.push(`${what} [${top.toFixed(1)}, ${bottom.toFixed(1)}] page ${page} body [${b.top.toFixed(1)}, ${b.bottom.toFixed(1)}]`);
    lines.push({ top, bottom, block, page });
  };
  /** Lines of a paragraph element. */
  const paraLines = (dom: Element) => {
    const range = document.createRange();
    range.selectNodeContents(dom);
    // Floating pictures are not lines; their rects would merge the lines they overlap.
    const pics = [...dom.querySelectorAll(".essman-anchor")].map((a) => a.getBoundingClientRect());
    const inPic = (r: DOMRect) => pics.some((a) => r.left >= a.left - 1 && r.right <= a.right + 1 && r.top >= a.top - 1 && r.bottom <= a.bottom + 1);
    const rects = [...range.getClientRects()].filter((r) => r.height > 0 && !isSpacer(r) && !inPic(r));
    const grouped: { top: number; bottom: number }[] = [];
    for (const r of rects.sort((a, b) => a.top - b.top)) {
      const last = grouped[grouped.length - 1];
      if (last && r.top < last.bottom - 2) last.bottom = Math.max(last.bottom, r.bottom);
      else grouped.push({ top: r.top, bottom: r.bottom });
    }
    return grouped;
  };
  let block = 0;
  // The body's blocks, including those inside content controls (sections.ts).
  for (const b of bodyBlocks(editor.view.state.doc)) {
    const dom = editor.view.nodeDOM(b.pos) as HTMLElement;
    if (b.node.type.name === "table") {
      // Header rows repeated above split rows are drawn before the table.
      for (let el = dom.previousElementSibling; el && /essman-(split-headers|table-covers)/.test(el.className); el = el.previousElementSibling) {
        for (const tr of el.querySelectorAll("tr.essman-repeat-header")) {
          const r = tr.getBoundingClientRect();
          place(r.top - pmTop, r.bottom - pmTop, block, `repeated split-row header in block ${block}`);
        }
      }
      // Repeated header rows are placed whole; other rows may split between lines.
      for (const tr of dom.querySelectorAll(":scope > tbody > tr:not(.essman-spacer)")) {
        if (tr.classList.contains("essman-repeat-header")) {
          const r = tr.getBoundingClientRect();
          place(r.top - pmTop, r.bottom - pmTop, block, `repeated header row in block ${block}`);
          continue;
        }
        for (const p of tr.querySelectorAll(":scope > td > p")) {
          for (const l of paraLines(p)) place(l.top - pmTop, l.bottom - pmTop, block, `cell line in block ${block} "${(p.textContent || "").slice(0, 20)}"`);
        }
      }
    } else if (b.node.type.name === "paragraph") {
      for (const l of paraLines(dom)) place(l.top - pmTop, l.bottom - pmTop, block, `line of block ${block} "${(b.node.textContent || "").slice(0, 20)}"`);
    }
    block++;
  }
  return { pageCount: editor.pageCount, P, bodyH, lines, violations };
}

(window as unknown as { essman: Record<string, unknown> }).essman.inspect = inspect;

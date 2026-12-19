import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inflateSync } from "node:zlib";
import { hasPdftotext, fidelityDocx, expectCleanPages, words } from "./pdf-words.js";
import { buildDocx, footnoteXml, footnoteRefRun } from "./build-docx.js";
import { PdfRenderer } from "@essman/pdf";
import { legalAgreementDocx } from "../fixtures/samples.js";
import { findChromium } from "./browser/harness.js";

const chromium = findChromium();

/** PDF page objects (not the /Pages tree nodes). */
const pageCount = (pdf: Uint8Array) => (Buffer.from(pdf).toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;

/** Decompressed text of all content streams, enough to look for strings Chromium emits. */
function streams(pdf: Uint8Array): string {
  const s = Buffer.from(pdf).toString("latin1");
  let out = "";
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    try { out += inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { /* not deflated */ }
  }
  return out;
}

describe.skipIf(!chromium)("@essman/pdf", () => {
  let renderer: PdfRenderer;
  beforeAll(async () => { renderer = await PdfRenderer.launch({ executablePath: chromium }); }, 60_000);
  afterAll(async () => { await renderer?.close(); });

  it("renders a .docx to a PDF with the editor's page count and page size", async () => {
    const { pdf, pages, widthPt, heightPt } = await renderer.render(legalAgreementDocx());
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    expect(pages).toBeGreaterThan(0);
    expect(pageCount(pdf)).toBe(pages);
    const boxes = [...Buffer.from(pdf).toString("latin1").matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
    expect(boxes.length).toBe(pages);
    for (const [, w, h] of boxes) {
      // Chromium rounds the page size to whole device pixels.
      expect(Math.abs(+w - widthPt)).toBeLessThan(1);
      expect(Math.abs(+h - heightPt)).toBeLessThan(1);
    }
    expect(streams(pdf).length).toBeGreaterThan(0);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps every line inside the page body when printed", async () => {
    const { pdf, pages } = await renderer.render(fidelityDocx());
    expectCleanPages(pdf, pages);
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints each footnote at the bottom of the page with its reference", async () => {
    const filler = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore. ".repeat(6);
    const footnotes: Record<string, string> = {};
    const body = Array.from({ length: 24 }, (_, i) => {
      if (i % 4 !== 2) return `<w:p><w:r><w:t>${filler}</w:t></w:r></w:p>`;
      footnotes[String(i)] = footnoteXml(`NOTEMARK${i} explains paragraph ${i}.`);
      return `<w:p><w:r><w:t xml:space="preserve">${filler}REFMARK${i}</w:t></w:r>${footnoteRefRun(String(i))}</w:p>`;
    }).join("");
    const { pdf, pages } = await renderer.render(buildDocx(body, { footnotes }));
    expect(pages).toBeGreaterThan(1);
    const ws = words(pdf);
    // Letter, 1in margins: body and notes stay within y in [72, 720].
    const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
    expect(outside.map((w) => `p${w.page + 1} "${w.text}"`)).toEqual([]);
    for (const id of Object.keys(footnotes)) {
      const ref = ws.find((w) => w.text === `REFMARK${id}`);
      const note = ws.find((w) => w.text === `NOTEMARK${id}`);
      expect(ref && note, `note ${id} printed`).toBeTruthy();
      expect(note!.page, `note ${id} on its reference's page`).toBe(ref!.page);
      expect(note!.yMin).toBeGreaterThan(ref!.yMax);
      expect(note!.yMax).toBeLessThanOrEqual(note!.pageH - 72 + 1);
    }
  }, 90_000);
});

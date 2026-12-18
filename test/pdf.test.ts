import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDocx } from "./build-docx.js";
import { PdfRenderer } from "@essman/pdf";
import { legalAgreementDocx } from "../fixtures/samples.js";
import { findChromium } from "./browser/harness.js";

const chromium = findChromium();

function hasPdftotext(): boolean {
  try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return true; } catch { return false; }
}

interface Word { page: number; text: string; yMin: number; yMax: number; pageH: number }

/** Word boxes per page, via poppler's pdftotext -bbox. */
function words(pdf: Uint8Array): Word[] {
  const dir = mkdtempSync(join(tmpdir(), "essman-pdf-"));
  try {
    writeFileSync(join(dir, "a.pdf"), pdf);
    const html = execFileSync("pdftotext", ["-bbox", join(dir, "a.pdf"), "-"], { encoding: "utf8" });
    const out: Word[] = [];
    let page = -1, pageH = 0;
    for (const m of html.matchAll(/<page width="[\d.]+" height="([\d.]+)">|<word xMin="[\d.]+" yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
      if (m[1]) { page++; pageH = +m[1]; continue; }
      out.push({ page, text: m[4], yMin: +m[2], yMax: +m[3], pageH });
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const FILLER = "the parties agree that the services shall be performed with reasonable skill care and diligence in accordance with good industry practice and all applicable laws regulations and codes of conduct".split(" ");
const filler = (seed: number, n: number) => Array.from({ length: n }, (_, i) => FILLER[(seed * 7 + i * 13) % FILLER.length]).join(" ");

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
    // Justified paragraphs that split across pages, a table that breaks between rows, and a page break.
    const para = (i: number) => `<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t xml:space="preserve">${filler(i, 140)} END${i}</w:t></w:r></w:p>`;
    const row = (i: number) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>R${i}</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t xml:space="preserve">${filler(i, 12)}</w:t></w:r></w:p></w:tc></w:tr>`;
    const table = `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:insideH w:val="single" w:sz="4" w:color="000000"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${Array.from({ length: 45 }, (_, i) => row(i)).join("")}</w:tbl>`;
    const breakPara = `<w:p><w:r><w:t xml:space="preserve">Before the break BRK1</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t xml:space="preserve">after the break BRK2</w:t></w:r></w:p>`;
    const body = Array.from({ length: 8 }, (_, i) => para(i)).join("") + table + breakPara + Array.from({ length: 6 }, (_, i) => para(100 + i)).join("");
    const { pdf, pages } = await renderer.render(buildDocx(body));
    const ws = words(pdf);
    expect(new Set(ws.map((w) => w.page)).size).toBe(pages);
    // Letter with 1in margins: the body is y in [72, 720] on every page.
    const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
    expect(outside.map((w) => `p${w.page + 1} "${w.text}" ${w.yMin.toFixed(1)}-${w.yMax.toFixed(1)}`)).toEqual([]);
    // Nothing clipped or duplicated.
    const markers = ws.map((w) => w.text).filter((t) => /^(END\d+|R\d+|BRK\d)$/.test(t));
    const expected = [...Array.from({ length: 8 }, (_, i) => `END${i}`), ...Array.from({ length: 45 }, (_, i) => `R${i}`), "BRK1", "BRK2", ...Array.from({ length: 6 }, (_, i) => `END${100 + i}`)];
    expect(markers).toEqual(expected);
    // The page break starts a new page, and each page's text starts at the top margin.
    const brk2 = ws.find((w) => w.text === "BRK2")!;
    expect(ws.find((w) => w.text === "BRK1")!.page).toBe(brk2.page - 1);
    for (let k = 1; k < pages; k++) {
      const first = ws.filter((w) => w.page === k).sort((a, b) => a.yMin - b.yMin)[0];
      expect(first.yMin, `top of page ${k + 1}`).toBeLessThan(72 + 16);
    }
  }, 90_000);
});

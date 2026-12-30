import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inflateSync } from "node:zlib";
import { hasPdftotext, fidelityDocx, expectCleanPages, words, darkPixelsOnLine } from "./pdf-words.js";
import { buildDocx, footnoteXml, footnoteRefRun, endnoteXml, endnoteRefRun } from "./build-docx.js";
import { PdfRenderer } from "@essman/pdf";
import { OpcPackage } from "@essman/ooxml";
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
    const { pdf, pages, pageSizes } = await renderer.render(legalAgreementDocx());
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    expect(pages).toBeGreaterThan(0);
    expect(pageCount(pdf)).toBe(pages);
    const boxes = [...Buffer.from(pdf).toString("latin1").matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
    expect(boxes.length).toBe(pages);
    // A Letter section, then an A4 one: each page printed at its section's size.
    expect(new Set(pageSizes.map((s) => s.widthPt))).toEqual(new Set([612, 595.3]));
    boxes.forEach(([, w, h], i) => {
      // Chromium rounds the page size to whole device pixels.
      expect(Math.abs(+w - pageSizes[i].widthPt)).toBeLessThan(1);
      expect(Math.abs(+h - pageSizes[i].heightPt)).toBeLessThan(1);
    });
    expect(streams(pdf).length).toBeGreaterThan(0);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps every line inside the page body when printed", async () => {
    const { pdf, pages } = await renderer.render(fidelityDocx());
    expectCleanPages(pdf, pages);
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints a multi-page content control with every word inside its page body", async () => {
    const filler = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore. ".repeat(8);
    const inner = Array.from({ length: 16 }, (_, i) => `<w:p><w:r><w:t xml:space="preserve">INSIDE${i} ${filler}</w:t></w:r></w:p>`).join("");
    const sdt = `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const body = `<w:p><w:r><w:t>Before</w:t></w:r></w:p>${sdt}<w:p><w:r><w:t>After</w:t></w:r></w:p>`;
    const { pdf, pages } = await renderer.render(buildDocx(body));
    expect(pages).toBeGreaterThan(2);
    const ws = words(pdf);
    expect(ws.filter((w) => /^INSIDE\d+$/.test(w.text)).length).toBe(16); // nothing lost or doubled
    const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
    expect(outside.map((w) => `p${w.page + 1} "${w.text}"`)).toEqual([]);
  }, 90_000);

  it.skipIf(!hasPdftotext())("keeps page 2 at the top margin when a comment's mark follows a break on a full line", async () => {
    const para = (t: string, pPr = "", after = "", line = 720) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="exact"/>${pPr}</w:pPr><w:r><w:t xml:space="preserve">${t}</w:t></w:r>${after}</w:p>`;
    const full = "A line that is nearly full";
    // Narrow the last line to its text's own width plus 1pt, whatever font
    // this machine has: less room than the mark is wide.
    const probe = words((await renderer.render(buildDocx(para(full)))).pdf);
    const spare = 540 - Math.max(...probe.map((w) => w.xMax));
    const narrow = `<w:ind w:right="${Math.floor((spare - 1) * 20)}"/>`;
    // 18 lines of 36pt and one of 39pt fill the 687pt body exactly.
    const lines = Array.from({ length: 18 }, (_, i) => para(`Line${i}`)).join("");
    const after = `<w:r><w:br w:type="page"/></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>`;
    // A bottom margin smaller than a line, so a wrapped mark crosses the paper's edge.
    const pkg = OpcPackage.fromZip(buildDocx(lines + para(full, narrow, after, 780) + para("Second")));
    pkg.setText("word/document.xml", pkg.getText("word/document.xml")!.replace(`w:bottom="1440"`, `w:bottom="660"`));
    const { pdf, pages } = await renderer.render(pkg.toZip());
    expect(pages).toBe(2);
    const ws = words(pdf);
    const first = ws.find((w) => w.text === "Line0")!;
    const second = ws.find((w) => w.text === "Second")!;
    expect(second.page).toBe(1);
    // Where page 1's first line sits below its top margin.
    expect(Math.abs(second.yMin - first.yMin)).toBeLessThan(3);
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints each section at its own page size and orientation", async () => {
    const sect = (w: number, h: number, orient = "") => `<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"${orient ? ` w:orient="${orient}"` : ""}/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    const para = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
    const filler = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore. ".repeat(5);
    const body =
      Array.from({ length: 12 }, (_, i) => para(`PORTRAIT${i} ${filler}`)).join("") + para("ENDP", sect(12240, 15840)) +
      Array.from({ length: 12 }, (_, i) => para(`LANDSCAPE${i} ${filler}`)).join("") + para("ENDL", sect(15840, 12240, "landscape")) +
      Array.from({ length: 4 }, (_, i) => para(`AGAIN${i} ${filler}`)).join("");
    const { pdf, pages, pageSizes } = await renderer.render(buildDocx(body));
    expect(pageSizes.map((s) => s.widthPt)).toContain(792);
    const ws = words(pdf);
    expect(new Set(ws.map((w) => w.page)).size).toBe(pages);
    for (const w of ws) {
      const size = pageSizes[w.page];
      expect([Math.round(w.pageW), Math.round(w.pageH)], `page ${w.page + 1} size`).toEqual([Math.round(size.widthPt), Math.round(size.heightPt)]);
      // Inside that page's margins.
      expect(w.yMin >= 70 && w.yMax <= w.pageH - 70 && w.xMin >= 70 && w.xMax <= w.pageW - 70, `"${w.text}" on page ${w.page + 1}`).toBe(true);
      if (/^PORTRAIT|^AGAIN/.test(w.text)) expect(w.pageW).toBeLessThan(700);
      if (/^LANDSCAPE/.test(w.text)) expect(w.pageW).toBeGreaterThan(700);
    }
    // Nothing lost or doubled.
    expect(ws.filter((w) => /^(PORTRAIT|LANDSCAPE|AGAIN)\d+$/.test(w.text)).length).toBe(28);
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints rows split across pages inside the page bodies, without borders in the margins", async () => {
    const filler = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore. ".repeat(9);
    const cell = (t: string, w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
    const rows = Array.from({ length: 12 }, (_, i) => `<w:tr>${cell(`R${i}`, 2000)}${cell(`${filler}END${i}`, 7000)}</w:tr>`).join("");
    const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="000000"/><w:left w:val="single" w:sz="8" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="8" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="8" w:space="0" w:color="000000"/><w:insideH w:val="single" w:sz="8" w:space="0" w:color="000000"/><w:insideV w:val="single" w:sz="8" w:space="0" w:color="000000"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="7000"/></w:tblGrid>${rows}</w:tbl>`;
    const { pdf, pages } = await renderer.render(buildDocx(table + "<w:p/>"));
    expect(pages).toBeGreaterThan(1);
    const ws = words(pdf);
    const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
    expect(outside.map((w) => `p${w.page + 1} "${w.text}"`)).toEqual([]);
    expect(ws.filter((w) => /^(R\d+|.*END\d+)$/.test(w.text)).length).toBe(24); // nothing lost or doubled
    for (let k = 0; k < pages - 1; k++) {
      // Bottom margin of page k and top margin of page k+1: no cell borders.
      expect(darkPixelsOnLine(pdf, k, 792 - 36), `bottom margin of page ${k + 1}`).toEqual([]);
      expect(darkPixelsOnLine(pdf, k + 1, 36), `top margin of page ${k + 2}`).toEqual([]);
    }
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints the header rows above the continuation of a split row", async () => {
    const line = (t: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="exact"/></w:pPr><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
    const cell = (t: string) => `<w:tc>${t}</w:tc>`;
    const before = Array.from({ length: 21 }, (_, i) => line(`Before${i}`)).join("");
    const header = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(line("HEADER"))}${cell(line("TITLE"))}</w:tr>`;
    const row = `<w:tr>${cell(line("Side"))}${cell(Array.from({ length: 40 }, (_, i) => line(`BODY${i}`)).join(""))}</w:tr>`;
    const border = (side: string) => `<w:${side} w:val="single" w:sz="8" w:space="0" w:color="000000"/>`;
    const table = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>${header}${row}</w:tbl>`;
    const { pdf, pages } = await renderer.render(buildDocx(before + table + "<w:p/>"));
    expect(pages).toBeGreaterThan(1);
    const ws = words(pdf);
    const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
    expect(outside.map((w) => `p${w.page + 1} "${w.text}"`)).toEqual([]);
    expect(ws.filter((w) => /^BODY\d+$/.test(w.text)).length).toBe(40); // nothing lost or doubled
    expect(ws.find((w) => w.text === "BODY0")!.page).toBe(0); // the row splits
    for (let k = 1; k < pages; k++) {
      const here = ws.filter((w) => w.page === k && /^(HEADER|BODY\d+)$/.test(w.text)).sort((a, b) => a.yMin - b.yMin);
      expect(here[0].text, `page ${k + 1}`).toBe("HEADER");
      expect(here[0].yMin).toBeLessThan(72 + 16);
      expect(here[1].yMin).toBeGreaterThan(here[0].yMax - 1);
      expect(darkPixelsOnLine(pdf, k - 1, 792 - 36), `bottom margin of page ${k}`).toEqual([]);
      expect(darkPixelsOnLine(pdf, k, 36), `top margin of page ${k + 1}`).toEqual([]);
    }
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints every word of a long footnote once, on as many pages as it needs", async () => {
    const note = Array.from({ length: 2000 }, (_, i) => `W${i} applies.`).join(" ");
    const after = Array.from({ length: 60 }, (_, i) => `<w:p><w:r><w:t>BODY${i}</w:t></w:r></w:p>`).join("");
    // In the middle of a document, and at its end.
    const rows = Array.from({ length: 60 }, (_, i) => `<w:tr><w:tc><w:p><w:r><w:t>BODY${i}</w:t></w:r></w:p></w:tc></w:tr>`).join("");
    const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>${rows}</w:tbl><w:p/>`;
    for (const [rest, bodies] of [[after, 60], [table, 60], ["", 0]] as const) {
      const body = `<w:p><w:r><w:t>Referencing line</w:t></w:r>${footnoteRefRun("1")}</w:p>` + rest;
      const { pdf, pages } = await renderer.render(buildDocx(body, { footnotes: { "1": footnoteXml(note) } }));
      expect(pages).toBeGreaterThanOrEqual(3);
      expect(pageCount(pdf)).toBe(pages);
      const ws = words(pdf);
      const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
      expect(outside.map((w) => `p${w.page + 1} "${w.text}"`)).toEqual([]);
      const marks = ws.filter((w) => /^W\d+$/.test(w.text));
      expect(marks.map((w) => w.text).sort()).toEqual(Array.from({ length: 2000 }, (_, i) => `W${i}`).sort());
      expect(marks.find((w) => w.text === "W0")!.page).toBe(0);
      expect(marks.find((w) => w.text === "W1999")!.page).toBeGreaterThan(1);
      expect(ws.filter((w) => /^BODY\d+$/.test(w.text)).length).toBe(bodies);
    }
  }, 90_000);

  it.skipIf(!hasPdftotext())("prints endnotes once each, after the text, on as many pages as they need", async () => {
    const body = `<w:p><w:r><w:t>Referencing line</w:t></w:r>${endnoteRefRun("1")}${endnoteRefRun("2")}</w:p>` +
      Array.from({ length: 60 }, (_, i) => `<w:p><w:r><w:t>BODY${i}</w:t></w:r></w:p>`).join("");
    const endnotes = { "1": endnoteXml(Array.from({ length: 1500 }, (_, i) => `W${i} applies.`).join(" ")), "2": endnoteXml("LASTNOTE applies.") };
    const { pdf, pages } = await renderer.render(buildDocx(body, { endnotes }));
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(pageCount(pdf)).toBe(pages);
    const ws = words(pdf);
    const outside = ws.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
    expect(outside.map((w) => `p${w.page + 1} "${w.text}"`)).toEqual([]);
    const all = ws.filter((w) => /^(BODY\d+|W\d+|LASTNOTE)$/.test(w.text)).map((w) => w.text);
    expect(all).toEqual([
      ...Array.from({ length: 60 }, (_, i) => `BODY${i}`),
      ...Array.from({ length: 1500 }, (_, i) => `W${i}`),
      "LASTNOTE",
    ]);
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

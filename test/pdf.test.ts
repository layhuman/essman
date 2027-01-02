import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { crc32, inflateSync } from "node:zlib";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasPdftotext, fidelityDocx, expectCleanPages, words, darkPixelsOnLine } from "./pdf-words.js";
import { buildDocx, footnoteXml, footnoteRefRun, endnoteXml, endnoteRefRun } from "./build-docx.js";
import {
  PdfRenderer,
  pdfToDocx,
  importPdf,
  parsePdftohtmlXml,
  parseTesseractTsv,
  reconstructDocxFromPages,
  tesseractOcr,
  type ExtractedPage,
} from "@essman/pdf";
import { NumberingTracker, OpcPackage, attr, child, elements, parseXml, type XElement } from "@essman/ooxml";
import { importDocx, exportDocx, loadContext } from "@essman/docx";
import { legalAgreementDocx } from "../fixtures/samples.js";
import { findChromium, launch as launchBrowser, openPage } from "./browser/harness.js";
import { pdfToDocxWithLimits } from "../packages/pdf/src/import.js";
import { encodePng, jpegInfo, mergeWithMask } from "../packages/pdf/src/pictures.js";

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

  it.skipIf(!hasPdftotext())("imports a digital PDF with headings, wrapped paragraphs, inline styles, lists, tables and mixed page sizes", async () => {
    const filler = "This paragraph wraps across multiple lines so PDF import must merge consecutive body lines into one editable paragraph without splitting every line into its own block.";
    const cell = (t: string, w: number, bold = false) =>
      `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr><w:p><w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t>${t}</w:t></w:r></w:p></w:tc>`;
    const tbl =
      `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9360" w:type="dxa"/></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="3120"/><w:gridCol w:w="3120"/><w:gridCol w:w="3120"/></w:tblGrid>` +
      `<w:tr>${cell("Item", 3120, true)}${cell("Owner", 3120, true)}${cell("Amount", 3120, true)}</w:tr>` +
      `<w:tr>${cell("Alpha", 3120)}${cell("Alice", 3120)}${cell("100", 3120)}</w:tr>` +
      `<w:tr>${cell("Beta", 3120)}${cell("Bob", 3120)}${cell("250", 3120)}</w:tr>` +
      `</w:tbl>`;
    const sectPortrait = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    const sectLandscape = `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    const body =
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Master Overview</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t xml:space="preserve">${filler} Includes </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:t xml:space="preserve">, </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:r><w:rPr><w:color w:val="1A5FB4"/></w:rPr><w:t>blue</w:t></w:r><w:r><w:t> words.</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>• Bullet item one</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>• Bullet item two</w:t></w:r></w:p>` +
      tbl +
      `<w:p><w:pPr>${sectPortrait}</w:pPr><w:r><w:t>End of portrait page.</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>Landscape Schedule Page</w:t></w:r></w:p>`;
    const srcPkg = OpcPackage.fromZip(buildDocx(body));
    srcPkg.setText(
      "word/document.xml",
      srcPkg.getText("word/document.xml")!.replace(/<w:sectPr>(?:(?!<w:sectPr>)[\s\S])*?<\/w:sectPr><\/w:body>/, `${sectLandscape}</w:body>`),
    );
    const { pdf } = await renderer.render(srcPkg.toZip());

    const imported = await importPdf(pdf, { ocr: "off" });
    expect(imported.pages).toBe(2);
    expect(imported.ocrPages).toEqual([]);
    const xml = imported.pkg.getText("word/document.xml")!;
    expect(xml).toContain("Master Overview");
    expect(xml).toContain("Landscape Schedule Page");
    expect(xml).toMatch(/<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t>Master Overview/);
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain("<w:i/>");
    // PDF float RGB conversion may round channel values by ±1 LSB (0x5F -> 0x5E).
    expect(xml).toMatch(/<w:color w:val="1A5[EF]B4"/i);
    // Wrapped multi-line filler paragraph merged into a single paragraph node.
    let mergedParaFound = false;
    imported.doc.descendants((n) => {
      if (n.type.name === "paragraph" && n.textContent.includes("This paragraph wraps") && n.textContent.includes("blue words.")) {
        mergedParaFound = true;
      }
      return true;
    });
    expect(mergedParaFound).toBe(true);
    // Bullet list reconstructed in numbering.xml.
    expect(imported.pkg.getText("word/numbering.xml")).toContain("<w:abstractNum");
    // Multi-column table reconstructed as a real OOXML table with header row & all cells.
    let tableCount = 0;
    let tableText = "";
    imported.doc.descendants((n) => {
      if (n.type.name === "table") {
        tableCount++;
        tableText += n.textContent;
      }
      return true;
    });
    expect(tableCount).toBe(1);
    for (const word of ["Item", "Owner", "Amount", "Alpha", "Alice", "100", "Beta", "Bob", "250"]) {
      expect(tableText).toContain(word);
    }
    expect(xml).toContain('w:orient="landscape"');
    const roundTripped = importDocx(exportDocx(imported));
    expect(roundTripped.doc.textContent).toContain("Master Overview");
    expect(roundTripped.doc.textContent).toContain("Landscape Schedule Page");
  }, 90_000);

  it.skipIf(!hasPdftotext())("runs OCR on scanned image-only PDF pages via OcrProvider, supports ocr: always and plain-string OCR, and warns gracefully when unavailable", async () => {
    const { pdf } = await renderer.render(buildDocx("<w:p/>"));
    const seenPngs: Uint8Array[] = [];
    const seenPages: number[] = [];
    const res = await pdfToDocx(pdf, {
      ocr: "auto",
      ocrDpi: 150,
      ocrProvider: async (png, info) => {
        seenPngs.push(png);
        seenPages.push(info.page);
        return {
          spans: [
            { top: 72, left: 72, width: 220, height: 18, runs: [{ text: "Scanned Heading", fontSizePt: 18, bold: true }] },
            { top: 110, left: 72, width: 400, height: 11, runs: [{ text: "Recognized body text from scan.", fontSizePt: 11 }] },
          ],
        };
      },
    });
    expect(res.pages).toBe(1);
    expect(res.ocrPages).toEqual([1]);
    expect(seenPages).toEqual([1]);
    expect(Array.from(seenPngs[0]!.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const doc = importDocx(res.docx);
    expect(doc.doc.textContent).toContain("Scanned Heading");
    expect(doc.doc.textContent).toContain("Recognized body text from scan.");

    // ocr: "always" overrides digital text layer and supports plain-string OcrResult.
    const { pdf: digitalPdf } = await renderer.render(buildDocx("<w:p><w:r><w:t>Original embedded digital text layer with plenty of characters.</w:t></w:r></w:p>"));
    const alwaysRes = await pdfToDocx(digitalPdf, {
      ocr: "always",
      ocrProvider: () => "OCR Line One\n\nOCR Paragraph Two",
    });
    expect(alwaysRes.ocrPages).toEqual([1]);
    const alwaysDoc = importDocx(alwaysRes.docx);
    expect(alwaysDoc.doc.textContent).toContain("OCR Line One");
    expect(alwaysDoc.doc.textContent).toContain("OCR Paragraph Two");
    expect(alwaysDoc.doc.textContent).not.toContain("Original embedded");

    // ocr: "always" with no provider and missing tesseract throws a clear error.
    await expect(
      pdfToDocx(digitalPdf, { ocr: "always", tesseractPath: "__nonexistent_tesseract_bin__" }),
    ).rejects.toThrow(/OCR requested/);

    let called = false;
    const off = await pdfToDocx(pdf, { ocr: "off", ocrProvider: () => { called = true; return ""; } });
    expect(called).toBe(false);
    expect(off.ocrPages).toEqual([]);

    const warned = await pdfToDocx(pdf, { ocr: "auto", tesseractPath: "__nonexistent_tesseract_bin__" });
    expect(warned.ocrPages).toEqual([]);
    expect(warned.warnings.some((w) => w.includes("Skipped OCR"))).toBe(true);
  }, 90_000);
});

describe("PDF import unit helpers", () => {
  it("parses pdftohtml XML preserving inline whitespace, self-closing tags, > in attrs, font names, bold/italic, colors and links", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE pdf2xml SYSTEM "pdf2xml.dtd">
<pdf2xml>
<page number="1" position="absolute" top="0" left="0" height="792" width="612">
  <fontspec id="0" size="11" family="ABCDEF+Calibri-Regular" color="#000000"/>
  <fontspec id="1" size="11" family="ABCDEF+Calibri-BoldItalic" color="#1a5fb4"/>
  <text top="72" left="72" width="220" height="12" font="0" title="a>b"><b>Hello</b> <b /><i>world</i> &amp; <a href="https://example.com" /><a href="https://example.com">link</a></text>
  <text top="90" left="72" width="120" height="12" font="1">Accent text</text>
</page>
<page number="2" width="792" height="612" />
</pdf2xml>`;
    const pages = parsePdftohtmlXml(xml);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.widthPt).toBe(612);
    expect(pages[1]!.widthPt).toBe(792);
    expect(pages[1]!.spans).toEqual([]);
    expect(pages[0]!.spans).toHaveLength(2);
    expect(pages[0]!.spans[0]!.runs.map((r) => r.text).join("")).toBe("Hello world & link");
    expect(pages[0]!.spans[0]!.runs[0]!.bold).toBe(true);
    // Self-closing <b /> must not make subsequent text bold.
    expect(pages[0]!.spans[0]!.runs[2]!.bold).toBeUndefined();
    expect(pages[0]!.spans[0]!.runs[2]!.italic).toBe(true);
    expect(pages[0]!.spans[0]!.runs[4]!.href).toBe("https://example.com");
    expect(pages[0]!.spans[1]!.runs[0]).toMatchObject({
      text: "Accent text",
      fontFamily: "Calibri",
      bold: true,
      italic: true,
      color: "1A5FB4",
    });

    // Adversarial linear-time ReDoS check on 50 KB attribute and font strings.
    const t0 = Date.now();
    const evilXml = `<pdf2xml><page number="1" width="612" height="792" ${"a".repeat(50_000)}><fontspec id="0" size="11" family="${"-".repeat(50_000)}x"/><text top="72" left="72" width="50" height="12" font="0">ok</text></page></pdf2xml>`;
    expect(parsePdftohtmlXml(evilXml)[0]!.spans[0]!.runs[0]!.text).toBe("ok");
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("parses Tesseract TSV into positioned spans and splits wide table gaps", () => {
    const tsv = [
      "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
      "5\t1\t1\t1\t1\t1\t200\t200\t120\t36\t95\tClause",
      "5\t1\t1\t1\t1\t2\t340\t200\t100\t36\t96\tOne",
      "5\t1\t1\t1\t1\t3\t900\t200\t140\t36\t94\tUSD 500",
    ].join("\n");
    const spans = parseTesseractTsv(tsv, 200);
    expect(spans).toHaveLength(2);
    expect(spans[0]!.runs[0]!.text).toBe("Clause One");
    expect(spans[1]!.runs[0]!.text).toBe("USD 500");
    expect(spans[0]!.left).toBeCloseTo(72, 1);
  });

  it("sanitizes untrusted font names, control-char URLs, #anchor links, headings vs numbered lists, and empty section pages", () => {
    const craftedFont = `Evil"/><w:b/><x a="y&z\u0007`;
    const pkg = reconstructDocxFromPages([
      {
        number: 1,
        widthPt: 612,
        heightPt: 792,
        spans: [
          { top: 72, left: 72, width: 220, height: 18, runs: [{ text: "1. Introduction", fontSizePt: 18, bold: true, fontFamily: craftedFont }] },
          { top: 110, left: 72, width: 300, height: 12, runs: [{ text: "Body paragraph with normal text.", fontSizePt: 11, fontFamily: craftedFont }] },
          { top: 140, left: 72, width: 300, height: 12, runs: [{ text: "1. First numbered item", fontSizePt: 11, fontFamily: craftedFont }] },
          { top: 158, left: 72, width: 300, height: 12, runs: [{ text: "2. Second numbered item", fontSizePt: 11, fontFamily: craftedFont }] },
          { top: 190, left: 72, width: 300, height: 12, runs: [{ text: "• First\u0007 bullet\uFFFE", fontSizePt: 11, fontFamily: craftedFont }] },
          { top: 208, left: 72, width: 300, height: 12, runs: [{ text: "• Second bullet", fontSizePt: 11, fontFamily: craftedFont }] },
          {
            top: 240,
            left: 72,
            width: 300,
            height: 12,
            runs: [
              { text: "Safe", fontSizePt: 11, href: "\u0001https://example.org/\u0007" },
              { text: " ", fontSizePt: 11 },
              { text: "Anchor", fontSizePt: 11, href: " #sec1" },
              { text: " and ", fontSizePt: 11 },
              { text: "Unsafe", fontSizePt: 11, href: "javascript:alert(1)" },
            ],
          },
        ],
      },
      // Empty landscape page between two portrait pages must keep its own section break.
      { number: 2, widthPt: 792, heightPt: 612, spans: [] },
      {
        number: 3,
        widthPt: 612,
        heightPt: 792,
        spans: [{ top: 72, left: 72, width: 140, height: 12, runs: [{ text: "Back to portrait", fontSizePt: 11, fontFamily: craftedFont }] }],
      },
    ]);

    const docXml = pkg.getText("word/document.xml")!;
    const stylesXml = pkg.getText("word/styles.xml")!;
    const relsXml = pkg.getText("word/_rels/document.xml.rels")!;
    const numXml = pkg.getText("word/numbering.xml")!;

    // All XML parts parse cleanly with zero injected elements or control chars.
    expect(() => parseXml(docXml)).not.toThrow();
    expect(() => parseXml(stylesXml)).not.toThrow();
    expect(() => parseXml(relsXml)).not.toThrow();
    expect(stylesXml).not.toContain("<x ");
    expect(docXml).not.toContain("\u0007");
    expect(docXml).not.toContain("\uFFFE");
    expect(relsXml).not.toContain("\u0001");
    expect(relsXml).not.toContain("\u0007");

    // Standalone numbered heading gets Heading1 (not ListParagraph), while 2-item numbered list gets numPr.
    expect(docXml).toMatch(/<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r>.*?1\. Introduction/);
    expect(numXml).toContain("<w:abstractNum");
    // External safe link kept cleanly; leading-whitespace #anchor and javascript: are NOT external rels.
    expect(relsXml).toContain('Target="https://example.org/"');
    expect(relsXml).not.toContain("#sec1");
    expect(relsXml).not.toContain("javascript:");

    // All 3 sections preserved: portrait (p1), empty landscape (p2), portrait (p3).
    const sectMatches = docXml.match(/<w:sectPr>/g) ?? [];
    expect(sectMatches).toHaveLength(3);
    expect(docXml).toContain('w:orient="landscape"');

    const doc = importDocx(pkg.toZip());
    expect(doc.doc.textContent).toContain("1. Introduction");
    expect(doc.doc.textContent).toContain("First bullet");
    expect(doc.doc.textContent).toContain("Back to portrait");
  });

  /** A line of text at `top`; `more` sets its size, weight or place. */
  const line = (top: number, text: string, more: { left?: number; width?: number; size?: number; bold?: boolean; href?: string } = {}) => ({
    top, left: more.left ?? 72, width: more.width ?? 300, height: more.size ?? 11,
    runs: [{ text, fontSizePt: more.size ?? 11, bold: more.bold, href: more.href }],
  });
  const page = (spans: ExtractedPage["spans"], number = 1): ExtractedPage => ({ number, widthPt: 612, heightPt: 792, spans });
  /** One line per paragraph of the result: style, then the number Word would print, then the text. */
  const outline = (pages: ExtractedPage[]) => {
    const d = importDocx(reconstructDocxFromPages(pages).toZip());
    const tracker = new NumberingTracker(loadContext(d).numbering);
    return elements(child(d.pkg.getXml("word/document.xml")!.root, "w:body"), "w:p").map((p) => {
      const pPr = child(p, "w:pPr");
      const numId = attr(child(child(pPr, "w:numPr"), "w:numId"), "w:val");
      const label = numId ? `${tracker.next(numId, 0)?.text}|` : "";
      const text = (e: XElement): string => (e.c ?? []).map((c) => (typeof c === "string" ? c : text(c))).join("");
      return `${attr(child(pPr, "w:pStyle"), "w:val") ?? "Normal"}: ${label}${text(p)}`;
    });
  };

  it("keeps every printed number: a start other than 1, an interruption, a page break, a restart and a gap", () => {
    expect(outline([
      page([
        line(72, "5. Payment is due"), line(100, "6. Interest is due"), line(128, "Some other text"), line(156, "7. Notices are sent"),
        line(184, "1. A restart"), line(212, "2. Its second"),
        line(240, "1. Directly again"), line(268, "2. And its second"),
        line(296, "12. Alone"), line(324, "40. Also alone"), line(352, "007. Not a number"),
      ]),
      page([line(72, "3. On the next page"), line(100, "2026. A year")], 2),
    ])).toEqual([
      "ListParagraph: 5.|Payment is due", "ListParagraph: 6.|Interest is due", "Normal: Some other text", "ListParagraph: 7.|Notices are sent",
      "ListParagraph: 1.|A restart", "ListParagraph: 2.|Its second",
      "ListParagraph: 1.|Directly again", "ListParagraph: 2.|And its second",
      "Normal: 12. Alone", "Normal: 40. Also alone", "Normal: 007. Not a number",
      "ListParagraph: 3.|On the next page", "Normal: 2026. A year",
    ]);
  });

  it("removes exactly the number of a list item that starts with spaces", () => {
    expect(outline([page([line(72, "  1. Leading"), line(100, " 2.  Second"), line(128, "  • Bullet")])])).toEqual([
      "ListParagraph: 1.|Leading", "ListParagraph: 2.|Second", expect.stringMatching(/^ListParagraph: .*\|Bullet$/),
    ]);
  });

  it("keeps numbered headings headings, and ranks heading levels by size", () => {
    const body = (top: number) => line(top, "Body text that is long enough to be the most common size in it", { width: 440 });
    expect(outline([page([
      line(72, "1. Definitions", { size: 18, bold: true }), line(110, "2. Interpretation", { size: 18, bold: true }), body(150),
      line(180, "A smaller one", { size: 14 }), body(210), line(240, "The smallest", { size: 12.5 }), body(270),
    ])]).filter((l) => !l.includes("Body"))).toEqual([
      "Heading1: 1. Definitions", "Heading1: 2. Interpretation", "Heading2: A smaller one", "Heading3: The smallest",
    ]);
    expect(outline([page([line(72, "The Agreement", { size: 28 }), body(130), line(160, "Part", { size: 20 }), body(200)])])[0]).toBe("Title: The Agreement");
  });

  it("joins lines, and keeps a hyphen unless the document shows that it only divides the word", () => {
    const wide = { width: 468 };
    const join = (first: string, second: string, ...others: string[]) =>
      outline([page([line(72, first, wide), line(85, second, wide), ...others.map((t, i) => line(150 + i * 40, t))])])[0];
    expect(join("The first line goes on ", "and ends")).toBe("Normal: The first line goes on and ends");
    expect(join("Notice of thirty-", "day periods")).toBe("Normal: Notice of thirty-day periods");
    expect(join("Notice of 30-", "day periods")).toBe("Normal: Notice of 30-day periods");
    expect(join("The Anglo-", "American rule")).toBe("Normal: The Anglo-American rule");
    expect(join("A pause -", "and more")).toBe("Normal: A pause - and more");
    expect(join("Keep it up-", "to-date always")).toBe("Normal: Keep it up-to-date always");
    expect(join("All pre-", "and post-closing steps")).toBe("Normal: All pre- and post-closing steps");
    expect(join("This agree-", "ment is made", "Another Agreement")).toBe("Normal: This agreement is made");
    expect(join("This agree\u00AD", "ment is made")).toBe("Normal: This agreement is made");
    // Both forms are used elsewhere, so nothing tells which one this is.
    expect(join("A long-", "term plan", "longterm and long-term")).toBe("Normal: A long-term plan");
  });

  it("keeps a wrapped clause with a number such as 1.1 or (a) in one paragraph, with a hanging indent", () => {
    const more = { left: 108, width: 432 };
    const pages = [page([
      line(72, "1.1 Information that is disclosed by", { width: 468 }), line(85, "either party.", more),
      line(120, "(a) A second clause that also wraps to", { width: 468 }), line(133, "one more line.", more),
    ])];
    expect(outline(pages)).toEqual(["Normal: 1.1 Information that is disclosed by either party.", "Normal: (a) A second clause that also wraps to one more line."]);
    expect(reconstructDocxFromPages(pages).getText("word/document.xml")).toContain('<w:ind w:left="720" w:hanging="720"/>');
  });

  it("starts a paragraph at the next number of a clause, but not at a reference in a wrapped line", () => {
    const wide = { width: 468 };
    const lines = (...texts: string[]) => outline([page(texts.map((t, i) => line(72 + i * 13, t, wide)))]);
    for (const [a, b] of [["1.1", "1.2"], ["(a)", "(b)"], ["(iv)", "(v)"], ["(h)", "(i)"], ["2.3.9", "2.3.10"]]) {
      expect(lines(`${a} The first`, `${b} The second`)).toEqual([`Normal: ${a} The first`, `Normal: ${b} The second`]);
    }
    for (const [a, b] of [["1.1", "1.1.1"], ["1.2.3", "1.3"], ["1.9", "2.1"], ["1.1", "(a)"], ["(b)", "(i)"]]) {
      expect(lines(`${a} The first:`, `${b} The second`)).toEqual([`Normal: ${a} The first:`, `Normal: ${b} The second`]);
    }
    // Back to a level above, also when paragraphs lie between.
    expect(lines("1.1 One;", "(a) two;", "(b) three.", "1.2 Four")).toEqual(["Normal: 1.1 One;", "Normal: (a) two;", "Normal: (b) three.", "Normal: 1.2 Four"]);
    expect(lines("(a) One;", "(i) two;", "(ii) three;", "(b) four")).toHaveLength(4);
    expect(lines("1.1 As stated in clause", "2.1 of this deed")).toHaveLength(1);
    expect(lines("2.1 Subject to clause", "1.1 of this deed")).toEqual(["Normal: 2.1 Subject to clause 1.1 of this deed"]);
    expect(lines("Notice is given within", "30 days")).toEqual(["Normal: Notice is given within 30 days"]);
  });

  it("refuses a PDF that would not fit in memory, and does not multiply table cells", () => {
    const many = Array.from({ length: 50_001 }, () => '<text top="1" left="1" width="1" height="1" font="0">x</text>').join("");
    expect(() => parsePdftohtmlXml(`<page number="1" width="612" height="792">${many}</page>`)).toThrow(/too large to import/);
    expect(parsePdftohtmlXml(`<page number="1" width="612" height="792">${many}</page>`, 60_000)[0]!.spans).toHaveLength(50_001);
    // One line of millions of pieces is refused while it is read, not after it.
    const parts = "<b>x</b>y".repeat(3_000_000);
    const before = process.memoryUsage().heapUsed;
    expect(() => parsePdftohtmlXml(`<page number="1" width="612" height="792"><text top="1" left="1" width="1" height="1" font="0">${parts}</text></page>`)).toThrow(/too large to import/);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(200 * 1024 * 1024);
    expect(() => parsePdftohtmlXml('<page number="1" width="612" height="792"/>'.repeat(5001))).toThrow(/too large to import/);
    expect(() => reconstructDocxFromPages([page([line(72, "x".repeat(5_000_001))])])).toThrow(/too large to import/);
    // A first row of 63 columns, and thousands of rows with two.
    const rows = Array.from({ length: 10_000 }, (_, i) => Array.from({ length: i ? 2 : 63 }, (_, c) => line(72 + i * 14, "x", { left: 20 + c * 20, width: 2 }))).flat();
    const xml = reconstructDocxFromPages([page(rows)]).getText("word/document.xml")!;
    expect((xml.match(/<w:tc>/g) ?? []).length).toBeLessThanOrEqual(50_000);
    expect(xml.match(/x<|x x/g)!.length).toBeGreaterThanOrEqual(10_000);
  }, 60_000);

  it("stays within Word's limits for page sizes and table columns, and keeps tables apart", () => {
    const huge = reconstructDocxFromPages([{ number: 1, widthPt: 1e300, heightPt: Number.NaN, spans: [line(72, "x")] }]).getText("word/document.xml")!;
    expect(huge).toContain('<w:pgSz w:w="31680" w:h="15840" w:orient="landscape"/>');
    const row = (top: number, columns: number, step: number) => Array.from({ length: columns }, (_, i) => line(top, "x", { left: 20 + i * step, width: 2 }));
    const many = reconstructDocxFromPages([page([...row(72, 70, 20), ...row(90, 70, 20)])]).getText("word/document.xml")!;
    expect(many).not.toContain("<w:tbl>");
    expect(many.match(/x/g)!.length).toBeGreaterThanOrEqual(140);
    const table = [...row(72, 3, 100), ...row(90, 3, 100)];
    const two = reconstructDocxFromPages([page(table), page(table, 2)]).getText("word/document.xml")!;
    expect(two.match(/<w:tbl>/g)).toHaveLength(2);
    expect(two).not.toContain("</w:tbl><w:tbl>");
    expect(two).not.toContain("</w:tbl><w:sectPr>");
  });

  it("reconstructs crafted pages in linear time", () => {
    const n = 30_000;
    const spans: Record<string, ExtractedPage["spans"]> = {
      links: Array.from({ length: n }, (_, i) => line(i * 28, "link", { href: `https://example.org/${i}` })),
      "one line": Array.from({ length: n }, (_, i) => line(72, "xy", { left: i * 3, width: 1 })),
      "spaces in a link": [line(72, "link", { href: `http:${" ".repeat(400_000)}x` })],
      "one endless number": [line(0, "1.".repeat(30_000), { width: 460 }), ...Array.from({ length: n / 3 }, (_, i) => line((i + 1) * 12, "1.1 more words", { width: 460 }))],
      "one paragraph": Array.from({ length: n }, (_, i) => line(i * 12, "some words", { width: 460 })),
      // Three columns; a last row joins the first two, so that every row before it has one column only.
      "no table": Array.from({ length: n / 2 }, (_, i) => [line(i * 14, "a", { width: 20 }), line(i * 14, "b", { left: 110, width: i ? 20 : 400 })]).flat(),
    };
    // In processor time, which depends much less on what else the machine is doing; the best of three if one is slow.
    for (const [name, s] of Object.entries(spans)) {
      let best = Infinity;
      for (let i = 0; i < 3 && best >= 5000; i++) {
        const start = process.cpuUsage();
        reconstructDocxFromPages([page(s)]);
        const { user, system } = process.cpuUsage(start);
        best = Math.min(best, (user + system) / 1000);
      }
      expect(best, name).toBeLessThan(5000);
    }
  }, 60_000);

  /** A PDF of empty pages of this size. */
  const emptyPdf = (width: number, height: number, pages = 1) => new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ")}]/Count ${pages}>>endobj\n` +
    Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${width} ${height}]>>endobj\n`).join("") + "trailer<</Root 1 0 R>>\n",
  );
  const pngSide = (png: Uint8Array) => new DataView(png.buffer, png.byteOffset).getUint32(16);

  it.skipIf(!hasPdftotext())("limits the size and number of the images made for OCR", async () => {
    let seen = { side: 0, dpi: 0 };
    await pdfToDocx(emptyPdf(14400, 14400), { ocr: "auto", ocrProvider: (png, info) => { seen = { side: pngSide(png), dpi: info.dpi }; return "x"; } });
    expect(seen.side ** 2).toBeLessThanOrEqual(40_000_000);
    expect(seen.side).toBeGreaterThan(5000);
    expect(seen.dpi).toBeCloseTo((seen.side / 14400) * 72, 0);
    const res = await pdfToDocx(emptyPdf(612, 792, 3), { ocr: "auto", maxScannedPages: 2, ocrDpi: 72, ocrProvider: () => "x" });
    expect(res.ocrPages).toEqual([1, 2]);
    expect(res.warnings).toEqual([expect.stringContaining("Skipped OCR on 1 page")]);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps the other pages when OCR fails on one, but fails with ocr: always", async () => {
    const pdf = emptyPdf(612, 792, 3);
    const ocrProvider = (_: Uint8Array, info: { page: number }) => {
      if (info.page === 1) throw new Error("no language pack");
      return info.page === 2 ? ({} as never) : "Readable text";
    };
    const res = await pdfToDocx(pdf, { ocr: "auto", ocrDpi: 72, ocrProvider });
    expect(res.ocrPages).toEqual([3]);
    expect(res.warnings).toEqual(["OCR failed on page 1: no language pack", expect.stringMatching(/^OCR failed on page 2: .*valid spans/)]);
    expect(importDocx(res.docx).doc.textContent).toBe("Readable text");
    await expect(pdfToDocx(pdf, { ocr: "always", ocrDpi: 72, ocrProvider })).rejects.toThrow("OCR failed on page 1: no language pack");
  }, 60_000);

  /** A PDF with one page per entry; `box` is what stands in its page dictionary. */
  const pdfWithImages = (kinds: ("scan" | "stamped" | "background" | "searchable" | "logo" | "title" | "drawing" | "blank" | "outlines" | "stampedOutlines" | "ruled" | "band" | "spaces")[], box = "/MediaBox[0 0 612 792]") => {
    const text = "BT /F 12 Tf 72 600 Td (Exhibit A) Tj ET";
    const image = "q 612 0 0 792 0 0 cm /I Do Q";
    const bars = Array.from({ length: 45 }, (_, i) => `72 ${720 - i * 14} 468 7 re f`).join(" ");
    const contents = {
      /** One image over the page. */
      scan: image,
      /** The same, with the mark of a signing service. */
      stamped: `${image} BT /F 8 Tf 20 780 Td (Envelope ID: 1234-5678-ABCD-EF01) Tj ET`,
      /** The same, behind a page of text. */
      background: `${image} BT /F 10 Tf 72 700 Td 14 TL ${"(A line of the text that this page really has.) Tj T* ".repeat(12)} ET`,
      /** The same, with the invisible text that scanning software adds. */
      searchable: `${image} BT 3 Tr /F 10 Tf 72 700 Td (Recognized) Tj ET`,
      /** A small image and some text. */
      logo: `q 60 0 0 60 72 700 cm /I Do Q ${text}`,
      title: text,
      /** Lines only, such as text that was turned into outlines. */
      drawing: "72 700 m 300 640 l 400 700 l 2 w S",
      blank: "",
      /** Text turned into outlines, with the mark of a signing service. */
      outlines: `${bars} BT /F 8 Tf 20 780 Td (Page 3) Tj ET`,
      stampedOutlines: `${bars} BT /F 8 Tf 20 780 Td (Envelope ID: 1234-5678-ABCD-EF01) Tj ET`,
      /** A table of 20 rows, and a page with a band at its top. */
      ruled: Array.from({ length: 20 }, (_, i) => `72 ${700 - i * 24} 468 24 re S BT /F 10 Tf 80 ${708 - i * 24} Td (Cell ${i}) Tj ET`).join(" "),
      band: `0.2 0.3 0.6 rg 0 772 612 20 re f 0 g ${text}`,
      /** Drawings, and no-break spaces apart from each other. */
      spaces: `72 72 468 648 re f ${Array.from({ length: 8000 }, (_, i) => `BT /F 4 Tf ${(i % 80) * 7} ${700 - Math.floor(i / 80) * 6} Td (\\240) Tj ET`).join(" ")}`,
    };
    const obj = (body: string) => `${body}endobj\n`;
    const stream = (dict: string, data: string) => obj(`<<${dict}/Length ${data.length}>>stream\n${data}\nendstream `);
    const bodies = [
      obj("<</Type/Catalog/Pages 2 0 R>>"),
      obj(`<</Type/Pages/Kids[${kinds.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}]/Count ${kinds.length}>>`),
      stream("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/ASCIIHexDecode", "00FF FF00>"),
      obj("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"),
      ...kinds.flatMap((kind, i) => [
        obj(`<</Type/Page/Parent 2 0 R${box}/Contents ${6 + i * 2} 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>`),
        stream("", contents[kind]),
      ]),
    ];
    return new TextEncoder().encode(`%PDF-1.4\n${bodies.map((b, i) => `${i + 1} 0 obj${b}`).join("")}trailer<</Root 1 0 R>>\n`);
  };

  it.skipIf(!hasPdftotext())("shows a scanned page as a picture that fills its page, and keeps the few words of other pages as text", async () => {
    const pdf = pdfWithImages(["logo", "scan", "scan", "logo"]);
    const res = await importPdf(pdf);
    expect(res).toMatchObject({ pages: 4, picturePages: [2, 3], ocrPages: [] });
    expect(res.warnings).toEqual([]);
    expect(res.doc.textContent).toBe("Exhibit AExhibit A");
    const xml = res.pkg.getText("word/document.xml")!;
    // 612 x 792 pt, from the corner of the page.
    expect(xml.match(/<wp:positionH relativeFrom="page"><wp:posOffset>0<\/wp:posOffset><\/wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0<\/wp:posOffset><\/wp:positionV><wp:extent cx="7772400" cy="10058400"\/>/g)).toHaveLength(2);
    // Each page is a section, so nothing shares a page with a picture.
    expect(xml.match(/<w:sectPr>/g)).toHaveLength(4);
    // Both logo pages share one embedded media file.
    const media = [...res.pkg.parts.keys()].filter((n) => n.startsWith("word/media/"));
    expect(media.filter((n) => !n.startsWith("word/media/page"))).toHaveLength(1);
    for (const n of [2, 3]) expect([...res.pkg.getBytes(`word/media/page${n}.jpeg`)!.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const again = importDocx(exportDocx(res));
    expect(again.pkg.has("word/media/page2.jpeg")).toBe(true);
    if (chromium) {
      const renderer = await PdfRenderer.launch({ executablePath: chromium });
      try {
        expect((await renderer.render(exportDocx(res))).pages).toBe(4);
      } finally {
        await renderer.close();
      }
    }
  }, 60_000);

  it.skipIf(!hasPdftotext())("reads a scan with OCR when asked, and shows the picture if OCR fails or finds nothing", async () => {
    const pdf = pdfWithImages(["scan", "scan", "scan"]);
    const res = await pdfToDocx(pdf, { ocr: "auto", ocrDpi: 72, ocrProvider: (_, info) => {
      if (info.page === 1) throw new Error("no language pack");
      return info.page === 2 ? " " : "Read";
    } });
    expect(res).toMatchObject({ ocrPages: [2, 3], picturePages: [1, 2], warnings: ["OCR failed on page 1: no language pack"] });
    expect(importDocx(res.docx).doc.textContent).toBe("Read");
    const limited = await pdfToDocx(pdf, { maxScannedPages: 1 });
    expect(limited).toMatchObject({ picturePages: [1], warnings: [expect.stringContaining("Left out scanned page(s) 2-3:")] });
  }, 60_000);

  it.skipIf(!hasPdftotext())("shows every page that its text does not stand for as a picture, or says what was left out", async () => {
    const res = await importPdf(pdfWithImages(["stamped", "background", "searchable", "title", "drawing", "blank"]));
    expect(res.picturePages).toEqual([1, 3, 5]);
    expect(res.warnings).toEqual(["Page 1 is shown as a picture; its text cannot be edited.", "Left out the picture behind the text of page(s) 2."]);
    expect(res.doc.textContent).toMatch(/^(A line of the text that this page really has\.\s*){12}Exhibit A$/);
    // The stamp is in the picture, and in its description.
    expect(res.pkg.getText("word/document.xml")).toContain('descr="Page 1: Envelope ID: 1234-5678-ABCD-EF01"');
    const read = await pdfToDocx(pdfWithImages(["stamped"]), { ocr: "auto", ocrDpi: 72, ocrProvider: () => "All of it" });
    expect(importDocx(read.docx).doc.textContent).toBe("All of it");
  }, 60_000);

  it.skipIf(!hasPdftotext())("shows a page of drawings and hardly any text as a picture, and names one with more text", async () => {
    const res = await pdfToDocx(pdfWithImages(["outlines", "stampedOutlines", "title"]));
    expect(res).toMatchObject({ picturePages: [1], warnings: [
      "Page 1 is shown as a picture; its text cannot be edited.",
      "Page(s) 2 have little text; if there are drawings on them, those were left out.",
    ] });
  }, 60_000);

  it.skipIf(!hasPdftotext())("limits the time for rendering all pages together", async () => {
    const dir = mkdtempSync(join(tmpdir(), "essman-test-"));
    try {
      const slow = join(dir, "pdftoppm");
      writeFileSync(slow, "#!/bin/sh\nexec sleep 30\n");
      chmodSync(slow, 0o755);
      const t0 = performance.now();
      // Every program but this one is quick; a page takes its whole timeout.
      const res = await pdfToDocx(pdfWithImages(Array.from({ length: 20 }, () => "scan" as const)), { pdftoppmPath: slow, timeoutMs: 1000 });
      expect(performance.now() - t0).toBeLessThan(9000);
      expect(res.picturePages).toEqual([]);
      expect(res.warnings.at(-1)).toContain("too slow to render");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(!hasPdftotext())("shows pages as pictures when rendering for OCR takes too long, and has no limit with timeoutMs: 0", async () => {
    // On this clock every page takes 20 s, whatever the machine does. 30 s for one program makes 150 s in total.
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 20_000));
    try {
      const pdf = pdfWithImages(Array.from({ length: 10 }, () => "scan" as const));
      const read = (ocr: "auto" | "always", timeoutMs: number) => pdfToDocx(pdf, { ocr, ocrDpi: 72, ocrProvider: () => "Read", timeoutMs });
      for (const ocr of ["auto", "always"] as const) {
        expect(await read(ocr, 30_000)).toMatchObject({
          ocrPages: [1, 2, 3, 4, 5, 6, 7, 8],
          picturePages: [9, 10],
          warnings: ["Skipped OCR on page(s) 9-10: rendering the pages takes too long (timeoutMs)."],
        });
      }
      expect(await read("auto", 0)).toMatchObject({ ocrPages: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], picturePages: [], warnings: [] });
    } finally {
      clock.mockRestore();
    }
  }, 60_000);

  it.skipIf(!hasPdftotext())("does not give OCR an image that pdftoppm did not finish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "essman-test-"));
    try {
      // The last argument is where to write to. Pictures (-jpeg) are made as usual.
      const broken = join(dir, "pdftoppm");
      writeFileSync(broken, `#!/bin/sh\ncase "$1" in -jpeg|-gray) exec pdftoppm "$@" ;; esac\nfor out; do :; done\nprintf 'P6\\n2 2\\n255\\n01234567890' > "$out.ppm"\n`);
      chmodSync(broken, 0o755);
      let asked = 0;
      const res = await pdfToDocx(pdfWithImages(["scan"]), { ocr: "auto", ocrProvider: () => (asked++, "Read"), pdftoppmPath: broken });
      expect(asked).toBe(0);
      expect(res).toMatchObject({ ocrPages: [], picturePages: [1], warnings: ["OCR failed on page 1: pdftoppm did not produce an image of the page"] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(!hasPdftotext())("gives OCR a PNG of the page as it is drawn", async () => {
    let png: Uint8Array = new Uint8Array();
    await pdfToDocx(pdfWithImages(["band"]), { ocr: "always", ocrDpi: 72, ocrProvider: (image) => { png = image; return "x"; } });
    const b = Buffer.from(png);
    expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([612, 792]);
    // One IDAT chunk of rows without a filter; the band is blue, the page below it white.
    const rows = inflateSync(b.subarray(41, 41 + b.readUInt32BE(33)));
    // The checksum of each chunk: strict readers refuse an image without it.
    for (let p = 8; p < b.length; p += b.readUInt32BE(p) + 12) {
      const end = p + 8 + b.readUInt32BE(p);
      expect(b.readUInt32BE(end)).toBe(crc32(b.subarray(p + 4, end)));
    }
    const at = (x: number, y: number) => [...rows.subarray(y * (612 * 3 + 1) + 1 + x * 3, y * (612 * 3 + 1) + 4 + x * 3)];
    expect(at(300, 10)).toEqual([51, 77, 153].map((v) => expect.closeTo(v, -1)));
    expect(at(300, 400)).toEqual([255, 255, 255]);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps short pages with a ruled table or a coloured band editable, and shows scans before looking for drawings", async () => {
    const res = await importPdf(pdfWithImages(["ruled", "band", "scan"]), { maxScannedPages: 1 });
    expect(res.picturePages).toEqual([3]);
    expect(res.doc.textContent).toContain("Cell 19");
    expect(res.doc.textContent).toContain("Exhibit A");
    expect((await pdfToDocx(pdfWithImages(["ruled", "band"]))).picturePages).toEqual([]);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps a page's own text, or its picture, when OCR reads nothing", async () => {
    const res = await pdfToDocx(pdfWithImages(["title", "scan"]), { ocr: "always", ocrDpi: 72, ocrProvider: () => "" });
    expect(res).toMatchObject({ ocrPages: [1, 2], picturePages: [2], warnings: ["OCR found no text on page 1; its own text was kept."] });
    expect(importDocx(res.docx).doc.textContent).toBe("Exhibit A");
  }, 60_000);

  it.skipIf(!hasPdftotext())("looks for drawings on a page of thousands of blank pieces of text in linear time", async () => {
    const t0 = performance.now();
    const res = await pdfToDocx(pdfWithImages(["spaces"]));
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(res.picturePages).toEqual([1]);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps the proportions of a scan larger than Word allows, and shows only the part of a page that a viewer shows", async () => {
    const xmlOf = async (box: string) => (await importPdf(pdfWithImages(["scan"], box))).pkg.getText("word/document.xml")!;
    const huge = reconstructDocxFromPages([{ number: 1, widthPt: 3168, heightPt: 2112, spans: [], picture: new Uint8Array([1]) }]).getText("word/document.xml")!;
    expect(huge).toContain('<wp:extent cx="20116800" cy="13411200"/>');
    expect(huge).toContain('<w:pgSz w:w="31680" w:h="21120" w:orient="landscape"/>');
    const cropped = await xmlOf("/MediaBox[0 0 612 792]/CropBox[100 100 400 500]");
    const [w, h] = /<w:pgSz w:w="(\d+)" w:h="(\d+)"/.exec(cropped)!.slice(1).map((n) => Number(n) / 20) as [number, number];
    // To the pixel, at 150 dpi.
    expect(Math.abs(w - 300)).toBeLessThan(0.5);
    expect(Math.abs(h - 400)).toBeLessThan(0.5);
  }, 60_000);

  it.skipIf(!hasPdftotext())("ignores formatting of the wrong type from an OCR provider, and reads very low pages", async () => {
    const bad = { text: "Read", fontFamily: 5, fontSizePt: "9", href: {}, color: [] } as never;
    const ocrProvider = () => ({ spans: [{ top: 10, left: 10, width: 40, height: 10, runs: [bad] }] });
    const res = await pdfToDocx(emptyPdf(200, 30), { ocr: "always", ocrProvider });
    expect(importDocx(res.docx).doc.textContent).toBe("Read");
  }, 60_000);

  it("runs tesseract with the image, language and resolution, and reads its output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "essman-test-"));
    try {
      // Stands in for tesseract: prints its arguments and the image as the recognized word.
      const bin = join(dir, "tesseract");
      writeFileSync(bin, `#!/bin/sh\nprintf 'header\\n5\\t1\\t1\\t1\\t1\\t1\\t100\\t100\\t50\\t10\\t90\\t%s/%s\\n' "$(cat "$1")" "$2 $3 $4 $5 $6 $7"\n`);
      chmodSync(bin, 0o755);
      const res = await tesseractOcr({ tesseractPath: bin, lang: "deu" })(new TextEncoder().encode("IMAGE"), { page: 1, widthPt: 612, heightPt: 792, dpi: 100 });
      expect(res).toMatchObject({ spans: [{ top: 72, left: 72, runs: [{ text: "IMAGE/stdout -l deu --dpi 100 tsv" }] }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects non-PDF, invalid maxBytes, or oversized buffers", async () => {
    await expect(pdfToDocx(new Uint8Array([1, 2, 3]))).rejects.toThrow(/Invalid PDF/);
    await expect(pdfToDocx(new TextEncoder().encode("<html>not a pdf</html>"))).rejects.toThrow(/%PDF-/);
    await expect(pdfToDocx(new TextEncoder().encode("%PDF-1.7\n1234567890"), { maxBytes: 10 })).rejects.toThrow(/maximum allowed size/);
    await expect(pdfToDocx(new TextEncoder().encode("%PDF-1.7\n1234567890"), { maxBytes: Number.NaN })).rejects.toThrow(/Invalid maxBytes/);
  });

  // -------------------------------------------------------------------------
  // Embedded pictures on pages with text (GH-72)
  // -------------------------------------------------------------------------

  /** Decode a minimal uncompressed/deflate RGBA or RGB PNG's header and pixels (filter 0 only). */
  function readPngBasic(png: Uint8Array): { width: number; height: number; colorType: number; pixels: Buffer } {
    const b = Buffer.from(png);
    expect([...b.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const width = b.readUInt32BE(16);
    const height = b.readUInt32BE(20);
    const colorType = b[25]!;
    const idats: Buffer[] = [];
    for (let p = 8; p < b.length; ) {
      const len = b.readUInt32BE(p);
      const type = b.toString("latin1", p + 4, p + 8);
      if (type === "IDAT") idats.push(b.subarray(p + 8, p + 8 + len));
      p += len + 12;
    }
    const raw = inflateSync(Buffer.concat(idats));
    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
    const rowLen = width * bpp;
    const pixels = Buffer.alloc(rowLen * height);
    for (let y = 0; y < height; y++) raw.copy(pixels, y * rowLen, y * (rowLen + 1) + 1, (y + 1) * (rowLen + 1));
    return { width, height, colorType, pixels };
  }

  /** Build a binary-safe PDF from object bodies (1-indexed). */
  function buildRawPdf(objects: (string | Buffer)[]): Uint8Array {
    const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
    objects.forEach((body, i) => {
      parts.push(Buffer.from(`${i + 1} 0 obj\n`, "latin1"));
      parts.push(typeof body === "string" ? Buffer.from(body, "latin1") : body);
      parts.push(Buffer.from("\nendobj\n", "latin1"));
    });
    parts.push(Buffer.from("trailer<</Root 1 0 R>>\n%%EOF\n", "latin1"));
    return new Uint8Array(Buffer.concat(parts));
  }

  function pdfStreamObj(dict: string, data: Buffer | string): Buffer {
    const buf = typeof data === "string" ? Buffer.from(data, "latin1") : data;
    return Buffer.concat([
      Buffer.from(`<<${dict}/Length ${buf.length}>>\nstream\n`, "latin1"),
      buf,
      Buffer.from("\nendstream", "latin1"),
    ]);
  }

  /** A tiny valid 2x2 RGB JPEG bytes (SOF0 3-component). */
  const TINY_JPEG = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAgX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC0AB//2Q==",
    "base64",
  );

  /** Where pictures and lines of text are in the editor, in CSS pixels. */
  const measurePictures = async (page: Awaited<ReturnType<typeof openPage>>, docxBytes: Uint8Array) =>
    page.evaluate(async (b64) => {
      const { EssmanEditor, importDocx } = (window as unknown as {
        essman: {
          EssmanEditor: new (mount: HTMLElement, opts: Record<string, unknown>) => {
            view: { dom: HTMLElement };
            layoutSettled: () => Promise<void>;
            destroy: () => void;
          };
          importDocx: (bytes: Uint8Array) => unknown;
        };
      }).essman;
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const doc = importDocx(bin);
      const mount = document.getElementById("m")!;
      mount.innerHTML = "";
      const editor = new EssmanEditor(mount, { document: doc, editable: false });
      await editor.layoutSettled();
      const pm = editor.view.dom;
      const imgs = [...pm.querySelectorAll("img")]
        .filter((img) => img.getAttribute("src")?.startsWith("blob:") || img.getAttribute("src")?.startsWith("data:"))
        .map((img) => {
          const r = img.getBoundingClientRect();
          const isAnchor = Boolean(img.closest(".essman-anchor"));
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, isAnchor };
        })
        .filter((r) => r.width > 0 && r.height > 0);
      const lines: { text: string; left: number; top: number; right: number; bottom: number }[] = [];
      for (const p of pm.querySelectorAll("p")) {
        const text = (p.textContent ?? "").trim();
        if (!text) continue;
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (!(node.textContent ?? "").trim()) continue;
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            if (r.width > 0 && r.height > 0) lines.push({ text, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
          }
        }
      }
      editor.destroy();
      return { imgs, lines };
    }, Buffer.from(docxBytes).toString("base64"));

  it.skipIf(!hasPdftotext())("keeps letterhead, between-paragraph and trailing inline pictures in reading order without overlapping text", async () => {
    // Letter 612 x 792; PDF y=0 is bottom, top=792-y-h.
    // Letterhead: left=200, top=40, w=200, h=40 (y=712)
    // Para1: left=72, top=120 (y=660)
    // Middle: left=72, top=160, w=120, h=50 (y=582)
    // Para2: left=72, top=240 (y=540)
    // Trailing: left=380, top=280, w=100, h=30 (y=482)
    const content = [
      "q 200 0 0 40 200 712 cm /I Do Q",
      "BT /F 12 Tf 72 660 Td (First paragraph after letterhead.) Tj ET",
      "q 120 0 0 50 72 582 cm /I Do Q",
      "BT /F 12 Tf 72 540 Td (Second paragraph after picture.) Tj ET",
      "q 100 0 0 30 380 482 cm /I Do Q",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "FF0000 00FF00 0000FF FFFF00>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const xml = res.pkg.getText("word/document.xml")!;
    // Each has a paragraph of its own. The last one ends beyond the text column, so it floats there.
    expect(xml.match(/<wp:inline\b/g)).toHaveLength(2);
    expect(xml.match(/<wp:anchor\b/g)).toHaveLength(1);
    // Reading order: letterhead -> First -> middle -> Second -> trailing.
    const i1 = xml.indexOf("2540000"); // 200 pt
    const t1 = xml.indexOf("First paragraph");
    const i2 = xml.indexOf("1524000"); // 120 pt
    const t2 = xml.indexOf("Second paragraph");
    const i3 = xml.indexOf("1270000"); // 100 pt
    expect(i1).toBeGreaterThan(0);
    expect(i1).toBeLessThan(t1);
    expect(t1).toBeLessThan(i2);
    expect(i2).toBeLessThan(t2);
    expect(t2).toBeLessThan(i3);
    // All 3 share the same bytes -> only 1 media file!
    expect([...res.pkg.parts.keys()].filter((n) => n.startsWith("word/media/"))).toHaveLength(1);
    // Round trip survives export and re-import.
    const again = importDocx(exportDocx(res));
    expect([...again.pkg.parts.keys()].filter((n) => n.startsWith("word/media/"))).toHaveLength(1);
    expect(again.doc.textContent).toContain("First paragraph after letterhead.");
    expect(again.doc.textContent).toContain("Second paragraph after picture.");
    // Measure in Chromium: no inline picture overlaps any text line, and
    // floating pictures sit within 6 pt of their text (even with spaceBeforePt).
    if (chromium) {
      const browser = await launchBrowser();
      try {
        const page = await openPage(browser);
        const inlineRes = await measurePictures(page, exportDocx(res));
        expect(inlineRes.imgs.map((i) => Math.round((i.width * 72) / 96))).toEqual([200, 120, 100]);
        expect(inlineRes.lines.length).toBeGreaterThanOrEqual(2);
        for (const img of inlineRes.imgs) {
          for (const ln of inlineRes.lines) {
            const overlaps =
              img.left < ln.right - 0.5 &&
              img.right > ln.left + 0.5 &&
              img.top < ln.bottom - 0.5 &&
              img.bottom > ln.top + 0.5;
            expect(overlaps, `inline picture overlapped "${ln.text}"`).toBe(false);
          }
        }

        // Floating picture beside text with spaceBeforePt on the paragraph.
        const floatPkg = reconstructDocxFromPages([
          {
            number: 1,
            widthPt: 612,
            heightPt: 792,
            spans: [
              line(72, "First line above gap."),
              line(120, "Second line with picture beside it."),
            ],
            pictures: [
              {
                top: 120,
                left: 300,
                width: 60,
                height: 12,
                data: res.pkg.getBytes([...res.pkg.parts.keys()].find((k) => k.startsWith("word/media/"))!)!,
                format: "png",
              },
            ],
          },
        ]);
        const floatRes = await measurePictures(page, floatPkg.toZip());
        const floatingImg = floatRes.imgs.find((i) => i.isAnchor);
        const secondLine = floatRes.lines.find((l) => l.text.includes("Second line"));
        expect(floatingImg).toBeDefined();
        expect(secondLine).toBeDefined();
        const ptDiff = (Math.abs(floatingImg!.top - secondLine!.top) * 72) / 96;
        expect(ptDiff).toBeLessThanOrEqual(6);
      } finally {
        await browser.close();
      }
    }
  }, 60_000);

  it.skipIf(!hasPdftotext())("anchors pictures beside or behind text as floating behind-text drawings and keeps text editable", async () => {
    const content = [
      "q 60 0 0 24 72 688 cm /I Do Q",
      "BT /F 12 Tf 150 692 Td (Text beside the picture stays editable.) Tj ET",
      "BT /F 12 Tf 72 620 Td (A second line with a stamp behind it.) Tj ET",
      "q 80 0 0 20 120 616 cm /I Do Q",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "CCCCCC CCCCCC CCCCCC CCCCCC>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const xml = res.pkg.getText("word/document.xml")!;
    expect(xml.match(/<wp:anchor\b[^>]*behindDoc="1"/g)).toHaveLength(2);
    expect(xml.match(/<wp:positionH relativeFrom="page">/g)).toHaveLength(2);
    expect(xml.match(/<wp:positionV relativeFrom="paragraph">/g)).toHaveLength(2);
    expect(res.doc.textContent).toContain("Text beside the picture stays editable.");
    expect(res.doc.textContent).toContain("A second line with a stamp behind it.");
  }, 60_000);

  it.skipIf(!hasPdftotext())("deduplicates identical pictures across pages and keeps unique wp:docPr ids", async () => {
    const content = (label: string) => [
      "q 50 0 0 50 72 500 cm /I Do Q",
      `BT /F 12 Tf 72 460 Td (${label}) Tj ET`,
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R 7 0 R]/Count 2>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "112233 445566 778899 AABBCC>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", content("Page one text")),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 8 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", content("Page two text")),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const media = [...res.pkg.parts.keys()].filter((n) => n.startsWith("word/media/"));
    expect(media).toHaveLength(1);
    const xml = res.pkg.getText("word/document.xml")!;
    const ids = [...xml.matchAll(/<wp:docPr id="(\d+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  }, 60_000);

  it.skipIf(!hasPdftotext())("preserves JPEG bytes verbatim and merges soft masks of different sizes into RGBA PNG", async () => {
    const content = [
      "q 80 0 0 80 72 680 cm /J Do Q",
      "q 80 0 0 80 200 680 cm /M Do Q",
      "BT /F 12 Tf 72 640 Td (Caption for images.) Tj ET",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[7 0 R]/Count 1>>",
      // 3: JPEG image
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode", TINY_JPEG),
      // 4: Soft mask (2x2 gray: top-left transparent 00, others opaque FF)
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/ASCIIHexDecode", "00 FF FF FF>"),
      // 5: 4x4 RGB image with 2x2 SMask (different size!)
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 4/Height 4/ColorSpace/DeviceRGB/BitsPerComponent 8/SMask 4 0 R/Filter/ASCIIHexDecode", "FF0000 ".repeat(16).trim() + ">"),
      // 6: Font
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      // 7: Page
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 8 0 R/Resources<</XObject<</J 3 0 R/M 5 0 R>>/Font<</F 6 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const media = [...res.pkg.parts.keys()].filter((n) => n.startsWith("word/media/"));
    const jpegName = media.find((n) => n.endsWith(".jpeg"));
    const pngName = media.find((n) => n.endsWith(".png"));
    expect(jpegName).toBeDefined();
    expect(pngName).toBeDefined();
    const jpegBytes = Buffer.from(res.pkg.getBytes(jpegName!)!);
    // Poppler may keep the trailing newline after the JPEG EOI marker (0xFF 0xD9).
    expect(jpegBytes.subarray(0, TINY_JPEG.length)).toEqual(TINY_JPEG);
    expect(jpegBytes.length).toBeLessThanOrEqual(TINY_JPEG.length + 1);
    const png = readPngBasic(res.pkg.getBytes(pngName!)!);
    expect(png.colorType).toBe(6); // RGBA
    expect(png.width).toBe(4);
    expect(png.height).toBe(4);
    // Top-left quadrant comes from mask (0,0) = 0; bottom-right from (1,1) = 255.
    expect(png.pixels[3]).toBe(0);
    expect(png.pixels[(3 * 4 + 3) * 4 + 3]).toBe(255);
  }, 60_000);

  it.skipIf(!hasPdftotext())("renders mirrored, stencil, stamp annotation and form XObject pictures", async () => {
    const content = [
      // Mirrored left-red / right-blue image (negative x scale swaps left and right)
      "q -60 0 0 40 132 700 cm /LR Do Q",
      // Stencil mask (red fill colour)
      "q 1 0 0 rg 50 0 0 40 180 700 cm /S Do Q",
      // Form XObject containing an image
      "q 1 0 0 1 280 700 cm /Fm Do Q",
      "BT /F 12 Tf 72 640 Td (Page with special pictures.) Tj ET",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[8 0 R]/Count 1>>",
      // 3: 2x1 left=red (FF0000), right=blue (0000FF)
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 1/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "FF0000 0000FF>"),
      // 4: Stencil image (1-bit ImageMask: solid black row in top half, transparent bottom)
      pdfStreamObj("/Type/XObject/Subtype/Image/ImageMask true/Width 2/Height 2/BitsPerComponent 1/Filter/ASCIIHexDecode", "00 FF>"),
      // 5: Form XObject drawing /LR at 40x40
      pdfStreamObj("/Type/XObject/Subtype/Form/BBox[0 0 40 40]/Resources<</XObject<</LR 3 0 R>>>>", "q 40 0 0 40 0 0 cm /LR Do Q"),
      // 6: Stamp annotation appearance stream
      pdfStreamObj("/Type/XObject/Subtype/Form/BBox[0 0 60 30]/Resources<</XObject<</LR 3 0 R>>>>", "q 60 0 0 30 0 0 cm /LR Do Q"),
      // 7: Font
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      // 8: Page with stamp annotation
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 9 0 R/Annots[<</Type/Annot/Subtype/Stamp/Rect[360 700 420 730]/AP<</N 6 0 R>>>>]/Resources<</XObject<</LR 3 0 R/S 4 0 R/Fm 5 0 R>>/Font<</F 7 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const xml = res.pkg.getText("word/document.xml")!;
    // All 4 pictures kept (mirrored, stencil, form XObject, stamp annotation).
    expect(xml.match(/<w:drawing\b/g)).toHaveLength(4);

    // Check actual rendered pixels by matching each drawing's wp:extent size.
    const relsXml = res.pkg.getText("word/_rels/document.xml.rels")!;
    const relMap = new Map<string, string>();
    for (const m of relsXml.matchAll(/Id="(rIdImg\d+)"[^>]*Target="([^"]+)"/g)) relMap.set(m[1]!, `word/${m[2]!}`);
    const drawings = [...xml.matchAll(/<w:drawing>[\s\S]*?<\/w:drawing>/g)].map((m) => m[0]);
    const findBySizePt = (wPt: number, hPt: number) => {
      const targetCx = String(Math.round(wPt * 12700));
      const targetCy = String(Math.round(hPt * 12700));
      const d = drawings.find((s) => s.includes(`cx="${targetCx}"`) && s.includes(`cy="${targetCy}"`));
      expect(d, `drawing with size ${wPt}x${hPt}pt`).toBeDefined();
      const rId = /r:embed="(rIdImg\d+)"/.exec(d!)![1]!;
      return readPngBasic(res.pkg.getBytes(relMap.get(rId)!)!);
    };
    const pxAt = (png: ReturnType<typeof readPngBasic>, x: number, y: number) => {
      const bpp = png.colorType === 6 ? 4 : 3;
      const off = (y * png.width + x) * bpp;
      return [png.pixels[off]!, png.pixels[off + 1]!, png.pixels[off + 2]!];
    };

    const mirroredPng = findBySizePt(60, 40);
    const midY = Math.floor(mirroredPng.height / 2);
    const [lr, , lb] = pxAt(mirroredPng, Math.floor(mirroredPng.width * 0.25), midY);
    const [rr, , rb] = pxAt(mirroredPng, Math.floor(mirroredPng.width * 0.75), midY);
    expect(lb).toBeGreaterThan(200);
    expect(lr).toBeLessThan(50);
    expect(rr).toBeGreaterThan(200);
    expect(rb).toBeLessThan(50);

    const stencilPng = findBySizePt(50, 40);
    const [sr, sg, sb] = pxAt(stencilPng, Math.floor(stencilPng.width / 2), Math.floor(stencilPng.height * 0.25));
    expect(sr).toBeGreaterThan(200);
    expect(sg).toBeLessThan(50);
    expect(sb).toBeLessThan(50);
  }, 60_000);

  it.skipIf(!hasPdftotext())("renders mirrored pictures correctly with /CropBox and /Rotate 90, and clips off-page boxes without stretching", async () => {
    const lrStream = pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 1/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "FF0000 0000FF>");
    // 1. Page with /CropBox [50 50 500 700] and mirrored picture.
    const cropPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      lrStream,
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/CropBox[50 50 500 700]/Contents 6 0 R/Resources<</XObject<</LR 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", "q -60 0 0 40 160 600 cm /LR Do Q\nBT /F 12 Tf 100 500 Td (Cropped page text.) Tj ET"),
    ]);
    const cropRes = await importPdf(cropPdf);
    expect(cropRes.warnings).toEqual([]);
    const cropMedia = [...cropRes.pkg.parts.keys()].filter((k) => k.startsWith("word/media/"));
    expect(cropMedia).toHaveLength(1);
    const cropPng = readPngBasic(cropRes.pkg.getBytes(cropMedia[0]!)!);
    const cOffL = (Math.floor(cropPng.height / 2) * cropPng.width + Math.floor(cropPng.width * 0.25)) * 3;
    const cOffR = (Math.floor(cropPng.height / 2) * cropPng.width + Math.floor(cropPng.width * 0.75)) * 3;
    expect(cropPng.pixels[cOffL + 2]).toBeGreaterThan(200); // blue on left after mirror
    expect(cropPng.pixels[cOffR]).toBeGreaterThan(200); // red on right after mirror

    // 2. Page with /Rotate 90.
    const rotPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      lrStream,
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Rotate 90/Contents 6 0 R/Resources<</XObject<</LR 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", "q 60 0 0 40 120 500 cm /LR Do Q\nBT /F 12 Tf 120 400 Td (Rotated page text.) Tj ET"),
    ]);
    const rotRes = await importPdf(rotPdf);
    expect(rotRes.warnings).toEqual([]);
    const rotMedia = [...rotRes.pkg.parts.keys()].filter((k) => k.startsWith("word/media/"));
    expect(rotMedia).toHaveLength(1);
    const rotPng = readPngBasic(rotRes.pkg.getBytes(rotMedia[0]!)!);
    // Must contain non-white colored pixels from the image.
    let colored = 0;
    for (let k = 0; k < rotPng.pixels.length; k += 3) {
      if (rotPng.pixels[k]! < 240 || rotPng.pixels[k + 1]! < 240 || rotPng.pixels[k + 2]! < 240) colored++;
    }
    expect(colored).toBeGreaterThan(0);

    // 3. Mirrored picture extending 30pt past left edge: clipped width ~50pt (not 80pt).
    const clipPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      lrStream,
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</LR 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", "q -80 0 0 40 50 700 cm /LR Do Q\nBT /F 12 Tf 72 640 Td (Edge clipped text.) Tj ET"),
    ]);
    const clipRes = await importPdf(clipPdf);
    expect(clipRes.warnings).toEqual([]);
    const clipXml = clipRes.pkg.getText("word/document.xml")!;
    const cx = Number(/<wp:extent cx="(\d+)"/.exec(clipXml)![1]) / 12700;
    expect(Math.abs(cx - 50)).toBeLessThan(2);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps side-by-side pictures without text in one paragraph (tallest inline, others floating)", async () => {
    const content = [
      "q 80 0 0 60 72 680 cm /I Do Q",
      "q 80 0 0 30 200 695 cm /I Do Q",
      "BT /F 12 Tf 72 620 Td (Paragraph below pair.) Tj ET",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "FF0000 00FF00 0000FF FFFF00>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const xml = res.pkg.getText("word/document.xml")!;
    expect(xml.match(/<wp:inline\b/g)).toHaveLength(1);
    expect(xml.match(/<wp:anchor\b/g)).toHaveLength(1);
    // Both drawings share the same w:p element.
    const paragraphs = [...xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
    const picPara = paragraphs.find((p) => p.includes("<wp:inline") && p.includes("<wp:anchor"));
    expect(picPara).toBeDefined();
    // Inline picture is the taller one (60pt = 762000 EMU).
    expect(picPara).toContain('cy="762000"');
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps page-covering photos when text is outside them, and leaves them out when most text lies on them", async () => {
    // 3 photos of 500x200 pt (= 300,000 pt² > half of 484,704 pt²), with >= STAMP_CHARS caption above them.
    const caption = "Caption above three large photos showing project milestones and deliverables. ".repeat(5);
    const photosContent = [
      `BT /F 10 Tf 56 760 Td (${caption.slice(0, 90)}) Tj 0 -12 Td (${caption.slice(90, 180)}) Tj 0 -12 Td (${caption.slice(180, 270)}) Tj 0 -12 Td (${caption.slice(270)}) Tj ET`,
      "q 500 0 0 200 56 510 cm /I Do Q",
      "q 500 0 0 200 56 290 cm /I Do Q",
      "q 500 0 0 200 56 70 cm /I Do Q",
    ].join("\n");
    const photosPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "224466 335577 446688 557799>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", photosContent),
    ]);
    const photosRes = await importPdf(photosPdf);
    expect(photosRes.warnings).toEqual([]);
    expect(photosRes.pkg.getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(3);

    // Full-page picture with most text lying ON it (> 50% chars).
    const behindTextContent = [
      "q 612 0 0 792 0 0 cm /I Do Q",
      "BT /F 12 Tf 72 600 Td (" + "Recognised scan text lying on top of the page picture. ".repeat(10) + ") Tj ET",
    ].join("\n");
    const behindPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "EEEEEE EEEEEE EEEEEE EEEEEE>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", behindTextContent),
    ]);
    const behindRes = await importPdf(behindPdf);
    expect(behindRes.warnings.some((w) => w.includes("behind the text") && w.includes("page(s) 1"))).toBe(true);
    expect(behindRes.pkg.getText("word/document.xml")!).not.toContain("<w:drawing");
    expect(behindRes.doc.textContent).toContain("Recognised scan text");
  }, 60_000);

  it.skipIf(!hasPdftotext())("shows a page with one small picture and no text as a whole-page picture, keeping page docPr id n", async () => {
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R 7 0 R]/Count 2>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "FF0000 00FF00 0000FF FFFF00>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      // Page 1: small picture, NO text -> must be whole-page picture.
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>>>>>",
      pdfStreamObj("", "q 60 0 0 60 72 600 cm /I Do Q"),
      // Page 2: small picture WITH text -> embedded picture, docPr id > pages.length (2).
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 8 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", "q 40 0 0 40 72 700 cm /I Do Q\nBT /F 12 Tf 72 640 Td (Page two text.) Tj ET"),
    ]);
    const res = await importPdf(pdf);
    expect(res.picturePages).toEqual([1]);
    const xml = res.pkg.getText("word/document.xml")!;
    const ids = [...xml.matchAll(/<wp:docPr id="(\d+)"/g)].map((m) => Number(m[1]));
    expect(ids).toEqual([1, 3]);
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps plain JPEG bytes on a page that also has a masked JPEG", async () => {
    const content = [
      "q 60 0 0 60 72 680 cm /J Do Q",
      "q 60 0 0 60 180 680 cm /JM Do Q",
      "BT /F 12 Tf 72 620 Td (Both plain and masked JPEG.) Tj ET",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[7 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode", TINY_JPEG),
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/ASCIIHexDecode", "00 FF FF FF>"),
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/SMask 4 0 R/Filter/DCTDecode", TINY_JPEG),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 8 0 R/Resources<</XObject<</J 3 0 R/JM 5 0 R>>/Font<</F 6 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings).toEqual([]);
    const media = [...res.pkg.parts.keys()].filter((k) => k.startsWith("word/media/"));
    const jpegName = media.find((k) => k.endsWith(".jpeg"));
    const pngName = media.find((k) => k.endsWith(".png"));
    expect(jpegName).toBeDefined();
    expect(pngName).toBeDefined();
    const jpegBytes = Buffer.from(res.pkg.getBytes(jpegName!)!);
    expect(jpegBytes.subarray(0, TINY_JPEG.length)).toEqual(TINY_JPEG);
    const png = readPngBasic(res.pkg.getBytes(pngName!)!);
    expect(png.colorType).toBe(6);
    expect(png.pixels[3]).toBe(0);
    expect(png.pixels[3 * 4 + 3]).toBe(255);
  }, 60_000);

  it.skipIf(!hasPdftotext())("warns and leaves out a rotated/mirrored/stencil picture that has text on top", async () => {
    const content = [
      "q -100 0 0 40 172 680 cm /I Do Q",
      "BT /F 12 Tf 80 695 Td (Text on mirrored image) Tj ET",
      "BT /F 12 Tf 72 620 Td (Normal text below.) Tj ET",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R]/Count 1>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "EEEEEE EEEEEE EEEEEE EEEEEE>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", content),
    ]);
    const res = await importPdf(pdf);
    expect(res.warnings.some((w) => w.includes("page(s) 1") && w.includes("text"))).toBe(true);
    expect(res.pkg.getText("word/document.xml")!).not.toContain("<w:drawing");
    expect(res.doc.textContent).toContain("Text on mirrored image");
  }, 60_000);

  it.skipIf(!hasPdftotext())("enforces maxEmbeddedImages, pixel limit, byte limit, time limit, warnings and tolerates Poppler failure on one page", async () => {
    const twoPics = [
      "q 40 0 0 40 72 500 cm /I Do Q",
      "q 40 0 0 40 150 500 cm /I Do Q",
      "BT /F 12 Tf 72 440 Td (Text line here.) Tj ET",
    ].join("\n");
    const onePic = [
      "q 40 0 0 40 72 500 cm /I Do Q",
      "BT /F 12 Tf 72 440 Td (Text line here.) Tj ET",
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R 7 0 R]/Count 2>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "FF0000 00FF00 0000FF FFFF00>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", twoPics),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 8 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", onePic),
    ]);

    // 1. maxEmbeddedImages checked from the list BEFORE extracting: page 1 (2 > 1) skipped, page 2 (1 <= 1) kept.
    const limited = await importPdf(pdf, { maxEmbeddedImages: 1 });
    expect(limited.pkg.getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(1);
    expect(limited.warnings.some((w) => w.includes("maxEmbeddedImages") && w.includes("1"))).toBe(true);

    // 2. Non-finite maxEmbeddedImages uses default.
    const nonFinite = await importPdf(pdf, { maxEmbeddedImages: Number.NaN });
    expect(nonFinite.pkg.getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(3);

    // 3. Byte limit (internal helper, no public option).
    const byteRes = await pdfToDocxWithLimits(pdf, {}, 10);
    expect(byteRes.warnings.some((w) => w.includes("bytes"))).toBe(true);
    expect(importDocx(byteRes.docx).pkg.getText("word/document.xml")!).not.toContain("<w:drawing");

    const dir = mkdtempSync(join(tmpdir(), "essman-test-"));
    try {
      // 4. Pixel limit checked before running pdfimages on the page.
      const fakeImages = join(dir, "pdfimages");
      writeFileSync(
        fakeImages,
        `#!/bin/sh\nif [ "$1" = "-list" ]; then\n  printf 'page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\\n'\n  printf '--------------------------------------------------------------------------------------------\\n'\n  printf '   1     0 image    8000  6000  rgb     3   8  image  no         3  0  1440  1440  100K 1.0%%\\n'\n  printf '   1     1 image    8000  6000  rgb     3   8  image  no         3  0  1440  1440  100K 1.0%%\\n'\n  printf '   2     0 image       2     2  rgb     3   8  image  no         3  0    72    72   12B 1.0%%\\n'\n  exit 0\nfi\nexec pdfimages "$@"\n`,
      );
      chmodSync(fakeImages, 0o755);
      const pxRes = await importPdf(pdf, { pdfimagesPath: fakeImages });
      expect(pxRes.warnings.filter((w) => w.includes("pixel"))).toHaveLength(1);
      expect(pxRes.warnings.some((w) => w.includes("page(s) 1") && w.includes("pixel"))).toBe(true);

      // 5. Failure on page 1 does not stop page 2.
      const failPage1 = join(dir, "pdfimages-fail1");
      writeFileSync(
        failPage1,
        `#!/bin/sh\nfor a in "$@"; do\n  if [ "$prev" = "-f" ] && [ "$a" = "1" ]; then echo "boom" >&2; exit 1; fi\n  prev="$a"\ndone\nexec pdfimages "$@"\n`,
      );
      chmodSync(failPage1, 0o755);
      const failRes = await importPdf(pdf, { pdfimagesPath: failPage1 });
      expect(failRes.warnings.some((w) => w.includes("page(s) 1") && w.includes("boom"))).toBe(true);
      expect(failRes.pkg.getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(1);

      // 6. Warns when pdftohtml reports no picture boxes despite pdfimages -list entries.
      const noBoxesHtml = join(dir, "pdftohtml-nobox");
      writeFileSync(
        noBoxesHtml,
        `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "-stdout" ]; then exec pdftohtml "$@"; fi\ndone\nfor out; do :; done\nprintf '<?xml version="1.0"?><pdf2xml><page number="1" width="612" height="792"></page></pdf2xml>\\n' > "$out.xml"\n`,
      );
      chmodSync(noBoxesHtml, 0o755);
      const noBoxRes = await importPdf(pdf, { pdftohtmlPath: noBoxesHtml });
      expect(noBoxRes.warnings.some((w) => w.includes("no picture boxes"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  /** One page of text with pictures; objects from 6 on are `extra`, which `names` maps to resources. */
  const pictureLine = (content: string, names: string, extra: (string | Buffer)[]) =>
    buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</XObject<<${names}>>/Font<</F 5 0 R>>>>>>`,
      pdfStreamObj("", `${content}\nBT /F 12 Tf 72 600 Td (${"Text below the pictures. ".repeat(3)}) Tj 0 -14 Td (${"More text of the page. ".repeat(12).slice(0, 80)}) Tj ET`),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      ...extra,
    ]);
  const image = (attrs: string, data: Buffer | string) => pdfStreamObj(`/Type/XObject/Subtype/Image/BitsPerComponent 8${attrs}`, data);
  const jpegIn = (color: string, data: Buffer) => image(`/Width 2/Height 2/ColorSpace${color}/Filter/DCTDecode`, data);
  const mediaOf = (docx: Uint8Array) => {
    const pkg = OpcPackage.fromZip(docx);
    return [...pkg.parts.keys()].filter((n) => n.startsWith("word/media/")).map((n) => ({ name: n, bytes: Buffer.from(pkg.getBytes(n)!) }));
  };
  /** Runs `use` with a program that stands in for a Poppler one. */
  const withFake = async (script: string, use: (path: string, dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), "essman-test-"));
    try {
      const path = join(dir, "fake");
      writeFileSync(path, `#!/bin/sh\n${script}\n`);
      chmodSync(path, 0o755);
      await use(path, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.skipIf(!hasPdftotext())("keeps the shape of a one-pixel picture with a large mask", async () => {
    const mask = Buffer.alloc(20 * 8, 0);
    for (let y = 0; y < 8; y++) mask.fill(255, y * 20, y * 20 + 10); // the left half is opaque
    const pdf = pictureLine("q 200 0 0 80 72 660 cm /S Do Q", "/S 6 0 R", [
      image("/Width 1/Height 1/ColorSpace/DeviceRGB/SMask 7 0 R", Buffer.from([0, 0, 200])),
      image("/Width 20/Height 8/ColorSpace/DeviceGray", mask),
    ]);
    const { docx, warnings } = await pdfToDocx(pdf);
    expect(warnings).toEqual([]);
    const png = readPngBasic(mediaOf(docx)[0]!.bytes);
    expect([png.width, png.height]).toEqual([20, 8]);
    expect([...png.pixels.subarray(0, 4)]).toEqual([0, 0, 200, 255]);
    expect(png.pixels[19 * 4 + 3]).toBe(0);
  }, 60_000);

  it("does not multiply a wide picture with a tall mask", () => {
    const strip = (width: number, height: number) => ({ width, height, channels: 1 as const, data: new Uint8Array(width * height) });
    expect(mergeWithMask(strip(3000, 1), strip(1, 2000))).toMatchObject({ width: 3000, height: 1 });
  });

  it.skipIf(!hasPdftotext())("keeps the bytes of a JPEG only if they show what the PDF shows", async () => {
    const sof = TINY_JPEG.indexOf(Buffer.from([0xff, 0xc0]));
    const sized = (width: number, height: number) => {
      const b = Buffer.from(TINY_JPEG);
      b.writeUInt16BE(height, sof + 5);
      b.writeUInt16BE(width, sof + 7);
      return b;
    };
    const show = (color: string, data: Buffer, extra: string[] = []) =>
      pdfToDocx(pictureLine("q 80 0 0 80 72 660 cm /J Do Q", "/J 6 0 R", [jpegIn(color, data), ...extra]));

    // 196 million pixels, declared as 4.
    const bomb = await show("/DeviceRGB", sized(14000, 14000));
    expect(mediaOf(bomb.docx)).toEqual([]);
    expect(bomb.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/page\(s\) 1: too many pixels/)]));

    // The same behind a fill byte, which decoders skip, with a false frame header in a comment.
    const hidden = Buffer.concat([
      TINY_JPEG.subarray(0, 2),
      Buffer.from([0xff, 0xff, 0xfe, 0, 14, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 2, 3]),
      sized(14000, 14000).subarray(2, sof),
      Buffer.from([0xff]),
      sized(14000, 14000).subarray(sof),
    ]);
    expect(jpegInfo(hidden)).toEqual({ width: 14000, height: 14000, components: 3 });
    expect(mediaOf((await show("/DeviceRGB", hidden)).docx)).toEqual([]);

    // Another size than declared, or another colour space: rendered as a viewer shows it.
    const other = await show("/DeviceRGB", sized(3, 2));
    expect(mediaOf(other.docx).map((m) => m.name)).toEqual([expect.stringMatching(/\.png$/)]);
    const spot = await show("[/DeviceN[/A/B/C]/DeviceRGB 7 0 R]", TINY_JPEG, [
      "<</FunctionType 4/Domain[0 1 0 1 0 1]/Range[0 1 0 1 0 1]/Length 2>>\nstream\n{}\nendstream",
    ]);
    expect(mediaOf(spot.docx).map((m) => m.name)).toEqual([expect.stringMatching(/\.png$/)]);

    // A viewer ignores the EXIF orientation, a browser does not: 6 (turned) becomes 1 (upright).
    const exif = (orientation: number) =>
      Buffer.concat([
        TINY_JPEG.subarray(0, 2),
        Buffer.from([0xff, 0xe1, 0, 34, ...Buffer.from("Exif\0\0MM\0*", "latin1"), 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]),
        TINY_JPEG.subarray(2),
      ]);
    const turned = mediaOf((await show("/DeviceRGB", exif(6))).docx)[0]!;
    expect(turned.name).toMatch(/\.jpeg$/);
    expect(turned.bytes.subarray(0, exif(1).length)).toEqual(exif(1));
  }, 60_000);

  it.skipIf(!hasPdftotext())("keeps a page's other pictures if one cannot be rendered", async () => {
    const pdf = pictureLine("q 40 0 0 40 72 700 cm /I Do Q\nq -40 0 0 40 240 700 cm /I Do Q\nq 40 0 0 40 300 700 cm /I Do Q", "/I 6 0 R", [
      image("/Width 2/Height 2/ColorSpace/DeviceRGB/Filter/ASCIIHexDecode", "FF0000 00FF00 0000FF FFFF00>"),
    ]);
    await withFake("echo boom >&2; exit 1", async (pdftoppmPath) => {
      const { docx, warnings } = await pdfToDocx(pdf, { pdftoppmPath });
      expect(OpcPackage.fromZip(docx).getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(2);
      expect(warnings).toContain("Could not extract embedded picture(s) on page(s) 1: boom");
    });
  }, 60_000);

  it.skipIf(!hasPdftotext())("says that embedded pictures are missing if pdfimages cannot list them", async () => {
    const { warnings } = await pdfToDocx(pdfWithImages(["logo"]), { pdfimagesPath: "__nonexistent_pdfimages__" });
    expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining("embedded pictures on all pages were left out")]));
  }, 60_000);

  it.skipIf(!hasPdftotext())("counts the bytes of a picture that is on many pages once", async () => {
    const pdf = pdfWithImages(["logo", "logo", "logo"]);
    const [logo] = mediaOf((await pdfToDocx(pdf)).docx);
    const { docx, warnings } = await pdfToDocxWithLimits(pdf, {}, logo!.bytes.length + 1);
    expect(warnings.filter((w) => w.includes("bytes"))).toEqual([]);
    const pkg = OpcPackage.fromZip(docx);
    // The repeated top logo becomes a single header part drawing with its own .rels.
    expect(pkg.getText("word/header1.xml")!.match(/<w:drawing\b/g)).toHaveLength(1);
    expect(pkg.getText("word/_rels/header1.xml.rels")).toContain('Target="media/image1.');
    expect(pkg.getText("word/document.xml")!.match(/<w:drawing\b/g) ?? []).toHaveLength(0);
  }, 60_000);

  it.skipIf(!hasPdftotext())("stops extracting when all pages together take too long, and names the pages left out", async () => {
    // Each run stays under its own timeout (2 s); twelve of them exceed the total of five timeouts.
    await withFake(`[ "$1" = "-list" ] || sleep 1\nexec pdfimages "$@"`, async (pdfimagesPath) => {
      const { docx, warnings } = await pdfToDocx(pdfWithImages(Array<"logo">(12).fill("logo")), { pdfimagesPath, timeoutMs: 2000 });
      const slow = warnings.filter((w) => w.includes("rendering took too long"));
      expect(slow).toEqual([expect.stringMatching(/page\(s\) \d+-12: /)]);
      const from = Number(/page\(s\) (\d+)-12/.exec(slow[0]!)![1]);
      expect(from).toBeGreaterThan(1);
      expect(OpcPackage.fromZip(docx).getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(from - 1);
    });
  }, 60_000);

  it.skipIf(!hasPdftotext())("does not look for drawings again once the time for it is used up", async () => {
    await withFake(`echo x >> "$(dirname "$0")/calls"\nsleep 0.5\nexec pdftoppm "$@"`, async (pdftoppmPath, dir) => {
      const { warnings } = await pdfToDocx(pdfWithImages(Array<"logo">(10).fill("logo")), { pdftoppmPath, timeoutMs: 700 });
      expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining("Did not look for drawings on page(s)")]));
      // 3.5 s in all, at half a second or more each.
      expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n").length).toBeLessThanOrEqual(7);
    });
  }, 60_000);

  it.skipIf(!chromium)("shows pictures at their place and size: outside the text column, beside a heading and beside a table", async () => {
    const data = new Uint8Array(await encodePng(1, 1, new Uint8Array([200, 0, 0]), 2));
    const pic = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, data, format: "png" as const });
    const filler = Array.from({ length: 6 }, (_, i) => line(400 + i * 14, "Body text that fills the whole width of the column from one margin to the other one."));
    const at = (top: number, left: number, text: string, size = 12) => ({ top, left, width: text.length * size * 0.5, height: size, runs: [{ text, fontSizePt: size }] });
    const spans = {
      column: [line(160, "Text below the banner."), ...filler],
      heading: [line(100, "Some text."), at(200, 72, "A heading of the page", 20), ...filler],
      table: [
        line(100, "Some text."),
        ...[0, 1, 2].flatMap((r) => ["Item", "Owner", "Amount"].map((t, c) => at(200 + r * 16, 72 + c * 150, `${t}${r}`))),
        ...filler,
      ],
    };
    // A last page of short lines makes the column of the whole section narrow.
    const signatures = [at(100, 144, "Signed:"), at(130, 144, "Name:")];
    const cases: { name: string; spans: ExtractedPage["spans"]; picture: ReturnType<typeof pic>; beside?: string; lastPage?: ExtractedPage["spans"] }[] = [
      { name: "wide, before a page of short lines", spans: spans.column, picture: pic(72, 40, 460, 100), lastPage: signatures },
      { name: "indented, before a page of short lines", spans: spans.column, picture: pic(200, 40, 100, 60), lastPage: signatures },
      { name: "banner", spans: spans.column, picture: pic(0, 40, 612, 90), beside: undefined },
      { name: "logo in the margin", spans: spans.column, picture: pic(20, 60, 40, 40), beside: undefined },
      { name: "beside a heading", spans: spans.heading, picture: pic(400, 200, 60, 20), beside: "A heading" },
      { name: "beside a table", spans: spans.table, picture: pic(500, 200, 60, 20), beside: "Item0" },
    ];
    const browser = await launchBrowser();
    try {
      const page = await openPage(browser);
      const pt = (px: number) => (px * 72) / 96;
      for (const c of cases) {
        const pkg = reconstructDocxFromPages([
          { number: 1, widthPt: 612, heightPt: 792, spans: c.spans, pictures: [c.picture] },
          ...(c.lastPage ? [{ number: 2, widthPt: 612, heightPt: 792, spans: c.lastPage }] : []),
        ]);
        const { imgs, lines } = await measurePictures(page, pkg.toZip());
        expect(imgs, c.name).toHaveLength(1);
        const [img] = imgs;
        const pageLeft = lines.find((l) => l.text.startsWith("Body text"))!.left - ((c.lastPage ? 144 : 72) * 96) / 72;
        expect(Math.abs(pt(img!.left - pageLeft) - c.picture.left), `${c.name}: left`).toBeLessThan(1);
        expect(Math.abs(pt(img!.width) - c.picture.width), `${c.name}: width`).toBeLessThan(1);
        expect(Math.abs(pt(img!.height) - c.picture.height), `${c.name}: height`).toBeLessThan(1);
        const text = lines.find((l) => l.text.startsWith(c.beside ?? "Text below"))!;
        if (c.beside) expect(Math.abs(pt(img!.top - text.top)), `${c.name}: top`).toBeLessThan(5);
        else expect(img!.bottom, `${c.name}: above the text`).toBeLessThanOrEqual(text.top + 0.5);
      }
    } finally {
      await browser.close();
    }
  }, 60_000);

  it.skipIf(!hasPdftotext())("does not take the picture of a scan that is left out", async () => {
    const res = await pdfToDocx(pdfWithImages(["scan", "scan", "logo"]), { maxScannedPages: 1 });
    expect(res.picturePages).toEqual([1]);
    expect(res.warnings).toEqual(expect.arrayContaining([expect.stringContaining("Left out scanned page(s) 2:")]));
    // The first scan and the logo.
    expect(OpcPackage.fromZip(res.docx).getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(2);
  }, 60_000);

  it.skipIf(!hasPdftotext())("names the pages of a program that fails on each of them in one warning, without its command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "essman-test-"));
    try {
      const fake = join(dir, "pdfimages");
      writeFileSync(fake, `#!/bin/sh\nif [ "$1" = "-list" ]; then exec pdfimages "$@"; fi\necho boom >&2\nexit 1\n`);
      chmodSync(fake, 0o755);
      const { warnings } = await pdfToDocx(pdfWithImages(["logo", "logo", "logo"]), { pdfimagesPath: fake });
      const failed = warnings.filter((w) => w.includes("boom"));
      expect(failed).toEqual(["Could not extract embedded picture(s) on page(s) 1-3: boom"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(!chromium)("keeps a picture cut into strips whole, staggered pictures in place, and both off the text around them", async () => {
    const png = await encodePng(1, 1, new Uint8Array([9, 9, 9]), 2);
    const pic = (top: number, left: number, width: number, height: number) => ({ top, left, width, height, data: new Uint8Array(png), format: "png" as const });
    const boxes = [
      // Four strips of one picture, then two pictures of which the lower one is the smaller.
      ...[0, 1, 2, 3].map((i) => pic(150 + i * 25, 72, 200, 25)),
      pic(330, 72, 100, 60), pic(360, 300, 100, 50),
    ];
    const pkg = reconstructDocxFromPages([{ number: 1, widthPt: 612, heightPt: 792, spans: [line(120, "Above"), line(280, "Between"), line(430, "Below")], pictures: boxes }]);
    const browser = await launchBrowser();
    try {
      const page = await openPage(browser);
      const r = await page.evaluate(async (b64) => {
        const E = (window as any).essman;
        const ed = new E.EssmanEditor(document.getElementById("m")!, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
        await ed.layoutSettled();
        await ed.layoutSettled();
        const paper = ed.root.querySelector(".essman-frame").getBoundingClientRect();
        const pt = (el: Element) => { const b = el.getBoundingClientRect(); return { top: (b.top - paper.top) * 0.75, bottom: (b.bottom - paper.top) * 0.75, left: (b.left - paper.left) * 0.75 }; };
        const text = (t: string) => { const range = document.createRange(); range.selectNodeContents([...ed.view.dom.querySelectorAll("p")].find((p: any) => p.textContent.includes(t)) as Node); return pt(range as unknown as Element); };
        return { pics: [...ed.view.dom.querySelectorAll("img[src]")].map(pt).sort((a, b) => a.top - b.top || a.left - b.left), between: text("Between"), below: text("Below") };
      }, Buffer.from(pkg.toZip()).toString("base64"));
      expect(r.pics).toHaveLength(6);
      const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1);
      for (const i of [0, 1, 2, 3]) {
        near(r.pics[i]!.top - r.pics[0]!.top, i * 25);
        near(r.pics[i]!.left, 72);
      }
      near(r.pics[5]!.top - r.pics[4]!.top, 30);
      near(r.pics[5]!.left, 300);
      expect(r.pics[3]!.bottom).toBeLessThanOrEqual(r.between.top + 1);
      expect(r.between.bottom).toBeLessThanOrEqual(r.pics[4]!.top + 1);
      expect(r.pics[5]!.bottom).toBeLessThanOrEqual(r.below.top + 1);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("reconstructs a page with thousands of pictures and lines in linear time (including interleaved inline pictures)", () => {
    const n = 5_000;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const spans = Array.from({ length: n }, (_, i) => line(i * 14, `Line ${i}`));
    const pictures = Array.from({ length: n }, (_, i) => ({
      top: i * 14,
      left: 400,
      width: 20,
      height: 10,
      data: png,
      format: "png" as const,
    }));
    const start = process.cpuUsage();
    const pkg = reconstructDocxFromPages([{ number: 1, widthPt: 612, heightPt: 792, spans, pictures }]);
    const { user, system } = process.cpuUsage(start);
    expect((user + system) / 1000).toBeLessThan(5000);
    expect([...pkg.parts.keys()].filter((k) => k.startsWith("word/media/"))).toHaveLength(1);
    expect(pkg.getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(n);

    // Inline picture late in a page of 16,000 lines must stay linear (not quadratic).
    const m = 16_000;
    const manyLines = Array.from({ length: m }, (_, i) => line(i * 14, `Line ${i}`));
    const latePic = [{ top: m * 14 + 20, left: 72, width: 40, height: 20, data: png, format: "png" as const }];
    const t0 = performance.now();
    const latePkg = reconstructDocxFromPages([{ number: 1, widthPt: 612, heightPt: 792, spans: manyLines, pictures: latePic }]);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(latePkg.getText("word/document.xml")!.match(/<wp:inline\b/g)).toHaveLength(1);
  }, 60_000);

  // -------------------------------------------------------------------------
  // Repeated headers, footers & page-number fields (GH-80)
  // -------------------------------------------------------------------------

  it("extracts repeated running text, multi-segment tab stops, and hyperlinks into header/footer parts with part-local rels", () => {
    const pages: ExtractedPage[] = [1, 2, 3].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [
        line(36, "Acme Corp", { left: 72, width: 80, bold: true, href: "https://acme.example/" }),
        line(36, `Page ${n} of 3`, { left: 480, width: 60 }),
        line(120, `Unique body text on page ${n}.`, { width: 468 }),
        line(744, "Confidential Footer", { left: 250, width: 112 }),
      ],
    }));

    const pkg = reconstructDocxFromPages(pages);
    const docXml = pkg.getText("word/document.xml")!;
    const hdrXml = pkg.getText("word/header1.xml")!;
    const hdrRels = pkg.getText("word/_rels/header1.xml.rels")!;
    const ftrXml = pkg.getText("word/footer1.xml")!;
    const docRels = pkg.getText("word/_rels/document.xml.rels")!;
    const stylesXml = pkg.getText("word/styles.xml")!;

    // Header and footer styles exist.
    expect(stylesXml).toContain('w:styleId="Header"');
    expect(stylesXml).toContain('w:styleId="Footer"');

    // Content moved out of body into real header/footer parts.
    expect(docXml).not.toContain("Acme Corp");
    expect(docXml).not.toContain("Confidential Footer");
    expect(docXml).not.toContain("Page 1 of 3");
    for (const n of [1, 2, 3]) expect(docXml).toContain(`Unique body text on page ${n}.`);

    // Header has cleared built-in tabs, multi-segment right tab stop, hyperlink with part-local rel, and PAGE / NUMPAGES fields.
    expect(hdrXml).toContain("Acme Corp");
    expect(hdrXml).toContain("<w:tab/>");
    expect(hdrXml).toContain('<w:tab w:val="clear" w:pos="4680"/>');
    expect(hdrXml).toContain('<w:tab w:val="clear" w:pos="9360"/>');
    expect(hdrXml).toContain('<w:tab w:val="right"');
    expect(hdrXml).toContain('<w:fldSimple w:instr=" PAGE ">');
    expect(hdrXml).toContain('<w:fldSimple w:instr=" NUMPAGES ">');
    expect(hdrRels).toContain('Target="https://acme.example/"');
    expect(docRels).not.toContain("https://acme.example/");

    // Footer is centered.
    expect(ftrXml).toContain("Confidential Footer");
    expect(ftrXml).toContain('<w:jc w:val="center"/>');

    // Round-trip through importDocx / exportDocx cleanly.
    const doc = importDocx(pkg.toZip());
    const rt = importDocx(exportDocx(doc));
    expect(rt.pkg.getText("word/header1.xml")).toContain("Acme Corp");
    expect(rt.pkg.getText("word/footer1.xml")).toContain("Confidential Footer");
    expect(rt.doc.textContent).not.toContain("Acme Corp");
    for (const n of [1, 2, 3]) expect(rt.doc.textContent).toContain(`Unique body text on page ${n}.`);
  });

  it("turns bare and decorated sequential page numbers into PAGE fields", () => {
    const barePkg = reconstructDocxFromPages([1, 2, 3].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(120, `Body ${n}`), line(750, String(n), { left: 300, width: 12 })],
    })));
    expect(barePkg.getText("word/footer1.xml")).toContain('<w:fldSimple w:instr=" PAGE ">');
    expect(barePkg.getText("word/document.xml")).toContain("Body 1");

    const dashPkg = reconstructDocxFromPages([1, 2, 3].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(120, `Body ${n}`), line(750, `- ${n} -`, { left: 290, width: 32 })],
    })));
    const ftr = dashPkg.getText("word/footer1.xml")!;
    expect(ftr).toContain('<w:fldSimple w:instr=" PAGE ">');
    expect(ftr).toContain("- ");
    expect(ftr).toContain(" -");
  });

  it("sets w:titlePg for different first page and keeps page 1's unique content in body while preserving a full-section footer", () => {
    const pages: ExtractedPage[] = [
      {
        number: 1,
        widthPt: 612,
        heightPt: 792,
        spans: [
          line(36, "Cover Letterhead Only On Page 1", { left: 72, width: 240 }),
          line(140, "Opening body text on page 1."),
          line(748, "Shared Footer All Pages", { left: 220, width: 172 }),
        ],
      },
      ...[2, 3, 4].map((n) => ({
        number: n,
        widthPt: 612,
        heightPt: 792,
        spans: [
          line(36, "Running Header Pages 2-4", { left: 72, width: 200 }),
          line(140, `Body text on page ${n}.`),
          line(748, "Shared Footer All Pages", { left: 220, width: 172 }),
        ],
      })),
    ];

    const pkg = reconstructDocxFromPages(pages);
    const docXml = pkg.getText("word/document.xml")!;
    const hdrXml = pkg.getText("word/header1.xml")!;
    const ftrXml = pkg.getText("word/footer1.xml")!;

    // w:titlePg is enabled.
    expect(docXml).toContain("<w:titlePg/>");
    // Page 1 unique letterhead stays in body (2026-12-31 decision).
    expect(docXml).toContain("Cover Letterhead Only On Page 1");
    // Pages 2..4 running header is in default header, NOT in body.
    expect(hdrXml).toContain("Running Header Pages 2-4");
    expect(docXml).not.toContain("Running Header Pages 2-4");
    // Shared footer is in footer1.xml AND referenced as BOTH default AND first!
    expect(ftrXml).toContain("Shared Footer All Pages");
    expect(docXml).not.toContain("Shared Footer All Pages");
    expect(docXml).toMatch(/<w:footerReference w:type="default" r:id="(rIdFtr\d+)"\/>/);
    const defaultFtrId = /<w:footerReference w:type="default" r:id="(rIdFtr\d+)"\/>/.exec(docXml)![1]!;
    expect(docXml).toContain(`<w:footerReference w:type="first" r:id="${defaultFtrId}"/>`);
  });

  it("keeps single-page PDFs and similar-looking non-header lines in the body", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    // 1. Single-page PDF with top strip and footer line -> zero header/footer parts.
    const singlePkg = reconstructDocxFromPages([{
      number: 1,
      widthPt: 612,
      heightPt: 792,
      spans: [line(36, "Top Strip Text"), line(140, "Body text"), line(748, "Page 1 of 1")],
      pictures: [{ top: 10, left: 72, width: 100, height: 20, data: png, format: "png" }],
    }]);
    expect([...singlePkg.parts.keys()].some((k) => /word\/(header|footer)\d+\.xml$/.test(k))).toBe(false);
    expect(singlePkg.getText("word/document.xml")).toContain("Top Strip Text");
    expect(singlePkg.getText("word/document.xml")).toContain("Page 1 of 1");

    // 2. Similar-looking lines that MUST stay in the body.
    const pairs: [string, string][] = [
      ["Section 1: Scope", "Section 2: Terms"],
      ["Clause 1", "Clause 2"],
      ["Draft v1", "Draft v2"],
      ["Item 1 of 3", "Item 2 of 3"],
      ["Confidential — Internal", "Confidential — External"],
      ["See page 1 for details", "See page 2 for details"],
      ["Page 1 of 5", "Page 9 of 5"],
    ];
    for (const [a, b] of pairs) {
      const pkg = reconstructDocxFromPages([
        { number: 1, widthPt: 612, heightPt: 792, spans: [line(36, a), line(140, "Body 1"), line(748, a)] },
        { number: 2, widthPt: 612, heightPt: 792, spans: [line(36, b), line(140, "Body 2"), line(748, b)] },
      ]);
      expect([...pkg.parts.keys()].some((k) => /word\/(header|footer)\d+\.xml$/.test(k)), `${a} / ${b}`).toBe(false);
      const docXml = pkg.getText("word/document.xml")!;
      expect(docXml, `${a}`).toContain(a);
      expect(docXml, `${b}`).toContain(b);
    }

    // 3. Static identical "1" on every page must NEVER become a PAGE field.
    const staticOne = reconstructDocxFromPages([1, 2].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(140, `Body ${n}`), line(748, "1", { left: 300, width: 12 })],
    })));
    for (const k of staticOne.parts.keys()) {
      if (/word\/(header|footer)\d+\.xml$/.test(k)) {
        expect(staticOne.getText(k)).not.toContain("fldSimple");
      }
    }

    // 4. 3-page sparse PDF where every page has only identical lines must NOT become a spurious w:titlePg header.
    const sparse = reconstructDocxFromPages([1, 2, 3].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(36, "OnlyLine")],
    })));
    expect([...sparse.parts.keys()].some((k) => /word\/(header|footer)\d+\.xml$/.test(k))).toBe(false);
    expect(sparse.getText("word/document.xml")).not.toContain("<w:titlePg/>");
    expect(sparse.getText("word/document.xml")!.match(/OnlyLine/g)).toHaveLength(3);

    // 5. Page number exceeding the stated total ("Page 3 of 2" on a 3-page PDF) must stay in the body.
    const badTotal = reconstructDocxFromPages([1, 2, 3].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(140, `Body ${n}`), line(748, `Page ${n} of 2`, { left: 460, width: 80 })],
    })));
    expect([...badTotal.parts.keys()].some((k) => /word\/(header|footer)\d+\.xml$/.test(k))).toBe(false);
    expect(badTotal.getText("word/document.xml")).toContain("Page 3 of 2");
  });

  it("positions header distance from in-flow text below a floating strip and keeps inline pic/text vertical order", () => {
    const picData = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Full-width floating strip at top=10..28 above in-flow text at top=36..47 -> w:header must be 720 (36 pt), not 360 (18 pt).
    const stripPkg = reconstructDocxFromPages([1, 2].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(36, "Header Below Strip"), line(140, `Body ${n}`)],
      pictures: [{ top: 10, left: 0, width: 612, height: 18, data: picData, format: "png" }],
    })));
    expect(stripPkg.getText("word/document.xml")).toContain('w:header="720"');

    // Header text at top=24 above inline logo at top=42 -> text paragraph precedes drawing paragraph.
    const orderedPkg = reconstructDocxFromPages([1, 2].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [line(24, "AboveLogoText"), line(140, `Body ${n}`)],
      pictures: [{ top: 42, left: 72, width: 60, height: 16, data: picData, format: "png" }],
    })));
    const hdrXml = orderedPkg.getText("word/header1.xml")!;
    expect(hdrXml.indexOf("AboveLogoText")).toBeGreaterThan(-1);
    expect(hdrXml.indexOf("<w:drawing>")).toBeGreaterThan(hdrXml.indexOf("AboveLogoText"));
  });

  it("stops headers and footers from leaking across section boundaries", () => {
    const pages: ExtractedPage[] = [
      { number: 1, widthPt: 612, heightPt: 792, spans: [line(36, "Section 1 Header"), line(140, "S1 body 1")] },
      { number: 2, widthPt: 612, heightPt: 792, spans: [line(36, "Section 1 Header"), line(140, "S1 body 2")] },
      // Section 2: landscape page with no header.
      { number: 3, widthPt: 792, heightPt: 612, spans: [line(140, "Landscape body")] },
    ];
    const pkg = reconstructDocxFromPages(pages);
    expect(pkg.getText("word/header1.xml")).toContain("Section 1 Header");
    // Empty header2.xml breaks inheritance on the landscape section.
    const hdr2 = pkg.getText("word/header2.xml")!;
    expect(hdr2).toBeDefined();
    expect(hdr2).not.toContain("Section 1 Header");
  });

  it("detects headers and footers in linear time on a 200-page document", () => {
    const pages: ExtractedPage[] = Array.from({ length: 200 }, (_, i) => ({
      number: i + 1,
      widthPt: 612,
      heightPt: 792,
      spans: [
        line(36, "Running Title", { left: 72, width: 100 }),
        line(140, `Body paragraph on page ${i + 1}.`, { width: 400 }),
        line(748, `Page ${i + 1} of 200`, { left: 460, width: 80 }),
      ],
    }));
    const t0 = performance.now();
    const pkg = reconstructDocxFromPages(pages);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(pkg.getText("word/header1.xml")).toContain("Running Title");
    expect(pkg.getText("word/footer1.xml")).toContain('<w:fldSimple w:instr=" PAGE ">');
    expect(pkg.getText("word/footer1.xml")).toContain('<w:fldSimple w:instr=" NUMPAGES ">');
    expect(pkg.getText("word/document.xml")).not.toContain("Running Title");
  });

  it("does not let two identical small pictures within 4 pt claim the same candidate on another page", () => {
    const picData = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pages: ExtractedPage[] = [
      {
        number: 1,
        widthPt: 612,
        heightPt: 792,
        spans: [line(140, "Body page 1.")],
        pictures: [
          { top: 20, left: 72, width: 16, height: 16, data: picData, format: "png" },
          { top: 22, left: 74, width: 16, height: 16, data: picData, format: "png" },
        ],
      },
      {
        number: 2,
        widthPt: 612,
        heightPt: 792,
        spans: [line(140, "Body page 2.")],
        // Only ONE picture on page 2.
        pictures: [{ top: 21, left: 73, width: 16, height: 16, data: picData, format: "png" }],
      },
    ];
    const pkg = reconstructDocxFromPages(pages);
    // Only 1 drawing moves into header1.xml; the second stays in the body of page 1.
    expect(pkg.getText("word/header1.xml")!.match(/<w:drawing\b/g)).toHaveLength(1);
    expect(pkg.getText("word/document.xml")!.match(/<w:drawing\b/g)).toHaveLength(1);
  });

  it.skipIf(!hasPdftotext())("extracts repeated strip image, running text, and PAGE/NUMPAGES fields end-to-end via pdfToDocx / importPdf", async () => {
    const makePageContent = (n: number) => [
      "q 468 0 0 18 72 758 cm /I Do Q",
      "BT /F 10 Tf 72 740 Td (Acme Quarterly Report) Tj ET",
      `BT /F 12 Tf 72 640 Td (BodyAlpha${n} unique paragraph on page ${n}.) Tj ET`,
      `BT /F 10 Tf 470 40 Td (Page ${n} of 3) Tj ET`,
    ].join("\n");
    const pdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[5 0 R 7 0 R 9 0 R]/Count 3>>",
      pdfStreamObj("/Type/XObject/Subtype/Image/Width 2/Height 1/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/ASCIIHexDecode", "1E50A0 1E50A0>"),
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 6 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", makePageContent(1)),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 8 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", makePageContent(2)),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 10 0 R/Resources<</XObject<</I 3 0 R>>/Font<</F 4 0 R>>>>>>",
      pdfStreamObj("", makePageContent(3)),
    ]);

    const { docx, warnings } = await pdfToDocx(pdf);
    expect(warnings).toEqual([]);
    const res = importDocx(docx);
    const docXml = res.pkg.getText("word/document.xml")!;
    const hdrXml = res.pkg.getText("word/header1.xml")!;
    const hdrRels = res.pkg.getText("word/_rels/header1.xml.rels")!;
    const ftrXml = res.pkg.getText("word/footer1.xml")!;

    // Strip image moved to header with part-local .rels and removed from body.
    expect(hdrXml.match(/<w:drawing\b/g)).toHaveLength(1);
    expect(hdrRels).toContain('Target="media/image1.');
    expect(docXml).not.toContain("<w:drawing");

    // Running text moved to header and removed from body.
    expect(hdrXml).toContain("Acme Quarterly Report");
    expect(docXml).not.toContain("Acme Quarterly Report");

    // Page numbers turned into PAGE / NUMPAGES fields in footer and removed from body.
    expect(ftrXml).toContain('<w:fldSimple w:instr=" PAGE ">');
    expect(ftrXml).toContain('<w:fldSimple w:instr=" NUMPAGES ">');
    expect(docXml).not.toContain("Page 1 of 3");
    expect(docXml).not.toContain("Page 2 of 3");
    expect(docXml).not.toContain("Page 3 of 3");

    // Every body word appears once (nothing lost or duplicated).
    for (const n of [1, 2, 3]) {
      expect(res.doc.textContent.match(new RegExp(`BodyAlpha${n}`, "g"))).toHaveLength(1);
    }

    // Also confirm direct importPdf returns the same structure.
    const imported = await importPdf(pdf);
    expect(imported.warnings).toEqual([]);
    expect(imported.pkg.getText("word/header1.xml")).toContain("Acme Quarterly Report");
    expect(imported.pkg.getText("word/footer1.xml")).toContain('<w:fldSimple w:instr=" PAGE ">');
  }, 60_000);

  it.skipIf(!hasPdftotext())("detects different first page (w:titlePg) and keeps similar text in body end-to-end via pdfToDocx", async () => {
    // 1. Different first page: page 1 has unique letterhead, pages 2-3 share running header, all 3 share footer.
    const titlePgPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[4 0 R 6 0 R 8 0 R]/Count 3>>",
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 5 0 R/Resources<</Font<</F 3 0 R>>>>>>",
      pdfStreamObj("", [
        "BT /F 12 Tf 72 742 Td (CoverTitleUniquePageOne) Tj ET",
        "BT /F 12 Tf 72 640 Td (Opening body text.) Tj ET",
        "BT /F 10 Tf 250 40 Td (Shared Footer Line) Tj ET",
      ].join("\n")),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 7 0 R/Resources<</Font<</F 3 0 R>>>>>>",
      pdfStreamObj("", [
        "BT /F 10 Tf 72 742 Td (Running Header Pages 2-3) Tj ET",
        "BT /F 12 Tf 72 640 Td (Second page body.) Tj ET",
        "BT /F 10 Tf 250 40 Td (Shared Footer Line) Tj ET",
      ].join("\n")),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 9 0 R/Resources<</Font<</F 3 0 R>>>>>>",
      pdfStreamObj("", [
        "BT /F 10 Tf 72 742 Td (Running Header Pages 2-3) Tj ET",
        "BT /F 12 Tf 72 640 Td (Third page body.) Tj ET",
        "BT /F 10 Tf 250 40 Td (Shared Footer Line) Tj ET",
      ].join("\n")),
    ]);

    const tp = await pdfToDocx(titlePgPdf);
    expect(tp.warnings).toEqual([]);
    const tpPkg = OpcPackage.fromZip(tp.docx);
    const tpDocXml = tpPkg.getText("word/document.xml")!;
    expect(tpDocXml).toContain("<w:titlePg/>");
    expect(tpDocXml).toContain("CoverTitleUniquePageOne");
    expect(tpDocXml).not.toContain("Running Header Pages 2-3");
    expect(tpPkg.getText("word/header1.xml")).toContain("Running Header Pages 2-3");
    expect(tpPkg.getText("word/footer1.xml")).toContain("Shared Footer Line");
    expect(tpDocXml).not.toContain("Shared Footer Line");
    const defaultFtrId = /<w:footerReference w:type="default" r:id="(rIdFtr\d+)"\/>/.exec(tpDocXml)![1]!;
    expect(tpDocXml).toContain(`<w:footerReference w:type="first" r:id="${defaultFtrId}"/>`);

    // 2. Similar-looking text stays in the body with no header/footer parts created.
    const similarPdf = buildRawPdf([
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[4 0 R 6 0 R]/Count 2>>",
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 5 0 R/Resources<</Font<</F 3 0 R>>>>>>",
      pdfStreamObj("", [
        "BT /F 10 Tf 72 742 Td (Section 1: Scope) Tj ET",
        "BT /F 12 Tf 72 640 Td (First section content.) Tj ET",
        "BT /F 10 Tf 72 40 Td (See page 1 for details) Tj ET",
      ].join("\n")),
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 7 0 R/Resources<</Font<</F 3 0 R>>>>>>",
      pdfStreamObj("", [
        "BT /F 10 Tf 72 742 Td (Section 2: Terms) Tj ET",
        "BT /F 12 Tf 72 640 Td (Second section content.) Tj ET",
        "BT /F 10 Tf 72 40 Td (See page 2 for details) Tj ET",
      ].join("\n")),
    ]);

    const sim = await pdfToDocx(similarPdf);
    expect(sim.warnings).toEqual([]);
    const simPkg = OpcPackage.fromZip(sim.docx);
    expect([...simPkg.parts.keys()].some((k) => /word\/(header|footer)\d+\.xml$/.test(k))).toBe(false);
    const simDocXml = simPkg.getText("word/document.xml")!;
    expect(simDocXml).toContain("Section 1: Scope");
    expect(simDocXml).toContain("Section 2: Terms");
    expect(simDocXml).toContain("See page 1 for details");
    expect(simDocXml).toContain("See page 2 for details");
  }, 60_000);

  it.skipIf(!chromium)("renders repeated header strip, PAGE/NUMPAGES fields, and different first page cleanly in Chromium", async () => {
    const stripPng = new Uint8Array(await encodePng(4, 1, new Uint8Array([30, 80, 160, 30, 80, 160, 30, 80, 160, 30, 80, 160]), 2));
    const fillerLines = (n: number, startTop = 100) =>
      Array.from({ length: 42 }, (_, k) => line(startTop + k * 14, `Filler page ${n} line ${k} with enough words to fill the page.`, { width: 468 }));

    const pages: ExtractedPage[] = [1, 2, 3].map((n) => ({
      number: n,
      widthPt: 612,
      heightPt: 792,
      spans: [
        line(36, "Company Report", { left: 72, width: 120 }),
        line(36, "RightTag", { left: 480, width: 60 }),
        ...fillerLines(n, 110),
        line(748, `Page ${n} of 3`, { left: 460, width: 80 }),
      ],
      pictures: [{ top: 10, left: 0, width: 612, height: 18, data: stripPng, format: "png" }],
    }));

    const pkg = reconstructDocxFromPages(pages);
    expect(pkg.getText("word/header1.xml")).toContain("<w:drawing>");
    expect(pkg.getText("word/_rels/header1.xml.rels")).toContain('Target="media/image1.png"');
    expect(pkg.getText("word/document.xml")).not.toContain("<w:drawing>");

    const browser = await launchBrowser();
    try {
      const page = await openPage(browser);
      const inspectDoc = async (b64: string) =>
        page.evaluate(async (data) => {
          const E = (window as any).essman;
          const doc = E.importDocx(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
          const ed = new E.EssmanEditor(document.getElementById("m")!, { document: doc, editable: false });
          await ed.layoutSettled();
          await ed.layoutSettled();
          const frames = [...ed.root.querySelectorAll(".essman-frame")];
          const bodyRects: DOMRect[] = [];
          const walker = document.createTreeWalker(ed.view.dom, NodeFilter.SHOW_TEXT);
          let tn: Node | null;
          while ((tn = walker.nextNode())) {
            if (!tn.textContent?.trim() || tn.parentElement?.closest(".essman-spacer")) continue;
            const range = document.createRange();
            range.selectNodeContents(tn);
            for (const r of range.getClientRects()) {
              if (r.height > 0 && r.width > 0) bodyRects.push(r);
            }
          }
          const frameInfo = frames.map((f) => {
            const fRect = f.getBoundingClientRect();
            const hdr = f.querySelector(".essman-header") as HTMLElement | null;
            const ftr = f.querySelector(".essman-footer") as HTMLElement | null;
            const imgs = [...(hdr?.querySelectorAll("img[src]") ?? [])].map((img) => ({
              naturalWidth: (img as HTMLImageElement).naturalWidth,
              bottom: img.getBoundingClientRect().bottom,
            }));
            const wordRect = (root: Element | null, word: string) => {
              if (!root) return null;
              const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
              let node: Node | null;
              while ((node = tw.nextNode())) {
                const idx = (node.textContent ?? "").indexOf(word);
                if (idx < 0) continue;
                const rg = document.createRange();
                rg.setStart(node, idx);
                rg.setEnd(node, idx + word.length);
                const r = rg.getBoundingClientRect();
                return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
              }
              return null;
            };
            const hdrRects = [
              ...(hdr ? [hdr.getBoundingClientRect()] : []),
              ...[...(hdr?.querySelectorAll("img") ?? [])].map((el) => el.getBoundingClientRect()),
            ].filter((r) => r.height > 0 && r.width > 0);
            const ftrRect = ftr ? ftr.getBoundingClientRect() : null;
            const inFrame = bodyRects.filter((r) => r.bottom > fRect.top + 1 && r.top < fRect.bottom - 1);
            let hdrOverlap = false;
            let ftrOverlap = false;
            for (const r of inFrame) {
              if (hdrRects.some((hr) => r.top < hr.bottom - 1 && r.bottom > hr.top + 1)) {
                hdrOverlap = true;
              }
              if (ftrRect && ftrRect.height > 0 && r.bottom > ftrRect.top + 1 && r.top < ftrRect.bottom - 1) {
                ftrOverlap = true;
              }
            }
            return {
              frameLeft: fRect.left,
              frameRight: fRect.right,
              headerText: hdr?.textContent?.trim() ?? "",
              footerText: ftr?.textContent?.trim() ?? "",
              headerImgs: imgs,
              leftWord: wordRect(hdr, "Company"),
              rightWord: wordRect(hdr, "RightTag"),
              checkedLines: inFrame.length,
              hdrOverlap,
              ftrOverlap,
            };
          });
          const bodyText = ed.view.dom.textContent ?? "";
          ed.destroy();
          return { frameCount: frames.length, frameInfo, bodyText };
        }, b64);

      // 1. Multi-page document with repeated header strip + PAGE/NUMPAGES footer.
      const result = await inspectDoc(Buffer.from(pkg.toZip()).toString("base64"));
      expect(result.frameCount).toBeGreaterThanOrEqual(2);
      expect(result.bodyText).not.toContain("Company Report");
      for (let i = 0; i < result.frameCount; i++) {
        const fi = result.frameInfo[i]!;
        expect(fi.checkedLines).toBeGreaterThan(0);
        expect(fi.headerText).toContain("Company Report");
        expect(fi.headerText).toContain("RightTag");
        expect(fi.headerImgs).toHaveLength(1);
        expect(fi.headerImgs[0]!.naturalWidth).toBeGreaterThan(0);
        // Header text sits strictly below the floating strip (w:header uses in-flow top=36, not strip top=10).
        expect(fi.leftWord!.top).toBeGreaterThanOrEqual(fi.headerImgs[0]!.bottom - 1);
        // Left segment is in the left half and right segment aligns near the right margin (built-in center tab cleared).
        const pageMid = (fi.frameLeft + fi.frameRight) / 2;
        expect(fi.leftWord!.left).toBeLessThan(pageMid);
        expect(fi.rightWord!.left).toBeGreaterThan(pageMid + 80);
        expect(fi.footerText).toContain(`Page ${i + 1} of ${result.frameCount}`);
        expect(fi.hdrOverlap, `frame ${i + 1} header overlaps body`).toBe(false);
        expect(fi.ftrOverlap, `frame ${i + 1} footer overlaps body`).toBe(false);
      }

      // 2. Multi-page document with different first page (w:titlePg):
      //    page 1 has unique cover text in the body and NO pages 2..N running header;
      //    pages 2..N show the running header, strip image (naturalWidth > 0), and PAGE/NUMPAGES;
      //    header and footer boxes do not overlap body paragraphs.
      const titlePgPkg = reconstructDocxFromPages([
        {
          number: 1,
          widthPt: 612,
          heightPt: 792,
          spans: [
            line(36, "UniqueCoverHeadingPage1", { left: 72, width: 220 }),
            ...fillerLines(1, 110),
            line(748, "Page 1 of 3", { left: 460, width: 80 }),
          ],
        },
        ...[2, 3].map((n) => ({
          number: n,
          widthPt: 612,
          heightPt: 792,
          spans: [
            line(36, "RunningHeaderPages2to3", { left: 72, width: 200 }),
            ...fillerLines(n, 110),
            line(748, `Page ${n} of 3`, { left: 460, width: 80 }),
          ],
          pictures: [{ top: 10, left: 0, width: 612, height: 18, data: stripPng, format: "png" as const }],
        })),
      ]);
      expect(titlePgPkg.getText("word/document.xml")).toContain("<w:titlePg/>");

      const tp = await inspectDoc(Buffer.from(titlePgPkg.toZip()).toString("base64"));
      expect(tp.frameCount).toBeGreaterThanOrEqual(2);
      // Page 1 keeps its unique content in the body and does NOT show the pages 2..N running header.
      expect(tp.bodyText).toContain("UniqueCoverHeadingPage1");
      expect(tp.bodyText).not.toContain("RunningHeaderPages2to3");
      expect(tp.frameInfo[0]!.headerText).not.toContain("RunningHeaderPages2to3");
      expect(tp.frameInfo[0]!.headerImgs).toHaveLength(0);
      expect(tp.frameInfo[0]!.footerText).toContain(`Page 1 of ${tp.frameCount}`);
      expect(tp.frameInfo[0]!.checkedLines).toBeGreaterThan(0);
      expect(tp.frameInfo[0]!.hdrOverlap, "titlePg page 1 header overlaps body").toBe(false);
      expect(tp.frameInfo[0]!.ftrOverlap, "titlePg page 1 footer overlaps body").toBe(false);
      // Pages 2..N show the running header, loaded strip image, and correct PAGE/NUMPAGES.
      for (let i = 1; i < tp.frameCount; i++) {
        const fi = tp.frameInfo[i]!;
        expect(fi.checkedLines).toBeGreaterThan(0);
        expect(fi.headerText).toContain("RunningHeaderPages2to3");
        expect(fi.headerImgs).toHaveLength(1);
        expect(fi.headerImgs[0]!.naturalWidth).toBeGreaterThan(0);
        expect(fi.footerText).toContain(`Page ${i + 1} of ${tp.frameCount}`);
        expect(fi.hdrOverlap, `titlePg page ${i + 1} header overlaps body`).toBe(false);
        expect(fi.ftrOverlap, `titlePg page ${i + 1} footer overlaps body`).toBe(false);
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});

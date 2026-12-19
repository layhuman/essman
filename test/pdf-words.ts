/** Word boxes from a PDF via poppler's pdftotext -bbox (tests only). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { buildDocx } from "./build-docx.js";

export function hasPdftotext(): boolean {
  try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return true; } catch { return false; }
}

/** The RGB colour at (xPt, yPt) of a PDF page (0-based), rendered by pdftoppm at `dpi`. */
export function pixelAt(pdf: Uint8Array, page: number, xPt: number, yPt: number, dpi = 144): [number, number, number] {
  const dir = mkdtempSync(join(tmpdir(), "essman-px-"));
  try {
    writeFileSync(join(dir, "a.pdf"), pdf);
    const ppm = execFileSync("pdftoppm", ["-r", String(dpi), "-f", String(page + 1), "-l", String(page + 1), join(dir, "a.pdf")], { maxBuffer: 64 << 20 });
    // Binary PPM: "P6\n<w> <h>\n255\n" then RGB bytes.
    const header = ppm.subarray(0, 32).toString("latin1").match(/^P6\s+(\d+)\s+(\d+)\s+255\s/)!;
    const w = +header[1];
    const h = +header[2];
    const px = (v: number, max: number) => Math.min(max - 1, Math.floor((v * dpi) / 72));
    const at = header[0].length + (px(yPt, h) * w + px(xPt, w)) * 3;
    return [ppm[at], ppm[at + 1], ppm[at + 2]];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether any pixel on the horizontal line y = yPt of a PDF page (0-based) is darker than `threshold`. */
export function darkPixelsOnLine(pdf: Uint8Array, page: number, yPt: number, dpi = 72, threshold = 160): number[] {
  const dir = mkdtempSync(join(tmpdir(), "essman-px-"));
  try {
    writeFileSync(join(dir, "a.pdf"), pdf);
    const ppm = execFileSync("pdftoppm", ["-r", String(dpi), "-f", String(page + 1), "-l", String(page + 1), join(dir, "a.pdf")], { maxBuffer: 64 << 20 });
    const header = ppm.subarray(0, 32).toString("latin1").match(/^P6\s+(\d+)\s+(\d+)\s+255\s/)!;
    const w = +header[1];
    const y = Math.floor((yPt * dpi) / 72);
    const out: number[] = [];
    for (let x = 0; x < w; x++) {
      const at = header[0].length + (y * w + x) * 3;
      if (Math.min(ppm[at], ppm[at + 1], ppm[at + 2]) < threshold) out.push((x * 72) / dpi);
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface Word { page: number; text: string; xMin: number; xMax: number; yMin: number; yMax: number; pageW: number; pageH: number }

/** Word boxes per page, via poppler's pdftotext -bbox. */
export function words(pdf: Uint8Array): Word[] {
  const dir = mkdtempSync(join(tmpdir(), "essman-pdf-"));
  try {
    writeFileSync(join(dir, "a.pdf"), pdf);
    const html = execFileSync("pdftotext", ["-bbox", join(dir, "a.pdf"), "-"], { encoding: "utf8" });
    const out: Word[] = [];
    let page = -1, pageW = 0, pageH = 0;
    for (const m of html.matchAll(/<page width="([\d.]+)" height="([\d.]+)">|<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)) {
      if (m[1]) { page++; pageW = +m[1]; pageH = +m[2]; continue; }
      out.push({ page, text: m[7], xMin: +m[3], yMin: +m[4], xMax: +m[5], yMax: +m[6], pageW, pageH });
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}


const FILLER = "the parties agree that the services shall be performed with reasonable skill care and diligence in accordance with good industry practice and all applicable laws regulations and codes of conduct".split(" ");
const filler = (seed: number, n: number) => Array.from({ length: n }, (_, i) => FILLER[(seed * 7 + i * 13) % FILLER.length]).join(" ");
const MARKERS = [
  ...Array.from({ length: 8 }, (_, i) => `END${i}`),
  ...Array.from({ length: 45 }, (_, i) => `R${i}`),
  "BRK1", "BRK2",
  ...Array.from({ length: 6 }, (_, i) => `END${100 + i}`),
];

/**
 * A Letter document with 1in margins whose body is hard to print well:
 * justified paragraphs that split across pages, a table that breaks between
 * rows, and a page break. Every paragraph and row ends in a unique marker.
 */
export function fidelityDocx(): Uint8Array {
  const para = (i: number) => `<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t xml:space="preserve">${filler(i, 140)} END${i}</w:t></w:r></w:p>`;
  const row = (i: number) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>R${i}</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t xml:space="preserve">${filler(i, 12)}</w:t></w:r></w:p></w:tc></w:tr>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:insideH w:val="single" w:sz="4" w:color="000000"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>${Array.from({ length: 45 }, (_, i) => row(i)).join("")}</w:tbl>`;
  const breakPara = `<w:p><w:r><w:t xml:space="preserve">Before the break BRK1</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t xml:space="preserve">after the break BRK2</w:t></w:r></w:p>`;
  const body = Array.from({ length: 8 }, (_, i) => para(i)).join("") + table + breakPara + Array.from({ length: 6 }, (_, i) => para(100 + i)).join("");
  const t = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;
  return buildDocx(body, { header: t("HEADERTEXT"), footer: t("FOOTERTEXT") });
}

/** Checks a PDF of fidelityDocx(): all body text inside each page's body, nothing lost, headers on every page. */
export function expectCleanPages(pdf: Uint8Array, pages: number): void {
  const ws = words(pdf);
  expect(new Set(ws.map((w) => w.page)).size).toBe(pages);
  const body = ws.filter((w) => w.text !== "HEADERTEXT" && w.text !== "FOOTERTEXT");
  // Letter with 1in margins: the body is y in [72, 720] on every page.
  const outside = body.filter((w) => w.yMin < 72 - 2 || w.yMax > w.pageH - 72 + 2);
  expect(outside.map((w) => `p${w.page + 1} "${w.text}" ${w.yMin.toFixed(1)}-${w.yMax.toFixed(1)}`)).toEqual([]);
  // Nothing clipped or duplicated.
  expect(body.map((w) => w.text).filter((t) => /^(END\d+|R\d+|BRK\d)$/.test(t))).toEqual(MARKERS);
  // The page break starts a new page, and each page's text starts at the top margin.
  const brk2 = body.find((w) => w.text === "BRK2")!;
  expect(body.find((w) => w.text === "BRK1")!.page).toBe(brk2.page - 1);
  for (let k = 1; k < pages; k++) {
    const first = body.filter((w) => w.page === k).sort((a, b) => a.yMin - b.yMin)[0];
    expect(first.yMin, `top of page ${k + 1}`).toBeLessThan(72 + 16);
  }
  // Header and footer (0.5in from the edges) on every page.
  for (const name of ["HEADERTEXT", "FOOTERTEXT"]) {
    expect(ws.filter((w) => w.text === name).map((w) => w.page)).toEqual(Array.from({ length: pages }, (_, i) => i));
  }
}

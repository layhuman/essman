import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const WORDS = "the parties agree that the services shall be performed with reasonable skill care and diligence in accordance with good industry practice and all applicable laws regulations and codes of conduct".split(" ");
function text(seed: number, words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[(seed * 7 + i * 13) % WORDS.length]);
  return out.join(" ");
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const p = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;

/** A floating picture run (100pt square by default) referencing the builder's {IMG} PNG. */
function anchorRun(o: { h?: string; v?: string; wrap?: string; behind?: boolean; sizePt?: number } = {}): string {
  const emu = (o.sizePt ?? 100) * 12700;
  return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="2" behindDoc="${o.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column">${o.h ?? "<wp:align>right</wp:align>"}</wp:positionH>` +
    `<wp:positionV relativeFrom="paragraph">${o.v ?? "<wp:posOffset>0</wp:posOffset>"}</wp:positionV>` +
    `<wp:extent cx="${emu}" cy="${emu}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${o.wrap ?? '<wp:wrapSquare wrapText="bothSides"/>'}<wp:docPr id="1" name="Picture 1"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="p.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="{IMG}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu}" cy="${emu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
}

interface Inspect {
  pageCount: number;
  P: number;
  bodyH: number;
  lines: { top: number; bottom: number; block: number; page: number }[];
  violations: string[];
}

async function render(page: Page, body: string, opts: Record<string, string> = {}): Promise<Inspect> {
  return page.evaluate(
    async ({ body, opts }) => {
      const E = (window as any).essman;
      const m = document.getElementById("m")!;
      m.replaceChildren();
      const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, opts)) });
      (window as any).ed = ed;
      await ed.layoutSettled();
      await ed.layoutSettled();
      return E.inspect(ed);
    },
    { body, opts },
  );
}

const chromium = findChromium();

describe.skipIf(!chromium)("print layout (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("paginates long text without any line crossing a page's margins", async () => {
    const body = Array.from({ length: 80 }, (_, i) => p(text(i, 20 + ((i * 37) % 160)))).join("");
    const r = await render(page, body);
    expect(r.pageCount).toBeGreaterThan(4);
    expect(r.violations).toEqual([]);
    // Every page has content.
    expect(new Set(r.lines.map((l) => l.page)).size).toBe(r.pageCount);
  });

  it("avoids widows and orphans", async () => {
    const body = Array.from({ length: 60 }, (_, i) => p(text(i, 60 + ((i * 53) % 90)))).join("");
    const r = await render(page, body);
    expect(r.violations).toEqual([]);
    const byBlock = new Map<number, number[]>();
    for (const l of r.lines) byBlock.set(l.block, [...(byBlock.get(l.block) ?? []), l.page]);
    let splits = 0;
    for (const pages of byBlock.values()) {
      if (pages.length < 4 || new Set(pages).size < 2) continue;
      splits++;
      for (const pg of new Set(pages)) expect(pages.filter((x) => x === pg).length, "lines of a paragraph on one page").toBeGreaterThanOrEqual(2);
    }
    expect(splits).toBeGreaterThan(0);
  });

  it("keeps headings with the next paragraph", async () => {
    const body = Array.from({ length: 30 }, (_, i) => p(`Heading ${i}`, `<w:pStyle w:val="Heading1"/>`) + p(text(i, 40 + ((i * 71) % 200)))).join("");
    const r = await render(page, body);
    expect(r.violations).toEqual([]);
    for (let b = 0; b < 60; b += 2) {
      const heading = r.lines.filter((l) => l.block === b);
      const next = r.lines.filter((l) => l.block === b + 1);
      expect(heading[heading.length - 1].page, `heading ${b / 2} with its paragraph`).toBe(next[0].page);
    }
  });

  it("starts a new page at page breaks, page-break-before and section breaks", async () => {
    const body =
      p("First page") +
      `<w:p><w:r><w:t>Before</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t>After break</w:t></w:r></w:p>` +
      p("Own page", `<w:pageBreakBefore/>`) +
      p("End of section", `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`) +
      p("Next section");
    const r = await render(page, body);
    expect(r.violations).toEqual([]);
    expect(r.pageCount).toBe(4);
    const firstLine = (block: number) => r.lines.filter((l) => l.block === block);
    expect(firstLine(1).map((l) => l.page)).toEqual([0, 1]); // "Before" | "After break"
    expect(firstLine(2)[0].page).toBe(2);
    expect(firstLine(4)[0].page).toBe(3);
    // "After break" sits at the top of page 2's body.
    expect(Math.abs(firstLine(1)[1].top - r.P)).toBeLessThan(2);
  });

  it("breaks tables between rows and keeps merged rows together", async () => {
    const row = (i: number) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${i % 5 === 1 ? '<w:vMerge w:val="restart"/>' : i % 5 === 2 ? "<w:vMerge/>" : ""}</w:tcPr>${p(`Row ${i}`)}</w:tc><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${p(text(i, 10 + (i % 4) * 20))}</w:tc></w:tr>`;
    const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>${Array.from({ length: 70 }, (_, i) => row(i)).join("")}</w:tbl>`;
    const r = await render(page, p("Intro") + table + p("After"));
    expect(r.pageCount).toBeGreaterThan(2);
    expect(r.violations).toEqual([]);
    const rowsPerPage = await page.evaluate(() => document.querySelectorAll("tr.essman-spacer:not(.essman-spacer-tail)").length);
    expect(rowsPerPage).toBe(r.pageCount - 1);
  });

  it("renders headers and footers with page numbers on every page", async () => {
    const footer = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>`;
    const body = Array.from({ length: 40 }, (_, i) => p(text(i, 120))).join("");
    const r = await render(page, body, {
      header: `<w:p><w:r><w:t>CONFIDENTIAL</w:t></w:r></w:p>`,
      firstHeader: `<w:p><w:r><w:t>LETTERHEAD</w:t></w:r></w:p>`,
      footer,
      sectExtra: "<w:titlePg/>",
    });
    const hf = await page.evaluate(() =>
      [...document.querySelectorAll(".essman-frame")].map((f) => ({
        header: f.querySelector(".essman-header")?.textContent ?? "",
        footer: f.querySelector(".essman-footer")?.textContent ?? "",
      })),
    );
    expect(hf.length).toBe(r.pageCount);
    expect(hf[0].header).toBe("LETTERHEAD");
    expect(hf.slice(1).every((x) => x.header === "CONFIDENTIAL")).toBe(true);
    // Different first page with no first-page footer: Word leaves page 1's footer blank.
    expect(hf[0].footer).toBe("");
    expect(hf.slice(1).map((x) => x.footer)).toEqual(hf.slice(1).map((_, i) => `Page ${i + 2} of ${r.pageCount}`));
  });

  it("aligns text at right tab stops with dot leaders", async () => {
    const body = `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9360"/></w:tabs></w:pPr><w:r><w:t>Clause 1. Definitions</w:t></w:r><w:r><w:tab/><w:t>3</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/></w:tabs></w:pPr><w:r><w:tab/><w:t>Centred</w:t></w:r></w:p>`;
    await render(page, body);
    const m = await page.evaluate(() => {
      const ps = document.querySelectorAll(".ProseMirror > p");
      const end = (p: Element) => {
        const r = document.createRange();
        r.selectNodeContents(p);
        const rects = [...r.getClientRects()];
        return { left: Math.min(...rects.map((x) => x.left)), right: Math.max(...rects.map((x) => x.right)) };
      };
      const origin = ps[0].getBoundingClientRect().left;
      const tab = ps[0].querySelector(".essman-tab")!;
      const walker = document.createTreeWalker(ps[1], NodeFilter.SHOW_TEXT);
      let node: Node | null, textNode: Text | null = null;
      while ((node = walker.nextNode())) if (node.textContent!.includes("Centred")) textNode = node as Text;
      const range = document.createRange();
      range.selectNodeContents(textNode!);
      const cr = range.getBoundingClientRect();
      return {
        rightEndPt: (end(ps[0]).right - origin) * 0.75,
        leader: getComputedStyle(tab).backgroundImage,
        centreMidPt: ((cr.left + cr.right) / 2 - origin) * 0.75,
      };
    });
    expect(m.rightEndPt).toBeGreaterThan(466.5);
    expect(m.rightEndPt).toBeLessThan(469.5);
    expect(m.leader).toContain("radial-gradient");
    expect(Math.abs(m.centreMidPt - 234)).toBeLessThan(2);
  });

  it("wraps text around a square-wrapped floating picture", async () => {
    const body = `<w:p>${anchorRun()}<w:r><w:t xml:space="preserve">${esc(text(3, 220))}</w:t></w:r></w:p>`;
    const r = await render(page, body);
    const m = await page.evaluate(() => {
      const pm = document.querySelector(".ProseMirror")!;
      const origin = pm.getBoundingClientRect();
      const pic = pm.querySelector(".essman-anchor")!.getBoundingClientRect();
      const para = pm.querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(para);
      // Line boxes of the text (excluding the picture itself).
      const lines = [...range.getClientRects()].filter((x) => x.height < 40 && x.width > 0 && !(x.left >= pic.left - 1 && x.right <= pic.right + 1 && x.top >= pic.top - 1));
      const beside = lines.filter((x) => x.bottom <= pic.bottom);
      const below = lines.filter((x) => x.top >= pic.bottom);
      const pt = (v: number) => v * 0.75;
      return {
        picLeft: pt(pic.left - origin.left), picRight: pt(pic.right - origin.left), picTop: pt(pic.top - origin.top), picW: pt(pic.width),
        besideMaxRight: pt(Math.max(...beside.map((x) => x.right)) - origin.left),
        belowMaxRight: pt(Math.max(...below.map((x) => x.right)) - origin.left),
        besideCount: beside.length,
      };
    });
    expect(r.violations).toEqual([]);
    expect(Math.abs(m.picW - 100)).toBeLessThan(1);
    expect(Math.abs(m.picRight - 468)).toBeLessThan(1.5); // right-aligned to the column
    expect(Math.abs(m.picTop)).toBeLessThan(1.5);
    expect(m.besideCount).toBeGreaterThan(3);
    expect(m.besideMaxRight).toBeLessThanOrEqual(m.picLeft + 0.5); // text stays clear of the picture
    expect(m.belowMaxRight).toBeGreaterThan(m.picLeft + 20); // and uses the full width below it
  });

  it("places pictures behind text without affecting the flow", async () => {
    const plain = await render(page, p(text(1, 120)));
    const body = `<w:p>${anchorRun({ h: "<wp:posOffset>1270000</wp:posOffset>", v: "<wp:posOffset>254000</wp:posOffset>", wrap: "<wp:wrapNone/>", behind: true })}<w:r><w:t xml:space="preserve">${esc(text(1, 120))}</w:t></w:r></w:p>`;
    const floated = await render(page, body);
    const m = await page.evaluate(() => {
      const pm = document.querySelector(".ProseMirror")!;
      const o = pm.getBoundingClientRect();
      const el = pm.querySelector(".essman-anchor") as HTMLElement;
      const b = el.getBoundingClientRect();
      return { left: (b.left - o.left) * 0.75, top: (b.top - o.top) * 0.75, z: getComputedStyle(el).zIndex, position: getComputedStyle(el).position };
    });
    expect(floated.lines.length).toBe(plain.lines.length);
    expect(m.position).toBe("absolute");
    expect(m.z).toBe("-1");
    expect(Math.abs(m.left - 100)).toBeLessThan(1);
    expect(Math.abs(m.top - 20)).toBeLessThan(1);
  });

  it("re-paginates while typing and stays stable", async () => {
    await render(page, Array.from({ length: 25 }, (_, i) => p(text(i, 90))).join(""));
    const r = await page.evaluate(async () => {
      const E = (window as any).essman;
      const ed = (window as any).ed;
      const before = ed.pageCount;
      // Insert a lot of text at the start.
      ed.view.dispatch(ed.view.state.tr.insertText("Lorem ipsum dolor sit amet. ".repeat(200), 1));
      await ed.layoutSettled();
      const mid = E.inspect(ed);
      // Then delete it again.
      ed.view.dispatch(ed.view.state.tr.delete(1, 1 + "Lorem ipsum dolor sit amet. ".length * 200));
      await ed.layoutSettled();
      const after = E.inspect(ed);
      return { before, mid: mid.pageCount, midViolations: mid.violations, after: after.pageCount, afterViolations: after.violations };
    });
    expect(r.mid).toBeGreaterThan(r.before);
    expect(r.midViolations).toEqual([]);
    expect(r.after).toBe(r.before);
    expect(r.afterViolations).toEqual([]);
  });

  it("produces a print document with one page per sheet", async () => {
    const html = await page.evaluate(async () => (window as any).ed.printableHtml());
    expect(html).toContain("@page{size:612pt 792pt;margin:0}");
    expect((html.match(/class="essman-frame"/g) ?? []).length).toBeGreaterThan(1);
    expect((page as Page & { errors: string[] }).errors).toEqual([]);
  });
});

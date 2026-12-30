/** Changing the page setup lays the pages out again, on the screen and in print. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

describe.skipIf(!chromium)("page setup (Chromium)", () => {
  let browser: Browser;
  let page: Page & { errors?: string[] };
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => { await browser?.close(); });

  it("lays out, frames and prints the pages at their new size, and like the saved file opened again", async () => {
    const r = await page.evaluate(async () => {
      const E = (window as any).essman;
      const words = "the parties agree that the services shall be performed with reasonable skill and care ".repeat(6);
      const para = (pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${words}</w:t></w:r></w:p>`;
      const sect = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
      const docx = E.buildDocx(para().repeat(14) + para(sect) + para().repeat(15), { header: "<w:p><w:r><w:t>HEAD</w:t></w:r></w:p>" });
      const m = document.getElementById("m")!;
      const open = async (bytes: Uint8Array) => {
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(bytes) });
        await ed.layoutSettled();
        await ed.layoutSettled();
        return ed;
      };
      const measure = (ed: any) => {
        const pt = (px: number) => Math.round(px * 0.75);
        const size = (el: Element) => { const b = el.getBoundingClientRect(); return [pt(b.width), pt(b.height)]; };
        const paras = [...ed.view.dom.querySelectorAll("p")];
        const i = E.inspect(ed);
        return {
          pages: ed.pageCount as number,
          frames: [...ed.root.querySelectorAll(".essman-frame")].map(size),
          textWidths: [size(paras[0])[0], size(paras.at(-1)!)[0]],
          lines: i.lines.length as number,
          violations: i.violations as string[],
        };
      };
      const ed = await open(docx);
      const before = measure(ed);
      const steps: Record<string, any> = {};
      for (const [name, change, section] of [
        ["a5", { widthPt: 419.55, heightPt: 595.3, marginTopPt: 36, marginRightPt: 36, marginBottomPt: 36, marginLeftPt: 36 }, "all"],
        ["mixed", { orientation: "landscape" }, 0],
      ] as const) {
        // The header stays open, at the width of its new page.
        ed.editHeaderFooter("header", 0);
        const accepted = ed.setPageSetup(change, section);
        await ed.layoutSettled();
        await ed.layoutSettled();
        const story = ed.root.querySelector(".essman-story-layer .ProseMirror");
        const storyWidth = story && Math.round(story.getBoundingClientRect().width * 0.75);
        ed.closeHeaderFooter();
        await ed.layoutSettled();
        const now = measure(ed);
        const html: string = await ed.printableHtml();
        const saved = ed.exportDocx();
        steps[name] = { accepted, storyWidth, now, html, saved };
      }
      for (const s of Object.values(steps)) {
        s.reopened = measure(await open(s.saved));
        delete s.saved;
      }
      return { before, steps };
    });
    expect(r.before.frames.every(([w, h]) => w === 612 && h === 792)).toBe(true);
    expect(r.before.textWidths).toEqual([468, 468]);

    const { a5, mixed } = r.steps as Record<string, any>;
    for (const s of [a5, mixed]) {
      expect(s.accepted).toBe(true);
      expect(s.now.violations).toEqual([]);
      expect(s.now).toEqual(s.reopened);
      const p = await browser.newPage();
      await p.setContent(s.html, { waitUntil: "load" });
      const pdf = (await p.pdf({ preferCSSPageSize: true, printBackground: true })).toString("latin1");
      await p.close();
      const boxes = [...pdf.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((b) => [+b[1]!, +b[2]!]);
      expect(boxes).toHaveLength(s.now.pages);
      boxes.forEach((box, i) => box.forEach((v, k) => expect(Math.abs(v - s.now.frames[i][k])).toBeLessThan(1.5)));
    }
    expect(a5.now.pages).toBeGreaterThan(r.before.pages);
    expect(a5.now.lines).toBeGreaterThan(r.before.lines);
    expect(a5.now.frames.every(([w, h]: number[]) => w === 420 && h === 595)).toBe(true);
    expect(a5.now.textWidths).toEqual([348, 348]);
    expect(a5.storyWidth).toBe(348);
    expect(mixed.now.frames[0]).toEqual([595, 420]);
    expect(mixed.now.frames.at(-1)).toEqual([420, 595]);
    expect(mixed.now.textWidths).toEqual([523, 348]);
    expect(mixed.storyWidth).toBe(523);
    expect(page.errors).toEqual([]);
  }, 60_000);
});

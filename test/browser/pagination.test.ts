import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { OpcPackage, CT, REL_TYPES, ROOT_NS_ATTRS } from "@essman/ooxml";
import { findChromium, launch, openPage } from "./harness.js";
import { anchorRun, inlineRun, buildDocx, footnoteXml, footnoteRefRun, endnoteXml, endnoteRefRun } from "../build-docx.js";
import { legalAgreementDocx } from "../../fixtures/samples.js";
import { hasPdftotext, fidelityDocx, expectCleanPages, pixelAt, words } from "../pdf-words.js";

/** Load .docx bytes into a fresh editor on the test page and return printableHtml(). */
async function printableHtml(page: Page, docx: Uint8Array): Promise<{ html: string; pages: number }> {
  return page.evaluate(async (b64) => {
    const E = (window as any).essman;
    const m = document.getElementById("m")!;
    m.replaceChildren();
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const ed = new E.EssmanEditor(m, { document: E.importDocx(bytes) });
    (window as any).ed = ed;
    await ed.layoutSettled();
    await ed.layoutSettled();
    return { html: await ed.printableHtml(), pages: ed.pageCount };
  }, Buffer.from(docx).toString("base64"));
}

/** Print an HTML document with Chromium's print engine, as the browser's "Save as PDF" does. */
async function printToPdf(browser: Browser, html: string): Promise<Uint8Array> {
  const p = await browser.newPage();
  try {
    await p.setContent(html, { waitUntil: "load" });
    return new Uint8Array(await p.pdf({ preferCSSPageSize: true, printBackground: true }));
  } finally {
    await p.close();
  }
}

const WORDS = "the parties agree that the services shall be performed with reasonable skill care and diligence in accordance with good industry practice and all applicable laws regulations and codes of conduct".split(" ");
function text(seed: number, words: number): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[(seed * 7 + i * 13) % WORDS.length]);
  return out.join(" ");
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const p = (t: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;

/**
 * Paragraphs of test words that fill at least `pages` pages under any
 * reasonable font: sized for a narrow font (Carlito, Calibri, Times New Roman
 * or Liberation at 11pt, about 700 words to a page), so a wide one (DejaVu
 * Sans, about 400) only adds pages. Line breaks depend on the fonts a machine
 * has, so every page-count assertion must hold for both.
 */
const fill = (pages: number) => Array.from({ length: Math.ceil((pages * 700) / 90) }, (_, i) => p(text(i, 90))).join("");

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

  // GH-36: the layout depends only on the document, never on the spacers of an earlier pass.
  describe("lays out an edited document like the same document reopened", () => {
    const EXACT = `<w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="exact"/>`;
    const line = (t: string) => p(t, EXACT);
    // 27 lines of 24pt fill a page. With one line `before`, `lines` of them and
    // the pad, `straddle` starts on line `lines` + 3, moved down by `twips`.
    const body = (twips: number, before: string, lines: number, straddle: string) =>
      before +
      Array.from({ length: lines }, (_, i) => line(`Line ${i}`)).join("") +
      p("Pad", `<w:spacing w:before="0" w:after="${twips}" w:line="480" w:lineRule="exact"/>`) +
      straddle +
      // Fractional heights, so the document's height is not a whole number of pixels.
      Array.from({ length: 5 }, (_, i) => p(`Tail ${i}`, `<w:spacing w:before="0" w:after="${twips % 7}" w:line="227" w:lineRule="exact"/>`)).join("");

    /** Open `docx`, apply `edit`, and compare the layout with that of the result exported and reopened. */
    const compare = (docx: string, edit: "deleteAbove" | "insertAbove" | "editInside" | "deleteInside" | "restyle", cut = 0) =>
      page.evaluate(
        async ({ docx, edit, cut }) => {
          const E = (window as any).essman;
          const m = document.getElementById("m")!;
          const settle = async (ed: any) => {
            await ed.layoutSettled();
            await ed.layoutSettled();
          };
          const signature = (ed: any) => {
            const spacers = ed.view.state.plugins.find((pl: any) => pl.key.startsWith("essman-pagination")).getState(ed.view.state).spacers;
            return JSON.stringify({
              pages: ed.pageCount,
              lines: E.inspect(ed).lines.map((l: any) => [l.block, l.page, Math.round(l.top)]),
              spacers: spacers.map((s: any) => [s.pos, s.kind, Math.round(s.height), Math.round(s.tail ?? 0)]),
            });
          };
          const open = async (document_: unknown) => {
            m.replaceChildren();
            const ed = new E.EssmanEditor(m, { document: document_ });
            await settle(ed);
            return ed;
          };
          const ed = await open(E.importDocx(E.buildDocx(docx, {})));
          try {
            const { state } = ed.view;
            const first = state.doc.child(0);
            if (edit === "restyle") {
              // Only a layout input changes: the text reflows, the document does not.
              // The fresh editor below is opened with the same style.
              m.style.letterSpacing = `-${cut / 50}px`;
              ed.refreshContext();
            } else if (edit === "deleteAbove") ed.view.dispatch(state.tr.delete(0, first.nodeSize));
            else if (edit === "insertAbove") ed.view.dispatch(state.tr.insert(0, first));
            else {
              let at = -1;
              state.doc.forEach((n: any, pos: number) => { if (n.textContent.startsWith("Straddle")) at = pos; });
              // Reflows the paragraph, so the old spacer is no longer at the start of a line.
              // Deleting can leave the old spacer holding back a word that now fits before it.
              ed.view.dispatch(edit === "editInside" ? state.tr.insertText("extraordinarily ", at + 1) : state.tr.delete(at + 10, at + 10 + cut));
            }
            await settle(ed);
            const edited = signature(ed);
            const bytes = ed.exportDocx();
            ed.destroy();
            const again = await open(E.importDocx(bytes));
            const reopened = signature(again);
            again.destroy();
            return { edited, reopened };
          } finally {
            m.style.letterSpacing = "";
          }
        },
        { docx, edit, cut },
      );

    for (const edit of ["deleteAbove", "insertAbove", "editInside", "deleteInside", "restyle"] as const) {
      it(`across a sweep of the page's end (${edit})`, async () => {
        const different: number[] = [];
        const splits = new Set<string>();
        // Twentieths of a point around the boundary (the tolerance is 0.5px, 7.5 twips).
        for (let twips = 0; twips <= 20; twips++) {
          const before = edit === "deleteAbove" ? line("Delete me") + line("Line a") : edit === "insertAbove" ? "" : line("Line a");
          // Every case has one line above `lines` once edited. An empty paragraph is
          // the page's 27th line: its box, not a font's glyphs, meets the page's
          // end, so it moves to the next page within the sweep.
          // Editing inside takes a paragraph that wraps, split with a spacer inside it.
          const inside = edit !== "deleteAbove" && edit !== "insertAbove";
          const r = await compare(body(twips, before, inside ? 21 : 24, inside ? p(`Straddle ${text(3, 150)}`, EXACT) : `<w:p><w:pPr>${EXACT}</w:pPr></w:p>`), edit, 1 + twips * 2);
          if (r.edited !== r.reopened) different.push(twips);
          const spacers: [number, string][] = JSON.parse(r.reopened).spacers;
          if (inside) expect(spacers.map((s) => s[1])).toContain("inline");
          splits.add(JSON.stringify(spacers.map((s) => s[0])));
        }
        expect(different).toEqual([]);
        if (edit === "deleteAbove" || edit === "insertAbove") expect(splits.size, "the sweep crosses the page's end").toBeGreaterThan(1);
      }, 120_000);
    }
  });

  it("paginates inside a scaled element as it does unscaled", async () => {
    const body = Array.from({ length: 60 }, (_, i) => p(text(i, 60 + ((i * 53) % 90)))).join("");
    const plain = await render(page, body);
    const before = await page.evaluate(() => document.getElementById("m")!.style.cssText);
    await page.evaluate(() => { document.getElementById("m")!.style.cssText += ";transform:scale(0.75);transform-origin:0 0"; });
    try {
      const scaled = await render(page, body);
      expect(plain.pageCount).toBeGreaterThan(2);
      expect(scaled.pageCount).toBe(plain.pageCount);
      expect(scaled.lines.map((l) => [l.block, l.page])).toEqual(plain.lines.map((l) => [l.block, l.page]));
    } finally {
      await page.evaluate((css) => { document.getElementById("m")!.style.cssText = css; }, before);
    }
  });

  it("keeps the scroll position while it measures again", async () => {
    await render(page, Array.from({ length: 80 }, (_, i) => p(text(i, 90))).join(""));
    const r = await page.evaluate(async () => {
      const ed = (window as any).ed;
      const m = document.getElementById("m")!;
      const css = m.style.cssText;
      try {
        m.style.height = "600px";
        const root = ed.root as HTMLElement;
        root.scrollTop = root.scrollHeight;
        const before = root.scrollTop;
        ed.view.dispatch(ed.view.state.tr.insertText("x", ed.view.state.doc.content.size - 2));
        await ed.layoutSettled();
        await ed.layoutSettled();
        return { before, after: root.scrollTop };
      } finally {
        m.style.cssText = css;
      }
    });
    expect(r.before).toBeGreaterThan(1000);
    expect(Math.abs(r.after - r.before)).toBeLessThan(2);
  });

  // Removing the only page break closes that page's header, which asks for another pass.
  it("settles only after the pass that closing a removed page's header asks for", async () => {
    await render(page, p("First") + p("Second", `<w:pageBreakBefore/>`), { header: p("H") });
    const r = await page.evaluate(async () => {
      const ed = (window as any).ed;
      ed.editHeaderFooter("header", 1);
      await ed.layoutSettled();
      const raf = window.requestAnimationFrame;
      let pending = 0;
      window.requestAnimationFrame = (cb) => {
        pending++;
        return raf.call(window, (t) => { pending--; cb(t); });
      };
      try {
        const { doc } = ed.view.state;
        ed.view.dispatch(ed.view.state.tr.delete(doc.child(0).nodeSize, doc.content.size));
        await ed.layoutSettled();
        return { pages: ed.pageCount, header: ed.headerFooter, pending };
      } finally {
        window.requestAnimationFrame = raf;
      }
    });
    expect(r).toEqual({ pages: 1, header: null, pending: 0 });
  });

  // Removing the spacers redraws around the caret, which would break an input method's composition.
  it("leaves the spacers alone while an input method composes", async () => {
    await render(page, Array.from({ length: 60 }, (_, i) => p(text(i, 90))).join(""));
    const r = await page.evaluate(async () => {
      const ed = (window as any).ed;
      const dom = ed.view.dom as HTMLElement;
      const frames = () => new Promise((resolve) => setTimeout(resolve, 200));
      const first = () => dom.querySelector(".essman-spacer");
      const spacer = first();
      dom.dispatchEvent(new CompositionEvent("compositionstart"));
      const composing = ed.view.composing;
      ed.view.dispatch(ed.view.state.tr.insertText("x", ed.view.state.doc.content.size - 2));
      await frames();
      const kept = first() === spacer;
      dom.dispatchEvent(new CompositionEvent("compositionend"));
      await ed.layoutSettled();
      return { composing, kept, redrawn: first() !== spacer };
    });
    expect(r).toEqual({ composing: true, kept: true, redrawn: true });
  });

  // Removing the spacers recreates the copies of header rows, whose pictures
  // load again; that must not start another round of passes.
  it("settles with a picture in a repeated header row", async () => {
    const cell = (content: string) => `<w:tc><w:p>${content}</w:p></w:tc>`;
    const row = (content: string, trPr = "") => `<w:tr>${trPr}${cell(content)}</w:tr>`;
    const table =
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>` +
      row(inlineRun(20), `<w:trPr><w:tblHeader/></w:trPr>`) +
      Array.from({ length: 80 }, (_, i) => row(`<w:r><w:t>Row ${i}</w:t></w:r>`)).join("") +
      `</w:tbl>`;
    await render(page, table + p("After"));
    const r = await page.evaluate(async () => {
      const ed = (window as any).ed;
      let dispatched = 0;
      const quiet = () => new Promise((resolve) => setTimeout(resolve, 500));
      ed.view.dispatch(ed.view.state.tr.insertText("x", ed.view.state.doc.content.size - 2));
      await quiet();
      const dispatch = ed.view.props.dispatchTransaction;
      ed.view.setProps({ dispatchTransaction(this: any, tr: any) { dispatched++; dispatch.call(this, tr); } });
      await quiet();
      return { dispatched, copies: ed.view.dom.querySelectorAll(".essman-repeat-header img").length };
    });
    expect(r.copies).toBeGreaterThan(0);
    expect(r.dispatched).toBe(0);
  });

  // Several pictures loading on separate frames must each get a verify pass
  // without tripping the self-run loop guard.
  it("runs a verify pass after several pictures load on separate frames", async () => {
    await render(page, Array.from({ length: 60 }, (_, i) => p(text(i, 90))).join(""));
    const verified = await page.evaluate(async () => {
      const ed = (window as any).ed;
      const dom = ed.view.dom as HTMLElement;
      let runs = 0;
      const onLayout = ed.opts.onLayout;
      ed.opts.onLayout = (e: unknown) => { runs++; onLayout?.(e); };
      try {
        for (let i = 0; i < 4; i++) {
          runs = 0;
          const fake = document.createElement("img");
          Object.defineProperty(fake, "currentSrc", { value: `https://example.invalid/pic-${i}.png` });
          dom.appendChild(fake);
          fake.dispatchEvent(new Event("load"));
          fake.remove();
          await ed.layoutSettled();
        }
        return runs;
      } finally {
        ed.opts.onLayout = onLayout;
      }
    });
    // Pass 1 clears and re-applies spacers; Pass 2 verifies and settles.
    expect(verified).toBeGreaterThanOrEqual(2);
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

  it("reads a section break's type from the section that starts after it", async () => {
    const sect = (type?: string) => `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ""}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    const pageOf = (r: Inspect, block: number) => r.lines.find((l) => l.block === block)!.page;
    // Sections typed nextPage, continuous, nextPage (the last is the body's
    // final w:sectPr): the second starts on the first's page, the third a new
    // page — the first section's own nextPage type starts no page.
    const a = await render(page, p("One", sect("nextPage")) + p("Two", sect("continuous")) + p("Three"), { sectExtra: `<w:type w:val="nextPage"/>` });
    expect(a.violations).toEqual([]);
    expect(a.pageCount).toBe(2);
    expect([pageOf(a, 0), pageOf(a, 1), pageOf(a, 2)]).toEqual([0, 0, 1]);
    // The body's final w:sectPr decides the last break: a first section typed
    // continuous before a final one with no type gives 2 pages — the first's
    // own continuous type removes no page.
    const b = await render(page, p("One", sect("continuous")) + p("Two"));
    expect(b.violations).toEqual([]);
    expect(b.pageCount).toBe(2);
    expect([pageOf(b, 0), pageOf(b, 1)]).toEqual([0, 1]);
    // A first section with no type before a final continuous one gives 1 page.
    const c = await render(page, p("One", sect()) + p("Two"), { sectExtra: `<w:type w:val="continuous"/>` });
    expect(c.violations).toEqual([]);
    expect(c.pageCount).toBe(1);
    expect([pageOf(c, 0), pageOf(c, 1)]).toEqual([0, 0]);
  });

  // The expected headers and numbers are what Word 16.0 shows (docs/items/GH-39.md).
  describe("first page and page numbers of continuous sections", () => {
    // 36pt lines: 18 of them fill a page.
    const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
    const line = (t: string, extra = "") => p(t, exact + extra);
    const lines = (n: number) => Array.from({ length: n }, (_, i) => line(`Line ${i}`)).join("");
    const pageBreak = `<w:r><w:br w:type="page"/></w:r>`;
    const continuous = `<w:type w:val="continuous"/>`;
    const startAt = (n: number) => `<w:pgNumType w:start="${n}"/>`;
    const sect = (extra = "") => `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${extra}</w:sectPr>`;
    const final = continuous + startAt(5) + "<w:titlePg/>";
    const header = (name: string) => `<w:p><w:r><w:t xml:space="preserve">${name} </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>0</w:t></w:r></w:fldSimple></w:p>`;

    /**
     * Open `body`, whose first section shows "PREV n" and whose last one "FIRST n"
     * on its first page and "HDR n" after it, and read each page's header.
     */
    const open = async (body: string, sectExtra = final): Promise<Inspect & { headers: string[] }> => {
      const pkg = OpcPackage.fromZip(buildDocx(body, { header: header("HDR"), firstHeader: header("FIRST"), sectExtra }));
      // The builder's headers are the last section's: give the first one its own.
      const ns = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
      pkg.setText("word/header-prev.xml", `<w:hdr ${ns}>${header("PREV")}</w:hdr>`);
      pkg.ensureContentType("word/header-prev.xml", CT.header);
      const id = pkg.addRelationship("word/document.xml", REL_TYPES.header, "header-prev.xml");
      pkg.setText("word/document.xml", pkg.getText("word/document.xml")!.replace("<w:sectPr>", `<w:sectPr><w:headerReference w:type="default" r:id="${id}"/>`));
      return page.evaluate(async (b64) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
        (window as any).ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        const headers = [...document.querySelectorAll(".essman-frame")].map((f) => f.querySelector(".essman-header")?.textContent ?? "");
        return { ...E.inspect(ed), headers };
      }, Buffer.from(pkg.toZip()).toString("base64"));
    };
    const pagesOf = (r: Inspect, block: number) => [...new Set(r.lines.filter((l) => l.block === block).map((l) => l.page))];

    for (const [way, body] of [
      ["after a page break ending the previous section", lines(3) + `<w:p><w:pPr>${exact}${sect()}</w:pPr><w:r><w:t>Last</w:t></w:r>${pageBreak}</w:p>` + lines(20)],
      ["with a page break before its first paragraph", line("Previous", sect()) + line("First", "<w:pageBreakBefore/>") + lines(19)],
      ["after an exactly full page", lines(17) + line("Last", sect()) + lines(20)],
    ]) {
      it(`shows a section's first page and start value at the top of a page ${way}`, async () => {
        const r = await open(body);
        expect(r.violations).toEqual([]);
        expect(r.headers).toEqual(["PREV 1", "FIRST 5", "HDR 6"]);
      });
    }

    it("counts from a mid-page section's start value on the page it shares", async () => {
      const r = await open(lines(4) + line("Last", sect()) + lines(40));
      expect(r.violations).toEqual([]);
      expect(r.headers).toEqual(["PREV 1", "HDR 6", "HDR 7"]);
    });

    const cell = `<w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${lines(6)}</w:tc>`;
    const table = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl>`;
    for (const [what, body] of [
      ["first paragraph is split by the page edge", lines(15) + line("Last", sect()) + line(text(1, 90))],
      ["first table row is split by the page edge", lines(15) + line("Last", sect()) + table],
      ["first paragraph holds a page break", lines(4) + line("Last", sect()) + `<w:p><w:pPr>${exact}</w:pPr><w:r><w:t>A</w:t></w:r>${pageBreak}<w:r><w:t>B</w:t></w:r></w:p>`],
    ]) {
      it(`shows no first page for a mid-page section whose ${what}`, async () => {
        const r = await open(body);
        expect(r.headers).toEqual(["PREV 1", "HDR 6"]);
      });
    }

    for (const [what, sectExtra, number] of [
      ["the last one's", final, 6],
      ["an earlier one's when the last has none", continuous + "<w:titlePg/>", 11],
    ] as const) {
      it(`takes ${what} start value when several sections start on one page`, async () => {
        const r = await open(lines(2) + line("Last", sect()) + line("Middle", sect(continuous + startAt(10))) + lines(20), sectExtra);
        expect(r.violations).toEqual([]);
        expect(r.headers).toEqual(["PREV 1", `HDR ${number}`]);
      });
    }

    it("keeps nothing with the next paragraph across a section break", async () => {
      const r = await open(lines(17) + line("Last", "<w:keepNext/>" + sect()) + lines(3));
      expect(r.violations).toEqual([]);
      expect(pagesOf(r, 17)).toEqual([0]);
      expect(pagesOf(r, 18)).toEqual([1]);
      expect(r.headers).toEqual(["PREV 1", "FIRST 5"]);
    });

    it("shows a section's first page when its first paragraph is kept with the next and moves", async () => {
      const r = await open(lines(16) + line("Last", sect()) + line("Heading", "<w:keepNext/>") + line(text(1, 90), "<w:keepLines/>"));
      expect(r.violations).toEqual([]);
      expect(pagesOf(r, 17)).toEqual([1]);
      expect(r.headers).toEqual(["PREV 1", "FIRST 5"]);
    });

    // Word files often hold bookmarks directly in the body, which take no space.
    const bookmark = `<w:bookmarkStart w:id="1" w:name="mark"/><w:bookmarkEnd w:id="1"/>`;

    it("shows a section's first page when a bookmark follows the break of a full page", async () => {
      const r = await open(lines(17) + line("Last", sect()) + `<w:bookmarkEnd w:id="1"/>` + lines(20));
      expect(r.violations).toEqual([]);
      expect(r.headers).toEqual(["PREV 1", "FIRST 5", "HDR 6"]);
    });

    it("shows a section's first page when a bookmark precedes its page break before", async () => {
      const r = await open(line("Previous", sect()) + bookmark + line("First", "<w:pageBreakBefore/>") + lines(19));
      expect(r.violations).toEqual([]);
      expect(r.headers).toEqual(["PREV 1", "FIRST 5", "HDR 6"]);
    });

    it("shows a section's first page when a bookmark precedes a kept-with-next paragraph that moves", async () => {
      const r = await open(lines(16) + line("Last", sect()) + bookmark + line("Heading", "<w:keepNext/>") + line(text(1, 90), "<w:keepLines/>"));
      expect(r.violations).toEqual([]);
      expect(r.headers).toEqual(["PREV 1", "FIRST 5"]);
    });

    it("shows a section's first page when its first table row moves there whole after a full page", async () => {
      const r = await open(lines(17) + line("Last", sect()) + table);
      expect(r.violations).toEqual([]);
      expect(r.headers).toEqual(["PREV 1", "FIRST 5"]);
    });
  });

  describe("empty section-break paragraphs", () => {
    /** A section with a taller bottom margin than the last one, to tell their pages apart. */
    const sect = (type?: string) => `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ""}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="2160" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    const pageBreak = `<w:r><w:br w:type="page"/></w:r>`;
    const breakPara = `<w:p><w:r><w:t>Before</w:t></w:r>${pageBreak}</w:p>`;
    const marker = (type?: string) => `<w:p><w:pPr>${sect(type)}</w:pPr></w:p>`;
    const sdt = (inner: string) => `<w:sdt><w:sdtPr><w:id w:val="78"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const bottomMargins = () => page.evaluate(() => (window as any).ed.pageGeometries().map((g: any) => g.marginBottomPt));
    /** Run the layout again, and expect it to change nothing. */
    const expectSettled = async () => {
      const changes = await page.evaluate(async () => {
        const ed = (window as any).ed;
        const dispatch = ed.view.dispatch.bind(ed.view);
        let n = 0;
        ed.view.dispatch = (tr: unknown) => (n++, dispatch(tr));
        for (let i = 0; i < 3; i++) await ed.layoutSettled();
        ed.view.dispatch = dispatch;
        return n;
      });
      expect(changes).toBe(0);
    };
    /** Two pages, the last block's text at the top of page 2, which belongs to the second section. */
    const expectOnPage2 = async (r: Inspect, block: number) => {
      expect(r.violations).toEqual([]);
      expect(r.pageCount).toBe(2);
      const line = r.lines.find((l) => l.block === block)!;
      expect(line.page).toBe(1);
      expect(Math.abs(line.top - r.P)).toBeLessThan(2);
      expect(await bottomMargins()).toEqual([108, 72]);
      await expectSettled();
    };

    for (const type of ["nextPage", "continuous"]) {
      // The break's type comes from the section that starts after it, so it
      // goes on the body's final w:sectPr (sectExtra), not on the marker's.
      it(`takes no page after a page break (${type})`, async () => {
        await expectOnPage2(await render(page, breakPara + marker() + p("After"), { sectExtra: `<w:type w:val="${type}"/>` }), 2);
      });

      it(`takes no page after a page break inside a content control (${type})`, async () => {
        await expectOnPage2(await render(page, sdt(breakPara + marker()) + p("After"), { sectExtra: `<w:type w:val="${type}"/>` }), 2);
      });
    }

    it("keeps its page with text in it, or without a page break before it", async () => {
      const withText = await render(page, breakPara + p("Own text", sect("nextPage")) + p("After"));
      expect(withText.pageCount).toBe(3);
      expect(withText.lines.map((l) => l.page)).toEqual([0, 1, 2]);
      const noBreak = await render(page, p("Before") + marker("nextPage") + p("After"));
      expect(noBreak.pageCount).toBe(2);
      // Two section breaks in a row each start a page; only the page break's page is shared.
      const two = await render(page, breakPara + marker("nextPage") + marker("nextPage") + p("After"));
      expect(two.pageCount).toBe(3);
      expect(two.lines.at(-1)!.page).toBe(2);
    });

    it("leaves no blank page when the page break's page is full to the last line", async () => {
      // 36pt lines, so that the page holds a whole number of them.
      const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
      const lines = Array.from({ length: 16 }, (_, i) => p(`Line ${i}`, exact)).join("");
      const last = `<w:p><w:pPr>${exact}</w:pPr><w:r><w:t>Last</w:t></w:r>${pageBreak}</w:p>`;
      const end = `<w:p><w:pPr>${exact}${sect("nextPage")}</w:pPr><w:bookmarkStart w:id="1" w:name="end"/><w:bookmarkEnd w:id="1"/></w:p>`;
      const r = await render(page, lines + last + end + p("After"));
      // There is no room below the last line, so the section-break paragraph takes none.
      const height = await page.evaluate(() => document.querySelectorAll(".ProseMirror > p")[17].getBoundingClientRect().height);
      expect(height).toBeLessThan(1);
      await expectOnPage2(r, 18);
      // The print document carries the class and its rule.
      const html: string = await page.evaluate(() => (window as any).ed.printableHtml());
      expect(html).toMatch(/<p[^>]*class="essman-fit-flat"/);
      expect(html).toContain("p.essman-fit-flat{");
    });

    const side = `w:val="single" w:sz="48" w:space="0" w:color="000000"`;
    for (const [what, own] of [
      ["line height", `<w:spacing w:before="0" w:after="0" w:line="1600" w:lineRule="exact"/>`],
      ["spacing", `<w:spacing w:before="480" w:after="480"/>`],
      ["borders", `<w:pBdr><w:top ${side}/><w:bottom ${side}/></w:pBdr>`],
    ]) {
      it(`gives a flat section-break paragraph its own ${what} back when room appears`, async () => {
        const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
        const body =
          Array.from({ length: 17 }, (_, i) => p(`Line ${i}`, exact)).join("") +
          `<w:p><w:pPr>${exact}</w:pPr><w:r><w:t>Last</w:t></w:r>${pageBreak}</w:p>` +
          `<w:p><w:pPr>${own}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:pPr></w:p>` +
          p("After");
        await render(page, body);
        const r = await page.evaluate(async () => {
          const E = (window as any).essman;
          let ed = (window as any).ed;
          /** The position of the paragraph that carries the section break. */
          const markerPos = () => {
            let at = -1;
            ed.view.state.doc.descendants((n: any, pos: number) => {
              if (at < 0 && n.attrs.pPr?.some((x: any) => x.n === "w:sectPr")) at = pos;
              return at < 0;
            });
            return at;
          };
          const marker = async () => {
            await ed.layoutSettled();
            await ed.layoutSettled();
            const dom = ed.view.nodeDOM(markerPos()) as HTMLElement;
            // The room is measured, to within half a pixel: compare it apart from the rest.
            const room = parseFloat(dom.style.maxHeight) || 0;
            const style = dom.getAttribute("style")?.replace(/max-height: [\d.]+px/, "max-height") ?? null;
            return { height: dom.getBoundingClientRect().height, style, class: dom.className, room };
          };
          /** The same, in a freshly opened copy of the exported document (which replaces the editor). */
          const reopened = async () => {
            const bytes = ed.exportDocx();
            const m = document.getElementById("m")!;
            m.replaceChildren();
            ed = (window as any).ed = new E.EssmanEditor(m, { document: E.importDocx(bytes) });
            return marker();
          };
          const flat = await marker();
          const { doc } = ed.view.state;
          ed.view.dispatch(ed.view.state.tr.delete(0, doc.child(0).nodeSize + doc.child(1).nodeSize + doc.child(2).nodeSize));
          const freed = await marker();
          const freedCopy = await reopened();
          ed.view.dispatch(ed.view.state.tr.insertText("x", markerPos() + 1));
          const typed = await marker();
          const typedCopy = await reopened();
          return { flat, freed, freedCopy, typed, typedCopy };
        });
        expect(r.flat.height).toBeLessThan(1);
        const same = (live: (typeof r)["freed"], copy: (typeof r)["freed"]) => {
          expect({ ...live, room: 0 }).toEqual({ ...copy, room: 0 });
          expect(Math.abs(live.room - copy.room)).toBeLessThan(1);
        };
        same(r.freed, r.freedCopy);
        expect(r.freed.height).toBeGreaterThan(20);
        same(r.typed, r.typedCopy);
      });
    }

    /** Inline content that draws nothing, to follow a page break in its paragraph. */
    const invisible: [string, string][] = [
      ["a bookmark's end", `<w:bookmarkEnd w:id="5"/>`],
      ["a whole bookmark", `<w:bookmarkStart w:id="5" w:name="here"/><w:bookmarkEnd w:id="5"/>`],
      ["a comment range's end and its reference", `<w:commentRangeEnd w:id="6"/><w:r><w:commentReference w:id="6"/></w:r>`],
      ["a field's end", `<w:r><w:fldChar w:fldCharType="end"/></w:r>`],
      ...["Ins", "Del", "MoveFrom", "MoveTo"].map((kind): [string, string] => [
        `a custom XML ${kind} range`,
        `<w:customXml${kind}RangeStart w:id="7" w:author="A"/><w:customXml${kind}RangeEnd w:id="7"/>`,
      ]),
      ["a soft hyphen", `<w:r><w:softHyphen/></w:r>`],
    ];
    const broken = (after: string, text = "Before", pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r>${pageBreak}${after}</w:p>`;
    /** The block's first line is at the top of the page (0-based) of a document with one page geometry. */
    const expectAtTop = (r: Inspect, block: number, pageIndex: number) => {
      expect(r.violations).toEqual([]);
      expect(r.pageCount).toBe(pageIndex + 1);
      const line = r.lines.find((l) => l.block === block)!;
      expect(line.page).toBe(pageIndex);
      expect(Math.abs(line.top - pageIndex * r.P)).toBeLessThan(2);
    };

    for (const [what, xml] of invisible) {
      it(`takes no page after a page break followed by ${what}`, async () => {
        await expectOnPage2(await render(page, broken(xml) + marker() + p("After"), { sectExtra: `<w:type w:val="nextPage"/>` }), 2);
      });

      it(`leaves no blank page when the page is full and ${what} follows the break`, async () => {
        const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
        const lines = Array.from({ length: 16 }, (_, i) => p(`Line ${i}`, exact)).join("");
        const end = `<w:p><w:pPr>${exact}${sect("nextPage")}</w:pPr></w:p>`;
        await expectOnPage2(await render(page, lines + broken(xml, "Last", exact) + end + p("After")), 18);
      });

      it(`starts a paragraph or a table at the top of the page after a break and ${what}`, async () => {
        expectAtTop(await render(page, broken(xml) + p("After")), 1, 1);
        const table = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p("Cell")}</w:tc></w:tr></w:tbl>`;
        expectAtTop(await render(page, broken(xml) + table + p("After")), 1, 1);
      });
    }

    it("draws a comment's mark after a page break on a full line without wrapping it", async () => {
      const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
      const lines = Array.from({ length: 17 }, (_, i) => p(`Line ${i}`, exact)).join("");
      const comment = invisible[2][1];
      const full = "A line that is nearly full";
      // Narrow line 18 to its text's own width plus 2px, whatever font this
      // machine has: less room than the mark is wide.
      await render(page, p(full, exact));
      const spare = await page.evaluate(() => {
        const para = document.querySelector(".ProseMirror > p")!;
        const range = document.createRange();
        range.selectNodeContents(para);
        return para.getBoundingClientRect().width - range.getBoundingClientRect().width;
      });
      const narrow = `<w:ind w:right="${Math.floor((spare - 2) * 15)}"/>`;
      const r = await render(page, lines + broken(comment, full, exact + narrow) + p("After"));
      expectAtTop(r, 18, 1);
      const drawn = await page.evaluate(() => {
        const para = document.querySelectorAll(".ProseMirror > p")[17];
        const ref = para.querySelector<HTMLElement>('.essman-opaque[data-kind="commentReference"]')!;
        ref.scrollIntoView({ block: "center" });
        const at = ref.getBoundingClientRect();
        const box = para.getBoundingClientRect();
        const mark = getComputedStyle(ref, "::after");
        return {
          height: box.height,
          width: parseFloat(mark.width),
          markHeight: parseFloat(mark.height),
          color: mark.backgroundColor,
          // A pseudo-element is hit as its element: the mark is painted here.
          hit: document.elementFromPoint(at.left + 3, at.top + 3) === ref,
        };
      });
      expect(drawn.height).toBeCloseTo(48, 0); // one line of 36pt
      expect(drawn.width).toBeGreaterThan(0);
      expect(drawn.markHeight).toBeGreaterThan(0);
      expect(drawn.color).toBe("rgb(242, 182, 0)");
      expect(drawn.hit).toBe(true);
    });

    it("still moves text after a page break to the next page, past markers", async () => {
      const after = `<w:r><w:t>Rest</w:t></w:r>`;
      for (const between of ["", ...invisible.map(([, xml]) => xml)]) {
        const r = await render(page, broken(between + after) + p("After"));
        expect(r.violations).toEqual([]);
        expect(r.pageCount).toBe(2);
        const own = r.lines.filter((l) => l.block === 0);
        expect(own.map((l) => l.page)).toEqual([0, 1]);
        expect(Math.abs(own[1].top - r.P)).toBeLessThan(2);
      }
    });

    it("counts both of two page breaks with a marker between them", async () => {
      for (const [, xml] of invisible) expectAtTop(await render(page, broken(xml + pageBreak) + p("After")), 1, 2);
    });

    // A field's end draws nothing, but its result does, and so does hidden
    // text, which the editor shows (css.ts).
    for (const [what, xml] of [
      ["a field with a visible result", `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`],
      ["hidden text", `<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r>`],
    ]) {
      it(`moves ${what} after a page break to the next page`, async () => {
        const r = await render(page, broken(xml) + p("After"));
        expect(r.violations).toEqual([]);
        expect(r.pageCount).toBe(2);
        const own = r.lines.filter((l) => l.block === 0);
        expect(own.map((l) => l.page)).toEqual([0, 1]);
        expect(Math.abs(own[1].top - r.P)).toBeLessThan(2);
      });
    }

    it("gives a section-break paragraph that draws nothing no list number", async () => {
      const numPr = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`;
      const item = (t: string) => p(t, numPr);
      for (const [what, xml] of invisible) {
        const body = item("One") + `<w:p><w:pPr>${numPr}${sect()}</w:pPr>${xml}</w:p>` + item("Two");
        const pkg = OpcPackage.fromZip(buildDocx(body));
        const ns = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
        const level = `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>`;
        pkg.setText("word/numbering.xml", `<w:numbering ${ns}><w:abstractNum w:abstractNumId="0">${level}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
        const numbers = await page.evaluate(async (b64) => {
          const E = (window as any).essman;
          const m = document.getElementById("m")!;
          m.replaceChildren();
          const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
          (window as any).ed = ed;
          await ed.layoutSettled();
          return [...document.querySelectorAll(".ProseMirror > p")].map((el) => el.querySelector(".essman-num")?.textContent ?? "");
        }, Buffer.from(pkg.toZip()).toString("base64"));
        expect(numbers, what).toEqual(["1.", "", "2."]);
      }
    });

    it.skipIf(!hasPdftotext())("prints the pages of a full page whose break is followed by a marker", async () => {
      const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
      const body =
        Array.from({ length: 16 }, (_, i) => p(`Line ${i}`, exact)).join("") +
        broken(invisible[0][1], "Last", exact) +
        `<w:p><w:pPr>${exact}${sect("nextPage")}</w:pPr></w:p>` +
        p("After", exact);
      const { html, pages } = await printableHtml(page, buildDocx(body));
      const ws = words(await printToPdf(browser, html));
      const at = (t: string) => ws.find((w) => w.text === t)!;
      expect(pages).toBe(2);
      expect(new Set(ws.map((w) => w.page)).size).toBe(pages);
      expect(at("Last").page).toBe(0);
      expect(at("After").page).toBe(1);
      expect(Math.abs(at("After").yMin - at("Line").yMin)).toBeLessThan(2);
    }, 60_000);

    it("keeps a tall section-break paragraph above the paper edge", async () => {
      const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
      const body =
        Array.from({ length: 18 }, (_, i) => p(`Line ${i}`, exact)).join("") +
        `<w:p><w:pPr>${exact}</w:pPr><w:r><w:t>Last</w:t></w:r>${pageBreak}</w:p>` +
        `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="3000" w:lineRule="exact"/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="360" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:pPr></w:p>` +
        p("After");
      const r = await render(page, body);
      expect(r.pageCount).toBe(2);
      expect(Math.abs(r.lines.find((l) => l.block === 20)!.top - r.P)).toBeLessThan(2);
      await expectSettled();
    });

    const tall = [
      {
        name: "spaced heading, 0.5in bottom margin",
        spacing: `<w:spacing w:before="480" w:after="0" w:line="480" w:lineRule="auto"/>`,
        rPr: `<w:rPr><w:sz w:val="36"/></w:rPr>`,
        bottom: 720,
        lines: 18,
      },
      { name: "80pt line, 1in bottom margin", spacing: `<w:spacing w:before="0" w:after="0" w:line="1600" w:lineRule="exact"/>`, rPr: "", bottom: 1440, lines: 17 },
    ];
    for (const c of tall) {
      it.skipIf(!hasPdftotext())(`prints the pages after a tall section-break paragraph as on screen (${c.name})`, async () => {
        // 36pt lines: with these, the page break's page is full.
        const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
        const margins = `<w:pgMar w:top="1440" w:right="1440" w:bottom="${c.bottom}" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/>`;
        const body =
          Array.from({ length: c.lines }, (_, i) => p(`Line ${i}`, exact)).join("") +
          `<w:p><w:pPr>${exact}</w:pPr><w:r><w:t>Last</w:t></w:r>${pageBreak}</w:p>` +
          `<w:p><w:pPr>${c.spacing}${c.rPr}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>${margins}</w:sectPr></w:pPr></w:p>` +
          Array.from({ length: 60 }, (_, i) => p(`A${i}`, exact)).join("");
        const { html, pages } = await printableHtml(page, buildDocx(body));
        const ws = words(await printToPdf(browser, html));
        const at = (t: string) => ws.find((w) => w.text === t)!;
        // 18 lines of 36pt fit on each later page (1in top and bottom margins).
        expect(pages).toBe(5);
        expect(new Set(ws.map((w) => w.page)).size).toBe(pages);
        expect(at("A0").page).toBe(1);
        expect(Math.abs(at("A0").yMin - at("Line").yMin)).toBeLessThan(2);
        expect(at("A40").page).toBe(3);
        expect(Math.abs(at("A40").yMin - (at("A0").yMin + 4 * 36))).toBeLessThan(2);
      }, 60_000);
    }
  });

  it("breaks tables between rows that cannot split and keeps merged rows together", async () => {
    const row = (i: number) => `<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${i % 5 === 1 ? '<w:vMerge w:val="restart"/>' : i % 5 === 2 ? "<w:vMerge/>" : ""}</w:tcPr>${p(`Row ${i}`)}</w:tc><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${p(text(i, 10 + (i % 4) * 20))}</w:tc></w:tr>`;
    const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>${Array.from({ length: 70 }, (_, i) => row(i)).join("")}</w:tbl>`;
    const r = await render(page, p("Intro") + table + p("After"));
    expect(r.pageCount).toBeGreaterThan(2);
    expect(r.violations).toEqual([]);
    const rowsPerPage = await page.evaluate(() => document.querySelectorAll("tr.essman-spacer:not(.essman-spacer-tail)").length);
    expect(rowsPerPage).toBe(r.pageCount - 1);
  });

  it("splits rows across pages between lines, including rows taller than a page", async () => {
    const cell = (t: string, w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${t}</w:tc>`;
    const row = (i: number) => {
      // Every row is taller than a page (14 paragraphs, over 50 lines even in a narrow font),
      // so each page break falls inside a row whatever fonts are installed.
      const paras = (i: number) => Array.from({ length: 14 }, (_, j) => p(text(i * 20 + j, 60))).join("");
      return `<w:tr>${cell(p(`Row ${i}`), 2000)}${cell(paras(i), 7000)}</w:tr>`;
    };
    const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="7000"/></w:tblGrid>${Array.from({ length: 8 }, (_, i) => row(i)).join("")}</w:tbl>`;
    const r = await render(page, p("Intro") + table + p("After"));
    expect(r.violations).toEqual([]);
    const info = await page.evaluate(() => {
      const ed = (window as any).ed;
      const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
      const pageOf = (y: number) => frames.findIndex((f) => y >= f.top - 1 && y <= f.bottom + 1);
      const rows = [...document.querySelectorAll(".ProseMirror tr:not(.essman-spacer)")] as HTMLElement[];
      const spans = rows.map((tr) => {
        const ps = [...tr.querySelectorAll("td > p")].flatMap((x) => { const rg = document.createRange(); rg.selectNodeContents(x); return [...rg.getClientRects()]; });
        const lines = ps.filter((x) => x.height > 0);
        return new Set(lines.map((x) => pageOf(x.top + 1))).size;
      });
      const table = document.querySelector(".ProseMirror table") as HTMLElement;
      // Every page the table is on is filled: no page ends with more than a few lines of free space.
      return { spans, clip: getComputedStyle(table).clipPath, rowsInDoc: ed.view.state.doc.child(1).childCount };
    });
    expect(info.rowsInDoc).toBe(8);
    expect(info.spans.filter((n) => n > 1).length).toBeGreaterThan(1); // some rows split
    expect(Math.max(...info.spans)).toBeGreaterThanOrEqual(2);
    for (const [i, n] of info.spans.entries()) expect(n, `row ${i} spans pages`).toBeGreaterThanOrEqual(2); // every row is taller than a page
    expect(info.clip).toContain("polygon(");
    // No row spacers: every break falls inside a row here.
    const rowSpacers = await page.evaluate(() => document.querySelectorAll("tr.essman-spacer").length);
    expect(rowSpacers).toBe(0);
  });

  it("repeats table header rows at the top of each page the table continues to", async () => {
    const cell = (t: string, w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${p(t)}</w:tc>`;
    const hdr = (t: string) => `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(`${t} A`, 3000)}${cell(`${t} B`, 6000)}</w:tr>`;
    // Rows that may not split, so each page's copies come from a row spacer.
    const row = (i: number) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell(`Row ${i}`, 3000)}${cell(text(i, 10 + (i % 4) * 20), 6000)}</w:tr>`;
    const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>${hdr("HEADONE")}${hdr("HEADTWO")}${Array.from({ length: 70 }, (_, i) => row(i)).join("")}</w:tbl>`;
    const r = await render(page, p(text(1, 200)) + table + p("After"));
    expect(r.pageCount).toBeGreaterThan(2);
    expect(r.violations).toEqual([]);
    const pages = await page.evaluate(() => {
      const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
      const rows = [...document.querySelectorAll(".ProseMirror tr:not(.essman-spacer)")] as HTMLElement[];
      return frames.map((fr) => {
        const here = rows.filter((x) => { const b = x.getBoundingClientRect(); return b.top >= fr.top - 1 && b.bottom <= fr.bottom + 1; });
        return {
          texts: here.slice(0, 3).map((x) => (x.textContent ?? "").slice(0, 9)),
          repeated: here.filter((x) => x.classList.contains("essman-repeat-header")).length,
          firstTop: here.length ? (here[0].getBoundingClientRect().top - fr.top) * 0.75 : null,
          headerBottom: here.length > 1 ? (here[1].getBoundingClientRect().bottom - fr.top) * 0.75 : null,
          nextTop: here.length > 2 ? (here[2].getBoundingClientRect().top - fr.top) * 0.75 : null,
        };
      });
    });
    // Page 1: the original header rows; each later page with the table: copies, then the next real row.
    expect(pages[0].repeated).toBe(0);
    const later = pages.slice(1).filter((x) => x.texts.length);
    expect(later.length).toBe(r.pageCount - 1);
    for (const [i, pg] of later.entries()) {
      expect(pg.repeated, `page ${i + 2}`).toBe(2);
      expect(pg.texts.slice(0, 2)).toEqual(["HEADONE A", "HEADTWO A"]);
      expect(pg.texts[2]).toMatch(/^Row \d+/);
      expect(pg.firstTop!).toBeCloseTo(72, 0);
      expect(Math.abs(pg.nextTop! - pg.headerBottom!)).toBeLessThan(1.5);
    }
    // Copies are not part of the document.
    const rowsInDoc = await page.evaluate(() => { let n = 0; (window as any).ed.view.state.doc.descendants((x: any) => { if (x.type.name === "table_row") n++; }); return n; });
    expect(rowsInDoc).toBe(72);
    // Editing a header row updates its copies.
    const copies = await page.evaluate(async () => {
      const ed = (window as any).ed;
      const { state } = ed.view;
      let at = -1;
      state.doc.descendants((x: any, pos: number) => { if (at < 0 && x.isText && x.text.startsWith("HEADONE A")) at = pos; });
      ed.view.dispatch(state.tr.insertText("EDITED ", at));
      await ed.layoutSettled();
      return [...document.querySelectorAll("tr.essman-repeat-header")].map((x) => (x.textContent ?? "").slice(0, 16)).filter((t) => t.includes("HEADONE"));
    });
    expect(copies.length).toBe(r.pageCount - 1);
    for (const t of copies) expect(t).toBe("EDITED HEADONE A");
  });

  describe("repeats header rows above the continuation of a split row", () => {
    const EXACT = `<w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="exact"/>`;
    const line = (t: string) => p(t, EXACT);
    const before = (n: number) => Array.from({ length: n }, (_, i) => line(`Before ${i}`)).join("");
    const cell = (content: string) => `<w:tc>${content}</w:tc>`;
    const row = (cells: string[], trPr = "") => `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ""}${cells.map(cell).join("")}</w:tr>`;
    const header = (t: string, content = line(t)) => row([content, line(`${t} B`)], "<w:tblHeader/>");
    /** `wide` adds an unbreakable word, which widens its column beyond the grid's. */
    const tall = (n: number, trPr = "", wide = "") => row([line("Side"), Array.from({ length: n }, (_, i) => line(`Body ${i}${i ? "" : wide}`)).join("")], trPr);
    const table = (rows: string, tblPr = "") => `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>${rows}</w:tbl>`;

    /** Where things are on each page, in points from the paper's top. */
    const measure = () =>
      page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        const at = (el: Element) => {
          const r = el.getBoundingClientRect();
          let k = frames.length - 1;
          while (k > 0 && frames[k].top > r.top + 1) k--;
          return { page: k, top: (r.top - frames[k].top) * 0.75, bottom: (r.bottom - frames[k].top) * 0.75, left: r.left, right: r.right };
        };
        const real = document.querySelector(".ProseMirror table:not(.essman-split-header-table)")!;
        const rows = [...real.querySelectorAll(":scope > tbody > tr:not(.essman-spacer):not(.essman-repeat-header)")];
        const split = rows.at(-1)!;
        return {
          pages: frames.length,
          copies: [...document.querySelectorAll(".essman-split-header-table")].map((t) => ({
            rows: [...t.querySelectorAll("tr")].map((tr) => ({ ...at(tr), text: tr.textContent!, cells: [...tr.children].map(at) })),
          })),
          rowCopies: real.querySelectorAll("tr.essman-repeat-header").length,
          cells: [...split.children].map(at),
          // The text, not the paragraph's box, which holds the spacer that moved it.
          lines: [...split.querySelectorAll("p")].map((x) => {
            const walk = document.createTreeWalker(x, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            range.selectNodeContents(walk.nextNode()!);
            return { ...at(range as unknown as Element), text: x.textContent! };
          }),
        };
      });
    /** The first line of the split row on page k. */
    const firstLine = (m: Awaited<ReturnType<typeof measure>>, k: number) => m.lines.filter((l) => l.page === k && l.text.startsWith("Body")).sort((a, b) => a.top - b.top)[0];
    const expectAligned = (m: Awaited<ReturnType<typeof measure>>) => {
      for (const copy of m.copies) {
        for (const r of copy.rows) {
          expect(r.cells.length).toBe(m.cells.length);
          r.cells.forEach((c, i) => {
            expect(Math.abs(c.left - m.cells[i].left), `left of column ${i}`).toBeLessThan(1);
            expect(Math.abs(c.right - m.cells[i].right), `right of column ${i}`).toBeLessThan(1);
          });
        }
      }
    };
    /** Page k starts with the header copy, directly followed by the row's next line. */
    const expectHeaderOn = (m: Awaited<ReturnType<typeof measure>>, copy: number, k: number, rows: number) => {
      const c = m.copies[copy];
      expect(c.rows.length).toBe(rows);
      expect(c.rows[0].page).toBe(k);
      expect(Math.abs(c.rows[0].top - 72)).toBeLessThan(1.5);
      const gap = firstLine(m, k).top - c.rows.at(-1)!.bottom;
      // The text's own box is inset in its 24pt line.
      expect(gap).toBeGreaterThan(-1);
      expect(gap).toBeLessThan(8);
    };

    for (const headers of [1, 2]) {
      it(`splits a row under ${headers} header row(s) and follows edits of them`, async () => {
        const heads = Array.from({ length: headers }, (_, i) => header(`HEAD${i}`)).join("");
        const r = await render(page, before(22 - headers) + table(heads + tall(10, "", ` ${"m".repeat(32)}`)) + p("After"));
        expect(r.violations).toEqual([]);
        const m = await measure();
        expect(m.pages).toBe(2);
        expect(firstLine(m, 0).text).toContain("Body 0"); // split, not moved whole
        expect(m.copies.length).toBe(1);
        expect(m.rowCopies).toBe(0);
        expectHeaderOn(m, 0, 1, headers);
        expectAligned(m);
        // The auto-width table's columns are not the grid's halves.
        expect(m.cells[1].right - m.cells[1].left).toBeGreaterThan(1.2 * (m.cells[0].right - m.cells[0].left));
        await page.evaluate(async () => {
          const ed = (window as any).ed;
          let at = -1;
          ed.view.state.doc.descendants((x: any, pos: number) => { if (at < 0 && x.isText && x.text.startsWith("HEAD0")) at = pos; });
          ed.view.dispatch(ed.view.state.tr.insertText("EDITED ", at));
          await ed.layoutSettled();
          await ed.layoutSettled();
        });
        const edited = await measure();
        expect(edited.copies.length).toBe(1);
        expect(edited.copies[0].rows[0].text).toContain("EDITED HEAD0");
        expectAligned(edited);
      });
    }

    it("repeats the header on every page of a row taller than a page", async () => {
      const r = await render(page, before(20) + table(header("HEAD") + tall(40)) + p("After"));
      expect(r.violations).toEqual([]);
      const m = await measure();
      expect(m.pages).toBe(3);
      expect(m.copies.length).toBe(2);
      expectHeaderOn(m, 0, 1, 1);
      expectHeaderOn(m, 1, 2, 1);
    });

    for (const [name, lines, trPr] of [["a w:cantSplit row", 10, "<w:cantSplit/>"], ["a row of which nothing fits", 10, ""]] as const) {
      it(`moves ${name} whole, with the header once`, async () => {
        // Without w:cantSplit, leave room on page 1 for the header row (24pt +
        // borders) plus 11pt, less than one 24pt line of the body row.
        const pad = p("Pad", `<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/>`);
        await render(page, (trPr ? before(21) : before(25) + pad) + table(header("HEAD") + tall(lines, trPr)) + p("After"));
        const m = await measure();
        expect(m.lines.filter((l) => l.text.startsWith("Body")).every((l) => l.page === 1)).toBe(true);
        expect(m.copies.length).toBe(0);
        expect(m.rowCopies).toBe(1);
      });
    }

    for (const [name, tblPr, wrap] of [
      ["a centred table", `<w:jc w:val="center"/>`, false],
      ["a right-aligned table", `<w:jc w:val="right"/>`, false],
      ["an indented table", `<w:tblInd w:w="720" w:type="dxa"/>`, false],
      ["a table in a content control", "", true],
    ] as const) {
      it(`aligns the copy with ${name}`, async () => {
        const t = table(header("HEAD") + row([line("Side"), Array.from({ length: 10 }, (_, i) => line(`Body ${i}`)).join("")]), tblPr);
        const r = await render(page, before(21) + (wrap ? `<w:sdt><w:sdtPr><w:id w:val="3"/></w:sdtPr><w:sdtContent>${t}</w:sdtContent></w:sdt>` : t) + p("After"));
        expect(r.violations).toEqual([]);
        const m = await measure();
        expect(m.copies.length).toBe(1);
        expectHeaderOn(m, 0, 1, 1);
        expectAligned(m);
      });
    }

    it("aligns the copy in a narrower section of a document with several page sizes", async () => {
      const sect = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
      const wide = `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
      const r = await render(page, before(21) + table(header("HEAD") + tall(10)) + p("End", sect) + p("Wide") + p("End wide", wide) + p("Last"));
      expect(r.violations).toEqual([]);
      const m = await measure();
      expect(m.copies.length).toBe(1);
      expectAligned(m);
    });

    it("aligns a header of several rows with merged columns", async () => {
      const span = (n: number, t: string) => `<w:tc><w:tcPr><w:tcW w:w="${n * 3000}" w:type="dxa"/>${n > 1 ? `<w:gridSpan w:val="${n}"/>` : ""}</w:tcPr>${line(t)}</w:tc>`;
      const head = (cells: string) => `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cells}</w:tr>`;
      const body = `<w:tr>${span(1, "Side")}${span(1, "Middle")}<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${Array.from({ length: 10 }, (_, i) => line(`Body ${i}`)).join("")}</w:tc></w:tr>`;
      const rows = head(span(2, "WIDE") + span(1, "END")) + head(span(1, "ONE") + span(2, "REST")) + body;
      const t = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>${rows}</w:tbl>`;
      const r = await render(page, before(20) + t + p("After"));
      expect(r.violations).toEqual([]);
      const m = await measure();
      expect(m.copies.length).toBe(1);
      const [wide, rest] = m.copies[0].rows;
      // The split row's column edges that each header cell starts and ends on.
      for (const [name, cell, from, to] of [["WIDE", wide.cells[0], 0, 1], ["END", wide.cells[1], 2, 2], ["ONE", rest.cells[0], 0, 0], ["REST", rest.cells[1], 1, 2]] as const) {
        expect(Math.abs(cell.left - m.cells[from].left), `left of ${name}`).toBeLessThan(1);
        expect(Math.abs(cell.right - m.cells[to].right), `right of ${name}`).toBeLessThan(1);
      }
    });

    it("moves vertically merged rows whole, with the header once", async () => {
      const merged = (vMerge: string, content: string) => `<w:tc><w:tcPr><w:vMerge${vMerge}/></w:tcPr>${content}</w:tc>`;
      const lines = (from: number) => cell(Array.from({ length: 5 }, (_, i) => line(`Body ${from + i}`)).join(""));
      const group = `<w:tr>${merged(` w:val="restart"`, line("Side"))}${lines(0)}</w:tr><w:tr>${merged("", "<w:p/>")}${lines(5)}</w:tr>`;
      const r = await render(page, before(21) + table(header("HEAD") + group) + p("After"));
      expect(r.violations).toEqual([]);
      // Block 21 is the table. Page 1 keeps only the header's two cells; page 2
      // has the header once (one row), then "Side" and the ten body lines.
      expect([0, 1].map((k) => r.lines.filter((l) => l.block === 21 && l.page === k).length)).toEqual([2, 12]);
      // One copy, added by the row spacer, and none for a split row.
      const count = (selector: string) => page.evaluate((s) => document.querySelectorAll(s).length, selector);
      expect(await count("tr.essman-repeat-header")).toBe(1);
      expect(await count(".essman-split-header-table")).toBe(0);
    });

    it("shows no copy of a header row an edit removed, before the next pass", async () => {
      await render(page, before(20) + table(header("HEAD0") + header("HEAD1") + tall(10)) + p("After"));
      const copies = await page.evaluate(() => {
        const ed = (window as any).ed;
        let pos = -1;
        let node: any;
        ed.view.state.doc.descendants((x: any, at: number) => { if (pos < 0 && x.type.name === "table") { pos = at; node = x; } });
        const count = () => document.querySelectorAll(".essman-split-header-table tr").length;
        const was = count();
        // Every row is replaced: the second header's position is now after the last row.
        ed.view.dispatch(ed.view.state.tr.replaceWith(pos + 1, pos + node.nodeSize - 1, node.lastChild));
        return [was, count()];
      });
      expect(copies).toEqual([2, 1]);
    });

    it.skipIf(!hasPdftotext())("keeps the header copy in printableHtml()", async () => {
      const { html, pages } = await printableHtml(page, buildDocx(before(21) + table(header("HEADER") + tall(10)) + p("After")));
      expect(pages).toBe(2);
      const ws = words(await printToPdf(browser, html));
      const second = ws.filter((w) => w.page === 1 && /^(HEADER|Body)$/.test(w.text)).sort((a, b) => a.yMin - b.yMin);
      expect(second[0].text).toBe("HEADER");
      expect(second[0].yMin).toBeLessThan(72 + 16);
      expect(second.find((w) => w.text === "Body")!.yMin).toBeGreaterThan(second[0].yMax - 1);
      expect(ws.filter((w) => w.text === "Body").length).toBe(10); // nothing lost or doubled
    });

    it("leaves no empty page when an unsplittable nested table overflows below a repeated header", async () => {
      // 26 lines of 24pt (624pt) inside a nested table: fits an empty 648pt body,
      // but overflows the room left below a 2-line repeated header (648 - 48 = 600pt).
      const nested = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
        Array.from({ length: 26 }, (_, i) => `<w:tr><w:tc>${line(`Nested ${i}`)}</w:tc></w:tr>`).join("") +
        `</w:tbl>`;
      const row = `<w:tr>${cell(line("Keep on page 1"))}${cell(line("Keep on page 1") + nested)}</w:tr>`;
      const r = await render(page, before(21) + table(header("HEAD0") + header("HEAD1") + row));
      expect(r.pageCount).toBe(2);
    });

    it.skipIf(!hasPdftotext())("keeps a row whose cell spacing alone crosses the page end without a blank page or unsplit print spacer", async () => {
      // A cell <p> whose text fits on page 1 (line 27) while its space-after crosses bodyEnd.
      const padded = `<w:p><w:pPr><w:spacing w:before="0" w:after="240" w:line="480" w:lineRule="exact"/></w:pPr><w:r><w:t>Padded</w:t></w:r></w:p>`;
      const only = before(25) + table(header("HEAD") + `<w:tr>${cell(padded)}${cell(line("Side"))}</w:tr>`);
      const r1 = await render(page, only);
      expect(r1.pageCount).toBe(1);
      // Followed by another row: the padded row stays on page 1, and the next row
      // starts at the top of page 2 with a split spacer (not pushed down in print).
      const two = before(25) + table(header("HEAD") + `<w:tr>${cell(padded)}${cell(line("Side"))}</w:tr>` + `<w:tr>${cell(line("NEXTROW"))}${cell(line("Other"))}</w:tr>`);
      const r2 = await render(page, two);
      expect(r2.pageCount).toBe(2);
      expect(r2.violations).toEqual([]);
      const { html, pages } = await printableHtml(page, buildDocx(two));
      expect(pages).toBe(2);
      const ws = words(await printToPdf(browser, html));
      expect(ws.find((w) => w.text === "Padded")?.page).toBe(0);
      const p2 = ws.filter((w) => w.page === 1 && /^(HEAD|NEXTROW)$/.test(w.text)).sort((a, b) => a.yMin - b.yMin);
      const head = p2.find((w) => w.text === "HEAD")!;
      const next = p2.find((w) => w.text === "NEXTROW")!;
      expect(head.yMin).toBeLessThan(72 + 16);
      expect(next.yMin).toBeGreaterThan(head.yMax - 1);
      expect(next.yMin).toBeLessThan(72 + 48);
    });

    it("settles with a picture in the header", async () => {
      const r = await render(page, before(21) + table(header("HEAD", `<w:p>${inlineRun(20)}</w:p>`) + tall(10)) + p("After"));
      expect(r.violations).toEqual([]);
      const dispatched = await page.evaluate(async () => {
        const ed = (window as any).ed;
        const quiet = () => new Promise((resolve) => setTimeout(resolve, 500));
        await quiet();
        let n = 0;
        const dispatch = ed.view.props.dispatchTransaction;
        ed.view.setProps({ dispatchTransaction(this: any, tr: any) { n++; dispatch.call(this, tr); } });
        const img = ed.view.dom.querySelector(".essman-split-header-table img");
        await quiet();
        return { n, same: img !== null && img === ed.view.dom.querySelector(".essman-split-header-table img") };
      });
      expect(dispatched).toEqual({ n: 0, same: true });
    });
  });

  it("lays out sections with different page sizes and orientations", async () => {
    const sect = (w: number, h: number, extra = "", orient = "") => `<w:sectPr>${extra}<w:pgSz w:w="${w}" w:h="${h}"${orient ? ` w:orient="${orient}"` : ""}/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    const cell = (t: string) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>${p(t)}</w:tc>`;
    const wide = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="12500" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2500"/>'.repeat(5)}</w:tblGrid>${Array.from({ length: 6 }, (_, i) => `<w:tr>${[1, 2, 3, 4, 5].map((c) => cell(`R${i}C${c}`)).join("")}</w:tr>`).join("")}</w:tbl>`;
    const body =
      Array.from({ length: 6 }, (_, i) => p(text(i, 80))).join("") +
      p("End of portrait", sect(12240, 15840)) +
      // A continuous break to another page size still starts a new page.
      wide + Array.from({ length: 10 }, (_, i) => p(`LANDSCAPE ${text(i + 20, 60)}`)).join("") +
      p("End of landscape", sect(15840, 12240, '<w:type w:val="continuous"/>', "landscape")) +
      p("BACK TO PORTRAIT " + text(40, 50));
    const r = await render(page, body);
    expect(r.violations).toEqual([]);
    const info = await page.evaluate(() => {
      const ed = (window as any).ed;
      const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
      const pageOf = (el: Element) => { const b = el.getBoundingClientRect(); return frames.findIndex((f) => b.top >= f.top - 1 && b.bottom <= f.bottom + 1); };
      const paras = [...document.querySelectorAll(".ProseMirror > p")] as HTMLElement[];
      const land = paras.filter((x) => x.textContent!.startsWith("LANDSCAPE"));
      const back = paras.find((x) => x.textContent!.startsWith("BACK TO PORTRAIT"))!;
      const table = document.querySelector(".ProseMirror > table")!;
      const firstPortrait = paras[0].getBoundingClientRect();
      const landRect = land[0].getBoundingClientRect();
      const lf = frames[pageOf(land[0])];
      return {
        sizes: ed.pageGeometries().map((g: any) => `${g.widthPt}x${g.heightPt}`),
        frameWidths: frames.map((f) => Math.round(f.width * 0.75)),
        centres: frames.map((f) => Math.round(f.left + f.width / 2)),
        tablePage: pageOf(table),
        landPages: [...new Set(land.map(pageOf))],
        backPage: pageOf(back),
        portraitText: [Math.round((firstPortrait.left - frames[0].left) * 0.75), Math.round(firstPortrait.width * 0.75)],
        landscapeText: [Math.round((landRect.left - lf.left) * 0.75), Math.round(landRect.width * 0.75)],
        tableInside: table.getBoundingClientRect().right <= lf.right - 72 / 0.75 + 2,
      };
    });
    const pages = info.sizes;
    const first = pages.indexOf("792x612");
    expect(pages[0]).toBe("612x792");
    expect(first).toBeGreaterThan(0);
    expect(info.tablePage).toBe(first); // the landscape section starts a page
    expect(pages[info.backPage]).toBe("612x792");
    for (const k of info.landPages) expect(pages[k]).toBe("792x612");
    expect(info.frameWidths).toEqual(pages.map((x: string) => +x.split("x")[0]));
    expect(new Set(info.centres).size).toBe(1); // pages centred on one axis
    // Each section's text runs between its own page's margins.
    expect(info.portraitText).toEqual([72, 468]);
    expect(info.landscapeText).toEqual([72, 648]);
    expect(info.tableInside).toBe(true);
  });

  describe("editing headers and footers", () => {
    /** Double-click inside page k's frame, `dy` px from its top (negative: from its bottom). */
    const dblclickPage = async (k: number, dy: number) => {
      const at = await page.evaluate(({ k, dy }) => {
        const f = document.querySelectorAll(".essman-frame")[k] as HTMLElement;
        f.scrollIntoView({ block: dy >= 0 ? "start" : "end" });
        const r = f.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: dy >= 0 ? r.top + dy : r.bottom + dy };
      }, { k, dy });
      await page.mouse.dblclick(at.x, at.y);
      await page.evaluate(() => (window as any).ed.layoutSettled());
    };
    const headerTexts = () => page.evaluate(() => [...document.querySelectorAll(".essman-frame")].map((f) => f.querySelector(".essman-header")?.textContent ?? null));
    const footerTexts = () => page.evaluate(() => [...document.querySelectorAll(".essman-frame")].map((f) => f.querySelector(".essman-footer")?.textContent ?? null));
    const body = Array.from({ length: 30 }, (_, i) => p(text(i, 90))).join("");

    it("edits a header in place on every page that shows it, and saves it", async () => {
      const r = await render(page, body, { header: `<w:p><w:r><w:t>HEADERTEXT</w:t></w:r></w:p>` });
      expect(r.pageCount).toBeGreaterThan(2);
      await dblclickPage(1, 40);
      const state = await page.evaluate(() => ({ hf: (window as any).ed.headerFooter, bodyEditable: (window as any).ed.view.dom.getAttribute("contenteditable"), active: document.activeElement?.closest(".essman-hf-editing") !== null }));
      expect(state.hf).toEqual({ kind: "header", page: 1, part: "word/header1.xml" });
      expect(state.bodyEditable).toBe("false");
      expect(state.active).toBe(true);
      await page.keyboard.type("EDITED "); // the cursor starts at the beginning
      await page.evaluate(() => (window as any).ed.layoutSettled());
      const during = await headerTexts();
      expect(during[1]).toBe(""); // the page being edited shows the editor instead
      for (const [i, t] of during.entries()) if (i !== 1) expect(t, `page ${i + 1}`).toBe("EDITED HEADERTEXT");
      expect(await page.evaluate(() => document.querySelector(".essman-hf-editing")!.textContent)).toBe("EDITED HEADERTEXT");
      // Formatting commands act on the header while it is edited.
      // (Headless Chromium ignores Home/Shift+Home here: select "EDITED" directly.)
      await page.evaluate(() => {
        const v = (window as any).ed.activeView;
        const Sel = v.state.selection.constructor;
        v.dispatch(v.state.tr.setSelection(Sel.create(v.state.doc, 1, 7)));
        (window as any).ed.commands.bold();
      });
      expect(await page.evaluate(() => (window as any).ed.formatState().bold)).toBe(true);
      await page.keyboard.press("Escape");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      expect(await page.evaluate(() => (window as any).ed.headerFooter)).toBe(null);
      expect(await page.evaluate(() => (window as any).ed.view.dom.getAttribute("contenteditable"))).toBe("true");
      for (const t of await headerTexts()) expect(t).toBe("EDITED HEADERTEXT");
      // Saved in the part; the body is untouched.
      const saved = await page.evaluate(() => {
        const E = (window as any).essman;
        const d = E.importDocx((window as any).ed.exportDocx());
        return { header: d.pkg.getText("word/header1.xml"), body: d.doc.textContent.length };
      });
      expect(saved.header).toMatch(/<w:r><w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t>EDITED<\/w:t><\/w:r><w:r><w:t xml:space="preserve"> HEADERTEXT<\/w:t>/);
      expect(saved.header).toContain("HEADERTEXT</w:t>");
      expect(saved.body).toBeGreaterThan(1000);
    });

    it("shows two people who type in one header each other's text and cursor, and undoes only one's own", async () => {
      const at = () => page.evaluate(() => (window as any).pair.map((ed: any) => ({
        editing: ed.root.querySelector(".essman-hf-editing")?.querySelector(".ProseMirror")?.textContent.replace(/\u2060/g, ""),
        page2: ed.root.querySelectorAll(".essman-frame")[1]?.querySelector(".essman-header")?.textContent,
        cursors: ed.root.querySelectorAll(".essman-hf-editing .ProseMirror-yjs-cursor").length,
      })));
      await page.evaluate(async (body) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const docs = [new E.Y.Doc(), new E.Y.Doc()];
        const states = docs.map((d) => new E.Awareness(d));
        docs.forEach((d, i) => d.on("update", (u: Uint8Array, origin: unknown) => origin !== "peer" && E.Y.applyUpdate(docs[1 - i], u, "peer")));
        states.forEach((s, i) => s.on("update", (c: any, origin: unknown) => origin !== "peer" && E.applyAwarenessUpdate(states[1 - i], E.encodeAwarenessUpdate(s, [...c.added, ...c.updated, ...c.removed]), "peer")));
        (window as any).pair = [];
        for (const [i, ydoc] of docs.entries()) {
          const el = document.createElement("div");
          el.style.height = "450px";
          m.append(el);
          states[i].setLocalStateField("user", { name: `Person ${i}`, color: "#1a73e8" });
          const ed = new E.EssmanEditor(el, { document: i ? undefined : E.importDocx(E.buildDocx(body, { header: `<w:p><w:r><w:t>Header</w:t></w:r></w:p>` })), collab: { ydoc, awareness: states[i] } });
          (window as any).pair.push(ed);
          await ed.layoutSettled();
          await ed.layoutSettled();
        }
        for (const ed of (window as any).pair) ed.editHeaderFooter("header", 0);
      }, body);
      const typeIn = async (i: number, text: string) => {
        await page.evaluate((i) => (window as any).pair[i].activeView.focus(), i);
        await page.keyboard.type(text);
        await page.evaluate(async () => {
          for (const ed of (window as any).pair) await ed.layoutSettled();
        });
      };
      await typeIn(0, "First ");
      await typeIn(1, "Second ");
      const both = await at();
      expect(both[0].editing).toContain("First ");
      expect(both[0].editing).toContain("Second ");
      expect(both[0].page2).toMatch(/^(First Second |Second First )Header$/);
      expect(both[1].page2).toBe(both[0].page2);
      expect(both.map((s: { cursors: number }) => s.cursors), "the cursor of the one who has the focus, for the other").toEqual([1, 0]);
      await page.evaluate(() => (window as any).pair[0].commands.undo());
      await page.evaluate(async () => {
        for (const ed of (window as any).pair) await ed.layoutSettled();
      });
      for (const s of await at()) expect(s.page2).toBe("Second Header");
      // Closing one removes its cursor from the other, which hears of it after it is closed too.
      await page.evaluate(() => {
        (window as any).pair.forEach((ed: any) => ed.closeHeaderFooter());
        (window as any).pair.forEach((ed: any) => ed.destroy());
        return new Promise((r) => setTimeout(r, 50));
      });
      expect((page as Page & { errors: string[] }).errors).toEqual([]);
    });

    /** Top of the first body line box on each page, in pt from the page's top (the text rect sits half-leading lower; that varies by font). */
    const firstLineTops = () =>
      page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        const lineH = (el: Element) => parseFloat(getComputedStyle(el).lineHeight);
        const range = document.createRange();
        const tops = frames.map(() => Infinity);
        for (const para of document.querySelector(".ProseMirror")!.querySelectorAll("p")) {
          range.selectNodeContents(para);
          const lh = lineH(para);
          for (const x of [...range.getClientRects()].filter((r) => r.height > 5 && r.height < 40)) {
            const top = x.top - (lh - x.height) / 2;
            const k = frames.findIndex((f) => top >= f.top - 1 && x.bottom <= f.bottom + 1);
            if (k >= 0) tops[k] = Math.min(tops[k], (top - frames[k].top) * 0.75);
          }
        }
        return tops;
      });

    it("moves the body down on every page when the header grows", async () => {
      await render(page, fill(3), { header: `<w:p><w:r><w:t>H</w:t></w:r></w:p>` });
      const before = await firstLineTops();
      expect(before[0]).toBeCloseTo(72, 0);
      await dblclickPage(0, 40);
      await page.keyboard.press("End");
      for (let i = 0; i < 8; i++) await page.keyboard.press("Enter");
      await page.keyboard.type("LAST HEADER LINE");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      const during = await firstLineTops();
      for (const [i, t] of during.entries()) expect(t, `page ${i + 1}`).toBeGreaterThan(110);
      await page.keyboard.press("Escape");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      const after = await firstLineTops();
      expect(after.length).toBeGreaterThanOrEqual(before.length);
      for (const [i, t] of after.entries()) expect(t, `page ${i + 1}`).toBeGreaterThan(110);
      expect(await page.evaluate(() => [...document.querySelectorAll(".essman-frame .essman-header")].every((h) => h.textContent!.endsWith("LAST HEADER LINE")))).toBe(true);
    });

    it("puts a new header on the first section, so later sections inherit it", async () => {
      const sect = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
      const two = Array.from({ length: 8 }, (_, i) => p(text(i, 90))).join("") + p("End of section one", sect) + Array.from({ length: 8 }, (_, i) => p(text(i + 9, 90))).join("");
      const r = await render(page, two);
      expect(r.pageCount).toBeGreaterThan(3);
      await dblclickPage(r.pageCount - 1, 40); // a page of the second section
      await page.keyboard.type("SHARED");
      await page.keyboard.press("Escape");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      expect(await headerTexts()).toEqual(Array(r.pageCount).fill("SHARED"));
      const doc = await page.evaluate(() => (window as any).essman.importDocx((window as any).ed.exportDocx()).pkg.getText("word/document.xml"));
      // The paragraph-level section properties (section one) carry the reference; the final ones do not.
      expect(doc).toMatch(/<w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId\d+"\/>/);
      expect(doc.slice(doc.lastIndexOf("<w:sectPr"))).not.toContain("headerReference");
    });

    it("puts a new header on a section that ends inside a locked control", async () => {
      const sect = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
      const locked = `<w:sdt><w:sdtPr><w:id w:val="55"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p("End of section one", sect)}</w:sdtContent></w:sdt>`;
      const two = Array.from({ length: 8 }, (_, i) => p(text(i, 90))).join("") + locked + Array.from({ length: 8 }, (_, i) => p(text(i + 9, 90))).join("");
      const r = await render(page, two);
      expect(r.pageCount).toBeGreaterThan(3);
      await dblclickPage(r.pageCount - 1, 40); // a page of the second section, which links to the first
      await page.keyboard.type("SHARED");
      await page.keyboard.press("Escape");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      expect(await headerTexts()).toEqual(Array(r.pageCount).fill("SHARED"));
      const doc = await page.evaluate(() => (window as any).essman.importDocx((window as any).ed.exportDocx()).pkg.getText("word/document.xml"));
      // The reference went into the section-ending paragraph's properties inside the locked control.
      expect(doc).toMatch(/<w:sdt><w:sdtPr><w:id w:val="55"\/><w:lock w:val="contentLocked"\/><\/w:sdtPr><w:sdtContent><w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId\d+"\/>/);
      expect(doc.slice(doc.lastIndexOf("<w:sectPr"))).not.toContain("headerReference");
    });

    it("creates a footer with a page number in a document without one", async () => {
      const r = await render(page, body);
      expect(await footerTexts()).toEqual(Array(r.pageCount).fill(null));
      await dblclickPage(0, -30);
      expect(await page.evaluate(() => (window as any).ed.headerFooter?.kind)).toBe("footer");
      await page.keyboard.type("Page ");
      await page.evaluate(() => (window as any).ed.commands.field("PAGE"));
      await page.keyboard.type(" of ");
      await page.evaluate(() => (window as any).ed.commands.field("NUMPAGES"));
      // Double-click on the body returns to it.
      await dblclickPage(0, 300);
      expect(await page.evaluate(() => (window as any).ed.headerFooter)).toBe(null);
      const n = await page.evaluate(() => (window as any).ed.pageCount);
      expect(await footerTexts()).toEqual(Array.from({ length: n }, (_, i) => `Page ${i + 1} of ${n}`));
      // Exported: a footer part, referenced from the section, in the Footer style.
      const saved = await page.evaluate(() => {
        const E = (window as any).essman;
        const bytes = (window as any).ed.exportDocx();
        const d = E.importDocx(bytes);
        return { footer: d.pkg.getText("word/footer1.xml"), doc: d.pkg.getText("word/document.xml"), styles: d.pkg.getText("word/styles.xml") };
      });
      expect(saved.footer).toContain('w:instr=" PAGE "');
      expect(saved.footer).toContain('w:pStyle w:val="Footer"');
      expect(saved.doc).toMatch(/<w:sectPr[^>]*><w:footerReference w:type="default" r:id="rId\d+"\/>/);
      expect(saved.styles).toContain('w:styleId="Footer"');
    });

    /** A 2x2 PNG made in the page, unlike any picture already in the package. Returns its bytes. */
    const insertPicture = () =>
      page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 2;
        canvas.getContext("2d")!.fillRect(0, 0, 1, 1);
        const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), (c) => c.charCodeAt(0));
        const ed = (window as any).ed;
        ed.commands.image(bytes, "png", 40, 40);
        await ed.layoutSettled();
        return Array.from(bytes);
      });

    /** For each element matching `selector`: whether each of its pictures has loaded. */
    const loadedPictures = (selector: string) =>
      page.evaluate(async (selector) => {
        const out: boolean[][] = [];
        for (const el of document.querySelectorAll(selector)) {
          const loaded: boolean[] = [];
          for (const picture of el.querySelectorAll(".essman-picture")) {
            const img = picture.querySelector("img");
            await img?.decode().catch(() => {});
            loaded.push(!!img && img.naturalWidth > 0);
          }
          out.push(loaded);
        }
        return out;
      }, selector);

    /** The exported file's image relationships of `part` and of the main part, and what `part` refers to. */
    const savedPictures = (part: string) =>
      page.evaluate((part) => {
        const E = (window as any).essman;
        const d = E.importDocx((window as any).ed.exportDocx());
        const embeds = [...d.pkg.getText(part).matchAll(/r:embed="([^"]+)"/g)].map((m: RegExpMatchArray) => m[1]);
        const images = (source: string) =>
          d.pkg.getRelationships(source)
            .filter((r: any) => r.type.endsWith("/image"))
            .map((r: any) => ({ id: r.id, bytes: Array.from(d.pkg.getBytes(d.pkg.resolveTarget(source, r.target)) ?? []) }));
        return { embeds, part: images(part), main: images(d.mainPart), rels: d.pkg.getRelationships(part) };
      }, part);

    for (const kind of ["header", "footer"] as const) {
      for (const collide of [false, true]) {
        const rels = collide ? "whose relationships already use the main part's next id" : "without relationships";
        it(`shows and saves a picture inserted in a ${kind} ${rels}`, async () => {
          // Links give the part relationships of its own: rId1 to rId8 cover the main part's next id.
          const links = Array.from({ length: 8 }, (_, i) => `https://example.com/${i}`);
          const content = collide ? `<w:p>${links.map((_, i) => `<w:hyperlink r:id="{LINK${i}}"><w:r><w:t>L${i}</w:t></w:r></w:hyperlink>`).join("")}</w:p>` : p("PART");
          await page.evaluate(
            async ({ body, opts }) => {
              const E = (window as any).essman;
              const m = document.getElementById("m")!;
              m.replaceChildren();
              const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, opts)) });
              (window as any).ed = ed;
              await ed.layoutSettled();
              await ed.layoutSettled();
            },
            { body: fill(3), opts: { [kind]: content, links } },
          );
          const part = `word/${kind}1.xml`;
          const before = await page.evaluate((part) => {
            const d = (window as any).ed.getDocument();
            return { rels: d.pkg.getRelationships(part), mainNext: `rId${d.pkg.getRelationships(d.mainPart).length + 1}` };
          }, part);
          if (collide) expect(before.rels.map((r: { id: string }) => r.id)).toContain(before.mainNext);
          else expect(before.rels).toEqual([]);

          await page.evaluate(async (kind) => {
            const ed = (window as any).ed;
            ed.editHeaderFooter(kind, 1);
            await ed.layoutSettled();
          }, kind);
          const bytes = await insertPicture();
          const pages = await page.evaluate(() => (window as any).ed.pageCount);
          expect(pages).toBeGreaterThan(2);
          const frames = `.essman-frame .essman-${kind}`;
          expect(await loadedPictures(".essman-hf-editing")).toEqual([[true]]);
          // The other pages show it too; the edited page's frame is left to the editor.
          expect(await loadedPictures(frames)).toEqual(Array.from({ length: pages }, (_, i) => (i === 1 ? [] : [true])));
          await page.evaluate(async () => {
            const ed = (window as any).ed;
            ed.closeHeaderFooter();
            await ed.layoutSettled();
          });
          expect(await loadedPictures(frames)).toEqual(Array(pages).fill([true]));

          const saved = await savedPictures(part);
          expect(saved.part).toEqual([{ id: saved.embeds[0], bytes }]);
          expect(saved.embeds).toHaveLength(1);
          expect(saved.main).toEqual([]);
          expect(saved.rels.filter((r: { type: string }) => !r.type.endsWith("/image"))).toEqual(before.rels);

          // Opened again, the file shows the picture on every page.
          await page.evaluate(async () => {
            const E = (window as any).essman;
            const file = (window as any).ed.exportDocx();
            const m = document.getElementById("m")!;
            m.replaceChildren();
            const ed = new E.EssmanEditor(m, { document: E.importDocx(file) });
            (window as any).ed = ed;
            await ed.layoutSettled();
            await ed.layoutSettled();
          });
          expect(await loadedPictures(frames)).toEqual(Array(pages).fill([true]));
        });
      }
    }

    it("still relates a picture inserted in the body to the main part", async () => {
      await render(page, p("Body"), { header: p("H") });
      const bytes = await insertPicture();
      expect(await loadedPictures(".ProseMirror")).toEqual([[true]]);
      const saved = await savedPictures("word/document.xml");
      expect(saved.main).toEqual([{ id: saved.embeds[0], bytes }]);
      expect(saved.embeds).toHaveLength(1);
    });

    it("locks a content control in the header, edits an open one, and outlines controls without taking space", async () => {
      const sdt = (id: string, lock: string, text: string) => `<w:sdt><w:sdtPr><w:id w:val="${id}"/>${lock ? `<w:lock w:val="${lock}"/>` : ""}</w:sdtPr><w:sdtContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:sdtContent></w:sdt>`;
      const body = fill(2);
      await render(page, body, { header: sdt("42", "contentLocked", "LOCKED") + sdt("43", "", "OPEN") + p("Plain") });
      await dblclickPage(1, 40);
      const controls = () => page.evaluate(() => [...document.querySelectorAll(".essman-hf-editing .essman-sdt")].map((el) => ({ text: el.textContent, active: el.classList.contains("essman-sdt-active"), outline: getComputedStyle(el).outlineStyle })));
      // The cursor starts at the beginning, inside the locked control: typing is refused.
      await page.keyboard.type("X");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      let seen = await controls();
      expect(seen.map((s) => s.text)).toEqual(["LOCKED", "OPEN"]);
      expect(seen[0].active).toBe(true);
      expect(seen[0].outline).toBe("solid");
      expect(seen[1].active).toBe(false);
      // Hover outlines the control under the pointer and moves nothing.
      const tops = () => page.evaluate(() => [...document.querySelectorAll(".essman-hf-editing *")].map((el) => Math.round(el.getBoundingClientRect().top)));
      const still = await tops();
      const at = await page.evaluate(() => {
        const el = document.querySelectorAll(".essman-hf-editing .essman-sdt")[1] as HTMLElement;
        const b = el.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      });
      await page.mouse.move(at.x, at.y);
      seen = await controls();
      expect(seen[1].outline).toBe("solid");
      expect(await tops()).toEqual(still);
      // Typing in the open control is applied; the locked one stays untouched.
      await page.evaluate(() => {
        const v = (window as any).ed.activeView;
        let pos = -1;
        v.state.doc.descendants((n: any, p: number) => { if (pos < 0 && n.isText && n.text === "OPEN") pos = p; });
        const Sel = v.state.selection.constructor;
        v.dispatch(v.state.tr.setSelection(Sel.create(v.state.doc, pos)));
      });
      await page.keyboard.type("EDITED ");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      seen = await controls();
      expect(seen.map((s) => s.text)).toEqual(["LOCKED", "EDITED OPEN"]);
      expect(seen[1].active).toBe(true);
      expect(seen[0].active).toBe(false);
      // The outline is not printed (printLayout marks the root essman-printing).
      await page.evaluate(() => document.querySelector(".essman-root")!.classList.add("essman-printing"));
      seen = await controls();
      expect(seen.map((s) => s.outline)).toEqual(["none", "none"]);
      await page.evaluate(() => document.querySelector(".essman-root")!.classList.remove("essman-printing"));
      await page.keyboard.press("Escape");
      await page.evaluate(() => (window as any).ed.layoutSettled());
      for (const t of await headerTexts()) expect(t).toBe("LOCKEDEDITED OPENPlain");
      // Saved in the part: ids unchanged, the edit only in the open control.
      const saved = await page.evaluate(() => (window as any).essman.importDocx((window as any).ed.exportDocx()).pkg.getText("word/header1.xml"));
      expect(saved).toContain('<w:id w:val="42"/>');
      expect(saved).toContain('<w:id w:val="43"/>');
      expect(saved).toContain('<w:lock w:val="contentLocked"/>');
      expect(saved).toContain("<w:t>LOCKED</w:t>");
      expect(saved).toContain("<w:t>EDITED OPEN</w:t>");
    });
  });

  describe("content controls in the body", () => {
    const sdt = (inner: string, lock = "") => `<w:sdt><w:sdtPr><w:id w:val="77"/>${lock ? `<w:lock w:val="${lock}"/>` : ""}</w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

    it("splits a control longer than a page with every line inside a page body", async () => {
      const inner = fill(3);
      const r = await render(page, p("Intro") + sdt(inner) + p("After"));
      expect(r.pageCount).toBeGreaterThan(2);
      expect(r.violations).toEqual([]);
      // The control's paragraphs run over several pages, and the breaks that
      // move them are spacers inside the control (its first block included).
      const controlPages = await page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        const ps = [...document.querySelectorAll(".essman-sdt p")];
        const pageOf = (el: Element) => { const b = el.getBoundingClientRect(); return frames.findIndex((fr) => b.top >= fr.top - 1 && b.bottom <= fr.bottom + 1); };
        return { pages: new Set(ps.map(pageOf)).size, spacers: document.querySelectorAll(".essman-sdt .essman-spacer").length };
      });
      expect(controlPages.pages).toBeGreaterThan(1);
      expect(controlPages.spacers).toBeGreaterThan(0);
    });

    it("splits a row whose cell holds a control, cutting inside the control", async () => {
      const cell = (t: string, w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${t}</w:tc>`;
      const inner = Array.from({ length: 10 }, (_, i) => p(text(i, 60))).join("");
      const row = `<w:tr>${cell("Side", 2000)}${cell(sdt(inner) + p(text(9, 60)), 7000)}</w:tr>`;
      const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="7000"/></w:tblGrid>${row}</w:tbl>`;
      const r = await render(page, p("Intro") + table + p("After"));
      expect(r.violations).toEqual([]);
      const spans = await page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        const pageOf = (el: Element) => { const b = el.getBoundingClientRect(); return frames.findIndex((fr) => b.top >= fr.top - 1 && b.bottom <= fr.bottom + 1); };
        return new Set([...document.querySelectorAll(".essman-sdt p")].map(pageOf)).size;
      });
      expect(spans).toBeGreaterThan(1);
    });

    it("repeats the header rows of a table inside a control on each page it continues to", async () => {
      const cell = (t: string, w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${p(t)}</w:tc>`;
      const hdr = (t: string) => `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(`${t} A`, 3000)}${cell(`${t} B`, 6000)}</w:tr>`;
      const row = (i: number) => `<w:tr>${cell(`Row ${i}`, 3000)}${cell(text(i, 10 + (i % 4) * 20), 6000)}</w:tr>`;
      const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>${hdr("HEADONE")}${Array.from({ length: 70 }, (_, i) => row(i)).join("")}</w:tbl>`;
      const r = await render(page, sdt(p(text(1, 120)) + table + p("After")));
      expect(r.pageCount).toBeGreaterThan(2);
      expect(r.violations).toEqual([]);
      const pages = await page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        const rows = [...document.querySelectorAll(".ProseMirror tr:not(.essman-spacer)")] as HTMLElement[];
        return frames.map((fr) => {
          const here = rows.filter((x) => { const b = x.getBoundingClientRect(); return b.top >= fr.top - 1 && b.bottom <= fr.bottom + 1; });
          return { first: here[0] ? (here[0].textContent ?? "").slice(0, 9) : null, repeated: here.filter((x) => x.classList.contains("essman-repeat-header")).length };
        });
      });
      const later = pages.filter((x) => x.first !== null).slice(1);
      expect(later.length).toBeGreaterThan(0);
      for (const pg of later) {
        expect(pg.repeated, `page starts with the copied header row: ${JSON.stringify(pg)}`).toBe(1);
        expect(pg.first).toBe("HEADONE A");
      }
    });

    it("lays out text inside a control exactly as the same text without it", async () => {
      const paras = Array.from({ length: 12 }, (_, i) => p(text(i, 80))).join("");
      const plain = await render(page, p("Intro") + paras + p("After"));
      const wrapped = await render(page, p("Intro") + sdt(paras) + p("After"));
      expect(wrapped.pageCount).toBe(plain.pageCount);
      // bodyBlocks skips the control itself, so the line lists line up one to one.
      const pos = (r: Inspect) => r.lines.map((l) => `${Math.round(l.top)}-${Math.round(l.bottom)}@${l.page}`);
      expect(pos(wrapped)).toEqual(pos(plain));
    });

    it("starts a new page at a section break inside a control and insets its blocks", async () => {
      const sect = `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
      const r = await render(page, sdt(p("End of landscape section", sect) + p("Portrait inside control")) + p("After the control"));
      expect(r.violations).toEqual([]);
      const info = await page.evaluate(() => {
        const ed = (window as any).ed;
        const ml = (el: Element) => getComputedStyle(el).marginLeft;
        return {
          sizes: ed.pageGeometries().map((g: any) => `${g.widthPt}x${g.heightPt}`),
          innerMargins: [...document.querySelectorAll(".essman-sdt p")].map(ml),
          afterMargin: ml([...document.querySelectorAll(".ProseMirror > p")].at(-1)!),
        };
      });
      // The section break inside the control starts the letter section; the landscape pages come first.
      expect(info.sizes[0]).toBe("792x612");
      expect(info.sizes).toContain("612x792");
      // The control's second paragraph and the one after it sit in the narrower
      // letter section: inset 90pt (120px) from the widest page's column.
      expect(info.innerMargins[0]).toBe("0px");
      expect(info.innerMargins[1]).toBe("120px");
      expect(info.afterMargin).toBe("120px");
    });

    it("lays a footnote referenced inside a control at the bottom of its page", async () => {
      const footnotes: Record<string, string> = { "1": footnoteXml("NOTEINSIDE explains it.") };
      const inner = fill(2) + `<w:p><w:r><w:t xml:space="preserve">${esc(text(2, 60))} REFMARK</w:t></w:r>${footnoteRefRun("1")}</w:p>` + p(text(3, 200)) + p(text(4, 200));
      const r = await render(page, sdt(inner), { footnotes } as Record<string, any>);
      expect(r.pageCount).toBeGreaterThan(1);
      expect(r.violations).toEqual([]);
      const m = await page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")];
        const ref = document.querySelector(".ProseMirror [data-note]")!;
        const b = ref.getBoundingClientRect();
        const at = frames.findIndex((f) => b.top >= f.getBoundingClientRect().top - 1 && b.bottom <= f.getBoundingClientRect().bottom + 1);
        const box = frames[at].querySelector(".essman-notes");
        return { refLabel: (ref as HTMLElement).dataset.note, notesOnPage: box?.textContent ?? "" };
      });
      expect(m.refLabel).toBe("1");
      expect(m.notesOnPage).toContain("NOTEINSIDE");
    });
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

  it("redraws headers and footers when the first-page and odd/even settings are toggled", async () => {
    const line = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const pkg = OpcPackage.fromZip(buildDocx(fill(3), { header: line("HDR default"), firstHeader: line("HDR first"), footer: line("FTR default") }));
    // The builder has no first-page footer or even-page parts: add them.
    const ns = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
    let refs = "";
    for (const [kind, type, t] of [["header", "even", "HDR even"], ["footer", "even", "FTR even"], ["footer", "first", "FTR first"]] as const) {
      const part = `word/${kind}-${type}.xml`;
      const tag = kind === "header" ? "w:hdr" : "w:ftr";
      pkg.setText(part, `<${tag} ${ns}>${line(t)}</${tag}>`);
      pkg.ensureContentType(part, CT[kind]);
      const id = pkg.addRelationship("word/document.xml", REL_TYPES[kind], `${kind}-${type}.xml`);
      refs += `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
    }
    pkg.setText("word/document.xml", pkg.getText("word/document.xml")!.replace("<w:sectPr>", `<w:sectPr>${refs}`));

    const { plain, first, both, even, off } = await page.evaluate(async (b64) => {
      const E = (window as any).essman;
      const m = document.getElementById("m")!;
      m.replaceChildren();
      const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
      const read = async () => {
        await ed.layoutSettled();
        await ed.layoutSettled();
        return [...document.querySelectorAll(".essman-frame")].slice(0, 3).map((f) =>
          [".essman-header", ".essman-footer"].map((s) => f.querySelector(s)?.textContent ?? "").join(" | "));
      };
      const plain = await read();
      ed.commands.differentFirstPage(true);
      const first = await read();
      ed.commands.evenAndOddHeaders(true);
      const both = await read();
      ed.commands.differentFirstPage(false);
      const even = await read();
      ed.commands.evenAndOddHeaders(false);
      return { plain, first, both, even, off: await read() };
    }, Buffer.from(pkg.toZip()).toString("base64"));

    const d = "HDR default | FTR default";
    const f = "HDR first | FTR first";
    const e = "HDR even | FTR even";
    expect(plain).toEqual([d, d, d]);
    expect(first).toEqual([f, d, d]);
    expect(both).toEqual([f, e, d]);
    expect(even).toEqual([d, e, d]);
    expect(off).toEqual([d, d, d]);
  });

  // The expected headers are what Word 16.0 shows (docs/items/GH-42.md).
  describe("odd and even headers follow the page number's value", () => {
    // 36pt lines: 18 of them fill a page.
    const exact = `<w:spacing w:before="0" w:after="0" w:line="720" w:lineRule="exact"/>`;
    const lines = (n: number) => Array.from({ length: n }, (_, i) => p(`Line ${i}`, exact)).join("");
    const sect = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
    // A one-page first section, then a new section of three pages.
    const twoSections = lines(1) + p("End", exact + sect) + lines(40);
    const numbered = (attrs: string) => `<w:pgNumType ${attrs}/>`;
    const slot = (name: string) => `<w:p><w:r><w:t xml:space="preserve">${name} </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>0</w:t></w:r></w:fldSimple></w:p>`;

    /** Open `body` with "Different odd and even pages" on and read each page's header and footer. */
    const open = async (body: string, sectExtra: string, oddHeader = slot("ODD")) => {
      const pkg = OpcPackage.fromZip(buildDocx(body, { header: oddHeader, footer: slot("ODDFTR"), sectExtra }));
      const ns = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
      let refs = "";
      for (const [kind, name] of [["header", "EVEN"], ["footer", "EVENFTR"]] as const) {
        const tag = kind === "header" ? "w:hdr" : "w:ftr";
        pkg.setText(`word/${kind}-even.xml`, `<${tag} ${ns}>${slot(name)}</${tag}>`);
        pkg.ensureContentType(`word/${kind}-even.xml`, CT[kind]);
        const id = pkg.addRelationship("word/document.xml", REL_TYPES[kind], `${kind}-even.xml`);
        refs += `<w:${kind}Reference w:type="even" r:id="${id}"/>`;
      }
      // The builder puts its references on the last section: move them all to the
      // first one, so that every section inherits them.
      const xml = pkg.getText("word/document.xml")!;
      const own = xml.match(/<w:(header|footer)Reference [^>]*\/>/g)!.join("");
      pkg.setText("word/document.xml", xml.replace(/<w:(header|footer)Reference [^>]*\/>/g, "").replace("<w:sectPr>", `<w:sectPr>${own}${refs}`));
      return page.evaluate(async (b64) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
        (window as any).ed = ed;
        ed.commands.evenAndOddHeaders(true);
        await ed.layoutSettled();
        await ed.layoutSettled();
        const frames = [...document.querySelectorAll(".essman-frame")];
        const read = (s: string) => frames.map((f) => f.querySelector(s)?.textContent ?? "");
        return { ...E.inspect(ed), headers: read(".essman-header"), footers: read(".essman-footer") };
      }, Buffer.from(pkg.toZip()).toString("base64")) as Promise<Inspect & { headers: string[]; footers: string[] }>;
    };

    /** The part that editing page k's header opens. */
    const editedPart = (k: number) =>
      page.evaluate(async (k) => {
        const ed = (window as any).ed;
        ed.editHeaderFooter("header", k);
        await ed.layoutSettled();
        const part = ed.headerFooter.part;
        ed.closeHeaderFooter();
        await ed.layoutSettled();
        return part;
      }, k);

    for (const [format, numbers] of [
      ["lowerRoman", ["i", "ii", "iii"]],
      ["upperLetter", ["A", "B", "C"]],
    ] as const) {
      it(`chooses them on ${format} pages`, async () => {
        const [a, b, c] = numbers;
        const r = await open(twoSections, numbered(`w:fmt="${format}" w:start="1"`));
        expect(r.violations).toEqual([]);
        expect(r.headers).toEqual(["ODD 1", `ODD ${a}`, `EVEN ${b}`, `ODD ${c}`]);
        expect(r.footers).toEqual(["ODDFTR 1", `ODDFTR ${a}`, `EVENFTR ${b}`, `ODDFTR ${c}`]);
        expect(await editedPart(1)).toBe("word/header1.xml");
        expect(await editedPart(2)).toBe("word/header-even.xml");
      });
    }

    it("moves the body of a roman page below its tall odd header", async () => {
      const tall = Array.from({ length: 8 }, () => slot("ODD")).join("");
      const r = await open(twoSections, numbered(`w:fmt="lowerRoman" w:start="1"`), tall);
      expect(r.violations).toEqual([]);
      // Each page's first line, from the top of its paper.
      const tops = await page.evaluate(() => {
        const paras = [...document.querySelectorAll(".ProseMirror > p")].map((x) => x.getBoundingClientRect().top);
        return [...document.querySelectorAll(".essman-frame")].map((f) => {
          const box = f.getBoundingClientRect();
          return Math.min(...paras.filter((t) => t >= box.top && t < box.bottom)) - box.top;
        });
      });
      expect(tops.length).toBe(4);
      // Page ii has the short even header: its body starts at the 1in margin.
      expect(tops[2]).toBeCloseTo(96, 0);
      expect(tops[1]).toBeGreaterThan(120);
      expect(tops[3]).toBeGreaterThan(120);
    });

    it("gives page 0 the even header, wherever it is in the document", async () => {
      const r = await open(lines(20), numbered(`w:start="0"`));
      expect(r.violations).toEqual([]);
      expect(r.headers).toEqual(["EVEN 0", "ODD 1"]);
      expect(r.footers).toEqual(["EVENFTR 0", "ODDFTR 1"]);
      expect(await editedPart(0)).toBe("word/header-even.xml");
    });

    it("chooses them on decimal pages, continued or restarted", async () => {
      const continued = await open(twoSections, "");
      expect(continued.headers).toEqual(["ODD 1", "EVEN 2", "ODD 3", "EVEN 4"]);
      expect(continued.footers).toEqual(["ODDFTR 1", "EVENFTR 2", "ODDFTR 3", "EVENFTR 4"]);
      const restarted = await open(twoSections, numbered(`w:start="1"`));
      expect(restarted.headers).toEqual(["ODD 1", "ODD 1", "EVEN 2", "ODD 3"]);
      expect(restarted.footers).toEqual(["ODDFTR 1", "ODDFTR 1", "EVENFTR 2", "ODDFTR 3"]);
    });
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

  it.skipIf(!hasPdftotext())("prints through printableHtml() with every line inside its page", async () => {
    // The print document is re-parsed HTML, unlike @essman/pdf's live DOM.
    const { html, pages } = await printableHtml(page, fidelityDocx());
    expectCleanPages(await printToPdf(browser, html), pages);
  }, 60_000);

  it.skipIf(!hasPdftotext())("prints header pictures, including ones behind text", async () => {
    const t = (s: string) => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
    // A 40pt inline logo, and a 30pt picture behind text at 20pt from the page's top-left corner.
    const behind = anchorRun({ hFrom: "page", h: "<wp:posOffset>254000</wp:posOffset>", vFrom: "page", v: "<wp:posOffset>254000</wp:posOffset>", wrap: "<wp:wrapNone/>", behind: true, sizePt: 30 });
    const header = `<w:p>${behind}${inlineRun(40)}${t("Letterhead")}</w:p>`;
    const body = Array.from({ length: 70 }, (_, i) => `<w:p>${t(`Body paragraph ${i}`)}</w:p>`).join("");
    const { html, pages } = await printableHtml(page, buildDocx(body, { header }));
    expect(pages).toBeGreaterThan(1);
    expect(html).not.toContain("blob:"); // pictures are embedded
    const pdf = await printToPdf(browser, html);
    const red = ([r, g, b]: number[]) => r > 200 && g < 160 && b < 160;
    for (let k = 0; k < pages; k++) {
      // Behind-text picture: 20pt..50pt from the corner.
      expect(red(pixelAt(pdf, k, 35, 35)), `behind-text picture on page ${k + 1}`).toBe(true);
      // Inline logo: the header starts 0.5in down, 1in in; the logo is 40pt square.
      expect(red(pixelAt(pdf, k, 72 + 20, 36 + 20)), `inline logo on page ${k + 1}`).toBe(true);
    }
    // Nothing from the next page's header leaks onto the bottom edge of this one.
    const fullBleed = anchorRun({ hFrom: "page", h: "<wp:posOffset>0</wp:posOffset>", vFrom: "page", v: "<wp:posOffset>0</wp:posOffset>", wrap: "<wp:wrapNone/>", behind: true, sizePt: 40 });
    const bleed = await printableHtml(page, buildDocx(body, { header: `<w:p>${fullBleed}${t("Letterhead")}</w:p>` }));
    const pdf2 = await printToPdf(browser, bleed.html);
    for (let k = 0; k < bleed.pages; k++) {
      expect(red(pixelAt(pdf2, k, 10, 791.6)), `bottom edge of page ${k + 1}`).toBe(false);
      expect(red(pixelAt(pdf2, k, 10, 10)), `top of page ${k + 1}`).toBe(true);
    }
  }, 60_000);

  it("starts the body below a header taller than the top margin", async () => {
    const t = (s: string) => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
    // Header at 0.5in with a 100pt logo: it reaches well past the 1in top margin.
    const header = `<w:p>${inlineRun(100)}${t("Letterhead")}</w:p>`;
    const body = Array.from({ length: 80 }, (_, i) => `<w:p>${t(`Body paragraph ${i}`)}</w:p>`).join("");
    const r = await render(page, body, { header });
    expect(r.violations).toEqual([]);
    const m = await page.evaluate(() => {
      const frames = [...document.querySelectorAll(".essman-frame")];
      const paras = [...document.querySelectorAll(".ProseMirror > p")];
      return frames.map((f) => {
        const fr = f.getBoundingClientRect();
        const hb = f.querySelector(".essman-header")!.getBoundingClientRect().bottom;
        const onPage = paras.map((p) => p.getBoundingClientRect()).filter((b) => b.top >= fr.top && b.bottom <= fr.bottom);
        return { headerBottom: (hb - fr.top) * 0.75, firstTop: (Math.min(...onPage.map((b) => b.top)) - fr.top) * 0.75, lastBottom: (Math.max(...onPage.map((b) => b.bottom)) - fr.top) * 0.75 };
      });
    });
    expect(m.length).toBeGreaterThan(1);
    for (const [i, p] of m.entries()) {
      expect(p.headerBottom, `header on page ${i + 1}`).toBeGreaterThan(72 + 30);
      expect(p.firstTop, `body top on page ${i + 1}`).toBeGreaterThanOrEqual(p.headerBottom - 1);
      expect(p.firstTop, `body top on page ${i + 1}`).toBeLessThan(p.headerBottom + 20);
      expect(p.lastBottom, `body bottom on page ${i + 1}`).toBeLessThanOrEqual(792 - 72 + 1);
    }
  });

  // GH-10: tables in headers, footers and notes must apply w:vMerge rowspans
  // so tall cells spanning several rows do not inflate header height.
  it("merges vertically merged cells in a header table so they do not inflate the header", async () => {
    const cell = (content: string, vMerge?: "restart" | "continue") =>
      `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/>${vMerge ? `<w:vMerge${vMerge === "restart" ? ' w:val="restart"' : ""}/>` : ""}</w:tcPr>${content}</w:tc>`;
    const row = (hPt: number, cells: string) => `<w:tr><w:trPr><w:trHeight w:val="${hPt * 20}"/></w:trPr>${cells}</w:tr>`;
    // A 120pt inline image in column 1 spans three 45pt rows (135pt total).
    // Without rowspan, row 1 expands to 120pt and rows 2+3 add 90pt (210pt total).
    const header =
      `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>` +
      row(45, cell(`<w:p>${inlineRun(120)}</w:p>`, "restart") + cell(p("Row 1"))) +
      row(45, cell("<w:p/>", "continue") + cell(p("Row 2"))) +
      row(45, cell("<w:p/>", "continue") + cell(p("Row 3"))) +
      `</w:tbl>`;
    const r = await render(page, Array.from({ length: 40 }, (_, i) => p(`Body ${i}`)).join(""), { header });
    expect(r.violations).toEqual([]);
    const h = await page.evaluate(() => {
      const f = document.querySelector(".essman-frame")!;
      const tbl = f.querySelector(".essman-header table")!;
      const firstCell = tbl.querySelector("tr:first-child td:first-child")!;
      return {
        rowspan: firstCell.getAttribute("rowspan"),
        hidden: tbl.querySelectorAll("td.essman-vmerge-cont").length,
        tablePt: tbl.getBoundingClientRect().height * 0.75,
      };
    });
    expect(h.rowspan).toBe("3");
    expect(h.hidden).toBe(2);
    expect(h.tablePt).toBeLessThan(155);
  });

  it("fills page numbers inside content controls (Word's Page X of Y gallery)", async () => {
    const run = (x: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}${x}</w:r>`;
    const field = (name: string, cached: string) =>
      run('<w:fldChar w:fldCharType="begin"/>', "<w:b/>") + run(`<w:instrText xml:space="preserve"> ${name} </w:instrText>`, "<w:b/>") +
      run('<w:fldChar w:fldCharType="separate"/>', "<w:b/>") + run(`<w:t>${cached}</w:t>`, "<w:b/>") + run('<w:fldChar w:fldCharType="end"/>', "<w:b/>");
    const para = `<w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run('<w:t xml:space="preserve">Page </w:t>')}${field("PAGE", "2")}${run('<w:t xml:space="preserve"> of </w:t>')}${field("NUMPAGES", "17")}</w:p>`;
    const sdt = (inner: string, gallery: string) => `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="${gallery}"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const footer = sdt(sdt(para, "Page Numbers (Top of Page)"), "Page Numbers (Bottom of Page)");
    const r = await render(page, Array.from({ length: 60 }, (_, i) => p(text(i, 40))).join(""), { footer });
    const f = await page.evaluate(() => [...document.querySelectorAll(".essman-footer")].map((x) => ({
      text: x.textContent,
      align: getComputedStyle(x.querySelector("p")!).textAlign,
      bold: getComputedStyle(x.querySelectorAll("p span")[1] as Element).fontWeight,
    })));
    expect(f.map((x) => x.text)).toEqual(Array.from({ length: r.pageCount }, (_, i) => `Page ${i + 1} of ${r.pageCount}`));
    expect(f[0].align).toBe("right");
  });

  it("sizes lines by their text, not by the paragraph's default font", async () => {
    // Single spacing; the document default size is 11pt (blankDocx). Every run 10pt: lines are 10pt * 1.15.
    const single = '<w:spacing w:line="240" w:lineRule="auto"/>';
    const run = (t: string, sz = "") => `<w:r>${sz ? `<w:rPr><w:sz w:val="${sz}"/></w:rPr>` : ""}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
    const small = `<w:p><w:pPr>${single}<w:rPr><w:sz w:val="20"/></w:rPr></w:pPr>${run(text(1, 80), "20")}</w:p>`;
    // One word takes its size from styles (11pt), so the paragraph keeps 11pt lines.
    const mixed = `<w:p><w:pPr>${single}</w:pPr>${run("Styled ")}${run(text(2, 80), "20")}</w:p>`;
    await render(page, small + mixed);
    const h = await page.evaluate(() => {
      const pitches = (el: Element) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const tops: number[] = [];
        for (const t of [...r.getClientRects()].map((x) => x.top).sort((a, b) => a - b)) if (!tops.length || t - tops[tops.length - 1] > 2) tops.push(t);
        // Between lines 2..n-1, which hold only 10pt text.
        return tops.slice(2, -1).map((t, i) => (t - tops[i + 1]) * 0.75);
      };
      const ps = document.querySelectorAll(".ProseMirror > p");
      return { small: pitches(ps[0]), mixed: pitches(ps[1]) };
    });
    expect(h.small.length).toBeGreaterThan(1);
    for (const x of h.small) expect(Math.abs(x - 11.5)).toBeLessThan(0.5);
    for (const x of h.mixed) expect(Math.abs(x - 12.65)).toBeLessThan(0.5);
  });

  it("lays out footnotes at the bottom of the page that references them", async () => {
    // 30 paragraphs; every third references a footnote, some of them long.
    const footnotes: Record<string, string> = {};
    const body = Array.from({ length: 30 }, (_, i) => {
      if (i % 3 !== 1) return p(text(i, 70));
      const id = String(i);
      footnotes[id] = footnoteXml(`Note for paragraph ${i}. ${text(i + 50, i % 2 ? 60 : 10)}`);
      return `<w:p><w:r><w:t xml:space="preserve">${esc(text(i, 70))}</w:t></w:r>${footnoteRefRun(id)}<w:r><w:t xml:space="preserve"> more text after the reference.</w:t></w:r></w:p>`;
    }).join("");
    const r = await render(page, body, { footnotes } as Record<string, any>);
    expect(r.pageCount).toBeGreaterThan(2);
    const m = await page.evaluate(() => {
      const frames = [...document.querySelectorAll(".essman-frame")];
      const refs = [...document.querySelectorAll(".ProseMirror [data-note]")] as HTMLElement[];
      return frames.map((f) => {
        const fr = f.getBoundingClientRect();
        const box = f.querySelector(".essman-notes");
        const notesTop = box ? box.getBoundingClientRect().top - fr.top : Infinity;
        const notesBottom = box ? box.getBoundingClientRect().bottom - fr.top : 0;
        // References whose line is on this page, in order.
        const here = refs.filter((x) => { const b = x.getBoundingClientRect(); return b.top >= fr.top && b.bottom <= fr.bottom; });
        const pm = document.querySelector(".ProseMirror")!;
        const range = document.createRange();
        range.selectNodeContents(pm);
        const bodyBottom = Math.max(0, ...[...range.getClientRects()].filter((x) => x.height > 0 && x.height < 40 && x.top >= fr.top && x.bottom <= fr.bottom).map((x) => x.bottom - fr.top));
        return {
          refLabels: here.map((x) => x.dataset.note),
          noteLabels: box ? [...box.querySelectorAll(".essman-note .essman-note-ref")].map((x) => (x as HTMLElement).dataset.note) : [],
          noteText: box ? [...box.querySelectorAll(".essman-note")].map((x) => (x.textContent ?? "").slice(0, 25)) : [],
          hasSeparator: !!box?.querySelector(".essman-note-sep"),
          bodyBottom: bodyBottom * 0.75, notesTop: notesTop * 0.75, notesBottom: notesBottom * 0.75,
        };
      });
    });
    const all = m.flatMap((x) => x.refLabels);
    expect(all).toEqual(Array.from({ length: 10 }, (_, i) => String(i + 1))); // numbered in order
    for (const [i, pg] of m.entries()) {
      expect(pg.noteLabels, `notes on page ${i + 1}`).toEqual(pg.refLabels);
      if (!pg.refLabels.length) continue;
      expect(pg.hasSeparator).toBe(true);
      expect(pg.noteText[0]).toMatch(/^ Note for paragraph/); // the label itself is ::after content
      expect(pg.bodyBottom, `body clears the notes on page ${i + 1}`).toBeLessThanOrEqual(pg.notesTop + 0.5);
      expect(pg.notesBottom, `notes end at the bottom margin on page ${i + 1}`).toBeCloseTo(792 - 72, 0);
    }
  });

  describe("continues a long footnote on the following pages", () => {
    /** `n` numbered words, each drawn once: W0, W1... */
    const marked = (n: number, prefix = "W") => Array.from({ length: n }, (_, i) => `${prefix}${i} applies.`).join(" ");
    const marks = (n: number, prefix = "W") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const line = (t: string) => p(t, `<w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/>`);
    const lines = (n: number) => Array.from({ length: n }, (_, i) => line(`Body ${i}`)).join("");
    const noted = (t: string, id = "1") => `<w:p><w:r><w:t>${t}</w:t></w:r>${footnoteRefRun(id)}</w:p>`;
    const paras = (n: number) => Array.from({ length: n }, (_, i) => `<w:p><w:r><w:t>W${i} applies.</w:t></w:r></w:p>`).join("");

    /** What each page shows: its body lines, its notes and their separator. */
    async function pages(docx: Uint8Array, again = false) {
      return page.evaluate(async ({ b64, again }) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
        (window as any).ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        // Measure afresh with the pages drawn, as after a resize or to print.
        if (again) {
          ed.relayout();
          await ed.layoutSettled();
        }
        // Text only: a paragraph's space after may reach under the notes.
        const range = document.createRange();
        const walker = document.createTreeWalker(ed.view.dom, NodeFilter.SHOW_TEXT);
        const rects: DOMRect[] = [];
        while (walker.nextNode()) {
          range.selectNodeContents(walker.currentNode);
          rects.push(...[...range.getClientRects()].filter((r) => r.height > 0));
        }
        const shown =[...document.querySelectorAll(".essman-frame")].map((f) => {
          const fr = f.getBoundingClientRect();
          const box = f.querySelector(".essman-notes")?.getBoundingClientRect();
          const body = rects.filter((r) => r.top >= fr.top && r.bottom <= fr.bottom);
          const notes = [...f.querySelectorAll<HTMLElement>(".essman-note")];
          const sep = f.querySelector(".essman-note-sep");
          return {
            body: body.length,
            bodyBottom: Math.max(0, ...body.map((r) => r.bottom - fr.top)),
            notesTop: box ? box.top - fr.top : Infinity,
            notesBottom: box ? box.bottom - fr.top : 0,
            marginTop: 96,
            marginBottom: fr.height - 96,
            text: notes.map((n) => n.textContent ?? "").join(" "),
            width: box?.width ?? 0,
            labels: notes.flatMap((n) => [...n.querySelectorAll<HTMLElement>(".essman-note-ref")].map((x) => x.dataset.note)),
            separator: !sep ? "none" : sep.classList.contains("essman-note-sep-cont") ? "continuation" : "normal",
          };
        });
        return { pages: shown, violations: E.inspect(ed).violations as string[] };
      }, { b64: Buffer.from(docx).toString("base64"), again });
    }
    type Shown = Awaited<ReturnType<typeof pages>>;
    function expectClear(r: Shown) {
      expect(r.violations).toEqual([]);
      for (const [i, pg] of r.pages.entries()) {
        if (pg.notesTop === Infinity) continue;
        expect(pg.notesTop, `notes start below the top margin on page ${i + 1}`).toBeGreaterThanOrEqual(pg.marginTop - 1);
        expect(pg.notesBottom, `notes end at the bottom margin on page ${i + 1}`).toBeLessThanOrEqual(pg.marginBottom + 1);
        expect(pg.bodyBottom, `body clears the notes on page ${i + 1}`).toBeLessThanOrEqual(pg.notesTop + 1);
      }
    }
    const words = (r: Shown, prefix = "W") => r.pages.flatMap((pg) => pg.text.match(new RegExp(`\\b${prefix}\\d+`, "g")) ?? []);

    it("splits it between lines below its reference's page", async () => {
      const r = await pages(buildDocx(noted("Referencing line") + lines(60), { footnotes: { "1": footnoteXml(marked(900)) } }));
      expectClear(r);
      const notes = r.pages.filter((pg) => pg.text);
      expect(notes.length).toBeGreaterThan(1);
      expect(r.pages[0].body).toBeGreaterThan(0);
      expect(r.pages[0].separator).toBe("normal");
      expect(r.pages[0].labels).toEqual(["1"]);
      for (const pg of notes.slice(1)) {
        expect(pg.separator).toBe("continuation");
        expect(pg.labels, "the number is not repeated").toEqual([]);
      }
      expect(words(r)).toEqual(marks(900));
    });

    it("adds pages of notes only, and resumes the body after them", async () => {
      const r = await pages(buildDocx(noted("Referencing line") + lines(60), { footnotes: { "1": footnoteXml(marked(2000)) } }));
      expectClear(r);
      expect(r.pages.length).toBeGreaterThan(2);
      expect(r.pages[1].body, "page 2 holds only the note").toBe(0);
      expect(r.pages[1].separator).toBe("continuation");
      const resumed = r.pages.findIndex((pg, i) => i > 0 && pg.body > 0);
      expect(resumed).toBeGreaterThan(1);
      expect(r.pages[resumed].text, "body resumes above the note's end").toContain("W1999");
      expect(words(r)).toEqual(marks(2000));
    });

    it("adds trailing pages at the end of the document", async () => {
      const r = await pages(buildDocx(noted("Only line"), { footnotes: { "1": footnoteXml(marked(2000)) } }));
      expectClear(r);
      expect(r.pages.length).toBeGreaterThan(2);
      expect(r.pages.slice(1).every((pg) => pg.body === 0)).toBe(true);
      expect(words(r)).toEqual(marks(2000));
    });

    it("splits between paragraphs, and keeps a following note below the continuation", async () => {
      // The first line moves to page 2 only if it cannot start the note on page 1.
      const body = noted("First reference") + lines(3) + noted("Second reference", "2") + lines(60);
      const footnotes = { "1": footnoteXml("FIRST note.") + paras(60), "2": footnoteXml("SECOND note.") };
      const r = await pages(buildDocx(body, { footnotes }));
      expectClear(r);
      expect(r.pages[0].labels).toEqual(["1"]);
      expect(words(r)).toEqual(marks(60));
      const second = r.pages.findIndex((pg) => pg.text.includes("SECOND"));
      expect(second).toBeGreaterThan(0);
      expect(r.pages[second].separator).toBe("continuation");
      expect(r.pages[second].text.indexOf("SECOND")).toBeGreaterThan(r.pages[second].text.indexOf("W59"));
      expect(r.pages[second].labels).toEqual(["2"]);
    });

    it("splits two notes on one line that together exceed a page, in order", async () => {
      const body = `<w:p><w:r><w:t>Two notes</w:t></w:r>${footnoteRefRun("1")}${footnoteRefRun("2")}</w:p>` + lines(60);
      const footnotes = { "1": footnoteXml(marked(500)), "2": footnoteXml(marked(500, "X")) };
      const r = await pages(buildDocx(body, { footnotes }));
      expectClear(r);
      expect(r.pages[0].labels[0]).toBe("1");
      expect(words(r)).toEqual(marks(500));
      expect(words(r, "X")).toEqual(marks(500, "X"));
    });

    it("starts it on a later page's line, or moves the line when none of the note fits", async () => {
      for (const before of [20, 44, 45, 46, 47]) {
        const r = await pages(buildDocx(lines(before) + noted("Referencing line") + lines(30), { footnotes: { "1": footnoteXml(marked(900)) } }));
        expectClear(r);
        const first = r.pages.findIndex((pg) => pg.text);
        expect(r.pages[first].labels, `${before} lines before`).toEqual(["1"]);
        expect(words(r), `${before} lines before`).toEqual(marks(900));
        if (before === 20) expect(first).toBe(0);
      }
    });

    it("splits a note referenced in a table row", async () => {
      const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>${noted("Cell")}</w:tc></w:tr></w:tbl>`;
      const r = await pages(buildDocx(lines(10) + table + lines(60), { footnotes: { "1": footnoteXml(marked(900)) } }));
      expectClear(r);
      expect(r.pages[0].labels).toEqual(["1"]);
      expect(words(r)).toEqual(marks(900));
    });

    it("takes a kept-with-next line and its note along, once", async () => {
      const kept = `<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:t>Heading</w:t></w:r>${footnoteRefRun("1")}</w:p>`;
      const next = `<w:p><w:pPr><w:keepLines/></w:pPr><w:r><w:t xml:space="preserve">${text(3, 200)}</w:t></w:r></w:p>`;
      for (const before of [36, 38, 40, 42]) {
        const r = await pages(buildDocx(lines(before) + kept + next + lines(20), { footnotes: { "1": footnoteXml(marked(40)) } }));
        expectClear(r);
        expect(words(r), `${before} lines before`).toEqual(marks(40));
      }
    });

    it("keeps the rows that follow a long note inside the pages", async () => {
      const rows = Array.from({ length: 60 }, (_, i) => `<w:tr><w:tc>${line(`Row ${i}`)}</w:tc></w:tr>`).join("");
      const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>${rows}</w:tbl>`;
      const r = await pages(buildDocx(noted("Referencing line") + table + p("End"), { footnotes: { "1": footnoteXml(marked(2000)) } }));
      expectClear(r);
      expect(words(r)).toEqual(marks(2000));
    });

    it("falls back to the normal separator without a continuation separator", async () => {
      const pkg = OpcPackage.fromZip(buildDocx(noted("Only line"), { footnotes: { "1": footnoteXml(marked(900)) } }));
      pkg.setText("word/footnotes.xml", pkg.getText("word/footnotes.xml")!.replace(/<w:footnote w:type="continuationSeparator".*?<\/w:footnote>/, ""));
      const r = await pages(pkg.toZip());
      expectClear(r);
      expect(r.pages.length).toBeGreaterThan(1);
      expect(r.pages[1].separator).toBe("normal");
      expect(words(r)).toEqual(marks(900));
    });

    it("rewraps the rest on a page of another width", async () => {
      const margins = (side: number) => `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="${side}" w:bottom="1440" w:left="${side}" w:header="720" w:footer="720" w:gutter="0"/>`;
      // The referencing paragraph is its own section; the next one, narrower, starts page 2.
      const first = `<w:p><w:pPr><w:sectPr>${margins(1440)}</w:sectPr></w:pPr><w:r><w:t>Referencing line</w:t></w:r>${footnoteRefRun("1")}</w:p>`;
      const pkg = OpcPackage.fromZip(buildDocx(first + lines(60), { footnotes: { "1": footnoteXml(marked(900)) } }));
      const last = `<w:sectPr><w:type w:val="continuous"/>${margins(2880)}</w:sectPr></w:body>`;
      pkg.setText("word/document.xml", pkg.getText("word/document.xml")!.replace(/<w:sectPr>(?:(?!<\/w:sectPr>).)*<\/w:sectPr><\/w:body>/s, last));
      const r = await pages(pkg.toZip());
      expectClear(r);
      const widths = r.pages.filter((pg) => pg.text).map((pg) => Math.round(pg.width));
      expect(widths.length).toBeGreaterThan(1);
      expect(widths[1]).toBeLessThan(widths[0]);
      expect(words(r)).toEqual(marks(900));
    });

    /** A footnote of `n` one-line paragraphs, spaced like the body's lines. */
    const noteLines = (n: number, prefix = "W") =>
      `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/></w:pPr><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${prefix}0.</w:t></w:r></w:p>` +
      Array.from({ length: n - 1 }, (_, i) => line(`${prefix}${i + 1} applies.`)).join("");

    /**
     * Render `body` with a note that ends 1 to 3 lines short of filling its
     * second page, so that little room is left above it there.
     */
    async function nearlyFull(body: string) {
      const probe = await pages(buildDocx(body, { footnotes: { "1": noteLines(300) } }));
      const count = (i: number) => words({ ...probe, pages: [probe.pages[i]] }).length;
      const two = count(0) + count(1);
      for (const short of [1, 2, 3]) {
        const r = await pages(buildDocx(body, { footnotes: { "1": noteLines(two - short) } }));
        expectClear(r);
        expect(words(r), `${short} lines short`).toEqual(marks(two - short));
      }
    }

    it("counts a paragraph's space before when it moves above a continued note", async () => {
      const spaced = p("After the space", `<w:spacing w:before="720" w:after="0"/>`);
      await nearlyFull(noted("Referencing line") + spaced + lines(10));
    });

    it("counts repeated header rows when a row moves above a continued note", async () => {
      const row = (content: string, trPr: string) => `<w:tr><w:trPr>${trPr}</w:trPr><w:tc>${content}</w:tc></w:tr>`;
      const header = row(p("Header", `<w:spacing w:before="720" w:after="0"/>`), "<w:tblHeader/><w:cantSplit/>");
      const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>${header}${row(noted("Cell"), "<w:cantSplit/>")}${row(line("Next row"), "<w:cantSplit/>")}</w:tbl>`;
      await nearlyFull(table + lines(10));
    });

    it("does not pull a kept-with-next line whose long note continues", async () => {
      const kept = `<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:t>Heading</w:t></w:r>${footnoteRefRun("1")}</w:p>`;
      const next = `<w:p><w:pPr><w:keepLines/></w:pPr><w:r><w:t xml:space="preserve">${text(3, 200)}</w:t></w:r></w:p>`;
      for (const before of [5, 20, 36]) {
        const r = await pages(buildDocx(lines(before) + kept + next + lines(20), { footnotes: { "1": footnoteXml(marked(900)) } }));
        expectClear(r);
        expect(r.pages[0].labels, `${before} lines before`).toEqual(["1"]);
        expect(words(r), `${before} lines before`).toEqual(marks(900));
      }
    });

    it("measures tabs in a long note as they are drawn", async () => {
      const tabbed = Array.from({ length: 500 }, (_, i) => `W${i}</w:t><w:tab/><w:t xml:space="preserve">applies. `).join("");
      const r = await pages(buildDocx(noted("Referencing line") + lines(60), { footnotes: { "1": footnoteXml(tabbed) } }), true);
      expectClear(r);
      expect(words(r)).toEqual(marks(500));
    });

    it("justifies the last line kept of a paragraph whose style justifies it", async () => {
      const pkg = OpcPackage.fromZip(buildDocx(noted("Referencing line") + lines(60), { footnotes: { "1": footnoteXml(marked(900)) } }));
      pkg.setText("word/styles.xml", pkg.getText("word/styles.xml")!.replace(/(w:styleId="FootnoteText">.*?)<\/w:pPr>/s, `$1<w:jc w:val="both"/></w:pPr>`));
      await pages(pkg.toZip());
      const last = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".essman-note p")].map((x) => x.style.textAlignLast));
      expect(last[0]).toBe("justify");
      expect(last.at(-1)).toBe("");
    });

    it("splits notes of one line there when together they cannot fit a page", async () => {
      const c = (await pages(buildDocx(lines(150)))).pages[0].body;
      const both = `<w:p><w:r><w:t>Two notes</w:t></w:r>${footnoteRefRun("1")}${footnoteRefRun("2")}</w:p>`;
      const footnotes = { "1": noteLines(10), "2": noteLines(c - 5, "X") };
      const r = await pages(buildDocx(lines(10) + both + lines(30), { footnotes }));
      expectClear(r);
      expect(r.pages[0].labels).toEqual(["1", "2"]);
      expect(words(r)).toEqual(marks(10));
      expect(words(r, "X")).toEqual(marks(c - 5, "X"));
    });

    it("starts a note after a split row on the next page when no line of it fits below", async () => {
      const c = (await pages(buildDocx(lines(150)))).pages[0].body;
      for (let n = 2 * c - 5; n <= 2 * c; n++) {
        const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>${noted("Cell")}${lines(n)}</w:tc></w:tr></w:tbl>`;
        const r = await pages(buildDocx(table + lines(5), { footnotes: { "1": footnoteXml(marked(2000)) } }));
        expectClear(r);
        expect(words(r), `${n} lines`).toEqual(marks(2000));
      }
    });

    it("starts a note on the next page when a tall unsplittable row fills page 1", async () => {
      const tallRow = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="12700"/></w:trPr><w:tc>${noted("Tall row")}</w:tc></w:tr></w:tbl>`;
      const r = await pages(buildDocx(tallRow + lines(5), { footnotes: { "1": footnoteXml(marked(400)) } }));
      expectClear(r);
      expect(r.pages[0].text).toBe("");
      expect(r.pages[1].labels).toEqual(["1"]);
      expect(words(r)).toEqual(marks(400));
    });

    it("moves empty and kept-with-next paragraphs past a capped footnote page", async () => {
      const emptyKept = `<w:p><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="000000"/></w:pBdr></w:pPr></w:p>`;
      await nearlyFull(noted("Referencing line") + emptyKept + p("After empty", `<w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="exact"/>`) + lines(10));
    });

    it("moves a paragraph after a top-level bookmark off a nearly-full continuation page", async () => {
      const bm = `<w:bookmarkStart w:id="1" w:name="bm"/><w:bookmarkEnd w:id="1"/>`;
      await nearlyFull(noted("Referencing line") + bm + p("After bookmark", `<w:spacing w:before="720" w:after="0"/>`) + lines(10));
    });

    it("does not recurse when a kept-with-next paragraph at page top has a footnote and the next paragraph overflows", async () => {
      const kept = `<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:t>Top heading</w:t></w:r>${footnoteRefRun("1")}</w:p>`;
      const tallNext = `<w:p><w:pPr><w:keepLines/></w:pPr><w:r><w:t xml:space="preserve">${text(7, 250)}</w:t></w:r></w:p>`;
      // Footnote takes most of page 1 so tallNext cannot fit below kept + footnote.
      const r = await pages(buildDocx(kept + tallNext, { footnotes: { "1": noteLines(35) } }));
      expectClear(r);
      expect(r.pages.length).toBe(2);
      expect(r.pages[0].labels).toEqual(["1"]);
      expect(words(r)).toEqual(marks(35));
    });

    it("moves a keepLines paragraph whole off a continuation page that only fits one line", async () => {
      const kept = `<w:p><w:pPr><w:keepLines/></w:pPr><w:r><w:t xml:space="preserve">${text(7, 80)}</w:t></w:r></w:p>`;
      const body = noted("Referencing line") + kept;
      const probe = await pages(buildDocx(body, { footnotes: { "1": noteLines(300) } }));
      const count = (i: number) => words({ ...probe, pages: [probe.pages[i]] }).length;
      const two = count(0) + count(1);
      for (const short of [1, 2]) {
        const r = await pages(buildDocx(body, { footnotes: { "1": noteLines(two - short) } }));
        expectClear(r);
        expect(words(r), `${short} lines short`).toEqual(marks(two - short));
        expect(r.pages.length, `${short} lines short`).toBe(3);
        expect(r.pages[1].text, `${short} lines short`).not.toBe("");
        expect(r.pages[2].text, `${short} lines short`).toBe("");
        expect(r.pages[1].body, `${short} lines short: keepLines paragraph must not split on continuation page`).toBe(0);
        expect(r.pages[2].body, `${short} lines short`).toBeGreaterThanOrEqual(4);
      }
    });
  });

  describe("lays out endnotes after the text they end", () => {
    const line = (t: string) => p(t, `<w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/>`);
    const lines = (n: number, prefix = "Body") => Array.from({ length: n }, (_, i) => line(`${prefix} ${i}`)).join("");
    const noted = (t: string, id: string) => `<w:p><w:r><w:t>${t}</w:t></w:r>${endnoteRefRun(id)}</w:p>`;
    const marked = (n: number, prefix = "W") => Array.from({ length: n }, (_, i) => `${prefix}${i} applies.`).join(" ");
    const marks = (n: number, prefix = "W") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const margins = `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`;
    const SECT_END = `<w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr>`;
    /** A paragraph ending a section. */
    const sectionEnd = (t: string, id: string, extra = "") => `<w:p><w:pPr><w:sectPr>${margins}${extra}</w:sectPr></w:pPr><w:r><w:t>${t}</w:t></w:r>${endnoteRefRun(id)}</w:p>`;

    /** Each page's body text lines, endnotes and footnotes, relative to its paper. */
    async function pages(docx: Uint8Array) {
      return page.evaluate(async (b64) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
        (window as any).ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        const range = document.createRange();
        const walker = document.createTreeWalker(ed.view.dom, NodeFilter.SHOW_TEXT);
        const rects: { text: string; rect: DOMRect }[] = [];
        while (walker.nextNode()) {
          range.selectNodeContents(walker.currentNode);
          for (const rect of range.getClientRects()) if (rect.height > 0) rects.push({ text: walker.currentNode.textContent ?? "", rect });
        }
        const shown = [...document.querySelectorAll(".essman-frame")].map((f) => {
          const fr = f.getBoundingClientRect();
          const body = rects.filter((r) => r.rect.top >= fr.top && r.rect.bottom <= fr.bottom);
          const boxes = [...f.querySelectorAll(".essman-endnotes")].map((b) => b.getBoundingClientRect());
          const foot = f.querySelector(".essman-notes:not(.essman-endnotes)")?.getBoundingClientRect();
          const notes = [...f.querySelectorAll<HTMLElement>(".essman-endnotes .essman-note")];
          const sep = f.querySelector(".essman-endnotes .essman-note-sep");
          return {
            body: body.map((r) => ({ text: r.text, top: r.rect.top - fr.top, bottom: r.rect.bottom - fr.top })),
            boxes: boxes.map((b) => ({ top: b.top - fr.top, bottom: b.bottom - fr.top })),
            footTop: foot ? foot.top - fr.top : Infinity,
            marginTop: 96,
            marginBottom: fr.height - 96,
            text: notes.map((n) => n.textContent ?? "").join(" "),
            labels: notes.flatMap((n) => [...n.querySelectorAll<HTMLElement>(".essman-note-ref")].map((x) => x.dataset.note)),
            separator: !sep ? "none" : sep.classList.contains("essman-note-sep-cont") ? "continuation" : "normal",
          };
        });
        return { pages: shown, violations: E.inspect(ed).violations as string[] };
      }, Buffer.from(docx).toString("base64"));
    }
    type Shown = Awaited<ReturnType<typeof pages>>;
    /** Endnotes stay inside the margins, clear of the body's text and the footnotes. */
    function expectClear(r: Shown) {
      expect(r.violations).toEqual([]);
      for (const [i, pg] of r.pages.entries()) {
        for (const box of pg.boxes) {
          expect(box.top, `endnotes below the top margin on page ${i + 1}`).toBeGreaterThanOrEqual(pg.marginTop - 1);
          expect(box.bottom, `endnotes above the bottom margin on page ${i + 1}`).toBeLessThanOrEqual(pg.marginBottom + 1);
          expect(box.bottom, `endnotes above the footnotes on page ${i + 1}`).toBeLessThanOrEqual(pg.footTop + 1);
          for (const l of pg.body) expect(l.bottom <= box.top + 1 || l.top >= box.bottom - 1, `"${l.text}" clear of the endnotes on page ${i + 1}`).toBe(true);
        }
      }
    }
    const words = (r: Shown, prefix = "W") => r.pages.flatMap((pg) => pg.text.match(new RegExp(`\\b${prefix}\\d+`, "g")) ?? []);
    const pageWith = (r: Shown, text: string) => r.pages.findIndex((pg) => pg.text.includes(text));
    const lastNoted = (r: Shown) => r.pages.reduce((at, pg, i) => (pg.text ? i : at), -1);
    const bodyLine = (r: Shown, text: string) => {
      const found = r.pages.flatMap((pg, i) => pg.body.filter((l) => l.text === text).map((l) => ({ ...l, page: i })));
      expect(found.length, `body line "${text}"`).toBe(1);
      return found[0];
    };

    it("draws them after the last line of the document, numbered, under the separator", async () => {
      const body = noted("First", "1") + lines(60) + noted("Second", "2") + lines(5, "Last");
      const r = await pages(buildDocx(body, { endnotes: { "1": endnoteXml("ONE note."), "2": endnoteXml("TWO note.") } }));
      expectClear(r);
      expect(r.pages.length).toBe(2);
      expect(r.pages[0].boxes).toEqual([]);
      const last = r.pages[1];
      expect(last.text).toMatch(/ONE note\..*TWO note\./);
      expect(last.labels).toEqual(["i", "ii"]);
      expect(last.separator).toBe("normal");
      const end = bodyLine(r, "Last 4").bottom;
      expect(last.boxes[0].top).toBeGreaterThanOrEqual(end - 1);
      expect(last.boxes[0].top).toBeLessThan(end + 30);
    });

    it("continues long endnotes on further pages", async () => {
      const r = await pages(buildDocx(noted("Referencing line", "1") + lines(10), { endnotes: { "1": endnoteXml(marked(2000)) } }));
      expectClear(r);
      expect(r.pages.length).toBeGreaterThan(2);
      expect(r.pages[0].labels).toEqual(["i"]);
      expect(r.pages[0].separator).toBe("normal");
      for (const pg of r.pages.slice(1)) {
        expect(pg.separator).toBe("continuation");
        expect(pg.labels, "the number is not repeated").toEqual([]);
      }
      expect(words(r)).toEqual(marks(2000));
    });

    it("ends each section with its own, when a new page follows", async () => {
      const body = sectionEnd("Section one", "1") + noted("Section two", "2") + lines(5);
      const r = await pages(buildDocx(body, { endnotes: { "1": endnoteXml("ONE note."), "2": endnoteXml("TWO note.") }, settingsExtra: SECT_END }));
      expectClear(r);
      expect(r.pages.length).toBe(2);
      expect(r.pages[0].text).toContain("ONE note.");
      expect(r.pages[0].text).not.toContain("TWO");
      expect(r.pages[1].text).toContain("TWO note.");
      expect(bodyLine(r, "Section two").page).toBe(1);
    });

    it("starts the next section on a new page after endnotes that fill pages of their own", async () => {
      const body = sectionEnd("Section one", "1") + lines(5);
      const r = await pages(buildDocx(body, { endnotes: { "1": endnoteXml(marked(900)) }, settingsExtra: SECT_END }));
      expectClear(r);
      const last = lastNoted(r);
      expect(last).toBeGreaterThan(0);
      expect(bodyLine(r, "Body 0").page).toBe(last + 1);
      expect(words(r)).toEqual(marks(900));
    });

    it("moves a continuous section down below them", async () => {
      for (const [before, note] of [[3, 20], [3, 900], [38, 100]] as const) {
        const body = lines(before, "One") + sectionEnd("Section one", "1") + lines(40, "Two");
        const pkg = OpcPackage.fromZip(buildDocx(body, { endnotes: { "1": endnoteXml(marked(note)) }, settingsExtra: SECT_END }));
        pkg.setText("word/document.xml", pkg.getText("word/document.xml")!.replace(/<w:sectPr>((?:(?!<\/w:sectPr>).)*<\/w:sectPr><\/w:body>)/s, `<w:sectPr><w:type w:val="continuous"/>$1`));
        const r = await pages(pkg.toZip());
        expectClear(r);
        expect(words(r), `${before} lines, ${note} words`).toEqual(marks(note));
        const end = lastNoted(r);
        const next = bodyLine(r, "Two 0");
        expect(next.page).toBeGreaterThanOrEqual(end);
        if (next.page === end) expect(next.top).toBeGreaterThanOrEqual(r.pages[end].boxes[0].bottom - 1);
        if (note === 20) expect(next.page).toBe(0);
      }
    });

    it("carries a suppressed section's endnotes to the next section's end", async () => {
      const body = sectionEnd("Section one", "1", "<w:noEndnote/>") + noted("Section two", "2");
      const r = await pages(buildDocx(body, { endnotes: { "1": endnoteXml("ONE note."), "2": endnoteXml("TWO note.") }, settingsExtra: SECT_END }));
      expectClear(r);
      expect(r.pages[0].boxes).toEqual([]);
      expect(r.pages[1].text).toMatch(/ONE note\..*TWO note\./);
    });

    it("draws them above the last page's footnotes, or on the next page when those leave no room", async () => {
      const body = `<w:p><w:r><w:t>Both</w:t></w:r>${footnoteRefRun("1")}${endnoteRefRun("1")}</w:p>`;
      const endnotes = { "1": endnoteXml(marked(100)) };
      const short = await pages(buildDocx(body + lines(5), { footnotes: { "1": footnoteXml("FOOT note.") }, endnotes }));
      expectClear(short);
      expect(short.pages.length).toBe(1);
      expect(short.pages[0].footTop).toBeLessThan(Infinity);
      expect(words(short)).toEqual(marks(100));
      // The footnote and the text fill page 1 to within a line or two.
      const c = (await pages(buildDocx(lines(150)))).pages[0].body.length;
      const full = await pages(buildDocx(body + lines(c - 5), { footnotes: { "1": footnoteXml(marked(20, "F")) }, endnotes }));
      expectClear(full);
      expect(full.pages.length).toBe(2);
      expect(pageWith(full, "W99")).toBe(1);
      expect(words(full)).toEqual(marks(100));
    });

    it("follows a footnote that continues past the end of the text", async () => {
      const body = `<w:p><w:r><w:t>Both</w:t></w:r>${footnoteRefRun("1")}${endnoteRefRun("1")}</w:p>`;
      const r = await pages(buildDocx(body, { footnotes: { "1": footnoteXml(marked(900, "F")) }, endnotes: { "1": endnoteXml(marked(50)) } }));
      expectClear(r);
      expect(pageWith(r, "W0")).toBeGreaterThan(0);
      expect(words(r)).toEqual(marks(50));
    });

    it("falls back to the normal separator without a continuation separator", async () => {
      const pkg = OpcPackage.fromZip(buildDocx(noted("Only line", "1"), { endnotes: { "1": endnoteXml(marked(900)) } }));
      pkg.setText("word/endnotes.xml", pkg.getText("word/endnotes.xml")!.replace(/<w:endnote w:type="continuationSeparator".*?<\/w:endnote>/, ""));
      const r = await pages(pkg.toZip());
      expectClear(r);
      expect(r.pages.length).toBeGreaterThan(1);
      expect(r.pages[1].separator).toBe("normal");
      expect(words(r)).toEqual(marks(900));
    });
  });

  describe("keeps the space a footnote is drawn in, when sections differ in width", () => {
    const sect = (w: number, h: number, margin: number) =>
      `<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"${w > h ? ` w:orient="landscape"` : ""}/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>`;
    const LANDSCAPE = sect(15840, 12240, 720);
    const PORTRAIT = sect(12240, 15840, 1440);
    const NOTE = Array.from({ length: 80 }, (_, i) => `Note ${i} applies.`).join(" ");
    /** One-line paragraphs, so that the body fills the page right down to the notes. */
    const lines = Array.from({ length: 90 }, (_, i) => p(`Body line ${i}`, `<w:spacing w:before="0" w:after="0" w:line="276" w:lineRule="auto"/>`)).join("");
    const noted = `<w:p><w:r><w:t>Body with a note</w:t></w:r>${footnoteRefRun("1")}</w:p>`;

    /** A first section of `first` holding the note, then a last section of `last`. */
    async function measure(first: string, last: string) {
      const pkg = OpcPackage.fromZip(buildDocx(noted + lines + p("End of section", first) + p("Last section"), { footnotes: { "1": footnoteXml(NOTE) } }));
      pkg.setText("word/document.xml", pkg.getText("word/document.xml")!.replace(/<w:sectPr>(?:(?!<\/w:sectPr>).)*<\/w:sectPr><\/w:body>/s, `${last}</w:body>`));
      return page.evaluate(async (b64) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) });
        (window as any).ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        const frame = document.querySelector(".essman-frame")!.getBoundingClientRect();
        const box = document.querySelector(".essman-frame .essman-notes")!.getBoundingClientRect();
        const g = ed.pageGeometries()[0];
        const range = document.createRange();
        range.selectNodeContents(ed.view.dom);
        const rects = [...range.getClientRects()].filter((r) => r.height > 0 && r.height < 40 && r.top >= frame.top && r.top < frame.bottom);
        const bodyBottom = Math.max(...rects.map((r) => r.bottom));
        return {
          violations: E.inspect(ed).violations as string[],
          width: box.width * 0.75,
          column: g.widthPt - g.marginLeftPt - g.marginRightPt,
          drawn: box.height,
          kept: ed.frames.noteHeight("1", g) + ed.frames.separatorHeight(g),
          // The same note on the same editor, at the first and the last page's geometry.
          atFirst: ed.frames.noteHeight("1", g) as number,
          atLast: ed.frames.noteHeight("1", ed.pageGeometries().at(-1)) as number,
          gap: box.top - bodyBottom,
        };
      }, Buffer.from(pkg.toZip()).toString("base64"));
    }

    for (const [name, first, last] of [
      ["wider", LANDSCAPE, PORTRAIT],
      ["narrower", PORTRAIT, LANDSCAPE],
    ]) {
      it(`in a ${name} section than the last one`, async () => {
        const r = await measure(first, last);
        expect(r.violations).toEqual([]);
        expect(r.width).toBeCloseTo(r.column, 0);
        expect(Math.abs(r.kept - r.drawn), `kept ${r.kept}px, drawn ${r.drawn}px`).toBeLessThanOrEqual(1);
        expect(r.gap, "body text clears the note").toBeGreaterThanOrEqual(-1);
        // Less than two body lines are left unused above the note.
        expect(r.gap, "no spare room above the note").toBeLessThan(40);
        // Heights are cached per geometry: the narrower portrait page wraps more.
        const [portrait, landscape] = first === PORTRAIT ? [r.atFirst, r.atLast] : [r.atLast, r.atFirst];
        expect(portrait, `portrait ${portrait}px, landscape ${landscape}px`).toBeGreaterThan(landscape);
      });
    }

    it("and when every section is the same size", async () => {
      const r = await measure(PORTRAIT, PORTRAIT);
      expect(r.violations).toEqual([]);
      expect(Math.abs(r.kept - r.drawn)).toBeLessThanOrEqual(1);
      expect(r.gap).toBeGreaterThanOrEqual(-1);
      expect(r.gap).toBeLessThan(40);
    });
  });

  it("suppresses spacing between paragraphs of the same style with contextual spacing", async () => {
    const item = (t: string) => `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:spacing w:before="240" w:after="240"/><w:contextualSpacing/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;
    await render(page, p("Intro") + item("one") + item("two") + item("three") + p("After"));
    const gaps = await page.evaluate(() => {
      const ps = [...document.querySelectorAll(".ProseMirror > p")].map((x) => x.getBoundingClientRect());
      return ps.slice(1).map((b, i) => Math.round((b.top - ps[i].bottom) * 0.75));
    });
    // Between list items: none of the 12pt before/after; around the list: kept.
    expect(gaps[1]).toBe(0);
    expect(gaps[2]).toBe(0);
    const pads = await page.evaluate(() => [...document.querySelectorAll(".ProseMirror > p")].map((x) => [getComputedStyle(x).paddingTop, getComputedStyle(x).paddingBottom]));
    expect(pads[1]).toEqual(["16px", "0px"]);
    expect(pads[3]).toEqual(["0px", "16px"]);
  });

  describe("keeps a paragraph's own formatting through edits, as when reopened", () => {
    /** What the fault changes, for every paragraph of the editor on the page. */
    const paragraphs = () =>
      page.evaluate(async () => {
        const ed = (window as any).ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        return [...ed.view.dom.querySelectorAll(":scope > p")].map((x: any) => {
          const s = getComputedStyle(x);
          return { top: s.paddingTop, bottom: s.paddingBottom, size: s.fontSize, height: Math.round(x.getBoundingClientRect().height * 10) / 10 };
        });
      });
    /** The same, in a freshly opened copy of the exported document. */
    const reopened = async () => {
      await page.evaluate(() => {
        const E = (window as any).essman;
        const bytes = (window as any).ed.exportDocx();
        const m = document.getElementById("m")!;
        m.replaceChildren();
        (window as any).ed = new E.EssmanEditor(m, { document: E.importDocx(bytes) });
      });
      return paragraphs();
    };

    const spaced = (t: string) => p(t, `<w:pStyle w:val="ListParagraph"/><w:spacing w:before="480" w:after="480"/><w:contextualSpacing/>`);
    /** Give the first and the last paragraph a style, leaving the middle one as it is. */
    const styleNeighbours = (style: string) =>
      page.evaluate((style) => {
        const { view } = (window as any).ed;
        const { doc } = view.state;
        const tr = view.state.tr;
        for (const pos of [0, doc.child(0).nodeSize + doc.child(1).nodeSize]) {
          const node = doc.nodeAt(pos);
          const pPr = node.attrs.pPr.map((x: any) => (x.n === "w:pStyle" ? { n: x.n, a: { "w:val": style } } : x));
          tr.setNodeMarkup(pos, null, { ...node.attrs, pPr });
        }
        view.dispatch(tr);
      }, style);

    it("gives a paragraph its direct spacing back when its neighbours get another style, and takes it again", async () => {
      await render(page, spaced("one") + spaced("two") + spaced("three"));
      await styleNeighbours("Heading1");
      const apart = await paragraphs();
      const apartCopy = await reopened();
      expect([apartCopy[1].top, apartCopy[1].bottom]).toEqual(["32px", "32px"]);
      expect(apart).toEqual(apartCopy);

      await styleNeighbours("ListParagraph");
      const together = await paragraphs();
      const togetherCopy = await reopened();
      expect([togetherCopy[1].top, togetherCopy[1].bottom]).toEqual(["0px", "0px"]);
      expect(together).toEqual(togetherCopy);
    });

    /** An empty paragraph whose mark is 36pt. */
    const emptySized = `<w:p><w:pPr><w:rPr><w:sz w:val="72"/></w:rPr></w:pPr></w:p>`;
    /** Type a word into the empty paragraph, its run sized in half-points or not at all. */
    const type = (halfPoints?: string) =>
      page.evaluate((halfPoints) => {
        const { view } = (window as any).ed;
        const { schema } = view.state;
        const marks = halfPoints ? [schema.marks.run.create({ rPr: [{ n: "w:sz", a: { "w:val": halfPoints } }] })] : [];
        view.dispatch(view.state.tr.insert(1, schema.text("word", marks)));
      }, halfPoints);
    const erase = () =>
      page.evaluate(() => {
        const { view } = (window as any).ed;
        view.dispatch(view.state.tr.delete(1, view.state.doc.child(0).content.size + 1));
      });

    for (const [name, halfPoints, typedSize] of [
      ["text with a direct size", "24", "16px"],
      ["text without a size", undefined, undefined],
    ] as const) {
      it(`keeps an empty paragraph at its mark's size after ${name} is typed and deleted`, async () => {
        await render(page, emptySized + p("After"));
        const before = await paragraphs();
        expect(before[0].size).toBe("48px");

        await type(halfPoints);
        const typed = await paragraphs();
        const typedCopy = await reopened();
        if (typedSize) expect(typedCopy[0].size).toBe(typedSize);
        else expect(typedCopy[0].size).toBe(typedCopy[1].size); // the style's size
        expect(typed).toEqual(typedCopy);

        // The copy opened with text, so start again from the empty paragraph.
        await render(page, emptySized + p("After"));
        await type(halfPoints);
        await paragraphs();
        await erase();
        const erased = await paragraphs();
        expect(erased).toEqual(before);
        expect(erased).toEqual(await reopened());
      });
    }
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
    // The no-shrink rule must reach the browser's print dialog too (R6).
    expect(html).toContain("overflow-x:hidden");
    expect((html.match(/class="essman-frame"/g) ?? []).length).toBeGreaterThan(1);
    expect((page as Page & { errors: string[] }).errors).toEqual([]);
  });
});

describe.skipIf(!chromium)("section geometry of pictures and new objects (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** A landscape section with 36pt margins; buildDocx's final section is portrait Letter with 72pt ones. */
  const LANDSCAPE = `<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>`;
  const r = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  const para = (runs: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${runs}</w:p>`;
  const PAGE_BREAK = `<w:r><w:br w:type="page"/></w:r>`;
  const emu = (pt: number) => `<wp:posOffset>${pt * 12700}</wp:posOffset>`;
  const align = (a: string) => `<wp:align>${a}</wp:align>`;
  const front = (o: Parameters<typeof anchorRun>[0]) => anchorRun({ wrap: "<wp:wrapNone/>", sizePt: 50, ...o });
  /** Check 1's pictures, each in its own paragraph. */
  const across = () => [
    front({ hFrom: "page", h: emu(20) }),
    front({ hFrom: "page", h: align("right") }),
    front({ hFrom: "margin", h: align("right") }),
    front({ hFrom: "column", h: align("right") }),
  ].map((a) => para(a + r("Across")) + para(r("gap")) + para(r("gap")) + para(r("gap"))).join("");
  /** Check 4's pictures: 20pt from the page's top, at the bottom of the page, at the bottom of the margin. */
  const down = () =>
    front({ hFrom: "page", h: emu(20), vFrom: "page", v: emu(20) }) +
    front({ hFrom: "page", h: emu(100), vFrom: "page", v: align("bottom") }) +
    front({ hFrom: "page", h: emu(180), vFrom: "margin", v: align("bottom") });

  interface Pic { page: number; left: number; right: number; top: number; bottom: number }

  async function open(docx: Uint8Array, opts: Record<string, string> = {}): Promise<void> {
    await page.evaluate(
      async ({ b64, opts }) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const ed = new E.EssmanEditor(m, { document: E.importDocx(bytes), ...opts });
        (window as any).ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
      },
      { b64: Buffer.from(docx).toString("base64"), opts },
    );
  }

  /** The body's floating pictures in document order: their page, and distances (pt) from the paper's edges, in an editor scaled by `scale`. */
  const pictures = (scale = 1): Promise<Pic[]> =>
    page.evaluate((scale) => {
      const pt = 0.75 / scale;
      const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
      return [...document.querySelectorAll(".essman-page > .ProseMirror .essman-anchor")].map((el) => {
        const b = el.getBoundingClientRect();
        const mid = b.top + b.height / 2;
        const k = frames.findIndex((f) => mid >= f.top && mid <= f.bottom);
        const f = frames[k];
        return { page: k, left: (b.left - f.left) * pt, right: (f.right - b.right) * pt, top: (b.top - f.top) * pt, bottom: (f.bottom - b.bottom) * pt };
      });
    }, scale);

  /** The page each paragraph text starting with `mark` is drawn on. */
  const pagesOf = (mark: string): Promise<number[]> =>
    page.evaluate((mark) => {
      const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
      const walker = document.createTreeWalker(document.querySelector(".essman-page > .ProseMirror")!, NodeFilter.SHOW_TEXT);
      const out: number[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (let i = n.textContent!.indexOf(mark); i >= 0; i = n.textContent!.indexOf(mark, i + 1)) {
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + mark.length);
          const b = range.getBoundingClientRect();
          out.push(frames.findIndex((f) => b.top >= f.top - 1 && b.bottom <= f.bottom + 1));
        }
      }
      return out;
    }, mark);

  const near = (actual: number, expected: number, what: string) => expect(Math.abs(actual - expected), `${what}: ${actual.toFixed(2)}, expected ${expected}`).toBeLessThanOrEqual(1);
  const expectAcross = (pics: Pic[], margin: number, what: string) => {
    near(pics[0].left, 20, `${what}, 20pt from the page's left`);
    near(pics[1].right, 0, `${what}, right of the page`);
    near(pics[2].right, margin, `${what}, right of the margin`);
    near(pics[3].right, margin, `${what}, right of the column`);
  };

  it("places a picture without wrapping horizontally on its own section's page", async () => {
    await open(buildDocx(across() + para(r("End"), LANDSCAPE) + across()));
    const pics = await pictures();
    expect(pics.length).toBe(8);
    expectAcross(pics.slice(0, 4), 36, "landscape");
    expectAcross(pics.slice(4), 72, "portrait");
  });

  it("places the column's pictures by their section in web layout", async () => {
    await open(buildDocx(across() + para(r("End"), LANDSCAPE) + across()), { layout: "web" });
    // Distance from each picture's right edge to its paragraph's right edge (its text column).
    const right = await page.evaluate(() =>
      [...document.querySelectorAll(".essman-anchor")].map((a) => (a.closest("p")!.getBoundingClientRect().right - a.getBoundingClientRect().right) * 0.75));
    near(right[3], 0, "right of the column, landscape");
    near(right[7], 0, "right of the column, portrait");
  });

  it("wraps text around a picture at its own section's margins", async () => {
    const square = (h: string) => para(anchorRun({ hFrom: "margin", h, sizePt: 50 }) + r(text(1, 60)));
    const both = square(align("right")) + square(align("center"));
    await open(buildDocx(both + para(r("End"), LANDSCAPE) + both));
    const pics = await pictures();
    near(pics[0].right, 36, "right-aligned, landscape");
    near(pics[1].left, (792 - 50) / 2, "centred, landscape");
    near(pics[2].right, 72, "right-aligned, portrait");
    near(pics[3].left, (612 - 50) / 2, "centred, portrait");
  });

  it("moves pictures at once when a section break is added or removed, as when reopened", async () => {
    const before = para(front({ hFrom: "page", h: align("right") }) + r("Across")) + para(anchorRun({ hFrom: "margin", h: align("center"), sizePt: 50 }) + r(text(2, 40)));
    const after = para(front({ hFrom: "margin", h: align("right") }) + r("After"));
    const two = buildDocx(before + para(r("End"), LANDSCAPE) + after);
    const one = buildDocx(before + para(r("End")) + after);
    const places = async () => (await pictures()).map((p) => [p.page, Math.round(p.left), Math.round(p.right)]);
    await open(two);
    const reopenedTwo = await places();
    await open(one);
    const reopenedOne = await places();
    expect(reopenedOne).not.toEqual(reopenedTwo);

    await open(two);
    /** Add or remove the break on the paragraph "End". */
    const setBreak = (on: boolean) =>
      page.evaluate(async (on) => {
        const ed = (window as any).ed;
        const { state } = ed.view;
        let at = -1;
        state.doc.forEach((n: any, pos: number) => { if (n.textContent === "End") at = pos; });
        const node = state.doc.nodeAt(at);
        const saved = ((window as any).sectPr ??= node.attrs.pPr.find((e: any) => e.n === "w:sectPr"));
        const pPr = node.attrs.pPr?.filter((e: any) => e.n !== "w:sectPr") ?? [];
        ed.view.dispatch(state.tr.setNodeMarkup(at, undefined, { ...node.attrs, pPr: on ? [...pPr, saved] : pPr }));
        await ed.layoutSettled();
        await ed.layoutSettled();
      }, on);
    await page.evaluate(() => delete (window as any).sectPr);
    await setBreak(false);
    expect(await places()).toEqual(reopenedOne);
    await setBreak(true);
    expect(await places()).toEqual(reopenedTwo);
    near((await pictures())[0].right, 0, "right of the landscape page, with the break back");
  });

  /** Check 4's assertions for the three pictures of one `down()`. */
  const expectDown = (pics: Pic[], on: number, marginBottom: number, what: string) => {
    for (const p of pics) expect(p.page, `${what}: page`).toBe(on);
    near(pics[0].top, 20, `${what}, 20pt from the page's top`);
    near(pics[1].bottom, 0, `${what}, bottom of the page`);
    near(pics[2].bottom, marginBottom, `${what}, bottom of the margin`);
  };
  /** A paragraph long enough to continue on the next page, its pictures near its end. */
  const continued = () => para(r(text(5, 1200)) + down() + r("MARK continued " + text(6, 20)));

  for (const sections of [1, 2]) {
    it(`places a picture without wrapping vertically on its page (${sections} section${sections > 1 ? "s" : ""})`, async () => {
      const part = () =>
        para(down() + r("MARK plain")) +
        para(r(text(3, 30))) +
        para(r("Before the break") + PAGE_BREAK + down() + r("MARK broken")) +
        fill(1) +
        continued();
      const body = sections === 1 ? part() : part() + para(r("End"), LANDSCAPE) + part();
      await open(buildDocx(body));
      const pics = await pictures();
      const on = await pagesOf("MARK");
      const starts = await pagesOf("Before the break");
      expect(pics.length).toBe(9 * sections);
      expect(on.length).toBe(3 * sections);
      const margins = sections === 1 ? [72] : [36, 72];
      margins.forEach((margin, s) => {
        expect(on[3 * s + 1], "the break moves the pictures on").toBe(starts[s] + 1);
        ["plain", "after a page break", "continued"].forEach((what, i) => {
          expectDown(pics.slice(9 * s + 3 * i, 9 * s + 3 * i + 3), on[3 * s + i], margin, `section ${s + 1}, ${what}`);
        });
      });
      // The moved pictures do not move the page breaks: the text alone breaks in the same places.
      const breaks = () => page.evaluate(() => {
        const top = document.querySelector(".essman-frame")!.getBoundingClientRect().top;
        return [...document.querySelectorAll(".essman-spacer")].map((s) => [Math.round(s.getBoundingClientRect().top - top), Math.round(s.getBoundingClientRect().height)]);
      });
      const withPictures = await breaks();
      await open(buildDocx(body.replaceAll(down(), "")));
      expect(withPictures).toEqual(await breaks());
    });
  }

  it("takes no blank page for a picture without wrapping between a page break and its text", async () => {
    // 100pt down, the picture is well away from the text it follows the break with.
    const broken = (k: number) => para(PAGE_BREAK + front({ h: emu(200), v: emu(100) }) + r(`MARK ${k}`));
    await open(buildDocx(para(r("Start")) + [1, 2, 3, 4].map(broken).join("")));
    expect(await page.evaluate(() => (window as any).ed.pageCount)).toBe(5);
    expect(await pagesOf("MARK")).toEqual([1, 2, 3, 4]);
  });

  for (const [what, picture] of [["an inline picture", inlineRun(50)], ["a picture without wrapping", front({ h: emu(200) })]] as const) {
    it(`drags ${what} to another paragraph once it is selected`, async () => {
      const gaps = para(r("gap")).repeat(5);
      await open(buildDocx(para(picture + r("Source")) + gaps + para(r("Target paragraph"))));
      /** The index of the paragraph holding the picture. */
      const holder = () =>
        page.evaluate(() => {
          let at = -1;
          (window as any).ed.view.state.doc.forEach((n: any, _pos: number, i: number) => n.descendants((c: any) => { if (c.type.name === "opaque_inline") at = i; }));
          return at;
        });
      const selected = () =>
        page.evaluate(() => ({
          outlined: document.querySelectorAll(".essman-page > .ProseMirror .ProseMirror-selectednode").length,
          draggable: document.querySelector<HTMLElement>(".essman-page > .ProseMirror .essman-picture")!.draggable,
        }));
      expect(await holder()).toBe(0);
      const from = (await page.locator(".essman-page > .ProseMirror .essman-picture img").boundingBox())!;
      const to = (await page.locator(".essman-page > .ProseMirror p", { hasText: "Target" }).boundingBox())!;
      const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
      await page.mouse.click(x, y);
      expect((await selected()).outlined).toBe(1);
      // Not a double click.
      await page.waitForTimeout(600);
      // A second click leaves it selected.
      await page.mouse.click(x, y);
      expect((await selected()).outlined).toBe(1);
      await page.waitForTimeout(600);
      await page.mouse.down();
      await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 10 });
      await page.mouse.up();
      expect(await holder()).toBe(6);
      // Deselected, the picture is neither outlined nor draggable.
      await page.mouse.click(to.x + to.width - 5, to.y + to.height / 2);
      expect(await selected()).toEqual({ outlined: 0, draggable: false });
    });
  }

  it("places a picture that follows a paragraph's break over pages of notes", async () => {
    const note = Array.from({ length: 2000 }, (_, i) => `W${i} applies.`).join(" ");
    const picture = front({ hFrom: "page", h: emu(20), vFrom: "page", v: emu(20) });
    await open(buildDocx(para(r("Ref") + footnoteRefRun("1") + r(` ${text(5, 120)} `) + picture + r("MARK")), { footnotes: { "1": footnoteXml(note) } }));
    const [at] = await pagesOf("MARK");
    expect(at).toBeGreaterThan(1);
    expect((await pictures())[0].page).toBe(at);
  });

  it("places a picture after a page break on an exactly full page", async () => {
    // 648pt of body (Letter, 1in margins) holds exactly 27 lines of 24pt.
    const line = `<w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="exact"/>`;
    const body = Array.from({ length: 26 }, (_, i) => para(r(`Line ${i}`), line)).join("") + para(r("Last") + PAGE_BREAK + down() + r("MARK full"), line);
    await open(buildDocx(body));
    const pics = await pictures();
    expectDown(pics, (await pagesOf("MARK"))[0], 72, "full page");
    expect((await pagesOf("MARK"))[0]).toBe(1);
  });

  /** Font sizes (pt); a line of most of them is not a whole number of pixels high. */
  const SIZES = [9, 10, 10.5, 11, 12, 14];
  const sized = (size: number, t: string) => `<w:r><w:rPr><w:sz w:val="${size * 2}"/></w:rPr><w:t>${t}</w:t></w:r>`;
  const pageBottom = () => front({ hFrom: "page", h: emu(100), vFrom: "page", v: align("bottom") });
  /** A page for each size: a one-line paragraph low on it, with a picture 20pt from the page's top and one at its bottom. */
  const lowLines = () =>
    SIZES.map((s, i) =>
      para(r("Top"), `${i ? "<w:pageBreakBefore/>" : ""}<w:spacing w:before="0" w:after="9200"/>`) +
      para(front({ hFrom: "page", h: emu(20), vFrom: "page", v: emu(20) }) + pageBottom() + sized(s, `MARK ${s}`))).join("");
  const expectLowLines = async (scale = 1) => {
    const pics = await pictures(scale);
    expect(pics.map((p) => p.page)).toEqual(SIZES.flatMap((_, i) => [i, i]));
    expect(await pagesOf("MARK")).toEqual(SIZES.map((_, i) => i));
    SIZES.forEach((s, i) => {
      near(pics[2 * i].top, 20, `${s}pt line, 20pt from the page's top`);
      near(pics[2 * i + 1].bottom, 0, `${s}pt line, bottom of the page`);
    });
  };
  /** Run `body` with the editor inside an element scaled by `scale`. */
  const scaled = async (scale: number, body: () => Promise<void>) => {
    const set = (css: string) => page.evaluate((css) => { document.getElementById("m")!.style.cssText = css; }, css);
    const before = await page.evaluate(() => document.getElementById("m")!.style.cssText);
    await set(`${before};transform:scale(${scale});transform-origin:0 0`);
    try {
      await body();
    } finally {
      await set(before);
    }
  };

  it("places pictures exactly from a one-line paragraph low on the page, at any font size", async () => {
    await open(buildDocx(lowLines()));
    await expectLowLines();
  });

  it("places pictures exactly inside a scaled element", async () => {
    await scaled(0.6, async () => {
      await open(buildDocx(lowLines()));
      await expectLowLines(0.6);
    });
  });

  /** Distance (pt) from the bottom of page k's paper to the bottom of its footer's picture, drawn or while edited. */
  const footerPicture = (k: number, editing: boolean, scale = 1) =>
    page.evaluate(async ({ k, editing, scale }) => {
      const ed = (window as any).ed;
      if (editing) {
        ed.editHeaderFooter("footer", k);
        await ed.layoutSettled();
      }
      const frame = document.querySelectorAll(".essman-frame")[k];
      const el = (editing ? document.querySelector(".essman-hf-editing") : frame)!.querySelector(".essman-anchor")!;
      return ((frame.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom) * 0.75) / scale;
    }, { k, editing, scale });
  const twoPages = para(r("One")) + para(r("Two"), "<w:pageBreakBefore/>");

  for (const editing of [false, true]) {
    it(`places a footer picture at the page's bottom ${editing ? "while the footer is edited" : "where it is drawn"}`, async () => {
      for (const s of SIZES) {
        await open(buildDocx(twoPages, { footer: para(pageBottom() + sized(s, "Footer")) }));
        for (const k of [0, 1]) near(await footerPicture(k, editing), 0, `${s}pt footer, page ${k + 1}`);
      }
    });
  }

  it("places a later page's footer picture inside a scaled element", async () => {
    await scaled(0.6, async () => {
      await open(buildDocx(twoPages, { footer: para(pageBottom() + sized(11, "Footer")) }));
      near(await footerPicture(1, false, 0.6), 0, "drawn");
      near(await footerPicture(1, true, 0.6), 0, "edited");
    });
  });

  /** Where each paragraph's text begins and ends, its picture, and its drawn border box, in pt from the paper's left edge. */
  const inks = (where: string) =>
    page.evaluate((where) => {
      const pt = 0.75;
      return [...document.querySelectorAll<HTMLElement>(`${where} p`)].map((el) => {
        const paper = document.querySelector(".essman-frame")!.getBoundingClientRect();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const lines: DOMRect[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(n);
          lines.push(...range.getClientRects());
        }
        const pic = el.querySelector(".essman-anchor")?.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const cs = getComputedStyle(el, "::after");
        const px = (v: string) => parseFloat(v) || 0;
        const inner = { left: box.left, right: box.right };
        return {
          left: (Math.min(...lines.map((r) => r.left)) - paper.left) * pt,
          right: (Math.max(...lines.map((r) => r.right)) - paper.left) * pt,
          height: box.height * pt,
          pic: pic ? { left: (pic.left - paper.left) * pt, top: (pic.top - box.top) * pt } : null,
          border: cs.content === "none" ? null : { left: (inner.left + px(cs.left) - paper.left) * pt, right: (inner.right - px(cs.right) - paper.left) * pt, leftWidth: px(cs.borderLeftWidth) * pt },
        };
      });
    }, where);

  describe("draws a paragraph's side borders outside its text", () => {
    const side = (name: string, space = 4) => `<w:${name} w:val="single" w:sz="48" w:space="${space}" w:color="FF0000"/>`;
    const LONG = text(3, 60);
    const pic = (wrap = "<wp:wrapNone/>", hFrom = "page") => anchorRun({ wrap, sizePt: 30, hFrom, h: emu(20), vFrom: "paragraph", v: emu(3) });
    const SQUARE = `<wp:wrapSquare wrapText="bothSides"/>`;
    const near = (actual: number, expected: number, what: string) => expect(Math.abs(actual - expected), `${what}: ${actual.toFixed(2)}, expected ${expected.toFixed(2)}`).toBeLessThanOrEqual(0.5);
    const IND = `<w:ind w:left="720" w:right="360" w:hanging="360"/>`;
    /** Per case: the borders, and the paragraph's own indents. */
    const cases: [string, string, string][] = [
      ["left", side("left"), ""],
      ["right", side("right"), ""],
      ["both", side("left") + side("right"), ""],
      ["both, indented", side("left", 7) + side("right", 9), IND],
    ];
    const cell = (xml: string) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${xml}</w:tc></w:tr></w:tbl>`;
    const places: [string, string, (xml: string) => Uint8Array][] = [
      ["the body", ".essman-page > .ProseMirror", (xml) => buildDocx(xml)],
      ["a header", ".essman-frame .essman-header", (xml) => buildDocx(para(r("Start")), { header: xml })],
      ["a table cell", ".essman-page > .ProseMirror td", (xml) => buildDocx(cell(xml) + para(r("End")))],
    ];
    for (const [place, where, build] of places) {
      it(`in ${place}`, async () => {
        for (const [name, borders, ind] of cases) {
          await open(build([`<w:pBdr>${borders}</w:pBdr>`, ""].map((b) =>
            para(pic() + r(LONG), b + ind) + para(pic(SQUARE, "column") + r(LONG), b + ind)).join("")));
          const all = await inks(where);
          for (const wrapped of [0, 1]) {
            const [has, plain] = [all[wrapped], all[2 + wrapped]];
            near(has.left, plain.left, `${name}: left edge of the text`);
            near(has.right, plain.right, `${name}: right edge of the text`);
            near(has.height, plain.height, `${name}: height`);
            near(has.pic!.left, plain.pic!.left, `${name}: picture from the left`);
            near(has.pic!.top, plain.pic!.top, `${name}: picture from the top`);
            expect(plain.border).toBeNull();
            // The border's inner edge is at w:space from the text, whose first line hangs.
            if (!wrapped && borders.includes("w:left")) near(has.left - has.border!.left, (ind ? 7 : 4) + 6, `${name}: border left of the text`);
          }
        }
      });
    }

    it("a picture at its paragraph's top is there with a top border too", async () => {
      await open(buildDocx(para(pic() + r("Top0"), `<w:pBdr>${side("top")}</w:pBdr>`) + para(pic() + r("Top1"))));
      const [has, plain] = await inks(".essman-page > .ProseMirror");
      near(has.pic!.top, plain.pic!.top, "picture from the paragraph's top");
      near(has.height, plain.height + 6, "the border still has its room above the text");
    });

    it("around a shaded paragraph without a gap, and with borders from its style", async () => {
      const box = `<w:pBdr>${["top", "left", "bottom", "right"].map((s) => side(s)).join("")}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="00FF00"/>`;
      const styles = `<w:style w:type="paragraph" w:styleId="Boxed"><w:name w:val="Boxed"/><w:pPr>${box}</w:pPr></w:style>`;
      const pkg = OpcPackage.fromZip(buildDocx(para(r("Gap")) + para(r("Direct"), box) + para(r("Gap")) + para(r("Styled"), `<w:pStyle w:val="Boxed"/><w:ind w:left="720"/>`) + para(r("Gap"))));
      pkg.setText("word/styles.xml", pkg.getText("word/styles.xml")!.replace("</w:styles>", `${styles}</w:styles>`));
      await open(pkg.toZip());
      const shot = await page.screenshot({ fullPage: true });
      const colours = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0);
        return ["Direct", "Styled"].map((mark) => {
          const el = [...document.querySelectorAll<HTMLElement>(".essman-page > .ProseMirror p")].find((q) => q.textContent === mark)!;
          const b = el.getBoundingClientRect();
          const y = b.top + b.height / 2 + scrollY;
          const indent = parseFloat(getComputedStyle(el).paddingLeft);
          // Left of the text: the shading reaches the border at 4pt, the border is 6pt wide, and nothing is beyond.
          return [2, 4 + 3, 4 + 6 + 3].map((pt) => [...g.getImageData(Math.round(b.left + scrollX + indent - pt / 0.75), Math.round(y), 1, 1).data.slice(0, 3)].join());
        });
      }, shot.toString("base64"));
      for (const c of colours) expect(c).toEqual(["0,255,0", "255,0,0", "255,255,255"]);
    });
  });

  describe("draws borders and shading as the document's styles and paragraphs combine", () => {
    const B = (name: string, val = "single") => `<w:${name} w:val="${val}" w:sz="48" w:space="4" w:color="FF0000"/>`;
    const STYLES =
      `<w:style w:type="paragraph" w:styleId="RunShade"><w:name w:val="RunShade"/><w:rPr><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="RunMark"><w:name w:val="RunMark"/><w:rPr><w:highlight w:val="cyan"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="RunBox"><w:name w:val="RunBox"/><w:rPr><w:bdr w:val="single" w:sz="48" w:space="0" w:color="0000FF"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="LeftBar"><w:name w:val="LeftBar"/><w:pPr><w:pBdr>${B("left")}</w:pBdr></w:pPr></w:style>`;
    const openStyled = async (body: string) => {
      const pkg = OpcPackage.fromZip(buildDocx(body));
      pkg.setText("word/styles.xml", pkg.getText("word/styles.xml")!.replace("</w:styles>", `${STYLES}</w:styles>`));
      await open(pkg.toZip());
    };
    /** The drawn colour in the middle of paragraph `i`'s height, `x` px from its box's left edge. */
    const colours = async (at: [i: number, x: number, y?: number][]) => {
      const shot = await page.screenshot({ fullPage: true });
      return page.evaluate(async ({ b64, at }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0);
        const paras = document.querySelectorAll(".essman-page > .ProseMirror p");
        return at.map(([i, x, y = 0]) => {
          const b = paras[i].getBoundingClientRect();
          return [...g.getImageData(Math.round(b.left + scrollX + x), Math.round(b.top + scrollY + b.height / 2 + y), 1, 1).data.slice(0, 3)].join();
        });
      }, { b64: shot.toString("base64"), at });
    };
    const styled = (id: string, pPr = "") => para(r("Text"), `<w:pStyle w:val="${id}"/>${pPr}`);

    it("from a style's run properties", async () => {
      await openStyled(styled("RunShade") + styled("RunMark") + styled("RunBox"));
      expect(await colours([[0, 300], [1, 300], [2, -4]])).toEqual(["255,255,0", "0,255,255", "0,0,255"]);
    });

    it("a paragraph's own none over its style's border", async () => {
      await openStyled(styled("LeftBar") + styled("LeftBar", `<w:pBdr>${B("left", "none")}</w:pBdr>`));
      // 4pt of space, then the 6pt border.
      expect(await colours([[0, -9], [1, -9]])).toEqual(["255,0,0", "255,255,255"]);
    });

    it("at the text with a negative indent", async () => {
      await openStyled(para(r("Text"), `<w:pBdr>${B("left")}</w:pBdr><w:ind w:left="-360"/>`));
      expect(await colours([[0, -9]])).toEqual(["255,0,0"]);
    });

    for (const space of [10, 31]) it(`whole in a table with a row that is split over pages, and not between them, ${space}pt from the text`, async () => {
      const boxed = para(r(text(1, 60)), `<w:pBdr><w:left w:val="single" w:sz="48" w:space="${space}" w:color="FF0000"/></w:pBdr>`);
      await openStyled(`<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${boxed.repeat(30)}</w:tc></w:tr></w:tbl>` + para(r("End")));
      expect(await page.evaluate(() => getComputedStyle(document.querySelector("table.essman-table")!).clipPath)).toContain("polygon(");
      // The space, then the 6pt border, which reaches out of the table.
      const x = -(space + 3) / 0.75;
      expect(await colours([[1, x]])).toEqual(["255,0,0"]);
      const between = await page.evaluate(() => {
        const [a, b] = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        const p = document.querySelectorAll(".essman-page > .ProseMirror p")[1]!.getBoundingClientRect();
        // In the first page's bottom margin, in the gap, and in the next page's top margin.
        return [a!.bottom - 30, (a!.bottom + b!.top) / 2, b!.top + 30].map((y) => y - p.top - p.height / 2);
      });
      const seen = await colours(between.map((y) => [1, x, y]));
      for (const c of seen) expect(c).not.toBe("255,0,0");
    });

    it("beside the bar of a tracked change, not over it", async () => {
      await openStyled(styled("LeftBar"));
      const at = await page.evaluate(() => {
        const el = document.querySelector(".essman-page > .ProseMirror p")!;
        el.classList.add("essman-has-change");
        const left = (which: string) => parseFloat(getComputedStyle(el, which).left);
        return { bar: left("::before") + 2, border: left("::after") };
      });
      expect(at.bar).toBeLessThan(at.border);
    });
  });

  describe("does not count a paragraph's top border in its pictures' place on the page", () => {
    /** Distance (pt) from the top of its paper to the picture in `where`, and its paragraph's top border (px). */
    const fromTop = (where: string, scale = 1) =>
      page.evaluate(({ where, scale }) => {
        const el = document.querySelector(`${where} .essman-anchor`)!;
        const frame = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect()).filter((f) => f.top <= el.getBoundingClientRect().top).at(-1)!;
        return { top: ((el.getBoundingClientRect().top - frame.top) * 0.75) / scale, border: parseFloat(getComputedStyle(el.closest("p")!).borderTopWidth) };
      }, { where, scale });
    const BODY = ".essman-page > .ProseMirror";
    const BORDER = `<w:pBdr><w:top w:val="single" w:sz="48" w:space="0" w:color="000000"/></w:pBdr>`;
    const bordered = (pPr: string) => para(front({ hFrom: "page", h: emu(20), vFrom: "page", v: emu(20) }) + r("Bordered"), pPr);
    /** Closer than near(): the line of a page break before is only 0.75pt. */
    const expectTop = async (where: string, border: number, scale = 1) => {
      const at = await fromTop(where, scale);
      expect(at.border, "the paragraph's top border").toBe(border);
      expect(Math.abs(at.top - 20), `${at.top.toFixed(2)}pt from the page's top, expected 20`).toBeLessThanOrEqual(0.3);
    };

    for (const [what, pPr, border] of [["a 6pt border", BORDER, 8], ["the line of a page break before", "<w:pageBreakBefore/>", 1]] as const) {
      it(`${what}, in the body`, async () => {
        await open(buildDocx(para(r("Start")) + bordered(pPr)));
        await expectTop(BODY, border);
      });
      it(`${what}, in a header`, async () => {
        await open(buildDocx(para(r("Start")), { header: bordered(pPr) }));
        await expectTop(".essman-frame .essman-header", border);
      });
    }

    it("a 6pt border, in the body inside a scaled element", async () => {
      await scaled(0.6, async () => {
        await open(buildDocx(para(r("Start")) + bordered(BORDER)));
        await expectTop(BODY, 8, 0.6);
      });
    });
  });

  describe("leaves pictures in table cells at their paragraph", () => {
    const cell = (xml: string) => `<w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${xml}</w:tc>`;
    const row = (xml: string, trPr = "") => `<w:tr>${trPr && `<w:trPr>${trPr}</w:trPr>`}${cell(xml)}</w:tr>`;
    const table = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>${rows}</w:tbl>`;
    const lines = (n: number) => Array.from({ length: n }, (_, i) => para(r(text(i, 40)))).join("");
    /** The page and the distance (pt) below its paragraph's top of each picture in a cell, and whether it is in a repeated header row. */
    const inCells = () =>
      page.evaluate(() => {
        const frames = [...document.querySelectorAll(".essman-frame")].map((f) => f.getBoundingClientRect());
        return [...document.querySelectorAll(".essman-page > .ProseMirror td .essman-anchor")].map((el) => {
          const top = el.getBoundingClientRect().top;
          return {
            page: frames.findIndex((f) => top >= f.top && top <= f.bottom),
            below: (top - el.closest("p")!.getBoundingClientRect().top) * 0.75,
            copy: !!el.closest(".essman-repeat-header"),
          };
        });
      });

    it("in an ordinary row", async () => {
      await open(buildDocx(lines(3) + table(row(para(down() + r("Ordinary")))) + para(r("End"))));
      const ordinary = await inCells();
      expect(ordinary.length).toBe(3);
      ordinary.forEach((p, i) => near(p.below, 0, `ordinary row, picture ${i + 1}`));
    });

    it("in a row split over pages", async () => {
      // One row over several pages, with pictures at its start and after its first page.
      await open(buildDocx(lines(3) + table(row(para(down() + r("Split")) + lines(40) + para(down() + r("Later")))) + para(r("End"))));
      const split = await inCells();
      expect(split.length).toBe(6);
      expect(split[3].page, "the row is split between its pictures").toBeGreaterThan(split[0].page);
      split.forEach((p, i) => near(p.below, 0, `split row, picture ${i + 1}`));
    });

    it("in a header row and its repeated copies", async () => {
      await open(buildDocx(lines(3) + table(row(para(down() + r("Head")), "<w:tblHeader/>") + Array.from({ length: 40 }, (_, i) => row(para(r(text(i, 40))))).join("")) + para(r("End"))));
      const heads = await inCells();
      expect(heads.some((p) => p.copy), "the header row is repeated").toBe(true);
      heads.forEach((p, i) => near(p.below, 0, `header row, picture ${i + 1}`));
    });
  });

  it.skipIf(!hasPdftotext())("prints vertically placed pictures where the screen shows them", async () => {
    const part = para(down() + r("MARK plain")) + para(r("Before the break") + PAGE_BREAK + down() + r("MARK broken"));
    const docx = buildDocx(part + para(r("End"), LANDSCAPE) + part);
    await open(docx);
    const screen = await pictures();
    const pages = (await pagesOf("MARK")).flatMap((k) => [k, k, k]);
    expect(screen.map((p) => p.page)).toEqual(pages);
    const { html } = await printableHtml(page, docx);
    const pdf = await printToPdf(browser, html);
    const red = ([r, g, b]: number[]) => r > 200 && g < 160 && b < 160;
    screen.forEach((p, i) => {
      expect(red(pixelAt(pdf, p.page, p.left + 3, p.top + 3)), `picture ${i + 1}, top left`).toBe(true);
      expect(red(pixelAt(pdf, p.page, p.left + 47, p.top + 47)), `picture ${i + 1}, bottom right`).toBe(true);
    });
    for (const [i, p] of screen.entries()) near(p.top, i % 3 === 0 ? 20 : (i < 6 ? 612 : 792) - 50 - (i % 3 === 1 ? 0 : i < 6 ? 36 : 72), `picture ${i + 1}, top`);
  }, 60_000);

  /** `docx` with the final section's header references on the first section too. */
  const headerOnBoth = (docx: Uint8Array) => {
    const pkg = OpcPackage.fromZip(docx);
    const xml = pkg.getText("word/document.xml")!;
    const ref = xml.match(/<w:headerReference [^>]*\/>/)![0];
    pkg.setText("word/document.xml", xml.replace("<w:sectPr>", `<w:sectPr>${ref}`));
    return pkg.toZip();
  };

  it("places a header picture by the page it is drawn on", async () => {
    const header = para(front({ hFrom: "page", h: align("right") }) + r("Letterhead"));
    await open(headerOnBoth(buildDocx(para(r("One"), LANDSCAPE) + para(r("Two")), { header })));
    const right = await page.evaluate(() =>
      [...document.querySelectorAll(".essman-frame")].map((f) => (f.getBoundingClientRect().right - f.querySelector(".essman-anchor")!.getBoundingClientRect().right) * 0.75));
    expect(right.length).toBe(2);
    right.forEach((v, i) => near(v, 0, `page ${i + 1}`));
  });

  it("fits new tables and pictures to the section at the cursor or the edited page", async () => {
    const header = para(r("Letterhead"));
    const docx = headerOnBoth(buildDocx(para(r("One"), LANDSCAPE) + para(r("Two")), { header }));
    /** Widths (pt) of a table and a too-wide picture inserted at the start of `where`. */
    const widths = (where: "One" | "Two" | 0 | 1) =>
      page.evaluate(async (where) => {
        const ed = (window as any).ed;
        if (typeof where === "number") {
          ed.editHeaderFooter("header", where);
        } else {
          ed.closeHeaderFooter();
          let at = -1;
          ed.view.state.doc.forEach((n: any, pos: number) => { if (n.textContent === where) at = pos; });
          const Selection = ed.view.state.selection.constructor;
          ed.view.dispatch(ed.view.state.tr.setSelection(Selection.near(ed.view.state.doc.resolve(at + 1))));
        }
        const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
        ed.commands.image(png, "png", 2000, 100);
        let picture = 0;
        const find = (x: any): any => (x?.n === "wp:extent" ? x : (x?.c ?? []).map(find).find(Boolean));
        ed.activeView.state.doc.descendants((n: any) => {
          if (n.type.name === "opaque_inline") picture = Number(find(n.attrs.x)?.a.cx ?? 0) / 12700 || picture;
        });
        ed.commands.undo();
        ed.commands.table(2, 2);
        let table = 0;
        ed.activeView.state.doc.descendants((n: any) => {
          if (n.type.name === "table") table = n.attrs.tblGrid.c.reduce((w: number, col: any) => w + Number(col.a["w:w"]) / 20, 0);
        });
        ed.commands.undo();
        await ed.layoutSettled();
        return { table, picture };
      }, where);
    for (const [where, column] of [["One", 720], ["Two", 468], [0, 720], [1, 468]] as const) {
      await open(docx);
      const w = await widths(where);
      near(w.table, column, `table at ${where}`);
      near(w.picture, column, `picture at ${where}`);
    }
  });
});

describe.skipIf(!chromium)("invalid page sizes and oversized margins (GH-90)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  function targetSectPr(xml: string, target: "earlier" | "last"): RegExpMatchArray {
    const sects = [...xml.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)];
    if (sects.length < 2) throw new Error(`expected at least 2 sections, got ${sects.length}`);
    return target === "earlier" ? sects[0] : sects[sects.length - 1];
  }

  /** Patch the earlier or last w:sectPr in a sample agreement zip, open, print, and export it. */
  async function runSample(patch: { target: "earlier" | "last"; pgSz?: string; pgMar?: string }): Promise<{
    ms: number;
    pages: number;
    htmlLen: number;
    geometry: { widthPt: number; heightPt: number; marginTopPt: number; marginRightPt: number; marginBottomPt: number; marginLeftPt: number };
    exportedXml: string;
  }> {
    const pkg = OpcPackage.fromZip(legalAgreementDocx());
    let xml = pkg.getText("word/document.xml")!;
    const match = targetSectPr(xml, patch.target);
    let sect = match[0];
    if (patch.pgSz) sect = sect.replace(/<w:pgSz\b[^>]*\/>/, `<w:pgSz ${patch.pgSz}/>`);
    if (patch.pgMar) sect = sect.replace(/<w:pgMar\b[^>]*\/>/, `<w:pgMar ${patch.pgMar}/>`);
    xml = xml.slice(0, match.index!) + sect + xml.slice(match.index! + match[0].length);
    pkg.setText("word/document.xml", xml);
    const bytes = pkg.toZip();

    const res = await page.evaluate(async (b64) => {
      const E = (window as any).essman;
      const m = document.getElementById("m")!;
      m.replaceChildren();
      const input = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const t0 = performance.now();
      const ed = new E.EssmanEditor(m, { document: E.importDocx(input) });
      await ed.layoutSettled();
      await ed.layoutSettled();
      const html: string = await ed.printableHtml();
      const ms = performance.now() - t0;
      const pages = ed.pageCount as number;
      const geometry = ed.pageGeometry();
      const exported: Uint8Array = ed.exportDocx();
      ed.destroy();
      const outB64 = btoa(Array.from(exported, (b) => String.fromCharCode(b)).join(""));
      return { ms, pages, htmlLen: html.length, geometry, outB64 };
    }, Buffer.from(bytes).toString("base64"));

    const exportedXml = OpcPackage.fromZip(Uint8Array.from(Buffer.from(res.outB64, "base64"))).getText("word/document.xml")!;
    return { ms: res.ms, pages: res.pages, htmlLen: res.htmlLen, geometry: res.geometry, exportedXml };
  }

  for (const target of ["earlier", "last"] as const) {
    for (const [label, h] of [
      ["zero", "0"],
      ["negative", "-1000"],
      ["non-numeric", "abc"],
      ["tiny positive (12 twips)", "12"],
    ] as const) {
      it(`opens, prints, and preserves w:pgSz for ${label} w:h in the ${target} section`, async () => {
        const w = target === "earlier" ? "12240" : "11906";
        const r = await runSample({ target, pgSz: `w:w="${w}" w:h="${h}"` });
        expect(r.ms).toBeLessThan(5000);
        expect(r.pages).toBeGreaterThan(0);
        expect(r.pages).toBeLessThan(50);
        expect(r.htmlLen).toBeGreaterThan(0);
        expect(targetSectPr(r.exportedXml, target)[0]).toContain(`w:w="${w}" w:h="${h}"`);
      }, 20_000);
    }
  }

  it("opens, prints, and preserves w:pgSz for landscape with zero w:h", async () => {
    const pgSz = `w:w="11906" w:h="0" w:orient="landscape"`;
    const r = await runSample({ target: "last", pgSz });
    expect(r.ms).toBeLessThan(5000);
    expect(r.pages).toBeGreaterThan(0);
    expect(r.pages).toBeLessThan(50);
    expect(r.htmlLen).toBeGreaterThan(0);
    const sect = targetSectPr(r.exportedXml, "last")[0];
    for (const part of pgSz.split(" ")) expect(sect).toContain(part);
  }, 20_000);

  it("opens, prints, and preserves w:pgSz for invalid w:w values", async () => {
    for (const w of ["0", "abc", "1000abc"]) {
      const r = await runSample({ target: "last", pgSz: `w:w="${w}" w:h="16838"` });
      expect(r.ms).toBeLessThan(5000);
      expect(r.pages).toBeGreaterThan(0);
      expect(r.pages).toBeLessThan(50);
      expect(r.htmlLen).toBeGreaterThan(0);
      expect(r.geometry.widthPt).toBe(612);
      expect(targetSectPr(r.exportedXml, "last")[0]).toContain(`w:w="${w}" w:h="16838"`);
    }
  }, 20_000);

  for (const [label, pgMar] of [
    ["vertical margins larger than page", `w:top="10000" w:right="1440" w:bottom="10000" w:left="1440" w:header="720" w:footer="720" w:gutter="0"`],
    ["horizontal margins larger than page", `w:top="1440" w:right="10000" w:bottom="1440" w:left="10000" w:header="720" w:footer="720" w:gutter="0"`],
    ["negative and non-numeric margins", `w:top="-1440" w:right="-500" w:bottom="abc" w:left="xyz" w:header="0" w:footer="0" w:gutter="-100"`],
  ] as const) {
    it(`opens, prints, and preserves w:pgMar for ${label}`, async () => {
      const r = await runSample({ target: "last", pgMar });
      expect(r.ms).toBeLessThan(5000);
      expect(r.pages).toBeGreaterThan(0);
      expect(r.pages).toBeLessThan(200);
      expect(r.htmlLen).toBeGreaterThan(0);
      if (label === "negative and non-numeric margins") {
        expect(r.geometry.marginTopPt).toBe(72);
        expect(r.geometry.marginRightPt).toBe(0);
        expect(r.geometry.marginBottomPt).toBe(72);
        expect(r.geometry.marginLeftPt).toBe(72);
      }
      const sect = targetSectPr(r.exportedXml, "last")[0];
      for (const part of pgMar.split(" ")) expect(sect).toContain(part);
    }, 20_000);
  }

  it("handles tall headers and footers exceeding the body height on screen and in print", async () => {
    const tall = Array.from({ length: 40 }, (_, i) => p(`Header/Footer line ${i}`)).join("");
    const body = Array.from({ length: 8 }, (_, i) => p(text(i, 20))).join("");
    const docx = buildDocx(body, { header: tall, footer: tall });
    const t0 = Date.now();
    const { html, pages } = await printableHtml(page, docx);
    const ms = Date.now() - t0;
    expect(ms).toBeLessThan(5000);
    expect(pages).toBeGreaterThan(0);
    expect(pages).toBeLessThan(100);
    expect(html.length).toBeGreaterThan(0);
  }, 20_000);
});

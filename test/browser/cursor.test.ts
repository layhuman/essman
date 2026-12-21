import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

const p = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
// The first page carries the tested words; the rest fills a second page for its header area.
const BODY = [p("First paragraph with some plain words in it."), p("Second paragraph with other words here."), p("Third paragraph, the last one.")]
  .concat(Array.from({ length: 60 }, (_, i) => p(`Filler paragraph ${i} with more words to make the document run over a page.`)))
  .join("");
const HEADER = "HEADERTEXT ONE TWO THREE FOUR";

describe.skipIf(!chromium)("placeCursor (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Selection in the view being edited and in the body, as plain numbers. */
  const selections = () =>
    page.evaluate(() => {
      const ed = (window as any).ed;
      const a = ed.activeView.state.selection;
      const b = ed.view.state.selection;
      return { from: a.from, to: a.to, bodyFrom: b.from, bodyTo: b.to };
    });

  /** Load the document, settle its layout and define the page-side helpers. */
  async function load() {
    await page.evaluate(
      async ({ body, header }) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, { header: `<w:p><w:r><w:t>${header}</w:t></w:r></w:p>` })) });
        const W = window as any;
        W.ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        /** Position of a piece of text in the view being edited. */
        W.at = (text: string): number => {
          let found = -1;
          ed.activeView.state.doc.descendants((n: any, pos: number) => {
            if (found < 0 && n.isText && n.text.includes(text)) found = pos + n.text.indexOf(text);
            return found < 0;
          });
          if (found < 0) throw new Error(`not found: ${text}`);
          return found;
        };
        /** A point just inside the left edge of the character at `pos`. */
        W.pointAt = (pos: number) => {
          const r = ed.activeView.coordsAtPos(pos);
          return { x: r.left + 1, y: (r.top + r.bottom) / 2 };
        };
        /** Select `from`…`to` in the view being edited. */
        W.select = (from: number, to: number) => {
          const v = ed.activeView;
          const Sel = v.state.selection.constructor;
          v.dispatch(v.state.tr.setSelection(Sel.create(v.state.doc, from, to)));
        };
      },
      { body: BODY, header: HEADER },
    );
  }

  it("puts the cursor at the point in the body", async () => {
    await load();
    const target = await page.evaluate(() => (window as any).at("other"));
    const point = await page.evaluate((pos) => (window as any).pointAt(pos), target);
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), point)).toBe(true);
    const sel = await selections();
    expect(sel.from).toBe(target);
    expect(sel.to).toBe(target);
    // Just right of a line's end: the cursor goes to the end of that line.
    const end = await page.evaluate(() => {
      const W = window as any;
      const pos = W.at("here.") + "here.".length;
      const r = W.ed.view.coordsAtPos(pos);
      return { pos, x: r.right + 40, y: (r.top + r.bottom) / 2 };
    });
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), end)).toBe(true);
    expect((await selections()).from).toBe(end.pos);
    // The DOM follows the state: the view holds the focus, like after a click.
    expect(await page.evaluate(() => (window as any).ed.view.hasFocus())).toBe(true);
  });

  it("keeps a selection that the point lies in", async () => {
    await load();
    const { from, to, point } = await page.evaluate(() => {
      const W = window as any;
      const from = W.at("some plain");
      const to = from + "some plain".length;
      W.select(from, to);
      const r = W.ed.view.coordsAtPos(from + 5);
      return { from, to, point: { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 } };
    });
    expect(await page.evaluate((p) => (window as any).ed.placeCursor(p.x, p.y), point)).toBe(true);
    const sel = await selections();
    expect(sel.from).toBe(from);
    expect(sel.to).toBe(to);
  });

  it("leaves the selection alone beside the page and in a header area", async () => {
    await load();
    const from = await page.evaluate(() => {
      const W = window as any;
      W.select(W.at("Second"), W.at("Second") + 6);
      return W.ed.view.state.selection.from;
    });
    // Left of the text column.
    const beside = await page.evaluate(() => {
      const r = ((window as any).ed.view.dom as HTMLElement).getBoundingClientRect();
      return { x: r.left - 30, y: r.top + 40 };
    });
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), beside)).toBe(false);
    expect((await selections()).from).toBe(from);
    // Page 2's header area lies inside the body element (in the gap between the pages) but is not the body.
    const headerArea = await page.evaluate(() => {
      const f = document.querySelectorAll(".essman-frame")[1].getBoundingClientRect();
      return { x: f.left + f.width / 2, y: f.top + 40 };
    });
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), headerArea)).toBe(false);
    expect((await selections()).from).toBe(from);
  });

  it("works in the header being edited, and only there", async () => {
    await load();
    const setup = await page.evaluate(async () => {
      const W = window as any;
      const ed = W.ed;
      // Body positions first: `at` searches the view being edited.
      W.select(W.at("Third"), W.at("Third") + 5);
      const bodyFrom = ed.view.state.selection.from;
      const bodyPoint = (() => {
        const q = ed.view.coordsAtPos(W.at("First"));
        return { x: q.left + 2, y: (q.top + q.bottom) / 2 };
      })();
      if (!ed.editHeaderFooter("header", 0)) throw new Error("the header did not open");
      await ed.layoutSettled();
      return {
        bodyFrom,
        bodyPoint,
        three: W.at("THREE"),
        one: W.at("ONE"),
        four: W.at("FOUR"),
        two: W.at("TWO"),
      };
    });
    // The header's own text: the cursor moves in the header, the body keeps its selection.
    const point = await page.evaluate((pos) => (window as any).pointAt(pos), setup.three);
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), point)).toBe(true);
    let sel = await selections();
    expect(sel.from).toBe(setup.three);
    expect(sel.to).toBe(setup.three);
    expect(sel.bodyFrom).toBe(setup.bodyFrom);
    // A selection in the header is kept when the point lies in it.
    const kept = await page.evaluate(({ one, four, two }) => {
      const W = window as any;
      W.select(one, four);
      const q = W.ed.activeView.coordsAtPos(two);
      return { from: one, to: four, x: (q.left + q.right) / 2, y: (q.top + q.bottom) / 2 };
    }, setup);
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), kept)).toBe(true);
    sel = await selections();
    expect(sel.from).toBe(kept.from);
    expect(sel.to).toBe(kept.to);
    // The dimmed body is not the view being edited.
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), setup.bodyPoint)).toBe(false);
    sel = await selections();
    expect(sel.from).toBe(kept.from);
    expect(sel.bodyFrom).toBe(setup.bodyFrom);
  });
});

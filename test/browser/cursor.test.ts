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

describe.skipIf(!chromium)("pointer scroll in a narrow viewport (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Load the sample legal agreement into a 360 px viewport and scroll sideways to `scrollLeft`. */
  async function loadSample(scrollLeft = 200) {
    await page.setViewportSize({ width: 360, height: 900 });
    await page.evaluate(async (sx) => {
      const E = (window as any).essman;
      const m = document.getElementById("m")!;
      m.replaceChildren();
      const ed = new E.EssmanEditor(m, { document: E.importDocx(E.legalAgreementDocx()) });
      (window as any).ed = ed;
      await ed.layoutSettled();
      await ed.layoutSettled();
      const root = document.querySelector<HTMLElement>(".essman-root")!;
      root.scrollLeft = sx;
      root.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, scrollLeft);
  }

  /** Load a synthetic document with a short line and a long line, plus a short header. */
  async function loadShortAndHeader(scrollLeft: number) {
    await page.setViewportSize({ width: 360, height: 900 });
    await page.evaluate(
      async ({ body, header, sx }) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, { header })) });
        (window as any).ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        root.scrollLeft = sx;
        root.scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      {
        body: [
          p("Short"),
          p("A much longer line of plain text that extends across the full width of the page so we can select and drag."),
        ].join(""),
        header: p("Hdr"),
        sx: scrollLeft,
      },
    );
  }

  const scrollPos = () =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>(".essman-root")!;
      return { left: root.scrollLeft, top: root.scrollTop };
    });

  it("keeps scroll position on plain text clicks including paragraph top spacing", async () => {
    const origViewport = page.viewportSize() ?? { width: 1200, height: 900 };
    try {
      await loadSample(200);
      const before = await scrollPos();
      expect(before.left).toBe(200);

      // Click inside a paragraph's top spacing (previously jumped 200 -> 107).
      const topPt = await page.evaluate(() => {
        const ps = document.querySelectorAll<HTMLElement>(".ProseMirror p");
        const target = Array.from(ps).find((el) => parseFloat(getComputedStyle(el).paddingTop) >= 8) ?? ps[1];
        const r = target.getBoundingClientRect();
        return { x: Math.max(20, Math.min(window.innerWidth - 20, r.left + 120)), y: r.top + 8 };
      });
      await page.mouse.click(topPt.x, topPt.y);
      await page.waitForTimeout(100);
      expect(await scrollPos()).toEqual(before);

      // Click directly on a visible character in a long line of text.
      const textPt = await page.evaluate(() => {
        const ed = (window as any).ed;
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        const r = root.getBoundingClientRect();
        let found: { x: number; y: number } | null = null;
        ed.view.state.doc.descendants((n: any, pos: number) => {
          if (found || !n.isText || n.text.length < 20) return !found;
          for (let i = 0; i < n.text.length; i++) {
            const c = ed.view.coordsAtPos(pos + i);
            if (c.left >= r.left + 40 && c.left <= r.left + root.clientWidth - 40 && c.top >= 40 && c.bottom <= window.innerHeight - 40) {
              found = { x: c.left + 1, y: (c.top + c.bottom) / 2 };
              return false;
            }
          }
          return true;
        });
        if (!found) throw new Error("no visible text character found");
        return found as { x: number; y: number };
      });
      await page.mouse.click(textPt.x, textPt.y);
      await page.waitForTimeout(100);
      expect(await scrollPos()).toEqual(before);
      const sel = await page.evaluate(() => {
        const s = (window as any).ed.view.state.selection;
        return { from: s.from, to: s.to, focused: (window as any).ed.view.hasFocus() };
      });
      expect(sel.from).toBe(sel.to);
      expect(sel.focused).toBe(true);
    } finally {
      await page.setViewportSize(origViewport);
    }
  });

  it("keeps scroll position when clicking blank space right of a short line in body and open header", async () => {
    const origViewport = page.viewportSize() ?? { width: 1200, height: 900 };
    try {
      await loadShortAndHeader(260);
      const before = await scrollPos();
      expect(before.left).toBe(260);

      // Blank space right of the short body line.
      const bodyBlank = await page.evaluate(() => {
        const pEl = document.querySelector<HTMLElement>(".ProseMirror p")!;
        const r = pEl.getBoundingClientRect();
        return { x: window.innerWidth - 30, y: r.top + 8 };
      });
      await page.mouse.click(bodyBlank.x, bodyBlank.y);
      await page.waitForTimeout(100);
      expect(await scrollPos()).toEqual(before);

      // Open header and click blank space right of the short header line (previously jumped 260 -> 189).
      await page.evaluate(async () => {
        const ed = (window as any).ed;
        if (!ed.editHeaderFooter("header", 0)) throw new Error("header did not open");
        await ed.layoutSettled();
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        root.scrollLeft = 260;
        root.scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const headerBefore = await scrollPos();
      expect(headerBefore.left).toBe(260);
      const headerBlank = await page.evaluate(() => {
        const ed = (window as any).ed;
        const pEl = ed.activeView.dom.querySelector("p") as HTMLElement;
        const r = pEl.getBoundingClientRect();
        return { x: window.innerWidth - 30, y: r.top + 8 };
      });
      await page.mouse.click(headerBlank.x, headerBlank.y);
      await page.waitForTimeout(100);
      expect(await scrollPos()).toEqual(headerBefore);
      const headerFocused = await page.evaluate(() => (window as any).ed.activeView.hasFocus());
      expect(headerFocused).toBe(true);
    } finally {
      await page.setViewportSize(origViewport);
    }
  });

  it("keeps scroll position when clicking inside an existing selection", async () => {
    const origViewport = page.viewportSize() ?? { width: 1200, height: 900 };
    try {
      await loadShortAndHeader(200);
      // Select the long second paragraph and click a visible point strictly inside it,
      // so ProseMirror defers MouseDown.select() until mouseup.
      const clickPt = await page.evaluate(() => {
        const ed = (window as any).ed;
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        const r = root.getBoundingClientRect();
        let start = -1;
        let end = -1;
        ed.view.state.doc.descendants((n: any, pos: number) => {
          if (n.isText && n.text.startsWith("A much longer")) {
            start = pos;
            end = pos + n.text.length;
            return false;
          }
          return true;
        });
        if (start < 0) throw new Error("long paragraph not found");
        const Sel = ed.view.state.selection.constructor;
        ed.view.dispatch(ed.view.state.tr.setSelection(Sel.create(ed.view.state.doc, start, end)));
        ed.view.focus();
        for (let pos = start + 1; pos < end - 1; pos++) {
          const c = ed.view.coordsAtPos(pos);
          if (c.left >= r.left + 40 && c.left <= r.left + root.clientWidth - 40) {
            return { x: c.left + 2, y: (c.top + c.bottom) / 2 };
          }
        }
        throw new Error("no visible point in selection");
      });
      const before = await scrollPos();
      expect(before.left).toBe(200);
      await page.mouse.move(clickPt.x, clickPt.y);
      await page.mouse.down();
      // Confirm selection is still open while pressed (MouseDown waited for mouseup).
      const duringPress = await page.evaluate(() => {
        const s = (window as any).ed.view.state.selection;
        return { from: s.from, to: s.to };
      });
      expect(duringPress.to).toBeGreaterThan(duringPress.from);
      await page.mouse.up();
      await page.waitForTimeout(100);
      expect(await scrollPos()).toEqual(before);
      const sel = await page.evaluate(() => {
        const s = (window as any).ed.view.state.selection;
        return { from: s.from, to: s.to };
      });
      expect(sel.from).toBe(sel.to);
    } finally {
      await page.setViewportSize(origViewport);
    }
  });

  it("still scrolls on keyboard navigation and allows drag selection", async () => {
    const origViewport = page.viewportSize() ?? { width: 1200, height: 900 };
    try {
      await loadShortAndHeader(200);
      // Place cursor near the start of the short line (off-screen to the left) and press ArrowLeft.
      await page.evaluate(() => {
        const ed = (window as any).ed;
        const Sel = ed.view.state.selection.constructor;
        ed.view.dispatch(ed.view.state.tr.setSelection(Sel.create(ed.view.state.doc, 3)));
        ed.view.focus();
      });
      const beforeKey = await scrollPos();
      expect(beforeKey.left).toBe(200);
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(100);
      const afterKey = await scrollPos();
      expect(afterKey.left).toBeLessThan(beforeKey.left);

      // Dragging a selection with the mouse still selects text and can scroll past the edge.
      await page.evaluate(async () => {
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        root.scrollLeft = 200;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const dragPts = await page.evaluate(() => {
        const ed = (window as any).ed;
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        const r = root.getBoundingClientRect();
        let startPos = -1;
        ed.view.state.doc.descendants((n: any, pos: number) => {
          if (n.isText && n.text.startsWith("A much longer")) {
            startPos = pos;
            return false;
          }
          return true;
        });
        for (let pos = startPos; pos < startPos + 80; pos++) {
          const c = ed.view.coordsAtPos(pos);
          if (c.left >= r.left + 80 && c.left <= r.left + root.clientWidth - 80) {
            return {
              startX: c.left + 2,
              startY: (c.top + c.bottom) / 2,
              endX: r.left + 2,
              endY: (c.top + c.bottom) / 2,
            };
          }
        }
        throw new Error("no visible drag start found");
      });
      await page.mouse.move(dragPts.startX, dragPts.startY);
      await page.mouse.down();
      await page.mouse.move(dragPts.endX, dragPts.endY, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(100);
      const dragged = await page.evaluate(() => {
        const s = (window as any).ed.view.state.selection;
        return { from: s.from, to: s.to };
      });
      expect(dragged.to).toBeGreaterThan(dragged.from);
    } finally {
      await page.setViewportSize(origViewport);
    }
  });
});

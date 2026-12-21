import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

const plain = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const linked = (t: string) => `<w:p><w:hyperlink r:id="{LINK0}" w:history="1"><w:r><w:rPr><w:b/></w:rPr><w:t>${t}</w:t></w:r></w:hyperlink></w:p>`;
const BODY = plain("Body words here.") + linked("Body link words here.");
const HEADER = linked("Header link words here.") + plain("Header plain words here.");

describe.skipIf(!chromium)("clipboard in the story views (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Load a document whose body and header each hold a bold link with a target that is not live. */
  async function load() {
    await page.evaluate(
      async ({ body, header }) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, { header, links: ["javascript:alert(1)"] })) });
        const W = window as any;
        W.ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        const view = (which: string) => (which === "body" ? ed.view : ed.activeView);
        /** Start of `text` in the view being named. */
        W.at = (which: string, text: string): number => {
          let found = -1;
          view(which).state.doc.descendants((n: any, pos: number) => {
            if (found < 0 && n.isText && n.text.includes(text)) found = pos + n.text.indexOf(text);
            return found < 0;
          });
          if (found < 0) throw new Error(`not found in ${which}: ${text}`);
          return found;
        };
        /** Text and marks of the run at the start of `text` in the named view. */
        W.marksAt = (which: string, text: string) => {
          const n = view(which).state.doc.nodeAt(W.at(which, text))!;
          const mark = (name: string) => n.marks.find((m: any) => m.type.name === name)?.attrs ?? null;
          return { text: n.text, link: mark("link"), run: mark("run") };
        };
        /** Select `text` in the named view and return its copied HTML. */
        W.copy = (which: string, text: string): string => {
          const v = view(which);
          const at = W.at(which, text);
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at, at + text.length)));
          return v.serializeForClipboard(v.state.selection.content()).dom.innerHTML;
        };
        /** Paste `html` at the end of the named view, in a fresh last paragraph. */
        W.paste = (which: string, html: string) => {
          const v = view(which);
          const tr = v.state.tr.insert(v.state.doc.content.size, v.state.schema.nodes.paragraph.create());
          v.dispatch(tr.setSelection(tr.selection.constructor.create(tr.doc, tr.doc.content.size - 1)));
          return v.pasteHTML(html, new Event("paste"));
        };
        /** Text and marks of the last paragraph's first inline node in the named view. */
        W.lastPasted = (which: string) => {
          const n = view(which).state.doc.lastChild!.firstChild!;
          const mark = (name: string) => n.marks.find((m: any) => m.type.name === name)?.attrs ?? null;
          return { text: n.text, link: mark("link"), run: mark("run") };
        };
      },
      { body: BODY, header: HEADER },
    );
  }

  async function openHeader() {
    await page.evaluate(async () => {
      const ed = (window as any).ed;
      if (!ed.editHeaderFooter("header", 0)) throw new Error("the header did not open");
      await ed.layoutSettled();
    });
  }

  /**
   * Copy `text` out of `from`, paste it into `to`, and require the pasted run
   * to carry exactly the marks the copied one had: the run's formatting and
   * the link with its original, not-live target.
   */
  async function expectRoundTrip(from: string, to: string, text: string) {
    const source = await page.evaluate(([w, t]) => (window as any).marksAt(w, t), [from, text]);
    const html = await page.evaluate(([w, t]) => (window as any).copy(w, t), [from, text]);
    expect(await page.evaluate(({ w, h }) => (window as any).paste(w, h), { w: to, h: html })).toBe(true);
    expect(await page.evaluate((w) => (window as any).lastPasted(w), to)).toEqual(source);
  }

  it("keeps the formatting and the link through copy and paste inside the header", async () => {
    await load();
    await openHeader();
    await expectRoundTrip("story", "story", "Header link words here.");
    // What the view holds is what the part saves: closing and reopening reads the part again.
    await page.evaluate(async () => {
      const ed = (window as any).ed;
      ed.closeHeaderFooter();
      if (!ed.editHeaderFooter("header", 0)) throw new Error("the header did not reopen");
      await ed.layoutSettled();
    });
    expect(await page.evaluate((t) => (window as any).marksAt("story", t), "Header link words here.")).toEqual(
      await page.evaluate((t) => (window as any).lastPasted("story")),
    );
  });

  it("keeps the formatting and the link from the body into the header", async () => {
    await load();
    await openHeader();
    await expectRoundTrip("body", "story", "Body link words here.");
  });

  it("keeps the formatting and the link from the header into the body", async () => {
    await load();
    await openHeader();
    await expectRoundTrip("story", "body", "Header link words here.");
  });
});

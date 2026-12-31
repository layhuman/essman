import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

describe.skipIf(!chromium)("selecting pictures behind the text (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => {
      const W = window as any;
      const E = W.essman;
      const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
      const r = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
      W.p = p;
      W.r = r;
      /** A floating picture behind the text, resized to `wPt x hPt`. */
      W.behindPic = (o: { wPt?: number; hPt?: number; h?: string; v?: string; hFrom?: string; vFrom?: string } = {}) => {
        const w = (o.wPt ?? 100) * 12700;
        const h = (o.hPt ?? 60) * 12700;
        const run = E.anchorRun({
          behind: true,
          wrap: "<wp:wrapNone/>",
          h: o.h ?? "<wp:posOffset>0</wp:posOffset>",
          v: o.v ?? "<wp:posOffset>0</wp:posOffset>",
          hFrom: o.hFrom ?? "column",
          vFrom: o.vFrom ?? "paragraph",
          sizePt: 100,
        });
        return run.replaceAll(`cx="1270000" cy="1270000"`, `cx="${w}" cy="${h}"`);
      };
      W.load = async (body: string, opts: Record<string, unknown> = {}) => {
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, opts)) });
        W.ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
      };
      W.boxRect = (which = "body") => {
        const v = which === "body" ? W.ed.view : W.ed.activeView;
        const box = v.dom.querySelector(".essman-anchor-abs") as HTMLElement | null;
        if (!box) throw new Error(`no anchor box in ${which}`);
        const rect = box.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
      };
      W.selectionInfo = (which = "body") => {
        const v = which === "body" ? W.ed.view : W.ed.activeView;
        const sel = v.state.selection;
        const box = v.dom.querySelector(".essman-anchor-abs") as HTMLElement | null;
        const cs = box ? getComputedStyle(box) : null;
        return {
          type: sel.node ? "node" : "text",
          nodeName: sel.node?.type.name ?? null,
          from: sel.from,
          to: sel.to,
          selectedClass: box?.classList.contains("ProseMirror-selectednode") ?? false,
          outlineStyle: cs?.outlineStyle ?? null,
          outlineWidth: cs?.outlineWidth ?? null,
          headerOpen: W.ed.headerFooter !== null,
        };
      };
      W.at = (text: string, which = "body"): number => {
        const v = which === "body" ? W.ed.view : W.ed.activeView;
        let found = -1;
        v.state.doc.descendants((n: any, pos: number) => {
          if (found < 0 && n.isText && n.text.includes(text)) found = pos + n.text.indexOf(text);
          return found < 0;
        });
        if (found < 0) throw new Error(`not found in ${which}: ${text}`);
        return found;
      };
      W.charPoint = (pos: number, which = "body") => {
        const v = which === "body" ? W.ed.view : W.ed.activeView;
        const c = v.coordsAtPos(pos);
        return { x: c.left + 1, y: (c.top + c.bottom) / 2 };
      };
      W.picPos = (which = "body"): number => {
        const v = which === "body" ? W.ed.view : W.ed.activeView;
        let found = -1;
        v.state.doc.descendants((n: any, pos: number) => {
          if (found < 0 && n.type.name === "opaque_inline") found = pos;
          return found < 0;
        });
        return found;
      };
      W.mediaCount = () => [...W.ed.getDocument().pkg.parts.keys()].filter((k: string) => k.startsWith("word/media/")).length;
    });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Click with a pause so ProseMirror never merges two clicks into a double-click. */
  async function clickAt(x: number, y: number, opts: { shift?: boolean } = {}) {
    if (opts.shift) await page.keyboard.down("Shift");
    await page.mouse.click(x, y);
    if (opts.shift) await page.keyboard.up("Shift");
    await page.waitForTimeout(550);
  }

  it("selects a wide picture in the body over the text column and over an empty paragraph", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      // Full-width strip (612pt wide, 120pt tall) starting at the left page edge.
      const body =
        W.p(W.behindPic({ wPt: 612, hPt: 120, hFrom: "page", vFrom: "paragraph" }) + W.r("Short")) +
        W.p("") +
        W.p("") +
        W.p(W.r("After strip."));
      await W.load(body);
    });
    const picPos = await page.evaluate(() => (window as any).picPos());
    const box = await page.evaluate(() => (window as any).boxRect());
    // Middle of the strip, over the text column (first line has only "Short" at the left).
    await clickAt((box.left + box.right) / 2, box.top + 10);
    let sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("node");
    expect(sel.nodeName).toBe("opaque_inline");
    expect(sel.from).toBe(picPos);
    expect(sel.selectedClass).toBe(true);
    expect(sel.outlineStyle).toBe("solid");
    expect(parseFloat(sel.outlineWidth)).toBeGreaterThan(0);

    // Click away to deselect.
    const after = await page.evaluate(() => (window as any).charPoint((window as any).at("After")));
    await clickAt(after.x, after.y);
    expect((await page.evaluate(() => (window as any).selectionInfo())).type).toBe("text");

    // Click over an empty paragraph covered by the same strip.
    const emptyMid = await page.evaluate(() => {
      const ps = document.querySelectorAll(".ProseMirror p");
      const r = ps[1].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await clickAt(emptyMid.x, emptyMid.y);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("node");
    expect(sel.from).toBe(picPos);
    expect(sel.selectedClass).toBe(true);
  });

  it("selects a picture entirely over the text column beside text, while clicking text places the cursor", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      // 200pt x 40pt picture inside the text column (starting at 10pt from column left).
      const body = W.p(W.behindPic({ wPt: 200, hPt: 40, h: `<wp:posOffset>${10 * 12700}</wp:posOffset>` }) + W.r("Hi there"));
      await W.load(body);
    });
    const picPos = await page.evaluate(() => (window as any).picPos());
    const box = await page.evaluate(() => (window as any).boxRect());
    // Beside the short text, still inside the picture box.
    await clickAt(box.right - 15, box.top + 8);
    let sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("node");
    expect(sel.from).toBe(picPos);
    expect(sel.selectedClass).toBe(true);

    // Clicking on a character ("t" in "there") places the cursor there.
    const tPos = await page.evaluate(() => (window as any).at("there"));
    const tPt = await page.evaluate((pos) => (window as any).charPoint(pos), tPos);
    await clickAt(tPt.x, tPt.y);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("text");
    expect(sel.from).toBe(tPos);
    expect(sel.to).toBe(tPos);
  });

  it("selects a picture beside text in an open header, while clicking text places the cursor", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      const body = W.p(W.r("Body text."));
      const header = W.p(W.behindPic({ wPt: 220, hPt: 48, h: `<wp:posOffset>${10 * 12700}</wp:posOffset>` }) + W.r("Header"));
      await W.load(body, { header });
      if (!W.ed.editHeaderFooter("header", 0)) throw new Error("header did not open");
      await W.ed.layoutSettled();
    });
    const picPos = await page.evaluate(() => (window as any).picPos("story"));
    const box = await page.evaluate(() => (window as any).boxRect("story"));
    // Click beside "Header" inside the picture box (lower-right area also reaches out of the text line).
    await clickAt(box.right - 15, box.bottom - 10);
    let sel = await page.evaluate(() => (window as any).selectionInfo("story"));
    expect(sel.type).toBe("node");
    expect(sel.from).toBe(picPos);
    expect(sel.selectedClass).toBe(true);
    expect(sel.outlineStyle).toBe("solid");

    // Click on "d" in "Header" places the cursor at that character.
    const dPos = await page.evaluate(() => (window as any).at("der", "story"));
    const dPt = await page.evaluate((pos) => (window as any).charPoint(pos, "story"), dPos);
    await clickAt(dPt.x, dPt.y);
    sel = await page.evaluate(() => (window as any).selectionInfo("story"));
    expect(sel.type).toBe("text");
    expect(sel.from).toBe(dPos);
  });

  it("selects a body picture in the top margin on click, ignores margin beside it, and opens header on double-click", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      const body = W.p(
        W.behindPic({
          wPt: 180,
          hPt: 40,
          hFrom: "page",
          vFrom: "page",
          h: `<wp:posOffset>${40 * 12700}</wp:posOffset>`,
          v: `<wp:posOffset>${15 * 12700}</wp:posOffset>`,
        }) + W.r("Body text below."),
      );
      await W.load(body, { header: W.p(W.r("Top header")) });
    });
    const picPos = await page.evaluate(() => (window as any).picPos());
    const box = await page.evaluate(() => (window as any).boxRect());
    const bodyTextPos = await page.evaluate(() => (window as any).at("Body"));
    const bodyPt = await page.evaluate((pos) => (window as any).charPoint(pos), bodyTextPos);

    // Click inside the picture in the left margin part.
    await clickAt(box.left + 10, (box.top + box.bottom) / 2);
    let sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("node");
    expect(sel.from).toBe(picPos);
    expect(sel.headerOpen).toBe(false);

    // Move selection back to body text.
    await clickAt(bodyPt.x, bodyPt.y);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("text");
    expect(sel.from).toBe(bodyTextPos);

    // Click inside the picture over the text column part.
    await clickAt(box.right - 20, (box.top + box.bottom) / 2);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("node");
    expect(sel.from).toBe(picPos);

    // Move selection back to body text, then click in the top margin beside the picture: ignored.
    await clickAt(bodyPt.x, bodyPt.y);
    await clickAt(box.right + 120, (box.top + box.bottom) / 2);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("text");
    expect(sel.from).toBe(bodyTextPos);
    expect(sel.headerOpen).toBe(false);

    // Double-click on the picture in the top margin still opens the header.
    await page.mouse.dblclick(box.right - 20, (box.top + box.bottom) / 2);
    await page.waitForTimeout(100);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.headerOpen).toBe(true);
  });

  it("keeps drag selection, Shift+click selection, and double-click word selection over the picture", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      const body = W.p(W.behindPic({ wPt: 400, hPt: 80 }) + W.r("alpha beta gamma"));
      await W.load(body);
    });
    const box = await page.evaluate(() => (window as any).boxRect());
    const alphaPos = await page.evaluate(() => (window as any).at("alpha"));
    const alphaPt = await page.evaluate((pos) => (window as any).charPoint(pos), alphaPos);
    const gammaPos = await page.evaluate(() => (window as any).at("gamma"));
    const gammaPt = await page.evaluate((pos) => (window as any).charPoint(pos), gammaPos);

    // Drag from blank area right of the line back across "gamma".
    await page.mouse.move(box.right - 10, alphaPt.y);
    await page.mouse.down();
    await page.mouse.move(gammaPt.x, gammaPt.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(550);
    let sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("text");
    expect(sel.to).toBeGreaterThan(sel.from);

    // Shift+click extends selection instead of selecting the picture.
    await clickAt(alphaPt.x, alphaPt.y);
    await clickAt(box.right - 10, alphaPt.y, { shift: true });
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("text");
    expect(sel.to).toBeGreaterThan(sel.from);

    // Double-click on a word selects that word.
    const betaPos = await page.evaluate(() => (window as any).at("beta"));
    const betaPt = await page.evaluate((pos) => (window as any).charPoint(pos), betaPos);
    await page.mouse.dblclick(betaPt.x + 4, betaPt.y);
    await page.waitForTimeout(550);
    const word = await page.evaluate(() => {
      const s = (window as any).ed.view.state.selection;
      return (window as any).ed.view.state.doc.textBetween(s.from, s.to);
    });
    expect(word).toBe("beta");
  });

  it("does not select a picture where paragraph or cell shading hides it", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      const body =
        W.p(W.behindPic({ wPt: 300, hPt: 40 }) + W.r("Shaded paragraph"), '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>') +
        `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="E0E0E0"/></w:tcPr>` +
        W.p(W.behindPic({ wPt: 200, hPt: 30 }) + W.r("Shaded cell")) +
        `</w:tc></w:tr></w:tbl>`;
      await W.load(body);
    });
    const boxes = await page.evaluate(() => {
      return [...document.querySelectorAll<HTMLElement>(".essman-anchor-abs")].map((b) => {
        const r = b.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
    });
    expect(boxes).toHaveLength(2);
    // Click blank area of shaded paragraph over first picture.
    await clickAt(boxes[0].right - 15, boxes[0].top + 8);
    expect((await page.evaluate(() => (window as any).selectionInfo())).type).toBe("text");
    // Click blank area of shaded cell over second picture.
    await clickAt(boxes[1].right - 15, boxes[1].top + 8);
    expect((await page.evaluate(() => (window as any).selectionInfo())).type).toBe("text");
  });

  it("cuts and pastes a picture after selecting it with a click, preserving its bytes", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      const body = W.p(W.behindPic({ wPt: 240, hPt: 48 }) + W.r("Label")) + W.p(W.r("Target line."));
      await W.load(body);
      W.docPictureBytes = (doc: any) => {
        const xml = doc.pkg.getText("word/document.xml");
        const parsed = new DOMParser().parseFromString(xml, "application/xml");
        const blip = parsed.getElementsByTagName("a:blip")[0];
        const rId = blip?.getAttribute("r:embed") ?? null;
        if (!rId) return null;
        const rels = new DOMParser().parseFromString(doc.pkg.getText("word/_rels/document.xml.rels"), "application/xml");
        const target = [...rels.getElementsByTagName("Relationship")].find((r) => r.getAttribute("Id") === rId)?.getAttribute("Target");
        if (!target) return null;
        const part = target.startsWith("/") ? target.slice(1) : `word/${target}`;
        return { rId, part, bytes: Array.from(doc.pkg.getBytes(part) as Uint8Array) };
      };
    });
    const original = await page.evaluate(() => (window as any).docPictureBytes((window as any).ed.getDocument()));
    expect(original).not.toBeNull();
    expect(original.bytes.length).toBeGreaterThan(0);

    const box = await page.evaluate(() => (window as any).boxRect());
    await clickAt(box.right - 15, box.top + 8);
    expect((await page.evaluate(() => (window as any).selectionInfo())).type).toBe("node");

    // Cut the selected picture with the keyboard.
    await page.keyboard.press("Control+x");
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).picPos())).toBe(-1);

    // Move to the second paragraph and paste with the keyboard.
    const targetPt = await page.evaluate(() => (window as any).charPoint((window as any).at("Target")));
    await clickAt(targetPt.x, targetPt.y);
    await page.keyboard.press("Control+v");
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).picPos())).toBeGreaterThan(-1);

    // Exported docx has the pasted picture's r:embed resolving to the original bytes.
    const exported = await page.evaluate(() => {
      const W = window as any;
      const out = W.ed.exportDocx();
      const re = W.essman.importDocx(out);
      return W.docPictureBytes(re);
    });
    expect(exported).not.toBeNull();
    expect(exported.bytes).toEqual(original.bytes);
  });

  it("placeCursor selects a picture behind the text on blank space and places the cursor on text", async () => {
    await page.evaluate(async () => {
      const W = window as any;
      const body = W.p(W.behindPic({ wPt: 220, hPt: 40 }) + W.r("Hello"));
      await W.load(body);
    });
    const picPos = await page.evaluate(() => (window as any).picPos());
    const box = await page.evaluate(() => (window as any).boxRect());
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), { x: box.right - 15, y: box.top + 8 })).toBe(true);
    let sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("node");
    expect(sel.from).toBe(picPos);

    const ePos = await page.evaluate(() => (window as any).at("ell"));
    const ePt = await page.evaluate((pos) => (window as any).charPoint(pos), ePos);
    expect(await page.evaluate(({ x, y }) => (window as any).ed.placeCursor(x, y), ePt)).toBe(true);
    sel = await page.evaluate(() => (window as any).selectionInfo());
    expect(sel.type).toBe("text");
    expect(sel.from).toBe(ePos);
  });

  it("selects a picture behind the text when Chromium scrolls the view sideways between mousedown and mouseup", async () => {
    const origViewport = page.viewportSize() ?? { width: 1200, height: 900 };
    try {
      await page.setViewportSize({ width: 360, height: 900 });
      await page.evaluate(async () => {
        const W = window as any;
        // 160pt x 48pt picture on the right side of the text column, under a paragraph
        // whose short text is at the left edge of the line.
        const body = W.p(
          W.behindPic({ wPt: 160, hPt: 48, h: `<wp:posOffset>${280 * 12700}</wp:posOffset>` }) + W.r("Left text"),
        );
        await W.load(body);
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        root.scrollLeft = root.scrollWidth;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const picPos = await page.evaluate(() => (window as any).picPos());
      const { x, y, scrollBefore } = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>(".essman-root")!;
        const box = (window as any).boxRect();
        // Inside the picture box and inside the 360 px viewport, under the blank part of the paragraph.
        const clickX = Math.min(box.right - 20, window.innerWidth - 20);
        const clickY = box.top + 8;
        return { x: clickX, y: clickY, scrollBefore: root.scrollLeft };
      });
      expect(scrollBefore).toBeGreaterThan(0);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(550);

      const scrollAfter = await page.evaluate(() => document.querySelector<HTMLElement>(".essman-root")!.scrollLeft);
      expect(scrollAfter).not.toBe(scrollBefore);

      const sel = await page.evaluate(() => (window as any).selectionInfo());
      expect(sel.type).toBe("node");
      expect(sel.nodeName).toBe("opaque_inline");
      expect(sel.from).toBe(picPos);
      expect(sel.selectedClass).toBe(true);
    } finally {
      await page.setViewportSize(origViewport);
    }
  });
});

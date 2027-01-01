import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

describe.skipIf(!chromium)("picture layout placement and sizing (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
    await page.evaluate(() => {
      const W = window as any;
      const E = W.essman;
      W.p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
      W.r = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
      W.wideInline = (wPt = 300, hPt = 100) => {
        const w = Math.round(wPt * 12700);
        const h = Math.round(hPt * 12700);
        return E.inlineRun(100).replaceAll(`cx="1270000" cy="1270000"`, `cx="${w}" cy="${h}"`);
      };
      W.wrappedPic = (wPt = 120, hPt = 80) => {
        const w = Math.round(wPt * 12700);
        const h = Math.round(hPt * 12700);
        return E.anchorRun({ wrap: '<wp:wrapSquare wrapText="bothSides"/>', sizePt: 100 })
          .replaceAll(`cx="1270000" cy="1270000"`, `cx="${w}" cy="${h}"`);
      };
      W.load = async (body: string, opts: Record<string, unknown> = {}) => {
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, opts)) });
        W.ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
      };
      W.selectPic = (which = "body"): number => {
        const v = which === "body" ? W.ed.view : W.ed.activeView;
        let found = -1;
        v.state.doc.descendants((n: any, pos: number) => {
          if (found < 0 && n.type.name === "opaque_inline") found = pos;
          return found < 0;
        });
        if (found < 0) throw new Error(`no picture in ${which}`);
        const Sel = Object.getPrototypeOf(Object.getPrototypeOf(v.state.selection)).constructor;
        v.dispatch(v.state.tr.setSelection(Sel.fromJSON(v.state.doc, { type: "node", anchor: found })));
        return found;
      };
      W.settle = async () => {
        await W.ed.layoutSettled();
        await W.ed.layoutSettled();
      };
      W.picRect = async (selector = ".essman-anchor-abs", root?: Element) => {
        const scope = root ?? W.ed.activeView.dom;
        const el = scope.querySelector(selector) as HTMLElement | null;
        if (!el) throw new Error(`no element for ${selector}`);
        const rect = el.getBoundingClientRect();
        const img = (el.querySelector("img") ?? (el.tagName === "IMG" ? el : null)) as HTMLImageElement | null;
        if (img && !img.complete) await img.decode().catch(() => {});
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          imgLoaded: !!img && img.complete && img.naturalWidth > 0,
        };
      };
      W.paperRect = (pageIndex = 0) => {
        const frames = document.querySelectorAll<HTMLElement>(".essman-frame");
        const el = frames[pageIndex] ?? W.ed.page;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      W.marginRect = (pageIndex = 0) => {
        const g = W.ed.pageGeometries()[pageIndex] ?? W.ed.pageGeometry();
        const paper = W.paperRect(pageIndex);
        const px = 96 / 72;
        return {
          left: paper.left + g.marginLeftPt * px,
          right: paper.right - g.marginRightPt * px,
          top: paper.top + g.marginTopPt * px,
          bottom: paper.bottom - g.marginBottomPt * px,
          width: (g.widthPt - g.marginLeftPt - g.marginRightPt) * px,
          height: (g.heightPt - g.marginTopPt - g.marginBottomPt) * px,
        };
      };
      W.selInfo = () => {
        const s = W.ed.activeView.state.selection;
        return { type: s.node ? "node" : "text", from: s.from, layout: W.ed.formatState().picture };
      };
    });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("changes placement between inline, behind, front in body, header and footer while keeping selection and loaded image", async () => {
    // Body (including wrapped -> each of the three)
    await page.evaluate(async () => {
      const W = window as any;
      await W.load(W.p(W.wrappedPic() + W.r("Text")));
      W.selectPic();
    });
    for (const [placement, selector] of [
      ["behind", ".essman-anchor-abs"],
      ["front", ".essman-anchor-abs"],
      ["inline", ".essman-picture img"],
      ["behind", ".essman-anchor-abs"],
    ] as const) {
      const res = await page.evaluate(
        async ({ placement, selector }) => {
          const W = window as any;
          const ok = W.ed.commands.pictureLayout({ placement });
          await W.settle();
          const sel = W.selInfo();
          const rect = await W.picRect(selector);
          return { ok, sel, rect };
        },
        { placement, selector },
      );
      expect(res.ok).toBe(true);
      expect(res.sel.type).toBe("node");
      expect(res.sel.layout.placement).toBe(placement);
      expect(res.rect.imgLoaded).toBe(true);
    }

    // Open header and open footer
    for (const kind of ["header", "footer"] as const) {
      await page.evaluate(
        async (k) => {
          const W = window as any;
          const pic = W.p(W.wideInline(120, 40) + W.r(k));
          await W.load(W.p(W.r("Body")), k === "header" ? { header: pic } : { footer: pic });
          if (!W.ed.editHeaderFooter(k, 0)) throw new Error(`${k} did not open`);
          await W.settle();
          W.selectPic("story");
        },
        kind,
      );
      for (const [placement, selector] of [
        ["behind", ".essman-anchor-abs"],
        ["front", ".essman-anchor-abs"],
        ["inline", ".essman-picture img"],
      ] as const) {
        const res = await page.evaluate(
          async ({ placement, selector }) => {
            const W = window as any;
            const ok = W.ed.commands.pictureLayout({ placement });
            await W.settle();
            return { ok, sel: W.selInfo(), rect: await W.picRect(selector) };
          },
          { placement, selector },
        );
        expect(res.ok, `${kind} -> ${placement}`).toBe(true);
        expect(res.sel.type).toBe("node");
        expect(res.sel.layout.placement).toBe(placement);
        expect(res.rect.imgLoaded).toBe(true);
      }
    }
  });

  it("aligns horizontally and vertically to page and margins within 1 px in body and header", async () => {
    const cases: Array<{
      h: { align: "left" | "center" | "right"; relativeTo: "page" | "margin" };
      v: { align: "top" | "center" | "bottom"; relativeTo: "page" | "margin" };
    }> = [
      { h: { align: "left", relativeTo: "page" }, v: { align: "top", relativeTo: "page" } },
      { h: { align: "center", relativeTo: "page" }, v: { align: "center", relativeTo: "page" } },
      { h: { align: "right", relativeTo: "page" }, v: { align: "bottom", relativeTo: "page" } },
      { h: { align: "left", relativeTo: "margin" }, v: { align: "top", relativeTo: "margin" } },
      { h: { align: "center", relativeTo: "margin" }, v: { align: "center", relativeTo: "margin" } },
      { h: { align: "right", relativeTo: "margin" }, v: { align: "bottom", relativeTo: "margin" } },
    ];

    for (const where of ["body", "header"] as const) {
      await page.evaluate(async (w) => {
        const W = window as any;
        const content = W.p(W.wideInline(120, 60) + W.r("Text"));
        if (w === "body") {
          await W.load(content);
          W.selectPic();
        } else {
          await W.load(W.p(W.r("Body")), { header: content });
          W.ed.editHeaderFooter("header", 0);
          await W.settle();
          W.selectPic("story");
        }
        W.ed.commands.pictureLayout({ placement: "front" });
        await W.settle();
      }, where);

      let prevV: { align: "top" | "center" | "bottom"; relativeTo: "page" | "margin" } | null = null;
      for (const c of cases) {
        const m = await page.evaluate(
          async ({ h, v }) => {
            const W = window as any;
            // Change horizontal alone, then vertical alone: each keeps the other.
            W.ed.commands.pictureLayout({ horizontal: h });
            const afterH = W.ed.formatState().picture;
            W.ed.commands.pictureLayout({ vertical: v });
            await W.settle();
            return {
              afterH,
              box: await W.picRect(".essman-anchor-abs"),
              paper: W.paperRect(0),
              margin: W.marginRect(0),
              layout: W.ed.formatState().picture,
            };
          },
          c,
        );
        expect(m.afterH.horizontal).toEqual(c.h);
        expect(m.afterH.vertical).toEqual(prevV);
        expect(m.layout.horizontal).toEqual(c.h);
        expect(m.layout.vertical).toEqual(c.v);
        prevV = c.v;
        const hRef = c.h.relativeTo === "page" ? m.paper : m.margin;
        const vRef = c.v.relativeTo === "page" ? m.paper : m.margin;
        const expectedLeft =
          c.h.align === "left" ? hRef.left : c.h.align === "right" ? hRef.right - m.box.width : hRef.left + (hRef.width - m.box.width) / 2;
        const expectedTop =
          c.v.align === "top" ? vRef.top : c.v.align === "bottom" ? vRef.bottom - m.box.height : vRef.top + (vRef.height - m.box.height) / 2;
        expect(Math.abs(m.box.left - expectedLeft), `${where} h=${c.h.align}/${c.h.relativeTo}`).toBeLessThanOrEqual(1);
        expect(Math.abs(m.box.top - expectedTop), `${where} v=${c.v.align}/${c.v.relativeTo}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("makes a banner fill page edge-to-edge at the top keeping proportions, in body, header (every page), and mixed sections", async () => {
    // Header banner spanning page 1 and page 2
    const hdr = await page.evaluate(async () => {
      const W = window as any;
      const body = W.p(W.r("Page 1")) + W.p('<w:r><w:br w:type="page"/></w:r>') + W.p(W.r("Page 2"));
      const header = W.p(W.wideInline(300, 100) + W.r("Header"));
      await W.load(body, { header });
      W.ed.editHeaderFooter("header", 0);
      await W.settle();
      W.selectPic("story");
      W.ed.commands.pictureLayout({ placement: "behind", pageWide: true, vertical: { align: "top", relativeTo: "page" } });
      await W.settle();
      const box1 = await W.picRect(".essman-anchor-abs");
      const paper1 = W.paperRect(0);
      W.ed.closeHeaderFooter();
      await W.settle();
      const frames = [...document.querySelectorAll<HTMLElement>(".essman-frame .essman-header .essman-anchor-abs")];
      const box2 = await W.picRect(".essman-anchor-abs", frames[1]?.parentElement ?? undefined);
      const paper2 = W.paperRect(1);
      return { box1, paper1, box2, paper2, frameCount: frames.length };
    });
    expect(hdr.frameCount).toBe(2);
    expect(Math.abs(hdr.box1.left - hdr.paper1.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(hdr.box1.right - hdr.paper1.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(hdr.box1.top - hdr.paper1.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(hdr.box1.width / hdr.box1.height - 3)).toBeLessThan(0.05);
    expect(Math.abs(hdr.box2.left - hdr.paper2.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(hdr.box2.right - hdr.paper2.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(hdr.box2.top - hdr.paper2.top)).toBeLessThanOrEqual(1);

    // Body banner in a two-section document with different page widths (section 0 is A4 landscape 842pt, section 1 is Letter 612pt)
    const sec = await page.evaluate(async () => {
      const W = window as any;
      const wideSect = `<w:sectPr><w:pgSz w:w="16840" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>`;
      const body = W.p(W.wideInline(300, 100) + W.r("Wide"), wideSect) + W.p(W.r("Normal"));
      await W.load(body);
      W.selectPic();
      W.ed.commands.pictureLayout({ placement: "behind", pageWide: true, vertical: { align: "top", relativeTo: "page" } });
      await W.settle();
      return {
        box: await W.picRect(".essman-anchor-abs"),
        paper: W.paperRect(0),
        layout: W.ed.formatState().picture,
        widthPt: W.ed.pageGeometries()[0].widthPt,
      };
    });
    expect(sec.widthPt).toBeCloseTo(842, 0);
    expect(sec.layout.pageWide).toBe(true);
    expect(Math.abs(sec.box.left - sec.paper.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(sec.box.right - sec.paper.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(sec.box.top - sec.paper.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(sec.box.width / sec.box.height - 3)).toBeLessThan(0.05);
  });
});

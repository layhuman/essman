import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { build } from "esbuild";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch } from "../../../test/browser/harness.js";
import { anchorRun, inlineRun } from "../../../test/build-docx.js";
import {
  buildPictureLayoutChange,
  createPictureLayoutState,
  PICTURE_LAYOUT_REFUSED,
} from "../src/PictureLayout.js";

const chromium = findChromium();

const P = (inner: string) => `<w:p>${inner}</w:p>`;
const R = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;

const INLINE_WIDE = (wPt = 300, hPt = 100) => {
  const w = Math.round(wPt * 12700);
  const h = Math.round(hPt * 12700);
  return inlineRun(100).replaceAll(`cx="1270000" cy="1270000"`, `cx="${w}" cy="${h}"`);
};

const FLOATING_PIC = (o: {
  behind?: boolean;
  wrap?: string;
  h?: string;
  v?: string;
  hFrom?: string;
  vFrom?: string;
  wPt?: number;
  hPt?: number;
} = {}) => {
  const w = Math.round((o.wPt ?? 200) * 12700);
  const h = Math.round((o.hPt ?? 80) * 12700);
  return anchorRun({
    behind: o.behind ?? true,
    wrap: o.wrap ?? "<wp:wrapNone/>",
    h: o.h,
    v: o.v,
    hFrom: o.hFrom,
    vFrom: o.vFrom,
    sizePt: 100,
  }).replaceAll(`cx="1270000" cy="1270000"`, `cx="${w}" cy="${h}"`);
};

const BODY_INLINE = P(INLINE_WIDE(300, 100) + R("Text around picture."));
const BODY_ALIGNED = P(
  FLOATING_PIC({
    behind: false,
    hFrom: "page",
    h: "<wp:align>center</wp:align>",
    vFrom: "margin",
    v: "<wp:align>bottom</wp:align>",
  }) + R("Aligned picture."),
);
const BODY_OFFSET = P(
  FLOATING_PIC({
    behind: true,
    hFrom: "column",
    h: "<wp:posOffset>127000</wp:posOffset>",
    vFrom: "paragraph",
    v: "<wp:posOffset>254000</wp:posOffset>",
  }) + R("Offset picture."),
);
const BODY_WRAPPED = P(
  FLOATING_PIC({
    behind: false,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
    hFrom: "margin",
    h: "<wp:align>right</wp:align>",
    vFrom: "page",
    v: "<wp:align>top</wp:align>",
  }) + R("Wrapped picture."),
);
const BODY_PAGE_WIDE = P(
  FLOATING_PIC({
    behind: true,
    hFrom: "page",
    h: "<wp:align>left</wp:align>",
    vFrom: "page",
    v: "<wp:align>top</wp:align>",
    wPt: 612,
    hPt: 120,
  }) + R("Banner picture."),
);
const BODY_PAGE_WIDE_OFFSET = P(
  FLOATING_PIC({
    behind: true,
    hFrom: "column",
    h: "<wp:posOffset>0</wp:posOffset>",
    vFrom: "page",
    v: "<wp:align>top</wp:align>",
    wPt: 612,
    hPt: 120,
  }) + R("Shifted banner picture."),
);
const BODY_LOCKED = `<w:sdt><w:sdtPr><w:id w:val="1"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${BODY_INLINE}</w:sdtContent></w:sdt>`;

const PNG_1PX = Array.from(
  Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)),
);

describe("PictureLayout helpers", () => {
  it("builds a minimal change containing only the fields the user changed", () => {
    const base = createPictureLayoutState({
      placement: "behind",
      horizontal: { align: "center", relativeTo: "page" },
      vertical: { align: "top", relativeTo: "margin" },
      pageWide: false,
    });
    expect(buildPictureLayoutChange(base)).toEqual({});
    expect(
      buildPictureLayoutChange({
        ...base,
        verticalAlign: "bottom",
        dirty: { ...base.dirty, vertical: true },
      }),
    ).toEqual({ vertical: { align: "bottom", relativeTo: "margin" } });
    expect(
      buildPictureLayoutChange({
        ...base,
        placement: "inline",
        horizontalAlign: "left",
        pageWide: true,
        dirty: { placement: true, horizontal: true, vertical: true, pageWide: true },
      }),
    ).toEqual({ placement: "inline" });
  });
});

type ErrorPage = Page & { errors: string[] };

let bundle: Promise<string> | undefined;
const reactBundle = () =>
  (bundle ??= build({
    entryPoints: [join(__dirname, "entry.tsx")],
    bundle: true,
    format: "iife",
    write: false,
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text));

describe.skipIf(!chromium)("toolbar picture layout panel (Chromium)", () => {
  let browser: Browser;
  let page: ErrorPage;

  beforeAll(async () => {
    browser = await launch();
  }, 60_000);
  afterEach(async () => {
    if (!page) return;
    const p = page;
    page = undefined as unknown as ErrorPage;
    expect(p.errors, "the page stayed clean").toEqual([]);
    await p.context().close();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function mount(opts: { body?: string; header?: string; editable?: boolean; width?: number; height?: number } = {}): Promise<void> {
    const context = await browser.newContext({ viewport: { width: opts.width ?? 1280, height: opts.height ?? 800 } });
    const p = (await context.newPage()) as ErrorPage;
    p.errors = [];
    p.on("pageerror", (e) => p.errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") p.errors.push(m.text());
    });
    await p.route("http://localhost/", (route) =>
      route.fulfill({ body: `<!doctype html><html><body style="margin:0"><div id="m" style="height:100vh"></div></body></html>`, contentType: "text/html" }),
    );
    await p.goto("http://localhost/");
    await p.addScriptTag({ content: await reactBundle() });
    await p.evaluate(() => {
      const W = window as any;
      W.selectPic = () => {
        const v = W.ed.activeView;
        let found = -1;
        v.state.doc.descendants((n: any, pos: number) => {
          if (found < 0 && n.type.name === "opaque_inline") found = pos;
          return found < 0;
        });
        if (found < 0) throw new Error("no picture in active view");
        const Sel = Object.getPrototypeOf(Object.getPrototypeOf(v.state.selection)).constructor;
        v.dispatch(v.state.tr.setSelection(Sel.fromJSON(v.state.doc, { type: "node", anchor: found })));
        return found;
      };
      W.selInfo = () => {
        const s = W.ed.activeView.state.selection;
        return { type: s.node ? "node" : "text", from: s.from, layout: W.ed.formatState().picture };
      };
      W.panelInfo = () => {
        const form = document.querySelector("form.essman-picture-layout") as HTMLFormElement | null;
        if (!form) return null;
        const card = form.closest(".essman-toolbar-card") as HTMLElement;
        const alert = form.querySelector("[role='alert']");
        const pressed = (label: string) =>
          Array.from(form.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)?.getAttribute("aria-pressed");
        const hAlign = form.querySelector("select[id$='-h-align']") as HTMLSelectElement;
        const hRel = form.querySelector("select[id$='-h-rel']") as HTMLSelectElement;
        const vAlign = form.querySelector("select[id$='-v-align']") as HTMLSelectElement;
        const vRel = form.querySelector("select[id$='-v-rel']") as HTMLSelectElement;
        const pageWide = form.querySelector("input[type='checkbox']") as HTMLInputElement;
        const controls = Array.from(form.querySelectorAll("select, button, label.ps-check"));
        const textControls = Array.from(form.querySelectorAll("select, button, label"));
        return {
          inlinePressed: pressed("In line with text"),
          behindPressed: pressed("Behind text"),
          frontPressed: pressed("In front of text"),
          hAlign: hAlign.value,
          hAlignDisabled: hAlign.disabled,
          hHasCurrent: Array.from(hAlign.options).some((o) => o.value === "current"),
          hRel: hRel.value,
          hRelDisabled: hRel.disabled,
          vAlign: vAlign.value,
          vAlignDisabled: vAlign.disabled,
          vHasCurrent: Array.from(vAlign.options).some((o) => o.value === "current"),
          vRel: vRel.value,
          vRelDisabled: vRel.disabled,
          pageWideChecked: pageWide.checked,
          pageWideDisabled: pageWide.disabled,
          error: alert?.textContent ?? null,
          rect: card.getBoundingClientRect().toJSON(),
          minControlHeight: Math.min(...controls.map((c) => c.getBoundingClientRect().height)),
          minFontSize: Math.min(...textControls.map((c) => parseFloat(getComputedStyle(c).fontSize))),
          errorFontSize: alert ? parseFloat(getComputedStyle(alert).fontSize) : null,
          focusInside: form.contains(document.activeElement),
          focusedText: document.activeElement?.textContent?.trim() ?? null,
        };
      };
      W.spyPictureLayout = () => {
        W.layoutCalls = [];
        const orig = W.ed.commands.pictureLayout;
        W.ed.commands.pictureLayout = (change: unknown) => {
          W.layoutCalls.push(structuredClone(change));
          return orig(change);
        };
      };
    });
    await p.evaluate((o) => window.mountView(o), { body: opts.body ?? BODY_INLINE, header: opts.header, editable: opts.editable });
    await p.evaluate(async () => {
      await (window as any).ed.layoutSettled();
      await (window as any).ed.layoutSettled();
    });
    page = p;
  }

  const layoutButton = () => page.getByRole("button", { name: "Picture layout", exact: true });
  const pageSetupButton = () => page.getByRole("button", { name: "Page setup", exact: true });
  const form = () => page.getByRole("form", { name: "Picture layout", exact: true });
  const panelInfo = () => page.evaluate(() => (window as any).panelInfo());
  const selectPic = () => page.evaluate(() => (window as any).selectPic());
  const selInfo = () => page.evaluate(() => (window as any).selInfo());
  const documentHasFocus = () => page.evaluate(() => (window as any).ed.activeView.hasFocus());
  const noPanel = async () => {
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => document.querySelector("form.essman-picture-layout"))).toBeNull();
  };

  it("disables the button without a selected picture or when read-only, and updates in an open header", async () => {
    await mount({ body: BODY_INLINE, header: "Header text" });
    expect(await layoutButton().isDisabled()).toBe(true);

    await selectPic();
    await page.waitForTimeout(50);
    expect(await layoutButton().isDisabled()).toBe(false);

    // Open header: no picture selected inside header yet.
    expect(await page.evaluate(() => (window as any).ed.editHeaderFooter("header", 0))).toBe(true);
    await page.waitForTimeout(50);
    expect(await layoutButton().isDisabled()).toBe(true);

    // Insert a picture into the open header and select it.
    await page.evaluate((bytes) => {
      const ed = (window as any).ed;
      ed.commands.image(new Uint8Array(bytes), "png", 100, 40);
    }, PNG_1PX);
    await page.waitForTimeout(50);
    await selectPic();
    await page.waitForTimeout(50);
    expect(await layoutButton().isDisabled()).toBe(false);

    await page.context().close();
    await mount({ body: BODY_INLINE, editable: false });
    await selectPic();
    await page.waitForTimeout(50);
    expect(await layoutButton().isDisabled()).toBe(true);
  }, 30_000);

  it("shows the right values and disabled controls for inline, aligned, offset, wrapped and page-wide pictures", async () => {
    // In line
    await mount({ body: BODY_INLINE });
    await selectPic();
    await layoutButton().click();
    const inlineInfo = await panelInfo();
    expect(inlineInfo).toMatchObject({
      inlinePressed: "true",
      behindPressed: "false",
      frontPressed: "false",
      hAlign: "current",
      hHasCurrent: true,
      hAlignDisabled: true,
      hRelDisabled: true,
      vAlign: "current",
      vHasCurrent: true,
      vAlignDisabled: true,
      vRelDisabled: true,
      pageWideChecked: false,
      pageWideDisabled: true,
      focusInside: true,
    });
    expect(inlineInfo.minControlHeight).toBeGreaterThanOrEqual(28);
    expect(inlineInfo.minFontSize).toBeGreaterThanOrEqual(12);
    expect(await layoutButton().getAttribute("aria-expanded")).toBe("true");
    await page.context().close();

    // Aligned
    await mount({ body: BODY_ALIGNED });
    await selectPic();
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      inlinePressed: "false",
      behindPressed: "false",
      frontPressed: "true",
      hAlign: "center",
      hHasCurrent: false,
      hAlignDisabled: false,
      hRel: "page",
      hRelDisabled: false,
      vAlign: "bottom",
      vHasCurrent: false,
      vAlignDisabled: false,
      vRel: "margin",
      vRelDisabled: false,
      pageWideChecked: false,
      pageWideDisabled: false,
    });
    await page.context().close();

    // Offset
    await mount({ body: BODY_OFFSET });
    await selectPic();
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      inlinePressed: "false",
      behindPressed: "true",
      frontPressed: "false",
      hAlign: "current",
      hHasCurrent: true,
      hAlignDisabled: false,
      hRelDisabled: true,
      vAlign: "current",
      vHasCurrent: true,
      vAlignDisabled: false,
      vRelDisabled: true,
      pageWideChecked: false,
      pageWideDisabled: false,
    });
    await page.context().close();

    // Wrapped
    await mount({ body: BODY_WRAPPED });
    await selectPic();
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      inlinePressed: "false",
      behindPressed: "false",
      frontPressed: "false",
      hAlign: "right",
      hHasCurrent: false,
      hAlignDisabled: true,
      hRel: "margin",
      hRelDisabled: true,
      vAlign: "top",
      vHasCurrent: false,
      vAlignDisabled: true,
      vRel: "page",
      vRelDisabled: true,
      pageWideChecked: false,
      pageWideDisabled: true,
    });
    await page.context().close();

    // Already page-wide
    await mount({ body: BODY_PAGE_WIDE });
    await selectPic();
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      behindPressed: "true",
      hAlign: "left",
      hRel: "page",
      hAlignDisabled: true,
      hRelDisabled: true,
      pageWideChecked: true,
      pageWideDisabled: true,
    });
  }, 30_000);

  it("lets a page-wide picture not at the page's left edge be moved there or aligned horizontally", async () => {
    await mount({ body: BODY_PAGE_WIDE_OFFSET });
    await selectPic();
    await page.evaluate(() => (window as any).spyPictureLayout());

    // Values shown: checkbox unticked and enabled, horizontal shows Current position and is usable.
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      behindPressed: "true",
      hAlign: "current",
      hHasCurrent: true,
      hAlignDisabled: false,
      hRelDisabled: true,
      pageWideChecked: false,
      pageWideDisabled: false,
    });

    // Choosing Right, Margins without ticking sends only horizontal.
    await form().getByLabel("Horizontal", { exact: true }).selectOption("right");
    await form().getByLabel("Horizontal relative to").selectOption("margin");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await page.evaluate(() => (window as any).layoutCalls)).toEqual([
      { horizontal: { align: "right", relativeTo: "margin" } },
    ]);
    expect((await selInfo()).layout).toMatchObject({
      pageWide: true,
      horizontal: { align: "right", relativeTo: "margin" },
    });

    // Reopen: still not at left of page, so checkbox is still unticked and enabled.
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      hAlign: "right",
      hRel: "margin",
      hAlignDisabled: false,
      hRelDisabled: false,
      pageWideChecked: false,
      pageWideDisabled: false,
    });

    // Ticking "As wide as the page" and Apply sends pageWide: true and moves it to Left, Page.
    await form().getByLabel("As wide as the page").check();
    expect(await panelInfo()).toMatchObject({
      pageWideChecked: true,
      hAlign: "left",
      hRel: "page",
      hAlignDisabled: true,
      hRelDisabled: true,
    });
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await page.evaluate(() => (window as any).layoutCalls)).toEqual([
      { horizontal: { align: "right", relativeTo: "margin" } },
      { pageWide: true },
    ]);
    expect((await selInfo()).layout).toMatchObject({
      pageWide: true,
      horizontal: { align: "left", relativeTo: "page" },
    });

    // Now it really is left of the page, so the checkbox is ticked and disabled.
    await layoutButton().click();
    expect(await panelInfo()).toMatchObject({
      hAlign: "left",
      hRel: "page",
      hAlignDisabled: true,
      hRelDisabled: true,
      pageWideChecked: true,
      pageWideDisabled: true,
    });
  }, 30_000);

  it("changes between all three placements and keeps the picture selected", async () => {
    await mount({ body: BODY_WRAPPED });
    await selectPic();
    for (const [label, expected] of [
      ["Behind text", "behind"],
      ["In front of text", "front"],
      ["In line with text", "inline"],
    ] as const) {
      await layoutButton().click();
      await form().getByRole("button", { name: label }).click();
      await form().getByRole("button", { name: "Apply" }).click();
      await noPanel();
      const info = await selInfo();
      expect(info.type).toBe("node");
      expect(info.layout?.placement).toBe(expected);
    }
  }, 30_000);

  it("turns an inline picture into a full-width top banner in one Apply and reverts in one Undo", async () => {
    await mount({ body: BODY_INLINE });
    await selectPic();
    await page.evaluate(() => (window as any).spyPictureLayout());
    await layoutButton().click();
    await form().getByRole("button", { name: "Behind text" }).click();
    await form().getByLabel("Vertical", { exact: true }).selectOption("top");
    await form().getByLabel("Vertical relative to").selectOption("page");
    await form().getByLabel("As wide as the page").check();

    // Ticking page-wide disables horizontal controls and shows Left / Page.
    expect(await panelInfo()).toMatchObject({
      pageWideChecked: true,
      hAlign: "left",
      hRel: "page",
      hAlignDisabled: true,
      hRelDisabled: true,
    });

    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();

    const calls = await page.evaluate(() => (window as any).layoutCalls);
    expect(calls).toEqual([
      {
        placement: "behind",
        vertical: { align: "top", relativeTo: "page" },
        pageWide: true,
      },
    ]);
    const after = await selInfo();
    expect(after.type).toBe("node");
    expect(after.layout).toEqual({
      placement: "behind",
      horizontal: { align: "left", relativeTo: "page" },
      vertical: { align: "top", relativeTo: "page" },
      pageWide: true,
    });

    // One Undo takes back the whole banner change.
    await page.evaluate(() => (window as any).ed.commands.undo());
    await page.evaluate(async () => (window as any).ed.layoutSettled());
    expect((await selInfo()).layout?.placement).toBe("inline");
  }, 30_000);

  it("does not send an untouched direction and skips calling the command when nothing changed", async () => {
    await mount({ body: BODY_ALIGNED });
    await selectPic();
    await page.evaluate(() => (window as any).spyPictureLayout());

    // No change -> closes without calling pictureLayout.
    await layoutButton().click();
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await page.evaluate(() => (window as any).layoutCalls)).toEqual([]);

    // Change only Vertical -> Horizontal and placement are omitted.
    await layoutButton().click();
    await form().getByLabel("Vertical", { exact: true }).selectOption("center");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await page.evaluate(() => (window as any).layoutCalls)).toEqual([
      { vertical: { align: "center", relativeTo: "margin" } },
    ]);
  }, 30_000);

  it("shows a refusal alert for a locked content control, keeps focus on Apply, and still closes on Escape", async () => {
    await mount({ body: BODY_LOCKED });
    await selectPic();
    await layoutButton().click();
    await form().getByRole("button", { name: "Behind text" }).click();
    await form().getByRole("button", { name: "Apply" }).click();
    const refused = await panelInfo();
    expect(refused).not.toBeNull();
    expect(refused.error).toBe(PICTURE_LAYOUT_REFUSED);
    expect(refused.errorFontSize).toBeGreaterThanOrEqual(12);
    expect(refused.focusInside).toBe(true);
    expect(refused.focusedText).toBe("Apply");
    expect((await selInfo()).layout?.placement).toBe("inline");

    // Because focus returned to Apply, Escape still closes the panel.
    await page.keyboard.press("Escape");
    await noPanel();
    expect(await documentHasFocus()).toBe(true);
    expect((await selInfo()).type).toBe("node");
  }, 30_000);

  it("applies on Enter, cancels on Escape, closes on outside press, and closes the other toolbar card", async () => {
    await mount({ body: BODY_ALIGNED });
    await selectPic();

    // Opening Picture layout closes Page setup.
    await pageSetupButton().click();
    expect(await page.evaluate(() => document.querySelector("form.essman-page-setup:not(.essman-picture-layout)"))).not.toBeNull();
    await layoutButton().click();
    expect(await page.evaluate(() => document.querySelector("form.essman-page-setup:not(.essman-picture-layout)"))).toBeNull();
    expect(await page.evaluate(() => document.querySelector("form.essman-picture-layout"))).not.toBeNull();

    // Enter from a select applies and returns focus to document.
    await form().getByLabel("Horizontal", { exact: true }).focus();
    await form().getByLabel("Horizontal", { exact: true }).selectOption("right");
    await page.keyboard.press("Enter");
    await noPanel();
    expect((await selInfo()).layout?.horizontal).toEqual({ align: "right", relativeTo: "page" });
    expect(await documentHasFocus()).toBe(true);
    expect((await selInfo()).type).toBe("node");

    // Escape cancels without changing and returns focus.
    await layoutButton().click();
    await form().getByLabel("Horizontal", { exact: true }).selectOption("left");
    await page.keyboard.press("Escape");
    await noPanel();
    expect((await selInfo()).layout?.horizontal).toEqual({ align: "right", relativeTo: "page" });
    expect(await documentHasFocus()).toBe(true);

    // Press outside closes without changing.
    await layoutButton().click();
    await form().getByLabel("Horizontal", { exact: true }).selectOption("left");
    const box = await page.locator(".essman-toolbar-card").boundingBox();
    if (!box) throw new Error("picture layout card is missing");
    await page.mouse.click(box.x + box.width + 40, box.y + 40);
    await noPanel();
    expect((await selInfo()).layout?.horizontal).toEqual({ align: "right", relativeTo: "page" });
  }, 30_000);

  it("stays inside the window with no extra sideways scroll at 360x640, 768x1024 and 1280x800", async () => {
    await mount({ body: BODY_LOCKED, width: 1280, height: 800 });
    await selectPic();
    const viewports = [
      { width: 1280, height: 800 },
      { width: 768, height: 1024 },
      { width: 360, height: 640 },
    ];
    const sidewaysScroll = () =>
      page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const closed: Record<string, number> = {};
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      closed[`${vp.width}x${vp.height}`] = await sidewaysScroll();
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await layoutButton().click();
    // Trigger refusal so the card is at its tallest.
    await form().getByRole("button", { name: "Behind text" }).click();
    await form().getByRole("button", { name: "Apply" }).click();
    for (const vp of viewports) {
      const key = `${vp.width}x${vp.height}`;
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const info = await panelInfo();
      expect(info, key).not.toBeNull();
      expect(info.error, `${key}: error shown`).toBe(PICTURE_LAYOUT_REFUSED);
      expect(info.rect.left, `${key}: left`).toBeGreaterThanOrEqual(0);
      expect(info.rect.right, `${key}: right`).toBeLessThanOrEqual(vp.width);
      expect(info.rect.top, `${key}: top`).toBeGreaterThanOrEqual(0);
      expect(info.rect.bottom, `${key}: bottom`).toBeLessThanOrEqual(vp.height);
      expect(await sidewaysScroll(), `${key}: scroll`).toBe(closed[key]);
      const footer = await page.evaluate(() => {
        const form = document.querySelector("form.essman-picture-layout")!;
        const f = form.querySelector(".ps-footer")!.getBoundingClientRect();
        return { top: f.top, bottom: f.bottom };
      });
      expect(footer.top, `${key}: footer top`).toBeGreaterThanOrEqual(0);
      expect(footer.bottom, `${key}: footer bottom`).toBeLessThanOrEqual(vp.height);
    }
  }, 30_000);
});

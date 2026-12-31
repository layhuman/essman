import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { build } from "esbuild";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch } from "../../../test/browser/harness.js";
import {
  createPageSetupState,
  detectMarginPreset,
  detectPaperSize,
  formatInches,
  PAGE_SETUP_REFUSED,
  parseInches,
  selectMarginPreset,
  setOrientation,
  syncOrientationToSize,
} from "../src/PageSetup.js";

const chromium = findChromium();

const P = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const ONE_SECTION = [P("Intro text with selectable words."), P("Second paragraph.")].join("");
// Section 0: A4 portrait with distinct margins (top 0.5", right 0.75", bottom 1", left 1.5").
// Section 1: Letter portrait with Normal (1") margins (from buildDocx).
const TWO_SECTIONS = [
  `<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="1080" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:pPr><w:r><w:t xml:space="preserve">First section words.</w:t></w:r></w:p>`,
  P("Second section words."),
].join("");
// Section 0: Letter landscape.
// Section 1: Letter portrait (from buildDocx).
const MIXED_ORIENTATIONS = [
  `<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:pPr><w:r><w:t xml:space="preserve">Landscape section.</w:t></w:r></w:p>`,
  P("Portrait section."),
].join("");

describe("PageSetup helpers", () => {
  it("formats and parses inches", () => {
    expect(formatInches(612)).toBe("8.50");
    expect(formatInches(595.3)).toBe("8.27");
    expect(parseInches("8.5")).toBe(612);
    expect(parseInches(" 1.25 ")).toBe(90);
    expect(parseInches("")).toBeNull();
    expect(parseInches("   ")).toBeNull();
    expect(parseInches("abc")).toBeNull();
    expect(parseInches("12px")).toBeNull();
  });

  it("recognises paper sizes within 0.5 pt in either orientation", () => {
    expect(detectPaperSize(612, 792)).toBe("letter");
    expect(detectPaperSize(792, 612)).toBe("letter");
    expect(detectPaperSize(612.4, 791.6)).toBe("letter");
    expect(detectPaperSize(612, 1008)).toBe("legal");
    expect(detectPaperSize(595.3, 841.9)).toBe("a4");
    expect(detectPaperSize(841.9, 595.3)).toBe("a4");
    expect(detectPaperSize(419.55, 595.3)).toBe("a5");
    expect(detectPaperSize(500, 700)).toBe("custom");
  });

  it("recognises margin presets within 0.5 pt", () => {
    expect(detectMarginPreset(72, 72, 72, 72)).toBe("normal");
    expect(detectMarginPreset(36, 36, 36, 36)).toBe("narrow");
    expect(detectMarginPreset(72, 54, 72, 54)).toBe("moderate");
    expect(detectMarginPreset(72, 144, 72, 144)).toBe("wide");
    expect(detectMarginPreset(72, 72, 72, 72.4)).toBe("normal");
    expect(detectMarginPreset(72, 72, 72, 100)).toBe("custom");
  });

  it("turns dimensions and margins when switching orientation, keeping untouched flags clean", () => {
    const start = createPageSetupState({
      widthPt: 612,
      heightPt: 792,
      orientation: "portrait",
      marginTopPt: 36,
      marginRightPt: 54,
      marginBottomPt: 72,
      marginLeftPt: 108,
    });
    const landscape = setOrientation(start, "landscape");
    expect(landscape.orientation).toBe("landscape");
    expect(landscape.width).toBe("11.00");
    expect(landscape.height).toBe("8.50");
    // Portrait -> landscape: [left, top, right, bottom].
    expect([landscape.marginTop, landscape.marginRight, landscape.marginBottom, landscape.marginLeft]).toEqual(["1.50", "0.50", "0.75", "1.00"]);
    expect(Object.values(landscape.dirty).every((v) => !v)).toBe(true);

    // The list of margins names what the fields show.
    expect(setOrientation(selectMarginPreset(start, "moderate"), "landscape").marginPreset).toBe("custom");
    expect(setOrientation(selectMarginPreset(start, "narrow"), "landscape").marginPreset).toBe("narrow");

    const back = setOrientation(landscape, "portrait");
    expect(back.orientation).toBe("portrait");
    expect(back.width).toBe("8.50");
    expect(back.height).toBe("11.00");
    expect([back.marginTop, back.marginRight, back.marginBottom, back.marginLeft]).toEqual(["0.50", "0.75", "1.00", "1.50"]);
  });

  it("leaves the margins of a square page alone, and keeps the sign of a typed margin", () => {
    const margins = { marginTopPt: 36, marginRightPt: 54, marginBottomPt: 72, marginLeftPt: 108 };
    const square = createPageSetupState({ widthPt: 720, heightPt: 720, orientation: "portrait", ...margins });
    const shown = ["0.50", "0.75", "1.00", "1.50"];
    const values = (s: typeof square) => [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft];
    expect(values(setOrientation(square, "landscape"))).toEqual(shown);
    const wide = syncOrientationToSize({ ...square, width: "12", exact: { heightPt: 720 }, dirty: { ...square.dirty, width: true } });
    expect([wide.orientation, wide.width, wide.height]).toEqual(["landscape", "12", "10.00"]);
    expect(values(wide)).toEqual(shown);

    const start = createPageSetupState({ widthPt: 612, heightPt: 792, orientation: "portrait", ...margins });
    const typed = { ...start, marginLeft: "-1", dirty: { ...start.dirty, marginLeft: true } };
    expect(setOrientation(setOrientation(typed, "landscape"), "portrait").marginLeft).toBe("-1");
    // One that comes from the document becomes 0 at the top, as in the document.
    const outside = createPageSetupState({ widthPt: 612, heightPt: 792, orientation: "portrait", ...margins, marginLeftPt: -15 });
    expect(setOrientation(outside, "landscape").marginTop).toBe("0.00");
  });

  it("syncs orientation and turns margins when typed sides imply the other way round", () => {
    const start = createPageSetupState({
      widthPt: 612,
      heightPt: 792,
      orientation: "portrait",
      marginTopPt: 36,
      marginRightPt: 54,
      marginBottomPt: 72,
      marginLeftPt: 108,
    });
    const wide = syncOrientationToSize({
      ...start,
      width: "11",
      height: "8.5",
      exact: {},
      dirty: { ...start.dirty, width: true, height: true },
    });
    expect(wide.orientation).toBe("landscape");
    expect(wide.width).toBe("11");
    expect(wide.height).toBe("8.5");
    expect([wide.marginTop, wide.marginRight, wide.marginBottom, wide.marginLeft]).toEqual(["1.50", "0.50", "0.75", "1.00"]);
    expect(wide.dirty.width).toBe(true);
    expect(wide.dirty.height).toBe(true);

    // Square sides keep the current orientation.
    const sqInput = {
      ...wide,
      width: "8",
      height: "8",
    };
    const square = syncOrientationToSize(sqInput);
    expect(square).toBe(sqInput);
    expect(square.orientation).toBe("landscape");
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

describe.skipIf(!chromium)("toolbar page setup panel (Chromium)", () => {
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
      W.at = (text: string): number => {
        let found = -1;
        W.ed.activeView.state.doc.descendants((n: any, pos: number) => {
          if (found < 0 && n.isText && n.text.includes(text)) found = pos + n.text.indexOf(text);
          return found < 0;
        });
        if (found < 0) throw new Error(`not found: ${text}`);
        return found;
      };
      W.select = (from: number, to: number) => {
        const v = W.ed.activeView;
        const Sel = v.state.selection.constructor;
        v.dispatch(v.state.tr.setSelection(Sel.create(v.state.doc, from, to)));
      };
      W.pointAt = (pos: number) => {
        const r = W.ed.activeView.coordsAtPos(pos);
        return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
      };
      W.selection = () => {
        const s = W.ed.activeView.state.selection;
        return { from: s.from, to: s.to, empty: s.empty };
      };
      W.panelInfo = () => {
        const form = document.querySelector("form.essman-page-setup") as HTMLFormElement | null;
        if (!form) return null;
        const card = form.closest(".essman-toolbar-card") as HTMLElement;
        const alert = form.querySelector("[role='alert']");
        const label = (name: string) =>
          Array.from(form.querySelectorAll("label")).find((l) => l.textContent?.trim() === name)?.getAttribute("for");
        const val = (name: string) => {
          const id = label(name);
          const el = id ? (document.getElementById(id) as HTMLInputElement | HTMLSelectElement) : null;
          return el ? el.value : null;
        };
        const controls = Array.from(form.querySelectorAll("input, select, button"));
        return {
          paperSize: val("Paper size"),
          width: val("Width (in)"),
          height: val("Height (in)"),
          margins: val("Margins"),
          top: val("Top (in)"),
          bottom: val("Bottom (in)"),
          left: val("Left (in)"),
          right: val("Right (in)"),
          scope: val("Apply to"),
          portraitPressed: form.querySelector("button:nth-of-type(1)")?.getAttribute("aria-pressed"),
          landscapePressed: form.querySelector("button:nth-of-type(2)")?.getAttribute("aria-pressed"),
          error: alert?.textContent ?? null,
          rect: card.getBoundingClientRect().toJSON(),
          minControlHeight: Math.min(...controls.map((c) => c.getBoundingClientRect().height)),
          minFontSize: Math.min(...controls.map((c) => parseFloat(getComputedStyle(c).fontSize))),
          errorFontSize: alert ? parseFloat(getComputedStyle(alert).fontSize) : null,
          focusInside: form.contains(document.activeElement),
        };
      };
    });
    await p.evaluate((o) => window.mountView(o), { body: opts.body ?? ONE_SECTION, header: opts.header, editable: opts.editable });
    await p.evaluate(async () => (window as any).ed.layoutSettled());
    page = p;
  }

  const pageSetupButton = () => page.getByRole("button", { name: "Page setup", exact: true });
  const form = () => page.getByRole("form", { name: "Page setup", exact: true });
  const panelInfo = () => page.evaluate(() => (window as any).panelInfo());
  const noPanel = async () => {
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => document.querySelector("form.essman-page-setup"))).toBeNull();
  };
  const pageSetup = (section?: number) => page.evaluate((s) => (window as any).ed.pageSetup(s), section);
  const documentHasFocus = () => page.evaluate(() => (window as any).ed.activeView.hasFocus());
  const placeCursorIn = async (word: string) => {
    const point = await page.evaluate((w) => (window as any).pointAt((window as any).at(w)), word);
    await page.mouse.click(point.x, point.y);
  };

  it("opens with the current document values, keeps the selection, and hides Apply to for one section", async () => {
    await mount();
    const point = await page.evaluate(() => (window as any).pointAt((window as any).at("selectable")));
    await page.mouse.click(point.x, point.y);
    await page.evaluate(() => {
      const W = window as any;
      W.select(W.at("selectable"), W.at("selectable") + "selectable".length);
    });
    const wanted = await page.evaluate(() => (window as any).selection());

    await pageSetupButton().click();
    const info = await panelInfo();
    expect(info).toMatchObject({
      paperSize: "letter",
      width: "8.50",
      height: "11.00",
      portraitPressed: "true",
      landscapePressed: "false",
      margins: "normal",
      top: "1.00",
      bottom: "1.00",
      left: "1.00",
      right: "1.00",
      scope: null,
      error: null,
      focusInside: true,
    });
    expect(info.minControlHeight).toBeGreaterThanOrEqual(28);
    expect(info.minFontSize).toBeGreaterThanOrEqual(12);
    expect(await page.evaluate(() => (window as any).selection())).toEqual(wanted);
    expect(await pageSetupButton().getAttribute("aria-expanded")).toBe("true");
  }, 30_000);

  it("applies every paper size preset and every margin preset", async () => {
    await mount();
    const sizes: [string, number, number][] = [
      ["legal", 612, 1008],
      ["a4", 595.3, 841.9],
      ["a5", 419.55, 595.3],
      ["letter", 612, 792],
    ];
    for (const [key, w, h] of sizes) {
      await pageSetupButton().click();
      await form().getByLabel("Paper size").selectOption(key);
      await form().getByRole("button", { name: "Apply" }).click();
      await noPanel();
      const s = await pageSetup();
      expect(Math.abs(s.widthPt - w), key).toBeLessThanOrEqual(0.1);
      expect(Math.abs(s.heightPt - h), key).toBeLessThanOrEqual(0.1);
    }

    const margins: [string, number, number, number, number][] = [
      ["narrow", 36, 36, 36, 36],
      ["moderate", 72, 54, 72, 54],
      ["wide", 72, 144, 72, 144],
      ["normal", 72, 72, 72, 72],
    ];
    for (const [key, t, r, b, l] of margins) {
      await pageSetupButton().click();
      await form().getByLabel("Margins").selectOption(key);
      await form().getByRole("button", { name: "Apply" }).click();
      await noPanel();
      const s = await pageSetup();
      expect([s.marginTopPt, s.marginRightPt, s.marginBottomPt, s.marginLeftPt], key).toEqual([t, r, b, l]);
    }
  }, 30_000);

  it("supports a custom size and switches Paper size to Custom when typing", async () => {
    await mount();
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("7.50");
    await form().getByLabel("Height (in)").fill("9.25");
    expect((await panelInfo()).paperSize).toBe("custom");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s = await pageSetup();
    expect(s.widthPt).toBeCloseTo(540, 1);
    expect(s.heightPt).toBeCloseTo(666, 1);
    // Reopening shows Custom and the exact values.
    await pageSetupButton().click();
    const info = await panelInfo();
    expect(info).toMatchObject({ paperSize: "custom", width: "7.50", height: "9.25" });
  }, 30_000);

  it("turns the page and rotates its margins in the fields and in the document", async () => {
    await mount({ body: TWO_SECTIONS });
    await placeCursorIn("First");
    await pageSetupButton().click();
    expect(await panelInfo()).toMatchObject({
      paperSize: "a4",
      portraitPressed: "true",
      landscapePressed: "false",
      top: "0.50",
      right: "0.75",
      bottom: "1.00",
      left: "1.50",
      scope: "all",
    });
    await form().getByRole("button", { name: "Landscape" }).click();
    expect(await panelInfo()).toMatchObject({
      portraitPressed: "false",
      landscapePressed: "true",
      width: "11.69",
      height: "8.27",
      // Portrait -> landscape: [left, top, right, bottom].
      top: "1.50",
      right: "0.50",
      bottom: "0.75",
      left: "1.00",
    });
    await form().getByLabel("Apply to").selectOption("section");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s0 = await pageSetup(0);
    expect(s0.orientation).toBe("landscape");
    expect(s0.marginTopPt).toBeCloseTo(108, 0.5);
    expect(s0.marginRightPt).toBeCloseTo(36, 0.5);
    expect(s0.marginBottomPt).toBeCloseTo(54, 0.5);
    expect(s0.marginLeftPt).toBeCloseTo(72, 0.5);
    // Section 1 is untouched.
    const s1 = await pageSetup(1);
    expect(s1.orientation).toBe("portrait");
    expect(s1.marginTopPt).toBeCloseTo(72, 0.5);
  }, 30_000);

  it("changes the section whose header is open, not that of the body cursor", async () => {
    await mount({ body: TWO_SECTIONS, header: P("HEAD") });
    await placeCursorIn("First");
    expect(await page.evaluate(() => (window as any).ed.editHeaderFooter("header", 1))).toBe(true);
    const first = await pageSetup(0);
    await pageSetupButton().click();
    // The values shown are those of the second section.
    expect(await panelInfo()).toMatchObject({ paperSize: "letter", left: "1.00" });
    await form().getByLabel("Paper size").selectOption("legal");
    await form().getByLabel("Apply to").selectOption("section");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect((await pageSetup(1)).heightPt).toBe(1008);
    expect(await pageSetup(0)).toEqual(first);
  }, 30_000);

  it("leaves untouched values of the other section alone when applying to the whole document", async () => {
    await mount({ body: TWO_SECTIONS });
    await placeCursorIn("First");
    await pageSetupButton().click();
    // Default scope is "all" (Whole document). Only change Left margin.
    await form().getByLabel("Left (in)").fill("1.25");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s0 = await pageSetup(0);
    const s1 = await pageSetup(1);
    // Both got the new left margin.
    expect(s0.marginLeftPt).toBeCloseTo(90, 0.5);
    expect(s1.marginLeftPt).toBeCloseTo(90, 0.5);
    // Each kept its own paper size and other margins.
    expect(s0.widthPt).toBeCloseTo(595.3, 0.5);
    expect(s1.widthPt).toBeCloseTo(612, 0.5);
    expect(s0.marginTopPt).toBeCloseTo(36, 0.5);
    expect(s1.marginTopPt).toBeCloseTo(72, 0.5);
    expect(s0.marginRightPt).toBeCloseTo(54, 0.5);
    expect(s1.marginRightPt).toBeCloseTo(72, 0.5);
  }, 30_000);

  it("keeps each section's orientation when applying a paper size to the whole document", async () => {
    await mount({ body: MIXED_ORIENTATIONS });
    // It is below the window, where a click does not reach it.
    await page.evaluate(() => { const W = window as any; W.select(W.at("Portrait"), W.at("Portrait")); });
    await pageSetupButton().click();
    expect((await panelInfo()).portraitPressed).toBe("true");
    await form().getByLabel("Paper size").selectOption("a4");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s0 = await pageSetup(0);
    const s1 = await pageSetup(1);
    expect(s0.orientation).toBe("landscape");
    expect(s0.widthPt).toBeCloseTo(841.9, 0.5);
    expect(s0.heightPt).toBeCloseTo(595.3, 0.5);
    expect(s1.orientation).toBe("portrait");
    expect(s1.widthPt).toBeCloseTo(595.3, 0.5);
    expect(s1.heightPt).toBeCloseTo(841.9, 0.5);

    // Same when the panel is opened from the landscape section.
    await placeCursorIn("Landscape");
    await pageSetupButton().click();
    await form().getByLabel("Paper size").selectOption("legal");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s0Legal = await pageSetup(0);
    const s1Legal = await pageSetup(1);
    expect(s0Legal.orientation).toBe("landscape");
    expect(s0Legal.widthPt).toBeCloseTo(1008, 0.5);
    expect(s0Legal.heightPt).toBeCloseTo(612, 0.5);
    expect(s1Legal.orientation).toBe("portrait");
    expect(s1Legal.widthPt).toBeCloseTo(612, 0.5);
    expect(s1Legal.heightPt).toBeCloseTo(1008, 0.5);
  }, 30_000);

  it("keeps the panel open with a refusal message when limits are violated or a field is empty", async () => {
    await mount();
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("0.20");
    await form().getByRole("button", { name: "Apply" }).click();
    const refused = await panelInfo();
    expect(refused).not.toBeNull();
    expect(refused.error).toBe(PAGE_SETUP_REFUSED);
    expect(refused.errorFontSize).toBeGreaterThanOrEqual(12);
    expect((await pageSetup()).widthPt).toBeCloseTo(612, 0.5);

    await form().getByLabel("Width (in)").fill("");
    await form().getByRole("button", { name: "Apply" }).click();
    const emptyErr = await panelInfo();
    expect(emptyErr).not.toBeNull();
    expect(emptyErr.error).toMatch(/Width/i);
    expect((await pageSetup()).widthPt).toBeCloseTo(612, 0.5);

    await form().getByLabel("Width (in)").fill("abc");
    await form().getByRole("button", { name: "Apply" }).click();
    const nanErr = await panelInfo();
    expect(nanErr).not.toBeNull();
    expect(nanErr.error).toMatch(/Width/i);
  }, 30_000);

  it("applies on Enter, cancels on Escape, closes on a press outside, and returns focus on Enter/Escape", async () => {
    await mount();
    await placeCursorIn("Intro");
    // Enter applies and returns focus.
    await pageSetupButton().click();
    await form().getByLabel("Top (in)").fill("1.50");
    await page.keyboard.press("Enter");
    await noPanel();
    expect((await pageSetup()).marginTopPt).toBeCloseTo(108, 0.5);
    expect(await documentHasFocus()).toBe(true);

    // Escape cancels without changing and returns focus.
    await pageSetupButton().click();
    await form().getByLabel("Top (in)").fill("2.50");
    await page.keyboard.press("Escape");
    await noPanel();
    expect((await pageSetup()).marginTopPt).toBeCloseTo(108, 0.5);
    expect(await documentHasFocus()).toBe(true);

    // Press outside closes without changing.
    await pageSetupButton().click();
    await form().getByLabel("Top (in)").fill("3.00");
    const box = await page.locator(".essman-toolbar-card").boundingBox();
    if (!box) throw new Error("page setup card is missing");
    await page.mouse.click(box.x + box.width + 40, box.y + 40);
    await noPanel();
    expect((await pageSetup()).marginTopPt).toBeCloseTo(108, 0.5);
  }, 30_000);

  it("applies the margins that it shows to a square page made wider", async () => {
    const square = `<w:p><w:pPr><w:sectPr><w:pgSz w:w="14400" w:h="14400"/><w:pgMar w:top="720" w:right="1080" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:pPr><w:r><w:t>Square section.</w:t></w:r></w:p>`;
    await mount({ body: square + P("Other section.") });
    await placeCursorIn("Square");
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("12");
    await form().getByLabel("Width (in)").blur();
    expect(await panelInfo()).toMatchObject({ landscapePressed: "true", top: "0.50", right: "0.75", bottom: "1.00", left: "1.50" });
    await form().getByLabel("Apply to").selectOption("section");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await pageSetup(0)).toEqual({ widthPt: 864, heightPt: 720, orientation: "landscape", marginTopPt: 36, marginRightPt: 54, marginBottomPt: 72, marginLeftPt: 108 });
  }, 30_000);

  it("closes by keyboard and by its button from the size fields too", async () => {
    await mount();
    await placeCursorIn("Intro");
    for (const field of ["Width (in)", "Height (in)"]) {
      await pageSetupButton().click();
      await form().getByLabel(field).focus();
      await page.keyboard.press("Escape");
      await noPanel();
      expect(await documentHasFocus(), field).toBe(true);

      await pageSetupButton().click();
      await form().getByLabel(field).focus();
      await pageSetupButton().click();
      await noPanel();

      await pageSetupButton().click();
      await form().getByLabel(field).fill("10");
      await page.keyboard.press("Enter");
      await noPanel();
      expect((await pageSetup())[field.startsWith("W") ? "widthPt" : "heightPt"], field).toBe(720);
    }
  }, 30_000);

  it("gives the page both sides that are shown when only one is typed", async () => {
    const sides = async (section?: number) => {
      const s = await pageSetup(section);
      return [s.widthPt, s.heightPt, s.orientation];
    };
    await mount();
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("12");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await sides()).toEqual([864, 792, "landscape"]);

    await page.context().close();
    await mount({ body: MIXED_ORIENTATIONS });
    // For the whole document, a landscape section stays landscape. The portrait one is below the window.
    await page.evaluate(() => { const W = window as any; W.select(W.at("Portrait"), W.at("Portrait")); });
    expect(await sides()).toEqual([612, 792, "portrait"]);
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("8");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await sides(0)).toEqual([792, 576, "landscape"]);
    expect(await sides(1)).toEqual([576, 792, "portrait"]);
    // A landscape page of 11 x 8 inches, made 7 inches wide.
    await placeCursorIn("Landscape");
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("7");
    await form().getByLabel("Apply to").selectOption("section");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    expect(await sides(0)).toEqual([504, 576, "portrait"]);
  }, 30_000);

  it("is disabled in a read-only editor", async () => {
    await mount({ editable: false });
    expect(await pageSetupButton().isDisabled()).toBe(true);
  }, 30_000);

  it("stays enabled while editing a header", async () => {
    await mount({ header: "Header text" });
    expect(await pageSetupButton().isDisabled()).toBe(false);
    await page.evaluate(() => (window as any).ed.editHeaderFooter("header", 0));
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).ed.headerFooter !== null)).toBe(true);
    expect(await page.evaluate(() => (window as any).ed.view.editable)).toBe(false);
    expect(await pageSetupButton().isDisabled()).toBe(false);
  }, 30_000);

  it("syncs orientation and turns margins when typed sides contradict the pressed button", async () => {
    await mount({ body: TWO_SECTIONS });
    await placeCursorIn("First");
    await pageSetupButton().click();
    await form().getByRole("button", { name: "Landscape" }).click();
    await form().getByLabel("Width (in)").fill("7");
    await form().getByLabel("Height (in)").fill("8.5");
    // Leaving the size field turns the button and margins back to portrait, keeping 7 x 8.5.
    await form().getByLabel("Height (in)").blur();
    expect(await panelInfo()).toMatchObject({
      portraitPressed: "true",
      landscapePressed: "false",
      width: "7",
      height: "8.5",
      top: "0.50",
      right: "0.75",
      bottom: "1.00",
      left: "1.50",
    });
    await form().getByLabel("Apply to").selectOption("section");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s0 = await pageSetup(0);
    expect(s0.orientation).toBe("portrait");
    expect(s0.widthPt).toBeCloseTo(504, 0.5);
    expect(s0.heightPt).toBeCloseTo(612, 0.5);

    // Typing landscape sides on a portrait page and applying directly turns it landscape.
    await pageSetupButton().click();
    await form().getByLabel("Width (in)").fill("11");
    await form().getByLabel("Height (in)").fill("8.5");
    await form().getByLabel("Apply to").selectOption("section");
    await form().getByRole("button", { name: "Apply" }).click();
    await noPanel();
    const s0After = await pageSetup(0);
    expect(s0After.orientation).toBe("landscape");
    expect(s0After.widthPt).toBeCloseTo(792, 0.5);
    expect(s0After.heightPt).toBeCloseTo(612, 0.5);
  }, 30_000);

  it("stays inside the window with no extra sideways scroll at 360x640, 768x1024 and 1280x800", async () => {
    await mount({ body: TWO_SECTIONS, width: 1280, height: 800 });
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
    await pageSetupButton().click();
    // Trigger the error message so the card is at its tallest.
    await form().getByLabel("Width (in)").fill("0.20");
    await form().getByRole("button", { name: "Apply" }).click();
    for (const vp of viewports) {
      const key = `${vp.width}x${vp.height}`;
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const info = await panelInfo();
      expect(info, key).not.toBeNull();
      expect(info.error, `${key}: error shown`).toBe(PAGE_SETUP_REFUSED);
      expect(info.rect.left, `${key}: left`).toBeGreaterThanOrEqual(0);
      expect(info.rect.right, `${key}: right`).toBeLessThanOrEqual(vp.width);
      expect(info.rect.top, `${key}: top`).toBeGreaterThanOrEqual(0);
      expect(info.rect.bottom, `${key}: bottom`).toBeLessThanOrEqual(vp.height);
      expect(await sidewaysScroll(), `${key}: scroll`).toBe(closed[key]);
      const footer = await page.evaluate(() => {
        const form = document.querySelector("form.essman-page-setup")!;
        const f = form.querySelector(".ps-footer")!.getBoundingClientRect();
        return { top: f.top, bottom: f.bottom };
      });
      expect(footer.top, `${key}: footer top`).toBeGreaterThanOrEqual(0);
      expect(footer.bottom, `${key}: footer bottom`).toBeLessThanOrEqual(vp.height);
    }
  }, 30_000);
});

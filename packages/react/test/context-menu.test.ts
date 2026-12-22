import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { build } from "esbuild";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch } from "../../../test/browser/harness.js";

const chromium = findChromium();

const P = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const CELL = (t: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${P(t)}</w:tc>`;
const ROW = (a: string, b: string) => `<w:tr>${CELL(a)}${CELL(b)}</w:tr>`;
const TABLE = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${ROW("Row one alpha", "beta")}${ROW("Row two gamma", "delta")}</w:tbl>`;
/** The first page carries the tested words; the filler runs the document over a second page. */
const BODY = [P("Intro text with selectable words."), TABLE, P("Text after the table with more words.")]
  .concat(Array.from({ length: 60 }, (_, i) => P(`Filler paragraph ${i} carries more words so the document runs over a page.`)))
  .join("");
const HEADER = "HEADERTEXT";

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

describe.skipIf(!chromium)("context menu (Chromium)", () => {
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

  /** A fresh page on a secure origin (the clipboard API needs one). */
  async function open(granted = true): Promise<ErrorPage> {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    if (granted) await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const p = (await context.newPage()) as ErrorPage;
    p.errors = [];
    p.on("pageerror", (e) => p.errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") p.errors.push(m.text());
    });
    await p.route("http://localhost/", (route) =>
      route.fulfill({ body: `<!doctype html><html><body style="margin:0"><div id="m" style="height:900px"></div></body></html>`, contentType: "text/html" }),
    );
    await p.goto("http://localhost/");
    await p.addScriptTag({ content: await reactBundle() });
    await p.evaluate(() => {
      const W = window as any;
      /** Position of a piece of text in the view being edited. */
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
      /** Viewport point at the middle of the character at `pos`. */
      W.pointAt = (pos: number) => {
        const r = W.ed.activeView.coordsAtPos(pos);
        return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
      };
      W.selection = () => {
        const s = W.ed.activeView.state.selection;
        return { from: s.from, to: s.to, empty: s.empty };
      };
      /** What the open menu shows, or null. */
      W.menu = () => {
        const el = document.querySelector(".essman-menu") as HTMLElement | null;
        if (!el) return null;
        return {
          items: [...el.querySelectorAll<HTMLButtonElement>("button[role='menuitem']")].map((b) => ({ label: (b.textContent ?? "").trim(), disabled: b.disabled })),
          separators: el.querySelectorAll("[role='separator']").length,
          notice: el.querySelector("[role='status']")?.textContent ?? null,
          error: el.querySelector("[role='alert']")?.textContent ?? null,
          input: !!el.querySelector("input"),
          inputValue: (el.querySelector("input") as HTMLInputElement | null)?.value ?? null,
          rules: el.querySelector("input") ? W.fieldRules(el) : null,
          rect: el.getBoundingClientRect().toJSON(),
          focusLabel: (el.querySelector(":focus")?.textContent ?? document.activeElement?.tagName ?? "").trim(),
        };
      };
      W.rows = () => {
        let n = 0;
        W.ed.view.state.doc.descendants((x: any) => {
          if (x.type.name === "table_row") n++;
        });
        return n;
      };
      W.docText = () => W.ed.view.state.doc.textContent;
      /** The address of the link on the first text `text` is in, or null. */
      W.linkOn = (text: string) => {
        let href: string | null = null;
        W.ed.view.state.doc.descendants((n: any) => {
          if (href === null && n.isText && n.text.includes(text)) href = n.marks.find((m: any) => m.type.name === "link")?.attrs.href ?? null;
        });
        return href;
      };
      /** Every link address in the document, in order. */
      W.docLinks = () => {
        const out: string[] = [];
        W.ed.view.state.doc.descendants((n: any) => {
          if (n.isText) for (const m of n.marks) if (m.type.name === "link") out.push(m.attrs.href);
        });
        return out;
      };
      /** How the link field follows the UI rule: control heights, focus ring, names, invalid state, layout. */
      W.fieldRules = (root: HTMLElement) => {
        const input = root.querySelector("input") as HTMLInputElement;
        const ok = root.querySelector("button[type='submit']") as HTMLButtonElement;
        const alert = root.querySelector("[role='alert']");
        const s = getComputedStyle(input);
        const ir = input.getBoundingClientRect();
        const kr = ok.getBoundingClientRect();
        return {
          inputHeight: ir.height,
          okHeight: kr.height,
          ring: `${s.outlineStyle} ${s.outlineWidth}`,
          inputLabel: input.getAttribute("aria-label"),
          okLabel: ok.getAttribute("aria-label"),
          invalid: input.getAttribute("aria-invalid"),
          // OK sits beside the input; the message, when there is one, is under them.
          okBesideInput: Math.abs(kr.top + kr.height / 2 - ir.top - ir.height / 2) <= 1.5 && kr.left >= ir.right,
          messageBelow: alert ? alert.getBoundingClientRect().top >= ir.bottom - 0.5 : null,
        };
      };
      // Record, after every handler has run, what the browser was told about each contextmenu event.
      W.contextmenuLog = [] as boolean[];
      document.addEventListener("contextmenu", (e) => W.contextmenuLog.push(e.defaultPrevented));
    });
    page = p;
    return p;
  }

  async function mount(opts: { body?: string; header?: string; editable?: boolean; contextMenu?: boolean } = {}) {
    await open();
    const o = { body: BODY, header: HEADER, ...opts };
    await page.evaluate((o) => window.mountView(o), o);
    await settle();
  }

  const settle = () => page.evaluate(async () => (window as any).ed.layoutSettled());
  /** Scroll the document back to its top, so viewport coordinates are usable again. */
  const scrollHome = async () => {
    await page.evaluate(() => (document.querySelector(".essman-root") as HTMLElement | null)?.scrollTo(0, 0));
    await page.waitForTimeout(150);
  };
  const menu = () => page.evaluate(() => (window as any).menu());
  const noMenu = async () => {
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.querySelector(".essman-menu"))).toBeNull();
  };
  const labels = async () => (await menu()).items.map((x: { label: string }) => x.label);
  const rightClick = async (x: number, y: number) => {
    await page.mouse.click(x, y, { button: "right" });
    await page.waitForSelector(".essman-menu");
  };
  /** Right-click at the middle of a piece of text (its second character, so marks of the word apply). */
  const rightClickText = async (text: string) => {
    const point = await page.evaluate((t) => (window as any).pointAt((window as any).at(t) + 1), text);
    await rightClick(point.x, point.y);
  };
  const clickItem = async (label: string) => {
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const escape = () => page.keyboard.press("Escape");

  it("shows cut, copy and paste, disabled without a selection", async () => {
    await mount();
    await rightClickText("Intro text");
    const m = await menu();
    expect(m.items.map((x: any) => x.label)).toEqual(["Cut", "Copy", "Paste"]);
    expect(m.items.map((x: any) => x.disabled)).toEqual([true, true, false]);
    expect(m.separators).toBe(0);
    // The caret is where the click went, and nothing else was offered.
    expect(await page.evaluate(() => (window as any).selection().empty)).toBe(true);
    await escape();
    await noMenu();
  }, 30_000);

  it("adds link and table entries in their situations, and not in others", async () => {
    await mount();
    // A text selection offers Add link.
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("selectable");
      W.select(from, from + "selectable".length);
    });
    await rightClickText("selectable");
    expect(await labels()).toEqual(["Cut", "Copy", "Paste", "Add link\u2026"]);
    await escape();
    await noMenu();

    // In a table cell: the row commands, and still Add link (the selection is kept).
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("alpha");
      W.select(from, from + "alpha".length);
    });
    await rightClickText("alpha");
    expect(await labels()).toEqual(["Cut", "Copy", "Paste", "Add link\u2026", "Insert row above", "Insert row below", "Delete row", "Delete table"]);
    expect((await menu()).separators).toBe(2);
    await escape();
    await noMenu();

    // On a link: Edit and Remove replace Add.
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("words");
      W.select(from, from + "words".length);
      W.ed.commands.link("https://example.com/intro");
      const v = W.ed.activeView;
      const Sel = v.state.selection.constructor;
      v.dispatch(v.state.tr.setSelection(Sel.create(v.state.doc, W.at("words") + 2)));
    });
    await rightClickText("words");
    expect(await labels()).toEqual(["Cut", "Copy", "Paste", "Edit link\u2026", "Remove link"]);
    await escape();
    await noMenu();

    // A plain caret outside tables and links: only the clipboard group.
    await rightClickText("more words");
    expect(await labels()).toEqual(["Cut", "Copy", "Paste"]);
  }, 30_000);

  it("offers Edit header and Edit footer only on their areas", async () => {
    await mount();
    /** The click point for an area of frame `k`, after bringing that edge into the viewport. */
    const areaOf = async (k: number, dy: number) => {
      await page.evaluate(({ k, dy }) => (document.querySelectorAll(".essman-frame")[k] as HTMLElement).scrollIntoView({ block: dy >= 0 ? "start" : "end" }), { k, dy });
      await page.waitForTimeout(150);
      return page.evaluate(({ k, dy }) => {
        const f = (document.querySelectorAll(".essman-frame")[k] as HTMLElement).getBoundingClientRect();
        return { x: f.left + f.width / 2, y: dy >= 0 ? f.top + dy : f.bottom + dy };
      }, { k, dy });
    };
    const header = await areaOf(0, 40);
    await rightClick(header.x, header.y);
    expect(await labels()).toEqual(["Cut", "Copy", "Paste", "Edit header"]);
    await escape();
    await noMenu();
    const footer = await areaOf(0, -30);
    await rightClick(footer.x, footer.y);
    expect(await labels()).toEqual(["Cut", "Copy", "Paste", "Edit footer"]);
    await escape();
    await noMenu();
    await scrollHome();
    await rightClickText("more words");
    expect(await labels()).toEqual(["Cut", "Copy", "Paste"]);
  }, 30_000);

  it("offers Copy only to a read-only view", async () => {
    await mount({ editable: false });
    await rightClickText("Intro text");
    expect(await menu()).toEqual(expect.objectContaining({ items: [{ label: "Copy", disabled: true }] }));
    await escape();
    await noMenu();
    // With a selection, Copy is available and works.
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("selectable");
      W.select(from, from + "selectable".length);
    });
    await rightClickText("selectable");
    expect(await menu()).toEqual(expect.objectContaining({ items: [{ label: "Copy", disabled: false }] }));
    await clickItem("Copy");
    await noMenu();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("selectable");
  }, 30_000);

  it("offers Close header and footer while one is edited", async () => {
    await mount();
    await page.evaluate(async () => {
      const ed = (window as any).ed;
      if (!ed.commands.editHeader(0)) throw new Error("the header did not open");
      await ed.layoutSettled();
    });
    await rightClickText("HEADERTEXT");
    expect(await labels()).toEqual(["Cut", "Copy", "Paste", "Close header and footer"]);
    await clickItem("Close header and footer");
    await settle();
    expect(await page.evaluate(() => (window as any).ed.headerFooter)).toBe(null);
  }, 30_000);

  it("inserts and deletes rows through the menu, and undo reverts them", async () => {
    await mount();
    expect(await page.evaluate(() => (window as any).rows())).toBe(2);
    await rightClickText("gamma");
    await clickItem("Insert row below");
    await settle();
    expect(await page.evaluate(() => (window as any).rows())).toBe(3);
    // A person takes longer between two menu commands than prosemirror-history's grouping window.
    await page.waitForTimeout(600);
    await rightClickText("delta");
    await clickItem("Delete row");
    await settle();
    expect(await page.evaluate(() => (window as any).rows())).toBe(2);
    await page.waitForTimeout(600);
    await page.evaluate(() => (window as any).ed.commands.undo());
    await settle();
    expect(await page.evaluate(() => (window as any).rows())).toBe(3);
    await page.waitForTimeout(600);
    await page.evaluate(() => (window as any).ed.commands.undo());
    await settle();
    expect(await page.evaluate(() => (window as any).rows())).toBe(2);
  }, 30_000);

  it("copies and pastes through the menu and keeps formatting", async () => {
    await mount();
    // Make "selectable" bold, select it and copy it through the menu.
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("selectable");
      W.select(from, from + "selectable".length);
      W.ed.commands.bold();
      W.select(from, from + "selectable".length);
    });
    await rightClickText("selectable");
    await clickItem("Copy");
    await noMenu();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("selectable");
    // Paste it at the caret after the table.
    const before = await page.evaluate(() => (window as any).docText().length);
    const caret = await page.evaluate(() => {
      const W = window as any;
      const point = W.pointAt(W.at("more words"));
      W.ed.placeCursor(point.x, point.y);
      return W.selection();
    });
    expect(caret.empty).toBe(true);
    await rightClickText("more words");
    await clickItem("Paste");
    // Reading the clipboard and pasting are asynchronous.
    await expect
      .poll(() => page.evaluate(() => (window as any).docText().length), { timeout: 10_000 })
      .toBe(before + "selectable".length);
    // The pasted copy is bold, like the original.
    const boldRuns = await page.evaluate(() => {
      let n = 0;
      (window as any).ed.view.state.doc.descendants((x: any) => {
        if (x.isText && x.text === "selectable" && x.marks.some((m: any) => m.type.name === "run" && JSON.stringify(m.attrs.rPr).includes('"w:b"'))) n++;
      });
      return n;
    });
    expect(boldRuns).toBe(2);
  }, 30_000);

  it("explains itself when the browser refuses the clipboard", async () => {
    await mount();
    await page.context().clearPermissions();
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("selectable");
      W.select(from, from + "selectable".length);
    });
    // Copy goes through the browser's own command and is not refused.
    await rightClickText("selectable");
    await clickItem("Copy");
    await noMenu();
    // Paste is the one that gets refused, and the menu says so instead of failing silently.
    await rightClickText("selectable");
    await clickItem("Paste");
    await expect.poll(() => page.evaluate(() => (window as any).menu()?.notice ?? null), { timeout: 10_000 }).toContain("Ctrl+V");
    const m = await menu();
    expect(m.notice).toContain("Ctrl+V");
    expect(m.input).toBe(false);
    // The message hands the focus back, so the shortcut in it works right away…
    expect(await page.evaluate(() => (window as any).ed.activeView.hasFocus())).toBe(true);
    // …and the next key dismisses the notice.
    await page.keyboard.press("x");
    await noMenu();
  }, 30_000);

  it("leaves Ctrl+right-click and clicks outside the document to the browser", async () => {
    await mount();
    const point = await page.evaluate(() => (window as any).pointAt((window as any).at("selectable")));
    // Playwright does not deliver the Control modifier in this build, so the Ctrl case is a synthetic event.
    await page.evaluate((p) => {
      document.elementFromPoint(p.x, p.y)?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ctrlKey: true, clientX: p.x, clientY: p.y }));
    }, point);
    await noMenu();
    expect(await page.evaluate(() => (window as any).contextmenuLog.at(-1))).toBe(false);
    // The toolbar is not the document.
    await page.mouse.click(30, 10, { button: "right" });
    await noMenu();
    expect(await page.evaluate(() => (window as any).contextmenuLog.at(-1))).toBe(false);
    // A plain right-click still opens the menu.
    await rightClickText("selectable");
    expect(await menu()).not.toBeNull();
  }, 30_000);

  it("opens at the caret with Shift+F10 and the Menu key, and closes back to the document", async () => {
    await mount();
    // The view must hold the focus, as it does for a person who was typing.
    const selPoint = await page.evaluate(() => (window as any).pointAt((window as any).at("selectable")));
    await page.mouse.click(selPoint.x, selPoint.y);
    await page.evaluate(() => {
      const W = window as any;
      const from = W.at("selectable");
      W.select(from, from + "selectable".length);
    });
    const wanted = await page.evaluate(() => {
      const W = window as any;
      return { bottom: W.ed.activeView.coordsAtPos(W.selection().to).bottom, from: W.selection().from, to: W.selection().to };
    });
    await page.keyboard.press("Shift+F10");
    const m = await menu();
    expect(Math.abs(m.rect.y - wanted.bottom)).toBeLessThan(40);
    // The selection survived opening the menu.
    expect(await page.evaluate(() => (window as any).selection())).toEqual({ from: wanted.from, to: wanted.to, empty: false });
    // Arrow keys move; Enter runs Copy.
    await page.keyboard.press("ArrowDown");
    expect((await menu()).focusLabel).toBe("Copy");
    await page.keyboard.press("Enter");
    await noMenu();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("selectable");
    expect(await page.evaluate(() => (window as any).ed.activeView.hasFocus())).toBe(true);
    // The Menu key opens it again; Escape closes and returns the focus.
    await page.keyboard.press("ContextMenu");
    await menu();
    await escape();
    await noMenu();
    expect(await page.evaluate(() => document.activeElement === (window as any).ed.view.dom)).toBe(true);
  }, 30_000);

  it("edits the header of the page that was right-clicked", async () => {
    await mount();
    await page.evaluate(() => (document.querySelectorAll(".essman-frame")[1] as HTMLElement).scrollIntoView({ block: "start" }));
    await page.waitForTimeout(150);
    const area = await page.evaluate(() => {
      const f = document.querySelectorAll(".essman-frame")[1].getBoundingClientRect();
      return { x: f.left + f.width / 2, y: f.top + 40 };
    });
    await rightClick(area.x, area.y);
    await clickItem("Edit header");
    await settle();
    expect(await page.evaluate(() => (window as any).ed.headerFooter)).toEqual({ kind: "header", page: 1, part: "word/header1.xml" });
    await rightClickText("HEADERTEXT");
    await clickItem("Close header and footer");
    await settle();
    expect(await page.evaluate(() => (window as any).ed.headerFooter)).toBe(null);
  }, 30_000);

  /** Put the caret in the view with a real click, then select a word. */
  const selectWord = async (word: string) => {
    const point = await page.evaluate((w) => (window as any).pointAt((window as any).at(w)), word);
    await page.mouse.click(point.x, point.y);
    await page.evaluate((w) => {
      const W = window as any;
      W.select(W.at(w), W.at(w) + w.length);
    }, word);
  };
  /** Right-click inside the selected word (the selection stays) and open the Add link field. */
  const openAddLink = async (word: string) => {
    const point = await page.evaluate((w) => (window as any).pointAt((window as any).at(w) + 1), word);
    await rightClick(point.x, point.y);
    await clickItem("Add link\u2026");
  };
  /** Type `address` into the open field and press Enter. */
  const submitAddress = async (address: string) => {
    await page.keyboard.type(address);
    await page.keyboard.press("Enter");
  };
  const link = () => page.evaluate(() => (window as any).ed.formatState().link);
  const REFUSED =
    "This address can't be a link. Use a web address (https://…), an email (mailto:…), a phone number (tel:…) or a #bookmark.";

  it("enters the link address in the menu and reports a refused address", async () => {
    await mount();
    await selectWord("selectable");
    await openAddLink("selectable");
    expect((await menu()).input).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("INPUT");
    // OK is beside the input, where the message will go under them.
    expect((await menu()).rules).toMatchObject({ okBesideInput: true, messageBelow: null });
    await submitAddress("https://example.com/contract");
    // The link command and the closing of the menu are asynchronous from here.
    await expect
      .poll(() => link(), { timeout: 10_000 })
      .toBe("https://example.com/contract");
    await noMenu();
    expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe("https://example.com/contract");

    // Edit link prefills; Escape returns to the entries; Remove link removes.
    await rightClickText("selectable");
    await clickItem("Edit link\u2026");
    expect((await menu()).inputValue).toBe("https://example.com/contract");
    await escape();
    expect((await menu()).input).toBe(false);
    await clickItem("Remove link");
    await noMenu();
    expect(await link()).toBe(null);
    expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe(null);

    // An unsafe scheme is refused: the field stays open, keeps the text and
    // says what is allowed, and the document is not touched.
    await selectWord("selectable");
    await openAddLink("selectable");
    await submitAddress("javascript:alert(1)");
    const m = await menu();
    expect(m.error).toBe(REFUSED);
    expect(m.input).toBe(true);
    expect(m.inputValue).toBe("javascript:alert(1)");
    // The field follows the UI rule: controls of at least 28 px, a focus ring, names, aria-invalid on an alert.
    expect(m.rules).toMatchObject({ ring: "solid 2px", inputLabel: "Link address", okLabel: "Apply link", invalid: "true", okBesideInput: true, messageBelow: true });
    expect(m.rules.inputHeight).toBeGreaterThanOrEqual(28);
    expect(m.rules.okHeight).toBeGreaterThanOrEqual(28);
    expect(await page.evaluate(() => (window as any).docLinks())).toEqual([]);
    await escape();
    expect((await menu()).input).toBe(false);

    // A host without a scheme is completed (PD-13)…
    await clickItem("Add link\u2026");
    await submitAddress("example.com");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("https://example.com");
    await noMenu();
    expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe("https://example.com");
    await page.evaluate(() => (window as any).ed.commands.link(null));

    // …and an anchor inside the document is allowed as typed.
    await openAddLink("selectable");
    await submitAddress("#bookmark");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("#bookmark");
    await noMenu();
  }, 30_000);

  it("completes an address typed without a scheme to https://", async () => {
    await mount();
    // A different word each time: a linked word is offered Edit link, not Add link.
    const cases: [word: string, typed: string, href: string][] = [
      ["selectable", "www.example.com", "https://www.example.com"],
      ["Intro", "example.com/terms", "https://example.com/terms"],
      ["more", "  www.example.com/terms  ", "https://www.example.com/terms"],
    ];
    for (const [word, typed, href] of cases) {
      await selectWord(word);
      await openAddLink(word);
      await submitAddress(typed);
      await expect.poll(() => link(), { timeout: 10_000 }).toBe(href);
      await noMenu();
      expect(await page.evaluate((w) => (window as any).linkOn(w), word), word).toBe(href);
    }
  }, 30_000);

  it("refuses what the editor refuses with one message, and accepts an email address and a phone number as typed", async () => {
    await mount();
    await selectWord("selectable");
    const before = await page.evaluate(() => ({ links: (window as any).docLinks(), text: (window as any).docText() }));
    for (const address of ["foo", "a@example.com"]) {
      await openAddLink("selectable");
      await submitAddress(address);
      const m = await menu();
      expect(m.error, address).toBe(REFUSED);
      expect(m.inputValue, address).toBe(address);
      expect(m.rules, address).toMatchObject({ invalid: "true" });
      expect(await page.evaluate(() => ({ links: (window as any).docLinks(), text: (window as any).docText() }))).toEqual(before);
      // Escape leaves the field for the entries, and again closes the menu.
      await escape();
      expect((await menu()).input).toBe(false);
      await escape();
      await noMenu();
    }
    for (const address of ["mailto:a@example.com", "tel:+15551234"]) {
      await openAddLink("selectable");
      await submitAddress(address);
      await expect.poll(() => link(), { timeout: 10_000 }).toBe(address);
      await noMenu();
      expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe(address);
      // The word is linked now; unlinked for the next address.
      await page.evaluate(() => (window as any).ed.commands.link(null));
    }
  }, 30_000);

  it("closes when the window resizes and never calls window.close", async () => {
    await mount();
    await rightClickText("Intro text");
    expect(await menu()).not.toBeNull();
    // window.close must stay out of this: only windows opened by script may close.
    await page.evaluate(() => {
      (window as any).closeCalls = 0;
      window.close = () => {
        (window as any).closeCalls += 1;
      };
    });
    await page.setViewportSize({ width: 1100, height: 850 });
    await noMenu();
    expect(await page.evaluate(() => (window as any).closeCalls)).toBe(0);
  }, 30_000);

  it("stays inside the window and closes on scroll", async () => {
    await open();
    await page.setViewportSize({ width: 800, height: 600 });
    await page.evaluate((o) => window.mountView(o), { body: BODY, header: HEADER });
    await settle();
    // The pages cover this corner of the window; the menu is clamped inside.
    await rightClick(792, 592);
    const rect = (await menu()).rect;
    expect(rect.bottom).toBeLessThanOrEqual(593);
    expect(rect.right).toBeLessThanOrEqual(793);
    await escape();
    // Any scroll in the document closes the menu.
    await rightClick(400, 400);
    expect(await menu()).not.toBeNull();
    await page.mouse.wheel(0, 120);
    await noMenu();
  }, 30_000);

  it("keeps out of the way when contextMenu is false", async () => {
    await mount({ contextMenu: false });
    const point = await page.evaluate(() => (window as any).pointAt((window as any).at("Intro text")));
    await page.mouse.click(point.x, point.y, { button: "right" });
    await noMenu();
    expect(await page.evaluate(() => (window as any).contextmenuLog.at(-1))).toBe(false);
  }, 30_000);
});

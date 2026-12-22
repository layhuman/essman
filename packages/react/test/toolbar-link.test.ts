import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { build } from "esbuild";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch } from "../../../test/browser/harness.js";
import { completeLinkAddress } from "../src/LinkField.js";

const chromium = findChromium();

const P = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const BODY = [P("Intro text with selectable words."), P("Text after the table with more words.")].join("");
const TEXT = "Intro text with selectable words.Text after the table with more words.";
const REFUSED =
  "This address can't be a link. Use a web address (https://…), an email (mailto:…), a phone number (tel:…) or a #bookmark.";

describe("completeLinkAddress", () => {
  it("completes a web address typed without a scheme to https://", () => {
    expect(completeLinkAddress("www.example.com")).toBe("https://www.example.com");
    expect(completeLinkAddress("example.com/terms")).toBe("https://example.com/terms");
    expect(completeLinkAddress("example.com")).toBe("https://example.com");
    // Only the host decides.
    expect(completeLinkAddress("example.com/terms?q=1#top")).toBe("https://example.com/terms?q=1#top");
    expect(completeLinkAddress("www.example.com#section")).toBe("https://www.example.com#section");
  });

  it("trims surrounding spaces", () => {
    expect(completeLinkAddress("  www.example.com  ")).toBe("https://www.example.com");
    expect(completeLinkAddress(" #bookmark ")).toBe("#bookmark");
    expect(completeLinkAddress("   ")).toBe("");
  });

  it("keeps an address that has a scheme, whatever its case", () => {
    expect(completeLinkAddress("https://example.com/")).toBe("https://example.com/");
    expect(completeLinkAddress("HTTPS://x.com")).toBe("HTTPS://x.com");
    expect(completeLinkAddress("mailto:a@example.com")).toBe("mailto:a@example.com");
    expect(completeLinkAddress("tel:+15551234")).toBe("tel:+15551234");
    // An upper-case scheme is still a scheme, as the engine judges it.
    expect(completeLinkAddress("TEL:1.555.1234")).toBe("TEL:1.555.1234");
  });

  it("keeps a bookmark and a path as typed", () => {
    expect(completeLinkAddress("#bookmark")).toBe("#bookmark");
    expect(completeLinkAddress("#section.2")).toBe("#section.2");
    expect(completeLinkAddress("/docs/page.html")).toBe("/docs/page.html");
  });

  it("keeps what it cannot complete, for the editor to refuse", () => {
    for (const address of ["javascript:alert(1)", "foo", "a@example.com", "hello world.com", "example.com:8080", "localhost", "localhost/x", ".com", "example."]) {
      expect(completeLinkAddress(address), address).toBe(address);
    }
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

describe.skipIf(!chromium)("toolbar link field (Chromium)", () => {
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

  /** A fresh page `width` px wide, with the React view mounted on a short document. */
  async function mount(width = 1200, height = 800): Promise<void> {
    const context = await browser.newContext({ viewport: { width, height } });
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
      W.docText = () => W.ed.view.state.doc.textContent;
      /** The document as far as a link can change it. */
      W.snapshot = () => ({ links: W.docLinks(), text: W.docText(), selection: W.selection() });
      /** What the toolbar's link field shows, or null while it is closed. */
      W.field = () => {
        const card = document.querySelector(".essman-toolbar-link") as HTMLElement | null;
        if (!card) return null;
        const input = card.querySelector("input") as HTMLInputElement;
        const ok = card.querySelector("button[type='submit']") as HTMLButtonElement;
        const alert = card.querySelector("[role='alert']");
        const s = getComputedStyle(input);
        const ir = input.getBoundingClientRect();
        const kr = ok.getBoundingClientRect();
        return {
          value: input.value,
          placeholder: input.placeholder,
          focused: document.activeElement === input,
          error: alert?.textContent ?? null,
          // The UI rule: controls of at least 28 px, a focus ring, names, aria-invalid on an alert.
          // OK sits beside the input; the message, when there is one, is under them.
          rules: {
            inputHeight: ir.height,
            okHeight: kr.height,
            inputSize: parseFloat(s.fontSize),
            errorSize: alert ? parseFloat(getComputedStyle(alert).fontSize) : null,
            ring: `${s.outlineStyle} ${s.outlineWidth}`,
            inputLabel: input.getAttribute("aria-label"),
            okLabel: ok.getAttribute("aria-label"),
            invalid: input.getAttribute("aria-invalid"),
            okBesideInput: Math.abs(kr.top + kr.height / 2 - ir.top - ir.height / 2) <= 1.5 && kr.left >= ir.right,
            messageBelow: alert ? alert.getBoundingClientRect().top >= ir.bottom - 0.5 : null,
          },
          rect: card.getBoundingClientRect().toJSON(),
        };
      };
      // The link button must never fall back to the browser's prompt.
      W.promptCalls = 0;
      window.prompt = () => {
        W.promptCalls += 1;
        return null;
      };
    });
    await p.evaluate((o) => window.mountView(o), { body: BODY });
    await p.evaluate(async () => (window as any).ed.layoutSettled());
    page = p;
  }

  const linkButton = () => page.getByRole("button", { name: "Link", exact: true });
  /** The link button's box on the page. */
  const linkButtonBox = async () => {
    const btn = await linkButton().boundingBox();
    if (!btn) throw new Error("the link button is not on the page");
    return btn;
  };
  const field = () => page.evaluate(() => (window as any).field());
  const noField = async () => {
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.querySelector(".essman-toolbar-link"))).toBeNull();
  };
  const link = () => page.evaluate(() => (window as any).ed.formatState().link);
  const snapshot = () => page.evaluate(() => (window as any).snapshot());
  const documentHasFocus = () => page.evaluate(() => (window as any).ed.activeView.hasFocus());
  const promptCalls = () => page.evaluate(() => (window as any).promptCalls);
  /** A real click puts the caret in the view and gives it the focus; then select the word. */
  const selectWord = async (word = "selectable") => {
    const point = await page.evaluate((w) => (window as any).pointAt((window as any).at(w)), word);
    await page.mouse.click(point.x, point.y);
    await page.evaluate((w) => {
      const W = window as any;
      W.select(W.at(w), W.at(w) + w.length);
    }, word);
  };
  /** Type `address` into the open field and press Enter. */
  const submitAddress = async (address: string) => {
    await page.keyboard.type(address);
    await page.keyboard.press("Enter");
  };

  it("opens an address field under the link button: focused, empty, the selection kept, no window.prompt", async () => {
    await mount();
    await selectWord();
    const wanted = await page.evaluate(() => (window as any).selection());
    expect(wanted.empty).toBe(false);
    await linkButton().click();
    const f = await field();
    expect(f).not.toBeNull();
    expect(f.value).toBe("");
    expect(f.placeholder).toBe("https://");
    expect(f.focused).toBe(true);
    expect(f.error).toBeNull();
    expect(f.rules).toMatchObject({ okBesideInput: true, messageBelow: null });
    expect(await page.evaluate(() => (window as any).selection())).toEqual(wanted);
    expect(await promptCalls()).toBe(0);
    // The card hangs under the button, at its left edge unless that would leave the window.
    const btn = await linkButtonBox();
    expect(f.rect.top).toBeGreaterThanOrEqual(btn.y + btn.height);
    expect(Math.abs(f.rect.left - btn.x) < 1 || f.rect.right >= 1200 - 8).toBe(true);
  }, 30_000);

  it("links the selection from the field and returns the focus to the document", async () => {
    await mount();
    await selectWord();
    await linkButton().click();
    // The toolbar re-renders on every format change; the typed text must survive it.
    await page.keyboard.type("https://example");
    await page.evaluate(() => {
      const v = (window as any).ed.activeView;
      v.dispatch(v.state.tr.setMeta("toolbar-link-test", true));
    });
    expect((await field()).value).toBe("https://example");
    await page.keyboard.type(".com/contract");
    await page.keyboard.press("Enter");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("https://example.com/contract");
    await noField();
    // The link is on the word that was selected, and nothing else changed.
    expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe("https://example.com/contract");
    expect(await page.evaluate(() => (window as any).docLinks())).toEqual(["https://example.com/contract"]);
    expect(await page.evaluate(() => (window as any).docText())).toBe(TEXT);
    expect(await documentHasFocus()).toBe(true);
    expect(await promptCalls()).toBe(0);
  }, 30_000);

  it("completes an address typed without a scheme, while the engine alone still refuses it", async () => {
    await mount();
    await selectWord();
    // The engine is unchanged: it refuses a bare host, and nothing changes.
    expect(await page.evaluate(() => (window as any).ed.commands.link("www.example.com"))).toBe(false);
    expect(await snapshot()).toEqual({ links: [], text: TEXT, selection: expect.anything() });
    // The field completes it (PD-13).
    await linkButton().click();
    await submitAddress("www.example.com");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("https://www.example.com");
    await noField();
    expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe("https://www.example.com");
    // The word is linked now: the field opens on its address, and typing replaces it.
    await linkButton().click();
    expect((await field()).value).toBe("https://www.example.com");
    await submitAddress("example.com/terms");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("https://example.com/terms");
    await noField();
    expect(await page.evaluate(() => (window as any).linkOn("selectable"))).toBe("https://example.com/terms");
  }, 30_000);

  it("keeps the field open with the text and the message when the editor refuses the address", async () => {
    await mount();
    await selectWord();
    const before = await snapshot();
    for (const address of ["javascript:alert(1)", "foo", "a@example.com"]) {
      await linkButton().click();
      await submitAddress(address);
      const f = await field();
      expect(f, address).not.toBeNull();
      expect(f.error, address).toBe(REFUSED);
      expect(f.value, address).toBe(address);
      // The message invites a correction: the field has the focus back.
      expect(f.focused, address).toBe(true);
      expect(await snapshot(), address).toEqual(before);
      await page.keyboard.press("Escape");
      await noField();
    }
    expect(await promptCalls()).toBe(0);
  }, 30_000);

  it("accepts a bookmark, an email address and a phone number as typed", async () => {
    await mount();
    await selectWord();
    for (const address of ["#bookmark", "mailto:a@example.com", "tel:+15551234"]) {
      await linkButton().click();
      await submitAddress(address);
      await expect.poll(() => link(), { timeout: 10_000 }).toBe(address);
      await noField();
      expect(await page.evaluate(() => (window as any).linkOn("selectable")), address).toBe(address);
    }
  }, 30_000);

  it("starts from the link's address, and an empty address removes the link", async () => {
    await mount();
    await selectWord();
    // Without a link, an empty field is asked for an address and nothing changes.
    await linkButton().click();
    await page.keyboard.press("Enter");
    expect((await field()).error).toBe("Enter an address, or press Escape to cancel.");
    expect(await snapshot()).toEqual({ links: [], text: TEXT, selection: expect.anything() });
    await page.keyboard.press("Escape");
    await noField();
    // On a link, the field starts with its address; emptying it removes the link.
    await linkButton().click();
    await submitAddress("https://example.com/contract");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("https://example.com/contract");
    await noField();
    expect(await linkButton().getAttribute("aria-pressed")).toBe("true");
    await linkButton().click();
    expect((await field()).value).toBe("https://example.com/contract");
    await page.locator(".essman-toolbar-link input").fill("");
    await page.keyboard.press("Enter");
    await expect.poll(() => link(), { timeout: 10_000 }).toBe(null);
    await noField();
    expect(await page.evaluate(() => (window as any).docLinks())).toEqual([]);
    expect(await page.evaluate(() => (window as any).docText())).toBe(TEXT);
    expect(await documentHasFocus()).toBe(true);
  }, 30_000);

  it("closes without a change on Escape, a click outside and the button itself; Escape returns the focus to the document", async () => {
    await mount();
    await selectWord();
    const before = await snapshot();
    // Escape.
    await linkButton().click();
    await page.keyboard.type("https://example.com/escape");
    await page.keyboard.press("Escape");
    await noField();
    expect(await documentHasFocus()).toBe(true);
    expect(await snapshot()).toEqual(before);
    // The button itself.
    await linkButton().click();
    await page.keyboard.type("https://example.com/button");
    await linkButton().click();
    await noField();
    expect(await snapshot()).toEqual(before);
    // A click outside, on the document.
    await linkButton().click();
    await page.keyboard.type("https://example.com/outside");
    const point = await page.evaluate(() => (window as any).pointAt((window as any).at("Intro")));
    await page.mouse.click(point.x, point.y);
    await noField();
    expect(await page.evaluate(() => (window as any).docLinks())).toEqual([]);
    expect(await page.evaluate(() => (window as any).docText())).toBe(TEXT);
    expect(await promptCalls()).toBe(0);
  }, 30_000);

  it("follows the UI rule: 28 px controls, a focus ring, names, aria-invalid with an alert, and OK applies", async () => {
    await mount();
    await selectWord();
    await linkButton().click();
    // A refusal is what shows the message.
    await submitAddress("foo");
    const f = await field();
    expect(f.error).toBe(REFUSED);
    expect(f.rules).toMatchObject({ ring: "solid 2px", inputLabel: "Link address", okLabel: "Apply link", invalid: "true", okBesideInput: true, messageBelow: true });
    expect(f.rules.inputHeight).toBeGreaterThanOrEqual(28);
    expect(f.rules.okHeight).toBeGreaterThanOrEqual(28);
    expect(f.rules.inputSize).toBeGreaterThanOrEqual(12);
    expect(f.rules.errorSize).toBeGreaterThanOrEqual(12);
    // A corrected address goes through with OK, as it does with Enter.
    await page.locator(".essman-toolbar-link input").fill("https://example.com/ok");
    await page.getByRole("button", { name: "Apply link", exact: true }).click();
    await expect.poll(() => link(), { timeout: 10_000 }).toBe("https://example.com/ok");
    await noField();
    expect(await documentHasFocus()).toBe(true);
  }, 30_000);

  it("stays inside the window at the standard widths, with the refusal message", async () => {
    await mount(1600, 800);
    await selectWord();
    const widths = [1600, 1280, 768, 360];
    const sidewaysScroll = () =>
      page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // How much the page already scrolls sideways at each width, field closed.
    const closed: Record<number, number> = {};
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      closed[width] = await sidewaysScroll();
    }
    await page.setViewportSize({ width: 1600, height: 800 });
    await linkButton().click();
    await submitAddress("foo");
    expect((await field()).error).toBe(REFUSED);
    // 1600 is where the button sits near the right edge of a one-row toolbar.
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(150);
      const f = await field();
      const btn = await linkButtonBox();
      expect(f, String(width)).not.toBeNull();
      expect(f.error, String(width)).toBe(REFUSED);
      expect(f.rect.left, `${width}: left`).toBeGreaterThanOrEqual(0);
      expect(f.rect.right, `${width}: right`).toBeLessThanOrEqual(width);
      expect(f.rect.top, `${width}: under the button`).toBeGreaterThanOrEqual(btn.y + btn.height);
      expect(f.rect.bottom, `${width}: bottom`).toBeLessThanOrEqual(800);
      // The card adds no sideways scroll.
      expect(await sidewaysScroll(), `${width}: scroll`).toBe(closed[width]);
    }
  }, 30_000);
});

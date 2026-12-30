import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { build } from "esbuild";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch } from "../../../test/browser/harness.js";

const chromium = findChromium();

const BODY =
  `<w:p><w:r><w:t xml:space="preserve">Clause means </w:t></w:r>` +
  `<w:ins w:id="10" w:author="Reviewer" w:date="2026-12-01T10:00:00Z"><w:r><w:t xml:space="preserve">all non-public </w:t></w:r></w:ins>` +
  `<w:del w:id="11" w:author="Reviewer" w:date="2026-12-01T10:01:00Z"><w:r><w:delText>any</w:delText></w:r></w:del>` +
  `<w:r><w:t xml:space="preserve"> information.</w:t></w:r></w:p>`;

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

describe.skipIf(!chromium)("tracked changes UI (Chromium)", () => {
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
    await p.close();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function open(opts: { body?: string; trackChanges?: boolean; author?: string } = {}) {
    page = (await browser.newPage({ viewport: { width: 1280, height: 800 } })) as ErrorPage;
    page.errors = [];
    page.on("pageerror", (err) => page.errors.push(String(err)));
    await page.setContent(`<!doctype html><html><body style="margin:0;height:100vh"><div id="m" style="height:100%"></div></body></html>`);
    await page.addScriptTag({ content: await reactBundle() });
    await page.evaluate(
      (o) => (window as any).mountView(o),
      { body: opts.body ?? BODY, trackChanges: opts.trackChanges, author: opts.author ?? "Tester" },
    );
    await page.evaluate(() => (window as any).ed.layoutSettled());
  }

  it("toggles Track Changes from the toolbar, records typing, and keeps document focus", async () => {
    await open({ body: `<w:p><w:r><w:t>Plain text.</w:t></w:r></w:p>` });
    const trackBtn = page.getByRole("button", { name: "Track changes (Ctrl+Shift+E)" });
    await expect.poll(() => trackBtn.getAttribute("aria-pressed")).toBe("false");

    // Put cursor in the document, toggle Track Changes, and type without clicking the document again.
    await page.locator(".ProseMirror p").click();
    await trackBtn.click();
    await expect.poll(() => trackBtn.getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.type("NEW");

    const ins = await page.locator(".ProseMirror ins.essman-ins").textContent();
    expect(ins).toContain("NEW");
    expect(await page.evaluate(() => (window as any).ed.trackedChanges().length)).toBe(1);
  });

  it("navigates changes and accepts/rejects from the toolbar and context menu", async () => {
    await open();
    const nextBtn = page.getByRole("button", { name: "Next change" });
    const acceptBtn = page.getByRole("button", { name: "Accept change" });
    const rejectBtn = page.getByRole("button", { name: "Reject change" });
    const acceptAllBtn = page.getByRole("button", { name: "Accept all changes" });
    const rejectAllBtn = page.getByRole("button", { name: "Reject all changes" });

    // Navigate to the first change (w:ins) and accept it from the toolbar.
    await nextBtn.click();
    await expect.poll(() => acceptBtn.isDisabled()).toBe(false);
    await acceptBtn.click();
    expect(await page.locator(".ProseMirror ins.essman-ins").count()).toBe(0);
    expect(await page.locator(".ProseMirror del.essman-del").count()).toBe(1);

    // Right-click on the remaining w:del and reject it from the context menu.
    await page.locator(".ProseMirror del.essman-del").click({ button: "right" });
    const rejectItem = page.getByRole("menuitem", { name: "Reject change" });
    await expect.poll(() => rejectItem.isVisible()).toBe(true);
    await rejectItem.click();

    expect(await page.locator(".ProseMirror del.essman-del").count()).toBe(0);
    expect(await page.locator(".ProseMirror").textContent()).toContain("all non-public any information.");
    await expect.poll(() => nextBtn.isDisabled()).toBe(true);
    await expect.poll(() => rejectBtn.isDisabled()).toBe(true);
    await expect.poll(() => acceptAllBtn.isDisabled()).toBe(true);
    await expect.poll(() => rejectAllBtn.isDisabled()).toBe(true);
  });

  it("resolves every change at once with Accept all", async () => {
    await open();
    await page.getByRole("button", { name: "Accept all changes" }).click();
    expect(await page.evaluate(() => (window as any).ed.trackedChanges().length)).toBe(0);
    expect(await page.locator(".ProseMirror").textContent()).toContain("Clause means all non-public  information.");
  });

  it("resolves every change at once with Reject all", async () => {
    await open();
    await page.getByRole("button", { name: "Reject all changes" }).click();
    expect(await page.evaluate(() => (window as any).ed.trackedChanges().length)).toBe(0);
    expect(await page.locator(".ProseMirror").textContent()).toContain("Clause means any information.");
  });
});

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { build } from "esbuild";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch } from "../../../test/browser/harness.js";

const chromium = findChromium();

const BODY =
  `<w:p><w:r><w:t xml:space="preserve">This Agreement is between Acme LLP (the “Service Provider”) and </w:t></w:r>` +
  `<w:bookmarkStart w:id="1" w:name="_Ref_Client"/><w:r><w:t>Client Corp</w:t></w:r><w:bookmarkEnd w:id="1"/>` +
  `<w:r><w:t>.</w:t></w:r></w:p>` +
  `<w:p><w:r><w:t xml:space="preserve">“Confidential Information” means all non-public data of the Service Provider and </w:t></w:r>` +
  `<w:fldSimple w:instr=" REF _Ref_Client \\h "><w:r><w:t>Client Corp</w:t></w:r></w:fldSimple><w:r><w:t>.</w:t></w:r></w:p>`;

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

describe.skipIf(!chromium)("comments and drafting side panel UI (Chromium)", () => {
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

  async function open() {
    page = (await browser.newPage({ viewport: { width: 1280, height: 800 } })) as ErrorPage;
    page.errors = [];
    page.on("pageerror", (err) => page.errors.push(String(err)));
    await page.setContent(`<!doctype html><html><body style="margin:0;height:100vh"><div id="m" style="height:100%"></div></body></html>`);
    await page.addScriptTag({ content: await reactBundle() });
    await page.evaluate((body) => (window as any).mountView({ body, author: "Alice" }), BODY);
    await page.evaluate(() => (window as any).ed.layoutSettled());
  }

  it("adds, replies to, resolves, and deletes a comment from the toolbar and Comments panel", async () => {
    await open();
    // Select "Client Corp" in paragraph 1 and click Comment in the toolbar.
    await page.evaluate(() => {
      const ed = (window as any).ed;
      const doc = ed.view.state.doc;
      let from = -1;
      doc.descendants((n: any, pos: number) => {
        if (from < 0 && n.isText && n.text.includes("Client Corp")) from = pos + n.text.indexOf("Client Corp");
        return from < 0;
      });
      const Sel = ed.view.state.selection.constructor;
      ed.view.dispatch(ed.view.state.tr.setSelection(Sel.create(doc, from, from + "Client Corp".length)));
    });

    await page.getByRole("button", { name: "Add comment" }).click();
    const box = page.getByLabel("Comment text");
    await expect.poll(() => box.isVisible()).toBe(true);
    await box.fill("Verify legal entity name.");
    await page.getByRole("button", { name: "Post comment" }).click();

    await expect.poll(() => page.locator(".essman-card").count()).toBe(1);
    expect(await page.locator(".essman-card").textContent()).toContain("Verify legal entity name.");
    expect(await page.locator(".essman-comment-range").count()).toBeGreaterThan(0);

    // Reply.
    await page.getByRole("button", { name: "Reply" }).click();
    await page.getByLabel("Reply to Alice").fill("Confirmed.");
    await page.locator(".essman-card button.primary", { hasText: "Reply" }).click();
    await expect.poll(() => page.locator(".essman-reply").count()).toBe(1);

    // Resolve and reopen.
    await page.getByRole("button", { name: "Resolve" }).click();
    await expect.poll(() => page.getByRole("button", { name: "Reopen" }).isVisible()).toBe(true);

    // Clicking inside commented text highlights the comment without wiping the user's caret.
    await page.locator(".essman-comment-range").first().click();
    const selEmpty = await page.evaluate(() => (window as any).ed.view.state.selection.empty);
    expect(selEmpty).toBe(true);

    // Delete.
    await page.getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => page.locator(".essman-card").count()).toBe(0);
  });

  it("opens the Clauses panel and displays cross-references and defined terms", async () => {
    await open();
    await page.getByRole("button", { name: "Clauses, cross-references and defined terms" }).click();
    const panel = page.locator("aside.essman-panel");
    await expect.poll(() => panel.isVisible()).toBe(true);
    const text = await panel.textContent();
    expect(text).toContain("Cross-references (1)");
    expect(text).toContain("Client Corp");
    expect(text).toContain("Defined terms (2)");
    expect(text).toContain("Service Provider");
    expect(text).toContain("Confidential Information");

    // Clicking a defined term jumps the selection to its definition.
    await panel.getByRole("button", { name: "Service Provider" }).click();
    const selected = await page.evaluate(() => {
      const { doc, selection } = (window as any).ed.view.state;
      return doc.textBetween(selection.from, selection.to);
    });
    expect(selected).toBe("Service Provider");
  });
});

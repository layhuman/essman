/** Pictures in the body print after the context was re-read, and their object URLs are revoked once unused. */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

describe.skipIf(!chromium)("body pictures and their object URLs (Chromium)", () => {
  let browser: Browser;
  let page: Page & { errors?: string[] };
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
    await page.evaluate(() => {
      const W = window as any;
      const E = W.essman;
      const create = URL.createObjectURL.bind(URL);
      const revoke = URL.revokeObjectURL.bind(URL);
      W.created = [];
      W.revoked = [];
      /** URLs revoked while an image on the page still had them. */
      W.revokedOnPage = [];
      URL.createObjectURL = (blob: Blob) => {
        const url = create(blob);
        W.created.push(url);
        return url;
      };
      URL.revokeObjectURL = (url: string) => {
        W.revoked.push(url);
        if ([...document.images].some((img) => img.getAttribute("src") === url)) W.revokedOnPage.push(url);
        revoke(url);
      };

      W.picture = (count = 1): Uint8Array => E.buildDocx(`<w:p>${E.inlineRun(20).repeat(count)}</w:p><w:p><w:r><w:t>Body text.</w:t></w:r></w:p>`);
      const editors: any[] = [];
      W.reset = () => {
        for (const ed of editors.splice(0)) ed.destroy();
        document.getElementById("m")!.replaceChildren();
        W.created.length = W.revoked.length = W.revokedOnPage.length = 0;
      };
      W.open = async (options: any) => {
        const mount = document.createElement("div");
        document.getElementById("m")!.appendChild(mount);
        const ed = new E.EssmanEditor(mount, options);
        editors.push(ed);
        await ed.layoutSettled();
        await ed.layoutSettled();
        return ed;
      };
      W.settle = async (ed: any) => {
        await ed.layoutSettled();
        await ed.layoutSettled();
      };
      /** The URLs of the pictures in the body. */
      W.shown = (ed: any): string[] => [...ed.view.dom.querySelectorAll(".essman-picture img")].map((i: any) => i.getAttribute("src"));
      /** The image sources of the printed body. */
      W.printed = async (ed: any): Promise<{ sources: string[]; blobs: boolean }> => {
        const html: string = await ed.printableHtml();
        const doc = new DOMParser().parseFromString(html, "text/html");
        return { sources: [...doc.querySelectorAll(".ProseMirror .essman-picture img")].map((i) => i.getAttribute("src")!), blobs: html.includes("blob:") };
      };
      /** Two editors on their own Y.Doc each, kept in step as through a server. */
      W.peers = async () => {
        const a = new E.Y.Doc();
        const b = new E.Y.Doc();
        const link = (from: any, to: any) =>
          from.on("update", (update: Uint8Array, origin: unknown) => {
            if (origin !== "sync") E.Y.applyUpdate(to, update, "sync");
          });
        link(a, b);
        link(b, a);
        const first = await W.open({ document: E.importDocx(W.picture()), collab: { ydoc: a } });
        const second = await W.open({ collab: { ydoc: b } });
        return [first, second];
      };
    });
  }, 60_000);
  beforeEach(async () => {
    await page.evaluate(() => (window as any).reset());
  });
  afterAll(async () => {
    await browser?.close();
  });

  const run = <T = any>(code: string): Promise<T> => page.evaluate(`(async () => { ${code} })()`) as Promise<T>;
  const PNG = expect.stringMatching(/^data:image\/png;base64,/);

  it.each([
    ["a new footer was created", `if (!ed.editHeaderFooter("footer", 0)) throw new Error("the footer did not open"); ed.closeHeaderFooter();`],
    ["odd and even headers were switched on", `ed.setEvenAndOddHeaders(true);`],
  ])("prints the picture after %s", async (_, change) => {
    const result = await run(`
      const ed = await open({ document: essman.importDocx(picture()) });
      const before = shown(ed);
      ${change}
      await settle(ed);
      return { before, after: shown(ed), printed: await printed(ed), revokedOnPage };`);
    expect(result.printed).toEqual({ sources: [PNG], blobs: false });
    // The same image keeps its URL, and nothing on the page was revoked.
    expect(result.after).toEqual(result.before);
    expect(result.revokedOnPage).toEqual([]);
  });

  it("prints the picture after a collaborator's package change", async () => {
    const result = await run(`
      const [a, b] = await peers();
      const before = shown(a);
      b.setEvenAndOddHeaders(true);
      await settle(a);
      return { changed: a.evenAndOddHeaders, before, after: shown(a), printed: await printed(a), revokedOnPage };`);
    expect(result.changed).toBe(true);
    expect(result.printed).toEqual({ sources: [PNG], blobs: false });
    expect(result.after).toEqual(result.before);
    expect(result.revokedOnPage).toEqual([]);
  });

  it("shows and prints the image a collaborator replaced", async () => {
    const result = await run(`
      const [a, b] = await peers();
      const [before] = shown(a);
      const original = (await printed(a)).sources;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 3;
      canvas.getContext("2d").fillRect(0, 0, 3, 3);
      const replacement = canvas.toDataURL("image/png");
      b.getDocument().pkg.setBytes("word/media/image1.png", Uint8Array.from(atob(replacement.split(",")[1]), (c) => c.charCodeAt(0)));
      await settle(a);
      const [after] = shown(a);
      return { before, after, original, replacement, printed: await printed(a), revoked, revokedOnPage };`);
    expect(result.after).toMatch(/^blob:/);
    expect(result.after).not.toBe(result.before);
    expect(result.revoked).toContain(result.before);
    expect(result.revoked).not.toContain(result.after);
    expect(result.revokedOnPage).toEqual([]);
    expect(result.original).toEqual([PNG]);
    expect(result.original).not.toEqual([result.replacement]);
    expect(result.printed).toEqual({ sources: [result.replacement], blobs: false });
  });

  /** Delete the first picture of the body. */
  const DELETE = `ed.view.dispatch(ed.view.state.tr.delete(1, 2)); await settle(ed);`;

  it("revokes the URL once the last picture using it is deleted", async () => {
    const result = await run(`
      const ed = await open({ document: essman.importDocx(picture(2)) });
      const urls = shown(ed);
      ${DELETE}
      const one = { shown: shown(ed), revoked: [...revoked] };
      ${DELETE}
      return { urls, one, shown: shown(ed), revoked };`);
    const [url] = result.urls;
    expect(result.urls).toEqual([url, url]);
    expect(result.one.shown).toEqual([url]);
    expect(result.one.revoked).not.toContain(url);
    expect(result.shown).toEqual([]);
    expect(result.revoked).toContain(url);
  });

  it("revokes the URL when a document without the picture is loaded", async () => {
    const result = await run(`
      const ed = await open({ document: essman.importDocx(picture()) });
      const [url] = shown(ed);
      ed.load(essman.buildDocx("<w:p><w:r><w:t>No picture.</w:t></w:r></w:p>"));
      await settle(ed);
      return { url, shown: shown(ed), revoked };`);
    expect(result.shown).toEqual([]);
    expect(result.revoked).toContain(result.url);
  });

  it("revokes the URL when a collaborator deletes the picture", async () => {
    const result = await run(`
      const [a, b] = await peers();
      const [url] = shown(a);
      b.view.dispatch(b.view.state.tr.delete(1, 2));
      await settle(a);
      return { url, shown: shown(a), revoked };`);
    expect(result.shown).toEqual([]);
    expect(result.revoked).toContain(result.url);
  });

  it("revokes every URL when the editor is destroyed", async () => {
    const result = await run(`
      const ed = await open({ document: essman.importDocx(picture()) });
      const [url] = shown(ed);
      reset();
      return { url };`);
    // reset() empties the lists after destroying, so ask the browser whether the URL still works.
    await expect(run(`await fetch(${JSON.stringify(result.url)});`)).rejects.toThrow();
    expect(page.errors).toEqual([]);
  });
});

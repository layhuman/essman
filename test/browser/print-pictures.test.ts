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

  /** Build a document with a PNG and an SVG in the body, and an SVG in the header. */
  const SETUP_SVG_DOC = `
    const IMAGE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#2266aa"/></svg>';
    const svgBytes = new TextEncoder().encode(svgText);
    const bodyXml =
      '<w:p>' + essman.inlineRun(20) + essman.inlineRun(40) + '</w:p>' +
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="123456"/><w:sz w:val="32"/></w:rPr><w:t>Styled text.</w:t></w:r></w:p>';
    const headerXml = '<w:p>' + essman.inlineRun(30) + '</w:p>';
    const doc = essman.importDocx(essman.buildDocx(bodyXml, { header: headerXml }));
    doc.pkg.setBytes("word/media/pic.svg", svgBytes);
    doc.pkg.ensureContentType("word/media/pic.svg", "image/svg+xml");
    const bodySvgId = doc.pkg.addRelationship("word/document.xml", IMAGE_REL, "media/pic.svg");
    const hdrSvgId = doc.pkg.addRelationship("word/header1.xml", IMAGE_REL, "media/pic.svg");
    const swapBlip = (el, rId) => {
      if (!el || typeof el !== "object") return false;
      if (el.n === "a:blip" && el.a && "r:embed" in el.a) { el.a["r:embed"] = rId; return true; }
      return (el.c || []).some((c) => swapBlip(c, rId));
    };
    const bodyPictures = [];
    doc.doc.descendants((n) => { if (n.attrs && n.attrs.x && n.attrs.x.n === "w:drawing") bodyPictures.push(n); });
    swapBlip(bodyPictures[1].attrs.x, bodySvgId);
    const hdrRel = doc.pkg.getRelationships("word/header1.xml").find((r) => r.type === IMAGE_REL && r.target === "media/image1.png");
    doc.pkg.setText("word/header1.xml", doc.pkg.getText("word/header1.xml").replace('r:embed="' + hdrRel.id + '"', 'r:embed="' + hdrSvgId + '"'));
    const ed = await open({ document: doc });
  `;

  it("shows and prints SVG pictures in the body, header, and open header alongside a PNG", async () => {
    const result = await run(`
      ${SETUP_SVG_DOC}
      const measure = async (imgs) => {
        await Promise.all(imgs.map((img) => img.decode().catch(() => undefined)));
        return imgs.map((img) => {
          const r = img.getBoundingClientRect();
          return { src: img.getAttribute("src"), naturalWidth: img.naturalWidth, width: r.width, height: r.height };
        });
      };
      const bodyImgs = await measure([...ed.view.dom.querySelectorAll(".essman-picture img")]);
      const headerImgs = await measure([...ed.root.querySelectorAll(".essman-header .essman-picture img")]);
      if (!ed.editHeaderFooter("header", 0)) throw new Error("the header did not open");
      await settle(ed);
      const openHeaderImgs = await measure([...ed.root.querySelectorAll(".essman-header.essman-hf-editing .essman-picture img")]);
      ed.closeHeaderFooter();
      await settle(ed);
      const html = await ed.printableHtml();
      const parsed = new DOMParser().parseFromString(html, "text/html");
      const printedBody = [...parsed.querySelectorAll(".ProseMirror .essman-picture img")].map((i) => i.getAttribute("src"));
      const printedHeader = [...parsed.querySelectorAll(".essman-header .essman-picture img")].map((i) => i.getAttribute("src"));
      return { bodyImgs, headerImgs, openHeaderImgs, printedBody, printedHeader, hasBlob: html.includes("blob:") };
    `);

    const px = 96 / 72;
    const SVG = expect.stringMatching(/^data:image\/svg\+xml;base64,/);

    // Body: PNG (blob:, 20pt) and SVG (data:, 40pt)
    expect(result.bodyImgs).toHaveLength(2);
    expect(result.bodyImgs[0].src).toMatch(/^blob:/);
    expect(result.bodyImgs[0].naturalWidth).toBeGreaterThan(0);
    expect(result.bodyImgs[0].width).toBeCloseTo(20 * px, 0);
    expect(result.bodyImgs[0].height).toBeCloseTo(20 * px, 0);

    expect(result.bodyImgs[1].src).toEqual(SVG);
    expect(result.bodyImgs[1].naturalWidth).toBeGreaterThan(0);
    expect(result.bodyImgs[1].width).toBeCloseTo(40 * px, 0);
    expect(result.bodyImgs[1].height).toBeCloseTo(40 * px, 0);

    // Header: SVG (data:, 30pt)
    expect(result.headerImgs).toHaveLength(1);
    expect(result.headerImgs[0].src).toEqual(SVG);
    expect(result.headerImgs[0].naturalWidth).toBeGreaterThan(0);
    expect(result.headerImgs[0].width).toBeCloseTo(30 * px, 0);
    expect(result.headerImgs[0].height).toBeCloseTo(30 * px, 0);

    // Open header: same SVG (data:, 30pt)
    expect(result.openHeaderImgs).toHaveLength(1);
    expect(result.openHeaderImgs[0].src).toEqual(result.headerImgs[0].src);
    expect(result.openHeaderImgs[0].naturalWidth).toBeGreaterThan(0);
    expect(result.openHeaderImgs[0].width).toBeCloseTo(30 * px, 0);
    expect(result.openHeaderImgs[0].height).toBeCloseTo(30 * px, 0);

    // Print HTML: PNG inlined as data:, SVG keeps the same data: URL, no blob:
    expect(result.hasBlob).toBe(false);
    expect(result.printedBody).toEqual([PNG, result.bodyImgs[1].src]);
    expect(result.printedHeader).toEqual([result.headerImgs[0].src]);
  });

  it("loads printableHtml() in its own page with all pictures, fonts and colours", async () => {
    const html = await run<string>(`
      ${SETUP_SVG_DOC}
      return await ed.printableHtml();
    `);
    const printPage = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    try {
      await printPage.setContent(html, { waitUntil: "load" });
      const report = await printPage.evaluate(async () => {
        await (document as Document & { fonts?: FontFaceSet }).fonts?.ready;
        const imgs = [...document.querySelectorAll<HTMLImageElement>(".essman-picture img")];
        await Promise.all(imgs.map((img) => img.decode().catch(() => undefined)));
        const pictures = imgs.map((img) => ({
          src: img.getAttribute("src"),
          naturalWidth: img.naturalWidth,
        }));
        const span = [...document.querySelectorAll(".ProseMirror span")].find((el) => el.textContent === "Styled text.");
        const style = span ? getComputedStyle(span) : null;
        return {
          pictures,
          csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null,
          fontFamily: style?.fontFamily ?? null,
          fontSize: style?.fontSize ?? null,
          color: style?.color ?? null,
        };
      });

      expect(report.csp).toContain("img-src data:");
      expect(report.csp).toContain("style-src 'unsafe-inline'");
      expect(report.pictures).toHaveLength(3);
      for (const pic of report.pictures) {
        expect(pic.src).toMatch(/^data:image\/(png|svg\+xml);base64,/);
        expect(pic.naturalWidth).toBeGreaterThan(0);
      }
      expect(report.fontFamily).toMatch(/Georgia/);
      expect(report.fontSize).toMatch(/px$/);
      expect(parseFloat(report.fontSize!)).toBeCloseTo((16 * 96) / 72, 2);
      expect(report.color).toBe("rgb(18, 52, 86)");
    } finally {
      await printPage.close();
    }
  });

  it("prints a picture that a host's plugin shows with a blob: URL", async () => {
    const printed = await run(`
      const ed = await open({ document: essman.importDocx(picture()) });
      const bytes = await (await fetch(shown(ed)[0])).arrayBuffer();
      const img = document.createElement("img");
      img.className = "host-picture";
      img.src = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      ed.page.appendChild(img);
      const html = await ed.printableHtml();
      return new DOMParser().parseFromString(html, "text/html").querySelector("img.host-picture").getAttribute("src");
    `);
    expect(printed).toEqual(PNG);
  });
});

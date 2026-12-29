import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";

const chromium = findChromium();

const plain = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const linked = (t: string) => `<w:p><w:hyperlink r:id="{LINK0}" w:history="1"><w:r><w:rPr><w:b/></w:rPr><w:t>${t}</w:t></w:r></w:hyperlink></w:p>`;
const BODY = plain("Body words here.") + linked("Body link words here.");
const HEADER = linked("Header link words here.") + plain("Header plain words here.");

describe.skipIf(!chromium)("clipboard in the story views (Chromium)", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Load a document whose body and header each hold a bold link with a target that is not live. */
  async function load() {
    await page.evaluate(
      async ({ body, header }) => {
        const E = (window as any).essman;
        const m = document.getElementById("m")!;
        m.replaceChildren();
        const ed = new E.EssmanEditor(m, { document: E.importDocx(E.buildDocx(body, { header, links: ["javascript:alert(1)"] })) });
        const W = window as any;
        W.ed = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
        const view = (which: string) => (which === "body" ? ed.view : ed.activeView);
        /** Start of `text` in the view being named. */
        W.at = (which: string, text: string): number => {
          let found = -1;
          view(which).state.doc.descendants((n: any, pos: number) => {
            if (found < 0 && n.isText && n.text.includes(text)) found = pos + n.text.indexOf(text);
            return found < 0;
          });
          if (found < 0) throw new Error(`not found in ${which}: ${text}`);
          return found;
        };
        /** Text and marks of the run at the start of `text` in the named view. */
        W.marksAt = (which: string, text: string) => {
          const n = view(which).state.doc.nodeAt(W.at(which, text))!;
          const mark = (name: string) => n.marks.find((m: any) => m.type.name === name)?.attrs ?? null;
          return { text: n.text, link: mark("link"), run: mark("run") };
        };
        /** Select `text` in the named view and return its copied HTML. */
        W.copy = (which: string, text: string): string => {
          const v = view(which);
          const at = W.at(which, text);
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at, at + text.length)));
          return v.serializeForClipboard(v.state.selection.content()).dom.innerHTML;
        };
        /** Paste `html` at the end of the named view, in a fresh last paragraph. */
        W.paste = (which: string, html: string) => {
          const v = view(which);
          const tr = v.state.tr.insert(v.state.doc.content.size, v.state.schema.nodes.paragraph.create());
          v.dispatch(tr.setSelection(tr.selection.constructor.create(tr.doc, tr.doc.content.size - 1)));
          return v.pasteHTML(html, new Event("paste"));
        };
        /** Text and marks of the last paragraph's first inline node in the named view. */
        W.lastPasted = (which: string) => {
          const n = view(which).state.doc.lastChild!.firstChild!;
          const mark = (name: string) => n.marks.find((m: any) => m.type.name === name)?.attrs ?? null;
          return { text: n.text, link: mark("link"), run: mark("run") };
        };
      },
      { body: BODY, header: HEADER },
    );
  }

  async function openHeader() {
    await page.evaluate(async () => {
      const ed = (window as any).ed;
      if (!ed.editHeaderFooter("header", 0)) throw new Error("the header did not open");
      await ed.layoutSettled();
    });
  }

  /**
   * Copy `text` out of `from`, paste it into `to`, and require the pasted run
   * to carry exactly the marks the copied one had: the run's formatting and
   * the link with its original, not-live target.
   */
  async function expectRoundTrip(from: string, to: string, text: string) {
    const source = await page.evaluate(([w, t]) => (window as any).marksAt(w, t), [from, text]);
    const html = await page.evaluate(([w, t]) => (window as any).copy(w, t), [from, text]);
    expect(await page.evaluate(({ w, h }) => (window as any).paste(w, h), { w: to, h: html })).toBe(true);
    expect(await page.evaluate((w) => (window as any).lastPasted(w), to)).toEqual(source);
  }

  it("keeps the formatting and the link through copy and paste inside the header", async () => {
    await load();
    await openHeader();
    await expectRoundTrip("story", "story", "Header link words here.");
    // What the view holds is what the part saves: closing and reopening reads the part again.
    await page.evaluate(async () => {
      const ed = (window as any).ed;
      ed.closeHeaderFooter();
      if (!ed.editHeaderFooter("header", 0)) throw new Error("the header did not reopen");
      await ed.layoutSettled();
    });
    expect(await page.evaluate((t) => (window as any).marksAt("story", t), "Header link words here.")).toEqual(
      await page.evaluate((t) => (window as any).lastPasted("story")),
    );
  });

  it("keeps the formatting and the link from the body into the header", async () => {
    await load();
    await openHeader();
    await expectRoundTrip("body", "story", "Body link words here.");
  });

  it("keeps the formatting and the link from the header into the body", async () => {
    await load();
    await openHeader();
    await expectRoundTrip("story", "body", "Header link words here.");
  });
});

const RED = "255,0,0,255";
const GREEN = "0,128,0,255";
const BLUE = "0,0,255,255";

describe.skipIf(!chromium)("copying pictures and other atoms (Chromium)", () => {
  let browser: Browser;
  let page: Page & { errors?: string[] };
  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
    await page.evaluate(() => {
      const W = window as any;
      const E = W.essman;
      const png = (color: string): Uint8Array => {
        const c = document.createElement("canvas");
        c.width = c.height = 1;
        const g = c.getContext("2d")!;
        g.fillStyle = color;
        g.fillRect(0, 0, 1, 1);
        return Uint8Array.from(atob(c.toDataURL("image/png").split(",")[1]), (ch) => ch.charCodeAt(0));
      };
      const pixelOf = async (blob: Blob) => {
        const bitmap = await createImageBitmap(blob);
        const c = document.createElement("canvas");
        c.width = c.height = 1;
        const g = c.getContext("2d")!;
        g.drawImage(bitmap, 0, 0, 1, 1);
        return g.getImageData(0, 0, 1, 1).data.join(",");
      };

      /**
       * A .docx with a `body` colored picture and, optionally, a `header` one.
       * Both relationships are called rId99, each in its own part.
       */
      W.pictures = (body: string, header?: string): Uint8Array => {
        const run = `<w:p>${E.inlineRun(20)}</w:p>`;
        const d = E.importDocx(E.buildDocx(run + `<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>`, header ? { header: run + `<w:p><w:r><w:t>Header text.</w:t></w:r></w:p>` } : {}));
        const set = (part: string, color: string, media: string) => {
          const rels = part.replace("word/", "word/_rels/") + ".rels";
          const id = /Id="(rId\d+)"[^>]*Target="media\/image1\.png"/.exec(d.pkg.getText(rels))![1];
          d.pkg.setText(rels, d.pkg.getText(rels).replace(`Id="${id}"`, 'Id="rId99"').replace("media/image1.png", `media/${media}`));
          d.pkg.setText(part, d.pkg.getText(part).replace(`r:embed="${id}"`, 'r:embed="rId99"'));
          d.pkg.setBytes(`word/media/${media}`, png(color));
        };
        if (header) set("word/header1.xml", header, "image2.png");
        set("word/document.xml", body, "image1.png");
        return d.pkg.toZip();
      };

      W.open = async (name: string, bytes: Uint8Array) => {
        W[name]?.root.remove();
        const mount = document.createElement("div");
        document.getElementById("m")!.appendChild(mount);
        const ed = new E.EssmanEditor(mount, { document: E.importDocx(bytes) });
        W[name] = ed;
        await ed.layoutSettled();
        await ed.layoutSettled();
      };
      W.header = async (name: string) => {
        if (!W[name].editHeaderFooter("header", 0)) throw new Error("the header did not open");
        await W[name].layoutSettled();
      };
      W.view = (name: string, which: string) => (which === "body" ? W[name].view : W[name].activeView);
      /** Select the first atom of the view and return its copied HTML. */
      W.copyAtom = (name: string, which: string): string => {
        const v = W.view(name, which);
        let at = -1;
        v.state.doc.descendants((n: any, pos: number) => {
          if (at < 0 && n.type.name === "opaque_inline") at = pos;
          return at < 0;
        });
        v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at, at + 1)));
        return v.serializeForClipboard(v.state.selection.content()).dom.innerHTML;
      };
      /** Paste `html` in a new last paragraph of the view. */
      W.pasteAtEnd = (name: string, which: string, html: string) => {
        const v = W.view(name, which);
        const tr = v.state.tr.insert(v.state.doc.content.size, v.state.schema.nodes.paragraph.create());
        v.dispatch(tr.setSelection(tr.selection.constructor.create(tr.doc, tr.doc.content.size - 1)));
        return v.pasteHTML(html, new Event("paste"));
      };
      /** What the last paragraph of the view holds and shows. */
      W.last = async (name: string, which: string) => {
        const v = W.view(name, which);
        const para = v.state.doc.lastChild!;
        const node = para.firstChild;
        const rId = /"r:embed":"([^"]*)"/.exec(JSON.stringify(node?.attrs.x ?? null))?.[1] ?? null;
        const img = v.dom.lastElementChild!.querySelector("img:not(.ProseMirror-separator)") as HTMLImageElement | null;
        let shown: string | null = null;
        if (img) {
          await img.decode();
          if (!img.naturalWidth) throw new Error("the picture did not load");
          shown = await pixelOf(await (await fetch(img.src)).blob());
        }
        return { count: para.childCount, rId, shown };
      };
      /** The color of the image that `rId` of `part` leads to. */
      W.related = async (name: string, part: string, rId: string) => {
        const d = W[name].getDocument();
        const rels = new DOMParser().parseFromString(d.pkg.getText(part.replace("word/", "word/_rels/") + ".rels"), "application/xml");
        const target = [...rels.getElementsByTagName("Relationship")].find((r) => r.getAttribute("Id") === rId)?.getAttribute("Target");
        return target ? pixelOf(new Blob([d.pkg.getBytes(`word/${target}`) as BlobPart], { type: "image/png" })) : null;
      };
      W.parts = (name: string): string[] => [...W[name].getDocument().pkg.parts.keys()].filter((p: string) => p.startsWith("word/media/"));
    });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const run = <T = unknown>(code: string): Promise<T> => page.evaluate(`(async () => { ${code} })()`) as Promise<T>;
  const PART = { body: "word/document.xml", story: "word/header1.xml" } as const;

  it.each([
    ["within the body", "body", "body", RED],
    ["within the header", "story", "story", BLUE],
    ["from the body into the header", "body", "story", RED],
    ["from the header into the body", "story", "body", BLUE],
  ] as const)("pastes the right picture %s", async (_, from, to, color) => {
    await run(`await open("a", pictures("red", "blue"));`);
    // The body cannot be copied from while the header is open, and the other way round.
    if (from === "story") await run(`await header("a");`);
    const html = await run<string>(`return copyAtom("a", "${from}");`);
    if (to === "story" && from === "body") await run(`await header("a");`);
    if (to === "body" && from === "story") await run(`a.closeHeaderFooter(); await a.layoutSettled();`);
    expect(await run(`return pasteAtEnd("a", "${to}", ${JSON.stringify(html)});`)).toBe(true);

    const pasted = await run<{ count: number; rId: string; shown: string }>(`return last("a", "${to}");`);
    expect(pasted.count).toBe(1);
    expect(pasted.shown).toBe(color);
    expect(await run(`return related("a", "${PART[to]}", "${pasted.rId}");`)).toBe(color);
    // The same image, not a second copy of it.
    expect(await run(`return parts("a");`)).toHaveLength(2);

    await run(`await open("b", a.exportDocx());`);
    if (to === "story") await run(`await header("b");`);
    expect(await run(`return last("b", "${to}");`)).toEqual(pasted);
  });

  it("carries a picture into another document whose relationship ids collide", async () => {
    await run(`await open("a", pictures("green")); await open("b", pictures("red"));`);
    const html = await run<string>(`return copyAtom("a", "body");`);
    expect(await run(`return pasteAtEnd("b", "body", ${JSON.stringify(html)});`)).toBe(true);
    const pasted = await run<{ rId: string; shown: string }>(`return last("b", "body");`);
    expect(pasted.shown).toBe(GREEN);
    expect(pasted.rId).not.toBe("rId99");
    expect(await run(`return related("b", "word/document.xml", "${pasted.rId}");`)).toBe(GREEN);
    expect(await run(`return related("b", "word/document.xml", "rId99");`)).toBe(RED);
    await run(`await open("c", b.exportDocx());`);
    expect(await run(`return last("c", "body");`)).toEqual(pasted);
  });

  it("pastes the copied picture when the image was replaced since", async () => {
    await run(`await open("a", pictures("red")); await open("b", pictures("blue"));`);
    const html = await run<string>(`return copyAtom("a", "body");`);
    await run(`a.getDocument().pkg.setBytes("word/media/image1.png", b.getDocument().pkg.getBytes("word/media/image1.png"));`);
    await run(`pasteAtEnd("a", "body", ${JSON.stringify(html)});`);
    const pasted = await run<{ rId: string; shown: string }>(`return last("a", "body");`);
    expect(pasted.shown).toBe(RED);
    // The package, not only the screen, which may still hold the old image under the old id.
    expect(await run(`return related("a", "word/document.xml", "${pasted.rId}");`)).toBe(RED);
  });

  it.each([
    ["carries no image", `span.removeAttribute("data-essman-media");`],
    ["names a file type that is not an image", `media.doc = "other"; media.refs.rId99.ext = "../../evil"; span.setAttribute("data-essman-media", JSON.stringify(media));`],
    ["carries bytes that are not base64", `media.doc = "other"; media.refs.rId99.data = "%%%"; span.setAttribute("data-essman-media", JSON.stringify(media));`],
  ])("never shows another picture when the clipboard %s", async (_, spoil) => {
    await run(`await open("a", pictures("green")); await open("b", pictures("red"));`);
    const html = await run<string>(`
      const box = document.createElement("div");
      box.innerHTML = copyAtom("a", "body");
      const span = box.querySelector("span.essman-opaque");
      const media = JSON.parse(span.getAttribute("data-essman-media"));
      ${spoil}
      return box.innerHTML;`);
    expect(await run(`return pasteAtEnd("b", "body", ${JSON.stringify(html)});`)).toBe(true);
    expect(await run(`return last("b", "body");`)).toEqual({ count: 1, rId: null, shown: null });
    expect(await run(`return parts("b");`)).toEqual(["word/media/image1.png"]);
  });

  /**
   * A document whose picture is in mc:AlternateContent: DrawingML (a:blip) and
   * the VML fallback (v:imagedata) name the same relationship.
   */
  const openAlternate = (name: string) =>
    run(`
      const drawing = essman.inlineRun(20).replace(/^<w:r>|<\\/w:r>$/g, "");
      const vml = '<w:pict><v:shape style="width:20pt;height:20pt"><v:imagedata r:id="{IMG}"/></v:shape></w:pict>';
      await open("${name}", essman.buildDocx('<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps">' + drawing + '</mc:Choice><mc:Fallback>' + vml + '</mc:Fallback></mc:AlternateContent></w:r></w:p>'));`);
  /** The relationship ids of both references in the last paragraph's picture. */
  const bothRefs = (name: string) =>
    run<{ blip: string | null; vml: string | null }>(`
      const x = JSON.stringify(${name}.view.state.doc.lastChild.firstChild.attrs.x);
      return {
        blip: /"r:embed":"([^"]*)"/.exec(x)?.[1] ?? null,
        vml: /"n":"v:imagedata","a":\\{"r:id":"([^"]*)"/.exec(x)?.[1] ?? null,
      };`);

  it("remaps both references of a picture with a VML fallback, adding one copy", async () => {
    await openAlternate("a");
    await run(`await open("b", pictures("blue"));`);
    const html = await run<string>(`return copyAtom("a", "body");`);
    expect(await run(`return pasteAtEnd("b", "body", ${JSON.stringify(html)});`)).toBe(true);
    const refs = await bothRefs("b");
    expect(refs.blip).not.toBeNull();
    expect(refs.vml).toBe(refs.blip);
    expect(await run(`return related("b", "word/document.xml", "${refs.blip}");`)).toBe(RED);
    expect(await run(`return parts("b");`)).toHaveLength(2);
  });

  it("removes both references of a picture with a VML fallback that cannot be resolved", async () => {
    await openAlternate("a");
    await run(`await open("b", pictures("blue"));`);
    const html = await run<string>(`
      const box = document.createElement("div");
      box.innerHTML = copyAtom("a", "body");
      box.querySelector("span.essman-opaque").removeAttribute("data-essman-media");
      return box.innerHTML;`);
    expect(await run(`return pasteAtEnd("b", "body", ${JSON.stringify(html)});`)).toBe(true);
    expect(await bothRefs("b")).toEqual({ blip: null, vml: null });
    expect(await run(`return parts("b");`)).toEqual(["word/media/image1.png"]);
  });

  it("writes a relative target for a media part named with a leading slash", async () => {
    await run(`await open("a", pictures("red", "blue")); await header("a");`);
    const html = await run<string>(`
      const box = document.createElement("div");
      box.innerHTML = copyAtom("a", "story");
      const span = box.querySelector("span.essman-opaque");
      const media = JSON.parse(span.getAttribute("data-essman-media"));
      media.refs.rId99.mediaPart = "/" + media.refs.rId99.mediaPart;
      span.setAttribute("data-essman-media", JSON.stringify(media));
      a.closeHeaderFooter();
      await a.layoutSettled();
      return box.innerHTML;`);
    await run(`pasteAtEnd("a", "body", ${JSON.stringify(html)});`);
    const { rId } = await run<{ rId: string }>(`return last("a", "body");`);
    expect(await run(`return related("a", "word/document.xml", "${rId}");`)).toBe(BLUE);
  });

  it.each([
    "1",
    "null",
    '"text"',
    "[1]",
    '{"x":1}',
    '{"x":null}',
    '{"x":{}}',
    '{"x":[]}',
  ])("pastes HTML whose data-essman is %s as plain content", async (data) => {
    await run(`await open("a", pictures("red"));`);
    const attr = data.replaceAll('"', "&quot;");
    const html = `<div data-essman="${attr}"><p><span class="essman-opaque" data-essman="${attr}">kept words</span></p></div>`;
    expect(await run(`return pasteAtEnd("a", "body", ${JSON.stringify(html)});`)).toBe(true);
    const doc = await run<string>(`return JSON.stringify(a.view.state.doc.toJSON());`);
    expect(doc).toContain("kept words");
    expect(doc.match(/"opaque_(inline|block)"/g)).toHaveLength(1); // the loaded picture only
    expect(page.errors).toEqual([]);
  });

  it.each([
    ["a symbol",`<w:p><w:r><w:rPr><w:b/></w:rPr><w:sym w:font="Symbol" w:char="F0B7"/></w:r></w:p>`],
    ["a footnote reference", "FOOTNOTE"],
  ])("pastes %s as it was", async (_, body) => {
    await run(`
      const xml = ${JSON.stringify(body)};
      const bytes = xml === "FOOTNOTE"
        ? essman.buildDocx("<w:p>" + essman.footnoteRefRun("1") + "</w:p>", { footnotes: { "1": essman.footnoteXml("Note text") } })
        : essman.buildDocx(xml);
      await open("a", bytes);`);
    const html = await run<string>(`return copyAtom("a", "body");`);
    expect(await run(`return pasteAtEnd("a", "body", ${JSON.stringify(html)});`)).toBe(true);
    const [source, pasted, count] = await run<[unknown, unknown, number]>(`
      const doc = a.view.state.doc;
      return [doc.firstChild.firstChild.toJSON(), doc.lastChild.firstChild.toJSON(), doc.lastChild.childCount];`);
    expect(source).toMatchObject({ type: "opaque_inline", marks: [{ type: "run" }] });
    expect(pasted).toEqual(source);
    expect(count).toBe(1);
    expect(page.errors).toEqual([]);
  });
});

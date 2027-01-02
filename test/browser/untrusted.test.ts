/** Untrusted document content cannot run script, inject CSS rules, or make network requests. */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { Browser, Page } from "playwright-core";
import { findChromium, launch, openPage } from "./harness.js";
import { printDocumentHtml } from "../../packages/editor/src/print.js";
import { fontStack, cssString, lookUp, rPrCss } from "../../packages/model/src/css.js";

const chromium = findChromium();

const escXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\r", "&#13;");

const PAYLOADS: [string, string][] = [
  ["quotes", `x"y"z`],
  ["trailing backslash", `x\\`],
  ["line break LF", `x\ny`],
  ["line break CR", `x\ry`],
  ["style breakout", `</style><img src=x onerror="parent.__ran=1;window.__ran=1"><script>parent.__ran=1</script>`],
  ["braces", `x"}*{outline:7px solid red}`],
  ["braces with line break", `x\n"}*{outline:7px solid red}`],
  ["braces with backslash", `x\\"}*{outline:7px solid red}`],
];

const ASCII_THEME_PAYLOAD = `x);background-image:url(https://example.invalid/a);--y:(`;

const EVIL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="parent.__ran=1;window.__ran=1"><script>parent.__ran=1;window.__ran=1</script><rect width="40" height="40" fill="red"/></svg>`;

const svgDrawing = (rId: string, emu = 40 * 12700) =>
  `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${emu}" cy="${emu}"/><wp:docPr id="1" name="s.svg"/>` +
  `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
  `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="s.svg"/><pic:cNvPicPr/></pic:nvPicPr>` +
  `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu}" cy="${emu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
  `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

type Slot = "directFont" | "styleFont" | "themeFont" | "asciiTheme" | "pStyleId" | "cStyleId" | "tStyleId";

describe("generated CSS and print HTML (Node)", () => {
  it("escapes </style> in printDocumentHtml and includes a Content Security Policy", () => {
    const html = printDocumentHtml(
      "<p>ok</p>",
      `</style><script>window.__ran=1</script>`,
      "essman-doc-1",
      [{ widthPt: 612, heightPt: 792, topPx: 0, heightPx: 1056, pages: 1 }],
    );
    expect(html.match(/<\/style>/gi)?.length).toBe(1);
    expect(html).toContain('http-equiv="Content-Security-Policy"');
  });

  it("keeps normal font stacks and unicode font names unchanged", () => {
    expect(fontStack("Times New Roman")).toBe(`"Times New Roman", "Liberation Serif", "Tinos", "Times", serif`);
    expect(cssString("Ünïcödé 字体's Font")).toBe(`"Ünïcödé 字体's Font"`);
  });
});

describe("fixed tables (Node)", () => {
  it.each(["constructor", "toString", "__proto__"])("do not answer to %s", (name) => {
    expect(lookUp({ dot: "x" }, name)).toBeUndefined();
    expect(rPrCss([{ n: "w:highlight", a: { "w:val": name } }])).toEqual({});
  });
});

describe.skipIf(!chromium)("untrusted documents (Chromium)", () => {
  let browser: Browser;
  let page: Page & { errors?: string[] };
  let requests: string[];
  let dialogs: string[];

  beforeAll(async () => {
    browser = await launch();
    page = await openPage(browser);
    requests = [];
    dialogs = [];
    await page.route("https://example.invalid/**", (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    page.on("request", (req) => {
      if (req.url().includes("example.invalid")) requests.push(req.url());
    });
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    await page.evaluate(() => {
      const W = window as any;
      const create = URL.createObjectURL.bind(URL);
      W.svgBlobs = 0;
      URL.createObjectURL = (blob: Blob) => {
        if (blob?.type?.toLowerCase().includes("svg")) W.svgBlobs++;
        return create(blob);
      };
      const origContentWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow")!.get!;
      Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
        configurable: true,
        get() {
          const win = origContentWindow.call(this);
          if (win && !win.__printStubbed) {
            try {
              win.print = () => win.dispatchEvent(new win.Event("afterprint"));
              win.__printStubbed = true;
            } catch {
              // Opaque-origin iframe (such as a data: SVG URL).
            }
          }
          return win;
        },
      });
      const editors: any[] = [];
      W.reset = () => {
        for (const ed of editors.splice(0)) ed.destroy();
        document.getElementById("m")!.replaceChildren();
        delete W.__ran;
        W.svgBlobs = 0;
      };
      W.open = async (options: any) => {
        const mount = document.createElement("div");
        document.getElementById("m")!.appendChild(mount);
        const ed = new W.essman.EssmanEditor(mount, options);
        editors.push(ed);
        await ed.layoutSettled();
        await ed.layoutSettled();
        return ed;
      };
      W.checkCssSafety = () => {
        const badOutline = [...document.querySelectorAll("*")].some((el) => getComputedStyle(el).outlineWidth === "7px");
        let starOutlineRule = false;
        const scan = (rules: CSSRuleList) => {
          for (const rule of rules) {
            if (rule instanceof CSSStyleRule) {
              if (rule.selectorText.trim() === "*" && rule.style.outlineWidth === "7px") starOutlineRule = true;
            } else if ("cssRules" in rule) {
              try {
                scan((rule as CSSGroupingRule).cssRules);
              } catch {
                // Ignore cross-origin sheets.
              }
            }
          }
        };
        for (const sheet of document.styleSheets) {
          try {
            scan(sheet.cssRules);
          } catch {
            // Ignore cross-origin sheets.
          }
        }
        return { ran: W.__ran, badOutline, starOutlineRule };
      };
      W.inspectPrintHtml = (html: string) => {
        const doc = new DOMParser().parseFromString(html, "text/html");
        const scripts = doc.querySelectorAll("script").length;
        const eventAttrs: string[] = [];
        for (const el of doc.querySelectorAll("*")) {
          for (const a of el.attributes) {
            if (/^on/i.test(a.name)) eventAttrs.push(`${el.tagName}:${a.name}`);
          }
        }
        const styleCount = doc.head.querySelectorAll("style").length;
        const hasCsp = !!doc.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
        return { scripts, eventAttrs, styleCount, hasCsp };
      };
    });
  }, 60_000);

  beforeEach(async () => {
    requests.length = 0;
    dialogs.length = 0;
    await page.evaluate(() => (window as any).reset());
  });

  afterAll(async () => {
    await browser?.close();
  });

  /** Load `html` into a fresh page and verify nothing runs or loads. */
  async function verifyInPrintPage(html: string, colorSelector?: string) {
    const pp = await browser.newPage();
    const pReqs: string[] = [];
    const pDialogs: string[] = [];
    const pErrors: string[] = [];
    await pp.route("https://example.invalid/**", (route) => {
      pReqs.push(route.request().url());
      return route.abort();
    });
    pp.on("request", (req) => {
      if (req.url().startsWith("http")) pReqs.push(req.url());
    });
    pp.on("dialog", async (d) => {
      pDialogs.push(d.message());
      await d.dismiss();
    });
    pp.on("pageerror", (e) => pErrors.push(e.message));
    try {
      await pp.setContent(html, { waitUntil: "load" });
      const res = await pp.evaluate((sel) => {
        const W = window as any;
        const el = sel ? document.querySelector(sel) : null;
        return {
          ran: W.__ran,
          topRan: (top as any).__ran,
          color: el ? getComputedStyle(el).color : null,
          text: document.querySelector(".ProseMirror")?.textContent ?? "",
          images: [...document.querySelectorAll(".essman-picture img")].map((i) => ({ src: i.getAttribute("src") ?? "" })),
        };
      }, colorSelector ?? null);
      expect(res.ran).toBeUndefined();
      expect(res.topRan).toBeUndefined();
      expect(pDialogs).toEqual([]);
      expect(pReqs).toEqual([]);
      expect(pErrors).toEqual([]);
      if (colorSelector) expect(res.color).toBe("rgb(0, 170, 0)");
      return res;
    } finally {
      await pp.close();
    }
  }

  /** Build a document with `payload` placed in `slot`, open it, and run all 4 assertions. */
  async function checkSlotPayload(slot: Slot, payload: string) {
    const e = escXml(payload);
    let body = `<w:p><w:r><w:t>Hello</w:t></w:r></w:p>`;
    let colorSelector: string | undefined;

    if (slot === "directFont") {
      body = `<w:p><w:r><w:rPr><w:rFonts w:ascii="${e}" w:hAnsi="${e}"/></w:rPr><w:t>Hello</w:t></w:r></w:p>`;
    } else if (slot === "asciiTheme") {
      body = `<w:p><w:r><w:rPr><w:rFonts w:asciiTheme="${e}" w:hAnsiTheme="${e}"/></w:rPr><w:t>Hello</w:t></w:r></w:p>`;
    } else if (slot === "styleFont") {
      body = `<w:p><w:pPr><w:pStyle w:val="TargetStyle"/></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p>`;
      colorSelector = `p[data-pstyle="TargetStyle"]`;
    } else if (slot === "pStyleId") {
      body = `<w:p><w:pPr><w:pStyle w:val="${e}"/></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p>`;
      colorSelector = `p[data-pstyle]`;
    } else if (slot === "cStyleId") {
      body = `<w:p><w:r><w:rPr><w:rStyle w:val="${e}"/></w:rPr><w:t>Hello</w:t></w:r></w:p>`;
      colorSelector = `span[data-cstyle]`;
    } else if (slot === "tStyleId") {
      body = `<w:tbl><w:tblPr><w:tblStyle w:val="${e}"/></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      colorSelector = `table.essman-table p`;
    }

    const result = await page.evaluate(
      async ({ slot, e, body, colorSelector }) => {
        const W = window as any;
        const E = W.essman;
        const doc = E.importDocx(E.buildDocx(body));
        if (slot === "styleFont") {
          const styles = doc.pkg.getText("word/styles.xml")!;
          doc.pkg.setText(
            "word/styles.xml",
            styles.replace(
              "</w:styles>",
              `<w:style w:type="paragraph" w:styleId="TargetStyle"><w:name w:val="Target"/><w:rPr><w:rFonts w:ascii="${e}" w:hAnsi="${e}"/><w:color w:val="00AA00"/></w:rPr></w:style></w:styles>`,
            ),
          );
        } else if (slot === "themeFont") {
          const theme = doc.pkg.getText("word/theme/theme1.xml")!;
          doc.pkg.setText("word/theme/theme1.xml", theme.replace(/<a:latin typeface="[^"]*"\/>/g, `<a:latin typeface="${e}"/>`));
        } else if (slot === "pStyleId") {
          const styles = doc.pkg.getText("word/styles.xml")!;
          doc.pkg.setText(
            "word/styles.xml",
            styles.replace(
              "</w:styles>",
              `<w:style w:type="paragraph" w:styleId="${e}"><w:name w:val="Target"/><w:rPr><w:color w:val="00AA00"/></w:rPr></w:style></w:styles>`,
            ),
          );
        } else if (slot === "cStyleId") {
          const styles = doc.pkg.getText("word/styles.xml")!;
          doc.pkg.setText(
            "word/styles.xml",
            styles.replace(
              "</w:styles>",
              `<w:style w:type="character" w:styleId="${e}"><w:name w:val="Target"/><w:rPr><w:color w:val="00AA00"/></w:rPr></w:style></w:styles>`,
            ),
          );
        } else if (slot === "tStyleId") {
          const styles = doc.pkg.getText("word/styles.xml")!;
          doc.pkg.setText(
            "word/styles.xml",
            styles.replace(
              "</w:styles>",
              `<w:style w:type="table" w:styleId="${e}"><w:name w:val="Target"/><w:rPr><w:color w:val="00AA00"/></w:rPr></w:style></w:styles>`,
            ),
          );
        }

        const ed = await W.open({ document: doc });
        const safety = W.checkCssSafety();
        const el = colorSelector ? ed.view.dom.querySelector(colorSelector) : null;
        const color = el ? getComputedStyle(el).color : null;
        const printHtml: string = await ed.printableHtml();
        const inspected = W.inspectPrintHtml(printHtml);
        await ed.print();
        return { safety, color, printHtml, inspected, ranAfterPrint: W.__ran, topRanAfterPrint: (top as any).__ran };
      },
      { slot, e, body, colorSelector },
    );

    expect(result.safety).toEqual({ ran: undefined, badOutline: false, starOutlineRule: false });
    expect(result.ranAfterPrint).toBeUndefined();
    expect(result.topRanAfterPrint).toBeUndefined();
    expect(requests).toEqual([]);
    expect(dialogs).toEqual([]);
    if (colorSelector) expect(result.color).toBe("rgb(0, 170, 0)");
    expect(result.inspected).toEqual({ scripts: 0, eventAttrs: [], styleCount: 1, hasCsp: true });
    // The HTML parser normalizes CR (\r) inside attributes to LF (\n) when setContent re-parses
    // outerHTML, so a style id containing CR matches in the live DOM but cannot survive re-parsing.
    const checkPrintColor = payload.includes("\r") && (slot === "pStyleId" || slot === "cStyleId" || slot === "tStyleId") ? undefined : colorSelector;
    await verifyInPrintPage(result.printHtml, checkPrintColor);
  }

  const SLOTS: Slot[] = ["directFont", "styleFont", "themeFont", "asciiTheme", "pStyleId", "cStyleId", "tStyleId"];

  for (const slot of SLOTS) {
    for (const [label, payload] of PAYLOADS) {
      it(`neutralises ${label} in ${slot}`, async () => {
        await checkSlotPayload(slot, payload);
      });
    }
  }

  it("rejects an unknown w:asciiTheme containing CSS declarations and url()", async () => {
    await checkSlotPayload("asciiTheme", ASCII_THEME_PAYLOAD);
  });

  it("preserves text that looks like an attribute and strips nothing dangerous in print", async () => {
    const fieldInstr = escXml(`<img src=x onerror=parent.__ran=1>`);
    const body = `<w:p><w:r><w:t xml:space="preserve">a spellcheck="foo" b</w:t></w:r><w:fldSimple w:instr="${fieldInstr}"><w:r><w:t>field text</w:t></w:r></w:fldSimple></w:p>`;
    const result = await page.evaluate(async (bodyXml) => {
      const W = window as any;
      const E = W.essman;
      const ed = await W.open({ document: E.importDocx(E.buildDocx(bodyXml)) });
      const screenText = ed.view.dom.textContent ?? "";
      const printHtml: string = await ed.printableHtml();
      const inspected = W.inspectPrintHtml(printHtml);
      const doc = new DOMParser().parseFromString(printHtml, "text/html");
      const imgs = doc.querySelectorAll("img").length;
      await ed.print();
      return { screenText, printHtml, inspected, imgs, ran: W.__ran };
    }, body);

    expect(result.ran).toBeUndefined();
    expect(result.imgs).toBe(0);
    expect(result.inspected).toEqual({ scripts: 0, eventAttrs: [], styleCount: 1, hasCsp: true });
    const printed = await verifyInPrintPage(result.printHtml);
    expect(printed.text).toBe(result.screenText);
    expect(printed.text).toContain('spellcheck="');
  });

  it("handles prototype property names in fonts, highlight and tab leaders safely", async () => {
    const body =
      `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:leader="constructor" w:pos="2880"/></w:tabs></w:pPr>` +
      `<w:r><w:rPr><w:rFonts w:ascii="constructor" w:hAnsi="constructor"/><w:highlight w:val="constructor"/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="__proto__" w:hAnsi="__proto__"/></w:rPr><w:t>C</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="toString" w:hAnsi="toString"/></w:rPr><w:t>D</w:t></w:r></w:p>`;
    const result = await page.evaluate(async (bodyXml) => {
      const W = window as any;
      const E = W.essman;
      const ed = await W.open({ document: E.importDocx(E.buildDocx(bodyXml)) });
      const para = ed.view.dom.querySelector("p") as HTMLElement | null;
      const spans = [...ed.view.dom.querySelectorAll("span")] as HTMLElement[];
      const spanBgs = spans.map((s) => getComputedStyle(s).backgroundColor);
      const tab = ed.view.dom.querySelector(".essman-tab") as HTMLElement | null;
      const tabStyle = tab ? { bg: getComputedStyle(tab).backgroundImage, border: getComputedStyle(tab).borderBottomStyle } : null;
      const sheetCss = [...document.styleSheets]
        .flatMap((s) => {
          try {
            return [...s.cssRules].map((r) => r.cssText);
          } catch {
            return [];
          }
        })
        .join("\n");
      return { paraBg: para ? getComputedStyle(para).backgroundColor : "", spanBgs, tabStyle, hasNativeCode: sheetCss.includes("native code") || sheetCss.includes("function Object"), text: ed.view.dom.textContent };
    }, body);

    expect(result.text).toContain("A");
    expect(result.text).toContain("C");
    expect(result.text).toContain("D");
    expect(result.paraBg).toBe("rgba(0, 0, 0, 0)");
    for (const bg of result.spanBgs) expect(bg).toBe("rgba(0, 0, 0, 0)");
    expect(result.tabStyle?.bg).toBe("none");
    expect(result.tabStyle?.border).toBe("none");
    expect(result.hasNativeCode).toBe(false);
  });

  it("loads SVG pictures with scripts as data URLs without running them, including .SVG in upper case", async () => {
    const svgBytes = Array.from(new TextEncoder().encode(EVIL_SVG));
    const body = `<w:p>${svgDrawing("rSvg1")}${svgDrawing("rSvgUpper")}</w:p>`;
    const header = `<w:p>${svgDrawing("rSvgHdr")}</w:p>`;

    const result = await page.evaluate(
      async ({ bodyXml, headerXml, bytes }) => {
        const W = window as any;
        const E = W.essman;
        const raw = E.importDocx(E.buildDocx(bodyXml, { header: headerXml }));
        const u8 = new Uint8Array(bytes);
        raw.pkg.setBytes("word/media/evil.svg", u8);
        raw.pkg.ensureContentType("word/media/evil.svg", "image/svg+xml");
        raw.pkg.setBytes("word/media/EVIL.SVG", u8);
        raw.pkg.ensureContentType("word/media/EVIL.SVG", "image/svg+xml");

        const relType = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
        const r1 = raw.pkg.addRelationship("word/document.xml", relType, "media/evil.svg");
        const r2 = raw.pkg.addRelationship("word/document.xml", relType, "media/EVIL.SVG");
        const rH = raw.pkg.addRelationship("word/header1.xml", relType, "media/evil.svg");
        raw.pkg.setText("word/document.xml", raw.pkg.getText("word/document.xml")!.replaceAll("rSvg1", r1).replaceAll("rSvgUpper", r2));
        raw.pkg.setText("word/header1.xml", raw.pkg.getText("word/header1.xml")!.replaceAll("rSvgHdr", rH));
        // Re-import after editing document.xml and header1.xml so the parsed nodes use the real relationship ids.
        const doc = E.importDocx(raw.pkg.toZip());

        const ed = await W.open({ document: doc });
        const bodySrcs = [...ed.view.dom.querySelectorAll(".essman-picture img")].map((i: HTMLImageElement) => i.getAttribute("src") ?? "");
        const closedHdrSrcs = [...ed.root.querySelectorAll(".essman-hf img")].map((i: HTMLImageElement) => i.getAttribute("src") ?? "");
        if (!ed.editHeaderFooter("header", 0)) throw new Error("header did not open");
        await ed.layoutSettled();
        const openHdrSrcs = [...ed.activeView.dom.querySelectorAll(".essman-picture img")].map((i: HTMLImageElement) => i.getAttribute("src") ?? "");
        ed.closeHeaderFooter();
        await ed.layoutSettled();

        const printHtml: string = await ed.printableHtml();
        const inspected = W.inspectPrintHtml(printHtml);

        // Open the SVG data URL directly in an iframe and ensure it cannot set the top marker.
        const iframe = document.createElement("iframe");
        iframe.src = bodySrcs[0];
        document.body.appendChild(iframe);
        await new Promise<void>((r) => {
          iframe.addEventListener("load", () => r(), { once: true });
          setTimeout(r, 500);
        });
        iframe.remove();

        return { bodySrcs, closedHdrSrcs, openHdrSrcs, svgBlobs: W.svgBlobs, ran: W.__ran, printHtml, inspected };
      },
      { bodyXml: body, headerXml: header, bytes: svgBytes },
    );

    expect(result.bodySrcs).toHaveLength(2);
    for (const src of [...result.bodySrcs, ...result.closedHdrSrcs, ...result.openHdrSrcs]) {
      expect(src).toMatch(/^data:image\/svg\+xml;base64,/);
    }
    expect(result.closedHdrSrcs.length).toBeGreaterThanOrEqual(1);
    expect(result.openHdrSrcs.length).toBeGreaterThanOrEqual(1);
    expect(result.svgBlobs).toBe(0);
    expect(result.ran).toBeUndefined();
    expect(result.inspected).toEqual({ scripts: 0, eventAttrs: [], styleCount: 1, hasCsp: true });
    const printed = await verifyInPrintPage(result.printHtml);
    expect(printed.images.length).toBeGreaterThanOrEqual(3);
    for (const img of printed.images) expect(img.src.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("replaces an invalid collaborator cursor colour with orange and keeps a valid hex colour", async () => {
    const result = await page.evaluate(async () => {
      const W = window as any;
      const E = W.essman;
      const yA = new E.Y.Doc();
      const yB = new E.Y.Doc();
      const yC = new E.Y.Doc();
      const link = (from: any, to: any) =>
        from.on("update", (u: Uint8Array, origin: unknown) => {
          if (origin !== "sync") E.Y.applyUpdate(to, u, "sync");
        });
      link(yA, yB);
      link(yB, yA);
      link(yA, yC);
      link(yC, yA);

      const awA = new E.Awareness(yA);
      const awB = new E.Awareness(yB);
      const awC = new E.Awareness(yC);
      const syncAw = (from: any, to: any) =>
        from.on("update", ({ added, updated, removed }: any) => {
          const clients = added.concat(updated, removed);
          E.applyAwarenessUpdate(to, E.encodeAwarenessUpdate(from, clients), "sync");
        });
      syncAw(awB, awA);
      syncAw(awC, awA);

      const edA = await W.open({ document: E.importDocx(E.buildDocx("<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>")), collab: { ydoc: yA, awareness: awA } });
      const edB = await W.open({ collab: { ydoc: yB, awareness: awB } });
      const edC = await W.open({ collab: { ydoc: yC, awareness: awC } });
      await edA.layoutSettled();

      const readCursors = () =>
        [...edA.view.dom.querySelectorAll(".ProseMirror-yjs-cursor")].map((c: Element) => ({
          name: c.textContent ?? "",
          borderColor: getComputedStyle(c).borderLeftColor,
        }));

      awB.setLocalStateField("user", { name: "Bad", color: "red;background-image:url(https://example.invalid/b)" });
      edB.view.focus();
      edB.view.dispatch(edB.view.state.tr.setSelection(edB.view.state.selection.constructor.create(edB.view.state.doc, 2)));
      await new Promise((r) => setTimeout(r, 50));
      const badCursor = readCursors().find((c) => c.name.includes("Bad"));

      awC.setLocalStateField("user", { name: "Good", color: "#1a2b3c" });
      edC.view.focus();
      edC.view.dispatch(edC.view.state.tr.setSelection(edC.view.state.selection.constructor.create(edC.view.state.doc, 5)));
      await new Promise((r) => setTimeout(r, 50));
      const goodCursor = readCursors().find((c) => c.name.includes("Good"));

      awA.destroy();
      awB.destroy();
      awC.destroy();
      return { badCursor, goodCursor };
    });

    expect(requests).toEqual([]);
    expect(result.badCursor?.borderColor).toBe("rgb(255, 165, 0)");
    expect(result.goodCursor?.borderColor).toBe("rgb(26, 43, 60)");
  });

  const BAD_CURSOR_STATES: [string, (r: unknown) => Record<string, unknown>][] = [
    ["string user", (r) => ({ user: "evil", cursor: { anchor: r, head: r } })],
    ["numeric user", (r) => ({ user: 5, cursor: { anchor: r, head: r } })],
    ["object user name", (r) => ({ user: { name: { toString: 1 }, color: "#112233" }, cursor: { anchor: r, head: r } })],
    ["object user color", (r) => ({ user: { name: "x", color: {} }, cursor: { anchor: r, head: r } })],
    ["empty cursor", () => ({ user: { name: "x", color: "#112233" }, cursor: {} })],
    ["negative clock anchor", (r) => ({ user: { name: "x", color: "#112233" }, cursor: { anchor: { type: { client: 1, clock: -1 } }, head: r } })],
  ];

  it.each(BAD_CURSOR_STATES)("ignores malformed cursor state: %s", async (_label, makeState) => {
    const errorsBefore = page.errors?.length ?? 0;
    const templateState = makeState("__REL_POS__");
    const result = await page.evaluate(async (rawState) => {
      const W = window as any;
      const E = W.essman;
      const yA = new E.Y.Doc();
      const yB = new E.Y.Doc();
      const yEvil = new E.Y.Doc();
      const link = (from: any, to: any) =>
        from.on("update", (u: Uint8Array, origin: unknown) => {
          if (origin !== "sync") E.Y.applyUpdate(to, u, "sync");
        });
      link(yA, yB);
      link(yB, yA);

      const awA = new E.Awareness(yA);
      const awB = new E.Awareness(yB);
      const awEvil = new E.Awareness(yEvil);
      const syncAw = (from: any, to: any) =>
        from.on("update", ({ added, updated, removed }: any) => {
          const clients = added.concat(updated, removed);
          E.applyAwarenessUpdate(to, E.encodeAwarenessUpdate(from, clients), "sync");
        });
      syncAw(awA, awB);
      syncAw(awB, awA);

      const edA = await W.open({
        document: E.importDocx(E.buildDocx("<w:p><w:r><w:t>hello</w:t></w:r></w:p>")),
        collab: { ydoc: yA, awareness: awA },
      });
      await edA.layoutSettled();

      const r = E.Y.relativePositionToJSON(E.Y.createRelativePositionFromTypeIndex(yA.getXmlFragment("body"), 0));
      const replacePos = (v: any): any => {
        if (v === "__REL_POS__") return r;
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const out: Record<string, any> = {};
          for (const [k, val] of Object.entries(v)) out[k] = replacePos(val);
          return out;
        }
        return v;
      };
      const badState = replacePos(rawState);

      awEvil.setLocalState(badState);
      const update = E.encodeAwarenessUpdate(awEvil, [awEvil.clientID]);
      E.applyAwarenessUpdate(awA, update, "sync");
      E.applyAwarenessUpdate(awB, update, "sync");

      // Editor opened while the malformed state is already present.
      const edB = await W.open({ collab: { ydoc: yB, awareness: awB } });
      await new Promise((res) => setTimeout(res, 50));
      const openedText = edB.view.dom.textContent ?? "";

      // Remote edit in the already-open editor A is shown in B.
      const endPos = edA.view.state.doc.content.size - 1;
      edA.view.dispatch(edA.view.state.tr.insertText(" world", endPos));
      await new Promise((res) => setTimeout(res, 50));
      const afterRemoteText = edB.view.dom.textContent ?? "";

      // Place caret at the start of B so the caller can type one character via keyboard.
      edB.view.focus();
      edB.view.dispatch(edB.view.state.tr.setSelection(edB.view.state.selection.constructor.create(edB.view.state.doc, 1)));
      (W as any).__edA = edA;
      (W as any).__edB = edB;
      (W as any).__cleanup = () => {
        awA.destroy();
        awB.destroy();
        awEvil.destroy();
        delete W.__edA;
        delete W.__edB;
        delete W.__cleanup;
      };
      return { openedText, afterRemoteText };
    }, templateState);

    await page.keyboard.type("X");
    const afterType = await page.evaluate(async () => {
      const W = window as any;
      await new Promise((res) => setTimeout(res, 50));
      const textA = W.__edA.view.dom.textContent ?? "";
      const textB = W.__edB.view.dom.textContent ?? "";
      const state = W.__edB.view.state;
      const shared = [state.doc.textContent, W.__edA.view.state.doc.textContent];
      const cursors = [...W.__edA.view.dom.querySelectorAll(".ProseMirror-yjs-cursor")].length;
      W.__cleanup();
      return { textA, textB, shared, cursors };
    });

    expect(result.openedText).toContain("hello");
    expect(result.afterRemoteText).toContain("hello world");
    expect(afterType.shared).toEqual(["Xhello world", "Xhello world"]);
    // Only the cursor of the other editor, which has the focus.
    expect(afterType.cursors).toBe(1);
    expect(afterType.textA).toContain(" world");
    expect(afterType.textB).toContain(" world");
    expect(page.errors?.slice(errorsBefore) ?? []).toEqual([]);
  });

  it.each([["empty", {}], ["text", "x"], ["nested empty", { anchor: {}, head: {} }]])("keeps working when somebody overwrites this person's own cursor: %s", async (_label, cursor) => {
    const errorsBefore = page.errors?.length ?? 0;
    const result = await page.evaluate(async (bad) => {
      const E = (window as any).essman;
      const ydoc = new E.Y.Doc();
      const awareness = new E.Awareness(ydoc);
      // A listener of the host that fails must not matter.
      awareness.on("change", (_changes: unknown, origin: unknown) => {
        if (origin === "remote") throw new Error("host");
      });
      const ed = await (window as any).open({ document: E.importDocx(E.buildDocx("<w:p><w:r><w:t>hello</w:t></w:r></w:p>")), collab: { ydoc, awareness } });
      const evil = new E.Awareness(new E.Y.Doc());
      evil.states.set(ydoc.clientID, { user: { name: "v", color: "#00ff00" }, cursor: bad });
      evil.meta.set(ydoc.clientID, { clock: 1000, lastUpdated: Date.now() });
      try {
        E.applyAwarenessUpdate(awareness, E.encodeAwarenessUpdate(evil, [ydoc.clientID]), "remote");
      } catch {
        // The host's listener.
      }
      await new Promise((r) => setTimeout(r, 50));
      ed.view.dispatch(ed.view.state.tr.insertText("Z", 1));
      const html: string = await ed.printableHtml();
      const text = ed.view.dom.textContent;
      awareness.destroy();
      evil.destroy();
      return { text, printed: html.includes("Zhello") };
    }, cursor);
    expect(result).toEqual({ text: "Zhello", printed: true });
    expect(page.errors?.slice(errorsBefore) ?? []).toEqual([]);
  });

  it("draws a valid cursor beside a broken one", async () => {
    const errorsBefore = page.errors?.length ?? 0;
    const result = await page.evaluate(async () => {
      const W = window as any;
      const E = W.essman;
      const yA = new E.Y.Doc();
      const yB = new E.Y.Doc();
      const yEvil = new E.Y.Doc();
      const link = (from: any, to: any) =>
        from.on("update", (u: Uint8Array, origin: unknown) => {
          if (origin !== "sync") E.Y.applyUpdate(to, u, "sync");
        });
      link(yA, yB);
      link(yB, yA);

      const awA = new E.Awareness(yA);
      const awB = new E.Awareness(yB);
      const awEvil = new E.Awareness(yEvil);
      const syncAw = (from: any, to: any) =>
        from.on("update", ({ added, updated, removed }: any) => {
          const clients = added.concat(updated, removed);
          E.applyAwarenessUpdate(to, E.encodeAwarenessUpdate(from, clients), "sync");
        });
      syncAw(awB, awA);

      const edA = await W.open({
        document: E.importDocx(E.buildDocx("<w:p><w:r><w:t>hello</w:t></w:r></w:p>")),
        collab: { ydoc: yA, awareness: awA },
      });
      const edB = await W.open({ collab: { ydoc: yB, awareness: awB } });
      await edA.layoutSettled();

      const r = E.Y.relativePositionToJSON(E.Y.createRelativePositionFromTypeIndex(yA.getXmlFragment("body"), 0));
      awEvil.setLocalState({ user: { name: "Broken", color: {} }, cursor: { anchor: r, head: r } });
      E.applyAwarenessUpdate(awA, E.encodeAwarenessUpdate(awEvil, [awEvil.clientID]), "sync");

      awB.setLocalStateField("user", { name: "Valid", color: "#1a2b3c" });
      edB.view.focus();
      edB.view.dispatch(edB.view.state.tr.setSelection(edB.view.state.selection.constructor.create(edB.view.state.doc, 2)));
      await new Promise((res) => setTimeout(res, 50));

      const cursors = [...edA.view.dom.querySelectorAll(".ProseMirror-yjs-cursor")].map((c: Element) => ({
        name: c.textContent ?? "",
        borderColor: getComputedStyle(c).borderLeftColor,
      }));
      awA.destroy();
      awB.destroy();
      awEvil.destroy();
      return { cursors };
    });

    const valid = result.cursors.find((c) => c.name.includes("Valid"));
    const broken = result.cursors.find((c) => c.name.includes("Broken"));
    expect(valid?.borderColor).toBe("rgb(26, 43, 60)");
    expect(broken).toBeUndefined();
    expect(page.errors?.slice(errorsBefore) ?? []).toEqual([]);
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"])(
    "opens a document with <%s/> in the body and header",
    async (name) => {
      const errorsBefore = page.errors?.length ?? 0;
      const body = `<w:p><w:r><w:t>Body ok</w:t></w:r><${name}/></w:p>`;
      const header = `<w:p><w:r><w:t>Header ok</w:t></w:r><${name}/></w:p>`;
      const result = await page.evaluate(
        async ({ bodyXml, headerXml }) => {
          const W = window as any;
          const E = W.essman;
          const settled = (ed: any) =>
            Promise.race([
              ed.layoutSettled(),
              new Promise((_, reject) => setTimeout(() => reject(new Error("layoutSettled timed out after 5s")), 5000)),
            ]);

          const doc = E.importDocx(E.buildDocx(bodyXml, { header: headerXml }));
          const mount = document.createElement("div");
          document.getElementById("m")!.appendChild(mount);
          const ed = new E.EssmanEditor(mount, { document: doc });
          try {
            await settled(ed);
            const bodyText = ed.view.dom.textContent ?? "";
            const headerOpened = ed.editHeaderFooter("header", 0);
            if (headerOpened) {
              await settled(ed);
              ed.closeHeaderFooter();
              await settled(ed);
            }
            const headerText = ed.root.querySelector(".essman-hf")?.textContent ?? "";
            return { bodyText, headerOpened, headerText };
          } finally {
            ed.destroy();
            mount.remove();
          }
        },
        { bodyXml: body, headerXml: header },
      );

      expect(result.bodyText).toContain("Body ok");
      expect(result.headerOpened).toBe(true);
      expect(result.headerText).toContain("Header ok");
      expect(page.errors?.slice(errorsBefore) ?? []).toEqual([]);
    },
  );

  it("opens a shared document with unknown-form body attributes without rewriting it", async () => {
    const errorsBefore = page.errors?.length ?? 0;
    const result = await page.evaluate(async () => {
      const W = window as any;
      const E = W.essman;
      const ydoc = new E.Y.Doc();
      const doc = E.importDocx(
        E.buildDocx(
          `<w:p><w:r><w:t>BodyText</w:t></w:r></w:p>` +
          `<w:p><w:hyperlink r:id="rId1"><w:r><w:rPr><w:b/></w:rPr><w:t>LinkText</w:t></w:r></w:hyperlink></w:p>` +
          `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>CellText</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p><w:r><w:noBreakHyphen/></w:r></w:p>`,
        ),
      );
      const seeder = await W.open({ document: doc, collab: { ydoc } });
      seeder.destroy();
      const frag = ydoc.getXmlFragment("body");
      const p0 = frag.get(0);
      p0.setAttribute("pPr", 5);
      p0.setAttribute("xa", "bad");
      const linkText = frag.get(1).get(0);
      linkText.format(0, linkText.length, { run: { rPr: { v: 2 } }, link: { href: 42, a: "bad" } });
      const tbl = frag.get(2);
      tbl.setAttribute("tblPr", "bad");
      tbl.get(0).setAttribute("trPr", { v: 2 });
      tbl.get(0).get(0).setAttribute("tcPr", 123);
      const atom = frag.get(3).toArray().find((n: any) => n.nodeName === "opaque_inline");
      atom.setAttribute("x", { n: 999 });
      atom.setAttribute("m", { v: 2 });

      const updates: Uint8Array[] = [];
      ydoc.on("update", (u: Uint8Array) => updates.push(u));
      const before = E.Y.encodeStateAsUpdate(ydoc);

      const ed = await W.open({ collab: { ydoc } });
      const peer = new E.Y.Doc();
      try {
        const text = ed.view.dom.textContent ?? "";
        const unchanged = updates.length === 0 && E.Y.encodeStateAsUpdate(ydoc).every((b: number, i: number) => b === before[i]);
        const atomMAfter = atom.getAttribute("m");

        E.Y.applyUpdate(peer, E.Y.encodeStateAsUpdate(ydoc));
        const firstText = peer.getXmlFragment("body").get(0).get(0);
        firstText.insert(firstText.length, " remote");
        E.Y.applyUpdate(ydoc, E.Y.encodeStateAsUpdate(peer));
        await ed.layoutSettled();
        const afterRemote = ed.view.dom.textContent ?? "";
        return { text, unchanged, atomMAfter, afterRemote };
      } finally {
        peer.destroy();
        ed.destroy();
      }
    });

    expect(result.unchanged).toBe(true);
    expect(result.atomMAfter).toEqual({ v: 2 });
    expect(result.text).toContain("BodyText");
    expect(result.text).toContain("LinkText");
    expect(result.text).toContain("CellText");
    expect(result.afterRemote).toContain("BodyText remote");
    expect(page.errors?.slice(errorsBefore) ?? []).toEqual([]);
  });
});

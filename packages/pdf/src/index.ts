/**
 * @essman/pdf: server-side PDF export (headless Chromium using the editor's
 * own layout) and best-effort PDF import (paragraphs, styles, lists, tables,
 * section page sizes, and pluggable / Tesseract OCR for scans).
 *
 * Fonts are resolved on the machine that renders: install the document's
 * fonts (or metric-compatible ones such as Carlito, Caladea and Liberation)
 * there, or text will reflow.
 */
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { Browser } from "playwright-core";

export interface PdfRendererOptions {
  /** Path to a Chromium / Chrome executable. Defaults to playwright's own download. */
  executablePath?: string;
  /** Reuse an already launched browser (it is not closed by close()). */
  browser?: Browser;
}

export interface RenderOptions {
  /** Give up after this many milliseconds (default 60 000). */
  timeoutMs?: number;
}

export interface PdfResult {
  pdf: Uint8Array;
  pages: number;
  /** Page size of the document's (final) section, in points. */
  widthPt: number;
  heightPt: number;
  /** Each page's size, in points (sections may differ). */
  pageSizes: { widthPt: number; heightPt: number }[];
}

const here = dirname(fileURLToPath(import.meta.url));
let rendererScript: Promise<string> | undefined;

/** The browser bundle: prebuilt in dist/ when published, built on first use in the workspace. */
function loadRendererScript(): Promise<string> {
  rendererScript ??= (async () => {
    const prebuilt = join(here, "renderer.global.js");
    if (existsSync(prebuilt)) return readFileSync(prebuilt, "utf8");
    const { build } = await import("esbuild");
    const out = await build({
      entryPoints: [join(here, "renderer.ts")],
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      write: false,
      logLevel: "silent",
    });
    return out.outputFiles[0].text;
  })();
  return rendererScript;
}

const PAGE_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="essman"></div></body></html>`;

/** A reusable renderer: one browser, one fresh page per document. */
export class PdfRenderer {
  private constructor(private browser: Browser, private owned: boolean) {}

  static async launch(opts: PdfRendererOptions = {}): Promise<PdfRenderer> {
    if (opts.browser) return new PdfRenderer(opts.browser, false);
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: opts.executablePath });
    return new PdfRenderer(browser, true);
  }

  async render(docx: Uint8Array, opts: RenderOptions = {}): Promise<PdfResult> {
    const timeout = opts.timeoutMs ?? 60_000;
    const context = await this.browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(timeout);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.setContent(PAGE_HTML);
      await page.addScriptTag({ content: await loadRendererScript() });
      const info = await page.evaluate((b64) => window.essmanRender(b64), Buffer.from(docx).toString("base64"));
      if (errors.length) throw new Error(`essman renderer failed: ${errors.join("; ")}`);
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
      return { pdf: new Uint8Array(pdf), ...info };
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    if (this.owned) await this.browser.close();
  }
}

/** One-off conversion. For many documents, keep a PdfRenderer instead. */
export async function docxToPdf(docx: Uint8Array, opts: PdfRendererOptions & RenderOptions = {}): Promise<Uint8Array> {
  const renderer = await PdfRenderer.launch(opts);
  try {
    return (await renderer.render(docx, opts)).pdf;
  } finally {
    await renderer.close();
  }
}

export {
  pdfToDocx,
  importPdf,
  tesseractOcr,
  parsePdftohtmlXml,
  parseTesseractTsv,
  reconstructDocxFromPages,
  type PdfImportOptions,
  type PdfImportResult,
  type ImportedPdfDocument,
  type OcrProvider,
  type OcrPageInfo,
  type OcrResult,
  type TesseractOcrOptions,
  type ExtractedPage,
  type ExtractedSpan,
  type ExtractedRun,
} from "./import.js";

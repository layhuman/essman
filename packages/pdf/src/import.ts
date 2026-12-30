/**
 * Best-effort PDF import: reconstructs an editable OOXML `.docx` package
 * (paragraphs, headings, inline styles, lists, tables, safe links, and
 * per-section page sizes) from a PDF, with optional OCR for scanned pages.
 *
 * Uses Poppler (`pdftohtml` / `pdftoppm`) for extraction and rasterization,
 * and either a caller-supplied `OcrProvider` or Tesseract (`tesseractOcr`) for
 * scanned pages. All subprocesses are invoked with `execFile` (never a shell)
 * and untrusted PDF text/links are sanitized before entering OOXML.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  blankDocx,
  addList,
  child,
  el,
  parseXml,
  serializeXml,
  setProp,
  PPR_ORDER,
  RPR_ORDER,
  TBLPR_ORDER,
  TCPR_ORDER,
  SECTPR_ORDER,
  REL_TYPES,
  type OpcPackage,
  type PropList,
  type XElement,
  type XNode,
} from "@essman/ooxml";
import { safeLinkTarget } from "@essman/model";
import { importDocx, type EssmanDocument } from "@essman/docx";

const execFileAsync = promisify(execFile);

/** Default maximum input PDF size (50 MiB). */
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
/** Default subprocess timeout (60 s). */
const DEFAULT_TIMEOUT_MS = 60_000;
/** Default subprocess stdout buffer (64 MiB). */
const MAX_BUFFER = 64 * 1024 * 1024;
/** Most pixels a page is rasterized to for OCR (A4 at 600 dpi is 35 million). */
const MAX_OCR_PIXELS = 40_000_000;
/** Default limit on the number of pages sent to OCR. */
const DEFAULT_MAX_OCR_PAGES = 200;
/** Word's largest page side: 22 inches. */
const MAX_PAGE_PT = 1584;
/** Word's largest number of table columns. */
const MAX_TABLE_COLUMNS = 63;
/**
 * Segments that table detection may look at in vain on one page. Real pages
 * need a few hundred; a crafted one would otherwise take quadratic time.
 */
const TABLE_SCAN_BUDGET = 100_000;
/** Numbered lists created per document; further ones keep their numbers as text. */
const MAX_NUMBERED_LISTS = 1000;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ExtractedRun {
  text: string;
  fontFamily?: string;
  fontSizePt?: number;
  bold?: boolean;
  italic?: boolean;
  /** 6-digit uppercase hex RGB (without `#`), omitted for black/default. */
  color?: string;
  /** Raw link target extracted from PDF annotation (validated before export). */
  href?: string;
}

export interface ExtractedSpan {
  /** Top edge from page top, in PDF points. */
  top: number;
  /** Left edge from page left, in PDF points. */
  left: number;
  /** Bounding width, in PDF points. */
  width: number;
  /** Bounding height, in PDF points. */
  height: number;
  runs: ExtractedRun[];
}

export interface ExtractedPage {
  /** 1-based page number. */
  number: number;
  widthPt: number;
  heightPt: number;
  spans: ExtractedSpan[];
}

export interface OcrPageInfo {
  /** 1-based page number. */
  page: number;
  widthPt: number;
  heightPt: number;
  /** The resolution the image was really rendered at. */
  dpi: number;
}

export type OcrResult = string | { spans: ExtractedSpan[] };

/** Host-supplied or built-in OCR callback receiving a rasterized page PNG. */
export type OcrProvider = (imagePng: Uint8Array, page: OcrPageInfo) => Promise<OcrResult> | OcrResult;

export interface TesseractOcrOptions {
  /** Tesseract language(s), e.g. `"eng"` or `"eng+fra"`. Default `"eng"`. */
  lang?: string;
  /** Path to the `tesseract` executable. Default `"tesseract"`. */
  tesseractPath?: string;
  /** Per-page timeout in milliseconds. Default 60 000. */
  timeoutMs?: number;
}

export interface PdfImportOptions {
  /**
   * When to run OCR:
   * - `"auto"` (default): OCR pages with fewer than `ocrMinChars` extracted characters.
   * - `"always"`: OCR every page (ignores embedded PDF text layer).
   * - `"off"`: never run OCR.
   */
  ocr?: "auto" | "always" | "off";
  /** Custom OCR provider (e.g. cloud OCR or `tesseractOcr()`). */
  ocrProvider?: OcrProvider;
  /** Language passed to the default Tesseract provider when `ocrProvider` is omitted. Default `"eng"`. */
  ocrLang?: string;
  /** DPI used when rasterizing pages for OCR, lowered for very large pages (see `OcrPageInfo.dpi`). Default `200`. */
  ocrDpi?: number;
  /** Character threshold below which a page is considered scanned in `"auto"` mode. Default `20`. */
  ocrMinChars?: number;
  /** Most pages sent to OCR; the others are left as they are, with a warning. Default `200`. */
  maxOcrPages?: number;
  /** Maximum PDF byte length accepted. Default 50 MiB. */
  maxBytes?: number;
  /** Per-subprocess timeout in milliseconds. Default 60 000. */
  timeoutMs?: number;
  /** Path to Poppler's `pdftohtml` binary. Default `"pdftohtml"`. */
  pdftohtmlPath?: string;
  /** Path to Poppler's `pdftoppm` binary. Default `"pdftoppm"`. */
  pdftoppmPath?: string;
  /** Path to `tesseract` binary when using default OCR. Default `"tesseract"`. */
  tesseractPath?: string;
}

export interface PdfImportResult {
  /** Reconstructed `.docx` archive bytes. */
  docx: Uint8Array;
  /** Number of pages in the source PDF. */
  pages: number;
  /** 1-based page numbers that were processed with OCR. */
  ocrPages: number[];
  /** Non-fatal warnings encountered during import. */
  warnings: string[];
}

export type ImportedPdfDocument = EssmanDocument & {
  pages: number;
  ocrPages: number[];
  warnings: string[];
};

// ---------------------------------------------------------------------------
// Input validation & XML safety helpers
// ---------------------------------------------------------------------------

function maxOf<T>(items: readonly T[], value: (item: T) => number): number {
  let out = -Infinity;
  for (const item of items) out = Math.max(out, value(item));
  return out;
}

function minOf<T>(items: readonly T[], value: (item: T) => number): number {
  return -maxOf(items, (item) => -value(item));
}

/** Remove illegal XML 1.0 control characters and noncharacters (keep tab, LF, CR). */
function sanitizeXmlText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g, "");
}

function sanitizeFontName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = sanitizeXmlText(raw).replace(/["'<>&]/g, "").trim().slice(0, 128);
  return cleaned || undefined;
}

function validatePdfBytes(pdf: Uint8Array, maxBytes: number): void {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error("Invalid maxBytes option: must be a positive finite number.");
  }
  if (!(pdf instanceof Uint8Array) || pdf.byteLength < 8) {
    throw new Error("Invalid PDF: input is empty or too short.");
  }
  if (pdf.byteLength > maxBytes) {
    throw new Error(`PDF exceeds maximum allowed size (${pdf.byteLength} > ${maxBytes} bytes).`);
  }
  const head = Buffer.from(pdf.subarray(0, Math.min(1024, pdf.byteLength))).toString("latin1");
  if (!head.includes("%PDF-")) {
    throw new Error("Invalid PDF: missing %PDF- header.");
  }
}

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    const code = ent.startsWith("#x") ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
    // Reject surrogate halves and XML 1.0 noncharacters.
    if ((code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) return "";
    return String.fromCodePoint(code);
  });
}

/** Find the closing `>` of an XML tag starting at `start`, ignoring `>` inside quoted attribute values. */
function findTagEnd(xml: string, start: number): number {
  let quote = 0;
  for (let i = start; i < xml.length; i++) {
    const ch = xml.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
    } else if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return i;
    }
  }
  return -1;
}

/** Linear-time XML attribute scanner (zero regex backtracking). */
function parseTagAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const len = raw.length;
  let i = 0;
  const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;
  const isNameChar = (c: number) =>
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 58 || c === 45 || c === 46;

  while (i < len) {
    while (i < len && (isWs(raw.charCodeAt(i)) || raw.charCodeAt(i) === 47)) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && isNameChar(raw.charCodeAt(i))) i++;
    const name = raw.slice(nameStart, i);
    if (!name) {
      i++;
      continue;
    }
    while (i < len && isWs(raw.charCodeAt(i))) i++;
    if (i >= len || raw.charCodeAt(i) !== 61) continue; // '='
    i++;
    while (i < len && isWs(raw.charCodeAt(i))) i++;
    if (i >= len) break;
    const q = raw.charCodeAt(i);
    if (q !== 34 && q !== 39) continue;
    i++;
    const valStart = i;
    while (i < len && raw.charCodeAt(i) !== q) i++;
    out[name] = decodeXmlEntities(raw.slice(valStart, i));
    if (i < len) i++;
  }
  return out;
}

/** Clean PDF subset prefix & style suffix from a PostScript/PDF font name. */
function parseFontInfo(rawFamily: string | undefined): { family?: string; bold: boolean; italic: boolean } {
  if (!rawFamily) return { bold: false, italic: false };
  const bounded = sanitizeXmlText(rawFamily).slice(0, 256);
  const stripped = bounded.replace(/^[A-Z]{6}\+/, "").trim();
  const bold = /(?:^|[-,\s_])(?:bold|black|heavy|semibold|demibold|demi|extrabold|ultrabold)/i.test(stripped) || /Bold/i.test(stripped);
  const italic = /(?:^|[-,\s_])(?:italic|oblique|slanted)/i.test(stripped) || /(?:Italic|Oblique)/i.test(stripped);
  let family = stripped
    .replace(/(?:BoldItalic|BoldOblique|SemiBoldItalic|Bold|Italic|Oblique|Regular|Medium|Roman|Light|Thin|Black|Heavy|SemiBold|DemiBold|PSMT|MT|PS)\b/gi, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  while (family.length > 0 && (family.endsWith("-") || family.endsWith("_") || family.endsWith(",") || family.endsWith(" "))) {
    family = family.slice(0, -1);
  }
  const clean = sanitizeFontName(family) ?? sanitizeFontName(stripped);
  return { family: clean, bold, italic };
}

function finiteOr(raw: string | undefined, fallback: number, min = -Infinity): number {
  if (raw === undefined) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function normalizeColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim());
  if (!m) return undefined;
  const hex = m[1]!.toUpperCase();
  return hex === "000000" ? undefined : hex;
}

// ---------------------------------------------------------------------------
// Stage 1: Parse Poppler `pdftohtml -xml` output
// ---------------------------------------------------------------------------

interface FontSpec {
  sizePt: number;
  family?: string;
  bold: boolean;
  italic: boolean;
  color?: string;
}

/**
 * Parse `pdftohtml -xml` XML into structured pages and positioned text runs.
 * Preserves exact inline whitespace between `<b>`, `<i>`, and `<a>` elements.
 */
export function parsePdftohtmlXml(xml: string): ExtractedPage[] {
  const pages: ExtractedPage[] = [];
  const fonts = new Map<string, FontSpec>();

  // Match page blocks sequentially (linear scan via indexOf to avoid regex backtracking).
  let cursor = 0;
  while (true) {
    const pageOpen = xml.indexOf("<page ", cursor);
    if (pageOpen === -1) break;
    const pageTagEnd = findTagEnd(xml, pageOpen + 6);
    if (pageTagEnd === -1) break;
    const pageSelfClosing = xml[pageTagEnd - 1] === "/";
    const pageAttrs = parseTagAttrs(xml.slice(pageOpen + 6, pageSelfClosing ? pageTagEnd - 1 : pageTagEnd));
    let pageBody = "";
    if (pageSelfClosing) {
      cursor = pageTagEnd + 1;
    } else {
      const pageClose = xml.indexOf("</page>", pageTagEnd);
      const pageEnd = pageClose === -1 ? xml.length : pageClose;
      pageBody = xml.slice(pageTagEnd + 1, pageEnd);
      cursor = pageClose === -1 ? xml.length : pageClose + 7;
    }

    const pageNum = parseInt(pageAttrs.number ?? String(pages.length + 1), 10) || pages.length + 1;
    const widthPt = finiteOr(pageAttrs.width, 612, 36);
    const heightPt = finiteOr(pageAttrs.height, 792, 36);

    // Collect any <fontspec .../> declarations inside this page.
    let fIdx = 0;
    while (true) {
      const fsOpen = pageBody.indexOf("<fontspec ", fIdx);
      if (fsOpen === -1) break;
      const fsEnd = findTagEnd(pageBody, fsOpen + 10);
      if (fsEnd === -1) break;
      const fsSelf = pageBody[fsEnd - 1] === "/";
      const fa = parseTagAttrs(pageBody.slice(fsOpen + 10, fsSelf ? fsEnd - 1 : fsEnd));
      const id = fa.id;
      if (id !== undefined) {
        const size = finiteOr(fa.size, 11, 1);
        const fi = parseFontInfo(fa.family);
        fonts.set(id, {
          sizePt: size,
          family: fi.family,
          bold: fi.bold,
          italic: fi.italic,
          color: normalizeColor(fa.color),
        });
      }
      fIdx = fsEnd + 1;
    }

    const spans: ExtractedSpan[] = [];
    let tIdx = 0;
    while (true) {
      const tOpen = pageBody.indexOf("<text ", tIdx);
      if (tOpen === -1) break;
      const tTagEnd = findTagEnd(pageBody, tOpen + 6);
      if (tTagEnd === -1) break;
      const selfClosing = pageBody[tTagEnd - 1] === "/";
      const ta = parseTagAttrs(pageBody.slice(tOpen + 6, selfClosing ? tTagEnd - 1 : tTagEnd));
      let inner = "";
      if (selfClosing) {
        tIdx = tTagEnd + 1;
      } else {
        const tClose = pageBody.indexOf("</text>", tTagEnd);
        if (tClose === -1) break;
        inner = pageBody.slice(tTagEnd + 1, tClose);
        tIdx = tClose + 7;
      }

      const spec = fonts.get(ta.font ?? "");
      const runs = parseInlineRuns(inner, spec);
      if (!runs.some((r) => r.text.length > 0)) continue;
      spans.push({
        top: finiteOr(ta.top, 0),
        left: finiteOr(ta.left, 0),
        width: finiteOr(ta.width, 0, 0),
        height: finiteOr(ta.height, spec?.sizePt ?? 11, 1),
        runs,
      });
    }

    pages.push({ number: pageNum, widthPt, heightPt, spans });
  }

  return pages;
}

/** Parse inline `<b>`, `<i>`, `<a href="...">`, and text inside a `<text>` node. */
function parseInlineRuns(inner: string, spec: FontSpec | undefined): ExtractedRun[] {
  const runs: ExtractedRun[] = [];
  let boldDepth = 0;
  let italicDepth = 0;
  const hrefStack: (string | undefined)[] = [];

  const pushText = (raw: string) => {
    const text = sanitizeXmlText(decodeXmlEntities(raw));
    if (!text) return;
    const bold = (spec?.bold ?? false) || boldDepth > 0;
    const italic = (spec?.italic ?? false) || italicDepth > 0;
    const href = hrefStack.length ? hrefStack[hrefStack.length - 1] : undefined;
    const run: ExtractedRun = {
      text,
      fontFamily: spec?.family,
      fontSizePt: spec?.sizePt,
      bold: bold || undefined,
      italic: italic || undefined,
      color: spec?.color,
      href,
    };
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.fontFamily === run.fontFamily &&
      prev.fontSizePt === run.fontSizePt &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      prev.color === run.color &&
      prev.href === run.href
    ) {
      prev.text += run.text;
    } else {
      runs.push(run);
    }
  };

  let i = 0;
  while (i < inner.length) {
    const lt = inner.indexOf("<", i);
    if (lt === -1) {
      pushText(inner.slice(i));
      break;
    }
    if (lt > i) pushText(inner.slice(i, lt));
    const gt = findTagEnd(inner, lt + 1);
    if (gt === -1) {
      pushText(inner.slice(lt));
      break;
    }
    const tag = inner.slice(lt + 1, gt).trim();
    if (!tag.endsWith("/")) {
      const lower = tag.toLowerCase();
      if (lower === "b" || lower.startsWith("b ")) boldDepth++;
      else if (lower === "/b") boldDepth = Math.max(0, boldDepth - 1);
      else if (lower === "i" || lower.startsWith("i ")) italicDepth++;
      else if (lower === "/i") italicDepth = Math.max(0, italicDepth - 1);
      else if (lower === "a" || lower.startsWith("a ")) {
        const a = parseTagAttrs(tag.slice(1));
        hrefStack.push(a.href);
      } else if (lower === "/a") {
        hrefStack.pop();
      }
    }
    i = gt + 1;
  }

  return runs;
}

// ---------------------------------------------------------------------------
// Stage 2: OCR (Tesseract TSV parser + provider + pdftoppm rasterizer)
// ---------------------------------------------------------------------------

/**
 * Parse Tesseract `tsv` output into positioned `ExtractedSpan[]` (in PDF points).
 * Groups recognized words by `(block_num, par_num, line_num)` into visual lines.
 */
export function parseTesseractTsv(tsv: string, dpi = 200): ExtractedSpan[] {
  const scale = 72 / Math.max(1, dpi);
  const lines = tsv.split(/\r?\n/);
  if (lines.length < 2) return [];

  interface WordBox {
    left: number;
    top: number;
    right: number;
    bottom: number;
    text: string;
  }
  const byLine = new Map<string, WordBox[]>();
  const order: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split("\t");
    if (cols.length < 12) continue;
    const level = parseInt(cols[0]!, 10);
    if (level !== 5) continue; // level 5 = word
    const conf = parseFloat(cols[10]!);
    const text = sanitizeXmlText(cols.slice(11).join("\t")).trim();
    if (!text || (Number.isFinite(conf) && conf < 0)) continue;
    const left = (parseFloat(cols[6]!) || 0) * scale;
    const top = (parseFloat(cols[7]!) || 0) * scale;
    const width = Math.max(1, (parseFloat(cols[8]!) || 0) * scale);
    const height = Math.max(4, (parseFloat(cols[9]!) || 12) * scale);
    const key = `${cols[2]}:${cols[3]}:${cols[4]}`;
    let arr = byLine.get(key);
    if (!arr) {
      arr = [];
      byLine.set(key, arr);
      order.push(key);
    }
    arr.push({ left, top, right: left + width, bottom: top + height, text });
  }

  const spans: ExtractedSpan[] = [];
  for (const key of order) {
    const words = byLine.get(key)!.sort((a, b) => a.left - b.left);
    // Split a Tesseract line into separate spans if there is a wide column gap (table cells).
    let seg: WordBox[] = [];
    const flush = () => {
      if (!seg.length) return;
      const top = minOf(seg, (w) => w.top);
      const bottom = maxOf(seg, (w) => w.bottom);
      const left = seg[0]!.left;
      const right = seg[seg.length - 1]!.right;
      const height = Math.max(6, bottom - top);
      const fontSizePt = Math.max(7, Math.min(48, Math.round(height * 0.8 * 2) / 2));
      spans.push({
        top,
        left,
        width: Math.max(1, right - left),
        height,
        runs: [{ text: seg.map((w) => w.text).join(" "), fontSizePt }],
      });
      seg = [];
    };

    for (const w of words) {
      if (seg.length) {
        const prev = seg[seg.length - 1]!;
        const gap = w.left - prev.right;
        const h = Math.max(prev.bottom - prev.top, w.bottom - w.top);
        if (gap > Math.max(16, h * 1.6)) flush();
      }
      seg.push(w);
    }
    flush();
  }

  return spans;
}

/**
 * Create an `OcrProvider` backed by the local `tesseract` CLI.
 * Passes image bytes through a temporary PNG file and parses TSV output for layout boxes.
 */
export function tesseractOcr(opts: TesseractOcrOptions = {}): OcrProvider {
  const bin = opts.tesseractPath ?? "tesseract";
  const lang = opts.lang ?? "eng";
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return async (imagePng: Uint8Array, page: OcrPageInfo): Promise<OcrResult> => {
    const dir = await mkdtemp(join(tmpdir(), "essman-ocr-"));
    try {
      const imgPath = join(dir, "page.png");
      await writeFile(imgPath, imagePng);
      const { stdout } = await execFileAsync(bin, [imgPath, "stdout", "-l", lang, "--dpi", String(page.dpi), "tsv"], {
        encoding: "utf8",
        timeout,
        maxBuffer: MAX_BUFFER,
      });
      return { spans: parseTesseractTsv(stdout, page.dpi) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

function ocrTextToSpans(text: string, page: OcrPageInfo): ExtractedSpan[] {
  const clean = sanitizeXmlText(text).replace(/\r\n/g, "\n");
  const lines = clean.split("\n");
  const spans: ExtractedSpan[] = [];
  let y = 72;
  const lineH = 14;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      y += lineH;
      continue;
    }
    spans.push({
      top: y,
      left: 72,
      width: Math.min(page.widthPt - 144, line.length * 5.5),
      height: 11,
      runs: [{ text: line, fontSizePt: 11 }],
    });
    y += lineH;
  }
  return spans;
}

async function hasBinary(bin: string, arg = "--version"): Promise<boolean> {
  try {
    await execFileAsync(bin, [arg], { timeout: 5_000, maxBuffer: 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

/** The resolution for a page: `wanted`, or less if the image would become too large. */
function ocrDpiFor(page: ExtractedPage, wanted: number): number {
  const most = Math.sqrt((MAX_OCR_PIXELS * 72 * 72) / (page.widthPt * page.heightPt));
  return Math.max(1, Math.floor(Math.min(wanted, most)));
}

async function rasterizePagePng(
  pdfPath: string,
  page: ExtractedPage,
  dpi: number,
  pdftoppmPath: string,
  timeout: number,
): Promise<Uint8Array> {
  // Below 1 dpi the pixel limit cannot hold any more; no real page is that large.
  if (page.widthPt * page.heightPt * (dpi / 72) ** 2 > MAX_OCR_PIXELS) throw new Error("the page is too large to rasterize");
  const dir = await mkdtemp(join(tmpdir(), "essman-ppm-"));
  try {
    const outPrefix = join(dir, "page");
    const n = String(page.number);
    await execFileAsync(
      pdftoppmPath,
      ["-png", "-r", String(dpi), "-f", n, "-l", n, "-singlefile", "--", pdfPath, outPrefix],
      { timeout, maxBuffer: MAX_BUFFER },
    );
    const png = await readFile(`${outPrefix}.png`);
    // pdftoppm can fail to allocate the image, write a 1 x 1 one and still exit with 0.
    const side = png.length >= 24 && png.readUInt32BE(0) === 0x89504e47 ? Math.max(png.readUInt32BE(16), png.readUInt32BE(20)) : 0;
    if (side < Math.floor((Math.max(page.widthPt, page.heightPt) * dpi) / 72 / 2)) throw new Error("pdftoppm did not produce an image of the page");
    return new Uint8Array(png);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Check what an OCR provider returned: it is outside code, or reads outside data. */
function ocrResultToSpans(res: OcrResult, info: OcrPageInfo): ExtractedSpan[] {
  if (typeof res === "string") return ocrTextToSpans(res, info);
  const spans: unknown = (res as { spans?: unknown } | null | undefined)?.spans;
  const valid = Array.isArray(spans) && spans.every((s: Partial<ExtractedSpan> | null) =>
    s && [s.top, s.left, s.width, s.height].every((n) => Number.isFinite(n)) &&
    Array.isArray(s.runs) && s.runs.every((r) => typeof r?.text === "string"));
  if (!valid) throw new Error("the OCR provider returned neither text nor valid spans");
  return spans as ExtractedSpan[];
}

// ---------------------------------------------------------------------------
// Stage 3: Layout reconstruction → OOXML (.docx)
// ---------------------------------------------------------------------------

interface VisualSegment {
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
  runs: ExtractedRun[];
  text: string;
}

interface VisualLine {
  top: number;
  bottom: number;
  left: number;
  right: number;
  height: number;
  fontSizePt: number;
  allBold: boolean;
  segments: VisualSegment[];
  runs: ExtractedRun[];
  text: string;
}

type PageBlock =
  | { kind: "paragraph"; lines: VisualLine[]; styleId: string; align: "left" | "center" | "right" | "both"; leftIndentPt: number; firstLinePt: number; spaceBeforePt: number; listKind?: "bullet" | "decimal"; listNumber?: number; stripPrefixLen?: number }
  | { kind: "table"; colWidthsPt: number[]; headerRow: boolean; rows: VisualLine[][][] };

function spanText(s: ExtractedSpan): string {
  return s.runs.map((r) => r.text).join("");
}

function dominantFontSize(runs: ExtractedRun[], fallback: number): number {
  const weights = new Map<number, number>();
  for (const r of runs) {
    const len = r.text.trim().length;
    if (!len || !r.fontSizePt) continue;
    const sz = Math.round(r.fontSizePt * 2) / 2;
    weights.set(sz, (weights.get(sz) ?? 0) + len);
  }
  let best = fallback;
  let bestW = -1;
  for (const [sz, w] of weights) {
    if (w > bestW) {
      bestW = w;
      best = sz;
    }
  }
  return best;
}

function computeBodyStyle(pages: ExtractedPage[]): { font?: string; fontSizePt: number } {
  const sizeWeights = new Map<number, number>();
  const fontWeights = new Map<string, number>();
  for (const p of pages) {
    for (const s of p.spans) {
      for (const r of s.runs) {
        const len = r.text.trim().length;
        if (!len) continue;
        if (r.fontSizePt && r.fontSizePt >= 6 && r.fontSizePt <= 36) {
          const sz = Math.round(r.fontSizePt * 2) / 2;
          sizeWeights.set(sz, (sizeWeights.get(sz) ?? 0) + len);
        }
        if (r.fontFamily) {
          fontWeights.set(r.fontFamily, (fontWeights.get(r.fontFamily) ?? 0) + len);
        }
      }
    }
  }
  let fontSizePt = 11;
  let bestSzW = -1;
  for (const [sz, w] of sizeWeights) {
    if (w > bestSzW) {
      bestSzW = w;
      fontSizePt = sz;
    }
  }
  let font: string | undefined;
  let bestFW = -1;
  for (const [f, w] of fontWeights) {
    if (w > bestFW) {
      bestFW = w;
      font = f;
    }
  }
  return { font, fontSizePt };
}

/**
 * Runs being joined. The text is collected in parts, because looking at the
 * end of one growing string for every span takes quadratic time.
 */
class RunJoiner {
  private items: { run: ExtractedRun; parts: string[] }[] = [];

  /** The text added last ("" at the start). */
  get tail(): string {
    return this.items[this.items.length - 1]?.parts.at(-1) ?? "";
  }

  dropLastChar(): void {
    const parts = this.items[this.items.length - 1]?.parts;
    if (parts?.length) parts.push(parts.pop()!.slice(0, -1));
  }

  /** Add runs, joining those with the same formatting; `addSpace` separates them from what is there. */
  add(incoming: ExtractedRun[], addSpace: boolean): void {
    let space = addSpace && this.tail !== "" && !/\s/.test(this.tail.slice(-1));
    for (const r of incoming) {
      if (!r.text) continue;
      const prev = this.items[this.items.length - 1];
      if (space && prev && !/^\s/.test(r.text)) prev.parts.push(" ");
      space = false;
      const p = prev?.run;
      if (
        p &&
        p.fontFamily === r.fontFamily &&
        p.fontSizePt === r.fontSizePt &&
        p.bold === r.bold &&
        p.italic === r.italic &&
        p.color === r.color &&
        p.href === r.href
      ) {
        prev.parts.push(r.text);
      } else {
        this.items.push({ run: r, parts: [r.text] });
      }
    }
  }

  runs(): ExtractedRun[] {
    return this.items.map(({ run, parts }) => ({ ...run, text: parts.join("") }));
  }
}

function groupSpansIntoLines(spans: ExtractedSpan[], bodyFontSizePt: number): VisualLine[] {
  const sorted = spans
    .filter((s) => spanText(s).trim().length > 0)
    .sort((a, b) => a.top - b.top || a.left - b.left);
  if (!sorted.length) return [];

  const groups: ExtractedSpan[][] = [];
  let refH = 0; // the tallest span of the last group
  for (const sp of sorted) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup) {
      const refTop = lastGroup[0]!.top;
      const tol = Math.max(3, Math.min(refH, sp.height) * 0.48);
      if (Math.abs(sp.top - refTop) <= tol) {
        lastGroup.push(sp);
        refH = Math.max(refH, sp.height);
        continue;
      }
    }
    groups.push([sp]);
    refH = sp.height;
  }

  return groups.map((grp) => {
    grp.sort((a, b) => a.left - b.left);
    const lineRuns = new RunJoiner();
    const segments: VisualSegment[] = [];
    let curSeg: VisualSegment | null = null;
    let segRuns = new RunJoiner();
    const closeSegment = () => {
      if (!curSeg) return;
      curSeg.runs = segRuns.runs();
      curSeg.text = curSeg.runs.map((r) => r.text).join("").trim();
      segments.push(curSeg);
      curSeg = null;
      segRuns = new RunJoiner();
    };
    let maxRight = -Infinity;

    for (const sp of grp) {
      const spRight = sp.left + sp.width;
      const spBottom = sp.top + sp.height;
      const spSize = dominantFontSize(sp.runs, bodyFontSizePt);
      const colGapThreshold = Math.max(14, spSize * 1.35);

      if (curSeg && sp.left - curSeg.right >= colGapThreshold) {
        closeSegment();
      }

      if (!curSeg) {
        curSeg = {
          left: sp.left,
          right: spRight,
          top: sp.top,
          bottom: spBottom,
          height: sp.height,
          runs: [],
          text: "",
        };
        segRuns.add(sp.runs, false);
      } else {
        const gap = sp.left - curSeg.right;
        const needSpace = gap > Math.max(1.2, spSize * 0.14);
        segRuns.add(sp.runs, needSpace);
        curSeg.right = Math.max(curSeg.right, spRight);
        curSeg.top = Math.min(curSeg.top, sp.top);
        curSeg.bottom = Math.max(curSeg.bottom, spBottom);
        curSeg.height = Math.max(curSeg.height, sp.height);
      }

      lineRuns.add(sp.runs, sp.left - maxRight > Math.max(1.2, spSize * 0.14));
      if (spRight > maxRight) maxRight = spRight;
    }
    closeSegment();
    const allRuns = lineRuns.runs();

    const top = minOf(grp, (s) => s.top);
    const bottom = maxOf(grp, (s) => s.top + s.height);
    const left = grp[0]!.left;
    const right = maxOf(grp, (s) => s.left + s.width);
    const text = allRuns.map((r) => r.text).join("").trim();
    const nonWsRuns = allRuns.filter((r) => r.text.trim().length > 0);
    const allBold = nonWsRuns.length > 0 && nonWsRuns.every((r) => r.bold);
    return {
      top,
      bottom,
      left,
      right,
      height: Math.max(1, bottom - top),
      fontSizePt: dominantFontSize(allRuns, bodyFontSizePt),
      allBold,
      segments,
      runs: allRuns,
      text,
    };
  });
}

// ---------------------------------------------------------------------------
// Table detection
// ---------------------------------------------------------------------------

interface ColumnBand {
  left: number;
  right: number;
}

/** Sort bands and join those that touch: the table's columns. */
function mergeBands(bands: ColumnBand[]): ColumnBand[] {
  const merged: ColumnBand[] = [];
  for (const b of [...bands].sort((x, y) => x.left - y.left)) {
    const prev = merged[merged.length - 1];
    if (prev && b.left <= prev.right + 4) prev.right = Math.max(prev.right, b.right);
    else merged.push({ ...b });
  }
  return merged;
}

function tryBuildTable(
  lines: VisualLine[],
  startIdx: number,
  bodyWidthPt: number,
  budget: { segments: number },
): { block: Extract<PageBlock, { kind: "table" }>; endIdx: number } | null {
  const startSegments = lines[startIdx]!.segments.length;
  if (startSegments < 2 || startSegments > MAX_TABLE_COLUMNS || budget.segments <= 0) return null;

  // Reject single-line header + page number or list-marker + text pairs:
  // a list item like "1.1   Confidential Information" has a tiny first segment
  // matching a bullet/clause number and should NOT be misclassified as a table.
  const isListPair = (line: VisualLine): boolean => {
    if (line.segments.length !== 2) return false;
    const first = line.segments[0]!.text;
    return /^(?:[•●◦▪■‣–-]|\d+(?:\.\d+)*\.?|\([a-zA-Z0-9]+\)|[a-zA-Z]\.)$/.test(first);
  };
  if (isListPair(lines[startIdx]!)) return null;

  // Cluster initial columns from consecutive multi-column lines (allowing wrapped cell lines).
  const candidateIdxs: number[] = [startIdx];
  let multiCount = 1; // candidate lines with several columns
  let seen = startSegments;
  const reject = () => {
    budget.segments -= seen;
    return null;
  };
  let bands: ColumnBand[] = lines[startIdx]!.segments.map((s) => ({ left: s.left, right: s.right }));

  const assignBand = (seg: VisualSegment): number => {
    // Find best matching band by horizontal overlap or nearby left edge.
    let best = -1;
    let bestScore = Infinity;
    for (let b = 0; b < bands.length; b++) {
      const band = bands[b]!;
      const overlaps = seg.left <= band.right + 8 && seg.right >= band.left - 8;
      const leftDist = Math.abs(seg.left - band.left);
      if (overlaps || leftDist <= 18) {
        const score = leftDist;
        if (score < bestScore) {
          bestScore = score;
          best = b;
        }
      }
    }
    return best;
  };

  let endIdx = startIdx;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const ln = lines[i]!;
    const prev = lines[endIdx]!;
    const vGap = ln.top - prev.bottom;
    if (vGap > Math.max(24, prev.height * 2.2)) break;
    if (isListPair(ln) || ln.segments.length > MAX_TABLE_COLUMNS) break;
    seen += ln.segments.length;

    if (ln.segments.length >= 2) {
      // Check how many segments fit existing bands or cleanly split into new non-overlapping columns.
      let matched = 0;
      for (const seg of ln.segments) {
        if (assignBand(seg) !== -1) matched++;
      }
      if (matched === 0) break;
      // Expand or add bands, unless that would leave fewer than two columns, or more than Word has.
      const before = bands.map((b) => ({ ...b }));
      for (const seg of ln.segments) {
        const bi = assignBand(seg);
        if (bi !== -1) {
          bands[bi]!.left = Math.min(bands[bi]!.left, seg.left);
          bands[bi]!.right = Math.max(bands[bi]!.right, seg.right);
        } else {
          bands.push({ left: seg.left, right: seg.right });
          bands.sort((a, b) => a.left - b.left);
        }
      }
      if (bands.length > MAX_TABLE_COLUMNS || mergeBands(bands).length < 2) {
        bands = before;
        break;
      }
      candidateIdxs.push(i);
      multiCount++;
      endIdx = i;
    } else if (ln.segments.length === 1) {
      // Allow a single-segment wrapped continuation inside one of the column bands,
      // ONLY if a multi-column line follows (or we already have >= 2 multi-column lines and it fits tightly in one band).
      const seg = ln.segments[0]!;
      const bi = assignBand(seg);
      if (bi === -1) break;
      const band = bands[bi]!;
      // Must not span across two bands.
      const crossesNext = bi + 1 < bands.length && seg.right > bands[bi + 1]!.left + 4;
      if (crossesNext) break;
      // Check if it fits comfortably as a cell continuation.
      if (vGap > prev.height * 1.15) break;
      const next = lines[i + 1];
      const nextContinues = next && next.segments.length >= 2 && !isListPair(next) && next.top - ln.bottom <= Math.max(24, ln.height * 2.2);
      if (!nextContinues && multiCount < 2) break;
      band.left = Math.min(band.left, seg.left);
      band.right = Math.max(band.right, seg.right);
      candidateIdxs.push(i);
      endIdx = i;
    }
  }

  const mergedBands = mergeBands(bands);
  if (mergedBands.length < 2 || multiCount < 2) return reject();

  // Build rows: each multi-column line starts a new row; single-segment lines append to the previous row's cell.
  const rows: VisualLine[][][] = [];
  for (const idx of candidateIdxs) {
    const ln = lines[idx]!;
    const makeCellLine = (seg: VisualSegment): VisualLine => ({
      top: seg.top,
      bottom: seg.bottom,
      left: seg.left,
      right: seg.right,
      height: seg.height,
      fontSizePt: dominantFontSize(seg.runs, ln.fontSizePt),
      allBold: seg.runs.filter((r) => r.text.trim()).every((r) => r.bold),
      segments: [seg],
      runs: seg.runs,
      text: seg.text,
    });
    const bandIndex = (seg: VisualSegment): number => {
      const mid = (seg.left + seg.right) / 2;
      let best = 0;
      let bestDist = Infinity;
      for (let b = 0; b < mergedBands.length; b++) {
        const band = mergedBands[b]!;
        if (seg.left <= band.right + 6 && seg.right >= band.left - 6) return b;
        const d = Math.abs(mid - (band.left + band.right) / 2);
        if (d < bestDist) {
          bestDist = d;
          best = b;
        }
      }
      return best;
    };

    if (ln.segments.length >= 2 || rows.length === 0) {
      const row: VisualLine[][] = Array.from({ length: mergedBands.length }, () => []);
      for (const seg of ln.segments) {
        row[bandIndex(seg)]!.push(makeCellLine(seg));
      }
      rows.push(row);
    } else {
      const seg = ln.segments[0]!;
      const b = bandIndex(seg);
      rows[rows.length - 1]![b]!.push(makeCellLine(seg));
    }
  }

  // Ensure at least 2 rows occupy >= 2 distinct columns.
  const populatedMultiRows = rows.filter((r) => r.filter((c) => c.length > 0).length >= 2).length;
  if (populatedMultiRows < 2) return reject();

  // Compute column widths proportional to band span, normalized to bodyWidthPt.
  const rawWidths = mergedBands.map((b, i) => {
    const nextLeft = i + 1 < mergedBands.length ? mergedBands[i + 1]!.left : Math.max(b.right + 12, mergedBands[0]!.left + bodyWidthPt);
    return Math.max(36, nextLeft - b.left);
  });
  const totalRaw = rawWidths.reduce((a, b) => a + b, 0);
  const colWidthsPt = rawWidths.map((w) => Math.max(36, (w / totalRaw) * bodyWidthPt));

  const firstRowNonEmpty = rows[0]!.flat().filter((l) => l.text.length > 0);
  const secondRowNonEmpty = rows[1]!.flat().filter((l) => l.text.length > 0);
  const headerRow =
    firstRowNonEmpty.length > 0 &&
    firstRowNonEmpty.every((l) => l.allBold) &&
    secondRowNonEmpty.some((l) => !l.allBold);

  return {
    block: { kind: "table", colWidthsPt, headerRow, rows },
    endIdx,
  };
}

// ---------------------------------------------------------------------------
// Page-level block reconstruction (paragraphs, headings, lists, tables)
// ---------------------------------------------------------------------------

function detectListPrefix(text: string): { kind: "bullet" | "decimal"; stripLen: number; number?: number } | null {
  const b = /^([•●◦▪■‣])\s+/.exec(text);
  if (b) return { kind: "bullet", stripLen: b[0].length };
  // No leading zero, and at most four digits: anything else could not be printed again as it was.
  const n = /^([1-9]\d{0,3})\.\s+/.exec(text);
  if (n) return { kind: "decimal", stripLen: n[0].length, number: parseInt(n[1]!, 10) };
  return null;
}

/** Smallest font size, relative to body text, that makes a short paragraph a heading. */
const HEADING_RATIO = 1.08;

/**
 * The font sizes used for headings, largest first, so that the largest becomes
 * Heading 1. Sizes within 6% count as one: OCR measures them roughly.
 */
function headingSizes(pages: VisualLine[][], bodyFontSizePt: number): number[] {
  const sizes = new Set<number>();
  let first = true;
  for (const lines of pages) {
    for (const l of lines) {
      const isTitle = first && isTitleSize(l.fontSizePt, bodyFontSizePt);
      first = false;
      if (isTitle || l.segments.length > 1 || l.text.length > 140) continue;
      if (l.fontSizePt / Math.max(6, bodyFontSizePt) >= HEADING_RATIO) sizes.add(l.fontSizePt);
    }
  }
  const out: number[] = [];
  for (const size of [...sizes].sort((a, b) => b - a)) {
    if (!out.length || size < out[out.length - 1]! * 0.94) out.push(size);
  }
  return out;
}

/** Word's Title is about 2.5 times the body text, its Heading 1 at most 1.8 times. */
function isTitleSize(sizePt: number, bodyFontSizePt: number): boolean {
  return sizePt / Math.max(6, bodyFontSizePt) >= 2.1;
}

function classifyHeading(
  lines: VisualLine[],
  bodyFontSizePt: number,
  sizes: number[],
  isFirstBlockOnDoc: boolean,
  gapBeforePt: number,
): string | null {
  if (lines.length > 2) return null;
  const text = lines.map((l) => l.text).join(" ").trim();
  if (!text || text.length > 140) return null;
  const maxSz = maxOf(lines, (l) => l.fontSizePt);
  if (isFirstBlockOnDoc && isTitleSize(maxSz, bodyFontSizePt)) return "Title";
  if (maxSz / Math.max(6, bodyFontSizePt) >= HEADING_RATIO) {
    const rank = sizes.findIndex((size) => maxSz >= size * 0.94);
    return `Heading${Math.min(3, rank < 0 ? 3 : rank + 1)}`;
  }
  if (
    lines.length === 1 &&
    lines[0]!.allBold &&
    text.length <= 80 &&
    !/[.,:;]$/.test(text) &&
    gapBeforePt >= lines[0]!.height * 0.65
  ) {
    return "Heading3";
  }
  return null;
}

function detectAlignment(
  lines: VisualLine[],
  pageWidthPt: number,
  bodyLeft: number,
  bodyRight: number,
): "left" | "center" | "right" | "both" {
  const bodyWidth = Math.max(100, bodyRight - bodyLeft);
  const pageCenter = pageWidthPt / 2;
  const colCenter = (bodyLeft + bodyRight) / 2;

  const allCentered = lines.every((l) => {
    const w = l.right - l.left;
    if (w >= bodyWidth * 0.85) return false;
    const mid = (l.left + l.right) / 2;
    return Math.abs(mid - pageCenter) <= 10 || Math.abs(mid - colCenter) <= 10;
  });
  if (allCentered) return "center";

  const allRight = lines.every((l) => Math.abs(l.right - bodyRight) <= 8 && l.left > bodyLeft + 24);
  if (allRight) return "right";

  if (lines.length >= 2) {
    const nonLast = lines.slice(0, -1);
    const allFull = nonLast.every((l) => Math.abs(l.left - bodyLeft) <= 8 && Math.abs(l.right - bodyRight) <= 8);
    if (allFull) return "both";
  }
  return "left";
}

function estimatePageMargins(lines: VisualLine[], pageWidthPt: number, pageHeightPt: number): {
  leftPt: number;
  rightPt: number;
  topPt: number;
  bottomPt: number;
} {
  if (!lines.length) return { leftPt: 72, rightPt: 72, topPt: 72, bottomPt: 72 };
  const lefts = lines.map((l) => l.left).sort((a, b) => a - b);
  const rights = lines.map((l) => l.right).sort((a, b) => a - b);
  const p10Left = lefts[Math.floor(lefts.length * 0.1)]!;
  const p90Right = rights[Math.min(rights.length - 1, Math.floor(rights.length * 0.9))]!;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const leftPt = clamp(p10Left, 36, Math.min(144, pageWidthPt * 0.25));
  const rightPt = clamp(pageWidthPt - p90Right, 36, Math.min(144, pageWidthPt * 0.25));
  const topPt = clamp(lines[0]!.top, 36, Math.min(144, pageHeightPt * 0.2));
  const bottomPt = clamp(pageHeightPt - lines[lines.length - 1]!.bottom, 36, Math.min(144, pageHeightPt * 0.2));
  return { leftPt, rightPt, topPt, bottomPt };
}

function reconstructPageBlocks(
  page: ExtractedPage,
  lines: VisualLine[],
  bodyFontSizePt: number,
  sizes: number[],
  isFirstPage: boolean,
): { blocks: PageBlock[]; margins: { leftPt: number; rightPt: number; topPt: number; bottomPt: number } } {
  const budget = { segments: TABLE_SCAN_BUDGET };
  const margins = estimatePageMargins(lines, page.widthPt, page.heightPt);
  const bodyLeft = margins.leftPt;
  const bodyRight = Math.max(bodyLeft + 100, page.widthPt - margins.rightPt);
  const bodyWidth = bodyRight - bodyLeft;

  const blocks: PageBlock[] = [];
  let i = 0;
  let prevBottom = margins.topPt;

  while (i < lines.length) {
    // 1. Try table detection first.
    const tbl = tryBuildTable(lines, i, bodyWidth, budget);
    if (tbl) {
      blocks.push(tbl.block);
      prevBottom = lines[tbl.endIdx]!.bottom;
      i = tbl.endIdx + 1;
      continue;
    }

    // 2. Accumulate a paragraph of consecutive lines.
    const first = lines[i]!;
    const gapBefore = i === 0 ? 0 : Math.max(0, first.top - prevBottom);
    const paraLines: VisualLine[] = [first];
    const firstList = detectListPrefix(first.text);
    const firstHeading = classifyHeading([first], bodyFontSizePt, sizes, isFirstPage && blocks.length === 0, gapBefore);

    let j = i + 1;
    while (j < lines.length) {
      // Stop if the next line begins a table.
      if (tryBuildTable(lines, j, bodyWidth, budget)) break;
      const cur = lines[j]!;
      const prev = paraLines[paraLines.length - 1]!;
      const vGap = cur.top - prev.bottom;
      const lineStep = Math.max(prev.height, cur.height);

      // Vertical gap larger than normal line spacing -> new paragraph.
      if (vGap > lineStep * 0.85) break;
      // Font size change -> new paragraph.
      if (Math.abs(cur.fontSizePt - prev.fontSizePt) > Math.max(1.2, prev.fontSizePt * 0.12)) break;
      // New list item -> new paragraph.
      if (detectListPrefix(cur.text)) break;
      // Heading lines only merge if both are same heading size & centered/short (at most 2 lines).
      if (firstHeading && paraLines.length >= 2) break;
      // Short previous line indicates intentional line/paragraph break (unless heading).
      const prevWidthRatio = (prev.right - bodyLeft) / bodyWidth;
      if (!firstHeading && prevWidthRatio < 0.72 && !prev.text.endsWith("-")) break;
      // Significant left-indent jump (excluding a normal first-line indent returning to bodyLeft).
      const isFirstLineReturn = paraLines.length === 1 && first.left > cur.left + 8 && Math.abs(cur.left - bodyLeft) <= 10;
      const isHangingContinuation = paraLines.length === 1 && cur.left > first.left + 6 && Boolean(firstList);
      if (!isFirstLineReturn && !isHangingContinuation && Math.abs(cur.left - prev.left) > 12) break;

      paraLines.push(cur);
      j++;
    }

    const align = detectAlignment(paraLines, page.widthPt, bodyLeft, bodyRight);
    // Keep the non-list style (Heading/Title/Normal) so single numbered headings
    // excluded from decimal lists retain their heading style instead of ListParagraph.
    const styleId = classifyHeading(paraLines, bodyFontSizePt, sizes, isFirstPage && blocks.length === 0, gapBefore) ?? "Normal";

    const baseLeft = paraLines.length > 1 ? minOf(paraLines.slice(1), (l) => l.left) : first.left;
    const leftIndentPt = align === "left" || align === "both" ? Math.max(0, baseLeft - bodyLeft) : 0;
    const firstLinePt =
      (align === "left" || align === "both") && paraLines.length > 1 && first.left > baseLeft + 8
        ? first.left - baseLeft
        : 0;
    const spaceBeforePt = gapBefore > first.height * 0.85 ? Math.min(36, gapBefore - first.height * 0.35) : 0;

    blocks.push({
      kind: "paragraph",
      lines: paraLines,
      styleId,
      align,
      leftIndentPt: leftIndentPt > 6 ? leftIndentPt : 0,
      firstLinePt: firstLinePt > 6 ? firstLinePt : 0,
      spaceBeforePt: spaceBeforePt > 3 ? spaceBeforePt : 0,
      listKind: firstList?.kind,
      listNumber: firstList?.number,
      stripPrefixLen: firstList?.stripLen,
    });
    prevBottom = paraLines[paraLines.length - 1]!.bottom;
    i = j;
  }

  return { blocks, margins };
}

// ---------------------------------------------------------------------------
// OOXML builders
// ---------------------------------------------------------------------------

function ptToTwips(pt: number): number {
  return Number.isFinite(pt) ? Math.max(0, Math.min(MAX_PAGE_PT * 20, Math.round(pt * 20))) : 0;
}

function buildSectionPr(
  widthPt: number,
  heightPt: number,
  margins: { leftPt: number; rightPt: number; topPt: number; bottomPt: number },
): XElement {
  const pgSzAttrs: Record<string, string> = {
    "w:w": String(ptToTwips(widthPt)),
    "w:h": String(ptToTwips(heightPt)),
  };
  if (widthPt > heightPt + 1) pgSzAttrs["w:orient"] = "landscape";
  let children: PropList = [];
  children = setProp(children, el("w:pgSz", pgSzAttrs), SECTPR_ORDER);
  children = setProp(
    children,
    el("w:pgMar", {
      "w:top": String(ptToTwips(margins.topPt)),
      "w:right": String(ptToTwips(margins.rightPt)),
      "w:bottom": String(ptToTwips(margins.bottomPt)),
      "w:left": String(ptToTwips(margins.leftPt)),
      "w:header": "720",
      "w:footer": "720",
      "w:gutter": "0",
    }),
    SECTPR_ORDER,
  );
  children = setProp(children, el("w:cols", { "w:space": "720" }), SECTPR_ORDER);
  return el("w:sectPr", null, children);
}

function isHeadingStyle(styleId: string): boolean {
  return styleId === "Title" || styleId.startsWith("Heading");
}

function stripLeadingChars(runs: ExtractedRun[], count: number): ExtractedRun[] {
  let rem = count;
  const out: ExtractedRun[] = [];
  for (const r of runs) {
    if (rem <= 0) {
      out.push({ ...r });
    } else if (r.text.length <= rem) {
      rem -= r.text.length;
    } else {
      out.push({ ...r, text: r.text.slice(rem) });
      rem = 0;
    }
  }
  return out;
}

function mergeParagraphRuns(lines: VisualLine[], stripPrefixLen?: number): ExtractedRun[] {
  const merged = new RunJoiner();
  for (let i = 0; i < lines.length; i++) {
    let lineRuns = lines[i]!.runs;
    if (i === 0 && stripPrefixLen && stripPrefixLen > 0) {
      // The prefix was measured on the trimmed text.
      const text = lineRuns.map((r) => r.text).join("");
      lineRuns = stripLeadingChars(lineRuns, text.length - text.trimStart().length + stripPrefixLen);
    }
    // A word divided at the end of the line.
    const divided = merged.tail.endsWith("-") && !merged.tail.endsWith(" -") && /^[a-z]/.test(lineRuns[0]?.text ?? "");
    if (divided) merged.dropLastChar();
    merged.add(lineRuns, !divided);
  }
  return merged.runs();
}

function buildRunElement(
  run: ExtractedRun,
  defaults: { font?: string; fontSizePt: number; isHeading: boolean },
): XElement {
  let rPr: PropList = [];
  const runFont = sanitizeFontName(run.fontFamily);
  if (runFont && runFont !== defaults.font && !defaults.isHeading) {
    rPr = setProp(rPr, el("w:rFonts", { "w:ascii": runFont, "w:hAnsi": runFont, "w:cs": runFont }), RPR_ORDER);
  }
  if (run.bold) {
    rPr = setProp(rPr, el("w:b"), RPR_ORDER);
    rPr = setProp(rPr, el("w:bCs"), RPR_ORDER);
  }
  if (run.italic) {
    rPr = setProp(rPr, el("w:i"), RPR_ORDER);
    rPr = setProp(rPr, el("w:iCs"), RPR_ORDER);
  }
  const runColor = normalizeColor(run.color);
  if (runColor && !defaults.isHeading) {
    rPr = setProp(rPr, el("w:color", { "w:val": runColor }), RPR_ORDER);
  }
  if (
    run.fontSizePt !== undefined &&
    Number.isFinite(run.fontSizePt) &&
    run.fontSizePt > 0 &&
    !defaults.isHeading &&
    Math.abs(run.fontSizePt - defaults.fontSizePt) >= 0.75
  ) {
    const halfPt = String(Math.max(2, Math.round(run.fontSizePt * 2)));
    rPr = setProp(rPr, el("w:sz", { "w:val": halfPt }), RPR_ORDER);
    rPr = setProp(rPr, el("w:szCs", { "w:val": halfPt }), RPR_ORDER);
  }
  const tText = sanitizeXmlText(run.text);
  const preserve = /^\s|\s$|\s{2,}/.test(tText);
  const tEl = el("w:t", preserve ? { "xml:space": "preserve" } : null, [tText]);
  const children: XNode[] = [];
  if (rPr.length) children.push(el("w:rPr", null, rPr));
  children.push(tEl);
  return el("w:r", null, children);
}

function cleanExternalHref(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = sanitizeXmlText(raw).replace(/[\t\r\n]/g, "").trim();
  const safe = safeLinkTarget(cleaned);
  return safe && !safe.startsWith("#") ? safe : undefined;
}

function buildParagraphChildren(
  runs: ExtractedRun[],
  defaults: { font?: string; fontSizePt: number; isHeading: boolean },
  addExternalLink: (href: string) => string,
): XElement[] {
  const out: XElement[] = [];
  let i = 0;
  while (i < runs.length) {
    const r = runs[i]!;
    const safeHref = cleanExternalHref(r.href);
    if (safeHref) {
      const rId = addExternalLink(safeHref);
      const linkRuns: XElement[] = [];
      while (i < runs.length && cleanExternalHref(runs[i]!.href) === safeHref) {
        const lr = runs[i]!;
        const rEl = buildRunElement(lr, defaults);
        // Apply Hyperlink character style for standard blue/underline appearance.
        const existingRPr = child(rEl, "w:rPr");
        const nextRPr = setProp(existingRPr?.c?.filter((c): c is XElement => typeof c !== "string") ?? [], el("w:rStyle", { "w:val": "Hyperlink" }), RPR_ORDER);
        if (existingRPr) existingRPr.c = nextRPr;
        else rEl.c = [el("w:rPr", null, nextRPr), ...(rEl.c ?? [])];
        linkRuns.push(rEl);
        i++;
      }
      out.push(el("w:hyperlink", { "r:id": rId }, linkRuns));
    } else {
      out.push(buildRunElement(r, defaults));
      i++;
    }
  }
  return out;
}

/**
 * Reconstruct a valid OOXML `.docx` `OpcPackage` from extracted PDF pages.
 */
export function reconstructDocxFromPages(extracted: ExtractedPage[]): OpcPackage {
  const side = (pt: number, fallback: number) => (Number.isFinite(pt) ? Math.max(36, Math.min(MAX_PAGE_PT, pt)) : fallback);
  const pages = extracted.map((p) => ({ ...p, widthPt: side(p.widthPt, 612), heightPt: side(p.heightPt, 792) }));
  const rawBodyStyle = computeBodyStyle(pages);
  const bodyStyle = { font: sanitizeFontName(rawBodyStyle.font), fontSizePt: rawBodyStyle.fontSizePt };
  const firstPage = pages[0];
  const isA4 = firstPage ? Math.abs(firstPage.widthPt - 595.3) < 12 && Math.abs(firstPage.heightPt - 841.9) < 12 : false;
  const pkg = blankDocx({
    pageSize: isA4 ? "a4" : "letter",
    font: bodyStyle.font,
    fontSize: bodyStyle.fontSizePt,
  });

  const numParsed = parseXml(pkg.getText("word/numbering.xml")!);
  // Relationships are written once at the end: a file can hold thousands of links.
  const relsPart = "word/_rels/document.xml.rels";
  const relsParsed = parseXml(pkg.getText(relsPart)!);
  const linkRels: XElement[] = [];
  const linkRelCache = new Map<string, string>();
  const addExternalLink = (href: string): string => {
    let rId = linkRelCache.get(href);
    if (!rId) {
      rId = `rIdLink${linkRelCache.size + 1}`;
      linkRelCache.set(href, rId);
      linkRels.push(el("Relationship", { Id: rId, Type: REL_TYPES.hyperlink, Target: href, TargetMode: "External" }));
    }
    return rId;
  };

  const docParsed = parseXml(pkg.getText("word/document.xml")!);
  const body = child(docParsed.root, "w:body")!;
  const bodyChildren: XElement[] = [];

  if (!pages.length) {
    bodyChildren.push(el("w:p"));
    bodyChildren.push(buildSectionPr(612, 792, { leftPt: 72, rightPt: 72, topPt: 72, bottomPt: 72 }));
    body.c = bodyChildren;
    pkg.setText("word/document.xml", serializeXml(docParsed));
    return pkg;
  }

  const pageLines = pages.map((p) => groupSpansIntoLines(p.spans, bodyStyle.fontSizePt));
  const sizes = headingSizes(pageLines, bodyStyle.fontSizePt);
  const pageReconstructions = pages.map((p, idx) => ({
    page: p,
    ...reconstructPageBlocks(p, pageLines[idx]!, bodyStyle.fontSizePt, sizes, idx === 0),
  }));

  // Every number must come out as it was printed, or references to a clause go
  // wrong. A numbered paragraph continues the last list if its number follows
  // on, also after other text or on another page. It starts a list, at its own
  // number, if the next numbered paragraph follows on. Otherwise the number
  // stays text, as it does in headings.
  type ParagraphBlock = Extract<PageBlock, { kind: "paragraph" }>;
  const numbered = pageReconstructions
    .flatMap((r) => r.blocks)
    .filter((b): b is ParagraphBlock => b.kind === "paragraph" && b.listKind === "decimal" && !isHeadingStyle(b.styleId));
  const decimalNumIds = new Map<PageBlock, string>();
  let lists = 0;
  let list: { numId: string; last: number } | null = null;
  numbered.forEach((b, i) => {
    const n = b.listNumber!;
    if (list && list.last === n - 1) {
      list.last = n;
    } else if (numbered[i + 1]?.listNumber === n + 1 && lists < MAX_NUMBERED_LISTS) {
      list = { numId: addList(numParsed.root, "decimal", n), last: n };
      lists++;
    } else {
      return;
    }
    decimalNumIds.set(b, list.numId);
  });
  let bulletNumId: string | null = null;

  for (let pIdx = 0; pIdx < pageReconstructions.length; pIdx++) {
    const { page, blocks, margins } = pageReconstructions[pIdx]!;

    for (let bi = 0; bi < blocks.length; bi++) {
      const blk = blocks[bi]!;
      if (blk.kind === "table") {
        // Word joins two tables with nothing between them.
        if (bodyChildren[bodyChildren.length - 1]?.n === "w:tbl") bodyChildren.push(el("w:p"));

        let tblPr: PropList = [];
        tblPr = setProp(tblPr, el("w:tblStyle", { "w:val": "TableGrid" }), TBLPR_ORDER);
        const totalTwips = blk.colWidthsPt.reduce((sum, w) => sum + ptToTwips(w), 0);
        tblPr = setProp(tblPr, el("w:tblW", { "w:w": String(totalTwips), "w:type": "dxa" }), TBLPR_ORDER);
        const gridCols = blk.colWidthsPt.map((w) => el("w:gridCol", { "w:w": String(ptToTwips(w)) }));

        const trEls: XElement[] = blk.rows.map((row, rIdx) => {
          const trChildren: XElement[] = [];
          if (rIdx === 0 && blk.headerRow) {
            trChildren.push(el("w:trPr", null, [el("w:tblHeader")]));
          }
          for (let cIdx = 0; cIdx < blk.colWidthsPt.length; cIdx++) {
            const cellLines = row[cIdx] ?? [];
            const tcPr = setProp([], el("w:tcW", { "w:w": String(ptToTwips(blk.colWidthsPt[cIdx]!)), "w:type": "dxa" }), TCPR_ORDER);
            const cellRuns = cellLines.length ? mergeParagraphRuns(cellLines) : [];
            const pChildren = cellRuns.length
              ? buildParagraphChildren(cellRuns, { font: bodyStyle.font, fontSizePt: bodyStyle.fontSizePt, isHeading: false }, addExternalLink)
              : [];
            trChildren.push(el("w:tc", null, [el("w:tcPr", null, tcPr), el("w:p", null, pChildren)]));
          }
          return el("w:tr", null, trChildren);
        });

        bodyChildren.push(el("w:tbl", null, [el("w:tblPr", null, tblPr), el("w:tblGrid", null, gridCols), ...trEls]));
        continue;
      }

      let numId: string | null = decimalNumIds.get(blk) ?? null;
      if (blk.listKind === "bullet" && !isHeadingStyle(blk.styleId)) {
        bulletNumId ??= addList(numParsed.root, "bullet");
        numId = bulletNumId;
      }
      const useList = numId !== null;

      let pPr: PropList = [];
      const styleId = useList ? "ListParagraph" : blk.styleId;
      if (styleId !== "Normal") {
        pPr = setProp(pPr, el("w:pStyle", { "w:val": styleId }), PPR_ORDER);
      }
      if (numId !== null) {
        pPr = setProp(pPr, el("w:numPr", null, [el("w:ilvl", { "w:val": "0" }), el("w:numId", { "w:val": numId })]), PPR_ORDER);
      }
      if (blk.spaceBeforePt > 0 && styleId === "Normal") {
        pPr = setProp(pPr, el("w:spacing", { "w:before": String(ptToTwips(blk.spaceBeforePt)), "w:after": "120" }), PPR_ORDER);
      }
      if (!useList && (blk.leftIndentPt > 0 || blk.firstLinePt > 0)) {
        const indAttrs: Record<string, string> = {};
        if (blk.leftIndentPt > 0) indAttrs["w:left"] = String(ptToTwips(blk.leftIndentPt));
        if (blk.firstLinePt > 0) indAttrs["w:firstLine"] = String(ptToTwips(blk.firstLinePt));
        pPr = setProp(pPr, el("w:ind", indAttrs), PPR_ORDER);
      }
      if (blk.align !== "left") {
        pPr = setProp(pPr, el("w:jc", { "w:val": blk.align }), PPR_ORDER);
      }

      const isHeading = isHeadingStyle(styleId);
      const runs = mergeParagraphRuns(blk.lines, useList ? blk.stripPrefixLen : undefined);
      const pContent = buildParagraphChildren(runs, { font: bodyStyle.font, fontSizePt: bodyStyle.fontSizePt, isHeading }, addExternalLink);
      const pChildren: XElement[] = [];
      if (pPr.length) pChildren.push(el("w:pPr", null, pPr));
      pChildren.push(...pContent);
      bodyChildren.push(el("w:p", null, pChildren));
    }

    // If the next page has a different page size or orientation, terminate the current section with w:sectPr.
    const nextRec = pageReconstructions[pIdx + 1];
    if (nextRec && (Math.abs(nextRec.page.widthPt - page.widthPt) > 4 || Math.abs(nextRec.page.heightPt - page.heightPt) > 4)) {
      const sectPr = buildSectionPr(page.widthPt, page.heightPt, margins);
      const lastBlock = blocks.length > 0 ? bodyChildren[bodyChildren.length - 1] : undefined;
      const existingPPr = lastBlock && lastBlock.n === "w:p" ? child(lastBlock, "w:pPr") : undefined;
      if (lastBlock && lastBlock.n === "w:p" && !child(existingPPr, "w:sectPr")) {
        const props = existingPPr?.c?.filter((c): c is XElement => typeof c !== "string") ?? [];
        const updatedPPr = setProp(props, sectPr, PPR_ORDER);
        if (existingPPr) existingPPr.c = updatedPPr;
        else lastBlock.c = [el("w:pPr", null, updatedPPr), ...(lastBlock.c ?? [])];
      } else {
        bodyChildren.push(el("w:p", null, [el("w:pPr", null, [sectPr])]));
      }
    }
  }

  // A body ends with a paragraph, also after a table.
  if (bodyChildren[bodyChildren.length - 1]?.n !== "w:p") bodyChildren.push(el("w:p"));
  const lastRec = pageReconstructions[pageReconstructions.length - 1]!;
  bodyChildren.push(buildSectionPr(lastRec.page.widthPt, lastRec.page.heightPt, lastRec.margins));

  body.c = bodyChildren;
  pkg.setText("word/document.xml", serializeXml(docParsed));
  if (lists || bulletNumId !== null) pkg.setText("word/numbering.xml", serializeXml(numParsed));
  if (linkRels.length) {
    relsParsed.root.c = [...(relsParsed.root.c ?? []), ...linkRels];
    pkg.setText(relsPart, serializeXml(relsParsed));
  }
  return pkg;
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Convert a PDF buffer into a best-effort `.docx` package (Uint8Array).
 * Reconstructs paragraphs, headings, inline styles, lists, tables, safe links,
 * and section page sizes; runs OCR on scanned pages when enabled.
 */
export async function pdfToDocx(pdf: Uint8Array, opts: PdfImportOptions = {}): Promise<PdfImportResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  validatePdfBytes(pdf, maxBytes);

  const pdftohtmlPath = opts.pdftohtmlPath ?? "pdftohtml";
  const pdftoppmPath = opts.pdftoppmPath ?? "pdftoppm";
  const ocrMode = opts.ocr ?? "auto";
  const rawDpi = opts.ocrDpi ?? 200;
  const ocrDpi = Number.isFinite(rawDpi) ? Math.max(72, Math.min(600, Math.round(rawDpi))) : 200;
  const ocrMinChars = opts.ocrMinChars ?? 20;
  const rawMaxPages = opts.maxOcrPages ?? DEFAULT_MAX_OCR_PAGES;
  const maxOcrPages = Number.isFinite(rawMaxPages) ? Math.max(0, Math.floor(rawMaxPages)) : DEFAULT_MAX_OCR_PAGES;

  const dir = await mkdtemp(join(tmpdir(), "essman-pdfin-"));
  try {
    const pdfPath = join(dir, "input.pdf");
    await writeFile(pdfPath, pdf);

    const { stdout: xml } = await execFileAsync(
      pdftohtmlPath,
      ["-xml", "-stdout", "-i", "-noframes", "-q", "-zoom", "1", "-noroundcoord", "-fontfullname", "--", pdfPath],
      { encoding: "utf8", timeout, maxBuffer: MAX_BUFFER },
    );

    const pages = parsePdftohtmlXml(xml);
    const warnings: string[] = [];
    const ocrPages: number[] = [];

    if (ocrMode !== "off" && pages.length > 0) {
      const targetPages = pages.filter((p) => {
        if (ocrMode === "always") return true;
        const charCount = p.spans.reduce((n, s) => n + spanText(s).replace(/\s+/g, "").length, 0);
        return charCount < ocrMinChars;
      });

      if (targetPages.length > 0) {
        let provider = opts.ocrProvider;
        if (!provider) {
          const tessBin = opts.tesseractPath ?? "tesseract";
          if (await hasBinary(tessBin, "--version")) {
            provider = tesseractOcr({ tesseractPath: tessBin, lang: opts.ocrLang ?? "eng", timeoutMs: timeout });
          } else if (ocrMode === "always") {
            throw new Error(`OCR requested ("always") but no ocrProvider was supplied and "${tessBin}" was not found.`);
          } else {
            warnings.push(`Skipped OCR on ${targetPages.length} scanned page(s): no ocrProvider supplied and "${tessBin}" is not installed.`);
          }
        }

        if (provider) {
          if (targetPages.length > maxOcrPages) {
            warnings.push(`Skipped OCR on ${targetPages.length - maxOcrPages} page(s): only the first ${maxOcrPages} are read (maxOcrPages).`);
          }
          for (const page of targetPages.slice(0, maxOcrPages)) {
            try {
              const dpi = ocrDpiFor(page, ocrDpi);
              const png = await rasterizePagePng(pdfPath, page, dpi, pdftoppmPath, timeout);
              const info: OcrPageInfo = { page: page.number, widthPt: page.widthPt, heightPt: page.heightPt, dpi };
              const spans = ocrResultToSpans(await provider(png, info), info);
              // What little text the page has is better than none.
              if (ocrMode === "always" || spans.length) page.spans = spans;
              ocrPages.push(page.number);
            } catch (e) {
              const reason = (e instanceof Error ? e.message : String(e)).split("\n").slice(0, 2).join(" ").slice(0, 300);
              if (ocrMode === "always") throw new Error(`OCR failed on page ${page.number}: ${reason}`, { cause: e });
              // One unreadable scan must not cost the pages that could be read.
              warnings.push(`OCR failed on page ${page.number}: ${reason}`);
            }
          }
        }
      }
    }

    const pkg = reconstructDocxFromPages(pages);
    return { docx: pkg.toZip(), pages: pages.length, ocrPages, warnings };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Import a PDF directly into an editable `EssmanDocument` (equivalent to
 * `pdfToDocx(pdf, opts)` followed by `importDocx(result.docx)`).
 */
export async function importPdf(pdf: Uint8Array, opts: PdfImportOptions = {}): Promise<ImportedPdfDocument> {
  const result = await pdfToDocx(pdf, opts);
  const doc = importDocx(result.docx);
  return { ...doc, pages: result.pages, ocrPages: result.ocrPages, warnings: result.warnings };
}

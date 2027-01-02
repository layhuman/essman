/**
 * Best-effort PDF import: reconstructs an editable OOXML `.docx` package
 * (paragraphs, headings, inline styles, lists, tables, safe links, and
 * per-section page sizes) from a PDF. Pages without text of their own, such as
 * scans, become pictures of the page, or text if OCR is asked for.
 *
 * Uses Poppler (`pdftohtml` / `pdftoppm`) for extraction and rasterization,
 * and either a caller-supplied `OcrProvider` or Tesseract (`tesseractOcr`) for
 * scanned pages. All subprocesses are invoked with `execFile` (never a shell)
 * and untrusted PDF text/links are sanitized before entering OOXML.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  boxesOverlap,
  clipRectToPage,
  decodePnm,
  encodePng,
  grayToRgb,
  jpegInfo,
  jpegSize,
  mergeWithMask,
  normalizeBox,
  parseImageList,
  parsePdftohtmlImages,
  pictureNeedsRender,
  pngOf,
  pnmHeader,
  pnmSize,
  textShareOnPictures,
  uprightJpeg,
  type ImageListEntry,
  type RawImageBox,
  type Rect,
  type TextBox,
} from "./pictures.js";
import {
  attr,
  blankDocx,
  addList,
  child,
  el,
  elements,
  parseXml,
  serializeXml,
  setProp,
  CT,
  PPR_ORDER,
  RPR_ORDER,
  TBLPR_ORDER,
  TCPR_ORDER,
  SECTPR_ORDER,
  REL_TYPES,
  ROOT_NS_ATTRS,
  type OpcPackage,
  type PropList,
  type XElement,
  type XNode,
} from "@essman/ooxml";
import { safeLinkTarget } from "@essman/model";
import { importDocx, withStoryReference, withTitlePg, type EssmanDocument } from "@essman/docx";
import {
  buildRelsXml,
  extractSectionHeadersFooters,
  groupSections,
  pictureSharesLineHeight,
  sliceRuns,
  type MatchedSegmentTemplate,
  type MatchedSlot,
  type SectionHeaderFooter,
} from "./headers-footers.js";

const execFileAsync = promisify(execFile);

/** Default maximum input PDF size (50 MiB). */
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
/** Default subprocess timeout (60 s). */
const DEFAULT_TIMEOUT_MS = 60_000;
/** Default subprocess stdout buffer (64 MiB). */
const MAX_BUFFER = 64 * 1024 * 1024;
/** Most pixels a page is rasterized to for OCR (A4 at 600 dpi is 35 million). */
const MAX_OCR_PIXELS = 40_000_000;
/** Default limit on the number of pages that are rasterized. */
const DEFAULT_MAX_SCANNED_PAGES = 200;
/** Resolution of the pictures that stand for scanned pages, and the most pixels one may have. */
const SCAN_DPI = 150;
const MAX_SCAN_PIXELS = 10_000_000;
/** Below this, the text of a page may be only a stamp or a fax header on a scan or a drawing. */
const STAMP_CHARS = 300;
/** A page with drawings and hardly any text is shown as a picture if they take more of it than this. */
const DRAWN_PAGE = 0.35;
/** Most bytes of such pictures in one document (shared with embedded pictures). */
const MAX_SCAN_BYTES = 100 * 1024 * 1024;
/** Default limit on embedded pictures kept across one PDF. */
const DEFAULT_MAX_EMBEDDED_IMAGES = 1000;
/** Most total pixels (masks included) decoded for embedded pictures on one page. */
const MAX_EMBEDDED_PIXELS_PER_PAGE = 40_000_000;
/** Highest DPI used when rendering a rotated, mirrored or stencil picture with `pdftoppm`. */
const MAX_EMBEDDED_DPI = 300;
/**
 * Most that is taken from one PDF. The document is built in memory, and a small
 * file can expand to millions of pieces; running out of memory would end the
 * whole process. At these limits, `importPdf` needs about 1 GB.
 */
const MAX_PAGES = 5_000;
const DEFAULT_MAX_TEXT_PIECES = 50_000;
const MAX_CHARS = 5_000_000;
/** Most table cells in one document, empty ones included; further tables stay text. */
const MAX_TABLE_CELLS = 50_000;
/** Word's largest page side: 22 inches. */
const MAX_PAGE_PT = 1584;
/** Word's largest number of table columns. */
const MAX_TABLE_COLUMNS = 63;
/**
 * Segments that table detection may look at in vain on one page. Real pages
 * need a few hundred; a crafted one would otherwise take quadratic time.
 */
const TABLE_SCAN_BUDGET = 100_000;
/** Longest link target; the text of a longer one is kept without the link. */
const MAX_LINK_CHARS = 8192;
/** Rendering pages for OCR, and rendering them as pictures, may each take as long as this many programs (timeoutMs). */
const RENDER_TIMEOUTS = 5;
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
  /** A picture of the whole page (JPEG), shown instead of `spans`. */
  picture?: Uint8Array;
  /** Embedded pictures found on this page, positioned in PDF points. */
  pictures?: {
    top: number;
    left: number;
    width: number;
    height: number;
    data: Uint8Array;
    format: "png" | "jpeg";
  }[];
}

interface EmbeddedPicture {
  top: number;
  left: number;
  width: number;
  height: number;
  data: Uint8Array;
  format: "png" | "jpeg";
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
   * - `"off"` (default): never. A scanned page becomes a picture of the page.
   * - `"auto"`: on scanned pages, and on others with fewer than `ocrMinChars`
   *   characters. A scanned page that OCR cannot read becomes a picture.
   * - `"always"`: on every page (ignores the embedded text layer). If OCR
   *   fails, the import fails. Pages beyond `maxScannedPages` or the time limit
   *   (`timeoutMs`) are not read; a warning names or counts them.
   */
  ocr?: "auto" | "always" | "off";
  /** Custom OCR provider (e.g. cloud OCR or `tesseractOcr()`). */
  ocrProvider?: OcrProvider;
  /** Language passed to the default Tesseract provider when `ocrProvider` is omitted. Default `"eng"`. */
  ocrLang?: string;
  /** DPI used when rasterizing pages for OCR, lowered for very large pages (see `OcrPageInfo.dpi`). Default `200`. */
  ocrDpi?: number;
  /** Character threshold below which a page is treated as having no text of its own. Default `20`. */
  ocrMinChars?: number;
  /** Most pages rendered to an image, for OCR or as a picture; a warning names what is left out. Default `200`. */
  maxScannedPages?: number;
  /** Most embedded pictures kept across a PDF; further ones are left out with a warning. Default `1000`. */
  maxEmbeddedImages?: number;
  /**
   * Most pieces of text (parts of a line with one formatting) accepted, about 50
   * per page of a contract. Default 50 000, for which `importPdf` needs about
   * 1 GB of memory; raise it only together with that.
   */
  maxTextPieces?: number;
  /** Maximum PDF byte length accepted. Default 50 MiB. */
  maxBytes?: number;
  /**
   * Time for each program that is run, in milliseconds; 0 for no limit. Default
   * 60 000. Rendering pages for OCR may take about five times this in total;
   * pages after that are not read, but shown as pictures if they have little
   * text. Rendering pictures has the same limit; pages after that are left out.
   * A warning names the pages.
   */
  timeoutMs?: number;
  /** Path to Poppler's `pdftohtml` binary. Default `"pdftohtml"`. */
  pdftohtmlPath?: string;
  /** Path to Poppler's `pdftoppm` binary. Default `"pdftoppm"`. */
  pdftoppmPath?: string;
  /** Path to Poppler's `pdfimages` binary. Default `"pdfimages"`. */
  pdfimagesPath?: string;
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
  /** 1-based page numbers that became a picture of the page. */
  picturePages: number[];
  /** Non-fatal warnings encountered during import. */
  warnings: string[];
}

export type ImportedPdfDocument = EssmanDocument & {
  pages: number;
  ocrPages: number[];
  picturePages: number[];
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

/** Refuses more than can be built in memory (see DEFAULT_MAX_TEXT_PIECES). */
class SizeGuard {
  private pages = 0;
  private runs = 0;
  private chars = 0;

  constructor(private readonly maxRuns = DEFAULT_MAX_TEXT_PIECES) {}

  add(spans: ExtractedSpan[], pages = 0): void {
    let chars = 0;
    for (const s of spans) for (const r of s.runs) chars += r.text.length;
    this.count(pages, spans.reduce((n, s) => n + s.runs.length, 0), chars);
  }

  count(pages: number, runs: number, chars: number): void {
    this.pages += pages;
    this.runs += runs;
    this.chars += chars;
    if (this.pages > MAX_PAGES || this.runs > this.maxRuns || this.chars > MAX_CHARS) {
      throw new Error(`The PDF is too large to import: more than ${MAX_PAGES} pages, ${this.maxRuns} pieces of text (maxTextPieces) or ${MAX_CHARS} characters.`);
    }
  }
}

/** Remove illegal XML 1.0 control characters and noncharacters (keep tab, LF, CR). */
function sanitizeXmlText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g, "");
}

function sanitizeFontName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.length > MAX_LINK_CHARS) return undefined;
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
export function parsePdftohtmlXml(xml: string, maxTextPieces?: number): ExtractedPage[] {
  const pages: ExtractedPage[] = [];
  const fonts = new Map<string, FontSpec>();
  const guard = new SizeGuard(maxTextPieces);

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
    const widthPt = finiteOr(pageAttrs.width, 612, 1);
    const heightPt = finiteOr(pageAttrs.height, 792, 1);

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
      const runs = parseInlineRuns(inner, spec, guard);
      if (!runs.some((r) => r.text.length > 0)) continue;
      const span: ExtractedSpan = {
        top: finiteOr(ta.top, 0),
        left: finiteOr(ta.left, 0),
        width: finiteOr(ta.width, 0, 0),
        height: finiteOr(ta.height, spec?.sizePt ?? 11, 1),
        runs,
      };
      spans.push(span);
    }

    guard.count(1, 0, 0);
    pages.push({ number: pageNum, widthPt, heightPt, spans });
  }

  return pages;
}

/** Parse inline `<b>`, `<i>`, `<a href="...">`, and text inside a `<text>` node. */
function parseInlineRuns(inner: string, spec: FontSpec | undefined, guard: SizeGuard): ExtractedRun[] {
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
      guard.count(0, 0, text.length);
    } else {
      // Counted here and not afterwards: one line can hold millions of runs.
      guard.count(0, 1, text.length);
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
function dpiFor(page: ExtractedPage, wanted: number, maxPixels: number): number {
  const most = Math.sqrt((maxPixels * 72 * 72) / (page.widthPt * page.heightPt));
  if (most < 1) throw new Error("the page is too large to render"); // no real page needs less than 1 dpi
  return Math.floor(Math.min(wanted, most));
}

/** A page as an image, and its size: that of the part a PDF viewer shows (the CropBox). */
async function rasterizePage(
  pdfPath: string,
  page: ExtractedPage,
  dpi: number,
  format: "png" | "jpeg" | "gray",
  pdftoppmPath: string,
  timeout: number,
): Promise<{ image: Buffer; widthPt: number; heightPt: number }> {
  const dir = await mkdtemp(join(tmpdir(), "essman-ppm-"));
  try {
    const outPrefix = join(dir, "page");
    const n = String(page.number);
    await execFileAsync(
      pdftoppmPath,
      // Without a format it writes a plain PPM: its own PNG encoder takes seconds for a noisy scan.
      [...(format === "png" ? [] : [`-${format}`]), ...(format === "gray" ? [] : ["-cropbox"]), "-r", String(dpi), "-f", n, "-l", n, "-singlefile", "--", pdfPath, outPrefix],
      { timeout, maxBuffer: MAX_BUFFER },
    );
    const file = await readFile(`${outPrefix}.${{ png: "ppm", jpeg: "jpg", gray: "pgm" }[format]}`);
    // pdftoppm can fail to allocate the image, write a 1 x 1 one and still exit with 0.
    const { width, height } = format === "jpeg" ? jpegSize(file) : pnmSize(file);
    if (Math.max(width, height) <= 1) throw new Error("pdftoppm did not produce an image of the page");
    // The image is rounded to whole pixels; without a crop, the page's own size is exact.
    const size = (px: number, own: number) => (Math.abs((px * 72) / dpi - own) <= 144 / dpi ? own : (px * 72) / dpi);
    const image = format === "png" ? await pngOf(file) : file;
    return { image, widthPt: size(width, page.widthPt), heightPt: size(height, page.heightPt) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Render one rectangle (in PDF points, top-left origin, MediaBox coordinates
 * matching `pdftohtml -xml`) of a page to PNG with `pdftoppm`.
 * Clips the box to the page bounds and returns the clipped rect so the
 * picture's displayed size matches the rendered pixels.
 */
async function rasterizeBox(
  pdfPath: string,
  page: ExtractedPage,
  rect: Rect,
  targetDpi: number,
  pdftoppmPath: string,
  timeout: number,
): Promise<{ png: Buffer; rect: Rect } | null> {
  const visible = clipRectToPage(rect, page.widthPt, page.heightPt);
  if (!visible) return null;
  const dir = await mkdtemp(join(tmpdir(), "essman-box-"));
  try {
    const outPrefix = join(dir, "crop");
    const n = String(page.number);
    const maxDpi = Math.sqrt((MAX_EMBEDDED_PIXELS_PER_PAGE * 72 * 72) / (visible.width * visible.height));
    const dpi = Math.max(36, Math.floor(Math.min(targetDpi, MAX_EMBEDDED_DPI, maxDpi)));
    const x = Math.max(0, Math.floor((visible.left * dpi) / 72));
    const y = Math.max(0, Math.floor((visible.top * dpi) / 72));
    const pageWpx = Math.max(1, Math.ceil((page.widthPt * dpi) / 72));
    const pageHpx = Math.max(1, Math.ceil((page.heightPt * dpi) / 72));
    const W = Math.max(1, Math.min(pageWpx - x, Math.ceil(((visible.left + visible.width) * dpi) / 72) - x));
    const H = Math.max(1, Math.min(pageHpx - y, Math.ceil(((visible.top + visible.height) * dpi) / 72) - y));
    // Omit -cropbox so coordinates match pdftohtml -xml (MediaBox, after /Rotate).
    await execFileAsync(
      pdftoppmPath,
      ["-r", String(dpi), "-x", String(x), "-y", String(y), "-W", String(W), "-H", String(H), "-f", n, "-l", n, "-singlefile", "--", pdfPath, outPrefix],
      { timeout, maxBuffer: MAX_BUFFER },
    );
    const file = await readFile(`${outPrefix}.ppm`);
    const { width, height } = pnmSize(file);
    if (width <= 0 || height <= 0) throw new Error("pdftoppm did not produce a picture");
    return { png: await pngOf(file), rect: visible };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * How much of a page shows something beside its text (and any extracted pictures):
 * the part (0 to 1) of its squares of about 1 cm with such a pixel, in a small gray
 * image of the page. Linear in pixels and spans.
 */
async function drawnPart(pdfPath: string, page: ExtractedPage, pdftoppmPath: string, timeout: number): Promise<number> {
  const dpi = dpiFor(page, 36, 1_000_000);
  // The whole sheet and not the crop box, as the places of the text count from there.
  const { image } = await rasterizePage(pdfPath, page, dpi, "gray", pdftoppmPath, timeout);
  const { width, height } = pnmSize(image);
  const pixels = image.subarray(pnmHeader(image)![0].length);
  // Text and picture boxes as changes at their corners; summed up below, they say how many cover a pixel.
  const boxes = new Int32Array((width + 1) * (height + 1));
  const at = (pt: number, max: number) => Math.max(0, Math.min(max, Math.round((pt * dpi) / 72)));
  const markBox = (lPt: number, tPt: number, rPt: number, bPt: number) => {
    const [l, r] = [at(lPt, width), at(rPt, width)];
    const [t, b] = [at(tPt, height), at(bPt, height)];
    boxes[t * (width + 1) + l]! += 1;
    boxes[t * (width + 1) + r]! -= 1;
    boxes[b * (width + 1) + l]! -= 1;
    boxes[b * (width + 1) + r]! += 1;
  };
  for (const s of page.spans) {
    // Turned text has no width here: leave out as much as it may take, to either side.
    const pad = 4 + (s.width > 0 ? 0 : spanText(s).length * s.height * 0.7);
    markBox(s.left - pad, s.top - pad, s.left + s.width + pad, s.top + s.height + pad);
  }
  for (const pic of page.pictures ?? []) {
    markBox(pic.left - 2, pic.top - 2, pic.left + pic.width + 2, pic.top + pic.height + 2);
  }
  const counts = new Uint32Array(256);
  for (const v of pixels) counts[v]! += 1;
  const background = counts.indexOf(counts.reduce((a, b) => Math.max(a, b)));
  const SQUARE = 14;
  const columns = Math.ceil(width / SQUARE);
  const drawn = new Uint8Array(columns * Math.ceil(height / SQUARE));
  for (let y = 0; y < height; y++) {
    for (let x = 0, row = 0; x < width; x++) {
      const i = y * (width + 1) + x;
      row += boxes[i]!;
      const covered = row + (y ? boxes[i - width - 1]! : 0);
      // `row` is this line's own changes; above it, the sums are complete.
      boxes[i] = covered;
      if (!covered && pixels[y * width + x] !== background) drawn[Math.floor(y / SQUARE) * columns + Math.floor(x / SQUARE)] = 1;
    }
  }
  return drawn.reduce((n, v) => n + v, 0) / drawn.length;
}

/** The pages of which images cover at least half, from parsed `pdfimages -list` rows. */
function parseImagePages(entries: ImageListEntry[], pages: ExtractedPage[]): Set<number> {
  const covered = new Map<number, number>();
  for (const e of entries) {
    if (e.type !== "image" && e.type !== "stencil") continue;
    const area = ((e.width / e.xPpi) * 72) * ((e.height / e.yPpi) * 72);
    if (Number.isFinite(area) && area > 0) covered.set(e.page, (covered.get(e.page) ?? 0) + area);
  }
  return new Set(pages.filter((p) => (covered.get(p.number) ?? 0) >= (p.widthPt * p.heightPt) / 2).map((p) => p.number));
}

/** Check what an OCR provider returned: it is outside code, or reads outside data. */
function ocrResultToSpans(res: OcrResult, info: OcrPageInfo): ExtractedSpan[] {
  if (typeof res === "string") return ocrTextToSpans(res, info);
  const spans: unknown = (res as { spans?: unknown } | null | undefined)?.spans;
  const valid = Array.isArray(spans) && spans.every((s: Partial<ExtractedSpan> | null) =>
    s && [s.top, s.left, s.width, s.height].every((n) => Number.isFinite(n)) &&
    Array.isArray(s.runs) && s.runs.every((r) => typeof r?.text === "string"));
  if (!valid) throw new Error("the OCR provider returned neither text nor valid spans");
  // Formatting of the wrong type is dropped; the text is what matters.
  const string = (v: unknown) => (typeof v === "string" ? v : undefined);
  return (spans as ExtractedSpan[]).map((s) => ({
    top: s.top, left: s.left, width: s.width, height: s.height,
    runs: s.runs.map((r) => ({
      text: r.text,
      fontFamily: string(r.fontFamily),
      fontSizePt: Number.isFinite(r.fontSizePt) ? r.fontSizePt : undefined,
      bold: r.bold === true || undefined,
      italic: r.italic === true || undefined,
      color: string(r.color),
      href: string(r.href),
    })),
  }));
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
  | { kind: "paragraph"; lines: VisualLine[]; styleId: string; align: "left" | "center" | "right" | "both"; leftIndentPt: number; /** Negative for a hanging indent. */ firstLinePt: number; spaceBeforePt: number; listKind?: "bullet" | "decimal"; listNumber?: number; stripPrefixLen?: number }
  | { kind: "table"; colWidthsPt: number[]; headerRow: boolean; rows: VisualLine[][][] }
  | { kind: "image"; picture: EmbeddedPicture; align: "left" | "center" | "right"; leftIndentPt: number; /** It does not fit the text column. */ floats: boolean; spaceBeforePt: number; spaceAfterPt: number };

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
  lineLimit: number,
  bodyWidthPt: number,
  budget: { segments: number; cells: number },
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
  for (let i = startIdx + 1; i < lineLimit; i++) {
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
      const next = i + 1 < lineLimit ? lines[i + 1] : undefined;
      const nextContinues = next && next.segments.length >= 2 && !isListPair(next) && next.top - ln.bottom <= Math.max(24, ln.height * 2.2);
      if (!nextContinues && multiCount < 2) break;
      band.left = Math.min(band.left, seg.left);
      band.right = Math.max(band.right, seg.right);
      candidateIdxs.push(i);
      endIdx = i;
    }
  }

  const mergedBands = mergeBands(bands);
  if (mergedBands.length < 2 || multiCount < 2 || multiCount * mergedBands.length > budget.cells) return reject();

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

interface PageMargins {
  leftPt: number;
  rightPt: number;
  topPt: number;
  bottomPt: number;
}

function estimatePageMargins(
  lines: VisualLine[],
  pageWidthPt: number,
  pageHeightPt: number,
  inlinePics: EmbeddedPicture[] = [],
): PageMargins {
  if (!lines.length && !inlinePics.length) return { leftPt: 72, rightPt: 72, topPt: 72, bottomPt: 72 };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const leftPt = lines.length
    ? clamp(lines.map((l) => l.left).sort((a, b) => a - b)[Math.floor(lines.length * 0.1)]!, 36, Math.min(144, pageWidthPt * 0.25))
    : 72;
  const rightPt = lines.length
    ? clamp(pageWidthPt - lines.map((l) => l.right).sort((a, b) => a - b)[Math.min(lines.length - 1, Math.floor(lines.length * 0.9))]!, 36, Math.min(144, pageWidthPt * 0.25))
    : 72;
  let firstTop = lines.length ? lines[0]!.top : Infinity;
  let lastBottom = lines.length ? lines[lines.length - 1]!.bottom : -Infinity;
  for (const p of inlinePics) {
    if (p.top < firstTop) firstTop = p.top;
    if (p.top + p.height > lastBottom) lastBottom = p.top + p.height;
  }
  const topPt = clamp(firstTop, 36, Math.min(144, pageHeightPt * 0.2));
  const bottomPt = clamp(pageHeightPt - lastBottom, 36, Math.min(144, pageHeightPt * 0.2));
  return { leftPt, rightPt, topPt, bottomPt };
}

/**
 * Split a page's pictures into those in a vertical band of their own (`inline`)
 * and those that share vertical height with any text line (`floating`).
 * Runs in O((L + P) log(L + P)) via a sweep line.
 */
function classifyPagePictures(
  lines: VisualLine[],
  pictures: EmbeddedPicture[],
): { inline: EmbeddedPicture[]; floating: EmbeddedPicture[] } {
  if (!pictures.length) return { inline: [], floating: [] };
  if (!lines.length) {
    return { inline: [...pictures].sort((a, b) => a.top - b.top || a.left - b.left), floating: [] };
  }
  const floatingFlag = new Uint8Array(pictures.length);
  type Event = { y: number; kind: 0 | 1 | 2; idx: number }; // 0=lineEnd, 1=picStart, 2=lineStart
  const events: Event[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.bottom - l.top <= 0) continue;
    events.push({ y: l.top + 1, kind: 2, idx: i });
    events.push({ y: l.bottom - 1, kind: 0, idx: i });
  }
  for (let i = 0; i < pictures.length; i++) {
    const p = pictures[i]!;
    events.push({ y: p.top + 1, kind: 1, idx: i });
  }
  events.sort((a, b) => a.y - b.y || a.kind - b.kind);
  let activeLines = 0;
  let pendingPics: number[] = [];
  for (const ev of events) {
    if (ev.kind === 0) {
      activeLines--;
    } else if (ev.kind === 1) {
      if (activeLines > 0) floatingFlag[ev.idx] = 1;
      else pendingPics.push(ev.idx);
    } else {
      activeLines++;
      if (pendingPics.length) {
        for (const pi of pendingPics) {
          const p = pictures[pi]!;
          if (p.top + p.height - 1 > ev.y) floatingFlag[pi] = 1;
        }
        pendingPics = [];
      }
    }
  }
  const inline: EmbeddedPicture[] = [];
  const floating: EmbeddedPicture[] = [];
  for (let i = 0; i < pictures.length; i++) {
    if (floatingFlag[i]) floating.push(pictures[i]!);
    else inline.push(pictures[i]!);
  }
  inline.sort((a, b) => a.top - b.top || a.left - b.left);
  floating.sort((a, b) => a.top - b.top || a.left - b.left);
  return { inline, floating };
}

const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx"];

/**
 * Whether the line `next` starts with a number that comes after the one its
 * paragraph starts with: "1.2" after "1.1", "(b)" after "(a)". A step to
 * another level ("1.1.1", "2.1" or "(a)" after "1.1") counts only after the end
 * of a sentence or part, as a wrapped line may refer to such a number too; so
 * does any step from an `earlier` paragraph, such as back from "(b)" to "1.2".
 */
function numberFollows(paragraph: string, before: string, next: string, earlier = false): boolean {
  const partEnds = /(?:[.;:,]|\b(?:and|or))\s?$/.test(before.slice(-8));
  if (earlier && !partEnds) return false;
  // Bounded, as this runs for every line and a crafted one can be a single endless number.
  const parse = (s: string) => /^(\(?)((?:\d{1,4}\.){0,8})(\d{1,4}|[a-z]{1,5}|[A-Z])([.)]?)\s/.exec(s.slice(0, 64));
  const [a, b] = [parse(paragraph), parse(next)];
  if (!a || !b || !(a[1] || a[2] || a[4]) || !(b[1] || b[2] || b[4])) return false;
  const [from, to] = [a[3]!, b[3]!];
  if (a[1] === b[1] && a[2] === b[2] && a[4] === b[4]) {
    if (/^\d/.test(from) ? Number(to) === Number(from) + 1
      : (ROMAN.includes(from) && ROMAN.indexOf(to) === ROMAN.indexOf(from) + 1) ||
        (from.length === 1 && to.length === 1 && to.charCodeAt(0) === from.charCodeAt(0) + 1)) return true;
  }
  if (!partEnds) return false;
  if (/^\((?:a|i|1)\)\s/.test(next)) return !paragraph.startsWith(b[0].trim());
  const [old, now] = [(a[2]! + from).split("."), (b[2]! + to).split(".")];
  if (a[1] || b[1] || [...old, ...now].some((n) => !/^\d+$/.test(n))) return false;
  const same = old.findIndex((n, i) => n !== now[i]);
  if (same === -1) return now.length === old.length + 1 && now.at(-1) === "1"; // 1.1 → 1.1.1
  return Number(now[same]) === Number(old[same]) + 1 && now.slice(same + 1).every((n) => n === "1"); // 1.9 → 2.1
}

function reconstructPageBlocks(
  page: ExtractedPage,
  lines: VisualLine[],
  bodyFontSizePt: number,
  sizes: number[],
  isFirstPage: boolean,
  budget: { segments: number; cells: number },
  { inline: inlinePics, floating: floatingPics }: ReturnType<typeof classifyPagePictures>,
  margins: PageMargins,
  /** Those of the page's section, which its pictures are placed in. */
  sectionMargins: PageMargins,
): {
  blocks: PageBlock[];
  floatingByBlock: Map<number, { pic: EmbeddedPicture; anchorTopPt: number }[]>;
} {
  budget.segments = TABLE_SCAN_BUDGET;
  const bodyLeft = margins.leftPt;
  const bodyRight = Math.max(bodyLeft + 100, page.widthPt - margins.rightPt);
  const colLeft = sectionMargins.leftPt;
  const colRight = page.widthPt - sectionMargins.rightPt;
  const bodyWidth = bodyRight - bodyLeft;

  const blocks: PageBlock[] = [];
  const blockBounds: { top: number; bottom: number }[] = [];
  const floatingByBlock = new Map<number, { pic: EmbeddedPicture; anchorTopPt: number }[]>();
  /** The starts of the last paragraphs that begin with a number. */
  const numbered: string[] = [];

  // Group inline pictures that share a vertical band or touch: the tallest stays inline
  // and the others float anchored to that same paragraph, keeping side-by-side
  // pictures (or stripped/tiled images) in place.
  const inlineBands: { primary: EmbeddedPicture; siblings: EmbeddedPicture[]; bandTop: number; bandBottom: number }[] = [];
  for (const pic of inlinePics) {
    const picTop = pic.top;
    const picBottom = pic.top + pic.height;
    const last = inlineBands.at(-1);
    // Sorted by top, so a picture can only overlap or touch the band's end.
    if (last && picTop <= last.bandBottom + 1) {
      if (pic.height > last.primary.height) {
        last.siblings.push(last.primary);
        last.primary = pic;
      } else {
        last.siblings.push(pic);
      }
      last.bandTop = Math.min(last.bandTop, picTop);
      last.bandBottom = Math.max(last.bandBottom, picBottom);
    } else {
      inlineBands.push({ primary: pic, siblings: [], bandTop: picTop, bandBottom: picBottom });
    }
  }

  let i = 0;
  let bandIdx = 0;
  let lineLimit = 0;
  let prevBottom = margins.topPt;

  const emitImageBand = (band: (typeof inlineBands)[number]) => {
    const pic = band.primary;
    const gapBefore = blocks.length === 0 ? 0 : Math.max(0, band.bandTop - prevBottom);
    const spaceBeforePt = gapBefore > 6 ? Math.min(36, gapBefore) : 0;
    const mid = pic.left + pic.width / 2;
    const colCenter = (colLeft + colRight) / 2;
    let align: "left" | "center" | "right" = "left";
    let leftIndentPt = 0;
    if (pic.width < (colRight - colLeft) * 0.85 && Math.abs(mid - colCenter) <= 10) {
      align = "center";
    } else if (Math.abs(pic.left + pic.width - colRight) <= 8 && pic.left > colLeft + 24) {
      align = "right";
    } else {
      const ind = Math.max(0, pic.left - colLeft);
      if (ind > 6) leftIndentPt = ind;
    }
    const blockIndex = blocks.length;
    blocks.push({
      kind: "image", picture: pic, align, leftIndentPt,
      // Inline, it would be moved to the column's edge, or squeezed into the column.
      floats: pic.left < colLeft - 0.5 || pic.left + pic.width > colRight + 0.5,
      // The paragraph also takes the height that the floating pictures need above and below.
      spaceBeforePt: spaceBeforePt + pic.top - band.bandTop,
      spaceAfterPt: 6 + band.bandBottom - pic.top - pic.height,
    });
    blockBounds.push({ top: band.bandTop, bottom: band.bandBottom });
    if (band.siblings.length) {
      // Anchor sibling pictures vertically relative to the primary picture's paragraph top.
      const anchorTopPt = pic.top;
      floatingByBlock.set(
        blockIndex,
        band.siblings.map((sib) => ({ pic: sib, anchorTopPt })),
      );
    }
    prevBottom = band.bandBottom;
  };

  while (i < lines.length || bandIdx < inlineBands.length) {
    if (bandIdx < inlineBands.length && (i >= lines.length || inlineBands[bandIdx]!.bandTop < lines[i]!.top)) {
      emitImageBand(inlineBands[bandIdx++]!);
      continue;
    }

    // 1. Try table detection first (stopping before the next inline picture band).
    const nextBandTop = bandIdx < inlineBands.length ? inlineBands[bandIdx]!.bandTop : Infinity;
    while (lineLimit < lines.length && lines[lineLimit]!.top < nextBandTop) lineLimit++;
    const tbl = tryBuildTable(lines, i, lineLimit, bodyWidth, budget);
    if (tbl) {
      budget.cells -= tbl.block.rows.length * tbl.block.colWidthsPt.length;
      blocks.push(tbl.block);
      blockBounds.push({ top: lines[i]!.top, bottom: lines[tbl.endIdx]!.bottom });
      prevBottom = lines[tbl.endIdx]!.bottom;
      i = tbl.endIdx + 1;
      continue;
    }

    // 2. Accumulate a paragraph of consecutive lines.
    const first = lines[i]!;
    const gapBefore = blocks.length === 0 ? 0 : Math.max(0, first.top - prevBottom);
    const paraLines: VisualLine[] = [first];
    if (/^\(?\w{1,5}[.)]/.test(first.text)) numbered.push(first.text.slice(0, 64));
    if (numbered.length > 8) numbered.shift();
    const firstList = detectListPrefix(first.text);
    // Also numbers that stay text, such as "1.1" and "(a)".
    const hangs = Boolean(firstList) || /^(?:\d+(?:\.\d+)*\.?|\([a-zA-Z0-9]{1,5}\)|[a-zA-Z]\.)\s/.test(first.text);
    const firstHeading = classifyHeading([first], bodyFontSizePt, sizes, isFirstPage && blocks.length === 0, gapBefore);

    let j = i + 1;
    while (j < lineLimit) {
      // Stop if the next line begins a table.
      if (tryBuildTable(lines, j, lineLimit, bodyWidth, budget)) break;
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
      // Also one whose number stays text: "1.2" after "1.1", "(b)" after "(a)".
      if (Math.abs(cur.left - first.left) <= 2 && (numberFollows(first.text, prev.text, cur.text) || numbered.some((t) => numberFollows(t, prev.text, cur.text, true)))) break;
      // Heading lines only merge if both are same heading size & centered/short (at most 2 lines).
      if (firstHeading && paraLines.length >= 2) break;
      // Short previous line indicates intentional line/paragraph break (unless heading).
      const prevWidthRatio = (prev.right - bodyLeft) / bodyWidth;
      if (!firstHeading && prevWidthRatio < 0.72 && !prev.text.endsWith("-")) break;
      // Significant left-indent jump (excluding a normal first-line indent returning to bodyLeft).
      const isFirstLineReturn = paraLines.length === 1 && first.left > cur.left + 8 && Math.abs(cur.left - bodyLeft) <= 10;
      const isHangingContinuation = paraLines.length === 1 && cur.left > first.left + 6 && hangs;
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
      (align === "left" || align === "both") && paraLines.length > 1 && (first.left > baseLeft + 8 || (hangs && first.left < baseLeft - 6))
        ? first.left - baseLeft
        : 0;
    const spaceBeforePt = gapBefore > first.height * 0.85 ? Math.min(36, gapBefore - first.height * 0.35) : 0;

    blocks.push({
      kind: "paragraph",
      lines: paraLines,
      styleId,
      align,
      leftIndentPt: leftIndentPt > 6 ? leftIndentPt : 0,
      firstLinePt: Math.abs(firstLinePt) > 6 ? firstLinePt : 0,
      spaceBeforePt: spaceBeforePt > 3 ? spaceBeforePt : 0,
      listKind: firstList?.kind,
      listNumber: firstList?.number,
      stripPrefixLen: firstList?.stripLen,
    });
    blockBounds.push({ top: paraLines[0]!.top, bottom: paraLines[paraLines.length - 1]!.bottom });
    prevBottom = paraLines[paraLines.length - 1]!.bottom;
    i = j;
  }

  // Attach text-overlapping floating pictures to the nearest non-image block in linear time.
  if (floatingPics.length && blocks.length) {
    const anchors: number[] = [];
    for (let bi = 0; bi < blocks.length; bi++) {
      if (blocks[bi]!.kind !== "image") anchors.push(bi);
    }
    if (anchors.length) {
      let ai = 0;
      const dist = (bIdx: number, y: number) => {
        const b = blockBounds[bIdx]!;
        if (y < b.top) return b.top - y;
        if (y > b.bottom) return y - b.bottom;
        return 0;
      };
      for (const pic of floatingPics) {
        const y = pic.top;
        while (ai + 1 < anchors.length && dist(anchors[ai + 1]!, y) < dist(anchors[ai]!, y)) ai++;
        const targetIdx = anchors[ai]!;
        const anchorTopPt = blockBounds[targetIdx]!.top;
        let list = floatingByBlock.get(targetIdx);
        if (!list) {
          list = [];
          floatingByBlock.set(targetIdx, list);
        }
        list.push({ pic, anchorTopPt });
      }
    }
  }

  return { blocks, floatingByBlock };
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
  headerFooter?: { headerPt?: number; footerPt?: number },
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
      "w:header": String(ptToTwips(headerFooter?.headerPt ?? 36)),
      "w:footer": String(ptToTwips(headerFooter?.footerPt ?? 36)),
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

const WORD = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;

/** Every word of the document, in lower case: "third-party" is one. */
function documentWords(pages: VisualLine[][]): Set<string> {
  const words = new Set<string>();
  for (const lines of pages) for (const l of lines) for (const m of l.text.matchAll(WORD)) words.add(m[0].toLowerCase());
  return words;
}

/**
 * How two lines join. A hyphen at a line's end can belong to the word
 * ("thirty-day") or only divide it, and dropping a real one changes the text.
 * It goes only if it is a soft hyphen, or if the document has the word
 * elsewhere in one piece and nowhere with the hyphen.
 */
function lineJoin(before: string, after: string, words: Set<string>): "space" | "none" | "drop hyphen" {
  if (before.endsWith("\u00AD")) return "drop hyphen";
  const start = /([\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)-$/u.exec(before.slice(-64))?.[1];
  const end = /^[\p{L}\p{N}]+/u.exec(after.slice(0, 64))?.[0];
  if (!start || !end || /^(?:and|or|to)(?![\p{L}\p{N}-])/u.test(after)) return "space"; // "pre- and post-closing"
  const divided = /\p{L}$/u.test(start) && /^\p{Ll}/u.test(end) &&
    words.has((start + end).toLowerCase()) && !words.has(`${start}-${end}`.toLowerCase());
  return divided ? "drop hyphen" : "none";
}

function mergeParagraphRuns(lines: VisualLine[], words: Set<string>, stripPrefixLen?: number): ExtractedRun[] {
  const merged = new RunJoiner();
  for (let i = 0; i < lines.length; i++) {
    let lineRuns = lines[i]!.runs;
    if (i === 0 && stripPrefixLen && stripPrefixLen > 0) {
      // The prefix was measured on the trimmed text.
      const text = lineRuns.map((r) => r.text).join("");
      lineRuns = stripLeadingChars(lineRuns, text.length - text.trimStart().length + stripPrefixLen);
    }
    const join = i > 0 ? lineJoin(merged.tail, lineRuns[0]?.text ?? "", words) : "none";
    if (join === "drop hyphen") merged.dropLastChar();
    merged.add(lineRuns, join === "space");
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
  if (raw.length > MAX_LINK_CHARS) return undefined;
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

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";

/** Build a `w:drawing` element for either an inline or a floating behind-text picture. */
function buildDrawingXml(opts: {
  rId: string;
  id: number;
  name: string;
  descr?: string;
  widthPt: number;
  heightPt: number;
  anchor?: { leftPt: number; topPt: number; relativeFromV: "page" | "paragraph" };
}): XElement {
  const extent = {
    cx: String(Math.round(opts.widthPt * 12700)),
    cy: String(Math.round(opts.heightPt * 12700)),
  };
  const graphic = el("a:graphic", { "xmlns:a": NS_A }, [
    el("a:graphicData", { uri: NS_PIC }, [
      el("pic:pic", { "xmlns:pic": NS_PIC }, [
        el("pic:nvPicPr", null, [el("pic:cNvPr", { id: String(opts.id), name: opts.name }), el("pic:cNvPicPr")]),
        el("pic:blipFill", null, [el("a:blip", { "r:embed": opts.rId }), el("a:stretch", null, [el("a:fillRect")])]),
        el("pic:spPr", null, [
          el("a:xfrm", null, [el("a:off", { x: "0", y: "0" }), el("a:ext", extent)]),
          el("a:prstGeom", { prst: "rect" }, [el("a:avLst")]),
        ]),
      ]),
    ]),
  ]);
  const docPr = el("wp:docPr", { id: String(opts.id), name: opts.name, ...(opts.descr ? { descr: opts.descr } : {}) });
  const locks = el("wp:cNvGraphicFramePr", null, [el("a:graphicFrameLocks", { "xmlns:a": NS_A, noChangeAspect: "1" })]);
  if (!opts.anchor) {
    return el("w:drawing", null, [
      el("wp:inline", { distT: "0", distB: "0", distL: "0", distR: "0" }, [
        el("wp:extent", extent),
        el("wp:effectExtent", { l: "0", t: "0", r: "0", b: "0" }),
        docPr,
        locks,
        graphic,
      ]),
    ]);
  }
  const at = (n: string, relativeFrom: "page" | "paragraph", pt: number) =>
    el(n, { relativeFrom }, [el("wp:posOffset", null, [String(Math.round(pt * 12700))])]);
  return el("w:drawing", null, [
    el(
      "wp:anchor",
      {
        distT: "0", distB: "0", distL: "0", distR: "0",
        simplePos: "0",
        relativeHeight: String(opts.id),
        behindDoc: "1",
        locked: "0",
        layoutInCell: "1",
        allowOverlap: "1",
      },
      [
        el("wp:simplePos", { x: "0", y: "0" }),
        at("wp:positionH", "page", opts.anchor.leftPt),
        at("wp:positionV", opts.anchor.relativeFromV, opts.anchor.topPt),
        el("wp:extent", extent),
        el("wp:wrapNone"),
        docPr,
        locks,
        graphic,
      ],
    ),
  ]);
}

/** A paragraph holding a picture that covers its page, behind the text. */
function buildPagePicture(rId: string, id: number, page: ExtractedPage, size: { width: number; height: number }, text: string): XElement {
  return el("w:p", null, [
    el("w:r", null, [
      buildDrawingXml({
        rId,
        id,
        name: `Page ${page.number}`,
        descr: `Page ${page.number}${text ? `: ${text}` : ""}`,
        widthPt: size.width,
        heightPt: size.height,
        anchor: { leftPt: 0, topPt: 0, relativeFromV: "page" },
      }),
    ]),
  ]);
}

/**
 * Reconstruct a valid OOXML `.docx` `OpcPackage` from extracted PDF pages.
 */
export function reconstructDocxFromPages(extracted: ExtractedPage[], maxTextPieces?: number): OpcPackage {
  const side = (pt: number, fallback: number) => (Number.isFinite(pt) ? Math.max(36, Math.min(MAX_PAGE_PT, pt)) : fallback);
  // A page larger than Word allows is scaled as a whole, or its picture would be distorted.
  const pictureSize = (w: number, h: number) => {
    if (!(w > 0 && h > 0 && w + h < Infinity)) return { widthPt: 612, heightPt: 792 };
    const scale = Math.min(1, MAX_PAGE_PT / Math.max(w, h));
    return { widthPt: w * scale, heightPt: h * scale };
  };
  const guard = new SizeGuard(maxTextPieces);
  for (const p of extracted) guard.add(p.spans, 1);
  const pages = extracted.map((p) => ({
    ...p,
    ...(p.picture ? pictureSize(p.widthPt, p.heightPt) : {}),
  })).map((p) => ({
    ...p,
    pictureSize: { width: p.widthPt, height: p.heightPt },
    widthPt: side(p.widthPt, 612),
    heightPt: side(p.heightPt, 792),
    // The picture shows the page's text already; it becomes the picture's description.
    spans: p.picture ? [] : p.spans,
    pictureText: p.picture ? sanitizeXmlText(p.spans.map(spanText).join(" ")).replace(/\s+/g, " ").trim().slice(0, 500) : "",
  }));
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
  const styleRoot = parseXml(pkg.getText("word/styles.xml")!).root;
  /** The space before a paragraph that comes from its style, in points. */
  const styleSpaceBefore = (styleId: string): number => {
    const style = elements(styleRoot).find((s) => s.n === "w:style" && attr(s, "w:styleId") === styleId);
    return Number(attr(child(child(style, "w:pPr"), "w:spacing"), "w:before") ?? 0) / 20;
  };
  // Relationships are written once at the end: a file can hold thousands of links.
  const relsPart = "word/_rels/document.xml.rels";
  const relsParsed = parseXml(pkg.getText(relsPart)!);
  const mediaPartByHash = new Map<string, string>();
  const mediaPartByRef = new WeakMap<Uint8Array, string>();
  const ensureMediaPart = (pic: EmbeddedPicture): string => {
    const cached = mediaPartByRef.get(pic.data);
    if (cached) return cached;
    const hash = createHash("sha256").update(pic.data).digest("hex");
    let part = mediaPartByHash.get(hash);
    if (!part) {
      const idx = mediaPartByHash.size + 1;
      part = `media/image${idx}.${pic.format}`;
      pkg.setBytes(`word/${part}`, pic.data);
      mediaPartByHash.set(hash, part);
    }
    mediaPartByRef.set(pic.data, part);
    return part;
  };
  const makeRelCollector = () => {
    const rels: XElement[] = [];
    const linkCache = new Map<string, string>();
    const imgCache = new Map<string, string>();
    const addExternalLink = (href: string): string => {
      let rId = linkCache.get(href);
      if (!rId) {
        rId = `rIdLink${linkCache.size + 1}`;
        linkCache.set(href, rId);
        rels.push(el("Relationship", { Id: rId, Type: REL_TYPES.hyperlink, Target: href, TargetMode: "External" }));
      }
      return rId;
    };
    const addEmbeddedMedia = (pic: EmbeddedPicture): string => {
      const target = ensureMediaPart(pic);
      let rId = imgCache.get(target);
      if (!rId) {
        rId = `rIdImg${imgCache.size + 1}`;
        imgCache.set(target, rId);
        rels.push(el("Relationship", { Id: rId, Type: REL_TYPES.image, Target: target }));
      }
      return rId;
    };
    return { rels, addExternalLink, addEmbeddedMedia };
  };
  const docRels = makeRelCollector();
  const newRels = docRels.rels;
  const addExternalLink = docRels.addExternalLink;
  const addEmbeddedMedia = docRels.addEmbeddedMedia;
  // Keep page picture docPr ids as the page number `n`; start embedded ids after `pages.length`.
  let nextDrawingId = pages.length + 1;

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
  const rawPagePictures: EmbeddedPicture[][] = pages.map((p) => (p.picture ? [] : [...(p.pictures ?? [])]));
  /** A page of another size or orientation needs its own section, and a picture of a page has it to itself. */
  const endsSection = (idx: number) => {
    const [page, next] = [pages[idx]!, pages[idx + 1]];
    return !next || Boolean(page.picture || next.picture) || Math.abs(next.widthPt - page.widthPt) > 4 || Math.abs(next.heightPt - page.heightPt) > 4;
  };
  const sections = groupSections(pages, endsSection);
  const sectionHfs: SectionHeaderFooter[] = extractSectionHeadersFooters(pages, sections, pageLines, rawPagePictures);

  const sizes = headingSizes(pageLines, bodyStyle.fontSizePt);
  const budget = { segments: 0, cells: MAX_TABLE_CELLS };
  const pagePics = pages.map((_, idx) => classifyPagePictures(pageLines[idx]!, rawPagePictures[idx]!));
  const pageMargins = pages.map((p, idx) => estimatePageMargins(pageLines[idx]!, p.widthPt, p.heightPt, pagePics[idx]!.inline));
  // A section has the margins of its last page.
  const sectionMargins = [...pageMargins];
  for (let idx = pages.length - 2; idx >= 0; idx--) if (!endsSection(idx)) sectionMargins[idx] = sectionMargins[idx + 1]!;

  // Adjust section margins so headers/footers do not collide with body text,
  // and build the header/footer OOXML parts and their section references.
  const nsAttrs = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
  const HEADER_FOOTER_STYLE_XML: Record<"header" | "footer", string> = {
    header: `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>`,
    footer: `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>`,
  };
  let stylesModified = false;
  const stylesParsed = parseXml(pkg.getText("word/styles.xml")!);
  const ensureStoryStyle = (kind: "header" | "footer") => {
    const styleId = kind === "header" ? "Header" : "Footer";
    if (!elements(stylesParsed.root, "w:style").some((s) => s.a?.["w:styleId"] === styleId)) {
      stylesParsed.root.c = [
        ...(stylesParsed.root.c ?? []),
        elements(parseXml(`<w:styles ${nsAttrs}>${HEADER_FOOTER_STYLE_XML[kind]}</w:styles>`).root)[0]!,
      ];
      stylesModified = true;
    }
  };
  const storyCounts = { header: 0, footer: 0 };
  const buildTemplateChildren = (
    tpl: MatchedSegmentTemplate,
    addLink: (href: string) => string,
  ): XElement[] => {
    const defaults = { font: bodyStyle.font, fontSizePt: bodyStyle.fontSizePt, isHeading: false };
    const out: XElement[] = [];
    for (const tok of tpl.tokens) {
      if (tok.kind === "text") {
        const runs = sliceRuns(tpl.segment.runs, tok.start, tok.end);
        if (runs.length) out.push(...buildParagraphChildren(runs, defaults, addLink));
      } else {
        const fieldRuns = sliceRuns(tpl.segment.runs, tok.start, tok.end);
        const sampleRun = fieldRuns[0] ?? {};
        const rEl = buildRunElement({ ...sampleRun, text: tok.fallback, href: undefined }, defaults);
        const instr = tok.kind === "page" ? " PAGE " : " NUMPAGES ";
        out.push(el("w:fldSimple", { "w:instr": instr }, [rEl]));
      }
    }
    return out;
  };
  const splitSlotPictures = (
    slot: MatchedSlot,
    widthPt: number,
    margins: PageMargins,
  ): { inlinePics: EmbeddedPicture[]; floatingPics: EmbeddedPicture[] } => {
    const colLeft = margins.leftPt;
    const colRight = Math.max(colLeft + 100, widthPt - margins.rightPt);
    const floatingPics: EmbeddedPicture[] = [];
    const inlinePics: EmbeddedPicture[] = [];
    for (const pic of slot.pictures) {
      const outside = pic.left < colLeft - 0.5 || pic.left + pic.width > colRight + 0.5;
      if (outside || pictureSharesLineHeight(pic, slot.lines)) floatingPics.push(pic);
      else inlinePics.push(pic);
    }
    return { inlinePics, floatingPics };
  };
  const addStoryPart = (
    kind: "header" | "footer",
    slot: MatchedSlot | null,
    widthPt: number,
    margins: PageMargins,
  ): string => {
    const n = ++storyCounts[kind];
    const part = `word/${kind}${n}.xml`;
    const styleId = kind === "header" ? "Header" : "Footer";
    const tag = kind === "header" ? "w:hdr" : "w:ftr";
    const rId = `rId${kind === "header" ? "Hdr" : "Ftr"}${n}`;
    ensureStoryStyle(kind);
    pkg.ensureContentType(part, CT[kind]);
    newRels.push(el("Relationship", { Id: rId, Type: REL_TYPES[kind], Target: `${kind}${n}.xml` }));

    const partRels = makeRelCollector();
    const paragraphs: XElement[] = [];

    if (slot) {
      const colLeft = margins.leftPt;
      const colRight = Math.max(colLeft + 100, widthPt - margins.rightPt);
      const colWidth = colRight - colLeft;
      const colCenter = (colLeft + colRight) / 2;
      const pageCenter = widthPt / 2;

      const { inlinePics, floatingPics } = splitSlotPictures(slot, widthPt, margins);

      const emitInlinePic = (pic: EmbeddedPicture) => {
        let pPr: PropList = setProp([], el("w:pStyle", { "w:val": styleId }), PPR_ORDER);
        const mid = pic.left + pic.width / 2;
        if (pic.width < colWidth * 0.85 && Math.abs(mid - colCenter) <= 10) {
          pPr = setProp(pPr, el("w:jc", { "w:val": "center" }), PPR_ORDER);
        } else if (Math.abs(pic.left + pic.width - colRight) <= 8 && pic.left > colLeft + 24) {
          pPr = setProp(pPr, el("w:jc", { "w:val": "right" }), PPR_ORDER);
        } else if (pic.left - colLeft > 6) {
          pPr = setProp(pPr, el("w:ind", { "w:left": String(ptToTwips(pic.left - colLeft)) }), PPR_ORDER);
        }
        const id = nextDrawingId++;
        const imgRId = partRels.addEmbeddedMedia(pic);
        paragraphs.push(
          el("w:p", null, [
            el("w:pPr", null, pPr),
            el("w:r", null, [buildDrawingXml({ rId: imgRId, id, name: `Picture ${id}`, widthPt: pic.width, heightPt: pic.height })]),
          ]),
        );
      };

      const emitLine = (ml: MatchedSlot["lines"][number]) => {
        let pPr: PropList = setProp([], el("w:pStyle", { "w:val": styleId }), PPR_ORDER);
        const content: XElement[] = [];
        if (ml.templates.length === 1) {
          const tpl = ml.templates[0]!;
          const seg = tpl.segment;
          const segW = seg.right - seg.left;
          const mid = (seg.left + seg.right) / 2;
          if (segW < colWidth * 0.85 && (Math.abs(mid - pageCenter) <= 10 || Math.abs(mid - colCenter) <= 10)) {
            pPr = setProp(pPr, el("w:jc", { "w:val": "center" }), PPR_ORDER);
          } else if (Math.abs(seg.right - colRight) <= 10 && seg.left > colLeft + 24) {
            pPr = setProp(pPr, el("w:jc", { "w:val": "right" }), PPR_ORDER);
          }
          content.push(...buildTemplateChildren(tpl, partRels.addExternalLink));
        } else {
          // Clear the Header/Footer style's built-in center (4680) and right (9360)
          // tab stops so they do not intercept our explicit segment tabs.
          const tabs: XElement[] = [
            el("w:tab", { "w:val": "clear", "w:pos": "4680" }),
            el("w:tab", { "w:val": "clear", "w:pos": "9360" }),
          ];
          for (let ti = 0; ti < ml.templates.length; ti++) {
            const tpl = ml.templates[ti]!;
            if (ti > 0) {
              const seg = tpl.segment;
              const isLast = ti === ml.templates.length - 1;
              const mid = (seg.left + seg.right) / 2;
              if (isLast && Math.abs(seg.right - colRight) <= 12) {
                tabs.push(el("w:tab", { "w:val": "right", "w:pos": String(ptToTwips(colWidth)) }));
              } else if (Math.abs(mid - pageCenter) <= 12 || Math.abs(mid - colCenter) <= 12) {
                tabs.push(el("w:tab", { "w:val": "center", "w:pos": String(ptToTwips(colCenter - colLeft)) }));
              } else {
                tabs.push(el("w:tab", { "w:val": "left", "w:pos": String(ptToTwips(Math.max(0, seg.left - colLeft))) }));
              }
              content.push(el("w:r", null, [el("w:tab")]));
            }
            content.push(...buildTemplateChildren(tpl, partRels.addExternalLink));
          }
          if (tabs.length > 2) pPr = setProp(pPr, el("w:tabs", null, tabs), PPR_ORDER);
        }
        paragraphs.push(el("w:p", null, [el("w:pPr", null, pPr), ...content]));
      };

      const flowItems: ({ kind: "pic"; top: number; pic: EmbeddedPicture } | { kind: "line"; top: number; ml: MatchedSlot["lines"][number] })[] = [
        ...inlinePics.map((pic) => ({ kind: "pic" as const, top: pic.top, pic })),
        ...slot.lines.map((ml) => ({ kind: "line" as const, top: ml.line.top, ml })),
      ];
      flowItems.sort((a, b) => a.top - b.top);
      for (const item of flowItems) {
        if (item.kind === "pic") emitInlinePic(item.pic);
        else emitLine(item.ml);
      }

      if (floatingPics.length) {
        if (!paragraphs.length) {
          paragraphs.push(el("w:p", null, [el("w:pPr", null, [el("w:pStyle", { "w:val": styleId })])]));
        }
        const anchorRuns = floatingPics.map((pic) => {
          const id = nextDrawingId++;
          const imgRId = partRels.addEmbeddedMedia(pic);
          return el("w:r", null, [
            buildDrawingXml({
              rId: imgRId,
              id,
              name: `Picture ${id}`,
              widthPt: pic.width,
              heightPt: pic.height,
              anchor: { leftPt: pic.left, topPt: pic.top, relativeFromV: "page" },
            }),
          ]);
        });
        const firstP = paragraphs[0]!;
        const kids = firstP.c ?? [];
        const pPrIdx = kids.findIndex((c) => typeof c !== "string" && c.n === "w:pPr");
        firstP.c = pPrIdx >= 0 ? [...kids.slice(0, pPrIdx + 1), ...anchorRuns, ...kids.slice(pPrIdx + 1)] : [...anchorRuns, ...kids];
      }
    }

    if (!paragraphs.length) {
      paragraphs.push(el("w:p", null, [el("w:pPr", null, [el("w:pStyle", { "w:val": styleId })])]));
    }
    const root: XElement = { n: tag, a: { ...ROOT_NS_ATTRS }, c: paragraphs };
    pkg.setText(part, serializeXml({ declaration: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`, root }));
    if (partRels.rels.length) {
      pkg.setText(
        `word/_rels/${kind}${n}.xml.rels`,
        serializeXml({ declaration: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`, root: buildRelsXml(partRels.rels) }),
      );
    }
    return rId;
  };

  const clampPt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const sectionSectPrByEnd = new Map<number, XElement>();
  let seenDefaultHeader = false;
  let seenDefaultFooter = false;
  let seenFirstHeader = false;
  let seenFirstFooter = false;

  for (const shf of sectionHfs) {
    const endIdx = shf.section.end;
    const endPage = pages[endIdx]!;
    const baseMargins = sectionMargins[endIdx]!;
    const adjMargins: PageMargins = { ...baseMargins };
    let headerPt = 36;
    let footerPt = 36;

    const inFlowBounds = (slot: MatchedSlot, widthPt: number, margins: PageMargins) => {
      const { inlinePics } = splitSlotPictures(slot, widthPt, margins);
      let minTop = Infinity;
      let maxBottom = -Infinity;
      for (const ml of slot.lines) {
        if (ml.line.top < minTop) minTop = ml.line.top;
        if (ml.line.bottom > maxBottom) maxBottom = ml.line.bottom;
      }
      for (const pic of inlinePics) {
        if (pic.top < minTop) minTop = pic.top;
        if (pic.top + pic.height > maxBottom) maxBottom = pic.top + pic.height;
      }
      return Number.isFinite(minTop) ? { minTop, maxBottom } : { minTop: slot.minTopPt, maxBottom: slot.maxBottomPt };
    };

    if (shf.header) {
      adjMargins.topPt = Math.max(adjMargins.topPt, Math.min(endPage.heightPt * 0.28, shf.header.maxBottomPt + 12));
      const flow = inFlowBounds(shf.header, endPage.widthPt, adjMargins);
      headerPt = clampPt(flow.minTop, 18, Math.max(18, adjMargins.topPt - 12));
    }
    if (shf.footer) {
      adjMargins.bottomPt = Math.max(adjMargins.bottomPt, Math.min(endPage.heightPt * 0.28, endPage.heightPt - shf.footer.minTopPt + 12));
      const flow = inFlowBounds(shf.footer, endPage.widthPt, adjMargins);
      footerPt = clampPt(endPage.heightPt - flow.maxBottom, 18, Math.max(18, adjMargins.bottomPt - 12));
    }
    for (let i = shf.section.start; i <= endIdx; i++) sectionMargins[i] = adjMargins;

    let sectPr = buildSectionPr(endPage.widthPt, endPage.heightPt, adjMargins, { headerPt, footerPt });

    // Attach default header / footer (or empty one to stop inheritance from an earlier section).
    if (shf.header) {
      const hdrRId = addStoryPart("header", shf.header, endPage.widthPt, adjMargins);
      sectPr = withStoryReference(sectPr, "header", "default", hdrRId);
      seenDefaultHeader = true;
      if (shf.titlePg) {
        if (shf.header.allPages) {
          sectPr = withStoryReference(sectPr, "header", "first", hdrRId);
          seenFirstHeader = true;
        } else if (seenFirstHeader) {
          const emptyFirst = addStoryPart("header", null, endPage.widthPt, adjMargins);
          sectPr = withStoryReference(sectPr, "header", "first", emptyFirst);
        }
      }
    } else if (seenDefaultHeader) {
      const emptyHdr = addStoryPart("header", null, endPage.widthPt, adjMargins);
      sectPr = withStoryReference(sectPr, "header", "default", emptyHdr);
      if (shf.titlePg && seenFirstHeader) {
        const emptyFirst = addStoryPart("header", null, endPage.widthPt, adjMargins);
        sectPr = withStoryReference(sectPr, "header", "first", emptyFirst);
      }
    }

    if (shf.footer) {
      const ftrRId = addStoryPart("footer", shf.footer, endPage.widthPt, adjMargins);
      sectPr = withStoryReference(sectPr, "footer", "default", ftrRId);
      seenDefaultFooter = true;
      if (shf.titlePg) {
        if (shf.footer.allPages) {
          sectPr = withStoryReference(sectPr, "footer", "first", ftrRId);
          seenFirstFooter = true;
        } else if (seenFirstFooter) {
          const emptyFirst = addStoryPart("footer", null, endPage.widthPt, adjMargins);
          sectPr = withStoryReference(sectPr, "footer", "first", emptyFirst);
        }
      }
    } else if (seenDefaultFooter) {
      const emptyFtr = addStoryPart("footer", null, endPage.widthPt, adjMargins);
      sectPr = withStoryReference(sectPr, "footer", "default", emptyFtr);
      if (shf.titlePg && seenFirstFooter) {
        const emptyFirst = addStoryPart("footer", null, endPage.widthPt, adjMargins);
        sectPr = withStoryReference(sectPr, "footer", "first", emptyFirst);
      }
    }

    if (shf.titlePg) sectPr = withTitlePg(sectPr, true);
    sectionSectPrByEnd.set(endIdx, sectPr);
  }

  const pageReconstructions = pages.map((p, idx) => ({
    page: p,
    margins: pageMargins[idx]!,
    ...reconstructPageBlocks(p, pageLines[idx]!, bodyStyle.fontSizePt, sizes, idx === 0, budget, pagePics[idx]!, pageMargins[idx]!, sectionMargins[idx]!),
  }));
  const words = documentWords(pageLines);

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
    const { page, blocks, margins, floatingByBlock } = pageReconstructions[pIdx]!;

    if (page.picture) {
      const n = pIdx + 1;
      pkg.setBytes(`word/media/page${n}.jpeg`, page.picture);
      newRels.push(el("Relationship", { Id: `rIdPage${n}`, Type: REL_TYPES.image, Target: `media/page${n}.jpeg` }));
      bodyChildren.push(buildPagePicture(`rIdPage${n}`, n, page, page.pictureSize, page.pictureText));
    }

    const floatingRuns = (bi: number, extraTopPt = 0): XElement[] => {
      const attached = floatingByBlock.get(bi);
      if (!attached?.length) return [];
      return attached.map(({ pic, anchorTopPt }) => {
        const id = nextDrawingId++;
        const rId = addEmbeddedMedia(pic);
        return el("w:r", null, [
          buildDrawingXml({
            rId,
            id,
            name: `Picture ${id}`,
            widthPt: pic.width,
            heightPt: pic.height,
            anchor: { leftPt: pic.left, topPt: pic.top - anchorTopPt + extraTopPt, relativeFromV: "paragraph" },
          }),
        ]);
      });
    };

    for (let bi = 0; bi < blocks.length; bi++) {
      const blk = blocks[bi]!;
      if (blk.kind === "image") {
        let pPr: PropList = [];
        const spacing: Record<string, string> = { "w:before": String(ptToTwips(blk.spaceBeforePt)), "w:after": String(ptToTwips(blk.spaceAfterPt)) };
        if (blk.floats) {
          // The empty line keeps the height of the picture free.
          spacing["w:line"] = String(Math.max(20, ptToTwips(blk.picture.height)));
          spacing["w:lineRule"] = "exact";
        }
        pPr = setProp(pPr, el("w:spacing", spacing), PPR_ORDER);
        if (!blk.floats && blk.leftIndentPt > 0) {
          pPr = setProp(pPr, el("w:ind", { "w:left": String(ptToTwips(blk.leftIndentPt)) }), PPR_ORDER);
        }
        if (!blk.floats && blk.align !== "left") {
          pPr = setProp(pPr, el("w:jc", { "w:val": blk.align }), PPR_ORDER);
        }
        const id = nextDrawingId++;
        const rId = addEmbeddedMedia(blk.picture);
        const pChildren: XElement[] = [];
        if (pPr.length) pChildren.push(el("w:pPr", null, pPr));
        // w:spacing/@w:before renders as padding-top, so offset paragraph-relative anchors below it.
        pChildren.push(...floatingRuns(bi, blk.spaceBeforePt));
        pChildren.push(
          el("w:r", null, [
            buildDrawingXml({ rId, id, name: `Picture ${id}`, widthPt: blk.picture.width, heightPt: blk.picture.height, ...(blk.floats ? { anchor: { leftPt: blk.picture.left, topPt: blk.spaceBeforePt, relativeFromV: "paragraph" } } : {}) }),
          ]),
        );
        bodyChildren.push(el("w:p", null, pChildren));
        continue;
      }

      if (blk.kind === "table") {
        // Floating pictures belonging to a table are anchored in a paragraph just before it.
        // It is as low as Word allows, 1 pt, so that the table stays in its place.
        const floats = floatingRuns(bi, 1);
        if (floats.length) {
          const spacing = el("w:spacing", { "w:before": "0", "w:after": "0", "w:line": "20", "w:lineRule": "exact" });
          bodyChildren.push(el("w:p", null, [el("w:pPr", null, [spacing]), ...floats]));
        }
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
            const cellRuns = cellLines.length ? mergeParagraphRuns(cellLines, words) : [];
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
      if (!useList && (blk.leftIndentPt > 0 || blk.firstLinePt !== 0)) {
        const indAttrs: Record<string, string> = {};
        if (blk.leftIndentPt > 0) indAttrs["w:left"] = String(ptToTwips(blk.leftIndentPt));
        if (blk.firstLinePt > 0) indAttrs["w:firstLine"] = String(ptToTwips(blk.firstLinePt));
        if (blk.firstLinePt < 0) indAttrs["w:hanging"] = String(ptToTwips(-blk.firstLinePt));
        pPr = setProp(pPr, el("w:ind", indAttrs), PPR_ORDER);
      }
      if (blk.align !== "left") {
        pPr = setProp(pPr, el("w:jc", { "w:val": blk.align }), PPR_ORDER);
      }

      const isHeading = isHeadingStyle(styleId);
      const runs = mergeParagraphRuns(blk.lines, words, useList ? blk.stripPrefixLen : undefined);
      const pContent = buildParagraphChildren(runs, { font: bodyStyle.font, fontSizePt: bodyStyle.fontSizePt, isHeading }, addExternalLink);
      const pChildren: XElement[] = [];
      if (pPr.length) pChildren.push(el("w:pPr", null, pPr));
      pChildren.push(...floatingRuns(bi, styleId === "Normal" ? blk.spaceBeforePt : styleSpaceBefore(styleId)));
      pChildren.push(...pContent);
      bodyChildren.push(el("w:p", null, pChildren));
    }

    // The last section's properties follow at the end of the body.
    if (pIdx < pages.length - 1 && endsSection(pIdx)) {
      const sectPr = sectionSectPrByEnd.get(pIdx) ?? buildSectionPr(page.widthPt, page.heightPt, margins);
      const lastBlock = blocks.length > 0 || page.picture ? bodyChildren[bodyChildren.length - 1] : undefined;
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
  const lastIdx = pageReconstructions.length - 1;
  const lastRec = pageReconstructions[lastIdx]!;
  bodyChildren.push(sectionSectPrByEnd.get(lastIdx) ?? buildSectionPr(lastRec.page.widthPt, lastRec.page.heightPt, lastRec.margins));

  body.c = bodyChildren;
  pkg.setText("word/document.xml", serializeXml(docParsed));
  if (stylesModified) pkg.setText("word/styles.xml", serializeXml(stylesParsed));
  if (lists || bulletNumId !== null) pkg.setText("word/numbering.xml", serializeXml(numParsed));
  if (newRels.length) {
    relsParsed.root.c = [...(relsParsed.root.c ?? []), ...newRels];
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
 * and section page sizes. Scanned pages become pictures, or text with OCR (`ocr`).
 */
export async function pdfToDocx(pdf: Uint8Array, opts: PdfImportOptions = {}): Promise<PdfImportResult> {
  return pdfToDocxWithLimits(pdf, opts, MAX_SCAN_BYTES);
}

/** Internal entry point allowing tests to pass a custom total picture byte limit. */
export async function pdfToDocxWithLimits(
  pdf: Uint8Array,
  opts: PdfImportOptions = {},
  maxScanBytes = MAX_SCAN_BYTES,
): Promise<PdfImportResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  validatePdfBytes(pdf, maxBytes);

  const pdftohtmlPath = opts.pdftohtmlPath ?? "pdftohtml";
  const pdftoppmPath = opts.pdftoppmPath ?? "pdftoppm";
  const pdfimagesPath = opts.pdfimagesPath ?? "pdfimages";
  const ocrMode = opts.ocr ?? "off";
  const rawDpi = opts.ocrDpi ?? 200;
  const ocrDpi = Number.isFinite(rawDpi) ? Math.max(72, Math.min(600, Math.round(rawDpi))) : 200;
  const ocrMinChars = opts.ocrMinChars ?? 20;
  const rawMaxPages = opts.maxScannedPages ?? DEFAULT_MAX_SCANNED_PAGES;
  const maxScannedPages = Number.isFinite(rawMaxPages) ? Math.max(0, Math.floor(rawMaxPages)) : DEFAULT_MAX_SCANNED_PAGES;
  const rawMaxEmbedded = opts.maxEmbeddedImages ?? DEFAULT_MAX_EMBEDDED_IMAGES;
  const maxEmbeddedImages = Number.isFinite(rawMaxEmbedded) ? Math.max(0, Math.floor(rawMaxEmbedded)) : DEFAULT_MAX_EMBEDDED_IMAGES;

  const dir = await mkdtemp(join(tmpdir(), "essman-pdfin-"));
  try {
    const pdfPath = join(dir, "input.pdf");
    await writeFile(pdfPath, pdf);

    const { stdout: xml } = await execFileAsync(
      pdftohtmlPath,
      ["-xml", "-stdout", "-i", "-noframes", "-q", "-zoom", "1", "-noroundcoord", "-fontfullname", "--", pdfPath],
      { encoding: "utf8", timeout, maxBuffer: MAX_BUFFER },
    );

    const pages = parsePdftohtmlXml(xml, opts.maxTextPieces);
    const warnings: string[] = [];
    const ocrPages: number[] = [];

    const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n").slice(0, 2).join(" ").slice(0, 300);
    const chars = (p: ExtractedPage) => p.spans.reduce((n, s) => n + spanText(s).replace(/\s+/g, "").length, 0);

    let imageEntries: ImageListEntry[] = [];
    let covered = new Set<number>();
    try {
      const { stdout } = await execFileAsync(pdfimagesPath, ["-list", "--", pdfPath], { encoding: "utf8", timeout, maxBuffer: MAX_BUFFER / 4 });
      imageEntries = parseImageList(stdout);
      covered = parseImagePages(imageEntries, pages);
    } catch (e) {
      warnings.push(`The pages were not checked for scans, and embedded pictures on all pages were left out: ${reasonOf(e)}`);
    }
    const entriesByPage = new Map<number, ImageListEntry[]>();
    for (const e of imageEntries) {
      let arr = entriesByPage.get(e.page);
      if (!arr) {
        arr = [];
        entriesByPage.set(e.page, arr);
      }
      arr.push(e);
    }
    // Decided before OCR replaces the text.
    const littleText = pages.filter((p) => chars(p) < Math.max(ocrMinChars, STAMP_CHARS));
    const scans = new Set(littleText.filter((p) => covered.has(p.number)));
    const unreadable = pages.filter((p) => scans.has(p) || chars(p) < ocrMinChars);

    // One page can take its whole timeout, so all of them together have a limit too.
    const stopwatch = () => {
      let left = timeout > 0 ? RENDER_TIMEOUTS * timeout : Infinity;
      return {
        over: () => left <= 0,
        leftMs: () => left,
        run: async <T>(render: () => Promise<T>): Promise<T> => {
          const start = performance.now();
          try {
            return await render();
          } finally {
            left -= performance.now() - start;
          }
        },
      };
    };
    const ocrTime = stopwatch();
    const pictureTime = stopwatch();
    const embeddedTime = stopwatch();
    const embeddedRunTimeout = () => {
      if (!(timeout > 0)) return 0;
      return Math.max(1, Math.min(timeout, Math.ceil(embeddedTime.leftMs())));
    };
    /** Page numbers such as "2, 5-9". */
    const named = (list: ExtractedPage[]) => {
      const ranges: [number, number][] = [];
      for (const { number } of list) {
        const last = ranges.at(-1);
        if (last && last[1] === number - 1) last[1] = number;
        else ranges.push([number, number]);
      }
      return `${ranges.slice(0, 50).map(([from, to]) => (from === to ? from : `${from}-${to}`)).join(", ")}${ranges.length > 50 ? ", ..." : ""}`;
    };
    const namedNums = (nums: Iterable<number>) => {
      const sorted = [...new Set(nums)].sort((a, b) => a - b);
      const ranges: [number, number][] = [];
      for (const number of sorted) {
        const last = ranges.at(-1);
        if (last && last[1] === number - 1) last[1] = number;
        else ranges.push([number, number]);
      }
      return `${ranges.slice(0, 50).map(([from, to]) => (from === to ? from : `${from}-${to}`)).join(", ")}${ranges.length > 50 ? ", ..." : ""}`;
    };

    // 1. OCR, if the caller asked for it.
    const read = new Set<ExtractedPage>();
    const targets = ocrMode === "always" ? pages : ocrMode === "auto" ? unreadable : [];
    let provider = opts.ocrProvider;
    if (targets.length && !provider) {
      const tessBin = opts.tesseractPath ?? "tesseract";
      if (await hasBinary(tessBin, "--version")) {
        provider = tesseractOcr({ tesseractPath: tessBin, lang: opts.ocrLang ?? "eng", timeoutMs: timeout });
      } else if (ocrMode === "always") {
        throw new Error(`OCR requested ("always") but no ocrProvider was supplied and "${tessBin}" was not found.`);
      } else {
        warnings.push(`Skipped OCR on ${targets.length} page(s) without text: no ocrProvider supplied and "${tessBin}" is not installed.`);
      }
    }
    if (provider) {
      if (targets.length > maxScannedPages) {
        warnings.push(`Skipped OCR on ${targets.length - maxScannedPages} page(s): only the first ${maxScannedPages} are read (maxScannedPages).`);
      }
      for (const page of targets.slice(0, maxScannedPages)) {
        if (ocrTime.over()) {
          warnings.push(`Skipped OCR on page(s) ${named(targets.slice(targets.indexOf(page), maxScannedPages))}: rendering the pages takes too long (timeoutMs).`);
          break;
        }
        try {
          const dpi = dpiFor(page, ocrDpi, MAX_OCR_PIXELS);
          const { image, ...size } = await ocrTime.run(() => rasterizePage(pdfPath, page, dpi, "png", pdftoppmPath, timeout));
          const info: OcrPageInfo = { page: page.number, ...size, dpi };
          const spans = ocrResultToSpans(await provider(new Uint8Array(image), info), info);
          if (spans.some((s) => spanText(s).trim())) {
            read.add(page);
            Object.assign(page, size, { spans });
          } else if (chars(page)) {
            warnings.push(`OCR found no text on page ${page.number}; its own text was kept.`);
          }
          ocrPages.push(page.number);
        } catch (e) {
          if (ocrMode === "always") throw new Error(`OCR failed on page ${page.number}: ${reasonOf(e)}`, { cause: e });
          // One unreadable scan must not cost the pages that could be read.
          warnings.push(`OCR failed on page ${page.number}: ${reasonOf(e)}`);
        }
      }
    }

    // 2. What is still without text is shown as it is: scans, and pages with
    // nothing but drawings, such as text turned into outlines. Decide this
    // before extracting embedded pictures so whole-page pictures stay unchanged.
    const picturePages: number[] = [];
    const unread = littleText.filter((p) => !read.has(p));
    const known = unread.filter((p) => scans.has(p));
    let bytes = 0;
    const show = async (page: ExtractedPage) => {
      const own = chars(page) > 0;
      try {
        const { image, ...size } = await pictureTime.run(() => rasterizePage(pdfPath, page, dpiFor(page, SCAN_DPI, MAX_SCAN_PIXELS), "jpeg", pdftoppmPath, timeout));
        Object.assign(page, size, { picture: new Uint8Array(image) });
        bytes += image.length;
        picturePages.push(page.number);
        if (own) warnings.push(`Page ${page.number} is shown as a picture; its text cannot be edited.`);
      } catch (e) {
        warnings.push(`Page ${page.number} could not be shown as a picture: ${reasonOf(e)}`);
      }
    };
    const full = () => picturePages.length >= maxScannedPages || bytes > maxScanBytes || pictureTime.over();
    // Scans come first: they are known to need it.
    for (const [i, page] of known.entries()) {
      if (full()) {
        warnings.push(`Left out scanned page(s) ${named(known.slice(i))}: too many, too large or too slow to render (maxScannedPages, timeoutMs).`);
        break;
      }
      await show(page);
    }
    const others = unread.filter((p) => !scans.has(p));
    let leftOut: ExtractedPage[] = [];
    for (const [i, page] of others.entries()) {
      if (known.length + i >= maxScannedPages || full()) {
        warnings.push(`Did not look for drawings on page(s) ${named(others.slice(i))}, which have little text (maxScannedPages, timeoutMs).`);
        break;
      }
      try {
        const drawn = await pictureTime.run(() => drawnPart(pdfPath, page, pdftoppmPath, timeout));
        if (!drawn) continue; // blank, or only its text
        // A page with text of its own stays editable: what is drawn may be the lines of a table.
        if (!chars(page) || (chars(page) < ocrMinChars && drawn >= DRAWN_PAGE)) await show(page);
        else leftOut.push(page);
      } catch (e) {
        warnings.push(`Page ${page.number} was not checked for drawings: ${reasonOf(e)}`);
      }
    }
    const picturePageSet = new Set(picturePages);

    // 3. Extract embedded pictures on pages that keep their text (skipping
    // whole-page pictures, scans and OCR pages). Pages at least half covered by
    // pictures are checked in step 5 below (left out only if most text lies on them).
    const embeddedCandidates = pages.filter((p) => {
      // A scan that was left out has its own warning.
      if (picturePageSet.has(p.number) || scans.has(p) || read.has(p)) return false;
      const list = entriesByPage.get(p.number);
      return Boolean(list?.some((e) => e.type === "image" || e.type === "stencil"));
    });

    const embeddedWarnings = new Map<string, { pages: Set<number>; message: (pages: string) => string }>();
    const warnEmbedded = (key: string, pageNum: number, message: (pages: string) => string) => {
      let entry = embeddedWarnings.get(key);
      if (!entry) {
        entry = { pages: new Set(), message };
        embeddedWarnings.set(key, entry);
      }
      entry.pages.add(pageNum);
    };

    const warnTime = (pageNum: number) =>
      warnEmbedded("time", pageNum, (p) => `Left out embedded picture(s) on page(s) ${p}: rendering took too long (timeoutMs).`);
    const warnPixels = (pageNum: number) =>
      warnEmbedded("pixels", pageNum, (p) => `Left out embedded picture(s) on page(s) ${p}: too many pixels (max ${MAX_EMBEDDED_PIXELS_PER_PAGE} per page).`);
    const warnFailure = (pageNum: number, e: unknown) => {
      const { killed, code, stderr } = e as { killed?: boolean; code?: unknown; stderr?: unknown };
      // Stopped by the time limit; what it wrote before that is not the reason.
      if (killed && code == null) return warnTime(pageNum);
      // Without the command, whose temporary paths differ from page to page.
      const reason = reasonOf(String(stderr ?? "").trim() || e);
      warnEmbedded("error", pageNum, (p) => `Could not extract embedded picture(s) on page(s) ${p}: ${reason}`);
    };

    const prepareTextBoxes = (page: ExtractedPage): { boxes: TextBox[]; maxBottom: number[] } => {
      const boxes: TextBox[] = [];
      for (const s of page.spans) {
        const count = spanText(s).replace(/\s+/g, "").length;
        if (count > 0) boxes.push({ left: s.left, top: s.top, width: s.width, height: s.height, bottom: s.top + s.height, chars: count });
      }
      boxes.sort((a, b) => a.top - b.top);
      const maxBottom: number[] = new Array(boxes.length);
      let mb = -Infinity;
      for (let k = 0; k < boxes.length; k++) {
        mb = Math.max(mb, boxes[k]!.bottom);
        maxBottom[k] = mb;
      }
      return { boxes, maxBottom };
    };

    const overlapsAnyText = (prepared: { boxes: TextBox[]; maxBottom: number[] }, rect: Rect): boolean => {
      const { boxes, maxBottom } = prepared;
      if (!boxes.length) return false;
      const topLimit = rect.top + 1;
      const bottomLimit = rect.top + rect.height - 1;
      // Binary search for first index where maxBottom[i] > topLimit.
      let lo = 0;
      let hi = boxes.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (maxBottom[mid]! > topLimit) hi = mid;
        else lo = mid + 1;
      }
      for (let k = lo; k < boxes.length; k++) {
        const tb = boxes[k]!;
        if (tb.top >= bottomLimit) break;
        if (boxesOverlap(rect, tb, 1)) return true;
      }
      return false;
    };

    const renderBoxIfClear = async (
      page: ExtractedPage,
      preparedText: { boxes: TextBox[]; maxBottom: number[] },
      rect: Rect,
      targetDpi: number,
    ): Promise<{ png: Buffer; rect: Rect } | null> => {
      if (overlapsAnyText(preparedText, rect)) {
        warnEmbedded("text-overlap", page.number, (p) => `Left out picture(s) on page(s) ${p}: text overlaps a picture that has to be rendered with the page (rotated, mirrored, a stencil, or in a colour space such as CMYK).`);
        return null;
      }
      return await embeddedTime.run(() => rasterizeBox(pdfPath, page, rect, targetDpi, pdftoppmPath, embeddedRunTimeout()));
    };
    const insideAndVisible = (page: ExtractedPage, rect: Rect) =>
      rect.width >= 1 &&
      rect.height >= 1 &&
      rect.left + rect.width > 0 &&
      rect.left < page.widthPt &&
      rect.top + rect.height > 0 &&
      rect.top < page.heightPt;
    const fileIndex = (name: string) => {
      const m = /-(\d+)\.[^.]+$/.exec(name);
      return m ? Number(m[1]) : -1;
    };

    let keptEmbedded = 0;
    const keptData = new Map<string, Uint8Array>();
    for (let ci = 0; ci < embeddedCandidates.length; ci++) {
      const page = embeddedCandidates[ci]!;
      if (embeddedTime.over()) {
        for (let k = ci; k < embeddedCandidates.length; k++) {
          warnTime(embeddedCandidates[k]!.number);
        }
        break;
      }
      if (bytes >= maxScanBytes) {
        for (let k = ci; k < embeddedCandidates.length; k++) {
          warnEmbedded("bytes", embeddedCandidates[k]!.number, (p) => `Left out embedded picture(s) on page(s) ${p}: total picture bytes exceed limit.`);
        }
        break;
      }
      const allEntries = (entriesByPage.get(page.number) ?? []).slice().sort((a, b) => a.num - b.num);
      const visibleEntries = allEntries.filter((e) => e.type === "image" || e.type === "stencil");
      // Check maxEmbeddedImages from the list BEFORE running any program for this page.
      if (visibleEntries.length > maxEmbeddedImages - keptEmbedded) {
        warnEmbedded("limit", page.number, (p) => `Left out embedded picture(s) on page(s) ${p}: reached maxEmbeddedImages (${maxEmbeddedImages}).`);
        continue;
      }
      const totalPixels = allEntries.reduce((sum, e) => sum + e.width * e.height, 0);
      if (!Number.isFinite(totalPixels) || totalPixels > MAX_EMBEDDED_PIXELS_PER_PAGE) {
        warnPixels(page.number);
        continue;
      }
      const isMaskedAt = (idx: number) =>
        allEntries[idx + 1]?.type === "smask" || allEntries[idx + 1]?.type === "mask";
      const hasJpegWithMask = allEntries.some((e, idx) => e.type === "image" && e.enc === "jpeg" && isMaskedAt(idx));
      const hasPlainJpeg = allEntries.some((e, idx) => e.type === "image" && e.enc === "jpeg" && !isMaskedAt(idx));

      const pageDir = await mkdtemp(join(dir, "img-"));
      try {
        const n = String(page.number);
        const xmlPrefix = join(pageDir, "doc");
        await embeddedTime.run(() =>
          execFileAsync(
            pdftohtmlPath,
            ["-xml", "-noframes", "-q", "-zoom", "1", "-noroundcoord", "-f", n, "-l", n, "--", pdfPath, xmlPrefix],
            { encoding: "utf8", timeout: embeddedRunTimeout(), maxBuffer: MAX_BUFFER },
          ),
        );
        const pageXml = await readFile(`${xmlPrefix}.xml`, "utf8");
        const boxes: RawImageBox[] = parsePdftohtmlImages(pageXml, findTagEnd, parseTagAttrs);
        if (!boxes.length) {
          warnEmbedded("no-boxes", page.number, (p) => `Left out embedded picture(s) on page(s) ${p}: pdftohtml reported no picture boxes.`);
          continue;
        }

        const preparedText = prepareTextBoxes(page);
        // Step 5: a page at least half covered by pictures stays as today if most
        // of its text (by characters) lies on those pictures.
        if (covered.has(page.number)) {
          const picRects = boxes.map(normalizeBox);
          if (textShareOnPictures(preparedText.boxes, picRects, page.widthPt, page.heightPt) > 0.5) {
            warnEmbedded("behind-text", page.number, (p) => `Left out the picture behind the text of page(s) ${p}.`);
            continue;
          }
        }

        if (embeddedTime.over()) {
          warnTime(page.number);
          continue;
        }

        // Extract pixels with pdfimages. If the page has both plain JPEGs and
        // masked JPEGs, run both ways and pick each picture from the right one.
        let rawFiles: string[] = [];
        let jpgFiles: string[] = [];
        const needRaw = hasJpegWithMask;
        const needJpg = !hasJpegWithMask || hasPlainJpeg;
        if (needRaw) {
          const rawPrefix = join(pageDir, "r");
          await embeddedTime.run(() =>
            execFileAsync(
              pdfimagesPath,
              ["-p", "-f", n, "-l", n, "--", pdfPath, rawPrefix],
              { timeout: embeddedRunTimeout(), maxBuffer: MAX_BUFFER },
            ),
          );
          rawFiles = (await readdir(pageDir))
            .filter((f) => f.startsWith("r-"))
            .sort((a, b) => fileIndex(a) - fileIndex(b));
        }
        if (needJpg) {
          if (embeddedTime.over()) {
            warnTime(page.number);
            continue;
          }
          const jpgPrefix = join(pageDir, "j");
          await embeddedTime.run(() =>
            execFileAsync(
              pdfimagesPath,
              ["-j", "-p", "-f", n, "-l", n, "--", pdfPath, jpgPrefix],
              { timeout: embeddedRunTimeout(), maxBuffer: MAX_BUFFER },
            ),
          );
          jpgFiles = (await readdir(pageDir))
            .filter((f) => f.startsWith("j-"))
            .sort((a, b) => fileIndex(a) - fileIndex(b));
        }

        const extracted: EmbeddedPicture[] = [];
        /** Keeps a picture; false if a limit leaves out the rest of the page. */
        const pushPic = (rect: Rect, data: Uint8Array, format: "png" | "jpeg"): boolean => {
          const hash = createHash("sha256").update(data).digest("hex");
          // The same picture on many pages is stored, and counted, once.
          const known = keptData.get(hash);
          if (!known) {
            if (bytes + data.length > maxScanBytes) {
              warnEmbedded("bytes", page.number, (p) => `Left out embedded picture(s) on page(s) ${p}: total picture bytes exceed limit.`);
              return false;
            }
            bytes += data.length;
            keptData.set(hash, data);
          }
          keptEmbedded++;
          extracted.push({ top: rect.top, left: rect.left, width: rect.width, height: rect.height, data: known ?? data, format });
          page.pictures = extracted;
          return true;
        };
        const renderPic = async (rect: Rect, entry?: ImageListEntry): Promise<boolean> => {
          const rendered = await renderBoxIfClear(page, preparedText, rect, Math.max(150, entry?.xPpi ?? 0, entry?.yPpi ?? 0));
          return !rendered || pushPic(rendered.rect, new Uint8Array(rendered.png), "png");
        };
        const takePic = async (rect: Rect, entry: ImageListEntry, mainFile: string, maskFile?: string): Promise<boolean> => {
          const raw = await readFile(mainFile);
          if (mainFile.toLowerCase().endsWith(".jpg")) {
            const info = jpegInfo(raw);
            // The list gives the size that the PDF declares; whoever opens the document decodes the JPEG's own.
            if (info.width * info.height > MAX_EMBEDDED_PIXELS_PER_PAGE) {
              warnPixels(page.number);
              return true;
            }
            // In other colour spaces (CMYK, a spot colour) the same bytes would show other colours.
            const plain =
              (info.components === 1 && (entry.color === "gray" || entry.color === "icc")) ||
              (info.components === 3 && (entry.color === "rgb" || entry.color === "icc"));
            if (maskFile || !plain || info.width !== entry.width || info.height !== entry.height) return renderPic(rect, entry);
            return pushPic(rect, new Uint8Array(uprightJpeg(raw)), "jpeg");
          }
          const png = await embeddedTime.run(async () => {
            const decoded = decodePnm(raw);
            if (!decoded) {
              warnEmbedded("decode-image", page.number, (p) => `Left out embedded picture(s) on page(s) ${p}: could not decode image pixels.`);
              return null;
            }
            if (!maskFile) return encodePng(decoded.width, decoded.height, grayToRgb(decoded), 2);
            const mask = decodePnm(await readFile(maskFile));
            if (!mask) {
              warnEmbedded("decode-mask", page.number, (p) => `Left out embedded picture(s) on page(s) ${p}: could not decode soft mask.`);
              return null;
            }
            const merged = mergeWithMask(decoded, mask);
            return encodePng(merged.width, merged.height, merged.rgba, 6);
          });
          return !png || pushPic(rect, new Uint8Array(png), "png");
        };

        const primaryFiles = needJpg ? jpgFiles : rawFiles;
        const countsMatch =
          boxes.length === visibleEntries.length &&
          (!needJpg || jpgFiles.length === allEntries.length) &&
          (!needRaw || rawFiles.length === allEntries.length);
        // Where in the list, and so among the files, each box has its picture; a mask follows its picture.
        const visibleAt = allEntries.flatMap((e, k) => (e.type === "image" || e.type === "stencil" ? [k] : []));

        for (const [bi, box] of boxes.entries()) {
          if (embeddedTime.over()) {
            warnTime(page.number);
            break;
          }
          const rect = normalizeBox(box);
          if (!insideAndVisible(page, rect)) continue;
          if (keptEmbedded >= maxEmbeddedImages) {
            warnEmbedded("limit", page.number, (p) => `Left out embedded picture(s) on page(s) ${p}: reached maxEmbeddedImages (${maxEmbeddedImages}).`);
            break;
          }
          try {
            // If the counts differ, a box cannot be matched to its file.
            const at = countsMatch ? visibleAt[bi]! : -1;
            const entry = allEntries[at];
            let more: boolean;
            if (!entry || pictureNeedsRender(box, entry)) {
              more = await renderPic(rect, entry);
            } else {
              const files = isMaskedAt(at) && needRaw ? rawFiles : primaryFiles;
              more = await takePic(rect, entry, join(pageDir, files[at]!), isMaskedAt(at) ? join(pageDir, files[at + 1]!) : undefined);
            }
            if (!more) break;
          } catch (e) {
            // One picture that fails must not cost the others.
            warnFailure(page.number, e);
          }
        }
      } catch (e) {
        warnFailure(page.number, e);
      } finally {
        await rm(pageDir, { recursive: true, force: true });
      }
    }

    for (const entry of embeddedWarnings.values()) {
      warnings.push(entry.message(namedNums(entry.pages)));
    }

    // Re-check pages in `leftOut` that gained embedded pictures: drop those
    // whose only non-text pixels were the pictures we just kept.
    if (leftOut.length) {
      const stillLeftOut: ExtractedPage[] = [];
      for (const page of leftOut) {
        // Without time to look again, the warning stays.
        if (!page.pictures?.length || pictureTime.over()) {
          stillLeftOut.push(page);
          continue;
        }
        try {
          const drawn = await pictureTime.run(() => drawnPart(pdfPath, page, pdftoppmPath, timeout));
          if (drawn) stillLeftOut.push(page);
        } catch {
          stillLeftOut.push(page);
        }
      }
      leftOut = stillLeftOut;
    }

    picturePages.sort((a, b) => a - b);
    if (leftOut.length) warnings.push(`Page(s) ${named(leftOut)} have little text; if there are drawings on them, those were left out.`);

    const pkg = reconstructDocxFromPages(pages, opts.maxTextPieces);
    return { docx: pkg.toZip(), pages: pages.length, ocrPages, picturePages, warnings };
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
  return { ...doc, pages: result.pages, ocrPages: result.ocrPages, picturePages: result.picturePages, warnings: result.warnings };
}

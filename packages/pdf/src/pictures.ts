/**
 * Internal helpers for extracting embedded pictures from PDFs via Poppler
 * (`pdfimages -list`, `pdftohtml -xml`, `pdfimages -j -p`, `pdftoppm`),
 * decoding PNM/mask outputs, and encoding PNGs without extra dependencies.
 */
import { promisify } from "node:util";
import { crc32, deflate } from "node:zlib";

const deflateAsync = promisify(deflate) as (data: Buffer, opts: { level: number }) => Promise<Buffer>;

export interface ImageListEntry {
  page: number;
  num: number;
  type: "image" | "stencil" | "mask" | "smask";
  width: number;
  height: number;
  color: string;
  comp: number;
  bpc: number;
  enc: string;
  xPpi: number;
  yPpi: number;
}

export interface RawImageBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface DecodedImage {
  width: number;
  height: number;
  channels: 1 | 3;
  data: Uint8Array;
}

/** Parse rows of `pdfimages -list` output once, validating every number. */
export function parseImageList(list: string): ImageListEntry[] {
  const entries: ImageListEntry[] = [];
  for (const line of list.split(/\r?\n/)) {
    // page num type width height color comp bpc enc interp object ID x-ppi y-ppi size ratio
    const cols = line.trim().split(/\s+/);
    if (cols.length < 14) continue;
    const type = cols[2];
    if (type !== "image" && type !== "stencil" && type !== "mask" && type !== "smask") continue;
    const page = Number(cols[0]);
    const num = Number(cols[1]);
    const width = Number(cols[3]);
    const height = Number(cols[4]);
    const comp = Number(cols[6]);
    const bpc = Number(cols[7]);
    const xPpi = Number(cols.at(-4));
    const yPpi = Number(cols.at(-3));
    if (
      !Number.isFinite(page) || page < 1 ||
      !Number.isFinite(num) || num < 0 ||
      !Number.isFinite(width) || width < 1 ||
      !Number.isFinite(height) || height < 1
    ) continue;
    entries.push({
      page,
      num,
      type,
      width,
      height,
      color: cols[5] ?? "",
      comp: Number.isFinite(comp) ? comp : 0,
      bpc: Number.isFinite(bpc) ? bpc : 8,
      enc: cols[8] ?? "",
      xPpi: Number.isFinite(xPpi) ? xPpi : 0,
      yPpi: Number.isFinite(yPpi) ? yPpi : 0,
    });
  }
  return entries;
}

/** Parse `<image .../>` boxes from `pdftohtml -xml` output (linear scan, ignores `src`). */
export function parsePdftohtmlImages(
  xml: string,
  findTagEnd: (s: string, start: number) => number,
  parseTagAttrs: (raw: string) => Record<string, string>,
): RawImageBox[] {
  const boxes: RawImageBox[] = [];
  let cursor = 0;
  while (true) {
    const open = xml.indexOf("<image ", cursor);
    if (open === -1) break;
    const end = findTagEnd(xml, open + 7);
    if (end === -1) break;
    const selfClosing = xml[end - 1] === "/";
    const attrs = parseTagAttrs(xml.slice(open + 7, selfClosing ? end - 1 : end));
    cursor = end + 1;
    const top = parseFloat(attrs.top ?? "");
    const left = parseFloat(attrs.left ?? "");
    const width = parseFloat(attrs.width ?? "");
    const height = parseFloat(attrs.height ?? "");
    if (!Number.isFinite(top) || !Number.isFinite(left) || !Number.isFinite(width) || !Number.isFinite(height)) {
      continue;
    }
    boxes.push({ top, left, width, height });
  }
  return boxes;
}

/**
 * The segments of a JPEG before its first scan: the marker, and where its
 * length field is and how long it is. Read as decoders do, with fill bytes and
 * markers without a length, or a crafted file could hide its real frame header.
 * Stops at anything else.
 */
function* jpegSegments(b: Buffer): Generator<{ marker: number; at: number; length: number }> {
  if (b[0] !== 0xff || b[1] !== 0xd8) return;
  for (let i = 2; i + 4 <= b.length && b[i] === 0xff; ) {
    const marker = b[i + 1]!;
    if (marker === 0xff) i += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) i += 2;
    else {
      const length = b.readUInt16BE(i + 2);
      if (marker < 0xc0 || marker === 0xd8 || marker === 0xd9 || marker === 0xda || length < 2) return;
      yield { marker, at: i + 2, length };
      i += 2 + length;
    }
  }
}

/** Read dimensions and component count from a JPEG SOF0/SOF1/SOF2 frame header. */
export function jpegInfo(b: Buffer): { width: number; height: number; components: number } {
  for (const { marker, at } of jpegSegments(b)) {
    if (marker >= 0xc0 && marker <= 0xc2 && at + 8 <= b.length) {
      return { height: b.readUInt16BE(at + 3), width: b.readUInt16BE(at + 5), components: b[at + 7]! };
    }
  }
  return { width: 0, height: 0, components: 0 };
}

export function jpegSize(b: Buffer): { width: number; height: number } {
  const { width, height } = jpegInfo(b);
  return { width, height };
}

/**
 * The JPEG with its EXIF orientation set to upright, and otherwise unchanged:
 * a PDF viewer ignores that tag, but a browser would turn the picture.
 */
export function uprightJpeg(b: Buffer): Buffer {
  let out = b;
  for (const { marker, at: from, length } of jpegSegments(b)) {
    if (marker !== 0xe1 || b.toString("latin1", from + 2, from + 8) !== "Exif\0\0") continue;
    const start = from + 8;
    const end = Math.min(b.length, from + length);
    if (end - start < 8) continue;
    const little = b.toString("latin1", start, start + 2) === "II";
    const u16 = (at: number) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at));
    const ifd = start + (little ? b.readUInt32LE(start + 4) : b.readUInt32BE(start + 4));
    if (ifd + 2 > end) continue;
    const count = u16(ifd);
    for (let k = 0, at = ifd + 2; k < count && at + 12 <= end; k++, at += 12) {
      if (u16(at) !== 0x0112 || u16(at + 8) === 1) continue;
      if (out === b) out = Buffer.from(b);
      if (little) out.writeUInt16LE(1, at + 8);
      else out.writeUInt16BE(1, at + 8);
    }
  }
  return out;
}

export const pnmHeader = (b: Buffer) => /^P[56]\s+(\d+)\s+(\d+)\s+255\s/.exec(b.toString("latin1", 0, 64));

/** The size of a PGM (gray) or PPM (colour) image. */
export function pnmSize(b: Buffer): { width: number; height: number } {
  const m = pnmHeader(b);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 0, height: 0 };
}

/** Parse a binary PNM (P4 bitmap, P5 gray, P6 RGB) header, skipping any `#` comments. */
function parseAnyPnmHeader(b: Buffer): { magic: "P4" | "P5" | "P6"; width: number; height: number; maxval: number; offset: number } | null {
  let i = 0;
  const limit = Math.min(b.length, 4096);
  const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;
  const nextToken = (): string | null => {
    while (i < limit) {
      if (isWs(b[i]!)) { i++; continue; }
      if (b[i] === 35) { // '#' comment to end of line
        while (i < limit && b[i] !== 10 && b[i] !== 13) i++;
        continue;
      }
      break;
    }
    if (i >= limit) return null;
    const start = i;
    while (i < limit && !isWs(b[i]!) && b[i] !== 35) i++;
    return b.toString("latin1", start, i);
  };
  const magic = nextToken();
  if (magic !== "P4" && magic !== "P5" && magic !== "P6") return null;
  const wTok = nextToken();
  const hTok = nextToken();
  if (!wTok || !hTok) return null;
  const width = Number(wTok);
  const height = Number(hTok);
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) return null;
  let maxval = 1;
  if (magic !== "P4") {
    const mTok = nextToken();
    if (!mTok) return null;
    maxval = Number(mTok);
    if (!Number.isInteger(maxval) || maxval < 1 || maxval > 65535) return null;
  }
  if (i >= b.length || !isWs(b[i]!)) return null;
  return { magic, width, height, maxval, offset: i + 1 };
}

/** Decode a P4 (PBM), P5 (PGM), or P6 (PPM) buffer into 8-bit 1-channel or 3-channel pixels. */
export function decodePnm(b: Buffer): DecodedImage | null {
  const hdr = parseAnyPnmHeader(b);
  if (!hdr) return null;
  const { magic, width, height, maxval, offset } = hdr;
  const pxCount = width * height;
  if (magic === "P4") {
    const rowBytes = Math.ceil(width / 8);
    if (b.length - offset < rowBytes * height) return null;
    const data = new Uint8Array(pxCount);
    for (let y = 0; y < height; y++) {
      const rowStart = offset + y * rowBytes;
      for (let x = 0; x < width; x++) {
        const bit = (b[rowStart + (x >> 3)]! >> (7 - (x & 7))) & 1;
        // In PBM, 1 is black (0) and 0 is white (255).
        data[y * width + x] = bit ? 0 : 255;
      }
    }
    return { width, height, channels: 1, data };
  }
  const channels: 1 | 3 = magic === "P6" ? 3 : 1;
  const bytesPerSample = maxval > 255 ? 2 : 1;
  const needed = pxCount * channels * bytesPerSample;
  if (b.length - offset < needed) return null;
  if (maxval === 255) {
    return { width, height, channels, data: b.subarray(offset, offset + needed) };
  }
  const data = new Uint8Array(pxCount * channels);
  const scale = 255 / maxval;
  if (bytesPerSample === 1) {
    for (let k = 0; k < data.length; k++) data[k] = Math.round(b[offset + k]! * scale);
  } else {
    for (let k = 0; k < data.length; k++) data[k] = Math.round(b.readUInt16BE(offset + k * 2) * scale);
  }
  return { width, height, channels, data };
}

/**
 * Combine an RGB or grayscale image with a grayscale/bitmap soft mask into RGBA
 * pixels, at the larger of the two sizes: a signature is often one coloured
 * pixel with its shape in the mask.
 */
export function mergeWithMask(img: DecodedImage, mask: DecodedImage): { width: number; height: number; rgba: Uint8Array } {
  let width = Math.max(img.width, mask.width);
  let height = Math.max(img.height, mask.height);
  const [imgArea, maskArea] = [img.width * img.height, mask.width * mask.height];
  // A wide image with a tall mask must not multiply into more pixels than were checked.
  if (width * height > imgArea + maskArea) ({ width, height } = imgArea >= maskArea ? img : mask);
  const rgba = new Uint8Array(width * height * 4);
  const g = img.channels === 3 ? 1 : 0;
  for (let y = 0; y < height; y++) {
    const imgRow = Math.floor((y * img.height) / height) * img.width;
    const maskRow = Math.floor((y * mask.height) / height) * mask.width;
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const src = (imgRow + Math.floor((x * img.width) / width)) * img.channels;
      rgba[dst] = img.data[src]!;
      rgba[dst + 1] = img.data[src + g]!;
      rgba[dst + 2] = img.data[src + 2 * g]!;
      rgba[dst + 3] = mask.data[(maskRow + Math.floor((x * mask.width) / width)) * mask.channels]!;
    }
  }
  return { width, height, rgba };
}

/** Expand grayscale pixels to RGB for PNG encoding. */
export function grayToRgb(img: DecodedImage): Uint8Array {
  if (img.channels === 3) return img.data;
  const out = new Uint8Array(img.width * img.height * 3);
  for (let i = 0; i < img.data.length; i++) {
    const g = img.data[i]!;
    const dst = i * 3;
    out[dst] = g;
    out[dst + 1] = g;
    out[dst + 2] = g;
  }
  return out;
}

/** Encode raw 8-bit RGB (`colorType = 2`) or RGBA (`colorType = 6`) pixels as a PNG. */
export async function encodePng(width: number, height: number, pixels: Uint8Array, colorType: 2 | 6): Promise<Buffer> {
  const bpp = colorType === 6 ? 4 : 3;
  const row = width * bpp;
  if (pixels.length < row * height) throw new Error("image data is truncated");
  // Each row starts with its filter byte: 0 (none).
  const rows = Buffer.alloc((row + 1) * height);
  const src = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let y = 0; y < height; y++) src.copy(rows, y * (row + 1) + 1, y * row, (y + 1) * row);
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, colorType, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", await deflateAsync(rows, { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A PPM (24-bit colour) as a PNG, compressed for speed. */
export async function pngOf(ppm: Buffer): Promise<Buffer> {
  const m = pnmHeader(ppm);
  const width = m ? Number(m[1]) : 0;
  const height = m ? Number(m[2]) : 0;
  const pixels = m ? ppm.subarray(m[0].length) : Buffer.alloc(0);
  if (!m || pixels.length < width * 3 * height) throw new Error("pdftoppm did not produce an image of the page");
  return encodePng(width, height, pixels, 2);
}

/** Normalize a `<image>` box whose width or height may be negative (mirrored/turned). */
export function normalizeBox(box: RawImageBox): Rect {
  const left = box.width < 0 ? box.left + box.width : box.left;
  const top = box.height < 0 ? box.top + box.height : box.top;
  return { left, top, width: Math.abs(box.width), height: Math.abs(box.height) };
}

/**
 * Whether an image must be rendered from the PDF with `pdftoppm` instead of
 * taking its raw bytes from `pdfimages`: turned, mirrored, stencil, or aspect/
 * scale inconsistent with `pixels / ppi` (allowing for rounded integer ppi).
 */
export function pictureNeedsRender(box: RawImageBox, entry: ImageListEntry): boolean {
  if (box.width < 0 || box.height < 0) return true;
  if (entry.type === "stencil") return true;
  if (entry.xPpi <= 0 || entry.yPpi <= 0) return true;
  const matchesPpi = (px: number, ppi: number, boxPt: number) => {
    const expected = (px / ppi) * 72;
    if (!Number.isFinite(expected)) return false;
    // `pdfimages -list` prints integer ppi; true ppi lies in [ppi - 0.5, ppi + 0.5].
    const minPt = (px / (ppi + 0.55)) * 72;
    const maxPt = ppi > 0.55 ? (px / (ppi - 0.55)) * 72 : Infinity;
    const slack = Math.max(2, expected * 0.05);
    return boxPt >= minPt - slack && boxPt <= maxPt + slack;
  };
  return !matchesPpi(entry.width, entry.xPpi, box.width) || !matchesPpi(entry.height, entry.yPpi, box.height);
}

/** True when two rectangles overlap (with an optional inward shrink `pad` to ignore grazing edges). */
export function boxesOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.left < b.left + b.width - pad &&
    a.left + a.width > b.left + pad &&
    a.top < b.top + b.height - pad &&
    a.top + a.height > b.top + pad
  );
}

/** Clip a rectangle to the page bounds `[0, pageWidthPt] x [0, pageHeightPt]`. */
export function clipRectToPage(rect: Rect, pageWidthPt: number, pageHeightPt: number): Rect | null {
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(pageWidthPt, rect.left + rect.width);
  const bottom = Math.min(pageHeightPt, rect.top + rect.height);
  if (right - left < 1 || bottom - top < 1) return null;
  return { left, top, width: right - left, height: bottom - top };
}

export interface TextBox extends Rect {
  bottom: number;
  chars: number;
}

/**
 * Fraction (0..1) of a page's non-whitespace characters whose box overlaps
 * at least one picture box. Uses a fixed 256x256 difference-array + integral
 * image so it runs in O(S + P) time without comparing every span to every picture.
 */
export function textShareOnPictures(
  textBoxes: readonly TextBox[],
  pictures: readonly Rect[],
  pageWidthPt: number,
  pageHeightPt: number,
): number {
  if (!textBoxes.length || !pictures.length || !(pageWidthPt > 0) || !(pageHeightPt > 0)) return 0;
  let totalChars = 0;
  for (const tb of textBoxes) totalChars += tb.chars;
  if (totalChars <= 0) return 0;

  const GRID = 256;
  const stride = GRID + 1;
  const grid = new Int32Array(stride * stride);
  const toX = (pt: number) => (pt / pageWidthPt) * GRID;
  const toY = (pt: number) => (pt / pageHeightPt) * GRID;
  const clamp = (v: number) => Math.max(0, Math.min(GRID, v));

  for (const pic of pictures) {
    const l = pic.left + 1;
    const r = pic.left + pic.width - 1;
    const t = pic.top + 1;
    const b = pic.top + pic.height - 1;
    if (r <= l || b <= t) continue;
    const x0 = clamp(Math.floor(toX(l)));
    const x1 = clamp(Math.ceil(toX(r)));
    const y0 = clamp(Math.floor(toY(t)));
    const y1 = clamp(Math.ceil(toY(b)));
    if (x1 <= x0 || y1 <= y0) continue;
    grid[y0 * stride + x0]! += 1;
    grid[y0 * stride + x1]! -= 1;
    grid[y1 * stride + x0]! -= 1;
    grid[y1 * stride + x1]! += 1;
  }

  // Convert difference array to binary occupancy in place, then build prefix sum in `pref`.
  const pref = new Int32Array(stride * stride);
  for (let y = 0; y < GRID; y++) {
    let rowDiff = 0;
    let rowPref = 0;
    const rowOff = y * stride;
    const nextOff = (y + 1) * stride;
    for (let x = 0; x < GRID; x++) {
      rowDiff += grid[rowOff + x]!;
      const val = rowDiff + (y > 0 ? grid[rowOff - stride + x]! : 0);
      grid[rowOff + x] = val;
      if (val > 0) rowPref += 1;
      pref[nextOff + x + 1] = pref[rowOff + x + 1]! + rowPref;
    }
  }

  let onPic = 0;
  for (const tb of textBoxes) {
    if (tb.chars <= 0) continue;
    const padX = Math.min(1, tb.width * 0.25);
    const padY = Math.min(1, tb.height * 0.25);
    let x0 = clamp(Math.floor(toX(tb.left + padX)));
    let x1 = clamp(Math.ceil(toX(tb.left + tb.width - padX)));
    let y0 = clamp(Math.floor(toY(tb.top + padY)));
    let y1 = clamp(Math.ceil(toY(tb.top + tb.height - padY)));
    if (x1 <= x0) { x0 = Math.min(GRID - 1, x0); x1 = x0 + 1; }
    if (y1 <= y0) { y0 = Math.min(GRID - 1, y0); y1 = y0 + 1; }
    const sum = pref[y1 * stride + x1]! - pref[y0 * stride + x1]! - pref[y1 * stride + x0]! + pref[y0 * stride + x0]!;
    if (sum > 0) onPic += tb.chars;
  }
  return onPic / totalChars;
}

/**
 * Internal helper module for detecting repeated page tops/bottoms (headers,
 * footers, and dynamic PAGE / NUMPAGES fields) during PDF import.
 *
 * Not exported from `@essman/pdf`'s public index.
 */
import { createHash } from "node:crypto";
import type { XElement } from "@essman/ooxml";

export interface HfRun {
  text: string;
  fontFamily?: string;
  fontSizePt?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  href?: string;
}

export interface HfSegment {
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
  runs: HfRun[];
  text: string;
}

export interface HfLine {
  top: number;
  bottom: number;
  left: number;
  right: number;
  height: number;
  fontSizePt: number;
  allBold: boolean;
  segments: HfSegment[];
  runs: HfRun[];
  text: string;
}

export interface HfPicture {
  top: number;
  left: number;
  width: number;
  height: number;
  data: Uint8Array;
  format: "png" | "jpeg";
}

export interface HfPage {
  number: number;
  widthPt: number;
  heightPt: number;
  picture?: Uint8Array;
}

/** A token inside a header/footer segment: literal text or a dynamic field. */
export type SegmentToken =
  | { kind: "text"; start: number; end: number }
  | { kind: "page"; start: number; end: number; fallback: string }
  | { kind: "numpages"; start: number; end: number; fallback: string };

export interface MatchedSegmentTemplate {
  segment: HfSegment;
  /** Tokens over `segment.runs.map(r => r.text).join("")` (indices are raw offsets). */
  tokens: SegmentToken[];
}

export interface MatchedLine {
  line: HfLine;
  templates: MatchedSegmentTemplate[];
}

export interface MatchedSlot {
  lines: MatchedLine[];
  pictures: HfPicture[];
  /** Whether the match covers all pages of the section (true) or skipped page 1 (false). */
  allPages: boolean;
  /** Vertical bounds of matched content on the reference page, in PDF points. */
  minTopPt: number;
  maxBottomPt: number;
}

export interface SectionRange {
  start: number;
  end: number;
}

export interface SectionHeaderFooter {
  section: SectionRange;
  header: MatchedSlot | null;
  footer: MatchedSlot | null;
  titlePg: boolean;
}

/** Maximum candidate lines/pictures inspected per page edge band (O(1) per page -> O(P) total). */
const MAX_CANDIDATES = 6;
const POS_TOL_PT = 4;
const ANCHOR_TOL_PT = 6;
const SIZE_TOL_PT = 1;

/** Group contiguous pages into sections using the same rule as `reconstructDocxFromPages`. */
export function groupSections(pages: readonly HfPage[], endsSection: (idx: number) => boolean): SectionRange[] {
  const sections: SectionRange[] = [];
  if (!pages.length) return sections;
  let start = 0;
  for (let i = 0; i < pages.length; i++) {
    if (endsSection(i)) {
      sections.push({ start, end: i });
      start = i + 1;
    }
  }
  return sections;
}

function normText(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function anchorMatches(a: HfSegment, b: HfSegment): boolean {
  if (Math.abs(a.left - b.left) <= ANCHOR_TOL_PT) return true;
  if (Math.abs(a.right - b.right) <= ANCHOR_TOL_PT) return true;
  const midA = (a.left + a.right) / 2;
  const midB = (b.left + b.right) / 2;
  return Math.abs(midA - midB) <= ANCHOR_TOL_PT;
}

interface ParsedPageNum {
  /** Normalized signature key that must match across all pages. */
  key: string;
  current: number;
  total?: number;
  /** Raw character offsets inside `rawText` for the current page number digits. */
  curStart: number;
  curEnd: number;
  /** Raw character offsets inside `rawText` for the total pages digits, if present. */
  totalStart?: number;
  totalEnd?: number;
}

/**
 * Try to recognize an explicit page-number pattern inside a segment's raw text.
 * Rejects arbitrary numbers in body prose (e.g. "Section 1: Scope", "Clause 1",
 * "Draft v1", "Item 1 of 3", "See page 1 for details").
 */
function parsePageNumberSegment(rawText: string): ParsedPageNum | null {
  const leading = rawText.length - rawText.trimStart().length;
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Pattern 1: Explicit page-number phrase ("Page 1 of 4", "pg. 2/5", "p. 3",
  // optionally with identical prefix/suffix separated by punctuation/pipe/dash).
  const phraseRe = /\b(page|pg\.?|p\.)(\s+)(\d+)(?:(\s*(?:of|\/)\s*)(\d+))?/gi;
  let m: RegExpExecArray | null;
  while ((m = phraseRe.exec(trimmed)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const prefix = trimmed.slice(0, start);
    const suffix = trimmed.slice(end);
    // Prefix must be empty or end with a punctuation/pipe/dash separator (never a word like "See ").
    const okPrefix = prefix === "" || /[-–—|·•,;:/()[\]]\s*$/.test(prefix);
    // Suffix must be empty or start with a punctuation/pipe/dash separator (never " for details").
    const okSuffix = suffix === "" || /^\s*[-–—|·•,;:/()[\]]/.test(suffix);
    if (!okPrefix || !okSuffix) continue;

    const current = Number(m[3]);
    if (!Number.isSafeInteger(current) || current <= 0) continue;
    const curRelStart = start + m[1]!.length + m[2]!.length;
    const curRelEnd = curRelStart + m[3]!.length;
    const hasTotal = m[5] !== undefined;
    const total = hasTotal ? Number(m[5]) : undefined;
    if (hasTotal && (!Number.isSafeInteger(total) || total! <= 0)) continue;

    const totalRelStart = hasTotal ? curRelEnd + m[4]!.length : undefined;
    const totalRelEnd = hasTotal ? totalRelStart! + m[5]!.length : undefined;
    const key = `phrase:${normText(prefix)}|${m[1]!.toLowerCase()}|${hasTotal ? normText(m[4]!) : ""}|${normText(suffix)}`;
    return {
      key,
      current,
      total,
      curStart: leading + curRelStart,
      curEnd: leading + curRelEnd,
      totalStart: totalRelStart !== undefined ? leading + totalRelStart : undefined,
      totalEnd: totalRelEnd !== undefined ? leading + totalRelEnd : undefined,
    };
  }

  // Pattern 2: Standalone "1 of 4" / "2 / 5" / "[ 2 / 4 ]" (decorative punctuation only).
  const ofMatch = /^([-–—|[\]()\s]*)(\d+)(\s*(?:of|\/)\s*)(\d+)([-–—|[\]()\s]*)$/.exec(trimmed);
  if (ofMatch) {
    const current = Number(ofMatch[2]);
    const total = Number(ofMatch[4]);
    if (Number.isSafeInteger(current) && current > 0 && Number.isSafeInteger(total) && total > 0) {
      const curRelStart = ofMatch[1]!.length;
      const curRelEnd = curRelStart + ofMatch[2]!.length;
      const totalRelStart = curRelEnd + ofMatch[3]!.length;
      const totalRelEnd = totalRelStart + ofMatch[4]!.length;
      return {
        key: `of:${ofMatch[1]!}|${normText(ofMatch[3]!)}|${ofMatch[5]!}`,
        current,
        total,
        curStart: leading + curRelStart,
        curEnd: leading + curRelEnd,
        totalStart: leading + totalRelStart,
        totalEnd: leading + totalRelEnd,
      };
    }
  }

  // Pattern 3: Bare standalone number ("1", "- 2 -", "| 3 |") with decorative punctuation only.
  const bareMatch = /^([-–—|[\]()\s]*)(\d+)([-–—|[\]()\s]*)$/.exec(trimmed);
  if (bareMatch) {
    const current = Number(bareMatch[2]);
    if (Number.isSafeInteger(current) && current > 0) {
      const curRelStart = bareMatch[1]!.length;
      const curRelEnd = curRelStart + bareMatch[2]!.length;
      return {
        key: `bare:${bareMatch[1]!}|${bareMatch[3]!}`,
        current,
        curStart: leading + curRelStart,
        curEnd: leading + curRelEnd,
      };
    }
  }

  return null;
}

function segmentRawText(seg: HfSegment): string {
  return seg.runs.map((r) => r.text).join("");
}

function validatePageNumSequence(
  parsed: ParsedPageNum[],
  targetIndices: readonly number[],
  pages: readonly HfPage[],
  section: SectionRange,
): boolean {
  if (parsed.length < 2) return false;
  const key = parsed[0]!.key;
  if (!parsed.every((p) => p.key === key)) return false;

  // Must have at least 2 distinct current page numbers (prevents static "1" from becoming PAGE).
  const distinct = new Set(parsed.map((p) => p.current));
  if (distinct.size < 2) return false;

  const sectionLen = section.end - section.start + 1;
  const totalDocPages = pages.length;

  // Check constant valid sequence rule:
  // - 1-based document page number (p.number)
  // - 1-based section page number (idx - section.start + 1)
  // - 1-based document page minus 1 (when page 1 is an unnumbered cover)
  // - 1-based section page minus 1 (when section's first page is an unnumbered cover)
  const matchesDocPage = parsed.every((p, i) => p.current === pages[targetIndices[i]!]!.number);
  const matchesSectionPage = parsed.every((p, i) => p.current === targetIndices[i]! - section.start + 1);
  const matchesDocCover = parsed.every((p, i) => p.current === pages[targetIndices[i]!]!.number - 1);
  const matchesSectionCover = parsed.every((p, i) => p.current === targetIndices[i]! - section.start);

  if (!matchesDocPage && !matchesSectionPage && !matchesDocCover && !matchesSectionCover) return false;

  // If NUMPAGES total is present, it must be identical across all matching pages, >= every page number, and match a valid total.
  const firstTotal = parsed[0]!.total;
  if (firstTotal !== undefined) {
    if (!parsed.every((p) => p.total === firstTotal && p.current <= firstTotal)) return false;
    const validTotals = new Set<number>();
    if (matchesDocPage) validTotals.add(totalDocPages);
    if (matchesSectionPage) validTotals.add(sectionLen);
    if (matchesDocCover) validTotals.add(totalDocPages - 1);
    if (matchesSectionCover) validTotals.add(sectionLen - 1);
    if (!validTotals.has(firstTotal)) return false;
  }

  return true;
}

function tokensFromParsed(rawLen: number, p: ParsedPageNum): SegmentToken[] {
  const tokens: SegmentToken[] = [];
  let cursor = 0;
  if (p.curStart > cursor) tokens.push({ kind: "text", start: cursor, end: p.curStart });
  tokens.push({ kind: "page", start: p.curStart, end: p.curEnd, fallback: String(p.current) });
  cursor = p.curEnd;
  if (p.totalStart !== undefined && p.totalEnd !== undefined && p.total !== undefined) {
    if (p.totalStart > cursor) tokens.push({ kind: "text", start: cursor, end: p.totalStart });
    tokens.push({ kind: "numpages", start: p.totalStart, end: p.totalEnd, fallback: String(p.total) });
    cursor = p.totalEnd;
  }
  if (cursor < rawLen) tokens.push({ kind: "text", start: cursor, end: rawLen });
  return tokens;
}

function lineBaseMatches(a: HfLine, b: HfLine): boolean {
  if (Math.abs(a.top - b.top) > POS_TOL_PT) return false;
  if (Math.abs(a.fontSizePt - b.fontSizePt) > SIZE_TOL_PT) return false;
  if (a.segments.length !== b.segments.length) return false;
  for (let s = 0; s < a.segments.length; s++) {
    if (!anchorMatches(a.segments[s]!, b.segments[s]!)) return false;
  }
  return true;
}

function headerLineCandidates(lines: readonly HfLine[], pageHeightPt: number): number[] {
  const maxTop = Math.min(144, pageHeightPt * 0.18);
  const maxBottom = Math.min(180, pageHeightPt * 0.25);
  const out: number[] = [];
  const limit = Math.min(lines.length, MAX_CANDIDATES);
  for (let i = 0; i < limit; i++) {
    const l = lines[i]!;
    if (l.top > maxTop) break;
    if (l.bottom <= maxBottom) out.push(i);
  }
  return out;
}

function footerLineCandidates(lines: readonly HfLine[], pageHeightPt: number): number[] {
  const minBottom = pageHeightPt - Math.min(144, pageHeightPt * 0.18);
  const minTop = pageHeightPt - Math.min(180, pageHeightPt * 0.25);
  const out: number[] = [];
  const start = Math.max(0, lines.length - MAX_CANDIDATES);
  for (let i = lines.length - 1; i >= start; i--) {
    const l = lines[i]!;
    if (l.bottom < minBottom) break;
    if (l.top >= minTop) out.push(i);
  }
  out.reverse();
  return out;
}

function insertTopBounded(list: number[], pictures: readonly HfPicture[], idx: number): void {
  const top = pictures[idx]!.top;
  let pos = list.length;
  while (pos > 0 && pictures[list[pos - 1]!]!.top > top) pos--;
  if (pos >= MAX_CANDIDATES) return;
  list.splice(pos, 0, idx);
  if (list.length > MAX_CANDIDATES) list.pop();
}

function insertBottomBounded(list: number[], pictures: readonly HfPicture[], idx: number): void {
  const bottom = pictures[idx]!.top + pictures[idx]!.height;
  let pos = list.length;
  while (pos > 0 && pictures[list[pos - 1]!]!.top + pictures[list[pos - 1]!]!.height < bottom) pos--;
  if (pos >= MAX_CANDIDATES) return;
  list.splice(pos, 0, idx);
  if (list.length > MAX_CANDIDATES) list.pop();
}

function headerPicCandidates(pictures: readonly HfPicture[], pageHeightPt: number): number[] {
  const maxTop = Math.min(144, pageHeightPt * 0.18);
  const maxBottom = Math.min(180, pageHeightPt * 0.25);
  const out: number[] = [];
  for (let i = 0; i < pictures.length; i++) {
    const p = pictures[i]!;
    if (p.top <= maxTop && p.top + p.height <= maxBottom) insertTopBounded(out, pictures, i);
  }
  return out;
}

function footerPicCandidates(pictures: readonly HfPicture[], pageHeightPt: number): number[] {
  const minBottom = pageHeightPt - Math.min(144, pageHeightPt * 0.18);
  const minTop = pageHeightPt - Math.min(180, pageHeightPt * 0.25);
  const out: number[] = [];
  for (let i = 0; i < pictures.length; i++) {
    const p = pictures[i]!;
    const bottom = p.top + p.height;
    if (bottom >= minBottom && p.top >= minTop) insertBottomBounded(out, pictures, i);
  }
  return out;
}

interface SlotCandidate {
  slot: MatchedSlot;
  lineIndicesByPage: Map<number, Set<number>>;
  picIndicesByPage: Map<number, Set<number>>;
}

function tryMatchSlot(
  side: "header" | "footer",
  targetIndices: readonly number[],
  allPages: boolean,
  pages: readonly HfPage[],
  pageLines: readonly (readonly HfLine[])[],
  pagePictures: readonly (readonly HfPicture[])[],
  section: SectionRange,
  hashPic: (pic: HfPicture) => string,
): SlotCandidate | null {
  if (targetIndices.length < 2) return null;
  const refIdx = targetIndices[0]!;
  const refPage = pages[refIdx]!;
  const refLines = pageLines[refIdx]!;
  const refPics = pagePictures[refIdx]!;

  const refLineCands = side === "header" ? headerLineCandidates(refLines, refPage.heightPt) : footerLineCandidates(refLines, refPage.heightPt);
  const otherLineCands = new Map<number, number[]>();
  for (let t = 1; t < targetIndices.length; t++) {
    const pIdx = targetIndices[t]!;
    const lines = pageLines[pIdx]!;
    otherLineCands.set(pIdx, side === "header" ? headerLineCandidates(lines, pages[pIdx]!.heightPt) : footerLineCandidates(lines, pages[pIdx]!.heightPt));
  }

  // Match candidate lines across all target pages.
  const matchedLineCandidates: {
    refLineIdx: number;
    idxByPage: Map<number, number>;
    templates: MatchedSegmentTemplate[];
  }[] = [];

  for (const rli of refLineCands) {
    const refLine = refLines[rli]!;
    const idxByPage = new Map<number, number>([[refIdx, rli]]);
    let ok = true;
    for (let t = 1; t < targetIndices.length; t++) {
      const pIdx = targetIndices[t]!;
      const lines = pageLines[pIdx]!;
      const cands = otherLineCands.get(pIdx)!;
      let found = -1;
      for (const ci of cands) {
        const cand = lines[ci]!;
        if (!lineBaseMatches(refLine, cand)) continue;
        // Quick segment check: static exact match OR both parse as page-number segment with same key.
        let segOk = true;
        for (let s = 0; s < refLine.segments.length; s++) {
          const rs = refLine.segments[s]!;
          const cs = cand.segments[s]!;
          if (normText(rs.text) === normText(cs.text)) {
            // Static match OK (unless it's a bare number? handled below).
          } else {
            const rp = parsePageNumberSegment(segmentRawText(rs));
            const cp = parsePageNumberSegment(segmentRawText(cs));
            if (!rp || !cp || rp.key !== cp.key) {
              segOk = false;
              break;
            }
          }
        }
        if (segOk) {
          found = ci;
          break;
        }
      }
      if (found === -1) {
        ok = false;
        break;
      }
      idxByPage.set(pIdx, found);
    }
    if (!ok) continue;

    // Validate each segment across all matched pages and build templates.
    const templates: MatchedSegmentTemplate[] = [];
    for (let s = 0; s < refLine.segments.length; s++) {
      const segsAcross = targetIndices.map((pIdx) => pageLines[pIdx]![idxByPage.get(pIdx)!]!.segments[s]!);
      const refSeg = segsAcross[0]!;
      const refNorm = normText(refSeg.text);
      const allStaticEqual = segsAcross.every((sg) => normText(sg.text) === refNorm);
      const rawRef = segmentRawText(refSeg);
      if (allStaticEqual) {
        templates.push({ segment: refSeg, tokens: [{ kind: "text", start: 0, end: rawRef.length }] });
      } else {
        const parsedAcross = segsAcross.map((sg) => parsePageNumberSegment(segmentRawText(sg)));
        if (parsedAcross.some((p) => !p) || !validatePageNumSequence(parsedAcross as ParsedPageNum[], targetIndices, pages, section)) {
          ok = false;
          break;
        }
        templates.push({ segment: refSeg, tokens: tokensFromParsed(rawRef.length, parsedAcross[0]!) });
      }
    }
    if (!ok) continue;
    matchedLineCandidates.push({ refLineIdx: rli, idxByPage, templates });
  }

  // Enforce contiguous prefix (header) or contiguous suffix (footer) on EVERY target page.
  let keptLines: typeof matchedLineCandidates = [];
  if (side === "header") {
    const byRef = new Map(matchedLineCandidates.map((m) => [m.refLineIdx, m]));
    for (let k = 0; k < refLines.length; k++) {
      const m = byRef.get(k);
      if (!m) break;
      const allAtK = targetIndices.every((pIdx) => m.idxByPage.get(pIdx) === k);
      if (!allAtK) break;
      keptLines.push(m);
    }
  } else {
    const byRef = new Map(matchedLineCandidates.map((m) => [m.refLineIdx, m]));
    for (let k = 0; k < refLines.length; k++) {
      const rIdx = refLines.length - 1 - k;
      const m = byRef.get(rIdx);
      if (!m) break;
      const allAtOffset = targetIndices.every((pIdx) => m.idxByPage.get(pIdx) === pageLines[pIdx]!.length - 1 - k);
      if (!allAtOffset) break;
      keptLines.push(m);
    }
    keptLines.reverse();
  }

  const lineIndicesByPage = new Map<number, Set<number>>();
  for (const pIdx of targetIndices) lineIndicesByPage.set(pIdx, new Set());
  for (const m of keptLines) {
    for (const [pIdx, lIdx] of m.idxByPage) lineIndicesByPage.get(pIdx)!.add(lIdx);
  }

  // Match candidate pictures across all target pages.
  const refPicCands = side === "header" ? headerPicCandidates(refPics, refPage.heightPt) : footerPicCandidates(refPics, refPage.heightPt);
  const otherPicCands = new Map<number, number[]>();
  for (let t = 1; t < targetIndices.length; t++) {
    const pIdx = targetIndices[t]!;
    const pics = pagePictures[pIdx]!;
    otherPicCands.set(pIdx, side === "header" ? headerPicCandidates(pics, pages[pIdx]!.heightPt) : footerPicCandidates(pics, pages[pIdx]!.heightPt));
  }

  const usedPicByPage = new Map<number, Set<number>>();
  for (let t = 1; t < targetIndices.length; t++) usedPicByPage.set(targetIndices[t]!, new Set());

  const matchedPicIndices: { refPicIdx: number; idxByPage: Map<number, number> }[] = [];
  for (const rpi of refPicCands) {
    const rp = refPics[rpi]!;
    const rHash = hashPic(rp);
    const idxByPage = new Map<number, number>([[refIdx, rpi]]);
    let ok = true;
    for (let t = 1; t < targetIndices.length; t++) {
      const pIdx = targetIndices[t]!;
      const pics = pagePictures[pIdx]!;
      const cands = otherPicCands.get(pIdx)!;
      const used = usedPicByPage.get(pIdx)!;
      let found = -1;
      for (const ci of cands) {
        if (used.has(ci)) continue;
        const cp = pics[ci]!;
        if (
          Math.abs(rp.top - cp.top) <= POS_TOL_PT &&
          Math.abs(rp.left - cp.left) <= POS_TOL_PT &&
          Math.abs(rp.width - cp.width) <= POS_TOL_PT &&
          Math.abs(rp.height - cp.height) <= POS_TOL_PT &&
          hashPic(cp) === rHash
        ) {
          found = ci;
          break;
        }
      }
      if (found === -1) {
        ok = false;
        break;
      }
      idxByPage.set(pIdx, found);
    }
    if (!ok) continue;

    // Never accept a picture if unmatched body text sits strictly above it (header)
    // or strictly below it (footer) on any target page.
    let blocked = false;
    for (const pIdx of targetIndices) {
      const lines = pageLines[pIdx]!;
      const matchedSet = lineIndicesByPage.get(pIdx)!;
      const pic = pagePictures[pIdx]![idxByPage.get(pIdx)!]!;
      if (side === "header") {
        // Check first unmatched line (lines are sorted by top).
        for (let i = 0; i < lines.length; i++) {
          if (matchedSet.has(i)) continue;
          if (lines[i]!.bottom <= pic.top + 1) blocked = true;
          break;
        }
      } else {
        // Check last unmatched line (lines are sorted by top).
        for (let i = lines.length - 1; i >= 0; i--) {
          if (matchedSet.has(i)) continue;
          if (lines[i]!.top >= pic.top + pic.height - 1) blocked = true;
          break;
        }
      }
      if (blocked) break;
    }
    if (!blocked) {
      matchedPicIndices.push({ refPicIdx: rpi, idxByPage });
      for (let t = 1; t < targetIndices.length; t++) {
        const pIdx = targetIndices[t]!;
        usedPicByPage.get(pIdx)!.add(idxByPage.get(pIdx)!);
      }
    }
  }

  if (!keptLines.length && !matchedPicIndices.length) return null;

  const picIndicesByPage = new Map<number, Set<number>>();
  for (const pIdx of targetIndices) picIndicesByPage.set(pIdx, new Set());
  for (const mp of matchedPicIndices) {
    for (const [pIdx, pi] of mp.idxByPage) picIndicesByPage.get(pIdx)!.add(pi);
  }

  const lines: MatchedLine[] = keptLines.map((m) => ({ line: refLines[m.refLineIdx]!, templates: m.templates }));
  const pictures: HfPicture[] = matchedPicIndices.map((mp) => refPics[mp.refPicIdx]!);
  pictures.sort((a, b) => a.top - b.top || a.left - b.left);

  let minTopPt = Infinity;
  let maxBottomPt = -Infinity;
  for (const ml of lines) {
    if (ml.line.top < minTopPt) minTopPt = ml.line.top;
    if (ml.line.bottom > maxBottomPt) maxBottomPt = ml.line.bottom;
  }
  for (const pic of pictures) {
    if (pic.top < minTopPt) minTopPt = pic.top;
    if (pic.top + pic.height > maxBottomPt) maxBottomPt = pic.top + pic.height;
  }

  return {
    slot: { lines, pictures, allPages, minTopPt, maxBottomPt },
    lineIndicesByPage,
    picIndicesByPage,
  };
}

/**
 * Check that removing the given header/footer candidate indices does not leave
 * every page of the section completely empty of body lines and pictures.
 */
function leavesBodyContent(
  targetIndices: readonly number[],
  pageLines: readonly (readonly HfLine[])[],
  pagePictures: readonly (readonly HfPicture[])[],
  header: SlotCandidate | null,
  footer: SlotCandidate | null,
): boolean {
  for (const pIdx of targetIndices) {
    let remLines = pageLines[pIdx]!.length;
    const hLines = header?.lineIndicesByPage.get(pIdx);
    const fLines = footer?.lineIndicesByPage.get(pIdx);
    if (hLines || fLines) {
      remLines = 0;
      for (let i = 0; i < pageLines[pIdx]!.length; i++) {
        if (!hLines?.has(i) && !fLines?.has(i)) remLines++;
      }
    }
    let remPics = pagePictures[pIdx]!.length;
    const hPics = header?.picIndicesByPage.get(pIdx);
    const fPics = footer?.picIndicesByPage.get(pIdx);
    if (hPics || fPics) {
      remPics = 0;
      for (let i = 0; i < pagePictures[pIdx]!.length; i++) {
        if (!hPics?.has(i) && !fPics?.has(i)) remPics++;
      }
    }
    if (remLines > 0 || remPics > 0) return true;
  }
  return false;
}

/**
 * Detect repeated headers and footers for every section in the document.
 * Mutates `pageLines` and `pagePictures` in place to remove matched header/footer
 * items from the body of pages where they matched.
 */
export function extractSectionHeadersFooters(
  pages: readonly HfPage[],
  sections: readonly SectionRange[],
  pageLines: HfLine[][],
  pagePictures: HfPicture[][],
): SectionHeaderFooter[] {
  const hashByRef = new WeakMap<Uint8Array, string>();
  const hashPic = (pic: HfPicture): string => {
    let h = hashByRef.get(pic.data);
    if (!h) {
      h = createHash("sha256").update(pic.data).digest("hex");
      hashByRef.set(pic.data, h);
    }
    return h;
  };

  const results: SectionHeaderFooter[] = [];
  for (const section of sections) {
    const count = section.end - section.start + 1;
    const firstPage = pages[section.start]!;
    if (count < 2 || firstPage.picture) {
      results.push({ section, header: null, footer: null, titlePg: false });
      continue;
    }

    const allIndices: number[] = [];
    for (let i = section.start; i <= section.end; i++) allIndices.push(i);
    const restIndices = count >= 3 ? allIndices.slice(1) : [];

    let header = tryMatchSlot("header", allIndices, true, pages, pageLines, pagePictures, section, hashPic);
    let footer = tryMatchSlot("footer", allIndices, true, pages, pageLines, pagePictures, section, hashPic);

    let headerAllEmpty = false;
    let footerAllEmpty = false;
    if (header && !leavesBodyContent(allIndices, pageLines, pagePictures, header, null)) {
      header = null;
      headerAllEmpty = true;
    }
    if (footer && !leavesBodyContent(allIndices, pageLines, pagePictures, header, footer)) {
      footer = null;
      footerAllEmpty = true;
    }

    if (restIndices.length >= 2) {
      if (!header && !headerAllEmpty) {
        const cand = tryMatchSlot("header", restIndices, false, pages, pageLines, pagePictures, section, hashPic);
        if (cand && leavesBodyContent(restIndices, pageLines, pagePictures, cand, footer)) header = cand;
      }
      if (!footer && !footerAllEmpty) {
        const cand = tryMatchSlot("footer", restIndices, false, pages, pageLines, pagePictures, section, hashPic);
        if (cand && leavesBodyContent(restIndices, pageLines, pagePictures, header, cand)) footer = cand;
      }
    }

    const titlePg = Boolean((header && !header.slot.allPages) || (footer && !footer.slot.allPages));

    // Remove matched header/footer lines and pictures from the body pages.
    if (header || footer) {
      for (let pIdx = section.start; pIdx <= section.end; pIdx++) {
        const hLines = header?.lineIndicesByPage.get(pIdx);
        const fLines = footer?.lineIndicesByPage.get(pIdx);
        if (hLines?.size || fLines?.size) {
          pageLines[pIdx] = pageLines[pIdx]!.filter((_, i) => !hLines?.has(i) && !fLines?.has(i));
        }
        const hPics = header?.picIndicesByPage.get(pIdx);
        const fPics = footer?.picIndicesByPage.get(pIdx);
        if (hPics?.size || fPics?.size) {
          pagePictures[pIdx] = pagePictures[pIdx]!.filter((_, i) => !hPics?.has(i) && !fPics?.has(i));
        }
      }
    }

    results.push({
      section,
      header: header?.slot ?? null,
      footer: footer?.slot ?? null,
      titlePg,
    });
  }

  return results;
}

/**
 * Slice a segment's runs between raw character offsets `[start, end)`.
 * Preserves each run's formatting.
 */
export function sliceRuns(runs: readonly HfRun[], start: number, end: number): HfRun[] {
  if (end <= start) return [];
  const out: HfRun[] = [];
  let pos = 0;
  for (const r of runs) {
    const rStart = pos;
    const rEnd = pos + r.text.length;
    pos = rEnd;
    if (rEnd <= start) continue;
    if (rStart >= end) break;
    const from = Math.max(0, start - rStart);
    const to = Math.min(r.text.length, end - rStart);
    if (to > from) out.push({ ...r, text: r.text.slice(from, to) });
  }
  return out;
}

/**
 * Check whether any picture overlaps vertically with any matched header/footer line.
 */
export function pictureSharesLineHeight(pic: HfPicture, lines: readonly MatchedLine[]): boolean {
  const pTop = pic.top + 1;
  const pBottom = pic.top + pic.height - 1;
  for (const { line } of lines) {
    if (pTop < line.bottom - 1 && pBottom > line.top + 1) return true;
  }
  return false;
}

/** Wrap a relationship list into an OPC `.rels` XML root element. */
export function buildRelsXml(rels: readonly XElement[]): XElement {
  return {
    n: "Relationships",
    a: { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" },
    c: [...rels],
  };
}

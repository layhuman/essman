/**
 * word/numbering.xml: list definitions and the counter engine that turns
 * (numId, ilvl) pairs into labels such as "1.", "(a)", "iv." or "3.2.1".
 */
import type { IdSource } from "./opc.js";
import { type XElement, child, attr, elements, el } from "./xml.js";
import { type PropList, getProp } from "./props.js";
import { mapSymbolText } from "./symbols.js";

export interface LevelDef {
  ilvl: number;
  start: number;
  numFmt: string;
  lvlText: string;
  /** "tab" (default), "space" or "nothing". */
  suff: string;
  lvlJc: string;
  isLgl: boolean;
  /** Restart after this (1-based) level; 0 = never; undefined = after any higher level. */
  lvlRestart?: number;
  pPr: PropList;
  rPr: PropList;
}

export interface AbstractNum {
  id: string;
  levels: Map<number, LevelDef>;
  numStyleLink?: string;
  styleLink?: string;
}

export interface NumInstance {
  numId: string;
  abstractNumId: string;
  overrides: Map<number, { startOverride?: number; lvl?: LevelDef }>;
}

export interface Numbering {
  abstracts: Map<string, AbstractNum>;
  nums: Map<string, NumInstance>;
}

export const EMPTY_NUMBERING: Numbering = { abstracts: new Map(), nums: new Map() };

function parseLevel(lvl: XElement): LevelDef {
  const v = (name: string) => attr(child(lvl, name), "w:val");
  const restart = v("w:lvlRestart");
  return {
    ilvl: parseInt(attr(lvl, "w:ilvl") ?? "0", 10),
    start: parseInt(v("w:start") ?? "1", 10),
    numFmt: v("w:numFmt") ?? "decimal",
    lvlText: v("w:lvlText") ?? "",
    suff: v("w:suff") ?? "tab",
    lvlJc: v("w:lvlJc") ?? "left",
    isLgl: !!child(lvl, "w:isLgl"),
    lvlRestart: restart === undefined ? undefined : parseInt(restart, 10),
    pPr: elements(child(lvl, "w:pPr")),
    rPr: elements(child(lvl, "w:rPr")),
  };
}

export function parseNumbering(root: XElement | undefined): Numbering {
  if (!root) return EMPTY_NUMBERING;
  const out: Numbering = { abstracts: new Map(), nums: new Map() };
  for (const a of elements(root, "w:abstractNum")) {
    const id = attr(a, "w:abstractNumId")!;
    const levels = new Map<number, LevelDef>();
    for (const l of elements(a, "w:lvl")) {
      const d = parseLevel(l);
      levels.set(d.ilvl, d);
    }
    out.abstracts.set(id, {
      id,
      levels,
      numStyleLink: attr(child(a, "w:numStyleLink"), "w:val"),
      styleLink: attr(child(a, "w:styleLink"), "w:val"),
    });
  }
  for (const n of elements(root, "w:num")) {
    const numId = attr(n, "w:numId")!;
    const overrides = new Map<number, { startOverride?: number; lvl?: LevelDef }>();
    for (const o of elements(n, "w:lvlOverride")) {
      const ilvl = parseInt(attr(o, "w:ilvl") ?? "0", 10);
      const so = attr(child(o, "w:startOverride"), "w:val");
      const lvl = child(o, "w:lvl");
      overrides.set(ilvl, { startOverride: so === undefined ? undefined : parseInt(so, 10), lvl: lvl ? parseLevel(lvl) : undefined });
    }
    out.nums.set(numId, { numId, abstractNumId: attr(child(n, "w:abstractNumId"), "w:val")!, overrides });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Number formatting
// ---------------------------------------------------------------------------

export function toRoman(n: number): string {
  if (n <= 0) return String(n);
  const map: [number, string][] = [
    [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
    [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  let s = "";
  for (const [v, r] of map) while (n >= v) { s += r; n -= v; }
  return s;
}

/** Word letter numbering: a..z, aa..zz, aaa.. (repeats the letter). */
export function toLetters(n: number): string {
  if (n <= 0) return String(n);
  const ch = String.fromCharCode(97 + ((n - 1) % 26));
  return ch.repeat(Math.floor((n - 1) / 26) + 1);
}

const ORDINAL_SUFFIX = (n: number) => {
  const m100 = n % 100;
  if (m100 >= 11 && m100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][n % 10] ?? "th";
};

export function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case "decimal": return String(n);
    case "decimalZero": return n < 10 ? "0" + n : String(n);
    case "lowerRoman": return toRoman(n);
    case "upperRoman": return toRoman(n).toUpperCase();
    case "lowerLetter": return toLetters(n);
    case "upperLetter": return toLetters(n).toUpperCase();
    case "ordinal": return n + ORDINAL_SUFFIX(n);
    case "none": return "";
    case "bullet": return "";
    case "hebrew1": return toHebrewNumeral(n);
    case "hebrew2": return cycle(HEBREW_LETTERS, n);
    case "arabicAlpha": return cycle(ARABIC_ALPHA, n);
    case "arabicAbjad": return cycle(ARABIC_ABJAD, n);
    case "decimalEnclosedCircle": return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : String(n);
    case "decimalEnclosedParen": return `(${n})`;
    case "decimalEnclosedFullstop": return `${n}.`;
    case "decimalFullWidth": case "decimalFullWidth2": return mapDigits(n, 0xff10);
    case "hindiNumbers": case "arabicIndic": return mapDigits(n, 0x0660);
    case "thaiNumbers": return mapDigits(n, 0x0e50);
    case "cardinalText": return capitalize(toWords(n));
    case "ordinalText": return capitalize(toOrdinalWords(n));
    default: return String(n);
  }
}

const HEBREW_LETTERS = [..."אבגדהוזחטיכלמנסעפצקרשת"];
const ARABIC_ALPHA = [..."أبتثجحخدذرزسشصضطظعغفقكلمنهوي"];
const ARABIC_ABJAD = [..."أبجدهوزحطيكلمنسعفصقرشتثخذضظغ"];

/** Letter sequences that double after the alphabet runs out (as Word does for letters). */
function cycle(alphabet: string[], n: number): string {
  if (n < 1) return String(n);
  const letter = alphabet[(n - 1) % alphabet.length];
  return letter.repeat(Math.floor((n - 1) / alphabet.length) + 1);
}

function mapDigits(n: number, zero: number): string {
  return [...String(n)].map((d) => (d >= "0" && d <= "9" ? String.fromCodePoint(zero + Number(d)) : d)).join("");
}

/** Hebrew numerals (gematria): 15 and 16 are written ט״ו / ט״ז style, without the marks. */
function toHebrewNumeral(n: number): string {
  if (n < 1 || n >= 1000) return String(n);
  const hundreds = ["", "ק", "ר", "ש", "ת", "תק", "תר", "תש", "תת", "תתק"];
  const tens = ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"];
  const ones = ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"];
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (rest === 15) return hundreds[h] + "טו";
  if (rest === 16) return hundreds[h] + "טז";
  return hundreds[h] + tens[Math.floor(rest / 10)] + ones[rest % 10];
}

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function toWords(n: number): string {
  if (n < 0 || n >= 1_000_000) return String(n);
  if (n < 20) return UNITS[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + UNITS[n % 10] : "");
  if (n < 1000) return UNITS[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + toWords(n % 100) : "");
  return toWords(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + toWords(n % 1000) : "");
}

const ORDINAL_WORDS: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };

function toOrdinalWords(n: number): string {
  const words = toWords(n);
  return words.replace(/([a-z]+)$/, (w) => ORDINAL_WORDS[w] ?? (w.endsWith("y") ? w.slice(0, -1) + "ieth" : w + "th"));
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Map Symbol/Wingdings private-use bullet glyphs to Unicode. */
export function normalizeBullet(text: string, font?: string): string {
  return mapSymbolText(font, text);
}

// ---------------------------------------------------------------------------
// Counter engine
// ---------------------------------------------------------------------------

export interface NumberLabel {
  text: string;
  level: LevelDef;
  numId: string;
  ilvl: number;
}

/**
 * Walk paragraphs in document order and call `next(numId, ilvl)` for each
 * numbered paragraph. Counters are shared per abstract numbering (as in Word),
 * and a `w:num` with a `startOverride` restarts its levels on first use.
 */
export class NumberingTracker {
  private counters = new Map<string, number[]>();
  private seenNums = new Set<string>();

  constructor(private readonly numbering: Numbering, private readonly resolveNumStyle?: (styleId: string) => string | undefined) {}

  abstractFor(numId: string): AbstractNum | undefined {
    const inst = this.numbering.nums.get(numId);
    if (!inst) return undefined;
    let abs = this.numbering.abstracts.get(inst.abstractNumId);
    // A numStyleLink points at a numbering style whose numId holds the real definition.
    for (let guard = 0; abs?.numStyleLink && this.resolveNumStyle && guard < 5; guard++) {
      const linkedNumId = this.resolveNumStyle(abs.numStyleLink);
      const linked = linkedNumId ? this.numbering.nums.get(linkedNumId) : undefined;
      const next = linked ? this.numbering.abstracts.get(linked.abstractNumId) : undefined;
      if (!next || next === abs) break;
      abs = next;
    }
    return abs;
  }

  levelDef(numId: string, ilvl: number): LevelDef | undefined {
    const inst = this.numbering.nums.get(numId);
    return inst?.overrides.get(ilvl)?.lvl ?? this.abstractFor(numId)?.levels.get(ilvl);
  }

  next(numId: string, ilvl: number): NumberLabel | null {
    if (numId === "0") return null;
    const inst = this.numbering.nums.get(numId);
    const abs = this.abstractFor(numId);
    if (!inst || !abs) return null;
    const level = this.levelDef(numId, ilvl);
    if (!level) return null;

    const key = abs.id;
    let c = this.counters.get(key);
    if (!c) {
      c = [];
      this.counters.set(key, c);
    }
    if (!this.seenNums.has(numId)) {
      this.seenNums.add(numId);
      for (const [lv, o] of inst.overrides) {
        if (o.startOverride !== undefined) c[lv] = o.startOverride - 1;
      }
    }
    const start = (lv: number) => this.levelDef(numId, lv)?.start ?? 1;
    c[ilvl] = c[ilvl] === undefined ? start(ilvl) : c[ilvl] + 1;
    // Restart deeper levels.
    for (let lv = ilvl + 1; lv < 9; lv++) {
      const d = this.levelDef(numId, lv);
      if (d?.lvlRestart === 0) continue;
      if (d?.lvlRestart !== undefined && d.lvlRestart - 1 < ilvl) continue;
      c[lv] = undefined as unknown as number;
    }

    let text: string;
    if (level.numFmt === "bullet") {
      const rFonts = getProp(level.rPr, "w:rFonts");
      text = normalizeBullet(level.lvlText, attr(rFonts, "w:ascii") ?? attr(rFonts, "w:hAnsi"));
    } else {
      text = level.lvlText.replace(/%(\d)/g, (_, d: string) => {
        const lv = parseInt(d, 10) - 1;
        const def = this.levelDef(numId, lv);
        const value = c![lv] ?? start(lv);
        const fmt = level.isLgl && lv !== ilvl ? "decimal" : def?.numFmt ?? "decimal";
        return formatNumber(value, level.isLgl ? (fmt === "decimalZero" ? fmt : "decimal") : fmt);
      });
    }
    return { text, level, numId, ilvl };
  }
}

// ---------------------------------------------------------------------------
// Creating list definitions (used by the editor's bullet / number buttons)
// ---------------------------------------------------------------------------

export type ListKind = "bullet" | "decimal" | "legal";

const BULLETS = ["\u2022", "o", "\u25AA"];
const NUMBER_PATTERN: [string, string][] = [
  ["decimal", "%1."], ["lowerLetter", "%2."], ["lowerRoman", "%3."],
  ["decimal", "%4."], ["lowerLetter", "%5."], ["lowerRoman", "%6."],
  ["decimal", "%7."], ["lowerLetter", "%8."], ["lowerRoman", "%9."],
];

function levelXml(ilvl: number, kind: ListKind, start: number): XElement {
  const left = 720 * (ilvl + 1);
  let fmt: string;
  let text: string;
  if (kind === "bullet") {
    fmt = "bullet";
    text = BULLETS[ilvl % 3];
  } else if (kind === "legal") {
    fmt = "decimal";
    text = Array.from({ length: ilvl + 1 }, (_, i) => `%${i + 1}`).join(".") + (ilvl === 0 ? "." : "");
  } else {
    [fmt, text] = NUMBER_PATTERN[ilvl];
  }
  return el("w:lvl", { "w:ilvl": String(ilvl) }, [
    el("w:start", { "w:val": String(ilvl === 0 ? start : 1) }),
    el("w:numFmt", { "w:val": fmt }),
    el("w:lvlText", { "w:val": text }),
    el("w:lvlJc", { "w:val": "left" }),
    el("w:pPr", null, [el("w:ind", { "w:left": String(left), "w:hanging": String(kind === "legal" ? Math.min(720, 360 + 144 * ilvl) : 360) })]),
    ...(kind === "bullet" && ilvl % 3 === 1 ? [el("w:rPr", null, [el("w:rFonts", { "w:ascii": "Courier New", "w:hAnsi": "Courier New", "w:cs": "Courier New", "w:hint": "default" })])] : []),
  ]);
}

/**
 * Add a new abstractNum + num to a numbering.xml root (mutates `root`) and
 * return the new numId. The first level counts from `start`.
 * `ids` is the package's id source, if it has one.
 */
export function addList(root: XElement, kind: ListKind, start = 1, ids?: IdSource): string {
  const kids = root.c ?? [];
  const absIds = elements(root, "w:abstractNum").map((a) => parseInt(attr(a, "w:abstractNumId") ?? "0", 10));
  const numIds = elements(root, "w:num").map((n) => parseInt(attr(n, "w:numId") ?? "0", 10));
  const absId = String(ids ? ids.next((i) => absIds.includes(i)) : Math.max(-1, ...absIds) + 1);
  const numId = String(ids ? ids.next((i) => numIds.includes(i)) : Math.max(0, ...numIds) + 1);
  const abs = el("w:abstractNum", { "w:abstractNumId": absId }, [
    el("w:multiLevelType", { "w:val": kind === "bullet" ? "hybridMultilevel" : "multilevel" }),
    ...Array.from({ length: 9 }, (_, i) => levelXml(i, kind, start)),
  ]);
  const num = el("w:num", { "w:numId": numId }, [el("w:abstractNumId", { "w:val": absId })]);
  // All abstractNums must precede all nums.
  const firstNum = kids.findIndex((k) => typeof k !== "string" && (k.n === "w:num" || k.n === "w:numIdMacAtCleanup"));
  const at = firstNum < 0 ? kids.length : firstNum;
  root.c = [...kids.slice(0, at), abs, ...kids.slice(at)];
  const k2 = root.c;
  const cleanup = k2.findIndex((k) => typeof k !== "string" && k.n === "w:numIdMacAtCleanup");
  if (cleanup < 0) root.c = [...k2, num];
  else root.c = [...k2.slice(0, cleanup), num, ...k2.slice(cleanup)];
  return numId;
}

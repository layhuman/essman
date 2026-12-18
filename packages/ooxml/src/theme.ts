/** Theme fonts & colors (word/theme/theme1.xml). */
import { type XElement, child, attr, elements, findDeep } from "./xml.js";

export interface Theme {
  majorFont?: string;
  minorFont?: string;
  majorEastAsia?: string;
  minorEastAsia?: string;
  colors: Record<string, string>;
}

export const EMPTY_THEME: Theme = { colors: {} };

export function parseTheme(root: XElement | undefined): Theme {
  if (!root) return EMPTY_THEME;
  const theme: Theme = { colors: {} };
  const fontScheme = findDeep(root, "a:fontScheme");
  const major = child(fontScheme, "a:majorFont");
  const minor = child(fontScheme, "a:minorFont");
  theme.majorFont = attr(child(major, "a:latin"), "typeface");
  theme.minorFont = attr(child(minor, "a:latin"), "typeface");
  theme.majorEastAsia = attr(child(major, "a:ea"), "typeface") || undefined;
  theme.minorEastAsia = attr(child(minor, "a:ea"), "typeface") || undefined;
  const clr = findDeep(root, "a:clrScheme");
  for (const c of elements(clr)) {
    const name = c.n.replace(/^a:/, "");
    const v = elements(c)[0];
    const hex = attr(v, "val") ?? attr(v, "lastClr");
    if (hex) theme.colors[name] = hex;
  }
  return theme;
}

/** Map a w:themeColor value to the theme's color scheme slot. */
export function themeColor(theme: Theme, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const map: Record<string, string> = {
    text1: "dk1", text2: "dk2", background1: "lt1", background2: "lt2",
    dark1: "dk1", dark2: "dk2", light1: "lt1", light2: "lt2",
  };
  return theme.colors[map[name] ?? name];
}

/** Resolve a w:rFonts theme attribute (majorHAnsi, minorAscii, ...) to a typeface. */
export function themeFont(theme: Theme, ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  if (ref.startsWith("major")) return ref.includes("EastAsia") ? theme.majorEastAsia ?? theme.majorFont : theme.majorFont;
  if (ref.startsWith("minor")) return ref.includes("EastAsia") ? theme.minorEastAsia ?? theme.minorFont : theme.minorFont;
  return undefined;
}

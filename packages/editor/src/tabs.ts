/**
 * Word tab stops on top of the browser's text layout.
 *
 * Each "\t" is wrapped (by an inline decoration) in an inline-block whose
 * width is set after layout so the following text lands where Word puts it:
 * custom stops (left/center/right/decimal, with leaders), the hanging indent,
 * then default stops. All positions are measured from the paragraph's margin.
 */

import { lookUp } from "@essman/model";

export interface TabData {
  stops: { pos: number; align: string; leader: string }[];
  defaultStop: number;
  /** Left indent in pt when the paragraph has a hanging indent (an implicit stop). */
  hangingStop?: number;
}

export const TAB_DATA_ATTR = "data-essman-tabs";

const PX_PER_PT = 96 / 72;

const LEADER_CSS: Record<string, string> = {
  dot: "background:radial-gradient(circle,currentColor .6px,transparent .9px) 0 calc(100% - .2em)/.33em .33em repeat-x",
  middleDot: "background:radial-gradient(circle,currentColor .6px,transparent .9px) 0 55%/.33em .33em repeat-x",
  hyphen: "background:linear-gradient(90deg,currentColor 55%,transparent 55%) 0 calc(100% - .38em)/.5em 1px repeat-x",
  underscore: "border-bottom:1px solid currentColor",
  heavy: "border-bottom:2px solid currentColor",
};

/**
 * Size every tab under `root`. Widths are written as rules in `sheet` keyed by
 * each tab's `data-tab` id, never as attributes: ProseMirror would treat an
 * attribute change on its own DOM as an edit and redraw it.
 */
export function fitTabs(root: HTMLElement, sheet: CSSStyleSheet): void {
  const scope = root.dataset.tabScope ?? "";
  const paras = [...root.querySelectorAll<HTMLElement>(`[${TAB_DATA_ATTR}]`)];
  // Remove this root's previous rules.
  for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
    if ((sheet.cssRules[i] as CSSStyleRule).selectorText?.includes(`[data-tab-scope="${scope}"]`)) sheet.deleteRule(i);
  }
  if (!paras.length || typeof root.getBoundingClientRect !== "function") return;
  const sel = (id?: string) => `[data-tab-scope="${scope}"] .essman-tab${id === undefined ? "" : `[data-tab="${id}"]`}`;
  // Collapse every tab so lines are laid out without stale widths.
  sheet.insertRule(`${sel()}{width:0;tab-size:0}`, sheet.cssRules.length);
  paras.forEach((p) => {
    const tabs = [...p.querySelectorAll<HTMLElement>(".essman-tab[data-tab]")].filter((t) => t.closest(`[${TAB_DATA_ATTR}]`) === p);
    if (!tabs.length) return;
    let data: TabData;
    try {
      data = JSON.parse(p.getAttribute(TAB_DATA_ATTR)!);
    } catch {
      return;
    }
    const scale = p.offsetWidth ? p.getBoundingClientRect().width / p.offsetWidth : 1;
    const pxPerPt = PX_PER_PT * scale;
    const lastCustom = data.stops.length ? data.stops[data.stops.length - 1].pos : 0;
    tabs.forEach((tab, k) => {
      // Sequential: each tab's position depends on the widths set before it.
      const origin = p.getBoundingClientRect().left;
      const x0 = (tab.getBoundingClientRect().left - origin) / pxPerPt;
      const candidates: { pos: number; align: string; leader: string }[] = data.stops.filter((s) => s.pos > x0 + 0.25);
      if (data.hangingStop !== undefined && data.hangingStop > x0 + 0.25) candidates.push({ pos: data.hangingStop, align: "left", leader: "none" });
      candidates.sort((a, b) => a.pos - b.pos);
      let stop = candidates[0];
      if (!stop) {
        // Default stops exist only to the right of the last custom stop.
        const base = Math.max(x0, lastCustom);
        const def = data.defaultStop || 36;
        stop = { pos: (Math.floor(base / def + 1e-6) + 1) * def, align: "left", leader: "none" };
      }
      let width = stop.pos - x0;
      if (stop.align !== "left" && stop.align !== "num") {
        const seg = segmentWidth(tab, tabs[k + 1], p, stop.align === "decimal") / pxPerPt;
        width -= stop.align === "center" ? seg / 2 : seg;
      }
      const leader = lookUp(LEADER_CSS, stop.leader) ?? "";
      sheet.insertRule(`${sel(tab.dataset.tab)}{width:${Math.max(0, width).toFixed(2)}pt;${leader}}`, sheet.cssRules.length);
    });
  });
}

/** Width of the text after `tab` up to the next tab (or the decimal point). */
function segmentWidth(tab: HTMLElement, next: HTMLElement | undefined, p: HTMLElement, decimal: boolean): number {
  const range = document.createRange();
  range.setStartAfter(tab);
  if (next) range.setEndBefore(next);
  else range.setEnd(p, p.childNodes.length);
  if (decimal) {
    // Find the first '.' in the segment and measure up to it.
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!range.intersectsNode(node)) continue;
      const text = node.textContent ?? "";
      const start = node === range.startContainer ? range.startOffset : 0;
      const idx = text.indexOf(".", start);
      if (idx >= 0) {
        range.setEnd(node, idx);
        break;
      }
    }
  }
  const rects = [...range.getClientRects()];
  if (!rects.length) return 0;
  // Only the part on the tab's line counts.
  const top = tab.getBoundingClientRect().top;
  const onLine = rects.filter((r) => Math.abs(r.top - top) < r.height);
  if (!onLine.length) return 0;
  return Math.max(...onLine.map((r) => r.right)) - Math.min(...onLine.map((r) => r.left));
}

/**
 * Canonical form of WordprocessingML for fidelity comparisons.
 *
 * Only differences with no effect on rendering or behaviour are normalised:
 *  - revision-save ids on runs (w:rsidR, w:rsidRPr, ...),
 *  - spell/grammar markers (w:proofErr) and layout caches (w:lastRenderedPageBreak),
 *  - how text is split across runs with identical formatting,
 *  - xml:space on w:t.
 */
import { type XElement, type XNode, parseXml, serializeNode, xmlEqual, isElement } from "@essman/ooxml";

const DROP = new Set(["w:proofErr", "w:lastRenderedPageBreak"]);

export function canonicalize(xml: string): string {
  return serializeNode(norm(parseXml(xml).root) as XElement);
}

function norm(n: XNode): XNode {
  if (typeof n === "string") return n;
  let a = n.a;
  if (n.n === "w:r" && a) a = undefined;
  if (n.n === "w:t" || n.n === "w:delText" || n.n === "w:instrText") {
    if (a) {
      const { ["xml:space"]: _s, ...rest } = a;
      a = Object.keys(rest).length ? rest : undefined;
    }
  }
  let kids = (n.c ?? []).filter((c) => !(isElement(c) && DROP.has(c.n))).map(norm);
  // Drop empty w:rPr in runs.
  if (n.n === "w:r") kids = kids.filter((c) => !(isElement(c) && c.n === "w:rPr" && !c.c?.length));
  kids = mergeRuns(kids);
  if (n.n === "w:r") kids = mergeTexts(kids);
  const out: XElement = { n: n.n };
  if (a && Object.keys(a).length) out.a = a;
  if (kids.length) out.c = kids;
  return out;
}

function rPrOf(r: XElement): XElement | undefined {
  return r.c?.find((c): c is XElement => isElement(c) && c.n === "w:rPr");
}

function mergeRuns(kids: XNode[]): XNode[] {
  const out: XNode[] = [];
  for (const k of kids) {
    const last = out[out.length - 1];
    if (isElement(k) && k.n === "w:r" && isElement(last) && last.n === "w:r" && xmlEqual(rPrOf(k) ?? { n: "w:rPr" }, rPrOf(last) ?? { n: "w:rPr" })) {
      const body = (k.c ?? []).filter((c) => !(isElement(c) && c.n === "w:rPr"));
      out[out.length - 1] = { ...last, c: [...(last.c ?? []), ...body] };
    } else out.push(k);
  }
  return out;
}

function mergeTexts(kids: XNode[]): XNode[] {
  const out: XNode[] = [];
  for (const k of kids) {
    const last = out[out.length - 1];
    if (isElement(k) && isElement(last) && (k.n === "w:t" || k.n === "w:delText") && last.n === k.n) {
      const text = ((last.c?.[0] as string) ?? "") + ((k.c?.[0] as string) ?? "");
      out[out.length - 1] = { n: k.n, c: text ? [text] : undefined } as XElement;
    } else out.push(k);
  }
  return out;
}

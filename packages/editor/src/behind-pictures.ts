/**
 * Selecting a picture behind the text (`wp:anchor` with `behindDoc="1"`).
 *
 * Such a picture has `z-index: -1` inside the editor's stacking context, so
 * the paragraph above it receives pointer events across its whole width.
 * `pictureBehindAt` walks `elementsFromPoint` past blank space to find it,
 * checking character rectangles because a `<p>` spans the full line even where
 * no text is drawn.
 */
import { NodeSelection, Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

function isTransparent(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (!v || v === "transparent" || v === "initial" || v === "none") return true;
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/.exec(v);
  if (rgba) return parseFloat(rgba[1]) === 0;
  return false;
}

function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const withPos = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const pos = withPos.caretPositionFromPoint?.(x, y);
  if (pos) return { node: pos.offsetNode, offset: pos.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  if (range) return { node: range.startContainer, offset: range.startOffset };
  return null;
}

function charContains(doc: Document, node: Text, start: number, end: number, x: number, y: number): boolean {
  const ch = node.data.slice(start, end);
  if (ch === "\t" || ch === "\n" || ch === "\r") return false;
  const range = doc.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  for (const r of range.getClientRects()) {
    if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      return true;
    }
  }
  return false;
}

/** True when a real character (including spaces between words, excluding tabs) lies under `(x, y)`. */
function hasTextAt(doc: Document, root: Element, x: number, y: number): boolean {
  const caret = caretAt(doc, x, y);
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return false;
  const parent = caret.node.parentElement;
  if (!parent || !root.contains(parent) || parent.closest(".essman-tab")) return false;
  const text = caret.node as Text;
  const len = text.data.length;
  if (caret.offset > 0 && charContains(doc, text, caret.offset - 1, caret.offset, x, y)) return true;
  if (caret.offset < len && charContains(doc, text, caret.offset, caret.offset + 1, x, y)) return true;
  return false;
}

/**
 * The document position of a picture behind the text at viewport point
 * `(x, y)` inside `view`, or null when none is there or something visible
 * (text, another inline object or label, or shading) lies over it.
 */
export function pictureBehindAt(view: EditorView, x: number, y: number): number | null {
  const doc = view.dom.ownerDocument;
  const stack = doc.elementsFromPoint(x, y);
  let boxIdx = -1;
  let box: HTMLElement | null = null;
  for (let i = 0; i < stack.length; i++) {
    const el = stack[i];
    if (!view.dom.contains(el)) continue;
    const candidate = el.closest<HTMLElement>(".essman-anchor-abs");
    if (candidate && view.dom.contains(candidate) && candidate.style.zIndex === "-1") {
      boxIdx = i;
      box = candidate;
      break;
    }
  }
  if (!box || boxIdx < 0) return null;
  const pic = box.closest<HTMLElement>(".essman-picture");
  if (!pic || !view.dom.contains(pic)) return null;

  const win = doc.defaultView ?? window;
  for (let i = 0; i < boxIdx; i++) {
    const el = stack[i];
    if (el === view.dom || !view.dom.contains(el)) continue;
    const hit = el.closest(".essman-picture, .essman-opaque, .essman-num, .essman-note-ref, .essman-anchor, img");
    if (hit && view.dom.contains(hit) && hit !== pic && hit !== box) return null;
    const cs = win.getComputedStyle(el);
    if (!isTransparent(cs.backgroundColor)) return null;
    if (el.tagName === "P" && !isTransparent(cs.getPropertyValue("--ps"))) return null;
  }

  if (hasTextAt(doc, view.dom, x, y)) return null;

  const pos = view.posAtDOM(pic, 0);
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "opaque_inline") return null;
  return pos;
}

/**
 * Selects a picture behind the text on a plain primary click where nothing
 * visible lies over it. Finds the picture at `mousedown` (before the browser
 * may scroll the view sideways between press and release) and selects it in
 * `handleClick` so dragging over the picture still selects text.
 */
export function behindPicturesPlugin(): Plugin {
  let pressed: { doc: EditorView["state"]["doc"]; pos: number } | null = null;
  return new Plugin({
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          pressed = null;
          if (event.button !== 0 || event.shiftKey) return false;
          const pos = pictureBehindAt(view, event.clientX, event.clientY);
          if (pos !== null) pressed = { doc: view.state.doc, pos };
          return false;
        },
      },
      handleClick(view, _pos, event) {
        const hit = pressed;
        pressed = null;
        if (event.button !== 0 || event.shiftKey) return false;
        if (!hit || hit.doc !== view.state.doc) return false;
        const node = view.state.doc.nodeAt(hit.pos);
        if (!node || node.type.name !== "opaque_inline") return false;
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, hit.pos)).setMeta("pointer", true));
        return true;
      },
    },
  });
}

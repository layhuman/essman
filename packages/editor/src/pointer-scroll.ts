/**
 * Keep the scroll position steady when a click lands on a visible point.
 *
 * `prosemirror-view`'s `MouseDown.select` dispatches
 * `tr.setSelection(...).setMeta("pointer", true).scrollIntoView()` on
 * `mousedown` (and on `mouseup` when clicking inside an existing selection).
 * In a viewport narrower than the page, placing the caret at the snapped
 * position (for example a paragraph's top spacing or blank space right of a
 * short line) can cause `scrollRectIntoView` to yank `.essman-root` sideways
 * between press and release.
 *
 * This plugin suppresses `handleScrollToSelection` for those pointer
 * transactions as long as the click started at a visible point and has not
 * turned into a drag (> 8 px movement, matching ProseMirror's drag threshold).
 * Keyboard navigation, drag-to-scroll, and programmatic scrolling still run.
 */
import { Plugin, PluginKey } from "prosemirror-state";

interface PointerPress {
  x: number;
  y: number;
  visible: boolean;
  dragged: boolean;
}

const DRAG_THRESHOLD_PX = 8;
const pointerScrollKey = new PluginKey<boolean>("pointerScroll");

function isPointVisible(el: Element, x: number, y: number): boolean {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  if (!win) return false;
  if (x < 0 || x > win.innerWidth || y < 0 || y > win.innerHeight) return false;
  let node: Element | null = el.parentElement;
  while (node && node !== doc.documentElement) {
    if (node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight) {
      const rect = node.getBoundingClientRect();
      if (x < rect.left || x > rect.left + node.clientWidth || y < rect.top || y > rect.top + node.clientHeight) {
        return false;
      }
    }
    node = node.parentElement;
  }
  return true;
}

/**
 * Suppresses ProseMirror's pointer `scrollIntoView` when the user clicks at a
 * point that is already visible in the window and every scrollable ancestor.
 */
export function pointerScrollPlugin(): Plugin<boolean> {
  let press: PointerPress | null = null;

  return new Plugin<boolean>({
    key: pointerScrollKey,
    state: {
      init: () => false,
      apply(tr) {
        return Boolean(tr.getMeta("pointer") && tr.scrolledIntoView && press && press.visible && !press.dragged);
      },
    },
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          if (event.button !== 0) {
            press = null;
            return false;
          }
          press = {
            x: event.clientX,
            y: event.clientY,
            visible: isPointVisible(view.dom, event.clientX, event.clientY),
            dragged: false,
          };
          return false;
        },
      },
      handleScrollToSelection(view) {
        return pointerScrollKey.getState(view.state) === true;
      },
    },
    view(editorView) {
      const doc = editorView.dom.ownerDocument;
      const win = doc.defaultView;
      const onMouseMove = (event: MouseEvent) => {
        if (!press || (event.buttons & 1) === 0) return;
        if (Math.abs(event.clientX - press.x) > DRAG_THRESHOLD_PX || Math.abs(event.clientY - press.y) > DRAG_THRESHOLD_PX) {
          press.dragged = true;
        }
      };
      const clear = () => {
        press = null;
      };
      doc.addEventListener("mousemove", onMouseMove, true);
      doc.addEventListener("pointercancel", clear, true);
      win?.addEventListener("blur", clear);
      return {
        destroy() {
          doc.removeEventListener("mousemove", onMouseMove, true);
          doc.removeEventListener("pointercancel", clear, true);
          win?.removeEventListener("blur", clear);
        },
      };
    },
  });
}

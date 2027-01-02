/** Other people's cursors in a shared document. */
import * as Y from "yjs";
import type { Plugin } from "prosemirror-state";
import type { Awareness } from "y-protocols/awareness";
import { yCursorPlugin, defaultCursorBuilder, defaultSelectionBuilder } from "y-prosemirror";

interface CursorUser { name: string; color: string }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const textOrNone = (v: unknown) => v == null || typeof v === "string";
const idOrNone = (v: unknown) => v == null || (isObject(v) && [v.client, v.clock].every((n) => Number.isSafeInteger(n) && (n as number) >= 0));

const isCursor = (v: unknown, ydoc: Y.Doc) => isObject(v) && isPosition(v.anchor, ydoc) && isPosition(v.head, ydoc);

/** True for a position that Yjs can look up. It may point at something that is gone. */
function isPosition(v: unknown, ydoc: Y.Doc): boolean {
  if (!isObject(v) || !idOrNone(v.type) || !idOrNone(v.item) || !textOrNone(v.tname) || !(v.assoc == null || Number.isInteger(v.assoc))) return false;
  try {
    Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(v), ydoc);
    return true;
  } catch {
    return false;
  }
}

/** Six hex digits, which is all y-prosemirror supports, or its default. */
const safe = (user: CursorUser): CursorUser => ({ ...user, color: /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#ffa500" });

/** `awareness`, which leaves out this person's own cursor when its state is not complete. */
function withOwnCursorChecked(awareness: Awareness, ydoc: Y.Doc): Awareness {
  const getLocalState = (): Record<string, unknown> | null => {
    const state = awareness.getLocalState();
    return isObject(state) && state.cursor != null && !isCursor(state.cursor, ydoc) ? { ...state, cursor: null } : state;
  };
  return Object.create(awareness, { getLocalState: { value: getLocalState } });
}

/** Draw the cursors of `awareness`, except those whose state is not complete. */
export function cursorsPlugin(awareness: Awareness, ydoc: Y.Doc): Plugin {
  return yCursorPlugin(withOwnCursorChecked(awareness, ydoc), {
    awarenessStateFilter: (mine: number, theirs: number, state: unknown) => {
      if (mine === theirs || !isObject(state)) return false;
      const { user, cursor } = state;
      if (user != null && !(isObject(user) && textOrNone(user.name) && textOrNone(user.color))) return false;
      return isCursor(cursor, ydoc);
    },
    cursorBuilder: (user: CursorUser) => defaultCursorBuilder(safe(user)),
    selectionBuilder: (user: CursorUser) => defaultSelectionBuilder(safe(user)),
  });
}

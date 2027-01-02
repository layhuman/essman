/**
 * Keeps inline atoms' marks and their `m` mirror attribute in step.
 *
 * Local edits (e.g. making a selection bold that contains a picture) update
 * the attribute from the marks; remote edits from Yjs, which carry only the
 * attribute, restore the marks.
 */
import { Plugin, type Transaction } from "prosemirror-state";
import { ySyncPluginKey } from "y-prosemirror";
import { ATOM_MARKS_ATTR, hasAtomMarks, hasUnknownAtomMarks, atomMarksInSync, atomMarksFromAttr, marksToJSON } from "@essman/model";

const isRemote = (tr: Transaction) => {
  const meta = tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined;
  return !!meta?.isChangeOrigin;
};

export function atomMarksPlugin(): Plugin {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const remote = trs.some(isRemote);
      const tr = state.tr;
      let changed = false;
      state.doc.descendants((node, pos) => {
        if (node.isTextblock) {
          node.forEach((child, offset) => {
            if (!hasAtomMarks(child) || hasUnknownAtomMarks(child) || atomMarksInSync(child)) return;
            const at = pos + 1 + offset;
            if (remote) {
              for (const m of child.marks) tr.removeNodeMark(at, m);
              for (const m of atomMarksFromAttr(child)) tr.addNodeMark(at, m);
            } else {
              tr.setNodeAttribute(at, ATOM_MARKS_ATTR, marksToJSON(child.marks));
            }
            changed = true;
          });
          return false;
        }
        return true;
      });
      if (!changed) return null;
      tr.setMeta("addToHistory", false);
      return tr;
    },
  });
}

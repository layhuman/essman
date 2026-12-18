/** Table navigation and row commands. */
import { type Command, TextSelection, type EditorState } from "prosemirror-state";
import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { removeProp } from "@essman/ooxml";
import { schema } from "@essman/model";


function cellDepth($pos: ResolvedPos): number {
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === "table_cell") return d;
  return -1;
}

/** A copy of a row with empty cells (keeping widths/shading, dropping merges). */
function emptyRowLike(row: PMNode): PMNode {
  const cells: PMNode[] = [];
  row.forEach((cell) => {
    const tcPr = cell.attrs.tcPr ? removeProp(cell.attrs.tcPr, "w:vMerge") : null;
    const first = cell.firstChild;
    const para = schema.nodes.paragraph.create(first?.type.name === "paragraph" ? { pPr: first.attrs.pPr } : null);
    cells.push(schema.nodes.table_cell.create({ tcPr }, para));
  });
  return schema.nodes.table_row.create({ trPr: row.attrs.trPr ? removeProp(row.attrs.trPr, "w:tblHeader") : null }, cells);
}

/** Tab / Shift-Tab: move to the next / previous cell; Tab in the last cell adds a row. */
export function goToCell(dir: 1 | -1): Command {
  return (state, dispatch) => {
    const $from = state.selection.$from;
    const d = cellDepth($from);
    if (d < 0) return false;
    const tableDepth = d - 2;
    const table = $from.node(tableDepth);
    const tableStart = $from.start(tableDepth);
    // Collect start positions of all cells in order.
    const cells: number[] = [];
    table.forEach((row, rowOff) => {
      row.forEach((_cell, cellOff) => cells.push(tableStart + rowOff + 1 + cellOff));
    });
    const current = $from.before(d);
    const idx = cells.indexOf(current);
    const target = idx + dir;
    if (!dispatch) return true;
    if (target < 0) return true;
    if (target >= cells.length) {
      const lastRow = table.lastChild!;
      const insertAt = $from.end(tableDepth);
      const tr = state.tr.insert(insertAt, emptyRowLike(lastRow));
      tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 3)));
      dispatch(tr.scrollIntoView());
      return true;
    }
    const $cell = state.doc.resolve(cells[target] + 1);
    const tr = state.tr.setSelection(TextSelection.near($cell));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

function rowContext(state: EditorState) {
  const $from = state.selection.$from;
  const d = cellDepth($from);
  if (d < 0) return null;
  return { $from, rowDepth: d - 1, tableDepth: d - 2 };
}

export const addRowAfter: Command = (state, dispatch) => {
  const c = rowContext(state);
  if (!c) return false;
  if (dispatch) {
    const row = c.$from.node(c.rowDepth);
    dispatch(state.tr.insert(c.$from.after(c.rowDepth), emptyRowLike(row)));
  }
  return true;
};

export const addRowBefore: Command = (state, dispatch) => {
  const c = rowContext(state);
  if (!c) return false;
  if (dispatch) {
    const row = c.$from.node(c.rowDepth);
    dispatch(state.tr.insert(c.$from.before(c.rowDepth), emptyRowLike(row)));
  }
  return true;
};

export const deleteRow: Command = (state, dispatch) => {
  const c = rowContext(state);
  if (!c) return false;
  const table = c.$from.node(c.tableDepth);
  if (dispatch) {
    if (table.childCount === 1) dispatch(state.tr.delete(c.$from.before(c.tableDepth), c.$from.after(c.tableDepth)));
    else dispatch(state.tr.delete(c.$from.before(c.rowDepth), c.$from.after(c.rowDepth)));
  }
  return true;
};

export const deleteTable: Command = (state, dispatch) => {
  const c = rowContext(state);
  if (!c) return false;
  if (dispatch) {
    const tr = state.tr.replaceWith(c.$from.before(c.tableDepth), c.$from.after(c.tableDepth), schema.nodes.paragraph.create());
    dispatch(tr);
  }
  return true;
};

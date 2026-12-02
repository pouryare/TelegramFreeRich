/**
 * Table paste — writes a clipboard matrix into the table the caret is in.
 *
 * Why this exists: the stock paste hands the clipboard to ProseMirror, which
 * (for a one-cell target) repeats the whole pasted slice in every cell and
 * never grows the table. Here the clipboard is parsed into a matrix first
 * (`shared/table-paste.js`), the table is grown to fit, and each value lands in
 * its own cell — all in ONE transaction, so a single undo reverts the paste.
 *
 * @module renderer/lib/table-paste
 */

import { Fragment } from '@tiptap/pm/model';
import { TableMap, cellAround } from '@tiptap/pm/tables';
import {
  MAX_PASTE_COLUMNS,
  MAX_PASTE_ROWS,
  parseClipboardTable,
} from '../../shared/table-paste.js';

/**
 * Where the paste starts: the table and the top-left cell of the selection.
 * @param {import('@tiptap/pm/state').EditorState} state
 * @returns {{ table: object, tableStart: number, row: number, col: number }|null}
 */
function pasteOrigin(state) {
  const { selection } = state;
  // A CellSelection already points at cells (`$anchorCell` / `$headCell` sit
  // just before a cell); a text selection has to be walked up to its cell.
  // The paste starts at the top-left cell of whatever is selected.
  const $anchor = selection.$anchorCell || cellAround(selection.$from);
  const $head = selection.$headCell || $anchor;
  if (!$anchor || !$head) return null;

  const table = $anchor.node(-1);
  const tableStart = $anchor.start(-1);
  const map = TableMap.get(table);
  const a = map.findCell($anchor.pos - tableStart);
  const h = map.findCell($head.pos - tableStart);
  return { table, tableStart, row: Math.min(a.top, h.top), col: Math.min(a.left, h.left) };
}

/**
 * Cell contents for one pasted value: a paragraph, with hard breaks where the
 * source cell had line breaks.
 * @param {import('@tiptap/pm/model').Schema} schema
 * @param {string} value
 */
function cellContent(schema, value) {
  const { paragraph, hardBreak } = schema.nodes;
  const lines = String(value).split('\n');
  const inline = [];
  lines.forEach((line, i) => {
    if (i > 0 && hardBreak) inline.push(hardBreak.create());
    if (line) inline.push(schema.text(line));
  });
  return paragraph.create(null, inline);
}

/**
 * Write `matrix` into the table at the selection, growing it when needed.
 *
 * The whole new table is built as one node and swapped in with a single
 * `replaceWith`, rather than grown with the low-level `addRow(tr, …)` /
 * `addColumn(tr, …)` helpers. Those mutate the transaction as they go, which
 * invalidates the table node identity and the cached start offset, so a second
 * call resolves its positions against a stale document and throws
 * "RangeError: Position N out of range". Building the node up front also makes
 * the paste exactly one step, so one undo reverts it.
 *
 * @param {import('@tiptap/pm/view').EditorView} view
 * @param {string[][]} matrix - Rectangular.
 * @param {{ onReject?: (reason: 'columns'|'rows'|'merged') => void }} [options]
 * @returns {boolean} true when the paste was handled (written, or refused with
 *   a reason); false when the caret is not in a table.
 */
export function pasteMatrixIntoTable(view, matrix, options = {}) {
  const { state } = view;
  const origin = pasteOrigin(state);
  if (!origin) return false;
  const reject = (reason) => {
    if (options.onReject) options.onReject(reason);
    return true;
  };

  const height = matrix.length;
  const width = matrix[0] ? matrix[0].length : 0;
  if (!height || !width) return false;

  const { table, tableStart } = origin;
  // Never shrink: a paste smaller than the table only fills what it covers.
  const needRows = Math.max(table.childCount, origin.row + height);
  const needCols = Math.max(TableMap.get(table).width, origin.col + width);
  // Refuse instead of truncating: half a spreadsheet is worse than none.
  if (needCols > MAX_PASTE_COLUMNS) return reject('columns');
  if (needRows > MAX_PASTE_ROWS) return reject('rows');

  const { schema } = state;
  const { tableCell, tableRow } = schema.nodes;
  const blankCell = () => tableCell.createAndFill();

  // 1. Grow: existing rows keep their cells (and so their content); only the
  //    missing cells and rows are appended, so growing never wipes content.
  const rows = [];
  for (let r = 0; r < needRows; r += 1) {
    const existing = r < table.childCount ? table.child(r) : null;
    if (!existing) {
      rows.push(tableRow.create(null, Array.from({ length: needCols }, blankCell)));
      continue;
    }
    const added = [];
    for (let c = existing.childCount; c < needCols; c += 1) added.push(blankCell());
    rows.push(existing.copy(existing.content.append(Fragment.fromArray(added))));
  }
  const grown = table.type.create(table.attrs, rows);

  // 2. Work out which cell of the grown table each pasted value belongs in.
  //    `TableMap` addresses a cell by its offset from the start of the table
  //    (the table's own open token included), and that offset is exactly how
  //    the cells are walked below, so it is used as the key directly.
  //
  //    Two slots resolving to the same cell means an existing merged cell is in
  //    the way — writing would silently drop one of the values, so refuse
  //    (nothing is applied).
  const grownMap = TableMap.get(grown);
  /** @type {Map<number, string>} */
  const targets = new Map();
  for (let r = 0; r < height; r += 1) {
    for (let c = 0; c < width; c += 1) {
      const pos = grownMap.map[(origin.row + r) * grownMap.width + origin.col + c];
      if (targets.has(pos)) return reject('merged');
      targets.set(pos, matrix[r][c]);
    }
  }

  // 3. Replace each targeted cell's content, then swap the finished table in
  //    one step.
  const filled = [];
  let tableOffset = 0;
  for (let r = 0; r < grown.childCount; r += 1) {
    const row = grown.child(r);
    const cells = [];
    let offset = tableOffset + 1; // the row's own open token
    for (let c = 0; c < row.childCount; c += 1) {
      const cell = row.child(c);
      const value = targets.get(offset);
      cells.push(value === undefined ? cell : cell.copy(Fragment.from(cellContent(schema, value))));
      offset += cell.nodeSize;
    }
    filled.push(row.copy(Fragment.fromArray(cells)));
    tableOffset += row.nodeSize;
  }
  const next = grown.type.create(grown.attrs, filled);

  // One replaceWith = one step, so a single undo reverts the whole paste.
  view.dispatch(
    state.tr
      .replaceWith(tableStart - 1, tableStart - 1 + table.nodeSize, next)
      .scrollIntoView(),
  );
  return true;
}

/**
 * ProseMirror `handlePaste` — takes over only when the caret is in a table and
 * the clipboard is tabular; everything else keeps the normal paste.
 *
 * @param {{ onReject?: (reason: string) => void, parse?: Function }} [options]
 * @returns {(view: object, event: ClipboardEvent) => boolean}
 */
export function createTablePasteHandler(options = {}) {
  return (view, event) => {
    const data = event && event.clipboardData;
    if (!data) return false;
    if (!pasteOrigin(view.state)) return false;

    const matrix = parseClipboardTable(
      { html: data.getData('text/html'), text: data.getData('text/plain') },
      { parse: options.parse },
    );
    if (!matrix) return false;

    const handled = pasteMatrixIntoTable(view, matrix, { onReject: options.onReject });
    if (handled) event.preventDefault();
    return handled;
  };
}
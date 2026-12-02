/**
 * Table paste: clipboard parsing (pure) and the ProseMirror write-back.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import {
  MAX_PASTE_COLUMNS,
  parseClipboardTable,
  parseHtmlTable,
  parseTsv,
  toRectangle,
} from '../../src/shared/table-paste.js';
import { createTablePasteHandler, pasteMatrixIntoTable } from '../../src/renderer/lib/table-paste.js';

// jsdom has no layout; ProseMirror asks for rects when a transaction scrolls
// the selection into view.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [];
  Range.prototype.getBoundingClientRect = () => ({
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    width: 0,
    height: 0,
  });
}

describe('parseTsv', () => {
  it('splits rows on newlines and columns on tabs', () => {
    expect(parseTsv('a\tb\tc\n1\t2\t3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('ignores the trailing newline Excel appends', () => {
    expect(parseTsv('a\tb\r\n1\t2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('keeps tabs, newlines and quotes inside quoted cells', () => {
    expect(parseTsv('a\t"x\ny"\t"say ""hi"""\n1\t\t3')).toEqual([
      ['a', 'x\ny', 'say "hi"'],
      ['1', '', '3'],
    ]);
  });

  it('keeps empty cells', () => {
    expect(parseTsv('\t\tc')).toEqual([['', '', 'c']]);
  });
});

describe('parseHtmlTable', () => {
  it('reads rows and cells, header cells included', () => {
    const html = '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>';
    expect(parseHtmlTable(html)).toEqual([
      ['A', 'B'],
      ['1', '2'],
    ]);
  });

  it('flattens merged cells into empty slots', () => {
    const html =
      '<table><tr><td colspan="2" rowspan="2">M</td><td>x</td></tr><tr><td>y</td></tr><tr><td>1</td><td>2</td><td>3</td></tr></table>';
    expect(toRectangle(parseHtmlTable(html))).toEqual([
      ['M', '', 'x'],
      ['', '', 'y'],
      ['1', '2', '3'],
    ]);
  });

  it('turns <br> into a line break and &nbsp; cells into empty ones', () => {
    const html = '<table><tr><td>a<br>b</td><td>&nbsp;</td></tr></table>';
    expect(parseHtmlTable(html)).toEqual([['a\nb', '']]);
  });

  it('is null without a table', () => {
    expect(parseHtmlTable('<p>hello</p>')).toBeNull();
  });
});

describe('parseClipboardTable', () => {
  it('prefers an HTML table over the plain text', () => {
    const matrix = parseClipboardTable({
      html: '<table><tr><td>h1</td><td>h2</td></tr></table>',
      text: 'ignored\ttext',
    });
    expect(matrix).toEqual([['h1', 'h2']]);
  });

  it('falls back to TSV and pads ragged rows', () => {
    expect(parseClipboardTable({ text: 'a\tb\tc\n1' })).toEqual([
      ['a', 'b', 'c'],
      ['1', '', ''],
    ]);
  });

  it('is null for ordinary text, URLs and multi-line prose', () => {
    expect(parseClipboardTable({ text: 'just a paragraph' })).toBeNull();
    expect(parseClipboardTable({ text: 'https://t.me/durov' })).toBeNull();
    expect(parseClipboardTable({ text: 'line one\nline two' })).toBeNull();
    expect(parseClipboardTable({})).toBeNull();
  });
});

/* ───────────── write-back into a real TipTap table ───────────── */

const editors = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

/** An editor holding a rows×cols table with the caret in the first cell. */
function tableEditor(rows, cols) {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, Table, TableRow, TableHeader, TableCell],
    content: '<p></p>',
  });
  editors.push(editor);
  editor.commands.insertTable({ rows, cols, withHeaderRow: false });
  let firstCell = null;
  editor.state.doc.descendants((node, pos) => {
    if (firstCell === null && node.type.name === 'tableCell') firstCell = pos;
  });
  editor.commands.setTextSelection(firstCell + 2);
  return editor;
}

/** The table as an array of arrays of cell text. */
function tableText(editor) {
  const out = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'tableRow') {
      const row = [];
      node.forEach((cell) => row.push(cell.textContent));
      out.push(row);
    }
  });
  return out;
}

describe('pasteMatrixIntoTable', () => {
  it('spreads a 3×3 matrix over a 1×1 table, growing it', () => {
    const editor = tableEditor(1, 1);
    const matrix = [
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
      ['g', 'h', 'i'],
    ];
    expect(pasteMatrixIntoTable(editor.view, matrix)).toBe(true);
    expect(tableText(editor)).toEqual(matrix);
  });

  it('does not repeat the data in every cell', () => {
    const editor = tableEditor(3, 3);
    pasteMatrixIntoTable(editor.view, [['x', 'y']]);
    expect(tableText(editor)).toEqual([
      ['x', 'y', ''],
      ['', '', ''],
      ['', '', ''],
    ]);
  });

  // Regression: growing used the low-level addRow/addColumn helpers in a loop,
  // which invalidated the table start offset and threw
  // "RangeError: Position N out of range" on the second call.
  it('grows by more than one row and column without throwing', () => {
    const editor = tableEditor(1, 1);
    const matrix = [
      ['a', 'b', 'c', 'd'],
      ['e', 'f', 'g', 'h'],
      ['i', 'j', 'k', 'l'],
      ['m', 'n', 'o', 'p'],
    ];
    expect(pasteMatrixIntoTable(editor.view, matrix)).toBe(true);
    expect(tableText(editor)).toEqual(matrix);
  });

  // Regression: a paste smaller than the table must not shrink it.
  it('keeps the table size when the matrix is smaller', () => {
    const editor = tableEditor(3, 3);
    pasteMatrixIntoTable(editor.view, [['x']]);
    expect(tableText(editor)).toEqual([
      ['x', '', ''],
      ['', '', ''],
      ['', '', ''],
    ]);
  });

  // Regression: map offsets are table-relative, so keying targets per row made
  // two identically shaped rows collide and the second row kept row 1's values.
  it('writes distinct values into identically shaped rows', () => {
    const editor = tableEditor(2, 2);
    pasteMatrixIntoTable(editor.view, [
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(tableText(editor)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  // Regression: existing content outside the pasted area must survive.
  it('keeps cells the matrix does not cover', () => {
    const editor = tableEditor(2, 2);
    // Put "keep" in the bottom-right cell, then paste into the top-left one.
    let last = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') last = pos;
    });
    editor.commands.setTextSelection(last + 2);
    editor.commands.insertContent('keep');
    editor.commands.setTextSelection(4);
    pasteMatrixIntoTable(editor.view, [['x']]);
    const text = tableText(editor);
    expect(text[0][0]).toBe('x');
    expect(text[1][1]).toBe('keep');
  });

  it('starts at the caret cell, not the table origin', () => {
    const editor = tableEditor(2, 2);
    // Move the caret into the last cell.
    let last = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') last = pos;
    });
    editor.commands.setTextSelection(last + 2);
    pasteMatrixIntoTable(editor.view, [['p', 'q']]);
    const text = tableText(editor);
    expect(text[1]).toEqual(['', 'p', 'q']);
    expect(text[0]).toEqual(['', '', '']);
  });

  it('keeps a line break inside a cell as one cell', () => {
    const editor = tableEditor(1, 1);
    pasteMatrixIntoTable(editor.view, [['a\nb']]);
    expect(tableText(editor)[0]).toHaveLength(1);
    expect(editor.getHTML()).toContain('<br');
  });

  it('is one undo step', () => {
    // The table is set up outside history, so the only undoable change is the
    // paste itself — in the app the table is never created in the same tick as
    // the paste.
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit, Table, TableRow, TableHeader, TableCell],
      content: '<p></p>',
    });
    editors.push(editor);
    // A 1×1 table inserted without touching history.
    const { tableCell, tableRow, table } = editor.state.schema.nodes;
    const one = table.create(null, tableRow.create(null, tableCell.createAndFill()));
    editor.view.dispatch(
      editor.state.tr.replaceWith(0, editor.state.doc.content.size, one).setMeta('addToHistory', false),
    );
    editor.commands.setTextSelection(4);
    pasteMatrixIntoTable(editor.view, [
      ['1', '2'],
      ['3', '4'],
    ]);
    expect(tableText(editor)).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
    editor.commands.undo();
    expect(tableText(editor)).toEqual([['']]);
  });

  it('refuses more than 20 columns instead of truncating', () => {
    const editor = tableEditor(1, 1);
    const wide = [Array.from({ length: MAX_PASTE_COLUMNS + 1 }, (_, i) => String(i))];
    const reasons = [];
    expect(pasteMatrixIntoTable(editor.view, wide, { onReject: (r) => reasons.push(r) })).toBe(true);
    expect(reasons).toEqual(['columns']);
    expect(tableText(editor)).toEqual([['']]);
  });

  it('returns false when the caret is not in a table', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit, Table, TableRow, TableHeader, TableCell],
      content: '<p>plain</p>',
    });
    editors.push(editor);
    expect(pasteMatrixIntoTable(editor.view, [['a']])).toBe(false);
  });
});

describe('createTablePasteHandler', () => {
  const fakeEvent = (types) => ({
    clipboardData: { getData: (type) => types[type] || '' },
    preventDefault() {
      this.prevented = true;
    },
  });

  it('takes over a TSV paste inside a table', () => {
    const editor = tableEditor(1, 1);
    const event = fakeEvent({ 'text/plain': 'a\tb\n1\t2' });
    expect(createTablePasteHandler()(editor.view, event)).toBe(true);
    expect(event.prevented).toBe(true);
    expect(tableText(editor)).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('leaves plain text to the normal paste', () => {
    const editor = tableEditor(1, 1);
    const event = fakeEvent({ 'text/plain': 'just words' });
    expect(createTablePasteHandler()(editor.view, event)).toBe(false);
    expect(event.prevented).toBeUndefined();
  });

  it('leaves a pasted URL alone', () => {
    const editor = tableEditor(1, 1);
    const event = fakeEvent({ 'text/plain': 'https://t.me/durov' });
    expect(createTablePasteHandler()(editor.view, event)).toBe(false);
  });

  it('ignores tabular data when the caret is outside a table', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit, Table, TableRow, TableHeader, TableCell],
      content: '<p>text</p>',
    });
    editors.push(editor);
    const event = fakeEvent({ 'text/plain': 'a\tb' });
    expect(createTablePasteHandler()(editor.view, event)).toBe(false);
  });
});

/**
 * Clipboard → table matrix.
 *
 * Pure parsing, no editor involved, so it is unit-testable on its own. The
 * editor side (writing the matrix into the table) lives in
 * `renderer/lib/table-paste.js`.
 *
 * Two sources, in order of preference:
 *  1. `text/html` containing a `<table>` (Excel, Google Sheets, web pages).
 *  2. `text/plain` as TSV — only when it really contains a tab, so a pasted
 *     paragraph or URL never turns into a table.
 *
 * @module shared/table-paste
 */

/* global DOMParser */

/** Telegram allows 20 columns per table; the paste stops there rather than truncate. */
export const MAX_PASTE_COLUMNS = 20;
/** Telegram allows 500 blocks per message, table rows included. */
export const MAX_PASTE_ROWS = 500;
/** A hostile `colspan="999999"` must not allocate a million cells. */
const MAX_SPAN = MAX_PASTE_COLUMNS + 1;

/**
 * Parse tab-separated text, honouring the CSV-style quoting Excel uses for
 * cells that contain a tab, a newline or a quote: `"a\nb"`, `"say ""hi"""`.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseTsv(text) {
  const src = String(text || '');
  /** @type {string[][]} */
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let atFieldStart = true;

  const endField = () => {
    row.push(field);
    field = '';
    atFieldStart = true;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (ch === '\t') {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      endRow();
    } else {
      field += ch;
      atFieldStart = false;
    }
  }
  // The last row has no terminator unless the text ended with a newline, in
  // which case there is nothing left to flush (Excel always ends with one).
  if (field !== '' || row.length > 0 || quoted) endRow();
  return rows;
}

/**
 * Visible text of a table cell: `<br>` and block children become line breaks,
 * runs of whitespace (and the `&nbsp;` Excel puts in empty cells) collapse.
 * @param {Node} node
 * @returns {string}
 */
function cellText(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out += (child.nodeValue || '').replace(/[\s\u00a0]+/g, ' ');
    } else if (child.nodeType === 1) {
      const tag = child.tagName;
      if (tag === 'BR') {
        out += '\n';
      } else if (tag === 'STYLE' || tag === 'SCRIPT') {
        // never text
      } else {
        const block = tag === 'P' || tag === 'DIV' || tag === 'LI';
        if (block && out && !out.endsWith('\n')) out += '\n';
        out += cellText(child);
        if (block && !out.endsWith('\n')) out += '\n';
      }
    }
  }
  return out;
}

const cleanCell = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');

/**
 * First `<table>` in an HTML string as a rectangular matrix.
 *
 * Merged cells are flattened: the text stays in the top-left slot and the
 * slots the span covers become empty strings, so every row has the same width.
 *
 * @param {string} html
 * @param {(html: string) => Document} [parse] - Injected for tests.
 * @returns {string[][]|null}
 */
export function parseHtmlTable(html, parse) {
  if (!html || !/<table[\s>]/i.test(html)) return null;
  const doc = (parse || ((h) => new DOMParser().parseFromString(h, 'text/html')))(html);
  const table = doc.querySelector('table');
  if (!table) return null;

  /** @type {string[][]} */
  const grid = [];
  Array.from(table.rows).forEach((tr, r) => {
    let c = 0;
    for (const cell of Array.from(tr.cells)) {
      while (grid[r] && grid[r][c] !== undefined) c += 1;
      const cols = Math.min(Math.max(parseInt(cell.getAttribute('colspan'), 10) || 1, 1), MAX_SPAN);
      const rowspan = Math.min(Math.max(parseInt(cell.getAttribute('rowspan'), 10) || 1, 1), MAX_PASTE_ROWS + 1);
      const text = cleanCell(cellText(cell));
      for (let i = 0; i < rowspan; i += 1) {
        grid[r + i] = grid[r + i] || [];
        for (let j = 0; j < cols; j += 1) grid[r + i][c + j] = i === 0 && j === 0 ? text : '';
      }
      c += cols;
    }
  });
  return grid.length ? grid : null;
}

/**
 * Make every row the same width, filling holes with ''.
 * @param {string[][]} rows
 * @returns {string[][]}
 */
export function toRectangle(rows) {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return rows.map((row) => Array.from({ length: width }, (_, i) => (row[i] === undefined ? '' : row[i])));
}

/**
 * Work out whether a clipboard holds tabular data, and return it.
 *
 * @param {{ html?: string, text?: string }} clipboard
 * @param {{ parse?: (html: string) => Document }} [options]
 * @returns {string[][]|null} A rectangular matrix, or null when the clipboard
 *   is not tabular (the caller then keeps the normal paste).
 */
export function parseClipboardTable(clipboard, options = {}) {
  const { html = '', text = '' } = clipboard || {};

  const fromHtml = parseHtmlTable(html, options.parse);
  if (fromHtml) return toRectangle(fromHtml);

  // No tab, no table: a paragraph, a URL, a column of numbers on separate
  // lines all stay ordinary text.
  if (!String(text).includes('\t')) return null;
  const rows = parseTsv(text);
  if (!rows.length) return null;
  const matrix = toRectangle(rows);
  // A lone empty cell is not worth taking the paste over.
  if (matrix.length === 1 && matrix[0].length === 1 && matrix[0][0] === '') return null;
  return matrix;
}

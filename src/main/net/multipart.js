/**
 * multipart/form-data body builder.
 *
 * Built by hand rather than with `FormData`: Electron's `net.request` takes a
 * Buffer and a Content-Type header, not a FormData, and writing the body
 * ourselves keeps the upload on the same Chromium request path (and so the same
 * proxy) as every other Telegram call.
 *
 * @module main/net/multipart
 */

const crypto = require('crypto');

/** Quotes, CR and LF would break out of a quoted header parameter. */
function headerSafe(value) {
  return String(value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, '_')
    .replace(/\\/g, '_');
}

/**
 * @param {{
 *   fields?: Record<string, unknown>,
 *   files?: Array<{ name: string, filename: string, contentType?: string, data: Buffer|Uint8Array }>,
 * }} parts
 *   `fields` objects/arrays are JSON-encoded (Bot API "JSON-serialized" params);
 *   `undefined`/`null` fields are skipped.
 * @param {string} [boundary] - Injected for tests.
 * @returns {{ contentType: string, body: Buffer }}
 */
function buildMultipart({ fields = {}, files = [] }, boundary) {
  const b = boundary || `----tfr${crypto.randomBytes(12).toString('hex')}`;
  const chunks = [];

  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    chunks.push(
      Buffer.from(
        `--${b}\r\nContent-Disposition: form-data; name="${headerSafe(name)}"\r\n\r\n`,
        'utf8',
      ),
      Buffer.from(text, 'utf8'),
      Buffer.from('\r\n'),
    );
  }

  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${b}\r\nContent-Disposition: form-data; name="${headerSafe(file.name)}"; ` +
          `filename="${headerSafe(file.filename)}"\r\n` +
          `Content-Type: ${headerSafe(file.contentType || 'application/octet-stream')}\r\n\r\n`,
        'utf8',
      ),
      Buffer.from(file.data),
      Buffer.from('\r\n'),
    );
  }

  chunks.push(Buffer.from(`--${b}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${b}`, body: Buffer.concat(chunks) };
}

module.exports = { buildMultipart };

/**
 * Local-file uploads — which files the editor accepts, and how big they may be.
 *
 * A picked file is NOT sent to Telegram on its own. Rich messages carry their
 * media in the same request: the html references `tg://photo?id=<id>`, the
 * `rich_message.media` list maps that id to `attach://<id>`, and the bytes ride
 * along as a multipart part of that same `sendRichMessage` call. So nothing is
 * uploaded until the message is sent, and no stray `sendPhoto` message appears
 * in the chat.
 *
 * Mirrored in `main/security/validation.js` (CommonJS, so it cannot import
 * this); a unit test keeps the two in step.
 *
 * @module shared/uploads
 */

/** Largest file per kind, in bytes. Bot API uploads cap at 50 MB; photos at 10 MB. */
export const UPLOAD_LIMITS = Object.freeze({
  photo: 10 * 1024 * 1024,
  video: 50 * 1024 * 1024,
  audio: 50 * 1024 * 1024,
});

/** Kinds a rich message can embed from a local file. */
export const UPLOAD_KINDS = Object.freeze(Object.keys(UPLOAD_LIMITS));

const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const BY_EXTENSION = {
  jpg: 'photo',
  jpeg: 'photo',
  png: 'photo',
  webp: 'photo',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  m4v: 'video',
  mp3: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  oga: 'audio',
  opus: 'audio',
  wav: 'audio',
  flac: 'audio',
  aac: 'audio',
};

/**
 * Decide which kind of rich-message media a file is.
 *
 * The MIME type wins; the extension is the fallback because Windows reports an
 * empty type for formats it has no association for (`.opus`, `.webm`, …).
 *
 * @param {{ name?: string, type?: string }} file
 * @returns {'photo'|'video'|'audio'|null} null when the file cannot be sent.
 */
export function detectUploadKind(file) {
  const type = String((file && file.type) || '').toLowerCase();
  if (PHOTO_MIME.includes(type)) return 'photo';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('image/')) return null; // gif, svg, bmp … are not photos

  const match = String((file && file.name) || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return (match && BY_EXTENSION[match[1]]) || null;
}

/**
 * Whether a file of `size` bytes fits the limit for its kind.
 * @param {'photo'|'video'|'audio'} kind
 * @param {number} size
 * @returns {boolean}
 */
export function withinUploadLimit(kind, size) {
  return Number.isFinite(size) && size > 0 && size <= (UPLOAD_LIMITS[kind] || 0);
}

/**
 * A fresh id for `tg://…?id=` / `attach://` — 1–64 chars of `A-Za-z0-9_-`,
 * the Bot API's own constraint on `InputRichMessageMedia.id`.
 * @param {number} counter
 * @returns {string}
 */
export function makeUploadId(counter) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `f${counter}_${rand}`;
}

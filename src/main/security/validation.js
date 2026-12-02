/**
 * Input validation for IPC handlers.
 * Pure functions — no Electron dependency so unit-testable.
 */

/**
 * Validate a Telegram Bot token format.
 * Format: digits:alphanumeric_string (e.g. "123456:ABC-DEF...")
 * @param {string} token
 * @returns {boolean}
 */
function isValidToken(token) {
  return typeof token === 'string' && /^\d+:[A-Za-z0-9_-]{35,}$/.test(token);
}

/**
 * Validate a Telegram chat ID.
 * Accepts numeric IDs (e.g. "-1001234567890") or @usernames (e.g. "@channel").
 * @param {string} chatId
 * @returns {boolean}
 */
function isValidChatId(chatId) {
  return typeof chatId === 'string' && (/^-?\d+$/.test(chatId) || /^@[\w]{5,}$/.test(chatId));
}

/**
 * Validate a language code.
 * @param {string} lang
 * @returns {boolean}
 */
function isValidLang(lang) {
  return typeof lang === 'string' && ['en', 'fa'].includes(lang);
}

/**
 * The Telegram methods the renderer is allowed to ask the main process to call.
 *
 * An allowlist rather than a shape check: every call is signed with the stored
 * bot token, so anything reachable here is reachable with the user's bot
 * identity. A pattern like /^[a-zA-Z]+$/ would also admit `getUpdates` (read
 * everything the bot receives), `setWebhook` (redirect it) and
 * `banChatMember` — none of which this app has any reason to send.
 */
const ALLOWED_METHODS = Object.freeze([
  'sendRichMessage',
  'sendRichMessageDraft',
  'editMessageText',
  'sendChecklist',
  'getMe',
]);

/**
 * Validate a Telegram API method name against the allowlist.
 * @param {string} method
 * @returns {boolean}
 */
function isValidMethod(method) {
  return typeof method === 'string' && ALLOWED_METHODS.includes(method);
}

/**
 * Validate a business connection ID — the opaque token `sendChecklist` needs.
 * Telegram does not document its shape, so this only bounds the length and
 * keeps it to the characters its IDs are made of.
 * @param {string} id
 * @returns {boolean}
 */
function isValidBusinessConnectionId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(id);
}

/** Largest upload per kind, in bytes. Mirrors `shared/uploads.js` (a test pins both). */
const UPLOAD_LIMITS = Object.freeze({
  photo: 10 * 1024 * 1024,
  video: 50 * 1024 * 1024,
  audio: 50 * 1024 * 1024,
});
const MAX_UPLOAD_FILES = 50;
const UPLOAD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Validate a `sendRichMessage` upload request coming from the renderer.
 *
 * The renderer is not trusted with the bot token, so it is not trusted with an
 * arbitrary multipart body either: this accepts exactly one shape — chat id,
 * an html rich message, and files that each match a `media` entry — and the main
 * process rebuilds the request from those parts.
 *
 * @param {{ chat_id?: unknown, rich_message?: unknown }} body
 * @param {Array<{ id: unknown, name: unknown, mime: unknown, data: unknown }>} files
 * @returns {{ ok: true } | { ok: false, description: string }}
 */
function validateUpload(body, files) {
  const fail = (description) => ({ ok: false, description });
  if (!body || typeof body !== 'object') return fail('Invalid request body');
  if (typeof body.chat_id !== 'string' && typeof body.chat_id !== 'number') {
    return fail('Invalid chat ID');
  }
  const rich = body.rich_message;
  if (!rich || typeof rich !== 'object' || typeof rich.html !== 'string') {
    return fail('Invalid rich message');
  }
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_UPLOAD_FILES) {
    return fail('Invalid upload');
  }
  const media = Array.isArray(rich.media) ? rich.media : [];
  if (media.length !== files.length) return fail('Upload does not match the message media');

  const seen = new Set();
  for (const file of files) {
    if (!file || typeof file !== 'object') return fail('Invalid upload');
    if (typeof file.id !== 'string' || !UPLOAD_ID.test(file.id) || seen.has(file.id)) {
      return fail('Invalid upload id');
    }
    seen.add(file.id);
    const entry = media.find((m) => m && m.id === file.id);
    const kind = entry && entry.media && entry.media.type;
    if (!entry || !UPLOAD_LIMITS[kind] || entry.media.media !== `attach://${file.id}`) {
      return fail('Upload does not match the message media');
    }
    if (!rich.html.includes(`tg://${kind}?id=${file.id}`)) {
      return fail('Upload is not referenced by the message');
    }
    const size = file.data && (file.data.byteLength ?? file.data.length);
    if (!Number.isFinite(size) || size <= 0) return fail('Empty file');
    if (size > UPLOAD_LIMITS[kind]) return fail('File too large');
  }
  return { ok: true };
}

module.exports = {
  ALLOWED_METHODS,
  UPLOAD_LIMITS,
  validateUpload,
  isValidToken,
  isValidChatId,
  isValidLang,
  isValidMethod,
  isValidBusinessConnectionId,
};

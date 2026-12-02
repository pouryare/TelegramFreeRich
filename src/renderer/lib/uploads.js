/**
 * Registry of local files picked for upload.
 *
 * The editor shows a picked file through a `blob:` URL (the only way to display
 * a local file under the app's CSP) and this map remembers which File stands
 * behind each URL. The serializer asks it to resolve `blob:` sources; the send
 * handler asks it for the bytes.
 *
 * In memory only: nothing is written to disk and it empties with the window.
 *
 * @module renderer/lib/uploads
 */

import { makeUploadId } from '../../shared/uploads.js';

/** @type {Map<string, { id: string, kind: string, file: File }>} */
const registry = new Map();
let counter = 0;

/**
 * Remember a file and return the `blob:` URL to show it with.
 * @param {File} file
 * @param {'photo'|'video'|'audio'} kind
 * @param {(file: File) => string} [createUrl] - Injected for tests.
 * @returns {string}
 */
export function registerUpload(file, kind, createUrl = (f) => URL.createObjectURL(f)) {
  counter += 1;
  const src = createUrl(file);
  registry.set(src, { id: makeUploadId(counter), kind, file });
  return src;
}

/**
 * @param {string} src - A `blob:` URL.
 * @returns {{ id: string, kind: string, file: File }|null}
 */
export function lookupUpload(src) {
  return registry.get(src) || null;
}

/** For `serializeEditorHtml({ resolveUpload })`. */
export function resolveUpload(src) {
  const entry = registry.get(src);
  return entry ? { id: entry.id, kind: entry.kind } : null;
}

/** Test helper. */
export function clearUploads() {
  registry.clear();
}

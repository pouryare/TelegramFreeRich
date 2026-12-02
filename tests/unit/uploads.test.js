/**
 * Local-file uploads: kind detection, the serializer's tg:// links, the
 * multipart body and the main-process validation.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { EventEmitter } from 'node:events';
import {
  UPLOAD_LIMITS,
  detectUploadKind,
  makeUploadId,
  withinUploadLimit,
} from '../../src/shared/uploads.js';
import { buildInputRichMessage, serializeEditorHtml } from '../../src/shared/html-serializer.js';
import { clearUploads, lookupUpload, registerUpload, resolveUpload } from '../../src/renderer/lib/uploads.js';
import { createRequester } from '../../src/main/net/request.js';

const require = createRequire(import.meta.url);
const { buildMultipart } = require('../../src/main/net/multipart.js');
const validation = require('../../src/main/security/validation.js');

describe('detectUploadKind', () => {
  it('classifies by MIME type', () => {
    expect(detectUploadKind({ type: 'image/png' })).toBe('photo');
    expect(detectUploadKind({ type: 'image/jpeg' })).toBe('photo');
    expect(detectUploadKind({ type: 'video/mp4' })).toBe('video');
    expect(detectUploadKind({ type: 'audio/mpeg' })).toBe('audio');
  });

  it('falls back to the extension when the type is empty', () => {
    expect(detectUploadKind({ name: 'clip.WEBM', type: '' })).toBe('video');
    expect(detectUploadKind({ name: 'voice.opus', type: '' })).toBe('audio');
    expect(detectUploadKind({ name: 'a.JPG', type: '' })).toBe('photo');
  });

  it('rejects what a rich message cannot carry as media', () => {
    expect(detectUploadKind({ type: 'image/svg+xml', name: 'a.svg' })).toBeNull();
    expect(detectUploadKind({ type: 'image/gif', name: 'a.gif' })).toBeNull();
    expect(detectUploadKind({ type: 'application/pdf', name: 'a.pdf' })).toBeNull();
    expect(detectUploadKind({ name: 'noext', type: '' })).toBeNull();
  });
});

describe('upload limits', () => {
  it('enforces the per-kind size cap and rejects empty files', () => {
    expect(withinUploadLimit('photo', UPLOAD_LIMITS.photo)).toBe(true);
    expect(withinUploadLimit('photo', UPLOAD_LIMITS.photo + 1)).toBe(false);
    expect(withinUploadLimit('video', UPLOAD_LIMITS.video)).toBe(true);
    expect(withinUploadLimit('video', 0)).toBe(false);
  });

  it('matches the main-process copy of the limits', () => {
    expect(validation.UPLOAD_LIMITS).toEqual(UPLOAD_LIMITS);
  });

  it('makes ids the Bot API accepts', () => {
    expect(makeUploadId(7)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
});

describe('serializing a local file', () => {
  const file = (name, type, size = 10) => ({ name, type, size });

  it('writes a registered photo as a tg://photo link and reports it', () => {
    clearUploads();
    const src = registerUpload(file('a.png', 'image/png'), 'photo', () => 'blob:app/1');
    const { id } = resolveUpload(src);
    const out = serializeEditorHtml(`<img src="${src}">`, { resolveUpload });
    expect(out.html).toBe(`<img src="tg://photo?id=${id}"/>`);
    expect(out.uploads).toEqual([{ id, kind: 'photo', src }]);
    expect(out.media).toBe(1);
  });

  it('uses the video and audio tags for those kinds', () => {
    clearUploads();
    const v = registerUpload(file('a.mp4', 'video/mp4'), 'video', () => 'blob:app/v');
    const a = registerUpload(file('a.mp3', 'audio/mpeg'), 'audio', () => 'blob:app/a');
    const out = serializeEditorHtml(`<video src="${v}"></video><audio src="${a}"></audio>`, { resolveUpload });
    expect(out.html).toContain(`<video src="tg://video?id=${resolveUpload(v).id}"></video>`);
    expect(out.html).toContain(`<audio src="tg://audio?id=${resolveUpload(a).id}"></audio>`);
    expect(out.uploads.map((u) => u.kind)).toEqual(['video', 'audio']);
  });

  it('lists a file once even when it is inserted twice', () => {
    clearUploads();
    const src = registerUpload(file('a.png', 'image/png'), 'photo', () => 'blob:app/2');
    const out = serializeEditorHtml(`<img src="${src}"><img src="${src}">`, { resolveUpload });
    expect(out.uploads).toHaveLength(1);
    expect(out.media).toBe(2);
  });

  it('drops a blob: source that is not a registered upload', () => {
    clearUploads();
    const out = serializeEditorHtml('<img src="blob:app/unknown">', { resolveUpload });
    expect(out.html).toBe('');
    expect(out.uploads).toEqual([]);
  });

  it('drops a file whose kind does not fit its element', () => {
    clearUploads();
    const src = registerUpload(file('a.mp4', 'video/mp4'), 'video', () => 'blob:app/3');
    expect(serializeEditorHtml(`<img src="${src}">`, { resolveUpload }).html).toBe('');
  });

  it('still refuses blob: without a resolver', () => {
    expect(serializeEditorHtml('<img src="blob:app/1">').html).toBe('');
  });

  it('remembers the file behind a blob URL', () => {
    clearUploads();
    const f = file('a.png', 'image/png');
    const src = registerUpload(f, 'photo', () => 'blob:app/4');
    expect(lookupUpload(src).file).toBe(f);
  });
});

describe('rich_message.media', () => {
  it('maps every upload to an attach:// part', () => {
    expect(buildInputRichMessage('<p>x</p>', { uploads: [{ id: 'f1_a', kind: 'photo' }] })).toEqual({
      html: '<p>x</p>',
      media: [{ id: 'f1_a', media: { type: 'photo', media: 'attach://f1_a' } }],
    });
  });

  it('adds nothing when there are no uploads', () => {
    expect(buildInputRichMessage('<p>x</p>', { uploads: [] })).toEqual({ html: '<p>x</p>' });
  });
});

describe('buildMultipart', () => {
  const parts = {
    fields: { chat_id: '-100', rich_message: { html: '<p>é</p>' }, skipped: undefined },
    files: [{ name: 'f1_a', filename: 'p"ic\r\n.png', contentType: 'image/png', data: Buffer.from([1, 2, 3]) }],
  };

  it('uses the boundary in the header and closes the body with it', () => {
    const { contentType, body } = buildMultipart(parts, 'BOUND');
    expect(contentType).toBe('multipart/form-data; boundary=BOUND');
    expect(body.toString('latin1').endsWith('--BOUND--\r\n')).toBe(true);
  });

  it('JSON-encodes object fields and skips undefined ones', () => {
    const text = buildMultipart(parts, 'B').body.toString('utf8');
    expect(text).toContain('name="chat_id"\r\n\r\n-100');
    expect(text).toContain('name="rich_message"\r\n\r\n{"html":"<p>é</p>"}');
    expect(text).not.toContain('skipped');
  });

  it('writes the file part with its raw bytes and a header-safe filename', () => {
    const { body } = buildMultipart(parts, 'B');
    const text = body.toString('latin1');
    expect(text).toContain('name="f1_a"; filename="p_ic .png"');
    expect(text).toContain('Content-Type: image/png\r\n\r\n\u0001\u0002\u0003\r\n');
  });

  it('picks a boundary that does not appear in the payload', () => {
    const a = buildMultipart({ fields: {} });
    const b = buildMultipart({ fields: {} });
    expect(a.contentType).not.toBe(b.contentType);
  });
});

describe('validateUpload', () => {
  const body = () => ({
    chat_id: '-100',
    rich_message: {
      html: '<img src="tg://photo?id=f1_a"/>',
      media: [{ id: 'f1_a', media: { type: 'photo', media: 'attach://f1_a' } }],
    },
  });
  const files = () => [{ id: 'f1_a', name: 'a.png', mime: 'image/png', data: new ArrayBuffer(4) }];

  it('accepts a consistent request', () => {
    expect(validation.validateUpload(body(), files())).toEqual({ ok: true });
  });

  it('refuses a file the message does not reference', () => {
    const b = body();
    b.rich_message.html = '<p>no media</p>';
    expect(validation.validateUpload(b, files()).ok).toBe(false);
  });

  it('refuses a file with no media entry, or a mismatched attach name', () => {
    const b = body();
    b.rich_message.media[0].media.media = 'attach://other';
    expect(validation.validateUpload(b, files()).ok).toBe(false);
    expect(validation.validateUpload({ ...body(), rich_message: { html: 'x' } }, files()).ok).toBe(false);
  });

  it('refuses bad ids, duplicates, empty and oversized files', () => {
    expect(validation.validateUpload(body(), [{ ...files()[0], id: '../x' }]).ok).toBe(false);
    expect(validation.validateUpload(body(), [{ ...files()[0], data: new ArrayBuffer(0) }]).ok).toBe(false);
    const big = { ...files()[0], data: new ArrayBuffer(UPLOAD_LIMITS.photo + 1) };
    expect(validation.validateUpload(body(), [big])).toEqual({ ok: false, description: 'File too large' });
    expect(validation.validateUpload(body(), [])).toMatchObject({ ok: false });
  });

  it('refuses a non-object body', () => {
    expect(validation.validateUpload(null, files()).ok).toBe(false);
  });
});

describe('requester with a raw (multipart) body', () => {
  it('sends the prepared body and its Content-Type through the same session', async () => {
    const seen = { headers: {}, written: [] };
    const net = {
      request(options) {
        seen.options = options;
        const request = new EventEmitter();
        request.setHeader = (k, v) => {
          seen.headers[k] = v;
        };
        request.write = (chunk) => seen.written.push(chunk);
        request.abort = () => {};
        request.end = () => {
          setImmediate(() => {
            const response = new EventEmitter();
            request.emit('response', response);
            response.emit('data', Buffer.from('{"ok":true}'));
            response.emit('end');
          });
        };
        return request;
      },
    };
    const request = createRequester({
      net,
      getSession: () => ({ id: 'default' }),
      getProxy: () => ({ mode: 'system' }),
    });
    const body = Buffer.from('--B--\r\n');
    await expect(
      request('https://api.telegram.org/botX/sendRichMessage', null, {
        raw: { contentType: 'multipart/form-data; boundary=B', body },
      }),
    ).resolves.toEqual({ ok: true });
    expect(seen.options.method).toBe('POST');
    expect(seen.options.session).toEqual({ id: 'default' });
    expect(seen.headers).toEqual({ 'Content-Type': 'multipart/form-data; boundary=B' });
    expect(seen.written).toEqual([body]);
  });
});

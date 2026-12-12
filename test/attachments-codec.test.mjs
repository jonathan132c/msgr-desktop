// MSGR-14.10-DESKTOP: the attachment codec against the PUBLISHED producer (msgr-ios docs/content-schema.md + the board's
// contracts/schemas/chunked-aead-v1.json, transcribed verbatim below): the chunked-AEAD vector, the nonce/AAD vectors, every
// opening refusal (reorder, drop, truncate, append, tamper), the attachment document's reading rules and the two route bodies.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { attachmentMaxBytes, chunkAad, chunkNonce, chunkPlaintextBytes, createChunkSealer, decodeDownloadUrl, decodeUploadTicket, encodeAttachment, fitsCap,
  openChunked, sealChunked, sealedDigest, sealedLength, uploadUrlRequest } from '../dist/main/attachments-codec.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { within } from './fixtures/unlink/harness.mjs';

// contracts/schemas/chunked-aead-v1.json (MSGR-5.5-IOS, shared with MSGR-5.4-ANDROID), the fields this consumer reads.
const vector = { keyHex: '44'.repeat(32), baseNonceHex: '55'.repeat(12), plaintextBytes: 1048676, outputBytes: 1048708,
  outputSha256: '2692b291c6c5b0079c360ea89925b29d1f16a6d56a636b93fd013b72dc0ddefa' };
const key = Buffer.from(vector.keyHex, 'hex'), nonce = Buffer.from(vector.baseNonceHex, 'hex');
const plaintext = Buffer.from(Array.from({ length: vector.plaintextBytes }, (_, n) => n % 251));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const step = chunkPlaintextBytes + 16;

test('the published chunked-AEAD vector: 1,048,676 bytes of n mod 251 seal to 1,048,708 bytes with the pinned SHA-256, and open back', () => {
  const sealed = sealChunked(key, nonce, plaintext);
  assert.equal(sealed.length, vector.outputBytes);
  assert.equal(sha(sealed), vector.outputSha256);
  assert.ok(openChunked(key, nonce, sealed).equals(plaintext));
});

test('the streaming sealer fed in uneven pieces yields the same bytes as one pass', () => {
  const sealer = createChunkSealer(key, nonce, plaintext.length), out = [];
  for (let at = 0; at < plaintext.length; at += 333_333) out.push(...sealer.push(plaintext.subarray(at, at + 333_333)));
  out.push(...sealer.finish());
  assert.equal(sha(Buffer.concat(out)), vector.outputSha256);
});

test('nonce and AAD vectors of the schema: index 16909060 XORs the last 4 bytes; AAD is BE index + final flag', () => {
  assert.equal(chunkNonce(nonce, 16909060).toString('hex'), '555555555555555554575651');
  assert.equal(chunkAad(1, false).toString('hex'), '0000000100');
  assert.equal(chunkAad(2, true).toString('hex'), '0000000201');
});

test('the sealed length is size + 16 per chunk (an empty input is one empty final chunk); the 100 MiB cap applies to it', () => {
  assert.equal(sealedLength(0), 16);
  assert.equal(sealChunked(key, nonce, Buffer.alloc(0)).length, 16);
  assert.equal(openChunked(key, nonce, sealChunked(key, nonce, Buffer.alloc(0))).length, 0);
  assert.equal(sealedLength(chunkPlaintextBytes), chunkPlaintextBytes + 16);
  assert.equal(sealedLength(chunkPlaintextBytes + 1), chunkPlaintextBytes + 1 + 32);
  const largest = attachmentMaxBytes - 16 * 100;
  assert.equal(sealedLength(largest), attachmentMaxBytes);
  assert.equal(fitsCap(largest), true);
  assert.equal(fitsCap(largest + 1), false, 'one more plaintext byte passes the sealed cap');
});

test('opening fails closed on reordered, dropped, truncated, appended or tampered chunks', () => {
  const plain = Buffer.from(Array.from({ length: 2 * chunkPlaintextBytes + 10 }, (_, n) => n % 7));
  const sealed = sealChunked(key, nonce, plain), c0 = sealed.subarray(0, step), c1 = sealed.subarray(step, 2 * step), c2 = sealed.subarray(2 * step);
  const cases = { reordered: Buffer.concat([c1, c0, c2]), 'final dropped': Buffer.concat([c0, c1]), truncated: sealed.subarray(0, sealed.length - 1),
    appended: Buffer.concat([sealed, Buffer.alloc(16)]), tampered: Buffer.from(sealed).fill(1, 100, 101), 'wrong key': null };
  for (const [name, bytes] of Object.entries(cases)) {
    assert.throws(() => openChunked(name === 'wrong key' ? Buffer.alloc(32, 9) : key, nonce, bytes ?? sealed), /attachment refused/, name);
  }
});

test('native provisional plaintext is erased after successful authentication, a bad tag and a wrong key', (t) => {
  const native = crypto.createDecipheriv, buffers = [];
  // Observe real native crypto allocations; keep the actual decipher and tag checks in the production path.
  const observed = t.mock.method(crypto, 'createDecipheriv', (...args) => {
    const decipher = native(...args), update = decipher.update.bind(decipher), finish = decipher.final.bind(decipher);
    decipher.update = (...input) => { const bytes = update(...input); buffers.push(bytes); return bytes; };
    decipher.final = (...input) => { const bytes = finish(...input); buffers.push(bytes); return bytes; };
    return decipher;
  });
  syncBuiltinESMExports();
  try {
    const sealed = sealChunked(key, nonce, plaintext), corrupted = Buffer.from(sealed);
    corrupted[corrupted.length - 1] ^= 1;
    for (const fault of ['none', 'tag', 'key']) {
      buffers.length = 0;
      if (fault === 'none') {
        const opened = openChunked(key, nonce, sealed);
        assert.ok(opened.equals(plaintext)); opened.fill(0);
      } else assert.throws(() => openChunked(fault === 'key' ? Buffer.alloc(32, 9) : key, nonce, fault === 'tag' ? corrupted : sealed), /attachment refused/);
      assert.ok(buffers.some((b) => b.length > 0), `${fault}: native update output was observed`);
      assert.ok(buffers.every((b) => b.every((byte) => byte === 0)), `${fault}: no provisional plaintext remains`);
    }
  } finally { observed.mock.restore(); syncBuiltinESMExports(); }
});

test('ciphertext digest cancellation stops at its own yield before reading another slice', async (t) => {
  const sealed = sealChunked(key, nonce, plaintext), abort = new AbortController();
  assert.equal((await sealedDigest(sealed)).toString('hex'), vector.outputSha256);
  let entered;
  const firstSlice = new Promise((resolve) => { entered = resolve; }), slice = sealed.subarray.bind(sealed);
  const observed = t.mock.method(sealed, 'subarray', (...args) => { entered(); return slice(...args); });
  const result = sealedDigest(sealed, abort.signal), rejected = assert.rejects(result, /attachment refused/);
  try {
    await within(firstSlice, 'native digest first ciphertext slice'); abort.abort(); await rejected;
    assert.equal(observed.mock.callCount(), 1, 'cancellation prevented all remaining slices');
    await assert.rejects(sealedDigest(sealed, abort.signal), /attachment refused/);
    assert.equal(observed.mock.callCount(), 1, 'a pre-aborted digest never reads ciphertext');
  } finally { abort.abort(); await Promise.allSettled([result, rejected]); }
});

test('the sealer refuses bytes past the declared size and a finish short of it', () => {
  const s = createChunkSealer(key, nonce, 4);
  assert.throws(() => s.push(Buffer.alloc(5)), /attachment refused/);
  const t = createChunkSealer(key, nonce, 4); t.push(Buffer.alloc(3));
  assert.throws(() => t.finish(), /attachment refused/);
});

test('MSGR-14.19 lifecycle: dispose zeros the whole partial allocation, is idempotent and refuses reuse', () => {
  for (const pushed of [3073, chunkPlaintextBytes + 3073]) {
    let buffer;
    const s = createChunkSealer(key, nonce, 2 * chunkPlaintextBytes, (bytes) => { buffer = Buffer.alloc(bytes); return buffer; });
    const chunks = s.push(Buffer.alloc(pushed, 0x67));
    assert.equal(chunks.length, Math.floor(pushed / chunkPlaintextBytes));
    assert.equal(s.received, pushed);
    assert.ok(buffer.subarray(0, 3073).every((byte) => byte === 0x67), 'the real allocation contains partial plaintext');
    // A canary in the unused suffix proves disposal clears the entire allocation.
    buffer.fill(0xa5, pushed % chunkPlaintextBytes);
    s.dispose();
    assert.equal(buffer.every((byte) => byte === 0), true, 'every byte, including the unused suffix, is zero');
    s.dispose();
    assert.throws(() => s.push(Buffer.alloc(1)), /attachment refused/);
    assert.throws(() => s.finish(), /attachment refused/);
    assert.equal(buffer.every((byte) => byte === 0), true);
  }
});

test('MSGR-14.19 lifecycle: finishing, short finish, overrun and cipher failure clear the allocation and refuse reuse', () => {
  for (const end of ['finish', 'short', 'overrun', 'cipher']) {
    let buffer;
    const mutableKey = Buffer.alloc(key.length); mutableKey.set(key);
    const s = createChunkSealer(mutableKey, nonce, 100, (bytes) => { buffer = Buffer.alloc(bytes, 0xa5); return buffer; });
    const plain = Buffer.alloc(end === 'finish' || end === 'cipher' ? 100 : 37, 0x67);
    s.push(plain);
    assert.ok(buffer.includes(plain));
    if (end === 'finish') assert.ok(openChunked(key, nonce, Buffer.concat(s.finish())).equals(plain));
    else if (end === 'overrun') assert.throws(() => s.push(Buffer.alloc(100)), /attachment refused/);
    else {
      // Detach the caller-owned, unpooled key after buffering: the native cipher must reject its now-empty key.
      if (end === 'cipher') structuredClone(mutableKey.buffer, { transfer: [mutableKey.buffer] });
      assert.throws(() => s.finish());
    }
    assert.equal(buffer.every((byte) => byte === 0), true, `${end}: full allocation cleared`);
    assert.throws(() => s.push(Buffer.alloc(0)), /attachment refused/);
    assert.throws(() => s.finish(), /attachment refused/);
    s.dispose();
  }
});

test('MSGR-14.19 lifecycle: cipher failure during full-chunk emission clears the allocation and refuses reuse', () => {
  let buffer;
  const mutableKey = Buffer.alloc(key.length); mutableKey.set(key);
  const s = createChunkSealer(mutableKey, nonce, chunkPlaintextBytes + 100, (bytes) => { buffer = Buffer.alloc(bytes, 0xa5); return buffer; });
  s.push(Buffer.alloc(37, 0x67));
  assert.ok(buffer.subarray(0, 37).every((byte) => byte === 0x67), 'the allocation holds plaintext before the cipher fails');
  structuredClone(mutableKey.buffer, { transfer: [mutableKey.buffer] });
  assert.throws(() => s.push(Buffer.alloc(chunkPlaintextBytes - 37, 0x67)), /attachment refused/);
  assert.equal(buffer.every((byte) => byte === 0), true, 'the failed emission clears the full allocation');
  assert.throws(() => s.push(Buffer.alloc(0)), /attachment refused/);
  assert.throws(() => s.finish(), /attachment refused/);
  s.dispose();
});

// docs/content-schema.md "Photo attachment (view once)" and "Voice message" vectors, verbatim.
const photo = '{"attachments":[{"attachmentId":"0f8e2a64-5b3c-4d1e-9a7f-2c6b8d4e1a35","contentType":"image/jpeg","digest":"IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=","height":1536,"key":"ERERERERERERERERERERERERERERERERERERERERERE=","nonce":"MzMzMzMzMzMzMzMz","size":412337,"viewOnce":true,"width":2048}],"kind":"attachment","timestamp":1800000420000,"v":1}';
const voice = '{"attachments":[{"attachmentId":"7d2c9b10-3e4f-4a5b-8c6d-9e0f1a2b3c4d","contentType":"audio/mp4","digest":"q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s=","duration":42000,"key":"ZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmY=","nonce":"d3d3d3d3d3d3d3d3","size":168902,"viewOnce":false}],"body":"Listen to this","kind":"attachment","timestamp":1800000480000,"v":1}';
const padded = (text) => { const b = Buffer.from(text, 'utf8'); return Buffer.concat([b, Buffer.alloc((Math.floor(b.length / 160) + 1) * 160 - b.length)]); };

test('the producer\'s photo and voice vectors decode, and re-encode to exactly their bytes at their padded lengths (480)', () => {
  for (const text of [photo, voice]) {
    const doc = decodePeerDocument(padded(text));
    assert.equal(doc.kind, 'attachment');
    const again = encodeAttachment(doc);
    assert.equal(again.length, 480);
    assert.ok(again.equals(padded(text)));
  }
  const v = decodePeerDocument(padded(voice));
  assert.deepEqual([v.body, v.attachments[0].duration, v.attachments[0].size, v.attachments[0].fileName], ['Listen to this', 42000, 168902, null]);
});

test('reading rules: an empty/missing attachments list, a mistyped or missing field, a non-UUID id or a wrong key/nonce/digest length is Unsupported', () => {
  const base = JSON.parse(voice), file = base.attachments[0];
  const variants = { 'no attachments': { ...base, attachments: undefined }, 'empty attachments': { ...base, attachments: [] },
    'no key': { ...base, attachments: [{ ...file, key: undefined }] }, 'short key': { ...base, attachments: [{ ...file, key: Buffer.alloc(31).toString('base64') }] },
    'long nonce': { ...base, attachments: [{ ...file, nonce: Buffer.alloc(13).toString('base64') }] }, 'short digest': { ...base, attachments: [{ ...file, digest: 'AAAA' }] },
    'id not a uuid': { ...base, attachments: [{ ...file, attachmentId: 'abc' }] }, 'negative size': { ...base, attachments: [{ ...file, size: -1 }] },
    'negative duration': { ...base, attachments: [{ ...file, duration: -5 }] }, 'viewOnce missing': { ...base, attachments: [{ ...file, viewOnce: undefined }] },
    'size a string': { ...base, attachments: [{ ...file, size: '1' }] }, 'negative timer': { ...base, expireTimerSeconds: -1 } };
  for (const [name, doc] of Object.entries(variants)) assert.equal(decodePeerDocument(padded(JSON.stringify(doc))), null, name);
  const extra = decodePeerDocument(padded(JSON.stringify({ ...base, future: 1, attachments: [{ ...file, later: true }] })));
  assert.equal(extra.kind, 'attachment', 'unknown fields are ignored');
});

test('route bodies: upload-url carries the sealed length; its answer must be a UUID, an https URL and exactly that signed content-length', () => {
  assert.equal(uploadUrlRequest(1048708), '{"contentLength":1048708}');
  assert.throws(() => uploadUrlRequest(attachmentMaxBytes + 1));
  const ok = { attachmentId: '0F8E2A64-5B3C-4D1E-9A7F-2C6B8D4E1A35', uploadUrl: 'https://objects.example/a?sig=1', uploadHeaders: { 'content-length': '1048708' } };
  const body = (v) => new Uint8Array(Buffer.from(JSON.stringify(v)));
  assert.deepEqual({ ...decodeUploadTicket(body(ok), 1048708) }, { attachmentId: '0f8e2a64-5b3c-4d1e-9a7f-2c6b8d4e1a35', uploadUrl: ok.uploadUrl,
    uploadHeaders: { 'content-length': '1048708' } });
  for (const bad of [{ ...ok, uploadUrl: 'http://objects.example/a' }, { ...ok, uploadUrl: 'https://u:p@objects.example/a' }, { ...ok, attachmentId: 'x' },
    { ...ok, uploadHeaders: { 'content-length': '5' } }, { ...ok, uploadHeaders: { 'content-length': '1048708', authorization: 'x' } }]) {
    assert.equal(decodeUploadTicket(body(bad), 1048708), null);
  }
  assert.equal(decodeDownloadUrl(body({ downloadUrl: 'https://objects.example/b?sig=2' })), 'https://objects.example/b?sig=2');
  assert.equal(decodeDownloadUrl(body({ downloadUrl: 'file:///etc/passwd' })), null);
});

test('voice encoder refuses malformed optional metadata and body rather than emitting a document its reader rejects', () => {
  const doc = decodePeerDocument(padded(voice)), file = doc.attachments[0];
  for (const field of ['duration', 'width', 'height']) for (const value of [-1, 0.5, NaN, Infinity, '42000']) {
    assert.throws(() => encodeAttachment({ ...doc, attachments: [{ ...file, [field]: value }] }), /attachment refused/, `${field}: ${value}`);
  }
  assert.throws(() => encodeAttachment({ ...doc, body: 42 }), /attachment refused/);
  assert.equal(decodePeerDocument(encodeAttachment({ ...doc, attachments: [{ ...file, fileName: 'received.m4a', duration: null }] })).attachments[0].duration, null);
});

test('picked video preserves the expiry field used by iOS and rejects it on other files', () => {
  const file = {
    attachmentId: 'e539a4ce-c6b8-4f0b-9999-1db17f92f237', contentType: 'video/mp4',
    key, nonce, digest: Buffer.alloc(32), size: 123, fileName: 'clip.mp4',
    width: null, height: null, duration: null, viewOnce: false, expireAfterSendSeconds: 86_400,
  };
  const message = { timestamp: 1_700_000_000_000, attachments: [file], body: null, expireTimerSeconds: 86_400 };
  assert.equal(decodePeerDocument(encodeAttachment(message)).attachments[0].expireAfterSendSeconds, 86_400);
  for (const incompatible of [{ contentType: 'image/jpeg' }, { viewOnce: true }, { expireAfterSendSeconds: 86_401 }]) {
    assert.throws(() => encodeAttachment({ ...message, attachments: [{ ...file, ...incompatible }] }));
  }
});

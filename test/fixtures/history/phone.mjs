// TEST BUILD ONLY (MSGR-12.8-DESKTOP): the phone's side of the linked-device history transfer, written INDEPENDENTLY of
// the production codec (src/main/history-codec.ts) from the published MSGR-7.6-IOS contract (msgr-ios
// docs/history-transfer.md + contracts/schemas/linked-history-transfer-v1.json, copied verbatim beside this file and
// sha256-pinned in provenance.json): the decision envelope (libsignal agreement + HKDF info msgr-history-transfer +
// AES-256-GCM, no AAD), the per-part HKDF keys, the chunked AEAD under the zero base nonce, the canonical index and
// manifest. test/history-codec.test.mjs proves it reproduces the producer's vectors byte for byte. Production code never
// imports it.
import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hkdf, PrivateKey, PublicKey } from '@signalapp/libsignal-client';

const chunk = 1_048_576;
const nonceAt = (base, i) => { const n = Buffer.from(base); n.writeUInt32BE((n.readUInt32BE(8) ^ i) >>> 0, 8); return n; };
const aadAt = (i, final) => { const a = Buffer.alloc(5); a.writeUInt32BE(i, 0); a[4] = final ? 1 : 0; return a; };
/** The chunked AEAD of msgr-ios docs/content-schema.md (1 MiB chunks, nonce XOR index, AAD index || final), written here. */
function peerSeal(key, nonce, plain) {
  const n = Math.max(1, Math.ceil(plain.length / chunk)), out = [];
  for (let i = 0; i < n; i++) {
    const c = createCipheriv('aes-256-gcm', key, nonceAt(nonce, i)); c.setAAD(aadAt(i, i === n - 1));
    out.push(c.update(plain.subarray(i * chunk, (i + 1) * chunk)), c.final(), c.getAuthTag());
  }
  return Buffer.concat(out);
}

export const schemaText = await readFile(new URL('./linked-history-transfer-v1.json', import.meta.url), 'utf8');
export const schema = JSON.parse(schemaText);
export const provenance = JSON.parse(await readFile(new URL('./provenance.json', import.meta.url), 'utf8'));
export const vectors = schema.vectors;
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const u8 = (b) => new Uint8Array(b);
export const dayMs = 86_400_000;

/** Canonical JSON (sorted keys at every level, no whitespace, `/` unescaped), written here, not imported. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
/** The decision plaintext in the producer's exact key order (absent fields omitted). */
export function decisionJson({ decision = 'transfer', aci, deviceId, linkCode, archiveId, archiveKey, indexAttachmentId, indexDigest, expiresAt }) {
  const record = { v: 1, decision, aci, deviceId, linkCode };
  if (decision === 'transfer') Object.assign(record, { archiveId, archiveKey: Buffer.from(archiveKey).toString('base64'), indexAttachmentId,
    indexDigest: Buffer.from(indexDigest).toString('base64'), expiresAt });
  return Buffer.from(JSON.stringify(record), 'utf8');
}
/** Seals a decision plaintext to the link-session public key as the phone does; the relayed frame text. */
export function sealDecision(plaintext, linkSessionPublicKey, { ephemeral = PrivateKey.generate(), nonce = randomBytes(12) } = {}) {
  const agreement = ephemeral.agree(PublicKey.deserialize(u8(linkSessionPublicKey)));
  const key = Buffer.from(hkdf(32, agreement, u8(Buffer.from('msgr-history-transfer')), new Uint8Array(0)));
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({ ephemeralPublicKey: Buffer.from(ephemeral.getPublicKey().serialize()).toString('base64'),
    nonce: Buffer.from(nonce).toString('base64'), ciphertext: body.toString('base64') });
}
export const fixturePrivateKey = (hex) => PrivateKey.deserialize(u8(Buffer.from(hex, 'hex')));
/** HKDF-SHA256(archiveKey, salt empty, info 'msgr-history-part' || index BE uint32, 32). */
export function phonePartKey(archiveKey, index) {
  const info = Buffer.concat([Buffer.from('msgr-history-part'), Buffer.alloc(4)]);
  info.writeUInt32BE(index >>> 0, info.length - 4);
  return Buffer.from(hkdfSync('sha256', archiveKey, Buffer.alloc(0), info, 32));
}
export const indexIndex = 0xffffffff;
export const sealPart = (archiveKey, index, plain) => peerSeal(phonePartKey(archiveKey, index), Buffer.alloc(12), plain);

/**
 * A complete archive as the phone uploads it. `messages` [{id, conversationId, direction, timestamp, body?, senderAci?}],
 * `media` [{messageId, contentType, bytes, fileName?}] (part n = the n-th entry, carried as given: the CALLER decides what
 * is inside the window, so a hostile archive can list older media too). Returns the uploaded objects, the decision fields
 * and the plaintexts (for scans).
 */
export function buildArchive({ archiveKey = randomBytes(32), aci, deviceId, createdAt, mediaCutoff = createdAt - 45 * dayMs, conversations, messages, media = [],
  archiveId = randomUUID(), corrupt = [] }) {
  const expiresAt = createdAt + 86_400 * 1000;
  const manifestMedia = media.map((m, i) => ({ contentType: m.contentType, ...(m.durationMs === undefined ? {} : { durationMs: m.durationMs }), ...(m.fileName ? { fileName: m.fileName } : {}), messageId: m.messageId, part: i + 1, position: 0,
    size: m.bytes.length }));
  const manifest = canonical({ aci, archiveId, conversations, createdAt, deviceId, expiresAt, media: manifestMedia, mediaCutoff, messages, v: 1 });
  const plains = [Buffer.from(manifest, 'utf8'), ...media.map((m) => Buffer.from(m.bytes))];
  // `corrupt`: part indices whose ciphertext is flipped BEFORE the index lists its digest (the digest matches, the tag does not).
  const parts = plains.map((plain, index) => {
    const sealed = sealPart(archiveKey, index, plain);
    if (corrupt.includes(index)) sealed[sealed.length - 20] ^= 1;
    return { index, attachmentId: randomUUID(), sealed };
  });
  const index = canonical({ archiveId, parts: parts.map((p) => ({ attachmentId: p.attachmentId, digest: sha256(p.sealed).toString('base64'), index: p.index,
    size: p.sealed.length })), v: 1 });
  const indexSealed = sealPart(archiveKey, indexIndex, Buffer.from(index, 'utf8')), indexAttachmentId = randomUUID();
  return { archiveKey, archiveId, expiresAt, manifest, index, parts, indexSealed, indexAttachmentId, indexDigest: sha256(indexSealed), plains,
    objects: [[indexAttachmentId, indexSealed], ...parts.map((p) => [p.attachmentId, p.sealed])] };
}

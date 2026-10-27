// MSGR-16.17-DESKTOP: the signed update metadata format (single owner: src/main/update-manifest.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sign } from 'node:crypto';
import { compareVersions, encodeEnvelope, manifestFormat, maxEnvelopeBytes, parseVersion, verifyArtifact, verifyEnvelope }
  from '../dist/main/update-manifest.js';
import { artifactBytes, envelope, manifestBytes, manifestFor, stranger, trusted } from './fixtures/update/make-fixtures.mjs';

const good = manifestFor('1.1.0', 'Version 1.1.0 notes');
const goodBytes = manifestBytes(good);

test('a manifest signed by the trusted signer verifies to its exact fields', () => {
  assert.equal(manifestFormat, 'msgr-update-manifest/1');
  const verdict = verifyEnvelope(envelope(goodBytes, trusted.privateKey), trusted.trustRoot);
  assert.deepEqual(verdict, { ok: true, manifest: good });
});
test('encodeEnvelope is the format the verifier reads (release tooling uses it)', () => {
  const bytes = encodeEnvelope(goodBytes, sign(null, goodBytes, trusted.privateKey));
  assert.deepEqual(Buffer.from(bytes), envelope(goodBytes, trusted.privateKey));
});
test('a wrong-signer manifest is refused', () => {
  assert.deepEqual(verifyEnvelope(envelope(goodBytes, stranger.privateKey), trusted.trustRoot), { ok: false });
});
test('manifest bytes altered after signing are refused', () => {
  const sig = sign(null, goodBytes, trusted.privateKey);
  const altered = manifestBytes({ ...good, notes: 'altered' });
  assert.deepEqual(verifyEnvelope(envelope(altered, null, sig), trusted.trustRoot), { ok: false });
});
test('malformed envelopes, keys and signed-but-off-schema manifests fail closed', () => {
  const signed = (m) => envelope(manifestBytes(m), trusted.privateKey);
  const refused = [
    ['not JSON', Buffer.from('nope')], ['array', Buffer.from('[]')], ['extra key', Buffer.from(JSON.stringify({ manifest: '', signature: '', x: 1 }))],
    ['non-canonical base64', Buffer.from(JSON.stringify({ manifest: 'e30', signature: 'AA' }))],
    ['oversize', Buffer.alloc(maxEnvelopeBytes + 1, 0x20)],
    ['wrong format', signed({ ...good, format: 'other/1' })], ['bad version', signed({ ...good, version: '1.1' })],
    ['extra field', signed({ ...good, url: 'https://evil.example/' })], ['path in file', signed({ ...good, artifact: { ...good.artifact, file: '../x' } })],
    ['bad digest', signed({ ...good, artifact: { ...good.artifact, sha256: 'ABC' } })], ['zero size', signed({ ...good, artifact: { ...good.artifact, size: 0 } })],
    ['control chars in notes', signed({ ...good, notes: 'a\u0000b' })], ['own __proto__', Buffer.from(envelope(Buffer.from('{"__proto__":{}}'), trusted.privateKey))],
  ];
  for (const [name, bytes] of refused) assert.deepEqual(verifyEnvelope(bytes, trusted.trustRoot), { ok: false }, name);
  for (const root of ['', 'not a key', trusted.privateKey.export({ type: 'pkcs8', format: 'pem' })]) {
    assert.deepEqual(verifyEnvelope(envelope(goodBytes, trusted.privateKey), root), { ok: false }, 'trust root must be an Ed25519 public key');
  }
});
test('artifact verification checks the exact size and SHA-256 the signed manifest names', () => {
  const bytes = artifactBytes('1.1.0');
  assert.equal(verifyArtifact(bytes, good), true);
  const tampered = Buffer.from(bytes); tampered[0] ^= 1;
  assert.equal(verifyArtifact(tampered, good), false);
  assert.equal(verifyArtifact(bytes.subarray(1), good), false);
});
test('versions are strict X.Y.Z and compare numerically (rollback detection)', () => {
  assert.deepEqual(parseVersion('10.2.3'), [10, 2, 3]);
  for (const v of ['1.0', '01.0.0', '1.0.0-beta', 'v1.0.0', '', 1, null]) assert.equal(parseVersion(v), null, String(v));
  assert.equal(compareVersions('0.9.0', '1.0.0'), -1); assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1); assert.equal(compareVersions('x', '1.0.0'), null);
});
test('the format module is pure: no Electron, no I/O, no logging, no key-bearing native boundary', async () => {
  const source = await readFile(new URL('../dist/main/update-manifest.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports, ['node:crypto']);
  assert.doesNotMatch(source, /console\.|native-boundary|electron/);
});

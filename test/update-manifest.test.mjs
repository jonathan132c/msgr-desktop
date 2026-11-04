// MSGR-16.17-DESKTOP: the signed update metadata format (single owner: src/main/update-manifest.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, sign } from 'node:crypto';
import { artifactDigest, artifactHashSliceBytes, compareVersions, encodeEnvelope, isTrustRoot, manifestFormat, maxEnvelopeBytes, parseVersion,
  verifyArtifact, verifyArtifactInSlices, verifyEnvelope } from '../dist/main/update-manifest.js';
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
// MSGR-11.55-DESKTOP: the release configuration stores the trust root string as given, so content after the first PEM
// block (an appended private key, a second key, any text) must make it invalid rather than ride along.
test('a trust root is exactly one public-key PEM block: trailing content is refused, trailing whitespace is not', () => {
  const privatePem = trusted.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const signedGood = envelope(goodBytes, trusted.privateKey);
  for (const [name, root] of [['appended private key', trusted.trustRoot + privatePem], ['appended text', `${trusted.trustRoot}x\n`],
    ['two public keys', trusted.trustRoot + stranger.trustRoot], ['leading text', `x\n${trusted.trustRoot}`]]) {
    assert.equal(isTrustRoot(root), false, name);
    assert.deepEqual(verifyEnvelope(signedGood, root), { ok: false }, name);
  }
  for (const [name, root] of [['as exported', trusted.trustRoot], ['trailing whitespace', `${trusted.trustRoot.trimEnd()}  \n\n`],
    ['CRLF line ends', trusted.trustRoot.replace(/\n/g, '\r\n')]]) {
    assert.equal(isTrustRoot(root), true, name); assert.equal(verifyEnvelope(signedGood, root).ok, true, name);
  }
});
test('artifact verification checks the exact size and SHA-256 the signed manifest names', () => {
  const bytes = artifactBytes('1.1.0');
  assert.equal(verifyArtifact(bytes, good), true);
  const tampered = Buffer.from(bytes); tampered[0] ^= 1;
  assert.equal(verifyArtifact(tampered, good), false);
  assert.equal(verifyArtifact(bytes.subarray(1), good), false);
});
// MSGR-11.55-DESKTOP: the updater's artifact digest is computed in slices with an event-loop turn between them, never
// as one synchronous hash over an artifact of up to maxArtifactBytes.
test('artifactDigest is the SHA-256 of the whole artifact, hashed slice by slice across event-loop turns', async () => {
  const bytes = artifactBytes('1.1.0');
  const whole = createHash('sha256').update(bytes).digest('hex');
  for (const slice of [1, 7, 64, bytes.length - 1, bytes.length, bytes.length + 1, artifactHashSliceBytes]) {
    assert.equal(await artifactDigest(bytes, slice), whole, String(slice));
  }
  assert.equal(await artifactDigest(new Uint8Array(0)), createHash('sha256').digest('hex'));
  await assert.rejects(artifactDigest(bytes, 0), RangeError);
  // Three slices -> two yields: a turn queued right after the call runs before the digest settles.
  let turned = false;
  const pending = artifactDigest(bytes, Math.ceil(bytes.length / 3)).then((hex) => ({ hex, turned }));
  setImmediate(() => { turned = true; });
  assert.deepEqual(await pending, { hex: whole, turned: true }, 'the main process gets a turn between slices');
  // One slice -> no yield: the same queued turn has not run when the digest settles.
  turned = false;
  const single = artifactDigest(bytes, bytes.length).then(() => turned);
  setImmediate(() => { turned = true; });
  assert.equal(await single, false, 'an artifact within one slice is hashed without a turn');
});
test('verifyArtifactInSlices agrees with verifyArtifact; the updater uses it, never one synchronous hash', async () => {
  const bytes = artifactBytes('1.1.0');
  const tampered = Buffer.from(bytes); tampered[tampered.length - 1] ^= 1;
  for (const [name, input] of [['good', bytes], ['tampered last byte', tampered], ['short', bytes.subarray(1)]]) {
    assert.equal(await verifyArtifactInSlices(input, good, 5), verifyArtifact(input, good), name);
  }
  assert.equal(await verifyArtifactInSlices(bytes, good, 5), true);
  const updater = await readFile(new URL('../dist/main/updater.js', import.meta.url), 'utf8');
  assert.match(updater, /await verifyArtifactInSlices\(artifact, manifest\)/);
  assert.doesNotMatch(updater, /verifyArtifact\(|createHash/);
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

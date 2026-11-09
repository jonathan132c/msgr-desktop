// MSGR-12.8-DESKTOP AC3 counterpart: the PRODUCTION history codec (dist/main/history-codec.js) and decision-envelope opener
// (dist/main/link-native.js) against the published MSGR-7.6-IOS vectors, copied verbatim into fixtures/history/ (sha256-pinned
// in provenance.json): the key exchange opens both sealed decisions to the exact plaintexts, the part keys equal the
// schema's, every sealed part opens to the published manifest / media / index bytes, and the phone fixture (written
// independently of the codec) reproduces every sealed byte. Tampered, truncated, swapped and mistyped inputs are refused whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hkdf, PublicKey } from '@signalapp/libsignal-client';
import { decisionFields, decisionOptional, decisionValues, decisionWire, decodeDecision, decodeIndex, decodeManifest, encodeDecision, expirySeconds, historyPartInfo,
  historyTransferInfo, indexPartIndex, mediaWindowDays, openPart, partDigest, partKey, partNonceHex, verifyPart } from '../dist/main/history-codec.js';
import { decodeEnvelope, decodePlaintext } from '../dist/main/link-codec.js';
import { historyKeyFrom, openEnvelope, openHistoryEnvelope } from '../dist/main/link-native.js';
import { canonical, decisionJson, fixturePrivateKey, indexIndex, phonePartKey, provenance, schema, schemaText, sealDecision, sealPart, sha256, vectors } from './fixtures/history/phone.mjs';

const kx = vectors.keyExchange, ar = vectors.archive;
const hex = (h) => Buffer.from(h, 'hex'), b64 = (s) => Buffer.from(s, 'base64');
const frame = (sealedBase64) => JSON.stringify({ ephemeralPublicKey: hex(kx.ephemeralPublicHex).toString('base64'), nonce: hex(kx.nonceHex).toString('base64'), ciphertext: sealedBase64 });
const archiveKey = hex(ar.archiveKeyHex);

test('provenance: the retained schema is the published linked-history-transfer-v1.json, unchanged', () => {
  assert.equal(sha256(schemaText).toString('hex'), provenance.schema.sha256);
  assert.deepEqual([schema.name, schema.producer, schema.consumers], ['msgr-linked-history-transfer-v1', 'MSGR-7.6-IOS', ['MSGR-12.8-DESKTOP']]);
});

test('key exchange: the published agreement and HKDF msgr-history-transfer key derive natively from the vector keys', () => {
  const agreement = Buffer.from(fixturePrivateKey(kx.newDevicePrivateHex).agree(PublicKey.deserialize(new Uint8Array(hex(kx.ephemeralPublicHex)))));
  assert.equal(agreement.toString('hex'), kx.agreementHex);
  assert.equal(Buffer.from(hkdf(32, agreement, new Uint8Array(Buffer.from(historyTransferInfo)), new Uint8Array(0))).toString('hex'), kx.derivedKeyHex);
  assert.equal(Buffer.from(fixturePrivateKey(kx.newDevicePrivateHex).getPublicKey().serialize()).toString('hex'), kx.newDevicePublicHex);
});

test('key exchange: both published decision envelopes open through the production holder to the exact plaintexts', () => {
  for (const [sealed, plaintext] of [[kx.transferSealedBase64, kx.transferPlaintext], [kx.startFreshSealedBase64, kx.startFreshPlaintext]]) {
    const envelope = decodeEnvelope(frame(sealed));
    assert.ok(envelope, 'the relayed body is a ProvisioningEnvelopeBody');
    assert.equal(openHistoryEnvelope(fixturePrivateKey(kx.newDevicePrivateHex), envelope)?.toString('utf8'), plaintext);
    const holder = historyKeyFrom(fixturePrivateKey(kx.newDevicePrivateHex));
    assert.equal(holder.open(envelope)?.toString('utf8'), plaintext);
    assert.equal(holder.discarded, true, 'the holder is spent by its one open');
    assert.equal(holder.open(envelope), null, 'a second (replayed) envelope never opens');
    assert.equal(openEnvelope(fixturePrivateKey(kx.newDevicePrivateHex), envelope), null, 'a decision never opens as a provisioning envelope (distinct HKDF info)');
  }
});

test('key exchange: the phone fixture reproduces both published sealed decisions byte for byte', () => {
  const options = () => ({ ephemeral: fixturePrivateKey(kx.ephemeralPrivateHex), nonce: hex(kx.nonceHex) });
  assert.equal(sealDecision(Buffer.from(kx.transferPlaintext), hex(kx.newDevicePublicHex), options()), frame(kx.transferSealedBase64));
  assert.equal(sealDecision(Buffer.from(kx.startFreshPlaintext), hex(kx.newDevicePublicHex), options()), frame(kx.startFreshSealedBase64));
});

test('decision: the production decoder reads both published plaintexts and its encoder writes them back byte for byte', () => {
  const t = decodeDecision(Buffer.from(kx.transferPlaintext));
  assert.deepEqual({ ...t, archiveKey: t.archiveKey.toString('base64'), indexDigest: t.indexDigest.toString('base64') }, { decision: 'transfer',
    aci: '00000000-0000-4000-8000-000000000001', deviceId: 2, linkCode: 'L', archiveId: '00000000-0000-4000-8000-0000000000a1',
    archiveKey: 'REREREREREREREREREREREREREREREREREREREREREQ=', indexAttachmentId: '00000000-0000-4000-8000-0000000000b1',
    indexDigest: 'VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=', expiresAt: 1800086400000 });
  assert.equal(encodeDecision(t).toString('utf8'), kx.transferPlaintext);
  const s = decodeDecision(Buffer.from(kx.startFreshPlaintext));
  assert.deepEqual(s, { decision: 'startFresh', aci: '00000000-0000-4000-8000-000000000001', deviceId: 2, linkCode: 'L' });
  assert.equal(encodeDecision(s).toString('utf8'), kx.startFreshPlaintext);
  assert.equal(decisionJson({ ...t }).toString('utf8'), kx.transferPlaintext, 'the phone fixture writes the producer plaintext');
});

test('decision: a mistyped, reordered, extended, nulled or mixed decision is refused whole', () => {
  const t = JSON.parse(kx.transferPlaintext), s = JSON.parse(kx.startFreshPlaintext);
  const bytes = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v));
  const refused = {
    'decision Transfer': { ...t, decision: 'Transfer' }, 'decision cancel': { ...s, decision: 'cancel' }, 'deviceId as a string': { ...t, deviceId: '2' },
    'deviceId 1 (the phone)': { ...s, deviceId: 1 }, 'v 2': { ...t, v: 2 }, 'null archiveId': { ...t, archiveId: null }, 'extra key': { ...t, history: true },
    'startFresh with an archive field': { ...s, archiveId: t.archiveId }, 'transfer without expiresAt': (({ expiresAt: _e, ...r }) => r)(t),
    '31-byte archive key': { ...t, archiveKey: Buffer.alloc(31, 0x44).toString('base64') }, 'uppercase aci': { ...t, aci: t.aci.replace('-4000-', '-4A00-') },
    'empty link code': { ...s, linkCode: '' }, 'string expiresAt': { ...t, expiresAt: String(t.expiresAt) },
    'reordered keys': JSON.stringify({ decision: t.decision, ...t }), 'whitespace': JSON.stringify(t, null, 1), 'not JSON': '{"v":1',
  };
  for (const [name, v] of Object.entries(refused)) assert.equal(decodeDecision(bytes(v)), null, name);
  assert.equal(decodePlaintext(Buffer.from(kx.transferPlaintext)), null, 'the v1 provisioning decoder never takes a decision (no archive key there)');
});

test('archive: the production part keys equal the published part 0 / part 1 / index keys (and the independent phone derivation)', () => {
  for (const [index, want] of [[0, ar.part0KeyHex], [1, ar.part1KeyHex], [indexPartIndex, ar.indexKeyHex]]) {
    assert.equal(partKey(archiveKey, index).toString('hex'), want, `part ${index}`);
    assert.equal(phonePartKey(archiveKey, index).toString('hex'), want, `phone part ${index}`);
  }
  assert.equal(indexPartIndex, indexIndex); assert.equal(partNonceHex, schema.archive.partNonceHex); assert.equal(historyPartInfo, 'msgr-history-part');
});

test('archive: every published sealed part opens through the production codec to the exact manifest, media and index bytes', async () => {
  const part0 = b64(ar.part0Base64), part1 = b64(ar.part1Base64), index = b64(ar.indexBase64);
  assert.deepEqual([sha256(part0).toString('hex'), sha256(part1).toString('hex'), sha256(index).toString('hex')], [ar.part0Sha256, ar.part1Sha256, ar.indexSha256]);
  assert.equal(openPart(archiveKey, 0, part0).toString('utf8'), ar.manifest);
  assert.equal(openPart(archiveKey, 1, part1).toString('hex'), ar.part1PlaintextHex);
  assert.equal(openPart(archiveKey, indexPartIndex, index).toString('utf8'), ar.index);
  assert.equal(await verifyPart(archiveKey, 1, part1), 3);
  assert.deepEqual(await partDigest(part1), sha256(part1));
  const decodedIndex = decodeIndex(Buffer.from(ar.index));
  assert.deepEqual(decodedIndex.parts.map((p) => [p.index, p.size, p.digest.toString('hex')]), [[0, part0.length, ar.part0Sha256], [1, part1.length, ar.part1Sha256]]);
  const manifest = decodeManifest(Buffer.from(ar.manifest), decodedIndex.parts.length);
  assert.ok(manifest, 'the published manifest decodes');
  assert.equal(manifest.mediaCutoff, manifest.createdAt - mediaWindowDays * 86_400_000, 'the 45-day window');
  assert.deepEqual(manifest.media.map((m) => [m.messageId, m.part, m.size]), [['m2', 1, 3]]);
  assert.deepEqual(manifest.messages.map((m) => [m.id, m.body]), [['m1', 'Hi'], ['m2', null]], 'an absent body is omitted, read as null');
  // The phone fixture (independent of the codec) seals the same plaintexts to the same bytes: zero base nonce, per-part keys.
  assert.equal(sealPart(archiveKey, 0, Buffer.from(ar.manifest)).toString('base64'), ar.part0Base64);
  assert.equal(sealPart(archiveKey, 1, hex(ar.part1PlaintextHex)).toString('base64'), ar.part1Base64);
  assert.equal(sealPart(archiveKey, indexIndex, Buffer.from(ar.index)).toString('base64'), ar.indexBase64);
  assert.equal(canonical(JSON.parse(ar.manifest)), ar.manifest); assert.equal(canonical(JSON.parse(ar.index)), ar.index);
});

test('archive: a tampered, truncated, swapped or re-keyed part never opens', async () => {
  const part0 = b64(ar.part0Base64), part1 = b64(ar.part1Base64);
  const flipped = Buffer.from(part0); flipped[10] ^= 1;
  assert.throws(() => openPart(archiveKey, 0, flipped), 'a flipped byte');
  assert.throws(() => openPart(archiveKey, 0, part0.subarray(0, part0.length - 1)), 'truncated');
  assert.throws(() => openPart(archiveKey, 0, part1), 'part 1 in part 0\'s place (its key is part 0\'s)');
  assert.throws(() => openPart(archiveKey, 1, part0), 'swapped the other way');
  assert.throws(() => openPart(Buffer.alloc(32, 0x45), 0, part0), 'another archive key');
  assert.equal(await verifyPart(archiveKey, 1, Buffer.concat([part1, Buffer.alloc(1)])), null, 'appended bytes');
  assert.equal(await verifyPart(archiveKey, 0, part1), null, 'a part under another part\'s key');
});

test('archive: the closed index and manifest refuse an unknown field, a wrong spelling, a dangling reference or a widened media window', () => {
  const m = JSON.parse(ar.manifest), ix = JSON.parse(ar.index);
  const manifest = (fn) => { const d = structuredClone(m); fn(d); return Buffer.from(canonical(d)); };
  const refused = {
    'unknown top-level field': manifest((d) => { d.history = []; }), 'unknown message field': manifest((d) => { d.messages[0].expiresAt = 1; }),
    'kind note-to-self': manifest((d) => { d.conversations[0].kind = 'note-to-self'; }), 'direction sent': manifest((d) => { d.messages[0].direction = 'sent'; }),
    'media naming part 0': manifest((d) => { d.media[0].part = 0; }), 'media naming a missing message': manifest((d) => { d.media[0].messageId = 'm9'; }),
    'message in an unlisted conversation': manifest((d) => { d.messages[0].conversationId = 'c9'; }), 'null title': manifest((d) => { d.conversations[0].title = null; }),
    'direct conversation without peerAci': manifest((d) => { delete d.conversations[0].peerAci; }), 'cutoff after createdAt': manifest((d) => { d.mediaCutoff = d.createdAt + 1; }),
    'cutoff widened past the window': manifest((d) => { d.mediaCutoff = d.createdAt - 47 * 86_400_000; }), 'repeated message id': manifest((d) => { d.messages.push(d.messages[0]); }),
  };
  for (const [name, bytes] of Object.entries(refused)) assert.equal(decodeManifest(bytes, 2), null, name);
  assert.equal(decodeManifest(Buffer.from(JSON.stringify(m, null, 1)), 2), null, 'non-canonical whitespace');
  assert.equal(decodeManifest(Buffer.from(ar.manifest), 1), null, 'media naming a part the index does not list');
  for (const [name, fn] of Object.entries({ 'index out of order': (d) => { d.parts.reverse(); }, 'extra part field': (d) => { d.parts[0].key = 'x'; },
    'short digest': (d) => { d.parts[0].digest = Buffer.alloc(31).toString('base64'); }, 'no parts': (d) => { d.parts = []; } })) {
    const d = structuredClone(ix); fn(d); assert.equal(decodeIndex(Buffer.from(canonical(d))), null, name);
  }
});

test('MSGR-11.96 R1: the manifest\'s createdAt is tied to its expiresAt by the producer rule (expiresAt = createdAt + expirySeconds * 1000)', () => {
  const m = JSON.parse(ar.manifest);
  const manifest = (fn) => { const d = structuredClone(m); fn(d); return Buffer.from(canonical(d)); };
  assert.equal(m.expiresAt, m.createdAt + expirySeconds * 1000, 'the published vector keeps the tie');
  assert.ok(decodeManifest(Buffer.from(ar.manifest), 2), 'the exact tie decodes (positive control)');
  // Each mutation keeps the 46-day mediaCutoff window satisfied, so only the createdAt / expiresAt tie can refuse it.
  for (const [name, fn] of [['expiresAt + 1 ms', (d) => { d.expiresAt += 1; }], ['expiresAt - 1 ms', (d) => { d.expiresAt -= 1; }],
    ['createdAt + 1 ms', (d) => { d.createdAt += 1; }], ['createdAt a day earlier', (d) => { d.createdAt -= 86_400_000; }]]) {
    assert.equal(decodeManifest(manifest(fn), 2), null, name);
  }
});

test('MSGR-11.96 R3: a multi-chunk part\'s digest and chunk verify yield to the event loop between 1 MiB steps', async () => {
  const plain = Buffer.alloc(3 * 1_048_576 + 100, 0x61), sealed = sealPart(archiveKey, 1, plain);
  let ticks = 0, on = true;
  const tick = () => { if (on) { ticks += 1; setImmediate(tick); } };
  try {
    setImmediate(tick);
    const digest = await partDigest(sealed);
    assert.ok(ticks > 0, `the event loop turned while the part was hashed (ticks ${ticks})`);
    assert.deepEqual(digest, sha256(sealed), 'the sliced digest is the SHA-256 of the whole ciphertext');
    const before = ticks;
    assert.equal(await verifyPart(archiveKey, 1, sealed), plain.length, 'every chunk opens to the plaintext length');
    assert.ok(ticks > before, `the event loop turned while the chunks were opened (ticks ${ticks - before})`);
  } finally { on = false; }
});

test('the codec\'s exported wire facts are the published contract\'s: field order, optional set, enum spelling, window and expiry', () => {
  assert.deepEqual([...decisionFields], schema.keyExchange.plaintextKeyOrder);
  assert.deepEqual([...decisionValues], schema.keyExchange.decisionValues);
  assert.deepEqual([...decisionOptional], ['archiveId', 'archiveKey', 'indexAttachmentId', 'indexDigest', 'expiresAt']);
  for (const f of decisionFields) assert.equal(decisionWire[f].nullable, false, `${f} is never null`);
  assert.deepEqual([...decisionWire.decision.enum], ['transfer', 'startFresh']);
  assert.match(schema.keyExchange.kdf, new RegExp(`info '${historyTransferInfo}'`));
  assert.match(schema.archive.partKey, new RegExp(historyPartInfo));
  assert.deepEqual([schema.policy.mediaWindowDays, schema.policy.expirySeconds], [mediaWindowDays, expirySeconds]);
});

// MSGR-6.20-DESKTOP AC1 (clause 1c): the retained msgr-ios MSGR-6.19-IOS "Group sent sync" vector against the PRODUCTION codec, plus the
// producer's reader rules (msgr-ios GroupSentSyncVectorTests) and the proposal record contracts/msgr-6-20-desktop.yaml. Pure codec:
// no store, no network. The published inventory (account-sync-contract.test.mjs) stays untouched: the group form is its own constants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { accountEventKinds, accountFamilies, accountStateWire, decodeAccountDocument, encodeAccountDocument, groupSentContentKinds, groupSentSyncOptional,
  groupSentSyncWire, refusalOf, sentContentKinds } from '../dist/main/account-sync-codec.js';
import { encodeAttachment } from '../dist/main/attachments-codec.js';
import { canonicalJson, pad, unpad } from '../dist/main/sync-codec.js';

const root = new URL('../', import.meta.url);
const fixture = JSON.parse(await readFile(new URL('test/fixtures/account-sync/ios-group-sent-sync.json', root), 'utf8'));
const record = await readFile(new URL('contracts/msgr-6-20-desktop.yaml', root), 'utf8');
const vector = JSON.parse(fixture.json), group = vector.groupId;
const bytes = (value) => pad(Buffer.from(typeof value === 'string' ? value : canonicalJson(value), 'utf8'));
const decode = (value) => decodeAccountDocument(bytes(value));
const text = { v: 1, kind: 'text', timestamp: 1800000780000, body: 'see you at 7' };
const wire = (over = {}) => ({ v: 1, kind: 'sentSync', groupId: group, timestamp: 1800000780000, content: text, ...over });
const attachment = (groupId = group) => JSON.parse(unpad(encodeAttachment({ timestamp: 1800000720000, body: 'notes', expireTimerSeconds: null, groupId,
  attachments: [{ attachmentId: randomUUID(), contentType: 'image/jpeg', digest: Buffer.alloc(32, 0x22), key: Buffer.alloc(32, 0x11), nonce: Buffer.alloc(12, 0x33),
    size: 412337, viewOnce: false, fileName: null, width: 2048, height: 1536, duration: null }] })).toString('utf8'));

// The sibling msgr-ios checkout sits at ../msgr-ios from the primary checkout and ../../msgr-ios from a worktree. Absent = a NAMED skip
// (unproven, not passed): the retained fixture and its sha256 are then the binding pin.
const siblingDoc = (await Promise.all(['../msgr-ios', '../../msgr-ios'].map((dir) => readFile(new URL(`${dir}/docs/content-schema.md`, root), 'utf8').catch(() => null)))).find((d) => d !== null);
test('MSGR-6.20 AC1c: the vector line in the sibling msgr-ios docs/content-schema.md equals the retained fixture', { skip: siblingDoc === undefined ? 'UNPROVEN: no sibling msgr-ios checkout (../msgr-ios or ../../msgr-ios)' : false }, () => {
  assert.ok(siblingDoc.includes(`${fixture.json}\n`));
});

test('MSGR-6.20 AC1c: the retained producer vector is pinned by its sha256 and decodes to the normalized group event', () => {
  assert.equal(createHash('sha256').update(fixture.json).digest('hex'), fixture.sha256);
  assert.equal(Buffer.byteLength(fixture.json), fixture.unpaddedLength);
  assert.equal(fixture.paddedLength, 320);
  assert.deepEqual(decodeAccountDocument(pad(Buffer.from(fixture.json, 'utf8'))), { v: 1, kind: 'groupSentSync', groupId: group, timestamp: 1800000780000,
    content: { v: 1, kind: 'text', timestamp: 1800000780000, body: 'see you at 7' } });
});

test('MSGR-6.20 AC1c: the production encoder writes the producer\'s bytes (sorted keys, no destinationAci, 320 padded) for the decoded event', () => {
  const event = decodeAccountDocument(pad(Buffer.from(fixture.json, 'utf8')));
  const out = encodeAccountDocument(event);
  assert.equal(out.length, 320);
  assert.deepEqual(out, pad(Buffer.from(fixture.json, 'utf8')));
  assert.equal(JSON.parse(unpad(out).toString('utf8')).destinationAci, undefined);
});

test('MSGR-6.20 the record carries the same vector and the published inventory is untouched', () => {
  assert.ok(record.includes(fixture.json), 'contracts/msgr-6-20-desktop.yaml names the retained vector verbatim');
  assert.ok(record.includes(fixture.commit));
  assert.deepEqual([...groupSentContentKinds], ['text', 'attachment']);
  assert.deepEqual(Object.values(groupSentSyncWire), ['v', 'kind', 'groupId', 'timestamp', 'content']);
  assert.deepEqual([...groupSentSyncOptional], ['groupSentSync.destinationAci']);
  assert.deepEqual([...sentContentKinds], ['text', 'reaction', 'edit', 'pin', 'timerUpdate']);
  assert.equal(accountFamilies.includes('groupSentSync'), false, 'not one of the published ten families');
  assert.equal(accountEventKinds.includes('groupSentSync'), false);
  assert.equal(Object.values(accountStateWire).includes('groupId'), false, 'the published wire inventory has no groupId');
});

test('MSGR-6.20 reader rules (msgr-ios GroupSentSyncVectorTests): case-insensitive lowercased groupId, a valid one wins over any destinationAci', () => {
  assert.equal(decode(wire({ groupId: group.toUpperCase() })).groupId, group, 'uppercase accepted, kept lowercase');
  assert.equal(decode(wire({ destinationAci: 'b' })).groupId, group, 'a valid groupId wins over even the string "b"');
  assert.equal('destinationAci' in decode(wire({ destinationAci: '11111111-1111-4111-8111-111111111111' })), false, 'never carried into the event');
  assert.equal(decode(wire()).kind, 'groupSentSync');
});

test('MSGR-6.20 reader rules: a non-UUID groupId refuses the WHOLE document, never re-read as a 1:1 copy, even beside a valid destinationAci', () => {
  for (const bad of ['g', '', 7, null, `${group}x`, ['a']]) {
    const doc = wire({ groupId: bad, destinationAci: '11111111-1111-4111-8111-111111111111' });
    assert.equal(decode(doc), null, `groupId ${JSON.stringify(bad)}`);
    assert.equal(refusalOf(bytes(doc)), 'malformed');
  }
  assert.equal(decode({ v: 1, kind: 'sentSync', destinationAci: '11111111-1111-4111-8111-111111111111', timestamp: 1, content: text })?.kind, 'sentSync', 'control: the 1:1 form still reads');
});

test('MSGR-6.20 reader rules: only a group text or attachment of the SAME group nests; everything else, and any extra or missing field, is refused whole', () => {
  const stamp = { timestamp: 1800000780000 };
  for (const content of [{ v: 1, kind: 'reaction', ...stamp, targetTimestamp: 1, targetAuthorAci: '11111111-1111-4111-8111-111111111111', emoji: '👍', remove: false },
    { v: 1, kind: 'edit', ...stamp, targetTimestamp: 1, body: 'x' }, { v: 1, kind: 'pin', ...stamp, targetTimestamp: 1, targetAuthorAci: '11111111-1111-4111-8111-111111111111', unpin: false },
    { v: 1, kind: 'timerUpdate', ...stamp, expireTimerSeconds: 60 }, wire()]) assert.equal(decode(wire({ content })), null, content.kind);
  assert.equal(decode(wire({ content: { ...text, extra: 1 } })), null, 'the text rules stay closed');
  assert.equal(decode(wire({ extra: 1 })), null);
  const noGroup = Object.fromEntries(Object.entries(attachment()).filter(([k]) => k !== 'groupId'));
  assert.equal(decode(wire({ content: attachment() }))?.content.kind, 'attachment');
  assert.equal(decode(wire({ content: attachment(randomUUID()) })), null, 'an attachment naming another group');
  assert.equal(decode(wire({ content: noGroup })), null, 'an attachment naming none');
  assert.equal(decode(wire({ content: { ...attachment(), groupId: group.toUpperCase() } }))?.groupId, group, 'its groupId is read case-insensitively as the producer\'s attachment is');
});

test('MSGR-6.20 groupSentSync is an in-process kind only: a document naming it on the wire is refused, and an event is never written under it', () => {
  assert.equal(decode({ v: 1, kind: 'groupSentSync', groupId: group, timestamp: 1, content: text }), null);
  assert.equal(JSON.parse(unpad(encodeAccountDocument({ v: 1, kind: 'groupSentSync', groupId: group, timestamp: 5, content: text })).toString('utf8')).kind, 'sentSync');
  assert.throws(() => encodeAccountDocument({ v: 1, kind: 'groupSentSync', groupId: 'g', timestamp: 5, content: text }));
});

// MSGR-14.5-DESKTOP: the reaction wire against the PUBLISHED producers. The peer document is msgr-ios docs/content-schema.md
// `reaction` (MSGR-5.7-IOS, vectors "Reaction" / "Reaction removed", transcribed verbatim below) through the production codec;
// the own-device copy is the retained MSGR-7.5-IOS producer bytes (fixtures/account-sync/ios-vectors.json "sentSync reaction"
// and its conflict pair) through the production account-state codec and reducer; the proposal contracts/msgr-14-5-desktop.yaml
// against both; and the pinned contract-gate receipts (`npm run contract:reaction-receipts`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { decodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { accountReducers } from '../dist/main/account-sync-reducers.js';
import { nextReactions } from '../dist/main/reactions.js';
import { decodePeerDocument, encodeReaction, maxEmojiBytes, reactionOptional, reactionWire } from '../dist/main/messages-codec.js';
import { pad } from '../dist/main/sync-codec.js';
import { canonical, events, vectorByName, vectors } from './fixtures/account-sync/phone.mjs';
import { parseYamlSubset } from './fixtures/contracts/yaml-subset.mjs';

const padded = (text) => pad(Buffer.from(text, 'utf8'));
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const author = '5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21';
// msgr-ios docs/content-schema.md "Reaction" (172 bytes, padded 320) and "Reaction removed" (171 bytes, padded 320).
const added = '{"emoji":"❤️","kind":"reaction","remove":false,"targetAuthorAci":"5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21","targetTimestamp":1800000000000,"timestamp":1800000420000,"v":1}';
const removed = '{"emoji":"❤️","kind":"reaction","remove":true,"targetAuthorAci":"5c1d7c4e-2b7a-4f1e-9a43-3c0b6a1d8e21","targetTimestamp":1800000000000,"timestamp":1800000480000,"v":1}';

test('the production encoder writes the published "Reaction" and "Reaction removed" vectors byte for byte (172 / 171 bytes, each padded to 320)', () => {
  assert.deepEqual([Buffer.byteLength(added), Buffer.byteLength(removed)], [172, 171]);
  const a = encodeReaction(1800000420000, 1800000000000, author, '❤️', false), r = encodeReaction(1800000480000, 1800000000000, author, '❤️', true);
  assert.deepEqual([a.length, r.length], [320, 320]);
  assert.deepEqual(a, padded(added)); assert.deepEqual(r, padded(removed));
  assert.deepEqual(Object.keys(reactionWire), ['v', 'reaction.kind', 'reaction.timestamp', 'reaction.targetTimestamp', 'reaction.targetAuthorAci', 'reaction.emoji', 'reaction.remove']);
  assert.deepEqual([...reactionOptional], [], 'remove is always written');
  assert.equal(maxEmojiBytes, 64);
});

test('read with the producer\'s rules: both vectors, any key order, unknown fields ignored, an ABSENT remove reads false; a mistyped field is malformed (null), never guessed', () => {
  assert.deepEqual(decodePeerDocument(padded(added)), { kind: 'reaction', timestamp: 1800000420000, targetTimestamp: 1800000000000, targetAuthorAci: author, emoji: '❤️', remove: false });
  assert.equal(decodePeerDocument(padded(removed)).remove, true);
  assert.deepEqual(decodePeerDocument(padded(`{"v":1,"x":1,"timestamp":5,"kind":"reaction","emoji":"👍","targetTimestamp":4,"targetAuthorAci":"${author}"}`)),
    { kind: 'reaction', timestamp: 5, targetTimestamp: 4, targetAuthorAci: author, emoji: '👍', remove: false });
  const doc = (patch) => padded(JSON.stringify({ v: 1, kind: 'reaction', timestamp: 5, targetTimestamp: 4, targetAuthorAci: author, emoji: '👍', remove: false, ...patch }));
  for (const bad of [{ timestamp: '5' }, { targetTimestamp: -1 }, { targetAuthorAci: author.toUpperCase() }, { targetAuthorAci: 'nobody' }, { emoji: '' }, { emoji: 7 },
    { emoji: '👍'.repeat(17) }, { remove: 'true' }, { remove: null }]) assert.equal(decodePeerDocument(doc(bad)), null, JSON.stringify(bad));
  for (const [ts, target, aci, emoji, remove] of [[-1, 0, author, '👍', false], [1, 0, 'x', '👍', false], [1, 0, author, '', false], [1, 0, author, 'x'.repeat(65), false], [1, 0, author, '👍', 'no']]) {
    assert.throws(() => encodeReaction(ts, target, aci, emoji, remove), /reaction refused/);
  }
});

test('the retained MSGR-7.5-IOS producer bytes: the sentSync reaction decodes through the production codec and its conflict pair converges by the producer\'s tie-break', async () => {
  const event = decodeAccountDocument(Buffer.from(vectorByName('sentSync reaction'), 'utf8'));
  assert.equal(event.content.kind, 'reaction');
  assert.deepEqual(Object.keys(event.content).sort(), ['emoji', 'kind', 'remove', 'targetAuthorAci', 'targetTimestamp', 'timestamp', 'v']);
  const state = (versions) => ({ format: 'msgr-account-state/1', versions });
  const a = decodeAccountDocument(Buffer.from(vectors.conflict.a, 'utf8')), b = decodeAccountDocument(Buffer.from(vectors.conflict.b, 'utf8'));
  const key = `reaction:${a.content.targetAuthorAci}:${a.content.targetTimestamp}`, own = '99999999-9999-4999-8999-999999999999';
  for (const [first, second] of [[a, b], [b, a]]) {
    const one = accountReducers.reaction(state({}), first, own), after = state({ ...one.set });
    const two = accountReducers.reaction(after, second, own), final = two ? { ...after.versions, ...two.set } : after.versions;
    assert.equal(final[key][1], vectors.conflict.winner === 'b' ? '👍' : '🎉');
  }
  // The slot's per-reactor rule decides the same winner (reactions.ts supersedes = the account state's).
  assert.equal(nextReactions(nextReactions(undefined, own, '🎉', 1800000001000), own, '👍', 1800000001000)[own][1], vectors.conflict.winner === 'b' ? '👍' : '🎉');
});

test('MSGR-11.132-DESKTOP invalid emoji is a decoded sentSync semantic no-op before LWW selection', () => {
  const own = '99999999-9999-4999-8999-999999999999', key = `reaction:${author}:4`;
  for (const emoji of ['not-emoji', '👍👍', '']) {
    const event = decodeAccountDocument(padded(canonical(events.reaction(author, 100, author, 4, emoji))));
    assert.ok(event, 'the closed wire shape is valid: this is not a malformed document');
    for (const versions of [{}, { [key]: [5, '👍'] }, { [key]: [6, ''] }]) {
      const state = Object.freeze({ format: 'msgr-account-state/1', versions: Object.freeze(versions) }), before = JSON.stringify(state);
      assert.equal(accountReducers.reaction(state, event, own), null, `invalid ${JSON.stringify(emoji)} has no change or history effect`);
      assert.equal(JSON.stringify(state), before, 'the existing version is untouched');
    }
  }
});

test('MSGR-11.132-DESKTOP valid UTF-8 ties and removals retain the published account LWW rule', async () => {
  const own = '99999999-9999-4999-8999-999999999999', key = `reaction:${author}:4`, state = (versions) => ({ format: 'msgr-account-state/1', versions });
  const event = (emoji, remove = false, at = 10) => decodeAccountDocument(padded(canonical(events.reaction(author, at, author, 4, emoji, remove))));
  const [low, high] = ['👍', '🎉'].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (const [first, second] of [[low, high], [high, low]]) {
    const one = accountReducers.reaction(state({}), event(first), own);
    const two = accountReducers.reaction(state(one.set), event(second), own);
    assert.deepEqual((two ?? one).set[key], [10, high], 'same winner in both arrival orders');
  }
  const removal = accountReducers.reaction(state({ [key]: [9, high] }), event('not-emoji', true), own);
  assert.deepEqual(removal.set[key], [10, ''], 'remove ignores its emoji and records a dated tombstone');
  const writes = [];
  await removal.effect({ store: { get: () => undefined }, ownAci: own, activity: null,
    drafts: { conversationFor: () => 'direct-chat' }, history: { reactToMessage: async (...args) => { writes.push(args); } } });
  assert.deepEqual(writes, [['direct-chat', `${author}:4`, own, null, 10]], 'removal still clears history');
  assert.equal(accountReducers.reaction(state(removal.set), event(high, false, 9), own), null, 'a stale add cannot revive it');
});

test('record: owns exactly messages.react, exposes no wire, depends on the published account state for the reaction fields the codec writes, names its gaps', async () => {
  const record = parseYamlSubset(await read('contracts/msgr-14-5-desktop.yaml'));
  assert.equal(record.key, 'MSGR-14.5-DESKTOP');
  assert.deepEqual(record.exposedSurface, { capabilities: ['messages.react'], registrationApi: false, recoveryKeyApi: false });
  assert.deepEqual(record.exposes, []);
  assert.deepEqual(record.dependsOn.map((d) => d.name), ['msgr-linked-account-state-v1']);
  const requires = record.dependsOn[0].requires;
  for (const field of ['reaction.timestamp', 'reaction.targetTimestamp', 'reaction.targetAuthorAci', 'reaction.emoji', 'reaction.remove']) {
    assert.ok(requires.fields.includes(field), field);
    assert.deepEqual(requires.wire[field], { name: reactionWire[field], nullable: false, optional: false }, field);
  }
  assert.deepEqual(record.consumesWire.spec.fields, Object.keys(reactionWire));
  assert.equal(record.consumesWire.spec.vectorPaddedLength, 320);
  assert.match(record.consumes.reaction, /\{v, kind, timestamp, targetTimestamp, targetAuthorAci, emoji, remove\}/);
  for (const gap of ['groupReaction', 'artboard', 'phoneConvergence']) assert.ok(record.prerequisites[gap], gap);
});

test('the retained gate receipts: every scenario passed, for THIS proposal (hash-bound), against the published MSGR-7.5-IOS record; the no-op never counts as evidence', async () => {
  const receipts = JSON.parse(await read('test/fixtures/contracts/reaction-receipts.json'));
  const proposal = await read('contracts/msgr-14-5-desktop.yaml');
  assert.equal(receipts.ticket, 'MSGR-14.5-DESKTOP');
  assert.equal(receipts.generatedBy, 'scripts/reaction-contract-receipts.mjs');
  assert.equal(receipts.consumerProposal.sha256, createHash('sha256').update(proposal).digest('hex'), 'regenerate the receipts after changing the proposal');
  assert.equal(receipts.allPass, true);
  assert.deepEqual(receipts.scenarios.map((s) => [s.expectedExit, s.exit, s.pass]), receipts.scenarios.map((s) => [s.expectedExit, s.expectedExit, true]));
  assert.deepEqual(receipts.scenarios.map((s) => s.expectedExit), [0, 1, 1, 1, 1, 1, 2, 0]);
  assert.equal(receipts.scenarios.at(-1).countsAsEvidence, false);
  assert.ok(!JSON.stringify(receipts).includes('/Users/'), 'no host path retained');
});

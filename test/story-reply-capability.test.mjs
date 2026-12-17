// MSGR-23.7-DESKTOP (tests named MSGR-23.7 ACn): the registry, preload and composition pins of the two sending story channels
// (stories-security.ts spread into security.ts's ONE registry), their whole-call request refusals and the dispatcher's response
// re-derivation, through the PRODUCTION dispatcher: a request carries only an opaque story ref plus the text or one of three emoji,
// an answer only a closed state word; stories.view's widened answer (the placeholder and the gate) is re-derived too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import * as storiesSecurity from '../dist/main/stories-security.js'; // a namespace, so a pre-fix base (no reply exports) fails the named test, not the import
const { storyReactions, storySendStates, storyViewerCapabilities } = storiesSecurity;
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = { message: 'capability refused' };
const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32), heart = '❤️';
const channels = ['stories.reply', 'stories.react'];
const call = (channel, payload, answer) => dispatchCapability({ [channel]: () => answer }, { senderUrl: entry, entrypoint: entry, channel, payload });

// The run pins only this ticket's own two channels (capability-pin.mjs): MSGR-23.25's video channels also follow the viewer's five.
test('MSGR-23.7 AC7: the registry gains exactly stories.reply and stories.react with the viewer\'s channels, spread unchanged; the preload bridges them; main composes them', async () => {
  assertRegistryRun(capabilities, channels, 'the two sending channels, contiguously and in order');
  for (const channel of channels) assert.deepEqual(capabilities[channel], storyViewerCapabilities[channel], `${channel} is spread unchanged`);
  assert.deepEqual(capabilities['stories.reply'], { request: { storyRef: 'string', text: 'string' }, response: { schemaVersion: 'number', state: 'string' } });
  assert.deepEqual(capabilities['stories.react'], { request: { storyRef: 'string', emoji: 'string' }, response: { schemaVersion: 'number', state: 'string' } });
  for (const channel of channels) {
    const fields = [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)].join(' ');
    assert.doesNotMatch(fields, /aci|timestamp|url|key|pointer|digest|groupId|pin/i, `${channel} carries no identifier field`);
  }
  assertPreloadRun(await read('src/preload/preload.cjs'), channels, 'the preload bridges both, contiguously and in order');
  const main = await read('src/main/main.ts');
  assert.match(main, /replies: \(\) => storyReplies/, 'the viewer is composed with the reply service');
  assert.match(main, /createStoryReplies\(\{ lane: \(\) => messages\.pinLane\(\)/, 'the service sends only through messages.ts\'s outbox lane');
  assert.match(main, /storyReaction: \(conversationId, aci, own, doc\) => receivedStoryReaction\(/, 'the message path hands a decrypted story reaction to the service');
  assert.deepEqual([...storyReactions], [heart, '😂', '🔥']);
  assert.deepEqual([...storySendStates], ['queued', 'waiting', 'held', 'unsupported', 'unavailable']);
});

test('MSGR-23.7 AC1: malformed, extra or foreign requests are refused whole and never reach the viewer', async () => {
  const seen = [], handlers = storyViewerBoundary(() => ({ reply: async (...a) => { seen.push(a); return 'queued'; }, react: async (...a) => { seen.push(a); return 'queued'; } }));
  const go = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await go('stories.reply', { storyRef: ref, text: 'Count me in' }), { schemaVersion: 1, state: 'queued' });
  assert.deepEqual(await go('stories.react', { storyRef: ref, emoji: heart }), { schemaVersion: 1, state: 'queued' });
  assert.equal(seen.length, 2);
  const bad = [['stories.reply', { storyRef: ref, text: '' }], ['stories.reply', { storyRef: ref, text: '  ' }], ['stories.reply', { storyRef: ref, text: 'x'.repeat(4097) }],
    ['stories.reply', { storyRef: ref.toUpperCase(), text: 'hi' }], ['stories.reply', { storyRef: 'nope', text: 'hi' }], ['stories.reply', { storyRef: ref }], ['stories.reply', { text: 'hi' }],
    ['stories.reply', { storyRef: ref, text: 'hi', aci: '1' }], ['stories.reply', { storyRef: ref, text: 5 }],
    ['stories.react', { storyRef: ref, emoji: '👍' }], ['stories.react', { storyRef: ref, emoji: '' }], ['stories.react', { storyRef: ref, emoji: 'heart' }],
    ['stories.react', { storyRef: ref }], ['stories.react', { storyRef: ref, emoji: heart, remove: true }], ['stories.react', { storyRef: 'x', emoji: heart }]];
  for (const [channel, payload] of bad) await assert.rejects(go(channel, payload), refused, `${channel} ${JSON.stringify(payload).slice(0, 50)}`);
  for (const channel of channels) await assert.rejects(dispatchCapability(handlers, { senderUrl: 'https://example.com/', entrypoint: entry, channel, payload: { storyRef: ref, text: 'hi', emoji: heart } }), refused, `${channel} foreign sender`);
  assert.equal(seen.length, 2, 'nothing refused reached the viewer');
});

test('MSGR-23.7 AC1: the dispatcher re-derives the answers: only a closed state word crosses; stories.view\'s placeholder and gate are re-derived', async () => {
  for (const state of storySendStates) assert.equal((await call('stories.reply', { storyRef: ref, text: 'hi' }, { schemaVersion: 1, state })).state, state);
  for (const answer of [{ schemaVersion: 1, state: 'sent' }, { schemaVersion: 1, state: '' }, { schemaVersion: 2, state: 'queued' }, { schemaVersion: 1, state: 'queued', aci: 'x' }, { schemaVersion: 1 }]) {
    await assert.rejects(call('stories.react', { storyRef: ref, emoji: heart }, answer), refused, JSON.stringify(answer));
  }
  const story = { schemaVersion: 1, found: true, storyRef: ref, kind: 'text', body: 'b', background: '#3E6B14', font: 'display', caption: '', subtitle: '1 h ago · 1 of 1',
    position: 1, total: 1, duration: 5000, hasLink: false, viewed: false, chatRef: '', replyName: 'Reply to Mara…', canReply: true };
  const view = (patch) => call('stories.view', { ref, index: 0 }, { ...story, ...patch });
  assert.deepEqual(await view({}), story);
  for (const patch of [{ replyName: '' }, { replyName: 'Mara' }, { replyName: 'Reply to …' }, { replyName: 'Reply to Mara Okafor…' }, { replyName: `Reply to ${'x'.repeat(65)}…` }, { replyName: 'Reply to Mara…\n' },
    { canReply: 'yes' }, { canReply: undefined }]) await assert.rejects(view(patch), refused, JSON.stringify(patch).slice(0, 60));
  const none = { schemaVersion: 1, found: false, storyRef: '', kind: '', body: '', background: '', font: '', caption: '', subtitle: '', position: 0, total: 0, duration: 0, hasLink: false, viewed: false, chatRef: '', replyName: '', canReply: false };
  assert.deepEqual(await call('stories.view', { ref, index: 0 }, none), none);
  for (const patch of [{ replyName: 'Reply to Mara…' }, { canReply: true }]) await assert.rejects(call('stories.view', { ref, index: 0 }, { ...none, ...patch }), refused, 'a not-found answer is wholly empty');
});

test('MSGR-23.7 AC7: without a service (unlinked) both channels answer unavailable and the viewer is never reached', async () => {
  const handlers = storyViewerBoundary(() => null);
  assert.deepEqual(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel: 'stories.reply', payload: { storyRef: ref, text: 'hi' } }), { schemaVersion: 1, state: 'unavailable' });
  assert.deepEqual(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel: 'stories.react', payload: { storyRef: ref, emoji: heart } }), { schemaVersion: 1, state: 'unavailable' });
});

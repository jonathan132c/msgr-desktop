// MSGR-23.21-DESKTOP (tests named MSGR-23.21): the three photo / video story channels' reviewed shapes, bounds and closed copy, through the
// PRODUCTION dispatcher (security.ts dispatchCapability) over handler tables that answer exactly what a test says, so a request the
// dispatcher refuses never reaches a handler and an answer outside the schema never reaches the renderer. The real handlers are
// test/story-media.test.mjs (pick) and test/story-media-post.test.mjs (post).
import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import * as storiesSecurity from '../dist/main/stories-security.js';

// Read through the module namespace, so a pre-fix build (no media channels, no note table) fails these tests by assertion, not at import.
const { storiesRequestOk, storiesResponseOk, storyMediaNote, storyVideoTooLongNote } = storiesSecurity;

const entry = 'file:///app/dist/renderer/index.html';
const ref = 'a1'.repeat(16), videoNote = 'Videos can be up to 30 seconds', failed = "Couldn't post. Check your connection.";
const answerWith = (channel, response) => { const calls = []; const table = { [channel]: (request) => { calls.push(request); return typeof response === 'function' ? response(request) : response; } };
  return { calls, call: (payload) => dispatchCapability(table, { senderUrl: entry, entrypoint: entry, channel, payload }) }; };
const pick = (over = {}) => ({ schemaVersion: 1, state: 'picked', kind: 'photo', ref, note: '', width: 0, height: 0, rgba: '', seconds: 0, ...over });
const pixels = (w, h) => ({ width: w, height: h, rgba: Buffer.alloc(w * h * 4, 7).toString('base64') });

test('MSGR-23.21 AC1: the registry gains exactly stories.pickMedia, stories.discardMedia and stories.postMedia, after the custom-list channels', () => {
  const keys = Object.keys(capabilities), at = keys.indexOf('stories.createList');
  assert.deepEqual(keys.slice(at + 1, at + 4), ['stories.pickMedia', 'stories.discardMedia', 'stories.postMedia']);
  assert.equal(keys[at + 4], 'privacy.status');
  assert.deepEqual(Object.keys(capabilities['stories.pickMedia'].request), ['kind'], 'the pick request is {kind} and nothing else: no path, no name');
  assert.deepEqual(Object.keys(capabilities['stories.pickMedia'].response), ['schemaVersion', 'state', 'kind', 'ref', 'note', 'width', 'height', 'rgba', 'seconds']);
  assert.deepEqual(capabilities['stories.discardMedia'], { request: { ref: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(capabilities['stories.postMedia'], { request: { media: 'string', caption: 'string', audience: 'string' }, response: { schemaVersion: 'number', state: 'string', note: 'string' } });
  assert.equal(Object.isFrozen(capabilities['stories.pickMedia']), true);
});

test('MSGR-23.21 AC1: no media channel carries a path, name, pointer or key field, and no field name is one the registry rule forbids (key, pin, secret, identity)', () => {
  for (const channel of ['stories.pickMedia', 'stories.discardMedia', 'stories.postMedia']) {
    for (const field of [...Object.keys(capabilities[channel].request), ...Object.keys(capabilities[channel].response)]) {
      assert.doesNotMatch(field, /key|pin|secret|identity|path|name|file|pointer|attachment|url|digest|nonce|aci/i, `${channel}.${field}`);
    }
  }
});

test('MSGR-23.21 AC1: stories.pickMedia takes exactly {kind: photo | video}; anything else is refused whole before a handler runs', async () => {
  const { call, calls } = answerWith('stories.pickMedia', pick());
  for (const kind of ['photo', 'video']) assert.equal((await call({ kind })).state, 'picked', kind);
  for (const payload of [{ kind: 'gif' }, { kind: '' }, { kind: 'Photo' }, { kind: 'photo', path: '/tmp/x' }, { kind: 'photo', name: 'x.jpg' }, {}, { kind: 3 }, null, 'photo']) {
    await assert.rejects(call(payload), /capability refused/, JSON.stringify(payload));
  }
  assert.equal(calls.length, 2, 'only the two valid requests reached the handler');
  assert.equal(validateCapabilityRequest('stories.pickMedia', { kind: 'video' }).ok, true);
});

test('MSGR-23.21 AC4: stories.postMedia with a 201-character caption is refused whole; 200 passes; the media ref and the audience are bounded', async () => {
  const { call, calls } = answerWith('stories.postMedia', { schemaVersion: 1, state: 'posted', note: '' });
  const ok = { media: ref, caption: 'x'.repeat(200), audience: 'my-story' };
  assert.equal((await call(ok)).state, 'posted');
  assert.equal((await call({ ...ok, caption: '' })).state, 'posted'); assert.equal((await call({ ...ok, audience: 'f0'.repeat(16) })).state, 'posted', 'a list ref');
  for (const bad of [{ ...ok, caption: 'x'.repeat(201) }, { ...ok, media: 'nope' }, { ...ok, media: ref.toUpperCase() }, { ...ok, audience: 'everyone' }, { ...ok, audience: 'f0'.repeat(15) },
    { ...ok, extra: 1 }, { media: ref, caption: '' }, { ...ok, caption: 7 }]) await assert.rejects(call(bad), /capability refused/, JSON.stringify(bad).slice(0, 80));
  assert.equal(calls.length, 3); assert.equal(calls[0].caption.length, 200, 'the handler saw exactly the validated fields');
  assert.equal(storiesRequestOk('stories.postMedia', { ...ok, caption: 'x'.repeat(201) }), false);
});

test('MSGR-23.21 AC4: stories.discardMedia takes exactly one 32-hex ref', async () => {
  const { call, calls } = answerWith('stories.discardMedia', { schemaVersion: 1, done: true });
  assert.deepEqual(await call({ ref }), { schemaVersion: 1, done: true });
  for (const bad of [{ ref: 'x' }, { ref: '' }, { ref, media: ref }, {}, { ref: 5 }]) await assert.rejects(call(bad), /capability refused/, JSON.stringify(bad));
  assert.equal(calls.length, 1);
});

test('MSGR-23.21 AC2: the main process\'s copy is closed: a 31 s video is EXACTLY "Videos can be up to 30 seconds"; the photo refusals reuse compose.js\'s image wording; a wrong note refuses the answer', async () => {
  assert.equal(videoNote, storyVideoTooLongNote); assert.equal(storyMediaNote('video', 'too-long'), videoNote);
  assert.equal(storyMediaNote('photo', 'too-long'), null, 'a photo is never too long');
  assert.equal(storyMediaNote('photo', 'unsupported'), "This image type can't be sent yet: its hidden details (like location) can't be removed. Send a JPEG or PNG instead.");
  assert.equal(storyMediaNote('photo', 'malformed'), "This image couldn't be checked for hidden details (like location), so it wasn't sent.");
  assert.equal(storyMediaNote('photo', 'too-large'), 'This image is too large to remove its hidden details (like location). Images can be up to 32 MB.');
  assert.equal(storyMediaNote('video', 'picked'), ''); assert.equal(storyMediaNote('photo', 'cancelled'), '');
  assert.equal(storyMediaNote('video', 'failed'), storyMediaNote('photo', 'unavailable'));
  assert.equal(storyMediaNote('audio', 'picked'), null); assert.equal(storyMediaNote('photo', 'weird'), null);
  const { call } = answerWith('stories.pickMedia', (request) => request.kind === 'video'
    ? pick({ state: 'too-long', kind: 'video', ref: '', note: videoNote, seconds: 0 }) : pick({ state: 'too-long', kind: 'photo', ref: '', note: videoNote }));
  assert.deepEqual(await call({ kind: 'video' }), pick({ state: 'too-long', kind: 'video', ref: '', note: videoNote }));
  await assert.rejects(call({ kind: 'photo' }), /capability refused/, 'a photo cannot be too long');
  const wrong = answerWith('stories.pickMedia', pick({ state: 'too-long', kind: 'video', ref: '', note: 'Videos can be up to 31 seconds' }));
  await assert.rejects(wrong.call({ kind: 'video' }), /capability refused/, 'a note the main process did not write');
});

test('MSGR-23.21 AC2: every pick answer is re-derived: a ref only on picked, pixels 1..160 with exactly w x h x 4 canonical base64 bytes or 0 / 0 / "", seconds 1..30 only for a video', async () => {
  const run = async (kind, response) => answerWith('stories.pickMedia', response).call({ kind });
  const good = pick({ ...pixels(4, 3) });
  assert.deepEqual(await run('photo', good), good);
  assert.deepEqual(await run('photo', pick()), pick(), 'a photo with no thumbnail (progressive JPEG) is still picked');
  assert.equal((await run('video', pick({ kind: 'video', seconds: 12 }))).seconds, 12);
  assert.equal((await run('video', pick({ kind: 'video', seconds: 30 }))).seconds, 30);
  for (const [name, kind, response] of [
    ['ref on a refusal', 'photo', pick({ state: 'unsupported', ref, note: storyMediaNote('photo', 'unsupported') })], ['no ref on picked', 'photo', pick({ ref: '' })], ['short ref', 'photo', pick({ ref: 'abc' })],
    ['upper-case ref', 'photo', pick({ ref: ref.toUpperCase() })], ['wrong pixel length', 'photo', pick({ width: 4, height: 3, rgba: Buffer.alloc(40).toString('base64') })],
    ['non-canonical base64', 'photo', pick({ width: 1, height: 1, rgba: `${Buffer.alloc(4).toString('base64')}\n` })], ['161 px', 'photo', pick({ ...pixels(161, 1) })], ['zero width', 'photo', pick({ width: 0, height: 3, rgba: '' })],
    ['pixels on a refusal', 'photo', pick({ state: 'cancelled', ref: '', ...pixels(1, 1) })], ['pixels on a video', 'video', pick({ kind: 'video', seconds: 5, ...pixels(1, 1) })], ['no seconds', 'video', pick({ kind: 'video', seconds: 0 })],
    ['31 seconds', 'video', pick({ kind: 'video', seconds: 31 })], ['seconds on a photo', 'photo', pick({ seconds: 3 })], ['seconds on a refusal', 'video', pick({ state: 'too-long', kind: 'video', ref: '', note: videoNote, seconds: 31 })],
    ['unknown state', 'photo', pick({ state: 'ok' })], ['wrong kind echoed', 'photo', pick({ kind: 'audio' })], ['schema', 'photo', pick({ schemaVersion: 2 })], ['extra field', 'photo', { ...pick(), path: '/tmp/x' }],
    ['missing field', 'photo', (({ rgba, ...rest }) => rest)(pick())], ['fractional seconds', 'video', pick({ kind: 'video', seconds: 1.5 })],
  ]) await assert.rejects(run(kind, response), /capability refused/, name);
  assert.equal(storiesResponseOk('stories.pickMedia', pick({ ...pixels(160, 160) })), true, 'the 160 px bound is inclusive');
});

test('MSGR-23.21 AC5: stories.postMedia answers a closed state and the failure note exactly on failed; discardMedia answers {done}', async () => {
  for (const state of ['posted', 'refused', 'unavailable']) assert.deepEqual(await answerWith('stories.postMedia', { schemaVersion: 1, state, note: '' }).call({ media: ref, caption: '', audience: 'my-story' }), { schemaVersion: 1, state, note: '' });
  assert.deepEqual(await answerWith('stories.postMedia', { schemaVersion: 1, state: 'failed', note: failed }).call({ media: ref, caption: 'Moving boxes', audience: 'my-story' }), { schemaVersion: 1, state: 'failed', note: failed });
  for (const bad of [{ schemaVersion: 1, state: 'failed', note: '' }, { schemaVersion: 1, state: 'posted', note: failed }, { schemaVersion: 1, state: 'sent', note: '' }, { schemaVersion: 2, state: 'posted', note: '' }]) {
    await assert.rejects(answerWith('stories.postMedia', bad).call({ media: ref, caption: '', audience: 'my-story' }), /capability refused/, JSON.stringify(bad));
  }
  await assert.rejects(answerWith('stories.discardMedia', { schemaVersion: 2, done: true }).call({ ref }), /capability refused/);
  await assert.rejects(answerWith('stories.discardMedia', { schemaVersion: 1, done: 'yes' }).call({ ref }), /capability refused/);
  await assert.rejects(answerWith('stories.pickMedia', () => { throw new Error('/Users/someone/secret.jpg'); }).call({ kind: 'photo' }), /^Error: capability refused$/, 'a handler\'s error (a path in it) never crosses');
});

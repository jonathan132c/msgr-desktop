// MSGR-23.20-DESKTOP (tests named MSGR-23.20): posting a text story to My story in the MAIN process, through the production
// dispatcher, stories-post.ts, stories.ts myStoryAudience, messages.ts storyLane() over real libsignal peers and delivery.ts
// sendNow, to a relay faked only at its HTTPS edge (fixtures/stories/post-harness.mjs). Relay refusal (HTTP 503), offline (no
// socket: sendNow answers null), a 409 device mismatch, a 410 stale device and a refused input are each their own case.
// Not applicable here, said rather than invented: this piece sends text only (no media download / decrypt path) and arms no timer
// (the 24 h expiry is the receiver's, MSGR-23.4-DESKTOP, unchanged).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readMessagesProgress } from '../dist/main/messages.js';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import * as policy from '../dist/main/messages-policy.js';
import { pad } from '../dist/main/sync-codec.js';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { alice, bob, cara, dora, erin, fay, gus, movingDay, postFixture } from './fixtures/stories/post-harness.mjs';

const postModule = await import('../dist/main/stories-post.js').catch(() => ({}));
const failedNote = "Couldn't post. Check your connection.";
const expectedDoc = (timestamp, body = movingDay.text, background = '#3E6B14', font = 'display') =>
  `{"v":1,"kind":"story","timestamp":${timestamp},"text":{"body":"${body}","background":"${background}","font":"${font}"}}`;

test('MSGR-23.20 AC1: exactly the three accepted acis\' devices receive ONE story document each, type story, byte-identical to the expected vector shape', async () => {
  const { f, post, storyPuts } = await postFixture();
  try {
    const at = f.h.clock.now;
    assert.deepEqual(await post(), { schemaVersion: 1, state: 'posted', note: '' });
    // (a) a PUT reached exactly Alice, Erin (accept: key) and Fay (local start); never Gus (blocked), Dora (pending), Cara, Bob or this account.
    for (const aci of [alice, erin, fay]) assert.ok(storyPuts(aci).some((p) => p.status === 200), `${aci} reached`);
    for (const aci of [gus, dora, cara, bob, f.h.ctx.aci]) assert.deepEqual(storyPuts(aci), [], `${aci} never addressed`);
    // (b) every item of every story PUT is tagged `story`, and every PUT names the one post's timestamp.
    for (const aci of [alice, erin, fay]) for (const p of storyPuts(aci)) { assert.ok(p.body.messages.every((m) => m.type === 'story')); assert.equal(p.body.timestamp, at); }
    // (c) each registered device decrypts exactly one document: the expected bytes (unpadded), which pad to the vector rule's length.
    for (const device of [f.device(alice, 1), f.device(alice, 2), f.device(erin), f.device(fay)]) {
      const docs = await f.reads(device);
      assert.equal(docs.length, 1, `${device.aci}.${device.deviceId} reads one document`);
      assert.equal(docs[0].type, 'story');
      assert.equal(docs[0].text, expectedDoc(at), 'byte-identical to the producer\'s field order');
      // (d) the receive side's own codec reads it as the story it is.
      assert.deepEqual(decodePeerDocument(pad(Buffer.from(docs[0].text, 'utf8'))), { kind: 'story', timestamp: at,
        text: { body: movingDay.text, background: '#3E6B14', font: 'display' }, attachment: null, caption: null, link: null, groupId: null });
    }
    // No relay body carries the plaintext (end-to-end encrypted per device).
    for (const r of f.h.requests) assert.equal(String(r.body ?? '').includes('Moving day'), false, 'end-to-end encrypted');
  } finally { await f.cleanup(); }
});

test('MSGR-23.20 AC1: My story\'s audience is exactly the set a received direct story is admitted from (stories.ts acceptedDirect, one rule both ways)', async () => {
  const { f } = await postFixture();
  try {
    assert.equal(typeof postModule.createStoryPoster, 'function');
    const stories = await import('../dist/main/stories.js');
    assert.equal(typeof stories.myStoryAudience, 'function', 'stories.ts exports myStoryAudience');
    const audience = stories.myStoryAudience(f.h.store(), f.h.ctx.aci, () => f.h.chats.members());
    assert.deepEqual(audience, [alice, erin, fay].sort());
    const story = { kind: 'story', timestamp: f.h.clock.now, text: { body: 'x', background: '#3E6B14', font: 'body' }, attachment: null, caption: null, link: null, groupId: null };
    for (const aci of [alice, erin, fay, gus, dora, cara, bob]) {
      const admitted = (await f.stories.accept(aci, story, null)) === null;
      assert.equal(admitted, audience.includes(aci), `${aci}: posted to ⇔ admitted from`);
    }
  } finally { await f.cleanup(); }
});

test('MSGR-23.20 AC5: a 409 device mismatch is corrected as for messages and every current device of that recipient receives the story', async () => {
  const { f, post, storyPuts } = await postFixture();
  try {
    assert.deepEqual(readMessagesProgress(f.h.store()).devices[alice] ?? [1], [1], 'this computer knows one of Alice\'s two devices');
    assert.equal((await post()).state, 'posted');
    assert.deepEqual(storyPuts(alice).map((p) => p.status), [409, 200], 'the first PUT is 409 (missing device 2), the corrected re-send 200');
    assert.deepEqual(storyPuts(alice)[1].body.messages.map((m) => [m.destinationDeviceId, m.type]), [[1, 'story'], [2, 'story']]);
    assert.deepEqual(readMessagesProgress(f.h.store()).devices[alice], [1, 2], 'the device set is corrected in the message path\'s own progress');
    for (const n of [1, 2]) assert.equal((await f.reads(f.device(alice, n))).length, 1, `device ${n} decrypts the story`);
    // "As for messages": the ONE correction function both message and story answers go through.
    assert.equal(typeof policy.correctDirectDevices, 'function');
    const source = await readFile(new URL('../src/main/messages.ts', import.meta.url), 'utf8');
    assert.equal([...source.matchAll(/correctDirectDevices\(progress, (?:entry\.destinationAci|aci), answer\)/g)].length, 2, 'message correct() and storyLane correct() share it');
  } finally { await f.cleanup(); }
});

test('MSGR-23.20 AC5: a 410 stale device is re-sealed under a fresh session and re-sent', async () => {
  const { f, post, storyPuts } = await postFixture();
  try {
    assert.equal((await post()).state, 'posted');
    const reborn = peerDevice({ aci: fay, deviceId: 1, identity: f.device(fay).identity, registrationId: 9001 }), before = storyPuts(fay).length;
    f.accounts.set(fay, [reborn]);
    assert.equal((await post({ ...movingDay, text: 'Second story' })).state, 'posted');
    assert.deepEqual(storyPuts(fay).slice(before).map((p) => p.status), [410, 200]);
    const docs = await f.reads(reborn);
    assert.equal(docs.length, 1); assert.equal(JSON.parse(docs[0].text).text.body, 'Second story');
  } finally { await f.cleanup(); }
});

test('MSGR-23.20 AC5: a relay refusal answers failed with the note; the identical retry, once accepted, posts with the SAME timestamp to the unreached recipient only', async () => {
  const { f, post, refuse, storyPuts } = await postFixture();
  try {
    refuse.set(erin, 503);
    assert.deepEqual(await post(), { schemaVersion: 1, state: 'failed', note: failedNote });
    const first = storyPuts(erin).at(-1);
    assert.equal(first.status, 503);
    const counts = Object.fromEntries([alice, fay].map((aci) => [aci, storyPuts(aci).length]));
    f.h.clock.now += 5000;
    refuse.delete(erin);
    assert.deepEqual(await post(), { schemaVersion: 1, state: 'posted', note: '' });
    for (const aci of [alice, fay]) assert.equal(storyPuts(aci).length, counts[aci], `${aci} was already reached: nothing sent twice`);
    const retry = storyPuts(erin).at(-1);
    assert.equal(retry.status, 200); assert.equal(retry.body.timestamp, first.body.timestamp, 'the retry reuses the post\'s timestamp');
    assert.equal((await f.reads(f.device(erin))).length, 1);
    // Changed content is a new post with a new timestamp, to everyone.
    assert.equal((await post({ ...movingDay, text: 'Another one' })).state, 'posted');
    assert.ok(storyPuts(fay).at(-1).body.timestamp > first.body.timestamp);
  } finally { await f.cleanup(); }
});

test('MSGR-23.20 AC5: offline (no socket, sendNow answers null) is failed too, with no request at the relay; reconnected, the retry posts', async () => {
  const { f, post, storyPuts } = await postFixture();
  try {
    const requests = f.h.requests.length;
    f.h.disconnect();
    assert.deepEqual(await post(), { schemaVersion: 1, state: 'failed', note: failedNote });
    assert.equal(f.h.requests.filter((r, i) => i >= requests && r.method === 'PUT' && r.path.startsWith('/v1/messages/')).length, 0, 'no PUT left this computer');
    await f.h.reconnect();
    assert.equal((await post()).state, 'posted');
    for (const aci of [alice, erin, fay]) assert.ok(storyPuts(aci).some((p) => p.status === 200));
  } finally { await f.cleanup(); }
});

test('MSGR-23.20 AC7: no log line carries the story body, a name, an aci or a key, across success, refusal, 409 and offline', async () => {
  const { f, post, refuse } = await postFixture();
  const lines = [], saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug, out: process.stdout.write, err: process.stderr.write };
  const capture = (...args) => { lines.push(args.map(String).join(' ')); return true; };
  try {
    Object.assign(console, { log: capture, info: capture, warn: capture, error: capture, debug: capture });
    process.stdout.write = capture; process.stderr.write = capture;
    await post();
    refuse.set(erin, 503); await post({ ...movingDay, text: 'quartz-story-refused' }); refuse.delete(erin);
    f.h.disconnect(); await post({ ...movingDay, text: 'quartz-story-offline' }); await f.h.reconnect();
  } finally {
    Object.assign(console, { log: saved.log, info: saved.info, warn: saved.warn, error: saved.error, debug: saved.debug });
    process.stdout.write = saved.out; process.stderr.write = saved.err;
    await f.cleanup();
  }
  for (const secret of ['Moving day', 'quartz-story', 'Alice Liddell', 'Erin Vale', 'fay.11', alice, erin, fay, gus, dora]) {
    assert.deepEqual(lines.filter((line) => line.includes(secret)), [], secret);
  }
});

// The poster's own rules over a recording lane (no relay): each a separate guarantee.
const fakeLane = (answers = () => ({ kind: 'sent' })) => {
  const seals = [], sends = [], corrections = [];
  return { seals, sends, corrections, lane: Object.freeze({
    seal: async (aci, doc) => { seals.push({ aci, doc: Buffer.from(doc), held: doc }); return { messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }; },
    correct: async (aci, answer) => { corrections.push({ aci, answer }); return true; },
    send: async (input) => { sends.push(input); return answers(input); } }) };
};
const ports = (lane, { store = {}, own = 'own', audience = [] } = {}) => ({ store: () => store, ownAci: () => own, now: () => 1000, lane: () => lane, members: () => audience });

test('MSGR-23.20: the poster refuses a malformed input whole (nothing sealed), answers unavailable without a store, lane or aci, and posts to an empty audience with no request', async () => {
  assert.equal(typeof postModule.createStoryPoster, 'function', 'stories-post.ts exports createStoryPoster');
  const stories = await import('../dist/main/stories.js'), rec = fakeLane();
  const store = { get: () => undefined, ids: () => [], put: async () => {} };
  const poster = postModule.createStoryPoster(ports(rec.lane, { store }));
  for (const input of [{ ...movingDay, text: '   ' }, { ...movingDay, text: 'x'.repeat(701) }, { ...movingDay, audience: 'everyone' }, { ...movingDay, link: 'http://example.org' },
    { ...movingDay, background: 'red' }, { ...movingDay, font: 'serif' }, null]) assert.equal(await poster.post(input), 'refused');
  assert.equal(rec.seals.length, 0);
  for (const missing of [{ store: () => null }, { ownAci: () => null }, { lane: () => null }]) {
    assert.equal(await postModule.createStoryPoster({ ...ports(rec.lane, { store }), ...missing }).post(movingDay), 'unavailable');
  }
  assert.deepEqual(stories.myStoryAudience(store, 'own', () => []), []);
  assert.equal(await poster.post(movingDay), 'posted', 'nobody to reach: posted');
  assert.equal(rec.seals.length + rec.sends.length, 0, 'and nothing sealed or sent');
});

test('MSGR-23.20: each swatch word the renderer sends becomes the producer\'s wire hex in the document (Moss #3E6B14 ... Rose #A8325E)', async () => {
  const aci = '11111111-1111-4111-8111-111111111111', store = { get: () => undefined, ids: () => [], put: async () => {} };
  const words = { moss: '#3E6B14', ocean: '#1F5F8B', plum: '#6B3FA0', clay: '#B4532A', ink: '#1C2226', rose: '#A8325E' };
  for (const [word, hex] of Object.entries(words)) {
    const rec = fakeLane(), poster = postModule.createStoryPoster(ports(rec.lane, { store, audience: [{ aci, row: { kind: 'direct', ref: 'r' }, id: 'c' }] }));
    assert.equal(await poster.post({ ...movingDay, background: word }), 'posted', word);
    assert.equal(decodePeerDocument(rec.seals[0].doc).text.background, hex, word);
  }
});

test('MSGR-23.20: a recipient that keeps answering 409 is corrected at most twice, then fails; the document bytes are zeroed after the post', async () => {
  const rec = fakeLane(() => ({ kind: 'mismatched-devices', missingDevices: [2], extraDevices: [] }));
  const aci = '11111111-1111-4111-8111-111111111111';
  const members = [{ aci, row: { kind: 'direct', ref: 'r' }, id: 'c' }];
  const store = { get: () => undefined, ids: () => [], put: async () => {} };
  const poster = postModule.createStoryPoster(ports(rec.lane, { store, audience: members }));
  assert.equal(await poster.post(movingDay), 'failed');
  assert.equal(rec.sends.length, 3, 'one send and two corrected re-sends');
  assert.equal(rec.corrections.length, 3);
  assert.ok(rec.sends.every((s) => s.id === `story-1000-${aci}` && s.destinationAci === aci && s.timestamp === 1000), 'a story- id, never message-');
  assert.ok(rec.seals[0].held.every((b) => b === 0), 'the encoded document is zeroed once the post settled');
  assert.equal(JSON.parse(rec.seals[0].doc.toString('utf8').replace(/\0+$/, '')).text.body, movingDay.text);
});

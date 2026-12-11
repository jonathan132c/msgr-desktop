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
import { within } from './fixtures/unlink/harness.mjs';
import * as messagesApi from '../dist/main/messages-api.js';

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
    // MSGR-23.10-DESKTOP: the storyLane moved to story-lane.ts unchanged, so the second call site is read there.
    const source = (await readFile(new URL('../src/main/messages.ts', import.meta.url), 'utf8')) + (await readFile(new URL('../src/main/story-lane.ts', import.meta.url), 'utf8'));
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

test('MSGR-23.20: a recipient whose session bundle download stalls fails within firstFetchWaitMs (the lane freed), and the retry takes that same fetch', async () => {
  const { f, poster } = await postFixture();
  let hold = null;
  try {
    hold = f.holdFetches();
    let answer = null;
    const posting = poster.post(movingDay).then((state) => { answer = state; });
    await within(hold.entered, 'a story seal reached GET /v1/keys', 20_000);
    // Each stalled recipient arms its bounded wait on the injected timer; fire each one as it is armed until the post answers.
    await within((async () => {
      while (answer === null) {
        if (f.fetchWaits().length > 0) f.advance(messagesApi.firstFetchWaitMs);
        await new Promise((resolve) => setImmediate(resolve));
      }
    })(), 'the post answered while the downloads still stall', 20_000);
    await posting;
    assert.equal(answer, 'failed', 'the recipients without a session were not reached; the lane was not held');
    hold.release(); hold = null;
    assert.equal(await within(poster.post(movingDay), 'the retry', 20_000), 'posted');
    for (const aci of [erin, fay]) {
      assert.equal(f.h.requests.filter((r) => r.method === 'GET' && r.path === `/v1/keys/${aci}/1`).length, 1, `${aci}: the stalled bundle was requested once and reused`);
      assert.equal((await f.reads(f.device(aci))).length, 1, `${aci} reads the story`);
    }
  } finally { hold?.release(); await f.cleanup(); }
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
const ports = (lane, { store = {}, own = 'own', audience = [], timer = () => () => {} } = {}) => ({ store: () => store, ownAci: () => own, now: () => 1000, lane: () => lane, members: () => audience, timer });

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

test('MSGR-23.20: a stalled send fails on its own deadline (storySendDeadlineMs, the injected timer), and recipients are reached at once, not one after another', async () => {
  assert.equal(postModule.storySendDeadlineMs, 10_000); assert.equal(postModule.storyConcurrency, 8);
  const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222';
  const store = { get: () => undefined, ids: () => [], put: async () => {} };
  const members = [a, b].map((aci) => ({ aci, row: { kind: 'direct', ref: aci }, id: `c-${aci}` }));
  let bothSent, bothArmed;
  const sentTwice = new Promise((resolve) => { bothSent = resolve; }), armedTwice = new Promise((resolve) => { bothArmed = resolve; });
  const timers = [], sends = [];
  const lane = Object.freeze({
    seal: async () => ({ messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }),
    correct: async () => false,
    send: (input) => { sends.push(input); if (sends.length === 2) bothSent(); return new Promise(() => {}); }, // a socket that never answers
  });
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); if (timers.length === 2) bothArmed(); return () => { t.cancelled = true; }; };
  const posting = postModule.createStoryPoster(ports(lane, { store, audience: members, timer })).post(movingDay);
  const bounded = (p, name) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out: ${name}`)), 5000).unref())]);
  await bounded(sentTwice, 'both recipients\' sends in flight together'); await bounded(armedTwice, 'both deadlines armed');
  assert.deepEqual(sends.map((s) => s.destinationAci).sort(), [a, b], 'the second recipient did not wait for the first');
  assert.ok(timers.every((t) => t.ms === postModule.storySendDeadlineMs));
  for (const t of timers) t.fn();
  assert.equal(await bounded(posting, 'post settles after the deadlines'), 'failed', 'expiry = a failed send, the composer leaves posting');
});

test('MSGR-23.20: one link rule: the dispatcher bound and the poster both use messages-codec.ts httpsUrl (https, at most 2048 UTF-8 bytes)', async () => {
  const codec = await import('../dist/main/messages-codec.js'), security = await import('../dist/main/stories-security.js');
  assert.equal(typeof codec.httpsUrl, 'function');
  const long = `https://example.org/${'a'.repeat(2048)}`;
  for (const link of ['https://example.org', 'http://example.org', long, 'not a url']) {
    const ok = codec.httpsUrl(link);
    assert.equal(security.storiesRequestOk('stories.post', { ...movingDay, link }), ok, link.slice(0, 30));
    assert.equal(postModule.storyInput({ ...movingDay, link }) !== null, ok, link.slice(0, 30));
  }
  for (const file of ['stories-post.ts', 'stories-security.ts', 'stories.ts']) {
    assert.doesNotMatch(await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8'), /protocol === 'https:'/, `${file} has no https check of its own`);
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

// MSGR-11.240-DESKTOP nit 1: recipients are reached through a sliding pool, so one stalled recipient never holds back a later one.
test('MSGR-11.240 N1: a stalled recipient never holds back a later one (a freed slot takes the next recipient at once, at most storyConcurrency in flight)', async () => {
  const acis = Array.from({ length: 9 }, (_, i) => `00000000-0000-4000-8000-00000000000${i + 1}`);
  const store = { get: () => undefined, ids: () => [], put: async () => {} };
  const members = acis.map((aci) => ({ aci, row: { kind: 'direct', ref: aci }, id: `c-${aci}` }));
  let stalled = true, inFlight = 0, peak = 0, ninthSent;
  const ninth = new Promise((resolve) => { ninthSent = resolve; });
  const sends = [], timers = [];
  const lane = Object.freeze({
    seal: async () => ({ messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'story', content: 'AA==' }], devices: [1] }),
    correct: async () => false,
    send: (input) => {
      sends.push(input);
      if (input.destinationAci === acis[8]) ninthSent();
      inFlight++; peak = Math.max(peak, inFlight);
      if (input.destinationAci === acis[0] && stalled) return new Promise(() => {}); // a socket that never answers
      return Promise.resolve({ kind: 'sent' }).finally(() => { inFlight--; });
    },
  });
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; };
  const poster = postModule.createStoryPoster(ports(lane, { store, audience: members, timer }));
  const bounded = (p, name) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out: ${name}`)), 5000).unref())]);
  const posting = poster.post(movingDay);
  // The ninth recipient is sent to while the first one's deadline timer is armed and NOT fired: only a freed slot can have taken it.
  await bounded(ninth, 'the ninth recipient was sent to while the first still stalls');
  assert.equal(timers[0].ms, postModule.storySendDeadlineMs, 'the first recipient\'s own deadline is armed');
  assert.equal(timers[0].cancelled, false, '...and has not fired nor been cancelled: the first recipient is still stalled');
  assert.ok(peak <= postModule.storyConcurrency, `at most ${postModule.storyConcurrency} in flight (peak ${peak})`);
  assert.deepEqual(sends.map((s) => s.destinationAci), acis, 'start order is the audience order');
  timers[0].fn(); // the stall ends by the send deadline's expiry, never by an explicit stop
  assert.equal(await bounded(posting, 'the post settles once the first deadline expired'), 'failed');
  const before = sends.length;
  stalled = false;
  assert.equal(await bounded(poster.post(movingDay), 'the retry'), 'posted');
  assert.deepEqual(sends.slice(before).map((s) => s.destinationAci), [acis[0]], 'the retry reaches the unreached recipient only');
  assert.equal(sends[before].timestamp, sends[0].timestamp, 'with the same timestamp');
});

// MSGR-11.240-DESKTOP nit 2: a story's late bundle fetch is kept for the retry's seal only while it can still bring a bundle.
test('MSGR-11.240 N2: a late story bundle fetch that settles with no bundle is dropped, so the retry downloads afresh', async () => {
  const { f, poster } = await postFixture();
  let hold = null;
  try {
    const route = f.h.hooks.route, refused = new Set([erin, fay]), refusals = [];
    f.h.hooks.route = (method, path, body) => {
      const aci = method === 'GET' ? [...refused].find((a) => path === `/v1/keys/${a}/1`) : undefined;
      if (aci === undefined) return route(method, path, body);
      refusals.push(aci);
      return { status: 503, body: new Uint8Array(Buffer.from(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'UNAVAILABLE', requestId: 'req-1' } }))) };
    };
    hold = f.holdFetches();
    let answer = null;
    const posting = poster.post(movingDay).then((state) => { answer = state; });
    await within(hold.entered, 'a story seal reached GET /v1/keys', 20_000);
    // The post fails by the first-fetch wait's TIMER expiry (not a stop): fire each wait as it is armed until it answers.
    await within((async () => {
      while (answer === null) {
        if (f.fetchWaits().length > 0) f.advance(messagesApi.firstFetchWaitMs);
        await new Promise((resolve) => setImmediate(resolve));
      }
    })(), 'the post answered while the downloads still stall', 20_000);
    await posting;
    assert.equal(answer, 'failed');
    hold.release(); hold = null;
    // Both held downloads now reach the relay edge and are refused (the late fetches settle with no bundle).
    await within((async () => { while (new Set(refusals).size < 2) await new Promise((resolve) => setImmediate(resolve)); })(), 'both held downloads were refused', 20_000);
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve)); // the refusals' answers reach the late fetches' settle handlers
    refused.clear();
    assert.equal(await within(poster.post(movingDay), 'the retry', 20_000), 'posted', 'the refused late fetch is not reused: the retry downloads afresh');
    for (const aci of [erin, fay]) {
      assert.equal(f.h.requests.filter((r) => r.method === 'GET' && r.path === `/v1/keys/${aci}/1`).length, 2, `${aci}: the refused download, then a fresh one`);
      assert.equal((await f.reads(f.device(aci))).length, 1, `${aci} reads the story once`);
    }
  } finally { hold?.release(); await f.cleanup(); }
});

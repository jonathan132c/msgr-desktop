// MSGR-23.25-DESKTOP (tests named MSGR-23.25): a received VIDEO story through main's PRODUCTION path: stories-viewer.ts +
// stories-viewer-boundary.ts + security.ts dispatchCapability + stories.ts + story-video.ts (the playback controller), with FAKES only
// at the edges: the fake playback host CHANNEL (fixtures/stories/video-host.mjs: it records every command and the bytes it was handed,
// and answers ready / decode / crash / hang) and its injected deadline timer, the relay and signed object store (AC1's composition
// runs the production attachmentRoutes + signedTransfer over fixtures/attachments/harness.mjs), the clock and the window media
// protection. The real Chromium H.264 decode in the hidden window is NOT claimed here (named gap in contracts/msgr-23-25-desktop.yaml).
// Every wait is a recorded host command or a settled promise, bounded and named; none is a sleep.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { attachmentRoutes, signedTransfer } from '../dist/main/attachment-ports.js';
import { encodeFileValue } from '../dist/main/attachments-codec.js';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { mp4, mp4Canary } from './fixtures/stories/mp4.mjs';
import { sealedVideo, stored, viewerState } from './fixtures/stories/viewer.mjs';

const hour = 3_600_000, now = 1_800_000_000_000, mara = '11111111-1111-4111-8111-111111111111';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
/** Waits (bounded, named, no fixed sleep) until `ready()`: a recorded command or a settled promise. */
async function until(ready, name) {
  for (let turn = 0; turn < 2000; turn++) { if (ready()) return; await new Promise((resolve) => setImmediate(resolve)); }
  assert.fail(`never reached: ${name}`);
}
const zero = (bytes) => [...bytes].every((b) => b === 0);

/** One video story (pointer duration 12 s) in a viewer whose fake host answers `host`; the fixture's story ref and a recording `call`. */
async function playing({ video = sealedVideo(), host = {}, ...rest } = {}) {
  const seen = [];
  const v = viewerState({ now, sealed: video.sealed, video: host, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: video.pointer, caption: 'Clip' })], ...rest });
  const ref = v.stories.list()[0].ref, shown = await v.call('stories.view', { ref, index: 0 });
  const call = async (channel, payload) => { const answer = await v.call(channel, payload); seen.push({ channel, answer }); return answer; };
  return { ...v, call, seen, storyRef: shown.storyRef, shown, video };
}
/** Whether any answer the renderer received carries the MP4 canary, the sealed bytes or any non-empty byte array other than a frame. */
function leaks(p) {
  const hay = (value) => Buffer.from(JSON.stringify(value, (_k, x) => (x instanceof Uint8Array ? { bytes: Buffer.from(x).toString('base64') } : x)));
  return p.seen.some(({ channel, answer }) => hay(answer).includes(Buffer.from(mp4Canary)) || (p.video.sealed !== null && hay(answer).includes(p.video.sealed.subarray(0, 64).toString('base64')))
    || (channel !== 'stories.frame' && JSON.stringify(answer, (_k, x) => (x instanceof Uint8Array && x.length > 0 ? 'BYTES' : x)).includes('BYTES')));
}

test('MSGR-23.25 AC1: a video story is fetched, digest-verified, decrypted in main and handed ONLY to the private host; its decoded frames reach the stage through stories.frame', async () => {
  const p = await playing();
  assert.equal(p.shown.kind, 'video');
  assert.equal(p.shown.duration, 12_000, 'the pointer\'s duration is only a hint');
  const answer = await p.call('stories.video', { storyRef: p.storyRef });
  assert.deepEqual(answer, { schemaVersion: 1, state: 'ready', duration: 9000, width: 2, height: 1 }, 'the host\'s DECODED duration and frame size');
  assert.equal(p.downloads.length, 1, 'fetched once, over the attachment path');
  assert.deepEqual(p.host.commands.map((c) => c.command), ['load']);
  assert.deepEqual(p.host.commands[0].bytes, p.video.mp4, 'the host received the decrypted MP4 plaintext (digest verified, opened in main)');
  assert.ok(p.host.commands[0].bytes.includes(Buffer.from(mp4Canary)));
  assert.equal(zero(p.host.commands[0].value.bytes), true, 'main zeroed the copy it posted');
  const frame = p.host.last().frame(1);
  const f = await p.call('stories.frame', { storyRef: p.storyRef, after: 0 });
  assert.deepEqual([f.state, f.seq, f.position, f.width, f.height, [...f.rgba]], ['frame', 1, 100, 2, 1, [1, 2, 3, 4, 5, 6, 7, 8]], 'exactly the host\'s pixels');
  assert.notEqual(f.rgba, frame, 'the answer is a COPY of main\'s slot');
  assert.deepEqual(await p.call('stories.frame', { storyRef: p.storyRef, after: 1 }), { schemaVersion: 1, state: 'none', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) });
  assert.equal(leaks(p), false, 'no sealed byte, MP4 canary or other byte array ever reached the renderer');
  // The old pixel-free answer of stories.media for a video is unchanged: it never goes through the image worker.
  assert.deepEqual(await p.call('stories.media', { storyRef: p.storyRef }), { schemaVersion: 1, state: 'video', width: 0, height: 0, rgba: '' });
  assert.equal(p.views.length, 0, 'the image worker never saw the video');
});

test('MSGR-23.25 AC1: the video is fetched in main through the PRODUCTION attachment routes and signed object store, digest first, no credential to the store', async () => {
  const a = await attachmentsFixture();
  try {
    const body = mp4(), up = a.peerUpload(body, { contentType: 'video/mp4', fileName: null }), file = up.attachments[0];
    const pointer = encodeFileValue({ attachmentId: file.attachmentId, contentType: 'video/mp4', digest: Buffer.from(file.digest, 'base64'), key: Buffer.from(file.key, 'base64'),
      nonce: Buffer.from(file.nonce, 'base64'), size: file.size, viewOnce: false, fileName: null, width: null, height: null, duration: 12_000 });
    const events = [];
    const download = async (id, size, signal) => {
      events.push('download');
      const auth = a.h.context().deviceAuth();
      assert.ok(auth, 'a linked device');
      return signedTransfer(a.store.requester).get(await attachmentRoutes(a.h.http).downloadUrl(auth, id), size, signal);
    };
    const v = viewerState({ now, download, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: pointer })] });
    const ref = v.stories.list()[0].ref, { storyRef } = await v.call('stories.view', { ref, index: 0 });
    assert.equal((await v.call('stories.video', { storyRef })).state, 'ready');
    assert.deepEqual(a.routeCalls.map((c) => `${c.method} ${c.path}`), [`GET /v1/attachments/${file.attachmentId}/download-url`], 'one download-url request');
    assert.deepEqual(a.store.calls.map((c) => [c.method, c.host, c.headers.authorization ?? null]), [['GET', 'objects.test', null]], 'one signed GET, never an Authorization header');
    assert.deepEqual(events, ['download']);
    assert.deepEqual(v.host.commands[0].bytes, body, 'the host got what the peer sealed');
    // Digest verified BEFORE decrypt: the same relay with a tampered object never reaches the host (AC2 (a) over the same path).
    a.store.faults.tamper = true;
    const t = viewerState({ now, download, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: pointer })] });
    const tr = t.stories.list()[0].ref, tamperedRef = (await t.call('stories.view', { ref: tr, index: 0 })).storyRef;
    assert.deepEqual(await t.call('stories.video', { storyRef: tamperedRef }), { schemaVersion: 1, state: 'decrypt', duration: 0, width: 0, height: 0 });
    assert.equal(t.host.commands.length, 0, 'no plaintext left main');
    a.store.faults.tamper = false;
    // A refused or dropped GET is `transport`, distinct from `decrypt`.
    for (const fault of ['refuse', 'drop']) {
      a.store.faults.get.push(fault);
      const f = viewerState({ now, download, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: pointer })] });
      const fr = (await f.call('stories.view', { ref: f.stories.list()[0].ref, index: 0 })).storyRef;
      assert.equal((await f.call('stories.video', { storyRef: fr })).state, 'transport', fault);
      assert.equal(f.host.commands.length, 0);
    }
  } finally { await a.cleanup(); }
});

test('MSGR-23.25 AC2: a digest mismatch answers decrypt and no plaintext reaches main\'s host, the renderer or a frame', async () => {
  const p = await playing({ video: sealedVideo({ digestOf: Buffer.from('another file') }) });
  assert.deepEqual(await p.call('stories.video', { storyRef: p.storyRef }), { schemaVersion: 1, state: 'decrypt', duration: 0, width: 0, height: 0 });
  assert.equal(p.downloads.length, 1);
  assert.equal(p.host.commands.length, 0, 'digest verified BEFORE decrypt: the host was never reached');
  assert.equal((await p.call('stories.frame', { storyRef: p.storyRef, after: 0 })).state, 'none');
  assert.equal(leaks(p), false);
});

test('MSGR-23.25 AC2: transport, a non-MP4 payload, a host decode refusal, a host crash and a hung host are five DISTINCT answers, none with a frame', async () => {
  const transport = await playing({ video: { ...sealedVideo(), sealed: null } });
  assert.equal((await transport.call('stories.video', { storyRef: transport.storyRef })).state, 'transport');
  assert.equal(transport.host.commands.length, 0);

  const text = await playing({ video: sealedVideo({ body: Buffer.from('this is plain text, not an MP4 container at all') }) });
  assert.equal((await text.call('stories.video', { storyRef: text.storyRef })).state, 'none', 'a valid digest and AEAD around non-MP4 bytes');
  assert.equal(text.host.commands.length, 0, 'the ftyp sniff stops it before the host');

  const decode = await playing({ host: { mode: 'decode' } });
  assert.equal((await decode.call('stories.video', { storyRef: decode.storyRef })).state, 'none', 'a structurally valid MP4 the host cannot decode');
  assert.equal(decode.host.commands.length, 1);
  assert.equal(decode.host.video.outcome(), 'decode');

  const crash = await playing({ host: { mode: 'crash' } });
  assert.equal((await crash.call('stories.video', { storyRef: crash.storyRef })).state, 'failed');
  assert.equal(crash.host.video.outcome(), 'crash');

  const hung = await playing({ host: { mode: 'hang' } });
  const pending = hung.call('stories.video', { storyRef: hung.storyRef });
  await until(() => hung.host.commands.length === 1, 'the hung host received its load');
  hung.host.expire();
  assert.equal((await pending).state, 'failed');
  assert.equal(hung.host.video.outcome(), 'deadline');
  assert.equal(hung.host.last().stopped, true, 'the hung host was terminated');

  for (const [p, state] of [[transport, 'none'], [text, 'none'], [decode, 'failed'], [crash, 'failed'], [hung, 'failed']]) {
    const f = await p.call('stories.frame', { storyRef: p.storyRef, after: 0 });
    assert.deepEqual([f.state, f.rgba.length], [state, 0], 'no frame (a host that failed answers the terminal `failed`)');
    assert.equal(leaks(p), false, 'no plaintext in any answer');
  }
});

test('MSGR-23.25: protection is checked before the fetch and again after the decrypt (no download / no host load)', async () => {
  let allowed = false;
  const before = await playing({ reveal: () => allowed });
  assert.equal((await before.call('stories.video', { storyRef: before.storyRef })).state, 'protected');
  assert.equal(before.downloads.length, 0, 'nothing was fetched while protected');
  allowed = true;
  const video = sealedVideo();
  const during = await playing({ video, reveal: () => allowed, download: async () => { allowed = false; return Buffer.from(video.sealed); } });
  assert.equal((await during.call('stories.video', { storyRef: during.storyRef })).state, 'protected');
  assert.equal(during.downloads.length, 1);
  assert.equal(during.host.commands.length, 0, 'protection that began during the download withholds the plaintext from the host');
});

test('MSGR-23.25: an oversize video answers none with no fetch', async () => {
  const video = sealedVideo();
  const big = encodeFileValue({ attachmentId: '0f1e2d3c-4b5a-4968-8776-655443322110', contentType: 'video/mp4', digest: Buffer.alloc(32), key: Buffer.alloc(32), nonce: Buffer.alloc(12),
    size: 104_857_600, viewOnce: false, fileName: null, width: null, height: null, duration: 5000 });
  const v = viewerState({ now, sealed: video.sealed, seed: [stored({ authorAci: mara, timestamp: now - hour, attachment: big })] });
  const { storyRef } = await v.call('stories.view', { ref: v.stories.list()[0].ref, index: 0 });
  assert.equal((await v.call('stories.video', { storyRef })).state, 'none');
  assert.equal(v.downloads.length, 0);
});

test('MSGR-23.25 R2: stories.video is latest-wins: a superseded read in flight is aborted, never decrypted or loaded, and a newer ask stops the previous host', async () => {
  const video = sealedVideo(), seed = [0, 1, 2].map((i) => stored({ authorAci: mara, timestamp: now - (3 - i) * hour, attachment: video.pointer }));
  const signals = [], releases = [];
  const v = viewerState({ now, seed, video: {}, download: (id, size, signal) => {
    const n = signals.push(signal) - 1;
    if (n > 0) return Promise.resolve(Buffer.from(video.sealed));
    return new Promise((_resolve, reject) => { releases.push(() => reject(new Error('released'))); signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); });
  } });
  const ref = v.stories.list()[0].ref, [a, b, c] = await Promise.all([0, 1, 2].map(async (i) => (await v.call('stories.view', { ref, index: i })).storyRef));
  const first = v.call('stories.video', { storyRef: a });
  await until(() => signals.length === 1, 'A\'s download is in flight');
  const second = v.call('stories.video', { storyRef: b }), third = v.call('stories.video', { storyRef: c });
  assert.deepEqual((await Promise.all([first, second, third])).map((r) => r.state), ['none', 'none', 'ready'], 'only the newest ask is answered ready');
  assert.equal(signals[0].aborted, true, 'the superseded download was aborted');
  assert.equal(signals.length, 2, 'the queued, superseded ask (B) never downloaded');
  assert.equal(v.host.commands.filter((x) => x.command === 'load').length, 1, 'only C reached the host');
  // One host at a time: asking for B again stops C's host before B loads.
  const hostC = v.host.last();
  assert.equal(hostC.stopped, false);
  assert.equal((await v.call('stories.video', { storyRef: b })).state, 'ready');
  assert.equal(hostC.stopped, true, 'the previous video\'s host was stopped (audio never overlaps)');
  assert.equal(v.host.hosts.length, 2);
  for (const release of releases) release();
});

test('MSGR-23.25 R4: protect() (hide / lock / unlink / quit) disposes the host, zeroes the frame slot and frames then answer protected; main.ts routes it through protectVoice', async () => {
  const p = await playing();
  await p.call('stories.video', { storyRef: p.storyRef });
  const slot = p.host.last().frame(1);
  assert.deepEqual([...slot], [1, 2, 3, 4, 5, 6, 7, 8]);
  p.host.video.protect();
  assert.equal(p.host.last().stopped, true);
  assert.equal(zero(slot), true, 'main\'s frame slot was zeroed');
  assert.equal(p.host.video.outcome(), 'protected');
  assert.deepEqual(await p.call('stories.frame', { storyRef: p.storyRef, after: 0 }), { schemaVersion: 1, state: 'protected', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) });
  assert.match(await read('src/main/main.ts'), /function protectVoice\(\): void \{[^}]*storyVideo\.protect\(\);[^}]*\}/, 'the ONE hook for hide, minimize, lock, unlink, idle expiry and quit also protects the story video');
});

test('MSGR-23.25 R5: a natural end, an explicit stop, a deadline and a host crash are four distinct outcomes', async () => {
  const outcomes = [];
  for (const how of ['ended', 'stopped', 'deadline', 'crash']) {
    const p = await playing();
    await p.call('stories.video', { storyRef: p.storyRef });
    const host = p.host.last();
    host.frame(1);
    if (how === 'ended') {
      host.end();
      const last = await p.call('stories.frame', { storyRef: p.storyRef, after: 0 });
      assert.equal(last.state, 'frame', 'the last decoded frame is still delivered once');
      assert.equal((await p.call('stories.frame', { storyRef: p.storyRef, after: 1 })).state, 'ended');
      assert.equal(host.stopped, true, 'the host is gone after its natural end');
    } else if (how === 'stopped') {
      assert.deepEqual(await p.call('stories.playback', { storyRef: p.storyRef, action: 'stop' }), { schemaVersion: 1, done: true, paused: true, muted: false });
      assert.equal((await p.call('stories.frame', { storyRef: p.storyRef, after: 0 })).state, 'none', 'an explicit stop is not an end');
    } else if (how === 'deadline') {
      p.host.state.mode = 'hang'; // the host stops answering from here on
      const pending = p.call('stories.playback', { storyRef: p.storyRef, action: 'pause' });
      await until(() => p.host.commands.some((c) => c.command === 'pause'), 'pause reached the host');
      p.host.expire();
      assert.equal((await pending).done, false);
      assert.equal(host.stopped, true);
    } else {
      host.crash();
      assert.equal((await p.call('stories.frame', { storyRef: p.storyRef, after: 0 })).state, 'failed');
    }
    outcomes.push(p.host.video.outcome());
  }
  assert.deepEqual(outcomes, ['ended', 'stopped', 'deadline', 'crash']);
});

test('MSGR-23.25 R6: a malformed, oversize, stale, foreign, unsolicited or late host message terminates the host; nothing it sent is kept', async () => {
  const cases = {
    'a frame over the edge': (h) => h.frame(1, new Array(721 * 4).fill(1), { width: 721, height: 1 }),
    'a frame whose bytes are not width x height x 4': (h) => h.frame(1, [1, 2, 3], { width: 2, height: 1 }),
    'a frame larger than the ready frame size': (h) => h.frame(1, new Array(16).fill(1), { width: 2, height: 2 }),
    'a frame past the decoded duration': (h) => h.frame(1, [1, 2, 3, 4, 5, 6, 7, 8], { position: 9001 }),
    'a stale seq': (h) => { h.frame(2); h.frame(2); },
    'a foreign generation': (h) => h.raw({ v: 'msgr-story-video/1', kind: 'ended', generation: h.generation + 1 }),
    'an extra field': (h) => h.raw({ v: 'msgr-story-video/1', kind: 'frame', generation: h.generation, seq: 1, position: 1, width: 2, height: 1, rgba: new Uint8Array(8), extra: 1 }),
    'a foreign protocol': (h) => h.raw({ v: 'msgr-voice-media/1', kind: 'ended', generation: h.generation }),
    'an unsolicited reply': (h) => h.raw({ v: 'msgr-story-video/1', kind: 'reply', id: 9, generation: h.generation, state: 'ok', duration: 9000, width: 2, height: 1, paused: false, muted: false }),
    'a host failure note': (h) => h.fail(),
    'a non-object': (h) => h.raw('ready'),
  };
  for (const [name, inject] of Object.entries(cases)) {
    const p = await playing();
    await p.call('stories.video', { storyRef: p.storyRef });
    const host = p.host.last();
    inject(host);
    assert.equal(host.stopped, true, name);
    assert.equal(p.host.video.outcome(), 'crash', name);
    assert.equal((await p.call('stories.frame', { storyRef: p.storyRef, after: 0 })).state, 'failed', `${name}: no frame survives`);
  }
  // A frame before the load was answered is unsolicited; a late reply after the deadline changes nothing.
  const early = await playing({ host: { mode: 'hang' } });
  const pending = early.call('stories.video', { storyRef: early.storyRef });
  await until(() => early.host.commands.length === 1, 'the load reached the host');
  early.host.last().frame(1);
  assert.equal((await pending).state, 'failed');
  assert.equal(early.host.last().stopped, true);
});

test('MSGR-23.25: playback commands reach the host and answer its own paused / muted state; without a host they answer done: false', async () => {
  const p = await playing();
  assert.deepEqual(await p.call('stories.playback', { storyRef: p.storyRef, action: 'pause' }), { schemaVersion: 1, done: false, paused: false, muted: false }, 'nothing is playing yet');
  await p.call('stories.video', { storyRef: p.storyRef });
  assert.deepEqual(await p.call('stories.playback', { storyRef: p.storyRef, action: 'pause' }), { schemaVersion: 1, done: true, paused: true, muted: true }, 'a load starts muted');
  assert.deepEqual(await p.call('stories.playback', { storyRef: p.storyRef, action: 'mute' }), { schemaVersion: 1, done: true, paused: true, muted: true });
  assert.deepEqual(await p.call('stories.playback', { storyRef: p.storyRef, action: 'play' }), { schemaVersion: 1, done: true, paused: false, muted: true });
  assert.deepEqual(await p.call('stories.playback', { storyRef: p.storyRef, action: 'unmute' }), { schemaVersion: 1, done: true, paused: false, muted: false });
  assert.deepEqual(p.host.commands.map((c) => c.command), ['load', 'pause', 'mute', 'play', 'unmute']);
  await assert.rejects(p.call('stories.playback', { storyRef: p.storyRef, action: 'rewind' }), { message: 'capability refused' });
  await assert.rejects(p.call('stories.frame', { storyRef: p.storyRef, after: -1 }), { message: 'capability refused' });
  await assert.rejects(p.call('stories.frame', { storyRef: p.storyRef, after: 0.5 }), { message: 'capability refused' });
  await assert.rejects(p.call('stories.video', { storyRef: 'f'.repeat(32) }), { message: 'capability refused' }, 'an unknown ref refuses the whole call');
  p.unlink();
  assert.deepEqual(await p.call('stories.video', { storyRef: p.storyRef }), { schemaVersion: 1, state: 'none', duration: 0, width: 0, height: 0 }, 'unlinked: the empty form');
});

test('MSGR-23.25 review F1: a host crash, deadline or decode error AFTER ready answers frames `failed` (terminal), distinct from a natural `ended`', async () => {
  const failures = { crash: (p, h) => h.crash(), note: (p, h) => h.fail(), deadline: async (p) => {
    p.host.state.mode = 'hang';
    const pending = p.call('stories.playback', { storyRef: p.storyRef, action: 'pause' });
    await until(() => p.host.commands.some((c) => c.command === 'pause'), 'pause reached the hung host');
    p.host.expire();
    await pending;
  } };
  for (const [name, inject] of Object.entries(failures)) {
    const p = await playing();
    await p.call('stories.video', { storyRef: p.storyRef });
    const host = p.host.last(), slot = host.frame(1);
    await inject(p, host);
    assert.equal(host.stopped, true, name);
    assert.equal(zero(slot), true, `${name}: the frame slot was zeroed`);
    assert.deepEqual(await p.call('stories.frame', { storyRef: p.storyRef, after: 0 }), { schemaVersion: 1, state: 'failed', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) }, name);
  }
  const ended = await playing();
  await ended.call('stories.video', { storyRef: ended.storyRef });
  ended.host.last().end();
  assert.equal((await ended.call('stories.frame', { storyRef: ended.storyRef, after: 0 })).state, 'ended', 'control: a natural end is still `ended`');
});

test('MSGR-23.25 review F2: back-to-back playback commands are serialized per host and all applied in order, none rejected', async () => {
  const p = await playing();
  await p.call('stories.video', { storyRef: p.storyRef });
  const answers = await Promise.all(['mute', 'pause', 'play', 'pause'].map((action) => p.call('stories.playback', { storyRef: p.storyRef, action })));
  assert.deepEqual(answers.map((a) => a.done), [true, true, true, true], 'every command in the same tick was applied');
  assert.deepEqual(p.host.commands.map((c) => c.command), ['load', 'mute', 'pause', 'play', 'pause'], 'in the order asked');
  assert.deepEqual([p.host.last().muted, p.host.last().paused], [true, true]);
  // A dead host fails every queued command cleanly (done: false), never a hang.
  p.host.state.mode = 'hang';
  const queued = ['play', 'mute'].map((action) => p.call('stories.playback', { storyRef: p.storyRef, action }));
  await until(() => p.host.commands.at(-1).command === 'play', 'the first queued command reached the hung host');
  p.host.expire();
  assert.deepEqual((await Promise.all(queued)).map((a) => a.done), [false, false]);
});

test('MSGR-23.25 review F4: a video is decrypted chunk by chunk with an event-loop turn between chunks; a tampered chunk or an abort zeroes what was opened', async () => {
  const codec = await import('../dist/main/attachments-codec.js');
  assert.equal(typeof codec.openChunkedYielding, 'function', 'a yielding opener exists');
  const key = Buffer.alloc(32, 7), nonce = Buffer.alloc(12, 3), plain = Buffer.alloc(3 * 1_048_576 + 5, 0x5a), sealed = codec.sealChunked(key, nonce, plain);
  let turns = 0, spinning = true;
  const spin = () => { if (spinning) { turns++; setImmediate(spin); } };
  setImmediate(spin);
  const opened = await codec.openChunkedYielding(key, nonce, sealed);
  spinning = false;
  assert.deepEqual(opened, plain);
  assert.ok(turns >= 3, `the event loop turned between chunks (${turns} turns)`);
  for (const [name, input, signal] of [['a tampered last chunk', Buffer.from(sealed).fill(0, sealed.length - 4), undefined], ['an abort', sealed, AbortSignal.abort()]]) {
    let held = null;
    await assert.rejects(codec.openChunkedYielding(key, nonce, input, signal, (n) => (held = Buffer.alloc(n))), name);
    if (held) assert.equal(zero(held), true, `${name}: the partial plaintext was zeroed`);
  }
  assert.doesNotMatch(await read('src/main/stories-viewer.ts'), /return openChunked\(/, 'the viewer no longer decrypts a whole video synchronously');
});

test('MSGR-23.25 R7: the plaintext main owned is zeroed on success and on every failure path', async () => {
  let handed = null;
  const wrapVideo = (video) => ({ ...video, load: (ref, plain) => { handed = plain; return video.load(ref, plain); } });
  for (const mode of ['ready', 'decode', 'crash']) {
    handed = null;
    const p = await playing({ host: { mode }, wrapVideo });
    await p.call('stories.video', { storyRef: p.storyRef });
    assert.ok(handed && handed.length > 0, mode);
    assert.equal(zero(handed), true, `${mode}: the viewer zeroed its plaintext`);
    assert.equal(zero(p.host.commands[0].value.bytes), true, `${mode}: the controller zeroed its posted copy`);
  }
});

test('MSGR-23.25 AC4: the playback modules never log; the renderer script holds no media element, object URL or network call', async () => {
  for (const file of ['src/main/story-video.ts', 'src/main/story-video-electron.ts', 'src/main/stories-viewer.ts', 'src/main/stories-viewer-boundary.ts', 'src/renderer/story-video-media.js']) {
    assert.doesNotMatch(await read(file), /console\.|\blog\(|process\.std(?:out|err)/, `${file} logs nothing`);
  }
  assert.doesNotMatch(await read('src/renderer/story-viewer.js'), /createObjectURL|\bBlob\b|<video|createElement\('video'\)|\bfetch\(|XMLHttpRequest/);
});

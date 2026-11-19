import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createVoiceMedia, voiceProtocol, voiceDeadlineMs } from '../dist/main/voice-media.js';
import { mayVoiceMediaRequest, windowPreferences } from '../dist/main/security.js';
import { voiceClock, deferred } from './fixtures/voice-notes/harness.mjs';
import { within } from './fixtures/unlink/harness.mjs';

function channelFixture() {
  let receive, crash, stopped = false;
  const sent = [], clock = voiceClock(), events = [];
  const output = createVoiceMedia({ post: (q) => sent.push(q), onMessage: (fn) => { receive = fn; }, onFailure: (fn) => { crash = fn; }, stop: () => { stopped = true; } },
    clock.timer, () => events.push('ended'), () => events.push('failed'));
  const reply = (changes = {}) => { const q = sent.at(-1); receive({ v: voiceProtocol, id: q.id, generation: q.generation, state: 'ready', position: 0, duration: 1000, ...changes }); };
  return { output, clock, events, sent, reply, receive: (v) => receive(v), crash: () => crash(), stopped: () => stopped };
}
test('private media deadline fires through its production timer; crash and malformed/foreign replies independently dispose', async () => {
  for (const fault of ['deadline', 'crash', 'shape', 'generation', 'duration']) {
    const f = channelFixture(), opened = f.output.load(Buffer.from('controlled AAC edge'));
    const rejected = assert.rejects(opened, /voice failed/);
    if (fault === 'deadline') f.clock.advance(voiceDeadlineMs);
    else if (fault === 'crash') f.crash();
    else f.reply(fault === 'shape' ? { secret: true } : fault === 'generation' ? { generation: 0 } : { duration: Infinity });
    await rejected; assert.equal(f.stopped(), true, fault); assert.deepEqual(f.events, ['failed'], fault);
  }
});
for (const [name, state] of [
  ['uncoercible object', { toString: null, valueOf: null }], ['array', ['ready']], ['boxed string', new String('ready')],
]) test(`private reply with ${name} state disposes and settles the pending request without throwing`, { timeout: 1000 }, async () => {
  const f = channelFixture();
  try {
    const load = f.output.load(Buffer.from('controlled AAC edge')), refused = assert.rejects(load, /^Error: voice failed$/);
    assert.doesNotThrow(() => f.reply({ state: structuredClone(state) }));
    assert.equal(f.stopped(), true, 'malformed state synchronously disposes the host');
    await refused;
    assert.equal(f.clock.timers.size, 0, 'the pending request deadline is cancelled');
    assert.deepEqual(f.events, ['failed']);
    f.reply(); f.crash(); f.clock.advance(voiceDeadlineMs);
    assert.deepEqual(f.events, ['failed'], 'late replies and failures cannot revive the disposed channel');
  } finally { f.output.stop(); }
});
test('decode refusal is distinct; a natural ended event disposes without a stop command', async () => {
  const f = channelFixture(), load = f.output.load(Buffer.from('controlled AAC edge'));
  f.reply({ state: 'decode', duration: 0 }); await assert.rejects(load, /voice decode/);
  const g = channelFixture(), loaded = g.output.load(Buffer.from('controlled AAC edge'));
  g.reply(); await loaded;
  const playing = g.output.play(0, 1); g.reply({ state: 'playing' }); await playing;
  const q = g.sent[0]; g.receive({ v: voiceProtocol, generation: q.generation, id: 0, state: 'ended', position: 1000, duration: 1000 });
  assert.deepEqual(g.events, ['ended']); assert.equal(g.stopped(), true);
});
for (const playing of [false, true]) test(`speed acknowledgement must preserve the private host's ${playing ? 'playing' : 'paused'} state`, async () => {
  const f = channelFixture();
  try {
    const load = f.output.load(Buffer.from('controlled AAC edge')); f.reply(); await load;
    if (playing) { const play = f.output.play(0, 1); f.reply({ state: 'playing' }); await play; }
    const speed = f.output.speed(1.5); f.reply({ state: playing ? 'playing' : 'paused', position: 100 });
    assert.equal((await speed).position, 100);
    const changed = f.output.speed(2), refused = assert.rejects(changed, /^Error: voice failed$/);
    f.reply({ state: playing ? 'paused' : 'playing', position: 100 });
    await refused;
    assert.equal(f.stopped(), true, 'mismatched output state synchronously disposes the host');
    assert.deepEqual(f.events, ['failed']); assert.equal(f.clock.timers.size, 0);
  } finally { f.output.stop(); }
});
test('private commands refuse invalid positions, rates and a second load before posting any bytes', async () => {
  const f = channelFixture();
  try {
    const load = f.output.load(Buffer.from('controlled AAC edge')); f.reply(); await load;
    const sent = f.sent.length;
    for (const position of [-1, NaN, Infinity, 1000, 1001]) await assert.rejects(f.output.play(position, 1), /^Error: voice failed$/);
    for (const rate of [0, NaN, Infinity, 1.25]) {
      await assert.rejects(f.output.play(0, rate), /^Error: voice failed$/);
      await assert.rejects(f.output.speed(rate), /^Error: voice failed$/);
    }
    await assert.rejects(f.output.load(Buffer.from('a second allocation')), /^Error: voice decode$/);
    assert.equal(f.sent.length, sent, 'invalid commands never reach the sandboxed host');
    assert.equal(f.clock.timers.size, 0); assert.deepEqual(f.events, []);
    const play = f.output.play(100, 2); f.reply({ state: 'playing', position: 100 });
    assert.equal((await play).position, 100, 'refused commands do not consume request IDs or poison a valid play');
    assert.deepEqual(f.sent.map((q) => q.id), [1, 2]);
  } finally { f.output.stop(); }
});
for (const changes of [{ position: 1 }, { state: 'decode', duration: 1000 }]) test(`load acknowledgement cannot invent initial playback or a decoded error duration: ${JSON.stringify(changes)}`, async () => {
  const f = channelFixture();
  try {
    const load = f.output.load(Buffer.from('controlled AAC edge')), refused = assert.rejects(load, /^Error: voice failed$/);
    f.reply(changes); await refused;
    assert.equal(f.stopped(), true); assert.deepEqual(f.events, ['failed']); assert.equal(f.clock.timers.size, 0);
  } finally { f.output.stop(); }
});
test('disposing an outstanding private request settles it and ignores late acknowledgements, ended events and crashes', async () => {
  const f = channelFixture();
  const load = f.output.load(Buffer.from('controlled AAC edge')), refused = assert.rejects(load, /^Error: voice failed$/);
  const q = f.sent[0]; f.output.stop(); await refused;
  f.reply(); f.receive({ v: voiceProtocol, generation: q.generation, id: 0, state: 'ended', position: 1000, duration: 1000 }); f.crash();
  assert.equal(f.stopped(), true); assert.equal(f.clock.timers.size, 0); assert.deepEqual(f.events, []);
});

// Exercise the shipped private decoder script; only Chromium's decoder is replaced with a counted allocation edge.
// These sample-table fixtures are deliberately not playable AAC and never count as native decoding evidence.
function declaredM4a({ sampleRate = 48000, scale = 48000, samples = 100, channels = 1, duration = 48000, duplicateDescription = false } = {}) {
  const box = (kind, ...parts) => {
    const body = Buffer.concat(parts), header = Buffer.alloc(8); header.writeUInt32BE(body.length + 8); header.write(kind, 4);
    return Buffer.concat([header, body]);
  };
  const header = Buffer.alloc(20); header.writeUInt32BE(scale, 12); header.writeUInt32BE(duration, 16);
  const entry = Buffer.alloc(36); entry.writeUInt32BE(36); entry.write('mp4a', 4);
  entry.writeUInt16BE(channels, 24); entry.writeUInt32BE(sampleRate * 65536, 32);
  const description = Buffer.alloc(8); description.writeUInt32BE(1, 4);
  const sizes = Buffer.alloc(12); sizes.writeUInt32BE(1, 4); sizes.writeUInt32BE(samples, 8);
  const times = Buffer.alloc(16); times.writeUInt32BE(1, 4); times.writeUInt32BE(samples, 8); times.writeUInt32BE(1024, 12);
  const stsd = box('stsd', description, entry);
  return Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0')), box('moov', box('trak', box('mdia', box('mdhd', header),
    box('minf', box('stbl', stsd, ...(duplicateDescription ? [stsd] : []), box('stsz', sizes), box('stts', times)))))), box('mdat', Buffer.from([0]))]);
}

async function decoderFixture() {
  const source = await readFile(new URL('../src/renderer/voice-media.js', import.meta.url), 'utf8');
  const listeners = new Map(), replies = deferred(), counts = { contexts: 0, decodes: 0, closed: 0 };
  const window = { addEventListener: (name, fn) => listeners.set(name, fn) };
  const pcm = new Float32Array([1, 2, 3]);
  const port = { postMessage: (reply) => replies.resolve(reply), close: () => { counts.closed++; }, start() {} };
  function AudioContext() {
    counts.contexts++;
    return { decodeAudioData: async () => {
      counts.decodes++;
      return { duration: 1, numberOfChannels: 1, sampleRate: 48000, length: pcm.length, getChannelData: () => pcm };
    }, close: async () => undefined };
  }
  runInNewContext(source, { window, AudioContext, Uint8Array });
  listeners.get('message')({ source: window, data: 'msgr-voice-port/1', ports: [port] });
  return { counts, pcm,
    load: (bytes) => {
      port.onmessage({ data: { v: voiceProtocol, id: 1, generation: 1, command: 'load', bytes } });
      return within(replies.promise, 'private decoder load reply');
    }, dispose: () => listeners.get('pagehide')() };
}

for (const [name, options] of [
  ['sample count exceeds duration at the declared low audio rate', { sampleRate: 8000, samples: 5000 }],
  ['resampled stereo PCM exceeds its allocation cap', { samples: 20000, channels: 2 }],
  ['timeline alone exceeds the PCM allocation cap', { samples: 100, channels: 2, duration: 48000 * 400 }],
  ['duplicate sample descriptions cannot replace the checked rate', { duplicateDescription: true }],
]) test(`private decoder rejects before allocation: ${name}`, async () => {
  const f = await decoderFixture(), bytes = Uint8Array.from(declaredM4a(options));
  try {
    const result = await f.load(bytes);
    assert.deepEqual([result.state, result.position, result.duration], ['decode', 0, 0]);
    assert.deepEqual(f.counts, { contexts: 0, decodes: 0, closed: 1 }, 'refused tables never reach AudioContext or decoding');
    assert.ok(bytes.every((n) => n === 0), 'refused compressed handoff is erased');
  } finally { f.dispose(); }
});

for (const input of ['genuine AAC fixture', 'bounded differing timescale']) test(`private decoder admits ${input} to the controlled decoder edge`, async () => {
  const f = await decoderFixture();
  const bytes = Uint8Array.from(input === 'genuine AAC fixture' ? await readFile(new URL('fixtures/voice-notes/received.m4a', import.meta.url))
    : declaredM4a({ sampleRate: 8000, scale: 48000, samples: 100 }));
  try {
    const result = await f.load(bytes);
    assert.deepEqual([result.state, result.position, result.duration], ['ready', 0, 1000]);
    assert.deepEqual(f.counts, { contexts: 1, decodes: 1, closed: 0 });
    assert.ok(bytes.every((n) => n === 0), 'compressed handoff is erased before the decode reply');
  } finally { f.dispose(); }
  assert.ok(f.pcm.every((n) => n === 0), 'page disposal erases the controlled PCM');
});

test('private process keeps sandbox and exact assets; conversation renderer never decodes, receives audio bytes or creates media URLs', async () => {
  assert.equal(windowPreferences().sandbox, true); assert.equal(windowPreferences().contextIsolation, true); assert.equal(windowPreferences().nodeIntegration, false);
  const entry = 'file:///app/dist/renderer/voice-media.html';
  for (const url of [entry, 'file:///app/dist/renderer/voice-media.js']) assert.equal(mayVoiceMediaRequest(url, entry), true);
  for (const url of [entry + '?x', 'file:///app/dist/renderer/index.html', 'file:///etc/passwd', 'https://objects.test/a', 'blob:x', 'devtools://x']) assert.equal(mayVoiceMediaRequest(url, entry), false);
  const read = (file) => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const page = await read('renderer/voice-media.html'), host = await read('main/voice-media-electron.ts');
  assert.match(page, /default-src 'none'; script-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.match(host, /MessageChannelMain/); assert.match(host, /mainFrame.postMessage/); assert.match(host, /cache: false/);
  assert.ok(host.indexOf('setAudioMuted(true)') < host.indexOf('win.destroy()'));
  // Electron never destroys a partition's session: ONE fixed in-memory voice partition, created and configured once, never per play.
  assert.equal((host.match(/session\.fromPartition\(/g) ?? []).length, 1);
  assert.match(host, /session\.fromPartition\(voicePartition, \{ cache: false \}\)/);
  assert.match(host, /export const voicePartition = 'msgr-voice-media';/);
  assert.match(host, /if \(voiceSession\) return voiceSession;/);
  assert.doesNotMatch(host, /randomUUID|['`]persist:/);
  assert.match(host, /clearStorageData\(\)/);
  assert.doesNotMatch(await read('renderer/voice.js'), /AudioContext|decodeAudioData|createObjectURL|fetch\(|XMLHttpRequest|WebSocket|\batob\(/);
  assert.doesNotMatch(await read('preload/voice-media.cjs'), /exposeInMainWorld|\.invoke\(|\.send\(|require\('(?!electron)/);
});

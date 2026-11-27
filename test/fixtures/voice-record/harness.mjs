// TEST BUILD ONLY (MSGR-14.13-DESKTOP): the PRODUCTION recorder (voice-record.ts), its boundary (voice-record-boundary.ts) and
// muxer (voice-mux.ts) composed as main.ts composes them, over the attachment fixture (fixtures/attachments/harness.mjs: the
// real encrypted store, libsignal peers, outbox / delivery, attachments.ts sealer + upload, the production dispatcher). Only
// the edges are controlled: the capture host (`capture`: the microphone and its AAC encoder, scripted; its frames are the
// REAL AAC-LC frames of the retained fixtures/voice-notes/received.m4a, so the muxed note is genuine AAC), the OS microphone
// permission (`access`), time (voiceClock) and the relay / object store (the attachment fixture's). Every wait is a
// settled() signal or a named, bounded arrival; never a sleep.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createVoiceRecorder } from '../../../dist/main/voice-record.js';
import { recordChat, voiceRecordBoundary } from '../../../dist/main/voice-record-boundary.js';
import { createChatBlock } from '../../../dist/main/chat-block.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { createVoicePlayback } from '../../../dist/main/voice-playback.js';
import { findVoiceTarget, voiceBoundary } from '../../../dist/main/voice-boundary.js';
import { voiceProtection } from '../../../dist/main/voice-lifecycle.js';
import { attachmentsFixture, heldBoundary } from '../attachments/harness.mjs';
import { entrypoint, outputFixture, voiceClock } from '../voice-notes/harness.mjs';
import { within } from '../unlink/harness.mjs';

export const ALICE = 'Alice Liddell';
/** Boxes of an ISO-BMFF file, recursively through the containers this layout uses. */
export function boxes(bytes, begin = 0, end = bytes.length, out = []) {
  for (let at = begin; at + 8 <= end;) {
    const size = bytes.readUInt32BE(at), type = bytes.toString('latin1', at + 4, at + 8);
    if (size < 8 || at + size > end) throw new Error(`fixture: bad box ${type}`);
    out.push({ type, at, size, body: at + 8 });
    if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) boxes(bytes, at + 8, at + size, out);
    at += size;
  }
  return out;
}
/** One M4A's AAC track read back: sample rate, channels, the AudioSpecificConfig and every frame (stsz / stsc / stco). */
export function readM4a(bytes) {
  const all = boxes(bytes), one = (type) => { const b = all.filter((x) => x.type === type); if (b.length !== 1) throw new Error(`fixture: ${b.length} ${type}`); return b[0]; };
  const mdhd = one('mdhd'), stsd = one('stsd'), stsz = one('stsz'), stsc = one('stsc'), stco = one('stco'), stts = one('stts');
  const entry = stsd.body + 8, channels = bytes.readUInt16BE(entry + 24), sampleRate = bytes.readUInt32BE(entry + 32) / 65536;
  const esds = bytes.indexOf(Buffer.from('esds', 'latin1'), entry);
  let at = esds + 8, config = null;
  const length = () => { let n = 0, b; do { b = bytes[at++]; n = (n << 7) | (b & 0x7f); } while (b & 0x80); return n; };
  while (at < entry + bytes.readUInt32BE(entry) && config === null) {
    const tag = bytes[at++], n = length();
    if (tag === 0x03) at += 3; else if (tag === 0x04) at += 13; else if (tag === 0x05) config = Buffer.from(bytes.subarray(at, at + n)); else at += n;
  }
  const count = bytes.readUInt32BE(stsz.body + 8), fixed = bytes.readUInt32BE(stsz.body + 4);
  const sizes = Array.from({ length: count }, (_, i) => fixed || bytes.readUInt32BE(stsz.body + 12 + i * 4));
  const runs = Array.from({ length: bytes.readUInt32BE(stsc.body + 4) }, (_, i) => ({ first: bytes.readUInt32BE(stsc.body + 8 + i * 12), per: bytes.readUInt32BE(stsc.body + 12 + i * 12) }));
  const offsets = Array.from({ length: bytes.readUInt32BE(stco.body + 4) }, (_, i) => bytes.readUInt32BE(stco.body + 8 + i * 4));
  const frames = [];
  let sample = 0;
  offsets.forEach((offset, c) => {
    const run = [...runs].reverse().find((r) => r.first <= c + 1);
    let p = offset;
    for (let k = 0; k < run.per && sample < count; k++, sample++) { frames.push(Buffer.from(bytes.subarray(p, p + sizes[sample]))); p += sizes[sample]; }
  });
  return { sampleRate, channels, config, frames, timescale: bytes.readUInt32BE(mdhd.body + 12), duration: bytes.readUInt32BE(mdhd.body + 16),
    sttsEntries: bytes.readUInt32BE(stts.body + 4), sttsDelta: bytes.readUInt32BE(stts.body + 12), fragmented: all.some((b) => b.type === 'moof'), ftyp: bytes.toString('latin1', 4, 8) };
}
/** The retained genuine AAC fixture's frames: what the scripted capture host "encodes". */
export async function fixtureAac() {
  const m = readM4a(await readFile(new URL('../voice-notes/received.m4a', import.meta.url)));
  return { ...m, frames: m.frames };
}

/**
 * The capture edge: each host the recorder asks for, scripted. `devices` the microphones it lists; `start` its answer
 * ('recording' | 'denied' | 'device' | 'failed' | 'hold'); a start naming a microphone that is not listed is `device`
 * (getUserMedia's exact deviceId constraint). emit(n) relays the next n fixture frames (each a fresh copy, as a structured
 * clone is); lose() is the microphone unplugged mid-recording. `relayed` keeps every frame copy it handed over.
 */
export function captureEdge(aac, options = {}) {
  const hosts = [], relayed = [], arrivals = [];
  const state = { devices: options.devices ?? [{ deviceId: 'mic-built-in', label: 'Built-in Microphone' }, { deviceId: 'mic-usb', label: 'USB Microphone' }],
    start: options.start ?? 'recording', tail: options.tail ?? 0, next: 0, configs: [], release: null };
  const spawn = (events) => {
    const host = { events, startedWith: null, disposed: 0, listed: 0, stopped: 0,
      async list() { host.listed++; return state.devices.map((d) => ({ ...d })); },
      async start(deviceId) {
        host.startedWith = deviceId;
        if (state.start === 'hold') await new Promise((resolve) => { state.release = resolve; });
        if (deviceId !== '' && !state.devices.some((d) => d.deviceId === deviceId)) return { state: 'device' };
        return state.start === 'recording' || state.start === 'hold' ? { state: 'recording', sampleRate: aac.sampleRate } : { state: state.start };
      },
      // `tail`: the frames the encoder's flush emits while the stop is pending (before `stopped`), as the capture page does.
      async stop() { host.stopped++; if (state.tail) host.emit(state.tail); const config = Uint8Array.from(aac.config); state.configs.push(config); return { config, sampleRate: aac.sampleRate, channels: aac.channels }; },
      dispose() { host.disposed++; },
      emit(n) { for (let i = 0; i < n; i++) { const f = Uint8Array.from(aac.frames[state.next++ % aac.frames.length]); relayed.push(f); events.frame(f); } },
      lose() { events.lost(); },
    };
    hosts.push(host);
    for (const wake of arrivals) wake();
    return host;
  };
  const spawned = (n = 1) => within(new Promise((resolve) => { const wake = () => { if (hosts.length >= n) resolve(); }; arrivals.push(wake); wake(); }), `capture host ${n} spawned`);
  return { spawn, hosts, relayed, state, spawned, last: () => hosts.at(-1) };
}

/** The production recorder over the attachment fixture; `copies` holds every frame copy the recorder made (to prove zeroing). */
export async function recordFixture(options = {}) {
  const a = await attachmentsFixture(options.attachments), aac = await fixtureAac(), clock = options.clock ?? voiceClock(), capture = captureEdge(aac, options.capture);
  const block = createChatBlock({ store: () => a.h.store(), linked: () => a.h.chats.linked(), members: () => a.h.chats.members(),
    pending: () => a.h.chats.pending(), client: () => null, emit: (event) => a.h.account.emit(event), now: () => a.h.clock.now });
  const access = { answer: options.access ?? true, asked: 0 }, flags = { suspended: false };
  const copies = [], staged = [], sends = [], discards = [], sendGate = heldBoundary('recorded note send');
  const recorder = createVoiceRecorder({
    allowed: () => !flags.suspended && a.protection.revealAllowed(), chat: (ref) => recordChat(a.h.chats, block, ref),
    // `options.host` (the Electron probe): the PRODUCTION capture host (voice-record-electron.ts) instead of the scripted edge.
    access: async () => { access.asked++; return access.answer; }, host: options.host ?? capture.spawn,
    stage: (audio, ms) => { const r = a.attachments.stageVoice(audio, ms); staged.push({ audio, ms, ref: r.ref, copy: Buffer.from(audio) }); return r; },
    // `options.holdSend`: each send waits at the `sendGate` boundary (a named arrival + explicit release) before uploading.
    send: async (ref, chatRef) => { sends.push(ref); if (options.holdSend) await sendGate.enter(ref); return a.attachments.send(ref, chatRef, ''); },
    discard: (ref) => { discards.push(ref); a.attachments.discard(ref); },
    now: clock.now, timer: clock.timer, random: randomBytes, copy: (chunk) => { const b = Buffer.from(chunk); copies.push(b); return b; },
  });
  // Desktop playback as main.ts composes it (the production controller, target authorization and attachments.voice), its
  // output the controlled sink; `loaded` keeps a copy of each note the isolated output host was handed.
  const sink = outputFixture(clock), loaded = [];
  const voice = createVoicePlayback({ allowed: () => !flags.suspended && a.protection.revealAllowed(),
    target: (c, m) => findVoiceTarget(a.h.chats, a.h.search, a.attachments, block, c, m), open: (ref, signal) => a.attachments.voice(ref, signal),
    // `options.output` (the Electron probe): the PRODUCTION isolated decoder / output host instead of the controlled sink.
    // The production output is frozen: wrap it (a copy of each handed-off note in `loaded`), never patch it.
    output: (ended, failed) => { const host = (options.output ?? sink.spawn)(ended, failed);
      return options.output ? Object.freeze({ ...host, load: async (bytes) => { loaded.push(Buffer.from(bytes)); return host.load(bytes); } })
        : Object.assign(host, { load: ((load) => async (bytes) => { loaded.push(Buffer.from(bytes)); return load(bytes); })(host.load) }); },
    now: clock.now, wallNow: () => a.h.clock.now, timer: clock.timer });
  // main.ts's ONE protection wrapper: a hide / minimize / lock stops the recorder and playback together.
  const protection = voiceProtection(a.protection, { protect: () => { recorder.protect(); return voice.protect(); } });
  const handlers = { ...a.handlers, ...voiceBoundary(() => voice), ...voiceRecordBoundary(() => recorder) };
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload });
  const chatRef = await a.f.ref(ALICE);
  return { a, aac, clock, capture, access, flags, copies, staged, sends, sendGate, discards, recorder, voice, sink, loaded, protection, handlers, call, block, chatRef,
    /** Start, relay `frames` frames, then the explicit stop through the dispatcher; the answers of both. */
    async record(frames = 40) {
      const started = await call('voice.recordStart', { chatRef }); capture.last()?.emit(frames);
      const stopped = await call('voice.recordStop'); await a.settled('recorded note sent'); return { started, stopped };
    },
    async cleanup() { sendGate.release(); recorder.protect(); voice.stop(); await within(recorder.settled(), 'recorder settled'); await within(voice.settled(), 'playback settled'); await a.cleanup(); } };
}

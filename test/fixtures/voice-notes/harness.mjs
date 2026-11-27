// Controlled output/time edges over the PRODUCTION controller. This sink is NOT AAC or audible-native evidence.
import { createVoicePlayback } from '../../../dist/main/voice-playback.js';
import { findVoiceTarget, voiceBoundary } from '../../../dist/main/voice-boundary.js';
import { voiceProtection } from '../../../dist/main/voice-lifecycle.js';
import { createMediaProtection } from '../../../dist/main/media-protection.js';
import { createChatBlock } from '../../../dist/main/chat-block.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { within } from '../unlink/harness.mjs';
import { attachmentsFixture } from '../attachments/harness.mjs';
import { alice } from '../messages/harness.mjs';

export const chat = 'a'.repeat(32), message = 'b'.repeat(32), other = 'c'.repeat(32), entrypoint = 'file:///app/dist/renderer/index.html';
export const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
export function voiceClock() {
  let now = 0;
  const timers = new Set();
  return { now: () => now, timer: (fn, ms) => { const t = { fn, at: now + ms }; timers.add(t); return () => timers.delete(t); },
    advance(ms) { now += ms; for (const t of [...timers]) if (t.at <= now && timers.delete(t)) t.fn(); }, timers };
}
export function outputFixture(clock) {
  const hosts = [], events = [], started = deferred(), loading = deferred();
  const spawn = (ended, failed) => {
    let position = 0, anchor = 0, rate = 1, playing = false;
    const at = () => position + (playing ? (clock.now() - anchor) * rate : 0);
    const host = { stopped: false, ended, failed,
      async load(bytes) { host.bytes = bytes; events.push('load'); loading.resolve(); return { duration: 10000 }; },
      async play(offset, speed) { position = offset; rate = speed; anchor = clock.now(); playing = true; events.push('play'); started.resolve(); return { position }; },
      async pause() { position = at(); playing = false; events.push('pause'); return { position }; },
      async speed(speed) { position = at(); anchor = clock.now(); rate = speed; events.push(`rate:${speed}`); return { position }; },
      stop() { host.stopped = true; playing = false; events.push('stop'); },
    }; hosts.push(host); return host;
  };
  return { spawn, hosts, events, started: started.promise, loading: loading.promise };
}
export function playbackFixture(overrides = {}) {
  const clock = voiceClock(), sink = outputFixture(clock), flags = { linked: true, live: true, expiresAt: null }, opened = [];
  const policy = createMediaProtection({ linked: () => flags.linked }, { hidden: false });
  const voice = createVoicePlayback({ allowed: () => policy.revealAllowed(), target: (c, m) => flags.live && c === chat && [message, other].includes(m) ? { expiresAt: flags.expiresAt } : null,
    open: async () => { const bytes = Buffer.from('controlled-output-edge'); opened.push(bytes); return { state: 'ready', bytes }; },
    output: sink.spawn, now: clock.now, wallNow: clock.now, timer: clock.timer, ...overrides });
  const protection = voiceProtection(policy, voice), handlers = voiceBoundary(() => voice);
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload });
  return { clock, sink, flags, opened, voice, protection, handlers, call, status: () => voice.status(-1),
    async cleanup() { voice.stop(); await within(voice.settled(), 'voice work disposed'); } };
}

/** Real receive -> libsignal -> encrypted attachment -> dispatcher -> controller; only transport, time and sink are controlled. */
export async function receivedVoiceFixture(options = {}) {
  const a = await attachmentsFixture(), clock = options.clock ?? voiceClock(), sink = outputFixture(clock);
  const block = createChatBlock({ store: () => a.h.store(), linked: () => a.h.chats.linked(), members: () => a.h.chats.members(),
    pending: () => a.h.chats.pending(), client: () => null, emit: (event) => a.h.account.emit(event), now: () => a.h.clock.now });
  // `options.target` may wrap (never replace) the production re-derivation, e.g. to count its calls (MSGR-11.186-DESKTOP).
  const find = (chatRef, messageRef) => findVoiceTarget(a.h.chats, a.h.search, a.attachments, block, chatRef, messageRef);
  const voice = createVoicePlayback({ allowed: () => a.protection.revealAllowed(),
    target: options.target ? options.target(find) : find,
    open: (ref, signal) => a.attachments.voice(ref, signal), output: options.output ?? sink.spawn,
    now: clock.now, wallNow: () => a.h.clock.now, timer: clock.timer });
  // The same history/account/snapshot signals as main.ts; tests must not rely on a status poll to cancel stale output.
  a.h.hooks.protectedChanged = () => voice.revalidate();
  a.h.hooks.historyChanged = () => voice.revalidateSoon();
  const protection = voiceProtection(a.protection, voice);
  const handlers = { ...a.handlers, ...voiceBoundary(() => voice) };
  const call = (channel, payload = {}) => dispatchCapability(handlers, { entrypoint, senderUrl: entrypoint, channel, payload });
  let receives = 0, paired = null;
  const receive = async (plain = Buffer.from('controlled compressed input; sink is replaced'), change = () => undefined) => {
    // Pair Alice's device ONCE: a second pairing replaces the peer session, so a later note would never be accepted.
    const device = a.f.device(alice, 1); paired ??= a.f.pairWith(device); await paired;
    const doc = a.peerUpload(plain, { contentType: 'audio/mp4', fileName: 'fixture.m4a', timestamp: a.h.clock.now - 1000 + receives++ });
    doc.attachments[0].duration = 10000; change(doc, a);
    await a.f.deliver([await a.f.frame(device, doc)]);
    const rows = await a.transcript('Alice Liddell');
    return { doc, row: rows.at(-1), chatRef: await a.f.ref('Alice Liddell') };
  };
  return { a, clock, sink, voice, protection, handlers, call, receive,
    async cleanup() { voice.stop(); await within(voice.settled(), 'received voice disposed'); await a.cleanup(); } };
}

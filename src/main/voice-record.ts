import { maxVoiceBytes } from './attachments.js';
import { durationMs, maxFrameBytes, muxM4a, samplesPerFrame } from './voice-mux.js';

/**
 * MSGR-14.13-DESKTOP: the voice-note recorder (main process) over injected ports. ONE recording at a time, from the chosen
 * microphone only (never a silent fall-back to another one): start asks the OS for microphone access in context, then opens
 * the isolated capture host (voice-record-electron.ts), whose AAC frames accumulate here, in memory only. Stop, or the
 * maxRecordMs limit on the injected timer (a DISTINCT outcome: `limit`), muxes them into the shared M4A (voice-mux.ts) and
 * hands it to attachments.ts's existing sealer and upload (stageVoice + send); the plaintext is zeroed as soon as it is
 * staged. A failed upload stays staged (`unsent`) for Send; cancel discards; protect() (lock / hide / unlink / idle expiry)
 * stops the capture and drops every buffer, staged draft and the state synchronously. Generation tokens drop late replies.
 * Nothing here logs; failures are state words only.
 */
export const maxRecordMs = 600_000;
export type RecordState = 'idle' | 'requesting' | 'recording' | 'sending' | 'sent' | 'unsent' | 'denied' | 'device' | 'failed' | 'unsupported' | 'protected';
export const recordStates: readonly RecordState[] = Object.freeze(['idle', 'requesting', 'recording', 'sending', 'sent', 'unsent', 'denied', 'device', 'failed', 'unsupported', 'protected']);
export type RecordDevice = Readonly<{ deviceId: string; label: string }>;
export type RecordStart = Readonly<{ state: 'recording'; sampleRate: number }> | Readonly<{ state: 'denied' | 'device' | 'failed' }>;
/** One isolated capture host. dispose() must stop the microphone tracks and destroy the host synchronously. */
export interface RecordHost {
  list(): Promise<readonly RecordDevice[]>;
  start(deviceId: string): Promise<RecordStart>;
  stop(): Promise<Readonly<{ config: Uint8Array; sampleRate: number; channels: number }>>;
  dispose(): void;
}
export interface RecordEvents { frame(bytes: Uint8Array): void; lost(): void; failed(): void }
export interface RecordPorts {
  /** Not suspended (unlink / quit) and media protection allows reveal (shown, unlocked, linked). */
  allowed(): boolean;
  /** The listed chat by opaque ref, re-derived on every call: `direct` (unblocked direct chat), `other`, or null (not listed). */
  chat(chatRef: string): 'direct' | 'other' | null;
  /** The OS microphone permission, asked in context (macOS: systemPreferences.askForMediaAccess). */
  access(): Promise<boolean>;
  host(events: RecordEvents): RecordHost;
  /** attachments.ts stageVoice: the M4A sealed into a staged slot (chunked AEAD, in memory). */
  stage(audio: Uint8Array, durationMs: number): Readonly<{ state: string; ref: string }>;
  /** attachments.ts send: POST upload-url + signed PUT + messages.ts sendAttachment. */
  send(ref: string, chatRef: string): Promise<Readonly<{ state: string; messageRef: string }>>;
  discard(ref: string): void;
  now(): number;
  timer(fn: () => void, ms: number): () => void;
  random(bytes: number): Buffer;
  /** The in-memory copy of one relayed frame (defaults to Buffer.from); tests observe the allocations to prove the zeroing. */
  copy?(chunk: Uint8Array): Buffer;
}
export type RecordView = Readonly<{ schemaVersion: 1; state: RecordState; elapsed: number; devices: number; device: number; limit: boolean; revision: number }>;
export type DeviceView = Readonly<{ schemaVersion: 1; found: boolean; ref: string; label: string; selected: boolean }>;
const ref = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
const refused = () => new Error('record refused');
const accepted = ['queued', 'waiting', 'held'];

export function createVoiceRecorder(ports: RecordPorts) {
  let generation = 0, revision = 0, state: RecordState = 'idle', chatRef = '', startedAt = 0, finalMs = 0, limit = false;
  let host: RecordHost | null = null, frames: Buffer[] = [], bytes = 0, maxCount = 0, cancelLimit: (() => void) | null = null;
  let staged = '', sending = '', listing = false, selected = '';
  let devices: { ref: string; deviceId: string; label: string }[] = [];
  const refs = new Map<string, string>();
  let waiter: (() => void) | null = null, waiting: Promise<RecordView> | null = null;
  const owned = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>) => { owned.add(p); void p.finally(() => owned.delete(p)).catch(() => undefined); return p; };
  const moved = () => { revision++; waiter?.(); };
  const busy = () => state === 'requesting' || state === 'recording' || state === 'sending';
  const view = (): RecordView => Object.freeze({ schemaVersion: 1 as const, state, revision, limit, devices: devices.length,
    device: devices.findIndex((d) => d.deviceId === selected && selected !== ''),
    elapsed: Math.max(0, Math.round(state === 'recording' ? Math.min(maxRecordMs, ports.now() - startedAt) : state === 'sending' || state === 'sent' || state === 'unsent' ? finalMs : 0)) });
  const wipe = () => { for (const f of frames) f.fill(0); frames = []; bytes = 0; };
  const release = () => {
    cancelLimit?.(); cancelLimit = null;
    const previous = host; host = null;
    try { previous?.dispose(); } catch { /* Disposal is fail-closed; never surface process details. */ }
  };
  // A slot whose upload is in flight is never dropped under it (its key would be zeroed mid-send); deliver() discards it after.
  const drop = () => { if (staged !== '' && staged !== sending) { try { ports.discard(staged); } catch { /* already gone */ } } staged = ''; };
  const reset = (next: RecordState) => {
    generation++; release(); wipe(); drop();
    state = next; chatRef = ''; finalMs = 0; if (next !== 'sent') limit = false; moved();
    return view();
  };
  const allowed = () => { try { return ports.allowed() === true; } catch { return false; } };
  const chatKind = (chat: string) => { try { return ports.chat(chat); } catch { return null; } };
  const same = (gen: number) => { if (gen !== generation) return false; if (!allowed()) { reset('protected'); return false; } return true; };
  const events = (gen: number): RecordEvents => Object.freeze({
    frame: (chunk: Uint8Array) => {
      // While a stop is pending (finish() awaits host.stop()), the encoder's flushed tail still belongs to this note.
      const stopping = gen === generation && state === 'sending' && host !== null;
      const live = gen === generation && (state === 'recording' || stopping) && chunk instanceof Uint8Array;
      const copy = live && chunk.length >= 1 && chunk.length <= maxFrameBytes ? (ports.copy ? ports.copy(chunk) : Buffer.from(chunk)) : null;
      if (chunk instanceof Uint8Array) chunk.fill(0);
      if (!live) return;
      if (!copy) { reset('failed'); return; }
      // The flushed tail is kept only within the frame and byte limits.
      if (stopping && (frames.length >= maxCount || bytes + copy.length + 4096 + (frames.length + 1) * 4 >= maxVoiceBytes)) { copy.fill(0); return; }
      frames.push(copy); bytes += copy.length;
      // The frame and byte limits end the recording the same way as the time limit: kept and sent, `limit`.
      if (frames.length >= maxCount || bytes + 4096 + frames.length * 4 >= maxVoiceBytes) void track(finish(gen, true));
    },
    lost: () => { if (gen === generation && (state === 'requesting' || state === 'recording')) reset('device'); },
    failed: () => { if (gen === generation && (state === 'requesting' || state === 'recording' || listing)) reset('failed'); },
  });

  async function finish(gen: number, byLimit: boolean): Promise<RecordView> {
    if (gen !== generation || state !== 'recording' || !host) return view();
    cancelLimit?.(); cancelLimit = null;
    limit = byLimit; finalMs = Math.min(maxRecordMs, ports.now() - startedAt); state = 'sending'; moved();
    let end: Awaited<ReturnType<RecordHost['stop']>>;
    try { end = await host.stop(); } catch { if (gen === generation) reset('failed'); return view(); }
    if (!same(gen)) { end.config.fill(0); return view(); }
    release();
    if (chatKind(chatRef) !== 'direct') { end.config.fill(0); return reset('failed'); }
    let audio: Buffer;
    try { audio = muxM4a({ config: end.config, sampleRate: end.sampleRate, channels: end.channels, frames }); finalMs = durationMs(frames.length, end.sampleRate); }
    catch { return reset('failed'); } finally { wipe(); end.config.fill(0); }
    let slot: Readonly<{ state: string; ref: string }>;
    try { slot = ports.stage(audio, finalMs); } catch { slot = { state: 'failed', ref: '' }; } finally { audio.fill(0); }
    if (slot.state !== 'open' || !ref(slot.ref)) return reset('failed');
    staged = slot.ref;
    return deliver(gen);
  }
  async function deliver(gen: number): Promise<RecordView> {
    const slot = staged, chat = chatRef;
    state = 'sending'; sending = slot; moved();
    let r: Readonly<{ state: string; messageRef: string }>;
    try { r = await ports.send(slot, chat); } catch { r = { state: 'failed', messageRef: '' }; } finally { sending = ''; }
    if (gen !== generation) {
      // Protected, cancelled or reset meanwhile: a failed upload's slot is dropped now (a sent one is already gone).
      if (r.state === 'failed') { try { ports.discard(slot); } catch { /* already gone */ } }
      return view();
    }
    if (r.state === 'failed') { state = 'unsent'; moved(); return view(); }
    staged = '';
    if (!accepted.includes(r.state)) { try { ports.discard(slot); } catch { /* already gone */ } }
    state = accepted.includes(r.state) ? 'sent' : r.state === 'unsupported' ? 'unsupported' : 'failed'; chatRef = ''; moved();
    return view();
  }

  return Object.freeze({
    start(chat: string): Promise<RecordView> {
      if (!ref(chat)) return Promise.reject(refused());
      if (!allowed()) return Promise.resolve(reset('protected'));
      const kind = chatKind(chat);
      if (kind === null) return Promise.reject(refused());
      if (busy()) return Promise.resolve(view());
      reset(kind === 'direct' ? 'requesting' : 'unsupported');
      if (kind !== 'direct') return Promise.resolve(view());
      chatRef = chat;
      const gen = generation;
      return track((async () => {
        let granted = false;
        try { granted = await ports.access() === true; } catch { granted = false; }
        if (!same(gen)) return view();
        if (!granted) return reset('denied');
        let h: RecordHost;
        try { h = ports.host(events(gen)); } catch { return reset('failed'); }
        host = h;
        let outcome: RecordStart;
        try { outcome = await h.start(selected); } catch { outcome = { state: 'failed' }; }
        if (!same(gen)) return view();
        if (outcome.state !== 'recording') return reset(outcome.state);
        if (!Number.isSafeInteger(outcome.sampleRate) || outcome.sampleRate < 8000 || outcome.sampleRate > 48000) return reset('failed');
        maxCount = Math.floor(600 * outcome.sampleRate / samplesPerFrame);
        state = 'recording'; startedAt = ports.now(); limit = false;
        cancelLimit = ports.timer(() => { void track(finish(gen, true)); }, maxRecordMs);
        moved();
        return view();
      })());
    },
    stop: (): Promise<RecordView> => (state === 'recording' ? track(finish(generation, false)) : Promise.resolve(view())),
    /** Send again: only the staged note whose upload failed (`unsent`), to the same chat, re-derived now. */
    send(): Promise<RecordView> {
      if (state !== 'unsent' || staged === '') return Promise.resolve(view());
      if (!allowed()) return Promise.resolve(reset('protected'));
      if (chatKind(chatRef) !== 'direct') return Promise.resolve(reset('failed'));
      return track(deliver(generation));
    },
    /** Discards the capture or the unsent note. An upload already in flight finishes (its result is shown). */
    cancel: (): Promise<RecordView> => Promise.resolve(state === 'sending' ? view() : reset('idle')),
    protect: () => { const active = busy() || host !== null || staged !== '' || frames.length > 0 || state === 'unsent'; reset(active || state === 'protected' ? 'protected' : 'idle'); },
    /** Lists the microphones (labels need the listing host's permission check); a refused or failed listing keeps the last list. */
    list(): Promise<RecordView> {
      if (busy() || listing) return Promise.resolve(view());
      if (!allowed()) return Promise.resolve(reset('protected'));
      let h: RecordHost;
      try { h = ports.host({ frame: (b) => b.fill(0), lost: () => undefined, failed: () => undefined }); } catch { return Promise.resolve(view()); }
      listing = true;
      const gen = generation;
      return track((async () => {
        let found: readonly RecordDevice[] | null = null;
        try { found = await h.list(); } catch { found = null; } finally { listing = false; try { h.dispose(); } catch { /* fail closed */ } }
        if (gen !== generation || found === null) return view();
        devices = found.map((d, i) => {
          const known = refs.get(d.deviceId) ?? ports.random(16).toString('hex');
          refs.set(d.deviceId, known);
          return { ref: known, deviceId: d.deviceId, label: d.label === '' ? `Microphone ${i + 1}` : d.label };
        });
        moved();
        return view();
      })());
    },
    device(index: number): DeviceView {
      if (!Number.isSafeInteger(index) || index < 0) throw refused();
      const d = devices[index];
      return Object.freeze({ schemaVersion: 1 as const, found: d !== undefined, ref: d?.ref ?? '', label: d?.label ?? '', selected: d !== undefined && d.deviceId === selected });
    },
    /** The microphone the NEXT recording uses ('' = the system default). Refused while one is in progress: never switched mid-note. */
    choose(deviceRef: string): RecordView {
      if (deviceRef !== '' && !ref(deviceRef)) throw refused();
      const d = deviceRef === '' ? null : devices.find((x) => x.ref === deviceRef);
      if (d === undefined || busy()) throw refused();
      selected = d?.deviceId ?? ''; moved();
      return view();
    },
    /** Only while a start is pending (request) or a capture / listing host is live (check): the capture session's permission gate. */
    permits: (kind: 'request' | 'check') => allowed() && (kind === 'request' ? state === 'requesting' && host !== null : listing || ((state === 'requesting' || state === 'recording') && host !== null)),
    status(after: number): Promise<RecordView> {
      if (!Number.isSafeInteger(after) || after < -1) return Promise.reject(refused());
      if (after !== revision) return Promise.resolve(view());
      if (waiting) return waiting;
      waiting = new Promise<RecordView>((resolve) => {
        const done = () => { cancel(); if (waiter === done) { waiter = null; waiting = null; } resolve(view()); };
        const cancel = ports.timer(done, 1000); waiter = done;
      });
      return waiting;
    },
    settled: async () => { while (owned.size) await Promise.allSettled([...owned]); },
  });
}
export type VoiceRecorder = ReturnType<typeof createVoiceRecorder>;

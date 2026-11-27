import type { VoiceFile } from './attachments.js';

/** One isolated decoder/output instance, never shared with the conversation renderer. Units are milliseconds. */
export interface VoiceOutput {
  load(bytes: Uint8Array): Promise<{ duration: number }>;
  play(position: number, rate: number): Promise<{ position: number }>;
  pause(): Promise<{ position: number }>;
  speed(rate: number): Promise<{ position: number }>;
  /** Must mute synchronously, invalidate pending replies and dispose the host. */
  stop(): void;
}
export type VoiceState = 'idle' | 'loading' | 'playing' | 'paused' | 'transport' | 'decrypt' | 'decode' | 'failed' | 'protected';
export type VoiceView = Readonly<{ schemaVersion: number; state: VoiceState; messageRef: string; position: number; duration: number; rate: number; revision: number }>;
export interface VoicePorts {
  allowed(): boolean;
  /** Re-derive the listed, unblocked chat and live, non-view-once received message on EVERY call. */
  target(chatRef: string, messageRef: string): { expiresAt: number | null } | null;
  open(messageRef: string, signal: AbortSignal): Promise<VoiceFile>;
  output(ended: () => void, failed: () => void): VoiceOutput;
  now(): number;
  wallNow(): number;
  timer(fn: () => void, ms: number): () => void;
}
export const voiceRates = Object.freeze([1, 1.5, 2]);
const ref = (s: string) => /^[0-9a-f]{32}$/.test(s);
const refused = () => new Error('voice refused');
// Node turns a longer delay into 1 ms. A four-week message must wait in bounded steps instead.
const maxTimerDelay = 2_147_483_647;

export function createVoicePlayback(ports: VoicePorts) {
  let generation = 0, revision = 0, state: VoiceState = 'idle', messageRef = '', chatRef = '', duration = 0, rate = 1, position = 0, anchor = 0;
  let output: VoiceOutput | null = null, abort: AbortController | null = null, plain: Buffer | null = null, cancelExpiry: (() => void) | null = null;
  let waiter: (() => void) | null = null, waiting: Promise<VoiceView> | null = null, controlling = false;
  const owned = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>) => { owned.add(p); void p.finally(() => owned.delete(p)).catch(() => undefined); return p; };
  const moved = () => { revision++; waiter?.(); };
  const currentPosition = () => Math.min(duration, Math.max(0, position + (state === 'playing' ? (ports.now() - anchor) * rate : 0)));
  const view = (): VoiceView => Object.freeze({ schemaVersion: 1, state, messageRef, position: Math.round(currentPosition()), duration: Math.round(duration), rate, revision });
  const stop = (next: VoiceState = 'idle') => {
    generation++; abort?.abort(); abort = null; plain?.fill(0); plain = null;
    // No await before mute/disposal. A late fetch, decode, output ack or ended callback belongs to the old generation.
    const previous = output; output = null;
    try { previous?.stop(); } catch { /* Disposal is fail-closed; never surface process details. */ }
    cancelExpiry?.(); cancelExpiry = null;
    state = next; messageRef = ''; chatRef = ''; duration = 0; position = 0; rate = 1; controlling = false; moved();
    return view();
  };
  const allowed = () => { try { return ports.allowed() === true; } catch { return false; } };
  const authorized = () => { try { return allowed() && chatRef !== '' && ports.target(chatRef, messageRef) !== null; } catch { return false; } };
  const failure = (next: VoiceState) => {
    const chat = chatRef, message = messageRef;
    stop(next); chatRef = chat; messageRef = message; moved(); return view();
  };
  const revalidate = () => { if (messageRef !== '' && !authorized()) stop(allowed() ? 'idle' : 'protected'); };
  // History writes signal every receive, receipt, edit and import batch. Calls made in the same synchronous turn coalesce
  // here into one re-derivation, still before the writer's continuation runs. A burst of SERIALIZED writes costs one history
  // read because search.ts serial() signals changed once per queue drain, not once per write (MSGR-11.186-DESKTOP).
  let recheck = false;
  const revalidateSoon = () => {
    if (recheck || messageRef === '') return;
    recheck = true;
    queueMicrotask(() => { recheck = false; revalidate(); });
  };
  const same = (gen: number) => { if (gen !== generation) return false; revalidate(); return gen === generation; };
  const control = (action: (o: VoiceOutput) => Promise<{ position: number }>, next: 'playing' | 'paused', nextRate = rate) => track((async () => {
    revalidate();
    if (!authorized() || !output || controlling || !['playing', 'paused'].includes(state)) throw refused();
    controlling = true;
    const gen = generation;
    try {
      const r = await action(output);
      if (!same(gen)) return view();
      if (!Number.isFinite(r.position) || r.position < 0 || r.position > duration) throw refused();
      position = r.position; anchor = ports.now(); rate = nextRate; state = next; moved();
    } catch { if (same(gen)) failure('failed'); } finally { if (gen === generation) controlling = false; }
    return view();
  })());
  const play = (chat: string, message: string): Promise<VoiceView> => {
    if (!ref(chat) || !ref(message)) return Promise.reject(refused());
    if (!allowed()) { stop('protected'); return Promise.resolve(view()); }
    const target = ports.target(chat, message);
    if (!target) return Promise.reject(refused());
    if (chatRef === chat && messageRef === message && state === 'paused') return control((o) => o.play(position, rate), 'playing');
    if (chatRef === chat && messageRef === message && ['playing', 'loading'].includes(state)) return Promise.resolve(view());
    stop(); chatRef = chat; messageRef = message; state = 'loading'; abort = new AbortController(); moved();
    const gen = generation, signal = abort.signal;
    if (target.expiresAt !== null) {
      const deadline = target.expiresAt;
      const expire = () => {
        if (gen !== generation) return;
        const remaining = deadline - ports.wallNow();
        if (remaining <= 0) { stop(); return; }
        cancelExpiry = ports.timer(expire, Math.min(remaining, maxTimerDelay));
      };
      expire();
    }
    return track((async () => {
      if (!same(gen)) return view();
      try {
        const opened = await ports.open(message, signal);
        if (opened.state !== 'ready') { if (same(gen)) { state = opened.state === 'none' ? 'failed' : opened.state; moved(); } return view(); }
        if (!same(gen)) { opened.bytes.fill(0); return view(); }
        plain = opened.bytes;
        const host = ports.output(() => { if (gen === generation) stop(); }, () => { if (gen === generation) failure('failed'); });
        if (!same(gen)) { host.stop(); opened.bytes.fill(0); return view(); }
        output = host;
        let decoded: { duration: number };
        try { decoded = await host.load(plain); } finally { opened.bytes.fill(0); if (plain === opened.bytes) plain = null; }
        if (!same(gen)) return view();
        if (!Number.isFinite(decoded.duration) || decoded.duration <= 0 || decoded.duration > 600_000) throw refused();
        duration = decoded.duration;
        const started = await host.play(0, rate);
        if (!same(gen)) return view();
        if (!Number.isFinite(started.position) || started.position < 0 || started.position > duration) throw refused();
        position = started.position; anchor = ports.now(); state = 'playing'; moved(); return view();
      } catch (error) {
        if (same(gen)) { const decode = error instanceof Error && error.message === 'voice decode'; failure(decode ? 'decode' : 'failed'); }
        return view();
      }
    })());
  };
  return Object.freeze({
    play,
    pause: (message: string) => { if (!ref(message) || message !== messageRef) return Promise.reject(refused()); return control((o) => o.pause(), 'paused'); },
    setSpeed: (message: string, speed: number) => {
      if (!ref(message) || message !== messageRef || !voiceRates.includes(speed)) return Promise.reject(refused());
      return control((o) => o.speed(speed), state === 'playing' ? 'playing' : 'paused', speed);
    },
    stop: () => stop(),
    protect: () => stop('protected'),
    revalidate,
    revalidateSoon,
    status: (after: number): Promise<VoiceView> => {
      if (!Number.isSafeInteger(after) || after < -1) return Promise.reject(refused());
      revalidate();
      if (after !== revision) return Promise.resolve(view());
      // Concurrent callers share the same bounded wait. Replacing a waiter would answer it with an unchanged revision,
      // letting two status loops continuously wake each other without waiting for state or the deadline.
      if (waiting) return waiting;
      waiting = new Promise<VoiceView>((resolve) => {
        const done = () => { cancel(); if (waiter === done) { waiter = null; waiting = null; } resolve(view()); };
        const cancel = ports.timer(done, 1000); waiter = done;
      });
      return waiting;
    },
    settled: async () => { while (owned.size) await Promise.allSettled([...owned]); },
  });
}
export type VoicePlayback = ReturnType<typeof createVoicePlayback>;

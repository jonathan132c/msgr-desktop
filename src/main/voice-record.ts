import { randomBytes } from 'node:crypto';
import { muxVoice, voiceLimitMs, voiceMaxEncodedBytes, voiceMaxFrameBytes, voiceMaxFrames } from './voice-mux.js';

export const recordStates = ['idle', 'requesting', 'recording', 'sending', 'sent', 'unsent', 'denied', 'device', 'failed', 'unsupported', 'protected'] as const;
type State = typeof recordStates[number];
export type CaptureFailure = 'denied' | 'device' | 'unsupported' | 'failed';
export type RecordView = Readonly<{ schemaVersion: number; state: State; elapsed: number; devices: number; device: number; limit: boolean; revision: number }>;
export type RecordDevice = Readonly<{ schemaVersion: number; found: boolean; ref: string; label: string; selected: boolean }>;
export type RecordList = RecordView & Readonly<{ refreshed: boolean; entries: readonly RecordDevice[] }>;
export type Microphone = Readonly<{ id: string; label: string }>;
export interface Capture {
  finish(): Promise<void>;
  dispose(): void;
}
export interface CaptureEvents {
  ready(): void;
  frame(index: number, bytes: Uint8Array): void;
  devices(devices: readonly Microphone[]): void;
  failed(state: CaptureFailure): void;
}
export interface RecordPorts {
  allowed(): boolean;
  eligible(chat: string): boolean;
  list(devices: (devices: readonly Microphone[]) => void, signal: AbortSignal): Promise<void>;
  capture(deviceId: string, events: CaptureEvents): Capture;
  stage(bytes: Buffer, duration: number): {
    send(chat: string, signal: AbortSignal, eligible: () => boolean, commit: () => boolean): Promise<'sent' | 'unsent' | 'failed'>;
    discard(): void;
  };
  now(): number;
  timer(fn: () => void, ms: number): () => void;
}
type Note = {
  chat: string;
  abort: AbortController;
  frames: Buffer[];
  size: number;
  host?: Capture;
  timer?: () => void;
  staged?: ReturnType<RecordPorts['stage']>;
};

export function createVoiceRecorder(ports: RecordPorts) {
  let state: State = 'idle', revision = 0, elapsed = 0, anchor = 0, limit = false;
  let note: Note | null = null, listing: AbortController | null = null, selected = '';
  let devices: ReadonlyArray<Microphone & { ref: string }> = [];
  const refs = new Map<string, string>();
  let waiter: (() => void) | null = null, waiting: Promise<RecordView> | null = null;
  const moved = () => { revision++; waiter?.(); };
  const elapsedNow = () => state === 'recording' ? Math.max(0, Math.min(voiceLimitMs, Math.floor(ports.now() - anchor))) : elapsed;
  const view = (): RecordView => {
    const index = devices.findIndex((device) => device.ref === selected);
    return Object.freeze({ schemaVersion: 1, state, elapsed: elapsedNow(), devices: devices.length,
      device: selected && index === -1 ? -2 : index, limit, revision });
  };
  const device = (index: number): RecordDevice => {
    const entry = devices[index];
    return Object.freeze({ schemaVersion: 1, found: !!entry, ref: entry?.ref ?? '', label: entry?.label ?? '', selected: !!entry && entry.ref === selected });
  };
  const updateDevices = (inputs: readonly Microphone[]) => {
    const next = new Map<string, Microphone & { ref: string }>();
    for (const { id, label } of inputs) {
      if (!id || id === 'default' || id === 'communications') continue;
      const ref = refs.get(id) ?? randomBytes(16).toString('hex');
      next.set(id, { id, label: label.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 96), ref });
    }
    // Keep the selected ref if the device disappears. Start then fails without falling back.
    for (const [id, ref] of refs) if (!next.has(id) && ref !== selected) refs.delete(id);
    for (const input of next.values()) refs.set(input.id, input.ref);
    devices = [...next.values()];
    moved();
  };
  const allowed = () => { try { return ports.allowed(); } catch { return false; } };
  const eligible = (chat: string) => { try { return allowed() && ports.eligible(chat); } catch { return false; } };
  const clearFrames = (current: Note) => { for (const frame of current.frames) frame.fill(0); current.frames.length = 0; current.size = 0; };
  const reset = (next: State) => {
    const previous = note; note = null;
    previous?.abort.abort(); previous?.timer?.();
    try { previous?.host?.dispose(); } catch { /* The host is retired before disposing. */ }
    previous?.staged?.discard();
    if (previous) clearFrames(previous);
    state = next; elapsed = 0; limit = false; moved();
    return view();
  };
  const protect = () => { listing?.abort(); listing = null; reset('protected'); };
  const revalidate = () => {
    if (!allowed()) { if (state !== 'protected') protect(); }
    else if (note && !eligible(note.chat)) reset('idle');
    else if (state === 'protected') { state = 'idle'; moved(); }
  };
  const current = (expected: Note) => { revalidate(); return note === expected; };
  const send = async (expected: Note) => {
    if (!expected.staged || !current(expected)) return;
    state = 'sending'; moved();
    let result: 'sent' | 'unsent' | 'failed';
    try {
      result = await expected.staged.send(expected.chat, expected.abort.signal, () => current(expected), () => {
        if (!current(expected)) return false;
        expected.staged?.discard(); delete expected.staged; note = null;
        state = 'sent'; moved();
        return true;
      });
    }
    catch { result = 'failed'; }
    if (!current(expected)) return;
    if (result !== 'unsent') { expected.staged.discard(); delete expected.staged; note = null; }
    state = result; moved();
  };
  const finish = async (expected: Note, atLimit: boolean) => {
    if (!current(expected) || state !== 'recording') return;
    elapsed = atLimit ? voiceLimitMs : elapsedNow(); limit = atLimit;
    expected.timer?.(); delete expected.timer;
    state = 'sending'; moved();
    try {
      await expected.host?.finish();
      if (!current(expected)) return;
      expected.host?.dispose(); delete expected.host;
      const file = muxVoice(expected.frames);
      clearFrames(expected);
      try { expected.staged = ports.stage(file.bytes, file.duration); } finally { file.bytes.fill(0); }
      await send(expected);
    } catch { if (current(expected)) reset('failed'); }
  };

  return Object.freeze({
    status: (seen: number) => {
      revalidate();
      if (seen !== revision) return Promise.resolve(view());
      if (waiting) return waiting;
      waiting = new Promise<RecordView>((resolve) => {
        const cancel = ports.timer(() => waiter?.(), 1000);
        waiter = () => { cancel(); waiter = null; waiting = null; resolve(view()); };
      });
      return waiting;
    },
    list: async (): Promise<RecordList> => {
      revalidate();
      const unavailable = () => ({ ...view(), refreshed: false, entries: [] });
      if (!allowed() || note || listing) return unavailable();
      const request = new AbortController(); listing = request;
      let refreshed = false;
      try {
        await ports.list((inputs) => {
          if (!request.signal.aborted && allowed()) { updateDevices(inputs); refreshed = true; }
        }, request.signal);
      } catch { refreshed = false; }
      finally { if (listing === request) listing = null; }
      if (request.signal.aborted || !allowed()) return unavailable();
      if (!refreshed) { updateDevices([]); return unavailable(); }
      return { ...view(), refreshed, entries: devices.map((_, i) => device(i)) };
    },
    device: (index: number) => { revalidate(); return allowed() ? device(index) : device(-1); },
    choose: (ref: string) => {
      revalidate();
      if (allowed() && !note && (ref === '' || devices.some((entry) => entry.ref === ref))) {
        selected = ref;
        if (state === 'device') return reset('idle');
        moved();
      }
      return view();
    },
    start: (chat: string) => {
      revalidate();
      if (note || !allowed()) return view();
      if (!eligible(chat)) return reset('unsupported');
      const input = devices.find((device) => device.ref === selected);
      if (selected && !input) return reset('device');
      listing?.abort(); listing = null;
      const expected: Note = { chat, abort: new AbortController(), frames: [], size: 0 };
      note = expected; state = 'requesting'; elapsed = 0; limit = false; moved();
      try {
        const host = ports.capture(input?.id ?? '', {
          ready: () => {
            if (!current(expected) || state !== 'requesting') return;
            anchor = ports.now(); state = 'recording'; moved();
            expected.timer = ports.timer(() => { void finish(expected, true); }, voiceLimitMs);
          },
          frame: (index, bytes) => {
            if (note !== expected || (state !== 'recording' && state !== 'sending')) { bytes.fill(0); return; }
            if (index !== expected.frames.length || index >= voiceMaxFrames || bytes.length === 0 ||
                bytes.length > voiceMaxFrameBytes || expected.size + bytes.length > voiceMaxEncodedBytes) {
              bytes.fill(0); reset('failed'); return;
            }
            expected.frames.push(Buffer.from(bytes)); expected.size += bytes.length; bytes.fill(0);
          },
          devices: (inputs) => { if (current(expected)) updateDevices(inputs); },
          failed: (failure) => { if (current(expected)) reset(failure); },
        });
        if (note === expected) expected.host = host; else host.dispose();
      } catch { if (current(expected)) reset('failed'); }
      return view();
    },
    stop: async () => { if (note) await finish(note, false); return view(); },
    send: async () => { if (note && state === 'unsent') await send(note); return view(); },
    cancel: () => reset(allowed() ? 'idle' : 'protected'),
    protect,
    revalidate,
  });
}
export type VoiceRecorder = ReturnType<typeof createVoiceRecorder>;

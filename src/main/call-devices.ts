import { createHash, randomBytes } from 'node:crypto';
import type { ChatsStore } from './chats.js';

/**
 * The call devices (MSGR-15.14-DESKTOP), main process only: which microphone, speaker and camera a call uses, chosen in
 * Settings > Calls. Pure policy over injected ports (store / allowed / list / ask / acquire / timer), so every guarantee is
 * provable without Electron.
 *   - Listing. Nothing is listed, and no host is opened, for a kind until the user asks for it in context (allow(kind): the OS
 *     consent for the microphone and the camera), or a call needs its stored device (Binding). Each launch gives every device an opaque ref (randomBytes(16) hex); the raw
 *     device ID never leaves this process. Labels drop control characters and are cut to 96 characters; the 'default' and
 *     'communications' aliases are not devices. A listing host nobody reads for watcherIdleMs (Settings left, the page hidden:
 *     the renderer's poll stops) is closed and its kind is unasked again.
 *   - Preference. ONE sealed record, inbox/call-devices, msgr-call-devices/1, exactly {format, salt, microphone, speaker, camera}
 *     (keys in that order), each kind '' (System default) or 64 hex = sha256(salt || kind || label). Chromium's device IDs are not
 *     stable across launches in the in-memory capture partition, so the label's salted digest is kept, never an ID or a label. It
 *     is per computer: no sender, outbox or account-sync port exists here, so it is never synced; it goes with the store on
 *     unlink. An off-schema record fails closed and is never overwritten; writes are serialized. A stored preference whose device
 *     is absent is kept as it is, so plugging the same device back restores it.
 *   - Fallback (resolveSelection). A chosen device that is present is used exactly. When it is gone (or two devices share its
 *     label, which is unmatched too) the speaker falls back to the System default output; the microphone and the camera fall back
 *     to OFF (index -2): never another capture device, never the system default. Each comes with main's own notice.
 *   - Binding. forCall() resolves the selection once and hands it to ports.acquire; a device change during that call is the
 *     host's `device` failure, never a re-acquire (no mid-call switch). A kind whose stored preference names a device but is not
 *     listed now (a relaunch, a hide since) is enumerated once at that moment (the call is the context; the host is closed at
 *     its first answer), so the sealed choice reaches the call. Nothing logs.
 */
export const callKinds = Object.freeze(['microphone', 'speaker', 'camera'] as const);
export type CallKind = (typeof callKinds)[number];
export const callStates = Object.freeze(['unasked', 'ready', 'denied', 'unavailable', 'protected'] as const);
export type CallState = (typeof callStates)[number];
export type Device = Readonly<{ id: string; label: string }>;
export const callRecordNamespace = 'inbox', callRecordId = 'call-devices', callRecordFormat = 'msgr-call-devices/1';
export const maxCallDevices = 32, maxCallLabel = 96;
/** How long a call waits for the one-shot enumeration of a kind not listed now before that kind falls back. */
export const acquireListMs = 5000;
/** How long the listing hosts stay open with nobody reading the view (Settings left, the page hidden) before they are closed. */
export const watcherIdleMs = 5000;
export const isCallKind = (v: unknown): v is CallKind => typeof v === 'string' && (callKinds as readonly string[]).includes(v);
/** The Chromium device kind each call kind lists. */
export const mediaKind: Readonly<Record<CallKind, 'audioinput' | 'audiooutput' | 'videoinput'>> =
  Object.freeze({ microphone: 'audioinput', speaker: 'audiooutput', camera: 'videoinput' });

/** Main's closed copy: every notice the capability can carry. */
const plural = (kind: CallKind) => `${kind}s`;
const title = (kind: CallKind) => kind.charAt(0).toUpperCase() + kind.slice(1);
const off = (kind: CallKind) => kind === 'speaker' ? 'Calls use the System default speaker.' : `${title(kind)} is off until you choose one.`;
export const callCopy = Object.freeze({
  denied: (kind: CallKind) => `${title(kind)} access was denied. Allow it in your system settings, then choose a ${kind}.`,
  unavailable: (kind: CallKind) => `Could not list ${plural(kind)}.`,
  gone: (kind: CallKind) => `Your chosen ${kind} was unplugged. ${off(kind)}`,
  ambiguous: (kind: CallKind) => `Two ${plural(kind)} share the name you chose. ${off(kind)}`,
});
export const closedNotices: ReadonlySet<string> = new Set(['', ...callKinds.flatMap((kind) => Object.values(callCopy).map((copy) => copy(kind)))]);

export type Selection = Readonly<{ index: number; id: string | null; reason: '' | 'gone' | 'ambiguous' }>;
export type Entry = Device & Readonly<{ ref: string }>;
export const digestOf = (salt: string, kind: CallKind, label: string): string =>
  createHash('sha256').update(salt).update(kind).update(label).digest('hex');
export const cleanLabel = (label: string): string => label.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, maxCallLabel);

/**
 * The fallback policy, pure. `preference` is '' (System default) or a digest. index: -1 System default, -2 OFF (microphone,
 * camera), >= 0 the exact device. `id`: the raw device ID to request, '' the default output, null off.
 */
export function resolveSelection(kind: CallKind, preference: string, devices: readonly Device[], salt: string): Selection {
  if (preference === '') return Object.freeze({ index: -1, id: '', reason: '' });
  const hits = devices.flatMap((d, index) => digestOf(salt, kind, d.label) === preference ? [index] : []);
  const hit = hits[0], only = hit === undefined ? undefined : devices[hit];
  if (hits.length === 1 && hit !== undefined && only) return Object.freeze({ index: hit, id: only.id, reason: '' });
  const reason = hits.length === 0 ? 'gone' : 'ambiguous';
  return kind === 'speaker' ? Object.freeze({ index: -1, id: '', reason }) : Object.freeze({ index: -2, id: null, reason });
}

export type CallSelection = Readonly<{ microphone: string | null; speaker: string; camera: string | null }>;
export type ListEvents = { devices(devices: readonly Device[]): void; failed(reason: 'denied' | 'failed'): void };
export type AcquireEvents = { ready(): void; failed(state: 'denied' | 'device' | 'failed'): void };
/** `protect`, when present (a call's own acquirer), is what a hide / minimize / lock runs instead of dispose: the hold is kept. */
export interface Acquired { dispose(): void; protect?(): void }
export interface CallPorts {
  /** The open device store, or null (closed, wiping). */
  store(): ChatsStore | null;
  /** The window is shown, the screen unlocked and the computer linked (protection.revealAllowed()). */
  allowed(): boolean;
  /** Opens a watcher host for one kind: `devices` on the first answer and on every device change, until `signal` aborts. */
  list(kind: CallKind, events: ListEvents, signal: AbortSignal): void;
  /** The OS consent for the kind, asked in context. Speakers need none. */
  ask(kind: CallKind): Promise<boolean>;
  /** Acquires exactly the selected devices in the private host; media never reaches this process. */
  acquire(selection: CallSelection, events: AcquireEvents): Acquired;
  timer(fn: () => void, ms: number): () => void;
  /** MSGR-15.11-DESKTOP: the current call has its own OS window, whose own protection owns its camera (absent = false). */
  callOwned?(): boolean;
}
export type CallView = Readonly<{ schemaVersion: 1; microphoneState: CallState; speakerState: CallState; cameraState: CallState;
  microphones: number; speakers: number; cameras: number; microphone: number; speaker: number; camera: number; notice: string; revision: number }>;
export type CallDevice = Readonly<{ schemaVersion: 1; found: boolean; ref: string; label: string; selected: boolean }>;

type Record_ = Readonly<{ format: string; salt: string; microphone: string; speaker: string; camera: string }>;
const hex = (v: unknown, n: number): v is string => typeof v === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(v);
/** The stored record: undefined when absent, null when off-schema (exact keys, in order). */
function readRecord(store: ChatsStore): Record_ | undefined | null {
  const v = store.get(callRecordNamespace, callRecordId);
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (Object.keys(r).join() !== 'format,salt,microphone,speaker,camera' || r.format !== callRecordFormat || !hex(r.salt, 32)) return null;
  for (const kind of callKinds) if (r[kind] !== '' && !hex(r[kind], 64)) return null;
  return r as Record_;
}

export function createCallDevices(ports: CallPorts) {
  let revision = 0, queue: Promise<unknown> = Promise.resolve();
  const states: Record<CallKind, CallState> = { microphone: 'unasked', speaker: 'unasked', camera: 'unasked' };
  const lists: Record<CallKind, Entry[]> = { microphone: [], speaker: [], camera: [] };
  const watchers = new Map<CallKind, AbortController>(), asking = new Set<CallKind>();
  const refs = new Map<string, string>();
  let call: Acquired | null = null, waiter: (() => void) | null = null, waiting: Promise<CallView> | null = null;
  let starting = false, generation = 0;
  const oneShots = new Set<AbortController>();
  const moved = () => { revision++; waiter?.(); };
  const allowed = () => { try { return ports.allowed(); } catch { return false; } };
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  /** The stored record when readable; closed store, an absent record and an off-schema one read as no preference. */
  const stored = (): Record_ | undefined => { try { const s = ports.store(); return (s && readRecord(s)) || undefined; } catch { return undefined; } };
  // MSGR-11.257-DESKTOP nit 2: the record is read ONCE per resolve, and the selection is memoised per list array (set() replaces it on
  // every list change) for the salt and preference it was computed with, so reading every row costs one digest per device, not one
  // per device per row. Not keyed on `revision`: a store cleared and reopened moves none, but changes the preference.
  const resolved = new WeakMap<Entry[], { salt: string; preference: string; selection: Selection }>();
  const resolve = (kind: CallKind): Selection => {
    const record = stored(), list = lists[kind], preference = record?.[kind] ?? '', salt = record?.salt ?? '';
    const known = resolved.get(list);
    if (known && known.salt === salt && known.preference === preference) return known.selection;
    const selection = resolveSelection(kind, preference, list, salt);
    resolved.set(list, { salt, preference, selection });
    return selection;
  };
  const notice = (kind: CallKind): string => states[kind] === 'denied' ? callCopy.denied(kind)
    : states[kind] === 'unavailable' ? callCopy.unavailable(kind)
      : states[kind] === 'ready' ? ({ '': '', gone: callCopy.gone(kind), ambiguous: callCopy.ambiguous(kind) })[resolve(kind).reason] : '';
  /** The selected row: only a kind that is listed now has one (-1, System default, otherwise). */
  const index = (kind: CallKind): number => states[kind] === 'ready' ? resolve(kind).index : -1;
  const view = (): CallView => Object.freeze({ schemaVersion: 1, microphoneState: states.microphone, speakerState: states.speaker, cameraState: states.camera,
    microphones: lists.microphone.length, speakers: lists.speaker.length, cameras: lists.camera.length,
    microphone: index('microphone'), speaker: index('speaker'), camera: index('camera'),
    notice: callKinds.map(notice).find((text) => text !== '') ?? '', revision });
  const stop = (kind: CallKind) => { watchers.get(kind)?.abort(); watchers.delete(kind); };
  const set = (kind: CallKind, state: CallState, entries: Entry[] = []) => { states[kind] = state; lists[kind] = entries; moved(); };
  /** Every read of the view re-arms the idle close; with no reader for watcherIdleMs every listing host closes (the kind unasked). */
  let idle: (() => void) | null = null;
  const touch = () => {
    idle?.(); idle = null;
    if (watchers.size === 0) return;
    idle = ports.timer(() => { idle = null; for (const kind of [...watchers.keys()]) { stop(kind); set(kind, 'unasked'); } }, watcherIdleMs);
  };
  const protect = () => {
    generation++;
    idle?.(); idle = null;
    for (const request of [...oneShots]) request.abort();
    for (const kind of callKinds) { stop(kind); set(kind, 'protected'); }
    // MSGR-15.10-DESKTOP: a call's own acquirer with a `protect` hook stays registered for the whole call (its camera stops,
    // the call goes on), so every later hide, minimize or lock reaches it again; the call frees the devices itself on stop().
    const held = call;
    // MSGR-15.11-DESKTOP: a call that lives in its OWN window (`callOwned`) is not this window's: the workspace window's hide / minimize leaves
    // its camera on (the call window's own protection stops it on THAT window's hide / minimize / lock); unlink and quit end the call itself.
    if (held?.protect) { if (ports.callOwned?.() !== true) { try { held.protect(); } catch { /* the call's camera is stopped either way */ } } return; }
    call = null;
    try { held?.dispose(); } catch { /* The host is retired before disposing. */ }
  };
  const revalidate = () => {
    if (!allowed()) { if (callKinds.some((kind) => states[kind] !== 'protected')) protect(); }
    else for (const kind of callKinds) if (states[kind] === 'protected') set(kind, 'unasked');
  };
  /** The real devices of a host's answer: bounded, aliases dropped, labels cleaned. */
  const present = (inputs: readonly Device[]): Device[] => inputs.slice(0, maxCallDevices)
    .filter(({ id }) => id && id !== 'default' && id !== 'communications').map(({ id, label }) => ({ id, label: cleanLabel(label) }));
  const entries = (kind: CallKind, inputs: readonly Device[]): Entry[] => present(inputs).map(({ id, label }) => {
    const key = `${kind}:${id}`;
    let ref = refs.get(key);
    if (!ref) { ref = randomBytes(16).toString('hex'); refs.set(key, ref); }
    return Object.freeze({ id, label, ref });
  });
  /**
   * A call's one-shot enumeration of a kind that is not listed now (a relaunch, or a hide since): the host's first answer, then
   * closed at once; a failure, a protect or acquireListMs without an answer is no devices (the explicit fallback).
   */
  const enumerate = (kind: CallKind): Promise<readonly Device[]> => new Promise((settle) => {
    const request = new AbortController(); oneShots.add(request);
    let cancel = () => {};
    const done = (devices: readonly Device[]) => {
      if (!oneShots.delete(request)) return;
      cancel(); request.abort(); settle(devices);
    };
    request.signal.addEventListener('abort', () => done([]));
    cancel = ports.timer(() => done([]), acquireListMs);
    try { ports.list(kind, { devices: (inputs) => done(present(inputs)), failed: () => done([]) }, request.signal); } catch { done([]); }
  });
  /** Opens the kind's watcher and settles at its first answer (devices or a failure). */
  const watch = (kind: CallKind): Promise<void> => new Promise((settle) => {
    stop(kind);
    const request = new AbortController(); watchers.set(kind, request); touch();
    const live = () => watchers.get(kind) === request && !request.signal.aborted && allowed();
    try {
      ports.list(kind, {
        devices: (inputs) => { if (live()) { set(kind, 'ready', entries(kind, inputs)); settle(); } },
        failed: (reason) => { if (live()) { stop(kind); set(kind, reason === 'denied' ? 'denied' : 'unavailable'); } settle(); },
      }, request.signal);
    } catch { if (live()) { stop(kind); set(kind, 'unavailable'); } settle(); }
  });

  return Object.freeze({
    status: (seen: number): Promise<CallView> => {
      revalidate(); touch();
      if (seen !== revision) return Promise.resolve(view());
      if (waiting) return waiting;
      waiting = new Promise<CallView>((done) => {
        const cancel = ports.timer(() => waiter?.(), 1000);
        waiter = () => { cancel(); waiter = null; waiting = null; done(view()); };
      });
      return waiting;
    },
    device: (kind: CallKind, index: number): CallDevice => {
      revalidate(); touch();
      const entry = allowed() && states[kind] === 'ready' ? lists[kind][index] : undefined;
      return Object.freeze({ schemaVersion: 1, found: !!entry, ref: entry?.ref ?? '', label: entry?.label ?? '',
        selected: !!entry && resolve(kind).index === index });
    },
    /** The in-context ask: the OS consent (microphone, camera), then the kind's device list. */
    allow: async (kind: CallKind): Promise<CallState> => {
      revalidate();
      if (!allowed() || asking.has(kind)) return states[kind];
      asking.add(kind);
      let granted: boolean | null = false;
      // A consent that could not be asked is `unavailable`, never a denial the user did not give.
      try { granted = await ports.ask(kind); } catch { granted = null; } finally { asking.delete(kind); }
      if (!allowed()) return states[kind];
      if (granted === null) { stop(kind); set(kind, 'unavailable'); return 'unavailable'; }
      if (!granted) { stop(kind); set(kind, 'denied'); return 'denied'; }
      await watch(kind);
      return states[kind];
    },
    /** Persists the user's own choice ('' = System default). Never called but for a ref listed now; a label-less device is refused. */
    choose: (kind: CallKind, ref: string): Promise<CallView> => serial(async () => {
      revalidate();
      const entry = lists[kind].find((e) => e.ref === ref);
      const s = allowed() && states[kind] === 'ready' ? ports.store() : null;
      if (!s || (ref !== '' && (!entry || entry.label === ''))) return view();
      let previous: Record_ | undefined | null;
      try { previous = readRecord(s); } catch { return view(); }
      if (previous === null) return view();
      const salt = previous?.salt ?? randomBytes(16).toString('hex');
      const next = { format: callRecordFormat, salt, microphone: previous?.microphone ?? '', speaker: previous?.speaker ?? '', camera: previous?.camera ?? '' };
      next[kind] = entry ? digestOf(salt, kind, entry.label) : '';
      await s.put(callRecordNamespace, callRecordId, next);
      moved();
      return view();
    }),
    /**
     * The consumer seam for a call: resolves the selection once and acquires exactly it. A kind listed now resolves against its
     * list; a kind not listed now whose stored preference names a device (a relaunch, a hide since) is enumerated once by
     * enumerate() and resolved against that answer, so the sealed choice is honoured. With no stored record a kind is OFF
     * (microphone, camera) or the default output, listed or not; a stored '' is the System default, listed or not (the
     * record cannot tell an explicit System default from a kind left at it when another kind was chosen, and the picker shows
     * both as System default). A device that disappears afterwards is the host's `device` failure.
     */
    forCall: async (events: AcquireEvents, acquire?: CallPorts['acquire']): Promise<Acquired | null> => {
      revalidate();
      if (!allowed() || call || starting) return null;
      starting = true;
      const started = generation;
      let selection: CallSelection;
      try {
        // The policy reads the stored record only, never whether the kind is listed now: no record is OFF (microphone, camera) /
        // the default output; a stored '' is the System default; a stored device resolves against the list (or one enumeration).
        const pick = async (kind: CallKind): Promise<string | null> => {
          const record = stored(), preference = record?.[kind] ?? '';
          if (!record || states[kind] === 'denied') return kind === 'speaker' ? '' : null;
          if (preference === '' || states[kind] === 'ready') return resolveSelection(kind, preference, lists[kind], record.salt).id;
          return resolveSelection(kind, preference, await enumerate(kind), record.salt).id;
        };
        const [microphone, speaker, camera] = await Promise.all(callKinds.map(pick));
        selection = Object.freeze({ microphone: microphone ?? null, speaker: speaker ?? '', camera: camera ?? null });
      } finally { starting = false; }
      if (generation !== started || !allowed() || call) return null;
      let held: Acquired | null = null;
      const end = () => { if (call === held) call = null; };
      // MSGR-15.10-DESKTOP: a call hands its OWN acquirer (its media host takes exactly this selection); without one the
      // MSGR-15.14 acquiring host runs, unchanged.
      held = (acquire ?? ports.acquire)(selection, { ready: () => { if (call === held) events.ready(); },
        failed: (state) => { if (call === held) { end(); events.failed(state); } } });
      call = held;
      return Object.freeze({ dispose: () => { const h = held; end(); h?.dispose(); } });
    },
    /**
     * MSGR-15.10-DESKTOP (main only): the raw device ID of the entry listed NOW under an opaque ref, else null. An in-call camera
     * switch resolves its picker ref here; the ID never leaves this process and the stored choice is never written.
     */
    deviceId: (kind: CallKind, ref: string): string | null => (allowed() && states[kind] === 'ready' ? lists[kind].find((e) => e.ref === ref)?.id ?? null : null),
    /** The opaque ref of the device `id` listed NOW (so a call's own camera shows checked), '' when it is not listed. */
    refOf: (kind: CallKind, id: string): string => (allowed() && states[kind] === 'ready' ? lists[kind].find((e) => e.id === id)?.ref ?? '' : ''),
    protect,
    revalidate,
    settled: async () => { await queue.catch(() => undefined); },
  });
}
export type CallDevices = ReturnType<typeof createCallDevices>;

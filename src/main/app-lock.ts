import { authCapabilityOf, type Decision, type ReauthMethod, type ReauthResult } from './protection-capability.js';
import type { Reauth } from './reauth-native.js';
import { isIdlePreset, type AppLockRead, type AppLockSetting, type AppLockState } from './app-lock-state.js';

/**
 * The app lock (MSGR-16.2-DESKTOP): main process only, pure over structural ports (no electron import; app-lock-compose.ts hands it the OS).
 * The renderer holds NO authority here: it asks lock.status / lock.unlock / lock.now / lock.set, and the answer is main's.
 *   - armed(): the lock engages only while the setting is on AND the MSGR-12.2 policy says an unlock through this computer's method could
 *     be allowed (unlockPathDecision: an observed, certified authenticated-path row) AND the OS can show that prompt now. certifiedRecords()
 *     is EMPTY until MSGR-16.14-DESKTOP, so in production this is FALSE and the lock never engages: engaging it with no possible unlock would
 *     lock every user out for good. The dormancy is reported (status().availability), never hidden.
 *   - lock: Cmd/Ctrl+L (a before-input-event in the main process, so the renderer never sees the key), the idle clock (powerMonitor idle
 *     seconds, polled every min(15 s, N x 3 s), so a lock lands at most 5% of N late; a gap between ticks of N minutes also locks, the computer slept), launch, and the OS screen lock / suspend. Locking is
 *     SYNCHRONOUS: protect() (voice, recorder, call devices, story video, view-once) and the subscribers (media protection of every window)
 *     run before lockNow() returns, then the renderers are told by one fixed no-data signal.
 *   - unlock: ONE OS-owned prompt (Reauth.authenticate) bound to this lock's session nonce, accepted only when the MSGR-12.2 unlockDecision
 *     allows the result AND the SAME lock (generation) is still held. Cancel, failure, an unavailable service, a stale or replayed result, a
 *     storage answer and a simulated one all stay locked with a closed reason word. The renderer supplies no part of the result.
 *   - setSettings(): refused while locked; turning the lock OFF, or lengthening N while it is on, needs its own fresh successful OS evaluation
 *     (`unconfirmed` otherwise); turning it on or shortening N needs none.
 *   - gate(): the ONE enforcement point renderer IPC cannot bypass. Every handler except lock.status / lock.unlock / lock.now refuses
 *     (`capability refused`, as dispatchCapability treats a throw) while locked, before and after the handler runs.
 * Nothing here logs; no password, nonce or timestamp leaves this module except through the closed answers below.
 */
export const lockOpenChannels = Object.freeze(['lock.status', 'lock.unlock', 'lock.now'] as const);
export const idlePollMs = 15_000;
/** The idle poll's period for N minutes (MSGR-11.288-DESKTOP): at most 5% of N (3 s x N), never above the 15 s ceiling, so a lock lands at most one poll after N. */
export const idlePollFor = (minutes: number): number => Math.min(idlePollMs, minutes * 3_000);
export type LockReason = 'idle' | 'manual' | 'launch' | 'system' | 'none';
export const unlockReasons = Object.freeze(['cancelled', 'failed', 'unavailable', 'stale', 'simulated', 'not-authentication', 'uncertified', 'host-mismatch', 'unknown'] as const);
export type UnlockReason = (typeof unlockReasons)[number];
export type Availability = 'ready' | 'uncertified' | 'unavailable' | 'unsupported';
export interface UnlockAnswer { readonly state: 'locked' | 'unlocked'; readonly reason: UnlockReason | 'none' }
export type SetState = 'saved' | 'unchanged' | 'refused' | 'unconfirmed' | 'unavailable';
export interface LockStatus { readonly locked: boolean; readonly armed: boolean; readonly enabled: boolean; readonly idleMinutes: number; readonly availability: Availability; readonly reason: LockReason; readonly revision: number }

export interface AppLockPorts {
  state: Pick<AppLockState, 'read' | 'save'>;
  reauth: Pick<Reauth, 'authenticate' | 'capabilities'>;
  decide: { path(): Decision; unlock(result: ReauthResult, sessionNonce: string, now: number): Decision };
  method: ReauthMethod;
  clock: { now(): number; monotonic(): number };
  idleSeconds(): number;
  /** A repeating timer (the idle poll); returns its cancel. */
  timer(fn: () => void, ms: number): () => void;
  nonce(): string;
  /** Whether this computer holds anything to protect now (main.ts: linked with an open store). Only the launch lock ignores it (the store opens after launch). */
  content(): boolean;
  /** Synchronous protection: stops voice, the recorder, call devices, story video and view-once. */
  protect(): void;
  /** Tells every window's renderer, with no data, that the lock state moved. */
  signal(locked: boolean): void;
}
export interface AppLock {
  start(): void;
  stop(): void;
  locked(): boolean;
  armed(): boolean;
  status(): LockStatus;
  /** Engages the lock now (only while armed). True when it is locked afterwards. */
  lockNow(reason: Exclude<LockReason, 'none'>): boolean;
  unlock(): Promise<UnlockAnswer>;
  setSettings(setting: AppLockSetting): Promise<SetState>;
  subscribe(listener: (locked: boolean) => void): () => void;
  /** The store was wiped (unlink, revocation, idle expiry): nothing is left to cover, so a held lock is released without a prompt. Main-process only, never an IPC channel. */
  wiped(): void;
  /** One idle poll (the timer's body; exported for the probe and the tests). */
  tick(): void;
  gate<T extends object>(handlers: T): Readonly<T>;
  settled(): Promise<void>;
}

/** The part of a keydown the shortcut reads (Electron's before-input-event Input). */
export interface LockInput { type?: string; key?: string; code?: string; meta?: boolean; control?: boolean; alt?: boolean; shift?: boolean; isComposing?: boolean }
/** Cmd+L on macOS, Ctrl+L elsewhere; no other modifier, a key DOWN only, never during an IME composition (MSGR-13.9-DESKTOP). */
export function isLockShortcut(input: LockInput | null | undefined, platform: string): boolean {
  if (!input || input.type !== 'keyDown' || input.isComposing === true) return false;
  if (!(input.key === 'l' || input.key === 'L' || input.code === 'KeyL')) return false;
  const mac = platform === 'darwin';
  return (mac ? input.meta === true && input.control !== true : input.control === true && input.meta !== true) && input.alt !== true && input.shift !== true;
}
/** The part of a window's webContents the shortcut binds to. */
export interface ShortcutWindow { webContents: { on(event: 'before-input-event', listener: (event: { preventDefault(): void }, input: LockInput) => void): unknown } }
/** Binds Cmd/Ctrl+L in the MAIN process, before the renderer sees the key. A destroyed or odd window binds nothing and throws nothing. */
export function bindLockShortcut(win: ShortcutWindow | null | undefined, lock: Pick<AppLock, 'lockNow'>, platform: string): void {
  try {
    // The key is consumed only when the lock really engaged: an unarmed lock never swallows Ctrl+L from a page that might use it.
    win?.webContents.on('before-input-event', (event, input) => { if (isLockShortcut(input, platform) && lock.lockNow('manual')) event.preventDefault(); });
  } catch { /* a window that cannot take a listener has no shortcut */ }
}

const mapped = (reason: string): UnlockReason => {
  if ((unlockReasons as readonly string[]).includes(reason)) return reason as UnlockReason;
  return reason === 'unobserved' || reason === 'unprotected' ? 'uncertified' : reason === 'unsupported' ? 'unavailable' : 'unknown';
};

export function createAppLock(ports: AppLockPorts): AppLock {
  let isLocked = false, reason: LockReason = 'none', nonce = '', generation = 0, revision = 0, tickGeneration = 0, lastTick = 0, unlockedAt = 0;
  let cancelTimer: (() => void) | null = null, inflight: Promise<UnlockAnswer> | null = null, started = false, pinned = -1;
  let chain: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(locked: boolean) => void>();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = chain.then(work); chain = next.catch(() => undefined); return next; };
  const read = (): AppLockRead => ports.state.read();
  const capabilityOf = () => { try { return authCapabilityOf(ports.method); } catch { return null; } };
  const serviceReady = (): boolean => {
    const capability = capabilityOf();
    try { return capability !== null && ports.reauth.capabilities().some((c) => c.capability === capability && c.available === true); } catch { return false; }
  };
  const pathAllowed = (): boolean => { try { return ports.decide.path().allow === true; } catch { return false; } };
  const armed = (): boolean => read().enabled && pathAllowed() && serviceReady();
  const availability = (): Availability => {
    let decision: Decision | null = null;
    try { decision = ports.decide.path(); } catch { /* doubt reads as uncertified */ }
    if (decision === null || !decision.allow) return decision !== null && decision.reason === 'unsupported' ? 'unsupported' : 'uncertified';
    return serviceReady() ? 'ready' : 'unavailable';
  };
  const notify = (value: boolean) => { for (const l of [...listeners]) { try { l(value); } catch { /* a failing subscriber never keeps the lock off */ } } };
  const engage = (why: Exclude<LockReason, 'none'>): void => {
    isLocked = true; reason = why; nonce = ports.nonce(); generation++; revision++;
    try { ports.protect(); } catch { /* protection of one feature never keeps the lock off */ }
    notify(true);
    try { ports.signal(true); } catch { /* a destroyed window has nothing to cover */ }
  };
  const release = (): void => {
    isLocked = false; reason = 'none'; nonce = ''; revision++; unlockedAt = ports.clock.monotonic();
    notify(false);
    try { ports.signal(false); } catch { /* a destroyed window has nothing to refresh */ }
  };
  const lockNow = (why: Exclude<LockReason, 'none'>): boolean => {
    if (isLocked) return true;
    if (!armed()) return false;
    let content = true;
    try { content = ports.content() === true; } catch { content = false; }
    if (!content && why !== 'launch') return false; // an unlinked computer holds nothing to cover (the link screen is not content)
    engage(why);
    return true;
  };
  const tick = (): void => {
    reconcile();
    const monotonic = ports.clock.monotonic(), gap = monotonic - lastTick;
    lastTick = monotonic;
    if (isLocked) return;
    const setting = read(), limit = setting.idleMinutes * 60;
    if (!setting.enabled) return;
    let idle = 0;
    // The OS idle time never counts from before this computer was last unlocked (a prompt's own touch may not reset it).
    try { idle = Math.min(ports.idleSeconds(), (monotonic - unlockedAt) / 1000); } catch { idle = 0; }
    if ((Number.isFinite(idle) && idle >= limit) || gap >= limit * 1000) lockNow('idle');
  };
  /** A lock whose record now reads disabled is released; an unarmed-but-enabled lock stays (the record, not the OS, decides). A lock that engaged
   *  while the switch-off record was being written (pinned) is kept until an OS unlock: the write never releases a lock that came after it. */
  function reconcile(): void { if (isLocked && generation !== pinned && !read().enabled) release(); }
  const arm = (): void => {
    cancelTimer?.();
    const generationNow = ++tickGeneration;
    lastTick = unlockedAt = ports.clock.monotonic();
    cancelTimer = ports.timer(() => { if (generationNow === tickGeneration) tick(); }, idlePollFor(read().idleMinutes));
  };
  const run = async (): Promise<UnlockAnswer> => {
    const own = nonce, mine = generation;
    let result: ReauthResult;
    try { result = await ports.reauth.authenticate('unlock Messenger', own, ports.method); } catch { return { state: 'locked', reason: 'failed' }; }
    let decision: Decision;
    try { decision = ports.decide.unlock(result, own, ports.clock.now()); } catch { return { state: 'locked', reason: 'unknown' }; }
    if (!decision.allow) return { state: 'locked', reason: mapped(decision.reason) };
    if (!isLocked || generation !== mine) return isLocked ? { state: 'locked', reason: 'stale' } : { state: 'unlocked', reason: 'none' };
    release();
    return { state: 'unlocked', reason: 'none' };
  };
  return Object.freeze({
    start: () => { if (started) return; started = true; arm(); lockNow('launch'); },
    stop: () => { cancelTimer?.(); cancelTimer = null; tickGeneration++; started = false; },
    locked: () => isLocked,
    armed,
    status: (): LockStatus => { reconcile(); const s = read(); return Object.freeze({ locked: isLocked, armed: armed(), enabled: s.enabled, idleMinutes: s.idleMinutes, availability: availability(), reason, revision }); },
    lockNow,
    unlock: (): Promise<UnlockAnswer> => {
      reconcile();
      if (!isLocked) return Promise.resolve({ state: 'unlocked', reason: 'none' });
      inflight ??= run().finally(() => { inflight = null; });
      return inflight;
    },
    setSettings: (setting: AppLockSetting): Promise<SetState> => serial(async () => {
      if (!setting || typeof setting.enabled !== 'boolean' || !isIdlePreset(setting.idleMinutes)) return 'refused';
      if (isLocked) return 'refused';
      const current = read();
      if (!current.intact) return 'unavailable';
      if (current.enabled === setting.enabled && current.idleMinutes === setting.idleMinutes) return 'unchanged';
      const off = current.enabled && !setting.enabled, longer = current.enabled && setting.enabled && setting.idleMinutes > current.idleMinutes;
      if (off || longer) {
        // Turning the lock OFF, or lengthening N while it is on (a longer window weakens it the same way), needs its own fresh, successful
        // evaluation (the iOS rule), bound to a nonce minted for this ask alone. Turning it on, or a shorter N, tightens it: no prompt.
        const own = ports.nonce();
        let allowed = false;
        try { const result = await ports.reauth.authenticate(off ? 'turn off the Messenger lock' : 'lengthen the Messenger lock timeout', own, ports.method); allowed = ports.decide.unlock(result, own, ports.clock.now()).allow === true; } catch { allowed = false; }
        if (!allowed) return 'unconfirmed';
        if (isLocked) return 'refused';
      }
      let saved = false;
      try { saved = await ports.state.save({ enabled: setting.enabled, idleMinutes: setting.idleMinutes }); } catch { saved = false; }
      if (!saved) return 'unavailable';
      if (isLocked) pinned = generation; // the lock engaged during the write (shortcut, idle tick, OS lock): it stays held, only unlock() opens it
      if (started) arm(); // a changed N or a switch-off re-arms the tick under a new generation, so the old one is inert
      return 'saved';
    }),
    subscribe: (listener: (locked: boolean) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    tick,
    wiped: () => { if (isLocked) release(); },
    gate: <T extends object>(handlers: T): Readonly<T> => {
      const out: Record<string, unknown> = {};
      for (const [channel, handler] of Object.entries(handlers)) {
        out[channel] = (lockOpenChannels as readonly string[]).includes(channel) || typeof handler !== 'function' ? handler
          : async (...args: unknown[]) => {
            if (isLocked) throw new Error('capability refused');
            const answer = await (handler as (...a: unknown[]) => unknown)(...args);
            if (isLocked) throw new Error('capability refused'); // the lock engaged while the handler ran: its content never crosses
            return answer;
          };
      }
      return Object.freeze(out) as Readonly<T>;
    },
    settled: async () => { await chain.catch(() => undefined); await inflight?.catch(() => undefined); },
  });
}

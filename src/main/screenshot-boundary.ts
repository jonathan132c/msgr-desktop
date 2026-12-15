import type { ScreenshotLock } from './screenshot-lock.js';
import type { ScreenshotPolicy } from './screenshot-policy.js';
import type { ScreenshotShield } from './screenshot-window.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The screenshot-requirement capabilities (MSGR-33.11-DESKTOP), reached only through dispatchCapability(); shapes and every word
 * of copy are screenshot-security.ts's. A chat crosses ONLY as the chat list's opaque 32-hex row ref: no aci, group id,
 * conversation id, key or device id is accepted or returned.
 *   - screenshots.status {ref, open}: the listed chat's switch state, whether the switch may be used, whether the chat is LOCKED on this
 *     computer with the card's two sentences, and the peer's lock-report banner; found false when it is not listed (or Note to Self,
 *     ref '' or this computer is unlinked). A malformed ref or open refuses the whole call. MSGR-33.12-DESKTOP: the call is also the
 *     renderer's report of every chat shown (`ref` plus the other columns' `open`); main re-derives each against the stored rule
 *     (screenshot-lock.ts shields()), sets the window's content protection to whether ANY of them is protected (screenshot-window.ts,
 *     only a change reaches the window) and answers `shielded` = the protection the window holds now. Unlinked: protection off.
 *   - screenshots.set {ref, on}: the switch; the main process decides everything (a group toggle is re-checked against the stored
 *     roster before any request). A malformed ref refuses the whole call.
 */
const none = Object.freeze({ schemaVersion: 1, found: false, kind: '', required: false, settable: false, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 0 });
export function screenshotBoundary(policy: () => ScreenshotPolicy | null, shield: ScreenshotShield, lock: Pick<ScreenshotLock, 'shields'>): CapabilityHandlersFor<'screenshots.status' | 'screenshots.set'> {
  return Object.freeze({
    'screenshots.status': ({ ref, open }: { ref: string; open: string }) => {
      const p = policy();
      shield.apply(p !== null && [ref, ...(open === '' ? [] : open.split(' '))].some((r) => r !== '' && lock.shields(r)));
      const s = ref === '' ? null : p?.status(ref) ?? null;
      return s ? { schemaVersion: 1, found: true, ...s, shielded: shield.current() } : { ...none, shielded: shield.current() };
    },
    'screenshots.set': async ({ ref, on }: { ref: string; on: boolean }) => {
      const p = policy();
      if (!p) return { schemaVersion: 1, done: false, state: 'unavailable', note: '' };
      const r = await p.set(ref, on);
      return { schemaVersion: 1, done: r.state === 'applied' || r.state === 'unchanged', state: r.state, note: r.note };
    },
  });
}

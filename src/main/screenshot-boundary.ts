import type { ScreenshotLock } from './screenshot-lock.js';
import type { ScreenshotPolicy } from './screenshot-policy.js';
import type { ScreenshotShield } from './screenshot-window.js';
import { lockTitle } from './screenshot-security.js';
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
// MSGR-16.3-DESKTOP: the floor and the multi-chat answer. screenshots.status turns the window's flag ON on every poll (screenshot-compose.ts's shield is
// the same instance protectWindow() / reveal() use) and never off; `shielded` is the flag held AND a shown chat's protection certified; `lockedOpen` /
// `openNote` name the other columns' chats that are locked now (the renderer removes their kept transcripts), '' / '' when none.
export function screenshotBoundary(policy: () => ScreenshotPolicy | null, shield: ScreenshotShield, lock: Pick<ScreenshotLock, 'shields' | 'lockedRef'>,
  title: () => string = () => lockTitle): CapabilityHandlersFor<'screenshots.status' | 'screenshots.set'> {
  return Object.freeze({
    // MSGR-11.271 nit 1, DECLINED (per-poll cost kept, re-derived every poll): (a) the cost is conditional and bounded: capable() is false
    // on Linux (no lookup), nothingRequired() means no lookup until some requirement is on, `.some` stops at the first protected chat (a
    // protected active chat costs ONE lookup), and the worst case is the grammar's ref + 3 distinct open refs = 4 lookups a second, only
    // while a requirement is on elsewhere and no shown chat is protected. (b) Each lookup is chats.ts listedChat: one view and one listing
    // pass, hashing a short string per listed chat until the match; no row is built, titled or sorted and no draft is read, so it is not a
    // members() build. (c) A memo of the answer or of ref -> chat fails OPEN: a chat listed later, or a requirement that turns on, must
    // protect on the very poll it is shown, and window protection is a security control, so it is re-derived per poll (MSGR-11.269 nit 2,
    // screenshot-lock.ts lockedMessage). (d) A batched multi-ref lookup needs a new chats.ts read to save at most three listing passes a
    // second, out of proportion with re-running the five evidence sets chats.ts is digested into. Pinned by MSGR-11.271 N1.
    'screenshots.status':({ ref, open }: { ref: string; open: string }) => {
      const p = policy();
      // MSGR-16.3-DESKTOP: the floor. The window's flag is ON on every poll and never turned off here (it was `apply(wanted)`); `shielded` keeps
      // its MSGR-33.12 meaning for the white cover: a shown chat's requirement applies AND may be protected (certified), AND the flag holds.
      const refs = open === '' ? [] : open.split(' ');
      const flag = shield.apply(true);
      const wanted = p !== null && [ref, ...refs].some((r) => r !== '' && lock.shields(r));
      const shielded = wanted && flag && shield.current();
      // The OTHER columns' locked chats (main re-derives each; the renderer removes their kept content and says why).
      const lockedOpen = p === null ? [] : refs.filter((r) => lock.lockedRef(r));
      const extra = { shielded, lockedOpen: lockedOpen.join(' '), openNote: lockedOpen.length === 0 ? '' : title() };
      const s = ref === '' ? null : p?.status(ref) ?? null;
      return s ? { schemaVersion: 1, found: true, ...s, ...extra } : { ...none, ...extra };
    },
    'screenshots.set': async ({ ref, on }: { ref: string; on: boolean }) => {
      const p = policy();
      if (!p) return { schemaVersion: 1, done: false, state: 'unavailable', note: '' };
      const r = await p.set(ref, on);
      return { schemaVersion: 1, done: r.state === 'applied' || r.state === 'unchanged', state: r.state, note: r.note };
    },
  });
}

import type { Nicknames } from './nicknames.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The nickname capability (MSGR-18.6-DESKTOP), reached only through dispatchCapability(). A contact crosses ONLY as the chat
 * list's opaque 32-hex row ref of a DIRECT chat; no aci, number, hash, conversation id or key is accepted or returned.
 *   - nicknames.status {ref} -> {found, nickname, original, shown}: read-only (found false when the ref is not a listed direct chat).
 *   - nicknames.set {ref, nickname} -> {done, state}: '' removes; trimmed and checked in nicknames.ts, then ONE own-device
 *     nicknameSync (applied here first). A malformed ref or a group / Note to Self refuses whole. Nothing reaches the peer.
 * The renderer (nickname.js) asks set only on a trusted Save nickname / Remove nickname activation.
 */
export function nicknameBoundary(nicknames: () => Nicknames | null): CapabilityHandlersFor<'nicknames.status' | 'nicknames.set'> {
  return Object.freeze({
    'nicknames.status': ({ ref }: { ref: string }) => {
      const service = nicknames(), v = service ? service.status(ref) : { found: false, nickname: '', original: '', shown: '' };
      return { schemaVersion: 1, found: v.found, nickname: v.nickname, original: v.original, shown: v.shown };
    },
    'nicknames.set': async ({ ref, nickname }: { ref: string; nickname: string }) => {
      const service = nicknames(), state = service ? await service.set(ref, nickname) : 'unavailable';
      return { schemaVersion: 1, done: state === 'saved' || state === 'removed' || state === 'unchanged', state };
    },
  });
}

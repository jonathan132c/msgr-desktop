import { createHmac, randomBytes } from 'node:crypto';
import type { AttachmentRoutes, SignedTransfer } from './attachment-ports.js';
import { maxImageBytes } from './attachment-thumbs.js';
import { maxListedChats } from './chats-boundary.js';
import { nonceBytes, tagBytes } from './attachments-codec.js';
import { groupAvatarLength, openGroupAvatar } from './groups-codec.js';
import type { MediaDecoder } from './media-decoder.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The group photo shown to the group's members (MSGR-6.15-DESKTOP), main process only; groups.ts delegates `avatar(ref)` here.
 * The set flow already uploaded the avatar (groups.ts upload(): chunked AEAD under groupAvatarKey(groupKey, attachmentId), desktop-
 * PROPOSED) and recorded its attachment id in the info record; this is the read side that openGroupAvatar() never had.
 *   1. allowed() FIRST (media-protection.ts): while the window is hidden, the screen locked or the computer unlinked the answer is
 *      `protected` with no read, no network and no worker call; it is asked again AFTER the decode, so a protection that began
 *      meanwhile never reveals (the decoded picture is dropped, nothing cached).
 *   2. The avatar id comes from the info record at the group's CURRENT revision; a record that is missing or older answers `none` (groups.ts
 *      refreshes the relay record at most once per refreshEveryMs and records it); a null id is `none`.
 *   3. A pixel cache keyed (group, attachment id) holds at most maxCachedAvatars thumbnails (chats-boundary.ts maxListedChats, the
 *      least recently asked evicted first; cleared with the store and on stop()), so a
 *      removed or replaced photo can never answer the old pixels (a new id is a new key) and a poll costs no download.
 *   4. One load per (group, id) at a time. download-url + the signed GET: any failure (including a 404, the suspected 45-day expiry
 *      of the relay's attachment, a named gap: no re-upload) answers `transport`, kept DISTINCT from `decrypt` (an AEAD tag that does
 *      not open under the key bound to this attachment id, or a blob too short to be one) and from `failed` (the isolated worker).
 *      A `transport` or `failed` id is not asked of the relay again before retryEveryMs on the injected clock (a download or the worker
 *      may recover). MSGR-11.280-DESKTOP nit 1: a `decrypt` and an undecodable `none` are FINAL for (group, attachment id): the same
 *      bytes can never open or decode, so polling would re-download them forever. A final gate ends on clear() (a store change or
 *      stop()), on a new attachment id (a new key), or on eviction from the failed map, bounded at maxCachedAvatars * 4 entries,
 *      the oldest first (one re-download then).
 *      The published group state carries NO digest of the blob (a named gap): the integrity proof is the per-chunk AEAD tag.
 *   5. The plaintext JPEG goes to the isolated media worker (prepare: sanitize + a thumbnail from the sanitized bytes); only the
 *      thumbnail (<= 160 px) is kept and answered. Every buffer holding the blob, the key or the plaintext is zeroed on every path.
 * The answer carries no aci, group id, attachment id or key: a state word, the thumbnail's size and RGBA, and a stamp (HMAC of
 * group id and attachment id under a per-launch key, never stored or logged) that changes exactly when the photo does. Nothing logs.
 */
export type AvatarState = 'ready' | 'none' | 'protected' | 'transport' | 'decrypt' | 'failed';
export type AvatarAnswer = Readonly<{ state: AvatarState; width: number; height: number; rgba: Uint8Array; stamp: string }>;
/** As many thumbnails as the chat list can list (every group row is polled in list order, so a smaller cache misses every pass). */
export const maxCachedAvatars = maxListedChats;
type Thumb = Readonly<{ width: number; height: number; rgba: Uint8Array; stamp: string }>;
export interface AvatarDeps {
  /** media-protection.ts revealAllowed(): false while the window is hidden, the screen locked or the computer unlinked. */
  allowed(): boolean;
  routes(): AttachmentRoutes | null;
  auth(): DeviceAuth | null;
  transfer: Pick<SignedTransfer, 'get'>;
  media: Pick<MediaDecoder, 'prepare'>;
  now(): number;
  /** How long a `transport` / `failed` id is left alone (groups.ts refreshEveryMs); `decrypt` and `none` gates are final (see the header). */
  retryEveryMs: number;
}
export type AvatarTarget = Readonly<{ store: object; groupId: string; groupKey: string; revision: number;
  /** The info record's (revision, avatar id), null when none is held. */
  info: Readonly<{ revision: number; avatarAttachmentId: string | null }> | null;
  /** True while this store is still the service's current one (false after stop() or a store change). */
  live(): boolean }>;
const empty = (state: AvatarState): AvatarAnswer => Object.freeze({ state, width: 0, height: 0, rgba: new Uint8Array(0), stamp: '' });

export function createGroupAvatars(deps: AvatarDeps) {
  const stampKey = randomBytes(32), cache = new Map<string, Thumb>(), failed = new Map<string, { at: number; state: AvatarState; final: boolean }>();
  const inflight = new Map<string, Promise<AvatarAnswer>>();
  let cacheStore: object | null = null, abort = new AbortController();
  const clear = () => { for (const t of cache.values()) t.rgba.fill(0); cache.clear(); failed.clear(); };
  const answer = (t: Thumb): AvatarAnswer => Object.freeze({ state: 'ready', width: t.width, height: t.height, rgba: t.rgba, stamp: t.stamp });
  const stampOf = (groupId: string, id: string) => createHmac('sha256', stampKey).update(groupId).update('\0').update(id).digest('hex').slice(0, 16);

  async function load(t: AvatarTarget, id: string, key: string): Promise<AvatarAnswer> {
    const fail = (state: AvatarState) => {
      if (failed.size >= maxCachedAvatars * 4) failed.delete(failed.keys().next().value as string); // bounded: the oldest gate goes first
      failed.set(key, { at: deps.now(), state, final: state === 'decrypt' || state === 'none' }); return empty(state);
    };
    const routes = deps.routes(), auth = deps.auth();
    if (!routes || !auth) return fail('transport');
    let blob: Buffer | null = null, plain: Buffer | null = null, groupKey: Buffer | null = null;
    try {
      try { blob = await deps.transfer.get(await routes.downloadUrl(auth, id), groupAvatarLength(maxImageBytes), abort.signal); } catch { return fail('transport'); }
      if (!t.live()) return empty('none');
      groupKey = Buffer.from(t.groupKey, 'base64');
      if (blob.length < nonceBytes + tagBytes) return fail('decrypt');
      try { plain = openGroupAvatar(groupKey, id, blob); } catch { return fail('decrypt'); }
      let prepared: Awaited<ReturnType<MediaDecoder['prepare']>>;
      try { prepared = await deps.media.prepare(plain); } catch { return fail('failed'); }
      try {
        if (!prepared.ok || prepared.format !== 'jpeg' || !prepared.thumb) return fail('none');
        if (!t.live()) return empty('none');
        if (!deps.allowed()) return empty('protected'); // protection began during the decode: nothing is cached or answered
        const thumb: Thumb = { width: prepared.thumb.width, height: prepared.thumb.height, rgba: Uint8Array.from(prepared.thumb.rgba), stamp: stampOf(t.groupId, id) };
        if (cache.size >= maxCachedAvatars) { const oldest = cache.keys().next().value as string; cache.get(oldest)?.rgba.fill(0); cache.delete(oldest); }
        cache.set(key, thumb);
        return answer(thumb);
      } finally {
        if (prepared.ok) { prepared.bytes.fill(0); prepared.thumb?.rgba.fill(0); }
      }
    } finally { blob?.fill(0); plain?.fill(0); groupKey?.fill(0); }
  }

  return Object.freeze({
    /** The thumbnail answer for one group's photo (see the header). */
    async avatar(t: AvatarTarget): Promise<AvatarAnswer> {
      if (!deps.allowed()) return empty('protected');
      if (cacheStore !== t.store) { clear(); cacheStore = t.store; }
      if (!t.info || t.info.revision !== t.revision) return empty('none'); // the caller's refresh records it (a phone-synced group)
      const id = t.info.avatarAttachmentId;
      if (id === null) return empty('none');
      const key = `${t.groupId}:${id}`, hit = cache.get(key);
      if (hit) { cache.delete(key); cache.set(key, hit); return answer(hit); } // LRU: a hit moves to the newest end
      const gate = failed.get(key);
      if (gate && (gate.final || deps.now() - gate.at < deps.retryEveryMs)) return empty(gate.state);
      let run = inflight.get(key);
      if (!run) {
        run = load(t, id, key).catch(() => empty('failed')).finally(() => inflight.delete(key));
        inflight.set(key, run);
      }
      const result = await run;
      // The load answered before a protection change reached this caller: never hand pixels over once it no longer holds.
      return result.state === 'ready' && !deps.allowed() ? empty('protected') : result;
    },
    /** stop() / a wipe: every cached pixel zeroed, in-flight transfers aborted. */
    clear() { abort.abort(); abort = new AbortController(); clear(); cacheStore = null; },
  });
}
export type GroupAvatars = ReturnType<typeof createGroupAvatars>;

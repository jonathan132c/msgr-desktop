import type { Groups, PictureChoice } from './groups.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The group capabilities (MSGR-15.3-DESKTOP), reached only through dispatchCapability() (shapes and bounds in groups-security.ts).
 * People cross ONLY as the New message picker's opaque per-launch contact refs (space-joined) and a group chat as the chat
 * list's opaque row ref; the answers are state words and display strings, never an aci, groupId, key, revision or conversation id.
 *   - groups.create {refs, name} -> {created, state created | pending | offline | unconfirmed | refused | unavailable, ref (the new
 *     row, '' else)}; unconfirmed: the server may have created it from an unclear answer, so it is never sent again;
 *   - groups.info {ref} -> {found, name, about, picture none | set | unknown, membersLabel, role admin | member | pending | none,
 *     canEdit, timerLabel}; found false (all empty) for a chat no longer listed;
 *   - groups.pickPicture {} -> {state picked | none | refused | unsupported | heic | failed | unavailable}: the main-process OS picker +
 *     isolated media worker (a sanitized JPEG staged in main; MSGR-6.15-DESKTOP: a PNG is re-encoded to JPEG there, a HEIC photo answers `heic`);
 *   - groups.avatar {ref, stamp ('' or the 16 hex the page painted)} -> {found, state ready | unchanged | none | protected | transport |
 *     decrypt | failed, width, height, rgba (base64 of width x height x 4 bytes, <= 160 px a side), stamp (16 hex, changes with the
 *     photo)} (MSGR-6.15-DESKTOP): the group's photo thumbnail, withheld (`protected`, nothing else) while media protection holds;
 *     MSGR-11.280-DESKTOP: `unchanged` (0, 0, '' and the stamp) when the asked stamp is the current photo's, so the poll moves no
 *     pixels; no aci, group id, attachment id or key;
 *   - groups.edit {ref, name, about, picture keep | new | remove} -> {state saved | forbidden | stale | offline | refused |
 *     picture | upload | unavailable}: authorization is re-checked in groups.ts before any network call (`forbidden`).
 * A malformed or forged ref, a non-group chat, or text off its bounds refuses whole (the dispatcher answers `capability refused`).
 * With no service (unlinked, wiping) everything answers unavailable / not found.
 */
const none = Object.freeze({ schemaVersion: 1, found: false, name: '', about: '', picture: 'none', membersLabel: '', role: 'none', canEdit: false, timerLabel: '' });
const plural = (n: number) => (n === 1 ? '1 member' : `${n} members`);

const noAvatar = Object.freeze({ schemaVersion: 1, found: false, state: 'none', width: 0, height: 0, rgba: '', stamp: '' });

export function groupsBoundary(groups: () => Groups | null): CapabilityHandlersFor<'groups.create' | 'groups.info' | 'groups.pickPicture' | 'groups.edit' | 'groups.avatar'> {
  return Object.freeze({
    'groups.create': async ({ refs, name }: { refs: string; name: string }) => {
      const g = groups();
      const o = g ? await g.create(refs.split(' '), name) : { state: 'unavailable' as const, ref: '' };
      return { schemaVersion: 1, created: o.state === 'created', state: o.state, ref: o.ref };
    },
    'groups.info': ({ ref }: { ref: string }) => {
      const i = groups()?.info(ref) ?? null;
      return i ? { schemaVersion: 1, found: true, name: i.name, about: i.about, picture: i.picture, membersLabel: plural(i.members), role: i.role,
        canEdit: i.canEdit, timerLabel: i.timerLabel } : none;
    },
    'groups.avatar': async ({ ref, stamp }: { ref: string; stamp: string }) => {
      const a = await groups()?.avatar(ref);
      // MSGR-11.280-DESKTOP: a `ready` photo whose stamp the page already painted answers `unchanged`, with no base64 of the pixels.
      // Protection is asked first inside avatar(), so a protected answer is never turned into `unchanged`.
      if (a && a.state === 'ready' && stamp !== '' && stamp === a.stamp) return { schemaVersion: 1, found: true, state: 'unchanged', width: 0, height: 0, rgba: '', stamp: a.stamp };
      return a ? { schemaVersion: 1, found: true, state: a.state, width: a.width, height: a.height, rgba: Buffer.from(a.rgba).toString('base64'), stamp: a.stamp } : noAvatar;
    },
    'groups.pickPicture': async () => ({ schemaVersion: 1, state: (await groups()?.pickPicture()) ?? 'unavailable' }),
    'groups.edit': async ({ ref, name, about, picture }: { ref: string; name: string; about: string; picture: string }) => {
      const g = groups();
      return { schemaVersion: 1, state: g ? await g.edit(ref, name, about, picture as PictureChoice) : 'unavailable' };
    },
  });
}

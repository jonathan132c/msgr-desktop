import { accountNamespace, accountStateRecordId, nicknameOf, readAccountState } from './account-sync-reducers.js';
import { maxListedChats } from './chats-boundary.js';
import { activityRecordId, chatsNamespace, removedRecordId, startedRecordId, type Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { MediaProtection } from './media-protection.js';
import { blockDecides } from './messages-policy.js';
import { maxRoster } from './messages-progress.js';
import { displayName, displayedName, phoneLabels, type Profiles } from './profile.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';
import { linkedStateRecordId, readApplied, syncNamespace } from './sync.js';

type View = CapabilityContract['profiles.view']['response'];
type Store = Pick<DeviceStore, 'get'> & Partial<Pick<DeviceStore, 'recordToken'>>;
type Target = { name: string; aci: string | null; groupId: string | null; self: boolean };
type Listing = ReturnType<typeof derive>;

function derive(store: Store, chats: Chats) {
  const state = readApplied(store);
  const versions = readAccountState(store).versions;
  const blocked = (aci: string) => blockDecides(versions, state?.conversations ?? [], aci);
  const labels = phoneLabels(state?.conversations ?? []);
  const users = new Map(state?.contacts.map((c) => [c.aci, c.username]));
  const synced = new Map(state?.conversations.map((c) => [c.id, c]));
  const listed = new Map<string, Target>();
  for (const chat of chats.members().slice(0, maxListedChats)) {
    listed.set(chat.row.ref, { name: chat.row.title, aci: chat.aci, groupId: chat.groupId, self: chat.row.kind === 'noteToSelf' });
  }
  for (const request of chats.pending().slice(0, maxListedChats)) {
    const groupId = synced.get(request.id)?.groupId ?? null;
    listed.set(request.ref, { name: request.title, aci: request.aci, groupId, self: false });
  }
  return { state, listed, blocked, labels, users };
}

export function profileBoundary(ports: { profiles(): Profiles; store(): Store | null; chats(): Chats;
  own(): string | null; protection: Pick<MediaProtection, 'revealAllowed' | 'revision'> }): CapabilityHandlersFor<'profiles.view'> {
  let cached: { store: Store; service: Profiles; own: string; tokens: readonly unknown[]; listing: Listing } | null = null;
  let revision = 0, signature: readonly unknown[] = [];
  const equal = (left: readonly unknown[], right: readonly unknown[]) => left.length === right.length && left.every((v, i) => v === right[i]);
  const empty = (state: 'none' | 'protected'): View =>
    ({ schemaVersion: 1, found: false, name: '', about: '', members: 0, sharedName: '', username: '', allowsShots: false, state, width: 0, height: 0, rgba: '', revision });
  return Object.freeze({
    'profiles.view': ({ ref, index }: { ref: string; index: number }): View => {
      if (!ports.protection.revealAllowed()) { cached = null; return empty('protected'); }
      const store = ports.store(), own = ports.own(), service = ports.profiles();
      if (!store || !own) return empty('none');
      try {
        const profileRevision = service.revision();
        const snapshot = store.recordToken?.(syncNamespace, linkedStateRecordId);
        const account = store.recordToken?.(accountNamespace, accountStateRecordId);
        const next = [store, own, service, profileRevision, snapshot, account, ports.protection.revision()];
        if (!equal(signature, next)) { signature = next; revision++; }
        const tokens = [profileRevision, snapshot, account, store.recordToken?.(chatsNamespace, activityRecordId),
          store.recordToken?.(chatsNamespace, startedRecordId), store.recordToken?.(chatsNamespace, removedRecordId)];
        if (!cached || !store.recordToken || store !== cached.store || own !== cached.own || service !== cached.service || !equal(tokens, cached.tokens)) {
          cached = { store, service, own, tokens, listing: derive(store, ports.chats()) };
        }
        const { state, listed, blocked, labels, users } = cached.listing;
        const row = listed.get(ref);
        if (!row || (row.aci && blocked(row.aci))) return empty('none');
        const group = row.groupId ? state?.groups.find((g) => g.groupId === row.groupId) : null;
        const roster = group?.members.filter((m) => m.role !== 'pending') ?? [];
        if (row.groupId && (!group || roster.length > maxRoster || !roster.some((m) => m.aci === own) ||
          state?.conversations.some((c) => c.groupId === row.groupId && c.blocked))) return empty('none');
        // index -1 = the row as listed (Note to Self keeps its label); on Note to Self, index 0 = the account's own
        // profile by the people fallback (the rail's "Your profile" tile); otherwise index n = the group's nth member.
        const target = index === -1 ? row.aci ?? (row.groupId ? null : own) : row.self ? (index === 0 ? own : null) : roster[index]?.aci;
        if (index >= 0 && (!target || blocked(target))) return empty('none');
        const profile = target ? service.display(target) : null;
        const name = index === -1 || !target ? displayName(row.name)
          // MSGR-18.6-DESKTOP: a member (and the rail's own tile) by THE shared precedence, this account's nickname first.
          : displayedName(target === own ? '' : nicknameOf(store, target), profile?.name, target === own ? state?.settings.username : users.get(target), labels.get(target));
        const image = profile?.avatar;
        // MSGR-33.8-DESKTOP: the dot is for a PERSON's avatar only: never a group row (no target) nor Note to Self as listed (index -1),
        // though its index 0 is the account's own profile (the rail tile), which reads the account's own flag.
        const allowsShots = Boolean(target) && !(index === -1 && row.self) && profile?.shots === true;
        // MSGR-18.3-DESKTOP: a listed direct chat's peer (index -1 only) also carries its RAW decrypted profile name (sharedName:
        // no capability field may contain "profile") and synced username ('' when none), so the contact profile shows or hides
        // those two rows; groups, members and Note to Self ''.
        const peer = index === -1 && row.aci && !row.self ? row.aci : null, username = peer ? users.get(peer) : null;
        return { schemaVersion: 1, found: true, name, about: profile?.about ?? group?.description ?? '', members: index === -1 ? roster.length : 0,
          sharedName: peer ? profile?.name ?? '' : '', username: typeof username === 'string' ? username : '', allowsShots,
          state: image ? 'ready' : 'none', width: image?.width ?? 0, height: image?.height ?? 0,
          rgba: image ? Buffer.from(image.rgba).toString('base64') : '', revision };
      } catch { cached = null; return empty('none'); }
    },
  });
}

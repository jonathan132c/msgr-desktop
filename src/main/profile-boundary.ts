import { createHmac, randomBytes } from 'node:crypto';
import type { ChatMember, Chats, ChatsStore } from './chats.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { MediaProtection } from './media-protection.js';
import { thumbEdge } from './media-decoder.js';
import type { Profiles } from './profiles.js';
import type { CapabilityHandlersFor } from './security.js';
import { readApplied, type AppliedState } from './sync.js';

export interface ProfileBoundaryPorts {
  profiles(): Profiles;
  chats(): Pick<Chats, 'members'>;
  store(): ChatsStore | null;
  context(): LinkedDeviceContext;
  protection(): MediaProtection;
}
const ref = (v: string) => /^[0-9a-f]{32}$/.test(v);
const emptyPerson = Object.freeze({ schemaVersion: 1, found: false, name: '', about: '', pictureRef: '', members: 0 });
const noPixels = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '' });
/** Read-only, no fetch on renderer demand. Every access checks the CURRENT store/context revisions before reusing an index. */
export function profilesBoundary(ports: ProfileBoundaryPorts): CapabilityHandlersFor<'profiles.status' | 'profiles.details' | 'profiles.member' | 'profiles.picture'> {
  const salt = randomBytes(32);
  const memberRef = (aci: string) => createHmac('sha256', salt).update(aci).digest('hex').slice(0, 32);
  type Access = { aci: string | null; title: string; about: string; roster: string[]; identities: Map<string, string> };
  type Snapshot = { store: ChatsStore; chats: Pick<Chats, 'members'>; service: Profiles; own: string; device: number;
    profile: number | undefined; session: number | undefined; inbox: number | undefined; profiles: number;
    rows: Map<string, ChatMember>; conversations: Map<string, AppliedState['conversations'][number]>;
    groups: Map<string, AppliedState['groups'][number]>; access: Map<string, Access | null> };
  let snapshot: Snapshot | null = null, revision = 0;
  const indexed = (): Snapshot | null => {
    const ctx = ports.context(), store = ports.store();
    if (ctx.state !== 'ready-for-initial-sync' || !store) {
      if (snapshot) { snapshot = null; revision++; }
      return null;
    }
    const chats = ports.chats(), service = ports.profiles(), profiles = service.revision();
    const profile = store.revision?.('profile'), session = store.revision?.('session'), inbox = store.revision?.('inbox');
    if (profile !== undefined && snapshot?.store === store && snapshot.chats === chats && snapshot.service === service
      && snapshot.own === ctx.aci && snapshot.device === ctx.deviceId && snapshot.profile === profile
      && snapshot.session === session && snapshot.inbox === inbox && snapshot.profiles === profiles) return snapshot;
    const state = readApplied(store);
    snapshot = { store, chats, service, own: ctx.aci, device: ctx.deviceId, profile, session, inbox, profiles,
      rows: new Map(chats.members().map((m) => [m.row.ref, m])),
      conversations: new Map((state?.conversations ?? []).map((c) => [c.id, c])),
      groups: new Map((state?.groups ?? []).map((g) => [g.groupId, g])), access: new Map() };
    revision++;
    return snapshot;
  };
  const current = (rowRef: string) => {
    try {
      if (rowRef !== '' && !ref(rowRef)) return null;
      const s = indexed();
      if (!s) return null;
      if (s.access.has(rowRef)) return s.access.get(rowRef) ?? null;
      const m = s.rows.get(rowRef);
      let value: Access | null = null;
      if (rowRef === '' || m?.row.kind === 'noteToSelf') value = { aci: s.own, title: m?.row.title ?? '', about: '', roster: [], identities: new Map() };
      else if (m?.row.kind === 'direct' && m.aci) value = { aci: m.aci, title: m.row.title, about: '', roster: [], identities: new Map() };
      else if (m) {
        const conversation = s.conversations.get(m.id), group = m.groupId ? s.groups.get(m.groupId) : null;
        if (group && !conversation?.blocked && group.members.some((p) => p.aci === s.own && p.role !== 'pending')) {
          const roster = group.members.filter((p) => p.role !== 'pending').map((p) => p.aci).slice(0, 1000);
          value = { aci: null, title: m.row.title, about: group.description, roster, identities: new Map(roster.map((aci) => [memberRef(aci), aci])) };
        }
      }
      if (value) s.access.set(rowRef, value); // Refused arbitrary handles must not grow the native cache.
      return value;
    } catch { snapshot = null; return null; }
  };
  const identity = (rowRef: string, personRef: string) => {
    const c = current(rowRef);
    if (!c) return null;
    return c.aci && personRef === '' ? c.aci : ref(personRef) ? c.identities.get(personRef) ?? null : null;
  };
  return Object.freeze({
    'profiles.status': () => {
      const c = current(''), p = c ? ports.profiles().person(c.aci!) : null, protection = ports.protection();
      return { schemaVersion: 1, revision, allowed: protection.revealAllowed(),
        name: p?.name ?? '', about: p?.about ?? '', pictureRef: p?.pictureRef ?? '' };
    },
    'profiles.details': ({ ref: rowRef }: { ref: string }) => {
      try {
        const c = current(rowRef);
        if (!c) return emptyPerson;
        const p = c.aci ? ports.profiles().person(c.aci, c.title) : { name: c.title || 'Unknown', about: c.about, pictureRef: '' };
        return { schemaVersion: 1, found: true, ...p, members: c.roster.length };
      } catch { return emptyPerson; }
    },
    'profiles.member': ({ ref: rowRef, index }: { ref: string; index: number }) => {
      try {
        const c = current(rowRef), aci = Number.isInteger(index) && index >= 0 && index < 1000 ? c?.roster[index] : undefined;
        if (aci) return { schemaVersion: 1, found: true, memberRef: memberRef(aci), ...ports.profiles().person(aci) };
      } catch { /* empty */ }
      return { schemaVersion: 1, found: false, memberRef: '', name: '', about: '', pictureRef: '' };
    },
    'profiles.picture': async ({ ref: rowRef, memberRef: personRef, pictureRef }: { ref: string; memberRef: string; pictureRef: string }) => {
      const protection = ports.protection(), revision = protection.revision(), service = ports.profiles();
      if (!protection.revealAllowed()) return noPixels('protected');
      if (!ref(pictureRef)) return noPixels('unavailable');
      const aci = identity(rowRef, personRef);
      if (!aci) return noPixels('unavailable');
      const pixels = await service.picture(aci, pictureRef);
      if (!protection.revealAllowed() || protection.revision() !== revision || service !== ports.profiles()
        || identity(rowRef, personRef) !== aci) { pixels?.rgba.fill(0); return noPixels('protected'); }
      if (!pixels || !Number.isInteger(pixels.width) || pixels.width < 1 || pixels.width > thumbEdge || !Number.isInteger(pixels.height)
        || pixels.height < 1 || pixels.height > thumbEdge || pixels.rgba.length !== pixels.width * pixels.height * 4) { pixels?.rgba.fill(0); return noPixels('unavailable'); }
      const rgba = Buffer.from(pixels.rgba).toString('base64'); pixels.rgba.fill(0);
      return { schemaVersion: 1, state: 'ready', width: pixels.width, height: pixels.height, rgba };
    },
  });
}

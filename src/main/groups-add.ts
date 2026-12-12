import { createHmac, randomBytes } from 'node:crypto';
import { readAccountState } from './account-sync-reducers.js';
import type { Chats } from './chats.js';
import { handOffGroupKey } from './group-key-handoff.js';
import { encodeMembersPatchBody, maxGroupMembers, openGroupState, type GroupRecord, type RosterMember } from './groups-codec.js';
import type { GroupsClient } from './groups-ports.js';
import { infoFormat, infoRecordId, readInfoRecord } from './groups.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import { blockDecides } from './messages-policy.js';
import type { PinLane } from './pins.js';
import type { MessageSearch } from './search.js';
import { isLowerUuid, type SyncedConversation, type SyncedGroup } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * Add members to a group (MSGR-15.6-DESKTOP), main process only; groups.ts keeps create / info / edit and groups-members.ts roles,
 * removal and Leave. The rules are msgr-server's group-store.ts patch (MSGR-6.1: a PATCH roster is a FULL replacement and ADDING an
 * aci needs permissions.addMembers: admins always, a member only while the level is `members`, a pending member never) and
 * msgr-ios GroupManaging.canAddMembers / AddMembersPresenter.
 *   - mayAdd(group, aci): that rule over the STORED roster; groups-members.ts roster() answers it as `add` (the button's gate).
 *   - candidates(ref): the Add members dialog's people for the listed GROUP chat, or `allowed: false` with NO rows (no contact name
 *     leaves) while this account may not add. Recent chats = the direct listed chats with a peer (not this account, not blocked by the
 *     shared block rule, failing closed), newest activity first (pins ignored), the line "Messaged today | yesterday | this week |
 *     last week | a while ago" on the injected clock; Contacts = the picker contacts offered now ("In your contacts"). A person on the
 *     stored roster (any role, pending included) is `member`, "Already in this group". Each PERSON has ONE opaque per-launch ref
 *     (HMAC-SHA256 of groupId + aci under an in-memory key), the SAME on both tabs, so the dialog's one selection survives a tab
 *     switch; only the ref and display strings cross, never an aci. MSGR-33.8-DESKTOP: each row also carries `allowsShots` (the optional
 *     shots port's ONE read per call; a throw or a non-Set answer marks nobody).
 *   - add(ref, refs): THE privileged check comes first, from the STORED roster at Confirm time (never the dialog's snapshot): a
 *     caller who may not add answers `forbidden` with ZERO network calls and nothing written, forged IPC included. Every relayed
 *     ref is then re-derived against the candidates computed NOW (an unknown, now-blocked or no-longer-offered ref refuses the call
 *     whole); a ref already on the roster answers `stale` with no request; a roster past maxGroupMembers is `invalid`. ONE sealed
 *     journal inbox/group-add {format, groupId, revision, added} is written BEFORE the PATCH of the whole roster plus each added aci
 *     as a member. 200: applied at the answered revision (the added exactly once, the avatar carried), then ONE history row
 *     "You added <first names>" (bounded: addedRowText; best effort, never holding the key or the journal) (a `notice` slot, deterministic id system-added:<groupId>:<revision>, never indexed, quoted, edited,
 *     reacted to or counted unread), then the groupKey 1:1 to ONLY the added people (group-key-handoff.ts, as Create does), then the
 *     journal ends. 403 `forbidden` / 400 `invalid` apply nothing; 409 ONE re-GET applied only when its sealed state authenticates
 *     under the held key (`stale`); no answer `offline` with the journal kept.
 *   - resume() (every authenticated reconnect) settles a kept journal with ONE GET: the record lists every journalled aci above the
 *     journal's revision -> the authenticated record is applied, the SAME row id written (a known id records nothing twice), the
 *     key handed over, the journal ended; a record without them (or 404, or the handler's own not-a-member 403) ends it adding
 *     nothing; unanswered or any other 403 keeps it. An add finding a pending journal settles it first and is `unavailable` when it
 *     cannot. An off-schema journal fails closed and is never overwritten.
 * MSGR-11.247-DESKTOP nit 2: derive() checks the block rule in O(1) per person (the flagged direct conversations indexed by peer once per
 * derive, blockDecides unchanged) and stops each tab at maxAddRows, so the work is linear in the conversations and bounded by the rows
 * offered. Nit 1: group-wipe.ts's wipe also clears this journal when it names the wiped group.
 * Named residual: a crash after the key was queued but before the journal ended re-sends the key once on resume (harmless).
 * Nothing logs; group keys are zeroed after use.
 */
export const addRecordId = 'group-add', addFormat = 'msgr-group-add/1';
export type AddState = 'added' | 'forbidden' | 'stale' | 'invalid' | 'offline' | 'unavailable';
export type AddRow = Readonly<{ ref: string; name: string; line: string; tab: 'recent' | 'contacts'; member: boolean; allowsShots: boolean }>;
export type AddCandidates = Readonly<{ found: boolean; allowed: boolean; rows: readonly AddRow[] }>;
export type AddAnswer = Readonly<{ state: AddState; notice: string }>;
type AddRecord = Readonly<{ format: typeof addFormat; groupId: string; revision: number; added: readonly string[] }>;
type Ready = { store: SyncStore; aci: string };
type Found = { group: SyncedGroup; names(acis: readonly string[]): ReadonlyMap<string, string> };

export interface GroupAddPorts {
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  chats(): Pick<Chats, 'listedChat' | 'members' | 'contacts' | 'offeredAcis' | 'memberNames'>;
  client(): GroupsClient | null;
  /** sync.ts exclusive(): the applied linked state is written on the initial sync's serial queue. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** messages.ts pinLane(): the 1:1 lane the groupKey hand-off rides; null while the message path is down. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue'> | null;
  /** search.ts: where the "You added ..." row is written. */
  history(): Pick<MessageSearch, 'recordMessageHistory'> | null;
  now(): number;
  timer?(fn: () => void, ms: number): () => void;
  /** MSGR-33.8-DESKTOP: profile.ts allowsShots() (main.ts `() => profiles`); absent, throwing or not answering a Set = nobody. */
  shots?(): { allowsShots(acis: readonly string[]): ReadonlySet<string> } | null;
}

export const maxAddRows = 1000, alreadyMember = 'Already in this group', inContacts = 'In your contacts';
const refused = () => new Error('group refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const dayNumber = (t: number) => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000; };

/** The journalled add, null when none; throws when off-schema (fail closed, never overwritten). */
export function readAddRecord(store: Pick<SyncStore, 'get'>): AddRecord | null {
  const v = store.get('inbox', addRecordId);
  if (v === undefined || v === null) return null;
  if (object(v) && Object.keys(v).join() === 'format,groupId,revision,added' && v.format === addFormat && isLowerUuid(v.groupId)
    && Number.isSafeInteger(v.revision) && (v.revision as number) >= 1 && Array.isArray(v.added) && v.added.length >= 1 && v.added.length < maxGroupMembers
    && v.added.every(isLowerUuid) && new Set(v.added).size === v.added.length) return v as AddRecord;
  throw new Error('group state unreadable');
}
/** msgr-server group-store.ts: adding an aci needs permissions.addMembers (admins always, members only at level `members`, pending never). */
export function mayAdd(group: Pick<SyncedGroup, 'members' | 'permissions'>, aci: string): boolean {
  const role = group.members.find((m) => m.aci === aci)?.role;
  return role === 'admin' || (role === 'member' && group.permissions.addMembers === 'members');
}
/** msgr-ios GroupMemberNames.firstName: the first word (at most 64 characters), "Unknown" when blank. */
const firstName = (name: string | undefined) => ((name ?? '').trim().split(/\s+/)[0] || 'Unknown').slice(0, 64);
/** "You added Mara", "You added Mara and Jonas", "You added Mara, Jonas and Dad" (msgr-ios AddMembersPresenter.systemRow); four or more
 *  read "You added Mara, Jonas and N others", so the sentence stays far below search.ts's 4096-character notice bound. */
export function addedRowText(names: readonly (string | undefined)[]): string {
  const first = names.map(firstName);
  if (first.length > 3) return `You added ${first[0]}, ${first[1]} and ${first.length - 2} others`;
  return `You added ${first.length <= 2 ? first.join(' and ') : `${first.slice(0, -1).join(', ')} and ${first[first.length - 1]}`}`;
}
/** msgr-ios AddMembersPresenter.recency on the injected clock (weeks run Monday to Sunday, local time). */
export function recency(at: number | null, now: number): string {
  if (at === null) return 'Messaged a while ago';
  const day = dayNumber(at), today = dayNumber(now);
  if (day === today) return 'Messaged today';
  if (day === today - 1) return 'Messaged yesterday';
  const week = (n: number) => Math.floor((n + 3) / 7);
  if (week(day) === week(today) && at < now) return 'Messaged this week';
  return week(day) === week(today) - 1 ? 'Messaged last week' : 'Messaged a while ago';
}

export function createGroupAdder(ports: GroupAddPorts) {
  const secret = randomBytes(32);
  let queue: Promise<unknown> = Promise.resolve(), stopped = false;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const personRef = (groupId: string, aci: string) => createHmac('sha256', secret).update(['add', groupId, aci].join('\0')).digest('hex').slice(0, 32);
  function ready(): Ready | null {
    const store = ports.store(), ctx = ports.context();
    return !stopped && store && ctx.state === 'ready-for-initial-sync' ? { store, aci: ctx.aci } : null;
  }
  /** The listed GROUP chat under `ref` with its stored group (ONE chat-state read), null when not listed; throws for a malformed ref or another kind. */
  const groupOf = (ref: string): Found | null => {
    if (!isRef(ref)) throw refused();
    const m = ports.chats().listedChat(ref);
    if (!m) return null;
    if (m.kind !== 'group' || !m.groupId) throw refused();
    return m.group ? { group: m.group, names: m.names } : null;
  };
  /**
   * The shared block rule over ONE read of the account state and the linked state; an unreadable state blocks everyone (fail closed).
   * MSGR-11.247-DESKTOP nit 2: blockDecides reads only the direct conversations naming the asked aci, so each peer's flagged ones are
   * grouped once per derive and every check is O(1) with the very same answer (not O(conversations) per person).
   */
  const blockReader = (r: Ready): ((aci: string) => boolean) => {
    try {
      const versions = readAccountState(r.store).versions, flagged = new Map<string, SyncedConversation[]>();
      for (const c of readApplied(r.store)?.conversations ?? []) {
        if (c.kind !== 'direct' || !c.blocked || c.recipientAci === undefined) continue;
        const peers = flagged.get(c.recipientAci);
        if (peers) peers.push(c); else flagged.set(c.recipientAci, [c]);
      }
      return (aci) => { try { return blockDecides(versions, flagged.get(aci) ?? [], aci); } catch { return true; } };
    } catch { return () => true; }
  };
  type Person = { ref: string; aci: string; name: string };
  /**
   * The people the dialog offers NOW (one entry per person): the recent direct chats, newest first, then the offered contacts.
   * MSGR-11.247-DESKTOP nit 2: each tab stops at maxAddRows, the rows candidates() offers, so nobody past the cap is checked,
   * ref'd, asked about (the shots read) or accepted by add(): a ref for a person ranked past it on BOTH tabs was never handed out
   * and is now refused whole like any no-longer-offered ref.
   */
  function derive(r: Ready, group: SyncedGroup) {
    const recent: (Person & { at: number | null })[] = [], contacts: Person[] = [], seen = new Set<string>();
    const refOf = (aci: string) => personRef(group.groupId, aci);
    const clamp = (name: string) => (name.trim() === '' ? 'Unknown' : name.slice(0, 1024)), blocked = blockReader(r);
    const direct = ports.chats().members().filter((m) => m.row.kind === 'direct' && m.aci !== null && m.aci !== r.aci)
      .sort((a, b) => (b.row.lastActivityAt ?? -1) - (a.row.lastActivityAt ?? -1));
    for (const m of direct) {
      if (recent.length >= maxAddRows) break;
      const aci = m.aci as string;
      if (seen.has(aci) || blocked(aci)) continue;
      seen.add(aci);
      recent.push({ ref: refOf(aci), aci, name: clamp(m.row.title), at: m.row.lastActivityAt });
    }
    const offered = ports.chats().contacts(), acis = ports.chats().offeredAcis(offered.map((c) => c.ref));
    if (acis) {
      const done = new Set<string>();
      for (const [i, c] of offered.entries()) {
        if (contacts.length >= maxAddRows) break;
        const aci = acis[i] as string;
        if (aci === r.aci || done.has(aci) || blocked(aci)) continue;
        done.add(aci);
        contacts.push({ ref: refOf(aci), aci, name: clamp(c.name) });
      }
    }
    const byRef = new Map<string, string>();
    for (const p of [...recent, ...contacts]) byRef.set(p.ref, p.aci);
    return { recent, contacts, byRef };
  }

  /** Writes `change(current)` over the stored group on sync.ts's queue, unless the stored copy is already at `revision` or newer. */
  const applyGroup = (r: Ready, groupId: string, revision: number, change: (g: SyncedGroup) => SyncedGroup) => ports.exclusive(async () => {
    const applied = readApplied(r.store), current = applied?.groups.find((g) => g.groupId === groupId);
    if (!applied || !current || current.revision >= revision) return false;
    await r.store.put('profile', 'linked-state', { ...applied, groups: applied.groups.map((g) => (g.groupId === groupId ? { ...change(current), revision } : g)) });
    return true;
  });
  /** An answered change that left the sealed state alone keeps the avatar this computer knew for the previous revision. */
  const carryInfo = async (r: Ready, groupId: string, from: number, to: number) => {
    try {
      const info = readInfoRecord(r.store, groupId);
      if (info?.revision === from) await r.store.put('inbox', infoRecordId(groupId), { format: infoFormat, revision: to, avatarAttachmentId: info.avatarAttachmentId });
    } catch { /* an unreadable info record is left alone */ }
  };
  /** Applies a relay record whole, only when its sealed state authenticates under the held key; false when it does not (nothing applied). */
  const applyRecord = async (r: Ready, group: SyncedGroup, record: GroupRecord): Promise<boolean> => {
    const key = Buffer.from(group.key, 'base64');
    try {
      const state = openGroupState(record.stateCiphertext, key);
      if (!state) return false; // fail closed: an unauthenticated record changes nothing
      await applyGroup(r, group.groupId, record.revision, (g) => {
        const { name: _name, ...rest } = g;
        return { ...rest, ...(state.name.trim() ? { name: state.name } : {}), description: state.description, timerSeconds: state.timerSeconds,
          permissions: record.permissions, inviteLinkApproval: record.inviteLinkApproval, members: record.members };
      });
      await carryInfo(r, group.groupId, group.revision, record.revision);
      return true;
    } finally { key.fill(0); }
  };
  /** The "You added ..." sentence from ONE names() answer for every added aci. */
  const noticeOf = (added: readonly string[], names: (acis: readonly string[]) => ReadonlyMap<string, string>) => {
    const named = names(added);
    return addedRowText(added.map((aci) => named.get(aci)));
  };
  /** After the roster holds the added people: the one deterministic history row, then the groupKey to ONLY them. True once the key left.
   *  The row is best effort: a history write that fails never holds the key hand-off or the journal's end (the retry's id is the same). */
  async function finish(r: Ready, record: AddRecord, revision: number): Promise<boolean> {
    const held = readApplied(r.store)?.groups.find((g) => g.groupId === record.groupId);
    if (!held) return true; // the group is gone from this computer: nothing to show or hand over
    const history = ports.history(), chat = ports.chats().members().find((m) => m.groupId === record.groupId);
    if (history && chat) {
      try {
        await history.recordMessageHistory([{ conversationId: chat.id, id: `system-added:${record.groupId}:${record.revision + 1}`, at: ports.now(), outgoing: false,
          text: '', expiresAt: null, notice: noticeOf(record.added, (acis) => ports.chats().memberNames(acis)) }]);
      } catch { /* no row; the key and the journal still go on */ }
    }
    const key = Buffer.from(held.key, 'base64');
    try { return await handOffGroupKey(ports, record.groupId, key, revision, record.added); } finally { key.fill(0); }
  }
  /** Settles a journalled add against the relay record (ONE GET); true when the journal ended, false when it must stay. */
  async function settle(r: Ready, client: GroupsClient, record: AddRecord): Promise<boolean> {
    const fresh = await client.get(record.groupId);
    if (fresh.state === 'offline' || (fresh.state === 'forbidden' && fresh.notMember !== true)) return false;
    const held = readApplied(r.store)?.groups.find((g) => g.groupId === record.groupId);
    if (fresh.state === 'found' && held && fresh.record.revision > record.revision && record.added.every((aci) => fresh.record.members.some((m) => m.aci === aci))) {
      if (!(await applyRecord(r, held, fresh.record))) return false; // not authenticated: keep, apply nothing
      if (!(await finish(r, record, fresh.record.revision))) return false;
    }
    await r.store.put('inbox', addRecordId, null);
    return true;
  }
  const answer = (state: AddState, notice = ''): AddAnswer => Object.freeze({ state, notice });

  return Object.freeze({
    /** The Add members dialog's people for the listed group; `found` false when it is not listed or this account is not on it. */
    candidates(ref: string): AddCandidates {
      if (!isRef(ref)) throw refused();
      const none = Object.freeze({ found: false, allowed: false, rows: Object.freeze([]) });
      const r = ready();
      if (!r) return none;
      let found: Found | null;
      try { found = groupOf(ref); } catch (error) { if ((error as Error).message === 'group refused') throw error; return none; }
      if (!found || !found.group.members.some((m) => m.aci === r.aci)) return none;
      const { group } = found;
      if (!mayAdd(group, r.aci)) return Object.freeze({ found: true, allowed: false, rows: Object.freeze([]) });
      const roster = new Set(group.members.map((m) => m.aci)), now = ports.now();
      const { recent, contacts } = derive(r, group);
      // MSGR-33.8-DESKTOP: ONE allowsShots() read over the deduped people (chats-boundary.ts's rule); only a Set answer marks anyone.
      let shots: ReadonlySet<string> = new Set();
      try {
        const answer = ports.shots?.()?.allowsShots([...new Set([...recent, ...contacts].map((p) => p.aci))]);
        if (answer instanceof Set) shots = answer;
      } catch { /* nobody shows the dot */ }
      const rows: AddRow[] = [
        ...recent.slice(0, maxAddRows).map((p) => ({ ref: p.ref, name: p.name, tab: 'recent' as const, member: roster.has(p.aci),
          line: roster.has(p.aci) ? alreadyMember : recency(p.at, now), allowsShots: shots.has(p.aci) })),
        ...contacts.slice(0, maxAddRows).map((p) => ({ ref: p.ref, name: p.name, tab: 'contacts' as const, member: roster.has(p.aci),
          line: roster.has(p.aci) ? alreadyMember : inContacts, allowsShots: shots.has(p.aci) })),
      ].map((row) => Object.freeze(row));
      return Object.freeze({ found: true, allowed: true, rows: Object.freeze(rows) });
    },
    /** Adds the people under `refs` (distinct per-launch refs candidates() handed out) to the listed group; see the header. */
    add(ref: string, refs: readonly string[]): Promise<AddAnswer> {
      if (!isRef(ref) || !Array.isArray(refs) || refs.length < 1 || refs.length >= maxGroupMembers || !refs.every(isRef) || new Set(refs).size !== refs.length) throw refused();
      return serial(async () => {
        const r = ready();
        if (!r || !ports.history() || !ports.lane()) return answer('unavailable');
        try {
          let found = groupOf(ref);
          if (!found || !found.group.members.some((m) => m.aci === r.aci)) return answer('unavailable');
          // THE privileged check: this account's role and the addMembers level from the STORED roster, before anything that could reach the network.
          if (!mayAdd(found.group, r.aci)) return answer('forbidden');
          const pending = readAddRecord(r.store);
          if (pending !== null) {
            const client = ports.client();
            if (!client || !(await settle(r, client, pending))) return answer('unavailable');
            found = groupOf(ref); // the settled journal may have changed this very group
            if (!found || !mayAdd(found.group, r.aci)) return answer(found ? 'forbidden' : 'unavailable');
          }
          const { group } = found, { byRef } = derive(r, group);
          const added = refs.map((p) => byRef.get(p));
          if (!added.every((aci): aci is string => aci !== undefined)) throw refused(); // unknown, now-blocked or no longer offered: refused whole
          if (added.some((aci) => group.members.some((m) => m.aci === aci))) return answer('stale');
          if (group.members.length + added.length > maxGroupMembers) return answer('invalid');
          const client = ports.client();
          if (!client) return answer('offline');
          const record: AddRecord = { format: addFormat, groupId: group.groupId, revision: group.revision, added };
          await r.store.put('inbox', addRecordId, record); // durable BEFORE the PATCH
          const next: RosterMember[] = [...group.members, ...added.map((aci) => ({ aci, role: 'member' as const }))];
          const patched = await client.patch(group.groupId, encodeMembersPatchBody(group.revision, next));
          if (patched.state === 'offline') return answer('offline'); // the journal stays; resume() settles it against the record
          if (patched.state === 'saved') {
            await applyGroup(r, group.groupId, patched.revision, (g) => ({ ...g,
              members: [...g.members, ...added.filter((aci) => !g.members.some((m) => m.aci === aci)).map((aci) => ({ aci, role: 'member' as const }))] }));
            await carryInfo(r, group.groupId, group.revision, patched.revision);
            if (await finish(r, record, patched.revision)) await r.store.put('inbox', addRecordId, null);
            return answer('added', noticeOf(record.added, found.names));
          }
          if (patched.state === 'stale') {
            const fresh = await client.get(group.groupId);
            if (fresh.state === 'found') await applyRecord(r, group, fresh.record);
          }
          await r.store.put('inbox', addRecordId, null);
          return answer(patched.state);
        } catch (error) { if ((error as Error).message === 'group refused') throw error; return answer('unavailable'); }
      });
    },
    /** Settles a journalled add whose PATCH went unanswered (every authenticated reconnect); nothing when none. */
    resume(): Promise<boolean | null> {
      return serial(async () => {
        const r = ready(), client = ports.client();
        if (!r || !client) return null;
        let pending: AddRecord | null;
        try { pending = readAddRecord(r.store); } catch { return null; }
        return pending === null ? null : settle(r, client, pending);
      }).catch(() => null);
    },
    async settled(): Promise<void> { await queue.catch(() => undefined); },
    async stop(): Promise<void> { stopped = true; await queue.catch(() => undefined); },
  });
}
export type GroupAdder = ReturnType<typeof createGroupAdder>;

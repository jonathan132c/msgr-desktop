import type { LinkedEvent } from './account-sync-codec.js';
import { ownShotsRequired, readAccountState, shotsReqKey } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { ChatMember } from './chats.js';
import type { GroupRecord } from './groups-codec.js';
import { encodeScreenshotPatchBody } from './groups-codec.js';
import type { GroupsClient } from './groups-ports.js';
import type { Groups } from './groups.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import { encodeScreenshotPolicy, type PeerScreenshotPolicy } from './messages-codec.js';
import type { PinLane } from './pins.js';
import { unknownLabel } from './quotes.js';
import type { ScreenshotLock } from './screenshot-lock.js';
import { adminsOnlyNote, bannerText, directLockBody, groupLockBody, lockTitle, type ScreenshotStatus, type SetState } from './screenshot-security.js';
import type { ScreenshotState } from './screenshot-state.js';
import type { MessageSearch } from './search-api.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * Requiring screenshot blocking (MSGR-33.11-DESKTOP), main process only; every send runs here, behind the screenshots.set capability,
 * and every decision is re-derived from stored state, never from the renderer. Nothing here logs.
 *   - setDirect(rowRef, on): the listed DIRECT chat's row is re-derived NOW. ONE published sentSync screenshotPolicy through
 *     account-sync.ts emit (applied locally first: the account-state key shotsreq:<peer>, the "You required ..." row), then ONE
 *     screenshotPolicy 1:1 to the peer's devices over messages.ts pinLane() (the outbox lane; never to this account's own devices
 *     and never as a sentSync to the peer). The same value again is `unchanged` and sends nothing. ownRequired(peer) is what
 *     messages.ts stamps on every later outgoing 1:1 text so a peer that lost its state relearns it.
 *   - received(aci, doc): moves ONLY the peer's direction (screenshot-state.ts peers), newest by timestamp (an equal or older one
 *     changes nothing, so does a text without the field); a value CHANGE writes "<Name> requires / stopped requiring screenshot
 *     blocking" (Name = the chat's title by the quotes.ts rule, else Unknown, never an aci), once, with no notification and no unread.
 *     relearn(aci, ts): a text that carries the field raises the peer's requirement to true when newer, with no row.
 *   - setGroup(rowRef, on): THE privileged check first: this account's role is re-derived from the STORED roster and a non-admin
 *     is `forbidden` with ZERO network calls, whatever the renderer sent (forged IPC included). Then ONE PATCH at the stored
 *     revision: 200 applies (the answered revision into the applied group, the flag, the "You ..." row), 403 `forbidden` with the
 *     note, 409 ONE re-GET and `stale`, no answer `offline`.
 *   - observed(groupId, record): every decoded GET record (groups-ports.ts `seen`). The first sight is a silent baseline; a changed
 *     flag at a not-older revision writes "Screenshot blocking is now required / is no longer required in this group" once
 *     (id system-shots-group:<groupId>:<revision>, idempotent); the same value writes nothing.
 *   - status() of a group chat asks groups.ts info() to refresh it (at most every refreshEveryMs per group), so the flag is learned while
 *     the chat is open; until a group has been fetched its flag is unknown and it counts as off (a named gap, not a lock). No GET is
 *     added to any reconnect: the existing disband / leave / add-members request counts stay exactly as they were.
 * Off-schema state fails closed (a refusal, never an overwrite).
 * Lock order: the receive path awaits received() / relearn() ON the message lane (sync.ts exclusive), and set() waits on that same lane
 * (emit, pinLane() queue, the applied-state write), so set() never holds the queue the receive lane waits on: it has a chain of its own.
 * While this computer's group set() is in flight, observed() holds a fetch showing the value being set and replays it afterwards, so the
 * admin's "You ..." row keeps its revision's id instead of the generic group row taking it first.
 */
export type PolicyResult = 'applied' | 'unchanged';
export interface ScreenshotPolicyPorts {
  state: ScreenshotState;
  lock: Pick<ScreenshotLock, 'lockedConversation' | 'bannerFor' | 'evaluate'>;
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  /** The chats listed now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** account-sync.ts emit: applied locally first, then ONE sealed own-device send. */
  emit(event: LinkedEvent): Promise<EmitResult>;
  /** messages.ts pinLane(), or null before the message path exists. */
  lane(): Pick<PinLane, 'ready' | 'stamp' | 'queue' | 'blocked'> | null;
  /** The MSGR-6.1 relay client (groups-ports.ts); null when unconfigured (nothing leaves). */
  client(): GroupsClient | null;
  /** sync.ts exclusive(): the applied linked state is written on the initial sync's serial queue. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  history(): Pick<MessageSearch, 'recordMessageHistory'> | null;
  /** groups.ts: info() starts its bounded relay refresh of a group (fire and forget). */
  groups(): Pick<Groups, 'info'> | null;
  now(): number;
  /** MSGR-16.3-DESKTOP: the lock card's title now (screenshot-compose.ts: the no-OS-API copy, or the unverified one); absent = the no-OS-API copy. */
  lockTitle?(): string;
}
export interface ScreenshotPolicy {
  status(rowRef: string): Omit<ScreenshotStatus, 'schemaVersion' | 'found' | 'shielded' | 'lockedOpen' | 'openNote'> | null;
  set(rowRef: string, on: boolean): Promise<Readonly<{ state: SetState; note: string }>>;
  received(aci: string, doc: PeerScreenshotPolicy): Promise<PolicyResult>;
  relearn(aci: string, timestamp: number): Promise<void>;
  ownRequired(peerAci: string): boolean;
  observed(groupId: string, record: Pick<GroupRecord, 'revision' | 'blockScreenshotters'>): Promise<void>;
  settled(): Promise<void>;
}

const refused = () => new Error('screenshots refused');
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };

export function createScreenshotPolicy(ports: ScreenshotPolicyPorts): ScreenshotPolicy {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  // set()'s own chain (two rapid set() calls never interleave); nothing on the message lane ever awaits it. Both chains write the record
  // only through ports.state.update, which serializes the writes.
  let setQueue: Promise<unknown> = Promise.resolve();
  const serialSet = <T>(work: () => Promise<T>): Promise<T> => { const next = setQueue.then(work); setQueue = next.catch(() => undefined); return next; };
  type Fetched = Pick<GroupRecord, 'revision' | 'blockScreenshotters'>;
  // A group whose admin switch is in flight here (from before its PATCH until setGroup returns): a fetch showing the value being set is
  // held, not turned into the generic row, and replayed once setGroup is done. Its own row then already owns the revision's id, or, if the
  // PATCH did not apply, the held fetch is another admin's change and writes the group row as before.
  const ownSets = new Map<string, { on: boolean; held: Fetched[] }>();
  const listed = (ref: unknown): ChatMember | null => { if (!isRef(ref)) throw refused(); return ports.members().find((m) => m.row.ref === ref) ?? null; };
  const nameOf = (m: ChatMember) => m.row.title || unknownLabel;
  const own = () => { const c = ports.context(); return c.state === 'ready-for-initial-sync' ? c.aci : null; };
  /** ONE idempotent system row (a known id is never stored twice); best effort: a history failure never undoes a stored state. */
  async function notice(conversationId: string, id: string, text: string, at: number) {
    try {
      await ports.history()?.recordMessageHistory([{ conversationId, id, at, outgoing: false, text: '', expiresAt: null, notice: text }]);
    } catch { /* no row; the same id is written by the next fetch */ }
  }
  const directChat = (aci: string) => ports.members().find((m) => m.row.kind === 'direct' && m.aci === aci) ?? null;
  const groupChat = (groupId: string) => ports.members().find((m) => m.row.kind === 'group' && m.groupId === groupId) ?? null;
  const stored = (groupId: string) => { const s = ports.store(); return s ? readApplied(s)?.groups.find((g) => g.groupId === groupId) : undefined; };
  const isAdmin = (groupId: string, aci: string) => stored(groupId)?.members.some((x) => x.aci === aci && x.role === 'admin') === true;

  async function setDirect(m: ChatMember, on: boolean): Promise<SetState> {
    const lane = ports.lane(), r = lane?.ready() ?? null;
    if (!lane || !r || !m.aci || lane.blocked(r, m.aci)) return 'unavailable';
    const peer = m.aci, version = (() => { try { return readAccountState(r.store).versions[shotsReqKey(peer)]; } catch { return null; } })();
    if (version === null) return 'unavailable';
    if ((version?.[1] === '1') === on) return 'unchanged'; // nothing to change: nothing written or sent
    const timestamp = Math.max(lane.stamp(), (version?.[0] ?? -1) + 1);
    // Applied locally first (the account-state key, the row), then ONE sealed copy to this account's other devices.
    const outcome = await ports.emit({ v: 1, kind: 'sentSync', destinationAci: peer, timestamp, content: { v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on } });
    if (outcome === 'refused' || outcome === 'unlinked') return 'unavailable';
    if (outcome === 'unchanged') return 'unchanged'; // another writer already holds this or a newer state
    const doc = encodeScreenshotPolicy(on, timestamp);
    let state: string;
    try { state = await lane.queue(r, { peerAci: peer, timestamp, doc: doc.toString('base64') }); } finally { doc.fill(0); }
    return state === 'queued' || state === 'waiting' || state === 'held' ? 'applied' : 'offline';
  }

  async function setGroup(m: ChatMember, on: boolean): Promise<Readonly<{ state: SetState; note: string }>> {
    const me = own(), groupId = m.groupId, group = groupId ? stored(groupId) : undefined;
    if (!me || !groupId || !group) return { state: 'unavailable', note: '' };
    // THE privileged check: this account's role from the STORED roster, before anything that could reach the network.
    if (!isAdmin(groupId, me)) return { state: 'forbidden', note: adminsOnlyNote };
    const client = ports.client();
    if (!client) return { state: 'offline', note: '' };
    const mine = { on, held: [] as Fetched[] };
    ownSets.set(groupId, mine);
    try { return await patchGroup(m, groupId, group.revision, on, client); } finally {
      if (ownSets.get(groupId) === mine) ownSets.delete(groupId);
      for (const r of mine.held) void observed(groupId, r);
    }
  }

  async function patchGroup(m: ChatMember, groupId: string, revision: number, on: boolean, client: GroupsClient): Promise<Readonly<{ state: SetState; note: string }>> {
    const answer = await client.patch(groupId, encodeScreenshotPatchBody(revision, on));
    if (answer.state === 'forbidden') return { state: 'forbidden', note: adminsOnlyNote };
    if (answer.state === 'offline') return { state: 'offline', note: '' };
    // group-store.ts refuses a change that changes nothing (400): the relay already holds this value; the one re-GET learns it (through `seen`).
    if (answer.state === 'invalid') { await client.get(groupId); return { state: 'unchanged', note: '' }; }
    if (answer.state === 'stale') { await client.get(groupId); return { state: 'stale', note: '' }; } // the one re-GET reaches observed() through `seen`
    const store = ports.store();
    if (!store) return { state: 'unavailable', note: '' };
    // The answered revision into the applied group (nothing else changed: our PATCH was at the stored revision), then the flag and the row.
    await ports.exclusive(async () => {
      const applied = readApplied(store), current = applied?.groups.find((g) => g.groupId === groupId);
      if (!applied || !current || current.revision >= answer.revision) return;
      await store.put('profile', 'linked-state', { ...applied, groups: applied.groups.map((g) => (g.groupId === groupId ? { ...current, revision: answer.revision } : g)) });
    });
    // On set()'s own chain (set() is the only caller); notice() takes no queue, so nothing is nested.
    await notice(m.id, `system-shots-group:${groupId}:${answer.revision}`, on ? 'You required screenshot blocking' : 'You stopped requiring screenshot blocking', ports.now());
    await ports.state.update((s) => ((s.groups[groupId]?.revision ?? 0) > answer.revision ? null : { ...s, groups: { ...s.groups, [groupId]: { on, revision: answer.revision } } }));
    return { state: 'applied', note: '' };
  }

  const observed = (groupId: string, record: Fetched) => serial(async () => {
    const pending = ownSets.get(groupId);
    if (pending && pending.on === record.blockScreenshotters) { pending.held.push(record); return; } // replayed once this computer's set() is done
    const group = groupChat(groupId), s = ports.state.read(), cur = s.groups[groupId];
    if (cur && record.revision < cur.revision) return; // an older fetch changes nothing
    const flip = cur !== undefined && cur.on !== record.blockScreenshotters;
    if (cur && !flip && cur.revision === record.revision) return;
    // The row first (idempotent by its id), then the state, so an interrupted write is repeated by the next fetch, never lost.
    if (flip && group) await notice(group.id, `system-shots-group:${groupId}:${record.revision}`,
      record.blockScreenshotters ? 'Screenshot blocking is now required in this group' : 'Screenshot blocking is no longer required in this group', ports.now());
    await ports.state.update((x) => ((x.groups[groupId]?.revision ?? 0) > record.revision ? null
      : { ...x, groups: { ...x.groups, [groupId]: { on: record.blockScreenshotters, revision: record.revision } } }));
  }).catch(() => undefined);

  const refreshGroup = (ref: string) => { try { ports.groups()?.info(ref); } catch { /* a refresh that cannot start leaves the flag as it was */ } };

  return Object.freeze({
    status(rowRef: string) {
      const m = listed(rowRef), me = own();
      if (!m || !me) return null;
      const locked = ports.lock.lockedConversation(m), name = nameOf(m);
      const title = locked ? ports.lockTitle?.() ?? lockTitle : '';
      let body: Omit<ScreenshotStatus, 'schemaVersion' | 'found' | 'revision' | 'shielded' | 'lockedOpen' | 'openNote'>;
      if (m.row.kind === 'direct' && m.aci) {
        const store = ports.store(), banner = ports.lock.bannerFor(m.aci);
        body = { kind: 'direct', required: store ? ownShotsRequired(store, m.aci) : false, settable: true, locked, lockTitle: title,
          lockBody: locked ? directLockBody(name) : '', banner: banner ? bannerText(name) : '' };
      } else if (m.row.kind === 'group' && m.groupId) {
        refreshGroup(rowRef); // learns the flag (info() asks the relay at most every refreshEveryMs per group)
        let on = false;
        try { on = ports.state.read().groups[m.groupId]?.on === true; } catch { on = false; }
        body = { kind: 'group', required: on, settable: isAdmin(m.groupId, me), locked, lockTitle: title, lockBody: locked ? groupLockBody : '', banner: '' };
      } else return null;
      return Object.freeze({ ...body, revision: fnv(JSON.stringify(body)) });
    },
    set: (rowRef: string, on: boolean) => {
      if (typeof on !== 'boolean') throw refused();
      const m = listed(rowRef);
      return serialSet(async (): Promise<Readonly<{ state: SetState; note: string }>> => {
        if (!m || !own()) return { state: 'unavailable', note: '' };
        if (m.row.kind === 'direct') return { state: await setDirect(m, on), note: '' };
        if (m.row.kind === 'group') return setGroup(m, on);
        return { state: 'unavailable', note: '' };
      });
    },
    received: (aci: string, doc: PeerScreenshotPolicy) => serial(async (): Promise<PolicyResult> => {
      let changed = false as boolean;
      const wrote = await ports.state.update((s) => {
        const cur = s.peers[aci];
        if (cur && doc.timestamp <= cur.ts) return null; // a stale or unchanged document changes nothing
        changed = (cur?.on ?? false) !== doc.blockScreenshotters;
        return { ...s, peers: { ...s.peers, [aci]: { on: doc.blockScreenshotters, ts: doc.timestamp } } };
      });
      const m = changed ? directChat(aci) : null;      if (m) await notice(m.id, `system-shots-peer:${aci}:${doc.timestamp}`, `${nameOf(m)} ${doc.blockScreenshotters ? 'requires' : 'stopped requiring'} screenshot blocking`, ports.now());
      // The lock report seals on the message path's lane, which this very receive may be running on: never awaited here (the lock's own
      // queue runs it, and screenshot-compose.ts settled() waits for it).
      if (changed) void ports.lock.evaluate(aci);
      return wrote ? 'applied' : 'unchanged';
    }),
    relearn: (aci: string, timestamp: number) => serial(async () => {
      let raised = false as boolean;
      await ports.state.update((s) => {
        const cur = s.peers[aci];
        if (cur && timestamp <= cur.ts) return null;
        raised = cur?.on !== true;
        return { ...s, peers: { ...s.peers, [aci]: { on: true, ts: timestamp } } };
      });
      if (raised) void ports.lock.evaluate(aci); // as in received(): never awaited on the receive path
    }),
    ownRequired: (peerAci: string) => { const s = ports.store(); return s !== null && ownShotsRequired(s, peerAci); },
    observed,
    settled: async () => { await Promise.all([queue.catch(() => undefined), setQueue.catch(() => undefined)]); },
  });
}

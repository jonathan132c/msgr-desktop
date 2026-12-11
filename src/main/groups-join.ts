import { openGroupState, type GroupRecord } from './groups-codec.js';
import { maxCandidates, readJoins, writeJoins, type Candidate, type JoinEntry } from './groups-invite-records.js';
import type { GroupsClient } from './groups-ports.js';
import { infoFormat, infoRecordId } from './groups.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { MessageRefusal } from './messages-api.js';
import type { SyncedGroup } from './sync-codec.js';
import { readApplied, type SyncStore } from './sync.js';

/**
 * The joiner half of invite links (MSGR-15.5-DESKTOP), main process only. The behavior of record is msgr-ios GroupManager.join:
 *   - join(link): the link is parsed strictly (this computer's configured https origin, path /g/<32 hex>; anything else is
 *     `invalid` with ZERO requests), then ONE POST /v1/groups/join/<id>. `expired` (the relay's 404 "no such invite link" or a
 *     410: a reset or disabled link), `full` (409), `offline` (anything unproven) and `invalid` store NOTHING. On a 200 ONE sealed
 *     journal entry inbox/group-join msgr-group-join/1 is written and the answer is `pending` (the relay put this account on the
 *     roster as pending: an admin must approve) or `joined` (role member / admin: approval was off). A group already held with
 *     its key answers `joined` and writes nothing.
 *   - PENDING BEFORE CONTENT: nothing about the group is written into profile/linked-state, the chat list or search while there
 *     is no VERIFIED key: no conversation, roster, name or key, so no group content can be listed, opened, sent to or typed in.
 *   - keyOffered(senderAci, doc): messages.ts hands a decrypted 1:1 groupKey here (messages-group.ts handOffDocument), only
 *     for a journalled group (messages-policy.ts admits an unknown sender only while pending() is non-empty). The candidate
 *     {aci, key} is journalled FIRST (at most maxCandidates per group, the oldest dropped), then ONE detached GET verifies it.
 *   - verify: the key is applied ONLY when the relay's own record shows this account as member | admin (not pending), the
 *     offering sender an ACTIVE member of that record, and the record's sealed state AUTHENTICATES under the offered key. Then,
 *     on sync.ts's queue, the SyncedGroup (name / description / timer from the opened state, permissions, approval, roster at the
 *     record's revision) and its desktop-group-<id> conversation (requestState accepted, as groups.ts create) are written once
 *     and the journal entry is dropped. GET 403 (still pending, or refused: indistinguishable, a named gap) keeps the journal and
 *     applies nothing; a candidate that does not authenticate or whose sender is not active is DROPPED (a forged key); the handler's
 *     own 404 "no such group" drops the entry; no answer keeps everything for resume() (every authenticated reconnect).
 *   - Apply-once: a group already held is never rewritten (a replayed or second groupKey changes nothing).
 * Off-schema records fail closed and are never overwritten; group keys are zeroed after use. Nothing logs.
 */
export type JoinState = 'joined' | 'pending' | 'expired' | 'full' | 'invalid' | 'offline' | 'unavailable';
export interface GroupJoinPorts {
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  /** The MSGR-6.1 relay client (groups-ports.ts); null when unconfigured (nothing leaves: `offline`). */
  client(): GroupsClient | null;
  /** sync.ts exclusive(): the applied linked state is written on the initial sync's serial queue. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** The validated server origin an invite link names; '' when unconfigured (every link is `invalid`). */
  origin: string;
}
export type KeyOffer = Readonly<{ groupId: string; key: string; revision: number }>;
type Ready = { store: SyncStore; aci: string };

const byId = <T>(rows: readonly T[], next: T, id: (r: T) => string) =>
  [...rows.filter((r) => id(r) !== id(next)), next].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));

export function createGroupJoins(ports: GroupJoinPorts) {
  let queue: Promise<unknown> = Promise.resolve(), stopped = false;
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  function ready(): Ready | null {
    const store = ports.store(), ctx = ports.context();
    return !stopped && store && ctx.state === 'ready-for-initial-sync' ? { store, aci: ctx.aci } : null;
  }
  /** The link id a pasted link names on THIS computer's server origin, else null (strict: https, the origin's host, /g/<32 hex>, nothing else). */
  function linkIdOf(link: unknown): string | null {
    if (typeof link !== 'string' || link.length > 512 || !ports.origin) return null;
    let url: URL, base: URL;
    try { url = new URL(link); base = new URL(ports.origin); } catch { return null; }
    if (url.protocol !== 'https:' || url.host !== base.host || url.username || url.password || url.search || url.hash) return null;
    const m = /^\/g\/([0-9a-fA-F]{32})$/.exec(url.pathname);
    return m ? (m[1] as string).toLowerCase() : null;
  }
  /** The group applied from a verified record: written once on the initial sync's queue; false when the group was already held. */
  const apply = (r: Ready, record: GroupRecord, key: Buffer, state: NonNullable<ReturnType<typeof openGroupState>>) => ports.exclusive(async () => {
    const applied = readApplied(r.store);
    if (!applied) throw new Error('group state unavailable');
    if (applied.groups.some((g) => g.groupId === record.id)) return false; // apply-once
    const group: SyncedGroup = { groupId: record.id, key: key.toString('base64'), revision: record.revision, ...(state.name.trim() ? { name: state.name } : {}),
      description: state.description, timerSeconds: state.timerSeconds, permissions: record.permissions, inviteLinkApproval: record.inviteLinkApproval, members: record.members };
    const known = applied.conversations.find((c) => c.kind === 'group' && c.groupId === record.id);
    const { title: _old, ...rest } = known ?? { id: `desktop-group-${record.id}`, kind: 'group' as const, groupId: record.id, timerSeconds: state.timerSeconds,
      pinned: false, blocked: false, requestState: 'accepted' as const };
    const conversation = { ...rest, ...(group.name ? { title: group.name } : {}) };
    await r.store.put('profile', 'linked-state', { ...applied, groups: byId(applied.groups, group, (g) => g.groupId),
      conversations: byId(applied.conversations, conversation, (c) => c.id) });
    await r.store.put('inbox', infoRecordId(record.id), { format: infoFormat, revision: record.revision, avatarAttachmentId: state.avatarAttachmentId });
    return true;
  });
  const dropEntry = (r: Ready, groupId: string) => writeJoins(r.store, readJoins(r.store).filter((e) => e.groupId !== groupId));
  /** ONE GET for the journalled group, then the verification described in the header (never throws on a relay answer). */
  async function verifyOne(r: Ready, groupId: string): Promise<void> {
    const entry = readJoins(r.store).find((e) => e.groupId === groupId);
    const client = ports.client();
    if (!entry || entry.candidates.length === 0 || !client) return;
    const fresh = await client.get(groupId);
    if (fresh.state === 'missing') { if (fresh.noSuchGroup === true) await dropEntry(r, groupId); return; }
    if (fresh.state !== 'found') return; // offline, or a 403 (still pending / refused): keep the journal, apply nothing
    const record = fresh.record, mine = record.members.find((m) => m.aci === r.aci);
    if (!mine || mine.role === 'pending') return;
    for (const c of [...entry.candidates].reverse()) { // newest first
      const key = Buffer.from(c.key, 'base64');
      try {
        const state = record.members.some((m) => m.aci === c.aci && m.role !== 'pending') ? openGroupState(record.stateCiphertext, key) : null;
        if (!state) continue; // forged: dropped, never retried
        await apply(r, record, key, state);
        await dropEntry(r, groupId);
        return;
      } finally { key.fill(0); }
    }
    // Every candidate was forged (not an active member's, or its key does not open the state): all dropped, the join stays journalled.
    await writeJoins(r.store, readJoins(r.store).map((e) => (e.groupId === groupId ? { ...e, candidates: [] } : e)));
  }

  return Object.freeze({
    /** Joins the group behind a pasted invite link (see the header). A malformed link refuses nothing: it answers `invalid`. */
    join(link: string): Promise<JoinState> {
      return serial(async (): Promise<JoinState> => {
        const r = ready();
        if (!r) return 'unavailable';
        const linkId = linkIdOf(link);
        if (!linkId) return 'invalid';
        try {
          const journal = readJoins(r.store); // off-schema: refused before any request
          const client = ports.client();
          if (!client) return 'offline';
          const answer = await client.join(linkId);
          if (answer.state !== 'joined') return answer.state;
          const held = readApplied(r.store)?.groups.find((g) => g.groupId === answer.id);
          if (held && answer.role !== 'pending') return 'joined'; // already held with its key: nothing is written
          const existing = journal.find((e) => e.groupId === answer.id);
          if (!existing && journal.length >= 64) return 'unavailable';
          const entry: JoinEntry = Object.freeze({ groupId: answer.id, role: answer.role, revision: answer.revision, candidates: existing?.candidates ?? [] });
          await writeJoins(r.store, [...journal.filter((e) => e.groupId !== answer.id), entry]);
          return answer.role === 'pending' ? 'pending' : 'joined';
        } catch { return 'unavailable'; }
      });
    },
    /** The journalled group ids: messages-policy.ts admits an unknown sender's 1:1 groupKey only while this is non-empty. Unreadable = none. */
    pending(): readonly string[] {
      const store = ports.store();
      if (stopped || !store) return [];
      try { return readJoins(store).map((e) => e.groupId); } catch { return []; }
    },
    /** A decrypted groupKey from `senderAci` (after authorize-before-decrypt): journalled first, then ONE detached verification. */
    async keyOffered(senderAci: string, doc: KeyOffer): Promise<MessageRefusal | null> {
      const outcome = await serial(async (): Promise<MessageRefusal | null> => {
        const r = ready();
        if (!r) return 'unavailable';
        const journal = readJoins(r.store), entry = journal.find((e) => e.groupId === doc.groupId);
        if (!entry) return 'unknown-sender';
        const offered: Candidate = Object.freeze({ aci: senderAci, key: doc.key });
        const candidates = [...entry.candidates.filter((c) => !(c.aci === offered.aci && c.key === offered.key)), offered].slice(-maxCandidates);
        await writeJoins(r.store, journal.map((e) => (e.groupId === doc.groupId ? { ...e, candidates } : e))); // BEFORE anything else
        return null;
      }).catch((): MessageRefusal => 'unavailable');
      if (outcome === null) void serial(async () => { const r = ready(); if (r) await verifyOne(r, doc.groupId); }).catch(() => undefined);
      return outcome;
    },
    /** Verifies every journalled entry that has candidates (every authenticated reconnect). */
    resume(): Promise<void> {
      return serial(async () => {
        const r = ready();
        if (!r) return;
        for (const e of readJoins(r.store)) if (e.candidates.length > 0) await verifyOne(r, e.groupId);
      }).catch(() => undefined);
    },
    async settled(): Promise<void> { await queue.catch(() => undefined); },
    async stop(): Promise<void> { stopped = true; await queue.catch(() => undefined); },
  });
}
export type GroupJoins = ReturnType<typeof createGroupJoins>;

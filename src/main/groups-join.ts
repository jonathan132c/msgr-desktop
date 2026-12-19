import { openGroupState, type GroupRecord } from './groups-codec.js';
import { maxCandidates, maxJournalEntries, readJoins, writeJoins, type Candidate, type JoinEntry } from './groups-invite-records.js';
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
 *   - pending(senderAci): the journalled groups younger than joinTtlMs (24 h from the join); an older entry admits nobody and resume() /
 *     the verification drop it, so a refused or never-keyed join cannot keep authorize-before-decrypt open for strangers. Within that
 *     window at most maxJoinOnlySenders distinct unknown senders are admitted (an admitted one stays so); any other answers none.
 *     Residual: strangers who use up that budget before the admin's groupKey arrives strand it (refused before decryption).
 *   - keyOffered(senderAci, doc): messages.ts hands a decrypted 1:1 groupKey here (messages-group.ts handOffDocument), only
 *     for a live journalled group (messages-policy.ts admits an unknown sender only while pending() is non-empty). The candidate
 *     {aci, key} is journalled FIRST (one slot per offering aci, its newest; at most maxCandidates per group: once full, a NEW
 *     sender's offer is HELD IN MEMORY instead (MSGR-11.273-DESKTOP: one per sender, at most maxJoinOnlySenders per group, nothing
 *     evicted) and verified like a journalled one, so the approving admin's offer, which arrives AFTER approval because approve()
 *     PATCHes first, applies once the verification shows this account as a member, and the forged candidates are pruned then;
 *     residuals, named: more than maxCandidates + maxJoinOnlySenders distinct forging senders (at least 4 forging KNOWN contacts,
 *     joinOnly strangers being capped) still drop a later offer unrecorded, and a held offer is memory-only, so a relaunch before
 *     its verification loses it and the admin hands the key over only once), then a DETACHED GET
 *     verifies it: at most one in flight per group (offers meanwhile coalesce into ONE re-run), none within verifyBackoffMs of a
 *     403 for that group, ONE timer (the `timer` port) running the deferred verification when the backoff ends (resume() ignores it).
 *   - Two queues: `serial` holds only the journal's read-modify-writes and never wraps a network call (a join's POST included) or
 *     `exclusive`, so the message lane (which runs on sync.ts's `exclusive` and awaits keyOffered's write) never waits behind a
 *     relay round trip; the verifications (GET, then the apply on `exclusive`) run on their own queue, taking `serial` only around
 *     each journal write. join() reads the journal on `serial`, POSTs outside it, then re-reads and writes on `serial`.
 *   - verify: the key is applied ONLY when the relay's own record shows this account as member | admin (not pending), the
 *     offering sender an ACTIVE member of that record, and the record's sealed state AUTHENTICATES under the offered key. Then,
 *     on sync.ts's queue, the SyncedGroup (name / description / timer from the opened state, permissions, approval, roster at the
 *     record's revision) and its desktop-group-<id> conversation (requestState accepted, as groups.ts create) are written once
 *     and the journal entry is dropped. GET 403 (still pending, or refused: indistinguishable, a named gap) keeps the journal and
 *     applies nothing (until joinTtlMs); a candidate that does not authenticate or whose sender is not active is DROPPED (a forged key); the handler's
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
  /** The clock a join's journalled-at time and the 403 backoff read (ms); Date.now when absent. */
  now?: () => number;
  /** The shared timer port (fn once after ms; answers a cancel): the verification a 403 backoff deferred. An unref'd setTimeout when absent. */
  timer?: (fn: () => void, ms: number) => () => void;
}
export type KeyOffer = Readonly<{ groupId: string; key: string; revision: number }>;
type Ready = { store: SyncStore; aci: string };

const byId = <T>(rows: readonly T[], next: T, id: (r: T) => string) =>
  [...rows.filter((r) => id(r) !== id(next)), next].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));

/** A join journalled longer than this no longer admits anyone (pending() leaves it out) and resume() / verifyOne drop it. */
export const joinTtlMs = 24 * 60 * 60 * 1000;
/** After a verifying GET answered 403 (still pending or refused), no detached verification of that group for this long; resume() ignores it. */
export const verifyBackoffMs = 60_000;
/**
 * While any join is open, at most this many DISTINCT unknown senders are admitted to decryption (joinOnly), per launch; a sender once
 * admitted stays admitted (the admin's later envelopes), a new one past it is refused before decryption, and the budget renews only
 * once the window closed. It bounds the peer state (pinned identity, sessions, consumed one-time prekeys) strangers can make this
 * client write. Not a time window: an admin may approve hours later, and its groupKey must still be read.
 */
export const maxJoinOnlySenders = 2 * maxCandidates;

export function createGroupJoins(ports: GroupJoinPorts) {
  let queue: Promise<unknown> = Promise.resolve(), verifyQueue: Promise<unknown> = Promise.resolve(), stopped = false;
  const now = ports.now ?? Date.now;
  /** Journal read-modify-writes only: never wraps a network call (GET or join POST) or `exclusive`, so the message lane awaiting it cannot deadlock or wait on the relay. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  /** The verifications (GET, then the apply on `exclusive`): never awaited by the message lane. */
  const onVerify = <T>(work: () => Promise<T>): Promise<T> => { const next = verifyQueue.then(work); verifyQueue = next.catch(() => undefined); return next; };
  const timer = ports.timer ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); });
  const verifying = new Set<string>(), again = new Set<string>(), forbiddenAt = new Map<string, number>(), armed = new Set<string>();
  /** MSGR-11.273-DESKTOP nit 1: offers past the full journal slots, per group: aci -> that sender's newest Candidate (memory only, this launch). */
  const overflow = new Map<string, Map<string, Candidate>>();
  const admitted = new Set<string>(); // the distinct unknown senders pending(senderAci) admitted while the window is open (this launch)
  const live = (e: JoinEntry) => now() - e.at < joinTtlMs;
  async function settled(): Promise<void> {
    for (;;) {
      const a = queue, b = verifyQueue;
      await Promise.all([a.catch(() => undefined), b.catch(() => undefined)]);
      if (a === queue && b === verifyQueue && verifying.size === 0) return;
      if (a === queue && b === verifyQueue) await new Promise<void>((resolve) => setImmediate(resolve)); // a coalesced verification is about to queue
    }
  }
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
  /** Journal writes only, each re-reading the journal inside `serial` (never around a GET or `exclusive`). */
  const dropEntry = (r: Ready, groupId: string) => serial(() => writeJoins(r.store, readJoins(r.store).filter((e) => e.groupId !== groupId)));
  /** ONE GET for the journalled group, then the verification described in the header (never throws on a relay answer). Runs on `onVerify`. */
  async function verifyOne(r: Ready, groupId: string): Promise<void> {
    const entry = readJoins(r.store).find((e) => e.groupId === groupId);
    const client = ports.client(), extra = [...(overflow.get(groupId)?.values() ?? [])];
    if (!entry) { overflow.delete(groupId); return; }
    if ((entry.candidates.length === 0 && extra.length === 0) || !client) return;
    if (!live(entry)) { await dropEntry(r, groupId); overflow.delete(groupId); return; }
    const fresh = await client.get(groupId);
    if (fresh.state === 'forbidden') forbiddenAt.set(groupId, now()); else forbiddenAt.delete(groupId);
    if (fresh.state === 'missing') { if (fresh.noSuchGroup === true) { await dropEntry(r, groupId); overflow.delete(groupId); } return; }
    if (fresh.state !== 'found') return; // offline, or a 403 (still pending / refused): keep the journal, apply nothing
    const record = fresh.record, mine = record.members.find((m) => m.aci === r.aci);
    if (!mine || mine.role === 'pending') return;
    for (const c of [...[...entry.candidates].reverse(), ...extra.reverse()]) { // newest first: the journal, then the held overflow
      const key = Buffer.from(c.key, 'base64');
      try {
        const state = record.members.some((m) => m.aci === c.aci && m.role !== 'pending') ? openGroupState(record.stateCiphertext, key) : null;
        if (!state) continue; // forged: dropped, never retried
        await apply(r, record, key, state); // on `exclusive`, outside `serial`
        await dropEntry(r, groupId);
        overflow.delete(groupId);
        return;
      } finally { key.fill(0); }
    }
    // Every candidate tried was forged (not an active member's, or its key does not open the state): those are dropped, a candidate
    // offered meanwhile stays for the next verification, and the join stays journalled.
    const tried = entry.candidates;
    await serial(() => writeJoins(r.store, readJoins(r.store).map((e) => (e.groupId === groupId
      ? { ...e, candidates: e.candidates.filter((c) => !tried.some((t) => t.aci === c.aci && t.key === c.key)) } : e))));
    const heldNow = overflow.get(groupId); // the held offers tried go too; one replaced meanwhile stays for the coalesced re-run
    for (const c of extra) if (heldNow?.get(c.aci)?.key === c.key) heldNow.delete(c.aci);
    if (heldNow?.size === 0) overflow.delete(groupId);
  }

  /** A verification the 403 backoff deferred runs once it ends (ONE armed timer per group), so a journalled or held offer is not stranded by the backoff. */
  function verifyAfter(groupId: string, ms: number): void {
    if (armed.has(groupId)) return;
    armed.add(groupId);
    timer(() => { armed.delete(groupId); if (!stopped) verifySoon(groupId); }, ms);
  }
  /** The detached verification of one group: at most one in flight per group (later offers coalesce into ONE re-run), none within the 403 backoff. */
  function verifySoon(groupId: string): void {
    if (verifying.has(groupId)) { again.add(groupId); return; }
    verifying.add(groupId);
    void onVerify(async () => {
      do {
        again.delete(groupId);
        const r = ready(), at = forbiddenAt.get(groupId);
        if (!r) return;
        if (at !== undefined && now() - at < verifyBackoffMs) { verifyAfter(groupId, verifyBackoffMs - (now() - at)); return; }
        await verifyOne(r, groupId);
      } while (again.has(groupId));
    }).catch(() => undefined).finally(() => { verifying.delete(groupId); again.delete(groupId); });
  }

  return Object.freeze({
    /** Joins the group behind a pasted invite link (see the header). A malformed link refuses nothing: it answers `invalid`. */
    async join(link: string): Promise<JoinState> {
      const r = ready();
      if (!r) return 'unavailable';
      const linkId = linkIdOf(link);
      if (!linkId) return 'invalid';
      try {
        await serial(async () => { readJoins(r.store); }); // off-schema: refused before any request
        const client = ports.client();
        if (!client) return 'offline';
        // The relay POST runs OUTSIDE `serial`, so keyOffered's journal write on the message lane never waits behind it. Two joins of
        // the same link may both POST (the relay's join is idempotent); each writes the entry below from a fresh read.
        const answer = await client.join(linkId);
        if (answer.state !== 'joined') return answer.state;
        return await serial(async (): Promise<JoinState> => {
          if (!ready()) return 'unavailable';
          const journal = readJoins(r.store); // RE-READ: an offer may have been journalled while the POST was in flight
          const held = readApplied(r.store)?.groups.find((g) => g.groupId === answer.id);
          if (held && answer.role !== 'pending') return 'joined'; // already held with its key: nothing is written
          const existing = journal.find((e) => e.groupId === answer.id);
          if (!existing && journal.length >= maxJournalEntries) return 'unavailable';
          const entry: JoinEntry = Object.freeze({ groupId: answer.id, role: answer.role, revision: answer.revision, at: now(), candidates: existing?.candidates ?? [] });
          await writeJoins(r.store, [...journal.filter((e) => e.groupId !== answer.id), entry]);
          return answer.role === 'pending' ? 'pending' : 'joined';
        });
      } catch { return 'unavailable'; }
    },
    /**
     * The journalled group ids younger than joinTtlMs: messages-policy.ts admits an unknown sender's 1:1 envelope to decryption only while
     * this is non-empty for that sender. With `senderAci` (messages.ts, unknown-sender branch only) a sender is admitted when it already
     * was or fewer than maxJoinOnlySenders distinct senders were; otherwise none. No argument: the ids, admitting nobody. Unreadable = none.
     */
    pending(senderAci?: string): readonly string[] {
      const store = ports.store();
      if (stopped || !store) return [];
      let ids: string[];
      try { ids = readJoins(store).filter(live).map((e) => e.groupId); } catch { return []; }
      if (ids.length === 0) { admitted.clear(); return []; } // the window closed: the next join opens a fresh budget
      if (senderAci === undefined || admitted.has(senderAci)) return ids;
      if (admitted.size >= maxJoinOnlySenders) return []; // a new stranger past the budget: refused before decryption
      admitted.add(senderAci);
      return ids;
    },
    /** A decrypted groupKey from `senderAci` (after authorize-before-decrypt): journalled first, then a detached verification (see verifySoon). */
    async keyOffered(senderAci: string, doc: KeyOffer): Promise<MessageRefusal | null> {
      // Only the journal write is awaited here, on `serial`, which never waits for a GET or for `exclusive` (the lane this runs on).
      const outcome = await serial(async (): Promise<MessageRefusal | 'recorded' | 'held' | 'full'> => {
        const r = ready();
        if (!r) return 'unavailable';
        const journal = readJoins(r.store), entry = journal.find((e) => e.groupId === doc.groupId);
        if (!entry || !live(entry)) return 'unknown-sender';
        const offered: Candidate = Object.freeze({ aci: senderAci, key: doc.key });
        // One slot per offering aci (its newest offer). Full slots take no new sender and evict nobody (an earlier candidate, the approving
        // admin's among them, stays). MSGR-11.273-DESKTOP nit 1: the new offer is HELD in memory (one per sender, at most maxJoinOnlySenders
        // per group; past that it is dropped unrecorded, a named residual) and verified like a journalled one, so forgers that filled
        // every slot before the approval cannot strand the admin's only groupKey.
        const others = entry.candidates.filter((c) => c.aci !== offered.aci);
        if (others.length >= maxCandidates) {
          const mine = overflow.get(doc.groupId) ?? new Map<string, Candidate>();
          if (!mine.has(offered.aci) && mine.size >= maxJoinOnlySenders) return 'full';
          mine.delete(offered.aci); // newest last
          overflow.set(doc.groupId, mine.set(offered.aci, offered));
          return 'held';
        }
        overflow.get(doc.groupId)?.delete(offered.aci); // a slot is free for this sender again: the journal holds its newest
        await writeJoins(r.store, journal.map((e) => (e.groupId === doc.groupId ? { ...e, candidates: [...others, offered] } : e))); // BEFORE anything else
        return 'recorded';
      }).catch((): MessageRefusal => 'unavailable');
      if (outcome === 'recorded' || outcome === 'held') verifySoon(doc.groupId);
      return outcome === 'recorded' || outcome === 'held' || outcome === 'full' ? null : outcome;
    },
    /** Drops expired joins, then verifies every live entry that has candidates (every authenticated reconnect; the 403 backoff does not apply). */
    resume(): Promise<void> {
      return onVerify(async () => {
        const r = ready();
        if (!r) return;
        const live = await serial(async () => {
          const journal = readJoins(r.store), kept = journal.filter((e) => now() - e.at < joinTtlMs);
          if (kept.length !== journal.length) await writeJoins(r.store, kept);
          return kept;
        });
        for (const id of [...overflow.keys()]) if (!live.some((e) => e.groupId === id)) overflow.delete(id); // a dropped or expired join keeps nothing
        for (const e of live) if (e.candidates.length > 0 || overflow.has(e.groupId)) await verifyOne(r, e.groupId);
      }).catch(() => undefined);
    },
    settled,
    async stop(): Promise<void> { stopped = true; await settled(); overflow.clear(); },
  });
}
export type GroupJoins = ReturnType<typeof createGroupJoins>;

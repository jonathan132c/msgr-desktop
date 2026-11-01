import { maxBatchMessages, maxDeviceId, maxGroupMessages, type DeliveredEnvelope, type GroupOutgoingMessage, type OutgoingMessage,
  type SendAnswer } from './delivery-codec.js';
import type { DraftScope, LinkedEvent } from './account-sync-codec.js';
import type { EmitResult } from './account-sync.js';
import { draftKey, messageKey, readAccountState, type DraftPort } from './account-sync-reducers.js';
import type { ChatMember, Chats } from './chats.js';
import type { PeerSessions } from './link-native.js';
import { decodePeerDocument, encodeDistribution, encodeText, maxSendLength } from './messages-codec.js';
import { maxDraftLength, type Mailbox } from './outbox.js';
import { messageRef, type MessageSearch } from './search.js';
import { readApplied, syncNamespace, type Ready, type SyncPorts } from './sync.js';

/**
 * Encrypted 1:1 and group text (MSGR-14.1-DESKTOP), main process only, over the shared Signal wire contracts (msgr-ios
 * docs/content-schema.md: MSGR-4.6-IOS text, MSGR-6.3-IOS group sender keys, MSGR-7.3-IOS sentSync). The renderer reaches it
 * only through messages-boundary.ts by the chat list's opaque row refs; no aci, conversation id or key ever crosses.
 *   - send: the relayed row ref is re-derived against the chats listed NOW (chats.ts members()); the text is written to the
 *     on-device history (search.ts recordMessageHistory, id <own aci>:<timestamp>) and the chat's activity first, the
 *     chat's draft cleared, then the canonical padded text is sealed with the PEER session (link-native.ts peerSessions) to
 *     every device of the persisted per-peer set (initially device 1) and queued as ONE PUT /v1/messages/<peer aci> outbox
 *     entry (envelope type prekey / ciphertext, id prefix message-). A session is installed only from a GET
 *     /v1/keys/<peer aci>/<deviceId> bundle, under the peer's pinned identity. The set is corrected only from the server's
 *     409 (missing added, extra dropped) / 410 (stale re-installed) answers to OUR entries, with a bounded immediate
 *     re-send; the refused entry stays parked like any parked send. A text that could not be sealed or queued (offline when a
 *     session must be installed) is retained in this module's sealed record and re-sent on resume() (every authenticated
 *     (re)connect) and after any 200 answer. Finally the account's other devices get the published MSGR-7.3-IOS sentSync
 *     through account-sync.ts emit (Note to Self: the sentSync only).
 *   - group send (MSGR-6.3-IOS over MSGR-6.1-SERVER PUT /v1/groups/:id/messages): only to a synced, unblocked group this
 *     account is an active member of (else `unsupported`, nothing written). The roster is the synced group's active members,
 *     corrected only from the group route's 409 answers to OUR group entries (persisted in `rosters`). Every member device
 *     that does not yet hold this device's sender key first gets the senderKeyDistribution 1:1 (the peer path above, so a
 *     session is installed only from a bundle under the pinned identity; recorded in `distributed`, dropped for a device a
 *     410 names); then the padded text is groupEncrypt-ed ONCE and queued as ONE group outbox entry addressing every device
 *     of every active member (this account's other devices included, as the server requires; this device omitted), envelope
 *     type `ciphertext`, registration ids from the held session (else the device's bundle). Only a member device that
 *     processed the hand-off can open it. 409 (missing added, extra dropped; an aci with every device extra leaves the
 *     roster) / 410 (stale: re-handed-off) correct it with the same bounded re-send; offline it is retained like a 1:1 text.
 *     Named gaps: no sentSync (the published MSGR-7.3-IOS inventory has no group destination), and this account's other
 *     devices get no hand-off of this device's sender key (no own-device kind carries one), so the phone receives the copy
 *     the server requires but cannot open it; sender-key rotation on a member's removal is the group-management ticket's.
 *   - receive: every pushed envelope of type prekey / ciphertext the delivery session persisted (the encrypted inbox is
 *     the durable source; own replay cursor + bounded guid window, as sync.ts) is authorized BEFORE decryption: never from
 *     this account's own aci (own devices use `sync`, sync.ts), never from a blocked peer, and only from a peer this
 *     computer knows (a direct conversation, a pending request's peer, or a member of a synced group: the 1:1 sender-key
 *     hand-off); a group envelope only from a member of that synced, unblocked group. A refusal before decryption writes
 *     nothing. Then libsignal decrypts it (`identity` vs `decrypt`, distinct); a text lands in the history of ITS chat
 *     (id <sender aci>:<timestamp>, so a redelivery under a new guid, a replay or a resent entry renders once) and the
 *     chat's activity (unread + 1); a senderKeyDistribution is stored for its group; anything else is `unsupported`.
 *   - drafts: per chat in outbox.ts msgr-drafts/1, by row ref; each change also leaves as ONE desktop-PROPOSED draftSync
 *     (account-sync-codec.ts, msgr-linked-draft-v1) through emit, coalesced per chat, stamped past the stored version.
 * All session use runs on the initial sync's serial queue (`exclusive`), never nested in an emit. Nothing logs.
 */
export const messagesRecordId = 'messages', messagesFormat = 'msgr-messages/1';
/** Every message outbox entry id starts with this; answered() acts only on such entries. */
export const messageIdPrefix = 'message-';
export const maxImmediateResends = 4, rememberedSends = 64, maxRetained = 256, rememberedEnvelopes = 256, maxPeers = 5000;
export const messageRefusals = Object.freeze(['foreign-sender', 'unknown-sender', 'blocked', 'identity', 'decrypt', 'malformed', 'unsupported',
  'session-failed', 'foreign-identity', 'network', 'unavailable'] as const);
export type MessageRefusal = (typeof messageRefusals)[number];
export type SendState = 'queued' | 'waiting' | 'unsupported' | 'unavailable';
export type SendResult = Readonly<{ state: SendState; messageRef: string }>;
type Retained = { peerAci: string; timestamp: number; doc: string };
type RetainedGroup = { groupId: string; timestamp: number; doc: string };
type Outbound = Retained | RetainedGroup;
type Progress = { format: typeof messagesFormat; devices: Record<string, number[]>; refresh: Record<string, number[]>; sends: number;
  outbound: Outbound[]; processed: string[]; cursor: string | null; rosters: Record<string, string[]>; distributed: Record<string, string[]> };
export const maxGroups = 1000, maxRoster = 1000;
export interface MessagePorts extends Pick<SyncPorts, 'context' | 'store' | 'fetchBundle' | 'enqueue' | 'received' | 'now'> {
  /** The peer session layer for this linked device over this store (link-native.ts peerSessions), or null. */
  peers(ready: Ready): PeerSessions | null;
  history(): Pick<MessageSearch, 'recordMessageHistory'> | null;
  chats(): Pick<Chats, 'members' | 'recordConversationActivity' | 'activity'> | null;
  mailbox(): Pick<Mailbox, 'saveDraft' | 'drafts'> | null;
  /** account-sync.ts emit: a change made here, applied locally then sent to this account's other devices. */
  emit(event: LinkedEvent): Promise<EmitResult>;
  /** The initial sync's serial queue (sync.ts exclusive). */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
}
export interface Messages {
  /** Sends `text` to the listed chat `rowRef`; throws on an unknown ref or an empty/oversized text (refused whole). */
  send(rowRef: string, text: string): Promise<SendResult>;
  /** The chat's saved draft ('' when none); null when `rowRef` is not a chat listed now. */
  draft(rowRef: string): string | null;
  /** Saves (or clears with '') the chat's draft and syncs it; throws on an unknown ref or an oversized text. */
  saveDraft(rowRef: string, text: string): Promise<boolean>;
  /** Where an applied draftSync lands (account-sync.ts drafts port). */
  draftPort(): DraftPort;
  /** Replays every not-yet-handled message envelope of the inbox (after the persisted cursor). */
  start(): Promise<void>;
  /** The delivery session's hook: one envelope persisted to the inbox. */
  received(envelope: DeliveredEnvelope): void;
  /** The delivery session's hook: the server's answer to one flushed entry (only our message- entries count; `group` = a group batch). */
  answered(entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer): void;
  /** Re-sends retained texts (main.ts: on every authenticated (re)connect). */
  resume(): Promise<void>;
  refusals(): Readonly<Record<MessageRefusal, number>>;
  settled(): Promise<void>;
  stop(): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const device = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= maxDeviceId;
const deviceList = (v: unknown): v is number[] => Array.isArray(v) && v.length <= maxBatchMessages && v.every(device);
const perPeer = (v: unknown): v is Record<string, number[]> => isObject(v) && Object.keys(v).length <= maxPeers && Object.values(v).every(deviceList);
const retained = (v: unknown): v is Outbound => isObject(v) && Number.isSafeInteger(v.timestamp) && typeof v.doc === 'string'
  && ((Object.keys(v).join() === 'peerAci,timestamp,doc' && typeof v.peerAci === 'string')
    || (Object.keys(v).join() === 'groupId,timestamp,doc' && typeof v.groupId === 'string'));
const isGroupItem = (o: Outbound): o is RetainedGroup => 'groupId' in o;
const sameItem = (a: Outbound, b: Outbound) => a.timestamp === b.timestamp
  && (isGroupItem(a) ? isGroupItem(b) && a.groupId === b.groupId : !isGroupItem(b) && a.peerAci === b.peerAci);
const perGroup = (v: unknown): v is Record<string, string[]> => isObject(v) && Object.keys(v).length <= maxGroups
  && Object.values(v).every((l) => Array.isArray(l) && l.length <= maxRoster * 8 && l.every((s) => typeof s === 'string'));
const sortedSet = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);
const empty = (): Progress => ({ format: messagesFormat, devices: {}, refresh: {}, sends: 0, outbound: [], processed: [], cursor: null, rosters: {}, distributed: {} });
/** missing -> empty; off-schema -> throws (fail closed, never overwritten). */
export function readMessagesProgress(store: Pick<Ready['store'], 'get'>): Progress {
  const v = store.get(syncNamespace, messagesRecordId);
  if (v === undefined) return empty();
  if (!isObject(v) || Object.keys(v).join() !== 'format,devices,refresh,sends,outbound,processed,cursor,rosters,distributed' || v.format !== messagesFormat
    || !perPeer(v.devices) || !perPeer(v.refresh) || !Number.isSafeInteger(v.sends) || !Array.isArray(v.outbound) || v.outbound.length > maxRetained
    || !v.outbound.every(retained) || !Array.isArray(v.processed) || !v.processed.every((g) => typeof g === 'string')
    || !(v.cursor === null || typeof v.cursor === 'string') || !perGroup(v.rosters) || !perGroup(v.distributed)) throw new Error('message state unreadable');
  return structuredClone(v) as unknown as Progress;
}

export function createMessages(ports: MessagePorts): Messages {
  let stopped = false, immediate = 0, lastSent = 0, gap = true, handled: string | null = null;
  const inFlight = new Set<Promise<unknown>>();
  const counts = Object.fromEntries(messageRefusals.map((r) => [r, 0])) as Record<MessageRefusal, number>;
  const sent = new Map<string, Outbound>();
  const track = <T>(p: Promise<T>) => { inFlight.add(p); void p.finally(() => inFlight.delete(p)).catch(() => undefined); return p; };
  const lane = <T>(work: () => Promise<T>): Promise<T> => (stopped ? Promise.reject(new Error('messages stopped')) : track(ports.exclusive(work)));
  const ready = (): Ready | null => {
    const ctx = ports.context(), store = ports.store();
    return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null;
  };
  const members = (): readonly ChatMember[] => { try { return ports.chats()?.members() ?? []; } catch { return []; } };
  const member = (rowRef: string) => (typeof rowRef === 'string' && /^[0-9a-f]{32}$/.test(rowRef) ? members().find((m) => m.row.ref === rowRef) ?? null : null);
  const scopeOf = (m: ChatMember, own: string): [DraftScope, string] | null => (m.row.kind === 'group' ? (m.groupId ? ['group', m.groupId] : null)
    : m.row.kind === 'noteToSelf' ? ['noteToSelf', own] : m.aci ? ['direct', m.aci] : null);
  const save = (r: Ready, progress: Progress) => r.store.put(syncNamespace, messagesRecordId, progress);

  /** Seals `item` to every device of its peer and queues ONE outbox entry; false when nothing could be queued. Runs on the lane. */
  async function deliver(r: Ready, item: Retained): Promise<boolean> {
    const peers = ports.peers(r);
    if (!peers) { counts['session-failed']++; return false; }
    const before = readMessagesProgress(r.store), aci = item.peerAci, devices = before.devices[aci] ?? [1], refresh = before.refresh[aci] ?? [];
    for (const d of devices) {
      if (!refresh.includes(d) && await peers.hasSession(aci, d)) continue;
      const bundle = await ports.fetchBundle(r.ctx.deviceAuth(), aci, d).catch(() => null);
      if (!bundle) { counts.network++; return false; }
      const installed = await peers.install(aci, bundle);
      if (installed !== 'installed') { counts[installed === 'foreign-identity' ? 'foreign-identity' : 'session-failed']++; return false; }
    }
    const doc = Buffer.from(item.doc, 'base64'), messages: OutgoingMessage[] = [];
    for (const d of devices) {
      const sealed = await peers.seal(aci, d, doc);
      if (!sealed) { counts['session-failed']++; return false; }
      messages.push({ destinationDeviceId: d, destinationRegistrationId: sealed.registrationId, type: sealed.type, content: sealed.content });
    }
    doc.fill(0);
    const id = `${messageIdPrefix}${item.timestamp}-${before.sends + 1}`;
    try { await ports.enqueue({ id, destinationAci: aci, timestamp: item.timestamp, messages }); } catch { counts.network++; return false; }
    sent.set(id, item);
    for (const old of [...sent.keys()].slice(0, Math.max(0, sent.size - rememberedSends))) sent.delete(old);
    const progress = readMessagesProgress(r.store);
    progress.sends++;
    progress.refresh[aci] = (progress.refresh[aci] ?? []).filter((d) => !devices.includes(d));
    if (progress.refresh[aci].length === 0) delete progress.refresh[aci];
    progress.outbound = progress.outbound.filter((o) => !sameItem(o, item));
    await save(r, progress);
    return true;
  }
  /** The group's active member acis: the persisted (server-corrected) roster, else the synced group's; null when unknown. */
  function rosterOf(r: Ready, progress: Progress, groupId: string): string[] | null {
    if (progress.rosters[groupId]) return progress.rosters[groupId];
    let group: NonNullable<ReturnType<typeof readApplied>>['groups'][number] | undefined;
    try { group = readApplied(r.store)?.groups.find((g) => g.groupId === groupId); } catch { return null; }
    return group ? group.members.filter((m) => m.role !== 'pending').map((m) => m.aci) : null;
  }
  const devicesOf = (progress: Progress, aci: string) => progress.devices[aci] ?? [1];
  /** A group this computer may send to: synced, its conversation unblocked, this account an active (not pending) member. */
  function sendableGroup(r: Ready, groupId: string | null | undefined): boolean {
    try {
      const applied = readApplied(r.store), group = applied?.groups.find((g) => g.groupId === groupId);
      const conv = applied?.conversations.find((c) => c.kind === 'group' && c.groupId === groupId);
      return !!group && !!conv && !conv.blocked && group.members.some((m) => m.aci === r.ctx.aci && m.role !== 'pending');
    } catch { return false; }
  }
  /**
   * Hands this device's sender key to every member device lacking it (1:1), then queues ONE group entry of the text
   * groupEncrypt-ed once; false when nothing could be queued yet (retained). Runs on the lane.
   */
  async function deliverGroup(r: Ready, item: RetainedGroup): Promise<boolean> {
    const peers = ports.peers(r);
    if (!peers) { counts['session-failed']++; return false; }
    const own = r.ctx.aci, groupId = item.groupId, before = readMessagesProgress(r.store), roster = rosterOf(r, before, groupId);
    const drop = async () => { counts.unsupported++; const p = readMessagesProgress(r.store); p.outbound = p.outbound.filter((o) => !sameItem(o, item)); await save(r, p); return true; };
    if (!roster || roster.length > maxRoster) return drop();
    for (const aci of roster) {
      if (aci === own) continue;
      const held = new Set(readMessagesProgress(r.store).distributed[groupId] ?? []), devices = devicesOf(readMessagesProgress(r.store), aci);
      if (devices.every((d) => held.has(`${aci}.${d}`))) continue;
      const skdm = await peers.ownDistribution(groupId);
      if (!skdm) { counts['session-failed']++; return false; }
      const doc = encodeDistribution(groupId, skdm), handoff: Retained = { peerAci: aci, timestamp: item.timestamp, doc: doc.toString('base64') };
      doc.fill(0);
      if (!(await deliver(r, handoff))) return false;
      const p = readMessagesProgress(r.store), reached = devicesOf(p, aci).map((d) => `${aci}.${d}`);
      p.distributed[groupId] = [...new Set([...(p.distributed[groupId] ?? []), ...reached])].sort();
      await save(r, p);
    }
    const padded = Buffer.from(item.doc, 'base64'), content = await peers.groupSeal(groupId, padded);
    padded.fill(0);
    if (!content) { counts['session-failed']++; return false; }
    const latest = readMessagesProgress(r.store), messages: GroupOutgoingMessage[] = [];
    for (const aci of roster) {
      const stale = latest.refresh[aci] ?? [];
      for (const d of devicesOf(latest, aci)) {
        if (aci === own && d === r.ctx.deviceId) continue;
        let registrationId = stale.includes(d) ? null : await peers.registration(aci, d);
        if (registrationId === null) {
          const bundle = await ports.fetchBundle(r.ctx.deviceAuth(), aci, d).catch(() => null);
          if (!bundle) { counts.network++; return false; }
          registrationId = bundle.registrationId;
        }
        messages.push({ destinationAci: aci, destinationDeviceId: d, destinationRegistrationId: registrationId, type: 'ciphertext', content });
      }
    }
    if (messages.length > maxGroupMessages) return drop();
    const id = `${messageIdPrefix}group-${item.timestamp}-${latest.sends + 1}`;
    if (messages.length > 0) {
      try { await ports.enqueue({ id, destinationAci: groupId, timestamp: item.timestamp, messages, group: true }); } catch { counts.network++; return false; }
      sent.set(id, item);
      for (const old of [...sent.keys()].slice(0, Math.max(0, sent.size - rememberedSends))) sent.delete(old);
    }
    const progress = readMessagesProgress(r.store);
    progress.sends++;
    progress.outbound = progress.outbound.filter((o) => !sameItem(o, item));
    await save(r, progress);
    return true;
  }
  async function retain(r: Ready, item: Outbound) {
    const progress = readMessagesProgress(r.store);
    if (progress.outbound.some((o) => sameItem(o, item))) return;
    if (progress.outbound.length >= maxRetained) { counts.unavailable++; progress.outbound.shift(); }
    progress.outbound.push(item);
    await save(r, progress);
  }
  const deliverAny = (r: Ready, item: Outbound) => (isGroupItem(item) ? deliverGroup(r, item) : deliver(r, item));
  /** Re-sends retained texts oldest first; stops at the first that still cannot go. Runs on the lane. */
  async function drain(r: Ready) {
    for (const item of readMessagesProgress(r.store).outbound) if (!(await deliverAny(r, item))) return;
  }
  /** The bounded immediate re-send of a refused entry's item (it reached no device), else it is retained. */
  async function resend(r: Ready, id: string) {
    const item = sent.get(id);
    if (!item) return;
    if (immediate >= maxImmediateResends) { await retain(r, item); return; }
    immediate++;
    if (!(await deliverAny(r, item))) await retain(r, item);
  }
  /** A group entry's 409/410: the roster and per-account device sets corrected from the {aci, deviceId} lists. */
  async function correctGroup(r: Ready, entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer) {
    const progress = readMessagesProgress(r.store), groupId = entry.destinationAci, own = r.ctx.aci, valid = (a: { deviceId: number }) => device(a.deviceId);
    const roster = new Set(rosterOf(r, progress, groupId) ?? []), before = JSON.stringify([...roster, progress.devices, progress.refresh, progress.distributed]);
    const held = new Set(progress.distributed[groupId] ?? []);
    if (answer.kind === 'mismatched-devices') {
      for (const a of (answer.missingAddresses ?? []).filter(valid)) {
        // An aci we did not address (not on the roster yet) starts from the devices the server names, never the default device 1.
        const known = progress.devices[a.aci] ?? (roster.has(a.aci) ? [1] : []);
        roster.add(a.aci);
        progress.devices[a.aci] = sortedSet([...known, a.deviceId]).slice(0, maxBatchMessages);
      }
      const extra = new Map<string, number[]>();
      for (const a of (answer.extraAddresses ?? []).filter(valid)) extra.set(a.aci, [...(extra.get(a.aci) ?? []), a.deviceId]);
      for (const [aci, ids] of extra) {
        const kept = devicesOf(progress, aci).filter((d) => !ids.includes(d));
        if (kept.length === 0 && aci !== own) roster.delete(aci);
        else progress.devices[aci] = kept;
      }
    } else if (answer.kind === 'stale-devices') {
      for (const a of (answer.staleAddresses ?? []).filter(valid)) {
        progress.refresh[a.aci] = sortedSet([...(progress.refresh[a.aci] ?? []), a.deviceId]);
        held.delete(`${a.aci}.${a.deviceId}`);
      }
    } else return;
    progress.distributed[groupId] = [...held].sort();
    if (JSON.stringify([...roster, progress.devices, progress.refresh, progress.distributed]) === before) return;
    progress.rosters[groupId] = [...roster].sort();
    await save(r, progress);
    await resend(r, entry.id);
  }
  async function correct(entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer) {
    const r = ready();
    if (!r) return;
    if (answer.kind === 'sent') { immediate = 0; await drain(r); return; }
    if (entry.group === true) { await correctGroup(r, entry, answer); return; }
    if (answer.kind !== 'mismatched-devices' && answer.kind !== 'stale-devices') return;
    const progress = readMessagesProgress(r.store), aci = entry.destinationAci, valid = (ids: readonly number[]) => ids.filter(device);
    const devices = progress.devices[aci] ?? [1], refresh = progress.refresh[aci] ?? [];
    let nextDevices = devices, nextRefresh = refresh;
    if (answer.kind === 'mismatched-devices') {
      const extra = new Set(valid(answer.extraDevices)), missing = valid(answer.missingDevices);
      nextDevices = sortedSet([...devices.filter((d) => !extra.has(d)), ...missing]).slice(0, maxBatchMessages);
      nextRefresh = sortedSet([...refresh.filter((d) => !extra.has(d)), ...missing]);
    } else nextRefresh = sortedSet([...refresh, ...valid(answer.staleDevices).filter((d) => devices.includes(d))]);
    if (nextDevices.length === 0) return;
    if (nextDevices.join() === devices.join() && nextRefresh.join() === refresh.join()) return;
    progress.devices[aci] = nextDevices; progress.refresh[aci] = nextRefresh;
    await save(r, progress);
    // The refused entry stays parked, so the text reached no device: re-sent at once (bounded), else retained.
    await resend(r, entry.id);
  }

  /** The chat an authorized sender's 1:1 text belongs to, or a refusal reason (decided BEFORE anything is decrypted). */
  function authorize(r: Ready, e: DeliveredEnvelope): { conversation: string | null; group: string | null; timer: number } | MessageRefusal {
    if (e.sourceAci === null || e.sourceDeviceId === null || e.sourceAci === r.ctx.aci) return 'foreign-sender';
    let applied: ReturnType<typeof readApplied>, account: ReturnType<typeof readAccountState>;
    try { applied = readApplied(r.store); account = readAccountState(r.store); } catch { return 'unavailable'; }
    const aci = e.sourceAci, convs = applied?.conversations ?? [];
    if (account.versions[`block:${aci}`]?.[1] === '1') return 'blocked';
    if (e.groupId !== undefined) {
      const group = applied?.groups.find((g) => g.groupId === e.groupId), conv = convs.find((c) => c.kind === 'group' && c.groupId === e.groupId);
      if (!group || !conv || conv.blocked || !group.members.some((m) => m.aci === aci && m.role !== 'pending')) return 'unknown-sender';
      return { conversation: conv.id, group: e.groupId, timer: conv.timerSeconds };
    }
    const direct = convs.find((c) => c.kind === 'direct' && c.recipientAci === aci);
    if (direct?.blocked) return 'blocked';
    const local = direct ? null : members().find((m) => m.row.kind === 'direct' && m.aci === aci) ?? null;
    const conversation = direct?.id ?? local?.id ?? null;
    if (conversation === null && !(applied?.groups ?? []).some((g) => g.members.some((m) => m.aci === aci))) return 'unknown-sender';
    return { conversation, group: null, timer: direct?.timerSeconds ?? local?.timerSeconds ?? 0 };
  }
  async function record(conversationId: string, author: string, timestamp: number, body: string, timer: number) {
    const history = ports.history(), chats = ports.chats();
    if (!history || !chats) { counts.unavailable++; return; }
    const fresh = await history.recordMessageHistory([{ conversationId, id: messageKey(author, timestamp), at: timestamp, outgoing: false,
      text: body.slice(0, maxSendLength), expiresAt: timer > 0 ? ports.now() + timer * 1000 : null }]);
    if (fresh === 0) return;
    const before = chats.activity(conversationId);
    await chats.recordConversationActivity(conversationId, { at: timestamp, unreadCount: (before?.unreadCount ?? 0) + 1, mentioned: before?.mentioned ?? false });
  }
  async function process(e: DeliveredEnvelope): Promise<void> {
    const r = ready();
    if (!r || (e.type !== 'prekey' && e.type !== 'ciphertext')) { gap = true; return; }
    let progress: Progress;
    try { progress = readMessagesProgress(r.store); } catch { counts.unavailable++; gap = true; return; }
    if (progress.processed.includes(e.guid)) { if (!gap) handled = e.guid; return; }
    const verdict = authorize(r, e);
    // Refused before decryption: nothing written; only the in-memory cursor passes it (it lands with the next write).
    if (typeof verdict === 'string') { counts[verdict]++; if (!gap) handled = e.guid; return; }
    const peers = ports.peers(r);
    if (!peers) { counts['session-failed']++; gap = true; return; }
    const aci = e.sourceAci as string, from = e.sourceDeviceId as number;
    const opened = verdict.group !== null ? await peers.groupOpen(aci, from, e.content) : await peers.open(aci, from, e.content);
    let refusal: MessageRefusal | null = opened.ok ? null : opened.reason;
    if (opened.ok) {
      const doc = decodePeerDocument(opened.plaintext);
      opened.plaintext.fill(0);
      try {
        if (doc?.kind === 'text' && verdict.conversation !== null) await record(verdict.conversation, aci, doc.timestamp, doc.body, doc.expireTimerSeconds ?? verdict.timer);
        else if (doc?.kind === 'senderKeyDistribution' && verdict.group === null) refusal = await peers.distribution(aci, from, doc.groupId, doc.distributionMessage) ? null : 'malformed';
        else refusal = doc === null ? 'malformed' : doc.kind === 'text' ? 'unknown-sender' : 'unsupported';
      } catch { refusal = 'unavailable'; }
    }
    if (refusal) counts[refusal]++;
    const latest = readMessagesProgress(r.store);
    latest.processed = [...latest.processed, e.guid].slice(-rememberedEnvelopes);
    if (!gap) { latest.cursor = e.guid; handled = e.guid; }
    await save(r, latest);
  }

  const draftEmits = new Map<string, { scope: DraftScope; target: string; text: string }>();
  let emitting: Promise<void> | null = null;
  /** Emits the latest pending draft of each chat as ONE draftSync, stamped past its stored version (coalesced, never nested in the lane). */
  const flushDrafts = (): Promise<void> => (emitting ??= (async () => {
    try {
      for (let next = draftEmits.entries().next(); !next.done && !stopped; next = draftEmits.entries().next()) {
        const [key, d] = next.value;
        draftEmits.delete(key);
        const r = ready();
        if (!r) return;
        let stored = 0;
        try { stored = readAccountState(r.store).versions[draftKey(d.scope, d.target)]?.[0] ?? 0; } catch { counts.unavailable++; continue; }
        await ports.emit({ v: 1, kind: 'draftSync', timestamp: Math.max(ports.now(), stored + 1), scope: d.scope, target: d.target, text: d.text }).catch(() => 'refused');
      }
    } finally { emitting = null; }
  })());
  const queueDraft = (m: ChatMember, own: string, text: string) => {
    const scope = scopeOf(m, own);
    if (!scope) return;
    draftEmits.set(scope.join(':'), { scope: scope[0], target: scope[1], text });
    void track(flushDrafts());
  };

  return Object.freeze({
    async send(rowRef: string, text: string): Promise<SendResult> {
      const m = member(rowRef);
      if (!m || typeof text !== 'string' || text.trim() === '' || text.length > maxSendLength) throw new Error('send refused');
      const r = ready(), history = ports.history(), chats = ports.chats();
      if (!r || !history || !chats || stopped) return Object.freeze({ state: 'unavailable', messageRef: '' });
      if ((m.row.kind === 'group' && !sendableGroup(r, m.groupId)) || (m.row.kind === 'direct' && !m.aci)) {
        counts.unsupported++; return Object.freeze({ state: 'unsupported', messageRef: '' });
      }
      const own = r.ctx.aci, timestamp = Math.max(ports.now(), lastSent + 1), timer = m.timerSeconds;
      lastSent = timestamp;
      const doc = encodeText(timestamp, text, timer), id = messageKey(own, timestamp);
      await history.recordMessageHistory([{ conversationId: m.id, id, at: timestamp, outgoing: true, text, expiresAt: timer > 0 ? timestamp + timer * 1000 : null }]);
      await chats.recordConversationActivity(m.id, { at: timestamp, unreadCount: 0, mentioned: false });
      const mailbox = ports.mailbox();
      if (mailbox?.drafts().some((d) => d.conversationId === m.id)) { await mailbox.saveDraft(m.id, '', timestamp); queueDraft(m, own, ''); }
      let state: SendState = 'queued';
      if (m.row.kind === 'direct' && m.aci) {
        const item: Retained = { peerAci: m.aci, timestamp, doc: doc.toString('base64') };
        state = await lane(async () => { if (await deliver(r, item)) return 'queued' as const; await retain(r, item); return 'waiting' as const; }).catch(() => 'waiting' as const);
      } else if (m.row.kind === 'group' && m.groupId) {
        const item: RetainedGroup = { groupId: m.groupId, timestamp, doc: doc.toString('base64') };
        state = await lane(async () => { if (await deliverGroup(r, item)) return 'queued' as const; await retain(r, item); return 'waiting' as const; }).catch(() => 'waiting' as const);
      }
      doc.fill(0);
      // Named gap: the published sentSync has no group destination, so a group send leaves no own copy for the phone.
      if (m.row.kind === 'group') return Object.freeze({ state, messageRef: messageRef(m.id, id) });
      // The account's other devices get this account's own copy (the published MSGR-7.3-IOS sentSync), never nested in the lane.
      const content = { v: 1 as const, kind: 'text' as const, timestamp, body: text, ...(timer > 0 ? { expireTimerSeconds: timer } : {}) };
      void track(ports.emit({ v: 1, kind: 'sentSync', destinationAci: m.aci ?? own, timestamp, content }).catch(() => 'refused'));
      return Object.freeze({ state, messageRef: messageRef(m.id, id) });
    },
    draft(rowRef: string): string | null {
      const m = member(rowRef);
      if (!m) return null;
      try { return ports.mailbox()?.drafts().find((d) => d.conversationId === m.id)?.text ?? ''; } catch { return ''; }
    },
    async saveDraft(rowRef: string, text: string): Promise<boolean> {
      const m = member(rowRef);
      if (!m || typeof text !== 'string' || text.length > maxDraftLength) throw new Error('draft refused');
      const r = ready(), mailbox = ports.mailbox();
      if (!r || !mailbox || stopped) return false;
      const current = mailbox.drafts().find((d) => d.conversationId === m.id)?.text ?? '';
      if (current === text) return true;
      await mailbox.saveDraft(m.id, text, ports.now());
      queueDraft(m, r.ctx.aci, text);
      return true;
    },
    draftPort: (): DraftPort => Object.freeze({
      conversationFor: (scope: DraftScope, target: string) => {
        const own = ready()?.ctx.aci ?? null;
        return members().find((m) => (scope === 'group' ? m.row.kind === 'group' && m.groupId === target
          : scope === 'noteToSelf' ? m.row.kind === 'noteToSelf' && target === own : m.row.kind === 'direct' && m.aci === target))?.id ?? null;
      },
      saveDraft: async (id: string, text: string, at: number) => { await ports.mailbox()?.saveDraft(id, text, at); },
    }),
    start: () => lane(async () => {
      const r = ready();
      if (!r) return;
      const progress = readMessagesProgress(r.store), all = ports.received(), cursor = progress.cursor;
      gap = false; handled = cursor;
      for (const e of all.slice(cursor ? all.findIndex((x) => x.guid === cursor) + 1 : 0)) if (e.type === 'prekey' || e.type === 'ciphertext') await process(e);
      if (handled !== null && handled !== cursor) { const latest = readMessagesProgress(r.store); if (latest.cursor !== handled) await save(r, { ...latest, cursor: handled }); }
    }).catch(() => undefined),
    received: (e: DeliveredEnvelope) => { if (e.type === 'prekey' || e.type === 'ciphertext') void lane(() => process(e)).catch(() => undefined); },
    answered: (entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer) => {
      if (typeof entry?.id === 'string' && entry.id.startsWith(messageIdPrefix)) void lane(() => correct(entry, answer)).catch(() => undefined);
    },
    resume: () => lane(async () => { const r = ready(); if (r) await drain(r); }).catch(() => undefined),
    refusals: () => Object.freeze({ ...counts }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => { stopped = true; sent.clear(); draftEmits.clear(); },
  });
}

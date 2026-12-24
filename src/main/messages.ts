import { maxDeviceId, maxGroupMessages, type DeliveredEnvelope, type GroupOutgoingMessage, type OutgoingMessage,
  type SendAnswer } from './delivery-codec.js';
import type { RecordingStep, RecordingSend } from './recording-publication.js';
import type { DraftScope } from './account-sync-codec.js';
import { draftKey, messageKey, readAccountState, type DraftPort } from './account-sync-reducers.js';
import type { ChatMember } from './chats.js';
import { decodeCall, encodeCall, type CallDocument } from './call-codec.js';
import { decodePeerDocument, encodeDistribution, encodeReceipt, encodeText, encodeTyping, linkPreviewValue, maxReceiptTimestamps, maxSendLength,
  type PeerStoryContext, type ReceiptType, type TypingAction } from './messages-codec.js';
import { receivedCard, storedCard } from './link-preview.js';
import { applyPeerEdit, sendEdit } from './message-edit.js';
import { acknowledgeText, recoverSentTexts } from './message-send-state.js';
import { activeIn, correctGroupDevices, devicesOf, groupTypingConversation, handOffDocument, membersOf, needInstall, rosterOf, sendableGroup, settledWithin, windowed } from './messages-group.js';
import { accountVersions, attachmentDestination, authorizeEnvelope, blockedDirect, correctDirectDevices, disbandedMessage, peerEnvelope, retainedReceiptGated, scopeOf, type AccountVersions } from './messages-policy.js';
import { emptyProgress as empty, isGroupItem, maxGroups, maxPeers, maxRetained, maxRoster, processedEnvelope, readMessagesProgress, sameItem, writeMessagesProgress, type Outbound,
  type Progress, type Retained, type RetainedGroup } from './messages-progress.js';
import { maxDraftLength } from './outbox.js';
import { groupSentAttachment, groupSentText } from './group-sent-sync.js'; import { mentionsMe } from './chat-mute.js'; // MSGR-16.7-DESKTOP: a valid mention (a GROUP text naming this account)
import { quoteOf } from './quotes.js';
import { applyPeerReaction, replayOwnReaction, sendReaction, type ReactLane } from './reactions.js';
import { applyPeerPin } from './pins.js';
import { messageRef, type StoredPreview } from './search.js';
import type { WireBundle } from './sync-codec.js';
import { readApplied, type Ready } from './sync.js';

export * from './messages-api.js';
import { createStoryLane } from './story-lane.js';
import { bundleConcurrency, draftSyncIdleMs, failedRetryMs, firstFetchWaitMs, maxFailedRetryMs, maxImmediateResends, maxOfflineRetryMs, messageIdPrefix, messageRefusals, offlineRetryMs, rememberedEnvelopes,
  rememberedSends, typingSendDeadlineMs, type EditResult, type MessagePorts, type MessageRefusal, type Messages, type SendResult, type SendState, type StoryLane } from './messages-api.js';

export function createMessages(ports: MessagePorts): Messages {
  let stopped = false, immediate = 0, lastSent = 0, gap = true, handled: string | null = null, pushed = 0;
  const inFlight = new Set<Promise<unknown>>();
  const draftSaves = new Map<string, Promise<unknown>>(); // MSGR-11.140-DESKTOP: one draft-save queue per conversation id
  const counts = Object.fromEntries(messageRefusals.map((r) => [r, 0])) as Record<MessageRefusal, number>;
  const sent = new Map<string, Outbound>();
  // MSGR-14.3-DESKTOP: typing items: sent through sendNow (never the outbox), re-sent at once after a 409/410 like a text (bounded), never retained.
  const transient = new WeakSet<Outbound>(), storyItems = new WeakSet<Outbound>(), storyOut = new WeakMap<Outbound, GroupOutgoingMessage[]>(); // MSGR-23.20-DESKTOP: storyLane() items, tagged `story`; MSGR-23.10: a group story's sealed batch is handed back through storyOut
  const storyHandoffs = new WeakSet<Outbound>(); // MSGR-11.244-DESKTOP nit 1: a group story's sender-key hand-offs: bounded like a story, never tagged `story` (their documents stay senderKeyDistribution)
  // MSGR-15.9-DESKTOP: call steps are transient too, but tagged envelope type `call` (the relay may wake for them) and gated by the block rule, not the typing switch.
  const callItems = new WeakSet<Outbound>();
  const track = <T>(p: Promise<T>) => { inFlight.add(p); void p.finally(() => inFlight.delete(p)).catch(() => undefined); return p; };
  const lane = <T>(work: () => Promise<T>): Promise<T> => (stopped ? Promise.reject(new Error('messages stopped')) : track(ports.exclusive(work)));
  const ready = (): Ready | null => {
    const ctx = ports.context(), store = ports.store();
    return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null;
  };
  const members = (): readonly ChatMember[] => { try { return ports.chats()?.members() ?? []; } catch { return []; } };
  const member = (rowRef: string) => (typeof rowRef === 'string' && /^[0-9a-f]{32}$/.test(rowRef) ? members().find((m) => m.row.ref === rowRef) ?? null : null);
  const save = (r: Ready, progress: Progress) => writeMessagesProgress(r.store, progress); // MSGR-11.79-DESKTOP: inbox/messages-progress

  // Why the last deliver/deliverGroup returned false: a refused install never succeeds later (retired), offline stops a drain.
  // MSGR-15.2-DESKTOP `held-offline`: held (said `held`) because a candidate-less change's bundle could not be fetched: offline to a drain.
  let failure: 'retire' | 'offline' | 'held' | 'held-offline' | 'other' = 'other';
  const offline = () => failure === 'offline' || failure === 'held-offline';
  const fail = (reason: MessageRefusal, kind: typeof failure = 'other') => { counts[reason]++; failure = kind; return false; };
  type Bundles = Map<string, Promise<WireBundle | null>>;
  // MSGR-11.79-DESKTOP: a send's first-attempt fetch that outlived firstFetchWaitMs, kept (by <aci>.<device>) for the next seal.
  const lateBundles: Bundles = new Map();
  const fetchOnce = (r: Ready, bundles: Bundles, aci: string, d: number) => {
    const key = `${aci}.${d}`, late = lateBundles.get(key);
    if (late) lateBundles.delete(key);
    if (!bundles.has(key)) bundles.set(key, late ?? ports.fetchBundle(r.ctx.deviceAuth(), aci, d).catch(() => null));
    return bundles.get(key) as Promise<WireBundle | null>;
  };
  /** MSGR-11.79-DESKTOP: once the late fetch brings a bundle, the retained `item` is re-tried on the lane with it (no second request). */
  function whenFetched(item: Retained, key: string, fetching: Promise<WireBundle | null>) {
    lateBundles.set(key, fetching);
    void fetching.then((bundle) => {
      if (lateBundles.get(key) !== fetching) return; // already taken by another seal
      if (!bundle || stopped) { lateBundles.delete(key); return; }
      void lane(async () => {
        const r = ready();
        if (!r || !readMessagesProgress(r.store).outbound.some((o) => sameItem(o, item))) { if (lateBundles.get(key) === fetching) lateBundles.delete(key); return; }
        retryAfter.delete(itemKey(item)); await deliverAny(r, item);
      }).catch(() => undefined);
    });
  }
  type Sealed = { devices: readonly number[]; messages: OutgoingMessage[]; sends: number };
  const none = (reason: MessageRefusal, kind: typeof failure = 'other'): null => { fail(reason, kind); return null; };
  /** Seals `item` to every device of its peer (installing sessions first); null (with `failure` set) when it cannot. Runs on the lane. */
  async function seal(r: Ready, item: Retained, bundles: Bundles, first = false, recordingDoc?: Buffer): Promise<Sealed | null> {
    // MSGR-14.18-DESKTOP: a typing item (first send or 409/410 re-send) re-checks the switch, the listed row and the block NOW,
    // on the lane: a change applied since the request drops it silently (never retained, so nothing about it leaves later).
    if (transient.has(item) && (callItems.has(item) ? blockedDirect(r, item.peerAci) : !ports.chats()?.typingMayLeave(item.peerAci))) { failure = 'other'; return null; }
    const peers = ports.peers(r);
    if (!peers) return none('session-failed');
    const before = readMessagesProgress(r.store), aci = item.peerAci, devices = before.devices[aci] ?? [1], gate = ports.safety?.() ?? null;
    // MSGR-15.2-DESKTOP: every 1:1 seal (text, attachment, edit, receipt, typing, a group hand-off) waits while the peer's change is unaccepted
    // (a group text itself is held in deliverGroup, before any hand-off or groupSeal).
    const hold = gate ? await gate.held(aci) : false;
    if (hold) return none('identity', hold === 'offline' ? 'held-offline' : 'held');
    for (const d of await needInstall(peers, before, aci)) {
      // MSGR-11.79-DESKTOP: a send's first attempt waits at most firstFetchWaitMs, then answers `waiting` (retained) and frees the lane (MSGR-23.20: a story's late fetch is kept for its next seal, MSGR-11.244-DESKTOP nit 1: a group story's hand-offs too; MSGR-11.240-DESKTOP nit 2: dropped once it settles with no bundle).
      const fetching = fetchOnce(r, bundles, aci, d), bundle = first ? await settledWithin(fetching, firstFetchWaitMs, ports.timer, 'late' as const) : await fetching;
      if (bundle === 'late') { if (storyItems.has(item) || storyHandoffs.has(item)) { const key = `${aci}.${d}`; lateBundles.set(key, fetching); void fetching.then((b) => { if ((!b || stopped) && lateBundles.get(key) === fetching) lateBundles.delete(key); }); } else whenFetched(item, `${aci}.${d}`, fetching); return none('network', 'offline'); }
      if (!bundle) return none('network', 'offline');
      const installed = await peers.install(aci, bundle);
      if (installed === 'foreign-identity' && gate && await gate.changed(aci, bundle.identityKey)) return none('identity', 'held');
      if (installed !== 'installed') return none(installed === 'foreign-identity' ? 'foreign-identity' : 'session-failed', 'retire');
    }
    const doc = recordingDoc ?? Buffer.from(item.doc, 'base64'), messages: OutgoingMessage[] = [];
    try {
      for (const d of devices) {
        const sealed = await peers.seal(aci, d, doc);
        if (!sealed) return none('session-failed');
        // A typing item is tagged typing whatever its bytes are; MSGR-23.20-DESKTOP a story item story; a call step `call` (msgr-ios docs/content-schema.md "Calls").
        messages.push({ destinationDeviceId: d, destinationRegistrationId: sealed.registrationId, type: callItems.has(item) ? 'call' : transient.has(item) ? 'typing' : storyItems.has(item) ? 'story' : sealed.type, content: sealed.content });
      }
    } finally { if (!recordingDoc) doc.fill(0); }
    return { devices, messages, sends: before.sends };
  }
  /** Seals `item` to every device of its peer and queues ONE outbox entry; false when nothing could be queued. Runs on the lane. */
  async function deliver(r: Ready, item: Retained, bundles: Bundles = new Map(), first = false): Promise<boolean> {
    const s = await seal(r, item, bundles, first);
    if (!s) return false;
    // A typing item's 409/410 re-send (resend, on the lane): staged here, its network wait never holds the lane.
    if (transient.has(item)) { await stageNow(r, item, s.devices); void sendOrdered(item, s.messages); return true; }
    return enqueueSealed(r, item, s);
  }
  async function enqueueSealed(r: Ready, item: Retained, s: Sealed, commit?: RecordingStep): Promise<boolean> {
    const aci = item.peerAci, { devices, messages } = s;
    const id = `${messageIdPrefix}${item.timestamp}-${s.sends + 1}`;
    try { await ports.enqueue({ id, destinationAci: aci, timestamp: item.timestamp, messages, ...(commit && { commit }) }); }
    catch { return fail('network', 'offline'); }
    remember(id, item);
    const progress = readMessagesProgress(r.store);
    progress.sends++;
    progress.refresh[aci] = (progress.refresh[aci] ?? []).filter((d) => !devices.includes(d));
    if (progress.refresh[aci].length === 0) delete progress.refresh[aci];
    progress.outbound = progress.outbound.filter((o) => !sameItem(o, item));
    await save(r, progress);
    return true;
  }
  /** A sent entry's item, kept (bounded) so its 409/410 answer can re-send it. */
  function remember(id: string, item: Outbound) {
    sent.set(id, item);
    for (const old of [...sent.keys()].slice(0, Math.max(0, sent.size - rememberedSends))) sent.delete(old);
  }
  /**
   * MSGR-14.3-DESKTOP: a typing item leaves through the delivery session's ephemeral sendNow, never the persisted outbox, and
   * touches no retained state (no `sends`, no `outbound`): a failed or refused send is simply gone, so no later reconnect or
   * flush can send it. Sealing and this staging run on the lane (session and progress state); the round trip does NOT
   * (sendStaged, after the lane is released), so a slow relay never holds texts, receipts or inbound decrypts behind a typing
   * signal. Staging remembers the item so a 409/410 answer finds it for the bounded immediate re-send, and records the device
   * refresh its (re)installed sessions satisfied, as a text's enqueue does (protocol state, nothing of typing). Runs on the lane.
   */
  async function stageNow(r: Ready, item: Retained, devices: readonly number[]) { remember(typingId(item), item); await refreshed(r, item.peerAci, devices); }
  /** The device refresh a seal's (re)installed sessions satisfied (typing and MSGR-23.20-DESKTOP stories; a text's enqueue does its own). */
  async function refreshed(r: Ready, aci: string, devices: readonly number[]) {
    const progress = readMessagesProgress(r.store), refresh = progress.refresh[aci] ?? [];
    if (!refresh.some((d) => devices.includes(d))) return;
    const left = refresh.filter((d) => !devices.includes(d));
    if (left.length === 0) delete progress.refresh[aci]; else progress.refresh[aci] = left;
    await save(r, progress);
  }
  const typingId = (item: Outbound) => `${messageIdPrefix}${callItems.has(item) ? 'call' : 'typing'}-${item.timestamp}`;
  /** The staged typing batch's one send, OFF the lane (tracked for stop()). True when it reached the relay: a 200, or a 409/410 whose corrected re-send follows (answered). MSGR-11.134-DESKTOP: false once typingSendDeadlineMs pass unanswered (injected timer, cancelled when the round trip settles first), as a failed send: never retained or re-sent; the round trip stays tracked. */
  function sendStaged(item: Outbound, messages: OutgoingMessage[]): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    // MSGR-22.3-DESKTOP: a group typing batch goes as ONE group form (PUT /v1/groups/<id>/messages), ephemeral all the same.
    const trip = track(ports.sendNow({ id: typingId(item), destinationAci: typingKey(item), timestamp: item.timestamp, messages, ...(isGroupItem(item) ? { group: true as const } : {}) })
      .then((answer) => answer !== null && (answer.kind === 'sent' || answer.kind === 'mismatched-devices' || answer.kind === 'stale-devices'), () => false));
    let cancel = (): void => undefined;
    return Promise.race([trip, new Promise<boolean>((resolve) => { cancel = ports.timer(() => resolve(false), typingSendDeadlineMs); })]).finally(() => cancel());
  }
  /** MSGR-14.17-DESKTOP: one peer's typing round trips (first sends, 409/410 re-sends) START one after another, off the lane; a failed one never blocks the next, nor (MSGR-11.134-DESKTOP) one stalled past its deadline, so a later stopped may then reach the relay before its stalled started: the receiver ignores a started not newer than the sender's last stop (MSGR-14.17-DESKTOP). */
  const typingTail = new Map<string, Promise<boolean>>(), typingKey = (item: Outbound) => (isGroupItem(item) ? item.groupId : item.peerAci);
  function sendOrdered(item: Outbound, messages: OutgoingMessage[]): Promise<boolean> {
    const aci = `${callItems.has(item) ? 'call:' : ''}${typingKey(item)}`, next = track((typingTail.get(aci) ?? Promise.resolve(false)).catch(() => false).then(() => sendStaged(item, messages)));
    typingTail.set(aci, next); void next.finally(() => { if (typingTail.get(aci) === next) typingTail.delete(aci); }).catch(() => undefined);
    return next;
  }
  /**
   * Hands this device's sender key to every member device lacking it (1:1), then queues ONE group entry of the text
   * groupEncrypt-ed once; false when nothing could be queued yet (retained). Runs on the lane.
   */
  async function deliverGroup(r: Ready, item: RetainedGroup): Promise<boolean> {
    const peers = ports.peers(r);
    if (!peers) return fail('session-failed');
    const bounded = storyItems.has(item), own = r.ctx.aci, groupId = item.groupId, before = readMessagesProgress(r.store), roster = rosterOf(r, before, groupId);
    // MSGR-22.3-DESKTOP: a group typing item (send or 409/410 re-send) re-checks switch, listed group and own membership NOW (MSGR-14.18 rule).
    const typingOff = () => { const off = transient.has(item) && (!sendableGroup(r, groupId) || ports.chats()?.typingMayLeaveGroup?.(groupId) !== true); if (off) failure = 'other'; return off; };
    if (typingOff()) return false;
    const drop = async () => { counts.unsupported++; if (transient.has(item) || storyItems.has(item)) return false; const p = readMessagesProgress(r.store); p.outbound = p.outbound.filter((o) => !sameItem(o, item)); await save(r, p); return true; };
    if (!roster || roster.length > maxRoster) return drop();
    // MSGR-15.2-DESKTOP: a group text waits (retained, `held`, nothing sealed or sent to anyone) while ANY active member is a
    // previously verified peer whose changed identity is unaccepted, whether or not that member already holds this device's sender key.
    const gate = ports.safety?.() ?? null;
    if (gate) for (const aci of roster) {
      const hold = aci === own ? false : await gate.held(aci);
      if (hold) return fail('identity', hold === 'offline' ? 'held-offline' : 'held');
    }
    // One progress read for the whole roster; the members still lacking this device's sender key get it 1:1. Their bundles
    // are prefetched in a sliding window of bundleConcurrency ahead of the member being handed off (installs and seals stay
    // serial: they rewrite the shared session records), so a member that fails wastes at most one window of fetched bundles.
    const held = new Set(before.distributed[groupId] ?? []), bundles: Bundles = new Map();
    const lacking = roster.filter((aci) => aci !== own && !devicesOf(before, aci).every((d) => held.has(`${aci}.${d}`)));
    const installs: [string, number][] = [], owned = new Map<string, number>();
    for (const aci of lacking) { const ds = await needInstall(peers, before, aci); owned.set(aci, ds.length); for (const d of ds) installs.push([aci, d]); }
    let ahead = 0, handed = 0;
    const skdm = lacking.length > 0 ? await peers.ownDistribution(groupId) : null;
    if (lacking.length > 0 && !skdm) return fail('session-failed');
    for (const aci of lacking) {
      const mine = owned.get(aci) ?? 0;
      for (const end = Math.min(installs.length, handed + Math.max(mine, bundleConcurrency)); ahead < end; ahead++) void fetchOnce(r, bundles, ...(installs[ahead] as [string, number]));
      handed += mine;
      const doc = encodeDistribution(groupId, skdm as string), handoff: Retained = { peerAci: aci, timestamp: item.timestamp, doc: doc.toString('base64') };
      doc.fill(0);
      if (bounded) storyHandoffs.add(handoff); // MSGR-11.244-DESKTOP nit 1: a group story's hand-off waits at most firstFetchWaitMs for its bundle (the late fetch is kept for the retry)
      if (!(await deliver(r, handoff, bundles, bounded))) return false;
      const p = readMessagesProgress(r.store), reached = devicesOf(p, aci).map((d) => `${aci}.${d}`);
      p.distributed[groupId] = [...new Set([...(p.distributed[groupId] ?? []), ...reached])].sort();
      await save(r, p);
    }
    if (typingOff()) return false; // ... and again right before the typing document's groupSeal (a change during the hand-offs stops it)
    const padded = Buffer.from(item.doc, 'base64'), content = await peers.groupSeal(groupId, padded);
    padded.fill(0);
    if (!content) return fail('session-failed');
    const latest = readMessagesProgress(r.store), targets: { aci: string; d: number; registrationId: number | null }[] = [];
    for (const aci of roster) {
      const stale = latest.refresh[aci] ?? [];
      for (const d of devicesOf(latest, aci)) {
        if (aci !== own || d !== r.ctx.deviceId) targets.push({ aci, d, registrationId: stale.includes(d) ? null : await peers.registration(aci, d) });
      }
    }
    // Devices without a held session: their registration ids from bundles fetched bundleConcurrency at a time, not one round trip each.
    const missing = targets.filter((t) => t.registrationId === null);
    // MSGR-11.244-DESKTOP nit 1: a group story's registration-id download waits at most firstFetchWaitMs too; a late one reads as a miss (dropped: it feeds nothing later).
    const fetched = await windowed(missing, bundleConcurrency, (t) => { const b = ports.fetchBundle(r.ctx.deviceAuth(), t.aci, t.d).catch(() => null); return bounded ? settledWithin(b, firstFetchWaitMs, ports.timer, null) : b; }, (b) => !b);
    if (fetched.length < missing.length || fetched.some((b) => !b)) return fail('network', 'offline');
    missing.forEach((t, i) => { t.registrationId = (fetched[i] as WireBundle).registrationId; });
    const messages: GroupOutgoingMessage[] = targets.map((t) => ({ destinationAci: t.aci, destinationDeviceId: t.d, destinationRegistrationId: t.registrationId as number, type: transient.has(item) ? 'typing' : storyItems.has(item) ? 'story' : 'ciphertext', content }));
    if (messages.length > maxGroupMessages) return drop();
    // MSGR-23.10-DESKTOP: a group story is handed back to story-lane.ts, never enqueued, counted or remembered (stories-post.ts sends it).
    if (storyItems.has(item)) { storyOut.set(item, messages); return messages.length > 0; }
    // MSGR-22.3-DESKTOP: a typing item leaves EPHEMERAL through sendNow (every item tagged `typing`), remembered only for its 409/410 re-send.
    if (transient.has(item)) { remember(typingId(item), item); if (messages.length > 0) void sendOrdered(item, messages); return messages.length > 0; }
    const id = `${messageIdPrefix}group-${item.timestamp}-${latest.sends + 1}`;
    if (messages.length > 0) {
      try { await ports.enqueue({ id, destinationAci: groupId, timestamp: item.timestamp, messages, group: true }); } catch { return fail('network', 'offline'); }
      remember(id, item);
    }
    const progress = readMessagesProgress(r.store);
    progress.sends++;
    progress.outbound = progress.outbound.filter((o) => !sameItem(o, item));
    await save(r, progress);
    return true;
  }
  /** Seals and queues `item` on the lane, else retains it (re-sent on reconnect / 200): queued or waiting. */
  const queue = (r: Ready, item: Outbound, first = false): Promise<SendState> => lane(async () => {
    if (await deliverAny(r, item, first)) return 'queued' as const;
    await retain(r, item); return failure === 'held' || failure === 'held-offline' ? 'held' as const : 'waiting' as const;
  }).catch(() => 'waiting' as const);
  async function retain(r: Ready, item: Outbound) {
    const progress = readMessagesProgress(r.store);
    if (progress.outbound.some((o) => sameItem(o, item))) return;
    if (progress.outbound.length >= maxRetained) { counts.unavailable++; progress.outbound.shift(); }
    progress.outbound.push(item);
    await save(r, progress);
  }
  // In memory: an item that last failed offline waits until `at` (backoff doubling to maxOfflineRetryMs) before a
  // 200-triggered drain tries it again, so one unreachable device never turns every 200 into a refetch burst.
  // MSGR-11.79-DESKTOP: one that failed for another reason (`other`) waits likewise (failedRetryMs doubling to maxFailedRetryMs).
  const retryAfter = new Map<string, { at: number; wait: number }>();
  const itemKey = (o: Outbound) => (isGroupItem(o) ? `g:${o.groupId}:${o.timestamp}` : `p:${o.peerAci}:${o.timestamp}`);
  async function deliverAny(r: Ready, item: Outbound, first = false): Promise<boolean> {
    failure = 'other' as typeof failure;
    const ok = await (isGroupItem(item) ? deliverGroup(r, item) : deliver(r, item, new Map(), first)), key = itemKey(item);
    if (ok || !(offline() || failure === 'other') || transient.has(item)) { retryAfter.delete(key); return ok; }
    const [start, cap] = offline() ? [offlineRetryMs, maxOfflineRetryMs] : [failedRetryMs, maxFailedRetryMs];
    const wait = Math.min(retryAfter.has(key) ? (retryAfter.get(key) as { wait: number }).wait * 2 : start, cap);
    retryAfter.delete(key); retryAfter.set(key, { at: ports.now() + wait, wait });
    for (const old of [...retryAfter.keys()].slice(0, Math.max(0, retryAfter.size - maxRetained))) retryAfter.delete(old);
    return false;
  }
  /**
   * Re-sends retained texts oldest first. One that can never go (its peer's bundle is refused: a changed identity or an
   * uninstallable bundle) is retired, so it neither blocks the texts behind it nor costs a fetch on every 200 / reconnect;
   * one that failed for another reason is skipped; one still cooling down after an offline (or, MSGR-11.79-DESKTOP, an
   * `other`) failure is skipped; offline stops the pass. MSGR-11.82-DESKTOP: a retained receipt re-checks its gates NOW
   * (messages-policy.ts retainedReceiptGated: blocked, or a read one with read receipts off) and is retired unsent when one
   * fails. Runs on the lane.
   */
  async function drain(r: Ready) {
    for (const item of readMessagesProgress(r.store).outbound) {
      const gated = !isGroupItem(item) && retainedReceiptGated(r, item);
      if (gated) counts.unsupported++;
      else if ((retryAfter.get(itemKey(item))?.at ?? 0) > ports.now()) continue;
      else if (await deliverAny(r, item)) continue;
      else if (offline()) return;
      if (gated || failure === 'retire') { const p = readMessagesProgress(r.store); p.outbound = p.outbound.filter((o) => !sameItem(o, item)); await save(r, p); }
    }
  }
  /** The bounded immediate re-send of a refused entry's item (it reached no device), else it is retained (a typing item never is). */
  async function resend(r: Ready, id: string) {
    const item = sent.get(id);
    if (!item) return;
    if (immediate >= maxImmediateResends) { if (!transient.has(item)) await retain(r, item); return; }
    immediate++;
    if (!(await deliverAny(r, item)) && !transient.has(item)) await retain(r, item);
  }
  /**
   * A group entry's 409/410: the per-account device sets corrected from the {aci, deviceId} lists, ONLY for acis of the
   * synced group's active membership. The relay cannot add a reader: an aci the synced group lacks is ignored (never
   * fetched, handed this device's sender key or addressed); membership changes only through a group sync.
   */
  async function correctGroup(r: Ready, entry: Readonly<{ id: string; destinationAci: string }>, answer: SendAnswer) {
    const progress = readMessagesProgress(r.store);
    // Nothing about a member: nothing to correct, and no re-send a relay could loop on (messages-group.ts correctGroupDevices).
    if (!correctGroupDevices(progress, entry.destinationAci, r.ctx.aci, new Set(membersOf(r, entry.destinationAci) ?? []), answer)) return;
    await save(r, progress);
    await resend(r, entry.id);
  }
  async function correct(entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer) {
    const r = ready();
    if (!r) return;
    if (answer.kind === 'sent') {
      // MSGR-11.161-DESKTOP: the history re-seal runs on search.ts's own queue while the retained texts drain, so the lane
      // never waits on it before draining; it still comes only from this relay 200, and its failure surfaces after the drain.
      const ack = acknowledgeText(ports.history(), r.ctx.aci, members, entry, sent.get(entry.id));
      void ack.catch(() => undefined); immediate = 0;
      try { await drain(r); } finally { await ack; }
      return;
    }
    if (entry.group === true) { await correctGroup(r, entry, answer); return; }
    const progress = readMessagesProgress(r.store);
    if (!correctDirectDevices(progress, entry.destinationAci, answer)) return; // messages-policy.ts: the 409/410 device math stories share
    await save(r, progress);
    // The refused entry stays parked, so the text reached no device: re-sent at once (bounded), else retained.
    await resend(r, entry.id);
  }

  async function record(conversationId: string, author: string, timestamp: number, body: string, timer: number, quote: string | null = null, viewOnce = false,
    preview: StoredPreview | null = null, versions: AccountVersions | null = null, absoluteExpiry?: number, story: PeerStoryContext | null = null, mention = false) {
    const history = ports.history(), chats = ports.chats();
    if (!history || !chats) { counts.unavailable++; return; }
    const r = ready(), msg = messageKey(author, timestamp);
    // ONE read: the delete check + the reaction replay. MSGR-11.112-DESKTOP: an unreadable state refuses the store (fail closed).
    // Nit 4 declined: on a duplicate this read is no new work: readAccountState is memoized on the store's record token
    // (account-sync-reducers.ts) and authorize() already read it for this envelope, so it is a token compare, not a re-validation.
    let state: AccountVersions | null;
    try { state = versions ?? accountVersions(r); } catch { counts.unavailable++; return; }
    // MSGR-14.7-DESKTOP: a message this account deleted (here or on the phone, even before it arrived) is never stored again.
    if (state?.[`delete:${msg}`] !== undefined) return;
    const fresh = await history.recordMessageHistory([{ conversationId, id: msg, at: timestamp, outgoing: false,
      text: body.slice(0, maxSendLength), expiresAt: absoluteExpiry ?? (timer > 0 ? ports.now() + timer * 1000 : null), quote, ...(viewOnce ? { viewOnce: true } : {}), ...(preview ? { preview } : {}),
      ...(story ? { story: { authorAci: story.authorAci, timestamp: story.timestamp, excerpt: ports.storyExcerpt?.(story.timestamp) ?? '' } } : {}) }]); // MSGR-23.7-DESKTOP: a reply to THIS account's story
    if (fresh === 0) return;
    // MSGR-14.5-DESKTOP: this account's reaction to it, synced before it arrived (an out-of-order backlog), lands now.
    try { if (r && state) await replayOwnReaction(state, history, conversationId, msg, r.ctx.aci); } catch { /* fail closed: none */ }
    const before = chats.activity(conversationId);
    await chats.recordConversationActivity(conversationId, { at: timestamp, unreadCount: (before?.unreadCount ?? 0) + 1, mentioned: (before?.mentioned ?? false) || mention }); ports.messageNotify?.(conversationId, author, timestamp, mention); // MSGR-16.6-DESKTOP: one FRESH message (message-notify.ts); MSGR-16.7: and whether it validly mentions this account (the chat's @)
    // MSGR-14.2-DESKTOP: owed a delivery receipt, acknowledged at the batch's flush only if its direct chat is listed (accepted).
    deliveries.set(author, [...(deliveries.get(author) ?? []), [conversationId, timestamp]]);
  }
  // The texts this handled batch recorded, per author, as [conversation id, timestamp] (acknowledged once the batch is through, on the lane).
  const deliveries = new Map<string, [string, number][]>();
  /** One unique stamp per outgoing document (a text and a receipt in the same millisecond never share an outbox identity). */
  const stamp = () => { const t = Math.max(ports.now(), lastSent + 1); lastSent = t; return t; };
  /** Seals one receipt to `peerAci` and queues it (else retains it). Runs on the lane. */
  async function receipt(r: Ready, peerAci: string, type: ReceiptType, timestamps: readonly number[]): Promise<boolean> {
    if (blockedDirect(r, peerAci)) { counts.unsupported++; return false; }
    const doc = encodeReceipt(type, [...new Set(timestamps)].sort((a, b) => a - b));
    const item: Retained = { peerAci, timestamp: stamp(), doc: doc.toString('base64') }; doc.fill(0);
    if (await deliverAny(r, item)) return true;
    await retain(r, item);
    return false;
  }
  /**
   * One delivery receipt per peer for the batch's texts whose direct chat is listed (nothing reaches a pending requester).
   * MSGR-11.82-DESKTOP: the chat list is read ONCE per flushed batch, not once per recorded text.
   */
  async function flushDeliveries(): Promise<void> {
    const r = ready(), owed = [...deliveries]; deliveries.clear();
    if (!r || owed.length === 0) return;
    const listed = new Set(members().filter((m) => m.row.kind === 'direct').map((m) => `${m.aci} ${m.id}`));
    for (const [aci, texts] of owed) {
      const stamps = texts.filter(([c]) => listed.has(`${aci} ${c}`)).map(([, t]) => t).slice(0, maxReceiptTimestamps);
      if (stamps.length > 0) await receipt(r, aci, 'delivery', stamps).catch(() => false);
    }
  }
  async function process(e: DeliveredEnvelope): Promise<void> {
    const r = ready(); if (!r || !peerEnvelope(e)) { gap = true; return; }
    let progress: Progress;
    try { progress = readMessagesProgress(r.store); } catch { counts.unavailable++; gap = true; return; }
    if (progress.processed.includes(e.guid)) { if (!gap) handled = e.guid; return; }
    const verdict = authorizeEnvelope(r, e, members, () => ports.groupJoins?.()?.pending(e.sourceAci as string) ?? []); // messages-policy.ts: decided BEFORE anything is decrypted
    // Refused before decryption: only the in-memory cursor, except stories also retain the handled guid for restart replay.
    if (typeof verdict === 'string') { counts[verdict]++; if (!gap) handled = e.guid; if (e.type === 'story') await save(r, processedEnvelope(r.store, e.guid, gap ? null : e.guid, rememberedEnvelopes)); return; }
    const peers = ports.peers(r);
    if (!peers) { counts['session-failed']++; gap = true; return; }
    const aci = e.sourceAci as string, from = e.sourceDeviceId as number;
    const opened = verdict.group !== null ? await peers.groupOpen(aci, from, verdict.group, e.content) : await peers.open(aci, from, e.content);
    let refusal: MessageRefusal | null = opened.ok ? null : opened.reason;
    // MSGR-15.2-DESKTOP: a 1:1 message under another key from a previously verified peer records the change (its key comes from the next bundle).
    if (refusal === 'identity' && verdict.group === null) await ports.safety?.()?.changed(aci, null).catch(() => false);
    if (opened.ok) {
      const doc = decodePeerDocument(opened.plaintext), call = doc?.kind === 'other' ? decodeCall(opened.plaintext) : null;
      opened.plaintext.fill(0);
      // MSGR-14.23-DESKTOP: the no-wake `typing` tag carries only a typing document (a text must never arrive silently under it). MSGR-23.4-DESKTOP: a `story` tag carries only a story; prekey/ciphertext documents are read by their bytes too (MSGR-33.14: story / groupDisband -> handOffDocument).
      // MSGR-15.5-DESKTOP: under joinOnly (an unknown sender admitted only for a pending link join) ONLY a groupKey is read, and goes to handOffDocument.
      // MSGR-15.9-DESKTOP: a `call` tag carries only a call step; a call step in any 1:1 envelope goes to call.ts (never a row),
      // only from an ACCEPTED direct chat (a request or a group copy rings nothing; blocked senders were refused before decrypt).
      if (verdict.joinOnly ? doc?.kind !== 'groupKey' : (e.type === 'typing' && doc?.kind !== 'typing') || (e.type === 'story' && doc?.kind !== 'story') || (e.type === 'call' && call === null)) refusal = doc === null ? 'malformed' : 'unsupported';
      else if (call) {
        if (verdict.conversation === null || verdict.group !== null || !verdict.trusted || !ports.calls) refusal = 'unsupported';
        else try { ports.calls(aci, call, e.timestamp); } catch { refusal = 'unavailable'; }
      }
      else if (doc?.kind === 'story' || doc?.kind === 'groupDisband' || doc?.kind === 'groupKey' || doc?.kind === 'screenshotPolicy' || doc?.kind === 'screenshotLock') refusal = await handOffDocument(ports, aci, doc, verdict.group, from); // MSGR-33.11: 1:1 only
      else try {
        if (disbandedMessage(r, aci, doc, verdict.group)) { /* keep the ratchet advance only */ }
        else if (doc?.kind === 'text' && verdict.conversation !== null) {
          // MSGR-14.4-DESKTOP: a quote is kept as the quoted id only; its repeated text is never stored. MSGR-14.16-DESKTOP: a card
          // only when its url is one of the body's links (sanitized, its image pointer never fetched: nothing contacts the linked site).
          await record(verdict.conversation, aci, doc.timestamp, doc.body, doc.expireTimerSeconds ?? verdict.timer, doc.quote ? messageKey(doc.quote.authorAci, doc.quote.timestamp) : null,
            false, doc.linkPreview && doc.storyContext?.authorAci !== r.ctx.aci ? receivedCard(doc.body, doc.linkPreview) : null, null, undefined,
            doc.storyContext?.authorAci === r.ctx.aci ? doc.storyContext : null, verdict.group !== null && mentionsMe(doc, r.ctx.aci)); // MSGR-16.7: a mention counts in a GROUP envelope only. MSGR-23.7: a storyContext naming another author is a plain text; a reply to this account's story keeps no card
          if (doc.profileKey) await ports.learnedProfile?.(aci, doc.profileKey); if (doc.blockScreenshotters === true && verdict.group === null) await ports.screenshots()?.relearn(aci, doc.timestamp); // MSGR-33.11-DESKTOP: a text restating the requirement (no row)
          // A text from the sender ends its typing indicator in that chat (MSGR-14.3-DESKTOP).
          ports.typing(verdict.conversation, aci, 'stopped', e.timestamp);
          // MSGR-22.3-DESKTOP: a groupId typing goes ONLY to that group's entry (messages-group.ts groupTypingConversation), never the 1:1 one.
        } else if (doc?.kind === 'typing' && doc.groupId !== undefined) { const to = groupTypingConversation(r, doc.groupId, aci, verdict.group); if (to !== null) ports.typing(to, aci, doc.action, e.timestamp); }
        // Typing without a groupId, like a receipt, only outside a group envelope: the sender's 1:1 conversation.
        else if (doc?.kind === 'typing' && verdict.conversation !== null && verdict.group === null) ports.typing(verdict.conversation, aci, doc.action, e.timestamp);
        else if (doc?.kind === 'attachment' && verdict.conversation !== null && (doc.groupId ?? null) === verdict.group) {
          const sink = ports.attachments?.() ?? null, versions = sink ? accountVersions(r) : null;
          if (!sink) refusal = 'unavailable';
          else if (versions?.[`delete:${messageKey(aci, doc.timestamp)}`] !== undefined) { /* MSGR-14.7-DESKTOP: deleted for this account: no pointer, no row */ }
          else {
            const maxLifetime = Math.min(...doc.attachments.map((file) => file.expireAfterSendSeconds ?? Infinity));
            const expiry = Number.isFinite(maxLifetime) ? Math.min(doc.timestamp, ports.now()) + Math.min(maxLifetime, doc.expireTimerSeconds ?? Infinity) * 1000 : undefined;
            if (expiry === undefined || expiry > ports.now()) {
              await sink.received(messageRef(verdict.conversation, messageKey(aci, doc.timestamp)), doc, verdict.trusted);
              await record(verdict.conversation, aci, doc.timestamp, doc.body ?? '', doc.expireTimerSeconds ?? verdict.timer, null, doc.attachments.some((a) => a.viewOnce), null, versions, expiry);
            }
          }
          if (sink) ports.typing(verdict.conversation, aci, 'stopped', e.timestamp);
        } else if (doc?.kind === 'edit' && verdict.conversation !== null && verdict.group === null) {
          // MSGR-14.6-DESKTOP: only the ENVELOPE sender's own message, within the producer's 24 h document window (message-edit.ts).
          if (await applyPeerEdit(ports.history(), verdict.conversation, aci, doc) === 'dropped') refusal = 'unsupported';
        } else if (doc?.kind === 'reaction' && doc.story === true && verdict.conversation !== null && verdict.group === null) {
          // MSGR-23.7-DESKTOP: a story reaction is a system row, only when it names this account as the story's author (story-reply.ts); never a chip or a notification.
          if (await (ports.storyReaction?.(verdict.conversation, aci, r.ctx.aci, doc) ?? 'dropped') === 'dropped') refusal = 'unsupported';
        } else if ((doc?.kind === 'reaction' || doc?.kind === 'pin') && verdict.conversation !== null && verdict.group === null) {
          // MSGR-14.5-DESKTOP / MSGR-14.8-DESKTOP: the ENVELOPE sender's reaction / pin, only to a live message of its own chat (reactions.ts, pins.ts).
          const outcome = await (doc.kind === 'reaction' ? applyPeerReaction(ports.history(), verdict.conversation, aci, r.ctx.aci, doc) : applyPeerPin(ports.history(), r.store, verdict.conversation, aci, r.ctx.aci, doc, ports.now()));
          if (outcome === 'dropped') refusal = 'unsupported';
          else if (doc.kind === 'reaction') ports.reactionNotify?.(verdict.conversation, aci, r.ctx.aci, doc, outcome); // MSGR-19.6-DESKTOP (reaction-notify.ts)
        } else if (doc?.kind === 'receipt' && verdict.group === null) {
          const receipts = ports.receipts?.() ?? null;
          if (receipts) await receipts.applyPeer(aci, doc); else refusal = 'unavailable';
        } else if (doc?.kind === 'senderKeyDistribution' && verdict.group === null) {
          // Stored only for a synced, unblocked group the sender is an active member of (bounded by the synced groups).
          refusal = !activeIn(readApplied(r.store), doc.groupId, aci) ? 'unknown-sender'
            : await peers.distribution(aci, from, doc.groupId, doc.distributionMessage) ? null : 'malformed';
        } else refusal = doc === null ? 'malformed' : doc.kind === 'text' || (doc.kind === 'typing' && verdict.group === null) ? 'unknown-sender' : 'unsupported';
      } catch { refusal = 'unavailable'; }
    }
    if (refusal) counts[refusal]++;
    if (!gap) handled = e.guid;
    await save(r, processedEnvelope(r.store, e.guid, gap ? null : e.guid, rememberedEnvelopes));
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
  // The chat being typed in: its latest draft waits for a pause of draftSyncIdleMs (one draftSync per pause, not per
  // keystroke save); a switch to another chat or a clear (a send) moves it on at once.
  let typing: { key: string; scope: DraftScope; target: string; text: string } | null = null, cancelIdle: (() => void) | null = null;
  const settleTyping = () => { cancelIdle?.(); cancelIdle = null; if (typing) { draftEmits.set(typing.key, typing); typing = null; } };
  const queueDraft = (m: ChatMember, own: string, text: string) => {
    const scope = scopeOf(m, own);
    if (!scope) return;
    const key = scope.join(':'), next = { key, scope: scope[0], target: scope[1], text };
    if (typing?.key !== key) settleTyping();
    cancelIdle?.(); cancelIdle = null;
    if (text === '') { typing = null; draftEmits.set(key, next); } else {
      typing = next;
      cancelIdle = ports.timer(() => { cancelIdle = null; settleTyping(); if (!stopped) void track(flushDrafts()); }, draftSyncIdleMs);
    }
    if (draftEmits.size > 0) void track(flushDrafts());
  };
  const sendLane = (): ReactLane => ({ member, ready: () => (stopped ? null : ready()), history: () => ports.history(), blocked: blockedDirect, stamp, queue, // reactions.ts + pins.ts
    emit: (event) => { void track(ports.emit(event).catch(() => 'refused')); }, unsupported: () => { counts.unsupported++; } });

  return Object.freeze({
    async send(rowRef: string, text: string, quoteRef = ''): Promise<SendResult> {
      const m = member(rowRef);
      if (!m || typeof text !== 'string' || text.trim() === '' || text.length > maxSendLength || typeof quoteRef !== 'string') throw new Error('send refused');
      const r = ready(), history = ports.history(), chats = ports.chats();
      if (!r || !history || !chats || stopped) return Object.freeze({ state: 'unavailable', messageRef: '' });
      if ((m.row.kind === 'group' && !sendableGroup(r, m.groupId)) || (m.row.kind === 'direct' && (!m.aci || blockedDirect(r, m.aci)))) {
        counts.unsupported++; return Object.freeze({ state: 'unsupported', messageRef: '' });
      }
      // MSGR-14.4-DESKTOP: the quote re-derived from this chat's live history (throws: refused whole, before anything is written).
      const quote = quoteRef === '' ? null : quoteOf(history.quotable(m.row.ref, quoteRef));
      // MSGR-14.16-DESKTOP: the chat's staged card is consumed by every send; a group text carries none (the published rule).
      const taken = ports.previews?.()?.take(m.row.ref, text) ?? null, card = m.row.kind === 'direct' ? taken : null;
      const own = r.ctx.aci, timestamp = stamp(), timer = m.timerSeconds;
      // MSGR-33.11-DESKTOP: while this account requires the DIRECT peer to block screenshots every text restates it; a group text never does.
      const doc = encodeText(timestamp, text, timer, quote, card, m.row.kind === 'direct' && !!m.aci && ports.screenshots()?.ownRequired(m.aci) === true), id = messageKey(own, timestamp);
      await history.recordMessageHistory([{ conversationId: m.id, id, at: timestamp, outgoing: true, text, expiresAt: timer > 0 ? timestamp + timer * 1000 : null,
        quote: quote ? messageKey(quote.authorAci, quote.timestamp) : null, ...(card ? { preview: storedCard(card) } : {}), ...(m.row.kind !== 'noteToSelf' ? { sending: true as const } : {}) }]);
      await chats.recordConversationActivity(m.id, { at: timestamp, unreadCount: 0, mentioned: false });
      const mailbox = ports.mailbox();
      if (mailbox?.drafts().some((d) => d.conversationId === m.id)) { await mailbox.saveDraft(m.id, '', timestamp); queueDraft(m, own, ''); }
      let state: SendState = 'queued';
      if (m.row.kind === 'direct' && m.aci) state = await queue(r, { peerAci: m.aci, timestamp, doc: doc.toString('base64') }, true);
      else if (m.row.kind === 'group' && m.groupId) state = await queue(r, { groupId: m.groupId, timestamp, doc: doc.toString('base64') });
      doc.fill(0);
      // The account's other devices get this account's own copy, never nested in the lane: the published MSGR-7.3-IOS sentSync for a 1:1 text, and
      // (MSGR-6.20-DESKTOP, msgr-ios MSGR-6.19-IOS) the group sentSync for an ACCEPTED group text (group-sent-sync.ts: none while unsupported / unavailable).
      const content = { v: 1 as const, kind: 'text' as const, timestamp, body: text, ...(timer > 0 ? { expireTimerSeconds: timer } : {}), ...(quote ? { quote } : {}),
        ...(card ? { linkPreview: linkPreviewValue(card) } : {}) };
      const copy = m.row.kind !== 'group' ? { v: 1 as const, kind: 'sentSync' as const, destinationAci: m.aci ?? own, timestamp, content }
        : m.groupId ? groupSentText(m.groupId, timestamp, content, state) : null;
      if (copy) void track(ports.emit(copy).catch(() => 'refused'));
      return Object.freeze({ state, messageRef: messageRef(m.id, id) });
    },
    async sendAttachment(rowRef: string, caption: string, encode: (timestamp: number, timer: number, groupId: string | null) => Buffer,
      recorded: (messageRef: string) => Promise<void>, recording?: RecordingSend, expiryCap?: number): Promise<SendResult> {
      const m = member(rowRef);
      if (!m || typeof caption !== 'string' || caption.length > maxSendLength || typeof encode !== 'function') throw new Error('send refused');
      const r = ready(), history = ports.history(), chats = ports.chats();
      const unavailable = Object.freeze({ state: 'unavailable' as const, messageRef: '' });
      const live = () => !stopped && recording?.eligible() !== false;
      if (!r || !history || !chats || !live()) return unavailable;
      const to = attachmentDestination(r, m, recording !== undefined); // MSGR-6.13-DESKTOP: a group goes through the group lane (one batch); no own-device kind carries an attachment (named gap)
      if (!to) { counts.unsupported++; return Object.freeze({ state: 'unsupported', messageRef: '' }); }
      const timestamp = Math.max(ports.now(), lastSent + 1), id = messageKey(r.ctx.aci, timestamp), ref = messageRef(m.id, id);
      const timer = expiryCap === undefined ? m.timerSeconds : Math.min(m.timerSeconds || expiryCap, expiryCap);
      lastSent = timestamp;
      const groupId = 'groupId' in to ? to.groupId : null, activity = { at: timestamp, unreadCount: 0, mentioned: false };
      const row = { conversationId: m.id, id, at: timestamp, outgoing: true, text: caption, expiresAt: timer > 0 ? timestamp + timer * 1000 : null };
      let doc: Buffer | undefined = recording ? undefined : encode(timestamp, timer, groupId);
      const erase = () => { doc?.fill(0); doc = undefined; };
      try {
        await recorded(ref);
        if (!live()) return unavailable;
        doc ??= encode(timestamp, timer, groupId);
        const item: Outbound = { ...to, timestamp, doc: '' };
        if (recording) {
          // Until promotion, the peer sealer borrows these revocable bytes. Only a committed
          // envelope can own an ordinary retained document for a 409/410 re-send.
          const pendingDoc = doc;
          recording.signal.addEventListener('abort', erase, { once: true });
          let published = false;
          const publishHistory = async () => {
            if (!live()) return false;
            await history.recordMessageHistory([row], { batch: recording.batch, finish: () => recording.batch.promote(live, () => {
              item.doc = pendingDoc.toString('base64');
              erase(); published = true; recording.published();
            }) });
            return published;
          };
          await lane(async () => {
            if (!live()) return;
            const sealed = await seal(r, item as Retained, new Map(), false, pendingDoc); // a recording is never to a group (attachmentDestination)
            if (!sealed || !live()) return;
            await chats.recordConversationActivity(m.id, activity, { batch: recording.batch, finish: async () => {
              if (!live()) return false;
              // A later progress-write failure cannot revoke an accepted envelope or create a second retry.
              try { await enqueueSealed(r, item as Retained, sealed, { batch: recording.batch, finish: publishHistory }); }
              catch (error) { if (!published) throw error; }
              return published;
            } });
          });
          return published ? Object.freeze({ state: 'queued', messageRef: ref }) : unavailable;
        }
        item.doc = doc.toString('base64');
        const copy = groupId === null ? null : groupSentAttachment(groupId, timestamp, doc, 'queued'); // MSGR-6.20-DESKTOP: parsed before erase() zeroes it
        erase();
        await history.recordMessageHistory([row]);
        await chats.recordConversationActivity(m.id, activity);
        const state = await queue(r, item);
        if (copy && state !== 'unsupported' && state !== 'unavailable') void track(ports.emit(copy).catch(() => 'refused'));
        return Object.freeze({ state, messageRef: ref });
      } finally { recording?.signal.removeEventListener('abort', erase); erase(); }
    },
    attachmentRefused: (rowRef: string) => { const m = member(rowRef), r = ready(); return !!m && !!r && !stopped && attachmentDestination(r, m, false) === null; },
    edit: (rowRef: string, ref: string, text: string): Promise<EditResult> => sendEdit(sendLane(), ports.now, ports.attachments?.() ?? null, rowRef, ref, text), // message-edit.ts
    react: (rowRef: string, ref: string, emoji: string, remove: boolean) => sendReaction(sendLane(), rowRef, ref, emoji, remove),
    pinLane: () => sendLane(),
    // MSGR-23.20-DESKTOP (stories-post.ts, StoryLane): sealed per device as `story` (never this account, never retained); bundles bounded by firstFetchWaitMs.
    // MSGR-23.10-DESKTOP: story-lane.ts (the 1:1 seal / correct moved there unchanged, plus the group form).
    storyLane: (): StoryLane => createStoryLane({ lane, ready, seal, refreshed, save, deliverGroup, storyItems, storyOut, sendNow: ports.sendNow }),
    draft(rowRef: string): string | null {
      const m = member(rowRef);
      if (!m) return null;
      try { return ports.mailbox()?.drafts().find((d) => d.conversationId === m.id)?.text ?? ''; } catch { return ''; }
    },
    saveDraft(rowRef: string, text: string): Promise<boolean> {
      // The mailbox cache changes only after persistence. Serialize the unchanged check too: a later revert must not
      // be acknowledged against the old value while an explicit Generate snapshot is still being written (MSGR-11.131).
      // MSGR-11.140-DESKTOP: serialized per chat (its conversation id), so a slow save in one chat never delays another's.
      const id = member(rowRef)?.id ?? null, tail = (id !== null ? draftSaves.get(id) : undefined) ?? Promise.resolve();
      const next = tail.then(async () => {
        const m = member(rowRef);
        if (!m || typeof text !== 'string' || text.length > maxDraftLength) throw new Error('draft refused');
        const r = ready(), mailbox = ports.mailbox();
        if (!r || !mailbox || stopped) return false;
        const current = mailbox.drafts().find((d) => d.conversationId === m.id)?.text ?? '';
        if (current === text) return true;
        await mailbox.saveDraft(m.id, text, ports.now());
        queueDraft(m, r.ctx.aci, text);
        return true;
      });
      if (id !== null) {
        const settled = next.catch(() => undefined);
        draftSaves.set(id, settled); void settled.finally(() => { if (draftSaves.get(id) === settled) draftSaves.delete(id); });
      }
      return track(next);
    },
    async typing(rowRef: string, action: TypingAction): Promise<boolean> {
      const m = member(rowRef);
      if (!m || (action !== 'started' && action !== 'stopped')) throw new Error('typing refused');
      const r = ready(), group = m.row.kind === 'group' && m.groupId ? m.groupId : null;
      // A listed direct chat (never a blocked peer) or (MSGR-22.3-DESKTOP) a group this account may send to; never a request.
      if (!r || stopped || (group ? !sendableGroup(r, group) : m.row.kind !== 'direct' || !m.aci || blockedDirect(r, m.aci))) return false;
      const timestamp = Math.max(ports.now(), lastSent + 1), doc = encodeTyping(action, timestamp, group ?? undefined);
      lastSent = timestamp;
      // MSGR-22.3-DESKTOP: the group form (sender keys, one groupSeal, sendNow); its round trip after the lane is released.
      if (group) { const gi = { groupId: group, timestamp, doc: doc.toString('base64') }; doc.fill(0); transient.add(gi); return lane(() => deliverGroup(r, gi)).catch(() => false); }
      const item: Retained = { peerAci: m.aci as string, timestamp, doc: doc.toString('base64') };
      doc.fill(0); transient.add(item);
      // Sealed and staged on the lane; the network round trip after the lane is released.
      const staged = await lane(async () => {
        const s = await seal(r, item, new Map());
        if (s) await stageNow(r, item, s.devices);
        return s;
      }).catch(() => null);
      return staged ? sendOrdered(item, staged.messages) : false;
    },
    async callSignal(peerAci: string, doc: CallDocument): Promise<boolean> {
      const r = ready();
      if (!r || stopped || typeof peerAci !== 'string' || peerAci === r.ctx.aci || blockedDirect(r, peerAci)) return false;
      let bytes: Buffer;
      try { bytes = encodeCall(doc); } catch { return false; }
      const timestamp = Math.max(ports.now(), lastSent + 1);
      lastSent = timestamp;
      const item: Retained = { peerAci, timestamp, doc: bytes.toString('base64') };
      bytes.fill(0); transient.add(item); callItems.add(item);
      // As a typing item: sealed and staged on the lane, the round trip after it is released (never the outbox, never retained).
      const staged = await lane(async () => { const s = await seal(r, item, new Map()); if (s) await stageNow(r, item, s.devices); return s; }).catch(() => null);
      return staged ? sendOrdered(item, staged.messages) : false;
    },
    draftPort: (): DraftPort => Object.freeze({
      conversationFor: (scope: DraftScope, target: string) => {
        const own = ready()?.ctx.aci ?? null;
        return members().find((m) => (scope === 'group' ? m.row.kind === 'group' && m.groupId === target
          : scope === 'noteToSelf' ? m.row.kind === 'noteToSelf' && target === own : m.row.kind === 'direct' && m.aci === target))?.id ?? null;
      },
      saveDraft: async (id: string, text: string, at: number) => { await ports.mailbox()?.saveDraft(id, text, at); },
      listed: () => members().map((m) => m.id),
    }),
    start: () => lane(async () => {
      const r = ready();
      if (!r) return;
      await recoverSentTexts(ports.history(), r.ctx.aci, members, ports.mailbox());
      const progress = readMessagesProgress(r.store), all = ports.received(), cursor = progress.cursor;
      gap = false; handled = cursor;
      for (const e of all.slice(cursor ? all.findIndex((x) => x.guid === cursor) + 1 : 0)) if (peerEnvelope(e)) await process(e);
      if (handled !== null && handled !== cursor) { const latest = readMessagesProgress(r.store); if (latest.cursor !== handled) await save(r, { ...latest, cursor: handled }); }
      await flushDeliveries();
    }).catch(() => undefined),
    // MSGR-11.82-DESKTOP: a burst of pushed envelopes is ONE batch, as start()'s replay: its delivery receipts are flushed once,
    // after the last envelope queued on the lane (one receipt per peer), never one sealed outbox entry per envelope.
    received: (e: DeliveredEnvelope) => {
      if (!peerEnvelope(e) || stopped) return;
      pushed++;
      void lane(async () => { try { await process(e); } finally { if (--pushed === 0) await flushDeliveries(); } }).catch(() => undefined);
    },
    answered: (entry: Readonly<{ id: string; destinationAci: string; group?: true }>, answer: SendAnswer) => {
      if (typeof entry?.id === 'string' && entry.id.startsWith(messageIdPrefix)) void lane(() => correct(entry, answer)).catch(() => undefined);
    },
    // A real (re)connect retries every retained text once, cooling down or not.
    resume: () => lane(async () => { retryAfter.clear(); const r = ready(); if (r) await drain(r); }).catch(() => undefined),
    sendReceipt: (peerAci: string, type: ReceiptType, timestamps: readonly number[]) => lane(async () => {
      const r = ready();
      return r !== null && typeof peerAci === 'string' && peerAci !== r.ctx.aci ? receipt(r, peerAci, type, timestamps) : false;
    }).catch(() => false),
    refusals: () => Object.freeze({ ...counts }),
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
    stop: () => { stopped = true; cancelIdle?.(); cancelIdle = null; typing = null; sent.clear(); draftEmits.clear(); retryAfter.clear(); deliveries.clear(); typingTail.clear(); lateBundles.clear(); },
  });
}

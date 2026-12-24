// TEST BUILD ONLY (MSGR-14.1-DESKTOP): the message path composed exactly as main.ts composeMessages() composes it, over the
// account-state sync harness (fixtures/account-sync/harness.mjs: real encrypted store linked by the production link flow,
// the retained MSGR-7.4-IOS snapshot applied over the production initial-sync path, real libsignal phone, the real outbox /
// delivery session, initial sync, account sync, chat list and search writers). PRODUCTION parts added here: messages.ts,
// messages-boundary.ts, sync-ports messagePeers (link-native peerSessions, real libsignal) and httpsKeyBundle, all through
// the production dispatcher. FAKES: only the network edge (fixtures/sync/harness.mjs `route`: GET /v1/keys/<peer>/<device>
// answers each registered peer device's bundle, PUT /v1/messages/<peer> answers as msgr-server's storeBatch does: 409
// {missingDevices, extraDevices} unless it addresses every live device of that account, then 410 {staleDevices}, else 200;
// PUT /v1/groups/<id>/messages as msgr-server storeGroupBatch does over the `rosters` it holds: every device of every
// active member, this account's own included, the sending device optional, 409/410 as lists of {aci, deviceId}),
// the clock, and the other accounts' devices (fixtures/messages/peers.mjs, real libsignal). Every wait is on a production
// settled() signal, bounded and named.
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { createLinkPreviews, linkPreviewsOn } from '../../../dist/main/link-preview.js';
import { linkPreviewBoundary } from '../../../dist/main/link-preview-boundary.js';
import { httpsGroups } from '../../../dist/main/groups-ports.js';
import { createMessageDeletes } from '../../../dist/main/message-delete.js';
import { messageDeleteBoundary } from '../../../dist/main/message-delete-boundary.js';
import * as messagesModule from '../../../dist/main/messages.js';
import { messagesBoundary } from '../../../dist/main/messages-boundary.js';
import { createQuoteAuthors } from '../../../dist/main/quotes.js';
// MSGR-11.134-DESKTOP: read through the namespace, so this harness still loads on a pre-fix base (no such export: nothing is
// routed to the deadlines there) for the retained red run (fixtures/typing/prefix-red.mjs <base> MSGR-11.134).
// MSGR-11.79-DESKTOP: firstFetchWaitMs likewise (absent on the base: nothing is routed to fetchWaits there).
const { createMessages, typingSendDeadlineMs, firstFetchWaitMs } = messagesModule;
import { reactionsBoundary } from '../../../dist/main/reactions-boundary.js';
import { createPins } from '../../../dist/main/pins.js';
import { pinsBoundary } from '../../../dist/main/pins-boundary.js';
import { createReceipts } from '../../../dist/main/receipts.js';
import { createSafetyNumbers } from '../../../dist/main/safety-numbers.js';
import { safetyBoundary } from '../../../dist/main/safety-boundary.js';
import { createTyping, typingIndicatorsOn } from '../../../dist/main/typing.js';
import { typingBoundary } from '../../../dist/main/typing-boundary.js';
import { searchBoundary } from '../../../dist/main/search-boundary.js';
import * as storiesModule from '../../../dist/main/stories.js';
import * as storiesBoundaryModule from '../../../dist/main/stories-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import * as attachmentsModule from '../../../dist/main/attachments.js';
import { httpsKeyBundle, messagePeers } from '../../../dist/main/sync-ports.js';
import { readApplied } from '../../../dist/main/sync.js';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { pairedHarness, unpairedHarness } from '../account-sync/harness.mjs';
import { alice, bob } from '../account-sync/phone.mjs';
import { entrypoint } from '../unlink/harness.mjs';
import { messageFrame, peerDevice } from './peers.mjs';

// MSGR-19.6-DESKTOP: loaded when present, so this harness still loads on a pre-fix base (no notifier: no reactionNotify port,
// no notify.next handler); the retained red run is fixtures/notifications/retained/msgr-19-6-prefix-red.log.
const reactionNotifyModule = await import('../../../dist/main/reaction-notify.js').catch(() => ({}));
const notifyBoundaryModule = await import('../../../dist/main/notify-boundary.js').catch(() => ({}));
// MSGR-33.14-DESKTOP: likewise (a pre-fix base has neither module: no wipe, no disband port; retained red run fixtures/groups/prefix-red-msgr-33-14.mjs).
const groupWipeModule = await import('../../../dist/main/group-wipe.js').catch(() => ({}));
const groupDisbandModule = await import('../../../dist/main/group-disband.js').catch(() => ({}));
// MSGR-16.6-DESKTOP: likewise (a pre-fix base has no notification composition: no message notifier, no notifications.* handlers; retained red run fixtures/notifications/prefix-red-msgr-16-6.mjs).
const notificationComposeModule = await import('../../../dist/main/notification-compose.js').catch(() => ({}));
// MSGR-16.7-DESKTOP: likewise (a pre-fix base has no chat mute composition: nothing is ever muted, no chats.mute / chats.setMute handler, no `notify` word; retained red run fixtures/notifications/prefix-red-msgr-16-7.mjs).
const chatMuteModule = await import('../../../dist/main/chat-mute-compose.js').catch(() => ({}));
// MSGR-33.11-DESKTOP: likewise (a pre-fix base has no screenshot composition: no `screenshots` port, no screenshots.* handlers; retained red run
// fixtures/screenshot-policy/prefix-red.mjs).
const screenshotComposeModule = await import('../../../dist/main/screenshot-compose.js').catch(() => ({}));
// MSGR-23.7-DESKTOP: likewise (a pre-fix base has no story-reply module: no `storyReaction` / `storyExcerpt` port, no read-time story rule).
const storyReplyModule = await import('../../../dist/main/story-reply.js').catch(() => ({}));

export { alice, bob, entrypoint };
export const groupId = '44444444-4444-4444-8444-444444444444', cara = '33333333-3333-4333-8333-333333333333';
/** Plaintext markers the scenarios send and receive: none may reach the relay, a frame, an ack or the disk in the clear. */
export const markers = Object.freeze(['quartz-lantern-outbound', 'quartz-lantern-inbound', 'quartz-lantern-group', 'quartz-lantern-draft', 'quartz-lantern-to-group']);
const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });
const error = (code) => ({ code, message: code, requestId: 'req-1' });

/** `n` more synced members of the group (lowercase v4-shaped acis), each another account with one device. */
export const extraMemberAcis = (n) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);

/**
 * Linked, snapshot applied, a session both ways with the phone; Alice (2 devices) and Bob (1) are other accounts.
 * `extraMembers` adds that many active members (one device each) to the synced group and the server's roster.
 * `settleMs` bounds waits on service completion; large real-crypto/store fixtures can opt into more host-load headroom.
 * MSGR-33.5-DESKTOP: `ownOthers` is the number of further own devices of this account besides the phone and this computer (live from the
 * start, each a real libsignal device, fixtures/sync/harness.mjs `others`); the default 0 leaves every existing suite unchanged.
 */
export async function messagesHarness({ paired = true, aliceDevices = 2, extraMembers = 0, aliceInGroup = false, typing = false, safety = false, previews = null, settleMs = 60_000, ownOthers = 0, notifications = false, countChats = false } = {}) {
  const h = paired ? await pairedHarness({ settleMs, others: ownOthers }) : await unpairedHarness({ settleMs, others: ownOthers });
  // MSGR-22.3-DESKTOP: `aliceInGroup` also makes Alice (who keeps her direct chat) an active member of the synced group.
  const extra = [...(aliceInGroup ? [alice] : []), ...extraMemberAcis(extraMembers)];
  // The retained MSGR-7.4-IOS vector's group roster names the PRODUCER's example own aci, not this linked account's. The phone
  // re-sends the same state, newer, naming THIS account as the admin member (as a real phone of this account does), through
  // the production initial-sync path (keyed merge: the group record is replaced), so a group send has a roster to address.
  if (readApplied(h.store())) {
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = h.ctx.aci;
    for (const g of state.groups) if (g.groupId === groupId) g.members.push(...extra.map((aci) => ({ aci, role: 'member' })));
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 1 })));
    if (!readApplied(h.store()).groups.some((g) => g.members.some((m) => m.aci === h.ctx.aci))) throw new Error('fixture: own membership not applied');
  }
  const aliceIdentity = peerDevice({ aci: alice }).identity, bobIdentity = peerDevice({ aci: bob }).identity;
  const accounts = new Map([[alice, Array.from({ length: aliceDevices }, (_, i) => peerDevice({ aci: alice, deviceId: i + 1, identity: aliceIdentity }))],
    [bob, [peerDevice({ aci: bob, deviceId: 1, identity: bobIdentity })]], ...extra.filter((aci) => aci !== alice).map((aci) => [aci, [peerDevice({ aci })]])]);
  // The server's roster of the synced group (its snapshot: this account + Bob); a scenario edits it to differ from the snapshot.
  return compose(h, { accounts, reads: new Map(), rosters: new Map([[groupId, [h.ctx.aci, bob, ...extra]]]), typing, safety, previews, notifications, countChats });
}
/** MSGR-22.3-DESKTOP: the typing ports for group rows, as main.ts composes them (a pre-fix base has neither reader nor port). */
function groupTypingPorts(h) {
  return { mayShowGroups: (ids) => h.chats.typingMayShowGroups?.(ids) ?? new Set(), names: (acis) => h.chats.memberNames?.(acis) ?? new Map() };
}

function compose(h, state) {
  const { accounts, rosters } = state;
  const previewClock = { now: 0 };
  // GET /v1/keys over the production httpsKeyBundle, counted: every call, and how many were in flight at once (each answer
  // is held for one event-loop turn, as a real round trip is, so fetches started together are seen together).
  const fetches = { calls: 0, inFlight: 0, peak: 0 }, keyBundle = httpsKeyBundle(h.http);
  // MSGR-11.79-DESKTOP: a scenario may hold every GET /v1/keys round trip (holdFetches: a stalled download) until release().
  let fetchHold = null;
  const fetchBundle = async (...args) => {
    fetches.calls++; fetches.inFlight++; fetches.peak = Math.max(fetches.peak, fetches.inFlight);
    try { if (fetchHold) { fetchHold.enter(); await fetchHold.released; } await new Promise((resolve) => setImmediate(resolve)); return await keyBundle(...args); } finally { fetches.inFlight--; }
  };
  /** msgr-server storeGroupBatch: every device of every active member (this account's own included), the sending device optional. */
  const groupAnswer = (members, body) => {
    const addressed = JSON.parse(body).messages, key = (aci, d) => `${aci}.${d}`, live = new Map();
    for (const aci of members) for (const d of aci === h.ctx.aci ? h.live : accounts.get(aci) ?? []) live.set(key(aci, d.deviceId), d);
    const sending = key(h.ctx.aci, h.ctx.deviceId), sent = new Set(addressed.map((m) => key(m.destinationAci, m.destinationDeviceId)));
    const address = (k) => { const [aci, d] = k.split('.'); return { aci, deviceId: Number(d) }; };
    const missingDevices = [...live.keys()].filter((k) => !sent.has(k)).map(address);
    const extraDevices = [...sent].filter((k) => !live.has(k) && k !== sending).map(address);
    const staleDevices = addressed.filter((m) => live.get(key(m.destinationAci, m.destinationDeviceId))?.registrationId !== m.destinationRegistrationId)
      .map((m) => ({ aci: m.destinationAci, deviceId: m.destinationDeviceId }));
    return missingDevices.length || extraDevices.length ? json(409, { error: error('MISMATCHED_DEVICES'), missingDevices, extraDevices })
      : staleDevices.length ? json(410, { error: error('STALE_DEVICES'), staleDevices }) : json(200, {});
  };
  h.hooks.route = (method, path, body) => {
    for (const [gid, members] of rosters) if (method === 'PUT' && path === `/v1/groups/${gid}/messages`) return groupAnswer(members, body);
    for (const [aci, devices] of accounts) {
      const keyed = devices.find((d) => method === 'GET' && path === `/v1/keys/${aci}/${d.deviceId}`);
      if (keyed) return json(200, keyed.bundleBody());
      if (method !== 'PUT' || path !== `/v1/messages/${aci}`) continue;
      const addressed = JSON.parse(body).messages, ids = addressed.map((m) => m.destinationDeviceId), expected = devices.map((d) => d.deviceId);
      const missingDevices = expected.filter((d) => !ids.includes(d)), extraDevices = ids.filter((d) => !expected.includes(d));
      const staleDevices = addressed.filter((m) => devices.find((d) => d.deviceId === m.destinationDeviceId)?.registrationId !== m.destinationRegistrationId).map((m) => m.destinationDeviceId);
      return missingDevices.length || extraDevices.length ? json(409, { error: error('MISMATCHED_DEVICES'), missingDevices, extraDevices })
        : staleDevices.length ? json(410, { error: error('STALE_DEVICES'), staleDevices }) : json(200, {});
    }
    return null;
  };
  // The decrypt spy proves WHEN decryption was attempted; everything else is the production peer session layer.
  const decrypts = [];
  // MSGR-11.79-DESKTOP: a scenario may take the peer session layer away (peersDown: messages.ts sees null, a `session-failed`).
  let noPeers = false;
  const peers = (ready) => {
    if (noPeers) return null;
    const p = messagePeers(ready);
    return p && Object.freeze({ ...p, open: (aci, d, c) => { decrypts.push({ aci, d }); return p.open(aci, d, c); },
      groupOpen: (aci, d, ...rest) => { decrypts.push({ aci, d, group: true }); return p.groupOpen(aci, d, ...rest); } });
  };
  // The draftSync idle timer (messages.ts `timer` port): armed here, fired only by the scenario (fireDraftTimers).
  // MSGR-11.134-DESKTOP: the same port arms each typing round trip's deadline (typingSendDeadlineMs); those are kept apart
  // (sendDeadlines) on the harness clock and fired only by advance() once due, never by fireDraftTimers.
  // MSGR-11.79-DESKTOP: a send's first bundle-fetch wait (firstFetchWaitMs) is kept apart too (fetchWaits), fired only by advance() once due.
  const draftTimers = [], sendDeadlines = [], fetchWaits = [];
  const timer = (fn, ms) => { const t = { ms, at: h.clock.now + ms, fn, cancelled: false };
    (ms === typingSendDeadlineMs ? sendDeadlines : ms === firstFetchWaitMs ? fetchWaits : draftTimers).push(t); return () => { t.cancelled = true; }; };
  // MSGR-14.3-DESKTOP: the typing service composed as main.ts composes it (synced switch, delivery online, the message path's
  // typing()); its timer port is the scenario's own (typingTimers: armed here, fired only by advance()).
  const typingTimers = [];
  const typingTimer = (fn, ms) => { const t = { at: h.clock.now + ms, fn, cancelled: false }; typingTimers.push(t); return () => { t.cancelled = true; }; };
  // MSGR-14.3-DESKTOP: a scenario may hold the ephemeral sendNow (holdSendNow) to see what waits behind its round trip.
  // MSGR-14.17-DESKTOP: or hold only the NEXT one (holdNextSendNow), letting every later round trip pass.
  let held = null, heldNext = null;
  const sendNow = async (input) => {
    const gate = held ?? heldNext;
    if (gate === heldNext) heldNext = null;
    if (gate) { gate.enter(); await gate.released; }
    return h.session.sendNow(input);
  };
  // MSGR-14.18-DESKTOP: the message path's lane is the initial sync's serial queue (sync.ts exclusive), unchanged; a scenario
  // may wait for the message path's NEXT job to be queued on it (laneQueued), e.g. behind a job holdLane() keeps on it.
  const laneWaiters = [];
  const exclusive = (work) => { const queued = h.sync.exclusive(work); for (const w of laneWaiters.splice(0)) w(); return queued; };
  let messages = null, screenshots = null;
  // MSGR-11.79-DESKTOP: every put the message path makes through its store port (messagePuts: namespace, id, JSON), over the SAME
  // store (an Object.create view: reads and every other method are the store's own).
  const messagePuts = [], recorders = new WeakMap();
  const messageStore = () => {
    const s = h.store();
    if (!s) return s;
    if (!recorders.has(s)) recorders.set(s, Object.freeze(Object.defineProperty(Object.create(s), 'put',
      { value: (ns, id, value) => { messagePuts.push({ ns, id, json: JSON.stringify(value) ?? '' }); return s.put(ns, id, value); } })));
    return recorders.get(s);
  };
  const typing = createTyping({ now: () => h.clock.now, timer: typingTimer, enabled: () => typingIndicatorsOn(h.store()),
    online: () => h.session.status().state === 'online', send: (ref, action) => messages.typing(ref, action), members: () => h.chats.members(),
    // MSGR-22.5-DESKTOP: the chat list's eligibility, as main.ts composes it (MSGR-11.213-DESKTOP: one batched read).
    mayShow: (acis) => h.chats.typingMayShow(acis), ...groupTypingPorts(h) });
  // MSGR-14.2-DESKTOP: receipts composed as main.ts composes them (the message path's sendReceipt, the account sync's emit).
  const receipts = createReceipts({ context: () => h.context(), store: () => h.store(), now: () => h.clock.now, chats: () => h.chats, search: () => h.search,
    history: () => h.search, emit: (event) => h.account.emit(event), send: (aci, type, timestamps) => messages.sendReceipt(aci, type, timestamps) });
  // MSGR-15.2-DESKTOP: the safety numbers composed as main.ts composes them (the same peer layer, bundle fetch, chat list,
  // account sync emit, the initial sync's lane and messages.resume as the release); always the messages' gate, as in main.ts.
  const ready = () => { const ctx = h.context(), store = h.store(); return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null; };
  const safety = createSafetyNumbers({ ready, peers: messagePeers, fetchBundle, members: () => h.chats.members(), emit: (event) => h.account.emit(event),
    exclusive: (work) => h.sync.exclusive(work), release: () => messages.resume(), now: () => h.clock.now });
  // MSGR_SAFETY_GATE=off leaves the gate out (the optional port absent = exactly the pre-fix message path), for the retained pre-fix red run.
  const gate = process.env.MSGR_SAFETY_GATE === 'off' ? {} : { safety: () => safety };
  // MSGR-14.16-DESKTOP: with `previews: {fetchPage, parse}` the production link previews composed as main.ts composes them (the
  // synced setting, the chat list's direct rows); only the page fetch and the worker parse are the scenario's seams.
  const previews = state.previews ? createLinkPreviews({ enabled: () => linkPreviewsOn(h.store()),
    direct: (ref) => { const m = h.chats.members().find((x) => x.row.ref === ref); return m ? m.row.kind === 'direct' : null; },
    fetchPage: state.previews.fetchPage, parse: state.previews.parse }) : null;
  if (previews) gate.previews = () => previews;
  // MSGR-23.4-DESKTOP: the stories service composed as main.ts composes it (the same store, the harness clock); its one-shot
  // timer port is the scenario's own (storyTimers: armed here, fired only by advance() once due). Read through the namespace,
  // so this harness still loads on a pre-fix base (no stories module: no story port, as before) for the retained red run.
  const storyTimers = [];
  // MSGR-23.7-DESKTOP: `ownAci` as main.ts passes it (this account's own saved stories are never a received row; saveOwn keeps one).
  const stories = storiesModule.createStories?.({ store: () => h.store(), now: () => h.clock.now, members: () => h.chats.members(), ownAci: () => h.ctx.aci,
    timer: (fn, ms) => { const t = { at: h.clock.now + ms, fn, cancelled: false }; storyTimers.push(t); return () => { t.cancelled = true; }; } }) ?? null;
  if (stories) { gate.stories = () => stories; h.hooks.settled.push(() => stories.settled()); }
  // MSGR-23.7-DESKTOP: the story reaction / own-story excerpt ports composed as main.ts composes them (absent on a pre-fix base).
  if (stories && storyReplyModule.receivedStoryReaction) {
    gate.storyReaction = (conversationId, aci, own, doc) => storyReplyModule.receivedStoryReaction(h.search, (id) => h.chats.members().find((m) => m.id === id)?.row.title ?? '', conversationId, aci, own, doc, h.clock.now);
    gate.storyExcerpt = (timestamp) => { const s = storyReplyModule.ownStory(stories, h.ctx.aci, h.clock.now, timestamp); return s ? storyReplyModule.storyExcerpt(s) : ''; };
  }
  // MSGR-11.82-DESKTOP: the message path's chat-list reads (chats().members(), each a chats.ts row rebuild) are COUNTED, a spy
  // like `decrypts`; every call still reaches the production chat list.
  // MSGR-19.6-DESKTOP: the reaction notifier composed as main.ts composes it (the chat list, the search history, the sealed
  // attachment records); the window focus and the OS notification sender are the scenario's seams (notifyWindow.focused,
  // osNotifications: every title/body main.ts would hand to Electron's Notification).
  // MSGR-33.14-DESKTOP: notify answers a handle like main.ts's Electron Notification; closedNotifications records every close().
  const notifyWindow = { focused: false }, osNotifications = [], closedNotifications = [];
  // MSGR-16.6-DESKTOP: the OS notifications composed by the SAME composeNotifications main.ts calls (reactions + messages + the content
  // level + the boundary), over a fake Electron Notification: `osNotifications` is every options object the constructor was given at
  // show(), `handles` the fake instances (emit('reply' | 'action' | 'click', ...) is what the OS would send), `closedNotifications` every
  // close(). Read through the namespace, so this harness still loads on a pre-fix base (no module: the MSGR-19.6 notifier below, no message port).
  const handles = [], surfaces = [], notifyTimers = [], lock = { app: null, screen: false }, power = new Map();
  class FakeNotification {
    static isSupported() { return state.notifySupported !== false; }
    constructor(options) { this.options = options; this.listeners = new Map(); this.closes = 0; this.shown = false; handles.push(this); }
    show() { this.shown = true; osNotifications.push(this.options); }
    close() { this.closes++; closedNotifications.push({ title: this.options.title, body: this.options.body }); }
    on(event, listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
    /** What the OS would send: reply -> (event, text); action -> (event, index); click -> (event). */
    emit(event, ...args) { for (const fn of this.listeners.get(event) ?? []) fn({}, ...args); }
  }
  const closeReasons = [];
  // MSGR-16.7-DESKTOP: the chat mute composed by the SAME composeChatMute main.ts calls (the account sync's emit, the harness clock); `applied` closes the chat's live notifications as main.ts does.
  // With `countChats` its chat-list reads are COUNTED apart from the notifier's (muteReads: members() builds every row, listedMember() one).
  const muteReads = { members: 0, listedMember: 0 };
  const muteChats = () => (state.countChats ? Object.freeze({ ...h.chats, members: () => { muteReads.members++; return h.chats.members(); },
    listedMember: (ref) => { muteReads.listedMember++; return h.chats.listedMember(ref); } }) : h.chats);
  const chatMute = chatMuteModule.composeChatMute?.({ store: () => h.store(), linked: () => h.context().state === 'ready-for-initial-sync', ownAci: () => h.ctx.aci,
    chats: muteChats, emit: (event) => h.account.emit(event), now: () => h.clock.now, applied: (ref) => { notes?.muted(ref); } }) ?? null;
  // MSGR-11.291-DESKTOP: with `countChats` the notifier's chat-list reads are COUNTED (members() builds every row, listedMember() one); every call still reaches the production chat list.
  const notifyReads = { members: 0, listedMember: 0 };
  const notifyChats = () => (state.countChats ? Object.freeze({ ...h.chats, members: () => { notifyReads.members++; return h.chats.members(); },
    listedMember: (ref) => { notifyReads.listedMember++; return h.chats.listedMember(ref); } }) : h.chats);
  // MSGR-33.11-DESKTOP: `locked` as main.ts passes it (the screenshot lock rule over the listed member); absent on a pre-fix base.
  const notes = notificationComposeModule.composeNotifications?.({ chatNotify: (member) => chatMute?.notify(member) ?? 'all', platform: () => state.notifyPlatform ?? 'linux', focused: () => notifyWindow.focused, Notification: FakeNotification,
    chats: notifyChats, search: () => h.search, store: () => h.store(), attachmentKind: (ref) => { const s = h.store(); return s ? attachmentsModule.attachmentKind(s, ref) : null; },
    redacted: (member) => (screenshots?.redactedMember ?? screenshots?.lockedMember)?.(member) ?? false, appLocked: () => lock.app?.locked() ?? false, locked: () => (lock.app?.locked() ?? false) || lock.screen,
    messages: () => messages, receipts: () => receipts, now: () => h.clock.now, surface: () => { surfaces.push(h.clock.now); },
    timer: (fn, ms) => { const t = { at: h.clock.now + ms, fn, cancelled: false }; notifyTimers.push(t); return () => { t.cancelled = true; }; }, closed: (ref, reason) => { closeReasons.push({ ref, reason }); } }) ?? null;
  if (notes) notes.bindPower({ on: (event, listener) => { power.set(event, listener); } });
  // MSGR-11.291-DESKTOP: search.ts's `changed` reaches the notifier as main.ts's does (the sync harness reads `hooks.historyChanged ?? hooks.protectedChanged`, so the
  // old fallback keeps running). Optional chaining keeps the pre-fix base loadable (no historyChanged on its notifier).
  if (state.notifications) h.hooks.historyChanged = () => { h.hooks.protectedChanged?.(); notes?.historyChanged?.(); };
  const reactionNotes = notes?.reactions ?? reactionNotifyModule.createReactionNotifier?.({ members: () => h.chats.members(), history: () => h.search,
    attachmentKind: (ref) => { const s = h.store(); return s ? attachmentsModule.attachmentKind(s, ref) : null; },
    muted: (member) => (chatMute?.notify(member) ?? 'all') !== 'all',
    focused: () => notifyWindow.focused, notify: (title, body) => { osNotifications.push({ title, body }); return { close: () => { closedNotifications.push({ title, body }); } }; },
    locked: (member) => (screenshots?.redactedMember ?? screenshots?.lockedMember)?.(member) ?? false }) ?? null;
  if (reactionNotes) gate.reactionNotify = (conversationId, aci, own, doc, outcome) => reactionNotes.reacted(conversationId, aci, own, doc, outcome);
  // MSGR-16.6-DESKTOP: the optional message port is bound only when a scenario asks (`notifications: true`), as main.ts binds it, so every
  // earlier suite (which counts osNotifications for reactions) keeps its exact expectations.
  if (notes && state.notifications) gate.messageNotify = (conversationId, aci, timestamp, mentioned) => notes.messages.received(conversationId, aci, timestamp, mentioned);
  // MSGR-33.14-DESKTOP: the group wipe and the disband service composed as main.ts composes them (the same store, lane, search, chat
  // list, mailbox, stories and notifier; the group client is the production httpsGroups over the harness's http with its gone()
  // observer). Read through the namespaces, so this harness still loads on a pre-fix base (no modules: no port, as before).
  // wipeCancels records every chat row ref the wipe asked the notifier to cancel.
  const wipeCancels = [], groupAuth = () => { const c = h.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; };
  const groupWipe = groupWipeModule.createGroupWipe?.({ store: () => h.store(), exclusive, search: () => h.search, chats: () => h.chats, mailbox: () => h.mailbox,
    stories: () => stories, cancel: (refs) => { wipeCancels.push(...refs); if (notes) notes.cancel(refs); else reactionNotes?.cancel?.(refs); }, now: () => h.clock.now }) ?? null;
  let groupDisband = null;
  groupDisband = groupWipe && groupDisbandModule.createGroupDisband ? groupDisbandModule.createGroupDisband({ store: () => h.store(), context: () => h.context(), wipe: groupWipe,
    client: () => httpsGroups(h.http, groupAuth, (id) => groupDisband.gone(id)) }) : null;
  if (groupDisband) {
    gate.groupDisband = () => groupDisband; h.hooks.syncPorts.groupDisband = () => groupDisband; h.hooks.settled.push(() => groupDisband.settled());
    h.hooks.answered.push((entry, answer) => groupDisband.answered(entry, answer)); h.hooks.connected.push(() => { void groupDisband.resume(); });
  }
  // MSGR-15.5-DESKTOP: the link joiner's journal (groups-join.ts) is composed by fixtures/groups/state.mjs over this message path and set here
  // (absent: no pending joins, exactly the pre-15.5 path); messages.ts reads it lazily through the optional `groupJoins` port, as main.ts binds it.
  const joinsHolder = { current: null };
  gate.groupJoins = () => joinsHolder.current;
  // MSGR-33.11-DESKTOP: the screenshot requirement composed as main.ts composes it: the same store, chat list, search, the message path's lane, the
  // account sync's emit and the production group client over the harness's http (its `seen` observer = screenshots.observed); `groups` is the info()
  // refresh port (`h.hooks.groups`, set by fixtures/groups/state.mjs when a group service exists; else none). `platform` defaults to 'linux' (MSGR-33.12-DESKTOP: darwin and win32
  // can block screenshots, so the MSGR-33.11 lock suites are pinned to the platform where a requirement locks, whatever host runs them; a
  // MSGR-33.12 test calls setPlatform('darwin' | 'win32') and setWindow(fake)).
  const seenGroup = (id, record) => screenshots.observed(id, record);
  // MSGR-16.3-DESKTOP: the MSGR-12.2 display decision runs over the production default (baseline report, this host, NO certification records: nothing is
  // ever certified) unless a test calls setCertified(report, identity, records), a controlled fixture proving the policy's rules, never evidence.
  screenshots = screenshotComposeModule.composeScreenshots?.({ store: () => h.store(), context: () => h.context(), platform: () => state.platform ?? 'linux', window: () => state.window ?? null,
    capturing: () => { if (state.capturing === 'throw') throw new Error('unreadable'); return state.capturing === true; }, // MSGR-15.12-DESKTOP: no display share unless a test sets setCapturing(true | 'throw')
    app: { version: '0.0.0-test' }, get report() { return state.certified?.report; }, get identity() { return state.certified?.identity; }, get records() { return state.certified?.records; },
    chats: () => h.chats, search: () => h.search, lane: () => messages.pinLane(), emit: (event) => h.account.emit(event), exclusive: (work) => h.sync.exclusive(work),
    groups: () => h.hooks.groups?.() ?? { info: () => null }, now: () => h.clock.now,
    client: () => httpsGroups(h.http, groupAuth, (id) => groupDisband?.gone(id), seenGroup) }) ?? null;
  if (screenshots) { gate.screenshots = () => screenshots.port; h.hooks.settled.push(() => screenshots.settled()); h.hooks.connected.push(() => screenshots.resume()); }
  const memberReads = { count: 0 };
  const chatsPort = () => h.chats && Object.freeze({ ...h.chats, members: () => { memberReads.count++; return h.chats.members(); } });
  messages = createMessages({ context: () => h.context(), store: messageStore, peers, fetchBundle, ...gate,
    enqueue: (input) => h.session.enqueue(input), sendNow, received: () => h.mailbox.history().received, now: () => h.clock.now, timer,
    history: () => h.search, chats: chatsPort, mailbox: () => h.mailbox, emit: (event) => h.account.emit(event), exclusive,
    // MSGR-14.10-DESKTOP: main.ts's attachment sink, composed by fixtures/attachments/harness.mjs (absent: refused as unavailable).
    attachments: () => h.hooks.attachments?.() ?? null, receipts: () => receipts,
    learnedProfile: (aci, key) => h.hooks.learnedProfile?.(aci, key),
    typing: (conversationId, aci, action, sentAt) => typing.received(conversationId, aci, action, sentAt),
    // MSGR-15.9-DESKTOP: where a decrypted call step goes, as main.ts composes it (fixtures/calls/harness.mjs sets the call service).
    calls: (aci, doc, sentAt) => { if (!h.hooks.calls) throw new Error('no call service'); h.hooks.calls(aci, doc, sentAt); } });
  h.hooks.received.push((e) => messages.received(e)); h.hooks.answered.push((entry, answer) => messages.answered(entry, answer));
  h.hooks.connected.push(() => { typing.reset(); void messages.resume(); }); h.hooks.drafts = () => messages.draftPort();
  h.hooks.settled.push(() => messages.settled()); h.hooks.settled.push(() => typing.settled());
  // The typing pair is served only when a scenario asks (`typing: true`): without it compose.js's typing.set is refused, as
  // before this ticket, so the composer suites' exact wire stays theirs.
  // MSGR-14.4-DESKTOP: the quote attribution composed as main.ts composes it (this account's aci, the store, the listed chats).
  const quotes = createQuoteAuthors({ own: () => h.ctx.aci, store: () => h.store(), members: () => h.chats.members() });
  // MSGR-14.7-DESKTOP: Delete for me composed as main.ts composes it (the listed chats, the search history, the chat activity
  // and the account sync's emit: applied locally, then one sealed own-device deleteSync).
  const deletes = createMessageDeletes({ ready: () => { const c = h.context(), s = h.store(); return c.state === 'ready-for-initial-sync' && s ? { ownAci: c.aci, store: s } : null; },
    members: () => h.chats.members(), history: () => h.search, activity: () => h.chats, emit: (event) => h.account.emit(event), now: () => h.clock.now });
  h.hooks.settled.push(() => deletes.settled());
  // MSGR-14.8-DESKTOP: pins composed as main.ts composes them (the listed chats, the message path's lane, the account sync's emit).
  const pins = createPins({ members: () => h.chats.members(), lane: () => messages.pinLane(), emit: (event) => h.account.emit(event) });
  // MSGR-22.5-DESKTOP: chats.list reads the typing service's rows, as main.ts composes it.
  // MSGR-30.3-DESKTOP: and the safety numbers' verifiedPeers() for each row's `verified`, the same `() => safety` main.ts passes.
  // MSGR-33.11-DESKTOP: the lock readers main.ts passes each content boundary (absent on a pre-fix base: nothing is ever locked).
  const lockedRef = (ref) => screenshots?.lockedRef(ref) ?? false;
  const handlers = Object.freeze({ ...chatsBoundary(() => h.chats, () => h.clock.now, () => 0, () => typing, () => safety, () => null, () => screenshots?.lockedMember ?? null, () => screenshots?.redactedMember ?? null, () => chatMute?.notify ?? null), ...messageDeleteBoundary(() => deletes), ...(chatMute ? chatMute.boundary : {}),
    // MSGR-14.5-DESKTOP: the reactions view needs this account's aci (main.ts: the linked context's), and messages.react.
    ...searchBoundary(() => h.search, () => h.chats, () => h.clock.now, () => receipts, () => null, () => quotes, () => h.ctx.aci, () => 0, screenshots?.searchLocks,
      (aci, timestamp) => storyReplyModule.ownStory?.(stories, aci, h.clock.now, timestamp) != null),
    ...messagesBoundary(() => messages, notes ? notes.receipts(() => receipts) : () => receipts), ...reactionsBoundary(() => messages), ...pinsBoundary(() => pins, () => h.clock.now, lockedRef), ...(state.typing ? typingBoundary(() => typing, (ref) => screenshots?.lock.lockedRef(ref) ?? false) : {}),
    ...(state.safety ? safetyBoundary(() => safety) : {}), ...(previews ? linkPreviewBoundary(() => previews, () => h.search, () => h.chats, (ref) => messages.draft(ref), () => previewClock.now, lockedRef) : {}),
    ...(screenshots ? screenshots.boundary : {}),
    ...(stories ? storiesBoundaryModule.storiesBoundary(() => stories) : {}),
    ...(notes ? notes.boundary : reactionNotes && notifyBoundaryModule.notifyBoundary ? notifyBoundaryModule.notifyBoundary(() => reactionNotes) : {}) });
  const responses = [];
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    responses.push(JSON.stringify(answer));
    return answer;
  };
  const me = () => ({ aci: h.ctx.aci, deviceId: h.ctx.deviceId });
  /** Every PUT /v1/messages/<aci> this computer sent, with the server's answer status. */
  const putsTo = (path) => {
    const all = h.requests.filter((r) => r.method === 'PUT');
    return all.map((r, i) => ({ r, status: h.answers[i] })).filter((x) => x.r.path === path).map((x) => ({ status: x.status, body: JSON.parse(x.r.body) }));
  };
  const puts = (aci) => putsTo(`/v1/messages/${aci}`);
  /** Every PUT /v1/groups/<id>/messages this computer sent, with the server's answer status. */
  const groupPuts = (gid = groupId) => putsTo(`/v1/groups/${gid}/messages`);
  const f = {
    h, messages, receipts, typing, safety, previews, deletes, accounts, rosters, handlers, call, responses, decrypts, me, puts, groupPuts, fetches, quotes, pins, stories, memberReads, messagePuts,
    chatMute, muteReads, reactionNotes, notifyWindow, osNotifications, closedNotifications, groupWipe, groupDisband, wipeCancels, joinsHolder,
    /** MSGR-16.6-DESKTOP: the notifications composition (null on a pre-fix base), the fake Notification instances, surface calls, content-free close reasons and the seams. */
    notes, handles, surfaces, closeReasons, notifyReads, notifyTimers: () => notifyTimers.filter((t) => !t.cancelled),
    setNotifyPlatform(platform) { state.notifyPlatform = platform; }, setNotifySupported(on) { state.notifySupported = on; },
    /** The app lock (fixtures/app-lock/harness.mjs's PRODUCTION composition over the armed-policy fixture) drives the lock, as main.ts subscribes it. */
    bindAppLock(appLock) { lock.app = appLock; appLock.subscribe((on) => notes?.lockChanged(on)); },
    /** The OS screen lock, through the production powerMonitor binding (`lock-screen`); the unlock event reaches nothing (one way). */
    setScreenLocked(on) { lock.screen = on; power.get(on ? 'lock-screen' : 'unlock-screen')?.(); if (!on) notes?.lockChanged(false); },
    /** MSGR-33.11-DESKTOP: the screenshot composition (null on a pre-fix base), the group GET observer the group clients pass as `seen`, and the platform seam. */
    screenshots, seenGroup, setPlatform(platform) { state.platform = platform; }, setWindow(window) { state.window = window; }, setCapturing(value) { state.capturing = value; },
    /** MSGR-16.3-DESKTOP: a controlled MSGR-12.2 report / host identity / certification records for the display decision (omit = the production default). */
    setCertified(report, identity, records) { state.certified = report === undefined ? undefined : { report, identity, records }; },
    /** MSGR-23.4-DESKTOP: armed, not yet fired or cancelled story expiry timers. */
    storyTimers: () => storyTimers.filter((t) => !t.cancelled),
    /** MSGR-14.3-DESKTOP: armed, not yet fired or cancelled typing timers. */
    typingTimers: () => typingTimers.filter((t) => !t.cancelled),
    /** Holds every sendNow round trip until release(): `entered` resolves when the first one reaches the relay edge. */
    holdSendNow() {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
      held = { enter, released };
      return { entered, release: () => { held = null; release(); } };
    },
    /** MSGR-14.17-DESKTOP: holds ONLY the next sendNow round trip until release() (later ones pass): `entered` resolves when it reaches the relay edge. */
    holdNextSendNow() {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
      const gate = { enter, released };
      heldNext = gate;
      return { entered, release: () => { if (heldNext === gate) heldNext = null; release(); } };
    },
    /**
     * MSGR-14.18-DESKTOP: holds the serial lane (the SAME sync.ts exclusive queue messages.ts seals on) with another job:
     * `entered` resolves once that job runs; release(work) lets it run `work` (still on the lane, so before anything queued
     * behind it) and finish, resolving when it did. Never call settled() while held: it waits on what is queued behind.
     */
    holdLane() {
      let enter, open, inside = null, released = false;
      const entered = new Promise((resolve) => { enter = resolve; }), gate = new Promise((resolve) => { open = resolve; });
      const done = h.sync.exclusive(async () => { enter(); await gate; await inside?.(); });
      return { entered, release: (work) => { if (!released) { released = true; inside = work ?? null; open(); } return done; } };
    },
    /** MSGR-14.18-DESKTOP: resolves when the message path queues its next job on the lane. */
    laneQueued: () => new Promise((resolve) => { laneWaiters.push(resolve); }),
    /**
     * Moves the controlled clock by `ms` and fires every typing timer now due through its OWN callback (the production expiry
     * path); the count of typing.ts timers fired. MSGR-11.134-DESKTOP: due typing round-trip deadlines fire too (not counted).
     */
    advance(ms) {
      h.clock.now += ms; previewClock.now += ms;
      for (const t of [...sendDeadlines, ...fetchWaits].filter((d) => !d.cancelled && d.at <= h.clock.now)) { t.cancelled = true; t.fn(); }
      // MSGR-23.4-DESKTOP: a due story expiry timer fires through its own callback (the production expiry path; not counted).
      for (const t of storyTimers.filter((d) => !d.cancelled && d.at <= h.clock.now)) { t.cancelled = true; t.fn(); }
      // MSGR-16.6-DESKTOP: a due notification expiry timer fires through its own callback (the production expiry path; not counted).
      for (const t of notifyTimers.filter((d) => !d.cancelled && d.at <= h.clock.now)) { t.cancelled = true; t.fn(); }
      const due = typingTimers.filter((t) => !t.cancelled && t.at <= h.clock.now); for (const t of due) { t.cancelled = true; t.fn(); } return due.length;
    },
    /** MSGR-11.79-DESKTOP: with `down` the peer session layer is unavailable (messages.ts's ports.peers answers null). */
    peersDown(down) { noPeers = Boolean(down); },
    /** MSGR-11.79-DESKTOP: armed, not yet fired or cancelled first bundle-fetch waits of sends. */
    fetchWaits: () => fetchWaits.filter((t) => !t.cancelled),
    /** MSGR-11.79-DESKTOP: holds every GET /v1/keys round trip until release(): `entered` resolves when the first one reaches the relay edge. */
    holdFetches() {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
      fetchHold = { enter, released };
      return { entered, release: () => { fetchHold = null; release(); } };
    },
    /** MSGR-11.134-DESKTOP: armed, not yet fired or cancelled typing round-trip deadlines; `armed()` counts every one ever armed. */
    sendDeadlines: Object.assign(() => sendDeadlines.filter((t) => !t.cancelled), { armed: () => sendDeadlines.length }),
    device: (aci, n = 1) => accounts.get(aci)[n - 1],
    /** The production peer session layer over this computer's store (link-native peerSessions), as messages.ts gets it. */
    peerLayer: () => messagePeers({ ctx: h.context(), store: h.store() }),
    /** Fires every armed, not cancelled draftSync idle timer (the user stopped typing); the count fired. */
    fireDraftTimers() { const due = draftTimers.splice(0).filter((t) => !t.cancelled); for (const t of due) t.fn(); return due.length; },
    /** Every settled() signal, repeated until nothing more was started (answers can start a corrected re-send). */
    async settled(name = 'messages settled') { for (let i = 0; i < 4; i++) await h.settled(`${name} (${i + 1})`); },
    /** The row ref the chat list gives the renderer for `title`. */
    async ref(title) {
      const s = await call('chats.status');
      for (let index = 0; index < s.rows; index++) { const row = await call('chats.list', { index }); if (row.title === title) return row.ref; }
      throw new Error(`no listed chat ${title}`);
    },
    /** `device` reads every 200-answered item addressed to it it has not read yet, each once (the ratchet moves). */
    async reads(device) {
      const docs = [], key = `${device.aci}.${device.deviceId}`, done = state.reads.get(key) ?? 0, accepted = puts(device.aci).filter((p) => p.status === 200);
      for (const p of accepted.slice(done)) for (const m of p.body.messages) {
        if (m.destinationDeviceId === device.deviceId && m.destinationRegistrationId === device.registrationId) docs.push({ type: m.type, text: await device.open(me(), m.content) });
      }
      state.reads.set(key, accepted.length);
      return docs;
    },
    /**
     * `device` (a member) first processes every sender-key hand-off this computer sent it 1:1, then groupDecrypt-s each
     * 200-answered group copy addressed to it (aci, device id AND registration id) it has not read yet: the unpadded texts.
     */
    async groupReads(device, gid = groupId) {
      const handoffs = [];
      for (const d of await f.reads(device)) {
        const doc = JSON.parse(d.text);
        if (doc.kind === 'senderKeyDistribution' && doc.groupId === gid) { handoffs.push(d.type); await device.processDistribution(me(), doc.distributionMessage); }
      }
      const texts = [], key = `group:${gid}:${device.aci}.${device.deviceId}`, done = state.reads.get(key) ?? 0, accepted = groupPuts(gid).filter((p) => p.status === 200);
      for (const p of accepted.slice(done)) for (const m of p.body.messages) {
        if (m.destinationAci === device.aci && m.destinationDeviceId === device.deviceId && m.destinationRegistrationId === device.registrationId) texts.push(await device.groupOpen(me(), m.content));
      }
      state.reads.set(key, accepted.length);
      return { handoffs, texts };
    },
    /** `device` installs a session to this computer from its published prekeys (a first message is then a PreKeySignalMessage). */
    async pairWith(device) { const upload = state.upload ??= await h.publishPrekeys(); await device.installFromUpload(me(), upload, h.ctx.registrationId); },
    /**
     * One 1:1 envelope frame from `device` carrying `doc`. `type` overrides the envelope tag (MSGR-14.23-DESKTOP: an updated
     * peer tags typing `typing` whatever the bytes are); `form` reports what the sealed bytes are ('prekey' | 'ciphertext').
     */
    async frame(device, doc, { sourceAci = device.aci, sourceDeviceId = device.deviceId, timestamp = h.clock.now, type, form } = {}) {
      const sealed = await device.seal(me(), doc);
      if (form) form(sealed.type);
      return messageFrame({ type: type ?? sealed.type, sourceAci, sourceDeviceId, timestamp, content: sealed.content });
    },
    /** Pushes frames, then waits for persistence, ack and every consumer. */
    async deliver(frames) { await h.deliver(frames); await f.settled(`delivered ${frames.length} frame(s)`); },
    /** The on-device transcript of the chat titled `title` (production search.ts over the real store). */
    async transcript(title) { const o = await call('messages.open', { chatRef: await f.ref(title), messageRef: '' });
      const rows = []; for (let index = 0; index < o.count; index++) rows.push(await call('messages.list', { index })); return rows; },
    /** Quit and relaunch over the same store: a fresh mailbox, session, coordinators and message path; the peers keep their state. */
    async relaunch() {
      messages.stop(); typing.stop(); stories?.stop();
      // Match main.ts: peer relay routes and all answer/connected consumers exist before the socket flushes the backlog.
      // The relay request log starts empty; its read cursors restart too, while the peers keep their ratchets.
      // MSGR-23.4-DESKTOP: as composeLink, the stories sweep runs before the message path starts.
      const next = await h.relaunch({ autoConnect: false }), g = compose(next, { ...state, reads: new Map() });
      await g.stories?.start(); await g.messages.start(); await next.reconnect(); await g.settled('relaunched');
      return g;
    },
    cleanup: () => { messages.stop(); typing.stop(); stories?.stop(); return h.cleanup(); },
  };
  return f;
}

/** A started message path over the harness (the inbox replayed), ready for the scenarios. */
export async function messagesFixture(options) {
  const f = await messagesHarness(options);
  await f.stories?.start();
  await f.messages.start(); await f.settled('started');
  return f;
}

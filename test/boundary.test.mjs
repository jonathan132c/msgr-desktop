import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/native-boundary.js';
import { aboutBoundary } from '../dist/main/about-boundary.js';
import { backupsBoundary } from '../dist/main/backups-boundary.js';
import { createAppearance } from '../dist/main/appearance.js';
import { appearanceBoundary } from '../dist/main/appearance-boundary.js';
import { storiesBoundary } from '../dist/main/stories-boundary.js';
import { storyListsBoundary } from '../dist/main/story-lists-boundary.js';
import { storyGroupsBoundary } from '../dist/main/story-groups-boundary.js';
import { createStoryPick } from '../dist/main/story-media-pick.js';
import { createChatActions } from '../dist/main/chat-actions.js';
import { chatActionsBoundary } from '../dist/main/chat-actions-boundary.js';
import { createChatFolders } from '../dist/main/chat-folders.js';
import { chatFoldersBoundary } from '../dist/main/chat-folders-boundary.js';
import { createChatLayout } from '../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../dist/main/chat-layout-boundary.js';
import { createChatRequests } from '../dist/main/chat-requests.js';
import { chatRequestsBoundary } from '../dist/main/chat-requests-boundary.js';
import { createChatReport } from '../dist/main/chat-report.js';
import { chatReportBoundary } from '../dist/main/chat-report-boundary.js';
import { chatsBoundary } from '../dist/main/chats-boundary.js';
import { createDiagnosticsHandlers } from '../dist/main/diagnostics.js';
import { createDisappearing } from '../dist/main/disappearing.js';
import { disappearingBoundary } from '../dist/main/disappearing-boundary.js';
import { deliveryBoundary } from '../dist/main/delivery-boundary.js';
import { idleBoundary } from '../dist/main/idle-boundary.js';
import { createAttachments } from '../dist/main/attachments.js';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { createMessageDeletes } from '../dist/main/message-delete.js';
import { messageDeleteBoundary } from '../dist/main/message-delete-boundary.js';
import { createMessages } from '../dist/main/messages.js';
import { messagesBoundary } from '../dist/main/messages-boundary.js';
import { createIdleExpiry } from '../dist/main/idle-expiry.js';
import { createMediaProtection } from '../dist/main/media-protection.js';
import { linkBoundary } from '../dist/main/link-boundary.js';
import { linksBoundary } from '../dist/main/links-boundary.js';
import { createLinkPreviews } from '../dist/main/link-preview.js';
import { linkPreviewBoundary } from '../dist/main/link-preview-boundary.js';
import { createOnboarding } from '../dist/main/onboarding.js';
import { onboardingBoundary } from '../dist/main/onboarding-boundary.js';
import { staticLinkFlow } from '../dist/main/provisioning.js';
import { reactionsBoundary } from '../dist/main/reactions-boundary.js';
import { createPins } from '../dist/main/pins.js';
import { createPrivacy } from '../dist/main/privacy.js';
import { privacyBoundary } from '../dist/main/privacy-boundary.js';
import { notifyBoundary } from '../dist/main/notify-boundary.js';
import { composeNotifications } from '../dist/main/notification-compose.js'; // MSGR-16.6-DESKTOP
import { backgroundBoundary } from '../dist/main/background-boundary.js'; // MSGR-16.8-DESKTOP
import { chatMuteBoundary } from '../dist/main/chat-mute-boundary.js'; // MSGR-16.7-DESKTOP
import { callBoundary } from '../dist/main/call-boundary.js';
import { profileBoundary } from '../dist/main/profile-boundary.js';
import { profileEditBoundary } from '../dist/main/profile-edit-boundary.js';
import { groupsBoundary } from '../dist/main/groups-boundary.js';
import { groupMembersBoundary } from '../dist/main/groups-members-boundary.js';
import { groupDisbandBoundary } from '../dist/main/group-disband-boundary.js';
import { storyViewerBoundary } from '../dist/main/stories-viewer-boundary.js';
import { groupInviteBoundary } from '../dist/main/groups-invite-boundary.js';
import { pinsBoundary } from '../dist/main/pins-boundary.js';
import { createMessageSearch } from '../dist/main/search.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { createSafetyNumbers } from '../dist/main/safety-numbers.js';
import { safetyBoundary } from '../dist/main/safety-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { syncBoundary } from '../dist/main/sync-boundary.js';
import { createTyping } from '../dist/main/typing.js';
import { typingBoundary } from '../dist/main/typing-boundary.js';
import { createUnlinkService } from '../dist/main/unlink.js';
import { unlinkBoundary } from '../dist/main/unlink-boundary.js';
import { updateBoundary } from '../dist/main/update-boundary.js';
import { createUsernames } from '../dist/main/username.js';
import { createChatBlock } from '../dist/main/chat-block.js';
import { chatBlockBoundary } from '../dist/main/chat-block-boundary.js';
import { usernameBoundary } from '../dist/main/username-boundary.js';
import { voiceBoundary } from '../dist/main/voice-boundary.js';
import { createVoicePlayback } from '../dist/main/voice-playback.js';
import { voiceRecordBoundary } from '../dist/main/voice-record-boundary.js';
import { createVoiceRecorder } from '../dist/main/voice-record.js';
import { callDevicesBoundary } from '../dist/main/call-devices-boundary.js'; // MSGR-15.14-DESKTOP
import { screenshotBoundary } from '../dist/main/screenshot-boundary.js'; // MSGR-33.11-DESKTOP
import { nicknameBoundary } from '../dist/main/nickname-boundary.js'; // MSGR-18.6-DESKTOP
import { callHistoryBoundary } from '../dist/main/call-history-boundary.js'; // MSGR-15.15-DESKTOP
import { viewOnceBoundary } from '../dist/main/view-once-boundary.js'; // MSGR-14.14-DESKTOP
import { appLockBoundary } from '../dist/main/app-lock-boundary.js'; // MSGR-16.2-DESKTOP
import { createCallDevices } from '../dist/main/call-devices.js';

const diagnosticsHandlers = createDiagnosticsHandlers({ initial: { optIn: false }, save: () => {}, log: () => {} });
const idle = { state: 'idle', reason: '', offeredVersion: '', notes: '' };
const updateHandlers = updateBoundary({ snapshot: () => idle, install: async () => idle });
const linkHandlers = linkBoundary(() => staticLinkFlow('unconfigured'));
const unlinked = () => Object.freeze({ state: 'unlinked' });
const refused = async () => { throw new Error('unused'); };
const voiceHandlers = voiceBoundary(() => createVoicePlayback({ allowed: () => false, target: () => null, open: refused,
  output: () => { throw new Error('unused'); }, now: () => 0, wallNow: () => 0, timer: () => () => {} }));
const unlinkService = createUnlinkService({ context: unlinked, watch: refused, probe: refused, markUnlink: refused, deleteDevice: refused, wipe: async () => {}, delay: refused });
const unlinkHandlers = unlinkBoundary({ context: unlinked, unlink: () => unlinkService, pendingRevocation: async () => false });
const idleExpiry = createIdleExpiry({ linked: () => false, read: () => undefined, write: refused, now: () => 0, monotonic: () => 0, expire: refused });
const idleHandlers = idleBoundary(() => idleExpiry);
const deliveryHandlers = deliveryBoundary(() => ({ status: () => ({ state: 'unlinked', pending: 0, parked: 0 }) }));
const syncHandlers = syncBoundary(() => ({ status: () => ({ state: 'unlinked' }), conversations: () => [] }));
const chatsHandlers = chatsBoundary(() => ({ overview: () => ({ linked: false, rows: [], members: [], requests: 0, contacts: [], contactAcis: [] }), rows: () => [], contacts: () => [],
  start: async () => null }), () => 0);
const searchHandlers = searchBoundary(() => createMessageSearch({ store: () => null, linked: () => false, now: () => 0 }), () => ({ rows: () => [] }), () => 0);
const layoutHandlers = chatLayoutBoundary(() => createChatLayout({ store: () => null, linked: () => false, rows: () => [] }));
const foldersHandlers = chatFoldersBoundary(() => createChatFolders({ store: () => null, linked: () => false, ownAci: () => null, members: () => [],
  emit: refused, now: () => 0 }));
const requestsHandlers = chatRequestsBoundary(() => createChatRequests({ store: () => null, linked: () => false, pending: () => [], emit: refused, now: () => 0 }));
// MSGR-14.1-DESKTOP: the composer channels over an unlinked message path (nothing to resolve, nothing to send).
const messagesHandlers = messagesBoundary(() => createMessages({ context: unlinked, store: () => null, peers: () => null, fetchBundle: refused, enqueue: refused, sendNow: refused,
  received: () => [], now: () => 0, history: () => null, chats: () => null, mailbox: () => null, emit: refused, exclusive: (work) => work(), typing: () => {}, screenshots: () => null }));
// MSGR-14.10-DESKTOP: the attachment channels over an unlinked attachment path (no store, no auth: nothing to stage or send);
// MSGR-14.20-DESKTOP: attachments.thumbnail behind the media protection (unlinked: protected), a decoder that must never run.
const attachmentsHandlers = attachmentsBoundary(() => createAttachments({ store: () => null, auth: () => null, routes: { uploadTicket: refused, downloadUrl: refused },
  transfer: { put: refused, get: refused }, messages: () => null, chats: () => null, live: () => false, dialogs: { pick: async () => null, saveTo: async () => null },
  readPicked: async () => null, writeChosen: refused, media: { prepare: refused, view: refused, frames: refused, stop: () => {} } }), () => createMediaProtection({ linked: () => false }));
// MSGR-14.15-DESKTOP: messages.openUrl over no listed chat and an opener that must never run.
const linksHandlers = linksBoundary(() => createMessageSearch({ store: () => null, linked: () => false, now: () => 0 }), () => ({ rows: () => [] }), refused, () => 0);
// MSGR-14.3-DESKTOP: the typing pair over no listed chat, typing off and a sender that must never run.
const typingHandlers = typingBoundary(() => createTyping({ now: () => 0, timer: () => () => {}, enabled: () => false, online: () => false, send: refused, members: () => [] }));
// MSGR-15.2-DESKTOP: the safety-number channels over no listed chat (every ref refused), nothing to verify, accept or send.
const safetyHandlers = safetyBoundary(() => createSafetyNumbers({ ready: () => null, peers: () => null, fetchBundle: refused, members: () => [], emit: refused,
  exclusive: (work) => work(), release: refused, now: () => 0 }));
// MSGR-12.13-DESKTOP: the onboarding channels over an unlinked computer (undecided; nothing to check, claim or finish).
const onboardingHandlers = onboardingBoundary(() => createOnboarding({ store: () => null, linked: () => false, usernames: () => null, now: () => 0 }));
// MSGR-13.7-DESKTOP: the chat row menu's pin / local delete over no listed chat (nothing to pin, purge or send).
const actionsHandlers = chatActionsBoundary(() => createChatActions({ store: () => null, linked: () => false, ownAci: () => null,
  chats: () => ({ members: () => [], removeLocal: refused, settled: async () => {} }), search: () => ({ deleteConversation: refused }), saveDraft: refused, emit: refused, now: () => 0 }));

// MSGR-14.16-DESKTOP: the link preview channels over no listed chat, previews off and a fetch / parse that must never run.
const previewHandlers = linkPreviewBoundary(() => createLinkPreviews({ enabled: () => false, direct: () => null, fetchPage: refused, parse: refused }),
  () => createMessageSearch({ store: () => null, linked: () => false, now: () => 0 }), () => ({ rows: () => [] }), () => null, () => 0);
// MSGR-14.5-DESKTOP: messages.react over the same unlinked message path (nothing listed, nothing written or sent).
const reactionsHandlers = reactionsBoundary(() => createMessages({ context: unlinked, store: () => null, peers: () => null, fetchBundle: refused, enqueue: refused, sendNow: refused,
  received: () => [], now: () => 0, history: () => null, chats: () => null, mailbox: () => null, emit: refused, exclusive: (work) => work(), typing: () => {}, screenshots: () => null }));
// MSGR-14.8-DESKTOP: messages.pin / messages.pins over no listed chat and no lane (every ref refused, nothing written or sent).
const pinsHandlers = pinsBoundary(() => createPins({ members: () => [], lane: () => null, emit: refused }), () => 0);
// MSGR-14.9-DESKTOP: the timer channels over an unlinked computer (nothing listed, nothing to sweep, set or send).
const timersHandlers = disappearingBoundary(() => createDisappearing({ store: () => null, linked: () => false, now: () => 0, search: () => ({ sweepExpired: refused }),
  chats: () => ({ members: () => [], activity: () => null, recordConversationActivity: refused, settled: async () => {} }), emit: refused }));
// MSGR-15.8-DESKTOP: chats.report over an unlinked computer (no request listed: nothing recorded, purged or sent).
const reportHandlers = chatReportBoundary(() => createChatReport({ store: () => null, linked: () => false, pending: () => [],
  chats: () => ({ activity: () => null, recordConversationActivity: refused, settled: async () => {} }), search: () => ({ deleteConversation: refused }), saveDraft: refused,
  emit: refused, now: () => 0 }));
// MSGR-14.7-DESKTOP: Delete for me over an unlinked computer (nothing to resolve, purge or send).
const deleteHandlers = messageDeleteBoundary(() => createMessageDeletes({ ready: () => null, members: () => [], history: () => null, activity: () => null,
  emit: refused, now: () => 0 }));
// MSGR-16.4-DESKTOP: Settings > Username over an unlinked computer (no username: nothing to check, change, copy or mint).
const usernameHandlers = usernameBoundary(() => createUsernames({ store: () => null, linked: () => false, change: () => null, links: () => null, base: () => null,
  emit: refused, clipboard: { writeText: () => { throw new Error('unused'); }, readText: () => '' }, timer: () => () => {}, now: () => 0 }));
// MSGR-15.7-DESKTOP: Block / Unblock over an unlinked computer (nothing listed: no server request, nothing applied or sent).
const blockHandlers = chatBlockBoundary(() => createChatBlock({ store: () => null, linked: () => false, members: () => [], pending: () => [],
  client: () => ({ block: refused, unblock: refused }), emit: refused, now: () => 0 }));
// MSGR-16.12-DESKTOP: Help and About over a fixed version and an opener that must never run here.
const aboutHandlers = aboutBoundary({ version: () => '0.1.0', open: refused, now: () => 0 });
const backupsHandlers = backupsBoundary({ store: () => null, linked: () => false, now: () => 0 });
// MSGR-16.5-DESKTOP: this computer's appearance over a closed store (Match system, nothing saved).
const appearanceHandlers = appearanceBoundary(() => createAppearance({ store: () => null }));
// MSGR-23.4-DESKTOP: the Stories list and its local switch, as main.ts composes it on an unlinked computer (no service).
const storiesHandlers = storiesBoundary(() => null);
const storyListsHandlers = storyListsBoundary(() => null); // MSGR-23.22-DESKTOP: the custom-list channels (a separate table)
const storyGroupsHandlers = storyGroupsBoundary(() => null); // MSGR-23.10-DESKTOP: the group-audience channels (a separate table)
// MSGR-23.21-DESKTOP: the story pick's three channels (a separate table); with no store nothing is picked and nothing is previewed or dropped.
const storyPickHandlers = createStoryPick({ dialogs: () => ({ pick: async () => null, saveTo: async () => null }), read: async () => null, attachments: () => null,
  media: { prepare: async () => { throw new Error('unused'); } }, video: () => ({ load: async () => { throw new Error('unused'); }, stop() {} }), allowed: () => false, store: () => null }).handlers;

test('MSGR-15.7-DESKTOP: on an unlinked computer chats.blockStatus is unknown, Block / Unblock are done: false (unavailable), a malformed ref refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (channel, payload) => dispatchCapability(blockHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('chats.blockStatus', { ref }), { schemaVersion: 1, known: false, blocked: false });
  assert.deepEqual(await call('chats.block', { ref }), { schemaVersion: 1, done: false, state: 'unavailable' });
  assert.deepEqual(await call('chats.unblock', { ref }), { schemaVersion: 1, done: false, state: 'unavailable' });
  for (const channel of ['chats.blockStatus', 'chats.block', 'chats.unblock']) await assert.rejects(call(channel, { ref: 'nope' }), /capability refused/);
});

test('MSGR-11.126-DESKTOP: the composed sync boundary includes the empty collection on an unlinked computer', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  assert.deepEqual(Object.keys(syncHandlers), ['sync.status', 'sync.conversation', 'sync.conversations']);
  assert.deepEqual(await dispatchCapability(syncHandlers,
    { senderUrl: entry, entrypoint: entry, channel: 'sync.conversations', payload: {} }), { schemaVersion: 1, rows: [] });
});

test('MSGR-16.4-DESKTOP: on an unlinked computer username.status is unavailable, Copy copies nothing, Reset mints nothing, a check refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (channel, payload) => dispatchCapability(usernameHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('username.status', {}), { schemaVersion: 1, state: 'unavailable', nickname: '', suffix: '', link: '', qr: '' });
  assert.deepEqual(await call('username.copyLink', {}), { schemaVersion: 1, copied: false });
  assert.deepEqual(await call('username.resetLink', {}), { schemaVersion: 1, state: 'none' });
  await assert.rejects(call('username.check', { nickname: 'rowan' }), /capability refused/);
  await assert.rejects(call('username.change', { username: 'rowan.42' }), /capability refused/);
});

// MSGR-16.1-DESKTOP: the Privacy screen over an unlinked computer (nothing synced: the most private values, nothing to set or send).
const privacyHandlers = privacyBoundary(() => createPrivacy({ store: () => null, linked: () => false, now: () => 0, emit: refused }));

test('MSGR-16.1-DESKTOP: on an unlinked computer privacy.status is unsynced and fail closed, a change is done: false, an unknown setting refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (channel, payload) => dispatchCapability(privacyHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('privacy.status', {}), { schemaVersion: 1, synced: false, readReceipts: false, indicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });
  assert.deepEqual(await call('privacy.set', { setting: 'readReceipts', value: 'on' }), { schemaVersion: 1, done: false });
  await assert.rejects(call('privacy.set', { setting: 'linkPreviews', value: 'on' }), /capability refused/);
});

// MSGR-19.6-DESKTOP: the in-window reaction notification feed with no notifier composed (nothing pending, nothing named).
const notifyHandlers = notifyBoundary(() => null);
// MSGR-16.6-DESKTOP: notifications.status / notifications.set come from the ONE composition main.ts calls (notify.next stays notifyHandlers' above).
const notificationsHandlers = Object.fromEntries(Object.entries(composeNotifications({ platform: () => 'linux', focused: () => false, Notification: { isSupported: () => false }, chats: () => null, search: () => null, store: () => null,
  attachmentKind: () => null, redacted: () => false, appLocked: () => false, locked: () => false, messages: () => null, receipts: () => null, timer: () => () => undefined, now: () => 0, surface: () => undefined }).boundary)
  .filter(([channel]) => channel.startsWith('notifications.')));
const profileHandlers = profileBoundary({ profiles: () => null, store: () => null, chats: () => null, own: () => null,
  protection: { revealAllowed: () => false, revision: () => 0 } });
// MSGR-15.1-DESKTOP: the own-profile editor with no service composed (unlinked): unavailable, nothing picked or published.
const profileEditHandlers = profileEditBoundary(() => null);
// MSGR-15.3-DESKTOP: the group channels with no service composed (unlinked): unavailable / not found, nothing created or sent.
const groupsHandlers = groupsBoundary(() => null);
// MSGR-15.4-DESKTOP: the member channels with no service composed (unlinked): not found / unavailable, nothing sent.
const groupMembersHandlers = groupMembersBoundary(() => null);
// MSGR-33.5-DESKTOP: Disband group with no service composed (unlinked): unavailable, nothing deleted or sent.
const groupDisbandHandlers = groupDisbandBoundary(() => null);
// MSGR-15.9-DESKTOP: the call channels with no call service composed (unlinked): nothing placed, answered or sent; no peer.
const callHandlers = callBoundary(() => null, () => { throw new Error('unused'); });

test('MSGR-15.9-DESKTOP: on an unlinked computer call.status is unlinked, place / accept / end / mute do nothing, no peer; a malformed ref refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  // trustedCall: call.place / call.accept as the preload's trusted routes deliver them (calls-capability.test.mjs pins the refusal).
  const call = (channel, payload) => dispatchCapability(callHandlers, { senderUrl: entry, entrypoint: entry, channel, payload, trustedCall: true });
  assert.deepEqual(await call('call.status', {}), { schemaVersion: 1, state: 'unlinked', reason: '', incoming: false, muted: false, ringback: false, revision: 0, video: false, camera: 'off', remoteVideo: false, cameraRef: '', window: 'none', withheld: false, withheldNote: '', share: 'off', shareLabel: '' });
  assert.deepEqual(await call('call.place', { ref: 'a'.repeat(32), video: false }), { schemaVersion: 1, placed: false, state: 'unlinked' });
  // MSGR-15.10-DESKTOP: no call service = nothing to place, switch or draw; a malformed ref or rectangle refuses whole.
  assert.deepEqual(await call('call.place', { ref: 'a'.repeat(32), video: true }), { schemaVersion: 1, placed: false, state: 'unlinked' });
  assert.deepEqual(await call('call.camera', { on: true }), { schemaVersion: 1, done: false, camera: 'off' });
  assert.deepEqual(await call('call.switchCamera', { ref: 'b'.repeat(32) }), { schemaVersion: 1, done: false, camera: 'off' });
  assert.deepEqual(await call('call.videoArea', { x: 0, y: 0, width: 320, height: 240 }), { schemaVersion: 1, done: false });
  for (const [channel, payload] of [['call.switchCamera', { ref: 'nope' }], ['call.videoArea', { x: -1, y: 0, width: 1, height: 1 }], ['call.videoArea', { x: 0, y: 0, width: 1.5, height: 1 }]]) {
    await assert.rejects(call(channel, payload), /capability refused/, channel);
  }
  assert.deepEqual(await call('call.accept', {}), { schemaVersion: 1, accepted: false, state: 'unlinked' });
  assert.deepEqual(await call('call.end', {}), { schemaVersion: 1, done: false, state: 'unlinked' });
  assert.deepEqual(await call('call.mute', { on: true }), { schemaVersion: 1, done: false, muted: false });
  assert.equal((await call('call.peer', {})).found, false);
  await assert.rejects(call('call.place', { ref: 'nope' }), /capability refused/);
});

test('MSGR-33.5-DESKTOP: on an unlinked computer groups.disband answers unavailable; a malformed ref refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (payload) => dispatchCapability(groupDisbandHandlers, { senderUrl: entry, entrypoint: entry, channel: 'groups.disband', payload });
  assert.deepEqual(await call({ ref }), { schemaVersion: 1, state: 'unavailable' });
  for (const bad of [{ ref: 'a'.repeat(31) }, { ref: 'A'.repeat(32) }, { ref, aci: 'x' }, {}]) await assert.rejects(call(bad), /capability refused/, JSON.stringify(bad));
});

test('MSGR-15.4-DESKTOP: on an unlinked computer the member channels answer not found / unavailable; a word off its list refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32), memberRef = 'b'.repeat(32);
  const call = (channel, payload) => dispatchCapability(groupMembersHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.equal((await call('groups.members', { ref, stamp: '' })).found, false);
  assert.deepEqual(await call('groups.setRole', { ref, memberRef, role: 'admin' }), { schemaVersion: 1, state: 'unavailable' });
  assert.deepEqual(await call('groups.leave', { ref }), { schemaVersion: 1, state: 'unavailable' });
  await assert.rejects(call('groups.setRole', { ref, memberRef, role: 'owner' }), /capability refused/);
  await assert.rejects(call('groups.setPermission', { ref, permission: 'sendMessages', level: 'everyone' }), /capability refused/);
});

// MSGR-23.13-DESKTOP: the story viewer with no service composed (unlinked): nothing found, marked, fetched or opened.
const storyViewerHandlers = storyViewerBoundary(() => null);

test('MSGR-23.21-DESKTOP: on an unlinked computer (no store) the story pick opens no dialog, previews nothing as protected and drops nothing', async () => {
  const ref = 'a'.repeat(32);
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (channel, payload) => dispatchCapability(storyPickHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('stories.pickMedia', { kind: 'photo' }), { schemaVersion: 1, state: 'unavailable', ref: '', kind: 'photo', note: '' });
  assert.deepEqual(await call('stories.mediaPreview', { ref }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
  assert.deepEqual(await call('stories.dropMedia', { ref }), { schemaVersion: 1, done: false });
  await assert.rejects(call('stories.pickMedia', { kind: 'audio' }), /capability refused/);
});

test('MSGR-23.13-DESKTOP: on an unlinked computer the story viewer finds nothing and marks, fetches or opens nothing; a malformed ref refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (channel, payload) => dispatchCapability(storyViewerHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('stories.open', { ref }), { schemaVersion: 1, found: false, name: '', count: 0, start: 0 });
  assert.equal((await call('stories.view', { ref, index: 0 })).found, false);
  assert.deepEqual(await call('stories.markViewed', { storyRef: ref }), { schemaVersion: 1, done: false });
  assert.deepEqual(await call('stories.media', { storyRef: ref }), { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '' });
  assert.deepEqual(await call('stories.openLink', { storyRef: ref }), { schemaVersion: 1, opened: false });
  await assert.rejects(call('stories.open', { ref: 'not-a-ref' }), /capability refused/);
});

test('MSGR-15.3-DESKTOP: on an unlinked computer groups answer unavailable / not found; a malformed ref or picture refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (channel, payload) => dispatchCapability(groupsHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('groups.create', { refs: ref, name: 'G' }), { schemaVersion: 1, created: false, state: 'unavailable', ref: '' });
  assert.equal((await call('groups.info', { ref })).found, false);
  assert.deepEqual(await call('groups.pickPicture', {}), { schemaVersion: 1, state: 'unavailable' });
  assert.deepEqual(await call('groups.edit', { ref, name: 'G', about: '', picture: 'keep' }), { schemaVersion: 1, state: 'unavailable' });
  await assert.rejects(call('groups.edit', { ref, name: 'G', about: '', picture: 'url' }), /capability refused/);
  await assert.rejects(call('groups.info', { ref: 'not-a-ref' }), /capability refused/);
});

test('MSGR-15.1-DESKTOP: on an unlinked computer the editor is unavailable, a pick or save publishes nothing, an off-list picture refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (channel, payload) => dispatchCapability(profileEditHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('profiles.editView', {}), { schemaVersion: 1, state: 'unavailable', name: '', about: '', picture: 'none' });
  assert.deepEqual(await call('profiles.pickPicture', {}), { schemaVersion: 1, state: 'unavailable' });
  assert.deepEqual(await call('profiles.editSave', { name: 'A', about: '', picture: 'keep' }), { schemaVersion: 1, state: 'unavailable' });
  await assert.rejects(call('profiles.editSave', { name: 'A', about: '', picture: 'url' }), /capability refused/);
});

test('MSGR-19.6-DESKTOP: with no notifier notify.next finds nothing; an extended payload refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (payload) => dispatchCapability(notifyHandlers, { senderUrl: entry, entrypoint: entry, channel: 'notify.next', payload });
  assert.deepEqual(await call({}), { schemaVersion: 1, found: false, ref: '', title: '', body: '' });
  await assert.rejects(call({ ref: 'a'.repeat(32) }), /capability refused/);
});

test('MSGR-15.8-DESKTOP: on an unlinked computer chats.report is done: false and a malformed ref refuses whole; nothing is recorded or sent', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (payload) => dispatchCapability(reportHandlers, { senderUrl: entry, entrypoint: entry, channel: 'chats.report', payload });
  assert.deepEqual(await call({ ref: 'a'.repeat(32) }), { schemaVersion: 1, done: false });
  await assert.rejects(call({ ref: 'nope' }), /capability refused/);
});

test('MSGR-14.9-DESKTOP: on an unlinked computer chats.timer finds nothing, a set is done: false, a non-preset refuses whole; nothing is swept or sent', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (channel, payload) => dispatchCapability(timersHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  // MSGR-11.109-DESKTOP: every chats.timer form carries disappearing.ts's presets and labels; a set that is not done announces nothing.
  const presets = '0 30 300 3600 28800 86400 604800 2419200', presetLabels = 'Off\n30 seconds\n5 minutes\n1 hour\n8 hours\n1 day\n1 week\n4 weeks';
  assert.deepEqual(await call('chats.timer', { ref }), { schemaVersion: 1, found: false, seconds: 0, label: '', settable: false, defaultSeconds: 0, presets, presetLabels });
  assert.deepEqual(await call('chats.timer', { ref: '' }), { schemaVersion: 1, found: false, seconds: 0, label: '', settable: false, defaultSeconds: 0, presets, presetLabels });
  assert.deepEqual(await call('chats.setTimer', { ref, seconds: 30 }), { schemaVersion: 1, done: false, announcement: '' });
  assert.deepEqual(await call('settings.setDefaultTimer', { seconds: 30 }), { schemaVersion: 1, done: false, announcement: '' });
  await assert.rejects(call('chats.setTimer', { ref, seconds: 31 }), /capability refused/);
  await assert.rejects(call('chats.timer', { ref: 'nope' }), /capability refused/);
});

test('MSGR-16.7-DESKTOP: with no mute service chats.mute finds nothing (wholly empty), chats.setMute is done: false / unavailable with no sentence, a non-preset or a malformed ref refuses whole', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (channel, payload) => dispatchCapability(chatMuteBoundary(() => null, () => 0), { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('chats.mute', { ref }), { schemaVersion: 1, found: false, kind: '', state: 'off', mentionsOnly: false, mentionsAllowed: false, settable: false, label: '', value: '', presets: '', presetLabels: '' });
  assert.deepEqual(await call('chats.setMute', { ref, preset: '1h', mentionsOnly: false }), { schemaVersion: 1, done: false, state: 'unavailable', announcement: '' });
  await assert.rejects(call('chats.setMute', { ref, preset: '2h', mentionsOnly: false }), /capability refused/);
  await assert.rejects(call('chats.mute', { ref: 'nope' }), /capability refused/);
});

test('the native boundary module exports only its capability handler table, holding the native-seam channel', () => {
  assert.deepEqual(Object.keys(boundaryModule), ['nativeBoundary']);
  // The diagnostics consent pair (MSGR-16.15-DESKTOP, diagnostics.ts), the update capabilities (MSGR-16.17-DESKTOP,
  // src/main/update-boundary.ts) and the link capabilities (MSGR-12.6-DESKTOP, src/main/link-boundary.ts, which returns
  // no key material), the Linked devices pair (MSGR-12.9-DESKTOP, src/main/unlink-boundary.ts) and the idle-expiry view
  // (MSGR-12.10-DESKTOP, src/main/idle-boundary.ts) and the delivery status (MSGR-12.12-DESKTOP, src/main/delivery-boundary.ts)
  // and the synced conversation list (MSGR-12.7-DESKTOP, src/main/sync-boundary.ts) are never served by this key-adjacent
  // seam, nor is the chat list (MSGR-13.2-DESKTOP, src/main/chats-boundary.ts) or on-device search (MSGR-13.3-DESKTOP,
  // src/main/search-boundary.ts) or the multi-chat layout (MSGR-13.8-DESKTOP, src/main/chat-layout-boundary.ts) or the chat
  // folders (MSGR-13.4-DESKTOP, src/main/chat-folders-boundary.ts) or the message requests (MSGR-13.6-DESKTOP,
  // src/main/chat-requests-boundary.ts) or the composer (MSGR-14.1-DESKTOP, src/main/messages-boundary.ts) or message links
  // (MSGR-14.15-DESKTOP, src/main/links-boundary.ts) or typing indicators (MSGR-14.3-DESKTOP, src/main/typing-boundary.ts) or
  // the attachments (MSGR-14.10-DESKTOP, src/main/attachments-boundary.ts); main.ts composes all seventeen tables.
  assert.deepEqual(Object.keys(boundaryModule.nativeBoundary), ['boundary.status']);
  assert.equal(Object.isFrozen(boundaryModule.nativeBoundary), true);
});
test('the boundary tables and inline disband handlers cover the capability registry exactly once', async () => {
  const tables = [boundaryModule.nativeBoundary, diagnosticsHandlers, updateHandlers, linkHandlers, unlinkHandlers, idleHandlers, deliveryHandlers, syncHandlers, chatsHandlers,
    searchHandlers, layoutHandlers, foldersHandlers, requestsHandlers, messagesHandlers, linksHandlers, typingHandlers, attachmentsHandlers, safetyHandlers, onboardingHandlers,
    actionsHandlers, previewHandlers, reactionsHandlers, pinsHandlers, timersHandlers, reportHandlers, deleteHandlers, usernameHandlers, blockHandlers, aboutHandlers, backupsHandlers,
    appearanceHandlers, voiceHandlers, voiceRecordBoundary(createVoiceRecorder({ allowed: () => false })),
    storiesHandlers, storyListsHandlers, storyGroupsHandlers, privacyHandlers, notifyHandlers, profileHandlers, profileEditHandlers, groupsHandlers, groupMembersHandlers, groupDisbandHandlers,
    groupInviteBoundary(() => null, () => null), // MSGR-15.5-DESKTOP: the six invite channels
    callHandlers, callDevicesBoundary(createCallDevices({ store: () => null, allowed: () => false, list: () => undefined, ask: async () => false,
      acquire: () => ({ dispose: () => undefined }), timer: () => () => undefined }), () => false),
    screenshotBoundary(() => null), // MSGR-33.11-DESKTOP: screenshots.status / screenshots.set
    nicknameBoundary(() => null), // MSGR-18.6-DESKTOP: nicknames.status / nicknames.set
    callHistoryBoundary(() => null), // MSGR-15.15-DESKTOP: callHistory.status / callHistory.row
    viewOnceBoundary(() => { throw new Error('no service'); }, () => ({ revealAllowed: () => false })), // MSGR-14.14-DESKTOP: viewOnce.status / viewOnce.open
    appLockBoundary(() => { throw new Error('no lock'); }, () => 'touch-id'), // MSGR-16.2-DESKTOP: lock.status / lock.now / lock.unlock / lock.set
    notificationsHandlers, // MSGR-16.6-DESKTOP: notifications.status / notifications.set
    backgroundBoundary(() => null, () => 'linux'), // MSGR-16.8-DESKTOP: background.status / background.set (no presence composed: unavailable, both OFF)
    chatMuteBoundary(() => null, () => 0), // MSGR-16.7-DESKTOP: chats.mute / chats.setMute (no service composed: nothing found, nothing set)
    storyPickHandlers, // MSGR-23.21-DESKTOP: stories.pickMedia / mediaPreview / dropMedia (story-media-pick.ts)
    storyViewerHandlers].map((table) => Object.keys(table)); // MSGR-23.13-DESKTOP: the story viewer
  const main = await readFile(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const disbandHandlers = Array.from(main.matchAll(/^\s+'([^']+)': (?:async )?\(\{ ref \}\) => .*conversationDisbands\./gm), (match) => match[1]);
  assert.deepEqual(disbandHandlers, ['chats.disbandAllowed', 'chats.disband']);
  const all = [...tables.flat(), ...disbandHandlers];
  assert.equal(new Set(all).size, all.length, 'no channel is served by two tables');
  assert.deepEqual([...all].sort(), Object.keys(capabilities).sort());
  assert.equal(Object.isFrozen(diagnosticsHandlers), true);
});
test('boundary.status answers through the production dispatcher with the exact reviewed schema', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const response = await dispatchCapability({ ...boundaryModule.nativeBoundary, ...diagnosticsHandlers, ...updateHandlers, ...linkHandlers, ...unlinkHandlers, ...idleHandlers, ...deliveryHandlers, ...syncHandlers, ...chatsHandlers, ...searchHandlers, ...layoutHandlers, ...foldersHandlers, ...requestsHandlers },
    { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} });
  assert.deepEqual(response, { schemaVersion: 1, boundary: 'native-stub' });
  assert.deepEqual(Object.keys(response), Object.keys(capabilities['boundary.status'].response));
});
test('MSGR-14.3-DESKTOP: typing.status over no listed chat answers inactive; typing.set with an unlisted ref is refused whole and sends nothing', async () => {
  const entry = 'file:///app/dist/renderer/index.html', ref = 'a'.repeat(32);
  const call = (channel, payload) => dispatchCapability(typingHandlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('typing.status', { ref }), { schemaVersion: 1, active: false, phrase: '' });
  await assert.rejects(call('typing.set', { ref, active: true }), /capability refused/);
  await assert.rejects(call('typing.set', { ref, active: 'yes' }), /capability refused/, 'a non-boolean is malformed');
});
test('MSGR-14.20-DESKTOP: attachments.thumbnail on an unlinked computer answers protected with no pixels, for any well-formed ref, and reads nothing', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (payload) => dispatchCapability(attachmentsHandlers, { senderUrl: entry, entrypoint: entry, channel: 'attachments.thumbnail', payload });
  for (const messageRef of ['', 'a'.repeat(32)]) assert.deepEqual(await call({ messageRef }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
  await assert.rejects(call({ messageRef: 'nope' }), /capability refused/, 'a malformed ref is refused before anything');
});
test('MSGR-14.11-DESKTOP: attachments.image on an unlinked computer answers protected with no pixels, for any well-formed ref, and decodes nothing', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (payload) => dispatchCapability(attachmentsHandlers, { senderUrl: entry, entrypoint: entry, channel: 'attachments.image', payload });
  for (const messageRef of ['', 'a'.repeat(32)]) assert.deepEqual(await call({ messageRef }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, rgba: '' });
  await assert.rejects(call({ messageRef: 'nope' }), /capability refused/, 'a malformed ref is refused before anything');
});
test('MSGR-14.12-DESKTOP: attachments.animation on an unlinked computer answers protected with no frames, for any well-formed ref, and decodes nothing', async () => {
  const entry = 'file:///app/dist/renderer/index.html';
  const call = (payload) => dispatchCapability(attachmentsHandlers, { senderUrl: entry, entrypoint: entry, channel: 'attachments.animation', payload });
  for (const messageRef of ['', 'a'.repeat(32)]) {
    assert.deepEqual(await call({ messageRef, requestRef: messageRef === '' ? '' : 'b'.repeat(32), cancel: false }), { schemaVersion: 1, state: 'protected', width: 0, height: 0, frames: 0, plays: 0, delays: '', rgba: '' });
  }
  await assert.rejects(call({ messageRef: 'nope' }), /capability refused/, 'a malformed ref is refused before anything');
});

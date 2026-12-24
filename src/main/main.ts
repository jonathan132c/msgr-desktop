import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, MessageChannelMain, nativeImage, nativeTheme, Notification, powerMonitor, safeStorage, session, shell, systemPreferences, Tray, utilityProcess } from 'electron';
import { join } from 'node:path';
import { callBoundary } from './call-boundary.js'; import { composeCall } from './call-compose.js'; import { httpsTurn, turnResponseLimit } from './call-ports.js'; import { blockedDirect } from './messages-policy.js'; import { createCallHistory } from './call-history.js'; import { callHistoryBoundary } from './call-history-boundary.js'; // MSGR-15.9-DESKTOP: voice calls; MSGR-15.15-DESKTOP: call history
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aboutBoundary } from './about-boundary.js'; import { appIconPath, updateAppIcon } from './app-icon.js'; import { composeBackground } from './background-compose.js'; // MSGR-16.8-DESKTOP: tray / menu bar, badge, start at login
import { backupsBoundary } from './backups-boundary.js';
import { createAppearance, type AppearanceMode } from './appearance.js';
import { appearanceBoundary } from './appearance-boundary.js';
import { attachmentRoutes, electronDialogs, readPicked, routeResponseLimit, signedTransfer, writeChosenFile } from './attachment-ports.js';
import { attachmentKind, createAttachments, liveMessage, type Attachments } from './attachments.js';
import { attachmentsBoundary } from './attachments-boundary.js';
import { createChatActions } from './chat-actions.js'; import { chatActionsBoundary } from './chat-actions-boundary.js';
import { createChatFolders } from './chat-folders.js'; import { chatFoldersBoundary } from './chat-folders-boundary.js';
import { createChatLayout } from './chat-layout.js'; import { chatLayoutBoundary } from './chat-layout-boundary.js';
import { createChatRequests } from './chat-requests.js'; import { chatRequestsBoundary } from './chat-requests-boundary.js';
import { createChatReport } from './chat-report.js'; import { chatReportBoundary } from './chat-report-boundary.js';
import { createChatBlock } from './chat-block.js'; import { chatBlockBoundary } from './chat-block-boundary.js';
import { createNicknames } from './nicknames.js'; import { nicknameOf } from './account-sync-reducers.js'; import { nicknameBoundary } from './nickname-boundary.js';
import { httpsChatBlocks } from './chat-block-ports.js';
import { chatsBoundary } from './chats-boundary.js';
import { createChats } from './chats.js';
import { createDeliverySession } from './delivery.js';
import { createConversationDisbands } from './conversation-disbands.js';
import { deliveryBoundary } from './delivery-boundary.js';
import { protocolHeader, protocolHeaders, protocolVersion } from './delivery-codec.js';
import { deliveryResponseLimit, httpsSendMessages, observingCompat } from './delivery-ports.js';
import { openDeviceStore, type DeviceStore, type DeviceStoreOpenResult } from './device-store.js';
import { openDiagnosticsCipher, type DiagnosticsCipher } from './diagnostics-crypto.js';
import { guardProcessEarly, startPrivateDiagnostics, type PrivateDiagnostics } from './diagnostics.js';
import { appendCrashRecord, loadConsent, migrateDiagnostics, saveConsent } from './diagnostics-store.js';
import { createHistoryImport, type HistoryImport } from './history-import.js';
import { idleBoundary } from './idle-boundary.js';
import { checkIntervalMs, createIdleExpiry, idleUseNamespace, idleUseRecordId, renewingPorts } from './idle-expiry.js';
import { linkBoundary } from './link-boundary.js';
import { linksBoundary } from './links-boundary.js';
import { createLinkPreviews, linkPreviewsOn } from './link-preview.js';
import { linkPreviewBoundary } from './link-preview-boundary.js';
import { previewFetcher } from './link-preview-ports.js';
import { linkNative } from './link-native.js';
import { httpsPutLink, loadServerConfig, serverConfigFile, socketChannel } from './link-ports.js';
import { createMediaDecoder, mediaWorkerForkOptions, utilityChannel, type MediaChannel } from './media-decoder.js';
import { bindScreenLock, bindWindow, createMediaProtection } from './media-protection.js';
import { createVoicePlayback } from './voice-playback.js';
import { findVoiceTarget, voiceBoundary } from './voice-boundary.js';
import { voiceProtection } from './voice-lifecycle.js'; import { composeViewOnce } from './view-once-compose.js'; import { bindWorkspaceShortcuts, composeAppLock } from './app-lock-compose.js'; // MSGR-14.14-DESKTOP; MSGR-16.2-DESKTOP: the app lock
import { electronVoiceOutput } from './voice-media-electron.js';
import { createVoiceRecorder } from './voice-record.js';
import { bindWorkspaceCapabilities, canRecordVoice, createVoiceRecordConsent, voiceRecordBoundary } from './voice-record-boundary.js'; import { callDevicesBoundary, composeCallDevices } from './call-devices-boundary.js'; // MSGR-15.14-DESKTOP
import { electronCapture, electronMicrophones } from './voice-record-electron.js';
import { nativeBoundary } from './native-boundary.js';
import { createMessages, type Messages } from './messages.js';
import { messagesBoundary } from './messages-boundary.js';
import { createMessageDeletes } from './message-delete.js';
import { messageDeleteBoundary } from './message-delete-boundary.js';
import { createOnboarding } from './onboarding.js';
import { onboardingBoundary } from './onboarding-boundary.js';
import { httpsUsernames, usernameResponseLimit } from './onboarding-ports.js';
import { createTyping, typingIndicatorsOn } from './typing.js';
import { typingBoundary } from './typing-boundary.js';
import { createMailbox } from './outbox.js';
import { createLinkFlow, staticLinkFlow, type LinkFlow } from './provisioning.js';
import { createReceipts } from './receipts.js';
import { composeUpdater, loadReleaseConfig, releaseConfigFile } from './release-config.js';
import { createPrekeyWorker } from './prekey-ports.js';
import { createSafetyNumbers } from './safety-numbers.js';
import { safetyBoundary } from './safety-boundary.js';
import { electronSecretStore } from './secret-store.js';
import { mayNavigate, mayRequest, permissionDecision, windowOpenAction,
  windowPreferences, type CapabilityHandlers } from './security.js';
import { createQuoteAuthors } from './quotes.js';
import { reactionsBoundary } from './reactions-boundary.js';
import { composeNotifications } from './notification-compose.js'; import { composeChatMute } from './chat-mute-compose.js'; // MSGR-16.7-DESKTOP: chat mute (chat-mute-compose.ts). MSGR-16.6-DESKTOP: the ONE composition of OS notifications (reactions MSGR-19.6 + messages)
import { surfaceWindow } from './call-ring.js';
import { createPins } from './pins.js';
import { pinsBoundary } from './pins-boundary.js';
import { createMessageSearch } from './search.js';
import { defaultFontSizeFor, execTextSize, osTextScale } from './text-size.js';
import { createDisappearing } from './disappearing.js'; import { composeScreenshots } from './screenshot-compose.js'; // MSGR-33.11-DESKTOP
import { disappearingBoundary } from './disappearing-boundary.js';
import { createStories } from './stories.js';
import { storiesBoundary } from './stories-boundary.js';
import { storyMedia } from './story-media.js'; import { createStoryPick } from './story-media-pick.js'; // MSGR-23.21-DESKTOP: the story photo / video picker
import { createStoryPoster } from './stories-post.js';
import { createStoryLists } from './story-lists.js'; import { createStoryGroups } from './story-groups.js'; // MSGR-23.10-DESKTOP: group audiences
import { storyListsBoundary } from './story-lists-boundary.js'; import { storyGroupsBoundary } from './story-groups-boundary.js'; import { createStoryReplies, ownStory, receivedStoryReaction, storyExcerpt } from './story-reply.js'; import { createStoryViewer } from './stories-viewer.js'; import { storyViewerBoundary } from './stories-viewer-boundary.js'; import { electronStoryVideo } from './story-video-electron.js';
import { createPrivacy } from './privacy.js';
import { privacyBoundary } from './privacy-boundary.js';
import { searchBoundary } from './search-boundary.js';
import { createAccountSync, type AccountSync } from './account-sync.js';
import { createInitialSync, type InitialSync } from './sync.js';
import { conversationTitle, createProfiles, httpsProfile, profileResponseLimit } from './profile.js';
import { profileBoundary } from './profile-boundary.js';
import { profileCodec } from './profile-codec.js';
import { createProfileEdit, type ProfileEdit } from './profile-edit.js';
import { profileEditBoundary } from './profile-edit-boundary.js';
import { httpsProfileEdit, profileEditResponseLimit } from './profile-edit-ports.js';
import { createGroups, type Groups } from './groups.js'; import type { GroupRecord } from './groups-codec.js';
import { groupsBoundary } from './groups-boundary.js';
import { createGroupServices } from './groups-members.js';
import { createGroupWipe } from './group-wipe.js';
import { createGroupDisband, type GroupDisband } from './group-disband.js';
import { groupDisbandBoundary } from './group-disband-boundary.js';
import { createGroupDisbander } from './group-disband-send.js';
import { groupInviteBoundary, groupMembersBoundary } from './groups-members-boundary.js';
import { groupsResponseLimit, httpsGroups } from './groups-ports.js';
import { syncBoundary } from './sync-boundary.js';
import { bundleResponseLimit, httpsKeyBundle, messagePeers, syncSessions } from './sync-ports.js';
import { unlinkBoundary } from './unlink-boundary.js';
import { httpsAuthed, httpsDeleteDevice, httpsProbe, systemDelay, watchSocket } from './unlink-ports.js';
import { createUnlinkService, wipeSequence, type UnlinkService } from './unlink.js';
import { updateBoundary } from './update-boundary.js';
import { createUsernames } from './username.js';
import { usernameBoundary } from './username-boundary.js';
import { httpsUsernameChange, httpsUsernameLink, linkResponseLimit } from './username-ports.js';
import { fileStage, httpsFetch, openerInstall, systemTimer } from './update-ports.js';
import { completeWipeAtStartup, readPendingRevocation, recordUnlinkIntent, wipeDeviceState } from './wipe.js';

app.enableSandbox();
// Private diagnostics (MSGR-16.15-DESKTOP): the only log path is the redacting logger, and crash reports are redacted
// crash records in userData, written only while the persisted consent is an explicit opt-in (a change applies at once,
// for main, renderer and child processes). Electron's crashReporter is never started: its minidumps are memory
// snapshots that no redaction can scrub, so no crash payload ever holds message content, names, keys, SDP or ICE.
// The diagnostics key's OS keychain unwrap does not hold up the first window: the composition is a promise that the
// diagnostics.* capabilities await. The main-process uncaughtException / unhandledRejection handlers are installed
// HERE, synchronously, before the startup wipe, capability serving and the first window: until the composition
// attaches they log redacted (an uncaught exception exits(1)) and keep a bounded few, recorded (consent-gated) once it
// has; the renderer / child-process callbacks are deferred to the composition through withDiagnostics.
const diagnosticsSink = (line: string): void => { process.stderr.write(line + '\n'); };
const earlyGuard = guardProcessEarly({ proc: process, sink: diagnosticsSink, exit: (code) => app.exit(code) });
let diagnostics: Promise<PrivateDiagnostics> | null = null;
const withDiagnostics = (use: (d: PrivateDiagnostics) => void): void => { void diagnostics?.then(use, () => {}); };
/** Opens the OS-wrapped diagnostics key and migrates; any failure composes the unavailable (refusing) diagnostics. */
async function composeDiagnostics(profileDir: string): Promise<PrivateDiagnostics> {
  let cipher: DiagnosticsCipher, available = true;
  try {
    cipher = await openDiagnosticsCipher(profileDir, safeStorage);
    migrateDiagnostics(profileDir, cipher);
  } catch {
    const refused = () => { throw new Error('diagnostics encryption unavailable'); };
    cipher = { encrypt: refused, decrypt: refused }; available = false;
  }
  return startPrivateDiagnostics({ early: earlyGuard, consent: loadConsent(profileDir, cipher), available,
    extra: { appVersion: app.getVersion(), platform: process.platform, arch: process.arch },
    save: (next) => saveConsent(profileDir, next, cipher), sink: diagnosticsSink,
    appendCrash: (line) => appendCrashRecord(profileDir, line, cipher), exit: (code) => app.exit(code) });
}
/** The diagnostics.* handlers, each awaiting the composition (a failed composition refuses, like any throwing handler). */
const diagnosticsHandlers: Pick<CapabilityHandlers, 'diagnostics.consent' | 'diagnostics.setConsent'> = Object.freeze({
  'diagnostics.consent': (request) => diagnosticsReady().then((d) => d.handlers['diagnostics.consent'](request)),
  'diagnostics.setConsent': (request) => diagnosticsReady().then((d) => d.handlers['diagnostics.setConsent'](request)),
});
function diagnosticsReady(): Promise<PrivateDiagnostics> { return diagnostics ?? Promise.reject(new Error('diagnostics not composed')); }
let mainWindow: BrowserWindow | null = null;
const entrypoint = pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href;
// The only directory the request filter serves file: loads from (index.html, its stylesheets and the bundled scripts).
const rendererRoot = new URL('./', entrypoint).href;
// The sandboxed preload only bridges window.msgr.invoke over the reviewed capability channels (MSGR-12.1-DESKTOP).
const preload = fileURLToPath(new URL('../preload/preload.cjs', import.meta.url));
// The production updater (MSGR-16.17-DESKTOP): main-process https fetch, userData staging, OS installer hand-off.
// Its trust root and feed come only from the validated build-time dist/release-config.json; a missing or invalid
// file leaves it unconfigured, so it never touches the network.
export const release = loadReleaseConfig(fileURLToPath(new URL(`../${releaseConfigFile}`, import.meta.url)));
export const updater = composeUpdater(release, { currentVersion: app.getVersion(), platform: `${process.platform}-${process.arch}`,
  fetch: httpsFetch(), stage: fileStage(join(app.getPath('userData'), 'pending-update')),
  install: openerInstall((path) => shell.openPath(path)), timer: systemTimer });
/** (Re)binds one ipcMain handler per registry channel to `handlers`, always through dispatchCapability(). */
const confirmVoiceRecord = createVoiceRecordConsent();
export function serveCapabilities(handlers: CapabilityHandlers): void {
  bindWorkspaceCapabilities(appLock.gate(handlers), { ipc: ipcMain, dialog, window: () => mainWindow, entrypoint, consent: confirmVoiceRecord,
    eligible: (chat) => !voiceSuspended && protection.revealAllowed() && canRecordVoice(chats, chatBlock, chat), callWindow: { window: () => call.windows.current(), entrypoint: call.windows.entrypoint } }); // MSGR-15.11-DESKTOP: the call's own window, a second sender (callWindowChannels only)
}
// The device link flow (MSGR-12.6-DESKTOP): main-process only. The server origin comes only from the validated
// build-time dist/server-config.json; without it linking stays `unconfigured` and makes no request.
export const server = loadServerConfig(fileURLToPath(new URL(`../${serverConfigFile}`, import.meta.url)));
let link: LinkFlow = staticLinkFlow(server.state === 'configured' ? 'connecting' : 'unconfigured');
/** The current link flow, served to the renderer only through link-boundary.ts. */
export const linkFlow = (): LinkFlow => link;
// The encrypted device store (MSGR-12.4-DESKTOP) is main-process only: no renderer capability reaches it. Its key is
// wrapped by the OS secret store; a failed open is a closed, recoverable state (the window still opens, nothing falls
// back to plaintext or a file key) and the next deviceStore() call retries the open.
let deviceStoreOpen: Promise<DeviceStoreOpenResult> | null = null;
export function deviceStore(): Promise<DeviceStoreOpenResult> {
  const previous = deviceStoreOpen ?? Promise.resolve(null);
  deviceStoreOpen = previous.then((result) => result?.ok ? result
    : openDeviceStore(app.getPath('userData'), electronSecretStore(safeStorage)));
  return deviceStoreOpen;
}
/** MSGR-11.59-DESKTOP: the link flow's one-shot code-lifetime timer (real time; never keeps the process alive). */
const linkTimer = (ms: number, fire: () => void): (() => void) => { const t = setTimeout(fire, ms); t.unref(); return () => clearTimeout(t); };
/**
 * Composes the production link flow over the encrypted store: the native libsignal adapter, the main-process
 * provisioning socket and PUT /v1/devices/link. An already-linked store resumes as ready-for-initial-sync; otherwise
 * the first code is shown. A store that refuses to open leaves linking failed (`store`), never a plaintext fallback.
 * MSGR-12.7-DESKTOP: an already-linked store resumes the initial sync (replays the inbox, re-requests if not applied).
 * MSGR-12.8-DESKTOP: and an accepted, unfinished history transfer resumes once that state applied (only missing parts).
 * MSGR-23.4-DESKTOP: expired stories are swept before the link flow exists, so nothing can list them.
 */
export async function composeLink(): Promise<LinkFlow> {
  if (server.state !== 'configured') return link;
  const opened = await deviceStore();
  if (!opened.ok) { link = staticLinkFlow('failed', 'store-unavailable'); return link; }
  openStore = opened.store; storeOpened();
  voiceSuspended = false;
  await disappearing.sweepNow().catch(() => 0); await stories.start();
  link = createLinkFlow({ native: linkNative, openChannel: socketChannel(server.origin), putLink: httpsPutLink(server.origin),
    store: opened.store, now: Date.now, timer: linkTimer, onLinked: () => { void idle.recordUse(); unlink.start(); void prekeys.kick(); void initialSync.start(); void messages.start(); void refreshOwn(); },
    history: (handoff) => historyImport.accept(handoff) });
  void initialSync.start(); void messages.start(); void historyImport.resume(); profilesOpened();
  if (link.status().state !== 'ready-for-initial-sync') void link.newCode();
  void prekeys.kick();
  return link;
}
// Unlinking (MSGR-12.9-DESKTOP): the revocation watcher and "Unlink this computer" share ONE wipe: stop linking, close
// the store (zeroing its keys), wipe it (key blob first, behind a persistent marker), reload every window to the exact
// entrypoint, then compose a fresh store + link flow whose only network path is the unauthenticated provisioning socket.
// The finished service never authenticates again; a new one is composed for the next link.
// Idle expiry (MSGR-12.10-DESKTOP): the 45-day relay idle clock, mirrored in the encrypted store (session/idle-use).
// Only authenticated contact renews it (renewingPorts around the unlink ports, and a fresh link); startup and an hourly
// unref'd timer check it, warning from day 38 and, at day 45, running the SAME wipe-and-relink as a revocation. The
// wipe deletes the record with the store, so a relinked computer starts a fresh clock.
let openStore: DeviceStore | null = null, renewal: { inUse(): boolean } | null = null;
let voiceSuspended = false;
const storeOrRefuse = () => { if (!openStore) throw new Error('device store closed'); return openStore; };
const idle = createIdleExpiry({ linked: () => link.context().state === 'ready-for-initial-sync',
  read: () => storeOrRefuse().get(idleUseNamespace, idleUseRecordId),
  write: (record) => storeOrRefuse().put(idleUseNamespace, idleUseRecordId, record),
  now: Date.now, monotonic: () => performance.now(), expire: () => unlink.expireIdle(), inUse: () => renewal?.inUse() === true });
// Delivery (MSGR-12.12-DESKTOP): no push service on desktop, so while the app runs the watcher's ONE authenticated socket
// carries delivery: each pushed envelope is persisted to the encrypted inbox (per-record inbox namespace) before its ack, and every
// (re)connect flushes the encrypted outbox over PUT /v1/messages/:aci. Every delivery request, the probe and the socket
// upgrade declare x-msgr-protocol/x-msgr-client (msgr-protocol-compatibility-v1); a 426 PROTOCOL_INCOMPATIBLE stops
// delivery for good, with no downgrade. The mailbox reads the store composeLink() opened; during a wipe it finds none.
// MSGR-16.13-DESKTOP: that incompatibility starts the signature-verified updater check at once (update port), and the
// Messages region's update prompt offers only what it verified; an unconfigured build makes no request and says so.
const compatHeaders = protocolHeaders(app.getVersion(), process.platform) ?? { [protocolHeader]: String(protocolVersion) };
const deliveryOrigin = server.state === 'configured' ? server.origin : '';
const mailbox = createMailbox(() => openStore);
const delivery = createDeliverySession({ context: () => link.context(), mailbox,
  send: httpsSendMessages(observingCompat(httpsAuthed(deliveryOrigin, 30000, deliveryResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
  update: () => { void updater.check(); },
  received: (envelope) => { initialSync.received(envelope); messages.received(envelope); void initialSync.settled().then(() => historyImport.resume()); },
  answered: (entry, answer) => { initialSync.answered(entry, answer); accountSync.answered(entry, answer); messages.answered(entry, answer); groupDisband.answered(entry, answer); },
  connected: () => { void accountSync.resume(); void conversationDisbands.sync().then(() => messages.resume()); void groups.resume(); void groupMembers.resume(); void groupInvites.resume(); void groupJoins.resume(); typing.reset(); void historyImport.resume(); void profiles.refreshKnown('reconnect'); void groupDisband.resume(); screenshots.resume(); } });
// The initial linked-device sync (MSGR-12.7-DESKTOP): main-process only, over the same store, outbox and inbox. The phone's
// snapshot arrives as own-device Signal ciphertext in `sync` envelopes; a session to each own device is installed only from
// a GET /v1/keys bundle under this account's identity key, and the request (one batch to every other own device, the set
// corrected from the server's 409/410 answers the delivery session reports) leaves only through the encrypted outbox. The
// applied state is read by the renderer only through sync-boundary.ts. A wipe stops it; a relink composes a fresh one.
function composeSync(): InitialSync {
  return createInitialSync({ context: () => link.context(), store: () => openStore, sessions: syncSessions,
    fetchBundle: httpsKeyBundle(observingCompat(httpsAuthed(deliveryOrigin, 30000, bundleResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
    enqueue: (input) => delivery.enqueue(input), received: () => mailbox.history().received, now: Date.now,
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    account: (envelope, plaintext) => accountSync.apply(envelope, plaintext), changed: revalidateVoice, groupDisband: () => groupDisband,
    snapshotApplied: () => { void profiles.refreshKnown('snapshot'); }, profileRevision: () => profiles.revision(),
    conversationTitle: conversationTitle(shownName) });
}
// The account-state sync (MSGR-12.11-DESKTOP): msgr-linked-account-state-v1 both ways over the same own-device sessions. The
// initial sync stays the one decryptor of own-device `sync` envelopes and hands it every account document (`account` port);
// changes made here leave as one own-aci `sync` outbox entry to every other own device, sealed on the initial sync's serial
// queue (`exclusive`); one that could not be sealed or queued (offline) is retained and re-sent on every authenticated
// (re)connect (the delivery session's `connected` port), as a retained not-yet-applied inbound one is re-applied. Applied state lands in the same encrypted store (search history, chat activity, the synced rows).
function composeAccountSync(): AccountSync {
  return createAccountSync({ context: () => link.context(), store: () => openStore, sessions: syncSessions,
    fetchBundle: httpsKeyBundle(observingCompat(httpsAuthed(deliveryOrigin, 30000, bundleResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
    enqueue: (input) => delivery.enqueue(input), now: Date.now, history: () => search, activity: () => chats,
    drafts: () => messages.draftPort(), exclusive: (work) => initialSync.exclusive(work), changed: revalidateVoice,
    refreshOwnProfile: () => { void profiles.refreshOwn('sentSync'); } });
}
// Encrypted 1:1 text and drafts (MSGR-14.1-DESKTOP): peer libsignal sessions (sessions installed only from GET /v1/keys bundles
// under the peer's pinned identity) over the same store, outbox and inbox; sends leave only as ciphertext through the outbox,
// received prekey/ciphertext envelopes are authorized before decryption and land in the on-device history and chat activity;
// session use rides the initial sync's serial queue. The renderer reaches it only through messages-boundary.ts.
function composeMessages(): Messages {
  return createMessages({ context: () => link.context(), store: () => openStore, peers: messagePeers,
    fetchBundle: httpsKeyBundle(observingCompat(httpsAuthed(deliveryOrigin, 30000, bundleResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
    enqueue: (input) => delivery.enqueue(input), sendNow: (input) => delivery.sendNow(input), received: () => mailbox.history().received, now: Date.now, history: () => search,
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    chats: () => chats, mailbox: () => mailbox, emit: (event) => accountSync.emit(event), exclusive: (work) => initialSync.exclusive(work),
    attachments: () => attachments.sink(), receipts: () => receipts, safety: () => safety, previews: () => linkPreviews, stories: () => stories, groupDisband: () => groupDisband, groupJoins: () => groupJoins,
    learnedProfile: (aci, key) => profiles.learned(aci, key), calls: (aci, doc, sentAt) => call.received(aci, doc, sentAt),
    typing: (conversationId, aci, action, sentAt) => typing.received(conversationId, aci, action, sentAt),
    reactionNotify: (conversationId, aci, own, doc, outcome) => notes.reactions.reacted(conversationId, aci, own, doc, outcome), messageNotify: (c, a, t, m) => notes.messages.received(c, a, t, m), screenshots: () => screenshots.port,
    // MSGR-23.7-DESKTOP: a received story reaction is a system row (story-reply.ts); a reply to this account's own story stores that story's excerpt
    storyReaction: (conversationId, aci, own, doc) => receivedStoryReaction(search, (id) => chats.members().find((m) => m.id === id)?.row.title ?? '', conversationId, aci, own, doc, Date.now()),
    storyExcerpt: (timestamp) => { const s = ownStory(stories, ownAci(), Date.now(), timestamp); return s ? storyExcerpt(s) : ''; } });
}
// Encrypted attachments (MSGR-14.10-DESKTOP): sealed in the main process as the bytes arrive (chunked AES-256-GCM, MSGR-5.5-IOS),
// uploaded as ciphertext to the relay-minted signed URL (POST /v1/attachments/upload-url over device auth, then a bare PUT,
// never an Authorization header), the pointer sent 1:1 through the message path; received pointers download, digest-verified
// before decrypt, into the encrypted store. The OS open/save dialogs run here; plaintext is written only to the Save path.
// MSGR-14.20-DESKTOP: images are sanitized (Exif/GPS stripped) and thumbnailed ONLY in the isolated media worker: a separate
// utilityProcess forked lazily (on the first image, after app ready) from dist/main/media-worker.js with NOTHING of this
// process's environment (only the mediaWorkerEnv marker: Electron inherits everything for env {}) and no store, key, path or network port; it is handed image bytes only, each request bounded, and a crashed or hung worker
// is killed and re-forked on the next request. The main process never parses or decodes an image.
const mediaWorkerPath = fileURLToPath(new URL('./media-worker.js', import.meta.url));
let mediaChild: ReturnType<typeof utilityProcess.fork> | null = null;
/** The live media worker process, null before the first image or once it exited (the probe measures its pid, env and a kill). */
export const mediaWorkerProcess = () => mediaChild;
function spawnMediaWorker(): MediaChannel {
  const child = utilityProcess.fork(mediaWorkerPath, [], mediaWorkerForkOptions());
  mediaChild = child;
  child.on('exit', () => { if (mediaChild === child) mediaChild = null; });
  return utilityChannel(child);
}
export const media = createMediaDecoder(spawnMediaWorker);
// The ONE window media protection (MSGR-14.20-DESKTOP): no image-derived pixels while the window is hidden or minimized, the
// screen is locked, or this computer is unlinked (link not ready, or the store closed: an explicit unlink, a revocation and
// the idle expiry all close it first). Hidden until the window first shows; the image viewer must reuse this same object.
export const protection = voiceProtection(createMediaProtection({ linked: () => openStore !== null && link.context().state === 'ready-for-initial-sync' }),
  { protect: protectVoice }); export const appLock = composeAppLock({ store: () => openStore, content: () => openStore !== null && link.context().state === 'ready-for-initial-sync', protect: () => protectVoice(), windows: () => [mainWindow, call.windows.current()], systemPreferences, app: { version: app.getVersion() }, idleSeconds: () => powerMonitor.getSystemIdleTime() }); appLock.subscribe((on) => { protection.appLocked(on); notes.lockChanged(on); }); // MSGR-16.6: a lock closes every shown message notification; MSGR-16.2-DESKTOP: app-lock-compose.ts (dormant until MSGR-16.14 certifies an unlock path; its gate wraps serveCapabilities)
const ownAci = () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? c.aci : null; };
function composeProfiles() {
  const send = httpsAuthed(deliveryOrigin, 20_000, profileResponseLimit, compatHeaders);
  return createProfiles({ store: () => openStore, context: () => link.context(), media, transfer: signedTransfer(), monotonic: () => performance.now(),
    get: httpsProfile(send) });
}
let profiles = composeProfiles();
export const refreshOwn = () => profiles.refreshOwn();
// MSGR-15.18-DESKTOP: once a stored account's store is open, the known-contact sweep and own refresh start (launch). The
// renderer learns of profile, access and protection changes only by asking: profiles.view's revision moves with them.
function profilesOpened(): void {
  void profiles.refreshKnown('launch'); void refreshOwn(); background.apply(); // MSGR-16.8: and the tray and the badge follow the stored choice from the moment the store opens
}
// MSGR-15.1-DESKTOP: the own-profile editor, the ONE publisher (PUT /v1/profile + the presigned avatar PUT, sealed only by the
// shared codec, picture checked/stripped in the isolated worker); it refreshes only through profiles.refreshOwn.
function composeProfileEdit(): ProfileEdit {
  const send = observingCompat(httpsAuthed(deliveryOrigin, 20_000, profileEditResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice));
  return createProfileEdit({ store: () => openStore, context: () => link.context(), codec: profileCodec, media, pick: () => electronDialogs(dialog).pick(), read: readPicked,
    relay: () => httpsProfileEdit(send, () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? { aci: c.aci, auth: c.deviceAuth() } : null; }),
    transfer: signedTransfer(), refreshOwn: () => profiles.refreshOwn(), display: (aci) => profiles.display(aci), now: Date.now });
}
let profileEdit = composeProfileEdit();
// MSGR-15.3-DESKTOP: create / details / edit of groups over msgr-server's MSGR-6.1 routes (device auth); state sealed under the group key.
function composeGroups(): Groups {
  const send = observingCompat(httpsAuthed(deliveryOrigin, 20_000, groupsResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice));
  return createGroups({ store: () => openStore, context: () => link.context(), chats: () => chats, client: () => (deliveryOrigin ? httpsGroups(send, deviceAuth, (id) => groupDisband.gone(id), seenGroup) : null),
    exclusive: (work) => initialSync.exclusive(work), lane: () => messages.pinLane(), media, pick: () => electronDialogs(dialog).pick(), read: readPicked,
    attachments: () => attachmentRoutes(observingCompat(httpsAuthed(deliveryOrigin, 30000, routeResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
    transfer: signedTransfer(), now: Date.now, allowed: () => protection.revealAllowed() });
}
let groups = composeGroups();
// MSGR-15.4-DESKTOP: roles / removal / permissions / leave (MSGR-15.6-DESKTOP: and Add members, over the lane / search); reads the open store each call, so it outlives a wipe (settled in closeStore).
const groupsSend = observingCompat(httpsAuthed(deliveryOrigin, 20_000, groupsResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice));
const seenGroup = (id: string, record: GroupRecord): Promise<void> => screenshots.observed(id, record); // MSGR-33.11-DESKTOP: every group GET record (any client) is observed by the screenshot policy; never awaited by the client
const { members: groupMembers, invites: groupInvites, joins: groupJoins } = createGroupServices({ store: () => openStore, context: () => link.context(), chats: () => chats,
  client: () => (deliveryOrigin ? httpsGroups(groupsSend, deviceAuth, (id) => groupDisband.gone(id), seenGroup) : null), exclusive: (work) => initialSync.exclusive(work), shots: () => profiles, lane: () => messages.pinLane(), history: () => search, now: () => Date.now(), origin: deliveryOrigin });
function composeAttachments(): Attachments {
  return createAttachments({ store: () => openStore, auth: () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; },
    routes: attachmentRoutes(observingCompat(httpsAuthed(deliveryOrigin, 30000, routeResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
    transfer: signedTransfer(), messages: () => messages, chats: () => chats, live: (ref) => liveMessage(search, chats, ref), dialogs: electronDialogs(dialog), readPicked,
    writeChosen: writeChosenFile, media });
}
// History import's one-decision holder for the link-session key is the link flow's `history` port. Only the phone's explicit `transfer` decision bound to this
// account, device and link code imports anything, and only after the initial state applied: the archive parts are fetched
// through the attachment routes + signed GET, digest-verified before decrypt, opened in memory and applied into the same
// search history / chat activity / attachment records; the one-time key is sealed in the store only until the import ends.
function composeHistoryImport(): HistoryImport {
  return createHistoryImport({ context: () => link.context(), store: () => openStore,
    routes: attachmentRoutes(observingCompat(httpsAuthed(deliveryOrigin, 30000, routeResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
    transfer: signedTransfer(), history: () => search, activity: () => chats, applied: () => initialSync.status().state === 'applied', now: Date.now,
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); } });
}
let initialSync = composeSync();
let accountSync = composeAccountSync();
let messages = composeMessages();
let attachments = composeAttachments();
let historyImport = composeHistoryImport();
// The chat list and New message (MSGR-13.2-DESKTOP): main-process only, over the same store (the applied snapshot, the
// mailbox's drafts and the local activity/started records). Starting a conversation resolves the picked contact here and
// sends nothing; the renderer reaches it only through chats-boundary.ts. During a wipe it finds no store and lists nothing.
const chats = createChats({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync',
  drafts: () => mailbox.drafts(), now: Date.now, profileName: (aci) => profiles.name(aci), changed: () => background.refresh() }); // MSGR-16.8: every unread writer moves the badge
// The multi-chat columns (MSGR-13.8-DESKTOP): one sealed inbox/chat-layout record of the same store, holding the open
// chats as the chat list's opaque row refs. It is restored against the rows listed now (inaccessible ones dropped) and
// written only after every relayed ref was re-derived against those rows; it goes with the store on unlink.
const chatLayout = createChatLayout({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync',
  rows: () => chats.rows().map((r) => r.ref) });
const appearance = createAppearance({ store: () => openStore }); const callDevices = composeCallDevices({ BrowserWindow, MessageChannelMain, session, systemPreferences }, { store: () => openStore, allowed: () => !voiceSuspended && protection.revealAllowed(), callOwned: () => call.windows.word() !== 'none' }); // MSGR-15.11-DESKTOP: a call in its own window keeps its camera through the workspace window's hide. MSGR-16.5-DESKTOP: this computer's sealed inbox/appearance; never synced, wiped with the store. MSGR-15.14-DESKTOP: callDevices = Settings > Calls' sealed inbox/call-devices (same rules) over its private host window.
// MSGR-16.5-DESKTOP: the session theme is nativeTheme.themeSource, which every window's prefers-color-scheme (so tokens.css
// without html[data-theme]) follows. Set from the restored record before the first window opens, so a saved Light / Dark is
// the FIRST paint; then from every appearance.set (saved or not), and back to Match system by a wipe.
const paintTheme = (mode: AppearanceMode): void => { nativeTheme.themeSource = mode; };
const appearanceRestoreWaitMs = 1500;
let launchLink: Promise<unknown> | null = null;
// MSGR-11.162-DESKTOP: composeLink resolves launchStore as soon as openStore is set (before the disappearing sweep / stories start);
// launchLink settling covers its early returns (unconfigured, failed open). Neither before the timer = restore() answers what it can.
let launchStore: Promise<void> | null = null, storeOpened: () => void = () => {};
/** The stored mode once the launch's store open settled; past appearanceRestoreWaitMs whatever restore() answers then. */
async function restoredAppearance(): Promise<AppearanceMode> {
  if (launchLink !== null) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([launchStore, launchLink.then(() => null, () => null), new Promise((resolve) => { timer = setTimeout(() => resolve(null), appearanceRestoreWaitMs); })]);
    clearTimeout(timer);
  }
  return appearance.restore();
}
// Chat folders (MSGR-13.4-DESKTOP): the account-wide folder list is the converged account-state folderSync value; every
// change made here is the whole new list, applied locally and then sealed to the account's other devices by the account
// sync (emit). The renderer names folders and chats only by opaque refs, resolved against the live list here.
const chatFolders = createChatFolders({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync',
  ownAci: () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? c.aci : null; }, members: () => chats.members(),
  emit: (event) => accountSync.emit(event), now: Date.now });
// Message requests (MSGR-13.6-DESKTOP): listed apart from the chats (chats.ts pending(), a read of the same store); nothing
// is sent to a requester. Accept re-derives the renderer's row ref against the requests listed now, applies one acceptSync
// locally and seals it to this account's other devices only (the account sync's emit).
const chatRequests = createChatRequests({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', pending: () => chats.pending(),
  emit: (event) => accountSync.emit(event), now: Date.now });
// On-device search (MSGR-13.3-DESKTOP): main-process only, over the same store's sealed history and index records. It is
// given no network port, so no query can leave; the renderer reaches it only through search-boundary.ts. Disappearing
// messages are excluded the moment their timer passes and purged by the MSGR-14.9-DESKTOP expiry scheduler below.
const search = createMessageSearch({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', now: Date.now,
  changed: () => { voice.revalidateSoon(); notes.historyChanged(); } }); // MSGR-11.291: a deleted message's notification closes (once per queue drain)
export const voice = createVoicePlayback({
  allowed: () => !voiceSuspended && protection.revealAllowed(),
  target: (chatRef, messageRef) => findVoiceTarget(chats, search, attachments, chatBlock, chatRef, messageRef),
  open: (ref, signal) => attachments.voice(ref, signal), output: electronVoiceOutput,
  now: () => performance.now(), wallNow: Date.now,
  timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
});
const voiceRecorder = createVoiceRecorder({
  allowed: () => !voiceSuspended && protection.revealAllowed(),
  eligible: (chat) => canRecordVoice(chats, chatBlock, chat),
  list: electronMicrophones, capture: electronCapture,
  stage: (bytes, duration) => attachments.stageVoice(bytes, duration),
  now: () => performance.now(),
  timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
});
function protectVoice(): void { confirmVoiceRecord.invalidate(); voiceRecorder.protect(); voice.protect(); callDevices.protect(); storyVideo.protect(); viewOnce.protect(); }
function revalidateVoice(): void { voiceRecorder.revalidate(); voice.revalidate(); callDevices.revalidate(); }
// Disappearing messages (MSGR-14.9-DESKTOP): the ONE expiry scheduler, at launch (composeLink awaits it BEFORE the link flow exists,
// so nothing reports linked, and no workspace, chat list or transcript shows, until what expired while closed is purged) and every minute on
// an unref'd interval: each expired message's history slot, search postings, attachment pointer and thumbnail, and its share
// of the chat's unread badge, go. Timer changes apply locally (one system row) and sync as one sealed own-device document.
const disappearing = createDisappearing({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', now: Date.now,
  search: () => search, chats: () => chats, emit: (event) => accountSync.emit(event), callHistory: () => callHistory });
const screenshots = composeScreenshots({ store: () => openStore, context: () => link.context(), platform: () => process.platform, chats: () => chats, search: () => search, lane: () => messages.pinLane(), emit: (event) => accountSync.emit(event), exclusive: (work) => initialSync.exclusive(work), groups: () => groups, now: Date.now, window: () => mainWindow, app: { version: app.getVersion() }, client: () => (deliveryOrigin ? httpsGroups(groupsSend, deviceAuth, (id) => groupDisband.gone(id), seenGroup) : null), capturing: () => { try { return call.shares.capturingDisplay(); } catch { return true; } } }); // MSGR-15.12-DESKTOP: a display share of a call locks protected chats. MSGR-33.11-DESKTOP: screenshot-compose.ts (the requirement, the lock, the feedback, the two switches; MSGR-33.12: window = content protection)
const stories = createStories({ store: () => openStore, ownAci, now: Date.now, timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, members: () => chats.members() }); const callHistory = createCallHistory({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', now: Date.now, chats: () => chats, search: () => search }); // MSGR-15.15-DESKTOP: the sealed inbox/call-history, wiped with the store
const storyLists = createStoryLists({ store: () => openStore, ownAci, members: () => chats.members(), now: Date.now }), storyGroups = createStoryGroups({ store: () => openStore, ownAci, members: () => chats.members() }); const viewOnce = composeViewOnce({ store: () => openStore, live: (ref) => liveMessage(search, chats, ref), protection: () => protection, lockedMessage: screenshots.lockedMessage, media, attachments: () => attachments, window: () => mainWindow, app: { version: app.getVersion() } }); // MSGR-14.14-DESKTOP: view-once-compose.ts (the protected viewer: the MSGR-12.2 policy, always refused until MSGR-16.14 certifies; protectVoice() above clears it)
const ownStoryMedia = storyMedia(() => openStore, ownAci, () => stories, Date.now); const storyPick = createStoryPick({ dialogs: () => electronDialogs(dialog), read: readPicked, attachments: () => attachments, media, video: () => storyVideo, released: (ref) => { void storyPoster.forgetMedia(ref); }, allowed: () => protection.revealAllowed(), store: () => openStore }); // MSGR-23.21-DESKTOP (MSGR-11.279-DESKTOP nit 2: released = the poster zeroes its upload of a released pick): the OS dialog, the read, the sanitize and the 30 s probe all happen here; the compose modal and the viewer never share the one playback host
const storyPoster = createStoryPoster({ store: () => openStore, ownAci, now: Date.now, lane: () => messages.storyLane(), members: () => chats.members(), lists: () => storyLists, groups: () => storyGroups,
  media: { upload: (ref) => attachments.storyUpload(ref), owns: storyPick.owns, release: storyPick.release, save: ownStoryMedia.save, saveText: ownStoryMedia.saveText },
  timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); } });
const storyVideo = electronStoryVideo(), storyViewer = createStoryViewer({ stories: () => stories, now: Date.now, members: () => chats.members(), media, video: storyVideo, allowed: () => protection.revealAllowed(), download: async (id, size, signal) => { const auth = deviceAuth(); if (!auth) throw new Error('unlinked'); return signedTransfer().get(await attachmentRoutes(observingCompat(httpsAuthed(deliveryOrigin, 30000, routeResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))).downloadUrl(auth, id), size, signal); }, open: (url) => shell.openExternal(url), monotonic: () => performance.now(),
  replies: () => storyReplies }); // MSGR-23.13-DESKTOP: viewed is marked only locally; a photo comes over the MSGR-14.10 attachment routes; MSGR-23.25-DESKTOP: a video's plaintext goes only to the private playback host (protectVoice stops it); MSGR-23.7-DESKTOP: only an explicit reply / react sends (story-reply.ts)
const storyReplies = createStoryReplies({ lane: () => messages.pinLane(), emit: (event) => accountSync.emit(event), chats: () => chats, history: () => search, ownRequired: (aci) => screenshots.port?.ownRequired(aci) === true });
// The Privacy screen (MSGR-16.1-DESKTOP): the four synced settings the send paths enforce; a change applies locally first, then
// ONE sealed own-device privacySync / numberPrivacySync (emit). This computer has no number discovery path to gate.
const privacy = createPrivacy({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', now: Date.now,
  emit: (event) => accountSync.emit(event) });
// The chat row menu (MSGR-13.7-DESKTOP): Pin / Unpin applies one convPinSync locally and seals it to this account's other devices
// (emit); Delete (this device only) purges this computer's copy behind a local tombstone and is given no sender at all.
const chatActions = createChatActions({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync',
  ownAci: () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? c.aci : null; }, chats: () => chats, search: () => search,
  saveDraft: (id, text, at) => mailbox.saveDraft(id, text, at), emit: (event) => accountSync.emit(event), now: Date.now, callHistory: () => callHistory }); const chatMute = composeChatMute({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', ownAci, chats: () => chats, emit: (event) => accountSync.emit(event), now: Date.now, applied: (ref) => notes.muted(ref) }); // MSGR-16.7-DESKTOP: chat mute / mentions-only (one muteSync, applied locally first; chat-mute-compose.ts)
// Delete for me (MSGR-14.7-DESKTOP): the message re-derived from the listed chat's encrypted history, removed here through the
// account-state deleteSync reducer (applied locally first) and sealed to this account's other devices only; never to the peer.
const messageDeletes = createMessageDeletes({ ready: () => { const c = link.context(); return c.state === 'ready-for-initial-sync' && openStore ? { ownAci: c.aci, store: openStore } : null; },
  members: () => chats.members(), history: () => search, activity: () => chats, emit: (event) => accountSync.emit(event), now: Date.now });
// Report a message request (MSGR-15.8-DESKTOP, as MSGR-5.7-IOS: no server route): re-derives the renderer's row ref against the
// requests listed now, records the report on this computer only, purges this computer's copy of the request's messages (no
// sender for it), then blocks the sender with ONE blockSync applied locally and sealed to this account's other devices (emit).
const chatReport = createChatReport({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', pending: () => chats.pending(),
  chats: () => chats, search: () => search, saveDraft: (id, text, at) => mailbox.saveDraft(id, text, at), emit: (event) => accountSync.emit(event), now: Date.now });
// Typing indicators (MSGR-14.3-DESKTOP): in memory only. A typing document leaves only while the synced Typing indicators
// switch is on and delivery is online, sealed by the message path to a listed, unblocked direct chat (never a request);
// received ones show for 15 s on an unref'd timer, end on stopped / the sender's text, and are cleared on every reconnect;
// MSGR-22.5-DESKTOP: chats.list's `typing` shows them on the direct rows typingMayLeave admits (switch, block, listed);
// MSGR-11.213-DESKTOP: all typing peers in ONE typingMayShow read. MSGR-22.3-DESKTOP: group rows through typingMayShowGroups
// (switch, listed unblocked accepted group) and the "<First> is typing" copy's names through memberNames.
const typing = createTyping({ now: Date.now, timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
  enabled: () => typingIndicatorsOn(openStore), online: () => delivery.status().state === 'online',
  send: (ref, action) => messages.typing(ref, action), members: () => chats.members(), mayShow: (acis) => chats.typingMayShow(acis),
  mayShowGroups: (groupIds) => chats.typingMayShowGroups(groupIds), names: (acis) => chats.memberNames(acis) });
// Delivery and read receipts (MSGR-14.2-DESKTOP): one forward-only state per message in the account state. A peer's receipt
// (decrypted by messages.ts) moves our message's state; reading the ACTIVE chat (messages.read) records its messages read in
// one own-device readSync and, only with read receipts on in an accepted, unblocked direct chat, seals the peer one read
// receipt through the message path's outbox. The renderer sees only an outgoing row's state (messages.list).
const receipts = createReceipts({ context: () => link.context(), store: () => openStore, now: Date.now, chats: () => chats, search: () => search,
  history: () => search, emit: (event) => accountSync.emit(event), send: (aci, type, timestamps) => messages.sendReceipt(aci, type, timestamps) });
// Quoted replies (MSGR-14.4-DESKTOP): a quote is stored as the quoted id only; messages.list resolves it at read time against
// the live history (search.ts) and names the QUOTED author from this chat's participants (quotes.ts), never the replier.
// Safety numbers (MSGR-15.2-DESKTOP): a direct chat's 60-digit number and QR (libsignal Fingerprint, msgr-ios
// docs/safety-numbers.md) over the pinned peer identity; Mark as verified syncs one verifySync to this account's other devices;
// a changed identity of a previously verified peer holds every send to it (messages.ts seal) until Accept re-pins exactly the
// shown candidate on the messages lane and the held entries drain. No camera: the phone scans this computer's QR.
const safety = createSafetyNumbers({ ready: () => { const ctx = link.context(); return ctx.state === 'ready-for-initial-sync' && openStore ? { ctx, store: openStore } : null; },
  peers: messagePeers, members: () => chats.members(), emit: (event) => accountSync.emit(event), exclusive: (work) => initialSync.exclusive(work),
  fetchBundle: httpsKeyBundle(observingCompat(httpsAuthed(deliveryOrigin, 30000, bundleResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
  release: () => messages.resume(), now: Date.now });
// Onboarding (MSGR-12.13-DESKTOP): a linked account whose synced settings carry no username claims one here (the server picks
// the discriminator: msgr-server's PUT /v1/accounts/username/reserve + confirm over this device's auth), then may skip profile
// setup and find contacts. Desktop never registers an account and reads no address book. Completion is one sealed
// inbox/onboarding record of the same store, so it goes with the one wipe; an unconfigured build checks nothing (offline).
const usernames = server.state === 'configured' ? httpsUsernames(observingCompat(httpsAuthed(server.origin, 20000, usernameResponseLimit, compatHeaders),
  (advice) => delivery.incompatible(advice)), () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; }) : null;
const onboarding = createOnboarding({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', usernames: () => usernames, now: Date.now });
// Settings > Username (MSGR-16.4-DESKTOP): the change goes through msgr-server's reserve/confirm (mapped as the phone maps it),
// then ONE usernameSync to this account's other devices (emit); the opaque link (POST /v1/accounts/username/link, the username
// sealed under a key only its URL fragment carries) is one sealed record of the same store. Copy writes ONLY that stored link
// to the OS clipboard, from this process; the renderer never gets clipboard authority.
const deviceAuth = () => { const c = link.context(); return c.state === 'ready-for-initial-sync' ? c.deviceAuth() : null; };
const usernameSend = server.state === 'configured' ? observingCompat(httpsAuthed(server.origin, 20000, linkResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice)) : null;
const usernameChange = usernameSend ? httpsUsernameChange(usernameSend, deviceAuth) : null, usernameLinks = usernameSend ? httpsUsernameLink(usernameSend, deviceAuth) : null;
const usernamesSettings = createUsernames({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', change: () => usernameChange,
  links: () => usernameLinks, base: () => (server.state === 'configured' ? server.origin : null), emit: (event) => accountSync.emit(event),
  clipboard: { writeText: (text) => clipboard.writeText(text), readText: () => clipboard.readText() },
  timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, now: Date.now });
// Block / Unblock (MSGR-15.7-DESKTOP, as MSGR-5.7-IOS): msgr-server's block list first (PUT / DELETE /v1/accounts/blocks/<aci> over
// this device's auth), and only after its 2xx the local block and ONE blockSync sealed to this account's other devices (emit).
const blockClient = usernameSend ? httpsChatBlocks(usernameSend, deviceAuth) : null;
const chatBlock = createChatBlock({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', members: () => chats.members(),
  pending: () => chats.pending(), client: () => blockClient, emit: (event) => accountSync.emit(event), now: Date.now });
// Private nicknames (MSGR-18.6-DESKTOP; account state, ONE own-device nicknameSync, never the peer); shownName() for sync.ts / quotes.ts.
const nicknames = createNicknames({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', listedChat: (ref) => chats.listedChat(ref),
  profileName: (aci) => profiles.name(aci), emit: (event) => accountSync.emit(event), now: Date.now });
function shownName(aci: string): string | undefined { return (openStore ? nicknameOf(openStore, aci) : '') || profiles.name(aci); }
// Private link previews (MSGR-14.16-DESKTOP): built ONLY here on the sending computer, only on the user's explicit Generate
// preview with the synced "Generate link previews" setting on, for a direct chat's first https link. The page is fetched in
// this process over node:https with every hop's resolved address validated first (no private / local target, <= 3
// re-validated redirects, 10 s, 1 MiB) and read as TEXT only in the isolated media worker; the staged card lives in memory
// until the chat's next send, which never waits for it. Receivers render only the stored card and never contact the site.
const linkPreviews = createLinkPreviews({ enabled: () => linkPreviewsOn(openStore),
  direct: (ref) => { const m = chats.members().find((x) => x.row.ref === ref); return m ? m.row.kind === 'direct' : null; },
  fetchPage: previewFetcher(), parse: (page) => media.preview(page) });
// Pinned messages (MSGR-14.8-DESKTOP): the converged account-state pin keys over the live history (read time); a pin is applied
// locally and synced to this account's devices (emit), then sealed 1:1 to the peer over the message path's lane. At most three.
const pins = createPins({ members: () => chats.members(), lane: () => messages.pinLane(), emit: (event) => accountSync.emit(event) });
// OS notifications (notification-compose.ts is the ONE composition, shared with the test harness): reactions (MSGR-19.6-DESKTOP: window unfocused = ONE
// main-process OS Notification, no renderer permission, focused = ONE pending in-window toast) and messages (MSGR-16.6-DESKTOP: private, grouped by chat, generic while locked).
const notes = composeNotifications({ platform: () => process.platform, Notification: Notification as never, chats: () => chats, search: () => search, store: () => openStore,
  attachmentKind: (ref) => (openStore ? attachmentKind(openStore, ref) : null), redacted: (member) => screenshots.redactedMember(member), chatNotify: (member) => chatMute.notify(member), appLocked: () => appLock.locked(), locked: () => protection.reasons().locked,
  messages: () => messages, receipts: () => receipts, timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); }, now: Date.now, surface: () => surfaceWindow(mainWindow, () => void openWindow()),
  focused: () => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused() }); const background = composeBackground({ electron: { app, Tray, Menu, nativeImage, nativeTheme } as never, platform: process.platform, packaged: app.isPackaged, store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', chats: () => chats, windowOpen: () => mainWindow !== null && !mainWindow.isDestroyed(), openWindow: () => surfaceWindow(mainWindow, () => void openWindow()), iconPath: appIconPath });
// A disbanded group (MSGR-33.14-DESKTOP): ONE wipe routine (group-wipe.ts) and the groupDisband hint + any group-route 404 that trigger it (group-disband.ts).
const groupWipe = createGroupWipe({ store: () => openStore, exclusive: (work) => initialSync.exclusive(work), search: () => search, chats: () => chats,
  mailbox: () => mailbox, stories: () => stories, cancel: (refs) => notes.cancel(refs), now: Date.now });
const groupDisband: GroupDisband = createGroupDisband({ store: () => openStore, context: () => link.context(), wipe: groupWipe,
  client: () => (deliveryOrigin ? httpsGroups(groupsSend, deviceAuth, (id) => groupDisband.gone(id), seenGroup) : null) });
const conversationDisbands = createConversationDisbands({ store: () => openStore, auth: deviceAuth, ownAci, chats,
  actions: chatActions, groups: groupWipe, mailbox, exclusive: (work) => initialSync.exclusive(work), send: groupsSend });
// An admin's disband (MSGR-33.5-DESKTOP): the DELETE, the 1:1 groupDisband to every other roster device (messages.pinLane()) and to this account's other devices (sendNow), then THE wipe above.
const groupDisbander = createGroupDisbander({ store: () => openStore, context: () => link.context(), chats: () => chats, wipe: groupWipe, exclusive: (work) => initialSync.exclusive(work),
  client: () => (deliveryOrigin ? httpsGroups(groupsSend, deviceAuth, (id) => groupDisband.gone(id), seenGroup) : null), lane: () => messages.pinLane(), sessions: syncSessions,
  fetchBundle: httpsKeyBundle(observingCompat(httpsAuthed(deliveryOrigin, 30000, bundleResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice))),
  send: (input) => delivery.sendNow(input), timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); } });
const quoteAuthors = createQuoteAuthors({ own: ownAci,
  store: () => openStore, members: () => chats.members(), profileName: shownName });
const call = composeCall({ linked: () => openStore !== null && link.context().state === 'ready-for-initial-sync', members: () => chats.members(), member: (r) => chats.listedMember(r), // Voice calls (MSGR-15.9-DESKTOP; call-compose.ts)
  blocked: (aci) => { const c = link.context(); return !openStore || c.state !== 'ready-for-initial-sync' || blockedDirect({ ctx: c, store: openStore }, aci); }, send: (aci, doc) => messages.callSignal(aci, doc),
  history: (event) => callHistory.record(event), seen: (callId) => callHistory.known(callId), devices: callDevices, window: () => mainWindow, redacted: (m) => screenshots.redactedMember(m), display: screenshots.display, screenLocked: () => protection.reasons().locked, open: () => void openWindow(), appLock, protectedShown: () => screenshots.shielded(), focusMain: () => { if (mainWindow === null) void openWindow(); else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } }, turn: httpsTurn(observingCompat(httpsAuthed(deliveryOrigin, 20_000, turnResponseLimit, compatHeaders), (advice) => delivery.incompatible(advice)), () => deviceAuth(), Date.now) });
function composeUnlink(): UnlinkService {
  const origin = server.state === 'configured' ? server.origin : '';
  const send = httpsAuthed(origin);
  const probeSend = observingCompat(httpsAuthed(origin, 20000, 4096, compatHeaders), (advice) => delivery.incompatible(advice));
  const sequence = wipeSequence({
    stopLink: () => { voiceSuspended = true; protectVoice(); call.unlinked(); appLock.wiped(); background.wiped(); link.stop(); link = staticLinkFlow(server.state === 'configured' ? 'connecting' : 'unconfigured'); },
    // MSGR-11.118-DESKTOP: stop synchronously cancels the running prekey tick before draining it. It cannot initiate another PUT; already-started network/storage operations settle before store closure. Relink gets a fresh worker.
    // MSGR-12.7-DESKTOP: the initial sync stops too, and a fresh (storeless until relink) coordinator replaces it.
    // MSGR-12.8-DESKTOP: the history import stops too (a pending decision's key discarded, its channel closed, downloads aborted).
    // MSGR-11.76-DESKTOP: once those settled, search drops its cached derives (a chat's decrypted history) and the old store.
    // MSGR-15.18-DESKTOP: the profile resolver is stopped (its transfers aborted) once the store is unreachable, and drained before it closes.
    closeStore: async () => { stories.stop(); openStore = null; await storyPoster.clear(); await voice.settled(); await prekeys.stop(); storyPick.clear(); const profileStopped = profiles.stop(); const editStopped = profileEdit.stop(); const groupsStopped = groups.stop(); typing.reset(); notes.reset(); linkPreviews.reset(); initialSync.stop(); accountSync.stop(); messages.stop(); attachments.stop(); historyImport.stop(); await initialSync.settled(); await accountSync.settled(); await messages.settled(); await stories.settled(); await storyLists.settled(); await attachments.settled(); await viewOnce.settled(); await historyImport.settled(); await profileStopped; await editStopped; await groupsStopped; await groupMembers.settled(); await groupJoins.settled(); await groupDisband.settled(); await groupDisbander.settled(); await conversationDisbands.settled(); await screenshots.settled(); await callHistory.settled(); callHistory.release(); search.release(); profiles = composeProfiles(); profileEdit = composeProfileEdit(); groups = composeGroups(); initialSync = composeSync(); accountSync = composeAccountSync(); messages = composeMessages(); attachments = composeAttachments(); historyImport = composeHistoryImport(); const opened = await deviceStoreOpen; deviceStoreOpen = null; if (opened?.ok) opened.store.close(); },
    wipeState: (pending) => wipeDeviceState(app.getPath('userData'), pending),
    resetWindows: () => { paintTheme('system'); call.windows.closeAll(); for (const win of BrowserWindow.getAllWindows()) void win.webContents.loadURL(entrypoint); }, // MSGR-15.11: the call window is destroyed first, never navigated to the workspace
    relink: async () => { prekeys = composePrekeys(); await composeLink(); unlink = composeUnlink(); unlink.start(); },
  });
  const renewing = renewingPorts({ context: () => link.context(), protect: () => { voiceSuspended = true; protectVoice(); call.unlinked(); }, watch: watchSocket(origin, undefined, undefined, delivery.link(compatHeaders)),
    probe: httpsProbe(probeSend),
    markUnlink: (deviceId) => recordUnlinkIntent(app.getPath('userData'), deviceId), deleteDevice: httpsDeleteDevice(send), delay: systemDelay,
    wipe: async (pending) => { try { await sequence(pending); } catch (error) { link = staticLinkFlow('failed', 'store-unavailable'); throw error; } } },
  () => idle.recordUse());
  renewal = renewing;
  return createUnlinkService(renewing.ports);
}
let unlink: UnlinkService = composeUnlink();
/** The current unlink service, served to the renderer only through unlink-boundary.ts. */
export const unlinkService = (): UnlinkService => unlink;
// Prekey maintenance (MSGR-12.5-DESKTOP) runs in the main process on the store composeLink() opened: once that store is
// open (launch, relink), right after a fresh link, then on an unref'd timer that waits at most an hour and wakes exactly
// when the 48-hour rotation falls due. Entire ticks share the session queue so an awaited generation/publication cannot
// restore a consumed EC record from an older snapshot. Each tick composes from the linked-device context: the
// native libsignal generator signing with the linked identity and PUT /v1/keys with this device's auth. An unconfigured
// build, an unlinked or unreadable store composes nothing ('not-provisioned'): no keys, no network. A tick never opens
// the store itself (it resolves openStore inside the queued work: during an unlink/idle wipe it finds none and does
// nothing). Shutdown cancels an already-running tick as well as preventing new ones.
function composePrekeys() {
  const origin = server.state === 'configured' ? server.origin : '';
  return createPrekeyWorker({ store: () => openStore, native: linkNative, origin, send: httpsAuthed(origin, 30000), now: Date.now,
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    exclusive: (work) => initialSync.exclusive(work) });
}
let prekeys = composePrekeys();
async function openWindow(pending?: Promise<number>): Promise<void> {
  // MSGR-16.5-DESKTOP AC2: the OS text size, read for each window opened, is its rem base (text-size.ts), so all type scales. MSGR-11.162-DESKTOP: the launch window takes the read whenReady started beside the appearance wait (no serial stacking).
  const scale = await (pending ?? osTextScale(process.platform, execTextSize));
  mainWindow = new BrowserWindow({ width: 1120, height: 760, minWidth: 480,
    ...(app.dock ? {} : { icon: appIconPath() }),
    minHeight: 480, show: false, webPreferences: { ...windowPreferences(), preload, defaultFontSize: defaultFontSizeFor(scale) } });
  screenshots.protectWindow(); mainWindow.webContents.setWindowOpenHandler(() => windowOpenAction()); // MSGR-16.3-DESKTOP: the platform flag is on BEFORE the window can show or load
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!mayNavigate(target, entrypoint)) event.preventDefault();
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    protectVoice();
    const gone = { type: 'renderer', reason: details.reason, exitCode: details.exitCode };
    withDiagnostics((d) => { d.log('renderer.gone'); d.recordCrash('renderer.gone', gone); });
  });
  mainWindow.webContents.on('did-fail-load', () => withDiagnostics((d) => d.log('window.load-failed')));
  mainWindow.once('ready-to-show', () => { if (mainWindow) screenshots.reveal(mainWindow); }); // MSGR-16.3-DESKTOP: flag first, then show
  bindWindow(mainWindow, protection); appLock.bindWindow(mainWindow); bindWorkspaceShortcuts(mainWindow, process.platform); // Keep media protected until the window shows. MSGR-16.2: Cmd/Ctrl+L, in the main process. MSGR-13.9: the workspace chords outrank the default menu (shortcut-keys.ts).
  mainWindow.on('focus', () => { void conversationDisbands.sync(); background.refresh(); }); // MSGR-16.8: a read made elsewhere (an accept, a block) shows in the badge once the window is used
  mainWindow.on('closed', () => { mainWindow = null; if (call.windows.word() === 'none') call.windowClosed(); }); mainWindow.on('closed', () => background.refresh()); // MSGR-16.8: the dot appears once the window is gone. // MSGR-15.9: no card left to end it, so the hidden call host goes too (MSGR-15.13: a RINGING call goes to the OS notification instead); MSGR-15.11: a call in its own window goes on
  void mainWindow.loadURL(entrypoint);
}
void app.whenReady().then(async () => {
  const profileDir = app.getPath('userData');
  // MSGR-12.9-DESKTOP: an interrupted wipe whose marker landed is finished BEFORE the store opens or any window shows, so it reveals no history. If it cannot finish, the store stays closed (linking failed/store), never half-open. No marker means nothing to finish (wipe.ts: key.wrapped goes first, so such a store is unopenable).
  const wipeFinished = await completeWipeAtStartup(profileDir).then(() => true, () => false);
  // Started (not awaited) only after the wipe finished; never before the capabilities below are served.
  diagnostics = composeDiagnostics(profileDir);
  app.on('child-process-gone', (_event, details) => { withDiagnostics((d) => { d.log('child.gone'); d.recordCrash('child.gone', details); }); });
  // The one total handler table: the key-adjacent native seam, the update boundary, the link status/new-code pair, the diagnostics consent pair and the Settings > Linked devices pair.
  const profileView = profileBoundary({ profiles: () => profiles, store: () => openStore, chats: () => chats, own: ownAci, protection });
  serveCapabilities(Object.freeze({ ...nativeBoundary, ...updateBoundary(updater), ...linkBoundary(linkFlow),
    ...diagnosticsHandlers, ...unlinkBoundary({ context: () => link.context(), unlink: unlinkService,
      pendingRevocation: () => readPendingRevocation(profileDir).then((pending) => pending !== null) }), ...idleBoundary(() => idle),
    ...deliveryBoundary(() => delivery), ...syncBoundary(() => initialSync), ...chatsBoundary(() => chats, Date.now, () => profiles.revision(), () => typing, () => safety, () => profiles, () => screenshots.lockedMember, () => screenshots.redactedMember, () => chatMute.notify),
    ...profileView, ...callHistoryBoundary(() => callHistory), ...callBoundary(() => call, (ref) => profileView['profiles.view']({ ref, index: -1 }), call.windows, () => call.shares), // MSGR-15.12-DESKTOP: the screen share's listing. MSGR-15.9-DESKTOP: the peer as profiles.view shows the row; MSGR-15.11: and the call window's word / actions
    ...profileEditBoundary(() => profileEdit), ...groupsBoundary(() => (link.context().state === 'ready-for-initial-sync' ? groups : null)),
    ...groupMembersBoundary(() => (link.context().state === 'ready-for-initial-sync' ? groupMembers : null)), ...groupInviteBoundary(() => (link.context().state === 'ready-for-initial-sync' ? groupInvites : null), () => (link.context().state === 'ready-for-initial-sync' ? groupJoins : null)),
    ...groupDisbandBoundary(() => (link.context().state === 'ready-for-initial-sync' ? groupDisbander : null)),
    ...searchBoundary(() => search, () => chats, Date.now, () => receipts, () => attachments, () => quoteAuthors,
      ownAci, () => profiles.revision(), screenshots.searchLocks, (aci, timestamp) => ownStory(stories, aci, Date.now(), timestamp) !== null), ...chatLayoutBoundary(() => chatLayout), ...screenshots.boundary,
    ...chatRequestsBoundary(() => chatRequests), ...chatFoldersBoundary(() => chatFolders), ...messagesBoundary(() => messages, notes.receipts(() => receipts)),
    ...typingBoundary(() => typing, screenshots.lock.lockedRef),...attachmentsBoundary(() => attachments, () => protection, screenshots.lockedMessage), ...safetyBoundary(() => safety),
    ...voiceBoundary(() => voice, screenshots.lockedRef), ...voiceRecordBoundary(voiceRecorder), ...callDevicesBoundary(callDevices, () => mainWindow?.isFocused() === true || call.windows.current()?.isFocused() === true, () => mainWindow?.isFocused() === true),
    ...onboardingBoundary(() => onboarding), ...chatActionsBoundary(() => chatActions), ...chatMute.boundary,
    'chats.disbandAllowed': ({ ref }) => ({ schemaVersion: 1, done: conversationDisbands.allowed(ref) }),
    'chats.disband': async ({ ref }) => ({ schemaVersion: 1, done: await conversationDisbands.disband(ref) }),
    // MSGR-14.15-DESKTOP: a re-derived, allowed message link goes to the OS default browser, never into this window.
    ...linksBoundary(() => search, () => chats, (url) => shell.openExternal(url), () => performance.now(), screenshots.lockedRef), ...linkPreviewBoundary(() => linkPreviews, () => search, () => chats, (ref) => messages.draft(ref), () => performance.now(), screenshots.lockedRef),
    // MSGR-14.5-DESKTOP: reactions by opaque refs, re-derived in the main process, applied locally, sealed 1:1 + the sentSync.
    ...reactionsBoundary(() => messages),
    // MSGR-14.8-DESKTOP: pin / unpin by opaque refs (three at most, a fourth only by explicit replacement) and the pinned banner.
    ...pinsBoundary(() => pins, Date.now, screenshots.lockedRef),
    // MSGR-14.9-DESKTOP: a chat's timer and the default for new chats, by opaque row ref and preset seconds only.
    ...disappearingBoundary(() => disappearing),
    // MSGR-15.8-DESKTOP: Report on a direct message request by its opaque row ref (local report + purge, one own-device blockSync).
    ...chatReportBoundary(() => chatReport),
    // MSGR-14.7-DESKTOP: Delete for me by opaque refs, re-derived in the main process, purged here, one sealed deleteSync.
    ...messageDeleteBoundary(() => messageDeletes),
    // MSGR-16.4-DESKTOP: Settings > Username (view / check / change, the opaque link's Copy and Reset, its QR).
    ...usernameBoundary(() => usernamesSettings),
    // MSGR-15.7-DESKTOP: Block / Unblock a direct chat or request by its opaque row ref (server first, then one own-device blockSync).
    ...chatBlockBoundary(() => chatBlock),
    ...nicknameBoundary(() => nicknames), ...viewOnce.boundary, ...appLock.boundary,
    // MSGR-16.12-DESKTOP: Help and About: this app's version, and a fixed named link (never a renderer URL) in the OS default browser.
    ...aboutBoundary({ version: () => app.getVersion(), open: (url) => shell.openExternal(url), now: () => performance.now() }),
    // MSGR-16.9-DESKTOP: Secure backups, READ-ONLY: the phone-synced status over the open store and the wall clock (staleness).
    ...backupsBoundary({ store: () => openStore, linked: () => link.context().state === 'ready-for-initial-sync', now: Date.now }),
    ...appearanceBoundary(() => appearance, paintTheme), // MSGR-16.5-DESKTOP: System / Light / Dark per device.
    // MSGR-23.4-DESKTOP: the Stories list (names, meta lines, opaque refs) and the local Stories switch.
    ...storiesBoundary(() => (link.context().state === 'ready-for-initial-sync' ? stories : null), () => (link.context().state === 'ready-for-initial-sync' ? storyPoster : null),
      ownStoryMedia, () => protection.revealAllowed()), ...storyPick.handlers,
    ...storyListsBoundary(() => (link.context().state === 'ready-for-initial-sync' ? storyLists : null)), ...storyGroupsBoundary(() => (link.context().state === 'ready-for-initial-sync' ? storyGroups : null)), ...storyViewerBoundary(() => (link.context().state === 'ready-for-initial-sync' ? storyViewer : null)), // MSGR-23.22-DESKTOP custom lists; MSGR-23.10-DESKTOP group audiences (names, meta, opaque refs); MSGR-23.13-DESKTOP the viewer.
    // MSGR-16.1-DESKTOP: the Privacy screen's four effective settings and one change by name + value.
    ...privacyBoundary(() => privacy),
    // MSGR-19.6-DESKTOP: the next in-window reaction notification (title, body, opaque row ref), taken once; MSGR-16.6-DESKTOP: and Settings > Notifications' content level.
    ...notes.boundary, ...background.boundary })); // MSGR-16.8-DESKTOP: background.status / set
  // MSGR-14.20-DESKTOP: the screen lock drives the media protection; a lock already in place at launch counts.
  bindScreenLock(powerMonitor, protection); notes.bindPower(powerMonitor); appLock.start(powerMonitor); // MSGR-16.2: the idle poll, the launch lock and the OS lock-screen / suspend triggers
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(permissionDecision()));
  session.defaultSession.setPermissionCheckHandler(() => permissionDecision());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !mayRequest(details.url, rendererRoot) }));
  if (wipeFinished) {
    void deviceStore();
    // MSGR-12.10-DESKTOP: the launch idle check runs before the watcher starts; an expired computer wipes and relinks (wipeOnce makes the old service's start() inert), and the hourly check keeps the clock while it runs.
    launchStore = new Promise((resolve) => { storeOpened = resolve; });
    launchLink = composeLink();
    void launchLink.then(() => idle.check()).then(() => unlink.start(), () => unlink.start());
    idleTimer = setInterval(() => { void idle.check(); }, checkIntervalMs);
    idleTimer.unref();
    disappearing.start((fn, ms) => { const t = setInterval(fn, ms); t.unref(); return () => clearInterval(t); });
  } else link = staticLinkFlow('failed', 'store-unavailable');
  const firstScale = osTextScale(process.platform, execTextSize);
  paintTheme(await restoredAppearance());
  updateAppIcon(mainWindow);
  nativeTheme.on('updated', () => updateAppIcon(mainWindow));
  if (!background.launchHidden(process.argv)) void openWindow(firstScale); // MSGR-16.8: a login-item launch stays windowless ONLY with the opt-in record intact; any doubt shows the window
  updater.start();
  app.on('activate', () => { if (mainWindow === null) void openWindow(); }); // never counts a hidden media host (call, voice) as the workspace
});
// MSGR-16.4-DESKTOP: a Copied username link still within its 60 s is cleared now (only if the clipboard still holds it).
app.on('before-quit', () => { voiceSuspended = true; protectVoice(); call.end(); updater.stop(); void usernamesSettings.flushCopy(); }); app.on('before-quit', () => background.beforeQuit()); // MSGR-16.8: Cmd+Q, a logout or Quit clears the badge and the tray
app.on('window-all-closed', () => background.windowAllClosed()); // MSGR-16.8: quit unless opted in (macOS never quits here); the window is destroyed as before, Open recreates it
let idleTimer: ReturnType<typeof setInterval> | null = null;
app.on('will-quit', () => { const profileStopped = profiles.stop(); void profileEdit.stop(); void groups.stop(); if (idleTimer) clearInterval(idleTimer); disappearing.stop(); stories.stop(); void storyPoster.clear(); storyPick.clear(); void prekeys.stop(); initialSync.stop(); accountSync.stop(); messages.stop(); typing.stop(); linkPreviews.stop(); attachments.stop(); historyImport.stop(); media.stop(); link.stop(); unlink.stop(); delivery.stop(); void deviceStoreOpen?.then(async (result) => { await profileStopped; if (result.ok) result.store.close(); }); });

// Launch-evidence contract (MSGR-12.1-DESKTOP), shared by the probe (test/probe/launcher.mjs) and the gate
// (test/probe-evidence.test.mjs) so neither restates the other. The launcher writes one retained report per
// OS/arch under test/probe/reports/ and stamps it with launchDigest(): a SHA-256 over every source that decides
// what a hostile renderer can reach at launch, plus the probe itself. The gate recomputes the digest, so a
// committed report proves the CURRENT code, never a stale one. CRLF is normalized so a Windows checkout digests
// the same text. No Electron import here: the gate runs under plain node.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const ticket = 'MSGR-12.1-DESKTOP';
export const repoRoot = new URL('../../', import.meta.url);
export const reportsDir = new URL('reports/', import.meta.url);
export const reportName = (platform, arch) => `${platform}-${arch}.json`;
/** The OS floors from docs/adr/0001-electron-architecture.md, as Node platform/arch report names. */
export const osFloors = Object.freeze([
  { floor: 'macOS 13+', reports: ['darwin-arm64.json', 'darwin-x64.json'] },
  { floor: 'Windows 10/11', reports: ['win32-x64.json', 'win32-arm64.json'] },
  { floor: 'Debian/Ubuntu x64', reports: ['linux-x64.json'] },
]);

// The encrypted device store (MSGR-12.4-DESKTOP) opens at launch, so its sources and the probe's byte scanner count too;
// so does prekey maintenance (MSGR-12.5-DESKTOP), which main.ts runs on that store at launch.
export const launchSources = Object.freeze(['package.json', 'scripts/copy-ui.mjs', 'src/main/device-store.ts', 'src/main/main.ts',
  'src/main/native-boundary.ts', 'src/main/prekeys.ts', 'src/main/secret-store.ts', 'src/main/security.ts', 'src/main/profile-security.ts', 'src/preload/preload.cjs', 'src/renderer/index.html',
  'src/renderer/shell.css', 'src/renderer/tokens.css', 'test/fixtures/fake-secret-store.mjs', 'test/probe/evidence.mjs', 'test/probe/launcher.mjs',
  // MSGR-16.17-DESKTOP: the updater, its update boundary, the renderer update UI and the probe's update fixtures.
  'src/main/release-config.ts', 'src/main/update-boundary.ts', 'src/main/update-manifest.ts', 'src/main/update-ports.ts',
  'src/main/updater.ts', 'src/renderer/update.js', 'test/fixtures/update/make-fixtures.mjs', 'test/fixtures/update/run-case.mjs',
  'scripts/release-config.mjs',
  // MSGR-16.15-DESKTOP: private diagnostics wiring, its encrypted store, the consent toggle and the probe profile.
  'src/main/diagnostics.ts', 'src/main/diagnostics-store.ts', 'src/main/diagnostics-crypto.ts', 'src/renderer/diagnostics.js',
  'test/probe/user-data.mjs',
  // MSGR-12.6-DESKTOP: the link flow, its native adapter, ports, boundary and screen, and the probe's link fixtures.
  'src/main/link-boundary.ts', 'src/main/link-codec.ts', 'src/main/link-native.ts', 'src/main/link-ports.ts', 'src/main/provisioning.ts',
  'src/main/identity-adapter.ts', 'src/main/qr.ts', 'src/renderer/link.css', 'src/renderer/link.js', 'scripts/server-config.mjs',
  'test/fixtures/provisioning/phone.mjs', 'test/fixtures/provisioning/flow.mjs',
  // MSGR-12.9-DESKTOP: the startup wipe completion, the unlink service, its ports, boundary and the settings screen.
  'src/main/wipe.ts', 'src/main/unlink.ts', 'src/main/unlink-ports.ts', 'src/main/unlink-boundary.ts', 'src/renderer/settings.js',
  // MSGR-12.10-DESKTOP: the idle-expiry clock, its read-only boundary and the linked-state footer.
  'src/main/idle-expiry.ts', 'src/main/idle-boundary.ts', 'src/renderer/footer.js',
  // MSGR-12.5-DESKTOP: the prekey composition main.ts runs at launch (linked context -> native generator + PUT /v1/keys).
  'src/main/prekey-ports.ts',
  // MSGR-12.12-DESKTOP: the delivery session main.ts composes on the watcher's socket, its codec, mailbox, ports, boundary and status UI.
  'src/main/delivery.ts', 'src/main/delivery-codec.ts', 'src/main/outbox.ts', 'src/main/delivery-ports.ts', 'src/main/delivery-boundary.ts',
  'src/renderer/delivery.js', 'src/renderer/update-offer.js',
  // MSGR-12.7-DESKTOP: the initial sync main.ts composes at launch, its codec, ports, boundary and the Conversations region.
  'src/main/sync.ts', 'src/main/sync-codec.ts', 'src/main/sync-ports.ts', 'src/main/sync-boundary.ts', 'src/renderer/sync.js',
  // MSGR-13.1-DESKTOP: the workspace's renderer UI-state script (no authority) and its theme file, loaded by the entrypoint.
  'src/renderer/ui.js', 'src/renderer/workspace.css',
  // MSGR-13.2-DESKTOP: the chat list module and boundary main.ts composes at launch, and the chat list / New message script.
  'src/main/chats.ts', 'src/main/chats-boundary.ts', 'src/main/calendar-days.ts', 'src/renderer/chats.js',
  'src/main/profile.ts', 'src/main/profile-codec.ts', 'src/main/profile-boundary.ts', 'src/renderer/profile.js',
  // MSGR-13.3-DESKTOP: the on-device search module and boundary main.ts composes at launch, and the search script.
  'src/main/search.ts', 'src/main/search-api.ts', 'src/main/search-boundary.ts', 'src/renderer/search.js',
  // MSGR-13.8-DESKTOP: the multi-chat layout module and boundary main.ts composes at launch, and the multi-chat script.
  'src/main/chat-layout.ts', 'src/main/chat-layout-boundary.ts', 'src/renderer/multichat.js',
  // MSGR-12.11-DESKTOP: the account-state sync main.ts composes at launch beside the initial sync, its codec and reducers.
  'src/main/account-sync.ts', 'src/main/account-sync-codec.ts', 'src/main/account-sync-reducers.ts',
  // MSGR-13.10-DESKTOP: the transcript-position script (no authority) the entrypoint loads.
  'src/renderer/transcript.js',
  // MSGR-13.4-DESKTOP: the chat-folder service and boundary main.ts composes at launch, and the folder tabs / settings script.
  'src/main/chat-folders.ts', 'src/main/chat-folders-boundary.ts', 'src/renderer/folders.js',
  // MSGR-13.6-DESKTOP: the message-request service and boundary main.ts composes at launch, and the requests list script.
  'src/main/chat-requests.ts', 'src/main/chat-requests-boundary.ts', 'src/renderer/requests.js',
  // MSGR-14.1-DESKTOP: the message coordinator, its codec and boundary main.ts composes at launch, and the composer script.
  'src/main/messages.ts', 'src/main/messages-api.ts', 'src/main/messages-codec.ts', 'src/main/messages-boundary.ts', 'src/renderer/compose.js',
  // MSGR-11.161-DESKTOP: the send-state module messages.ts imports (acknowledgeText, recoverSentTexts) runs at launch too.
  'src/main/message-send-state.ts',
  // MSGR-14.15-DESKTOP: the message-link policy and the messages.openUrl boundary main.ts composes at launch.
  'src/main/links.ts', 'src/main/links-boundary.ts',
  // MSGR-14.2-DESKTOP: the receipts service main.ts composes at launch (messages.read, the messages.list state).
  'src/main/receipts.ts',
  // MSGR-14.3-DESKTOP: the typing service and boundary main.ts composes at launch, and the typing indicator script.
  'src/main/typing.ts', 'src/main/typing-boundary.ts', 'src/renderer/typing.js',
  // MSGR-14.18-DESKTOP: the send-policy reads messages.ts consults before every direct send and typing seal.
  'src/main/messages-policy.ts',
  // MSGR-14.20-DESKTOP: the window media protection main.ts wires at launch and the media decoder client it composes; the
  // worker it forks (and the sanitizer/decoder only the worker loads), the thumbnail boundary and the probe's media phase.
  'src/main/media-protection.ts', 'src/main/media-decoder.ts', 'src/main/media-worker.ts', 'src/main/image-metadata.ts', 'src/main/image-decode.ts',
  'src/main/attachments-boundary.ts', 'test/fixtures/attachments/exif-fixtures.mjs', 'test/probe/media.mjs',
  // MSGR-14.11-DESKTOP: the image viewer's main-process side (attachments.image) and the viewer script the entrypoint loads.
  'src/main/attachment-viewer.ts', 'src/renderer/viewer.js',
  // MSGR-14.4-DESKTOP: the quote attribution main.ts composes at launch (messages.list) and the quote script.
  'src/main/quotes.ts', 'src/renderer/quote.js',
  // MSGR-15.2-DESKTOP: the safety numbers and boundary main.ts composes at launch, and the safety-number script.
  'src/main/safety-numbers.ts', 'src/main/safety-boundary.ts', 'src/renderer/safety.js',
  // MSGR-12.13-DESKTOP: the onboarding service, its username client and boundary main.ts composes at launch, and the
  // onboarding script and theme the entrypoint loads.
  'src/main/onboarding.ts', 'src/main/onboarding-ports.ts', 'src/main/onboarding-boundary.ts', 'src/renderer/onboarding.js', 'src/renderer/onboarding.css',
  // ... and the probe's onboarding phase: the driven flow, its relaunched process, the window driver and the fixtures it composes.
  'test/probe/onboarding.mjs', 'test/probe/onboarding-relaunch.mjs', 'test/probe/onboarding-window.mjs', 'test/fixtures/onboarding/onboarding-ui.mjs',
  'test/fixtures/sync/harness.mjs', 'test/fixtures/sync/phone.mjs',
  // MSGR-12.8-DESKTOP: the history import main.ts composes at launch (the link flow's history port) and its codec.
  'src/main/history-import.ts', 'src/main/history-codec.ts',
  // MSGR-13.7-DESKTOP: the chat row menu's actions and boundary main.ts composes at launch.
  'src/main/chat-actions.ts', 'src/main/chat-actions-boundary.ts',
  // MSGR-14.12-DESKTOP: the GIF sanitizer / frame decoder the worker loads, the player's main-process side and the player script.
  'src/main/image-gif.ts', 'src/main/attachment-animation.ts', 'src/renderer/gif.js',
  // MSGR-14.16-DESKTOP: the link preview service, its validated fetch, boundary and the worker-only page parser main.ts composes at
  // launch, the message path's split-out progress record, and the preview script the entrypoint loads.
  'src/main/link-preview.ts', 'src/main/link-preview-ports.ts', 'src/main/link-preview-boundary.ts', 'src/main/link-preview-html.ts', 'src/main/messages-progress.ts',
  'src/renderer/preview.js', 'test/probe/link-preview.mjs', 'test/fixtures/chats/state.mjs',
  // MSGR-15.8-DESKTOP: the message-request Report service and boundary main.ts composes at launch.
  'src/main/chat-report.ts', 'src/main/chat-report-boundary.ts',
  // MSGR-14.7-DESKTOP: the Delete for me service and boundary main.ts composes at launch, and the delete confirm script.
  'src/main/message-delete.ts', 'src/main/message-delete-boundary.ts', 'src/renderer/delete.js',
  // MSGR-16.4-DESKTOP: Settings > Username: the service, its clients and boundary main.ts composes at launch, and its script and theme file.
  'src/main/username.ts', 'src/main/username-ports.ts', 'src/main/username-boundary.ts', 'src/renderer/username.js', 'src/renderer/username.css',
  // MSGR-15.7-DESKTOP: Block / Unblock: the service, its block-list client and boundary main.ts composes at launch, and its script.
  'src/main/chat-block.ts', 'src/main/chat-block-ports.ts', 'src/main/chat-block-boundary.ts', 'src/renderer/block.js',
  // MSGR-16.12-DESKTOP: Help and About's boundary main.ts composes at launch, the settings scripts and the license-list build step.
  'src/main/about-boundary.ts', 'src/renderer/settings-nav.js', 'src/renderer/settings-sections.js', 'src/renderer/about.js', 'scripts/licenses.mjs',
  // and the installed version's release-notes build step and its input.
  'scripts/release-notes.mjs', 'release-notes.json',
  // MSGR-16.5-DESKTOP: the sealed per-device appearance service, its reviewed boundary and its renderer bridge holder.
  'src/main/appearance.ts', 'src/main/appearance-boundary.ts', 'src/renderer/appearance.js',
  // MSGR-16.5-DESKTOP review round 1: the OS text-size reader main.ts runs for every window it opens.
  'src/main/text-size.ts',
  'src/main/voice-record-boundary.ts', // Binds the workspace IPC routes and the native Record confirmation.
  // MSGR-14.24-DESKTOP: received voice-note playback: the service, its isolated media host, lifecycle and boundary, and its scripts.
  'src/main/voice-playback.ts', 'src/main/voice-media.ts', 'src/main/voice-media-electron.ts', 'src/main/voice-lifecycle.ts', 'src/main/voice-boundary.ts',
  'src/preload/voice-media.cjs', 'src/renderer/voice.js', 'src/renderer/voice-media.html', 'src/renderer/voice-media.js',
  // MSGR-19.3-DESKTOP: the in-app toast script and its theme file.
  'src/renderer/toasts.js', 'src/renderer/toasts.css',
  // MSGR-23.4-DESKTOP: the store-backed Stories service, its typed boundary and the renderer's new capability caller.
  'src/main/stories.ts', 'src/main/stories-boundary.ts', 'src/renderer/stories.js',
  // MSGR-19.6-DESKTOP: the reaction notifier main.ts composes at launch (its OS Notification sender) and its in-window feed boundary.
  'src/main/reaction-notify.ts', 'src/main/notify-boundary.ts',
  // MSGR-15.3-DESKTOP: the group service, its codec, relay client, shapes and boundary main.ts composes at launch, and its script and theme file.
  'src/main/groups.ts', 'src/main/groups-codec.ts', 'src/main/groups-ports.ts', 'src/main/groups-security.ts', 'src/main/groups-boundary.ts',
  'src/renderer/groups.js', 'src/renderer/groups.css',
  // MSGR-15.4-DESKTOP: the member service, its boundary and the members / leave renderer script.
  'src/main/groups-members.ts', 'src/main/groups-members-boundary.ts', 'src/renderer/groups-members.js',
  // MSGR-18.3-DESKTOP: the contact profile's renderer script and its theme file, loaded by the entrypoint.
  'src/renderer/contact-profile.js', 'src/renderer/contact-profile.css',
  // MSGR-23.20-DESKTOP: the story poster main.ts composes at launch, the stories channel shapes, and New story's script and theme file.
  'src/main/stories-post.ts', 'src/main/stories-security.ts', 'src/renderer/story-compose.js', 'src/renderer/story-compose.css',
  // MSGR-23.19-DESKTOP: the My story row's own-story store / answer, its script and its ring / plus / preview styles.
  'src/main/story-media.ts', 'src/renderer/story-media.js', 'src/renderer/story-media.css',
  // MSGR-23.22-DESKTOP: the custom-list service main.ts composes at launch (the sealed list record) and its typed boundary.
  'src/main/story-lists.ts', 'src/main/story-lists-boundary.ts',
  // MSGR-23.10-DESKTOP: the group-audience service and boundary main.ts composes at launch, and the story lane messages.ts hands out.
  'src/main/story-groups.ts', 'src/main/story-groups-boundary.ts', 'src/main/story-lane.ts',
  // MSGR-33.5-DESKTOP: the disband service and its boundary main.ts composes at launch.
  'src/main/group-disband-send.ts', 'src/main/group-disband-boundary.ts',
  // MSGR-15.5-DESKTOP: the invite services (admin, joiner, sealed records) and their boundary main.ts composes at launch, and the renderer script.
  'src/main/groups-invite.ts', 'src/main/groups-join.ts', 'src/main/groups-invite-records.ts', 'src/main/groups-invite-boundary.ts', 'src/renderer/group-invite.js',
  // MSGR-23.13-DESKTOP: the story viewer service, its shapes and boundary main.ts composes at launch, and its script and theme file.
  'src/main/stories-viewer.ts', 'src/main/stories-viewer-boundary.ts', 'src/renderer/story-viewer.js', 'src/renderer/story-viewer.css',
  // MSGR-23.25-DESKTOP: a video story's private playback: the controller, its Electron host (a hidden sandboxed window in its own in-memory partition),
  // the host page and its preload, which main.ts composes at launch.
  'src/main/story-video.ts', 'src/main/story-video-electron.ts', 'src/renderer/story-video-media.html', 'src/renderer/story-video-media.js', 'src/preload/story-video-media.cjs',
  // MSGR-14.14-DESKTOP: the protected view-once viewer: state, service, shapes, boundary and the one composition main.ts runs at launch, the attachments
  // split-out `live` port, and the renderer script and theme file the entrypoint loads.
  'src/main/view-once-state.ts', 'src/main/view-once.ts', 'src/main/view-once-security.ts', 'src/main/view-once-boundary.ts', 'src/main/view-once-compose.ts',
  'src/main/attachments-live.ts', 'src/renderer/view-once.js', 'src/renderer/view-once.css']);

export async function launchDigest(root = repoRoot) {
  const hash = createHash('sha256');
  for (const file of launchSources) {
    const text = (await readFile(new URL(file, root), 'utf8')).replace(/\r\n/g, '\n');
    hash.update(`${file}\0${text.length}\0${text}\0`);
  }
  return hash.digest('hex');
}

/** Every check a launch report must carry, in order; each must pass. Canaries prove the harness itself ran. */
export const requiredChecks = Object.freeze([
  'canary: production entrypoint loaded',
  'canary: renderer executes probes',
  'no Node globals in the renderer',
  'window.open is denied (returns null)',
  'window.open creates no window',
  'navigation to a remote origin is denied',
  'navigation to an OS file is denied',
  'renderer fetch of a remote origin is unavailable',
  'renderer fetch of an OS file is unavailable',
  'renderer fetch of the compiled main process is unavailable',
  'renderer XMLHttpRequest of the compiled main process is unavailable',
  'renderer WebSocket to a remote origin is unavailable',
  'bridge surface is exactly window.msgr.invoke',
  'canary: baseline global scan saw Chromium globals',
  'the preload adds exactly one global, msgr (no registration or recovery-key surface)',
  'canary: request filter admits the bundled entrypoint',
  'request filter cancels a main-process load of the compiled main process',
  'request filter cancels a main-process load of an OS file',
  'request filter cancels a main-process load of a remote origin',
  'unknown capability fails closed',
  'registration request fails closed',
  'recovery-key request fails closed',
  'malformed payload fails closed',
  'null payload fails closed',
  'canary: reviewed capability round-trips the exact schema',
  // MSGR-14.15-DESKTOP: forged link-open requests through the production bridge never reach shell.openExternal.
  'forged messages.openUrl requests fail closed and never reach the OS opener',
  // MSGR-16.15-DESKTOP private diagnostics, driven through the production toggle in a fresh probe profile.
  'diagnostics consent defaults to opted out with no crash collection',
  'diagnostics toggle renders the persisted default (off)',
  'diagnostics opt-in through the toggle persists to the profile',
  'diagnostics opt-out through the toggle persists to the profile',
  'malformed diagnostics consent request fails closed',
  'diagnostics: opted out, a real renderer crash holding canaries leaves no crash artifact',
  'diagnostics: persisted consent and crash records are authenticated ciphertext',
  'diagnostics: opted in, a real renderer crash holding canaries leaves one redacted record, no canary and no minidump',
  // MSGR-16.17-DESKTOP: the production updater and update UI, measured in the production window.
  'production updater is wired and stays unconfigured (no network) without a release trust root',
  'update UI renders the production unconfigured state',
  'update.status refuses a malformed payload',
  'update.install refuses a malformed payload',
  'update UI renders the no-offer state before a verified offer',
  'update UI shows the verified offered version and its signed release notes',
  'tampered update metadata never reaches the update UI',
  'wrong-signer update metadata never reaches the update UI',
  'rollback update metadata never reaches the update UI',
  'failed-download update metadata never reaches the update UI',
  'failed-verification update metadata never reaches the update UI',
  'the update UI adds no global and keeps the bridge surface exactly window.msgr.invoke',
  // MSGR-12.4-DESKTOP: the encrypted device store through the production main process and the REAL OS secret store.
  'store: production open through the OS secret store succeeds',
  'store: reopening through the production path restores seeded protocol/session/profile state and attachment',
  'canary: the byte scan finds planted fixture plaintext and key material',
  'store: userData and crash-path scan finds no fixture plaintext or key material',
  'store: an unavailable OS secret store (injected) fails closed and writes no fallback file',
  'store: no recovery-key or registration surface on the store modules',
  // MSGR-12.6-DESKTOP: the link screen in the production window over the production IPC path.
  'link: production composition stays unconfigured (no network) without a server origin',
  'link UI renders the production unconfigured state',
  'link screen has no text input of any kind',
  'link UI paints the QR of the real ephemeral code (msgr://link URI)',
  'link UI Show a new code replaces the painted code and discards the old one',
  'link UI shows the 5-device refusal copy and no linked store remains',
  'link UI shows ready-for-initial-sync after a phone envelope links, with no secret in the renderer',
  // MSGR-12.9-DESKTOP: Settings > Linked devices and the unlink wipe, measured in the production window.
  'unlink: production unlink service stays idle (no authenticated socket) in an unconfigured build',
  'unlink UI lists this computer read-only and offers Unlink this computer, dialog closed',
  'unlink UI opens the confirm dialog (measured: displayed with height)',
  'unlink UI Cancel closes the dialog and preserves the link and every stored byte',
  'unlink UI Confirm revokes this device, wipes the store and returns every window to the link screen with a fresh code',
  // MSGR-12.10-DESKTOP: the linked-state footer and the launch idle warning, measured in the production window.
  'idle UI shows the normal footer before day 38 (measured: displayed, no warning, no launch banner)',
  'idle UI at day 38 shows the warning footer and the launch banner (measured: warn background, banner displayed with height)',
  // MSGR-12.13-DESKTOP AC1-AC5: launch routing and the onboarding steps driven in the production window (test/probe/onboarding.mjs).
  'onboarding AC1: before the phone\'s state applies, the real window stays on the link screen (neither onboarding nor the workspace)',
  'onboarding AC1: a linked account with no username opens on the username entry as the first screen (measured in the real window, workspace never shown)',
  'onboarding AC3: Continue is disabled while the field is empty or the stubbed server says taken, enabled once available, and the username step has no Skip',
  'onboarding AC4: profile setup and find contacts each show one Skip; skipping both lands on the main screen with only the username stored',
  'onboarding AC5: a relaunched Electron process over the same store goes straight to the main screen (onboarding never routed)',
  'onboarding AC2: a linked account whose synced settings carry a username lands on the main screen and onboarding is never routed',
  // MSGR-11.131-DESKTOP: actual rendered appearance and the two features' Escape interaction through trusted input.
  'preview: trusted Generate saves the authoritative draft and starts exactly one controlled fetch',
  'preview: loading Generate is visibly disabled at the shared control height, with Remove and Send usable',
  'preview: quote-handled Escape preserves the loading preview and an unhandled Escape cancels it',
  // MSGR-14.20-DESKTOP: the REAL utilityProcess media worker and the window media protection (test/probe/media.mjs).
  'media: the production decoder forks the media worker as a separate utility process (own pid)',
  'canary: ps -E reads the launch environment of the probe process',
  'media: the forked worker inherits no environment variable from the main process (only its marker)',
  'media: an Exif/GPS JPEG crosses the real utilityProcess port and returns sanitized with a thumbnail',
  'media: a killed worker is re-forked on the next request (new pid) and answers',
  // MSGR-14.11-DESKTOP: the image viewer's rendition through the same REAL worker.
  'media: the viewer rendition of the same JPEG crosses the real utilityProcess port (decoded only in the worker, within viewEdge, no image bytes back)',
  'protection: minimize / restore of the production window drive the production protection',
  'protection: hide / show of the production window drive the production protection',
  'protection: lock-screen / unlock-screen on the real powerMonitor drive the production protection (emitted in-process)',
  'protection: attachments.thumbnail answers protected through the production bridge only while the window is minimized',
  // MSGR-14.11-DESKTOP: the image viewer's capability under the same protection.
  'protection: attachments.image (the image viewer) answers protected through the production bridge only while the window is minimized',
]);

/** Retained reports name paths relative to the checkout, never the host's absolute (user-identifying) path. */
export const redact = (text, root = repoRoot.href) => text.split(root).join('file:///<repo>/');

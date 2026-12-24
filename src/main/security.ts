import type { RecordDevice, RecordList, RecordView } from './voice-record.js';
import { boundedRecordDevice, boundedRecordView, integerBetween, recordDevices, voiceRef } from './voice-record-security.js';
export { mayRecordMediaRequest, voiceRecordPermission } from './voice-record-security.js';
import { addRows, addRowSpec, groupCapabilities, groupRequestOk, groupResponseOk, memberRows, memberRowSpec, type GroupsContract } from './groups-security.js'; import { nicknameCapabilities, nicknameRequestOk, nicknameResponseOk, type NicknamesContract } from './nickname-security.js'; import { viewOnceCapabilities, viewOnceRequestOk, viewOnceResponseOk, type ViewOnceContract } from './view-once-security.js'; import { callHistoryCapabilities, callHistoryRequestOk, callHistoryResponseOk, type CallHistoryContract } from './call-history-security.js'; import { appLockCapabilities, appLockRequestOk, appLockResponseOk, type AppLockContract } from './app-lock-security.js'; import { notificationCapabilities, notificationRequestOk, notificationResponseOk, type NotificationsContract } from './notification-security.js'; import { backgroundCapabilities, backgroundRequestOk, backgroundResponseOk, type BackgroundContract } from './background-security.js'; import { muteCapabilities, muteRequestOk, muteResponseOk, type MuteContract } from './chat-mute-security.js'; // MSGR-16.7: chats.mute / setMute + the chats.list `notify` word (chat-mute-security.ts); MSGR-16.8: background.status / set (background-security.ts); MSGR-16.6: notifications.status / set (notification-security.ts); MSGR-16.2: lock.* (app-lock-security.ts); MSGR-15.15: callHistory.status / callHistory.row
import { callCapabilities, callRequestOk, callResponseOk, trustedCallOnly, type CallContract } from './call-security.js'; import { boundedProfileEdit, boundedProfileView, profileEditStates, profileMemberLimit } from './profile-security.js'; // MSGR-15.9: call.*
import { storiesRequestOk, storiesResponseOk, storyCapabilities, storyViewerCapabilities, storyViewerRequestOk, storyViewerResponseOk, type StoriesContract, type StoryViewerContract } from './stories-security.js'; import { timeGapsResponseOk } from './time-gaps.js'; import { callCapabilities as callDeviceCapabilities, callsRequestOk, callsResponseOk, type CallsContract } from './call-devices-security.js'; import { screenshotCapabilities, screenshotsRequestOk, screenshotsResponseOk, type ScreenshotsContract } from './screenshot-security.js'; // MSGR-33.11: screenshots.status / set; MSGR-34.3: messages.list gapAbove / dayLabel re-derived; MSGR-15.14: the calls.* channels

export function windowPreferences() {
  return { sandbox: true, contextIsolation: true, nodeIntegration: false,
    webSecurity: true, allowRunningInsecureContent: false, webviewTag: false } as const;
}
export function mayNavigate(target: string, entrypoint: string): boolean {
  return target === entrypoint;
}
/**
 * Web request filter: only devtools: and file: loads INSIDE the bundled renderer directory are admitted;
 * everything else (network, other files, traversal, encoded separators, a host-bearing file URL) is cancelled.
 * `rendererRoot` is the renderer directory's file: URL with a trailing slash. File-read denial is enforced
 * here in the main process, not only by the renderer CSP.
 */
export function mayRequest(url: string, rendererRoot: string): boolean {
  if (url.startsWith('devtools:')) return true;
  if (!rendererRoot.startsWith('file:///') || !rendererRoot.endsWith('/') || /[\\]|%2f|%5c/i.test(url)) return false;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  return parsed.protocol === 'file:' && parsed.host === '' && parsed.href.startsWith(rendererRoot);
}
/** Every renderer window.open is denied. */
export function windowOpenAction() { return { action: 'deny' } as const; }
/** Every permission request and permission check is refused. */
export function permissionDecision(): false { return false; }
/** The private audio process can load exactly its page and script, never another bundled file or a media URL. */
export function mayVoiceMediaRequest(url: string, entry: string): boolean {
  return entry.startsWith('file:///') && entry.endsWith('/voice-media.html') && (url === entry || url === new URL('./voice-media.js', entry).href);
}

/** Shared listing cap; kept here so response validation and sync-boundary need no runtime cycle. */
export const maxListedConversations = 500;
type FieldType = 'string' | 'number' | 'boolean' | 'conversationRows' | 'recordDevices' | 'memberRows' | 'addRows' | 'mediaBytes';
type FieldSpec = Readonly<Record<string, FieldType>>;
type SyncConversationRow = Readonly<{ title: string; kind: 'direct' | 'group' | 'noteToSelf'; onTop: boolean }>;
/**
 * The reviewed renderer capabilities (MSGR-12.1-DESKTOP): the ONLY privileged requests the sandboxed
 * renderer can make, via the frozen `window.msgr.invoke` bridge in src/preload/preload.cjs. Each entry lists
 * the exact request and response fields with their types. No field may carry protocol key material, and no
 * registration or recovery-key capability may ever be added (the phone owns both). Adding a capability is a
 * security review: update this registry, the preload channel list, the serving boundary, the handler table main.ts
 * composes and their tests together. boundary.status is served by native-boundary.ts; update.status and
 * update.install (MSGR-16.17-DESKTOP) by update-boundary.ts, which never touches the key-adjacent native seam.
 * The diagnostics.* channels (MSGR-16.15-DESKTOP, served by diagnostics.ts) read and set the crash-collection
 * consent only; they carry no report, log or upload surface. link.status and link.newCode (MSGR-12.6-DESKTOP) are
 * served by link-boundary.ts: they take no input and return only a state, a reason code and the public QR matrix;
 * no secret, credential or key ever crosses them, and the renderer never types one. settings.devices and unlink.confirm
 * (MSGR-12.9-DESKTOP) are served by unlink-boundary.ts: a read-only view of THIS computer's link (no channel can mint
 * a link code or link another device) and the confirmed "Unlink this computer"; neither takes input or returns an id,
 * credential or key. idle.status (MSGR-12.10-DESKTOP) is served by idle-boundary.ts: a read-only idle-expiry view (a
 * state and whole days left before the 45-day relay unlink) that takes no input and returns no timestamp, id or key.
 * delivery.status (MSGR-12.12-DESKTOP) is served by delivery-boundary.ts: a read-only view of the delivery connection
 * state and how many queued sends are pending or parked; it takes no input and returns no message, recipient, guid,
 * credential or key. sync.status and sync.conversation (MSGR-12.7-DESKTOP) are served by sync-boundary.ts: a read-only
 * view of the phone-synced initial state (a state, counts, two privacy switches and, MSGR-11.69-DESKTOP, a `revision` of
 * the listed rows' titles, pin state and order; one listed conversation's title,
 * kind and pinned-to-top flag `onTop` by index). sync.conversations (MSGR-11.126-DESKTOP) returns those same fields
 * as at most 500 ordered rows from one freshly validated view; these channels never return an aci, number hash, profile key, group key,
 * credential or key. chats.status, chats.list, chats.contact and chats.start (MSGR-13.2-DESKTOP) are served by
 * chats-boundary.ts: the chat list rows (title, kind, onTop, time label, unread count, mention flag, draft preview and an
 * opaque ref; MSGR-22.5-DESKTOP the required boolean composing = the peer is typing; MSGR-22.3-DESKTOP the required string composingPhrase = a group row's typing copy, else ''; MSGR-30.3-DESKTOP the required boolean verified, also on a picker contact = a direct contact's safety number is marked verified, never a group or Note to Self), the New message picker's contacts by display name and an opaque per-launch ref only, and the one write,
 * starting the picked contact's conversation (existing thread or exactly one new one) by that ref, locally; none sends
 * anything or returns an aci, number, hash, conversation id or key. search.run, search.result, messages.open and
 * messages.list (MSGR-13.3-DESKTOP) are served by search-boundary.ts: the on-device search over the encrypted history
 * (the query text and an optional opaque chat ref in; a count, then per result the chat title, a snippet, a time label
 * and opaque chat/message refs out) and the chat transcript a result navigates to (one row by index: opaque message
 * ref, text, time label, outgoing; messages.open also returns an opaque `revision`, MSGR-13.10-DESKTOP). All four are read-only and answered in the main process: none sends anything, and
 * none returns an aci, number, hash, conversation id, message id or key. chats.layout and chats.setLayout
 * (MSGR-13.8-DESKTOP) are served by chat-layout-boundary.ts: the multi-chat columns restored at launch (multi, the open
 * chats as the same opaque row refs chats.list gives, space-joined in column order, and the active index) and their one
 * write, which the main process re-derives against the live rows and refuses whole on any unknown or duplicate ref; neither
 * sends anything or carries an aci, number, hash, conversation id or key. chats.folders, chats.folder, chats.folderCreate,
 * chats.folderRename, chats.folderReorder, chats.folderDelete and chats.folderMove (MSGR-13.4-DESKTOP) are served by
 * chat-folders-boundary.ts: the folder tabs (fixed All first, the user folders in order, fixed Unread last) by index as an
 * opaque per-launch folder ref (never the synced folder id), a kind, a name, a chat count and the space-joined row refs each
 * shows; and the five writes (create, rename, reorder, delete, move a row into a folder or out of all), which the main
 * process re-derives against the live folders and rows and refuses whole on any unknown, fixed or duplicated ref or a name
 * or count outside the folderSync codec's limits. Each write applies locally, then leaves only as one sealed account-state
 * folderSync to this account's other devices (MSGR-12.11-DESKTOP); none carries an aci, groupId, number, hash,
 * conversation id or key. chats.folderUndo (MSGR-13.5-DESKTOP, the same boundary, kept beside them) takes nothing and answers a
 * done flag: it restores the folder the latest chats.folderDelete removed only while that delete is within five seconds on the
 * main process's clock; the deleted folder is held in main-process memory, so no ref, name or id crosses for it. chats.requests, chats.request and chats.accept (MSGR-13.6-DESKTOP) are served by
 * chat-requests-boundary.ts: the separate message-requests list (count + revision, then one request by index as its opaque
 * row ref, title, kind and whether Accept applies) and the one write, Accept by that ref, which the main process re-derives
 * against the requests listed now and refuses whole on a malformed ref or a group request. Accept applies locally and leaves
 * only as one sealed acceptSync to this account's other devices; nothing is sent to the requester, and none of the three
 * carries an aci, number, hash, conversation id or key. messages.send, drafts.get and drafts.set (MSGR-14.1-DESKTOP) are
 * served by messages-boundary.ts: the composer's send (an opaque row ref and the text in; a state and the opaque message ref
 * out) and the chat's draft read/write by the same row ref, each re-derived against the chats listed now and refused whole
 * on any doubt; the text leaves the main process only as libsignal ciphertext, and none carries an aci, conversation id or key.
 * Attachment channels stage encrypted file sends and use opaque chat and message refs. The video picker is limited
 * to videos. Playback passes only the verified video's bounded bytes after checking window protection and live history.
 * attachments.thumbnail (MSGR-14.20-DESKTOP, attachments-boundary.ts): an image message's thumbnail by its opaque message
 * ref, as a state, a size and raw RGBA bytes (standard base64) derived in the isolated media worker from the SANITIZED image
 * only; the window media protection (media-protection.ts) is consulted first, so while the window is hidden, the screen
 * locked or the computer unlinked the answer is `protected` with no pixels. Raw pixels, never a URL: the renderer paints
 * them with putImageData, so the CSP stays default-src 'none' with no img-src. No path, URL, id, key or metadata crosses.
 * attachments.image returns the live, sanitized image's bounded RGBA after the same protection checks.
 * attachments.animation (MSGR-14.12-DESKTOP, attachments-boundary.ts, kept right after attachments.image): a live GIF message's
 * inline player frames by the same opaque message ref: a state, one frame size, the frame count, the play count (0 = loop
 * forever), the space-joined per-frame delays in ms and every frame's raw RGBA concatenated (standard base64), composited and
 * box-filtered in the isolated media worker from the SANITIZED GIF only, bounded to a long edge of 160 px, at most 500 frames
 * and 16 MiB of RGBA per answer. The same window media protection, unchanged, is consulted before and after the decode
 * (`protected`, no pixels); nothing is stored and no URL, path, id, key or metadata crosses.
 * MSGR-11.130 adds requestRef (an opaque per-invocation 32-hex ref) and cancel: loads name both refs with cancel=false;
 * cancellation names only requestRef with messageRef='' and cancel=true, even while protected. Both refs empty with
 * cancel=false is the protection-only form. Duplicate live refs refuse; admission pressure / cancellation carry no frames
 * (`busy` / `cancelled`). Main admits 2 loads + 8 metadata waiters before any opening/decryption.
 * messages.openUrl (MSGR-14.15-DESKTOP) is served by links-boundary.ts: a user-activated message link, named only by the
 * transcript's opaque chat/message refs and the link's index in that message (no URL crosses IPC), is re-derived from the
 * encrypted history, checked by links.ts allowedLinkUrl() (http/https, a host, no credentials) and only then handed to the OS
 * default browser; the app window never navigates and no other scheme, file or command is reachable. It returns only
 * whether the link was opened. messages.read (MSGR-14.2-DESKTOP) is served by messages-boundary.ts: the user read the
 * ACTIVE chat, named only by its opaque chat ref, re-derived against the chats listed now and refused whole on any doubt;
 * receipts.ts records its unread incoming messages read (one own-device readSync) and only with the synced readReceipts
 * setting on, in an accepted, unblocked direct chat, sends the peer one sealed read receipt. It returns only a done flag;
 * messages.list rows also carry an outgoing message's receipt `state` (sent | delivered | read, '' for incoming).
 * typing.set and typing.status (MSGR-14.3-DESKTOP) are served by typing-boundary.ts: the
 * composer's typing state by the chat list's opaque row ref (a boolean in; whether a signal was queued out) and whether
 * someone is typing in that chat (a flag and the one display phrase out). typing.ts alone decides whether a sealed typing
 * document leaves (the synced Typing indicators switch, online, a listed unblocked direct chat); neither carries an aci,
 * conversation id, typed text or key. MSGR-14.4-DESKTOP widens two existing channels, adding none: messages.send takes
 * `quoteRef` ('' = no quote, else the opaque message ref of a live message of the SAME listed chat, re-derived from the
 * encrypted history and refused whole on any doubt; the quoted text is taken there, never from the renderer), and
 * messages.list rows carry quoteState ('' | available | unavailable), quoteSender (the QUOTED message's sender's display
 * name), quoteText (the live original's text) and quoteRef (the original's opaque message ref, for the existing messages.open
 * focus), all resolved at read time, plus sender (the row's SENDER display name by the same attribution rule, for the
 * composer's quote chip) and quotable (false for a view-once message); never an aci, message id or key.
 * messages.edit (MSGR-14.6-DESKTOP, messages-boundary.ts): replaces the text of one of THIS account's messages, named only by
 * the chat list's opaque row ref and the transcript's opaque message ref (+ the new text); the main process re-derives the
 * target from the encrypted history (own, live, under 24 h on its own clock) and refuses the whole call on any doubt (an
 * unknown ref or another sender's message); a too-old one is the state `expired`. The edit leaves only as libsignal
 * ciphertext (the content-schema `edit` document to the peer, the published sentSync edit to this account's other devices).
 * messages.list rows also carry `editable` (own, under 24 h now) and `edited`. No aci, conversation id, message id or key.
 * safety.status, safety.verify and safety.accept (MSGR-15.2-DESKTOP, safety-boundary.ts, kept beside the attachments.* channels
 * so the newest channels stay last): a DIRECT chat's safety number by the chat list's opaque row ref (a state, the 60 digits
 * and the QR module matrix of the scannable fingerprint: both are what the screen shows, never a key), Mark as verified and
 * Accept of a changed safety number, each only for the digits shown NOW (re-derived in the main process from the pinned key /
 * the stored candidate; any other digits refuse whole). Verify leaves only as one sealed own-device verifySync; Accept re-pins
 * exactly the stored candidate and releases the messages held for that peer. No aci, identity key or conversation id crosses.
 * onboarding.status, onboarding.username, onboarding.claim and onboarding.complete (MSGR-12.13-DESKTOP, onboarding-boundary.ts):
 * where launch goes for a linked account (undecided | onboarding at the username or profile step | done), the typed nickname's
 * availability (the server picks the discriminator; the answer is a state and the full username when available), the claim of
 * exactly the username the last check reserved, and finishing onboarding once one is claimed (profile setup and find contacts
 * skipped). The username is claimed for the account this computer is ALREADY linked to: nothing registers an account, reads
 * an address book or carries an aci, number, hash, reservation token, credential or key.
 * chats.pin and chats.delete (MSGR-13.7-DESKTOP, chat-actions-boundary.ts, newest last): the chat row menu's Pin / Unpin (the row
 * ref + the wanted onTop flag; applied locally, then ONE sealed own-device convPinSync) and Delete (this device only: the row
 * ref; the local history, index, attachment records, draft and activity purged behind a local tombstone, and NOTHING sent
 * anywhere). Both re-derive the ref against the rows listed now and refuse the whole call on a malformed one; each returns a
 * done flag only. Mark as read reuses messages.read and Open in new window the chats.layout pair: no channel for either.
 * preview.generate, preview.cancel and preview.card (MSGR-14.16-DESKTOP, link-preview-boundary.ts, newest last): the composer's
 * explicit Generate preview for the draft of a listed chat (the row ref + the draft text the renderer already owns in; a state
 * and the card's plain-text title / description out), its Remove (the row ref; a done flag), and a STORED card of one live
 * message (the transcript's opaque chat / message refs in; a state, plain text and the card link's index in that message
 * out, for the existing messages.openUrl). The page is fetched by the main process only (link-preview-ports.ts: https, every
 * hop's resolved address validated first) and read as text in the isolated media worker; no URL, host, page byte, image or
 * key crosses IPC, and the renderer keeps connect-src 'none'.
 * messages.react (MSGR-14.5-DESKTOP, reactions-boundary.ts, newest last): this account's reaction to one LIVE message, named only
 * by the chat list's opaque row ref and the transcript's opaque message ref (+ the emoji, one emoji grapheme, and whether it is a
 * removal); the main process re-derives both from the chats listed now and the encrypted history and refuses the whole call on
 * any doubt (a pending request is never a listed row; a deleted or disappeared message is gone). It applies locally first,
 * then leaves only as libsignal ciphertext (the content-schema `reaction` to the peer, the published sentSync reaction to this
 * account's other devices). A flag and a state out. messages.list rows also carry `reactions` (emoji, count and whether this
 * account reacted, per emoji; never who) and `reactable`. No aci, conversation id, message id or key crosses.
 * messages.pin and messages.pins (MSGR-14.8-DESKTOP, pins-boundary.ts, newest last): pin / unpin one LIVE message by the same
 * two opaque refs (+ the on and replace flags; replace only after the user's explicit confirm; no field is named for a PIN), re-derived in the main process and
 * refused whole on any doubt; a flag and a state (incl. `limit` at three pins) out. The pinned banner of a listed chat by its
 * row ref + an index: a count (<= 3), a revision, and one pinned message's opaque ref, text and time label. The pin leaves only
 * as libsignal ciphertext (the content-schema `pin` 1:1, the published sentSync pin to this account's devices). No aci,
 * conversation id, message id or key crosses.
 * chats.timer, chats.setTimer and settings.setDefaultTimer (MSGR-14.9-DESKTOP, disappearing-boundary.ts, newest last): a listed
 * chat's disappearing-message timer by the chat list's opaque row ref (seconds, the board's label, whether it can be changed
 * here, the account default), its change to one of the phone's presets (applied locally with one timer-change system row,
 * then ONE sealed own-device sentSync timerUpdate) and the default for new chats (ONE sealed own-device privacySync); every
 * ref is re-derived against the rows listed now and the whole call refused on any doubt. messages.list rows gain the `kind`
 * value `system` for a timer-change row. No aci, conversation id or key crosses. MSGR-11.109-DESKTOP: chats.timer also answers
 * disappearing.ts's presets and their labels, and the two setters the exact sentence to announce, so the renderer holds no copy.
 * screenshots.status and screenshots.set (MSGR-33.11-DESKTOP, screenshot-security.ts / screenshot-boundary.ts, newest last): a chat's
 * "Require screenshot blocking" switch, its lock card and the peer's lock banner, by the chat list's opaque row ref only (shapes, bounds
 * and every word of copy in screenshot-security.ts; a group toggle re-checks the admin role in the main process). chats.list rows gain
 * the REQUIRED boolean `locked` (edited in place: this file sits just under the size gate), digested into the chats.status revision.
 * chats.report (MSGR-15.8-DESKTOP, chat-report-boundary.ts, newest last): Report on a direct message request, by the requests
 * list's opaque row ref only, sent only after the renderer's own confirm; re-derived against the requests listed now and the
 * whole call refused on any doubt. Applied locally (an on-device report record, this computer's copy of the request's messages
 * purged, the sender blocked), then ONE sealed own-device blockSync (the published MSGR-7.5-IOS kind, unchanged); nothing is
 * sent to the requester and no history is uploaded. A done flag out; no aci, conversation id or key crosses.
 * messages.delete (MSGR-14.7-DESKTOP, message-delete-boundary.ts, newest last): Delete for me of one live message, named only by
 * the chat list's opaque row ref and the transcript's opaque message ref; both are re-derived in the main process from the
 * chats listed now and the encrypted history, and any doubt refuses the whole call. The message is removed here (history,
 * index, attachment records, unread) and leaves only as ONE sealed deleteSync to this account's other devices (the published
 * account-state kind); nothing is sent to the peer. It returns a deleted flag and a state word only; no aci, id or key.
 * username.status, username.check, username.change, username.copyLink and username.resetLink (MSGR-16.4-DESKTOP,
 * username-boundary.ts, newest last): Settings > Username. The account's username (nickname + the read-only .NN suffix), the
 * current opaque MSGR-2.4 link and its QR matrix (both what the screen shows and shares); a nickname's availability (the server
 * reserves the discriminator), the change of exactly the newest reservation (then ONE sealed own-device usernameSync), Copy (the
 * main process writes the stored link to the clipboard; the renderer gets a flag) and Reset (a fresh link that replaces the
 * prior one). No aci, device id, password, reservation token or credential crosses.
 * chats.blockStatus, chats.block and chats.unblock (MSGR-15.7-DESKTOP, chat-block-boundary.ts, newest last): whether a listed
 * direct chat / request is blocked, and Block / Unblock of it by its opaque row ref only (sent only after the renderer's own
 * confirm); re-derived against the chats / requests listed now, the whole call refused on any doubt. The server's block list
 * first (PUT / DELETE /v1/accounts/blocks, main process), then the local block and ONE sealed own-device blockSync (the
 * published MSGR-7.5-IOS kind, unchanged); nothing is sent to the peer. Flags and a state word out; no aci, id or key crosses.
 * about.status and about.openLink (MSGR-16.12-DESKTOP, about-boundary.ts, newest last): Settings > Help and About. The app
 * version (the main process's own, re-checked against a version grammar; nothing else), and opening one of a CLOSED set of
 * named links (`license`) in the OS default browser: the renderer names the link, the main process maps it to a fixed URL,
 * re-checks it with links.ts allowedLinkUrl() and hands it to the injected opener (one open per second). No URL, account,
 * device or key material crosses either way. Release notes stay update.status's (verified offers only).
 * backups.status (MSGR-16.9-DESKTOP, backups-boundary.ts): Settings > Secure backups, READ-ONLY. The phone-synced backup status,
 * plan and last-success time as words (ready / stale / unavailable, never a guessed success). It is the ONLY backup channel:
 * nothing creates, uploads, restores or schedules a backup or touches a recovery key. Strings only; no id, key or epoch crosses.
 * appearance.status and appearance.set (MSGR-16.5-DESKTOP, appearance-boundary.ts): this computer's System /
 * Light / Dark choice as ONE sealed device-store record; the mode word re-derived against the closed set. Never synced.
 * voice.play / voice.pause / voice.setSpeed / voice.stop / voice.status (MSGR-14.24-DESKTOP, voice-boundary.ts):
 * received-note controls by opaque chat/message refs, rates 1/1.5/2 and a bounded revision wait. Responses are bounded
 * state, current opaque ref, position/duration in milliseconds, rate and revision. No compressed audio or PCM crosses
 * this public registry. The private decoder/output port is bound to its own sandboxed host, without this preload.
 * stories.status, stories.list and stories.setEnabled (MSGR-23.4-DESKTOP, stories-boundary.ts, newest last): the Stories rail
 * entry's switch state and change revision, one list row by index (name, meta line, New / Viewed, an opaque per-launch ref) and
 * the local Settings > Privacy Stories switch (off deletes every stored story); MSGR-23.20-DESKTOP stories.post posts one text story
 * to My story (stories-security.ts bounds it). No aci, group id or key crosses; only stories.post carries the story's own text in.
 * privacy.status and privacy.set (MSGR-16.1-DESKTOP, privacy-boundary.ts, newest last): the Privacy screen's four effective
 * settings (read receipts, typing indicators, who can see / find this account by number; fail closed while not synced) and
 * one change by setting name + value from closed lists, applied locally first, then ONE sealed own-device privacySync /
 * numberPrivacySync. No aci, number, hash or key crosses.
 * notify.next (MSGR-19.6-DESKTOP, notify-boundary.ts): READ-ONLY toward the store; takes the oldest in-window reaction
 * notification (title, body and the chat's opaque row ref) composed while the window was focused. No aci, id or emoji crosses.
 * profiles.editView, profiles.pickPicture and profiles.editSave (MSGR-15.1-DESKTOP, profile-edit-boundary.ts): this account's
 * own name / about prefill and picture state, the main-process OS picker (checked and stripped in the isolated media worker)
 * and the publish of name / about / picture through the shared profile codec (PUT /v1/profile + the presigned avatar PUT,
 * main process only). State words and the prefill text out; no key, ciphertext, aci, path, URL, avatarKey or byte crosses.
 * groups.create / groups.info / groups.pickPicture / groups.edit (MSGR-15.3-DESKTOP; groups.avatar, MSGR-6.15-DESKTOP; groups-boundary.ts, shapes in groups-security.ts):
 * create a group of picker contacts by opaque refs, a group chat's details and an edit of its name / about / picture. No aci, groupId or key.
 * call.status / call.place / call.accept / call.end / call.mute / call.peer (MSGR-15.9-DESKTOP, call-boundary.ts, shapes in call-security.ts):
 * place a voice call to a listed direct chat by its opaque row ref, answer / end / mute the one current call, its state words,
 * and its peer as the profiles.view shape. No aci, call id, SDP, ICE candidate, TURN credential or key. place / accept need trustedCall.
 * nicknames.status / nicknames.set (MSGR-18.6-DESKTOP, nickname-boundary.ts, shapes in nickname-security.ts): a direct contact's private nickname.
 */
const consentResponse = Object.freeze({ schemaVersion: 'number', optIn: 'boolean', collectingThisSession: 'boolean' }) as FieldSpec;
const linkResponse = Object.freeze({ schemaVersion: 'number', state: 'string', reason: 'string', qr: 'string' }) as FieldSpec;
const folderDone = Object.freeze({ schemaVersion: 'number', done: 'boolean' }) as FieldSpec;
const attachmentSent = Object.freeze({ schemaVersion: 'number', sent: 'boolean', state: 'string', messageRef: 'string' }) as FieldSpec;
const voiceView = Object.freeze({ schemaVersion: 'number', state: 'string', messageRef: 'string', position: 'number', duration: 'number', rate: 'number', revision: 'number' }) as FieldSpec;
const recordView = Object.freeze({ schemaVersion: 'number', state: 'string', elapsed: 'number', devices: 'number', device: 'number', limit: 'boolean', revision: 'number' }) as FieldSpec;
const recordDevice = Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', label: 'string', selected: 'boolean' }) as FieldSpec;
const imagePixels = Object.freeze({ schemaVersion: 'number', state: 'string', width: 'number', height: 'number', rgba: 'string' }) as FieldSpec;
const usernameAnswer = Object.freeze({ schemaVersion: 'number', state: 'string', username: 'string' }) as FieldSpec;
const blockAnswer = Object.freeze({ schemaVersion: 'number', done: 'boolean', state: 'string' }) as FieldSpec;
/** MSGR-11.109-DESKTOP: a timer set's answer carries the sentence disappearing.ts owns ('' when not done). */
const timerSet = Object.freeze({ schemaVersion: 'number', done: 'boolean', announcement: 'string' }) as FieldSpec;
export const capabilities = Object.freeze({
  'boundary.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', boundary: 'string' }) as FieldSpec }),
  'diagnostics.consent': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: consentResponse }),
  'diagnostics.setConsent': Object.freeze({ request: Object.freeze({ optIn: 'boolean' }) as FieldSpec, response: consentResponse }),
  'update.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', reason: 'string', offeredVersion: 'string', notes: 'string' }) as FieldSpec }),
  'update.install': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  'link.status': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: linkResponse }),
  'link.newCode': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: linkResponse }),
  'settings.devices': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', deviceName: 'string', remoteRevocationPending: 'boolean' }) as FieldSpec }),
  'unlink.confirm': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  'idle.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', daysLeft: 'number' }) as FieldSpec }),
  'delivery.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', pending: 'number', parked: 'number' }) as FieldSpec }),
  'sync.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', contacts: 'number', groups: 'number', conversations: 'number',
      requests: 'number', readReceipts: 'boolean', linkPreviews: 'boolean', revision: 'number' }) as FieldSpec }),
  'sync.conversation': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', title: 'string', kind: 'string', onTop: 'boolean' }) as FieldSpec }),
  'sync.conversations': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', rows: 'conversationRows' }) as FieldSpec }),
  'chats.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', linked: 'boolean', rows: 'number', requests: 'number', contacts: 'number', revision: 'number' }) as FieldSpec }),
  'chats.list': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', title: 'string', kind: 'string', onTop: 'boolean',
      timeLabel: 'string', unreadCount: 'number', mentioned: 'boolean', draftPreview: 'string', activity: 'number', composing: 'boolean', composingPhrase: 'string', verified: 'boolean', allowsShots: 'boolean', locked: 'boolean', notify: 'string' }) as FieldSpec }),
  'chats.contact': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', name: 'string', verified: 'boolean', allowsShots: 'boolean' }) as FieldSpec }),
  'chats.start': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', started: 'boolean', ref: 'string' }) as FieldSpec }),
  'search.run': Object.freeze({ request: Object.freeze({ text: 'string', chatRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', count: 'number' }) as FieldSpec }),
  'search.result': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', chatRef: 'string', messageRef: 'string', title: 'string', snippet: 'string',
      timeLabel: 'string' }) as FieldSpec }),
  'messages.open': Object.freeze({ request: Object.freeze({ chatRef: 'string', messageRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', count: 'number', focus: 'number', revision: 'string', sequence: 'number' }) as FieldSpec }),
  'messages.list': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', messageRef: 'string', text: 'string', timeLabel: 'string', sequence: 'number', outgoing: 'boolean',
      state: 'string', kind: 'string', fileLabel: 'string', sizeLabel: 'string', attachmentState: 'string', editable: 'boolean', edited: 'boolean',
      quoteState: 'string', quoteSender: 'string', quoteText: 'string', quoteRef: 'string', sender: 'string', quotable: 'boolean', reactions: 'string', reactable: 'boolean', gapAbove: 'string', dayLabel: 'string' }) as FieldSpec }),
  'chats.layout': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', multi: 'boolean', refs: 'string', activeIndex: 'number' }) as FieldSpec }),
  'chats.setLayout': Object.freeze({ request: Object.freeze({ multi: 'boolean', activeIndex: 'number', refs: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', saved: 'boolean' }) as FieldSpec }),
  'chats.folders': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', linked: 'boolean', tabs: 'number', revision: 'number' }) as FieldSpec }),
  'chats.folder': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', kind: 'string', name: 'string', chats: 'number', rows: 'string' }) as FieldSpec }),
  'chats.folderCreate': Object.freeze({ request: Object.freeze({ name: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', done: 'boolean', ref: 'string' }) as FieldSpec }),
  'chats.folderRename': Object.freeze({ request: Object.freeze({ ref: 'string', name: 'string' }) as FieldSpec, response: folderDone }),
  'chats.folderReorder': Object.freeze({ request: Object.freeze({ refs: 'string' }) as FieldSpec, response: folderDone }),
  'chats.folderDelete': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'chats.folderMove': Object.freeze({ request: Object.freeze({ rowRef: 'string', folderRef: 'string' }) as FieldSpec, response: folderDone }),
  'chats.folderUndo': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: folderDone }),
  'chats.requests': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', linked: 'boolean', count: 'number', revision: 'number' }) as FieldSpec }),
  'chats.request': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', title: 'string', kind: 'string', acceptable: 'boolean' }) as FieldSpec }),
  'chats.accept': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'messages.send': Object.freeze({ request: Object.freeze({ ref: 'string', text: 'string', quoteRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', sent: 'boolean', state: 'string', messageRef: 'string' }) as FieldSpec }),
  'drafts.get': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', text: 'string' }) as FieldSpec }),
  'drafts.set': Object.freeze({ request: Object.freeze({ ref: 'string', text: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', saved: 'boolean' }) as FieldSpec }),
  'attachments.begin': Object.freeze({ request: Object.freeze({ name: 'string', type: 'string', size: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', ref: 'string' }) as FieldSpec }),
  'attachments.append': Object.freeze({ request: Object.freeze({ ref: 'string', bytes: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', ok: 'boolean' }) as FieldSpec }),
  'attachments.send': Object.freeze({ request: Object.freeze({ ref: 'string', chatRef: 'string', caption: 'string' }) as FieldSpec, response: attachmentSent }),
  'attachments.pick': Object.freeze({ request: Object.freeze({ chatRef: 'string', caption: 'string' }) as FieldSpec, response: attachmentSent }),
  'attachments.pickVideo': Object.freeze({ request: Object.freeze({ chatRef: 'string' }) as FieldSpec, response: attachmentSent }),
  'attachments.video': Object.freeze({ request: Object.freeze({ messageRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', mime: 'string', bytes: 'mediaBytes' }) as FieldSpec }),
  'attachments.save': Object.freeze({ request: Object.freeze({ messageRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', saved: 'boolean' }) as FieldSpec }),
  'attachments.retry': Object.freeze({ request: Object.freeze({ messageRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', state: 'string' }) as FieldSpec }),
  'attachments.thumbnail': Object.freeze({ request: Object.freeze({ messageRef: 'string' }) as FieldSpec, response: imagePixels }),
  'attachments.image': Object.freeze({ request: Object.freeze({ messageRef: 'string' }) as FieldSpec, response: imagePixels }),
  'attachments.animation': Object.freeze({ request: Object.freeze({ messageRef: 'string', requestRef: 'string', cancel: 'boolean' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', width: 'number', height: 'number', frames: 'number', plays: 'number', delays: 'string',
      rgba: 'string' }) as FieldSpec }),
  'safety.status': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', digits: 'string', qr: 'string' }) as FieldSpec }),
  'safety.verify': Object.freeze({ request: Object.freeze({ ref: 'string', digits: 'string' }) as FieldSpec, response: folderDone }),
  'safety.accept': Object.freeze({ request: Object.freeze({ ref: 'string', digits: 'string' }) as FieldSpec, response: folderDone }),
  'messages.openUrl': Object.freeze({ request: Object.freeze({ chatRef: 'string', messageRef: 'string', index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', opened: 'boolean' }) as FieldSpec }),
  'messages.read': Object.freeze({ request: Object.freeze({ chatRef: 'string' }) as FieldSpec, response: folderDone }),
  'typing.set': Object.freeze({ request: Object.freeze({ ref: 'string', active: 'boolean' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', signalled: 'boolean' }) as FieldSpec }),
  'typing.status': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', active: 'boolean', phrase: 'string' }) as FieldSpec }),
  'messages.edit': Object.freeze({ request: Object.freeze({ ref: 'string', messageRef: 'string', text: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', edited: 'boolean', state: 'string' }) as FieldSpec }),
  'onboarding.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', step: 'string' }) as FieldSpec }),
  'onboarding.username': Object.freeze({ request: Object.freeze({ nickname: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', username: 'string' }) as FieldSpec }),
  'onboarding.claim': Object.freeze({ request: Object.freeze({ username: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  'onboarding.complete': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: folderDone }),
  'chats.pin': Object.freeze({ request: Object.freeze({ ref: 'string', onTop: 'boolean' }) as FieldSpec, response: folderDone }),
  'chats.delete': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'chats.disbandAllowed': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'chats.disband': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'preview.generate': Object.freeze({ request: Object.freeze({ ref: 'string', text: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', title: 'string', description: 'string' }) as FieldSpec }),
  'preview.cancel': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'preview.card': Object.freeze({ request: Object.freeze({ chatRef: 'string', messageRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', title: 'string', description: 'string', index: 'number' }) as FieldSpec }),
  'messages.react': Object.freeze({ request: Object.freeze({ ref: 'string', messageRef: 'string', emoji: 'string', remove: 'boolean' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', reacted: 'boolean', state: 'string' }) as FieldSpec }),
  'messages.pin': Object.freeze({ request: Object.freeze({ ref: 'string', messageRef: 'string', on: 'boolean', replace: 'boolean' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', applied: 'boolean', state: 'string' }) as FieldSpec }),
  'messages.pins': Object.freeze({ request: Object.freeze({ ref: 'string', index: 'number' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', count: 'number', revision: 'string', found: 'boolean', messageRef: 'string', text: 'string', timeLabel: 'string' }) as FieldSpec }),
  'chats.timer': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', seconds: 'number', label: 'string', settable: 'boolean', defaultSeconds: 'number',
      presets: 'string', presetLabels: 'string' }) as FieldSpec }),
  'chats.setTimer': Object.freeze({ request: Object.freeze({ ref: 'string', seconds: 'number' }) as FieldSpec, response: timerSet }),
  'settings.setDefaultTimer': Object.freeze({ request: Object.freeze({ seconds: 'number' }) as FieldSpec, response: timerSet }),
  'chats.report': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: folderDone }),
  'messages.delete': Object.freeze({ request: Object.freeze({ ref: 'string', messageRef: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', deleted: 'boolean', state: 'string' }) as FieldSpec }),
  'username.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', nickname: 'string', suffix: 'string', link: 'string', qr: 'string' }) as FieldSpec }),
  'username.check': Object.freeze({ request: Object.freeze({ nickname: 'string' }) as FieldSpec, response: usernameAnswer }),
  'username.change': Object.freeze({ request: Object.freeze({ username: 'string' }) as FieldSpec, response: usernameAnswer }),
  'username.copyLink': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', copied: 'boolean' }) as FieldSpec }),
  'username.resetLink': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  'chats.blockStatus': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', known: 'boolean', blocked: 'boolean' }) as FieldSpec }),
  'chats.block': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: blockAnswer }),
  'chats.unblock': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: blockAnswer }),
  'about.status': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', version: 'string' }) as FieldSpec }),
  'about.openLink': Object.freeze({ request: Object.freeze({ link: 'string' }) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', opened: 'boolean' }) as FieldSpec }),
  'backups.status': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', state: 'string', backup: 'string',
    status: 'string', plan: 'string', lastBackup: 'string', note: 'string' }) as FieldSpec }),
  'appearance.status': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', mode: 'string' }) as FieldSpec }),
  'appearance.set': Object.freeze({ request: Object.freeze({ mode: 'string' }) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', saved: 'boolean' }) as FieldSpec }),
  'voice.play': Object.freeze({ request: Object.freeze({ chatRef: 'string', messageRef: 'string' }) as FieldSpec, response: voiceView }),
  'voice.pause': Object.freeze({ request: Object.freeze({ messageRef: 'string' }) as FieldSpec, response: voiceView }),
  'voice.setSpeed': Object.freeze({ request: Object.freeze({ messageRef: 'string', rate: 'number' }) as FieldSpec, response: voiceView }),
  'voice.stop': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: voiceView }),
  'voice.status': Object.freeze({ request: Object.freeze({ revision: 'number' }) as FieldSpec, response: voiceView }),
  'voice.recordStatus': Object.freeze({ request: Object.freeze({ revision: 'number' }) as FieldSpec, response: recordView }),
  'voice.recordList': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ ...recordView, refreshed: 'boolean', entries: 'recordDevices' }) as FieldSpec }),
  'voice.recordDevice': Object.freeze({ request: Object.freeze({ index: 'number' }) as FieldSpec, response: recordDevice }),
  'voice.recordChoose': Object.freeze({ request: Object.freeze({ ref: 'string' }) as FieldSpec, response: recordView }),
  'voice.recordStart': Object.freeze({ request: Object.freeze({ chatRef: 'string' }) as FieldSpec, response: recordView }),
  'voice.recordStop': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: recordView }),
  'voice.recordCancel': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: recordView }),
  'voice.recordSend': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: recordView }),
  ...storyCapabilities, // MSGR-23.4-DESKTOP's three + MSGR-23.20-DESKTOP stories.post (shapes in stories-security.ts), at their registry position
  'privacy.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', synced: 'boolean', readReceipts: 'boolean', indicators: 'boolean', numberVisibility: 'string',
      findByNumber: 'string' }) as FieldSpec }),
  'privacy.set': Object.freeze({ request: Object.freeze({ setting: 'string', value: 'string' }) as FieldSpec, response: folderDone }),
  'notify.next': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', found: 'boolean', ref: 'string', title: 'string', body: 'string' }) as FieldSpec }),
  'profiles.view': Object.freeze({ request: Object.freeze({ ref: 'string', index: 'number' }) as FieldSpec,
    response: Object.freeze({ ...imagePixels, found: 'boolean', name: 'string', about: 'string', members: 'number', sharedName: 'string', username: 'string', allowsShots: 'boolean', revision: 'number' }) as FieldSpec }),
  'profiles.editView': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', name: 'string', about: 'string', picture: 'string' }) as FieldSpec }),
  'profiles.editSave': Object.freeze({ request: Object.freeze({ name: 'string', about: 'string', picture: 'string' }) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  'profiles.pickPicture': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  ...groupCapabilities, ...callCapabilities, ...callDeviceCapabilities, ...screenshotCapabilities, ...nicknameCapabilities, ...storyViewerCapabilities, ...callHistoryCapabilities, ...viewOnceCapabilities, ...appLockCapabilities, ...notificationCapabilities, ...backgroundCapabilities, ...muteCapabilities, // MSGR-16.7-DESKTOP: chats.mute / chats.setMute (chat-mute-security.ts); MSGR-16.8-DESKTOP: background.status / set (background-security.ts); MSGR-16.6-DESKTOP: notifications.status / set (notification-security.ts); MSGR-16.2-DESKTOP: lock.status / now / unlock / set (app-lock-security.ts); MSGR-14.14-DESKTOP: viewOnce.status / open (view-once-security.ts); MSGR-15.15-DESKTOP: callHistory.status / callHistory.row (call-history-security.ts); MSGR-15.9-DESKTOP: call.* (call-security.ts); MSGR-15.14-DESKTOP: calls.devices / device / allow / choose (call-devices-security.ts); MSGR-18.6-DESKTOP: nicknames.status / set (nickname-security.ts); MSGR-23.13-DESKTOP: the story viewer (stories-security.ts)
});
export type Capability = keyof typeof capabilities;
type ConsentState = { schemaVersion: number; optIn: boolean; collectingThisSession: boolean };
type LinkView = { schemaVersion: number; state: string; reason: string; qr: string };
type FolderDone = { schemaVersion: number; done: boolean };
type TimerSet = { schemaVersion: number; done: boolean; announcement: string };
type AttachmentSent = { schemaVersion: number; sent: boolean; state: string; messageRef: string };
type ImagePixels = { schemaVersion: number; state: string; width: number; height: number; rgba: string };
type VoiceView = { schemaVersion: number; state: string; messageRef: string; position: number; duration: number; rate: number; revision: number };
export interface CapabilityContract extends GroupsContract, StoriesContract, CallContract, CallsContract, ScreenshotsContract, NicknamesContract, StoryViewerContract, CallHistoryContract, ViewOnceContract, AppLockContract, NotificationsContract, BackgroundContract, MuteContract {
  'boundary.status': { request: Record<string, never>; response: { schemaVersion: number; boundary: string } };
  'diagnostics.consent': { request: Record<string, never>; response: ConsentState };
  'diagnostics.setConsent': { request: { optIn: boolean }; response: ConsentState };
  'update.status': { request: Record<string, never>;
    response: { schemaVersion: number; state: string; reason: string; offeredVersion: string; notes: string } };
  'update.install': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'link.status': { request: Record<string, never>; response: LinkView };
  'link.newCode': { request: Record<string, never>; response: LinkView };
  'settings.devices': { request: Record<string, never>;
    response: { schemaVersion: number; state: string; deviceName: string; remoteRevocationPending: boolean } };
  'unlink.confirm': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'idle.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; daysLeft: number } };
  'delivery.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; pending: number; parked: number } };
  'sync.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; contacts: number; groups: number;
    conversations: number; requests: number; readReceipts: boolean; linkPreviews: boolean; revision: number } };
  'sync.conversation': { request: { index: number }; response: { schemaVersion: number; found: boolean; title: string; kind: string; onTop: boolean } };
  'sync.conversations': { request: Record<string, never>; response: { schemaVersion: 1; rows: readonly SyncConversationRow[] } };
  'chats.status': { request: Record<string, never>; response: { schemaVersion: number; linked: boolean; rows: number; requests: number; contacts: number;
    revision: number } };
  'chats.list': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; title: string; kind: string; onTop: boolean;
    timeLabel: string; unreadCount: number; mentioned: boolean; draftPreview: string; activity: number; composing: boolean; composingPhrase: string; verified: boolean; allowsShots: boolean; locked: boolean; notify: string } };
  'chats.contact': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; name: string; verified: boolean; allowsShots: boolean } };
  'chats.start': { request: { ref: string }; response: { schemaVersion: number; started: boolean; ref: string } };
  'search.run': { request: { text: string; chatRef: string }; response: { schemaVersion: number; count: number } };
  'search.result': { request: { index: number }; response: { schemaVersion: number; found: boolean; chatRef: string; messageRef: string; title: string;
    snippet: string; timeLabel: string } };
  'messages.open': { request: { chatRef: string; messageRef: string }; response: { schemaVersion: number; found: boolean; count: number; focus: number;
    revision: string; sequence: number } };
  'messages.list': { request: { index: number }; response: { schemaVersion: number; found: boolean; messageRef: string; text: string; timeLabel: string; sequence: number;
    outgoing: boolean; state: string; kind: string; fileLabel: string; sizeLabel: string; attachmentState: string; editable: boolean; edited: boolean;
    quoteState: string; quoteSender: string; quoteText: string; quoteRef: string; sender: string; quotable: boolean; reactions: string; reactable: boolean; gapAbove: string; dayLabel: string } };
  'chats.layout': { request: Record<string, never>; response: { schemaVersion: number; multi: boolean; refs: string; activeIndex: number } };
  'chats.setLayout': { request: { multi: boolean; activeIndex: number; refs: string }; response: { schemaVersion: number; saved: boolean } };
  'chats.folders': { request: Record<string, never>; response: { schemaVersion: number; linked: boolean; tabs: number; revision: number } };
  'chats.folder': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; kind: string; name: string; chats: number;
    rows: string } };
  'chats.folderCreate': { request: { name: string }; response: { schemaVersion: number; done: boolean; ref: string } };
  'chats.folderRename': { request: { ref: string; name: string }; response: FolderDone };
  'chats.folderReorder': { request: { refs: string }; response: FolderDone };
  'chats.folderDelete': { request: { ref: string }; response: FolderDone };
  'chats.folderMove': { request: { rowRef: string; folderRef: string }; response: FolderDone };
  'chats.folderUndo': { request: Record<string, never>; response: FolderDone };
  'chats.requests': { request: Record<string, never>; response: { schemaVersion: number; linked: boolean; count: number; revision: number } };
  'chats.request': { request: { index: number }; response: { schemaVersion: number; found: boolean; ref: string; title: string; kind: string;
    acceptable: boolean } };
  'chats.accept': { request: { ref: string }; response: FolderDone };
  'messages.send': { request: { ref: string; text: string; quoteRef: string }; response: { schemaVersion: number; sent: boolean; state: string; messageRef: string } };
  'drafts.get': { request: { ref: string }; response: { schemaVersion: number; found: boolean; text: string } };
  'drafts.set': { request: { ref: string; text: string }; response: { schemaVersion: number; saved: boolean } };
  'attachments.begin': { request: { name: string; type: string; size: number }; response: { schemaVersion: number; state: string; ref: string } };
  'attachments.append': { request: { ref: string; bytes: string }; response: { schemaVersion: number; ok: boolean } };
  'attachments.send': { request: { ref: string; chatRef: string; caption: string }; response: AttachmentSent };
  'attachments.pick': { request: { chatRef: string; caption: string }; response: AttachmentSent };
  'attachments.pickVideo': { request: { chatRef: string }; response: AttachmentSent };
  'attachments.video': { request: { messageRef: string }; response: { schemaVersion: number; state: string; mime: string; bytes: Uint8Array } };
  'attachments.save': { request: { messageRef: string }; response: { schemaVersion: number; saved: boolean } };
  'attachments.retry': { request: { messageRef: string }; response: { schemaVersion: number; found: boolean; state: string } };
  'attachments.thumbnail': { request: { messageRef: string }; response: ImagePixels };
  'profiles.view': { request: { ref: string; index: number };
    response: ImagePixels & { found: boolean; name: string; about: string; members: number; sharedName: string; username: string; allowsShots: boolean; revision: number } };
  'attachments.image': { request: { messageRef: string }; response: ImagePixels };
  'attachments.animation': { request: { messageRef: string; requestRef: string; cancel: boolean }; response: { schemaVersion: number; state: string; width: number; height: number; frames: number;
    plays: number; delays: string; rgba: string } };
  'safety.status': { request: { ref: string }; response: { schemaVersion: number; state: string; digits: string; qr: string } };
  'safety.verify': { request: { ref: string; digits: string }; response: FolderDone };
  'safety.accept': { request: { ref: string; digits: string }; response: FolderDone };
  'messages.openUrl': { request: { chatRef: string; messageRef: string; index: number }; response: { schemaVersion: number; opened: boolean } };
  'messages.read': { request: { chatRef: string }; response: FolderDone };
  'typing.set': { request: { ref: string; active: boolean }; response: { schemaVersion: number; signalled: boolean } };
  'typing.status': { request: { ref: string }; response: { schemaVersion: number; active: boolean; phrase: string } };
  'messages.edit': { request: { ref: string; messageRef: string; text: string }; response: { schemaVersion: number; edited: boolean; state: string } };
  'onboarding.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; step: string } };
  'onboarding.username': { request: { nickname: string }; response: { schemaVersion: number; state: string; username: string } };
  'onboarding.claim': { request: { username: string }; response: { schemaVersion: number; state: string } };
  'onboarding.complete': { request: Record<string, never>; response: FolderDone };
  'chats.pin': { request: { ref: string; onTop: boolean }; response: FolderDone };
  'chats.delete': { request: { ref: string }; response: FolderDone };
  'chats.disbandAllowed': { request: { ref: string }; response: FolderDone };
  'chats.disband': { request: { ref: string }; response: FolderDone };
  'preview.generate': { request: { ref: string; text: string }; response: { schemaVersion: number; state: string; title: string; description: string } };
  'preview.cancel': { request: { ref: string }; response: FolderDone };
  'preview.card': { request: { chatRef: string; messageRef: string }; response: { schemaVersion: number; state: string; title: string; description: string;
    index: number } };
  'messages.react': { request: { ref: string; messageRef: string; emoji: string; remove: boolean }; response: { schemaVersion: number; reacted: boolean; state: string } };
  'messages.pin': { request: { ref: string; messageRef: string; on: boolean; replace: boolean }; response: { schemaVersion: number; applied: boolean; state: string } };
  'messages.pins': { request: { ref: string; index: number }; response: { schemaVersion: number; count: number; revision: string; found: boolean; messageRef: string;
    text: string; timeLabel: string } };
  'chats.timer': { request: { ref: string }; response: { schemaVersion: number; found: boolean; seconds: number; label: string; settable: boolean; defaultSeconds: number;
    presets: string; presetLabels: string } };
  'chats.setTimer': { request: { ref: string; seconds: number }; response: TimerSet };
  'settings.setDefaultTimer': { request: { seconds: number }; response: TimerSet };
  'chats.report': { request: { ref: string }; response: FolderDone };
  'messages.delete': { request: { ref: string; messageRef: string }; response: { schemaVersion: number; deleted: boolean; state: string } };
  'username.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; nickname: string; suffix: string; link: string; qr: string } };
  'username.check': { request: { nickname: string }; response: { schemaVersion: number; state: string; username: string } };
  'username.change': { request: { username: string }; response: { schemaVersion: number; state: string; username: string } };
  'username.copyLink': { request: Record<string, never>; response: { schemaVersion: number; copied: boolean } };
  'username.resetLink': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'chats.blockStatus': { request: { ref: string }; response: { schemaVersion: number; known: boolean; blocked: boolean } };
  'chats.block': { request: { ref: string }; response: { schemaVersion: number; done: boolean; state: string } };
  'chats.unblock': { request: { ref: string }; response: { schemaVersion: number; done: boolean; state: string } };
  'about.status': { request: Record<string, never>; response: { schemaVersion: number; version: string } };
  'about.openLink': { request: { link: string }; response: { schemaVersion: number; opened: boolean } };
  'backups.status': { request: Record<string, never>; response: { schemaVersion: number; state: string; backup: string; status: string; plan: string; lastBackup: string;
    note: string } };
  'appearance.status': { request: Record<string, never>; response: { schemaVersion: number; mode: string } };
  'appearance.set': { request: { mode: string }; response: { schemaVersion: number; saved: boolean } };
  'voice.play': { request: { chatRef: string; messageRef: string }; response: VoiceView };
  'voice.pause': { request: { messageRef: string }; response: VoiceView };
  'voice.setSpeed': { request: { messageRef: string; rate: number }; response: VoiceView };
  'voice.stop': { request: Record<string, never>; response: VoiceView };
  'voice.status': { request: { revision: number }; response: VoiceView };
  'voice.recordStatus': { request: { revision: number }; response: RecordView };
  'voice.recordList': { request: Record<string, never>; response: RecordList };
  'voice.recordDevice': { request: { index: number }; response: RecordDevice };
  'voice.recordChoose': { request: { ref: string }; response: RecordView };
  'voice.recordStart': { request: { chatRef: string }; response: RecordView };
  'voice.recordStop': { request: Record<string, never>; response: RecordView };
  'voice.recordCancel': { request: Record<string, never>; response: RecordView };
  'voice.recordSend': { request: Record<string, never>; response: RecordView };
  'privacy.status': { request: Record<string, never>; response: { schemaVersion: number; synced: boolean; readReceipts: boolean; indicators: boolean;
    numberVisibility: string; findByNumber: string } };
  'privacy.set': { request: { setting: string; value: string }; response: FolderDone };
  'notify.next': { request: Record<string, never>; response: { schemaVersion: number; found: boolean; ref: string; title: string; body: string } };
  'profiles.editView': { request: Record<string, never>; response: { schemaVersion: number; state: string; name: string; about: string; picture: string } };
  'profiles.editSave': { request: { name: string; about: string; picture: string }; response: { schemaVersion: number; state: string } };
  'profiles.pickPicture': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
}
export type CapabilityHandlersFor<K extends Capability> = { readonly [C in K]:
  (request: CapabilityContract[C]['request']) => CapabilityContract[C]['response'] | Promise<CapabilityContract[C]['response']> };
/** The total handler table main.ts serves: every registered channel must have exactly one handler. */
export type CapabilityHandlers = CapabilityHandlersFor<Capability>;
export type CapabilityVerdict = { ok: true; channel: Capability; request: CapabilityContract[Capability]['request'] }
  | { ok: false; reason: 'unknown-capability' | 'malformed-request' };

/** Exactly the spec's own data fields (no accessors, extras or foreign prototype), each of its declared type. */
function exactRecord(value: unknown, spec: FieldSpec): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const own = Reflect.ownKeys(value), fields = Object.keys(spec);
  return own.length === fields.length && fields.every((f) => {
    const field = Object.getOwnPropertyDescriptor(value, f);
    return field !== undefined && 'value' in field && (spec[f] === 'conversationRows' ? conversationRows(field.value) : spec[f] === 'recordDevices'
      ? recordDevices(field.value, (row) => exactRecord(row, recordDevice)) : spec[f] === 'memberRows' // MSGR-15.4-DESKTOP: the group roster's rows
        ? memberRows(field.value, (row) => exactRecord(row, memberRowSpec as FieldSpec)) : spec[f] === 'addRows' ? addRows(field.value, (row) => exactRecord(row, addRowSpec as FieldSpec)) : spec[f] === 'mediaBytes'
          ? field.value instanceof Uint8Array && field.value.byteLength <= 100 * 1024 * 1024 : typeof field.value === spec[f]);
  });
}
/** Only dense, ordinary arrays of closed data rows. Never invoke a row/array accessor while validating. */
function conversationRows(value: unknown): value is readonly SyncConversationRow[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maxListedConversations
    || Reflect.ownKeys(value).length !== value.length + 1) return false;
  const rowSpec: FieldSpec = { title: 'string', kind: 'string', onTop: 'boolean' };
  for (let index = 0; index < value.length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field || !('value' in field) || !exactRecord(field.value, rowSpec)) return false;
    const row = field.value;
    if ((row.title as string).length > 4096 || !['direct', 'group', 'noteToSelf'].includes(row.kind as string)) return false;
  }
  return true;
}
/** Only bounded playback state can cross the public voice boundary, even if a handler returns a mistyped native result. */
function boundedVoiceView(value: Record<string, unknown>): boolean {
  return value.schemaVersion === 1 && typeof value.state === 'string'
    && ['idle', 'loading', 'playing', 'paused', 'transport', 'decrypt', 'decode', 'failed', 'protected'].includes(value.state)
    && (value.messageRef === '' || voiceRef(value.messageRef))
    && Number.isSafeInteger(value.position) && Number(value.position) >= 0
    && Number.isSafeInteger(value.duration) && Number(value.duration) >= Number(value.position) && Number(value.duration) <= 600_000
    && [1, 1.5, 2].includes(Number(value.rate)) && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0;
}
/** Fail-closed validation: a typed request only for a registered channel with an exactly-shaped payload. */
export function validateCapabilityRequest(channel: unknown, payload: unknown): CapabilityVerdict {
  if (typeof channel !== 'string' || !Object.hasOwn(capabilities, channel)) return { ok: false, reason: 'unknown-capability' };
  const known = channel as Capability;
  const spec = capabilities[known].request;
  if (!exactRecord(payload, spec)) return { ok: false, reason: 'malformed-request' };
  if (known === 'profiles.view' && (!voiceRef(payload.ref) || !Number.isSafeInteger(payload.index)
    || Number(payload.index) < -1 || Number(payload.index) >= profileMemberLimit)) return { ok: false, reason: 'malformed-request' };
  // MSGR-15.1-DESKTOP: an IPC size bound only (the shared codec alone validates the text) and the closed picture choice.
  if (known === 'profiles.editSave' && ((payload.name as string).length > 4096 || (payload.about as string).length > 4096
    || !['keep', 'new', 'remove'].includes(payload.picture as string))) return { ok: false, reason: 'malformed-request' };
  if ((Object.hasOwn(groupCapabilities, known) ? !groupRequestOk(known, payload) : Object.hasOwn(nicknameCapabilities, known) && !nicknameRequestOk(known, payload)) || !storiesRequestOk(known, payload) || !callsRequestOk(known, payload) || !callHistoryRequestOk(known, payload) || !screenshotsRequestOk(known, payload) || (Object.hasOwn(storyViewerCapabilities, known) && !storyViewerRequestOk(known, payload)) || (Object.hasOwn(viewOnceCapabilities, known) && !viewOnceRequestOk(known, payload)) || (Object.hasOwn(appLockCapabilities, known) && !appLockRequestOk(known, payload)) || (Object.hasOwn(notificationCapabilities, known) && !notificationRequestOk(known, payload)) || (Object.hasOwn(backgroundCapabilities, known) && !backgroundRequestOk(known, payload)) || !muteRequestOk(known, payload)) return { ok: false, reason: 'malformed-request' };
  if (Object.hasOwn(callCapabilities, known) && !callRequestOk(known, payload)) return { ok: false, reason: 'malformed-request' };
  if ((known === 'voice.play' && (!voiceRef(payload.chatRef) || !voiceRef(payload.messageRef)))
    || ((known === 'voice.pause' || known === 'voice.setSpeed') && !voiceRef(payload.messageRef))
    || (known === 'voice.setSpeed' && ![1, 1.5, 2].includes(Number(payload.rate)))
    || ((known === 'voice.status' || known === 'voice.recordStatus') && !integerBetween(payload.revision, -1))
    || (known === 'voice.recordStart' && !voiceRef(payload.chatRef))
    || (known === 'voice.recordChoose' && payload.ref !== '' && !voiceRef(payload.ref))
    || (known === 'voice.recordDevice' && !integerBetween(payload.index, 0, 31))) {
    return { ok: false, reason: 'malformed-request' };
  }
  // MSGR-11.130: three exact forms on the existing channel. Cancellation conveys no message authority.
  if (known === 'attachments.animation') {
    const ref = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
    if (!(payload.cancel === true ? payload.messageRef === '' && ref(payload.requestRef)
      : (payload.messageRef === '' && payload.requestRef === '') || (ref(payload.messageRef) && ref(payload.requestRef)))) {
      return { ok: false, reason: 'malformed-request' };
    }
  }
  // Relay a fresh copy of exactly the validated fields (MSGR-16.15-DESKTOP: a hardcoded {} silently dropped optIn).
  const request = Object.fromEntries(Object.keys(spec).map((field) => [field, payload[field]]));
  return { ok: true, channel: known, request: request as CapabilityContract[Capability]['request'] };
}
/**
 * The only path from IPC to the native protocol/storage boundary. Refuses (throws 'capability refused', no
 * detail, nothing logged) unless the sender frame is the exact bundled entrypoint, the request validates, and
 * the boundary's response matches the reviewed response schema exactly; a refused request never calls the boundary.
 * A handler table missing the requested channel also refuses. A handler that throws is refused the same way
 * (MSGR-16.15-DESKTOP): its error never crosses IPC, where Electron would print it to the console and hand its
 * message (paths, names, content) to the renderer.
 */
export async function dispatchCapability(handlers: Partial<CapabilityHandlers>,
  call: { senderUrl: string; entrypoint: string; channel: unknown; payload: unknown; trustedRecord?: boolean; trustedCall?: boolean }): Promise<unknown> {
  if ((call.channel === 'voice.recordStart' && call.trustedRecord !== true) || (trustedCallOnly(call.channel) && call.trustedCall !== true)) throw new Error('capability refused');
  const verdict = mayNavigate(call.senderUrl, call.entrypoint) ? validateCapabilityRequest(call.channel, call.payload) : null;
  const handler = verdict?.ok && Object.hasOwn(handlers, verdict.channel) ? handlers[verdict.channel] : undefined;
  if (!verdict?.ok || typeof handler !== 'function') throw new Error('capability refused');
  // The verdict pairs each channel with its own validated request; TS cannot correlate the union, hence the cast.
  let response: unknown;
  try {
    response = await (handler as (request: CapabilityContract[Capability]['request']) => unknown)(verdict.request);
    if (!exactRecord(response, capabilities[verdict.channel].response)
      || (verdict.channel === 'sync.conversations' && response.schemaVersion !== 1)
      || (verdict.channel === 'chats.list' && (typeof response.activity !== 'number' || !Number.isSafeInteger(response.activity) || response.activity < 0))
      || ((verdict.channel === 'messages.open' || verdict.channel === 'messages.list')
        && (typeof response.sequence !== 'number' || !Number.isSafeInteger(response.sequence) || response.sequence < 0))
      || !timeGapsResponseOk(verdict.channel, response) || ((verdict.channel === 'profiles.view' || verdict.channel === 'call.peer') && !boundedProfileView(response))
      || (Object.hasOwn(callCapabilities, verdict.channel) && !callResponseOk(verdict.channel, response))
      || (Object.hasOwn(profileEditStates, verdict.channel) && !boundedProfileEdit(verdict.channel, response))
      || (Object.hasOwn(groupCapabilities, verdict.channel) ? !groupResponseOk(verdict.channel, response) : Object.hasOwn(nicknameCapabilities, verdict.channel) && !nicknameResponseOk(verdict.channel, response)) || !storiesResponseOk(verdict.channel, response) || !callsResponseOk(verdict.channel, response) || !callHistoryResponseOk(verdict.channel, response) || !screenshotsResponseOk(verdict.channel, response) || (Object.hasOwn(storyViewerCapabilities, verdict.channel) && !storyViewerResponseOk(verdict.channel, response)) || (Object.hasOwn(viewOnceCapabilities, verdict.channel) && !viewOnceResponseOk(verdict.channel, response)) || (Object.hasOwn(appLockCapabilities, verdict.channel) && !appLockResponseOk(verdict.channel, response)) || (Object.hasOwn(notificationCapabilities, verdict.channel) && !notificationResponseOk(verdict.channel, response)) || (Object.hasOwn(backgroundCapabilities, verdict.channel) && !backgroundResponseOk(verdict.channel, response)) || !muteResponseOk(verdict.channel, response)
      || (verdict.channel === 'voice.recordDevice' && !boundedRecordDevice(response))
      || (verdict.channel === 'voice.recordList' && (!boundedRecordView(response) ||
        (response.entries as RecordDevice[]).length !== (response.refreshed ? response.devices : 0)))
      || (capabilities[verdict.channel].response === recordView && !boundedRecordView(response))
      || (capabilities[verdict.channel].response === voiceView && !boundedVoiceView(response))) throw new Error('capability refused');
  } catch { throw new Error('capability refused'); }
  return response;
}

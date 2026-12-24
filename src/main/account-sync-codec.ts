import { decodeAttachmentValue } from './attachments-codec.js';
import { canonicalJson, isLowerUuid, pad, strictBase64, syncDocumentVersion, unpad } from './sync-codec.js';

/**
 * The linked-device account-state codec (MSGR-12.11-DESKTOP): pure and strict, main process only. Every name below is
 * transcribed from the implemented producer, never guessed: msgr-linked-account-state-v1 (MSGR-7.5-IOS,
 * docs/linked-account-state.md and contracts/schemas/linked-account-state-v1.json in msgr-ios; producer bytes in
 * Tests/Fixtures/linked-account-state-vectors.json, retained here as test/fixtures/account-sync/ios-vectors.json). Each
 * document is a v1 content document (canonical JSON, 160-byte zero padding, sync-codec.ts) that travels only as own-device
 * Signal ciphertext inside an own-aci `sync` envelope. The inventory is CLOSED, at every level:
 *   - sentSync {v, kind, destinationAci, timestamp, content}: content is the exact nested document sent to the peer, one of
 *     text (MSGR-7.3-IOS, unchanged: body + optional expireTimerSeconds / profileKey / quote / linkPreview), reaction, edit,
 *     pin, timerUpdate (MSGR-33.11-DESKTOP: and, kept apart below, msgr-ios MSGR-33.10-IOS's screenshotPolicy);
 *   - readSync (type delivery | read), deleteSync (account-scoped message deletion), blockSync, folderSync (the whole folder
 *     list: ids, names, array order, members), privacySync (read receipts, typing indicators, link previews, default timer).
 * There is no kind for per-device appearance, a local-only conversation deletion, drafts, unread counters or any key: such a
 * document (or any unknown/null/mistyped field, wrong enum spelling or v != 1) decodes to null and is refused WHOLE. (Drafts
 * travel only as the separate, desktop-proposed MSGR-14.1-DESKTOP draftSync below, never inside this inventory.)
 * Nothing here decrypts, logs or echoes a value.
 */
export const accountEventKinds = Object.freeze(['sentSync', 'readSync', 'deleteSync', 'blockSync', 'folderSync', 'privacySync'] as const);
export const sentContentKinds = Object.freeze(['text', 'reaction', 'edit', 'pin', 'timerUpdate'] as const);
/**
 * MSGR-33.11-DESKTOP: `screenshotPolicy` is a sentSync content of msgr-ios MSGR-33.10-IOS's content-schema.md (this sender's requirement of
 * destinationAci; vector "Screenshot policy sent sync"), NOT of the published msgr-linked-account-state-v1 record, whose five-kind inventory
 * above stays byte-for-byte as transcribed (the contract test pins it): kept apart exactly as the group sentSync is, read and written by the
 * same decoder / encoder, counted among the extensions, and never in `accountFamilies`.
 */
export const screenshotPolicyContentKinds = Object.freeze(['screenshotPolicy'] as const);
export const readTypes = Object.freeze(['delivery', 'read'] as const);
/** Bounds a relay or a bug cannot exceed (the schema has none; these only refuse, never truncate). */
export const maxReadTimestamps = 1000, maxFolders = 100, maxFolderMembers = 10_000, maxBodyLength = 65_536;

/**
 * msgr-linked-account-state-v1 as this consumer decodes it: contract field -> serialized name. Mirrors the published
 * MSGR-7.5-IOS record field for field; test/account-sync-contract.test.mjs pins these constants against the proposal
 * (contracts/msgr-12-11-desktop.yaml) and against the retained producer vectors.
 */
export const accountStateWire = Object.freeze({
  v: 'v', 'sentSync.kind': 'kind', 'sentSync.destinationAci': 'destinationAci', 'sentSync.timestamp': 'timestamp', 'sentSync.content': 'content',
  'sentSync.content.kind': 'kind', 'text.body': 'body', 'text.timestamp': 'timestamp',
  'reaction.timestamp': 'timestamp', 'reaction.targetTimestamp': 'targetTimestamp', 'reaction.targetAuthorAci': 'targetAuthorAci',
  'reaction.emoji': 'emoji', 'reaction.remove': 'remove',
  'edit.timestamp': 'timestamp', 'edit.targetTimestamp': 'targetTimestamp', 'edit.body': 'body',
  'pin.timestamp': 'timestamp', 'pin.targetTimestamp': 'targetTimestamp', 'pin.targetAuthorAci': 'targetAuthorAci', 'pin.unpin': 'unpin',
  'timerUpdate.timestamp': 'timestamp', 'timerUpdate.expireTimerSeconds': 'expireTimerSeconds',
  'readSync.kind': 'kind', 'readSync.timestamp': 'timestamp', 'readSync.type': 'type', 'readSync.targetAuthorAci': 'targetAuthorAci',
  'readSync.timestamps': 'timestamps',
  'deleteSync.kind': 'kind', 'deleteSync.timestamp': 'timestamp', 'deleteSync.targetAuthorAci': 'targetAuthorAci', 'deleteSync.targetTimestamp': 'targetTimestamp',
  'blockSync.kind': 'kind', 'blockSync.timestamp': 'timestamp', 'blockSync.peerAci': 'peerAci', 'blockSync.blocked': 'blocked',
  'folderSync.kind': 'kind', 'folderSync.timestamp': 'timestamp', 'folderSync.folders': 'folders', 'folderSync.folders.id': 'id',
  'folderSync.folders.name': 'name', 'folderSync.folders.memberAcis': 'memberAcis', 'folderSync.folders.memberGroupIds': 'memberGroupIds',
  'privacySync.kind': 'kind', 'privacySync.timestamp': 'timestamp', 'privacySync.readReceipts': 'readReceipts',
  'privacySync.typingIndicators': 'typingIndicators', 'privacySync.linkPreviews': 'linkPreviews', 'privacySync.defaultTimerSeconds': 'defaultTimerSeconds',
} as const);
/** Every published field is required (the text document's own optional fields are not published facts of this contract). */
export const accountStateOptional = Object.freeze([] as const);
/** No field of this contract may be JSON null. */
export const accountStateNullable = Object.freeze([] as const);
/** The exact, case-sensitive enum spellings this decoder accepts. */
export const accountStateEnums = Object.freeze({
  'sentSync.kind': Object.freeze(['sentSync'] as const),
  'sentSync.content.kind': sentContentKinds,
  'readSync.kind': Object.freeze(['readSync'] as const),
  'readSync.type': readTypes,
  'deleteSync.kind': Object.freeze(['deleteSync'] as const),
  'blockSync.kind': Object.freeze(['blockSync'] as const),
  'folderSync.kind': Object.freeze(['folderSync'] as const),
  'privacySync.kind': Object.freeze(['privacySync'] as const),
} as const);

export type Quote = Readonly<{ timestamp: number; authorAci: string; text: string }>;
export type TextContent = Readonly<{ v: 1; kind: 'text'; timestamp: number; body: string; expireTimerSeconds?: number; profileKey?: string;
  quote?: Quote; linkPreview?: Readonly<Record<string, unknown>> }>;
export type ReactionContent = Readonly<{ v: 1; kind: 'reaction'; timestamp: number; targetTimestamp: number; targetAuthorAci: string; emoji: string; remove: boolean }>;
export type EditContent = Readonly<{ v: 1; kind: 'edit'; timestamp: number; targetTimestamp: number; body: string }>;
export type PinContent = Readonly<{ v: 1; kind: 'pin'; timestamp: number; targetTimestamp: number; targetAuthorAci: string; unpin: boolean }>;
export type TimerContent = Readonly<{ v: 1; kind: 'timerUpdate'; timestamp: number; expireTimerSeconds: number }>;
export type ScreenshotPolicyContent = Readonly<{ v: 1; kind: 'screenshotPolicy'; timestamp: number; blockScreenshotters: boolean }>;
export type SentContent = TextContent | ReactionContent | EditContent | PinContent | TimerContent;
export type Folder = Readonly<{ id: string; name: string; memberAcis: readonly string[]; memberGroupIds: readonly string[] }>;
export type SentSync = Readonly<{ v: 1; kind: 'sentSync'; destinationAci: string; timestamp: number; content: SentContent | ScreenshotPolicyContent }>;
export type ReadSync = Readonly<{ v: 1; kind: 'readSync'; timestamp: number; type: (typeof readTypes)[number]; targetAuthorAci: string; timestamps: readonly number[] }>;
export type DeleteSync = Readonly<{ v: 1; kind: 'deleteSync'; timestamp: number; targetAuthorAci: string; targetTimestamp: number }>;
export type BlockSync = Readonly<{ v: 1; kind: 'blockSync'; timestamp: number; peerAci: string; blocked: boolean }>;
export type FolderSync = Readonly<{ v: 1; kind: 'folderSync'; timestamp: number; folders: readonly Folder[] }>;
export type PrivacySync = Readonly<{ v: 1; kind: 'privacySync'; timestamp: number; readReceipts: boolean; typingIndicators: boolean;
  linkPreviews: boolean; defaultTimerSeconds: number }>;
export type AccountEvent = SentSync | ReadSync | DeleteSync | BlockSync | FolderSync | PrivacySync;
/** The ten event families of the inventory (the five sentSync contents plus the five top-level kinds). */
export type AccountFamily = SentContent['kind'] | Exclude<AccountEvent['kind'], 'sentSync'>;
export const accountFamilies = Object.freeze([...sentContentKinds, ...accountEventKinds.filter((k) => k !== 'sentSync')] as AccountFamily[]);

/**
 * MSGR-13.6-DESKTOP: msgr-linked-request-accept-v1, a desktop-PROPOSED extension carried on the same own-device channel as a
 * v1 content document of its own kind (contracts/msgr-13-6-desktop.yaml). It is NOT part of the published MSGR-7.5-IOS
 * inventory above, which stays byte-for-byte as transcribed: until MSGR-5.7-IOS transcribes this kind, a phone refuses it as
 * an unknown kind (`unsupported`, ignored), so it converges this account's OTHER linked computers only. One document:
 *   acceptSync {v, kind, timestamp, peerAci}: this account accepted the message request of the direct conversation with
 *   peerAci. Accepting is once: there is no un-accept, so the document has no boolean.
 */
export const requestStateKinds = Object.freeze(['acceptSync'] as const);
export const requestStateWire = Object.freeze({ v: 'v', 'acceptSync.kind': 'kind', 'acceptSync.timestamp': 'timestamp', 'acceptSync.peerAci': 'peerAci' } as const);
export const requestStateOptional = Object.freeze([] as const);
export const requestStateNullable = Object.freeze([] as const);
export const requestStateEnums = Object.freeze({ 'acceptSync.kind': requestStateKinds } as const);
export type AcceptSync = Readonly<{ v: 1; kind: 'acceptSync'; timestamp: number; peerAci: string }>;
/**
 * MSGR-14.1-DESKTOP: msgr-linked-draft-v1, a second desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-14-1-desktop.yaml), kept apart exactly like acceptSync: the published inventory above, which has no draft
 * kind, is unchanged, and until an iOS ticket transcribes it a phone refuses it as an unknown kind (`unsupported`, ignored),
 * so it converges this account's OTHER linked computers only. One document:
 *   draftSync {v, kind, timestamp, scope, target, text}: the unsent compose text of one chat, named as chat folders name it:
 *   scope `direct` + the peer's aci, `group` + the groupId, `noteToSelf` + this account's own aci. text "" = cleared.
 *   Last-writer-wins per chat (account-sync-reducers.ts draftSync).
 */
export const draftStateKinds = Object.freeze(['draftSync'] as const);
export const draftScopes = Object.freeze(['direct', 'group', 'noteToSelf'] as const);
export const draftStateWire = Object.freeze({ v: 'v', 'draftSync.kind': 'kind', 'draftSync.timestamp': 'timestamp', 'draftSync.scope': 'scope',
  'draftSync.target': 'target', 'draftSync.text': 'text' } as const);
export const draftStateOptional = Object.freeze([] as const);
export const draftStateNullable = Object.freeze([] as const);
export const draftStateEnums = Object.freeze({ 'draftSync.kind': draftStateKinds, 'draftSync.scope': draftScopes } as const);
export type DraftScope = (typeof draftScopes)[number];
export type DraftSync = Readonly<{ v: 1; kind: 'draftSync'; timestamp: number; scope: DraftScope; target: string; text: string }>;
/**
 * MSGR-15.2-DESKTOP: msgr-linked-verify-v1, a third desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-15-2-desktop.yaml), kept apart exactly like acceptSync / draftSync: the published inventory above has no
 * verification kind and is unchanged; until an iOS ticket transcribes it a phone refuses it as an unknown kind (ignored), so
 * it converges this account's OTHER linked computers only. One document:
 *   verifySync {v, kind, timestamp, peerAci, identityKey}: this account marked the peer verified, naming the EXACT identity
 *   public key (standard base64 of its 33 serialized bytes) whose safety number was displayed. Last-writer-wins per peer
 *   (verify:<peerAci>). MSGR-30.3-DESKTOP: identityKey '' is Mark as verified turned OFF on another own device (the phone's
 *   toggle): it supersedes the key like any later verifySync, so the peer is neither verified nor previously verified; still
 *   no boolean. Desktop itself never emits '' (it has no un-verify control: no new IPC, a named gap).
 */
export const verifyStateKinds = Object.freeze(['verifySync'] as const);
export const verifyStateWire = Object.freeze({ v: 'v', 'verifySync.kind': 'kind', 'verifySync.timestamp': 'timestamp', 'verifySync.peerAci': 'peerAci',
  'verifySync.identityKey': 'identityKey' } as const);
export const verifyStateOptional = Object.freeze([] as const);
export const verifyStateNullable = Object.freeze([] as const);
export const verifyStateEnums = Object.freeze({ 'verifySync.kind': verifyStateKinds } as const);
export const verifyKeyLength = 33;
export type VerifySync = Readonly<{ v: 1; kind: 'verifySync'; timestamp: number; peerAci: string; identityKey: string }>;
/**
 * MSGR-13.7-DESKTOP: msgr-linked-conversation-pin-v1, a fourth desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-13-7-desktop.yaml), kept apart exactly like the three above. The published inventory's `pin` is a sentSync
 * content naming one MESSAGE (unchanged); nothing published pins a CONVERSATION, so until an iOS ticket transcribes this kind a
 * phone refuses it as an unknown kind (ignored) and it converges this account's OTHER linked computers only. One document:
 *   convPinSync {v, kind, timestamp, scope, target, pinned}: this account pinned (true) or unpinned (false) one chat, named as
 *   draftSync names it: scope `direct` + the peer's aci, `group` + the groupId, `noteToSelf` + this account's own aci.
 *   Last-writer-wins per chat (account-sync-reducers.ts convPinSync); the converged value overrides the snapshot's `pinned`.
 */
export const conversationPinKinds = Object.freeze(['convPinSync'] as const);
export const conversationPinWire = Object.freeze({ v: 'v', 'convPinSync.kind': 'kind', 'convPinSync.timestamp': 'timestamp', 'convPinSync.scope': 'scope',
  'convPinSync.target': 'target', 'convPinSync.pinned': 'pinned' } as const);
export const conversationPinOptional = Object.freeze([] as const);
export const conversationPinNullable = Object.freeze([] as const);
export const conversationPinEnums = Object.freeze({ 'convPinSync.kind': conversationPinKinds, 'convPinSync.scope': draftScopes } as const);
export type ConvPinSync = Readonly<{ v: 1; kind: 'convPinSync'; timestamp: number; scope: DraftScope; target: string; pinned: boolean }>;
/**
 * MSGR-16.7-DESKTOP: msgr-linked-conversation-mute-v1, a desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-16-7-desktop.yaml), kept apart exactly like convPinSync: the published inventory has no mute kind and is unchanged;
 * until an iOS / Android ticket transcribes it a phone refuses it as an unknown kind (ignored), so it converges this account's OTHER
 * linked computers only, and a phone's own mute never reaches desktop (named gap). One document, EVERY field required, none nullable:
 *   muteSync {v, kind, timestamp, scope, target, state, until, mentionsOnly}: this account's notification preference for one chat, named
 *   as convPinSync names it (scope `direct` + the peer's aci, `group` + the groupId, `noteToSelf` + this account's own aci). state `off`
 *   (not muted), `timed` (muted until the absolute time `until`, ms) or `always`. until is 0 unless state is `timed`, and > 0 then.
 *   mentionsOnly (alert only for a mention) may be true only for scope `group`. Last-writer-wins per chat (account-sync-reducers.ts).
 */
export const muteKinds = Object.freeze(['muteSync'] as const);
export const muteStateValues = Object.freeze(['off', 'timed', 'always'] as const);
export const muteWire = Object.freeze({ v: 'v', 'muteSync.kind': 'kind', 'muteSync.timestamp': 'timestamp', 'muteSync.scope': 'scope', 'muteSync.target': 'target',
  'muteSync.state': 'state', 'muteSync.until': 'until', 'muteSync.mentionsOnly': 'mentionsOnly' } as const);
export const muteOptional = Object.freeze([] as const);
export const muteNullable = Object.freeze([] as const);
export const muteEnums = Object.freeze({ 'muteSync.kind': muteKinds, 'muteSync.scope': draftScopes, 'muteSync.state': muteStateValues } as const);
export type MuteSync = Readonly<{ v: 1; kind: 'muteSync'; timestamp: number; scope: DraftScope; target: string; state: (typeof muteStateValues)[number];
  until: number; mentionsOnly: boolean }>;
/**
 * MSGR-16.4-DESKTOP: msgr-linked-username-v1, a fifth desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-16-4-desktop.yaml), kept apart exactly like the four above: the published inventory has no username kind
 * and is unchanged; until an iOS ticket transcribes it a phone refuses it as an unknown kind (ignored), so it converges this
 * account's OTHER linked computers only. One document:
 *   usernameSync {v, kind, timestamp, username}: this account's username is now `username` (nickname.NN, as the server
 *   confirmed it). Last-writer-wins on the one account-wide key `username`; there is no delete in this ticket (named gap).
 */
export const usernameStateKinds = Object.freeze(['usernameSync'] as const);
export const usernameStateWire = Object.freeze({ v: 'v', 'usernameSync.kind': 'kind', 'usernameSync.timestamp': 'timestamp', 'usernameSync.username': 'username' } as const);
export const usernameStateOptional = Object.freeze([] as const);
export const usernameStateNullable = Object.freeze([] as const);
export const usernameStateEnums = Object.freeze({ 'usernameSync.kind': usernameStateKinds } as const);
/** nickname.NN exactly as msgr-server assigns it (onboarding.ts usernamePattern, repeated here so the codec stays pure). */
export const syncedUsernamePattern = /^[a-z_][a-z0-9_]{2,31}\.[0-9]{2}$/;
export type UsernameSync = Readonly<{ v: 1; kind: 'usernameSync'; timestamp: number; username: string }>;
/**
 * MSGR-16.4-DESKTOP: msgr-linked-username-link-v1, a sixth desktop-PROPOSED extension on the same channel (same record, same
 * ignore-until-transcribed rule). The server keeps ONE opaque link per ACCOUNT and every mint replaces it, so a link minted on
 * one computer must reach the others, or their own mints would kill the links they show. One document:
 *   usernameLinkSync {v, kind, timestamp, username, linkId, key}: the account's current opaque link (username.ts) is linkId (32
 *   lowercase hex, as the server answered it) with the 32-byte AES-256-GCM key `key` (unpadded base64url), sealing `username`.
 *   Last-writer-wins on the one account-wide key `usernameLink`. The key only ever travels inside own-device Signal ciphertext.
 */
export const usernameLinkStateKinds = Object.freeze(['usernameLinkSync'] as const);
export const usernameLinkStateWire = Object.freeze({ v: 'v', 'usernameLinkSync.kind': 'kind', 'usernameLinkSync.timestamp': 'timestamp',
  'usernameLinkSync.username': 'username', 'usernameLinkSync.linkId': 'linkId', 'usernameLinkSync.key': 'key' } as const);
export const usernameLinkStateOptional = Object.freeze([] as const);
export const usernameLinkStateNullable = Object.freeze([] as const);
export const usernameLinkStateEnums = Object.freeze({ 'usernameLinkSync.kind': usernameLinkStateKinds } as const);
/** msgr-server LINK_ID_PATTERN, and the canonical unpadded base64url of exactly 32 bytes (43 characters, the last one's low bits 0). */
export const syncedLinkIdPattern = /^[0-9a-f]{32}$/, syncedLinkKeyPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export type UsernameLinkSync = Readonly<{ v: 1; kind: 'usernameLinkSync'; timestamp: number; username: string; linkId: string; key: string }>;
/**
 * MSGR-16.9-DESKTOP: msgr-linked-backup-status-v1, a seventh desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-16-9-desktop.yaml), kept apart exactly like the six above. Nothing published carries backup state (msgr-ios
 * docs/linked-initial-state.md excludes it from the snapshot, the account-state inventory has no such kind, and MSGR-9.7-IOS,
 * the producer of record, is not built), so until an iOS ticket transcribes it no phone sends it: phone convergence is a
 * deferred observation. Its values are transcribed from msgr-ios MsgrCore SecureBackup.swift (BackupState raw values, BackupTier
 * raw values) and PreferencesStore+Backups (backup_last_success_at, ms since the epoch, nil before the first upload). One
 * READ-ONLY document; desktop never emits it:
 *   backupStatusSync {v, kind, timestamp, state, plan, lastSuccessAt}: the phone's secure-backup state `off` |
 *   `pendingFirstBackup` | `on`, its plan `free` | `paid` (null: none chosen, only while `off`) and the time of its last
 *   successful upload (null: none; REQUIRED and nullable, never omitted). Consistency the producer guarantees, so anything else is
 *   refused whole: `on` names a last success, `pendingFirstBackup` none, and a last success is never after the report itself.
 *   Last-writer-wins on the one account-wide key `backupStatus` (account-sync-reducers.ts). No key, archive, schedule or
 *   recovery-key field exists in it, by design.
 */
export const backupStatusKinds = Object.freeze(['backupStatusSync'] as const);
export const backupStates = Object.freeze(['off', 'pendingFirstBackup', 'on'] as const);
export const backupPlans = Object.freeze(['free', 'paid'] as const);
export const backupStatusWire = Object.freeze({ v: 'v', 'backupStatusSync.kind': 'kind', 'backupStatusSync.timestamp': 'timestamp', 'backupStatusSync.state': 'state',
  'backupStatusSync.plan': 'plan', 'backupStatusSync.lastSuccessAt': 'lastSuccessAt' } as const);
export const backupStatusOptional = Object.freeze([] as const);
/** Required AND nullable: a schema-obedient producer relays the null it has rather than inventing a value. */
export const backupStatusNullable = Object.freeze(['backupStatusSync.plan', 'backupStatusSync.lastSuccessAt'] as const);
export const backupStatusEnums = Object.freeze({ 'backupStatusSync.kind': backupStatusKinds, 'backupStatusSync.state': backupStates,
  'backupStatusSync.plan': backupPlans } as const);
export type BackupState = (typeof backupStates)[number];
export type BackupPlan = (typeof backupPlans)[number];
export type BackupStatusSync = Readonly<{ v: 1; kind: 'backupStatusSync'; timestamp: number; state: BackupState; plan: BackupPlan | null; lastSuccessAt: number | null }>;
/** The producer's consistency rules over one status (also re-checked on every read of the converged value). */
export function backupStatusConsistent(state: unknown, plan: unknown, lastSuccessAt: unknown, timestamp: number): boolean {
  if (!(backupStates as readonly unknown[]).includes(state) || !(plan === null || (backupPlans as readonly unknown[]).includes(plan))) return false;
  if (!(lastSuccessAt === null || (typeof lastSuccessAt === 'number' && Number.isSafeInteger(lastSuccessAt) && lastSuccessAt >= 0 && lastSuccessAt <= timestamp))) return false;
  if (plan === null && state !== 'off') return false;
  return state === 'on' ? lastSuccessAt !== null : state === 'pendingFirstBackup' ? lastSuccessAt === null : true;
}
/**
 * MSGR-16.1-DESKTOP: msgr-linked-number-privacy-v1, an eighth desktop-PROPOSED extension on the same own-device channel
 * (contracts/msgr-16-1-desktop.yaml), kept apart exactly like the seven above. The published privacySync carries read receipts,
 * typing indicators, link previews and the default timer only; "who can see my number" and "who can find me by number" exist
 * in the closed initial-state snapshot's settings (msgr-linked-initial-state-v1, the same enum spellings) but no published kind
 * syncs a later change. Until an iOS ticket transcribes this kind a phone refuses it as an unknown kind (ignored), so it
 * converges this account's OTHER linked computers only. One document, both settings always carried:
 *   numberPrivacySync {v, kind, timestamp, numberVisibility nobody | myContacts | everyone, findByNumber everyone | nobody}.
 *   Last-writer-wins as one value (account-sync-reducers.ts numberPrivacy, UTF-8 tie-break).
 */
export const numberPrivacyKinds = Object.freeze(['numberPrivacySync'] as const);
export const numberVisibilities = Object.freeze(['nobody', 'myContacts', 'everyone'] as const);
export const findByNumberValues = Object.freeze(['everyone', 'nobody'] as const);
export const numberPrivacyWire = Object.freeze({ v: 'v', 'numberPrivacySync.kind': 'kind', 'numberPrivacySync.timestamp': 'timestamp',
  'numberPrivacySync.numberVisibility': 'numberVisibility', 'numberPrivacySync.findByNumber': 'findByNumber' } as const);
export const numberPrivacyOptional = Object.freeze([] as const);
export const numberPrivacyNullable = Object.freeze([] as const);
export const numberPrivacyEnums = Object.freeze({ 'numberPrivacySync.kind': numberPrivacyKinds, 'numberPrivacySync.numberVisibility': numberVisibilities,
  'numberPrivacySync.findByNumber': findByNumberValues } as const);
export type NumberVisibility = (typeof numberVisibilities)[number];
export type FindByNumber = (typeof findByNumberValues)[number];
export type NumberPrivacySync = Readonly<{ v: 1; kind: 'numberPrivacySync'; timestamp: number; numberVisibility: NumberVisibility; findByNumber: FindByNumber }>;
/**
 * MSGR-18.6-DESKTOP: msgr-nickname-sync-v1 (producer MSGR-18.5-IOS; consumed, contracts/msgr-18-6-desktop.yaml), kept apart
 * exactly like the extensions above. A private nickname this account gave a contact, synced to its own devices only:
 *   nicknameSync {v, kind, timestamp, peerAci, nickname}, written in EXACTLY that key order (nicknameFieldOrder; the ticket's
 *   byte-exact vectors, so never the sorted canonical form), every field required and none nullable; peerAci a lowercase UUID;
 *   nickname '' when removed, else 1..maxNicknameGraphemes user-perceived characters (grapheme clusters) with no leading or
 *   trailing whitespace. Newest timestamp per peerAci wins; an equal or older one is ignored (account-sync-reducers.ts).
 */
export const nicknameKinds = Object.freeze(['nicknameSync'] as const);
export const nicknameFieldOrder = Object.freeze(['v', 'kind', 'timestamp', 'peerAci', 'nickname'] as const);
export const nicknameWire = Object.freeze({ v: 'v', 'nicknameSync.kind': 'kind', 'nicknameSync.timestamp': 'timestamp', 'nicknameSync.peerAci': 'peerAci',
  'nicknameSync.nickname': 'nickname' } as const);
export const nicknameOptional = Object.freeze([] as const);
export const nicknameNullable = Object.freeze([] as const);
export const nicknameEnums = Object.freeze({ 'nicknameSync.kind': nicknameKinds } as const);
export const maxNicknameGraphemes = 32;
export type NicknameSync = Readonly<{ v: 1; kind: 'nicknameSync'; timestamp: number; peerAci: string; nickname: string }>;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** User-perceived characters (grapheme clusters) of `text`. */
export const graphemeCount = (text: string): number => { let n = 0; for (const _ of graphemes.segment(text)) n++; return n; };
/** A stored / synced nickname: '' (removed) or 1..32 grapheme clusters, already trimmed. */
export const validNickname = (v: unknown): v is string => typeof v === 'string' && v.length <= 1024 && v.trim() === v
  && !v.includes('\0') && (v === '' || graphemeCount(v) <= maxNicknameGraphemes);
/**
 * MSGR-6.20-DESKTOP: the GROUP form of sentSync, transcribed from the PUBLISHED msgr-ios MSGR-6.19-IOS content-schema extension
 * (docs/content-schema.md "Group sent sync"; the vector is retained as test/fixtures/account-sync/ios-group-sent-sync.json). It is
 * NOT desktop-proposed and NOT part of msgr-linked-account-state-v1, whose inventory above stays byte-for-byte as transcribed.
 * On the wire it is a sentSync whose `groupId` replaces `destinationAci`: {v, kind: 'sentSync', groupId, timestamp, content}.
 * Reading rules (the producer's): a present groupId must be one UUID string (case-insensitive, kept lowercase), else the WHOLE
 * document is refused and is never re-read as a 1:1 copy; any destinationAci beside a valid groupId is ignored (never written);
 * the nested content is a group `text` or `attachment` (the attachment keeps its own groupId, which must name the same group).
 * Inside this process it is the event kind `groupSentSync` (never a wire kind: a document naming it is refused), so the 1:1 sentSync
 * reducers never see it. `groupSentSyncOptional` is read and ignored, never written.
 */
export const groupSentSyncKinds = Object.freeze(['groupSentSync'] as const);
export const groupSentSyncWire = Object.freeze({ v: 'v', 'groupSentSync.kind': 'kind', 'groupSentSync.groupId': 'groupId',
  'groupSentSync.timestamp': 'timestamp', 'groupSentSync.content': 'content' } as const);
export const groupSentSyncOptional = Object.freeze(['groupSentSync.destinationAci'] as const);
export const groupSentContentKinds = Object.freeze(['text', 'attachment'] as const);
/** A group attachment document as the producer wrote it (read by attachments-codec.ts decodeAttachmentValue; carried opaque). */
export type GroupAttachmentContent = Readonly<{ kind: 'attachment'; groupId: string; [field: string]: unknown }>;
export type GroupSentSync = Readonly<{ v: 1; kind: 'groupSentSync'; groupId: string; timestamp: number; content: TextContent | GroupAttachmentContent }>;
/** Everything the own-device channel applies: the published inventory plus the proposed extensions. */
export type LinkedEvent = AccountEvent | AcceptSync | DraftSync | VerifySync | ConvPinSync | MuteSync | UsernameSync | UsernameLinkSync | BackupStatusSync
  | NumberPrivacySync | GroupSentSync | NicknameSync;
export type LinkedFamily = AccountFamily | ScreenshotPolicyContent['kind'] | AcceptSync['kind'] | DraftSync['kind'] | VerifySync['kind'] | ConvPinSync['kind'] | MuteSync['kind']
  | UsernameSync['kind'] | UsernameLinkSync['kind'] | BackupStatusSync['kind'] | NumberPrivacySync['kind'] | GroupSentSync['kind'] | NicknameSync['kind'];
export const familyOf = (e: LinkedEvent): LinkedFamily => (e.kind === 'sentSync' ? e.content.kind : e.kind);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const bool = (v: unknown): v is boolean => typeof v === 'boolean';
const str = (v: unknown, max = maxBodyLength): v is string => typeof v === 'string' && v.length <= max;
/** Exactly the required keys plus any of the optional ones; nothing else. */
const closed = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) =>
  required.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const has = (v: Record<string, unknown>, k: string, valid: (x: unknown) => boolean) => !Object.hasOwn(v, k) || valid(v[k]);
const head = (v: Record<string, unknown>, kind: string, fields: readonly string[], optional: readonly string[] = []) =>
  closed(v, ['v', 'kind', 'timestamp', ...fields], optional) && v.v === syncDocumentVersion && v.kind === kind && count(v.timestamp);

function text(v: Record<string, unknown>): boolean {
  const q = v.quote;
  return head(v, 'text', ['body'], ['expireTimerSeconds', 'profileKey', 'quote', 'linkPreview']) && str(v.body)
    && has(v, 'expireTimerSeconds', count) && has(v, 'profileKey', (k) => strictBase64(k, 32) !== null)
    // linkPreview is the MSGR-5.13-IOS card, an open object in the schema: carried opaque, never interpreted here.
    && has(v, 'linkPreview', isObject)
    && (!Object.hasOwn(v, 'quote') || (isObject(q) && closed(q, ['timestamp', 'authorAci', 'text']) && count(q.timestamp) && isLowerUuid(q.authorAci) && str(q.text)));
}
const content: Record<SentContent['kind'], (v: Record<string, unknown>) => boolean> = {
  text,
  reaction: (v) => head(v, 'reaction', ['targetTimestamp', 'targetAuthorAci', 'emoji', 'remove']) && count(v.targetTimestamp)
    && isLowerUuid(v.targetAuthorAci) && str(v.emoji, 64) && bool(v.remove),
  edit: (v) => head(v, 'edit', ['targetTimestamp', 'body']) && count(v.targetTimestamp) && str(v.body),
  pin: (v) => head(v, 'pin', ['targetTimestamp', 'targetAuthorAci', 'unpin']) && count(v.targetTimestamp) && isLowerUuid(v.targetAuthorAci) && bool(v.unpin),
  timerUpdate: (v) => head(v, 'timerUpdate', ['expireTimerSeconds']) && count(v.expireTimerSeconds),
};
/** MSGR-33.11-DESKTOP: the nested screenshotPolicy content {blockScreenshotters, kind, timestamp, v} (the screenshotPolicy peer document, nested). */
const screenshotPolicyContent = (v: Record<string, unknown>) => head(v, 'screenshotPolicy', ['blockScreenshotters']) && bool(v.blockScreenshotters);
/** A folder name: non-blank, already trimmed (docs/linked-account-state.md). */
const folderName = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256 && v.trim() === v;
function folders(v: unknown): boolean {
  if (!Array.isArray(v) || v.length > maxFolders) return false;
  const ok = v.every((f) => isObject(f) && closed(f, ['id', 'name', 'memberAcis', 'memberGroupIds']) && isLowerUuid(f.id) && folderName(f.name)
    && Array.isArray(f.memberAcis) && f.memberAcis.length <= maxFolderMembers && f.memberAcis.every(isLowerUuid)
    && Array.isArray(f.memberGroupIds) && f.memberGroupIds.length <= maxFolderMembers && f.memberGroupIds.every((g) => typeof g === 'string' && g.length > 0 && g.length <= 128));
  // Refused whole when an id repeats or a name repeats case-insensitively.
  return ok && new Set(v.map((f) => f.id)).size === v.length && new Set(v.map((f) => (f.name as string).toLowerCase())).size === v.length;
}
const top: Record<Exclude<LinkedEvent['kind'], 'sentSync' | 'groupSentSync'>, (v: Record<string, unknown>) => boolean> = {
  readSync: (v) => head(v, 'readSync', ['type', 'targetAuthorAci', 'timestamps']) && (readTypes as readonly unknown[]).includes(v.type)
    && isLowerUuid(v.targetAuthorAci) && Array.isArray(v.timestamps) && v.timestamps.length <= maxReadTimestamps && v.timestamps.every(count),
  deleteSync: (v) => head(v, 'deleteSync', ['targetAuthorAci', 'targetTimestamp']) && isLowerUuid(v.targetAuthorAci) && count(v.targetTimestamp),
  blockSync: (v) => head(v, 'blockSync', ['peerAci', 'blocked']) && isLowerUuid(v.peerAci) && bool(v.blocked),
  folderSync: (v) => head(v, 'folderSync', ['folders']) && folders(v.folders),
  privacySync: (v) => head(v, 'privacySync', ['readReceipts', 'typingIndicators', 'linkPreviews', 'defaultTimerSeconds']) && bool(v.readReceipts)
    && bool(v.typingIndicators) && bool(v.linkPreviews) && count(v.defaultTimerSeconds),
  acceptSync: (v) => head(v, 'acceptSync', ['peerAci']) && isLowerUuid(v.peerAci),
  draftSync: (v) => head(v, 'draftSync', ['scope', 'target', 'text']) && (draftScopes as readonly unknown[]).includes(v.scope) && str(v.text)
    && (v.scope === 'group' ? typeof v.target === 'string' && v.target.length > 0 && v.target.length <= 128 : isLowerUuid(v.target)),
  // A Curve25519 identity key: 33 bytes, the 0x05 type byte first, in canonical standard base64; '' = verification turned off.
  verifySync: (v) => head(v, 'verifySync', ['peerAci', 'identityKey']) && isLowerUuid(v.peerAci) && typeof v.identityKey === 'string'
    && (v.identityKey === '' || strictBase64(v.identityKey, verifyKeyLength)?.[0] === 0x05),
  convPinSync: (v) => head(v, 'convPinSync', ['scope', 'target', 'pinned']) && (draftScopes as readonly unknown[]).includes(v.scope) && bool(v.pinned)
    && (v.scope === 'group' ? typeof v.target === 'string' && v.target.length > 0 && v.target.length <= 128 : isLowerUuid(v.target)),
  // MSGR-16.7-DESKTOP: until is 0 unless timed (> 0 then); mentionsOnly only for a group chat.
  muteSync: (v) => head(v, 'muteSync', ['scope', 'target', 'state', 'until', 'mentionsOnly']) && (draftScopes as readonly unknown[]).includes(v.scope)
    && (v.scope === 'group' ? typeof v.target === 'string' && v.target.length > 0 && v.target.length <= 128 : isLowerUuid(v.target))
    && (muteStateValues as readonly unknown[]).includes(v.state) && count(v.until) && (v.state === 'timed' ? v.until > 0 : v.until === 0)
    && bool(v.mentionsOnly) && (v.scope === 'group' || v.mentionsOnly === false),
  usernameSync: (v) => head(v, 'usernameSync', ['username']) && typeof v.username === 'string' && syncedUsernamePattern.test(v.username),
  usernameLinkSync: (v) => head(v, 'usernameLinkSync', ['username', 'linkId', 'key']) && typeof v.username === 'string' && syncedUsernamePattern.test(v.username)
    && typeof v.linkId === 'string' && syncedLinkIdPattern.test(v.linkId) && typeof v.key === 'string' && syncedLinkKeyPattern.test(v.key),
  backupStatusSync: (v) => head(v, 'backupStatusSync', ['state', 'plan', 'lastSuccessAt']) && backupStatusConsistent(v.state, v.plan, v.lastSuccessAt, v.timestamp as number),
  numberPrivacySync: (v) => head(v, 'numberPrivacySync', ['numberVisibility', 'findByNumber']) && (numberVisibilities as readonly unknown[]).includes(v.numberVisibility)
    && (findByNumberValues as readonly unknown[]).includes(v.findByNumber),
  nicknameSync: (v) => head(v, 'nicknameSync', ['peerAci', 'nickname']) && isLowerUuid(v.peerAci) && validNickname(v.nickname),
};
const knownKinds: readonly string[] = [...accountEventKinds, ...requestStateKinds, ...draftStateKinds, ...verifyStateKinds, ...conversationPinKinds, ...muteKinds,
  ...usernameStateKinds, ...usernameLinkStateKinds, ...backupStatusKinds, ...numberPrivacyKinds, ...nicknameKinds];
/** A group's UUID is read case-insensitively and kept lowercase (the producer's rule). */
const anyCaseUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** MSGR-6.20-DESKTOP: the group sentSync, wire form. Reached only when `groupId` is present, so it never falls back to the 1:1 branch. */
function groupSent(v: Record<string, unknown>): boolean {
  const c = v.content, group = v.groupId;
  return closed(v, ['v', 'kind', 'timestamp', 'groupId', 'content'], ['destinationAci']) && v.v === syncDocumentVersion && v.kind === 'sentSync' && count(v.timestamp)
    && typeof group === 'string' && anyCaseUuid.test(group) && isObject(c)
    && (c.kind === 'text' ? text(c) : c.kind === 'attachment' && decodeAttachmentValue(c)?.groupId === group.toLowerCase());
}
function valid(v: unknown): v is LinkedEvent {
  if (!isObject(v)) return false;
  if (v.kind === 'sentSync') {
    if (Object.hasOwn(v, 'groupId')) return groupSent(v);
    const c = v.content;
    return head(v, 'sentSync', ['destinationAci', 'content']) && isLowerUuid(v.destinationAci) && isObject(c)
      && (((sentContentKinds as readonly unknown[]).includes(c.kind) && content[c.kind as SentContent['kind']](c)) || (c.kind === 'screenshotPolicy' && screenshotPolicyContent(c)));
  }
  return typeof v.kind === 'string' && Object.hasOwn(top, v.kind) && top[v.kind as keyof typeof top](v);
}
const parse = (bytes: Uint8Array): unknown => {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unpad(bytes))); } catch { return undefined; }
};

/** One decrypted (padded or unpadded) document as a closed account-state (or MSGR-13.6 acceptSync) event, or null (refused whole). */
export function decodeAccountDocument(bytes: Uint8Array): LinkedEvent | null {
  const value = parse(bytes);
  if (!valid(value)) return null;
  // MSGR-6.20-DESKTOP: a group sentSync is returned normalized (groupId lowercased, any destinationAci dropped) as the internal kind.
  const raw = value as unknown as Record<string, unknown>;
  return raw.kind === 'sentSync' && Object.hasOwn(raw, 'groupId')
    ? { v: 1, kind: 'groupSentSync', groupId: (raw.groupId as string).toLowerCase(), timestamp: raw.timestamp as number, content: raw.content as GroupSentSync['content'] }
    : value;
}
/** Why a document was refused: `unsupported` (a v1 document of no known kind, e.g. appearance) or `malformed`. */
export function refusalOf(bytes: Uint8Array): 'unsupported' | 'malformed' {
  const value = parse(bytes);
  return isObject(value) && value.v === syncDocumentVersion && typeof value.kind === 'string'
    && !knownKinds.includes(value.kind) ? 'unsupported' : 'malformed';
}
/**
 * The padded canonical bytes of one event; throws unless the event is itself a valid closed document. MSGR-18.6-DESKTOP: a
 * nicknameSync is written in the producer's fixed key order (nicknameFieldOrder), byte for byte its vectors.
 */
export function encodeAccountDocument(event: LinkedEvent): Buffer {
  if (event.kind === 'nicknameSync' && !valid(event)) throw new Error('account event refused');
  const json = event.kind === 'nicknameSync'
    ? JSON.stringify(Object.fromEntries(nicknameFieldOrder.map((k) => [k, (event as Record<string, unknown>)[k]])))
    : canonicalJson(event.kind === 'groupSentSync' ? { ...event, kind: 'sentSync' } : event);
  if (!valid(JSON.parse(json))) throw new Error('account event refused');
  return pad(Buffer.from(json, 'utf8'));
}

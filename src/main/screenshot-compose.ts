import type { LinkedEvent } from './account-sync-codec.js';
import type { EmitResult } from './account-sync.js';
import type { ChatMember, Chats } from './chats.js';
import type { DeviceStore } from './device-store.js';
import type { GroupRecord } from './groups-codec.js';
import type { GroupsClient } from './groups-ports.js';
import type { Groups } from './groups.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { ScreenshotsPort } from './messages-api.js';
import type { PinLane } from './pins.js';
import { screenshotBoundary } from './screenshot-boundary.js';
import { createScreenshotLock } from './screenshot-lock.js';
import { createScreenshotPolicy } from './screenshot-policy.js';
import { createScreenshotState } from './screenshot-state.js';
import { createScreenshotShield, type ShieldWindow } from './screenshot-window.js';
import type { MessageSearch } from './search-api.js';

/**
 * main.ts's ONE composition of the screenshot requirement (MSGR-33.11-DESKTOP), kept here so main.ts gains no logic: the sealed state
 * (screenshot-state.ts), the lock rule and its feedback (screenshot-lock.ts), the policy service (screenshot-policy.ts), the
 * messages.ts `screenshots` port, the screenshots.* handlers (only while linked) and the boundaries' injected lock readers:
 *   - lockedRef(chatRef) / lockedMessage(messageRef) / lockedMember(member): the ONE port every content boundary asks (searchLocks:
 *     search-boundary.ts's form of it); MSGR-33.12-DESKTOP: lockedRef also turns the window's content protection ON when the chat's
 *     requirement applies on a computer that can block screenshots (screenshot-window.ts), before its content is answered;
 *   - observed(groupId, record): groups-ports.ts httpsGroups' `seen` hook for EVERY decoded GET record (never awaited);
 *   - resume(): the first evaluation after link and initial state, and every reconnect (the lock reports; it adds no relay request).
 * Every dependency is a getter, so a wipe that recomposes messages / groups / accountSync is followed without recomposing this.
 */
export interface ScreenshotComposeDeps {
  store(): DeviceStore | null;
  context(): LinkedDeviceContext;
  platform(): string;
  chats(): Pick<Chats, 'members' | 'listedChat'>;
  search(): MessageSearch;
  lane(): PinLane | null;
  emit(event: LinkedEvent): Promise<EmitResult>;
  client(): GroupsClient | null;
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  groups(): Groups;
  now(): number;
  /** The workspace window (main.ts: mainWindow), or null; a BrowserWindow satisfies ShieldWindow structurally (MSGR-33.12-DESKTOP). */
  window(): ShieldWindow | null;
}
export function composeScreenshots(deps: ScreenshotComposeDeps) {
  const state = createScreenshotState({ store: () => deps.store() });
  // MSGR-33.12-DESKTOP: the window's content protection; a request to turn it on that fails locks the chat instead (`held`: fail closed).
  const shield = createScreenshotShield({ window: () => deps.window() });
  const lock = createScreenshotLock({ state, platform: () => deps.platform(), members: () => deps.chats().members(),
    listed: (chatRef) => deps.chats().listedChat(chatRef), history: () => deps.search(), lane: () => deps.lane(), held: () => !shield.failed() });
  const policy = createScreenshotPolicy({ state, lock, store: () => deps.store(), context: () => deps.context(), members: () => deps.chats().members(),
    emit: (event) => deps.emit(event), lane: () => deps.lane(), client: () => deps.client(), exclusive: (work) => deps.exclusive(work), history: () => deps.search(),
    groups: () => deps.groups(), now: () => deps.now() });
  const linked = () => deps.context().state === 'ready-for-initial-sync';
  // MSGR-33.12-DESKTOP: the window's content protection. Eager ON: the one reader every content boundary asks before message content leaves
  // main (lockedRef) also asks for protection when the chat's requirement applies here, so it is requested before the content is answered;
  // only the renderer's screenshots.status report ever turns it off. A failed apply makes lock.lockedRef answer LOCKED (fail closed).
  const lockedRef = (chatRef: string): boolean => { if (linked() && lock.shields(chatRef)) shield.apply(true); return lock.lockedRef(chatRef); };
  /** The port messages.ts receives with (REQUIRED there, so no composition can leave the feature silently dormant). */
  const port: ScreenshotsPort = {
    received: (aci, doc) => policy.received(aci, doc),
    lockReceived: (aci, deviceId, doc) => lock.lockReceived(aci, deviceId, doc),
    relearn: (aci, timestamp) => policy.relearn(aci, timestamp),
    ownRequired: (peerAci) => policy.ownRequired(peerAci),
  };
  Object.freeze(port);
  return Object.freeze({
    state, lock, policy, port,
    boundary: screenshotBoundary(() => (linked() ? policy : null), shield, lock),
    lockedRef,
    lockedMessage: (messageRef: string) => lock.lockedMessage(messageRef),
    lockedMember: (member: ChatMember) => lock.lockedConversation(member),
    /** MSGR-33.12-DESKTOP: the chat's requirement applies (locked or shielded): the chat list's draft preview and reaction-notify.ts's body redact on it. */
    redactedMember: (member: ChatMember) => lock.requires(member),
    /** search-boundary.ts's reader: one chat, the subset of a list already built whose hits stay out (MSGR-33.12-DESKTOP: locked OR shielded,
     *  since the search panel may show them while no protected chat is shown), and the stamp its snapshots re-check against. */
    searchLocks: Object.freeze({ ref: lockedRef, among: (list: () => readonly ChatMember[]) => lock.requiredAmong(list), stamp: () => lock.stamp() }),
    observed: (groupId: string, record: GroupRecord) => policy.observed(groupId, record),
    resume: () => { if (linked()) void lock.resume(); },
    settled: async () => { await policy.settled(); await lock.settled(); await state.settled(); },
  });
}

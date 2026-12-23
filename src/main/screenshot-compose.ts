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
import { screenshotProtectionAvailable } from './screenshot-protection.js';
import { lockTitle, unverifiedLockTitle } from './screenshot-security.js';
import { createScreenshotState } from './screenshot-state.js';
import { createScreenshotShield, type ShieldWindow } from './screenshot-window.js';
import type { MessageSearch } from './search-api.js';
import { composeDisplayDecision, protectBeforeShow, revealProtected, withheldReason, type DisplayDeps, type RevealWindow } from './window-protection.js';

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
export interface ScreenshotComposeDeps extends Partial<Omit<DisplayDeps, 'app'>> {
  /** MSGR-16.3-DESKTOP: this build (main.ts: app.getVersion()); with the host it is the identity the MSGR-12.2 display decision runs over. Tests may also
   *  inject `report` / `identity` / `records` (read on every decision), never main.ts. */
  app: DisplayDeps['app'];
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
  /** MSGR-15.12-DESKTOP, REQUIRED (a composition cannot leave the feature dormant): a DISPLAY screen share of a call runs now (main.ts: call.shares.capturingDisplay()). A throw reads as capturing. */
  capturing(): boolean;
}
export function composeScreenshots(deps: ScreenshotComposeDeps) {
  const state = createScreenshotState({ store: () => deps.store() });
  // MSGR-33.12-DESKTOP: the window's content protection; a request to turn it on that fails locks the chat instead (`held`: fail closed).
  const shield = createScreenshotShield({ window: () => deps.window() });
  // MSGR-16.3-DESKTOP: the MSGR-12.2 decision (observed AND certified; production: baseline + no records = always withheld) gates protected rendering.
  const display = composeDisplayDecision(deps);
  // MSGR-15.12-DESKTOP: while a display share runs (and fail closed on a throw or a non-boolean) the window's protection is NOT held: the lock's one `held` port
  // then makes every reader (lockedRef, lockedMessage, lockedConversation, among, the search locks) answer a chat whose requirement applies as LOCKED, so no
  // protected chat's content leaves main while the screen is being captured. It lifts the moment the share ends. No peer is told (the feedback reads the platform alone).
  const capturing = (): boolean => { try { return deps.capturing() !== false; } catch { return true; } };
  const lock = createScreenshotLock({ state, platform: () => deps.platform(), members: () => deps.chats().members(),
    listed: (chatRef) => deps.chats().listedChat(chatRef), history: () => deps.search(), lane: () => deps.lane(), held: () => !shield.failed() && !capturing(), certified: () => display.certified() });
  /** Why protected rendering is withheld now (null = it may render); the flag only chooses the copy. */
  const reasonNow = () => { try { return withheldReason(screenshotProtectionAvailable(deps.platform()), !shield.failed(), display.decision()); } catch { return 'unverified' as const; } };
  const titleNow = () => (reasonNow() === 'unsupported' ? lockTitle : unverifiedLockTitle);
  const policy = createScreenshotPolicy({ state, lock, store: () => deps.store(), context: () => deps.context(), members: () => deps.chats().members(),
    emit: (event) => deps.emit(event), lane: () => deps.lane(), client: () => deps.client(), exclusive: (work) => deps.exclusive(work), history: () => deps.search(),
    groups: () => deps.groups(), now: () => deps.now(), lockTitle: titleNow });
  const marks = new WeakMap<object, object>();
  const linked = () => deps.context().state === 'ready-for-initial-sync';
  // MSGR-33.12-DESKTOP: the window's content protection. Eager ON: the one reader every content boundary asks before message content leaves
  // main (lockedRef) also asks for protection when the chat's requirement applies here, so it is requested before the content is answered;
  // MSGR-16.3-DESKTOP: nothing turns it off any more (the floor: screenshot-boundary.ts, protectWindow()). A failed apply makes lock.lockedRef answer LOCKED (fail closed).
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
    boundary: screenshotBoundary(() => (linked() ? policy : null), shield, lock, titleNow),
    /** MSGR-16.3-DESKTOP: the display decision, the reason copy and the ONE shield every sensitive window protects and reveals through (a second shield on a window desyncs its WeakMap). */
    display, withheldReason: reasonNow,
    protectWindow: () => protectBeforeShow(shield),
    reveal: (win: RevealWindow) => revealProtected(win, shield),
    lockedRef,
    lockedMessage: (messageRef: string) => lock.lockedMessage(messageRef),
    lockedMember: (member: ChatMember) => lock.lockedConversation(member),
    /** MSGR-33.12-DESKTOP: the chat's requirement applies (locked or shielded): the chat list's draft preview and reaction-notify.ts's body redact on it. */
    redactedMember: (member: ChatMember) => lock.requires(member),
    /** search-boundary.ts's reader: one chat, the subset of a list already built whose hits stay out (MSGR-33.12-DESKTOP: locked OR shielded,
     *  since the search panel may show them while no protected chat is shown), and the stamp its snapshots re-check against. */
    searchLocks: Object.freeze({ ref: lockedRef, among: (list: () => readonly ChatMember[]) => lock.requiredAmong(list), stamp: (): unknown => {
      const s = lock.stamp();
      if (!capturing() || typeof s !== 'object' || s === null) return s;
      let marked = marks.get(s); // a snapshot built before a share began re-checks once it does (and again once it ends: the plain stamp returns)
      if (!marked) { marked = Object.freeze({ capturing: true, state: s }); marks.set(s, marked); }
      return marked;
    } }),
    /** MSGR-15.12-DESKTOP: the workspace window's content protection is on now (a protected chat is shown); the call's share policy asks it. */
    shielded: () => shield.current(),
    observed: (groupId: string, record: GroupRecord) => policy.observed(groupId, record),
    resume: () => { if (linked()) void lock.resume(); },
    settled: async () => { await policy.settled(); await lock.settled(); await state.settled(); },
  });
}

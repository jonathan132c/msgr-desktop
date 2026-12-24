import { chatRef, type Chats, type ChatMember, type ChatsStore } from './chats.js';
import { createMessageNotifier, platformActions, type CloseReason, type MessageNotification, type MessageNotifier, type NotifyHandle } from './message-notify.js';
import type { NotifyLevel } from './chat-mute.js';
import { notifyBoundary } from './notify-boundary.js';
import { levelLabelsText, levelsText, stateNotes } from './notification-security.js';
import { contentLevels, createNotificationSettings, type NotificationSettings } from './notification-settings.js';
import { createReactionNotifier, type ReactionNotifier } from './reaction-notify.js';
import type { Receipts } from './receipts.js';
import type { MessageSearch } from './search.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * MSGR-16.6-DESKTOP: the ONE composition of OS notifications, called by main.ts and by the test harness alike, so no test duplicates the
 * wiring: the MSGR-19.6 reaction notifier (moved here from main.ts, behaviour unchanged), the message notifier (message-notify.ts), this
 * computer's content setting (notification-settings.ts) and the capability boundary (notify.next, notifications.status / set). The
 * Electron `Notification` is reached only through the structural adapter below (no renderer permission, nothing logs):
 * it reads both of Electron's event shapes for a reply ((event, text) or {reply}) and a button ((event, index) or {actionIndex}), the way
 * call-ring.ts reads an action. Nothing here decides what a notification says: that is message-notify.ts / reaction-notify.ts.
 * NAMED GAP: bindPower's powerMonitor `lock-screen` is emitted on macOS and Windows only, so on Linux the screen lock does not hide
 * message notifications (the same gap as media-protection.ts); no Linux lock signal is invented here.
 * MSGR-11.291-DESKTOP (review nits of MSGR-16.6): notifications.set answered `saved` also tells the message notifier the level changed (nit 1:
 * what revealed more than the new level closes, `level`; nothing is reposted); historyChanged() is main.ts's search
 * `changed` signal (nit 2: a deleted message's notification closes, `deleted`); the notifier reads ONE listed row through
 * chats.listedMember (nit 3); one OS lock that reaches lockChanged twice closes and reposts once (nit 5, in message-notify.ts).
 */
export interface ElectronNotificationLike { show(): void; close(): void; on(event: string, listener: (...args: unknown[]) => void): unknown }
export interface ElectronNotificationCtor { new (options: Record<string, unknown>): ElectronNotificationLike; isSupported(): boolean }
export interface NotificationComposeDeps {
  platform(): string;
  /** The workspace window is shown, not minimized and focused. */
  focused(): boolean;
  Notification: ElectronNotificationCtor;
  chats(): Pick<Chats, 'members' | 'pending' | 'memberNames' | 'listedMember'>;
  search(): Pick<MessageSearch, 'quotable' | 'holds' | 'chatStamp' | 'holdsMany'> | null;
  store(): ChatsStore | null;
  /** attachments.ts attachmentKind over the open store. */
  attachmentKind(messageRef: string): 'image' | 'file' | null;
  /** screenshots.redactedMember: a locked or protected chat. */
  redacted(member: ChatMember): boolean;
  /** MSGR-16.7-DESKTOP, REQUIRED: what a listed chat does with a message NOW (chat-mute-service.ts notify), read at alert time by BOTH notifiers. */
  chatNotify(member: ChatMember): NotifyLevel;
  /** The app lock holds now (app-lock.ts). */
  appLocked(): boolean;
  /** The app lock OR the screen lock holds now (media-protection.ts reasons().locked). */
  locked(): boolean;
  /** messages.send, the composer's own path. */
  messages(): { send(rowRef: string, text: string, quoteRef?: string): Promise<unknown> } | null;
  receipts(): Pick<Receipts, 'markRead'> | null;
  timer(fn: () => void, ms: number): () => void;
  now(): number;
  /** The workspace window to the front (call-ring.ts surfaceWindow). */
  surface(): void;
  /** Optional, content-free close reasons (a test seam). */
  closed?(chatRef: string, reason: CloseReason): void;
}
export interface PowerEvents { on(event: string, listener: () => void): unknown }
export interface Notifications {
  readonly reactions: ReactionNotifier;
  readonly messages: MessageNotifier;
  readonly settings: NotificationSettings;
  /** notify.next, notifications.status and notifications.set. */
  readonly boundary: CapabilityHandlersFor<'notify.next' | 'notifications.status' | 'notifications.set'>;
  /** messages.read's receipts: an in-app read also closes that chat's notification. */
  receipts(get: () => Pick<Receipts, 'markRead'> | null): () => Pick<Receipts, 'markRead'> | null;
  /**
   * The app lock's subscriber: a lock closes every shown notification and says only "New message". MSGR-11.291-DESKTOP nit 5: with the app
   * lock armed ONE OS lock reaches the notifier twice (app-lock-compose's lock-screen to its subscribers, and bindPower below); the second
   * is a no-op because every tracked notification is already a lock copy (message-notify.ts), so main.ts's two bindings stay as they are.
   */
  lockChanged(locked: boolean): void;
  /** The OS screen lock (powerMonitor `lock-screen`) is the same trigger (the second one of nit 5's pair). */
  bindPower(power: PowerEvents): void;
  /** MSGR-11.291-DESKTOP nit 2: the encrypted history changed (main.ts's search `changed`): a deleted message's notification closes. Never throws. */
  historyChanged(): void;
  /** A wiped group's notifications. */
  cancel(refs: readonly string[]): void;
  /** MSGR-16.7-DESKTOP: a mute was applied on this computer: that chat's live notifications and pending in-window items close. */
  muted(ref: string): void;
  /** Unlink, wipe or idle expiry. */
  reset(): void;
}

/** A reply's text from Electron's `reply` event: (event, text) or {reply}. */
const replyOf = (args: unknown[]): string | undefined => {
  for (const a of args) {
    if (typeof a === 'string') return a;
    const r = (a as { reply?: unknown } | null)?.reply;
    if (typeof r === 'string') return r;
  }
  return undefined;
};
/** A button's index from Electron's `action` event: (event, index) or {actionIndex}. */
const indexOf = (args: unknown[]): number | undefined => {
  for (const a of args) {
    if (Number.isInteger(a)) return a as number;
    const i = (a as { actionIndex?: unknown } | null)?.actionIndex;
    if (Number.isInteger(i)) return i as number;
  }
  return undefined;
};

export function composeNotifications(deps: NotificationComposeDeps): Notifications {
  const settings = createNotificationSettings({ store: deps.store });
  const reactions = createReactionNotifier({ members: () => deps.chats().members(), history: () => deps.search() as Pick<MessageSearch, 'quotable'> | null,
    locked: (member) => deps.appLocked() || deps.redacted(member), generic: () => deps.appLocked(), // MSGR-16.2: a locked app names nothing; MSGR-33.11/33.12: a locked or protected chat's body is "New message"
    attachmentKind: deps.attachmentKind, focused: deps.focused, muted: (member) => deps.chatNotify(member) !== 'all',
    notify: (title, body) => { if (!deps.Notification.isSupported()) return undefined; const n = new deps.Notification({ title, body }); n.show(); return n; } });
  const adapt = (options: MessageNotification): NotifyHandle | null => {
    const n = new deps.Notification({ ...options, ...(options.actions ? { actions: options.actions.map((a) => ({ ...a })) } : {}) });
    n.show();
    return Object.freeze({
      close: () => n.close(),
      on: (event: 'reply' | 'action' | 'click', listener: (arg?: unknown) => void) => {
        if (event === 'reply') n.on('reply', (...args) => listener(replyOf(args)));
        else if (event === 'action') n.on('action', (...args) => listener(indexOf(args)));
        else n.on('click', () => listener());
      },
    });
  };
  const messages = createMessageNotifier({ members: () => deps.chats().members(), member: (id) => deps.chats().listedMember(chatRef(id)), pending: () => deps.chats().pending(), history: deps.search, attachmentKind: deps.attachmentKind,
    names: (acis) => deps.chats().memberNames(acis), level: () => settings.read().level, focused: deps.focused, locked: deps.locked, redacted: deps.redacted, chatNotify: deps.chatNotify,
    platform: () => platformActions(deps.platform()), supported: () => deps.Notification.isSupported(), notify: adapt,
    send: (ref, text) => { const m = deps.messages(); return m ? m.send(ref, text, '') : Promise.reject(new Error('messages unavailable')); },
    markRead: (ref) => { const r = deps.receipts(); return r ? r.markRead(ref) : Promise.reject(new Error('receipts unavailable')); },
    surface: deps.surface, timer: deps.timer, now: deps.now, ...(deps.closed ? { closed: deps.closed } : {}) });
  const boundary = Object.freeze({
    ...notifyBoundary(() => reactions),
    'notifications.status': () => {
      const r = settings.read(), state = r.intact && deps.store() !== null ? 'ready' as const : 'unavailable' as const;
      return { schemaVersion: 1, level: r.level, levels: levelsText, labels: levelLabelsText, state, note: stateNotes[state] };
    },
    'notifications.set': async ({ level }: { level: string }) => {
      const known = contentLevels.find((l) => l === level);
      if (!known) return { schemaVersion: 1, done: false, state: 'unavailable' as const };
      const before = settings.read();
      if (before.intact && deps.store() !== null && before.level === known) return { schemaVersion: 1, done: true, state: 'unchanged' as const };
      const saved = await settings.save(known).catch(() => false);
      if (saved) messages.levelChanged(); // MSGR-11.291-DESKTOP nit 1: only a kept change; unchanged / unavailable answers close nothing
      return { schemaVersion: 1, done: saved, state: saved ? 'saved' as const : 'unavailable' as const };
    },
  });
  return Object.freeze({
    reactions, messages, settings, boundary,
    receipts: (get: () => Pick<Receipts, 'markRead'> | null) => () => {
      const r = get();
      return r && Object.freeze({ markRead: async (chatRef: string) => { const ok = await r.markRead(chatRef); if (ok) messages.read(chatRef); return ok; } });
    },
    lockChanged: (locked: boolean) => messages.lockChanged(locked),
    bindPower: (power: PowerEvents) => { power.on('lock-screen', () => messages.lockChanged(true)); },
    historyChanged: () => messages.historyChanged(),
    cancel: (refs: readonly string[]) => { reactions.cancel(refs); messages.cancel(refs); },
    muted: (ref: string) => { reactions.cancel([ref]); messages.cancel([ref]); },
    reset: () => { reactions.reset(); messages.reset(); },
  });
}

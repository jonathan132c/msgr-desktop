import type { NotifyLevel } from './chat-mute.js';
import type { ChatMember, RequestMember } from './chats.js';
import { maxSendLength } from './messages-codec.js';
import { messageNotifyCopy } from './notification-security.js';
import type { ContentLevel } from './notification-settings.js';
import { someoneLabel, unknownLabel } from './quotes.js';
import { messageRef, type MessageSearch } from './search.js';

/**
 * Message notifications (MSGR-16.6-DESKTOP), main process only; PURE policy over injected ports (no electron import; nothing logs).
 * messages.ts hands over, through its optional `messageNotify` port, every FRESH incoming message it recorded (a duplicate, a replay of a
 * known guid, a deleted message, an edit, a reaction, typing and an imported history never reach it); everything shown is RE-DERIVED here
 * from storage (the chat from the list, the text and attachment kind from the encrypted history), never taken from the relay.
 *   - WHAT, by this computer's content level (notification-settings.ts): nameAndMessage = the chat's title (a group: the group's title) and
 *     the text (a group: "<sender>: <text>"; an image "Photo", any other file "File"); name = the title and "New message"; nothing =
 *     "Messenger" / "New message". A view-once, empty or protected (screenshot-locked) message always says "New message". A message
 *     REQUEST (an unaccepted chat) says the sender's name and "New message" at the most. Locked (the app lock OR the screen lock): the
 *     generic copy whatever the level, with no action. NAMED GAP: on Linux the screen lock does not hide message notifications, because
 *     Electron emits no powerMonitor lock-screen event there (the same gap as media-protection.ts).
 *   - MUTE and MENTIONS-ONLY (MSGR-16.7-DESKTOP): a LISTED chat's level is asked at alert time through the REQUIRED `chatNotify` port (chat-mute.ts: `muted` while a
 *     mute runs, `mentions` for a mentions-only group, else `all`; a throw or an unknown word reads `muted`). `muted` posts nothing; `mentions` posts only when
 *     messages.ts says the message validly mentions this account (`mentioned`). Neither closes or supersedes the chat's live notification and neither arms a timer;
 *     a request has no preference. A lock re-posts no generic replacement for a chat that is `muted` now. Everything after the gate (levels, lock copy, actions) is unchanged.
 *   - GROUPED by chat: at most ONE live notification per chat row; a newer message closes the previous handle (superseded) and posts
 *     one for the latest. At most maxTracked rows are tracked (the oldest closed). The window shown AND focused posts none (the in-window
 *     surfaces are the user's).
 *   - LOCK: lockChanged(true) closes every tracked handle and posts ONE silent generic replacement per chat with no actions; it is ONE
 *     way (unlocking never re-reveals), and every handle of an older generation is inert, so a protected reply can never be sent
 *     through a notification that was shown before the lock.
 *   - ACTIONS (Reply where the platform has a reply field, Mark as read): a pure platform table; an unsupported action is OMITTED (no
 *     `actions` / `hasReply` key at all, never an empty or disabled one). A generic post, a request and a locked state carry none. Every
 *     handle is {chatRef, generation, spent}: an event on a handle that is not the chat's current live one, is spent, or is of an older
 *     generation is inert; reply / Mark as read run at most once per handle and re-check at action time (not locked, the chat still a
 *     LISTED row, a non-empty reply of at most maxSendLength), then go through the SAME send / markRead paths the renderer uses
 *     (messages.send: the blocked / group rules stay there; receipts.markRead: a read receipt only with the synced setting on in an
 *     accepted, unblocked direct chat). A refused action drops the reply text and sends nothing. A click only surfaces the window.
 *   - EXPIRY: a shown message with an expiry arms ONE cancellable timer that closes it then (reason `expired`); an expiry further than
 *     maxTimerMs away re-arms in links of at most maxTimerMs, only one link live at a time.
 */
export const maxTracked = 32;
/** Node's setTimeout limit (2^31-1 ms); a longer expiry (the 4-week timer) is armed as a chain of links no longer than this. */
export const maxTimerMs = 2147483647;
export type CloseReason = 'superseded' | 'locked' | 'expired' | 'replied' | 'read' | 'cancelled' | 'refused';
export type NotifyAction = { type: 'button'; text: string };
export type MessageNotification = Readonly<{ title: string; body: string; silent?: true; hasReply?: true; replyPlaceholder?: string; actions?: NotifyAction[] }>;
/** The shown notification as far as this module drives it (the compose adapter normalizes Electron's event shapes). */
export interface NotifyHandle { close(): void; on(event: 'reply' | 'action' | 'click', listener: (arg?: unknown) => void): void }
export interface PlatformActions { readonly reply: boolean; readonly markRead: boolean }
/** The actions a platform's notifications have: macOS a reply field and buttons, Windows buttons, anything else none. */
export const platformActions = (platform: string): PlatformActions => (platform === 'darwin' ? { reply: true, markRead: true } : platform === 'win32' ? { reply: false, markRead: true } : { reply: false, markRead: false });

export interface MessageNotifyPorts {
  /** The chats listed now (chats.ts members()). */
  members(): readonly ChatMember[];
  /** The message requests listed now (chats.ts pending()). */
  pending(): readonly RequestMember[];
  /** The encrypted history (search.ts), or null. */
  history(): Pick<MessageSearch, 'quotable' | 'holds'> | null;
  /** The message's attachment kind from its sealed pointer record (attachments.ts attachmentKind): null = no attachment; throws on an unreadable one. */
  attachmentKind(messageRef: string): 'image' | 'file' | null;
  /** How a group names these senders (chats.ts memberNames). */
  names(acis: readonly string[]): ReadonlyMap<string, string>;
  /** This computer's content level (notification-settings.ts read(): an unreadable record already reads `nothing`). */
  level(): ContentLevel;
  /**
   * MSGR-16.7-DESKTOP, REQUIRED (a missing gate could never fail loudly): what the LISTED chat does with a message NOW (chat-mute.ts via
   * chat-mute-service.ts notify), read at alert time. A throw or a word outside all | mentions | muted reads `muted`.
   */
  chatNotify(member: ChatMember): NotifyLevel;
  /** The app window is shown and focused (main.ts's rule). */
  focused(): boolean;
  /** The app lock OR the screen lock holds now (media-protection.ts reasons().locked). A throw counts as locked. */
  locked(): boolean;
  /** screenshots.redactedMember: a locked or protected chat. A throw counts as protected. */
  redacted(member: ChatMember): boolean;
  /** Which actions this platform's notifications have. */
  platform(): PlatformActions;
  /** Notification.isSupported(): false posts nothing at all. */
  supported(): boolean;
  /** Shows ONE notification; null when it could not be made. */
  notify(options: MessageNotification): NotifyHandle | null;
  /** messages.send(chatRef, text, ''): the SAME path the composer takes. */
  send(chatRef: string, text: string): Promise<unknown>;
  /** receipts.markRead(chatRef): the SAME path an in-app read takes. */
  markRead(chatRef: string): Promise<unknown>;
  /** The workspace window to the front (call-ring.ts surfaceWindow). */
  surface(): void;
  /** A cancellable one-shot timer (the expiry close); REQUIRED so an expiry cannot sit dormant. */
  timer(fn: () => void, ms: number): () => void;
  now(): number;
  /** Optional, content-free: a notification was closed and why (a diagnostics / test seam). */
  closed?(chatRef: string, reason: CloseReason): void;
}
export interface MessageNotifier {
  /**
   * messages.ts record(): one FRESH incoming message. Never throws. MSGR-16.7-DESKTOP: `mentioned` is REQUIRED, the valid-mention signal
   * messages.ts derives from the decrypted document (a GROUP text naming this account): a `mentions` chat alerts only when it is true, a
   * `muted` chat never does, and neither case closes or supersedes the chat's live notification or arms a timer.
   */
  received(conversationId: string, authorAci: string, timestamp: number, mentioned: boolean): void;
  /** A lock engaged or released (app lock or screen lock). One way: only `true` acts. */
  lockChanged(locked: boolean): void;
  /** The chat `chatRef` was read in the app: its notification closes. */
  read(chatRef: string): void;
  /** Closes the notifications of these chat rows (a wiped group). */
  cancel(refs: readonly string[]): void;
  /** Closes everything and makes every old handle inert (a wipe, unlink or idle expiry). */
  reset(): void;
}

type Live = { chatRef: string; generation: number; spent: boolean; closed: boolean; handle: NotifyHandle; cancel: (() => void) | null;
  reply: boolean; markRead: boolean; expiresAt: number | null };

export function createMessageNotifier(ports: MessageNotifyPorts): MessageNotifier {
  const live = new Map<string, Live>();
  let generation = 0;
  const safe = <T>(fn: () => T, doubt: T): T => { try { return fn(); } catch { return doubt; } };
  const isLocked = () => safe(() => ports.locked() === true, true);
  /** MSGR-16.7-DESKTOP: the listed chat's level now; anything but the three closed words (a throw included) reads `muted`. */
  const chatLevel = (member: ChatMember): NotifyLevel => { const w = safe<unknown>(() => ports.chatNotify(member), 'muted'); return w === 'all' || w === 'mentions' ? w : 'muted'; };
  const close = (rec: Live, reason: CloseReason) => {
    if (rec.closed) return;
    rec.closed = true;
    if (live.get(rec.chatRef) === rec) live.delete(rec.chatRef);
    try { rec.cancel?.(); } catch { /* an armed timer that cannot be cancelled is inert: the record is closed */ }
    rec.cancel = null;
    try { rec.handle.close(); } catch { /* a notification already gone */ }
    safe(() => ports.closed?.(rec.chatRef, reason), undefined);
  };
  const current = (rec: Live) => !rec.closed && !rec.spent && rec.generation === generation && live.get(rec.chatRef) === rec;
  /** Runs one action once: re-checks the lock and the listed row now, then the shared send / read path; closes the notification either way. */
  const act = async (rec: Live, reason: 'replied' | 'read', run: (member: ChatMember) => Promise<unknown>) => {
    if (!current(rec)) return;
    rec.spent = true;
    try {
      const member = isLocked() ? undefined : ports.members().find((m) => m.row.ref === rec.chatRef);
      if (!member) { close(rec, 'refused'); return; }
      await run(member);
    } catch { /* a failed action changes nothing else */ }
    close(rec, reason);
  };
  /** Shows `options` for `chatRef`, replacing its live one; tracks the handle and arms its expiry. */
  const post = (chatRef: string, options: MessageNotification, reply: boolean, markRead: boolean, expiresAt: number | null) => {
    const old = live.get(chatRef);
    if (old) close(old, 'superseded');
    const handle = ports.notify(options);
    if (!handle) return;
    const rec: Live = { chatRef, generation, spent: false, closed: false, handle, cancel: null, reply, markRead, expiresAt };
    live.set(chatRef, rec);
    if (live.size > maxTracked) { const oldest = live.values().next().value as Live; close(oldest, 'cancelled'); }
    handle.on('click', () => { if (!current(rec)) return; safe(() => ports.surface(), undefined); });
    if (markRead) handle.on('action', (index) => { if (index === 0) void act(rec, 'read', (m) => ports.markRead(m.row.ref)); });
    if (reply) handle.on('reply', (text) => {
      const t = typeof text === 'string' ? text.trim() : '';
      if (t === '' || t.length > maxSendLength) { if (current(rec)) { rec.spent = true; close(rec, 'refused'); } return; }
      void act(rec, 'replied', (m) => ports.send(m.row.ref, t));
    });
    if (expiresAt !== null) {
      // A chain of links of at most maxTimerMs (Node clamps a longer setTimeout to 1 ms); each link re-checks the time left.
      const arm = () => {
        const left = expiresAt - ports.now();
        rec.cancel = ports.timer(() => { rec.cancel = null; if (rec.closed) return; if (left > maxTimerMs) arm(); else close(rec, 'expired'); }, Math.max(0, Math.min(left, maxTimerMs)));
      };
      arm();
    }
  };
  /** The options for the actions this post may carry. */
  const withActions = (base: { title: string; body: string }, actionable: boolean): { options: MessageNotification; reply: boolean; markRead: boolean } => {
    const p = ports.platform(), reply = actionable && p.reply, markRead = actionable && p.markRead;
    return { reply, markRead, options: Object.freeze({ ...base, ...(reply ? { hasReply: true as const, replyPlaceholder: messageNotifyCopy.replyPlaceholder } : {}),
      ...(markRead ? { actions: [{ type: 'button' as const, text: messageNotifyCopy.markRead }] } : {}) }) };
  };
  const generic = { title: messageNotifyCopy.genericTitle, body: messageNotifyCopy.genericBody };

  /** The text a nameAndMessage notification carries for one live message of a listed chat. */
  function bodyOf(member: ChatMember, authorAci: string, mref: string, text: string, opaque: boolean): string {
    if (opaque || safe(() => ports.redacted(member), true)) return messageNotifyCopy.genericBody;
    const kind = ports.attachmentKind(mref);
    if (kind !== null) return kind === 'image' ? messageNotifyCopy.photo : messageNotifyCopy.file;
    if (text.trim() === '') return messageNotifyCopy.genericBody;
    if (member.row.kind !== 'group') return text;
    const sender = ports.names([authorAci]).get(authorAci) || someoneLabel;
    return `${sender}: ${text}`;
  }

  return Object.freeze({
    received(conversationId: string, authorAci: string, timestamp: number, mentioned: boolean) {
      try {
        if (ports.focused() || !ports.supported()) return;
        const member = ports.members().find((m) => m.id === conversationId), request = member ? undefined : ports.pending().find((p) => p.id === conversationId);
        const chatRef = member?.row.ref ?? request?.ref;
        if (!chatRef) return;
        // MSGR-16.7-DESKTOP: a listed chat's mute / mentions-only, before anything is read or shown (a request has no preference).
        if (member) { const level = chatLevel(member); if (level === 'muted' || (level === 'mentions' && mentioned !== true)) return; }
        const mref = messageRef(conversationId, `${authorAci}:${timestamp}`), history = ports.history();
        if (!history) return;
        const found = history.quotable(chatRef, mref), opaque = found === null;
        if (opaque && !history.holds(chatRef, mref)) return; // not live (deleted, expired or never stored): nothing to show
        const expiresAt = found?.expiresAt ?? null;
        if (expiresAt !== null && expiresAt <= ports.now()) return;
        const level = ports.level(), name = (member?.row.title ?? request?.title) || unknownLabel;
        if (isLocked() || level === 'nothing') { post(chatRef, withActions(generic, false).options, false, false, expiresAt); return; }
        if (request || !member) { post(chatRef, withActions({ title: name, body: messageNotifyCopy.genericBody }, false).options, false, false, expiresAt); return; }
        const body = level === 'name' ? messageNotifyCopy.genericBody : bodyOf(member, authorAci, mref, found?.text ?? '', opaque);
        const a = withActions({ title: name, body }, true);
        post(chatRef, a.options, a.reply, a.markRead, expiresAt);
      } catch { /* fail closed: no notification */ }
    },
    lockChanged(locked: boolean) {
      if (!locked) return; // one way: unlocking never re-reveals
      try {
        generation++;
        const tracked = [...live.values()], focused = safe(() => ports.focused(), false);
        for (const rec of tracked) close(rec, 'locked');
        if (focused || !safe(() => ports.supported(), false)) return;
        // MSGR-16.7-DESKTOP: a chat muted since its notification was shown gets no replacement (one muted before a lock is dropped, never re-alerted).
        const listed = safe(() => ports.members(), [] as readonly ChatMember[]);
        for (const rec of tracked) { const member = listed.find((m) => m.row.ref === rec.chatRef); if (member && chatLevel(member) === 'muted') continue; post(rec.chatRef, Object.freeze({ ...generic, silent: true as const }), false, false, rec.expiresAt); }
      } catch { /* fail closed */ }
    },
    read(chatRef: string) { const rec = live.get(chatRef); if (rec) close(rec, 'read'); },
    cancel(refs: readonly string[]) { for (const ref of refs) { const rec = live.get(ref); if (rec) close(rec, 'cancelled'); } },
    reset() { generation++; for (const rec of [...live.values()]) close(rec, 'cancelled'); },
  });
}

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
 *   - REVIEW NITS (MSGR-11.291-DESKTOP): nit 1 levelChanged() closes (reason `level`) every live notification that revealed MORE than
 *     the level now allows, with no replacement (raising the level touches nothing; the next message shows at the new level); nit 2
 *     historyChanged() closes (reason `deleted`) a notification whose message left the encrypted history (this computer's Delete for me,
 *     the phone's deleteSync, any other removal), re-derived from holds(), never from the renderer or the relay; nit 5 a lock already in
 *     force (every tracked notification is already a lock copy) is not applied twice, so one OS lock seen through two triggers closes
 *     and reposts each chat once; nit 3 (members() built per message) is cut to one listed row through the optional `member` port.
 *   - EXPIRY: a shown message with an expiry arms ONE cancellable timer that closes it then (reason `expired`); an expiry further than
 *     maxTimerMs away re-arms in links of at most maxTimerMs, only one link live at a time.
 */
export const maxTracked = 32;
/** Node's setTimeout limit (2^31-1 ms); a longer expiry (the 4-week timer) is armed as a chain of links no longer than this. */
export const maxTimerMs = 2147483647;
export type CloseReason = 'superseded' | 'locked' | 'expired' | 'replied' | 'read' | 'cancelled' | 'refused' | 'level' | 'deleted';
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
  /**
   * MSGR-11.291-DESKTOP nit 3, optional: exactly the ChatMember members() lists for this conversation id, built from ONE read (chats.ts
   * listedMember(chatRef(id))); null = not a listed chat. Absent (a hand-built policy port): members().find as before.
   */
  member?(conversationId: string): ChatMember | null;
  /** The message requests listed now (chats.ts pending()). */
  pending(): readonly RequestMember[];
  /** The encrypted history (search.ts), or null; chatStamp / holdsMany (optional for a hand-built port) let historyChanged() skip an unchanged chat. */
  history(): (Pick<MessageSearch, 'quotable' | 'holds'> & Partial<Pick<MessageSearch, 'chatStamp' | 'holdsMany'>>) | null;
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
  /** MSGR-11.291-DESKTOP nit 1: the content level was changed: a notification that revealed more than it now allows is closed (reason `level`), not replaced. */
  levelChanged(): void;
  /** MSGR-11.291-DESKTOP nit 2: the encrypted history changed (one drain of writes): a notification whose message is gone is closed. Never throws. */
  historyChanged(): void;
  /** The chat `chatRef` was read in the app: its notification closes. */
  read(chatRef: string): void;
  /** Closes the notifications of these chat rows (a wiped group). */
  cancel(refs: readonly string[]): void;
  /** Closes everything and makes every old handle inert (a wipe, unlink or idle expiry). */
  reset(): void;
}

type Live = { chatRef: string; generation: number; spent: boolean; closed: boolean; handle: NotifyHandle; cancel: (() => void) | null;
  reply: boolean; markRead: boolean; expiresAt: number | null } & Meta;
/**
 * What a post remembers of itself (MSGR-11.291-DESKTOP): its message, how much it revealed, whether it is a lock copy (generic, no action),
 * and `stamp`, the chat's search.ts chatStamp() at the last historyChanged() that found the message still held (null = not checked yet).
 */
type Meta = { mref: string | null; level: ContentLevel; lockCopy: boolean; stamp?: readonly unknown[] | null };
/** Two chatStamp() answers name the same stored chat (element-wise identical; null never matches), call-history.ts's rule. */
const sameStamp = (a: readonly unknown[] | null | undefined, b: readonly unknown[] | null) => a != null && b !== null && a.length === b.length && a.every((v, i) => v === b[i]);
const rank: Readonly<Record<ContentLevel, number>> = Object.freeze({ nothing: 0, name: 1, nameAndMessage: 2 });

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
  /**
   * Shows `options` for `chatRef`, replacing its live one; tracks the handle and arms its expiry.
   * MSGR-11.291-DESKTOP nit 4 DECLINED (burst coalescing): grouping already keeps at most ONE notification per chat on screen (each newer
   * message closes the previous one and posts the latest at once, MSGR-16.6 AC1, pinned by message-notify.test.mjs). A debounce would hold
   * every notification on a timer and delay or drop what that AC shows now, and messages.ts (at the size gate) exposes no batch-end signal
   * to coalesce a burst without a delay; nit 3's listedMember and search.ts's derive cache bound the per-message cost instead.
   */
  const post = (chatRef: string, options: MessageNotification, reply: boolean, markRead: boolean, expiresAt: number | null, meta: Meta) => {
    const old = live.get(chatRef);
    if (old) close(old, 'superseded');
    const handle = ports.notify(options);
    if (!handle) return;
    const rec: Live = { chatRef, generation, spent: false, closed: false, handle, cancel: null, reply, markRead, expiresAt, ...meta, stamp: meta.stamp ?? null };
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
        // MSGR-11.291-DESKTOP nit 3: ONE listed row through the optional `member` port (accepted only for this conversation id), else members().find.
        // DECLINED (the rest of nit 3): the text, the attachment kind and liveness are RE-DERIVED from the encrypted history on purpose (the
        // MSGR-16.6 rule: nothing shown is taken from the relay or the caller's arguments), and search.ts's derive cache makes that read of an
        // unchanged chat read nothing from the store.
        const listed = ports.member ? safe(() => ports.member?.(conversationId) ?? null, null) : null;
        const member = listed && listed.id === conversationId ? listed : ports.members().find((m) => m.id === conversationId), request = member ? undefined : ports.pending().find((p) => p.id === conversationId);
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
        const locked = isLocked(), meta: Meta = { mref, level: 'name', lockCopy: false };
        if (locked || level === 'nothing') { post(chatRef, withActions(generic, false).options, false, false, expiresAt, { ...meta, level: 'nothing', lockCopy: locked }); return; }
        if (request || !member) { post(chatRef, withActions({ title: name, body: messageNotifyCopy.genericBody }, false).options, false, false, expiresAt, meta); return; }
        const body = level === 'name' ? messageNotifyCopy.genericBody : bodyOf(member, authorAci, mref, found?.text ?? '', opaque);
        const a = withActions({ title: name, body }, true);
        post(chatRef, a.options, a.reply, a.markRead, expiresAt, { ...meta, level: body === messageNotifyCopy.genericBody ? 'name' : 'nameAndMessage' });
      } catch { /* fail closed: no notification */ }
    },
    lockChanged(locked: boolean) {
      if (!locked) return; // one way: unlocking never re-reveals
      try {
        const tracked = [...live.values()];
        // MSGR-11.291-DESKTOP nit 5: one OS lock reaches here twice (the app lock's subscriber and the powerMonitor `lock-screen`); when every
        // tracked notification is already a lock copy (generic, no action, silent or posted while locked) there is nothing to close or repost.
        if (tracked.every((rec) => rec.lockCopy)) return;
        generation++;
        const focused = safe(() => ports.focused(), false);
        for (const rec of tracked) close(rec, 'locked');
        if (focused || !safe(() => ports.supported(), false)) return;
        // MSGR-16.7-DESKTOP: a chat muted since its notification was shown gets no replacement (one muted before a lock is dropped, never re-alerted).
        const listed = safe(() => ports.members(), [] as readonly ChatMember[]);
        for (const rec of tracked) {
          const member = listed.find((m) => m.row.ref === rec.chatRef);
          if (member && chatLevel(member) === 'muted') continue;
          post(rec.chatRef, Object.freeze({ ...generic, silent: true as const }), false, false, rec.expiresAt, { mref: rec.mref, level: 'nothing', lockCopy: true, stamp: rec.stamp });
        }
      } catch { /* fail closed */ }
    },
    levelChanged() {
      try {
        const now = safe<ContentLevel>(() => ports.level(), 'nothing'); // an unreadable record reads `nothing`
        const over = [...live.values()].filter((rec) => rank[rec.level] > rank[now]); // only what revealed MORE than the level allows now
        if (over.length === 0) return; // raising (or the same level) touches nothing
        // CLOSE only, no replacement: a new post would be one more notification the user did not ask for, and the next message shows at the new level.
        for (const rec of over) close(rec, 'level');
      } catch { /* fail closed */ }
    },
    historyChanged() {
      try {
        // MSGR-11.291-DESKTOP nit 2: search.ts bumps ONE store-wide generation before `changed`, so every derive cache is cold here. A
        // chat whose chatStamp (its manifest slot and segment record tokens) equals the one taken when its message was last found held is
        // skipped with no derive, so a write re-derives only the chats it touched (plus, once, a chat posted since the last drain; the
        // stamp is taken here, never at post time, where a write in flight could pair new tokens with a stale cached derive). The check is
        // holdsMany (keep false: it never evicts search.ts's 4-entry derive LRU), holds() only for a hand-built port; a null stamp (doubt)
        // always re-checks, and a throw or a null answer reads as gone (fail closed).
        if (live.size === 0) return;
        const history = safe(() => ports.history(), null);
        if (!history) return;
        for (const rec of [...live.values()]) {
          const ref = rec.mref;
          if (ref === null) continue;
          const stamp = safe(() => history.chatStamp?.(rec.chatRef) ?? null, null);
          if (sameStamp(rec.stamp, stamp)) continue;
          const held = safe(() => (history.holdsMany ? history.holdsMany(rec.chatRef, [ref])?.[0] === true : history.holds(rec.chatRef, ref)), false);
          if (held) rec.stamp = stamp; else close(rec, 'deleted');
        }
      } catch { /* never throws: search.ts calls this inside a finally */ }
    },
    read(chatRef: string) { const rec = live.get(chatRef); if (rec) close(rec, 'read'); },
    cancel(refs: readonly string[]) { for (const ref of refs) { const rec = live.get(ref); if (rec) close(rec, 'cancelled'); } },
    reset() { generation++; for (const rec of [...live.values()]) close(rec, 'cancelled'); },
  });
}

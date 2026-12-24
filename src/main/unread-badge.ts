/**
 * The unread count and the tray dot (MSGR-16.8-DESKTOP), pure: no electron import, nothing logs, nothing stored. The count is derived ONLY from
 * the synchronized chat state (chats.ts members(): the listed, accepted chats, whose `unreadCount` the read paths write: an incoming message,
 * Mark as read here, a read the phone synced, a disappearing expiry, Delete for me, a forgotten group), so message requests, hidden, blocked
 * and disbanded chats are excluded by the same listing rule the chat list uses. The renderer supplies nothing: no channel carries a count in.
 * Only a number and a boolean ever leave this module: no name, title or text.
 */
export interface UnreadRow { readonly row: { readonly unreadCount: number } }
export interface BadgeInput { readonly linked: boolean; readonly storeOpen: boolean; readonly total: number; readonly windowOpen: boolean }
export interface BadgeView { readonly count: number; readonly dot: boolean }

/** The sum of the listed chats' unread counts (each clamped to a non-negative whole number). */
export function unreadTotal(members: readonly UnreadRow[]): number {
  let total = 0;
  for (const m of members) {
    const n = m.row.unreadCount;
    if (Number.isFinite(n) && n > 0) total += Math.floor(n);
  }
  return Number.isSafeInteger(total) ? total : Number.MAX_SAFE_INTEGER;
}

/** Fails toward no count: unlinked, a closed store or an unusable total is 0; the dot shows only while the window is closed. */
export function badgeView(input: BadgeInput): BadgeView {
  const usable = input.linked === true && input.storeOpen === true && Number.isFinite(input.total) && input.total > 0;
  const count = usable ? Math.floor(input.total) : 0;
  return Object.freeze({ count, dot: count > 0 && input.windowOpen !== true });
}

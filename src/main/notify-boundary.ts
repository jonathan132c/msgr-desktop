import type { ReactionNotifier } from './reaction-notify.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The in-window reaction notification feed (MSGR-19.6-DESKTOP), reached only through dispatchCapability():
 *   - notify.next {} -> {found, ref, title, body}: takes the oldest reaction notification reaction-notify.ts composed while the
 *     window was focused (`found` false and '' strings when none, or with no notifier). Taking it removes it, so the toast
 *     (toasts.js) shows it at most once; an item already shown as an OS notification is never queued here.
 * Strings and the chat list's opaque row ref only: no aci, conversation or message id, emoji or key crosses. Nothing logs.
 */
export function notifyBoundary(notes: () => ReactionNotifier | null): CapabilityHandlersFor<'notify.next'> {
  return Object.freeze({
    'notify.next': () => {
      const note = notes()?.next() ?? null;
      return { schemaVersion: 1, found: note !== null, ref: note?.ref ?? '', title: note?.title ?? '', body: note?.body ?? '' };
    },
  });
}

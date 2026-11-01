import type { ChatLayoutService } from './chat-layout.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The multi-chat layout capabilities (MSGR-13.8-DESKTOP), reached only through dispatchCapability():
 *   - chats.layout {}: the restored layout, reconciled against the rows the chat list shows now: multi, the open columns as
 *     the chat list's opaque row refs joined by single spaces (column order) and the active column's index;
 *   - chats.setLayout {multi, activeIndex, refs}: persists the layout. Every ref is re-derived against the live rows in the
 *     main process (chat-layout.ts): an unknown or duplicate ref, a malformed list or an impossible index refuses the
 *     whole write (the dispatcher answers `capability refused`); `saved` is false when unlinked or the store is closed.
 * Neither sends anything, nor returns or accepts an aci, number, hash, conversation id or key: a ref is the same opaque
 * digest chats.list already gives the renderer.
 */
export function chatLayoutBoundary(layout: () => ChatLayoutService): CapabilityHandlersFor<'chats.layout' | 'chats.setLayout'> {
  return Object.freeze({
    'chats.layout': () => {
      const l = layout().restore();
      return { schemaVersion: 1, multi: l.multi, refs: l.refs.join(' '), activeIndex: l.activeIndex };
    },
    'chats.setLayout': async ({ multi, activeIndex, refs }: { multi: boolean; activeIndex: number; refs: string }) =>
      ({ schemaVersion: 1, saved: await layout().save({ multi, activeIndex, refs }) }),
  });
}

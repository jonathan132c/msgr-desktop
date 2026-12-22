import type { CallHistoryRow, CallHistoryService } from './call-history.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The call history capabilities (MSGR-15.15-DESKTOP), reached only through dispatchCapability(); shapes in call-history-security.ts.
 *   - callHistory.status {}: takes ONE snapshot of the rows the history lists now (call-history.ts view()) and answers its state, count and a
 *     revision that moves exactly when what the rows show changed (the renderer repaints only then);
 *   - callHistory.row {index}: one row of THAT snapshot (the callHistory.status call's, the chats.list pattern): the chat list's opaque row ref,
 *     a missed call's system-row message ref, the display strings and closed words. Unlinked, a closed store, an off-schema record or an
 *     index past the snapshot answers the wholly empty form: no stale row survives an unlink or a store change.
 * Nothing here sends, writes or returns an aci, callId, conversation id, SDP or key.
 */
const empty = Object.freeze({ schemaVersion: 1, found: false, chatRef: '', messageRef: '', title: '', label: '', timeLabel: '', outcome: '', direction: '', video: false });
export function callHistoryBoundary(history: () => CallHistoryService | null): CapabilityHandlersFor<'callHistory.status' | 'callHistory.row'> {
  // The snapshot is bound to the store it was read from (service.source()): an unlink or a store change refuses it at once.
  let snapshot: { service: CallHistoryService; source: object; rows: readonly CallHistoryRow[] } | null = null;
  return Object.freeze({
    'callHistory.status': () => {
      const service = history(), source = service?.source() ?? null, view = service?.view();
      if (!service || !source || !view || view.state !== 'ready') { snapshot = null; return { schemaVersion: 1, state: 'unavailable', count: 0, revision: 0 }; }
      snapshot = { service, source, rows: view.rows };
      return { schemaVersion: 1, state: 'ready', count: view.rows.length, revision: view.revision };
    },
    'callHistory.row': ({ index }: { index: number }) => {
      const service = history();
      const row = snapshot !== null && snapshot.service === service && snapshot.source === service.source() ? snapshot.rows[index] : undefined;
      if (!row) return { ...empty };
      return { schemaVersion: 1, found: true, chatRef: row.chatRef, messageRef: row.messageRef, title: row.title, label: row.label, timeLabel: row.timeLabel,
        outcome: row.outcome, direction: row.direction, video: row.video };
    },
  });
}

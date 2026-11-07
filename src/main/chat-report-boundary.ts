import type { ChatReport } from './chat-report.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The message-request Report capability (MSGR-15.8-DESKTOP), reached only through dispatchCapability(). A request crosses ONLY
 * as the requests list's opaque 32-hex row ref (chats.request); no aci, number, hash, conversation id, message id or key is
 * accepted or returned.
 *   - chats.report {ref}: reports the direct request listed under that ref NOW (re-derived in chat-report.ts; a malformed ref
 *     or a group request refuses whole, the dispatcher answers `capability refused`); `done` is false when it is no longer a
 *     request (already reported, blocked or accepted, gone), unlinked or the store is closed. Applied locally (the report
 *     record, this computer's copy of its messages purged, the sender blocked), then ONE sealed own-device blockSync;
 *     nothing is ever sent to the requester and no history is uploaded.
 * The renderer asks only after its own confirm (requests.js #report-confirm: Cancel / Escape send nothing).
 */
export function chatReportBoundary(report: () => ChatReport): CapabilityHandlersFor<'chats.report'> {
  return Object.freeze({
    'chats.report': async ({ ref }: { ref: string }) => ({ schemaVersion: 1, done: await report().report(ref) }),
  });
}

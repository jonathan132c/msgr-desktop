// TEST BUILD ONLY (MSGR-15.8-DESKTOP): the Report service and boundary composed exactly as main.ts composes them, beside the
// MSGR-13.6-DESKTOP request service (fixtures/requests/state.mjs) over the account-state sync harness (real encrypted store,
// real libsignal phone, the real outbox/delivery session, initial sync, account sync, on-device history and chat list). The
// requests are written ONLY through the production initial-sync path (requestsSnapshot); a request's history only through
// search.ts recordMessageHistory, its activity through chats.ts recordConversationActivity, its draft through outbox.ts
// saveDraft. FAKES: only the harness's network edge (it records every request and answers as msgr-server does), the clock
// and, when a scenario asks (`faults`), a search port whose deleteConversation throws its first n calls (an injected store-
// write failure part-way) or (`beforeEmit`, MSGR-11.111-DESKTOP) a hook run ONCE at the emit port, after the purge and before the
// blockSync applies (an arrival in between). Every wait is on a production settled() signal, bounded and named.
// MSGR_REPORT_GUARD=off (the retained pre-fix red run ONLY, fixtures/report/prefix-red.mjs) hands the service the requests
// listed at its FIRST call, frozen: the shape of a Report that does not re-derive the ref against the requests listed NOW, so
// a duplicate Report finds the request again; the duplicate-retry assertions must go red under it.
import { createChatReport } from '../../../dist/main/chat-report.js';
import { chatReportBoundary } from '../../../dist/main/chat-report-boundary.js';
import { attachmentRecordId } from '../../../dist/main/attachments.js';
import { writeThumb } from '../../../dist/main/attachment-thumbs.js';
import { messageRef } from '../../../dist/main/search.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { pairedHarness } from '../account-sync/harness.mjs';
import { cara, composeRequests, dora, entrypoint, groupId, refs, requestsSnapshot } from '../requests/state.mjs';

export { cara, dora, entrypoint, groupId, refs, requestsSnapshot };
/** The blockSync document the phone (or another own device) would decode: canonical keys, v1. */
export const blockDoc = (timestamp, peerAci, blocked = true) => ({ v: 1, kind: 'blockSync', timestamp, peerAci, blocked });
/** Words only the seeded request history carries: none may appear at the network edge or in what the phone decrypts. */
export const markers = Object.freeze(['quartz-report-request-body', 'quartz-report-second-body', 'quartz-report-draft']);

/** The production Report service alone, composed as main.ts composes it over any account-sync harness `h` (the message suites' regressions). */
export const reportService = (h) => createChatReport({ store: () => h.store(), linked: () => true, pending: () => h.chats.pending(), chats: () => h.chats,
  search: () => h.search, saveDraft: (id, text, at) => h.mailbox.saveDraft(id, text, at), emit: (event) => h.account.emit(event), now: () => h.clock.now });

/** Composes the production request + report services and boundaries over harness `h` (`faults.deleteConversation`: throws left;
 * `beforeEmit(h, event)`: awaited once, right before the first blockSync reaches account-sync.ts emit). */
export function composeReport(h, { faults = null, beforeEmit = null } = {}) {
  const r = composeRequests(h);
  let hook = beforeEmit;
  const emit = async (event) => { if (hook) { const run = hook; hook = null; await run(h, event); } return h.account.emit(event); };
  let frozen = null;
  const pending = () => (process.env.MSGR_REPORT_GUARD === 'off' ? (frozen ??= h.chats.pending()) : h.chats.pending());
  const search = () => (faults && faults.deleteConversation > 0 ? { deleteConversation: async () => { faults.deleteConversation--; throw new Error('injected store-write failure'); } } : h.search);
  const report = createChatReport({ store: () => h.store(), linked: () => r.link.linked, pending, chats: () => h.chats, search,
    saveDraft: (id, text, at) => h.mailbox.saveDraft(id, text, at), emit, now: () => h.clock.now });
  const handlers = Object.freeze({ ...r.handlers, ...chatReportBoundary(() => report) });
  /** One dispatcher call over the request AND report boundaries (the renderer's whole surface here); answers kept in `responses`. */
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    r.responses.push(JSON.stringify(answer));
    return answer;
  };
  const settled = async (name = 'report synced') => { await report.settled(); await r.settled(name); };
  /** The reports record as the store holds it (undefined: none). */
  const reports = () => h.store().get('session', 'reports');
  return { ...r, report, handlers, call, settled, reports };
}

/** Linked, the vector applied, then the newer snapshot with three requests; the phone has read everything sent so far. */
export async function reportFixture(options) {
  const h = await pairedHarness();
  try {
    const f = composeReport(h, options);
    await f.snapshot(requestsSnapshot());
    await h.phoneReads();
    return { ...f, cleanup: () => h.cleanup() };
  } catch (error) { await h.cleanup(); throw error; }
}

/** Dora's request with the richest local history: two incoming texts (the second with an attachment pointer + thumbnail), unread activity and a draft. */
export async function seedRequest(f) {
  const at = f.h.clock.now - 120_000, ids = [`${dora}:${at}`, `${dora}:${at + 1}`];
  await f.h.search.recordMessageHistory([{ conversationId: 'conv-dora', id: ids[0], at, outgoing: false, text: markers[0], expiresAt: null },
    { conversationId: 'conv-dora', id: ids[1], at: at + 1, outgoing: false, text: markers[1], expiresAt: null }]);
  await f.h.chats.recordConversationActivity('conv-dora', { at: at + 1, unreadCount: 2, mentioned: false });
  await f.h.mailbox.saveDraft('conv-dora', markers[2], at + 2);
  const ref = messageRef('conv-dora', ids[1]);
  await f.h.store().put('inbox', attachmentRecordId(ref), { format: 'msgr-attachment/1', outgoing: false, state: 'ready', files: [{ attachmentId: 'a1',
    contentType: 'image/png', key: 'a2V5', nonce: 'bm9uY2U=', digest: 'ZGlnZXN0', size: 4, fileName: null, stored: true }] });
  await writeThumb(f.h.store(), ref, { width: 1, height: 1, thumb: { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 4]) } });
  await f.settled('seeded');
  return { ids, ref, at };
}

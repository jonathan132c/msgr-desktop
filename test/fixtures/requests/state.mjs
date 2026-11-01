// TEST BUILD ONLY (MSGR-13.6-DESKTOP): the message-request service and boundary composed exactly as main.ts composes them,
// over the account-state sync harness (fixtures/account-sync/harness.mjs: real encrypted store, real libsignal phone, the
// real outbox/delivery session, initial sync, account sync and chat list). The requests are written ONLY through the
// production initial-sync path: after the retained MSGR-7.4-IOS vector, the phone sends a NEWER snapshot (sync.ts merges
// it by conversation id) in which Cara's request is no longer blocked and two more requests arrived: Dora (direct, titled)
// and a group request of the vector's group. FAKES: only the harness's network edge (it records every request and answers
// as msgr-server does) and the clock. Every wait is on a production settled() signal, bounded and named.
import { createChatRequests } from '../../../dist/main/chat-requests.js';
import { chatRequestsBoundary } from '../../../dist/main/chat-requests-boundary.js';
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { chatRef } from '../../../dist/main/chats.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { pairedHarness } from '../account-sync/harness.mjs';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { entrypoint } from '../unlink/harness.mjs';

/** The vector's untitled, blocked direct request (Cara) and the two requests the newer snapshot adds. */
export const cara = '33333333-3333-4333-8333-333333333333', dora = '55555555-5555-4555-8555-555555555555', groupId = '44444444-4444-4444-8444-444444444444';
export const refs = Object.freeze({ cara: chatRef('conv-cara'), dora: chatRef('conv-dora'), club: chatRef('conv-club'), alice: chatRef('conv-alice') });
export { entrypoint };
const base = JSON.parse(vector.snapshot);
/** The vector's state with Cara unblocked plus Dora's and the group's requests (`patch` overrides any conversation by id). */
export const requestsSnapshot = (patch = {}) => ({ ...base, conversations: [...base.conversations, { id: 'conv-dora', kind: 'direct', recipientAci: dora, title: 'Dora Quinn',
  timerSeconds: 0, pinned: false, blocked: false, requestState: 'pending' }, { id: 'conv-club', kind: 'group', groupId, title: 'Hiking crew', timerSeconds: 0,
  pinned: false, blocked: false, requestState: 'pending' }].map((c) => ({ ...c, ...(c.id === 'conv-cara' ? { blocked: false } : {}), ...(patch[c.id] ?? {}) })) });
/** The acceptSync document the phone (or another own device) would decode: canonical keys, v1. */
export const acceptDoc = (timestamp, peerAci) => ({ v: 1, kind: 'acceptSync', timestamp, peerAci });

/** Composes the production request service + boundary (and the chat list boundary) over harness `h`. */
export function composeRequests(h) {
  const link = { linked: true };
  let newest = vector.timestamp + 1000;
  const requests = createChatRequests({ store: () => h.store(), linked: () => link.linked, pending: () => h.chats.pending(), emit: (event) => h.account.emit(event),
    now: () => h.clock.now });
  const handlers = Object.freeze({ ...chatsBoundary(() => h.chats, () => h.clock.now), ...chatRequestsBoundary(() => requests) });
  /** Every boundary answer, as the JSON the renderer would receive (the no-identifier scans read these). */
  const responses = [];
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    responses.push(JSON.stringify(answer));
    return answer;
  };
  /** chats.requests, then every chats.request of that snapshot. */
  const list = async () => {
    const s = await call('chats.requests');
    const out = [];
    for (let index = 0; index < s.count; index++) out.push(await call('chats.request', { index }));
    return out;
  };
  /** chats.status, then every chats.list row ref of that snapshot. */
  const rows = async () => {
    const s = await call('chats.status');
    const out = [];
    for (let index = 0; index < s.rows; index++) out.push((await call('chats.list', { index })).ref);
    return out;
  };
  /** The accept landed, was sealed and flushed, and every consumer settled. */
  const settled = async (name = 'accept synced') => { await requests.settled(); await h.settled(name); };
  /** A NEWER phone snapshot over the production initial-sync path (merged by conversation id). */
  const snapshot = async (doc) => {
    newest += 1000;
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(doc), 'utf8'), { timestamp: newest })));
    if (!doc.conversations.every((c) => h.store().get('profile', 'linked-state').conversations.some((x) => x.id === c.id))) throw new Error('newer fixture snapshot did not apply');
  };
  /** The documents the phone decrypts from this computer since its last read, parsed. */
  const phoneGets = async () => (await h.phoneReads()).map((d) => JSON.parse(d));
  return { h, link, requests, handlers, call, list, rows, settled, snapshot, phoneGets, responses };
}

/** Linked, the vector applied, then the newer snapshot with three requests; the phone has read everything sent so far. */
export async function requestsFixture() {
  const h = await pairedHarness();
  try {
    const r = composeRequests(h);
    await r.snapshot(requestsSnapshot());
    await h.phoneReads();
    return { ...r, cleanup: () => h.cleanup() };
  } catch (error) { await h.cleanup(); throw error; }
}

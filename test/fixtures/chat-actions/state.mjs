// TEST BUILD ONLY (MSGR-13.7-DESKTOP): the chat row actions and boundary composed exactly as main.ts composes them, over the
// account-state sync harness (fixtures/account-sync/harness.mjs: real encrypted store, real libsignal phone, the real
// outbox/delivery session, initial sync, account sync, on-device history and chat list). The rows are the retained MSGR-7.4-IOS
// vector's (conv-alice and note-to-self pinned by the phone, conv-group not), written only through the production initial-sync
// path; history only through search.ts recordMessageHistory, drafts only through outbox.ts saveDraft. FAKES: only the
// harness's network edge (it records every request and answers as msgr-server does) and the clock. Every wait is on a
// production settled() signal, bounded and named.
import { createChatActions } from '../../../dist/main/chat-actions.js';
import { chatActionsBoundary } from '../../../dist/main/chat-actions-boundary.js';
import { createChatFolders } from '../../../dist/main/chat-folders.js';
import { chatFoldersBoundary } from '../../../dist/main/chat-folders-boundary.js';
import { createChatLayout } from '../../../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../../../dist/main/chat-layout-boundary.js';
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { chatRef } from '../../../dist/main/chats.js';
import { createConversationDisbands } from '../../../dist/main/conversation-disbands.js';
import { createReceipts } from '../../../dist/main/receipts.js';
import { messagesBoundary } from '../../../dist/main/messages-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { pairedHarness } from '../account-sync/harness.mjs';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { entrypoint } from '../unlink/harness.mjs';

export const alice = '11111111-1111-4111-8111-111111111111', groupId = '44444444-4444-4444-8444-444444444444';
export const refs = Object.freeze({ alice: chatRef('conv-alice'), group: chatRef('conv-group'), note: chatRef('note-to-self') });
export { entrypoint };
/** The convPinSync document the phone (or another own device) would decode: canonical keys, v1. */
export const pinDoc = (timestamp, scope, target, pinned) => ({ v: 1, kind: 'convPinSync', timestamp, scope, target, pinned });

/** Composes the production actions + boundary (and the chat list boundary, and messages.read through receipts.ts) over harness `h`. */
export function composeActions(h, disbandSend) {
  const link = { linked: true };
  let newest = vector.timestamp + 1000;
  const actions = createChatActions({ store: () => h.store(), linked: () => link.linked, ownAci: () => h.ctx.aci, chats: () => h.chats, search: () => h.search,
    saveDraft: (id, text, at) => h.mailbox.saveDraft(id, text, at), emit: (event) => h.account.emit(event), now: () => h.clock.now });
  // MSGR-14.2-DESKTOP's markRead, composed as main.ts composes it (the menu's Mark as read reuses messages.read); no peer
  // message path here: read receipts are off in the vector's settings, so only the own-device readSync can leave.
  const receipts = createReceipts({ context: () => h.context(), store: () => h.store(), now: () => h.clock.now, chats: () => h.chats, search: () => h.search,
    history: () => h.search, emit: (event) => h.account.emit(event), send: async () => { throw new Error('no read receipt is expected here'); } });
  // The row menu lives in folders.js (its Move to folder part needs the folder boundary) and Open in new window delegates to
  // multichat.js (the layout boundary): both composed as main.ts composes them, so the UI suite runs the whole menu.
  const folders = createChatFolders({ store: () => h.store(), linked: () => link.linked, ownAci: () => h.ctx.aci, members: () => h.chats.members(),
    emit: (event) => h.account.emit(event), now: () => h.clock.now });
  const layout = createChatLayout({ store: () => h.store(), linked: () => link.linked, rows: () => h.chats.rows().map((r) => r.ref) });
  const disbands = disbandSend ? createConversationDisbands({
    store: h.store, auth: () => h.ctx.deviceAuth(), ownAci: () => h.ctx.aci, chats: h.chats, actions,
    groups: { wipe: async () => 'unavailable' }, mailbox: h.mailbox, exclusive: (work) => h.sync.exclusive(work), send: disbandSend,
  }) : null;
  const handlers = Object.freeze({ ...chatsBoundary(() => h.chats, () => h.clock.now), ...chatActionsBoundary(() => actions), ...chatFoldersBoundary(() => folders),
    ...chatLayoutBoundary(() => layout), 'messages.read': messagesBoundary(() => null, () => receipts)['messages.read'],
    'chats.disbandAllowed': ({ ref }) => ({ schemaVersion: 1, done: disbands?.allowed(ref) ?? false }),
    'chats.disband': async ({ ref }) => ({ schemaVersion: 1, done: await disbands?.disband(ref) ?? false }),
  });
  const responses = [];
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    responses.push(JSON.stringify(answer));
    return answer;
  };
  /** chats.status, then every chats.list row of that snapshot. */
  const rows = async () => {
    const s = await call('chats.status');
    const out = [];
    for (let index = 0; index < s.rows; index++) out.push(await call('chats.list', { index }));
    return out;
  };
  const order = async () => (await rows()).map((r) => r.ref);
  const settled = async (name = 'action synced') => { await actions.settled(); await h.settled(name); };
  /** A NEWER phone snapshot over the production initial-sync path (merged by conversation id); `patch` overrides by id. */
  const snapshot = async (patch = {}) => {
    newest += 1000;
    const base = JSON.parse(vector.snapshot);
    const doc = { ...base, conversations: base.conversations.map((c) => ({ ...c, ...(patch[c.id] ?? {}) })) };
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(doc), 'utf8'), { timestamp: newest })));
  };
  /** The documents the phone decrypts from this computer since its last read, parsed. */
  const phoneGets = async () => (await h.phoneReads()).map((d) => JSON.parse(d));
  return { h, link, actions, receipts, folders, layout, handlers, call, rows, order, settled, snapshot, phoneGets, responses };
}

/** Linked, the vector applied; the phone has read everything sent so far. */
export async function actionsFixture(disbandSend) {
  const h = await pairedHarness();
  try {
    const a = composeActions(h, disbandSend);
    await a.settled('fixture settled');
    await h.phoneReads();
    return { ...a, cleanup: () => h.cleanup() };
  } catch (error) { await h.cleanup(); throw error; }
}

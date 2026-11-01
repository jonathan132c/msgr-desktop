// TEST BUILD ONLY (MSGR-13.4-DESKTOP): the chat-folder service and boundary composed exactly as main.ts composes them, over
// the account-state sync harness (fixtures/account-sync/harness.mjs: real encrypted store, real libsignal phone, the real
// outbox/delivery session, initial sync, account sync, chat list and search writers). The listed rows are the retained
// MSGR-7.4-IOS snapshot's accepted conversations: Alice (direct), Book club (group) and Note to Self. FAKES: only the
// harness's network edge (it records every request and answers as msgr-server does) and the clock. Every wait is on a
// production settled() signal, bounded and named.
import { createChatFolders } from '../../../dist/main/chat-folders.js';
import { chatFoldersBoundary } from '../../../dist/main/chat-folders-boundary.js';
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { chatRef } from '../../../dist/main/chats.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { pairedHarness, unpairedHarness } from '../account-sync/harness.mjs';
import { alice } from '../account-sync/phone.mjs';
import { entrypoint } from '../unlink/harness.mjs';

export const groupId = '44444444-4444-4444-8444-444444444444';
/** The listed rows' opaque refs (what the renderer holds). */
export const refs = Object.freeze({ alice: chatRef('conv-alice'), group: chatRef('conv-group'), self: chatRef('note-to-self'),
  /** A pending message request: never listed, so never movable. */
  request: chatRef('conv-cara') });
export { alice, entrypoint };

/** Composes the production folder service + boundary (and the chat list boundary) over harness `h`. */
export function composeFolders(h) {
  const link = { linked: true };
  const folders = createChatFolders({ store: () => h.store(), linked: () => link.linked, ownAci: () => h.ctx.aci, members: () => h.chats.members(),
    emit: (event) => h.account.emit(event), now: () => h.clock.now });
  const handlers = Object.freeze({ ...chatsBoundary(() => h.chats, () => h.clock.now), ...chatFoldersBoundary(() => folders) });
  /** Every boundary answer, as the JSON the renderer would receive (the no-identifier scans read these). */
  const responses = [];
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    responses.push(JSON.stringify(answer));
    return answer;
  };
  /** chats.folders, then every chats.folder of that snapshot. */
  const tabs = async () => {
    const s = await call('chats.folders');
    const out = [];
    for (let index = 0; index < s.tabs; index++) out.push(await call('chats.folder', { index }));
    return out;
  };
  /** The folder write landed, was sealed and flushed, and every consumer settled. */
  const settled = async (name = 'folder change synced') => { await folders.settled(); await h.settled(name); };
  return { h, link, folders, handlers, call, tabs, responses, settled };
}

/** Linked, the snapshot applied, a session both ways (the phone can read what this computer sends). */
export async function foldersFixture({ paired = true } = {}) {
  const h = paired ? await pairedHarness() : await unpairedHarness();
  return { ...composeFolders(h), cleanup: () => h.cleanup() };
}

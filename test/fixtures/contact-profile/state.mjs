// TEST BUILD ONLY (MSGR-18.3-DESKTOP): the contact profile over the real message path (fixtures/messages/harness.mjs `safety:
// true`: real encrypted store, real libsignal phone and peers, the production dispatcher, account sync, reducers and
// messages.ts), with the services its rows reach composed exactly as main.ts composes them: chats.profile (contact-profile.ts),
// the safety numbers (the harness's), the disappearing timer (fixtures/disappearing/state.mjs composeDisappearing) and Block /
// Unblock (fixtures/block/state.mjs blockService over msgr-server's MSGR-2.5 block routes at the harness edge). Profile data is
// written ONLY through the production initial-sync path: the phone sends a NEWER snapshot (merged by conversation id / contact
// aci) that gives Alice a username, or takes her title away. FAKES: only the harness's network edge and clock. Every wait is on
// a production settled() signal, bounded and named.
import { chatBlockBoundary } from '../../../dist/main/chat-block-boundary.js';
import { createContactProfile } from '../../../dist/main/contact-profile.js';
import { contactProfileBoundary } from '../../../dist/main/contact-profile-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { blockServer, blockService } from '../block/state.mjs';
import { composeDisappearing } from '../disappearing/state.mjs';
import { alice, entrypoint, messagesFixture } from '../messages/harness.mjs';
import { chunkSnapshot, vector } from '../sync/phone.mjs';

export { alice };
export const ALICE = 'Alice Liddell', USERNAME = 'alice.01';
let newest = vector.timestamp + 100;
/**
 * A newer phone snapshot: the vector's state (this account as the group's admin, as the messages harness re-sends it) with
 * `contact` / `conversation` applied to Alice's contact and her direct conversation.
 */
export async function resnapshot(f, { contact = (c) => c, conversation = (c) => c } = {}) {
  const state = JSON.parse(vector.snapshot);
  for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
  state.contacts = state.contacts.map((c) => (c.aci === alice ? contact({ ...c }) : c));
  state.conversations = state.conversations.map((c) => (c.id === 'conv-alice' ? conversation({ ...c }) : c));
  newest += 1000;
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: newest })));
  await f.settled('newer snapshot applied');
}
/**
 * Linked, Alice pinned (one text sent and read by both her devices) unless `pinned: false`, her username synced unless
 * `username: null`; the phone has read everything so far. `call` answers through the production dispatcher over every handler.
 */
export async function profileFixture({ username = USERNAME, pinned = true } = {}) {
  const f = await messagesFixture({ safety: true });
  let d = null;
  try {
    d = composeDisappearing(f);
    const server = blockServer(f.h), block = blockService(f.h);
    const profile = createContactProfile({ store: () => f.h.store(), linked: () => f.h.context().state === 'ready-for-initial-sync',
      members: () => f.h.chats.members() });
    const handlers = Object.freeze({ ...d.handlers, ...chatBlockBoundary(() => block), ...contactProfileBoundary(() => profile) });
    const call = (channel, payload = {}, senderUrl = entrypoint) => dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    const settled = async (name) => { await block.settled(); await f.settled(name); };
    if (username !== null) await resnapshot(f, { contact: (c) => ({ ...c, username }) });
    if (pinned) {
      await call('messages.send', { ref: await f.ref(ALICE), text: 'pin first', quoteRef: '' });
      await f.settled('pinned');
      for (const n of [1, 2]) await f.reads(f.device(alice, n));
    }
    await f.h.phoneReads();
    return { f, server, block, call, settled, ref: (title) => f.ref(title), cleanup: () => d.cleanup(),
      /** The account-state documents the phone decrypts from this computer since its last read, parsed. */
      phoneGets: async () => (await f.h.phoneReads()).map((doc) => JSON.parse(doc)) };
  } catch (error) { if (d) await d.cleanup(); else await f.cleanup(); throw error; }
}

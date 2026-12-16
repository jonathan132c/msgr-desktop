// TEST BUILD ONLY (MSGR-18.6-DESKTOP): the main-process side the nickname row, sheet and safety copy reach, composed as main.ts
// composes it over fixtures/contact-profile/state.mjs (one real message path: real encrypted store, libsignal phone, account
// sync, safety numbers, timer and Block): a production chat list WITH a profile-name resolver (chats.ts as main.ts builds it)
// whose contact Alice shares the decrypted profile name "Mara Okafor", the production chats boundary over it, the REAL
// profiles.view boundary (profile-boundary.ts) over a fake profile service that knows only that name, and the production
// nickname service + boundary over account-sync emit. Every call goes through the production dispatcher (security.ts).
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { createChats } from '../../../dist/main/chats.js';
import { nicknameBoundary } from '../../../dist/main/nickname-boundary.js';
import { createNicknames } from '../../../dist/main/nicknames.js';
import { profileBoundary } from '../../../dist/main/profile-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { contactProfileFixture } from '../contact-profile/state.mjs';
import { alice } from '../messages/harness.mjs';

export const PROFILE_NAME = 'Mara Okafor';
const entrypoint = 'file:///app/dist/renderer/index.html';

export async function nicknameFixture() {
  const x = await contactProfileFixture();
  try {
    const h = x.f.h, events = [];
    const profileName = (aci) => (aci === alice ? PROFILE_NAME : undefined);
    const chats = createChats({ store: () => h.store(), linked: () => true, drafts: () => h.mailbox.drafts(), now: () => h.clock.now, profileName });
    const profiles = { revision: () => 0, display: (aci) => (aci === alice ? { name: PROFILE_NAME, about: '', avatar: null } : null) };
    const nicknames = createNicknames({ store: () => h.store(), linked: () => true, listedChat: (r) => chats.listedChat(r), profileName,
      emit: (change) => h.account.emit(change), now: () => h.clock.now, log: (event) => events.push(event) });
    const handlers = Object.freeze({ ...x.handlers, ...chatsBoundary(() => chats, () => h.clock.now),
      ...profileBoundary({ profiles: () => profiles, store: () => h.store(), chats: () => chats, own: () => h.ctx.aci,
        protection: { revealAllowed: () => true, revision: () => 0 } }),
      ...nicknameBoundary(() => nicknames) });
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const settled = async (name) => { await nicknames.settled(); await x.settled(name); };
    return { x, h, chats, nicknames, events, handlers, call, settled, cleanup: async () => { await nicknames.settled(); await x.cleanup(); } };
  } catch (error) { await x.cleanup(); throw error; }
}

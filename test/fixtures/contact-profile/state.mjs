// TEST BUILD ONLY (MSGR-18.3-DESKTOP): the main-process side the contact profile's rows reach, composed as main.ts composes it
// over ONE real message path (fixtures/messages/harness.mjs `safety: true`: real encrypted store, libsignal phone, chat list and
// safety numbers): the production disappearing service + boundary (fixtures/disappearing/state.mjs: chats.timer /
// chats.setTimer), the production Block service + boundary over msgr-server's block routes at the network edge
// (fixtures/block/state.mjs blockServer: the "fake relay"), every call through the production dispatcher (security.ts
// dispatchCapability), so each answer is validated by the real capability registry. FAKE: only profiles.view, whose real
// boundary needs the profile service's network fixture (profile-capability.test.mjs proves the widened answer there); here it
// answers `profile` (the test sets sharedName / username / found) through the same dispatcher, so the registry still checks it.
import { chatBlockBoundary } from '../../../dist/main/chat-block-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { blockServer, blockService } from '../block/state.mjs';
import { disappearingFixture } from '../disappearing/state.mjs';

const entrypoint = 'file:///app/dist/renderer/index.html';

export async function contactProfileFixture() {
  const d = await disappearingFixture({ safety: true });
  try {
    const f = d.f, server = blockServer(f.h), block = blockService(f.h);
    const profile = { found: true, name: 'Alice Liddell', sharedName: 'Alice Liddell', username: 'alice.42', allowsShots: false };
    const profiles = { 'profiles.view': () => (profile.found
      ? { schemaVersion: 1, found: true, name: profile.name, about: '', members: 0, sharedName: profile.sharedName, username: profile.username, allowsShots: profile.allowsShots, state: 'none', width: 0, height: 0, rgba: '', revision: 1 }
      : { schemaVersion: 1, found: false, name: '', about: '', members: 0, sharedName: '', username: '', allowsShots: false, state: 'none', width: 0, height: 0, rgba: '', revision: 1 }) };
    const handlers = Object.freeze({ ...d.handlers, ...chatBlockBoundary(() => block), ...profiles });
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const settled = async (name) => { await block.settled(); await f.settled(name); };
    return { d, f, server, block, profile, handlers, call, settled, cleanup: async () => { await block.settled(); await d.cleanup(); } };
  } catch (error) { await d.cleanup(); throw error; }
}

// TEST BUILD ONLY (MSGR-13.3-DESKTOP): the search suites' controlled state, written ONLY through production writers. The
// chats are the MSGR-13.2-DESKTOP fixture (fixtures/chats/state.mjs: a real linked encrypted store, the phone's snapshot
// applied over the production initial-sync path); the message history and its index go through the production search.ts
// recordMessageHistory(). The search module, chats module, both boundaries and the dispatcher are the production ones,
// composed as main.ts does. FAKES: only the sync harness's network edge (it records every request) and the clock.
import { searchBoundary } from '../../../dist/main/search-boundary.js';
import { createMessageSearch } from '../../../dist/main/search.js';
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { T, chatsFixture, entry, hour, day } from '../chats/state.mjs';

export { T, hour, day, entry };
const minute = 60_000;
/** The seeded history (fixture-only words: "lantern", "zephyr", "thursday"...), across Mara, Priya, Jonas, and the request. */
export const history = Object.freeze([
  { conversationId: 'conv-mara', id: 'm1', at: T - 3 * day, outgoing: false, text: 'Can you bring the lantern to the cabin?', expiresAt: null },
  { conversationId: 'conv-mara', id: 'm2', at: T - 3 * day + minute, outgoing: true, text: 'Yes, the brass lantern is packed.', expiresAt: null },
  { conversationId: 'conv-mara', id: 'm3', at: T - 2 * day, outgoing: false, text: 'Zephyr says hello from Montréal', expiresAt: null },
  { conversationId: 'conv-priya', id: 'p1', at: T - 2 * hour, outgoing: false, text: 'I can cover Thursday if you still need someone', expiresAt: null },
  { conversationId: 'conv-priya', id: 'p2', at: T - hour, outgoing: true, text: 'Thursday works, bring the lantern', expiresAt: null },
  { conversationId: 'conv-jonas', id: 'j1', at: T - 30 * minute, outgoing: false, text: 'Missed the zephyr meeting, sorry', expiresAt: null },
  // A disappearing message: its timer passes at T + 10 min.
  { conversationId: 'conv-jonas', id: 'j2', at: T - 20 * minute, outgoing: false, text: 'Vanishing quokka plan', expiresAt: T + 10 * minute },
  // A message request (never listed): its history is never searched from the chat list.
  { conversationId: 'conv-request', id: 'r1', at: T - 10 * minute, outgoing: false, text: 'lantern sale, click here', expiresAt: null },
]);
/** Every distinct word of the seeded history: none may appear in any byte under the store directory. */
export const plaintextNeedles = Object.freeze(['lantern', 'cabin', 'zephyr', 'Montr', 'Thursday', 'thursday', 'quokka', 'Vanishing', 'brass']);

/** The production composition over the chats fixture; `seed()` writes the history through the production writer. */
export async function searchFixture() {
  const f = await chatsFixture();
  // `fx.search` is read on every call (as main.ts's `() => search`), so a test may wrap it with a spy.
  const fx = { ...f, dir: f.h.linked.s.dir };
  fx.search = createMessageSearch({ store: () => f.h.store(), linked: () => f.link.linked, now: () => f.clock.now });
  fx.handlers = { ...chatsBoundary(() => f.chats, () => f.clock.now), ...searchBoundary(() => fx.search, () => f.chats, () => f.clock.now) };
  fx.call = (channel, payload = {}, senderUrl = entry) => dispatchCapability(fx.handlers, { senderUrl, entrypoint: entry, channel, payload });
  fx.seed = () => fx.search.recordMessageHistory(history);
  return fx;
}

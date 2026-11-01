// TEST BUILD ONLY (MSGR-13.3-DESKTOP): the production renderer scripts ui.js + chats.js + search.js, verbatim, in ONE vm
// context over the chat-list harness (fixtures/chats/chats-ui.mjs, `search: true`), answered through the production
// dispatcher by the search fixture (fixtures/search/state.mjs). Signals, bounded and named: #search-results data-state per
// answered query, #transcript data-state per transcript load, #chat-search data-state per in-chat step. Debounce timers
// run only on tick(), like the chat list's poll.
import { loadChatsUi } from '../chats/chats-ui.mjs';

export async function loadSearchUi(f, options = {}) {
  const view = await loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), { ...options, search: true });
  const nth = (log, n, name) => view.until(() => view.signals[log].length >= n, `${name} ${n}`).then(() => view.signals[log][n - 1]);
  const input = (id, text) => { const node = view.by(id); node.value = text; node.dispatch('input'); };
  return Object.assign(view, {
    /** The n-th answered chat-list query / transcript load / in-chat step (1-based, counted over the whole run). */
    searched: (n) => nth('search', n, 'search answer'),
    loaded: (n) => nth('transcript', n, 'transcript load'),
    inChat: (n) => nth('chatSearch', n, 'in-chat step'),
    /** Types into "Search on this device" and fires the debounce. */
    search: (text) => { input('search-field', text); view.tick(); },
    /** Types into the in-chat bar and fires the debounce. */
    searchInChat: (text) => { input('chat-search-field', text); view.tick(); },
    /** A keydown on the document (shortcuts). */
    press: (key, init = {}) => view.root.dispatch('keydown', { key, ...init }),
  });
}

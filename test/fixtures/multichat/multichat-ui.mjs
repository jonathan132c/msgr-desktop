// TEST BUILD ONLY (MSGR-13.8-DESKTOP): the multi-chat suites' composition. State is the MSGR-13.3-DESKTOP search fixture
// (fixtures/search/state.mjs: a real linked encrypted store, the phone's snapshot applied over the production initial-sync
// path, history through the production writer), plus the production chat-layout.ts service and chat-layout-boundary.ts,
// composed as main.ts does (rows = the chat list's row refs). The UI is the production renderer scripts ui.js + chats.js +
// search.js + multichat.js, verbatim, in ONE vm context over the chat-list harness (fixtures/chats/chats-ui.mjs,
// `multichat: true`), every bridge call answered through the production dispatcher. Signals, bounded and named: #chat-rows
// data-state per poll answer, #transcript data-state per load, #columns data-state once restore settled and data-saved per
// answered save. FAKES: the sync harness's network edge, the clock, and matchMedia (setMedia() is a resize across a breakpoint).
import { createChatLayout } from '../../../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../../../dist/main/chat-layout-boundary.js';
import { loadChatsUi } from '../chats/chats-ui.mjs';
import { searchFixture } from '../search/state.mjs';

export const wideQuery = '(min-width: 1600px)';

export async function multichatFixture() {
  const f = await searchFixture();
  f.layout = createChatLayout({ store: () => f.h.store(), linked: () => f.link.linked, rows: () => f.chats.rows().map((r) => r.ref) });
  // fx.call reads fx.handlers on every call, as main.ts serves one composed table.
  f.handlers = { ...f.handlers, ...chatLayoutBoundary(() => f.layout) };
  // Cleanup first waits for every layout save a renderer sent (its sealed inbox record must land before the store's
  // directory is removed): each chats.setLayout call is tracked from the moment the bridge relays it.
  const call = f.call, pending = new Set(), cleanup = f.cleanup;
  f.call = (channel, ...rest) => {
    const answer = call(channel, ...rest);
    if (channel === 'chats.setLayout') { const p = Promise.resolve(answer).catch(() => null); pending.add(p); void p.then(() => pending.delete(p)); }
    return answer;
  };
  // After each batch settles, one macrotask turn lets a renderer's coalesced follow-up save (sent from the answer's
  // microtasks) register before the set is re-checked.
  f.cleanup = async () => {
    for (;;) { await Promise.allSettled([...pending]); await new Promise((resolve) => setImmediate(resolve)); if (pending.size === 0) break; }
    await f.layout.settled();
    return cleanup();
  };
  return f;
}

/** The production UI over `f`; `max4` answers (min-width: 1600px) at load. */
export async function loadMultichatUi(f, { max4 = false, wide = true, stacked = false, quotes = false, preview = false, platform } = {}) {
  // MSGR-14.4-DESKTOP: `quotes` also runs quote.js (fixtures/chats/chats-ui.mjs); MSGR-14.16-DESKTOP: `preview` runs preview.js;
  // MSGR-13.9-DESKTOP: `platform` ('mac' | 'windows' | 'linux') is the navigator shortcuts.js reads (the harness default is linux).
  const view = await loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), { wide, stacked, max4, search: true, multichat: true, quotes, preview, ...(platform ? { platform } : {}) });
  const by = view.by;
  const nth = (log, n, name) => view.until(() => view.signals[log].length >= n, `${name} ${n}`).then(() => view.signals[log][n - 1]);
  const rowOf = (title) => view.row(title);
  const adds = by('chat-row-adds');
  /** A row's slot beside it in #chat-row-adds: [the "+N" button, the open number]. */
  const slotOf = (row) => adds.children.find((s) => s.dataset.row === row.dataset.ref) ?? null;
  const addOf = (title) => slotOf(rowOf(title))?.children[0] ?? null;
  /** What a row's slot SHOWS: its "+N" button or its open number (null when neither shows, or the slots are hidden). */
  const badgeOf = (row) => {
    const s = slotOf(row);
    if (adds.hidden || s === null) return null;
    const [add, num] = s.children;
    return !add.hidden ? add.textContent : !num.hidden ? num.textContent : null;
  };
  const titleOf = (ref) => view.rows.children.find((r) => r.dataset.ref === ref)?.dataset.title ?? null;
  /** What the columns SHOW: per column its chat, number, active marker and controls; plus the toggle, hint and row badges. */
  const show = () => {
    const columns = view.columns.children.filter((c) => c.dataset.ref !== undefined).map((c) => {
      const isReal = c === view.conversation;
      const slot = isReal ? by('column-slot') : c.children[0].children[2], close = isReal ? by('column-close') : c.children[0].children[3];
      return { title: titleOf(c.dataset.ref), active: c.dataset.active === 'true', real: isReal, slot: slot.hidden ? null : slot.textContent,
        filled: !slot.hidden && slot.dataset.filled === 'true', close: !close.hidden, label: c.getAttribute('aria-label') };
    });
    return { multi: by('multi-toggle').getAttribute('aria-pressed') === 'true', columns, header: by('conversation-name').textContent,
      selected: view.rows.children.filter((r) => r.getAttribute('aria-selected') === 'true').map((r) => r.dataset.title),
      hint: by('multi-hint').hidden ? null : by('multi-hint').textContent, full: by('multi-hint').dataset.full === 'true',
      badges: Object.fromEntries(view.rows.children.map((r) => [r.dataset.title, badgeOf(r)])) };
  };
  return Object.assign(view, {
    show, rowOf, badgeOf, addOf, adds,
    /** The n-th transcript load (1-based, over the whole run). */
    loaded: (n) => nth('transcript', n, 'transcript load'),
    /** #columns data-state once the launch restore settled. */
    restored: () => view.until(() => view.columns.dataset.state !== undefined, 'layout restore settled').then(() => view.columns.dataset.state),
    /** The n-th answered chats.setLayout. */
    saved: (n) => view.until(() => Number(view.columns.dataset.saved ?? 0) >= n, `layout save ${n}`),
    /** Activates a row's "+N" button (a click, as Enter or Space on the focused button is). */
    add: (title) => { const b = addOf(title); if (adds.hidden || !b || b.hidden) throw new Error(`no +N badge on ${title}`); b.click(); },
    /** The column (preview or the conversation) holding `title`'s chat. */
    column: (title) => view.columns.children.find((c) => titleOf(c.dataset.ref) === title) ?? null,
    /** That column's close control. */
    closeOf: (title) => { const c = view.columns.children.find((x) => titleOf(x.dataset.ref) === title); return c === view.conversation ? by('column-close') : c.children[0].children[3]; },
    resize: (atLeast1600) => view.setMedia(wideQuery, atLeast1600),
    toggle: () => by('multi-toggle').click(),
  });
}

// TEST BUILD ONLY (MSGR-13.4-DESKTOP): the production renderer scripts ui.js + chats.js (+ multichat.js) + folders.js,
// verbatim, in one vm context (fixtures/chats/chats-ui.mjs with `folders: true`) over the production dispatcher, chat list
// and chat-folder boundaries composed as main.ts composes them (fixtures/folders/state.mjs: real store, real account sync,
// real libsignal phone). Timers (the pollers and the press-and-hold) run only on tick(). Every wait is on a signal the
// scripts write (#folder-tabs / #folder-menu / #row-menu / #folders data-*, #chat-rows data-state), bounded and named.
import { loadChatsUi } from '../chats/chats-ui.mjs';
import { foldersFixture } from './state.mjs';

export async function foldersUi({ multichat = false } = {}) {
  const f = await foldersFixture();
  let view;
  try {
    view = await loadChatsUi((channel, payload) => f.call(channel, payload), { folders: true, multichat });
  } catch (error) { await f.cleanup(); throw error; }
  const by = view.by, strip = by('folder-tabs'), menu = by('folder-menu'), rowMenu = by('row-menu'), settings = by('folders');
  const tabs = () => strip.children.map((b) => ({ text: b.textContent, kind: b.dataset.kind, selected: b.getAttribute('aria-selected') === 'true', tabIndex: b.tabIndex }));
  const tab = (text) => strip.children.find((b) => b.textContent === text) ?? null;
  /** The titles of the rows the list SHOWS now (rendered and not filtered out), in order. */
  const shown = () => view.rows.children.filter((r) => !r.hidden).map((r) => r.dataset.title);
  const item = (text) => by('folders-list').children.find((li) => li.children[0].textContent === text) ?? null;
  let polls = 0;
  const answers = () => Number(strip.dataset.answers ?? 0);
  /**
   * One poll of both scripts: once chats.js's and folders.js's poll timers are both armed (neither is mid-refresh), fire every
   * armed timer, then wait for folders.js's NEXT answer (#folder-tabs data-answers) and `ok`.
   */
  const poll = async (ok, name) => {
    polls++;
    await view.until(() => view.timers.length >= 2, `${name}: both pollers armed (poll ${polls})`);
    const before = answers();
    view.tick();
    await view.until(() => answers() > before && ok(), `${name} (poll ${polls})`);
  };
  /** The strip shows exactly these tab labels. */
  const showsTabs = (labels) => () => tabs().map((t) => t.text).join('|') === labels.join('|');
  /** Linked (the Conversations region shows, so ui.js opens the workspace and Settings is reachable), rows and tabs rendered. */
  const ready = async (labels = ['All', 'Unread']) => {
    by('sync').hidden = false;
    await view.until(() => view.rows.dataset.state === 'linked' && view.rows.children.length === 3 && strip.dataset.state === 'linked' && showsTabs(labels)(),
      'rows and folder tabs rendered');
  };
  const calls = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload));
  return { f, view, by, strip, menu, rowMenu, settings, tabs, tab, shown, item, poll, showsTabs, ready, calls,
    cleanup: async () => { await f.settled('ui folder changes synced'); await f.cleanup(); } };
}

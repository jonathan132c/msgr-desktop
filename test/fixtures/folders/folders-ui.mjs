// TEST BUILD ONLY (MSGR-13.4-DESKTOP): the production renderer scripts ui.js + chats.js (+ multichat.js) + folders.js,
// verbatim, in one vm context (fixtures/chats/chats-ui.mjs with `folders: true`) over the production dispatcher, chat list
// and chat-folder boundaries composed as main.ts composes them (fixtures/folders/state.mjs: real store, real account sync,
// real libsignal phone). Timers (the pollers and the press-and-hold) run only on tick(). Every wait is on a signal the
// scripts write (#folder-tabs / #folder-menu / #row-menu / #folders data-*, #chat-rows data-state; MSGR-13.5-DESKTOP
// #folder-delete-confirm / #folder-undo data-*), bounded and named.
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
  // MSGR-13.5-DESKTOP: the Undo toast's 5 s timer is neither a poller nor fired by a poll (expireToast() fires it alone).
  const isToast = (t) => t.ms === 5000;
  const poll = async (ok, name) => {
    polls++;
    await view.until(() => view.timers.filter((t) => !isToast(t)).length >= 2, `${name}: both pollers armed (poll ${polls})`);
    const before = answers();
    const kept = view.timers.filter(isToast);
    for (const t of kept) view.timers.splice(view.timers.indexOf(t), 1);
    view.tick();
    view.timers.push(...kept);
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
  // MSGR-13.5-DESKTOP: the delete confirm dialog and the Undo toast.
  const confirm = by('folder-delete-confirm'), toast = by('folder-undo');
  /** The user's own click (pointer, or Enter / Space on a focused button, which the platform turns into a trusted click). */
  const press = (node) => node.dispatch('click', { isTrusted: true });
  /** Fires ONLY the toast's undoMs timer (the pollers stay armed): the renderer's expiry, without advancing anything else. */
  const expireToast = () => {
    const due = view.timers.filter(isToast);
    for (const t of due) view.timers.splice(view.timers.indexOf(t), 1);
    for (const t of due) t.fn();
    return due.length;
  };
  /** What a screen reader has heard from #folder-undo-live (the fixture's live-region model). */
  const heard = () => view.announced.filter((a) => a.region === 'folder-undo-live').map((a) => a.text);
  return { f, view, by, strip, menu, rowMenu, settings, tabs, tab, shown, item, poll, showsTabs, ready, calls, confirm, toast, press, expireToast, heard,
    cleanup: async () => { await f.settled('ui folder changes synced'); await f.cleanup(); } };
}

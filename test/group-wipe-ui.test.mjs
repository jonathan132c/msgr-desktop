// MSGR-33.14-DESKTOP AC2 (renderer): when a group is wiped (here by the production group client seeing the relay's 404 "no such group"),
// the chat list drops its row and an OPEN group chat closes. The VERBATIM ui.js + chats.js + search.js + multichat.js run in one vm
// context (fixtures/chats/chats-ui.mjs, whose MutationObserver models childList) and every bridge call is answered by the production
// dispatcher over fixtures/groups/state.mjs (real store, real libsignal members, the real wipe). This is element and attribute presence
// plus the shipped CSS rule that hides the conversation without data-selected (read from workspace.css); it is NOT a measured layout
// change: the node DOM does no layout and no Electron layout probe is claimed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { alice, bob, groupId } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';

const GROUP = 'Book club', ALICE = 'Alice Liddell', MARKER = 'quartz-lantern-group';

/** The groups fixture with Bob's group text delivered, and the renderer over its dispatcher with the chat list rendered. */
async function wipeUi({ multichat = false } = {}) {
  const g = await groupsFixture();
  let view;
  try {
    const b = g.f.device(bob), T = g.f.h.clock.now;
    await g.f.pairWith(b);
    await g.f.deliver([await g.f.frame(b, await b.distribution(groupId))]);
    await g.f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T, content: await b.groupSeal(groupId, textDoc(T, MARKER)), groupId })]);
    view = await loadChatsUi((channel, payload) => g.call(channel, JSON.parse(JSON.stringify(payload))), { search: true, multichat });
    view.by('sync').hidden = false;
    await view.until(() => view.rows.dataset.state === 'linked' && view.rows.children.length === 3, 'the three chats are listed');
  } catch (error) { await g.cleanup(); throw error; }
  const t = view.by('transcript'), workspace = view.workspace;
  const titles = () => view.rows.children.map((r) => r.dataset.title);
  const open = async (title) => { const n = view.signals.transcript.length; view.row(title).click(); await view.until(() => view.signals.transcript.length > n && t.dataset.live === 'true', `${title} opened`); };
  /** The wipe in the main process: the relay no longer holds the group, the production group client sees it (groups.info's refresh). */
  const wipe = async () => { g.relay.disband(groupId); const ref = await g.ref(GROUP); await g.call('groups.info', { ref }); await g.settled('wiped'); };
  /** One poll of the chat list (chats.js), then `ok` on the next answer. */
  const poll = async (ok, name) => {
    await view.until(() => view.timers.length >= 1, `${name}: poller armed`);
    const n = view.signals.rows.length;
    view.tick();
    await view.until(() => view.signals.rows.length > n && ok(), name);
  };
  const selected = () => view.rows.children.filter((r) => r.getAttribute('aria-selected') === 'true').map((r) => r.dataset.title);
  return { g, view, t, workspace, titles, open, wipe, poll, selected, cleanup: () => g.cleanup() };
}

test('MSGR-33.14 AC2 the wiped group\'s row leaves the chat list on the next poll', async () => {
  const u = await wipeUi();
  try {
    assert.deepEqual(u.titles().sort(), [ALICE, GROUP, 'Note to Self'].sort());
    await u.wipe();
    await u.poll(() => !u.titles().includes(GROUP), 'the row is gone');
    assert.deepEqual(u.titles().sort(), [ALICE, 'Note to Self'].sort(), 'only the group row left');
  } finally { await u.cleanup(); }
});

test('MSGR-33.14 AC2 an OPEN group chat closes: no selection, the list pane, an empty transcript and header, focus on a live node, and the shipped CSS hides the conversation', async () => {
  const u = await wipeUi();
  try {
    await u.open(GROUP);
    assert.deepEqual([u.workspace.dataset.selected, u.workspace.dataset.pane, u.selected()], ['true', 'conversation', [GROUP]], 'the group chat is open');
    assert.ok(u.t.children.length > 0 && u.t.children.some((c) => JSON.stringify(c.dataset).length > 0), 'its transcript is shown');
    assert.equal(u.view.by('conversation-name').textContent, GROUP);
    u.view.by('composer-field').focus();
    await u.wipe();
    await u.poll(() => !u.titles().includes(GROUP), 'the row is gone and the open chat closed');
    assert.equal(u.workspace.dataset.selected, undefined, 'no data-selected: workspace.css hides the conversation and details');
    assert.deepEqual(u.selected(), [], 'no row is selected');
    assert.equal(u.workspace.dataset.pane, 'list');
    assert.equal(u.t.children.length, 0, 'no wiped text stays in the transcript');
    assert.equal(u.view.by('conversation-name').textContent, '', 'the header name is cleared');
    const focused = u.view.focused();
    assert.ok(focused !== null && u.view.body.contains(focused), 'focus is on a node still in the document');
    assert.equal(u.view.rows.children.some((r) => JSON.stringify(r.dataset).includes(MARKER) || r.textContent.includes(MARKER)), false);
    // The shipped rule that makes "no data-selected" the closed state.
    const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
    assert.match(css, /\.workspace:not\(\[data-selected\]\) \.conversation > :not\(\.conversation-empty\) \{ display: none; \}/);
    assert.match(css, /\.workspace\[data-selected\] \.conversation-empty \{ display: none; \}/);
  } finally { await u.cleanup(); }
});

test('MSGR-33.14 AC2 controls: another open chat stays open when a group that is not selected is wiped', async () => {
  const u = await wipeUi();
  try {
    await u.open(ALICE);
    const rows = u.t.children.length;
    await u.wipe();
    await u.poll(() => !u.titles().includes(GROUP), 'the group row is gone');
    assert.deepEqual([u.workspace.dataset.selected, u.workspace.dataset.pane, u.selected()], ['true', 'conversation', [ALICE]], 'Alice\'s chat is still open');
    assert.equal(u.t.children.length, rows, 'its transcript is untouched');
    assert.equal(u.view.by('conversation-name').textContent, ALICE);
  } finally { await u.cleanup(); }
});

test('MSGR-33.14 AC2 controls: a row that only moves in place keeps its chat open (the observer closes only a row that LEFT the list)', async () => {
  const u = await wipeUi();
  try {
    await u.open(GROUP);
    const row = u.view.row(GROUP);
    u.view.rows.insertBefore(row, u.view.rows.children[0] ?? null); // chats.js moves rows in place when the order changes
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([u.workspace.dataset.selected, u.selected()], ['true', [GROUP]], 'still open after a move');
  } finally { await u.cleanup(); }
});

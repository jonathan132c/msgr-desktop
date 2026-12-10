// MSGR-23.10-DESKTOP (renderer; tests named MSGR-23.10 AC2): the group row in New story through the PRODUCTION story-compose.js over the
// shipped markup, with the production dispatcher, stories-boundary.ts, story-groups-boundary.ts, story-groups.ts (over a real
// linked-state record) and stories-post.ts behind the bridge (fixtures/stories/story-compose-ui.mjs `groups: true`). Element presence,
// text, attributes, focus and which group each seal was made for are asserted here; the row's MEASURED geometry and colours are
// test/workspace-layout.test.mjs's, read from the Electron layout report (test/layout/story-compose.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { storiesBoundary } from '../dist/main/stories-boundary.js';
import { chatsOf, loadComposeUi } from './fixtures/stories/story-compose-ui.mjs';

const boundaryModule = await import('../dist/main/story-groups-boundary.js').catch(() => ({}));
const listsBoundaryModule = await import('../dist/main/story-lists-boundary.js').catch(() => ({}));
const textIn = (ui, node, cls) => ui.dom.all(node).find((n) => n.className === cls)?.textContent;
const groupId = '44444444-4444-4444-8444-444444444444';
async function opened(options = {}) {
  const ui = await loadComposeUi({ groups: true, ...options });
  ui.click(ui.by('stories-mine')); await ui.idle('opened');
  return ui;
}
/** A group service answering `rows`; the boundary keeps a snapshot per service object, so each test builds its object once. */
const stub = (rows) => ({ groups: () => ({ rows, revision: 1, current: () => true }), resolve: () => null });
const oneList = [{ ref: 'a'.repeat(32), name: 'Close friends', meta: 'Custom list · 8 people' }];
const listsOf = (rows) => ({ lists: () => ({ rows, current: () => true }), candidates: () => ({ rows: [], current: () => true }), revision: () => 0,
  resolve: () => null, settled: async () => {}, create: async () => ({ state: 'unavailable', ref: '' }) });
const controlled = (service) => Object.freeze({ ...storiesBoundary(() => null, () => null), ...boundaryModule.storyGroupsBoundary(() => service) });

test('MSGR-23.10 AC2 (renderer): Send to shows the Tenants Union row and posts to it', async () => {
  const ui = await opened();
  const [row, ...more] = Array.from(ui.listRows()), ref = ui.groupService.groups().rows[0].ref;
  assert.deepEqual(more, [], 'one group, no list: one row after My story');
  assert.equal(ui.by('story-audience').dataset.groups, '1'); assert.equal(ui.by('story-audience').dataset.lists, '0');
  assert.equal(ui.by('story-audience').children[0], ui.by('story-audience-mine'), 'My story stays first');
  assert.deepEqual([row.className, row.getAttribute('role'), row.getAttribute('aria-checked'), row.getAttribute('tabindex'), row.dataset.audience], ['story-audience-row', 'radio', 'false', '-1', ref]);
  assert.match(ref, /^group-[0-9a-f]{32}$/);
  assert.equal(textIn(ui, row, 'story-audience-name'), 'Tenants Union'); assert.equal(textIn(ui, row, 'story-audience-sub'), 'Group story · 23 members');
  assert.equal(ui.by('story-audience-mine').dataset.audience, 'my-story'); assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true');
  assert.equal(ref.includes(groupId.replaceAll('-', '')), false, 'the ref never holds the group id');
  // A script-made click selects nothing; a trusted click does, and focus follows it.
  ui.click(row, { untrusted: true }); assert.equal(row.getAttribute('aria-checked'), 'false');
  ui.click(row);
  assert.deepEqual([row.getAttribute('aria-checked'), row.getAttribute('tabindex'), ui.by('story-audience-mine').getAttribute('aria-checked')], ['true', '0', 'false']);
  assert.equal(ui.document.activeElement, row);
  ui.type('Moving day is Sunday.'); ui.click(ui.by('story-post')); await ui.idle('posted to the group');
  assert.equal(ui.posts().length, 1); assert.equal(ui.posts()[0].payload.audience, ref, 'exactly one stories.post, to the group\'s ref');
  assert.equal(ui.sends.length, 1, 'ONE group send'); assert.equal(ui.sends[0].group, true); assert.equal(ui.sends[0].destinationAci, groupId);
  assert.deepEqual(ui.acis, [], 'no 1:1 seal was made for anyone');
  assert.equal(ui.groupDocs.length, 1); assert.equal(ui.groupDocs[0].groupId, groupId);
  assert.deepEqual(decodePeerDocument(ui.groupDocs[0].doc).groupId, groupId, 'the document names the group');
  assert.equal(ui.by('story-compose').hidden, true, 'posted: closed');
});

test('MSGR-23.10 AC2 (renderer): order is My story, then the lists, then the groups; keyboard selection spans them', async () => {
  const groups = [{ ref: `group-${'b'.repeat(32)}`, name: 'Tenants Union', meta: 'Group story · 23 members' }];
  const listService = listsOf(oneList), groupService = stub(groups);
  const handlers = Object.freeze({ ...storiesBoundary(() => null, () => null), ...listsBoundaryModule.storyListsBoundary(() => listService), ...boundaryModule.storyGroupsBoundary(() => groupService) });
  const ui = await opened({ handlers });
  const rows = [ui.by('story-audience-mine'), ...Array.from(ui.listRows())];
  assert.deepEqual(rows.map((r) => textIn(ui, r, 'story-audience-name') ?? 'My story'), ['My story', 'Close friends', 'Tenants Union']);
  assert.deepEqual([ui.by('story-audience').dataset.lists, ui.by('story-audience').dataset.groups], ['1', '1']);
  rows[0].focus(); ui.key('End'); assert.equal(ui.document.activeElement, rows[2]);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-checked')), ['false', 'false', 'true']);
  ui.key('ArrowDown'); assert.equal(ui.document.activeElement, rows[0], 'wraps to My story');
  ui.key('ArrowUp'); assert.equal(ui.document.activeElement, rows[2], 'wraps to the group');
  ui.key('Home'); assert.equal(ui.document.activeElement, rows[0]);
  ui.key('Escape'); assert.equal(ui.by('story-compose').hidden, true);
  assert.equal(ui.listRows().length, 0, 'closed: the rows are gone'); assert.equal(ui.by('story-audience').dataset.groups, '0');
});

test('MSGR-23.10 AC2 (renderer): a refused post to a group asks the rows again; a rejected group fetch leaves the lists and shows no group row', async () => {
  const gone = [{ ref: `group-${'c'.repeat(32)}`, name: 'Tenants Union', meta: 'Group story · 23 members' }];
  const state = { rows: gone };
  const service = { groups: () => ({ rows: state.rows, revision: 1, current: () => true }), resolve: () => null };
  const handlers = Object.freeze({ ...storiesBoundary(() => null, () => ({ post: async () => 'refused', postMedia: async () => 'refused', clear: async () => {} })),
    ...boundaryModule.storyGroupsBoundary(() => service) });
  const ui = await opened({ handlers });
  assert.equal(ui.listRows().length, 1);
  ui.click(ui.listRows()[0]); ui.type('Hello'); state.rows = []; ui.click(ui.by('story-post')); await ui.idle('refused');
  assert.equal(ui.by('story-compose').dataset.state, 'failed');
  assert.equal(ui.listRows().length, 0, 'the stale row is gone after the refetch'); assert.equal(ui.by('story-audience').dataset.groups, '0');
  assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true', 'selection falls back to My story');
  // A group boundary that throws drops only the group answer.
  const throwing = { groups: () => { throw new Error('unreadable'); }, resolve: () => null }, lists = listsOf(oneList);
  const broken = Object.freeze({ ...storiesBoundary(() => null, () => null), ...listsBoundaryModule.storyListsBoundary(() => lists), ...boundaryModule.storyGroupsBoundary(() => throwing) });
  const ui2 = await opened({ handlers: broken });
  assert.equal(ui2.listRows().length, 1, 'the list row stays'); assert.equal(ui2.by('story-audience').dataset.groups, '0');
  const none = await opened({ bridge: false });
  assert.equal(none.listRows().length, 0); assert.equal(none.by('story-audience').dataset.groups, '0');
});

test('MSGR-23.10 AC2 (renderer): group text is written with textContent only and the dispatcher refuses a malformed group answer', async () => {
  const hostile = [{ ref: `group-${'d'.repeat(32)}`, name: '<img src=x onerror=alert(1)>', meta: 'Group story · 2 members' }];
  const ui = await opened({ handlers: controlled(stub(hostile)) });
  const [row] = Array.from(ui.listRows());
  assert.equal(textIn(ui, row, 'story-audience-name'), '<img src=x onerror=alert(1)>', 'shown as text');
  assert.equal(ui.dom.all(row).some((n) => n.tagName === 'IMG'), false, 'never parsed as markup');
  // The dispatcher re-derives every answer: a meta that is not the main process's line never reaches the row.
  const forged = [{ ref: `group-${'e'.repeat(32)}`, name: 'Tenants Union', meta: 'Group story · lots of members' }];
  const ui2 = await opened({ handlers: controlled(stub(forged)) });
  assert.equal(ui2.listRows().length, 0, 'an off-shape group answer drops the group rows');
  assert.equal(chatsOf.length, 3);
});

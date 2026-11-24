// MSGR-11.165-DESKTOP (tests named MSGR-11.165 N1..N3): the main-process fast-follow nits of MSGR-23.4-DESKTOP through the
// production stories.ts (fixtures/stories/state.mjs: a record store with device-store.ts's recordToken semantics, the controlled
// clock and timer) and the production stories-boundary.ts. Synced state is written as production writes it: the linked state
// through sync.ts mergeSnapshot() of the iOS vector, a Block as the account-state block:<aci> key. The clock is never moved, so
// every exclusion below is block / membership driven, never expiry (MSGR-23.4 AC2's expiry and Stories-off tests stay the controls).
// Pre-fix red run: fixtures/stories/retained/msgr-11-165-prefix-red.log (fixtures/stories/prefix-red-msgr-11-165.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { maxStories, storiesNamespace, storyRecordId } from '../dist/main/stories.js';
import { storiesBoundary } from '../dist/main/stories-boundary.js';
import { accountNamespace, accountStateFormat, accountStateRecordId } from '../dist/main/account-sync-reducers.js';
import { linkedStateRecordId, mergeSnapshot, syncNamespace } from '../dist/main/sync.js';
import { storedStory } from './fixtures/stories/stories-ui.mjs';
import { storyState } from './fixtures/stories/state.mjs';

const hour = 3_600_000, NOW = 1_800_000_000_000;
const aci = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [mara, ines, cara, jonas] = [1, 2, 3, 4].map(aci), tenants = '77777777-7777-4777-8777-777777777777';
const phone = JSON.parse(JSON.parse(await readFile(new URL('./fixtures/sync/ios-vector.json', import.meta.url), 'utf8')).snapshot);
const direct = (recipientAci, title) => ({ id: `nit-${recipientAci}`, kind: 'direct', recipientAci, title, timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' });
/** A complete phone snapshot: accepted direct chats with `peers`, and Tenants Union with `members` active. */
const snapshotOf = ({ peers = [mara, cara, jonas], members = [ines] } = {}) => ({ ...phone, contacts: [],
  groups: [{ ...phone.groups[0], groupId: tenants, name: 'Tenants Union', members: members.map((m) => ({ aci: m, role: 'member' })) }],
  conversations: [...peers.map((p, i) => direct(p, `Peer ${i}`)),
    { id: 'nit-group', kind: 'group', groupId: tenants, title: 'Tenants Union', timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' }] });
let snapshots = 0;
const sync = (s, state) => s.store.put(syncNamespace, linkedStateRecordId, mergeSnapshot(null, state, { timestamp: NOW + ++snapshots, snapshotId: '5b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e' }));
const block = (s, who) => s.store.put(accountNamespace, accountStateRecordId, { format: accountStateFormat, versions: { [`block:${who}`]: [NOW, '1'] } });
const names = (s) => s.stories.snapshot().rows.map((r) => r.name);
const story = (timestamp) => ({ kind: 'story', timestamp, groupId: null, text: { body: 'nit', background: '#3E6B14', font: 'display' }, attachment: null, caption: null, link: null });

test('MSGR-11.165 N1: repeated status polls over unchanged synced state decode the linked state once; a committed sync re-derives the titles', async () => {
  const s = storyState({ now: NOW, seed: [storedStory({ authorAci: mara, timestamp: NOW - hour })] });
  await sync(s, snapshotOf());
  const status = storiesBoundary(() => s.stories)['stories.status'];
  const before = s.reads(syncNamespace, linkedStateRecordId);
  for (let i = 0; i < 10; i++) assert.equal(status({}).rows, 1);
  assert.equal(s.reads(syncNamespace, linkedStateRecordId) - before, 1, 'ten 1 s polls, ONE linked-state decode');
  assert.deepEqual(names(s), ['Peer 0']);
  // A committed snapshot moves the record token: the next poll decodes once and shows the new title.
  const renamed = snapshotOf(); renamed.conversations[0] = { ...renamed.conversations[0], title: 'Mara Okafor' };
  await sync(s, renamed);
  const after = s.reads(syncNamespace, linkedStateRecordId);
  assert.deepEqual(names(s), ['Mara Okafor']);
  for (let i = 0; i < 5; i++) status({});
  assert.equal(s.reads(syncNamespace, linkedStateRecordId) - after, 1);
  // Off-schema synced state still fails closed (no rows), never a stale cached answer.
  await s.store.put(syncNamespace, linkedStateRecordId, { format: 'not-a-linked-state' });
  assert.equal(s.stories.snapshot(), null);
});

test('MSGR-11.165 N2: a story whose author is later blocked leaves the list before expiry, moving revision once; it stays stored', async () => {
  const seed = [storedStory({ authorAci: mara, timestamp: NOW - hour }), storedStory({ authorAci: jonas, timestamp: NOW - 2 * hour })];
  const s = storyState({ now: NOW, seed });
  await sync(s, snapshotOf());
  const boundary = storiesBoundary(() => s.stories);
  assert.equal(boundary['stories.status']({}).rows, 2);
  const revision = s.stories.revision(), held = s.stories.snapshot();
  assert.equal(held.current(), true);
  await block(s, mara);
  assert.ok(NOW < seed[0].expiresAt, 'the clock is held before expiresAt: no expiry is involved');
  assert.equal(held.current(), false, 'a snapshot taken before the block grants no row after it');
  const answer = boundary['stories.status']({});
  assert.deepEqual([answer.rows, answer.revision], [1, revision + 1], 'the visible set changed: revision moves, so the renderer refetches');
  assert.deepEqual(names(s), ['Peer 2']);
  assert.equal(boundary['stories.status']({}).revision, revision + 1, 'ONE move per change');
  assert.equal(s.stories.stored().length, 2, 'hidden, not deleted (not the Stories-off path)');
  // An unblock lists the story again, one more move.
  await s.store.put(accountNamespace, accountStateRecordId, { format: accountStateFormat, versions: { [`block:${mara}`]: [NOW + 1, '0'] } });
  assert.deepEqual([boundary['stories.status']({}).rows, s.stories.revision()], [2, revision + 2]);
});

test('MSGR-11.165 N2: a group story leaves the list once its author is no longer an active member, before expiry', async () => {
  const s = storyState({ now: NOW, seed: [storedStory({ authorAci: ines, groupId: tenants, timestamp: NOW - hour }), storedStory({ authorAci: mara, timestamp: NOW - 3 * hour })] });
  await sync(s, snapshotOf());
  assert.deepEqual(names(s), ['Tenants Union', 'Peer 0']);
  const revision = s.stories.revision(), held = s.stories.snapshot();
  await sync(s, snapshotOf({ members: [cara] }));
  // The renderer's gate (same revision and row count = fetch nothing) must see the change: revision first.
  const answer = storiesBoundary(() => s.stories)['stories.status']({});
  assert.deepEqual([answer.revision, answer.rows], [revision + 1, 1], 'the membership change alone moves revision');
  assert.deepEqual(names(s), ['Peer 0']);
  assert.equal(held.current(), false);
  assert.equal(s.stories.stored().length, 2, 'hidden, not deleted');
});

test('MSGR-11.165 N3: at the 500-story cap one sender\'s flood evicts its own soonest-expiring story, never another sender\'s', async () => {
  // Cara's one story expires soonest of all; Mara holds the other 499.
  const caras = storedStory({ authorAci: cara, timestamp: NOW - 20 * hour });
  const maras = Array.from({ length: maxStories - 1 }, (_, i) => storedStory({ authorAci: mara, timestamp: NOW - 10 * hour + i }));
  const s = storyState({ now: NOW, seed: [caras, ...maras] });
  await sync(s, snapshotOf());
  assert.equal(await s.stories.accept(mara, story(NOW), null), null);
  let stored = s.stories.stored();
  assert.equal(stored.length, maxStories, 'the cap holds');
  assert.ok(stored.some((e) => e.authorAci === cara), 'the flooding sender evicted its own story, not Cara\'s only one');
  assert.equal(stored.some((e) => e.timestamp === maras[0].timestamp && e.authorAci === mara), false, 'Mara\'s soonest-expiring story left');
  // A third sender's newcomer also takes from the fullest bucket (Mara's), not Cara's soonest-expiring one.
  assert.equal(await s.stories.accept(jonas, story(NOW + 1), null), null);
  stored = s.stories.stored();
  assert.equal(stored.length, maxStories);
  assert.deepEqual([cara, jonas].map((who) => stored.filter((e) => e.authorAci === who).length), [1, 1]);
  assert.equal(s.store.get(storiesNamespace, storyRecordId(cara, caras.timestamp)).authorAci, cara);
});

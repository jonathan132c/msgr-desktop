// MSGR-33.11-DESKTOP review round 1 (PR #238), through the production boundaries over the production search, chat list and lock:
//   R1  a VIEW-ONCE message of a locked chat gets no thumbnail, picture, frames or Save (search.ts quotable() hides view-once, so a
//       lookup built on it let the media through);
//   R2  search.run works out the locked chats ONCE per call (it read the lock, a full chat-list build, once per hit);
//   R3  messages.list / search.result built BEFORE a lock serve nothing of the chat once it locks (no re-open needed);
//   R4  resume() builds the chat list at most once however many unlisted locked peers it evaluates; messages.open of a locked
//       chat builds the chat list once (the lock's own check builds none);
//   R5  the "Require screenshot blocking" switches draw the app's reference switch (workspace.css --ws-privacy-* tokens, the
//       Privacy switches' --color-line / --color-muted / --color-accent-fade / --color-on-accent), no invented size or colour.
// Only the network edge and the clock are controlled (fixtures/messages/harness.mjs); the chat list is COUNTED through a spy that
// still reaches the production chats.ts. Pre-fix red run: test/fixtures/screenshot-policy/prefix-red.mjs <base>.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { composeScreenshots } from '../dist/main/screenshot-compose.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { declsOf, loadCascade } from './fixtures/tokens/css-cascade.mjs';

const ALICE = 'Alice Liddell', CANARY = 'canary-body-7f3';
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
const deliverFrom = async (f, device, doc) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now })]);
const direct = (handlers) => (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });

/** The production chat list behind a spy counting every full build (members() / rows()); listedChat() is a lookup, not a build. */
function countedChats(f) {
  const builds = { count: 0 };
  const chats = () => Object.freeze({ ...f.h.chats, members: () => { builds.count++; return f.h.chats.members(); }, rows: () => { builds.count++; return f.h.chats.rows(); } });
  return { builds, chats };
}
/** A second composition of the lock over the SAME store, lane and search as main.ts composes it, with the counted chat list. */
function counted(f) {
  const { builds, chats } = countedChats(f);
  const shots = composeScreenshots({ store: () => f.h.store(), context: () => f.h.context(), platform: () => 'linux', window: () => null, app: { version: '0.0.0-test' }, capturing: () => false, chats, search: () => f.h.search,
    lane: () => f.messages.pinLane(), emit: (event) => f.h.account.emit(event), exclusive: (work) => f.h.sync.exclusive(work), groups: () => ({ info: () => null }),
    now: () => f.h.clock.now, client: () => null });
  // The search boundary's lock reader as main.ts passes it (a pre-fix base only has the per-ref reader).
  const search = searchBoundary(() => f.h.search, chats, () => f.h.clock.now, () => null, () => null, () => null, () => f.h.ctx.aci, () => 0, shots.searchLocks ?? shots.lockedRef);
  return { builds, shots, call: direct(search) };
}
async function lockedAlice() {
  const f = await messagesFixture();
  const a1 = f.device(alice, 1);
  await f.pairWith(a1);
  return { f, a1, ref: await f.ref(ALICE) };
}

test('MSGR-33.11 R1 / R3: a view-once message of a locked chat gets no thumbnail, picture, frames or Save, and rows / results built before the lock serve nothing after it', async () => {
  const { f, a1, ref } = await lockedAlice();
  try {
    f.h.clock.now += 1000;
    await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: CANARY });
    const conversationId = f.h.chats.members().find((m) => m.row.ref === ref).id;
    f.h.clock.now += 1000;
    await f.h.search.recordMessageHistory([{ conversationId, id: `${alice}:${f.h.clock.now}`, at: f.h.clock.now, outgoing: false, text: '', expiresAt: null, viewOnce: true }]);
    const once = f.h.search.transcript(ref, null).messages.find((m) => m.quotable === false);
    assert.ok(once, 'the view-once message is live in the chat');
    const calls = [];
    const stub = { thumbnail: () => { calls.push('thumbnail'); return { thumb: { width: 1, height: 1, rgba: new Uint8Array(4) } }; },
      image: async () => { calls.push('image'); return { state: 'ready', view: { width: 1, height: 1, rgba: new Uint8Array(4) } }; },
      animation: async () => { calls.push('animation'); return { state: 'none', frames: null }; }, cancelAnimation: () => {}, save: async () => { calls.push('save'); return true; }, video: async () => null };
    const call = direct({ ...f.handlers, ...attachmentsBoundary(() => stub, () => ({ revealAllowed: () => true }), f.screenshots.lockedMessage) });
    const media = async () => [(await call('attachments.thumbnail', { messageRef: once.messageRef })).state, (await call('attachments.image', { messageRef: once.messageRef })).state,
      (await call('attachments.animation', { messageRef: once.messageRef, requestRef: 'c'.repeat(32), cancel: false })).state, (await call('attachments.save', { messageRef: once.messageRef })).saved];
    assert.deepEqual(await media(), ['ready', 'ready', 'none', true], 'control: the unlocked chat serves the view-once media');
    // The snapshots a renderer holds BEFORE the lock: the open window's rows and the search results.
    const open = await call('messages.open', { chatRef: ref, messageRef: '' }), searched = await call('search.run', { text: 'canary', chatRef: '' });
    assert.ok(open.count >= 2); assert.equal(searched.count, 1);
    assert.equal((await call('messages.list', { index: 0 })).found, true); assert.equal((await call('search.result', { index: 0 })).found, true);
    f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, true));
    assert.equal((await f.call('screenshots.status', { ref, open: '' })).locked, true);
    calls.length = 0;
    assert.deepEqual(await media(), ['protected', 'protected', 'protected', false], 'R1: the view-once media of the locked chat is protected');
    assert.deepEqual(calls, [], 'R1: no media service was reached');
    const rows = []; for (let index = 0; index < open.count; index++) rows.push(await call('messages.list', { index }));
    assert.deepEqual(rows.map((r) => r.found), rows.map(() => false), 'R3: no row of the window opened before the lock');
    assert.equal((await call('search.result', { index: 0 })).found, false, 'R3: no result of the search run before the lock');
    assert.equal(JSON.stringify(rows).includes('canary'), false);
    // The lock lifts: a fresh open serves the rows again.
    f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, false));
    assert.ok((await call('messages.open', { chatRef: ref, messageRef: '' })).count >= 2);
    assert.equal((await call('messages.list', { index: 0 })).found, true);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 R2 / R4: search.run, messages.open and resume() build the chat list at most once per call while a chat is locked', async () => {
  const { f, a1, ref } = await lockedAlice();
  try {
    for (let i = 0; i < 5; i++) { f.h.clock.now += 1000; await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: `${CANARY} ${i}` }); }
    f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, true));
    const { builds, shots, call } = counted(f);
    assert.equal(shots.lockedRef(ref), true);
    builds.count = 0;
    assert.equal((await call('search.run', { text: 'canary', chatRef: '' })).count, 0, 'the locked chat\'s five hits are dropped');
    assert.equal(builds.count, 1, 'R2: ONE chat-list build for the whole search, not one per hit');
    builds.count = 0;
    assert.equal((await call('messages.open', { chatRef: ref, messageRef: '' })).revision, 'locked');
    assert.equal(builds.count, 1, 'R4: messages.open of a locked chat builds the chat list once');
    // Two peers whose requirement is on but who have no listed chat (Delete, this device only): resume() asks the list once.
    const ghosts = ['0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b', '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c'];
    await shots.state.update((s) => ({ ...s, peers: { ...s.peers, ...Object.fromEntries(ghosts.map((aci) => [aci, { on: true, ts: 1 }])) } }));
    builds.count = 0;
    await shots.lock.resume(); await shots.settled();
    assert.ok(builds.count <= 1, `R4: resume() built the chat list ${builds.count} times`);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 R5: the screenshot switches take the reference switch tokens and colours, with no px literal of their own', async () => {
  // MSGR-11.269 nit 6: the track and knob are workspace.css's reference-switch rules (their selector lists name the shots selectors too),
  // read through the production cascade reader; screenshot-lock.css keeps only what the reference rules lack.
  const cascade = await loadCascade(new URL('../', import.meta.url));
  const body = (selector) => {
    const found = cascade.componentRules.filter((r) => r.file === 'workspace.css' && !r.context.media && r.selectors.includes(selector));
    assert.equal(found.length, 1, `${selector} is declared once in workspace.css`);
    return declsOf(found[0]);
  };
  const track = body('.shots-switch-track'), knob = body('.shots-switch-track::after');
  const on = body('button.shots-switch[aria-checked="true"] .shots-switch-track'), onKnob = body('button.shots-switch[aria-checked="true"] .shots-switch-track::after');
  for (const [prop, token] of [['width', '--ws-privacy-track-w'], ['height', '--ws-privacy-track-h'], ['padding', '--ws-privacy-track-pad'], ['border-radius', '--ws-privacy-track-radius']])
    assert.equal(track[prop], `var(${token})`, token);
  assert.equal(knob.width, 'var(--ws-privacy-knob)'); assert.equal(knob.height, 'var(--ws-privacy-knob)');
  assert.equal(track.background, 'var(--color-line)'); assert.equal(knob.background, 'var(--color-muted)');
  assert.equal(on.background, 'var(--color-accent-fade)'); assert.equal(onKnob.background, 'var(--color-on-accent)');
  for (const [name, decls] of [['track', track], ['knob', knob], ['on', on], ['on knob', onKnob]]) assert.doesNotMatch(JSON.stringify(decls), /\d+px/, `${name}: no invented px value`);
  // The tokens are the workspace's reference switch (48 x 28 track, 3 px padding, 14 px radius, 22 px knob).
  const workspace = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  for (const [token, value] of [['--ws-privacy-track-w', '48px'], ['--ws-privacy-track-h', '28px'], ['--ws-privacy-track-pad', '3px'], ['--ws-privacy-track-radius', '14px'], ['--ws-privacy-knob', '22px']])
    assert.match(workspace, new RegExp(`${token}: ${value};`), token);
});

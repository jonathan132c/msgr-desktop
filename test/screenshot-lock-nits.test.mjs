// MSGR-11.269-DESKTOP: the six review nits of MSGR-33.11-DESKTOP, through the production boundaries over the production lock, search, chat
// list and typing service (fixtures/messages/harness.mjs: only the network edge, the clock and, for N1, the attachment decode service are
// controlled), and the verbatim renderer scripts over the fake DOMs.
//   N1  attachments.image / attachments.animation ask the chat lock AGAIN after the decode (a lock that lands meanwhile wins);
//   N2  declined (source comment on screenshot-lock.ts lockedMessage); the pin is the cost it names, green before and after;
//   N3  a locked chat row carries no typing (main process) and the renderer shows none either;
//   N4  typing.status of a locked chat reads inactive, so #typing is hidden and #typing-live emptied; main.ts wires it;
//   N5  the group note survives the one paint after a refusal and never carries over to another group;
//   N6  the shots switch shares workspace.css's reference-switch rules (static cascade equivalence, not a measured layout).
// Controls are named C*. Pre-fix red run: test/fixtures/screenshot-policy/prefix-red-msgr-11-269.mjs <base>.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { composeScreenshots } from '../dist/main/screenshot-compose.js';
import { dispatchCapability } from '../dist/main/security.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { loadScreenshotUi } from './fixtures/screenshot-policy/ui.mjs';
import { declsOf, loadCascade, norm, resolve } from './fixtures/tokens/css-cascade.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club', BODY = 'lock-nits-body';
const REQ = 'c'.repeat(32);
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
const typingDoc = (action, timestamp) => ({ v: 1, kind: 'typing', action, timestamp });
const deliverFrom = async (f, device, doc) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now })]);
const direct = (handlers) => (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const classes = (n) => n.className.split(' ');
/** The peer's requirement flips (a later timestamp each time), through the real receive lane. */
async function setPolicy(f, a1, on) { f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, on)); }

/** Alice paired and one live text from her; its opaque message ref comes from the production transcript. */
async function aliceWithText(options = {}) {
  const f = await messagesFixture(options), a1 = f.device(alice, 1);
  await f.pairWith(a1);
  const ref = await f.ref(ALICE);
  f.h.clock.now += 1000;
  await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: BODY });
  const message = f.h.search.transcript(ref, null).messages.find((m) => m.text === BODY) ?? f.h.search.transcript(ref, null).messages.at(-1);
  assert.ok(message?.messageRef, 'the text is live in the chat');
  return { f, a1, ref, messageRef: message.messageRef };
}
const pixel = () => ({ width: 1, height: 1, rgba: new Uint8Array([9, 9, 9, 9]) });
const frames = () => ({ width: 1, height: 1, delays: [100], plays: 1, rgba: new Uint8Array([9, 9, 9, 9]) });
/** The production attachments boundary over a stub decode service whose image / animation run `during` before they answer. */
function media(f, { image, animation }) {
  const stub = { thumbnail: () => null, image, animation, cancelAnimation: () => {}, save: async () => false, video: async () => null };
  return direct({ ...f.handlers, ...attachmentsBoundary(() => stub, () => ({ revealAllowed: () => true }), f.screenshots.lockedMessage) });
}
const noPixelsEmpty = { width: 0, height: 0, rgba: '' };

// ---- N1: the lock is re-checked after the decode.
test('MSGR-11.269 N1 image: a lock that lands while the decode runs answers protected, with no pixel', async () => {
  const { f, a1, messageRef } = await aliceWithText();
  try {
    const call = media(f, { image: async () => { await setPolicy(f, a1, true); return { state: 'ready', view: pixel() }; }, animation: async () => ({ state: 'none', frames: null }) });
    const answer = await call('attachments.image', { messageRef });
    assert.deepEqual([answer.state, answer.width, answer.height, answer.rgba], ['protected', 0, 0, '']);
  } finally { await f.cleanup(); }
});

test('MSGR-11.269 N1 animation: a lock that lands while the decode runs answers protected, no frame, and the stub\'s pixels are zeroed', async () => {
  const { f, a1, messageRef } = await aliceWithText();
  try {
    const made = frames();
    const call = media(f, { image: async () => ({ state: 'none' }), animation: async () => { await setPolicy(f, a1, true); return { state: 'ready', frames: made }; } });
    const answer = await call('attachments.animation', { messageRef, requestRef: REQ, cancel: false });
    assert.deepEqual([answer.state, answer.width, answer.height, answer.frames, answer.plays, answer.delays, answer.rgba], ['protected', 0, 0, 0, 0, '', '']);
    assert.deepEqual([...made.rgba], [0, 0, 0, 0], 'the decoded frames were zeroed');
  } finally { await f.cleanup(); }
});

test('MSGR-11.269 N1 decrypt-lock: a lock landing while the decode answers decrypt wins over the state (image and animation)', async () => {
  const { f, a1, messageRef } = await aliceWithText();
  try {
    const call = media(f, { image: async () => { await setPolicy(f, a1, true); return { state: 'decrypt', view: null }; }, animation: async () => ({ state: 'decrypt', frames: null }) });
    assert.equal((await call('attachments.image', { messageRef })).state, 'protected');
    // Locked from the start: the first check answers without reaching the decode (unchanged).
    assert.equal((await call('attachments.animation', { messageRef, requestRef: REQ, cancel: false })).state, 'protected');
  } finally { await f.cleanup(); }
});

test('MSGR-11.269 C1 controls: unlocked ready / transport / decrypt stay distinct, and a cancellation during the decode still answers cancelled under a lock', async () => {
  const { f, a1, messageRef } = await aliceWithText();
  try {
    let image = { state: 'ready', view: pixel() }, animation = { state: 'ready', frames: frames() };
    const call = media(f, { image: async () => image, animation: async () => animation });
    const ask = async () => [(await call('attachments.image', { messageRef })).state, (await call('attachments.animation', { messageRef, requestRef: REQ, cancel: false })).state];
    assert.deepEqual(await ask(), ['ready', 'ready'], 'unlocked: the picture and frames cross');
    image = { state: 'transport', view: null }; animation = { state: 'transport', frames: null };
    assert.deepEqual(await ask(), ['transport', 'transport']);
    image = { state: 'decrypt', view: null }; animation = { state: 'decrypt', frames: null };
    assert.deepEqual(await ask(), ['decrypt', 'decrypt']);
    const cancelling = media(f, { image: async () => ({ state: 'none' }), animation: async () => { await setPolicy(f, a1, true); return { state: 'cancelled', frames: null }; } });
    const answer = await cancelling('attachments.animation', { messageRef, requestRef: REQ, cancel: false });
    assert.equal(answer.state, 'cancelled', 'cancellation keeps precedence over the lock re-check');
    assert.deepEqual([answer.width, answer.height, answer.rgba], [0, 0, '']);
  } finally { await f.cleanup(); }
});

// ---- N2: declined. The cost the source comment names, pinned (green before and after: it is not a fix).
test('MSGR-11.269 N2 (declined) lockedMessage builds no chat list while nothing requires, and exactly one per call while a chat is locked', async () => {
  const { f, a1, ref, messageRef } = await aliceWithText();
  try {
    const builds = { count: 0 };
    const chats = () => Object.freeze({ ...f.h.chats, members: () => { builds.count++; return f.h.chats.members(); }, rows: () => { builds.count++; return f.h.chats.rows(); } });
    const shots = composeScreenshots({ store: () => f.h.store(), context: () => f.h.context(), platform: () => 'linux', window: () => null, chats, search: () => f.h.search,
      lane: () => f.messages.pinLane(), emit: (event) => f.h.account.emit(event), exclusive: (work) => f.h.sync.exclusive(work), groups: () => ({ info: () => null }),
      now: () => f.h.clock.now, client: () => null });
    for (let i = 0; i < 3; i++) assert.equal(shots.lockedMessage(messageRef), false);
    assert.equal(builds.count, 0, 'nothing required: members() is never built');
    await setPolicy(f, a1, true);
    assert.equal(shots.lockedRef(ref), true);
    builds.count = 0;
    for (let i = 0; i < 3; i++) assert.equal(shots.lockedMessage(messageRef), true);
    assert.equal(builds.count, 3, 'one chat-list build per call');
  } finally { await f.cleanup(); }
});

// ---- N3: a locked row carries no typing.
/** Every listed row as chats.list answers it. */
async function listed(f) {
  const s = await f.call('chats.status'), out = [];
  for (let index = 0; index < s.rows; index++) out.push(await f.call('chats.list', { index }));
  return out;
}
test('MSGR-11.269 N3 main: Alice\'s typing shows on her row; once her requirement locks the chat the row reads locked with no composing / composingPhrase', async () => {
  const f = await messagesFixture({ typing: true }), a1 = f.device(alice, 1);
  try {
    await f.pairWith(a1);
    await deliverFrom(f, a1, typingDoc('started', f.h.clock.now));
    const before = (await listed(f)).find((r) => r.title === ALICE);
    assert.deepEqual([before.composing, before.locked], [true, false], 'control: unlocked, her row says typing');
    await setPolicy(f, a1, true);
    const row = (await listed(f)).find((r) => r.title === ALICE);
    assert.deepEqual([row.locked, row.composing, row.composingPhrase], [true, false, '']);
  } finally { await f.cleanup(); }
});

/** What a row SHOWS: its .row-typing node, its preview and its accessible name. */
function shows(view, title) {
  const r = view.row(title), bottom = r.children[1].children[1];
  const typing = bottom.children.find((n) => classes(n).includes('row-typing')) ?? null, preview = bottom.children.find((n) => classes(n).includes('chat-row-preview'));
  return { typing: typing === null ? null : typing.textContent, preview: preview.textContent, label: String(r.getAttribute('aria-label')) };
}
test('MSGR-11.269 N3 renderer: a forged locked + composing row (direct and group) shows no typing; the preview stays "Locked: screenshots allowed"', async () => {
  const f = await messagesFixture({ typing: true, aliceInGroup: true });
  try {
    await f.pairWith(f.device(alice, 1));
    const forged = { locked: true, composing: true, composingPhrase: 'Ines is typing' };
    const view = await loadChatsUi(async (channel, payload) => {
      const answer = await f.call(channel, payload);
      return channel === 'chats.list' && answer.found && (answer.title === ALICE || answer.title === GROUP) ? { ...answer, ...forged } : answer;
    });
    view.by('sync').hidden = false; await view.rendered(1);
    await view.until(() => view.row(ALICE) !== null && view.row(GROUP) !== null && view.row(ALICE).dataset.locked === 'true' && view.row(GROUP).dataset.locked === 'true', 'both rows listed locked');
    for (const title of [ALICE, GROUP]) {
      const shown = shows(view, title);
      assert.equal(shown.typing, null, `${title}: no .row-typing`);
      assert.equal(shown.preview, 'Locked: screenshots allowed', `${title}: the lock copy stays`);
      assert.ok(shown.label.split(', ').includes('locked'), `${title}: named locked`);
      assert.doesNotMatch(shown.label, /typing/, `${title}: not named typing`);
    }
  } finally { await f.cleanup(); }
});

// ---- N4: a locked chat's typing row.
test('MSGR-11.269 N4 main: typing.status reads active while Alice types, inactive with an empty phrase while her chat is locked, active again once unlocked', async () => {
  const f = await messagesFixture({ typing: true }), a1 = f.device(alice, 1);
  try {
    await f.pairWith(a1);
    const ref = await f.ref(ALICE);
    await deliverFrom(f, a1, typingDoc('started', f.h.clock.now));
    assert.deepEqual(await f.call('typing.status', { ref }), { schemaVersion: 1, active: true, phrase: `${ALICE} is typing` });
    await setPolicy(f, a1, true);
    assert.deepEqual(await f.call('typing.status', { ref }), { schemaVersion: 1, active: false, phrase: '' }, 'the lock hides it');
    await setPolicy(f, a1, false);
    assert.deepEqual(await f.call('typing.status', { ref }), { schemaVersion: 1, active: true, phrase: `${ALICE} is typing` }, 'neither a stop nor the expiry hid it: the lock did');
  } finally { await f.cleanup(); }
});

test('MSGR-11.269 N4 wiring: main.ts hands the typing boundary the pure lock reader, in place on its one line (the file stays at 700 lines)', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.typingBoundary\(\(\) => typing, screenshots\.lock\.lockedRef\)/);
  assert.equal(main.split('\n').length - (main.endsWith('\n') ? 1 : 0), 700, 'the size gate allows no more');
});

test('MSGR-11.269 N4 renderer: through typing.js a lock hides #typing and empties #typing-live; unlocked it shows the phrase again', async () => {
  const f = await messagesFixture({ typing: true }), a1 = f.device(alice, 1);
  try {
    const view = await loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), { search: true, composer: true, typing: true });
    assert.ok(view.typingLoaded, 'typing.js ran');
    await view.rendered(1);
    const row = view.by('typing');
    const polls = () => Number(row.dataset.polls ?? 0);
    const poll = async (name) => { const n = polls(); view.tick(); await view.until(() => polls() > n, name); };
    await f.pairWith(a1);
    const n = polls(); view.row(ALICE).click(); await view.until(() => polls() > n, 'Alice opened');
    await deliverFrom(f, a1, typingDoc('started', f.h.clock.now));
    await poll('typing shown');
    assert.deepEqual([view.showTyping().hidden, view.showTyping().live], [false, `${ALICE} is typing`], 'control: shown while unlocked');
    await setPolicy(f, a1, true);
    await poll('locked poll');
    assert.deepEqual([view.showTyping().hidden, view.showTyping().state, view.by('typing-live').textContent], [true, 'idle', ''], 'the lock hid the row and emptied the live region');
    await setPolicy(f, a1, false);
    await poll('unlocked poll');
    assert.deepEqual([view.showTyping().hidden, view.showTyping().live], [false, `${ALICE} is typing`], 'shown again once unlocked');
  } finally { await f.cleanup(); }
});

// ---- N5: the group note.
const status = (extra = {}) => ({ schemaVersion: 1, found: true, kind: 'group', required: false, settable: true, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 1, shielded: false, ...extra });
const REF = 'a'.repeat(32), REF2 = 'b'.repeat(32), NOTE = 'Only admins can change this';

test('MSGR-11.269 N5 carry-over: the note of a refused change in one group is gone once another group is chosen', async () => {
  const ui = await loadScreenshotUi(async (channel) => (channel === 'screenshots.set' ? { schemaVersion: 1, done: false, state: 'forbidden', note: NOTE } : status()));
  await ui.choose(REF);
  const sw = ui.by('group-shots-switch'), note = ui.by('group-shots-note');
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.deepEqual([note.hidden, note.textContent], [false, NOTE], 'control: the refusal shows its note');
  await ui.choose(REF2);
  assert.deepEqual([ui.by('group-shots').hidden, note.hidden, note.textContent], [false, true, ''], 'the other group is settable and shows no note');
});

test('MSGR-11.269 N5 refused: the note survives the one paint after a refusal that makes the switch unsettable, and goes with the next poll', async () => {
  const group = { settable: true };
  const ui = await loadScreenshotUi(async (channel) => {
    if (channel === 'screenshots.set') { group.settable = false; return { schemaVersion: 1, done: false, state: 'forbidden', note: NOTE }; }
    return status({ settable: group.settable });
  });
  await ui.choose(REF);
  const sw = ui.by('group-shots-switch'), note = ui.by('group-shots-note');
  await sw.dispatch('click', { isTrusted: true }); await ui.settle();
  assert.equal(ui.by('group-shots').hidden, true, 'the restart\'s status says this account may not set it');
  assert.deepEqual([note.hidden, note.textContent], [false, NOTE], 'the note is still shown after that paint');
  await ui.tick();
  assert.deepEqual([note.hidden, note.textContent], [true, ''], 'and hidden after one more');
});

// ---- N6: one set of reference-switch rules.
test('MSGR-11.269 N6 the shots switch is the reference switch: workspace.css\'s rules name both, screenshot-lock.css keeps only flex-shrink and content, resolved values are equal in every theme', async () => {
  const cascade = await loadCascade(new URL('../', import.meta.url));
  const pairs = [['.privacy-track', '.shots-switch-track'], ['.privacy-knob', '.shots-switch-track::after'],
    ['.privacy-switch[aria-checked="true"] .privacy-track', 'button.shots-switch[aria-checked="true"] .shots-switch-track'],
    ['.privacy-switch[aria-checked="true"] .privacy-knob', 'button.shots-switch[aria-checked="true"] .shots-switch-track::after']];
  for (const [privacy, shots] of pairs) {
    const shared = cascade.componentRules.filter((r) => r.file === 'workspace.css' && !r.context.media && r.selectors.includes(privacy));
    assert.equal(shared.length, 1, `${privacy} is declared once`);
    assert.ok(shared[0].selectors.includes(shots), `${privacy} and ${shots} share one rule`);
  }
  const own = cascade.componentRules.filter((r) => r.file === 'screenshot-lock.css' && r.selectors.some((s) => s.includes('shots-switch-track')));
  assert.deepEqual(own.map((r) => [r.selectors.join(','), Object.keys(declsOf(r)).join(',')]), [['.shots-switch-track', 'flex-shrink'], ['.shots-switch-track::after', 'content']]);
  const props = { track: ['width', 'height', 'padding', 'border-radius', 'background', 'justify-content', 'align-items', 'display', 'box-sizing'], knob: ['width', 'height', 'border-radius', 'background'],
    on: ['background', 'justify-content'], onKnob: ['background'] };
  const kinds = ['track', 'knob', 'on', 'onKnob'];
  assert.equal(cascade.contexts.length, 6);
  for (const ctx of cascade.contexts) {
    pairs.forEach(([privacy, shots], i) => {
      for (const prop of props[kinds[i]]) {
        const want = cascade.computed('workspace.css', privacy, prop, ctx), got = cascade.computed('workspace.css', shots, prop, ctx);
        assert.notEqual(want, null, `${ctx.name}: ${privacy} ${prop} is declared`);
        assert.equal(got, want, `${ctx.name}: ${shots} ${prop}`);
      }
    });
    assert.equal(norm(resolve('var(--color-accent-fade)', ctx.vars)), cascade.computed('workspace.css', pairs[2][1], 'background', ctx), `${ctx.name}: the on track keeps the accent fade`);
  }
});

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
// MSGR-11.271-DESKTOP (the bottom section): N1 declined (the status poll's lookup cost, pinned), N2 the cover's colour token, N3 its z-index
// under the details slide-over; N2 / N3 are static cascade proofs, not a measured paint. Red run: fixtures/screenshot-policy/prefix-red-msgr-11-271.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { composeScreenshots } from '../dist/main/screenshot-compose.js';
import { certifiedForPlatform } from './fixtures/window-protection/certified.mjs'; // MSGR-16.3: darwin here means a CERTIFIED macOS (a flag alone no longer shields)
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
    const shots = composeScreenshots({ store: () => f.h.store(), context: () => f.h.context(), platform: () => 'linux', window: () => null, app: { version: '0.0.0-test' }, capturing: () => false, chats, search: () => f.h.search,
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

test('MSGR-11.269 N4 wiring: main.ts hands the typing boundary the pure lock reader, in place on its one line (the file stays at 699 lines)', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.typingBoundary\(\(\) => typing, screenshots\.lock\.lockedRef\)/);
  // MSGR-23.7-DESKTOP's story-reply wiring left main.ts one line shorter (699); the size gate still allows no more than 700.
  assert.equal(main.split('\n').length - (main.endsWith('\n') ? 1 : 0), 699, 'the size gate allows no more');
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

// ---- MSGR-11.271-DESKTOP: the three review nits of MSGR-33.12-DESKTOP (call counts and the static cascade, not a measured paint).
const hex32 = (c) => c.repeat(32), UNLISTED = ['d', 'e', 'f', '9'].map((c) => hex32(c));

/** The production screenshots composition over a spy on the chat reads a status poll could make, and ONE fake window (the shield remembers per window object). */
function counted(f, platform) {
  const count = { lookups: 0, builds: 0 }, window = { calls: [], isDestroyed: () => false, setContentProtection(on) { window.calls.push(on); } };
  const chats = () => Object.freeze({ ...f.h.chats, listedChat: (ref) => { count.lookups++; return f.h.chats.listedChat(ref); },
    members: () => { count.builds++; return f.h.chats.members(); }, rows: () => { count.builds++; return f.h.chats.rows(); } });
  const shots = composeScreenshots({ store: () => f.h.store(), context: () => f.h.context(), platform: () => platform, window: () => window, app: { version: '0.0.0-test' }, ...certifiedForPlatform(platform), capturing: () => false, chats, search: () => f.h.search,
    lane: () => f.messages.pinLane(), emit: (event) => f.h.account.emit(event), exclusive: (work) => f.h.sync.exclusive(work), groups: () => ({ info: () => null }),
    now: () => f.h.clock.now, client: () => null });
  const call = direct(shots.boundary);
  /** One status poll through the dispatcher: the chat lookups it made (listedChat) and what it answered. */
  const poll = async (ref, ...open) => {
    count.lookups = 0; count.builds = 0;
    const answer = await call('screenshots.status', { ref, open: open.join(' ') });
    return { lookups: count.lookups, builds: count.builds, shielded: answer.shielded };
  };
  return { poll };
}

test('MSGR-11.271 N1 (declined) the status poll looks a chat up only while a requirement is on: one lookup when the first shown chat is protected, one per distinct ref (4 at most) otherwise, never memoised', async () => {
  const { f, a1, ref } = await aliceWithText();
  try {
    const darwin = counted(f, 'darwin'), linux = counted(f, 'linux');
    for (let i = 0; i < 3; i++) assert.deepEqual([(await darwin.poll(ref, ...UNLISTED.slice(0, 3))).lookups], [0], 'nothing required: no chat lookup');
    await setPolicy(f, a1, true);
    const first = await darwin.poll(ref, ...UNLISTED.slice(0, 3));
    assert.deepEqual([first.lookups, first.shielded], [1, true], 'the first shown chat is protected: the scan stops there');
    for (let i = 0; i < 2; i++) {
      const miss = await darwin.poll(UNLISTED[0], UNLISTED[1], UNLISTED[2], UNLISTED[3]);
      assert.deepEqual([miss.lookups, miss.shielded], [4, false], `ref + 3 open refs, none listed: 4 lookups (poll ${i + 1}, no memo)`);
    }
    for (let i = 0; i < 2; i++) {
      const last = await darwin.poll(UNLISTED[0], UNLISTED[1], UNLISTED[2], ref);
      assert.deepEqual([last.lookups, last.shielded], [4, true], `the protected chat last: 4 lookups, shielded (poll ${i + 1}, no memo)`);
    }
    assert.deepEqual([(await darwin.poll(ref)).lookups], [1], 'one shown chat: one lookup, repeated polls the same');
    // This computer cannot block screenshots, so the requirement never shields: no SHIELD lookup. MSGR-16.3-DESKTOP: the OTHER columns' chats are asked whether
    // they are LOCKED now (the answer's `lockedOpen`), one lookup per open ref (3 at most), only while a requirement is on and this computer cannot protect.
    const off = await linux.poll(ref, ...UNLISTED.slice(0, 3));
    assert.deepEqual([off.lookups, off.shielded], [3, false]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.271 N1 (declined) a status poll builds no chat list for the shield (the lookup is one listing pass, not a members() build)', async () => {
  const { f, a1, ref } = await aliceWithText();
  try {
    const shots = counted(f, 'darwin');
    const idle = await shots.poll(UNLISTED[0], UNLISTED[1]);
    await setPolicy(f, a1, true);
    const requiring = await shots.poll(UNLISTED[0], UNLISTED[1], UNLISTED[2], UNLISTED[3]);
    assert.equal(requiring.builds, idle.builds, 'four more lookups added no members() / rows() build');
    assert.ok(requiring.lookups > idle.lookups);
  } finally { await f.cleanup(); }
});

// ---- N2: the cover's colour is the mode-fixed light surface token.
test('MSGR-11.271 N2 the white cover is var(--light-color-surface), #FFFFFF in every theme, declared once in the unconditional :root block; no keyword, no raw hex, no "no token" claim left', async () => {
  const cascade = await loadCascade(new URL('../', import.meta.url));
  assert.equal(cascade.contexts.length, 6);
  const declared = cascade.declared('screenshot-lock.css', '.screenshot-whiteout', 'background');
  assert.equal(norm(declared.value), 'var(--light-color-surface)', 'the token, not the `white` keyword and not a hex');
  for (const ctx of cascade.contexts) {
    assert.equal(cascade.computed('screenshot-lock.css', '.screenshot-whiteout', 'background', ctx), '#FFFFFF', `${ctx.name}: opaque white`);
  }
  const owners = cascade.tokenRules.filter((r) => declsOf(r)['--light-color-surface'] !== undefined);
  assert.equal(owners.length, 1, 'the token is declared once');
  assert.deepEqual([owners[0].selectors, owners[0].context], [[':root'], {}], 'in the rule every theme matches: no @media, no data-theme');
  for (const path of ['src/renderer/screenshot-lock.css', 'docs/product/desktop-spec.md', 'CLAUDE.md']) {
    assert.doesNotMatch(await read(path), /no (design )?token is theme-independent white/, `${path}: the claim the token disproves is gone`);
  }
});

// ---- N3: the cover is under the details slide-over, over the column's own layers.
test('MSGR-11.271 N3 the cover ties the details slide-over at z-index 2 and loses on tree order; the column makes no stacking context; nothing else at z >= 2 is a column layer', async () => {
  const cascade = await loadCascade(new URL('../', import.meta.url));
  const vars = cascade.contexts[0].vars;
  const zOf = (rule) => { const d = rule.decls.find((x) => x.prop === 'z-index'); return d ? Number(norm(resolve(d.value, vars))) : null; };
  const withZ = cascade.componentRules.filter((r) => zOf(r) !== null && !r.context.keyframes);
  const cover = withZ.filter((r) => r.file === 'screenshot-lock.css' && r.selectors.includes('.screenshot-whiteout'));
  assert.equal(cover.length, 1);
  const z = zOf(cover[0]);
  const details = withZ.filter((r) => r.file === 'workspace.css' && r.selectors.some((s) => /(^|\s)\.details$/.test(s)));
  assert.deepEqual(details.map((r) => r.selectors.join(',')).sort(), ['.details', '.workspace[data-multi] .details'], 'the multi-column rule and the narrow-window one');
  for (const r of details) assert.equal(zOf(r), z, `${r.selectors.join(',')} ties the cover, so tree order decides`);
  const html = await read('src/renderer/index.html');
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at('toasts') >= 0 && at('toasts') < at('columns') && at('columns') < at('details'), 'toasts, then #columns, then #details: the later sibling paints above at an equal z-index');
  // A column is no stacking context, so the fixed menus and dialogs inside #conversation are not trapped under the details panel.
  const own = cascade.componentRules.filter((r) => r.selectors.includes('.columns > .column'));
  assert.deepEqual(own.map((r) => r.decls.map((d) => `${d.prop}: ${d.value}`)), [['position: relative']]);
  const makers = /^(z-index|isolation|transform|filter|backdrop-filter|opacity|will-change|contain|perspective|mix-blend-mode)$/;
  const columnRules = cascade.componentRules.filter((r) => r.selectors.some((s) => /\.column(\[[^\]]*\])?$/.test(s)));
  assert.ok(columnRules.length >= 3, 'the sweep sees the column rules');
  assert.deepEqual(columnRules.flatMap((r) => r.decls.filter((d) => makers.test(d.prop)).map((d) => `${r.selectors.join(',')} ${d.prop}`)), []);
  // Every rule at z >= 2 is the cover, a details rule, or a fixed layer; every in-column layer (z 1) is under the cover.
  const stray = withZ.filter((r) => zOf(r) >= 2 && !cover.includes(r) && !details.includes(r) && !r.decls.some((d) => d.prop === 'position' && d.value === 'fixed'));
  assert.deepEqual(stray.map((r) => `${r.file} ${r.selectors.join(',')}`), []);
  const layers = withZ.filter((r) => zOf(r) < 2);
  assert.ok(layers.length >= 4, 'the in-column z-index 1 layers are seen (jump pill, hovered message, badges)');
  for (const r of layers) assert.ok(zOf(r) < z, `${r.selectors.join(',')} is under the cover`);
});

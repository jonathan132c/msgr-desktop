// MSGR-33.12-DESKTOP (main side) through the production path: a peer's screenshotPolicy arrives as a real libsignal frame, the renderer's
// screenshots.status {ref, open} report goes through the production dispatcher, the production lock rule (screenshot-lock.ts shields())
// decides, and the window's content protection (screenshot-window.ts) is requested on a FAKE window that records setContentProtection.
// Only the network edge, the clock and the window are controlled (fixtures/messages/harness.mjs, fixtures/groups/state.mjs). The real OS
// outcome (an actual screenshot, a recording) is NOT proven here: docs/manual-tests.md carries it as an attended, PENDING step.
// Every test name starts with MSGR-33.12.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { alice, entrypoint, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { certify } from './fixtures/window-protection/certified.mjs';

// MSGR-16.3-DESKTOP: a flag alone no longer shields (the MSGR-12.2 decision must allow), so these MSGR-33.12 cases run over a CONTROLLED certified
// fixture for the platform under test (`certify`); the uncertified production default is pinned in window-protection-policy.test.mjs. The window's
// flag is also the FLOOR now: ON on the first status poll and never turned off (the old "off when closed" cases keep it on, shielded false).
const ALICE = 'Alice Liddell', BOOK = 'Book club', CANARY = 'canary-body-9c1';
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
const lockDoc = (timestamp, locked) => ({ v: 1, kind: 'screenshotLock', timestamp, locked });
const deliverFrom = async (f, device, doc) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now })]);
const refused = /capability refused/;
const direct = (handlers) => (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
const locksOf = async (f, n) => (await f.reads(f.device(alice, n))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'screenshotLock');
/** A window that records every setContentProtection call. */
const fakeWindow = (extra = {}) => { const w = { calls: [], destroyed: false, setContentProtection(on) { w.calls.push(on); }, isDestroyed() { return w.destroyed; }, ...extra }; return w; };
const RAW = Object.freeze(['a', 'b', 'c', 'd'].map((c) => c.repeat(32)));

/** Both chats on `platform` with a fake window; Alice's direct chat and the Book club group. */
async function scene(platform, { window = fakeWindow() } = {}) {
  const g = await groupsFixture(), f = g.f;
  try {
    f.setPlatform(platform); f.setWindow(window); certify(f, platform);
    await f.pairWith(f.device(alice, 1));
    const A = await g.ref(ALICE), G = await g.ref(BOOK);
    return { g, f, A, G, window, status: (ref, open = '') => g.call('screenshots.status', { ref, open }) };
  } catch (error) { await g.cleanup().catch(() => undefined); throw error; }
}
const peerPolicy = async (f, on) => { f.h.clock.now += 1000; await deliverFrom(f, f.device(alice, 1), policy(f.h.clock.now, on)); };
const groupFlag = (f, on) => f.screenshots.state.update((s) => ({ ...s, groups: { ...s.groups, [groupId]: { on, revision: 9 } } }));

for (const platform of ['darwin', 'win32']) {
  test(`MSGR-33.12 AC1 (${platform}): setContentProtection(true) is the floor (on at the first poll, never off); \`shielded\` follows the shown chats; one call in all`, async () => {
    const { g, f, A, G, window, status } = await scene(platform);
    try {
      // Nothing required: the floor is on (one call, a new window is unprotected), but the answer says nothing is shielded (the white cover stays off).
      let s = await status(A);
      assert.equal(s.shielded, false); assert.deepEqual(window.calls, [true], 'the floor: the flag is on whatever is shown');
      // (1a) the peer requires blocking: opening the direct chat shields it; the chat is NOT locked here (certified fixture).
      await peerPolicy(f, true);
      s = await status(A);
      assert.deepEqual(window.calls, [true]); assert.equal(s.shielded, true); assert.equal(s.locked, false); assert.equal(s.lockTitle, '');
      // (1e) repeated polls of the same chat make no further call.
      for (let i = 0; i < 4; i++) assert.equal((await status(A)).shielded, true);
      assert.deepEqual(window.calls, [true], 'no per-poll churn');
      // (1d) switching to an unprotected chat no longer turns the flag off: the floor stays, only `shielded` drops.
      s = await status(G);
      assert.deepEqual(window.calls, [true]); assert.equal(s.shielded, false);
      // (1b) a group whose fetched flag is on is shielded the same way.
      await groupFlag(f, true);
      s = await status(G);
      assert.deepEqual(window.calls, [true]); assert.equal(s.shielded, true); assert.equal(s.kind, 'group'); assert.equal(s.locked, false);
      // (1c) no chat shown at all: the report answers found:false, nothing shielded, the flag still on.
      s = await status('');
      assert.deepEqual(window.calls, [true]);
      assert.deepEqual(s, { schemaVersion: 1, found: false, kind: '', required: false, settable: false, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 0, shielded: false, lockedOpen: '', openNote: '' });
    } finally { await g.cleanup(); }
  });
}

test('MSGR-33.12 AC1 failure boundary: a chat is protected by the PEER\'s requirement or the group\'s flag, never by this account\'s own requirement', async () => {
  const { g, f, A, window, status } = await scene('darwin');
  try {
    assert.equal((await g.call('screenshots.set', { ref: A, on: true })).done, true);
    await f.settled('own requirement set');
    const s = await status(A);
    assert.equal(s.required, true, 'the switch reads on'); assert.equal(s.shielded, false, 'but it protects nothing of the peer\'s content'); assert.deepEqual(window.calls, [true], 'the floor only');
    await peerPolicy(f, true);
    assert.equal((await status(A)).shielded, true); assert.deepEqual(window.calls, [true]);
  } finally { await g.cleanup(); }
});

test('MSGR-33.12 R11 multi-chat: a protected chat in another column keeps `shielded` on while the active chat is unprotected; closing that column drops it (the flag stays)', async () => {
  const { g, f, A, G, window, status } = await scene('darwin');
  try {
    await peerPolicy(f, true);
    const s = await status(G, A);                       // the active chat G is unprotected, A is open in a preview column
    assert.equal(s.shielded, true); assert.deepEqual(window.calls, [true]); assert.equal(s.kind, 'group'); assert.equal(s.locked, false);
    assert.equal((await status(G, A)).shielded, true); assert.deepEqual(window.calls, [true], 'still one call');
    assert.equal((await status(G, '')).shielded, false); assert.deepEqual(window.calls, [true], 'the column closed: the floor stays on');
    // No chat selected, a protected one still in a column: shielded.
    assert.equal((await status('', A)).shielded, true); assert.deepEqual(window.calls, [true]);
  } finally { await g.cleanup(); }
});

test('MSGR-33.12 R12 eager on: opening a protected chat\'s content turns protection on BEFORE the content answer, with no status call made', async () => {
  const f = await messagesFixture();
  try {
    const window = fakeWindow(); f.setPlatform('darwin'); f.setWindow(window); certify(f, 'darwin');
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    const ref = await f.ref(ALICE);
    f.h.clock.now += 1000; await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: CANARY });
    assert.deepEqual(window.calls, [], 'an unprotected chat: no call (the floor is applied by main.ts at window creation and by the status poll)');
    await peerPolicy(f, true);
    let seen = null;
    window.setContentProtection = (on) => { window.calls.push(on); seen ??= window.calls.length; };
    const open = await f.call('messages.open', { chatRef: ref, messageRef: '' });
    assert.deepEqual(window.calls, [true], 'requested by the content boundary itself'); assert.equal(seen, 1);
    const texts = []; for (let index = 0; index < open.count; index++) texts.push((await f.call('messages.list', { index })).text);
    assert.ok(texts.includes(CANARY), 'the content is answered (the chat is protected, not locked)');
    assert.deepEqual(window.calls, [true], 'content reads are not churn');
  } finally { await f.cleanup(); }
});

test('MSGR-33.12 R5: an unreadable screenshot record shields on macOS (fail closed); an unlisted or malformed ref never shields', async () => {
  const { g, f, A, window, status } = await scene('darwin');
  try {
    await f.h.store().put('inbox', 'screenshot-policy', { format: 'bogus' });
    const s = await status(A);
    assert.equal(s.shielded, true); assert.deepEqual(window.calls, [true]);
    assert.equal(f.screenshots.lock.shields('f'.repeat(32)), false, 'an unlisted ref never shields');
    assert.equal(f.screenshots.lock.shields('not a ref'), false, 'a malformed ref never shields');
  } finally { await g.cleanup(); }
});

test('MSGR-33.12 R6: a missing, destroyed or throwing window answers status normally with shielded false and no throw', async () => {
  const { g, f, A, window, status } = await scene('darwin');
  try {
    await peerPolicy(f, true);
    f.setWindow(null);
    assert.equal((await status(A)).shielded, false);
    f.setWindow(fakeWindow({ destroyed: true })); assert.equal((await status(A)).shielded, false);
    f.setWindow(fakeWindow({ setContentProtection() { throw new Error('boom'); } })); assert.equal((await status(A)).shielded, false);
    assert.deepEqual(window.calls, [], 'the original window was never reached');
    f.setWindow(window); assert.equal((await status(A)).shielded, true); assert.deepEqual(window.calls, [true]);
  } finally { await g.cleanup(); }
});

test('MSGR-33.12 R1: on Linux the same chat stays locked (card, no rows, the no-OS-API copy) and the flag is never turned OFF', async () => {
  const { g, f, A, window, status } = await scene('linux');
  try {
    await peerPolicy(f, true);
    const s = await status(A);
    assert.equal(s.locked, true); assert.equal(s.shielded, false); assert.match(s.lockBody, /only shares this chat with devices that block screenshots/);
    assert.equal(s.lockTitle, 'This computer can\'t block screenshots', 'unchanged: no OS API');
    assert.equal((await g.call('messages.open', { chatRef: A, messageRef: '' })).count, 0);
    await status(''); await status(A);
    assert.deepEqual(window.calls, [true], 'only the floor (Electron makes it a no-op on Linux); never false');
  } finally { await g.cleanup(); }
});

test('MSGR-33.12 AC3 consequence: on a CERTIFIED macOS the peer\'s requirement no longer locks the chat (row unlocked, rows served); Linux keeps the card', async () => {
  for (const [platform, locked] of [['darwin', false], ['linux', true]]) {
    const f = await messagesFixture();
    try {
      f.setPlatform(platform); f.setWindow(fakeWindow()); certify(f, platform);
      const a1 = f.device(alice, 1); await f.pairWith(a1);
      const ref = await f.ref(ALICE);
      f.h.clock.now += 1000; await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: CANARY });
      await peerPolicy(f, true);
      const s = await f.call('chats.status'); let row = null;
      for (let index = 0; index < s.rows; index++) { const r = await f.call('chats.list', { index }); if (r.ref === ref) row = r; }
      assert.equal(row.locked, locked, platform);
      const open = await f.call('messages.open', { chatRef: ref, messageRef: '' }), texts = [];
      for (let index = 0; index < open.count; index++) texts.push((await f.call('messages.list', { index })).text);
      assert.deepEqual(texts.includes(CANARY), !locked, platform); assert.equal(open.count === 0, locked, platform);
    } finally { await f.cleanup(); }
  }
});

test('MSGR-33.12 R3: a chat locked on this computer before the upgrade sends exactly ONE screenshotLock false to the peer on resume, and nothing else', async () => {
  const f = await messagesFixture();
  try {
    f.setPlatform('linux');
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    await f.h.phoneReads();
    await peerPolicy(f, true);
    for (const n of [1, 2]) { const docs = await locksOf(f, n); assert.equal(docs.length, 1); assert.equal(docs[0].locked, true); }
    f.setPlatform('darwin'); certify(f, 'darwin');         // the upgrade: this computer can (and is certified to) block screenshots now
    await f.screenshots.lock.resume(); await f.settled('resumed on macOS');
    for (const n of [1, 2]) { const docs = await locksOf(f, n); assert.equal(docs.length, 1, `device ${n}`); assert.deepEqual(docs[0], lockDoc(docs[0].timestamp, false)); }
    assert.deepEqual((await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => JSON.stringify(d).includes('screenshotLock')), [], 'none to own devices');
    assert.equal(f.groupPuts().length, 0, 'none to a group');
    await f.screenshots.lock.resume(); await f.settled('resumed again');
    for (const n of [1, 2]) assert.deepEqual(await locksOf(f, n), [], 'no second document');
  } finally { await f.cleanup(); }
});

test('MSGR-33.12 R7: the dispatcher refuses a locked-and-shielded answer, a found:false answer with any non-empty field and a missing shielded field', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref(ALICE);
    const lockedBase = { found: true, kind: 'direct', required: true, settable: true, locked: true, lockTitle: 'This computer can\'t block screenshots',
      lockBody: 'Alice Liddell only shares this chat with devices that block screenshots.', banner: '', revision: 1, lockedOpen: '', openNote: '' };
    const answers = (answer) => direct({ 'screenshots.status': () => ({ schemaVersion: 1, ...answer }) })('screenshots.status', { ref, open: '' });
    assert.equal((await answers({ ...lockedBase, shielded: false })).locked, true, 'control: a locked chat that is not shielded passes');
    await assert.rejects(answers({ ...lockedBase, shielded: true }), refused);
    const none = { found: false, kind: '', required: false, settable: false, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 0, lockedOpen: '', openNote: '' };
    assert.equal((await answers({ ...none, shielded: true })).shielded, true, 'control: a found:false report may say shielded');
    await assert.rejects(answers({ ...none, kind: 'direct', shielded: false }), refused);
    await assert.rejects(answers({ ...none, banner: 'x', shielded: false }), refused);
    await assert.rejects(answers({ ...none, revision: 2, shielded: false }), refused);
    await assert.rejects(answers(none), refused);
    await assert.rejects(answers({ ...none, shielded: 'yes' }), refused);
    assert.ok(Object.hasOwn(capabilities['screenshots.status'].request, 'open'));
  } finally { await f.cleanup(); }
});

test('MSGR-33.12 R14: the status request grammar refuses whole: a malformed ref or open, more than 3 refs, a duplicate, open containing ref, upper case, a stray space', async () => {
  const f = await messagesFixture();
  try {
    const [a, b, c, d] = RAW, ok = (payload) => f.call('screenshots.status', payload);
    for (const good of [{ ref: a, open: '' }, { ref: '', open: '' }, { ref: a, open: b }, { ref: a, open: `${b} ${c} ${d}` }, { ref: '', open: `${a} ${b} ${c}` }]) await ok(good);
    const bad = [{ ref: a, open: 'zz' }, { ref: a, open: `${b} ${c} ${d} ${'e'.repeat(32)}` }, { ref: a, open: `${b} ${b}` }, { ref: a, open: a }, { ref: a, open: `${b} ${a}` },
      { ref: a, open: b.toUpperCase() }, { ref: a, open: ` ${b}` }, { ref: a, open: `${b} ` }, { ref: a, open: `${b}  ${c}` }, { ref: 'zz', open: '' }, { ref: a.toUpperCase(), open: '' },
      { ref: a, open: 1 }, { ref: a, open: null }, { ref: a }, { open: '' }, { ref: a, open: '', extra: 1 }];
    for (const payload of bad) await assert.rejects(ok(payload), refused, JSON.stringify(payload));
  } finally { await f.cleanup(); }
});

/** messagesFixture on `platform` with a fake window, paired, Alice's chat holding the canary text. */
async function canaryChat(platform, window = fakeWindow()) {
  const f = await messagesFixture();
  try {
    f.setPlatform(platform); f.setWindow(window); certify(f, platform);
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    const ref = await f.ref(ALICE);
    f.h.clock.now += 1000; await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: f.h.clock.now, body: CANARY });
    return { f, a1, ref, window };
  } catch (error) { await f.cleanup().catch(() => undefined); throw error; }
}
const searchCanary = async (f) => {
  const run = await f.call('search.run', { text: 'canary', chatRef: '' }), out = [];
  for (let index = 0; index < run.count; index++) out.push(await f.call('search.result', { index }));
  return out;
};

for (const platform of ['darwin', 'win32']) {
  test(`MSGR-33.12 review 1 (${platform}): search keeps a protected chat's hits out (no title or snippet reaches an unprotected window), and a snapshot taken before re-checks`, async () => {
    const { f, ref, window } = await canaryChat(platform);
    try {
      assert.equal((await searchCanary(f)).length, 1, 'control: the unprotected chat is searchable');
      await f.call('search.run', { text: 'canary', chatRef: '' });  // a snapshot built before the requirement
      await peerPolicy(f, true);
      const stale = await f.call('search.result', { index: 0 });
      assert.equal(stale.found, false, 'the earlier snapshot re-checks'); assert.equal(JSON.stringify(stale).includes('canary'), false);
      assert.deepEqual(await searchCanary(f), [], 'search.run drops the protected chat');
      assert.deepEqual(await searchCanary(f).then(() => window.calls), [], 'search never turns protection on: nothing was shown');
      assert.notEqual((await f.call('messages.open', { chatRef: ref, messageRef: '' })).revision, 'locked', 'the chat itself still opens (protected, not locked)');
    } finally { await f.cleanup(); }
  });
}

test('MSGR-33.12 review 3: on macOS a protected chat\'s draft preview and a reaction notification body stay redacted, as when it was locked', async () => {
  const { f, a1, ref } = await canaryChat('darwin');
  try {
    const own = f.h.ctx.aci;
    f.h.clock.now += 1000; const sent = f.h.clock.now;
    await f.call('messages.send', { ref, text: 'mine', quoteRef: '' }); await f.settled('sent');
    await f.reads(f.device(alice, 1)); await f.reads(f.device(alice, 2));
    await f.call('drafts.set', { ref, text: 'secret draft' });
    await peerPolicy(f, true);
    const status = await f.call('chats.status'), rows = [];
    for (let index = 0; index < status.rows; index++) rows.push(await f.call('chats.list', { index }));
    const row = rows.find((r) => r.ref === ref);
    assert.equal(row.locked, false, 'not locked on macOS'); assert.equal(row.draftPreview, '', 'the draft is withheld from the list');
    f.notifyWindow.focused = false;
    f.h.clock.now += 1000;
    await deliverFrom(f, a1, { v: 1, kind: 'reaction', timestamp: f.h.clock.now, targetTimestamp: sent, targetAuthorAci: own, emoji: '\u{2764}', remove: false });
    assert.deepEqual(f.osNotifications.at(-1), { title: ALICE, body: 'New message' });
  } finally { await f.cleanup(); }
});

test('MSGR-33.12 review 4: a window whose protection cannot be applied fails CLOSED: the protected chat locks (card, no rows) until protection holds', async () => {
  const broken = fakeWindow({ setContentProtection() { throw new Error('boom'); } });
  const { f, ref } = await canaryChat('darwin', broken);
  try {
    await peerPolicy(f, true);
    const open = await f.call('messages.open', { chatRef: ref, messageRef: '' });
    assert.equal(open.count, 0, 'no row is served'); assert.equal(open.revision, 'locked');
    const s = await f.call('screenshots.status', { ref, open: '' });
    assert.equal(s.shielded, false); assert.equal(s.locked, true); assert.match(s.lockBody, /only shares this chat with devices that block screenshots/);
    const good = fakeWindow(); f.setWindow(good);
    const again = await f.call('screenshots.status', { ref, open: '' });
    assert.equal(again.shielded, true); assert.equal(again.locked, false); assert.deepEqual(good.calls, [true]);
    const reopened = await f.call('messages.open', { chatRef: ref, messageRef: '' }), texts = [];
    for (let index = 0; index < reopened.count; index++) texts.push((await f.call('messages.list', { index })).text);
    assert.ok(texts.includes(CANARY), 'protection holds: the content is served');
  } finally { await f.cleanup(); }
});

test('MSGR-33.12 R4: screenshot-window.ts calls setContentProtection only on a change per window, starts a new window unprotected, and a throwing or destroyed window changes nothing', async () => {
  const { createScreenshotShield } = await import('../dist/main/screenshot-window.js').catch(() => ({}));
  assert.equal(typeof createScreenshotShield, 'function');
  const one = fakeWindow(), two = fakeWindow(); let current = one;
  const shield = createScreenshotShield({ window: () => current });
  assert.equal(shield.current(), false); assert.equal(shield.apply(false), false); assert.deepEqual(one.calls, []);
  assert.equal(shield.apply(true), true); assert.equal(shield.apply(true), true); assert.equal(shield.current(), true); assert.deepEqual(one.calls, [true]);
  current = two;                                         // a recreated window starts unprotected, whatever the last one held
  assert.equal(shield.current(), false); assert.equal(shield.apply(true), true); assert.deepEqual(two.calls, [true]);
  assert.equal(shield.apply(false), false); assert.deepEqual(two.calls, [true, false]);
  two.destroyed = true; assert.equal(shield.apply(true), false); assert.equal(shield.current(), false); assert.deepEqual(two.calls, [true, false]);
  const bad = fakeWindow({ setContentProtection() { throw new Error('boom'); } }); current = bad;
  assert.equal(shield.apply(true), false); assert.equal(shield.current(), false); assert.equal(shield.failed(), true, 'a refused ON is remembered');
  assert.equal(shield.apply(false), false); assert.equal(shield.failed(), true, 'turning off does not clear it');
  current = one; assert.equal(shield.apply(true), true); assert.equal(shield.failed(), false, 'an applied ON clears it');
  current = null; assert.equal(shield.apply(true), false); assert.equal(shield.current(), false);
  const throwing = createScreenshotShield({ window: () => { throw new Error('no window'); } });
  assert.equal(throwing.apply(true), false); assert.equal(throwing.current(), false);
});

test('MSGR-33.12 AC4: docs/manual-tests.md carries "MSGR-33.12-DESKTOP — Screenshot a protected chat" with macOS and Windows steps and the record line, PENDING, never claimed as run', async () => {
  const text = await readFile(new URL('../docs/manual-tests.md', import.meta.url), 'utf8');
  const at = text.indexOf('## MSGR-33.12-DESKTOP — Screenshot a protected chat');
  assert.ok(at >= 0, 'the heading is present');
  const rest = text.slice(at + 10), next = rest.search(/\n## /), section = next < 0 ? text.slice(at) : text.slice(at, at + 10 + next);
  assert.match(section, /\*\*PENDING \(attended; not executed\)\.?\*\*/);
  for (const needle of ['macOS', 'Windows', 'Cmd+Shift+3', 'Cmd+Shift+5', 'PrintScreen', 'Snipping Tool', 'screen recording', 'white', 'unprotected', 'Record the date, OS and result here']) assert.ok(section.includes(needle), needle);
  assert.ok(/^1\. /m.test(section) && /^2\. /m.test(section), 'numbered steps');
  assert.equal(/\*\*(PASSED|FAILED)/.test(section), false, 'not claimed as run');
});

// MSGR-14.9-DESKTOP AC2 (changing a chat's timer and the default for new chats), split out of disappearing.test.mjs for the
// size gate, through the same production path: the disappearing service composed as main.ts composes it (fixtures/disappearing/
// state.mjs over fixtures/messages/harness.mjs: real encrypted store, real libsignal phone and peers, the real receive path,
// search history, chat list and account sync). Time moves only through the controlled clock, and the sweep runs only through
// the scheduler's own interval callback (advance()).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, alice, composeDisappearing, disappearingFixture } from './fixtures/disappearing/state.mjs';
import { historyRecordId, manifestRecordId, searchNamespace } from '../dist/main/search.js';
import { sweepIntervalMs, systemRowText, timerLabel, timerPresets } from '../dist/main/disappearing.js';
import { readAccountState, systemTimerId } from '../dist/main/account-sync-reducers.js';
import { readApplied } from '../dist/main/sync.js';

/** Every decrypted message-history record of the store, as one JSON text. */
function history(f) {
  const store = f.h.store(), manifest = store.get(searchNamespace, manifestRecordId) ?? { conversations: [] };
  return JSON.stringify(manifest.conversations.flatMap((c, n) => Array.from({ length: c.segments }, (_, s) => store.get(searchNamespace, historyRecordId(n, s)))));
}
const timerUpdates = (docs) => docs.filter((x) => x.kind === 'sentSync' && x.content.kind === 'timerUpdate');

test('AC2 changing the chat timer: applied here, ONE phone-decrypted timerUpdate, ONE system row; the same timer again sends nothing', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE);
    assert.deepEqual(await d.call('chats.timer', { ref }), { schemaVersion: 1, found: true, seconds: 3600, label: '1 hour', settable: true, defaultSeconds: (await d.call('chats.timer', { ref: '' })).defaultSeconds,
      presets: timerPresets.join(' '), presetLabels: timerPresets.map(timerLabel).join('\n') });
    d.f.h.clock.now += 1000;
    const at = d.f.h.clock.now;
    // MSGR-11.109-DESKTOP: the answer carries the exact sentence the system row shows (disappearing.ts systemRowText).
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 300 }), { schemaVersion: 1, done: true, announcement: systemRowText(300) });
    await d.f.settled('timer synced');
    const docs = timerUpdates(await d.phoneGets());
    assert.deepEqual(docs, [{ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: at, content: { v: 1, kind: 'timerUpdate', timestamp: at, expireTimerSeconds: 300 } }]);
    assert.equal((await d.call('chats.timer', { ref })).seconds, 300);
    const rows = await d.f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => [r.kind, r.text, r.quotable, r.editable, r.reactable]), [['system', systemRowText(300), false, false, false]]);
    assert.equal(systemRowText(300), 'Disappearing messages set to 5 minutes');
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 300 }), { schemaVersion: 1, done: true, announcement: systemRowText(300) });
    await d.f.settled('no-op');
    assert.deepEqual(timerUpdates(await d.phoneGets()), [], 'unchanged: nothing sent');
    assert.equal((await d.f.transcript(ALICE)).length, 1, 'and no second row');
  } finally { await d.cleanup(); }
});

test('AC2 the phone\'s echo of the same change, a replay and an OLDER change add no row and keep the converged timer; a relaunch agrees', async () => {
  const d = await disappearingFixture();
  let d2 = null;
  try {
    const ref = await d.f.ref(ALICE), at = d.f.h.clock.now + 5000;
    d.f.h.clock.now = at;
    await d.call('chats.setTimer', { ref, seconds: 30 });
    await d.f.settled('set');
    const [sent] = timerUpdates(await d.phoneGets());
    await d.f.h.phoneSends([sent]);
    await d.f.h.phoneSends([{ ...sent, timestamp: at - 2000, content: { ...sent.content, timestamp: at - 2000, expireTimerSeconds: 604800 } }]);
    assert.equal((await d.call('chats.timer', { ref })).seconds, 30, 'the older change lost (last writer wins)');
    const rows = await d.f.transcript(ALICE);
    assert.deepEqual(rows.map((r) => r.text), [systemRowText(30)]);
    assert.deepEqual(readAccountState(d.f.h.store()).versions[`timer:${alice}`], [at, '30']);
    // A newer phone change converges here with its own single row.
    await d.f.h.phoneSends([{ ...sent, timestamp: at + 1000, content: { ...sent.content, timestamp: at + 1000, expireTimerSeconds: 86400 } }]);
    assert.deepEqual((await d.f.transcript(ALICE)).map((r) => r.text), [systemRowText(30), systemRowText(86400)]);
    const before = JSON.stringify(await d.f.transcript(ALICE));
    d2 = await d.relaunch();
    assert.equal(JSON.stringify(await d2.f.transcript(ALICE)), before, 'byte-identical rows across a relaunch');
    assert.equal((await d2.call('chats.timer', { ref })).seconds, 86400);
    assert.ok(history(d2.f).includes(systemTimerId(at, 30)));
  } finally { await (d2 ?? d).cleanup(); }
});

test('AC2 no timer change extends or rewrites expired content: an existing message keeps the expiry it arrived with', async () => {
  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now, ref = await d.f.ref(ALICE);
    await d.fromAlice(d.textDoc(T0, 'under the old timer', { expireTimerSeconds: 60 }));
    const before = history(d.f);
    await d.call('chats.setTimer', { ref, seconds: 2419200 });
    await d.f.settled('longer timer');
    assert.equal(history(d.f).replace(/,\{"id":"system-timer:[^}]*\}/, ''), before, 'the stored message (and its expiresAt) unchanged; only the system row was added');
    await d.advance(sweepIntervalMs);
    assert.deepEqual((await d.f.transcript(ALICE)).map((r) => r.kind), ['system'], 'it still expired on its own timer');
  } finally { await d.cleanup(); }
});

test('AC2 refusals: a non-preset, a forged or malformed ref refuse whole with nothing written or sent; a group is not settable here', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE), group = await d.f.ref('Book club');
    const puts = d.f.h.puts.length, sends = d.f.h.requests.length;
    for (const payload of [{ ref, seconds: 61 }, { ref, seconds: -1 }, { ref, seconds: 1.5 }, { ref: 'x'.repeat(32), seconds: 30 }, { ref: '', seconds: 30 }]) {
      await assert.rejects(d.call('chats.setTimer', payload), /capability refused/, JSON.stringify(payload));
    }
    await assert.rejects(d.call('settings.setDefaultTimer', { seconds: 7 }), /capability refused/);
    assert.deepEqual(await d.call('chats.setTimer', { ref: 'f'.repeat(32), seconds: 30 }), { schemaVersion: 1, done: false, announcement: '' }, 'a well-formed ref no longer listed');
    assert.equal((await d.call('chats.timer', { ref: group })).settable, false);
    assert.deepEqual(await d.call('chats.setTimer', { ref: group, seconds: 30 }), { schemaVersion: 1, done: false, announcement: '' });
    await d.f.settled('refusals');
    assert.deepEqual([d.f.h.puts.length, d.f.h.requests.length], [puts, sends], 'nothing written, nothing sent');
  } finally { await d.cleanup(); }
});

test('AC2 the default timer: ONE phone-decrypted privacySync with the other three switches unchanged; a NEW chat inherits it, an existing chat keeps its own', async () => {
  const d = await disappearingFixture();
  try {
    const alices = await d.f.ref(ALICE), before = await d.call('chats.timer', { ref: '' });
    const target = before.defaultSeconds === 86400 ? 604800 : 86400, settings = readApplied(d.f.h.store()).settings;
    assert.ok(timerPresets.includes(target));
    d.f.h.clock.now += 1000;
    assert.deepEqual(await d.call('settings.setDefaultTimer', { seconds: target }), { schemaVersion: 1, done: true, announcement: `New chats: ${timerLabel(target)}` });
    await d.f.settled('default synced');
    const privacy = (await d.phoneGets()).filter((x) => x.kind === 'privacySync');
    assert.equal(privacy.length, 1);
    assert.deepEqual(privacy[0], { v: 1, kind: 'privacySync', timestamp: d.f.h.clock.now, readReceipts: settings.readReceipts, typingIndicators: settings.typingIndicators,
      linkPreviews: settings.linkPreviews, defaultTimerSeconds: target });
    assert.deepEqual(await d.call('chats.timer', { ref: '' }), { schemaVersion: 1, found: false, seconds: 0, label: timerLabel(target), settable: true, defaultSeconds: target,
      presets: timerPresets.join(' '), presetLabels: timerPresets.map(timerLabel).join('\n') });
    assert.equal((await d.call('chats.timer', { ref: alices })).seconds, 3600, 'the existing chat keeps its own timer');
    assert.deepEqual((await d.f.transcript(ALICE)).filter((r) => r.kind === 'system'), [], 'a default change writes no system row');
    // New message to a contact with no thread yet: the new chat inherits the default.
    const s = await d.f.call('chats.status'), rows = new Set();
    for (let i = 0; i < s.rows; i++) rows.add((await d.f.call('chats.list', { index: i })).ref);
    let started = null;
    for (let index = 0; index < s.contacts && started === null; index++) {
      const c = await d.f.call('chats.contact', { index }), r = await d.f.call('chats.start', { ref: c.ref });
      if (r.started && !rows.has(r.ref)) started = r.ref;
    }
    assert.ok(started, 'the vector offers a contact without a thread');
    assert.equal((await d.call('chats.timer', { ref: started })).seconds, target);
    // A later default change does not move the chat already started.
    d.f.h.clock.now += 1000;
    await d.call('settings.setDefaultTimer', { seconds: 0 });
    await d.f.settled('default off');
    assert.equal((await d.call('chats.timer', { ref: started })).seconds, target);
  } finally { await d.cleanup(); }
});

test('AC2 offline: a timer change is applied at once, retained, and sent exactly once on reconnect', async () => {
  const d = await disappearingFixture();
  try {
    const ref = await d.f.ref(ALICE);
    d.f.h.disconnect();
    assert.deepEqual(await d.call('chats.setTimer', { ref, seconds: 28800 }), { schemaVersion: 1, done: true, announcement: systemRowText(28800) });
    await d.f.settled('offline change');
    assert.equal((await d.call('chats.timer', { ref })).seconds, 28800);
    assert.deepEqual(timerUpdates(await d.phoneGets()), []);
    await d.f.h.reconnect(); await d.f.settled('reconnected');
    assert.deepEqual(timerUpdates(await d.phoneGets()).map((x) => x.content.expireTimerSeconds), [28800]);
    await d.f.h.reconnect(); await d.f.settled('reconnected again');
    assert.deepEqual(timerUpdates(await d.phoneGets()), [], 'never twice');
  } finally { await d.cleanup(); }
});

test('the system row slot reopens under the fail-closed reader and an off-shape one is refused (never read as a message)', async () => {
  const d = await disappearingFixture();
  let d2 = null;
  try {
    await d.call('chats.setTimer', { ref: await d.f.ref(ALICE), seconds: 30 });
    await d.f.settled('row');
    d2 = await d.relaunch();
    assert.deepEqual((await d2.f.transcript(ALICE)).map((r) => r.kind), ['system']);
    const refused = await d2.f.h.search.recordMessageHistory([{ conversationId: 'conv-alice', id: 'x:1', at: 1, outgoing: false, text: 'words', expiresAt: null, system: 30 }]).then(() => 'stored', () => 'refused');
    assert.equal(refused, 'refused', 'a system row never carries text');
    assert.equal(composeDisappearing.length, 1);
  } finally { await (d2 ?? d).cleanup(); }
});

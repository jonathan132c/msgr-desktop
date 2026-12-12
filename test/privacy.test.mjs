// MSGR-16.1-DESKTOP AC1 / AC2 (service + enforcement) through the production path: the privacy service and boundary composed
// as main.ts composes them (fixtures/privacy/state.mjs over fixtures/messages/harness.mjs: the real encrypted store, real
// libsignal phone and peers, the real outbox / delivery session, account sync, chat list, receipts.ts and typing.ts). Time
// and the network edge are the only fakes. Every enforcement case drives the PRODUCTION send path (messages.read -> receipts.ts,
// typing.set -> typing.ts -> messages.ts seal) after a change made through privacy.set, and pairs the negative with its
// positive control. Every wait is on a production settled() signal or the harness's lane signals, bounded and named.
// Pre-fix red run retained under fixtures/privacy/retained/ (fixtures/privacy/prefix-red.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountStateRecordId, accountView, numberPrivacyKey, readAccountState } from '../dist/main/account-sync-reducers.js';
import { accountSyncRecordId, readAccountProgress } from '../dist/main/account-sync.js';
import { failClosed } from '../dist/main/privacy.js';
import { createDisappearing } from '../dist/main/disappearing.js';
import { mailboxNamespace, outboxRecordId } from '../dist/main/outbox.js';
import { readMessagesProgress } from '../dist/main/messages.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { ALICE, alice, phone, privacyFixture, snapshot, textDoc } from './fixtures/privacy/state.mjs';
import { cara } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';

/** The four settings of a privacy.status answer (its typing switch is the field `indicators`) or of the synced settings record. */
const effective = (s) => ({ readReceipts: s.readReceipts, typingIndicators: s.indicators ?? s.typingIndicators, numberVisibility: s.numberVisibility, findByNumber: s.findByNumber });
const privacyDocs = (docs) => docs.filter((d) => d.kind === 'privacySync' || d.kind === 'numberPrivacySync');
const outboxRecord = (f) => JSON.stringify(f.h.store().get(mailboxNamespace, outboxRecordId) ?? null);
const numberVector = JSON.parse(await readFile(new URL('./fixtures/privacy/number-vector.json', import.meta.url), 'utf8'));
/** The receipt documents `device` decrypted from what this computer sent it since its last read. */
const receiptsAt = async (f, device) => (await f.reads(device)).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'receipt');
/** Alice (device 1) sends one text to this computer through the production receive path; its timestamp. */
async function fromAlice(p, text) {
  const f = p.f, a1 = f.device(alice, 1), T = f.h.clock.now - 60_000;
  if (!p.paired) { await f.pairWith(a1); p.paired = true; }
  await f.deliver([await f.frame(a1, textDoc(T, text))]);
  await receiptsAt(f, a1); await receiptsAt(f, f.device(alice, 2));
  return T;
}

test('MSGR-16.1 AC2 privacy.status answers the effective synced settings (the snapshot\'s) and no other field', async () => {
  const p = await privacyFixture();
  try {
    assert.deepEqual(await p.status(), { schemaVersion: 1, synced: true, readReceipts: snapshot.readReceipts, indicators: snapshot.typingIndicators,
      numberVisibility: snapshot.numberVisibility, findByNumber: snapshot.findByNumber });
    assert.deepEqual(effective(readApplied(p.f.h.store()).settings), snapshot, 'exactly what the send paths read');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 each toggle persists encrypted: set here, the same after a relaunch, no setting name or value in plaintext on disk', async () => {
  const p = await privacyFixture();
  let q = p;
  try {
    const want = { readReceipts: true, typingIndicators: false, numberVisibility: 'everyone', findByNumber: 'everyone' };
    for (const [setting, value] of [['readReceipts', 'on'], ['typingIndicators', 'off'], ['numberVisibility', 'everyone'], ['findByNumber', 'everyone']]) {
      p.f.h.clock.now += 1000;
      assert.deepEqual(await p.set(setting, value), { schemaVersion: 1, done: true }, setting);
    }
    await p.settled('four changes');
    assert.deepEqual(effective(await p.status()), want);
    // The decrypted records hold them (the scan below is not vacuous): the converged keys and the synced settings.
    const view = accountView(p.f.h.store());
    assert.deepEqual([view.privacy.readReceipts, view.privacy.typingIndicators, view.numberPrivacy], [true, false, { findByNumber: 'everyone', numberVisibility: 'everyone' }]);
    q = await p.relaunch();
    assert.deepEqual(effective(await q.status()), want, 'restored from the encrypted store');
    assert.deepEqual(await scanForSecrets(q.f.h.linked.s.dir, ['numberVisibility', 'findByNumber', 'readReceipts', 'typingIndicators', 'myContacts', numberPrivacyKey]), [],
      'no plaintext setting name or value anywhere in the data directory');
  } finally { await q.cleanup(); }
});

test('MSGR-16.1 AC1 fail closed: an unreadable synced state shows the most private values and a change is done: false with nothing sent', async () => {
  const p = await privacyFixture();
  try {
    await p.f.h.store().put(syncNamespace, linkedStateRecordId, { format: 'off-schema' });
    const sends = p.f.h.requests.length;
    assert.deepEqual(await p.status(), { schemaVersion: 1, synced: false, readReceipts: false, indicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });
    assert.deepEqual(failClosed, { synced: false, readReceipts: false, typingIndicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });
    assert.deepEqual(await p.set('readReceipts', 'on'), { schemaVersion: 1, done: false });
    await p.settled('refused');
    assert.equal(p.f.h.requests.length, sends, 'nothing sent');
  } finally { await p.cleanup(); }
});

for (const [name, broken] of [
  ['off-schema account record', { format: 'off-schema' }],
  ['invalid privacy JSON', { format: 'msgr-account-state/1', versions: { privacy: [1, '{'] } }],
  ['off-schema privacy value', { format: 'msgr-account-state/1', versions: { privacy: [1, '{"readReceipts":true}'] } }],
  ['off-schema number value', { format: 'msgr-account-state/1', versions: { numberPrivacy: [1, '{"numberVisibility":"contacts","findByNumber":"everyone"}'] } }],
]) test(`MSGR-16.1 AC1 fail closed: ${name} cannot show or send a permissive setting`, async () => {
  const p = await privacyFixture({ typing: true });
  try {
    const ref = await p.f.ref(ALICE);
    await p.f.h.store().put(syncNamespace, accountStateRecordId, broken);
    const requests = p.f.h.requests.length;
    assert.deepEqual(await p.status(), { schemaVersion: 1, synced: false, readReceipts: false, indicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });
    assert.deepEqual(await p.set('readReceipts', 'on'), { schemaVersion: 1, done: false });
    assert.deepEqual(await p.f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
    await p.settled('unreadable state');
    assert.equal(p.f.h.requests.length, requests);
    assert.deepEqual(p.f.h.store().get(syncNamespace, accountStateRecordId), broken, 'corruption is never overwritten');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 converged privacy overrides a stale later snapshot for both the display and the production send gates', async () => {
  const p = await privacyFixture({ typing: true });
  try {
    const f = p.f, at = f.h.clock.now;
    await fromAlice(p, 'read with a stale snapshot');
    await f.h.phoneSends([phone.privacy(at + 1, { readReceipts: false, typingIndicators: false }),
      phone.number(at + 2, { numberVisibility: 'nobody', findByNumber: 'nobody' })]);
    const applied = readApplied(f.h.store());
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied, settings: { ...applied.settings,
      readReceipts: true, typingIndicators: true, numberVisibility: 'everyone', findByNumber: 'everyone' } });
    assert.deepEqual(effective(await p.status()), { readReceipts: false, typingIndicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });
    const ref = await f.ref(ALICE), before = f.puts(alice).length;
    await f.call('messages.read', { chatRef: ref });
    assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
    await p.settled('stale snapshot gates');
    assert.equal(f.puts(alice).length, before, 'neither a read receipt nor typing can use the stale permissive snapshot');
    f.h.clock.now = at; // earlier than the converged stamp
    await p.set('readReceipts', 'on'); await p.settled('clock rollback');
    const docs = privacyDocs(await p.phoneGets());
    assert.equal(docs.length, 1);
    assert.deepEqual(docs[0], phone.privacy(at + 2, { readReceipts: true, typingIndicators: false }));
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 a failed local ordering write fails closed, reports no success and sends no privacy document until local apply recovers', async () => {
  const p = await privacyFixture({ typing: true });
  try {
    const f = p.f;
    await p.set('readReceipts', 'on'); await p.settled('initially on'); await p.phoneGets();
    await fromAlice(p, 'read during a failed privacy write');
    const ref = await f.ref(ALICE), sends = f.h.requests.length;
    f.h.faults.put = (ns, id) => ns === 'profile' && id === accountStateRecordId;
    assert.deepEqual(await p.set('readReceipts', 'off'), { schemaVersion: 1, done: false });
    await p.settled('failed local apply');
    assert.deepEqual(effective(await p.status()), { readReceipts: false, typingIndicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });
    assert.equal(f.h.requests.length, sends, 'no outbound account document before a successful local apply');
    await f.call('messages.read', { chatRef: ref });
    assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
    await p.settled('failed apply gates');
    assert.equal(f.h.requests.length, sends, 'neither receipt nor typing can use the old permissive version');
    f.h.faults.put = null;
    await f.h.account.resume(); await p.settled('store recovered');
    assert.equal((await p.status()).readReceipts, false);
    assert.equal((await p.status()).synced, true);
    const changes = privacyDocs(await p.phoneGets());
    assert.equal(changes.length, 1, 'the retained change leaves once after recovery');
    assert.equal(changes[0].readReceipts, false);
  } finally { p.f.h.faults.put = null; await p.cleanup(); }
});

for (const origin of ['local', 'inbound']) for (const setting of ['readReceipts', 'typingIndicators']) {
  test(`MSGR-16.1 AC1 ${origin} ${setting}: ordering AND retry-record failure keeps receipts and typing closed until the memory retry applies`, async () => {
    const p = await privacyFixture({ typing: true });
    try {
      const f = p.f, store = f.h.store();
      await f.h.phoneSends([phone.privacy(f.h.clock.now - 1, { readReceipts: true, typingIndicators: true })]);
      await p.settled('both switches initially permissive'); await p.phoneGets();
      await fromAlice(p, 'read after both privacy writes fail');
      const ref = await f.ref(ALICE), sends = f.h.requests.length;
      const before = readAccountState(store).versions.privacy, progress = readAccountProgress(store);
      f.h.faults.put = (ns, id) => ns === syncNamespace && (id === accountStateRecordId || id === accountSyncRecordId);
      if (origin === 'local') assert.deepEqual(await p.set(setting, 'off'), { schemaVersion: 1, done: false });
      else await f.h.phoneSends([phone.privacy(f.h.clock.now + 1, { readReceipts: true, typingIndicators: true, [setting]: false })]);
      await p.settled('setter and failed retry-record writes settled');
      assert.deepEqual(readAccountState(store).versions.privacy, before, 'the old permissive ordering value is still stored');
      assert.deepEqual(readAccountProgress(store), progress, 'neither inbound nor outbound retries reached disk');
      assert.deepEqual(await p.status(), { schemaVersion: 1, synced: false, readReceipts: false, indicators: false,
        numberVisibility: 'nobody', findByNumber: 'nobody' });
      assert.deepEqual(await p.set(setting, 'on'), { schemaVersion: 1, done: false }, 'another setter cannot bypass the failed apply');
      await f.call('messages.read', { chatRef: ref });
      assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
      assert.equal(await f.messages.typing(ref, 'started'), false, 'the production seal-time gate rejects typing even without a request-time check');
      await p.settled('send gates after the setter released its intent');
      assert.equal(f.h.requests.length, sends, 'no receipt, typing or account change can leave before recovery');
      f.h.faults.put = null;
      await f.h.account.resume(); await p.settled('memory retry applied and drained');
      const recovered = await p.status();
      assert.equal(recovered.synced, true, 'successful re-application releases the memory gate');
      assert.equal(setting === 'readReceipts' ? recovered.readReceipts : recovered.indicators, false);
      assert.equal(privacyDocs(await p.phoneGets()).length, origin === 'local' ? 1 : 0, 'local retry leaves once; inbound is never echoed');
      // The gate must recover, rather than leave a stale restrictive intent masking every later successful change.
      assert.deepEqual(await p.set(setting, 'on'), { schemaVersion: 1, done: true });
      await p.settled('successfully re-enabled');
      f.h.clock.now += 1000;
      const timestamp = await fromAlice(p, 'positive control after recovery');
      const puts = f.puts(alice).length;
      await f.call('messages.read', { chatRef: ref });
      assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: true });
      await p.settled('recovered send gates');
      assert.deepEqual(await receiptsAt(f, f.device(alice, 1)), [{ v: 1, kind: 'receipt', type: 'read', timestamps: [timestamp] }]);
      assert.ok(f.puts(alice).length > puts, 'a successfully applied permissive change opens the production send paths');
    } finally { p.f.h.faults.put = null; await p.cleanup(); }
  });
}

test('MSGR-16.1 AC1 a default-timer change racing a switch change retains both changes and the untouched fields', async () => {
  const p = await privacyFixture();
  const f = p.f, service = createDisappearing({ store: () => f.h.store(), linked: () => true, now: () => f.h.clock.now,
    search: () => f.h.search, chats: () => f.h.chats, emit: (event) => f.h.account.emit(event) });
  try {
    const results = await Promise.all([service.setDefaultTimer(86400), p.set('readReceipts', 'on'), p.set('typingIndicators', 'off')]);
    assert.deepEqual(results, [true, { schemaVersion: 1, done: true }, { schemaVersion: 1, done: true }]);
    await p.settled('concurrent privacy writers');
    const docs = privacyDocs(await p.phoneGets());
    assert.equal(docs.length, 3);
    assert.deepEqual(accountView(f.h.store()).privacy, { readReceipts: true, typingIndicators: false, linkPreviews: false, defaultTimerSeconds: 86400 });
    assert.deepEqual(p.phoneView().privacy, accountView(f.h.store()).privacy);
    assert.ok(docs[1].timestamp > docs[0].timestamp && docs[2].timestamp > docs[1].timestamp);
  } finally { await within(service.settled(), 'timer changes settled', 60_000); await p.cleanup(); }
});

test('MSGR-16.1 AC2 whole-call refusals: an unknown setting, a value outside its list, a mistyped or extra field and a foreign sender', async () => {
  const p = await privacyFixture();
  try {
    const puts = p.f.h.puts.length;
    for (const payload of [{ setting: 'linkPreviews', value: 'on' }, { setting: 'defaultTimerSeconds', value: '0' }, { setting: 'readReceipts', value: 'true' },
      { setting: 'numberVisibility', value: 'contacts' }, { setting: 'findByNumber', value: 'myContacts' }, { setting: 'readReceipts' }, { setting: 'readReceipts', value: true },
      { setting: 'readReceipts', value: 'on', aci: alice }]) await assert.rejects(p.call('privacy.set', payload), /capability refused/, JSON.stringify(payload));
    await assert.rejects(p.call('privacy.status', { number: '' }), /capability refused/);
    await assert.rejects(p.call('privacy.status', {}, 'https://example.com/'), /capability refused/);
    await p.settled('refusals');
    assert.equal(p.f.h.puts.length, puts, 'nothing written');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 outbound: a switch change is ONE phone-decrypted privacySync carrying the other three converged fields; the same value again sends nothing', async () => {
  const p = await privacyFixture();
  try {
    p.f.h.clock.now += 1000;
    const at = p.f.h.clock.now;
    assert.deepEqual(await p.set('readReceipts', 'on'), { schemaVersion: 1, done: true });
    await p.settled('synced');
    assert.deepEqual(privacyDocs(await p.phoneGets()), [{ v: 1, kind: 'privacySync', timestamp: at, readReceipts: true, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 604800 }]);
    assert.deepEqual(await p.set('readReceipts', 'on'), { schemaVersion: 1, done: true });
    await p.settled('no-op');
    assert.deepEqual(privacyDocs(await p.phoneGets()), [], 'unchanged: nothing sent');
    // A second change in a row starts from the converged first one (never from the snapshot): both survive.
    p.f.h.clock.now += 1;
    await Promise.all([p.set('typingIndicators', 'off'), p.set('readReceipts', 'off')]);
    await p.settled('two in a row');
    assert.deepEqual(effective(await p.status()), { ...snapshot, readReceipts: false, typingIndicators: false });
    assert.deepEqual(privacyDocs(await p.phoneGets()).map((d) => [d.readReceipts, d.typingIndicators]), [[true, false], [false, false]]);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 outbound: a number setting is ONE phone-decrypted numberPrivacySync carrying both settings; nothing else is sent', async () => {
  const p = await privacyFixture();
  try {
    p.f.h.clock.now += 1000;
    const at = p.f.h.clock.now;
    assert.deepEqual(await p.set('numberVisibility', 'nobody'), { schemaVersion: 1, done: true });
    await p.settled('synced');
    assert.deepEqual(await p.phoneGets(), [{ v: 1, kind: 'numberPrivacySync', timestamp: at, numberVisibility: 'nobody', findByNumber: 'nobody' }]);
    assert.deepEqual(effective(await p.status()), { ...snapshot, numberVisibility: 'nobody' });
    assert.equal(p.f.h.account.stats().extensions.numberPrivacySync, 1, 'counted apart from the published families');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 the production privacy.set number envelope decrypts at the phone to the exact independent contract-vector bytes', async () => {
  const p = await privacyFixture();
  try {
    p.f.h.clock.now = numberVector.document.timestamp;
    assert.deepEqual(await p.set('numberVisibility', 'nobody'), { schemaVersion: 1, done: true });
    await p.settled('vector sent');
    assert.deepEqual(await p.f.h.phoneReads(), [numberVector.canonicalJson], 'exact canonical bytes after the fixture phone decrypts and removes padding');
    const envelopes = p.f.h.sends().at(-1).messages;
    assert.ok(envelopes.length > 0 && envelopes.every((message) => message.type === 'sync'));
    assert.doesNotMatch(JSON.stringify(envelopes), /numberPrivacySync|numberVisibility|findByNumber/, 'only ciphertext reaches the relay');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 inbound: the phone\'s privacySync and numberPrivacySync flip the effective state here, and neither is echoed back', async () => {
  const p = await privacyFixture();
  try {
    const T = p.f.h.clock.now;
    await p.f.h.phoneSends([phone.privacy(T + 1, { readReceipts: true, typingIndicators: false }), phone.number(T + 2, { numberVisibility: 'everyone', findByNumber: 'everyone' })]);
    await p.settled('phone changes');
    assert.deepEqual(effective(await p.status()), { readReceipts: true, typingIndicators: false, numberVisibility: 'everyone', findByNumber: 'everyone' });
    assert.deepEqual(await p.phoneGets(), [], 'an applied change is never echoed');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 convergence: an OFFLINE change here, then a later concurrent phone change: the phone\'s wins on both sides after the reconnect; the older one never returns', async () => {
  const p = await privacyFixture();
  let q = p;
  try {
    p.f.h.disconnect();
    p.f.h.clock.now += 1000;
    const mine = p.f.h.clock.now;
    assert.deepEqual(await p.set('readReceipts', 'on'), { schemaVersion: 1, done: true });
    assert.deepEqual(await p.set('numberVisibility', 'everyone'), { schemaVersion: 1, done: true });
    await p.settled('offline changes');
    assert.deepEqual(effective(await p.status()), { ...snapshot, readReceipts: true, numberVisibility: 'everyone' }, 'applied here at once');
    assert.deepEqual(await p.phoneGets(), [], 'nothing left while offline');
    // The phone changed both later, concurrently (it never saw these); this computer reconnects, its retained changes leave, and
    // then the phone's own, later-stamped documents arrive.
    const later = [phone.privacy(mine + 500, { readReceipts: false, typingIndicators: false }), phone.number(mine + 500, { numberVisibility: 'nobody', findByNumber: 'everyone' })];
    await p.f.h.reconnect(); await p.settled('reconnected');
    const sent = privacyDocs(await p.phoneGets());
    await p.f.h.phoneSends(later); await p.settled('the phone\'s later changes');
    assert.deepEqual(sent.map((d) => [d.kind, d.timestamp]), [['privacySync', mine], ['numberPrivacySync', mine]], 'the retained changes left once, stamped before the phone\'s');
    const converged = { readReceipts: false, typingIndicators: false, numberVisibility: 'nobody', findByNumber: 'everyone' };
    assert.deepEqual(effective(await p.status()), converged, 'last writer wins here');
    // The phone applies the same rules (it holds the later stamp): the older desktop documents lose there too. A duplicate and a
    // replay of the earlier ones change nothing; neither does a relaunch.
    await p.f.h.phoneSends([...sent, ...later]);
    await p.settled('replays');
    assert.deepEqual(effective(await p.status()), converged);
    assert.deepEqual(readAccountState(p.f.h.store()).versions[numberPrivacyKey][0], mine + 500);
    q = await p.relaunch();
    assert.deepEqual(effective(await q.status()), converged, 'a relaunch converges identically');
  } finally { await q.cleanup(); }
});

test('MSGR-16.1 AC1 equal-time changes converge by the UTF-8 tie-break on every device, whichever arrives first', async () => {
  const p = await privacyFixture();
  try {
    const T = p.f.h.clock.now + 10;
    await p.f.h.phoneSends([phone.number(T, { numberVisibility: 'everyone', findByNumber: 'nobody' }), phone.number(T, { numberVisibility: 'nobody', findByNumber: 'everyone' })]);
    await p.settled('ties');
    const first = effective(await p.status());
    await p.f.h.phoneSends([phone.number(T, { numberVisibility: 'everyone', findByNumber: 'nobody' })]);
    await p.settled('tie replay');
    assert.deepEqual(effective(await p.status()), first);
    // canonical {"findByNumber":..,"numberVisibility":..}: "nobody" > "everyone" by bytes, so findByNumber nobody wins.
    assert.deepEqual([first.numberVisibility, first.findByNumber], ['everyone', 'nobody']);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 enforced by the production read path: read receipts turned ON here -> ONE read receipt; OFF here -> the read is synced but no receipt', async () => {
  const p = await privacyFixture();
  try {
    const f = p.f, a1 = f.device(alice, 1);
    const T1 = await fromAlice(p, 'first unread');
    p.f.h.clock.now += 1000;
    await p.set('readReceipts', 'on'); await p.settled('on');
    await f.call('messages.read', { chatRef: await f.ref(ALICE) }); await p.settled('read on');
    assert.deepEqual(await receiptsAt(f, a1), [{ v: 1, kind: 'receipt', type: 'read', timestamps: [T1] }], 'positive control: exactly one');
    const T2 = await fromAlice(p, 'second unread');
    p.f.h.clock.now += 1000;
    await p.set('readReceipts', 'off'); await p.settled('off');
    const relay = f.h.requests.length;
    await f.call('messages.read', { chatRef: await f.ref(ALICE) }); await p.settled('read off');
    assert.deepEqual(await receiptsAt(f, a1), [], 'no read signal reaches the peer');
    assert.deepEqual(f.h.requests.slice(relay).filter((r) => r.path.includes(alice)), [], 'no request to or about the peer');
    assert.equal(accountView(f.h.store()).receipts[`${alice}:${T2}`], 'read', 'still recorded read (protected)');
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 no transient disclosure: read receipts turned OFF while the lane is busy, then a read queued behind it: zero receipts leave', async () => {
  const p = await privacyFixture();
  let lane;
  try {
    const f = p.f, a1 = f.device(alice, 1);
    await f.h.phoneSends([phone.privacy(f.h.clock.now - 1, { readReceipts: true })]); await p.settled('on from the phone');
    await fromAlice(p, 'read right after turning receipts off');
    const ref = await f.ref(ALICE);
    lane = f.holdLane();
    await within(lane.entered, 'another job holds the serial lane');
    const off = p.set('readReceipts', 'off');
    const read = f.call('messages.read', { chatRef: ref }); // same tick, with no yield between the toggle and the read
    await within(lane.release(() => undefined), 'the held job finished');
    assert.deepEqual(await within(off, 'the change answered'), { schemaVersion: 1, done: true });
    assert.deepEqual(await within(read, 'the read answered'), { schemaVersion: 1, done: true });
    await p.settled('both done');
    assert.deepEqual(await receiptsAt(f, a1), [], 'the receipt the old setting would have sent never left');
  } finally { await lane?.release(); await p.cleanup(); }
});

test('MSGR-16.1 AC1 no transient disclosure (boundary): the read answered BEFORE the change sends its receipt, so the test above can see a leak', async () => {
  const p = await privacyFixture();
  try {
    const f = p.f, a1 = f.device(alice, 1);
    await f.h.phoneSends([phone.privacy(f.h.clock.now - 1, { readReceipts: true })]); await p.settled('on from the phone');
    const T = await fromAlice(p, 'read before turning receipts off');
    await f.call('messages.read', { chatRef: await f.ref(ALICE) }); await p.settled('read');
    await p.set('readReceipts', 'off'); await p.settled('off');
    assert.deepEqual(await receiptsAt(f, a1), [{ v: 1, kind: 'receipt', type: 'read', timestamps: [T] }]);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC1 enforced at seal time: typing turned OFF here while a typing start waits on the lane: nothing reaches the relay; untouched, the same start leaves', async () => {
  for (const turnOff of [true, false]) {
    const p = await privacyFixture({ typing: true });
    let lane;
    try {
      const f = p.f;
      await f.pairWith(f.device(alice, 1));
      const ref = await f.ref(ALICE);
      lane = f.holdLane();
      await within(lane.entered, 'another job holds the serial lane');
      const queued = f.laneQueued(), typed = f.call('typing.set', { ref, active: true });
      await within(queued, 'the typing seal is queued behind');
      // The typing job was queued FIRST. The restrictive intent must still stop it before sealing, while the durable change
      // is waiting behind it. This is stronger than queuing the toggle before the typing request.
      const off = turnOff ? p.set('typingIndicators', 'off') : null;
      assert.equal((await p.status()).indicators, !turnOff, 'the screen and seal share the immediately restrictive effective state');
      // MSGR-11.240-DESKTOP nit 6 declined: 20 s bounds only a hang behind the held lane (no timing is asserted); every held-lane / held-relay wait in the repo is bounded so, and 5 s flaked on a loaded full-suite host.
      await within(lane.release(() => undefined), 'the held job finished', 20_000);
      if (off) assert.deepEqual(await within(off, 'the change answered', 20_000), { schemaVersion: 1, done: true });
      assert.deepEqual(await within(typed, 'typing answered', 20_000), { schemaVersion: 1, signalled: !turnOff });
      await p.settled('done');
      assert.deepEqual(f.puts(alice).length > 0, !turnOff, turnOff ? 'nothing sealed for Alice' : 'positive control: the start left');
    } finally { await lane?.release(); await p.cleanup(); }
  }
});

test('MSGR-16.1 AC1 enabling typing while the lane is held cannot open the gate before the encrypted change applies', async () => {
  const p = await privacyFixture({ typing: true });
  let lane;
  try {
    const f = p.f, ref = await f.ref(ALICE);
    await p.set('typingIndicators', 'off'); await p.settled('initially disabled');
    lane = f.holdLane(); await within(lane.entered, 'lane held before enabling');
    const on = p.set('typingIndicators', 'on');
    assert.equal((await p.status()).indicators, false, 'permissive intent does not change the effective setting');
    assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
    await within(lane.release(), 'lane released for the encrypted change');
    assert.deepEqual(await within(on, 'enabling applied'), { schemaVersion: 1, done: true });
    assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: true }, 'positive control after apply');
    await p.settled('enabled typing');
    assert.ok(f.puts(alice).some((put) => put.status === 200));
  } finally { await lane?.release(); await p.cleanup(); }
});

test('MSGR-16.1 AC2 blocked and request contexts never bypass: with both switches ON a pending request is never read and a blocked peer gets no read receipt or typing', async () => {
  const p = await privacyFixture({ typing: true });
  try {
    const f = p.f, a1 = f.device(alice, 1);
    p.f.h.clock.now += 1000;
    await p.set('readReceipts', 'on'); await p.set('typingIndicators', 'on'); await p.settled('both on');
    assert.deepEqual(effective(await p.status()), { ...snapshot, readReceipts: true, typingIndicators: true });
    // A pending request (Cara, unblocked so it is listed as a request): no chat row, so no read and no typing can name it.
    const applied = readApplied(f.h.store());
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied, conversations: applied.conversations.map((c) => (c.recipientAci === cara ? { ...c, blocked: false } : c)) });
    const request = f.h.chats.pending().find((r) => r.aci === cara);
    assert.ok(request, 'cara is a pending request');
    await assert.rejects(f.call('messages.read', { chatRef: request.ref }), /capability refused/);
    await assert.rejects(f.call('typing.set', { ref: request.ref, active: true }), /capability refused/);
    // Alice blocked (the published blockSync from the phone) after her text arrived: the read is recorded, nothing reaches her.
    await fromAlice(p, 'from a peer about to be blocked');
    await f.h.phoneSends([{ v: 1, kind: 'blockSync', timestamp: f.h.clock.now, peerAci: alice, blocked: true }]); await p.settled('blocked');
    const ref = await f.ref(ALICE).catch(() => null);
    if (ref !== null) {
      await f.call('messages.read', { chatRef: ref });
      assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
    }
    await p.settled('nothing sent');
    assert.deepEqual([await receiptsAt(f, a1), f.puts(cara)], [[], []]);
  } finally { await p.cleanup(); }
});

test('MSGR-16.1 AC2 delivery receipts stay NOT preference gated (iOS rule): with read receipts turned OFF here a received text still gets ONE delivery receipt', async () => {
  const p = await privacyFixture();
  try {
    const f = p.f, a1 = f.device(alice, 1);
    p.f.h.clock.now += 1000;
    await f.h.phoneSends([phone.privacy(f.h.clock.now - 1, { readReceipts: true })]); await p.settled('on');
    await p.set('readReceipts', 'off'); await p.settled('off here');
    await f.pairWith(a1);
    const T = f.h.clock.now - 60_000;
    await f.deliver([await f.frame(a1, textDoc(T, 'delivered regardless'))]);
    assert.deepEqual(await receiptsAt(f, a1), [{ v: 1, kind: 'receipt', type: 'delivery', timestamps: [T] }]);
  } finally { await p.cleanup(); }
});

for (const value of ['on', 'off']) {
  test(`MSGR-16.1 AC2 pending request with both switches ${value}: no read, delivery acknowledgement or typing can leave`, async () => {
    const p = await privacyFixture({ typing: true });
    try {
      const f = p.f;
      await p.set('readReceipts', value); await p.set('typingIndicators', value); await p.settled('request privacy');
      const applied = readApplied(f.h.store());
      await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
        conversations: applied.conversations.map((c) => c.recipientAci === cara ? { ...c, blocked: false } : c) });
      const request = f.h.chats.pending().find((r) => r.aci === cara);
      assert.ok(request, 'the unblocked conversation remains a pending request');
      const device = peerDevice({ aci: cara }); await f.pairWith(device);
      const before = outboxRecord(f), sends = f.h.requests.length;
      await f.deliver([await f.frame(device, textDoc(f.h.clock.now, 'pending request text'))]);
      await assert.rejects(f.call('messages.read', { chatRef: request.ref }), /capability refused/);
      await assert.rejects(f.call('typing.set', { ref: request.ref, active: true }), /capability refused/);
      await p.settled('request attempts');
      assert.deepEqual(f.puts(cara), []);
      assert.equal(f.h.requests.length, sends, 'no request to or about the pending sender');
      assert.equal(outboxRecord(f), before, 'no receipt or typing staged in the outbox');
    } finally { await p.cleanup(); }
  });

  test(`MSGR-16.1 AC2 blocked peer with both switches ${value}: no read receipt or typing can leave`, async () => {
    const p = await privacyFixture({ typing: true });
    try {
      const f = p.f, a1 = f.device(alice, 1);
      await fromAlice(p, 'from a peer before blocking');
      await p.set('readReceipts', value); await p.set('typingIndicators', value); await p.settled('blocked privacy');
      await f.h.phoneSends([{ v: 1, kind: 'blockSync', timestamp: f.h.clock.now + 1, peerAci: alice, blocked: true }]);
      const ref = await f.ref(ALICE), sends = f.puts(alice).length;
      await f.call('messages.read', { chatRef: ref });
      assert.deepEqual(await f.call('typing.set', { ref, active: true }), { schemaVersion: 1, signalled: false });
      await p.settled('blocked attempts');
      assert.equal(f.puts(alice).length, sends);
      assert.deepEqual(await receiptsAt(f, a1), []);
    } finally { await p.cleanup(); }
  });
}

for (const status of [409, 410]) test(`MSGR-16.1 AC1 typing answered ${status}: privacy.set OFF before the correction prevents a re-send and retention`, async () => {
  const p = await privacyFixture({ typing: true, ...(status === 410 ? { aliceDevices: 1 } : {}) });
  let lane, relay;
  try {
    const f = p.f, ref = await f.ref(ALICE);
    if (status === 410) {
      await f.call('messages.send', { ref, text: 'learn the first device', quoteRef: '' }); await p.settled('device known');
      await f.reads(f.device(alice, 1));
      const old = f.device(alice, 1);
      f.accounts.set(alice, [peerDevice({ aci: alice, deviceId: 1, identity: old.identity, registrationId: old.registrationId + 1 })]);
    }
    const before = f.puts(alice).length;
    relay = f.holdSendNow();
    const typed = f.call('typing.set', { ref, active: true });
    await within(relay.entered, 'the first sealed typing batch reached the held relay edge');
    lane = f.holdLane(); await within(lane.entered, 'lane held before the correction');
    const off = p.set('typingIndicators', 'off'); // queued synchronously BEFORE the answer queues its correction
    const corrected = f.laneQueued(); relay.release();
    await within(corrected, 'the correction queued behind privacy.set');
    await within(lane.release(), 'lane released');
    assert.deepEqual(await within(off, 'typing disabled'), { schemaVersion: 1, done: true });
    assert.deepEqual(await within(typed, 'the original typing request answered'), { schemaVersion: 1, signalled: true });
    await p.settled('correction dropped');
    assert.deepEqual(f.puts(alice).slice(before).map((put) => put.status), [status], 'only the already sealed batch reached the relay');
    assert.deepEqual(readMessagesProgress(f.h.store()).outbound, [], 'typing is never retained');
    f.h.disconnect(); await f.h.reconnect(); await p.settled('reconnect after disabling');
    assert.deepEqual(f.puts(alice).slice(before).map((put) => put.status), [status], 'no delayed typing leaves on reconnect');
  } finally { relay?.release(); await lane?.release(); await p.cleanup(); }
});

// MSGR-16.9-DESKTOP AC1 "Settings shows phone-synced backup status, plan and last-success time; missing/stale status is identified
// without guessing success", through the PRODUCTION path: the harness phone (real libsignal, fixtures/account-sync/harness.mjs)
// seals a backupStatusSync to this computer -> delivery persist-then-ack -> sync.ts authorize-before-decrypt -> account-sync.ts
// apply -> the backupStatusSync reducer (LWW on profile/account-state `backupStatus`) -> backups.ts -> backups-boundary.ts
// backups.status through the production dispatcher (fixtures/backups/state.mjs). FAKES: the network edge and the clock (advance()
// only; never Date.now). A live phone EMITTING backupStatusSync is a deferred observation: MSGR-9.7-IOS is not built.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as backups from '../dist/main/backups.js';
const { backupCopy, staleAfterMs, timeLabel } = backups;
// MSGR-11.149: read through the namespace so the pre-fix base (no export) still loads and goes red on the assertion, not the import.
const maxReportSkewMs = backups.maxReportSkewMs ?? 5 * 60 * 1000;
import { backupsFixture, compose, status } from './fixtures/backups/state.mjs';

const unavailable = { schemaVersion: 1, state: 'unavailable', backup: '', status: 'Unavailable', plan: 'Unavailable', lastBackup: 'Unavailable', note: backupCopy.missing };
const ready = (doc, extra = {}) => ({ schemaVersion: 1, state: 'ready', backup: doc.state, status: backupCopy.status[doc.state], plan: backupCopy.plan[doc.plan ?? 'none'],
  lastBackup: doc.lastSuccessAt === null ? 'Never' : timeLabel(doc.lastSuccessAt), note: backupCopy.ready, ...extra });
const record = (h) => JSON.stringify(h.store().get('profile', 'account-state') ?? null);

test('MSGR-16.9 AC1: the phone\'s synced status, plan and last-success time are what Settings answers (ready), applied once, nothing sent', async () => {
  const f = await backupsFixture();
  try {
    assert.deepEqual(await f.call(), unavailable, 'before the phone synced anything: unavailable, never a guessed On');
    const sends = f.h.sends().length, doc = status(f.h.clock.now, 'on', 'free', f.h.clock.now - 3_600_000);
    await f.h.phoneSends([doc]);
    assert.deepEqual(await f.call(), ready(doc));
    assert.equal((await f.call()).lastBackup, timeLabel(doc.lastSuccessAt), 'the phone\'s last-success time, as the section words it');
    assert.equal(f.h.account.stats().extensions.backupStatusSync, 1, 'applied once, counted apart from the published inventory');
    assert.equal(f.h.sends().length, sends, 'a synced status is never echoed or answered');
  } finally { await f.cleanup(); }
});

test('MSGR-16.9 AC1: pending first backup reads "Never"; an Off phone with no plan reads plan None (the phone\'s nulls, never invented)', async () => {
  const f = await backupsFixture();
  try {
    const pending = status(f.h.clock.now, 'pendingFirstBackup', 'paid', null);
    await f.h.phoneSends([pending]);
    assert.deepEqual(await f.call(), ready(pending));
    assert.deepEqual([(await f.call()).status, (await f.call()).lastBackup, (await f.call()).plan], ['Pending first backup', 'Never', backupCopy.plan.paid]);
    const off = status(f.h.clock.now + 1, 'off', null, null);
    await f.h.phoneSends([off]);
    assert.deepEqual(await f.call(), ready(off));
    assert.deepEqual([(await f.call()).status, (await f.call()).plan], ['Off', 'None']);
  } finally { await f.cleanup(); }
});

test('MSGR-16.9 AC1 convergence: duplicate, replayed and older-after-newer documents change nothing (record byte-compared); a newer one wins once', async () => {
  const f = await backupsFixture();
  try {
    const t = f.h.clock.now, older = status(t - 10, 'off', 'free', null), newer = status(t, 'on', 'paid', t - 5);
    await f.h.phoneSends([newer]);
    const bytes = record(f.h), applied = f.h.account.stats().extensions.backupStatusSync;
    await f.h.phoneSends([newer, newer, older]);
    assert.equal(record(f.h), bytes, 'the converged record is byte-identical');
    assert.equal(f.h.account.stats().extensions.backupStatusSync, applied, 'nothing re-applied');
    assert.deepEqual(await f.call(), ready(newer));
    const newest = status(t + 10, 'on', 'paid', t + 9);
    await f.h.phoneSends([newest]);
    assert.deepEqual(await f.call(), ready(newest));
    assert.equal(f.h.account.stats().extensions.backupStatusSync, applied + 1);
  } finally { await f.cleanup(); }
});

test('MSGR-16.9 AC1 offline + relaunch: a backlog delivered newest-first after a reconnect converges on the newest; a relaunch answers the same from the reopened store', async () => {
  const f = await backupsFixture();
  let h2 = null;
  try {
    const t = f.h.clock.now, first = status(t - 20, 'pendingFirstBackup', 'free', null), second = status(t - 10, 'on', 'free', t - 11);
    const frames = await f.h.phoneFrames([second, first]);
    f.h.disconnect(); f.h.network.down = true;
    assert.deepEqual(await f.call(), unavailable, 'nothing arrived while offline');
    f.h.network.down = false; await f.h.reconnect();
    await f.h.deliver(frames);
    assert.deepEqual(await f.call(), ready(second), 'the newer status wins whatever the arrival order');
    const bytes = record(f.h);
    h2 = await f.h.relaunch();
    await h2.settled('relaunch settled');
    assert.equal(record(h2), bytes, 'the same sealed record after the relaunch');
    assert.deepEqual(await compose(h2).call(), ready(second));
    assert.equal(h2.sends().length, 0, 'a relaunch sends nothing for it');
  } finally { if (h2) await h2.cleanup(); else await f.cleanup(); }
});

test('MSGR-16.9 AC1 stale: ready at staleAfterMs - 1 ms, stale at exactly staleAfterMs on the injected clock; stale is named with its report time, never shown as current', async () => {
  const f = await backupsFixture();
  try {
    const doc = status(f.h.clock.now, 'on', 'free', f.h.clock.now - 1000);
    await f.h.phoneSends([doc]);
    f.advance(staleAfterMs - 1);
    assert.deepEqual(await f.call(), ready(doc), 'one millisecond before the threshold: still ready');
    f.advance(1);
    const stale = await f.call();
    assert.deepEqual(stale, ready(doc, { state: 'stale', note: backupCopy.stale(timeLabel(doc.timestamp)) }), 'exactly at the threshold: stale');
    assert.notEqual(stale.note, backupCopy.ready, 'never the ready line');
    assert.match(stale.note, /may have changed/);
    await f.h.phoneSends([status(f.h.clock.now, 'on', 'free', f.h.clock.now - 1000)]);
    assert.equal((await f.call()).state, 'ready', 'a fresh report from the phone makes it current again');
  } finally { await f.cleanup(); }
});

test('MSGR-11.149: a report dated beyond maxReportSkewMs in the future is stale, never ready; exactly at the allowance stays ready; the same report reads ready once the clock catches up', async () => {
  const f = await backupsFixture();
  try {
    const future = status(f.h.clock.now + maxReportSkewMs + 1, 'on', 'free', f.h.clock.now - 1000);
    await f.h.phoneSends([future]);
    const stale = await f.call();
    assert.deepEqual(stale, ready(future, { state: 'stale', note: backupCopy.stale(timeLabel(future.timestamp)) }), 'one ms past the allowance: stale, values still shown');
    assert.notEqual(stale.note, backupCopy.ready, 'a future-dated report never reads as a current success');
    f.advance(2);
    assert.deepEqual(await f.call(), ready(future), 'the clock caught up to within the allowance: the same stored report is ready');
  } finally { await f.cleanup(); }
  const g = await backupsFixture();
  try {
    const edge = status(g.h.clock.now + maxReportSkewMs, 'on', 'free', g.h.clock.now - 1000);
    await g.h.phoneSends([edge]);
    assert.deepEqual(await g.call(), ready(edge), 'exactly maxReportSkewMs ahead: within the allowance, ready');
  } finally { await g.cleanup(); }
  assert.equal(backups.maxReportSkewMs, maxReportSkewMs, 'the allowance is the production constant');
});

test('MSGR-16.9 AC1 stale vs missing are SEPARATE: clock expiry keeps the synced values (stale); no status at all is unavailable however far the clock moves', async () => {
  const f = await backupsFixture();
  try {
    f.advance(staleAfterMs * 3);
    assert.deepEqual(await f.call(), unavailable, 'no status ever synced: unavailable, not stale');
    const doc = status(f.h.clock.now, 'on', 'free', f.h.clock.now - 1);
    await f.h.phoneSends([doc]);
    f.advance(staleAfterMs * 3);
    const answer = await f.call();
    assert.deepEqual([answer.state, answer.status, answer.plan], ['stale', 'On', backupCopy.plan.free], 'expired values stay visible, named stale');
  } finally { await f.cleanup(); }
});

test('MSGR-16.9 AC1: an inconsistent or off-schema phone document is refused whole (On without a last success, an unknown plan, a future last success, an extra field, a missing field); nothing is guessed', async () => {
  const f = await backupsFixture();
  try {
    const t = f.h.clock.now, bytes = record(f.h), malformed = f.h.account.refusals().malformed;
    const { lastSuccessAt: _omit, ...missing } = status(t);
    const bad = [status(t, 'on', 'free', null), status(t, 'on', 'gold', t - 1), status(t, 'on', 'free', t + 1), status(t, 'pendingFirstBackup', 'free', t - 1),
      status(t, 'on', null, t - 1), { ...status(t), recoveryKey: 'abcd' }, { ...status(t), schedule: 'daily' }, missing, { ...status(t), state: 'On' }];
    await f.h.phoneSends(bad);
    assert.equal(f.h.account.refusals().malformed - malformed, bad.length, 'each refused as malformed');
    assert.equal(record(f.h), bytes, 'no state recorded');
    assert.deepEqual(await f.call(), unavailable);
  } finally { await f.cleanup(); }
});

test('MSGR-16.9 AC1/AC2: a backupStatusSync from a foreign aci is refused before decryption; this computer never emits one (read-only)', async () => {
  const f = await backupsFixture();
  try {
    const opens = f.h.opens.length;
    await f.h.deliver(await f.h.phoneFrames([status(f.h.clock.now)], { sourceAci: '44444444-4444-4444-8444-444444444444' }));
    assert.equal(f.h.opens.length, opens, 'never decrypted');
    assert.deepEqual(await f.call(), unavailable);
    const sends = f.h.sends().length, bytes = record(f.h);
    assert.equal(await f.h.account.emit(status(f.h.clock.now)), 'refused', 'desktop cannot claim a backup status');
    await f.h.settled('refused emit');
    assert.deepEqual([f.h.sends().length, record(f.h)], [sends, bytes], 'nothing applied, queued or sent');
  } finally { await f.cleanup(); }
});

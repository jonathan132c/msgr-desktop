import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncedProfilesRefresh, profileCacheId } from '../dist/main/profiles.js';
import { linkedStateFormat, linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { alice } from './fixtures/messages/harness.mjs';
import { freshStore } from './fixtures/provisioning/flow.mjs';
import { profilesFixture, profileKey, profileName } from './fixtures/profiles/harness.mjs';
import { chunkSnapshot, syncFrame, vector } from './fixtures/sync/phone.mjs';
import { within } from './fixtures/unlink/harness.mjs';

test('delivery backlog checks the linked-state record revision before reading a snapshot or refreshing profiles', async () => {
  const a = await profilesFixture({ others: 0 }), effects = [];
  let reads = 0, sweeps = 0, callbacks = 0;
  const observed = { get: (ns, id) => { reads++; return a.h.store().get(ns, id); }, revision: (ns, id) => a.h.store().revision(ns, id) };
  const refresh = createSyncedProfilesRefresh(() => observed, () => { sweeps++; return a.service.refreshKnown(); });
  // The same post-sync delivery callback as main.ts; its own promise participates in the harness's bounded settled signal.
  a.h.hooks.received.push(() => { effects.push(a.h.sync.settled().then(() => { callbacks++; refresh(); })); });
  a.h.hooks.settled.push(() => Promise.all(effects.splice(0)));
  const backlog = () => Array.from({ length: 16 }, () => JSON.stringify({
    ...JSON.parse(syncFrame({ sourceAci: alice, content: 'AQ==', timestamp: a.h.clock.now })), type: 'ciphertext',
  }));
  try {
    a.install(a.h.ctx.aci, { key: a.h.ctx.profileKey(), name: 'Own snapshot profile' });
    await a.h.deliver(backlog());
    assert.equal(callbacks, 16, 'every persisted envelope reached the callback');
    assert.equal(reads, 1, 'unchanged backlog never re-reads the snapshot'); assert.equal(sweeps, 1);
    assert.equal(a.service.name(a.h.ctx.aci), 'Own snapshot profile', 'first callback runs the production profile service');
    await a.h.store().put(syncNamespace, 'unrelated-profile-record', { value: 1 });
    await a.h.deliver(backlog());
    assert.equal(callbacks, 32); assert.equal(reads, 1, 'namespace writes do not invalidate the linked-state record'); assert.equal(sweeps, 1);
    await a.h.deliver(await a.h.frames(chunkSnapshot(undefined, { timestamp: vector.timestamp + 2 })));
    assert.equal(reads, 2, 'a newly committed phone snapshot is read once'); assert.equal(sweeps, 2);
    const state = readApplied(a.h.store());
    await a.h.store().put(syncNamespace, linkedStateRecordId, state);
    await a.h.deliver(backlog());
    assert.equal(reads, 3, 'a linked-state write is revalidated'); assert.equal(sweeps, 2, 'the same applied snapshot does not start another sweep');
    assert.equal(a.gets.filter((r) => r.path === `/v1/profile/${a.h.ctx.aci}`).length, 2);
  } finally { await a.cleanup(); }
});

test('synced profile callback scopes revisions to the open store and retries unavailable state without fetching', async () => {
  const fixture = await freshStore();
  let reopened = null, reads = 0, sweeps = 0, failRead = false;
  const observe = (s) => ({ get: (ns, id) => { reads++; if (failRead) throw new Error('controlled store refusal'); return s.get(ns, id); },
    revision: (ns, id) => s.revision(ns, id) });
  let current = observe(fixture.store);
  const refresh = createSyncedProfilesRefresh(() => current, () => { sweeps++; return Promise.resolve(); });
  try {
    refresh(); refresh(); assert.equal(reads, 1, 'an absent snapshot is also cached'); assert.equal(sweeps, 0);
    const { v, ...snapshot } = JSON.parse(vector.snapshot);
    const state = { format: linkedStateFormat, applied: { timestamp: vector.timestamp, snapshotId: '55555555-5555-4555-8555-555555555555' }, ...snapshot };
    await fixture.store.put(syncNamespace, linkedStateRecordId, state);
    failRead = true; refresh(); assert.equal(sweeps, 0, 'unavailable state never fetches');
    failRead = false; refresh(); refresh(); assert.equal(reads, 3); assert.equal(sweeps, 1, 'the same revision can recover after a transient refusal');
    fixture.store.close(); refresh(); assert.equal(reads, 3, 'a closed store refuses before a cached value is reused'); assert.equal(sweeps, 1);
    const opened = await fixture.reopen(); assert.equal(opened.ok, true); reopened = opened.store;
    current = observe(reopened); refresh(); refresh();
    assert.equal(reads, 4); assert.equal(sweeps, 2, 'the same persisted snapshot refreshes a new open store even at revision zero');
    const again = await fixture.reopen(); assert.equal(again.ok, true);
    assert.equal(reopened.revision(syncNamespace, linkedStateRecordId), again.store.revision(syncNamespace, linkedStateRecordId));
    reopened.close(); reopened = again.store; current = observe(reopened); refresh(); refresh();
    assert.equal(reads, 5); assert.equal(sweeps, 3, 'equal revision tokens on different stores cannot suppress refresh');
    const active = current; current = null; refresh(); current = active; refresh();
    assert.equal(reads, 6); assert.equal(sweeps, 4, 'unlink clears the previous store observation');
  } finally { reopened?.close(); await fixture.cleanup(); }
});

test('timeout-is-not-stop: an outstanding transfer deadline preserves the cache, rejects late bytes and permits recovery', async () => {
  const timers = [], a = await profilesFixture({ objectOptions: { timer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return () => {}; } } });
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), name: 'After deadline recovery' }); a.network.faults.push('hold');
    const refresh = a.service.refresh(alice), request = await a.network.receipt();
    timers[0].fn(); assert.equal(await within(refresh, 'profile transfer deadline settled'), 'transport');
    request.release(); await a.service.settled();
    assert.equal(a.service.name(alice), profileName); assert.equal(a.h.store().get('inbox', profileCacheId(alice)).avatar, '');
    assert.equal(await a.service.refresh(alice), 'updated'); assert.equal(a.service.name(alice), 'After deadline recovery');
  } finally { await a.cleanup(); }
});

test('stop-aborts-transfer: service stop cancels the outstanding GET and a late object cannot write a cache', async () => {
  const a = await profilesFixture();
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), name: 'Must not land' });
    a.network.faults.push('hold'); const refresh = a.service.refresh(alice);
    const request = await a.network.receipt(); a.service.stop(); await within(request.aborted, 'stop destroyed object request');
    assert.equal(await within(refresh, 'stopped refresh settled'), 'stopped'); request.release(); await a.service.settled();
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)).name, profileName);
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)).avatar, '');
  } finally { await a.cleanup(); }
});
test('decoder-timeout-is-not-stop: fire the decoder timer AFTER the isolated worker acknowledges receipt, then recover', async () => {
  const timers = [], a = await profilesFixture({ mediaOptions: { modes: ['hang'], timer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return () => {}; } } });
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), name: 'After recovery' });
    const refresh = a.service.refresh(alice); await a.worker.receipt();
    assert.equal(timers[0].ms, 15000); timers[0].fn();
    assert.equal(await within(refresh, 'decoder timeout settled'), 'decoder');
    await within(a.worker.children[0].exit, 'timed-out decoder exited');
    assert.equal(a.service.name(alice), profileName);
    assert.equal(await a.service.refresh(alice), 'updated'); assert.equal(a.service.name(alice), 'After recovery');
  } finally { await a.cleanup(); }
});
test('explicit decoder shutdown is separate: stop, kill and await the worker exit without firing a timer', async () => {
  const a = await profilesFixture({ mediaOptions: { modes: ['hang'] } });
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), name: 'Must not land' });
    const refresh = a.service.refresh(alice); await a.worker.receipt(); a.service.stop(); await a.worker.stop();
    assert.equal(await within(refresh, 'explicit shutdown settled'), 'stopped');
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)).name, profileName);
  } finally { await a.cleanup(); }
});
for (const mode of ['garble', 'crash', 'malformed-jpeg']) test(`${mode}: isolated decoder failure preserves the previous profile`, async () => {
  const a = await profilesFixture({ mediaOptions: { modes: mode === 'crash' ? ['hang'] : mode === 'garble' ? ['garble'] : [] } });
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: mode === 'malformed-jpeg' ? Buffer.from([0xff, 0xd8, 0xff, 0x00]) : a.jpeg(), name: 'Must not land' });
    const refresh = a.service.refresh(alice);
    if (mode === 'crash') { const child = await a.worker.receipt(); child.kill('SIGKILL'); await within(a.worker.children[0].exit, 'crashed decoder exited'); }
    assert.equal(await within(refresh, `${mode} settled`), 'decoder'); assert.equal(a.service.name(alice), profileName);
  } finally { await a.cleanup(); }
});
test('changed-key cancels obsolete work; a completed stale generation cannot overwrite the newest profile', async () => {
  const a = await profilesFixture();
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), name: 'Old key' }); a.network.faults.push('hold');
    const old = a.service.refresh(alice), request = await a.network.receipt(), key = Buffer.alloc(32, 0x33);
    a.install(alice, { key, name: 'New key', version: 'new-key-version' });
    const next = a.service.learn(alice, key.toString('base64')); await within(request.aborted, 'obsolete key GET aborted');
    assert.equal(await old, 'stopped'); assert.equal(await next, 'updated'); request.release(); await a.service.settled();
    assert.equal(a.service.name(alice), 'New key');
  } finally { await a.cleanup(); }
});
test('same-key notifications coalesce into one trailing refresh so a newer phone record is not lost behind an avatar GET', async () => {
  const a = await profilesFixture();
  try {
    a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), name: 'Earlier response' }); a.network.faults.push('hold');
    const first = a.service.refresh(alice), request = await a.network.receipt();
    a.install(alice, { name: 'Latest response', version: 'latest-version' });
    const second = a.service.refresh(alice); assert.equal(second, first, 'one shared terminal result'); request.release();
    assert.equal(await within(second, 'trailing profile refresh settled'), 'updated');
    assert.equal(a.service.name(alice), 'Latest response'); assert.equal(a.gets.length, 3, 'initial + in-flight + one trailing GET');
  } finally { await a.cleanup(); }
});
test('a newly learned key cannot reuse an old avatar version after an earlier failed refresh', async () => {
  const a = await profilesFixture();
  try {
    a.install(alice, { avatar: a.jpeg() }); await a.incoming();
    const old = a.service.person(alice).pictureRef, key = Buffer.alloc(32, 0x55);
    a.install(alice, { key, avatar: a.jpeg() }); a.network.faults.push('http');
    assert.equal(await a.service.learn(alice, key.toString('base64')), 'transport');
    assert.equal(a.service.person(alice).pictureRef, old, 'previous usable picture kept during failure');
    assert.equal(await a.service.refresh(alice), 'updated');
    assert.notEqual(a.service.person(alice).pictureRef, old); assert.equal(a.network.requests.length, 3, 'new key requires a new successful object GET');
  } finally { await a.cleanup(); }
});

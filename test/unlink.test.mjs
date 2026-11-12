// MSGR-12.9-DESKTOP AC1/AC2/AC3: phone revocation while running and the confirmed "Unlink this computer" produce the
// SAME wipe and return to linking without an authenticated reconnect; a network-unavailable unlink never keeps local
// credentials and records the remaining remote work without plaintext. Driven through the production unlink service,
// wipeSequence and wipe over a real store the production link flow linked; the network is a controlled fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createChatLayout, defaultLayout, layoutFormat, layoutNamespace, layoutRecordId } from '../dist/main/chat-layout.js';
import { chatRef, chatsNamespace, createChats, removedFormat, removedRecordId } from '../dist/main/chats.js';
import { openDeviceStore, storeDirName } from '../dist/main/device-store.js';
import { createHistoryImport, historyFormat, historyNamespace, historyRecordId } from '../dist/main/history-import.js';
import { createOnboarding, onboardingFormat, onboardingNamespace, onboardingRecordId } from '../dist/main/onboarding.js';
import { dayMs, expireAfterDays, idleUseFormat, idleUseNamespace, idleUseRecordId } from '../dist/main/idle-expiry.js';
import { linkNative } from '../dist/main/link-native.js';
import { readLinkedDevice } from '../dist/main/identity-adapter.js';
import { prekeyStateId } from '../dist/main/prekeys.js';
import { backoffMs, jitteredMs, remoteDoneStatuses, stableOpenMs, wipeSequence } from '../dist/main/unlink.js';
import { classifyClose, httpsDeleteDevice, httpsProbe, revokedCloseCodes, watchSocket } from '../dist/main/unlink-ports.js';
import { completeWipeAtStartup, nodeWipeFs, pendingRevocationFile, readPendingRevocation, wipeMarkerFile, wipeMarkerFormat } from '../dist/main/wipe.js';
import { filesUnder, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';
import { aci } from './fixtures/provisioning/phone.mjs';
import { phoneEnvelope } from './fixtures/provisioning/flow.mjs';
import { entrypoint, unlinkHarness, within } from './fixtures/unlink/harness.mjs';

const secretsOf = (h) => [h.ctx.deviceAuth().password, h.ctx.identityKeyPair().toString('base64'), h.ctx.profileKey().toString('base64'),
  h.ctx.identityKeyPair(), h.ctx.aci, h.phone.code];
const exists = (path) => readFile(path).then(() => true, () => false);

async function assertWipedAndRelinked(h) {
  const relinked = await h.relinked.next(0, 'relinked flow composed');
  assert.deepEqual(h.steps, ['stopLink', 'closeStore', 'wipeState', 'resetWindows', 'relink'], 'the one wipe sequence, in order');
  assert.equal(relinked.status.state, 'waiting', 'back on the link screen'); assert.match(relinked.status.uri, /^msgr:\/\/link\?/);
  assert.equal(relinked.controlled.channels.length, 1, 'the fresh code came from the UNauthenticated provisioning socket');
  assert.equal(relinked.flow.context().state, 'unlinked');
  for (const page of h.pages) assert.deepEqual(page.loads, [entrypoint], `window ${page.id} reloaded to the exact entrypoint`);
  assert.equal(await exists(join(h.s.dir, wipeMarkerFile)), false, 'the marker is removed last');
  // The old store's keys are zeroed: the old handle refuses every read.
  assert.throws(() => h.s.store.get('protocol', 'linked-device'), /device store refused/);
  const left = (await filesUnder(join(h.s.dir, storeDirName))).map((f) => f.path.slice(h.s.dir.length));
  assert.deepEqual(left.filter((p) => !p.endsWith('key.wrapped')), [], 'no old record or attachment survives');
  assert.deepEqual(await scanForSecrets(h.s.dir, secretsOf(h)), [], 'no credential, key or account id remains on disk');
  return relinked;
}

/** Holds a real maintenance tick inside its authenticated counts request, before entering a production wipe. */
async function pausedPrekeyTick(h) {
  const worker = h.prekeys.worker();
  const tick = worker.kick().then(() => {
    assert.doesNotThrow(() => h.s.store.get('protocol', prekeyStateId), 'the running tick drains before store closure');
  });
  await within(h.prekeys.gate.entered, 'prekey transport operation entered');
  return { worker, tick };
}
async function finishPrekeyWipe(h, tick, completion) {
  await h.prekeys.shutdowns.next(0, 'closeStore stopped the prekey worker');
  assert.equal(h.store(), null, 'new ticks cannot find the old store');
  assert.equal(h.prekeys.closures.items.length, 0, 'store closure waits for the running operation');
  assert.doesNotThrow(() => h.s.store.get('protocol', prekeyStateId));
  h.prekeys.gate.release();
  await within(Promise.all([tick, completion]), 'prekey tick drained and wipe completed');
  assert.equal(h.prekeys.closures.items.length, 1);
  assert.deepEqual(h.prekeys.requests, [{ method: 'GET', path: '/v1/keys/count', authenticated: true, phase: 'running' }],
    'an already-running tick must not initiate an authenticated PUT after closeStore starts shutdown');
  assert.equal(h.wipes.items.length, 1);
  return assertWipedAndRelinked(h);
}

test('MSGR-11.118: confirmed unlink suppresses PUT after paused counts; a fresh link publishes with a fresh worker', async () => {
  const h = await unlinkHarness({ prekey: { pause: 'counts' } });
  try {
    const { worker, tick } = await pausedPrekeyTick(h);
    const completion = h.service.confirmUnlink();
    const fresh = await finishPrekeyWipe(h, tick, completion);
    assert.equal(await completion, 'unlinked');
    assert.notEqual(h.prekeys.worker(), worker, 'relink constructs an independent worker');
    const phone = phoneEnvelope(fresh.status);
    fresh.controlled.channels[0].deliver(phone.frame);
    assert.equal((await fresh.flow.settled()).state, 'ready-for-initial-sync');
    const armed = await h.prekeys.timers.next(0, 'fresh linked worker finished maintenance and armed its timer');
    assert.equal(armed.cancelled, false);
    const requests = h.prekeys.requests.length;
    await within(worker.kick(), 'old worker remains stopped after fresh link');
    assert.equal(h.prekeys.requests.length, requests, 'the old worker cannot use the newly linked store');
    assert.deepEqual(h.prekeys.requests.filter((r) => r.method === 'PUT'),
      [{ method: 'PUT', path: '/v1/keys', authenticated: true, phase: 'running' }], 'only the fresh worker publishes');
  } finally { await h.cleanup(); }
});
for (const cause of [4403, 4401, 'revoked probe']) {
  test(`MSGR-11.118: revocation ${cause} suppresses PUT after paused counts`, async () => {
    const h = await unlinkHarness({ probeAnswer: 'revoked', prekey: { pause: 'counts' } });
    try {
      const { tick } = await pausedPrekeyTick(h);
      h.service.start();
      const socket = await h.sockets.next(0, 'revocation watcher created');
      if (typeof cause === 'number') socket.end('revoked', cause);
      else socket.end('network', 1006, false);
      await h.prekeys.shutdowns.next(0, 'revocation entered closeStore');
      await finishPrekeyWipe(h, tick, h.service.settled());
      assert.equal(h.probes.length, cause === 'revoked probe' ? 1 : 0);
      assert.equal(h.deletes.length, 0);
    } finally { await h.cleanup(); }
  });
}
test('MSGR-11.118: idle expiry suppresses PUT after paused counts at day 45, with no early wipe', async () => {
  const clock = { wall: 1_800_000_000_000, mono: 0 }, start = clock.wall;
  const h = await unlinkHarness({ idle: clock, prekey: { pause: 'counts' } });
  try {
    assert.equal(await h.idle.check(), 'ok', 'initialize the encrypted idle-use record');
    const { tick } = await pausedPrekeyTick(h);
    clock.mono = expireAfterDays * dayMs - 1; clock.wall = start + clock.mono;
    assert.equal(await h.idle.check(), 'warning'); assert.equal(h.wipes.items.length, 0);
    clock.mono++; clock.wall++;
    const completion = h.idle.check();
    await finishPrekeyWipe(h, tick, completion);
    assert.equal(await completion, 'expired');
    assert.equal(h.deletes.length, 0); assert.equal(h.probes.length, 0);
  } finally { await h.cleanup(); }
});
test('MSGR-11.118: explicit service.stop and worker.stop drain a paused tick without causing an idle wipe', async () => {
  const clock = { wall: 1_800_000_000_000, mono: 0 };
  const h = await unlinkHarness({ idle: clock, prekey: { pause: 'counts' } });
  try {
    await h.idle.check();
    const { worker, tick } = await pausedPrekeyTick(h);
    h.service.start(); await h.sockets.next(0, 'watcher started before explicit stop');
    h.service.stop();
    const stopped = worker.stop();
    h.prekeys.gate.release();
    await within(Promise.all([tick, stopped, h.service.settled()]), 'explicit stop drained');
    assert.equal(h.service.state(), 'stopped');
    assert.equal(await h.idle.check(), 'ok');
    assert.deepEqual(h.steps, []); assert.equal(h.wipes.items.length, 0);
    assert.equal(h.prekeys.requests.filter((r) => r.method === 'PUT').length, 0);
    assert.doesNotThrow(() => h.store().get('protocol', prekeyStateId));
  } finally { await h.cleanup(); }
});
test('MSGR-11.118: an already-dispatched PUT settles before unlink closes the store, without another request', async () => {
  const h = await unlinkHarness({ prekey: { pause: 'publish' } });
  try {
    const { tick } = await pausedPrekeyTick(h);
    assert.equal(h.prekeys.requests.filter((r) => r.method === 'PUT').length, 1, 'publication dispatched before stop');
    const completion = h.service.confirmUnlink();
    await h.prekeys.shutdowns.next(0, 'unlink stopped worker with PUT in flight');
    assert.equal(h.prekeys.closures.items.length, 0);
    assert.equal(h.s.store.get('protocol', prekeyStateId).unpublished.signed, true, 'private half was persisted before send');
    h.prekeys.gate.release();
    await within(Promise.all([tick, completion]), 'in-flight PUT drained and unlink finished');
    assert.deepEqual(h.prekeys.requests.map((r) => [r.method, r.path, r.phase]),
      [['GET', '/v1/keys/count', 'running'], ['PUT', '/v1/keys', 'running']]);
    await assertWipedAndRelinked(h);
  } finally { await h.cleanup(); }
});

test('AC1: an explicit server revocation (close 4403) while running wipes exactly once and returns to linking', async () => {
  const h = await unlinkHarness();
  try {
    h.service.start();
    const socket = await h.sockets.next(0, 'watcher socket opened');
    assert.equal(socket.auth.username, `${aci}.${h.ctx.deviceId}`, 'the watcher authenticates as this device');
    assert.equal(h.service.state(), 'watching');
    socket.end('revoked', 4403);
    await h.wipes.next(0, 'wipe started'); await h.service.settled();
    assert.deepEqual(h.wipes.items, [null], 'one wipe; the server already revoked, so nothing is owed remotely');
    assert.equal(h.service.state(), 'wiped');
    await assertWipedAndRelinked(h);
    assert.equal(await exists(join(h.s.dir, pendingRevocationFile)), false);
    // No authenticated reconnect: one watch, no probe, no DELETE, and start() after the wipe is inert.
    h.service.start();
    assert.deepEqual(h.authUse.map((u) => u.port), ['watch']);
  } finally { await h.cleanup(); }
});
test('AC1: close 4401 (account deleted) is a revocation too', async () => {
  const h = await unlinkHarness();
  try {
    h.service.start();
    (await h.sockets.next(0, 'watcher socket opened')).end('revoked', 4401);
    await h.wipes.next(0, 'wipe started'); await h.service.settled();
    await assertWipedAndRelinked(h);
  } finally { await h.cleanup(); }
});
test('AC1: network loss is NOT a revocation: the same socket ending with a network close reconnects and never wipes', async () => {
  const h = await unlinkHarness({ probeAnswer: 'network' });
  try {
    h.service.start();
    const first = await h.sockets.next(0, 'watcher socket opened');
    first.end('network', 1006, true);
    const wait = await h.delays.next(0, 'reconnect backoff requested');
    assert.equal(wait.ms, backoffMs(0)); assert.equal(h.wipes.items.length, 0, 'no wipe on network loss');
    assert.equal(h.probes.length, 0, 'a socket that opened just proved the credentials: no extra probe');
    assert.equal(h.link().context().state, 'ready-for-initial-sync', 'still linked'); assert.equal(h.steps.length, 0, 'store untouched');
    wait.release();
    const second = await h.sockets.next(1, 'watcher reconnected');
    assert.equal(second.auth.username, first.auth.username);
    second.end('network', 1006, false);
    assert.equal((await h.delays.next(1, 'second backoff')).ms, backoffMs(1), 'a socket that never opened backs off further');
    assert.equal(h.probes.length, 1, 'a refused upgrade checks the credentials once, not assumed revoked');
    assert.equal(h.wipes.items.length, 0);
    // The signal the branch pins: the very same fake, ending with the revocation code, DOES wipe.
    h.delays.items[1].release();
    (await h.sockets.next(2, 'watcher reconnected again')).end('revoked', 4403);
    await h.wipes.next(0, 'wipe after revocation'); await h.service.settled();
    await assertWipedAndRelinked(h);
  } finally { await h.cleanup(); }
});
test('AC1: a server that closes every socket right after it opens (4409 replaced, 1011) keeps backing off, never a 1 s loop', async () => {
  const h = await unlinkHarness({ probeAnswer: 'linked' });
  try {
    h.service.start();
    const codes = [4409, 1011, 4409, 1013, 4409];
    for (const [i, code] of codes.entries()) {
      (await h.sockets.next(i, `watcher socket ${i}`)).end('network', code, true, 10);
      const wait = await h.delays.next(i, `backoff ${i}`);
      assert.equal(wait.ms, backoffMs(i), `an open-then-closed socket ${i} does not reset the backoff`);
      wait.release();
    }
    // A socket that STAYED open past the stability threshold resets the backoff to its first step.
    (await h.sockets.next(codes.length, 'stable socket')).end('network', 1006, true, stableOpenMs);
    assert.equal((await h.delays.next(codes.length, 'backoff after a stable socket')).ms, backoffMs(0));
    assert.equal(h.wipes.items.length, 0, 'none of these ends is a revocation');
    assert.equal(h.probes.length, 0, 'every socket opened, so no extra authenticated probe was sent');
  } finally { await h.cleanup(); }
});
test('AC1: a refused reconnect whose probe answers 401 UNAUTHORIZED (revoked while unreachable) wipes', async () => {
  const h = await unlinkHarness({ probeAnswer: 'revoked' });
  try {
    h.service.start();
    (await h.sockets.next(0, 'watcher socket opened')).end('network', 1006, false);
    await h.wipes.next(0, 'wipe started'); await h.service.settled();
    assert.deepEqual(h.wipes.items, [null]);
    await assertWipedAndRelinked(h);
  } finally { await h.cleanup(); }
});
test('MSGR-11.114: unlinked confirmation refuses without changing local state', async () => {
  const h = await unlinkHarness();
  try {
    const canary = { retained: 'unlink-confirm-canary' };
    await h.store().put('session', 'unlink-confirm-canary', canary);
    const record = h.store().get('protocol', 'linked-device');
    // Control only the context port: the real encrypted store still holds linked identity and canary data.
    h.ports.context = () => ({ state: 'unlinked' });
    const before = await snapshotTree(h.s.dir), state = h.service.state();
    const pages = h.pages.map((page) => ({ url: page.url, loads: [...page.loads] }));
    assert.equal(await within(h.service.confirmUnlink(), 'unlinked confirmation refused'), 'failed');
    assert.equal(h.service.state(), state, 'refusal leaves the service state unchanged');
    assert.deepEqual(h.marks, [], 'no durable unlink marker');
    assert.deepEqual(h.deletes, [], 'no DELETE'); assert.deepEqual(h.probes, [], 'no probe');
    assert.deepEqual(h.wipes.items, [], 'no shared wipe'); assert.deepEqual(h.steps, [], 'no wipe steps');
    assert.deepEqual(h.authUse, [], 'no authenticated work'); assert.deepEqual(h.relinked.items, [], 'no relink');
    assert.deepEqual(h.pages.map((page) => ({ url: page.url, loads: [...page.loads] })), pages, 'no window reset');
    assert.deepEqual(h.store().get('session', 'unlink-confirm-canary'), canary, 'the canary remains readable');
    assert.deepEqual(h.store().get('protocol', 'linked-device'), record, 'the linked record remains readable');
    assert.deepEqual(await snapshotTree(h.s.dir), before, 'every stored byte is unchanged');
  } finally { h.service.stop(); await h.cleanup(); }
});
test('MSGR-11.114: refused confirmation preserves the watcher', async () => {
  const h = await unlinkHarness();
  try {
    let current = h.ctx;
    h.ports.context = () => current;
    h.service.start();
    const first = await h.sockets.next(0, 'watcher socket opened before refusal');
    const before = await snapshotTree(h.s.dir), state = h.service.state();
    current = { state: 'unlinked' };
    assert.equal(await within(h.service.confirmUnlink(), 'confirmation refused while watching'), 'failed');
    assert.equal(first.closed, false, 'refusal does not halt the socket');
    assert.equal(h.service.state(), state, 'refusal leaves the watcher state unchanged');
    assert.deepEqual(h.marks, [], 'no durable unlink marker');
    assert.deepEqual(h.deletes, [], 'no DELETE'); assert.deepEqual(h.probes, [], 'no probe');
    assert.deepEqual(h.wipes.items, [], 'no shared wipe'); assert.deepEqual(h.steps, [], 'no wipe steps');
    assert.deepEqual(await snapshotTree(h.s.dir), before, 'every stored byte is unchanged');
    current = h.ctx;
    first.end('network', 1006, true);
    const wait = await h.delays.next(0, 'preserved watcher requested reconnect backoff');
    assert.equal(wait.ms, backoffMs(0)); wait.release();
    const second = await h.sockets.next(1, 'preserved watcher reconnected');
    assert.equal(second.auth.username, first.auth.username, 'the watcher generation survives the refusal');
    assert.deepEqual(h.authUse.map((use) => use.port), ['watch', 'watch']);
    assert.deepEqual(h.wipes.items, [], 'reconnecting still never wipes');
  } finally {
    h.service.stop(); for (const wait of h.delays.items) wait.release();
    await h.cleanup();
  }
});
test('MSGR-11.114: confirmation joins an existing wipe after context becomes unlinked', async () => {
  const h = await unlinkHarness();
  let release, entered, confirming, joining;
  const barrier = new Promise((resolve) => { release = resolve; });
  const wiped = new Promise((resolve) => { entered = resolve; });
  const wipe = h.ports.wipe;
  h.ports.wipe = async (pending) => { await wipe(pending); entered(); await barrier; };
  try {
    confirming = h.service.confirmUnlink();
    await within(wiped, 'shared wipe and relink completed while confirmation is held');
    assert.equal(h.link().context().state, 'unlinked');
    joining = h.service.confirmUnlink();
    release();
    assert.deepEqual(await within(Promise.all([confirming, joining]), 'both confirmations joined the wipe'), ['unlinked', 'unlinked']);
    assert.deepEqual(h.marks, [{ deviceId: h.ctx.deviceId, deletesBefore: 0 }], 'one marker before the DELETE');
    assert.equal(h.deletes.length, 1, 'one DELETE'); assert.deepEqual(h.wipes.items, [null], 'one shared wipe');
    await assertWipedAndRelinked(h);
    assert.equal(h.relinked.items.length, 1, 'one reset and relink sequence');
  } finally {
    release(); h.service.stop();
    try { await within(Promise.all([confirming, joining]), 'outstanding confirmations finished'); }
    finally { await h.cleanup(); }
  }
});
test('AC2: Confirm revokes this device with its own auth, then runs the SAME wipe; nothing is owed after a 204', async () => {
  const h = await unlinkHarness({ deleteStatus: 204 });
  try {
    h.service.start();
    const socket = await h.sockets.next(0, 'watcher socket opened');
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    assert.equal(socket.closed, true, 'the watcher is stopped before the wipe');
    assert.equal(h.deletes.length, 1, 'exactly one DELETE');
    assert.deepEqual({ username: h.deletes[0].auth.username, deviceId: h.deletes[0].deviceId }, { username: `${aci}.${h.ctx.deviceId}`, deviceId: h.ctx.deviceId });
    assert.deepEqual(h.wipes.items, [null], 'the shared wipe port, called once');
    await assertWipedAndRelinked(h);
    assert.equal(await readPendingRevocation(h.s.dir), null);
    assert.equal(await h.service.confirmUnlink(), 'unlinked', 'a second confirm joins the first');
    assert.equal(h.deletes.length, 1); assert.equal(h.wipes.items.length, 1);
  } finally { await h.cleanup(); }
});
test('MSGR-13.8 AC3: the multi-chat layout record goes with the one wipe: no column of the unlinked account survives into a relink', async () => {
  const h = await unlinkHarness({ deleteStatus: 204 });
  try {
    const refs = ['conv-mara', 'conv-jonas', 'conv-priya'].map(chatRef);
    const before = createChatLayout({ store: () => h.store(), linked: () => h.link().context().state === 'ready-for-initial-sync', rows: () => refs });
    assert.equal(await before.save({ multi: true, activeIndex: 1, refs: refs.join(' ') }), true);
    assert.deepEqual(before.restore(), { multi: true, refs, activeIndex: 1 }, 'planted through the production writer');
    h.service.start();
    await h.sockets.next(0, 'watcher socket opened');
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    await assertWipedAndRelinked(h);
    assert.deepEqual(await scanForSecrets(h.s.dir, [...refs, layoutFormat]), [], 'no layout byte of the old account remains on disk');
    // The next launch over the relinked store (even one that lists the same chats again) restores the single-column default.
    assert.equal(h.store().get(layoutNamespace, layoutRecordId), undefined, 'the record went with the store');
    const after = createChatLayout({ store: () => h.store(), linked: () => true, rows: () => refs });
    assert.deepEqual(after.restore(), defaultLayout);
  } finally { await h.cleanup(); }
});
test('MSGR-12.13: the onboarding record goes with the one wipe: a relinked account without a username onboards again', async () => {
  const h = await unlinkHarness({ deleteStatus: 204 });
  try {
    const client = { reserve: async (nickname) => ({ kind: 'reserved', username: `${nickname}.42`, token: 'token-1' }), confirm: async () => 'confirmed' };
    const before = createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => client, now: () => 1 });
    // A claimed username (the record as claim() writes it; this harness applies no initial state, so the claim's own gate
    // cannot run here: onboarding.test.mjs drives it), then finished through the production writer.
    await h.store().put(onboardingNamespace, onboardingRecordId, { format: onboardingFormat, username: 'rowan.42', claimedAt: 1, completedAt: null });
    assert.equal(await before.complete(), true, 'finished through the production writer');
    assert.deepEqual(before.status(), { state: 'done', step: '' });
    h.service.start();
    await h.sockets.next(0, 'watcher socket opened');
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    await assertWipedAndRelinked(h);
    assert.deepEqual(await scanForSecrets(h.s.dir, ['rowan.42', onboardingFormat]), [], 'no onboarding byte of the old account remains on disk');
    assert.equal(h.store().get(onboardingNamespace, onboardingRecordId), undefined, 'the record went with the store');
    const after = createOnboarding({ store: () => h.store(), linked: () => true, usernames: () => client, now: () => 2 });
    assert.notDeepEqual(after.status(), { state: 'done', step: '' }, 'nothing of the old account finishes the new one\'s onboarding');
  } finally { await h.cleanup(); }
});
test('MSGR-16.4: the username link record (its link id and fragment key) goes with the one wipe; a relinked account shows no old link', async () => {
  const h = await unlinkHarness({ deleteStatus: 204 });
  try {
    const { readLinkRecord, usernameLinkFormat, usernameLinkNamespace, usernameLinkRecordId } = await import('../dist/main/username.js');
    const key = Buffer.alloc(32, 7).toString('base64url'), linkId = 'a'.repeat(32);
    await h.store().put(onboardingNamespace, onboardingRecordId, { format: onboardingFormat, username: 'rowan.42', claimedAt: 1, completedAt: 2 });
    await h.store().put(usernameLinkNamespace, usernameLinkRecordId, { format: usernameLinkFormat, username: 'rowan.42', linkId, key, mintedAt: 3 });
    assert.ok(readLinkRecord(h.store()), 'canary: the record is readable before the wipe');
    h.service.start();
    await h.sockets.next(0, 'watcher socket opened');
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    await assertWipedAndRelinked(h);
    assert.deepEqual(await scanForSecrets(h.s.dir, [key, linkId, usernameLinkFormat]), [], 'no link byte of the old account remains on disk');
    assert.equal(h.store().get(usernameLinkNamespace, usernameLinkRecordId), undefined, 'the record went with the store');
  } finally { await h.cleanup(); }
});
test('MSGR-12.8: an unfinished history import (its record and sealed one-time key) goes with the one wipe; a relink imports nothing of it', async () => {
  const h = await unlinkHarness({ deleteStatus: 204 });
  try {
    const { buildArchive, decisionJson, sealDecision } = await import('./fixtures/history/phone.mjs');
    const { fakeChannel } = await import('./fixtures/provisioning/phone.mjs');
    const ports = () => ({ context: () => h.link().context(), store: () => h.store(), routes: { downloadUrl: async () => { throw new Error('offline'); } },
      transfer: { get: async () => { throw new Error('offline'); } }, history: () => null, activity: () => null, applied: () => false, now: () => 1_800_000_000_000,
      timer: () => () => undefined });
    const before = createHistoryImport(ports());
    const key = linkNative.ephemeral(), holder = key.history(), channel = fakeChannel('A'.repeat(22));
    key.discard();
    const a = buildArchive({ aci: h.ctx.aci, deviceId: h.ctx.deviceId, createdAt: 1_800_000_000_000, conversations: [], messages: [] });
    before.accept({ key: holder, channel, aci: h.ctx.aci, deviceId: h.ctx.deviceId, linkCode: h.phone.code });
    channel.deliver(sealDecision(decisionJson({ aci: h.ctx.aci, deviceId: h.ctx.deviceId, linkCode: h.phone.code, archiveId: a.archiveId, archiveKey: a.archiveKey,
      indexAttachmentId: a.indexAttachmentId, indexDigest: a.indexDigest, expiresAt: a.expiresAt }), key.publicKey));
    await before.settled();
    assert.equal(h.store().get(historyNamespace, historyRecordId).archiveKey, a.archiveKey.toString('base64'), 'planted through the production import: the key waits sealed');
    before.stop();
    h.service.start();
    await h.sockets.next(0, 'watcher socket opened');
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    await assertWipedAndRelinked(h);
    assert.deepEqual(await scanForSecrets(h.s.dir, [a.archiveKey, a.archiveKey.toString('base64'), a.archiveId, historyFormat]), [], 'no history-import byte remains on disk');
    assert.equal(h.store().get(historyNamespace, historyRecordId), undefined, 'the record went with the store');
    const after = createHistoryImport(ports());
    await after.resume();
    assert.deepEqual(after.status(), { state: 'idle', outcome: '', failure: '' }, 'nothing of the old transfer resumes');
  } finally { await h.cleanup(); }
});
test('MSGR-13.7 the local delete tombstone (session/chat-removed) goes with the one wipe; a relinked store hides nothing', async () => {
  const h = await unlinkHarness();
  try {
    const chats = () => createChats({ store: () => h.store(), linked: () => true, drafts: () => [], now: () => 1_800_000_000_000 });
    await chats().removeLocal('conv-planted');
    assert.deepEqual(h.store().get(chatsNamespace, removedRecordId), { format: removedFormat, removed: [{ conversationId: 'conv-planted', removedAt: 1_800_000_000_000 }] },
      'planted through the production writer');
    h.service.start();
    await h.sockets.next(0, 'watcher socket opened');
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    await assertWipedAndRelinked(h);
    assert.deepEqual(await scanForSecrets(h.s.dir, ['conv-planted', removedFormat]), [], 'no tombstone byte remains on disk');
    assert.equal(h.store().get(chatsNamespace, removedRecordId), undefined, 'the record went with the store');
  } finally { await h.cleanup(); }
});
test('AC2: an app stopped DURING the confirmed DELETE finishes the wipe at the next start, before history can be revealed', async () => {
  const h = await unlinkHarness({ deleteStatus: 'held' });
  try {
    h.service.start();
    await h.sockets.next(0, 'watcher socket opened');
    void h.service.confirmUnlink();
    const inFlight = await h.held.next(0, 'DELETE in flight');
    assert.deepEqual(h.marks, [{ deviceId: h.ctx.deviceId, deletesBefore: 0 }], 'the confirmed unlink was made durable BEFORE the DELETE');
    assert.equal(inFlight.deviceId, h.ctx.deviceId);
    assert.deepEqual(JSON.parse(await readFile(join(h.s.dir, wipeMarkerFile), 'utf8')), { format: wipeMarkerFormat, deviceId: h.ctx.deviceId });
    assert.deepEqual(h.steps, [], 'nothing deleted yet: the store is intact while the server is being told');
    // The quit / crash / power loss: the DELETE never answers and the wipe never runs. Only the disk survives.
    h.s.store.close();
    const before = await openDeviceStore(h.s.dir, h.s.secret.store);
    assert.equal(before.ok, true); assert.equal(readLinkedDevice(before.store, linkNative).state, 'ready-for-initial-sync', 'history WOULD be readable');
    before.store.close();
    // Restart: main.ts awaits this before it opens the store or shows a window.
    assert.equal(await completeWipeAtStartup(h.s.dir), true, 'startup found the confirmed unlink');
    assert.equal(await exists(join(h.s.dir, wipeMarkerFile)), false);
    assert.deepEqual(await readPendingRevocation(h.s.dir), { deviceId: h.ctx.deviceId }, 'the DELETE outcome is unknown, so the revocation is owed');
    assert.deepEqual(Object.keys(JSON.parse(await readFile(join(h.s.dir, pendingRevocationFile), 'utf8'))), ['format', 'deviceId']);
    const after = await openDeviceStore(h.s.dir, h.s.secret.store);
    assert.equal(after.ok, true); assert.equal(readLinkedDevice(after.store, linkNative).state, 'unlinked', 'no linked identity or history after restart');
    after.store.close();
    assert.deepEqual(await scanForSecrets(h.s.dir, secretsOf(h)), [], 'no credential, key or account id remains on disk');
  } finally { await h.cleanup(); }
});
test('AC2: a held DELETE answered 204 completes the same wipe, and the durable marker leaves nothing owed', async () => {
  const h = await unlinkHarness({ deleteStatus: 'held' });
  try {
    const confirming = h.service.confirmUnlink();
    (await h.held.next(0, 'DELETE in flight')).answer(204);
    assert.equal(await confirming, 'unlinked');
    assert.deepEqual(h.wipes.items, [null]);
    await assertWipedAndRelinked(h);
    assert.equal(await readPendingRevocation(h.s.dir), null, 'the server confirmed: nothing owed');
  } finally { await h.cleanup(); }
});
for (const [label, deleteStatus] of [['network-unavailable', 'network'], ['server error', 500], ['rate limited', 429]]) {
  test(`AC3: a ${label} unlink still wipes, never keeps credentials, and records only {format, deviceId}`, async () => {
    const h = await unlinkHarness({ deleteStatus });
    try {
      assert.equal(await h.service.confirmUnlink(), 'unlinked');
      assert.deepEqual(h.wipes.items, [h.ctx.deviceId], 'the remaining remote revocation is handed to the wipe');
      await assertWipedAndRelinked(h);
      const raw = await readFile(join(h.s.dir, pendingRevocationFile), 'utf8');
      assert.deepEqual(Object.keys(JSON.parse(raw)), ['format', 'deviceId']);
      assert.deepEqual(JSON.parse(raw), { format: 'msgr-pending-revocation/1', deviceId: h.ctx.deviceId });
      assert.deepEqual(await readPendingRevocation(h.s.dir), { deviceId: h.ctx.deviceId });
      assert.deepEqual(await scanForSecrets(h.s.dir, [...secretsOf(h), 'Messenger Desktop']), [], 'no plaintext credential, key, account id or name');
      // Credentials were not restored: the store reopened from disk has no linked device.
      const reopened = await openDeviceStore(h.s.dir, h.s.secret.store);
      assert.equal(reopened.ok, true); assert.equal(readLinkedDevice(reopened.store, linkNative).state, 'unlinked'); reopened.store.close();
    } finally { await h.cleanup(); }
  });
}
test('AC3: only 204, 401 (already revoked) and 404 (already gone) clear the remote work', () => {
  assert.deepEqual([...remoteDoneStatuses], [204, 401, 404]);
});
test('the wipe sequence resets every window even when the local wipe fails, and then does not relink', async () => {
  const steps = [];
  const run = wipeSequence({ stopLink: () => steps.push('stopLink'), closeStore: async () => { steps.push('closeStore'); },
    wipeState: async () => { steps.push('wipeState'); throw new Error('disk'); }, resetWindows: () => steps.push('resetWindows'),
    relink: async () => { steps.push('relink'); } });
  await assert.rejects(run(null), /disk/);
  assert.deepEqual(steps, ['stopLink', 'closeStore', 'wipeState', 'resetWindows']);
});
// A disk that refuses every write (disk full, EACCES): no marker can land, so the deletion itself must not wait on it.
const writesRefused = { writeAtomic: async () => { throw new Error('disk full'); }, rm: (path, options) => nodeWipeFs.rm(path, options) };
test('a marker that cannot be written does not stop the wipe: the store is deleted, so a restart reveals no history', async () => {
  const h = await unlinkHarness({ failWipe: writesRefused, deleteStatus: 204 });
  try {
    assert.equal(await h.service.confirmUnlink(), 'unlinked');
    await assertWipedAndRelinked(h);
    // Restart: no marker exists, and none is needed: nothing linked is left to open.
    h.store().close();
    assert.equal(await completeWipeAtStartup(h.s.dir), false);
    const reopened = await openDeviceStore(h.s.dir, h.s.secret.store);
    assert.equal(reopened.ok, true); assert.equal(readLinkedDevice(reopened.store, linkNative).state, 'unlinked'); reopened.store.close();
  } finally { await h.cleanup(); }
});
test('a network-unavailable unlink whose pending record cannot be written is reported failed, yet the store is still deleted', async () => {
  const h = await unlinkHarness({ failWipe: writesRefused, deleteStatus: 'network' });
  try {
    assert.equal(await h.service.confirmUnlink(), 'failed');
    assert.equal(h.service.state(), 'wiped', 'the watcher stays stopped: nothing authenticates again');
    assert.deepEqual(h.steps, ['stopLink', 'closeStore', 'wipeState', 'resetWindows']);
    for (const page of h.pages) assert.deepEqual(page.loads, [entrypoint], `window ${page.id} no longer shows account state`);
    assert.equal(await exists(join(h.s.dir, storeDirName, 'key.wrapped')), false, 'the database key is gone');
    const reopened = await openDeviceStore(h.s.dir, h.s.secret.store);
    assert.equal(reopened.ok, true); assert.equal(readLinkedDevice(reopened.store, linkNative).state, 'unlinked'); reopened.store.close();
    assert.deepEqual(await scanForSecrets(h.s.dir, secretsOf(h)), [], 'no credential, key or account id remains on disk');
  } finally { await h.cleanup(); }
});
// MSGR-12.10-DESKTOP AC2: relay idle expiry (45 days) enters the SAME wipe-and-relink as a revocation, over the harness
// composed as main.ts composes it (idle record in the real store's session namespace, renewingPorts, expireIdle()).
const T0 = Date.UTC(2026, 9, 1);
test('MSGR-12.10 AC2: at day 45 the idle check runs the SAME wipe as a revocation, sends nothing and relinks', async () => {
  const clock = { wall: T0, mono: 0 };
  const h = await unlinkHarness({ idle: clock });
  try {
    assert.equal(await h.idle.check(), 'ok');
    assert.deepEqual(h.store().get(idleUseNamespace, idleUseRecordId), { format: idleUseFormat, lastUseAt: T0, highWater: T0 }, 'initialized in the encrypted store');
    clock.wall = T0 + expireAfterDays * dayMs - 60000;
    assert.equal(await h.idle.check(), 'warning'); assert.deepEqual(h.wipes.items, [], 'one minute early: no wipe');
    clock.wall = T0 + expireAfterDays * dayMs;
    assert.equal(await h.idle.check(), 'expired');
    await h.service.settled();
    assert.deepEqual(h.wipes.items, [null], 'one wipe, owing nothing: the relay already unlinked this device');
    assert.equal(h.service.state(), 'wiped');
    await assertWipedAndRelinked(h);
    assert.deepEqual([h.deletes.length, h.probes.length, h.marks.length], [0, 0, 0], 'expiry sends nothing and marks no confirmed unlink');
    assert.equal(await exists(join(h.s.dir, pendingRevocationFile)), false);
    assert.equal(h.store().get(idleUseNamespace, idleUseRecordId), undefined, 'the record went with the store: a new link starts a fresh clock');
    assert.equal(await h.idle.check(), 'unlinked', 'not linked any more: idle expiry is inert');
    assert.equal(h.wipes.items.length, 1);
  } finally { await h.cleanup(); }
});
test('MSGR-12.10 AC2: an expiry while the watcher holds a socket stops it and wipes once; stop() alone never wipes', async () => {
  const clock = { wall: T0, mono: 0 };
  const h = await unlinkHarness({ idle: clock });
  try {
    await h.idle.check();
    h.service.start();
    const socket = await h.sockets.next(0, 'watcher socket opened');
    clock.wall = T0 + 50 * dayMs;
    await Promise.all([h.idle.check(), h.idle.check()]);
    await h.service.settled();
    assert.equal(socket.closed, true, 'the watcher is stopped before the wipe');
    assert.deepEqual(h.wipes.items, [null], 'two checks, one wipe');
    await assertWipedAndRelinked(h);
    assert.deepEqual(h.authUse.map((u) => u.port), ['watch'], 'no DELETE, no probe');
  } finally { await h.cleanup(); }
  const stopped = await unlinkHarness({ idle: { wall: T0, mono: 0 } });
  try {
    await stopped.idle.check();
    stopped.service.start(); await stopped.sockets.next(0, 'watcher socket opened');
    stopped.service.stop();
    assert.equal(stopped.service.state(), 'stopped'); assert.deepEqual(stopped.wipes.items, [], 'an explicit stop is not an expiry');
  } finally { await stopped.cleanup(); }
});
for (const code of [4403, 4401]) {
  // The production composition (renewingPorts around the unlink ports, the real store): the opened signal renews
  // nothing, and the revocation's ended path renews nothing, so the record the wipe removes was never renewed.
  test(`MSGR-11.116 R4: an opened socket then ${code} renews the idle clock through neither path before the shared wipe`, async () => {
    const clock = { wall: T0, mono: 0 };
    const h = await unlinkHarness({ idle: clock });
    try {
      assert.equal(await within(h.idle.check(), 'idle record initialized'), 'ok');
      const initial = h.store().get(idleUseNamespace, idleUseRecordId);
      h.service.start();
      const socket = await h.sockets.next(0, 'watcher socket created');
      clock.wall = T0 + 10 * dayMs;
      socket.open();
      // renewingPorts reacts to `opened` in a reaction registered before ours, so awaiting it is the signal that the
      // opened path ran (inUse() proves it); any renewal it asked for would already be in renewCalls (synchronous).
      await within(socket.opened, `${code}: opened signal delivered`);
      assert.equal(h.renewal.inUse(), true, 'the actual opened signal was delivered');
      assert.deepEqual(h.renewCalls, [], 'the opened path asked for no renewal');
      clock.wall = T0 + 11 * dayMs;
      socket.end('revoked', code, true, dayMs);
      await h.wipes.next(0, `${code}: shared wipe entered`);
      await within(h.service.settled(), `${code}: shared wipe completed`);
      assert.equal(h.renewal.inUse(), false);
      assert.deepEqual(h.renewCalls, [], 'neither the opened nor the ended path asked for a renewal');
      assert.deepEqual(h.idleWrites.items, [initial], 'only the initialization was ever persisted');
      assert.deepEqual(h.wipes.items, [null], 'one shared wipe, owing nothing remotely');
      assert.equal(h.service.state(), 'wiped');
      await assertWipedAndRelinked(h);
      assert.equal(h.store().get(idleUseNamespace, idleUseRecordId), undefined, 'the record went with the store');
      assert.equal(await within(h.idle.check(), 'idle check after relinking'), 'unlinked');
      h.service.start();
      assert.deepEqual(h.authUse.map((u) => u.port), ['watch'], 'no authenticated reconnect, probe or DELETE');
      assert.deepEqual(h.delays.items, [], 'no reconnect scheduled');
      assert.deepEqual(h.renewCalls, [], 'no renewal after the wipe');
      assert.equal(h.idleWrites.items.length, 1, 'no periodic renewal after the wipe');
    } finally { await h.cleanup(); }
  });
}
test('MSGR-12.10 AC2: reconnect attempts never renew the idle clock; only an authenticated socket does', async () => {
  const clock = { wall: T0, mono: 0 };
  const h = await unlinkHarness({ idle: clock, probeAnswer: 'network' });
  try {
    await h.idle.check();
    const initial = h.store().get(idleUseNamespace, idleUseRecordId);
    h.service.start();
    for (let i = 0; i < 3; i++) {
      clock.wall = T0 + (10 + i) * dayMs;
      (await h.sockets.next(i, `watcher socket ${i}`)).end('network', 1006, false);
      (await h.delays.next(i, `backoff ${i}`)).release();
    }
    assert.equal(h.probes.length, 3, 'each refused upgrade was probed, and the probe hit the network');
    assert.deepEqual(h.idleWrites.items, [initial], 'refused upgrades and unanswered probes wrote nothing');
    assert.deepEqual(h.store().get(idleUseNamespace, idleUseRecordId), initial, 'lastUseAt unchanged');
    clock.wall = T0 + 20 * dayMs;
    const authed = await h.sockets.next(3, 'watcher socket 3');
    authed.open(); await within(authed.opened, 'authenticated upgrade signalled');
    assert.equal(h.renewal.inUse(), true);
    // MSGR-11.116: the open socket is use for the periodic check; opening alone renews nothing.
    assert.deepEqual(h.renewCalls, [], 'opening alone asks for no renewal');
    clock.wall = T0 + 21 * dayMs;
    assert.equal(await within(h.idle.check(), 'periodic check while open'), 'ok');
    assert.deepEqual(h.idleWrites.items.at(-1), { format: idleUseFormat, lastUseAt: T0 + 21 * dayMs, highWater: T0 + 21 * dayMs },
      'the open authenticated socket renewed through the periodic check');
    clock.wall = T0 + 22 * dayMs;
    authed.end('network', 1006, true, dayMs);
    assert.deepEqual(await h.idleWrites.next(2, 'authenticated contact recorded at its end'),
      { format: idleUseFormat, lastUseAt: T0 + 22 * dayMs, highWater: T0 + 22 * dayMs }, 'the socket ending without a revocation renewed');
    assert.deepEqual(h.renewCalls, [T0 + 22 * dayMs]);
    assert.equal(h.renewal.inUse(), false);
    assert.deepEqual(h.wipes.items, []);
  } finally { await h.cleanup(); }
});
test('backoff doubles from 1 s to a 60 s ceiling', () => {
  assert.deepEqual([0, 1, 2, 5, 6, 7, 50].map(backoffMs), [1000, 2000, 4000, 32000, 60000, 60000, 60000]);
});
test('each backoff wait is jittered within [half, full] of its step', async () => {
  assert.deepEqual([0, 0.5, 1, -1, 2].map((r) => jitteredMs(8000, r)), [4000, 6000, 8000, 4000, 8000]);
  const h = await unlinkHarness({ jitter: 0 });
  try {
    h.service.start();
    (await h.sockets.next(0, 'watcher socket opened')).end('network', 1006, true, 10);
    assert.equal((await h.delays.next(0, 'jittered backoff')).ms, backoffMs(0) / 2, 'the service applies the jitter source');
  } finally { await h.cleanup(); }
});

// Production ports, with the socket and HTTPS sender replaced at their seams.
test('ports: only 4403 and 4401 classify as revoked; every other end is network', () => {
  assert.deepEqual([...revokedCloseCodes], [4403, 4401]);
  for (const code of [4403, 4401]) assert.equal(classifyClose(code, true).kind, 'revoked');
  for (const code of [1000, 1001, 1006, 1011, 4409, 4400, 0, undefined, '4403', 4403.5]) assert.equal(classifyClose(code, true).kind, 'network', String(code));
});
test('ports: the watch socket dials wss://<host>/v1/websocket with Basic device auth and never reads a frame', async () => {
  const opened = [];
  const open = (url, headers) => {
    const listeners = {};
    const socket = { url, headers, listeners, closed: 0, addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); }, close() { socket.closed++; } };
    opened.push(socket); return socket;
  };
  let clock = 1000;
  const watch = watchSocket('https://chat.example', open, () => clock);
  const auth = { username: `${aci}.3`, password: 'p'.repeat(24) };
  const live = watch(auth);
  const [socket] = opened;
  assert.equal(socket.url, 'wss://chat.example/v1/websocket');
  assert.deepEqual(socket.headers, { authorization: `Basic ${Buffer.from(`${aci}.3:${'p'.repeat(24)}`).toString('base64')}` });
  assert.ok(!socket.url.includes(auth.password), 'the credential is never in the URL');
  assert.deepEqual(Object.keys(socket.listeners).sort(), ['close', 'error', 'open'], 'no message listener: frames are never read');
  socket.listeners.open[0](); clock += 75000; socket.listeners.close[0]({ code: 4403 });
  assert.deepEqual(await live.ended, { kind: 'revoked', code: 4403, opened: true, openMs: 75000 }, 'how long it stayed open is measured');
  const second = watch(auth); opened[1].listeners.error[0](); opened[1].listeners.close[0]({ code: 1006 });
  assert.deepEqual(await second.ended, { kind: 'network', code: 1006, opened: false, openMs: 0 });
  const refused = watchSocket('http://chat.example', open)(auth);
  assert.deepEqual(await refused.ended, { kind: 'network', code: 0, opened: false, openMs: 0 }); assert.equal(opened.length, 2, 'a non-https origin opens nothing');
});
test('ports: the probe reads only the server\'s exact 401 UNAUTHORIZED as revoked', async () => {
  const body = (value) => new Uint8Array(Buffer.from(JSON.stringify(value)));
  const answer = (status, b = body({})) => httpsProbe(async (method, path) => { assert.deepEqual([method, path], ['GET', '/v1/devices']); return { status, body: b }; });
  const auth = { username: `${aci}.3`, password: 'p'.repeat(24) };
  assert.equal(await answer(403, body({ error: { code: 'NOT_PRIMARY_DEVICE' } }))(auth), 'linked');
  assert.equal(await answer(401, body({ error: { code: 'UNAUTHORIZED', message: 'invalid credentials' } }))(auth), 'revoked');
  assert.equal(await answer(401, body({ error: { code: 'PROXY' } }))(auth), 'network');
  assert.equal(await answer(401, new Uint8Array(Buffer.from('<html>')))(auth), 'network');
  assert.equal(await answer(502)(auth), 'network');
  assert.equal(await httpsProbe(async () => { throw new Error('offline'); })(auth), 'network');
});
test('ports: DELETE /v1/devices/<this deviceId> only, and a malformed id is refused before any request', async () => {
  const sent = [];
  const del = httpsDeleteDevice(async (method, path, auth) => { sent.push([method, path, auth.username]); return { status: 204, body: new Uint8Array() }; });
  assert.equal(await del({ username: `${aci}.3`, password: 'x'.repeat(16) }, 3), 204);
  assert.deepEqual(sent, [['DELETE', '/v1/devices/3', `${aci}.3`]]);
  for (const bad of [1, 0, 2.5, NaN, '3']) await assert.rejects(del({ username: 'u', password: 'p' }, bad), /request refused/);
  assert.equal(sent.length, 1);
});

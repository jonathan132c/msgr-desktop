import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readApplied, syncNamespace, linkedStateRecordId } from '../dist/main/sync.js';
import { chunkSnapshot } from './fixtures/sync/phone.mjs';
import { openDeviceStore } from '../dist/main/device-store.js';
import { guardProcessEarly, startPrivateDiagnostics } from '../dist/main/diagnostics.js';
import { wipeDeviceState } from '../dist/main/wipe.js';
import { profileCodec } from '../dist/main/profile-codec.js';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { messagesFixture, alice, groupId } from './fixtures/messages/harness.mjs';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { avatarUrl, deferred, jpeg, peerKey, profileFixture, profilePath, relayOrigin, wire, within } from './fixtures/profile/harness.mjs';

const peerName = 'Fresh synthetic peer', ownName = 'Fresh synthetic own';
const profilePixels = (node) => node?.children.find((child) => child.tagName === 'CANVAS') ?? null;
const profileMember = (ui, name) => ui.by('details-members').children.find((row) => row.children[1].textContent === name);

test('duplicate direct chats preserve their selected phone labels and unchanged list portraits', async () => {
  const m = await messagesFixture(), h = m.h, f = profileFixture(h);
  try {
    const state = readApplied(h.store()), peer = state.conversations.find((row) => row.recipientAci === alice);
    const first = 'First synced label', second = 'Second synced label';
    await h.store().put(syncNamespace, linkedStateRecordId, { ...state, contacts: state.contacts.map((contact) => {
      if (contact.aci !== alice) return contact;
      const { username: _, ...withoutUsername } = contact;
      return withoutUsername;
    }), conversations: state.conversations.map((row) => row === peer ? { ...row, title: first } : row)
      .concat({ ...peer, id: 'profile-second-thread', title: second }) });
    const key = h.ctx.profileKey(), own = h.ctx.aci;
    f.responses.set(profilePath(own), wire(ownName, { key }));
    f.relay.avatar = () => ({ bytes: profileCodec.sealAvatar(key, jpeg) });
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    const ui = await loadChatsUi(f.call, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    const self = 'Note to Self';
    await ui.until(() => profilePixels(ui.row(self)?.children[0]), 'own profile list portrait is painted');
    const listPortrait = profilePixels(ui.row(self).children[0]);
    for (const name of [first, second]) {
      ui.activateButton(ui.row(name), 'Enter');
      await ui.idle();
      assert.equal(ui.by('conversation-name').textContent, name);
      assert.equal(ui.by('details-name').textContent, name);
      assert.equal(profilePixels(ui.row(self).children[0]), listPortrait);
    }
    ui.by('details-toggle').dispatch('click');
    await ui.idle();
    assert.equal(profilePixels(ui.row(self).children[0]), listPortrait);
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('a visible workspace withdraws portraits and rejects an already authorized reply when the screen locks', async () => {
  const m = await messagesFixture(), f = profileFixture(m.h);
  const held = deferred(), release = deferred();
  try {
    const name = 'Protected portrait', commit = f.nextCommit();
    f.responses.set(profilePath(alice), wire(name));
    await f.profiles.learned(alice, peerKey.toString('base64'));
    await within(commit, 'portrait resolved');
    let retain = false;
    const ui = await loadChatsUi(async (channel, payload) => {
      const answer = await f.call(channel, payload);
      if (retain && channel === 'profiles.view' && answer.state === 'ready') {
        retain = false; held.resolve(); await release.promise;
      }
      return answer;
    }, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    ui.activateButton(ui.row(name), 'Enter');
    const header = ui.by('conversation-avatar'), portrait = ui.by('details-avatar');
    await ui.until(() => profilePixels(header) && profilePixels(portrait), 'visible header and Details portraits painted');
    const old = [profilePixels(header), profilePixels(portrait)];
    await ui.idle();
    retain = true; ui.tick();
    await within(held.promise, 'authorized pixels held while workspace remains visible');
    f.protection.screenLocked(true);
    assert.equal(ui.document.hidden, false);
    // No push reaches the renderer: the next poll's ask over profiles.view answers protected while the reply is held.
    ui.tick();
    await ui.until(() => old.every((canvas) => canvas.width === 0 && canvas.height === 0), 'next poll withdraws the portraits');
    assert.equal(portrait.hidden, false);
    assert.ok(portrait.textContent);
    const allocated = ui.rgbaAllocations.length;
    release.resolve();
    await ui.idle();
    assert.equal(ui.rgbaAllocations.length, allocated);
    assert.equal(profilePixels(header), null);
    f.protection.screenLocked(false);
    ui.tick();
    await ui.until(() => profilePixels(header) && profilePixels(portrait), 'unlock repaints freshly authorized portraits');
  } finally { release.resolve(); await f.cleanup(); await m.cleanup(); }
});
const message = 'private message canary';
const keyText = peerKey.toString('base64');
const text = (timestamp, profileKey = keyText) => ({ v: 1, kind: 'text', timestamp, body: message, profileKey });
const profileCalls = (f) => f.requests.filter((call) => call.url.startsWith(relayOrigin));

test('authorized peer text learns the envelope sender key, reads the profile and updates the same list and header', async () => {
  const m = await messagesFixture();
  const f = profileFixture(m.h);
  try {
    const member = f.chats.members().find((chat) => chat.aci === alice);
    const ui = await loadChatsUi(f.call, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    const row = ui.row(member.row.title);
    assert.ok(row, 'phone fallback exists before the received profile');
    ui.activateButton(row, 'Enter');
    await ui.idle();
    const sender = m.device(alice);
    await m.pairWith(sender);
    f.responses.set(profilePath(alice), wire(peerName));
    const commit = f.nextCommit();
    await m.deliver([await m.frame(sender, text(m.h.clock.now))]);
    await within(commit, 'authorized peer profile committed');
    assert.deepEqual(profileCalls(f).map((call) => [call.method, call.path, call.body]), [['GET', profilePath(alice), undefined]]);
    assert.equal(f.profiles.name(alice), peerName);
    ui.tick();
    await ui.until(() => ui.row(peerName) === row && ui.by('conversation-name').textContent === peerName, 'same list row and selected header use peer profile');
    assert.equal(f.forks.length, 1);
    assert.notEqual(f.forks[0].pid, process.pid);
    const calls = f.requests.length;
    await m.deliver([await m.frame(sender, text(m.h.clock.now + 1, 'EREREQ=='))]);
    assert.equal(f.requests.length, calls);
    assert.ok((await m.transcript(member.row.title)).some((item) => item.text === message), 'malformed key left the message usable');
  } finally { await f.cleanup(); await m.cleanup(); }
});

test('primary phone and another linked device refresh only the own ACI with the linked key', async () => {
  const h = await pairedHarness({ others: 1 });
  const f = profileFixture(h);
  try {
    const other = h.live[1], accountKey = h.ctx.profileKey();
    await h.reads(other);
    const ownPath = profilePath(h.ctx.aci);
    f.relay.avatar = () => ({ bytes: profileCodec.sealAvatar(accountKey, jpeg) });
    const own = f.chats.members().find((chat) => chat.row.kind === 'noteToSelf');
    const ui = await loadChatsUi(f.call, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    // Note to Self is always labelled "Note to Self" (Desktop.dc.html:178), never the account's own name;
    // the own profile name is the rail tile's, and its picture shows on the row, header, details and rail.
    const self = 'Note to Self';
    assert.equal(own.row.title, self);
    ui.activateButton(ui.row(self), 'Enter');
    await ui.idle();
    const rail = ui.by('rail-profile');
    // Copied at the moment the wait is satisfied, so a later poll's repaint cannot swap the canvases under the asserts.
    let shown = [];
    const portraits = () => (shown = [ui.row(self)?.children[0], ui.by('conversation-avatar'), ui.by('details-avatar'), rail]
      .map((node) => { const bitmap = profilePixels(node)?.bitmap; return bitmap && Uint8Array.from(bitmap); }));
    const labelled = (name) => ui.row(self) && ui.row(name) === null && ui.by('conversation-name').textContent === self
      && rail.getAttribute('aria-label') === name;
    const sent = (timestamp) => ({ v: 1, kind: 'sentSync', timestamp, destinationAci: alice, content: text(timestamp) });
    f.responses.set(ownPath, wire(ownName, { key: accountKey }));
    const frame = (await h.phoneFrames([sent(h.clock.now)]))[0];
    await h.deliver([frame]);
    assert.equal(await within(f.ownRefreshes[0], 'primary own refresh'), 'updated');
    ui.tick();
    await ui.until(() => ui.by('details-about').textContent === 'Synthetic about'
      && labelled(ownName) && portraits().every((p) => p?.length === 16 * 16 * 4),
    'same window shows phone profile and color portrait');
    const color = shown[0];
    for (const pixels of shown) assert.deepEqual(pixels, color);
    const next = 'Updated from linked device';
    const gray = jpegFixture({ gray: true });
    f.relay.avatar = () => ({ bytes: profileCodec.sealAvatar(accountKey, gray) });
    f.responses.set(ownPath, wire(next, { key: accountKey, about: 'Linked update', version: '2' }));
    // MSGR-11.204-DESKTOP nit 1: own-device texts refresh at most once per interval (monotonic), so the next one is past it.
    f.clock.now = 60_000;
    await h.phoneSends([sent(++h.clock.now)], { sender: other });
    assert.equal(await within(f.ownRefreshes[1], 'second linked-device refresh'), 'updated');
    ui.tick();
    await ui.until(() => labelled(next)
      && ui.by('details-about').textContent === 'Linked update' && portraits().every((p) => p?.length === 8 * 8 * 4),
    'same window shows linked-device profile and replacement portrait');
    const replacement = shown[0];
    for (const pixels of shown) assert.deepEqual(pixels, replacement);
    assert.notDeepEqual(replacement.subarray(0, 4), color.subarray(0, 4));
    await h.deliver([frame]);
    await h.phoneSends([sent(++h.clock.now)], { sourceAci: alice });
    await h.phoneSends([sent(++h.clock.now)], { sourceDeviceId: h.ctx.deviceId });
    await h.phoneSends([sent(++h.clock.now)], { sourceDeviceId: other.deviceId + 1 });
    await h.phoneSends([{ v: 1, kind: 'privacySync', timestamp: ++h.clock.now,
      readReceipts: false, typingIndicators: false, linkPreviews: false, defaultTimerSeconds: 0 }]);
    assert.equal(f.ownRefreshes.length, 2);
    assert.deepEqual(profileCalls(f).map((call) => call.path), [ownPath, ownPath]);
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('corrupt name versions, truncation and tag changes preserve the previous display and revision', async () => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  try {
    const path = profilePath(h.ctx.aci), key = h.ctx.profileKey();
    f.responses.set(path, wire(ownName, { key, avatar: false }));
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    const revision = f.profiles.revision();
    for (const corrupt of [(bytes) => { bytes[0]++; return bytes; }, (bytes) => bytes.subarray(0, -1), (bytes) => { bytes[bytes.length - 1] ^= 1; return bytes; }]) {
      const bad = wire('Uncommitted name', { key, avatar: false, version: 'v2' });
      bad.nameCiphertext = corrupt(Buffer.from(bad.nameCiphertext, 'base64')).toString('base64');
      f.responses.set(path, bad);
      assert.equal(await f.profiles.refreshOwn(), 'decrypt');
      assert.equal(f.profiles.revision(), revision);
      assert.equal(f.profiles.name(h.ctx.aci), ownName);
    }
    assert.equal(f.decodeCalls(), 0);
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('signed avatar transport, AEAD and isolated JPEG failures preserve the last display and leave the version retryable', async (t) => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  const key = h.ctx.profileKey(), path = profilePath(h.ctx.aci);
  try {
    f.responses.set(path, wire(ownName, { key, avatar: false }));
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    const before = f.profiles.revision();
    f.responses.set(path, wire('Next name', { key, version: 'next' }));
    const deadline = new AbortController(), requested = deferred(), lateReply = deferred();
    const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    f.relay.avatar = () => { requested.resolve(); return lateReply.promise; };
    const timed = f.profiles.refreshOwn();
    try {
      await within(requested.promise, 'signed GET pending at the overall deadline');
      deadline.abort();
      assert.equal(await within(timed, 'signed GET cancelled at its deadline'), 'transport');
      assert.equal(f.profiles.name(h.ctx.aci), ownName);
      assert.equal(f.profiles.revision(), before);
      assert.equal(f.decodeCalls(), 0);
    } finally { timeout.mock.restore(); lateReply.resolve({ bytes: Buffer.alloc(0) }); }
    const sealed = profileCodec.sealAvatar(key, jpeg), badTag = Buffer.from(sealed);
    badTag[badTag.length - 1] ^= 1;
    for (const [answer, outcome, decodes] of [
      [{ status: 403, bytes: sealed }, 'transport', 0],
      [{ disconnect: true, bytes: sealed }, 'transport', 0],
      [{ bytes: Buffer.alloc(1_048_577) }, 'transport', 0],
      [{ timeout: true }, 'transport', 0],
      [{ bytes: badTag }, 'decrypt', 0],
      [{ bytes: profileCodec.sealAvatar(key, Buffer.from('authenticated but invalid JPEG')) }, 'decode', 1],
    ]) {
      f.relay.avatar = () => answer;
      assert.equal(await f.profiles.refreshOwn(), outcome);
      assert.equal(f.profiles.name(h.ctx.aci), ownName);
      assert.equal(f.profiles.revision(), before);
      assert.equal(f.decodeCalls(), decodes);
    }
    f.relay.avatar = () => ({ bytes: sealed });
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    const count = f.requests.filter((r) => r.url === avatarUrl).length;
    assert.equal(await f.profiles.refreshOwn(), 'unchanged');
    assert.equal(f.requests.filter((r) => r.url === avatarUrl).length, count);
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('an isolated worker exit or malformed reply produces no profile display', async () => {
  for (const worker of ['exit', 'malformed']) {
    const h = await pairedHarness(), f = profileFixture(h, { worker });
    try {
      const key = h.ctx.profileKey(), path = profilePath(h.ctx.aci);
      f.responses.set(path, wire(ownName, { key, avatar: false }));
      assert.equal(await f.profiles.refreshOwn(), 'updated');
      f.responses.set(path, wire('Uncommitted name', { key, version: 'bad worker' }));
      f.relay.avatar = () => ({ bytes: profileCodec.sealAvatar(key, jpeg) });
      assert.equal(await within(f.profiles.refreshOwn(), `profile worker ${worker} result`), 'decode');
      assert.equal(f.decodeCalls(), 1);
      assert.equal(f.profiles.display(h.ctx.aci).name, ownName);
      assert.equal(f.profiles.display(h.ctx.aci).avatar, null);
    } finally { await f.cleanup(); await h.cleanup(); }
  }
});

test('launch, completed newer snapshot and monotonic reconnect refresh keyed contacts without replacing learned keys', async () => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  try {
    const applied = readApplied(h.store());
    const state = { v: 1, contacts: applied.contacts.map((c) => c.aci === alice ? { ...c, profileKey: keyText } : c),
      conversations: applied.conversations, groups: applied.groups, settings: applied.settings };
    const newer = async (timestamp) => h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp, size: 256 }));
    const path = profilePath(alice), calls = () => profileCalls(f).filter((call) => call.path === path).length;
    f.responses.set(path, wire(peerName, { avatar: false }));
    const frames = await newer(applied.applied.timestamp + 1);
    assert.ok(frames.length > 1);
    await h.deliver(frames.slice(0, 1));
    assert.equal(f.sweeps.length, 0);
    await h.deliver(frames.slice(1));
    await within(f.sweeps[0], 'completed snapshot sweep');
    assert.equal(calls(), 1);
    await h.deliver(frames);
    await h.deliver(await newer(applied.applied.timestamp));
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from('invalid snapshot'), { timestamp: applied.applied.timestamp + 2 })));
    h.faults.put = (namespace, id) => namespace === 'profile' && id === 'linked-state';
    await h.deliver(await newer(applied.applied.timestamp + 3));
    h.faults.put = null;
    assert.equal(f.sweeps.length, 1);
    await f.profiles.refreshKnown('launch');
    assert.equal(calls(), 2);
    const replacement = Buffer.alloc(32, 0x57);
    const commit = f.nextCommit();
    f.responses.set(path, wire('Learned key', { avatar: false, key: replacement, version: 'opaque' }));
    await f.profiles.learned(alice, replacement.toString('base64'));
    await within(commit, 'learned key committed over snapshot key');
    await h.reconnect();
    await within(f.sweeps.at(-1), 'authenticated reconnect sweep');
    const after = calls();
    f.clock.now = 59_999;
    await h.reconnect();
    await within(f.sweeps.at(-1), 'throttled reconnect sweep');
    assert.equal(calls(), after);
    f.clock.now = 60_000;
    await h.reconnect();
    await within(f.sweeps.at(-1), '60-second reconnect sweep');
    assert.equal(calls(), after + 1);
    assert.equal(f.profiles.name(alice), 'Learned key');
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('a new received key wins over an active passive result and joins waiting refreshes', async () => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  try {
    const path = profilePath(alice), initial = f.nextCommit();
    f.responses.set(path, wire(peerName, { avatar: false }));
    await f.profiles.learned(alice, keyText);
    await within(initial, 'initial version');
    await f.profiles.refreshKnown('launch');
    const hit = deferred(), reply = deferred();
    f.responses.set(path, () => { hit.resolve(); return reply.promise; });
    // MSGR-11.204-DESKTOP nit 7: a snapshot sweep skips a contact settled within the interval, so this one is past it.
    f.clock.now = 60_000;
    const pass = f.profiles.refreshKnown('snapshot');
    await within(hit.promise, 'passive GET in flight');
    const newerKey = Buffer.alloc(32, 0x72), committed = f.nextCommit();
    await f.profiles.learned(alice, newerKey.toString('base64'));
    f.responses.set(path, wire('Concurrent winner', { key: newerKey, avatar: false, version: 'winner' }));
    reply.resolve({ bytes: Buffer.from(JSON.stringify(wire('Stale reply', { avatar: false, version: 'old' }))) });
    await within(pass, 'coalesced work finished');
    await within(committed, 'concurrent key winner committed');
    assert.equal(f.profiles.name(alice), 'Concurrent winner');
    assert.equal(f.commits.length, 2);
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('a repeated received key already resolved asks the relay nothing; a new key or a failed first resolve still does', async () => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  try {
    const path = profilePath(alice), gets = () => profileCalls(f).filter((call) => call.path === path).length;
    // refreshOwn's urgent job queues behind any urgent job learned() enqueued, so awaiting it drains that job first.
    const drained = () => within(f.profiles.refreshOwn(), 'queued profile jobs drained');
    f.responses.set(path, () => ({ status: 500, bytes: Buffer.from('{}') }));
    await f.profiles.learned(alice, keyText);
    await drained();
    assert.equal(gets(), 1);
    f.responses.set(path, wire(peerName, { avatar: false }));
    const first = f.nextCommit();
    await f.profiles.learned(alice, keyText);
    await within(first, 'failed first resolve retried by the next message');
    await drained();
    assert.equal(gets(), 2);
    for (let i = 0; i < 3; i++) await f.profiles.learned(alice, keyText);
    await drained();
    assert.equal(gets(), 2, 'a repeated, already resolved key issues no GET');
    const newerKey = Buffer.alloc(32, 0x73), changed = f.nextCommit();
    f.responses.set(path, wire('Rotated key', { key: newerKey, avatar: false, version: 'rotated' }));
    await f.profiles.learned(alice, newerKey.toString('base64'));
    await within(changed, 'new key resolved');
    await drained();
    assert.equal(gets(), 3);
    assert.equal(f.profiles.name(alice), 'Rotated key');
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('only bodyless origin-authenticated GET and credential-free signed GET leave main; logs, diagnostics and sealed storage exclude profile canaries', async (t) => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  const logs = [], diagnostics = [], proc = new EventEmitter();
  const capture = (chunk) => { logs.push(Buffer.from(chunk)); return true; };
  const stdout = t.mock.method(process.stdout, 'write', capture), stderr = t.mock.method(process.stderr, 'write', capture);
  const early = guardProcessEarly({ proc, sink: (line) => logs.push(Buffer.from(line)), exit: assert.fail });
  startPrivateDiagnostics({ early, consent: { optIn: true }, extra: {}, available: true, save: assert.fail,
    sink: (line) => logs.push(Buffer.from(line)), appendCrash: (line) => diagnostics.push(Buffer.from(line)), exit: assert.fail });
  try {
    const key = h.ctx.profileKey(), auth = h.ctx.deviceAuth(), path = profilePath(h.ctx.aci);
    f.responses.set(path, wire(ownName, { key }));
    f.relay.avatar = () => ({ bytes: profileCodec.sealAvatar(key, jpeg) });
    assert.equal(await f.profiles.refreshOwn(), 'updated');
    assert.deepEqual(f.requests.map(({ method, path, body }) => [method, path, body]), [['GET', path, undefined], ['GET', '/avatar', undefined]]);
    assert.deepEqual(f.requests[0].headers, { authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`, accept: 'application/json' });
    assert.deepEqual(f.requests[1].headers, {});
    const { dir, secret } = h.linked.s;
    assert.ok(dir && secret, 'file-store fixture exposes the directory and OS secret-store adapter');
    const canaries = [ownName, 'Synthetic about', key.toString('base64'), key, jpeg, jpeg.toString('base64'), auth.password, avatarUrl, message];
    const mailboxCalls = h.requests.length;
    assert.deepEqual(await scanForSecrets(dir, canaries), []);
    const reopened = await openDeviceStore(dir, secret.store);
    assert.equal(reopened.ok, true);
    try {
      const recordId = `profile/${h.ctx.aci}`;
      assert.equal(reopened.store.get('inbox', recordId).name, ownName);
    } finally { reopened.store.close(); }
    assert.equal(f.profiles.name(h.ctx.aci), ownName);
    assert.equal(f.profiles.name(h.ctx.aci), ownName);
    f.responses.set(path, () => { throw new Error(canaries.filter((item) => typeof item === 'string').join(' ')); });
    assert.equal(await f.profiles.refreshOwn(), 'transport');
    assert.equal(f.profiles.name(h.ctx.aci), ownName);
    // The installed production redactors must also drop unexpected error details if a fault reaches process diagnostics.
    proc.emit('unhandledRejection', new Error(canaries.filter((item) => typeof item === 'string').join(' ')));
    assert.equal(diagnostics.length, 1);
    const recordId = `profile/${h.ctx.aci}`;
    await h.store().put('inbox', recordId, { format: 'msgr-profile/1', invalid: true });
    assert.equal(await f.profiles.refreshOwn(), 'unavailable');
    assert.equal(f.profiles.display(h.ctx.aci), null);
    assert.equal(f.profiles.name(h.ctx.aci), undefined);
    assert.equal(h.requests.length, mailboxCalls, 'profile work produces no additional delivery or analytics calls');
    assert.deepEqual(f.requests.map(({ url, method, body }) => [url, method, body]),
      [[relayOrigin + path, 'GET', undefined], [avatarUrl, 'GET', undefined], [relayOrigin + path, 'GET', undefined]]);
    await f.profiles.stop();
    h.store().close();
    await wipeDeviceState(dir, null);
    const clean = await openDeviceStore(dir, secret.store);
    assert.equal(clean.ok, true);
    try { assert.equal(clean.store.get('inbox', recordId), undefined); } finally { clean.store.close(); }
    for (const [sink, entries] of [['log', logs], ['diagnostics', diagnostics]]) {
      const bytes = Buffer.concat(entries);
      assert.ok(bytes.length > 0, `${sink} capture is wired`);
      for (const canary of canaries) assert.equal(bytes.includes(canary), false, `${sink} contains profile plaintext`);
    }
  } finally { stdout.mock.restore(); stderr.mock.restore(); await f.cleanup(); await h.cleanup(); }
});

test('stop aborts outstanding signed GET and a released response cannot write after stop', async (t) => {
  const h = await pairedHarness();
  const f = profileFixture(h);
  try {
    const arrived = deferred(), reply = deferred(), key = h.ctx.profileKey();
    const deadline = new AbortController();
    const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    f.responses.set(profilePath(h.ctx.aci), wire(ownName, { key }));
    f.relay.avatar = () => { arrived.resolve(); return reply.promise; };
    const active = f.profiles.refreshOwn();
    await within(arrived.promise, 'signed GET reached transport');
    assert.equal(timeout.mock.callCount(), 1);
    await within(f.profiles.stop(), 'resolver stopped and drained');
    deadline.abort();
    reply.resolve({ bytes: profileCodec.sealAvatar(key, jpeg) });
    assert.equal(await active, 'stopped');
    assert.equal(await f.profiles.refreshOwn(), 'stopped');
    assert.equal(h.store().get('inbox', `profile/${h.ctx.aci}`), undefined);
    assert.equal(f.decodeCalls(), 0);
  } finally { await f.cleanup(); await h.cleanup(); }
});

test('stop drains a late decoder result without writing to the old or replacement store', async () => {
  const h = await pairedHarness(), entered = deferred(), result = deferred();
  const original = h.store();
  let store = original, replacement;
  const f = profileFixture({ ...h, store: () => store }, { prepare: () => { entered.resolve(); return result.promise; } });
  const decoded = { ok: true, format: 'jpeg', thumb: { width: 1, height: 1, rgba: Uint8Array.of(10, 20, 30, 255) } };
  try {
    const key = h.ctx.profileKey(), id = `profile/${h.ctx.aci}`;
    f.responses.set(profilePath(h.ctx.aci), wire(ownName, { key }));
    f.relay.avatar = () => ({ bytes: profileCodec.sealAvatar(key, jpeg) });
    const active = f.profiles.refreshOwn();
    await within(entered.promise, 'authenticated avatar reached decoder');
    const stopped = f.profiles.stop();
    const opened = await h.linked.s.reopen();
    assert.equal(opened.ok, true);
    store = replacement = opened.store;
    result.resolve(decoded);
    await within(stopped, 'stop drained the released decoder result');
    assert.equal(await active, 'stopped');
    assert.equal(original.get('inbox', id), undefined);
    assert.equal(replacement.get('inbox', id), undefined);
    assert.equal(f.commits.length, 0);
  } finally { result.resolve(decoded); replacement?.close(); await f.cleanup(); await h.cleanup(); }
});

test('a held authorized member reply cannot paint after that member leaves the active roster', async () => {
  const m = await messagesFixture(), h = m.h, f = profileFixture(h);
  const held = deferred(), release = deferred();
  try {
    const name = 'Removed member', commit = f.nextCommit();
    f.responses.set(profilePath(alice), wire(name));
    await f.profiles.learned(alice, peerKey.toString('base64'));
    await within(commit, 'member portrait saved');
    const state = readApplied(h.store());
    const withMember = { ...state, groups: state.groups.map((g) => g.groupId === groupId
      ? { ...g, members: [...g.members, { aci: alice, role: 'member' }] } : g) };
    await h.store().put(syncNamespace, linkedStateRecordId, withMember);
    let retain = true;
    const ui = await loadChatsUi(async (channel, payload) => {
      const answer = await f.call(channel, payload);
      if (retain && channel === 'profiles.view' && payload.index >= 0 && answer.name === name) {
        assert.equal(answer.state, 'ready');
        retain = false; held.resolve(); await release.promise;
      }
      return answer;
    }, { profiles: true });
    ui.by('sync').hidden = false;
    await ui.rendered(1);
    ui.activateButton(ui.row(f.chats.members().find((item) => item.groupId === groupId).row.title), 'Enter');
    await within(held.promise, 'active member pixels held after main authorization');
    await h.store().put(syncNamespace, linkedStateRecordId, state);
    // The next poll's ask sees profiles.view's revision moved with the snapshot and drops the held roster.
    ui.tick();
    const roster = ui.by('details-members');
    await ui.until(() => roster.children.length > 0 && !profileMember(ui, name) && profilePixels(ui.row(name)?.children[0]), 'replacement roster and current list rendered');
    const allocated = ui.rgbaAllocations.length;
    release.resolve();
    await ui.idle();
    assert.equal(profileMember(ui, name), undefined);
    assert.equal(ui.rgbaAllocations.length, allocated);
  } finally { release.resolve(); await f.cleanup(); await m.cleanup(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { profileCodec } from '../dist/main/profile-codec.js';
import { profileRoutes } from '../dist/main/profile-ports.js';
import { createProfiles, profileCacheId, profileNameFromCache } from '../dist/main/profiles.js';
import { linkedStateRecordId, readApplied } from '../dist/main/sync.js';
import { alice, bob, groupId } from './fixtures/messages/harness.mjs';
import { messageFrame } from './fixtures/messages/peers.mjs';
import { profilesFixture, profileKey, profileName, profileAbout, deferred } from './fixtures/profiles/harness.mjs';
import { canonical } from './fixtures/account-sync/phone.mjs';
import { within } from './fixtures/unlink/harness.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { chunkSnapshot, signalDevice } from './fixtures/sync/phone.mjs';

// Count production snapshot traversal, rather than elapsed time, over the REAL encrypted store. Accessors are added
// only to the returned clone; persisted bytes and the closed snapshot validator are unchanged.
function observeProfileSnapshot(native, revisioned = true) {
  const counts = { snapshots: 0, contacts: 0 };
  const store = { get: (ns, id) => {
    const value = native.get(ns, id);
    if (ns === 'profile' && id === linkedStateRecordId && value) {
      counts.snapshots++;
      for (const contact of value.contacts) {
        const aci = contact.aci;
        Object.defineProperty(contact, 'aci', { enumerable: true, get: () => { counts.contacts++; return aci; } });
      }
    }
    return value;
  }, put: (ns, id, value) => native.put(ns, id, value),
  ...(revisioned ? { revision: (ns, id) => native.revision(ns, id) } : {}) };
  return { store, counts };
}
async function applyProfileContacts(a, contacts) {
  const state = readApplied(a.h.store()), snapshot = { v: 1, contacts, groups: state.groups, conversations: state.conversations, settings: state.settings };
  await a.h.deliver(await a.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot)), { timestamp: state.applied.timestamp + 1 })));
  assert.equal(readApplied(a.h.store()).applied.timestamp, state.applied.timestamp + 1, 'phone snapshot committed');
}
const profileContact = (index, keyed = true) => ({ aci: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, numberHashes: [],
  ...(keyed ? { profileKey: profileKey.toString('base64') } : {}) });

for (const revisioned of [true, false]) test(`refreshKnown is linear for uncached synced contacts (${revisioned ? 'revisioned' : 'unrevisioned'} store) and bounds GET concurrency`, async () => {
  const a = await profilesFixture({ others: 0 }), receipt = deferred(), release = deferred();
  let service;
  try {
    const contacts = [...readApplied(a.h.store()).contacts.map((c) => ({ ...c, profileKey: profileKey.toString('base64') })),
      ...Array.from({ length: 256 }, (_, i) => profileContact(i, i < 4 || i % 2 === 0))];
    await applyProfileContacts(a, contacts);
    const record = a.install();
    for (const c of contacts) if (c.profileKey) a.records.set(c.aci, record);
    const ownKey = a.h.context().profileKey(); a.install(a.h.ctx.aci, { key: ownKey }); ownKey.fill(0);
    const { store, counts } = observeProfileSnapshot(a.h.store(), revisioned);
    let active = 0, peak = 0;
    const started = [];
    service = createProfiles({ store: () => store, context: a.h.context, objects: { get: async () => assert.fail('no avatar') }, media: a.worker.decoder,
      routes: profileRoutes(async (...args) => {
        const aci = args[1].slice('/v1/profile/'.length);
        if (aci === a.h.ctx.aci) return a.h.http(...args);
        started.push(aci); active++; peak = Math.max(peak, active);
        if (active === 4) receipt.resolve();
        try { await release.promise; return await a.h.http(...args); } finally { active--; }
      }) });
    const sweep = service.refreshKnown();
    await within(receipt.promise, 'four contact profile GETs received', 60000);
    assert.equal(active, 4); assert.equal(started.length, 4, 'later batches wait for this batch to finish');
    await store.put('profile', 'unrelated-profile-refresh', { value: true });
    release.resolve(); await within(sweep, 'large known-profile sweep completed', 60000);
    assert.equal(peak, 4);
    assert.deepEqual([...started].sort(), contacts.filter((c) => c.profileKey).map((c) => c.aci).sort(), 'exactly the keyed contacts refresh once');
    assert.equal(counts.snapshots, 1, 'one full snapshot read/validation, including after unrelated profile writes');
    assert.ok(counts.contacts <= contacts.length * 3, `contact visits stay linear: ${counts.contacts}`);
    for (const c of contacts) assert.equal(service.name(c.aci), c.profileKey ? profileName : null);
  } finally { release.resolve(); service?.stop(); await within(service?.settled(), 'linear refresh work stopped', 60000); await a.cleanup(); }
});

test('refreshKnown reindexes a committed snapshot between batches and prefers a key learned during the sweep', async () => {
  const a = await profilesFixture({ others: 0 }), receipt = deferred(), release = deferred();
  let service;
  try {
    const contacts = [...readApplied(a.h.store()).contacts.map((c) => ({ ...c, profileKey: profileKey.toString('base64') })),
      ...Array.from({ length: 12 }, (_, i) => profileContact(i))];
    await applyProfileContacts(a, contacts);
    const record = a.install(); for (const c of contacts) a.records.set(c.aci, record);
    const { store, counts } = observeProfileSnapshot(a.h.store());
    let started = 0;
    service = createProfiles({ store: () => store, context: a.h.context, objects: { get: async () => assert.fail('no avatar') }, media: a.worker.decoder,
      routes: profileRoutes(async (...args) => {
        if (args[1] !== `/v1/profile/${a.h.ctx.aci}` && ++started <= 4) {
          if (started === 4) receipt.resolve();
          await release.promise;
        }
        return a.h.http(...args);
      }) });
    const sweep = service.refreshKnown(); await within(receipt.promise, 'first refresh batch received', 60000);
    const changed = contacts.at(-1), learned = contacts.at(-2), nextKey = Buffer.alloc(32, 0x66), learnedKey = Buffer.alloc(32, 0x77);
    changed.profileKey = nextKey.toString('base64');
    a.install(changed.aci, { key: nextKey, name: 'New synced key' });
    a.install(learned.aci, { key: learnedKey, name: 'New learned key' });
    await applyProfileContacts(a, contacts);
    assert.equal(await within(a.service.learn(learned.aci, learnedKey.toString('base64')), 'new contact key learned', 60000), 'updated');
    release.resolve(); await within(sweep, 'updated-key refresh sweep completed', 60000);
    assert.equal(counts.snapshots, 2, 'one validation for each committed snapshot revision');
    assert.equal(service.name(changed.aci), 'New synced key'); assert.equal(service.name(learned.aci), 'New learned key');
    assert.equal(store.get('inbox', profileCacheId(changed.aci)).key, nextKey.toString('base64'));
    assert.equal(store.get('inbox', profileCacheId(learned.aci)).key, learnedKey.toString('base64'));
  } finally { release.resolve(); service?.stop(); await within(service?.settled(), 'updated-key refresh work stopped', 60000); await a.cleanup(); }
});

test('presentation reuses validated profile/JPEG and fallback data until its record revision changes', async () => {
  const a = await profilesFixture();
  let service;
  try {
    a.install(alice, { avatar: a.jpeg() }); await a.incoming();
    const native = a.h.store(), reads = new Map();
    let refuseRead = false;
    const store = { get: (ns, id) => {
      const key = `${ns}/${id}`; reads.set(key, (reads.get(key) ?? 0) + 1);
      if (refuseRead) { refuseRead = false; throw new Error('synthetic store read refusal'); }
      return native.get(ns, id);
    },
      put: (ns, id, value) => native.put(ns, id, value), revision: (ns, id) => native.revision(ns, id) };
    service = createProfiles({ store: () => store, context: a.h.context, media: a.worker.decoder,
      routes: { get: async () => assert.fail('presentation must not fetch') }, objects: { get: async () => assert.fail('presentation must not download') } });
    const cache = `inbox/${profileCacheId(alice)}`, linked = `profile/${linkedStateRecordId}`;
    assert.equal(profileNameFromCache(store, alice), profileName);
    const first = service.person(alice);
    service.person(bob); // Cache a missing record as well as a present one.
    const before = new Map(reads);
    for (let poll = 0; poll < 20; poll++) {
      assert.equal(service.name(alice), profileName);
      assert.equal(profileNameFromCache(store, alice), profileName);
      assert.deepEqual(service.person(alice), first);
      service.person(bob);
    }
    assert.deepEqual(reads, before, 'unchanged native reads neither clone/validate avatars nor reparse fallback snapshots');
    assert.equal(reads.get(cache), 1);
    await store.put('inbox', 'unrelated-profile-test', {});
    assert.deepEqual(service.person(alice), first); assert.deepEqual(reads, before, 'an unrelated inbox record does not invalidate presentation data');
    const state = readApplied(native), contact = state.contacts.find((c) => c.aci === alice);
    contact.username = 'changed.42';
    await store.put('profile', linkedStateRecordId, state);
    service.person(alice);
    assert.ok(reads.get(linked) > before.get(linked), 'a committed snapshot rebuilds fallback indexes');
    assert.equal(reads.get(cache), 1, 'a fallback change does not revalidate avatar data');
    const good = native.get('inbox', profileCacheId(alice));
    await store.put('inbox', profileCacheId(alice), { ...good, name: 'Changed cached name' });
    refuseRead = true; assert.equal(service.name(alice), null);
    assert.equal(service.name(alice), 'Changed cached name', 'a transient read failure retries at the same record revision');
    assert.equal(reads.get(cache), 3);
    await store.put('inbox', profileCacheId(alice), { ...good, avatar: 'malformed' });
    assert.equal(service.name(alice), null);
    assert.equal(service.person(alice).name, 'changed.42', 'corrupt cache fails closed to the available synced name');
    const refused = reads.get(cache);
    assert.equal(service.name(alice), null); assert.equal(reads.get(cache), refused, 'an unchanged refusal is bounded too');
    await store.put('inbox', profileCacheId(alice), good);
    assert.equal(service.name(alice), profileName, 'a repaired record revision can recover');
  } finally { service?.stop(); await service?.settled(); await a.cleanup(); }
});

test('receive-retains-valid-key: authenticated encrypted contact text fetches its exact profile GET and updates native rows', async () => {
  const a = await profilesFixture();
  try {
    const before = a.h.chats.members().find((m) => m.aci === alice).row.ref;
    a.install(); await a.incoming();
    assert.deepEqual(a.gets, [{ method: 'GET', path: `/v1/profile/${alice}`, body: null }]);
    assert.equal(a.h.chats.rows().find((r) => r.ref === before).title, profileName);
    assert.equal((await a.call('profiles.details', { ref: before })).about, profileAbout);
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)).key, profileKey.toString('base64'));
    assert.ok((await a.f.transcript(profileName)).some((m) => m.text === 'Controlled profile message'));
  } finally { await a.cleanup(); }
});
test('malformed-key-keeps-text: absent/null/mistyped/noncanonical/wrong-length optional keys never start a lookup', async () => {
  const a = await profilesFixture();
  try {
    a.install();
    for (const value of [undefined, null, 1, true, {}, 'x', profileKey.toString('base64').replace(/=$/, ''), Buffer.alloc(31).toString('base64')]) {
      await a.incoming({ profileKey: value, body: `kept ${a.h.clock.now}` });
    }
    assert.equal(a.gets.length, 0);
    const rows = await a.f.transcript('Alice Liddell'); assert.equal(rows.filter((r) => r.text.startsWith('kept ')).length, 8);
  } finally { await a.cleanup(); }
});
test('unauthorized-source-does-not-fetch: unknown sender is refused before native decryption', async () => {
  const a = await profilesFixture();
  try {
    a.install(); const device = a.f.device(alice); await a.f.pairWith(device);
    const doc = { v: 1, kind: 'text', timestamp: a.h.clock.now++, body: 'Unauthorized text', profileKey: profileKey.toString('base64') };
    const before = a.f.messages.refusals();
    await a.f.deliver([await a.f.frame(device, doc, { sourceAci: '99999999-9999-4999-8999-999999999999' })]);
    assert.deepEqual(a.f.messages.refusals(), { ...before, 'unknown-sender': before['unknown-sender'] + 1 });
    assert.deepEqual(a.f.decrypts, [], 'authorization refuses the envelope before calling libsignal');
    assert.deepEqual(a.gets, []); assert.equal(a.service.name(alice), null);
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)), undefined, 'no key or profile cached');
    assert.deepEqual(await a.f.transcript('Alice Liddell'), [], 'refused text is not recorded');
    await a.incoming();
    assert.deepEqual(a.gets, [{ method: 'GET', path: `/v1/profile/${alice}`, body: null }]);
    assert.equal(a.service.name(alice), profileName, 'accepted sender positive control');
  } finally { await a.cleanup(); }
});
test('typing-tagged-text-does-not-fetch: authenticated text is refused as unsupported under a typing tag', async () => {
  const a = await profilesFixture();
  try {
    a.install(); const device = a.f.device(alice); await a.f.pairWith(device);
    const doc = { v: 1, kind: 'text', timestamp: a.h.clock.now++, body: 'Typing-tagged text', profileKey: profileKey.toString('base64') };
    const before = a.f.messages.refusals();
    await a.f.deliver([await a.f.frame(device, doc, { type: 'typing' })]);
    assert.deepEqual(a.f.decrypts, [{ aci: alice, d: device.deviceId }], 'real native open was attempted');
    assert.deepEqual(a.f.messages.refusals(), { ...before, unsupported: before.unsupported + 1 }, 'native open succeeds; the content/tag policy refuses it');
    assert.deepEqual(a.gets, []); assert.equal(a.service.name(alice), null);
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)), undefined, 'no key or profile cached');
    assert.deepEqual(await a.f.transcript('Alice Liddell'), [], 'typing-tagged text is not recorded');
    await a.incoming();
    assert.deepEqual(a.gets, [{ method: 'GET', path: `/v1/profile/${alice}`, body: null }]);
    assert.equal(a.service.name(alice), profileName, 'ordinary text positive control');
  } finally { await a.cleanup(); }
});
test('failed-signal-authentication-does-not-fetch: a SignalMessage MAC mutation is natively refused as decrypt', async () => {
  const a = await profilesFixture();
  try {
    a.install(); const device = a.f.device(alice);
    // Start the session from the desktop, then have the peer authenticate that message. Its reply is a
    // SignalMessage: the final eight bytes are its MAC, unlike the outer PreKeySignalMessage framing.
    await a.f.call('messages.send', { ref: await a.f.ref('Alice Liddell'), text: 'Controlled session setup', quoteRef: '' });
    await a.f.settled('authentication fixture session setup sent');
    const setup = await within(a.f.reads(device), 'counterpart authenticated session setup', 60000);
    assert.equal(setup.length, 1); assert.equal(JSON.parse(setup[0].text).body, 'Controlled session setup');
    const doc = { v: 1, kind: 'text', timestamp: a.h.clock.now++, body: 'Authenticated positive control', profileKey: profileKey.toString('base64') };
    const frame = JSON.parse(await a.f.frame(device, doc));
    assert.equal(frame.type, 'ciphertext', 'mutate a SignalMessage MAC, not a prekey wrapper');
    const bad = Buffer.from(frame.content, 'base64'); bad[bad.length - 1] ^= 1;
    const content = bad.toString('base64');
    assert.deepEqual(await within(a.f.peerLayer().open(alice, device.deviceId, content), 'native MAC authentication refusal', 60000),
      { ok: false, reason: 'decrypt' }, 'the production native adapter refuses the mutated bytes');
    const before = a.f.messages.refusals(), transcript = (await a.f.transcript('Alice Liddell')).map((r) => r.text);
    // Separate guids let the unmodified frame prove authenticity afterward without replay suppression.
    await a.f.deliver([messageFrame({ ...frame, guid: undefined, content })]);
    assert.deepEqual(a.f.decrypts, [{ aci: alice, d: device.deviceId }], 'production receive calls the native decryptor');
    assert.deepEqual(a.f.messages.refusals(), { ...before, decrypt: before.decrypt + 1 }, 'receive retains the native decrypt refusal');
    assert.deepEqual(a.gets, []); assert.equal(a.service.name(alice), null);
    assert.equal(a.h.store().get('inbox', profileCacheId(alice)), undefined, 'no key or profile cached');
    assert.deepEqual((await a.f.transcript('Alice Liddell')).map((r) => r.text), transcript, 'failed authentication records no text');
    await a.f.deliver([JSON.stringify(frame)]);
    assert.deepEqual(a.gets, [{ method: 'GET', path: `/v1/profile/${alice}`, body: null }]);
    assert.equal(a.service.name(alice), profileName, 'the exact unmodified ciphertext authenticates and learns the key');
    assert.deepEqual((await a.f.transcript(profileName)).map((r) => r.text).filter((text) => text === doc.body), [doc.body]);
  } finally { await a.cleanup(); }
});
test('corrupt-field-preserves-previous-name: version/truncation/tag/wrong-key/base64 failures never partially replace cached fields', async () => {
  const a = await profilesFixture();
  try {
    a.install(); await a.incoming(); const good = { ...a.records.get(alice) };
    const ui = await loadChatsUi(a.call, { profiles: true }); await ui.rendered(1); await ui.idle(); ui.row(profileName).click(); await ui.idle();
    const sealed = Buffer.from(good.nameCiphertext, 'base64'), version = Buffer.from(sealed), tag = Buffer.from(sealed);
    version[0] = 2; tag[tag.length - 1] ^= 1;
    const failures = [version.toString('base64'), sealed.subarray(0, 14).toString('base64'), tag.toString('base64'),
      profileCodec.sealName(Buffer.alloc(32, 9), 'Other'), 'not base64'];
    for (const nameCiphertext of failures) {
      const before = Object.values(a.service.outcomes()).reduce((n, v) => n + v, 0);
      a.records.set(alice, { ...good, nameCiphertext, aboutCiphertext: profileCodec.sealAbout(profileKey, 'Must not partially apply') });
      assert.ok(['decrypt', 'transport'].includes(await a.service.refresh(alice)));
      assert.equal(a.service.name(alice), profileName); assert.equal(a.service.person(alice).about, profileAbout);
      assert.equal(a.h.store().get('inbox', profileCacheId(alice)).name, profileName);
      ui.tick(); await ui.idle(); assert.equal(ui.by('conversation-name').textContent, profileName); assert.equal(ui.by('profile-name').textContent, profileName);
      assert.equal(Object.values(a.service.outcomes()).reduce((n, v) => n + v, 0), before + 1, 'one error per failed operation');
    }
    a.records.set(alice, good); assert.equal(await a.service.refresh(alice), 'updated');
  } finally { await a.cleanup(); }
});
test('changed-version-replaces-avatar; unchanged-version-avoids-object-download; avatar-removal-clears-pixels', async () => {
  const a = await profilesFixture();
  try {
    a.install(alice, { avatar: a.jpeg() }); await a.incoming();
    const before = a.service.person(alice); assert.match(before.pictureRef, /^[0-9a-f]{32}$/);
    assert.equal(a.network.requests.length, 1);
    a.records.get(alice).avatarUrl += '&fresh-signature=2';
    await a.service.refresh(alice); assert.equal(a.network.requests.length, 1); assert.equal(a.service.person(alice).pictureRef, before.pictureRef);
    a.install(alice, { avatar: a.jpeg(), version: 'opaque-version-B' }); await a.service.refresh(alice);
    assert.equal(a.network.requests.length, 2); assert.notEqual(a.service.person(alice).pictureRef, before.pictureRef);
    assert.equal(await a.service.picture(alice, before.pictureRef), null, 'obsolete references cannot reveal pixels');
    a.install(alice, { version: 'opaque-version-C' }); await a.service.refresh(alice);
    assert.equal(a.service.person(alice).pictureRef, '');
  } finally { await a.cleanup(); }
});
for (const [label, fault, decrypt] of [['transport-failure-before-open', 'http', false], ['authenticated-download-then-decrypt-failure', 'tamper', true]]) {
  test(`${label}: preserves the previous usable presentation and recovers`, async () => {
    let opens = 0;
    const codec = { ...profileCodec, openAvatar: (...args) => { opens++; return profileCodec.openAvatar(...args); } };
    const a = await profilesFixture({ codec });
    try {
      a.install(); await a.incoming(); a.install(alice, { avatar: a.jpeg(), version: 'new-avatar' });
      if (fault === 'tamper') { const object = a.network.objects.get(`/avatar/${alice}`); object[object.length - 1] ^= 1; } else a.network.faults.push(fault);
      assert.equal(await a.service.refresh(alice), decrypt ? 'decrypt' : 'transport');
      assert.equal(opens, decrypt ? 1 : 0); assert.equal(a.worker.children.length, 0);
      assert.equal(a.service.name(alice), profileName); assert.equal(a.network.requests.length, 1);
      a.install(alice, { avatar: a.jpeg(), version: 'recovered' }); assert.equal(await a.service.refresh(alice), 'updated');
      assert.notEqual(a.service.person(alice).pictureRef, '');
      assert.notEqual(a.worker.children[0].cp.pid, process.pid, 'actual isolated worker');
    } finally { await a.cleanup(); }
  });
}
for (const origin of ['phone', 'linked-device']) test(`${origin}-content-refreshes-own-profile using the linked account key, without a new wire kind`, async () => {
  const a = await profilesFixture();
  try {
    const key = a.h.context().profileKey(), own = a.h.ctx.aci;
    a.install(own, { key, name: 'Own first' }); await a.service.refreshOwn();
    const ref = a.h.chats.members().find((m) => m.row.kind === 'noteToSelf').row.ref;
    const ui = await loadChatsUi(a.call, { profiles: true }); await ui.rendered(1); await ui.idle();
    ui.rows.children.find((r) => r.dataset.ref === ref).click(); await ui.idle();
    a.install(own, { key, name: 'Own changed', about: 'Own about changed', version: 'own-new' });
    const sender = origin === 'phone' ? a.h.phone : a.h.live.find((d) => d.deviceId !== 1);
    assert.ok(sender, 'counterpart exists');
    if (origin !== 'phone') await a.h.reads(sender);
    const event = { v: 1, kind: 'sentSync', timestamp: a.h.clock.now++, destinationAci: alice,
      content: { v: 1, kind: 'text', timestamp: a.h.clock.now, body: 'Own encrypted content', profileKey: profileKey.toString('base64') } };
    await a.h.deliver(await a.h.frames([canonical(event)], { sender })); await a.service.settled();
    assert.equal(a.service.person(own).name, 'Own changed');
    assert.equal(a.h.chats.rows().find((r) => r.ref === ref).title, 'Own changed');
    assert.equal((await a.call('profiles.details', { ref })).about, 'Own about changed');
    ui.tick(); await ui.until(() => ui.by('conversation-name').textContent === 'Own changed' && ui.by('profile-name').textContent === 'Own changed'
      && ui.by('rail-profile').getAttribute('aria-label') === 'Own changed', 'own header, details and rail refreshed');
    assert.equal(a.gets.at(-1).path, `/v1/profile/${own}`);
    key.fill(0);
  } finally { await a.cleanup(); }
});
test('foreign-own-sync-does-not-refresh: foreign ACI/identity and same-device envelopes are refused before profile work', async () => {
  const a = await profilesFixture();
  try {
    const doc = canonical({ v: 1, kind: 'readSync', timestamp: a.h.clock.now, type: 'read', targetAuthorAci: alice, timestamps: [1] });
    await a.h.deliver(await a.h.frames([doc], { sourceAci: alice }));
    await a.h.deliver(await a.h.frames([doc], { sourceDeviceId: a.h.ctx.deviceId }));
    const foreign = signalDevice({ aci: a.h.ctx.aci, deviceId: 99, trustAll: true });
    await foreign.installFromUpload({ aci: a.h.ctx.aci, deviceId: a.h.ctx.deviceId }, await a.h.publishPrekeys(), a.h.ctx.registrationId);
    await a.h.deliver(await a.h.frames([doc], { sender: foreign }));
    assert.ok(a.h.sync.refusals().identity > 0, 'foreign own identity was authenticated and refused by the native trust rule');
    assert.equal(a.gets.length, 0);
  } finally { await a.cleanup(); }
});
test('the own-refresh guard gates only the refresh: a document handed over without another own device\'s envelope still reduces, with no profile GET', async () => {
  const a = await profilesFixture();
  try {
    const before = a.gets.length;
    // sync.ts authorizes before it decrypts; this hand-over carries no own-device source, so it must reduce but not refresh.
    await a.h.account.apply({}, encodeAccountDocument({ v: 1, kind: 'acceptSync', timestamp: a.h.clock.now + 1, peerAci: bob }));
    await a.service.settled();
    assert.ok(JSON.stringify(a.h.store().get('profile', 'account-state') ?? null).includes(`accept:${bob}`), 'the accept reduced into the account state');
    assert.equal(a.gets.length, before, 'no own-profile GET without another own device\'s content');
  } finally { await a.cleanup(); }
});
test('profile refresh never creates discovery matches or group members; pending-request listing is network-free', async () => {
  const a = await profilesFixture();
  try {
    const state = readApplied(a.h.store()), contacts = state.contacts, groups = state.groups;
    a.install(bob); const member = a.f.device(bob); await a.f.pairWith(member);
    await a.f.deliver([await a.f.frame(member, await member.distribution(groupId))]);
    await a.f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: member.deviceId, timestamp: a.h.clock.now,
      groupId, content: await member.groupSeal(groupId, { v: 1, kind: 'text', timestamp: a.h.clock.now, body: 'Controlled member content', profileKey: profileKey.toString('base64') }) })]);
    assert.equal(a.service.name(bob), profileName, 'an authenticated group member resolves without a direct chat');
    assert.deepEqual(readApplied(a.h.store()).contacts, contacts); assert.deepEqual(readApplied(a.h.store()).groups, groups);
    const count = a.gets.length; a.h.chats.contacts(); a.h.chats.pending(); a.h.chats.requests();
    assert.equal(a.gets.length, count);
    const group = a.h.chats.members().find((m) => m.row.kind === 'group'), details = await a.call('profiles.details', { ref: group.row.ref });
    const members = await Promise.all(Array.from({ length: details.members }, (_, index) => a.call('profiles.member', { ref: group.row.ref, index })));
    assert.ok(members.some((m) => m.name === profileName), 'member-only-profile-resolves');
  } finally { await a.cleanup(); }
});

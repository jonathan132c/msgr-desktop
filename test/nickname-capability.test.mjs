// MSGR-18.6-DESKTOP: the two nickname channels through the PRODUCTION dispatcher (security.ts dispatchCapability over
// nickname-boundary.ts and the real nicknames.ts service on the account-sync harness): only the exact request shapes pass, a
// malformed ref / group ref refuses whole, answers carry display strings and a closed state word only (no aci), and the
// two channels are listed together, by name, in the registry and the preload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { nicknameBoundary } from '../dist/main/nickname-boundary.js';
import { createNicknames } from '../dist/main/nicknames.js';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { linkedStateRecordId, syncNamespace } from '../dist/main/sync.js';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { alice } from './fixtures/account-sync/phone.mjs';
import { assertPreloadRun, assertRegistryRun } from './capability-pin.mjs';

const entrypoint = 'file:///app/dist/renderer/index.html';
const REF = 'a'.repeat(32);

test('MSGR-18.6 the registry declares exactly the two nickname shapes, listed together in the registry and the preload', async () => {
  assert.deepEqual(capabilities['nicknames.status'], { request: { ref: 'string' }, response: { schemaVersion: 'number', found: 'boolean', nickname: 'string', original: 'string', shown: 'string' } });
  assert.deepEqual(capabilities['nicknames.set'], { request: { ref: 'string', nickname: 'string' }, response: { schemaVersion: 'number', done: 'boolean', state: 'string' } });
  // MSGR-17.15-DESKTOP: this feature's own run, by name, in the registry and the preload (capabilities.test.mjs pins preload == registry once).
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  assertRegistryRun(capabilities, ['nicknames.status', 'nicknames.set']);
  assertPreloadRun(preload, ['nicknames.status', 'nicknames.set']);
  for (const channel of ['nicknames.status', 'nicknames.set']) {
    assert.ok(!Object.keys(capabilities[channel].response).some((f) => /aci|profile|pin|key/i.test(f)), `${channel}: no field names an aci, profile, pin or key`);
  }
});

test('MSGR-18.6 request bounds: a non-hex ref, an extra field, a missing field or an oversized nickname is refused before any handler runs', () => {
  for (const [channel, payload] of [['nicknames.status', { ref: 'x' }], ['nicknames.status', { ref: REF, extra: 1 }], ['nicknames.set', { ref: REF }],
    ['nicknames.set', { ref: REF.toUpperCase(), nickname: 'Mars' }], ['nicknames.set', { ref: REF, nickname: 'x'.repeat(1025) }], ['nicknames.set', { ref: REF, nickname: 7 }]]) {
    assert.deepEqual(validateCapabilityRequest(channel, payload), { ok: false, reason: 'malformed-request' }, JSON.stringify(payload));
  }
  assert.equal(validateCapabilityRequest('nicknames.set', { ref: REF, nickname: '' }).ok, true, "'' (remove) is a valid request");
});

test('MSGR-18.6 review nit: nicknames.status on the 3 s polls decodes the linked snapshot once per committed record, not once per call', async () => {
  const h = await pairedHarness();
  try {
    let decodes = 0, current = null, wrapped = null;
    // The same wrapper object for the same store, so a per-store memo can key on it; it counts only nicknames.ts's own reads.
    const port = () => {
      const s = h.store();
      if (s !== current) {
        current = s;
        wrapped = { get: (ns, id) => { if (ns === syncNamespace && id === linkedStateRecordId) decodes++; return s.get(ns, id); }, recordToken: (ns, id) => s.recordToken(ns, id) };
      }
      return wrapped;
    };
    const service = createNicknames({ store: port, linked: () => true, listedChat: (r) => h.chats.listedChat(r), profileName: () => undefined,
      emit: (change) => h.account.emit(change), now: () => h.clock.now });
    const ref = h.chats.members().find((m) => m.row.kind === 'direct' && m.aci === alice).row.ref;
    const first = service.status(ref);
    const once = decodes;
    for (let i = 0; i < 10; i++) assert.deepEqual(service.status(ref), first, 'the same answer');
    assert.equal(decodes, once, 'no further linked-snapshot read while its record is unchanged');
    assert.ok(once <= 1, 'one read for the first call');
  } finally { await h.cleanup(); }
});

test('MSGR-18.6 the real service through the dispatcher: status / set / remove by row ref, a group ref and an unknown ref refused or not found, no aci out', async () => {
  const h = await pairedHarness();
  try {
    const service = createNicknames({ store: () => h.store(), linked: () => true, listedChat: (r) => h.chats.listedChat(r), profileName: () => undefined,
      emit: (change) => h.account.emit(change), now: () => h.clock.now });
    const handlers = nicknameBoundary(() => service);
    const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const member = h.chats.members().find((m) => m.row.kind === 'direct' && m.aci === alice), ref = member.row.ref;
    const before = await call('nicknames.status', { ref });
    assert.deepEqual(before, { schemaVersion: 1, found: true, nickname: '', original: member.row.title, shown: member.row.title });
    assert.deepEqual(await call('nicknames.set', { ref, nickname: ' Mars ' }), { schemaVersion: 1, done: true, state: 'saved' });
    await service.settled(); await h.settled('saved');
    const after = await call('nicknames.status', { ref });
    assert.deepEqual(after, { schemaVersion: 1, found: true, nickname: 'Mars', original: member.row.title, shown: 'Mars' });
    assert.equal(h.chats.members().find((m) => m.aci === alice).row.title, 'Mars', 'the chat row reads the nickname (the shared resolver)');
    assert.deepEqual(await call('nicknames.set', { ref, nickname: 'x'.repeat(33) }), { schemaVersion: 1, done: false, state: 'refused' });
    assert.deepEqual(await call('nicknames.set', { ref, nickname: '' }), { schemaVersion: 1, done: true, state: 'removed' });
    await service.settled(); await h.settled('removed');
    assert.equal(h.chats.members().find((m) => m.aci === alice).row.title, member.row.title, 'removal restores the name');
    assert.deepEqual(await call('nicknames.status', { ref: REF }), { schemaVersion: 1, found: false, nickname: '', original: '', shown: '' }, 'an unlisted ref is not found');
    assert.deepEqual(await call('nicknames.set', { ref: REF, nickname: 'Mars' }), { schemaVersion: 1, done: false, state: 'unavailable' });
    const group = h.chats.members().find((m) => m.row.kind === 'group');
    if (group) await assert.rejects(call('nicknames.set', { ref: group.row.ref, nickname: 'Club' }), /capability refused/, 'a group refuses whole');
    for (const answer of [before, after]) assert.doesNotMatch(JSON.stringify(answer), new RegExp(alice), 'no aci crosses');
    await assert.rejects(dispatchCapability(handlers, { senderUrl: 'file:///elsewhere.html', entrypoint, channel: 'nicknames.status', payload: { ref } }), /capability refused/);
  } finally { await h.cleanup(); }
});

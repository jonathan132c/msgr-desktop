// MSGR-12.11-DESKTOP AC2: what account sync must NEVER carry, through the same production path as test/account-sync.test.mjs
// (fixtures/account-sync/harness.mjs): per-device appearance has no kind (refused whole, counted, nothing stored), a local-only
// conversation deletion has no way to become an account-wide delete, and no plaintext reaches the relay, the disk or a log.
// MSGR-16.5-DESKTOP: this computer's own appearance record (appearance.ts) is saved with nothing reaching the network edge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountStateRecordId } from '../dist/main/account-sync-reducers.js';
import { appearanceNamespace, appearanceRecordId, createAppearance } from '../dist/main/appearance.js';
import { decodeAccountDocument, encodeAccountDocument } from '../dist/main/account-sync-codec.js';
import { linkedStateRecordId } from '../dist/main/sync.js';
import { namespaces } from '../dist/main/device-store.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { alice, aliceConversation, canonical, events, folder, markers } from './fixtures/account-sync/phone.mjs';

const T = 1_800_000_200_000;
const appearance = { v: 1, kind: 'appearanceSync', timestamp: T, theme: 'dark', textSize: 'large', chatColor: 'ultramarine' };
const localDelete = { v: 1, kind: 'deleteConversation', timestamp: T, conversationId: aliceConversation, scope: 'local' };

test('MSGR-16.1 number privacy: foreign/self senders are refused BEFORE decrypt; off-schema and discovery payloads are refused whole', async () => {
  const h = await pairedHarness();
  try {
    const doc = { v: 1, kind: 'numberPrivacySync', timestamp: T, numberVisibility: 'nobody', findByNumber: 'nobody' };
    const opens = h.opens.length, sends = h.sends().length;
    await h.phoneSends([doc], { sourceAci: alice });
    await h.phoneSends([doc], { sourceDeviceId: h.ctx.deviceId });
    assert.equal(h.opens.length, opens, 'unauthorized documents never reach native decrypt');
    assert.equal(h.sync.refusals()['foreign-sender'], 2);
    for (const extra of [{ number: '+15555550100' }, { theme: 'dark' }, { aci: alice }, { findByNumber: 'myContacts' }]) {
      const invalid = { ...doc, ...extra };
      await h.phoneSends([invalid]);
      assert.equal(await h.account.emit(invalid), 'refused');
    }
    await h.settled('number privacy refusals');
    assert.equal(h.account.refusals().malformed, 4);
    assert.equal(h.store().get('profile', accountStateRecordId), undefined);
    assert.equal(h.sends().length, sends, 'no invalid payload is echoed or sent');
    await h.phoneSends([doc]);
    assert.equal(h.account.stats().extensions.numberPrivacySync, 1, 'positive control: the authorized valid document applies');
  } finally { await h.cleanup(); }
});

test('AC2 appearance: a per-device appearance document from the phone is refused whole and counted, and changes no stored state', async () => {
  const h = await pairedHarness();
  try {
    const applied = JSON.stringify(h.store().get('profile', linkedStateRecordId));
    await h.phoneSends([appearance, { v: 1, kind: 'sentSync', destinationAci: alice, timestamp: T, content: { v: 1, kind: 'appearance', timestamp: T, theme: 'dark' } }]);
    assert.deepEqual([h.account.refusals().unsupported, h.account.refusals().malformed], [1, 1], 'unknown kind = unsupported; an unknown sentSync content = malformed');
    assert.equal(h.store().get('profile', accountStateRecordId), undefined, 'no account state was written');
    assert.equal(JSON.stringify(h.store().get('profile', linkedStateRecordId)), applied, 'the synced rows and settings are untouched');
    assert.equal(decodeAccountDocument(Buffer.from(canonical({ ...events.privacySync(T), theme: 'dark' }))), null, 'appearance cannot ride along a privacy set');
  } finally { await h.cleanup(); }
});

test('AC2 appearance stays per-device: this computer can emit no appearance document, and a refused emit sends nothing', async () => {
  const h = await pairedHarness();
  try {
    const before = h.sends().length;
    assert.equal(await h.account.emit(appearance), 'refused');
    assert.equal(await h.account.emit({ ...events.privacySync(T), theme: 'dark' }), 'refused');
    assert.throws(() => encodeAccountDocument(appearance), /refused/);
    await h.settled('refused emits');
    assert.equal(h.sends().length, before, 'no outbox entry, no PUT');
    assert.equal(h.account.refusals().refused, 2);
  } finally { await h.cleanup(); }
});

test('MSGR-16.5 AC2 appearance never syncs to the phone: saving this computer\'s choice leaves the account state, the session records and the network edge byte-identical (a folderSync emit as the positive control)', async () => {
  const h = await pairedHarness();
  try {
    const appearanceService = createAppearance({ store: () => h.store() });
    await h.settled('paired');
    const edge = () => JSON.stringify({ requests: h.requests, sends: h.sends(), acks: h.acks });
    const state = () => JSON.stringify(namespaces.map((ns) => [ns, [...h.store().ids(ns)].sort()
      .filter((id) => ns !== appearanceNamespace || id !== appearanceRecordId).map((id) => [id, h.store().get(ns, id)])]));
    const [edgeBefore, stateBefore] = [edge(), state()];
    for (const mode of ['dark', 'light', 'system', 'dark']) assert.equal(await appearanceService.save(mode), true);
    await appearanceService.settled(); await h.settled('appearance saves');
    assert.equal(appearanceService.restore(), 'dark', 'saved on this computer');
    assert.equal(edge(), edgeBefore, 'nothing reached the relay: no PUT, no own-device send');
    assert.equal(state(), stateBefore, 'no other record moved, including the own-device ratchet, account state and outbox');
    assert.equal(h.account.refusals().refused, 0, 'appearance never even tried the account sync');
    // Positive control: the same edge capture DOES move for a real account-wide change.
    assert.equal(await h.account.emit(events.folderSync(T + 1, [folder('aaaaaaaa-0000-4000-8000-000000000009', 'Control')])), 'sent');
    await h.settled('control emit');
    assert.notEqual(edge(), edgeBefore, 'the capture sees a real own-device send');
    assert.notEqual(state(), stateBefore, 'the record capture sees the real sync write too');
  } finally { await h.cleanup(); }
});

test('AC2 local-only conversation deletion is never promoted: no API takes one, and no shape of it leaves as a deleteSync', async () => {
  const h = await pairedHarness();
  try {
    assert.deepEqual(Object.keys(h.account).sort(), ['answered', 'apply', 'emit', 'refusals', 'resume', 'settled', 'stats', 'stop'], 'no conversation-deletion entry point');
    const before = h.sends().length;
    for (const attempt of [localDelete, { ...events.deleteSync(T, alice, T - 1), conversationId: aliceConversation },
      { v: 1, kind: 'deleteSync', timestamp: T, conversationId: aliceConversation }]) assert.equal(await h.account.emit(attempt), 'refused');
    await h.settled('refused deletes');
    assert.equal(h.sends().length, before, 'nothing queued');
    // Inbound too: the phone's own local-only wipe has no kind, so even if a document claimed one it would be refused.
    await h.phoneSends([localDelete]);
    assert.equal(h.account.refusals().unsupported, 1);
    assert.equal(h.store().get('profile', accountStateRecordId), undefined);
    // An account-scoped deleteSync names exactly one message, never a conversation.
    assert.deepEqual(Object.keys(decodeAccountDocument(Buffer.from(canonical(events.deleteSync(T, alice, T - 1))))).sort(),
      ['kind', 'targetAuthorAci', 'targetTimestamp', 'timestamp', 'v']);
  } finally { await h.cleanup(); }
});

test('AC2 plaintext never enters relay storage, the disk in the clear, or a log, in either direction', async () => {
  const h = await pairedHarness();
  const logged = [], original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const out = process.stdout.write, err = process.stderr.write;
  const consoled = [];
  for (const k of Object.keys(original)) console[k] = (...args) => { consoled.push(args.map(String).join(' ')); };
  process.stdout.write = function (chunk, ...rest) { logged.push(String(chunk)); return out.call(this, chunk, ...rest); };
  process.stderr.write = function (chunk, ...rest) { logged.push(String(chunk)); return err.call(this, chunk, ...rest); };
  try {
    const own = h.ctx.aci;
    const docs = [events.text(alice, T + 1, 'canary-sent-quartz', { quote: { timestamp: T, authorAci: alice, text: 'canary-quote-quartz' } }),
      events.edit(alice, T + 2, T + 1, 'canary-edit-quartz'), events.folderSync(T + 3, [folder('aaaaaaaa-0000-4000-8000-000000000002', 'Canary Folder Quartz', [alice])])];
    await h.phoneSends(docs);
    for (const d of [events.edit(alice, T + 10, T + 1, 'canary-edit-quartz again'), events.folderSync(T + 11, [folder('aaaaaaaa-0000-4000-8000-000000000003', 'Canary Folder Quartz 2')])]) {
      assert.equal(await h.account.emit(d), 'sent');
    }
    await h.settled('both directions settled');
    assert.ok((await h.phoneReads()).some((d) => d.includes('canary-edit-quartz again')), 'the canary really travelled (inside the ciphertext)');
    const relayBound = JSON.stringify({ requests: h.requests, acks: h.acks });
    const ciphertexts = h.sends().flatMap((b) => b.messages.map((m) => Buffer.from(m.content, 'base64')));
    const inbox = JSON.stringify(h.mailbox.history());
    for (const marker of markers) {
      assert.ok(!relayBound.includes(marker), `relay-bound JSON carries no ${marker}`);
      for (const c of ciphertexts) assert.ok(!c.includes(Buffer.from(marker)), `ciphertext carries no ${marker}`);
      assert.ok(!inbox.includes(marker), `the stored inbox (relay envelopes) carries no ${marker}`);
    }
    assert.deepEqual(await scanForSecrets(h.linked.s.dir, [...markers]), [], 'the store holds only ciphertext');
    assert.deepEqual(logged.filter((line) => markers.some((m) => line.includes(m)) || line.includes(own)), [], 'nothing written to stdout/stderr carries a payload or the account aci');
    assert.deepEqual(consoled, [], 'the path never calls console at all');  } finally {
    Object.assign(console, original); process.stdout.write = out; process.stderr.write = err;
    await h.cleanup();
  }
});

// MSGR-14.1-DESKTOP AC2 drafts through the production path (fixtures/messages/harness.mjs): per-chat drafts in the encrypted
// msgr-drafts/1 record, by the chat list's opaque row ref through the production dispatcher, across a real store reopen, and
// synced as the desktop-PROPOSED draftSync (msgr-linked-draft-v1) over the own-device channel the real libsignal phone decrypts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotTree } from './fixtures/fake-secret-store.mjs';
import { batch } from './fixtures/delivery/harness.mjs';
import { maxSentHistory } from '../dist/main/outbox.js';
import { canonical, events, folder } from './fixtures/account-sync/phone.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self';
const draftSync = (timestamp, scope, target, text) => ({ v: 1, kind: 'draftSync', timestamp, scope, target, text });
const preview = async (f, title) => {
  const s = await f.call('chats.status');
  for (let index = 0; index < s.rows; index++) { const r = await f.call('chats.list', { index }); if (r.title === title) return r.draftPreview; }
  return null;
};

test('AC2 per-chat drafts survive a restart of the real store and show as the row preview', async () => {
  const f = await messagesFixture();
  let g = f;
  try {
    const a = await f.ref(ALICE), self = await f.ref(SELF);
    assert.deepEqual(await f.call('drafts.get', { ref: a }), { schemaVersion: 1, found: true, text: '' });
    assert.deepEqual(await f.call('drafts.set', { ref: a, text: 'see you at\nthe north door' }), { schemaVersion: 1, saved: true });
    await f.call('drafts.set', { ref: self, text: 'buy stamps' });
    await f.settled('drafts saved');
    g = await f.relaunch();
    assert.deepEqual(await g.call('drafts.get', { ref: await g.ref(ALICE) }), { schemaVersion: 1, found: true, text: 'see you at\nthe north door' });
    assert.deepEqual(await g.call('drafts.get', { ref: await g.ref(SELF) }), { schemaVersion: 1, found: true, text: 'buy stamps' });
    assert.equal(await preview(g, ALICE), 'see you at', 'the row preview is the first line of the restored draft');
  } finally { await g.cleanup(); }
});

test('AC2 drafts survive account sync: one sealed draftSync per typing pause, a newer synced draft converges, older or other state never clobbers it', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now, a = await f.ref(ALICE), own = f.h.ctx.aci;
    await f.call('drafts.set', { ref: a, text: 'first words' });
    await f.settled('draft saved');
    assert.equal(f.fireDraftTimers(), 1, 'the sync waits for the typing pause');
    await f.settled('draft synced');
    assert.deepEqual(await f.h.phoneReads(), [canonical(draftSync(T, 'direct', alice, 'first words'))], 'the phone decrypts exactly one draftSync');
    // Inbound account state of other kinds and an OLDER draft leave the draft alone.
    await f.h.phoneSends([events.folderSync(T + 1, [folder('7a7a7a7a-0000-4000-8000-000000000001', 'Work', [alice])]),
      events.privacySync(T + 1), draftSync(T - 1, 'direct', alice, 'older words')]);
    await f.settled('other state applied');
    assert.equal((await f.call('drafts.get', { ref: a })).text, 'first words');
    // A NEWER draft from another of this account's computers wins (last writer), and lands in the chat it names.
    await f.h.phoneSends([draftSync(T + 5, 'direct', alice, 'from my other computer'), draftSync(T + 5, 'noteToSelf', own, 'self from afar')]);
    await f.settled('newer drafts applied');
    assert.equal((await f.call('drafts.get', { ref: a })).text, 'from my other computer');
    assert.equal((await f.call('drafts.get', { ref: await f.ref(SELF) })).text, 'self from afar');
    assert.equal(f.h.account.stats().extensions.draftSync >= 3, true);
    // A local edit after it is stamped past the stored version, so it supersedes; a send clears it everywhere.
    await f.call('drafts.set', { ref: a, text: 'edited here' });
    await f.settled('edited'); f.fireDraftTimers();
    await f.call('messages.send', { ref: a, text: 'edited here', quoteRef: '' });
    await f.settled('sent');
    assert.equal((await f.call('drafts.get', { ref: a })).text, '');
    const docs = (await f.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(docs.filter((d) => d.kind === 'draftSync').map((d) => [d.timestamp, d.text]), [[T + 6, 'edited here'], [T + 7, '']]);
    assert.equal(docs.filter((d) => d.kind === 'sentSync').length, 1);
  } finally { await f.cleanup(); }
});

test('AC2 typing coalesces: every pause saves locally, but a chat\'s draft syncs once per idle window, at once on a chat switch, never one send per keystroke pause', async () => {
  const f = await messagesFixture();
  try {
    const T = f.h.clock.now, a = await f.ref(ALICE), self = await f.ref(SELF), own = f.h.ctx.aci;
    for (const text of ['h', 'hel', 'hello the', 'hello there']) { await f.call('drafts.set', { ref: a, text }); await f.settled(`saved ${text}`); }
    assert.equal((await f.call('drafts.get', { ref: a })).text, 'hello there', 'each pause is saved locally');
    assert.deepEqual(await f.h.phoneReads(), [], 'nothing synced while the user keeps typing');
    // Switching to another chat sends the pending one at once; the new chat's draft waits for its own pause.
    await f.call('drafts.set', { ref: self, text: 'note' });
    await f.settled('switched');
    assert.deepEqual(await f.h.phoneReads(), [canonical(draftSync(T, 'direct', alice, 'hello there'))]);
    assert.equal(f.fireDraftTimers(), 1);
    await f.settled('idle');
    assert.deepEqual(await f.h.phoneReads(), [canonical(draftSync(T, 'noteToSelf', own, 'note'))]);
  } finally { await f.cleanup(); }
});

test('AC2 drafts refuse whole on a forged or malformed ref and an oversized text; nothing is written or sent', async () => {
  const f = await messagesFixture();
  try {
    const sends = f.h.sends().length, a = await f.ref(ALICE);
    for (const payload of [{ ref: 'f'.repeat(32), text: 'x' }, { ref: 'not-a-ref', text: 'x' }, { ref: a, text: 'x'.repeat(65537) }]) {
      await assert.rejects(f.call('drafts.set', payload), /capability refused/);
    }
    assert.deepEqual(await f.call('drafts.get', { ref: 'f'.repeat(32) }), { schemaVersion: 1, found: false, text: '' });
    await f.settled('refused');
    assert.equal(f.h.sends().length, sends);
    assert.deepEqual(f.h.mailbox.drafts(), []);
  } finally { await f.cleanup(); }
});

test('MSGR-11.120 dispatcher drafts.set excludes saturated 50-item sent batches from session writes, preserves replace/clear/restart', async (t) => {
  let f = await messagesFixture();
  try {
    const a = await f.ref(ALICE), dir = f.h.linked.s.dir;
    await f.call('drafts.set', { ref: a, text: 'before' }); await f.settled('baseline draft persisted');
    const baseline = await snapshotTree(dir), sessionPath = '/device-store/session.rec';
    for (let n = 0; n < maxSentHistory; n++) {
      const messages = Array.from({ length: 50 }, (_, i) => ({ ...batch(n, i + 1)[0], content: Buffer.alloc(256, n).toString('base64') }));
      await f.h.mailbox.enqueue({ id: `draft-cost-${n}`, destinationAci: alice, timestamp: n, messages });
      await f.h.mailbox.flush(async () => ({ kind: 'sent' }));
    }
    const history = f.h.mailbox.history(), before = await snapshotTree(dir);
    assert.ok(history.sent.length === maxSentHistory && history.sent.every((e) => e.messages.length === 50));
    await f.call('drafts.set', { ref: a, text: 'second' }); await f.settled('replacement draft persisted');
    const after = await snapshotTree(dir), bytes = after[sessionPath].length / 2;
    t.diagnostic(`dispatcher draft session ciphertext bytes=${bytes}; baseline=${baseline[sessionPath].length / 2}`);
    assert.equal(bytes, baseline[sessionPath].length / 2, 'same-length draft costs the same with or without retained batches');
    assert.deepEqual(Object.keys(after).filter((path) => before[path] !== after[path]), [sessionPath], 'retained ciphertext files are unchanged');
    assert.deepEqual(f.h.mailbox.history(), history);
    f = await f.relaunch();
    assert.equal((await f.call('drafts.get', { ref: await f.ref(ALICE) })).text, 'second');
    assert.deepEqual(f.h.mailbox.history(), history);
    await f.call('drafts.set', { ref: await f.ref(ALICE), text: '' }); await f.settled('clear and own-device sync persisted');
    assert.equal((await f.call('drafts.get', { ref: await f.ref(ALICE) })).text, '');
    const cleared = f.h.mailbox.history(); f = await f.relaunch();
    assert.equal((await f.call('drafts.get', { ref: await f.ref(ALICE) })).text, '');
    assert.deepEqual(f.h.mailbox.history(), cleared, 'including the explicit clear sync, no batches are truncated or resent on restart');
  } finally { await f.cleanup(); }
});

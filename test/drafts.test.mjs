// MSGR-14.1-DESKTOP AC2 drafts through the production path (fixtures/messages/harness.mjs): per-chat drafts in the encrypted
// msgr-drafts/1 record, by the chat list's opaque row ref through the production dispatcher, across a real store reopen, and
// synced as the desktop-PROPOSED draftSync (msgr-linked-draft-v1) over the own-device channel the real libsignal phone decrypts.
import test from 'node:test';
import assert from 'node:assert/strict';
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

// MSGR-11.140-DESKTOP: the mailbox port (fixtures/sync/harness.mjs h.mailbox, read live by messages.ts) wrapped so the FIRST
// draft write is held before it reaches outbox.ts until release(); `writes` lists every write that reached the real mailbox.
const holdFirstDraftWrite = (f) => {
  const real = f.h.mailbox, writes = [];
  let first = true, enter, release;
  const entered = new Promise((resolve) => { enter = resolve; }), released = new Promise((resolve) => { release = resolve; });
  f.h.mailbox = Object.freeze({ ...real, saveDraft: async (id, text, at) => {
    if (first) { first = false; enter(); await released; }
    await real.saveDraft(id, text, at); writes.push(text);
  } });
  return { entered, release, writes };
};
/** `promise`'s own settlement, bounded: a named failure instead of a hung suite. */
const within = (promise, what, ms = 5000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out waiting for: ${what}`)), ms); })]).finally(() => clearTimeout(timer));
};

test('MSGR-11.140 N1 a draft save held in one chat never delays another chat\'s save (nor a refused one)', async () => {
  const f = await messagesFixture();
  const held = holdFirstDraftWrite(f);
  try {
    const a = await f.ref(ALICE), self = await f.ref(SELF);
    const pa = f.call('drafts.set', { ref: a, text: 'held words' });
    await within(held.entered, "Alice's draft write reached the mailbox port");
    assert.deepEqual(await within(f.call('drafts.set', { ref: self, text: 'buy stamps' }), "Note to Self's save resolved while Alice's is held"),
      { schemaVersion: 1, saved: true });
    assert.deepEqual(held.writes, ['buy stamps'], "only Note to Self's write landed; Alice's is still held");
    await within(assert.rejects(f.call('drafts.set', { ref: 'f'.repeat(32), text: 'x' }), /capability refused/), 'a forged ref refused while Alice is held');
    held.release();
    assert.deepEqual(await within(pa, "Alice's held save resolved once released"), { schemaVersion: 1, saved: true });
    await f.settled('drafts saved');
    assert.equal((await f.call('drafts.get', { ref: a })).text, 'held words');
    assert.equal((await f.call('drafts.get', { ref: self })).text, 'buy stamps');
  } finally { held.release(); await f.cleanup(); }
});

test('MSGR-11.140 N1 control: within ONE chat a later revert still waits for the held write, so it is never acknowledged against the stale cache', async () => {
  const f = await messagesFixture();
  const held = holdFirstDraftWrite(f);
  try {
    const a = await f.ref(ALICE), order = [];
    const first = f.call('drafts.set', { ref: a, text: 'snapshot' }).then((r) => { order.push('snapshot'); return r; });
    await within(held.entered, "Alice's draft write reached the mailbox port");
    // The mailbox cache still says '' (the held write has not persisted): the revert must not resolve against it.
    const revert = f.call('drafts.set', { ref: a, text: '' }).then((r) => { order.push('revert'); return r; });
    held.release();
    assert.deepEqual(await within(Promise.all([first, revert]), "both of Alice's saves resolved"), [{ schemaVersion: 1, saved: true }, { schemaVersion: 1, saved: true }]);
    assert.deepEqual(order, ['snapshot', 'revert'], 'the same chat\'s saves resolve in order');
    assert.deepEqual(held.writes, ['snapshot', ''], 'the revert was written after the held write, not acknowledged against the stale cache');
    await f.settled('drafts saved');
    assert.equal((await f.call('drafts.get', { ref: a })).text, '');
  } finally { held.release(); await f.cleanup(); }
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

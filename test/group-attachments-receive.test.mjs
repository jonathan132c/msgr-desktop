// MSGR-6.13-DESKTOP AC2 + AC3 (receiver), through the production path: messages.ts process() and the attachments sink composed as
// main.ts composes them (fixtures/attachments/harness.mjs: real encrypted store, real libsignal peers and sender keys, the real
// delivery session, search writers, media worker code and protection, the production dispatcher). The iOS producer is a real-libsignal
// peer device that hands this computer its sender key 1:1 and then groupSeals the document in the shape of msgr-ios's "Group photo
// attachment" vector (docs/content-schema.md): only the pointer values of the object it uploaded replace the vector's. FAKES, only at
// the edges: msgr-server's MSGR-5.1 routes and object store, the clock. Every wait is a production settled() signal.
// AC3's "refused before decryption" can only hold for what the ENVELOPE shows (its sender, its group tag): 3a-3d are asserted as
// that (no decryption attempted, nothing written, not even a cursor); 3e is a decrypt refusal; 3f-3h name something INSIDE the
// ciphertext, so they are refused AFTER decryption (only the processed guid is written). Pre-fix red run:
// test/fixtures/attachments/retained/msgr-6-13-prefix-red.log; guard proof: msgr-6-13-broken-candidate.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { messageKey } from '../dist/main/account-sync-reducers.js';
import { messagesNamespace, messagesRecordId } from '../dist/main/messages.js';
import { messageRef } from '../dist/main/search.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { alice, bob, groupId } from './fixtures/messages/harness.mjs';
import { peerDevice, strangerAci } from './fixtures/messages/peers.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { groupSend, iosShaped, memberHandsOff } from './fixtures/attachments/group-peer.mjs';
import { jpegFixture, jpegLevels, jpegRgb } from './fixtures/attachments/exif-fixtures.mjs';

const GROUP = 'Book club', ALICE = 'Alice Liddell', OTHER = '55555555-5555-4555-8555-555555555555';
const rgbaOf = (t) => Buffer.from(t.rgba, 'base64');
const at = (t, x, y) => [...rgbaOf(t).subarray((y * t.width + x) * 4, (y * t.width + x) * 4 + 4)];

const conversationId = (a) => readApplied(a.h.store()).conversations.find((c) => c.kind === 'group' && c.groupId === groupId).id;
const edit = async (a, change) => { const applied = readApplied(a.h.store()); await a.h.store().put(syncNamespace, linkedStateRecordId, change(applied)); };
const setMember = (role) => (applied) => ({ ...applied, groups: applied.groups.map((g) => (g.groupId === groupId
  ? { ...g, members: role === null ? g.members.filter((m) => m.aci !== bob) : g.members.map((m) => (m.aci === bob ? { ...m, role } : m)) } : g)) });
/** What can change when something is applied: the decrypt spy, the attachment store, the object / relay routes, the message path's progress writes, the refusals. */
const sample = (a) => ({ decrypts: a.f.decrypts.length, writes: a.writes.length, routes: a.routeCalls.length, objects: a.store.calls.length, progress: a.f.messagePuts.length,
  refusals: a.f.messages.refusals(), activity: a.h.chats.activity(conversationId(a)) ?? null });
/** Nothing was written for the refused document: no pointer, blob or thumbnail, no download, no history row in either chat, no activity. */
async function assertNothingWritten(a, before) {
  const now = sample(a);
  assert.deepEqual([now.writes, now.routes, now.objects], [before.writes, before.routes, before.objects], 'no pointer, blob or thumbnail; no download-url call or object GET');
  assert.deepEqual([await a.transcript(GROUP), await a.transcript(ALICE)], [[], []], 'no history row');
  assert.deepEqual(now.activity, before.activity, 'no chat activity');
}

test('MSGR-6.13 AC2 composer: a group image from an iOS member appears in the desktop group chat as a viewable image, downloaded like a 1:1 attachment', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a), ts = a.h.clock.now - 500;
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: ts }));
    await a.settled('group image applied');
    const rows = await a.transcript(GROUP);
    assert.equal(rows.length, 1, 'pre-fix red anchor: a group attachment was counted unsupported and left no row');
    const [row] = rows;
    assert.deepEqual([row.kind, row.outgoing, row.text, row.fileLabel, row.attachmentState], ['attachment', false, 'Meeting notes', 'Photo', 'ready']);
    assert.deepEqual([a.routeCalls.filter((c) => c.method === 'GET').length, a.store.calls.filter((c) => c.method === 'GET').length], [1, 1], 'one download-url, one object GET');
    assert.deepEqual(await a.transcript(ALICE), [], 'never filed in a 1:1 chat');
    // Clause 2c: a protected thumbnail and the viewer's picture, both from the sanitized image only.
    const thumb = await a.call('attachments.thumbnail', { messageRef: row.messageRef });
    assert.deepEqual([thumb.state, thumb.width, thumb.height], ['ready', 16, 16]);
    const image = await a.call('attachments.image', { messageRef: row.messageRef });
    assert.deepEqual([image.state, image.width, image.height], ['ready', 16, 16]);
    for (const [i, [x, y]] of [[0, 0], [15, 0], [0, 15], [15, 15]].entries()) assert.deepEqual(at(image, x, y), [...jpegRgb(jpegLevels.y[i]), 255], `block ${i}`);
    // R8: a group attachment earns no 1:1 delivery receipt (or anything else): nothing was sent to Bob or to the group.
    assert.deepEqual([a.f.puts(bob), a.f.groupPuts()], [[], []]);
    assert.equal(a.f.messages.refusals().unsupported, 0);
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 AC2 camera: a group image with no caption (the camera capture) appears the same way; a redelivery under a new guid renders once', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a), doc = iosShaped(a, jpegFixture({ metadata: false }), { timestamp: a.h.clock.now - 400, body: null });
    assert.equal(Object.hasOwn(doc, 'body'), false);
    await groupSend(a, b, doc);
    await a.settled('camera image applied');
    const [row, ...more] = await a.transcript(GROUP);
    assert.deepEqual([more.length, row.outgoing, row.text, row.fileLabel, row.attachmentState], [0, false, '', 'Photo', 'ready']);
    assert.equal((await a.call('attachments.thumbnail', { messageRef: row.messageRef })).state, 'ready');
    await groupSend(a, b, doc);
    assert.equal((await a.transcript(GROUP)).length, 1, 'rendered once');
    assert.equal(a.store.calls.filter((c) => c.method === 'GET').length, 1, 'downloaded once');
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 AC2 failures: a dropped download is `transport` (Try again re-fetches over the network), a tampered object is `decrypt`; neither is ever decoded', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a), now = a.h.clock.now, decoded = a.mediaWorker.requests.length;
    a.store.faults.get.push('drop');
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: now - 300 }));
    await a.settled('dropped download');
    a.store.faults.tamper = true;
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: now - 200, body: 'tampered' }));
    await a.settled('tampered download');
    a.store.faults.tamper = false;
    const rows = await a.transcript(GROUP), dropped = rows.find((r) => r.text === 'Meeting notes'), tampered = rows.find((r) => r.text === 'tampered');
    assert.deepEqual([dropped.attachmentState, tampered.attachmentState], ['transport', 'decrypt'], 'distinct failures');
    assert.deepEqual([(await a.call('attachments.image', { messageRef: dropped.messageRef })).state, (await a.call('attachments.image', { messageRef: tampered.messageRef })).state], ['transport', 'decrypt']);
    assert.equal(a.mediaWorker.requests.length, decoded, 'nothing that failed was handed to the media worker');
    const gets = () => a.routeCalls.filter((c) => c.method === 'GET').length, objects = () => a.store.calls.filter((c) => c.method === 'GET').length, [g, o] = [gets(), objects()];
    const retried = await a.call('attachments.retry', { messageRef: dropped.messageRef });
    await a.settled('retried');
    assert.deepEqual([retried.found, retried.state], [true, 'ready']);
    assert.deepEqual([gets(), objects()], [g + 1, o + 1], 'Try again fetched a fresh download-url and the object over the network');
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 regression R7: a group image from a PENDING group request is recorded but not downloaded unasked; once accepted, Try again fetches it', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a), ts = a.h.clock.now - 100, id = conversationId(a);
    await edit(a, (applied) => ({ ...applied, conversations: applied.conversations.map((c) => (c.id === id ? { ...c, requestState: 'pending' } : c)) }));
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: ts }));
    await a.settled('pending request image');
    const ref = messageRef(id, messageKey(bob, ts));
    assert.equal(a.attachments.row(ref)?.state, 'transport', 'recorded, waiting for the user\'s Try again');
    assert.deepEqual([a.routeCalls.length, a.store.calls.length], [0, 0], 'no download-url call and no object GET unasked');
    await edit(a, (applied) => ({ ...applied, conversations: applied.conversations.map((c) => (c.id === id ? { ...c, requestState: 'accepted' } : c)) }));
    const retried = await a.call('attachments.retry', { messageRef: ref });
    await a.settled('accepted, retried');
    assert.deepEqual([retried.found, retried.state], [true, 'ready']);
  } finally { await a.cleanup(); }
});

for (const [name, who] of [['3a a non-member (Alice has a direct chat, not this group)', (a) => a.f.device(alice, 1)], ['3b a stranger', () => peerDevice({ aci: strangerAci() })]]) {
  test(`MSGR-6.13 AC3 ${name}: a group-tagged attachment is refused BEFORE decryption and nothing is written`, async () => {
    const a = await attachmentsFixture();
    try {
      const before = sample(a), doc = iosShaped(a, jpegFixture(), { timestamp: a.h.clock.now - 100 });
      await groupSend(a, who(a), doc);
      await a.settled('refused');
      const now = sample(a);
      assert.deepEqual([now.refusals['unknown-sender'], now.decrypts, now.progress], [before.refusals['unknown-sender'] + 1, before.decrypts, before.progress], 'refused; no decryption; not even a cursor written');
      await assertNothingWritten(a, before);
    } finally { await a.cleanup(); }
  });
}

test('MSGR-6.13 AC3 3c tagged for a group this computer does not hold: refused before decryption, nothing written', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a), before = sample(a);
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: a.h.clock.now - 100, group: OTHER }), { group: OTHER });
    await a.settled('refused');
    const now = sample(a);
    assert.deepEqual([now.refusals['unknown-sender'], now.decrypts, now.progress], [before.refusals['unknown-sender'] + 1, before.decrypts, before.progress]);
    await assertNothingWritten(a, before);
  } finally { await a.cleanup(); }
});

for (const role of ['pending', null]) {
  test(`MSGR-6.13 AC3 3d a member who is ${role ?? 'removed'} in the synced group: refused before decryption, nothing written`, async () => {
    const a = await attachmentsFixture();
    try {
      const b = await memberHandsOff(a);
      await edit(a, setMember(role));
      const before = sample(a);
      await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: a.h.clock.now - 100 }));
      await a.settled('refused');
      const now = sample(a);
      assert.deepEqual([now.refusals['unknown-sender'], now.decrypts, now.progress], [before.refusals['unknown-sender'] + 1, before.decrypts, before.progress], 'pre-fix guard: see the broken-candidate log (M4)');
      await assertNothingWritten(a, before);
    } finally { await a.cleanup(); }
  });
}

test('MSGR-6.13 AC3 3e ciphertext sealed under ANOTHER group\'s sender key but tagged Book club: a decrypt refusal (attempted, failed), nothing written', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a);
    await b.distribution(OTHER); // Bob holds a sender key for another group (never handed to this computer)
    const before = sample(a);
    await groupSend(a, b, iosShaped(a, jpegFixture(), { timestamp: a.h.clock.now - 100 }), { group: OTHER, tag: groupId });
    await a.settled('refused');
    const now = sample(a);
    assert.deepEqual([now.refusals.decrypt, now.decrypts], [before.refusals.decrypt + 1, before.decrypts + 1], 'decryption WAS attempted: this is a decrypt refusal, not a refusal before decryption');
    await assertNothingWritten(a, before);
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 AC3 3f a document naming ANOTHER group inside a Book club envelope, and 3h one naming none: refused after decryption, only the guid recorded', async () => {
  const a = await attachmentsFixture();
  try {
    const b = await memberHandsOff(a);
    for (const [label, mutate] of [['another group', (d) => { d.groupId = OTHER; }], ['no group at all', (d) => { delete d.groupId; }]]) {
      const before = sample(a), doc = iosShaped(a, jpegFixture(), { timestamp: a.h.clock.now - 100 });
      mutate(doc);
      await groupSend(a, b, doc);
      await a.settled(label);
      const now = sample(a);
      assert.deepEqual([now.refusals.unsupported, now.decrypts], [before.refusals.unsupported + 1, before.decrypts + 1], `${label}: decrypted, then refused as unsupported`);
      // The message path's own writes (its progress record); libsignal's sender-key chain state (peer-*) moved by the decryption is protocol state, not a row.
      assert.deepEqual(a.f.messagePuts.slice(before.progress).filter((p) => !p.id.startsWith('peer-')).map((p) => [p.ns, p.id]), [[messagesNamespace, messagesRecordId]],
        `${label}: only the processed-guid progress was written`);
      await assertNothingWritten(a, before);
    }
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 AC3 3g a group attachment document inside a 1:1 envelope is refused: never filed in a 1:1 chat (the same document without groupId is)', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    const before = sample(a), ts = a.h.clock.now - 200, grouped = a.peerUpload(jpegFixture(), { timestamp: ts, fileName: 'g.jpg', contentType: 'image/jpeg' });
    await a.f.deliver([await a.f.frame(a1, { ...grouped, groupId })]);
    await a.settled('refused');
    const now = sample(a);
    assert.deepEqual([now.refusals.unsupported, now.decrypts], [before.refusals.unsupported + 1, before.decrypts + 1], 'pre-fix red anchor: the base filed it as a 1:1 attachment');
    await assertNothingWritten(a, before);
    // Control: the same pointer with no groupId is a 1:1 attachment and is applied.
    await a.f.deliver([await a.f.frame(a1, grouped)]);
    await a.settled('control applied');
    assert.deepEqual((await a.transcript(ALICE)).map((r) => [r.fileLabel, r.attachmentState]), [['g.jpg', 'ready']]);
  } finally { await a.cleanup(); }
});

// MSGR-6.13-DESKTOP AC1 (sender), through the production path: attachments.ts + messages.ts composed as main.ts composes them
// (fixtures/attachments/harness.mjs over the message harness: real encrypted store, real libsignal peers and sender keys, the real
// outbox / delivery session, the production dispatcher; the isolated media worker's own code). FAKES, only at the edges: msgr-server's
// MSGR-5.1 routes and object store, the group route (409 / 410 / 200 as msgr-server storeGroupBatch answers), the OS dialogs, the
// clock. The synced group "Book club" has this account (admin), Bob, Alice (two devices: one of them unknown to this computer until
// the relay's 409 names it) and one more member as active members, and Cara as a PENDING member. Every wait is on a production
// settled() signal. Pre-fix red run: test/fixtures/attachments/retained/msgr-6-13-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { events } from './fixtures/account-sync/phone.mjs';
import { alice, bob, cara, extraMemberAcis, groupId } from './fixtures/messages/harness.mjs';
import { peerDevice, textDoc } from './fixtures/messages/peers.mjs';
import { attachmentsFixture, marker, peerOpen } from './fixtures/attachments/harness.mjs';
import { jpegFixture, metadataIn } from './fixtures/attachments/exif-fixtures.mjs';

const GROUP = 'Book club', ALICE = 'Alice Liddell';
const posts = (a) => a.routeCalls.filter((c) => c.method === 'POST').length;
const objectPuts = (a) => a.store.calls.filter((c) => c.method === 'PUT').length;
const accepted = (a) => a.f.groupPuts().filter((p) => p.status === 200);
const addressed = (batch) => batch.body.messages.map((m) => `${m.destinationAci}.${m.destinationDeviceId}`).sort();

/** Linked, Book club synced with Alice (2 devices), Bob and one more as active members; Cara PENDING (never addressed). */
async function fixture(options = {}) {
  const a = await attachmentsFixture({ aliceInGroup: true, aliceDevices: 2, extraMembers: 1, ...options });
  const applied = readApplied(a.h.store());
  await a.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
    groups: applied.groups.map((g) => (g.groupId === groupId ? { ...g, members: [...g.members, { aci: cara, role: 'pending' }] } : g)) });
  return a;
}
/** Every device of every active member (this account's other devices included) except the sending one: what msgr-server's group route expects. */
const everyDevice = (a) => [...a.h.live.map((d) => `${a.h.ctx.aci}.${d.deviceId}`),
  ...[bob, alice, ...extraMemberAcis(1)].flatMap((aci) => a.f.accounts.get(aci).map((d) => `${aci}.${d.deviceId}`))].sort();
/** The three inputs of the composer: the OS picker (read in main), a dropped file and a pasted one (relayed by the renderer in slices). */
async function send(a, input, ref, bytes) {
  if (input === 'picker') { const path = a.userFile('photo.jpg'); await writeFile(path, bytes); a.dialogs.pickPath = path; return a.call('attachments.pick', { chatRef: ref, caption: '' }); }
  return a.relay(ref, input === 'drop' ? 'scan.jpg' : 'image.jpg', 'image/jpeg', bytes);
}
/** A member's device: first the 1:1 sender-key hand-offs this computer sent it, then the group copies addressed to it: what it can read. */
async function memberReads(a, device) {
  const oneToOne = (await a.f.reads(device)).map((d) => JSON.parse(d.text));
  for (const d of oneToOne) if (d.kind === 'senderKeyDistribution') await device.processDistribution(a.f.me(), d.distributionMessage);
  const mine = accepted(a).flatMap((p) => p.body.messages).filter((m) => m.destinationAci === device.aci && m.destinationDeviceId === device.deviceId && m.destinationRegistrationId === device.registrationId);
  return { oneToOne, group: await Promise.all(mine.map(async (m) => JSON.parse(await device.groupOpen(a.f.me(), m.content)))) };
}

for (const input of ['picker', 'drop', 'paste']) {
  test(`MSGR-6.13 AC1 ${input}: an image to the group uploads ONCE and ONE accepted group batch addresses every active member device except this one`, async () => {
    const a = await fixture();
    try {
      const ref = await a.f.ref(GROUP), image = jpegFixture();
      const answer = await send(a, input, ref, image);
      await a.settled(`${input} sent to the group`);
      assert.deepEqual([answer.sent, answer.state], [true, 'queued'], 'pre-fix red anchor: every input answered `unsupported` with nothing uploaded');
      // Clause 1d: ONE upload slot and ONE object-store PUT, however many group requests the relay's answers took.
      assert.deepEqual([posts(a), objectPuts(a)], [1, 1]);
      // Alice's second device is unknown to this computer: the first batch is refused (409) and ONE bounded corrected re-send is
      // accepted. The raw PUT count is therefore 2; the ACCEPTED batch (200) and the upload are what is counted, and neither repeats.
      assert.deepEqual(a.f.groupPuts().map((p) => p.status), [409, 200]);
      const [batch] = accepted(a);
      assert.equal(accepted(a).length, 1, 'exactly one accepted batch');
      assert.deepEqual(addressed(batch), everyDevice(a), 'every active member device, this account\'s phone included, this computer omitted');
      assert.ok(batch.body.messages.every((m) => m.type === 'ciphertext'));
      assert.equal(new Set(batch.body.messages.map((m) => m.content)).size, 1, 'groupEncrypt-ed ONCE: the same content for every device');
      // Cara is only pending: no hand-off, no bundle fetch, no group address.
      assert.deepEqual(a.f.puts(cara), []);
      assert.equal(a.h.requests.some((r) => r.path.includes(cara)), false, 'nothing fetched or sent for a pending member');
      assert.equal(batch.body.messages.some((m) => m.destinationAci === cara), false);
      // The own row: an outgoing attachment in the group's transcript.
      const [row] = await a.transcript(GROUP);
      assert.deepEqual([row.kind, row.outgoing, row.attachmentState, row.messageRef], ['attachment', true, 'sent', answer.messageRef]);
      assert.deepEqual(a.writes.filter((w) => w.kind === 'blob').length, 1, 'one ciphertext kept for the sender\'s own copy');
    } finally { await a.cleanup(); }
  });
}

test('MSGR-6.13 AC1 a member opens it: the document names the group, the pointer\'s object opens to the SANITIZED image, and nothing else went to anyone', async () => {
  const a = await fixture();
  try {
    const ref = await a.f.ref(GROUP), bobDevice = a.f.device(bob, 1);
    await send(a, 'picker', ref, jpegFixture());
    await a.settled('picker sent');
    const { oneToOne, group } = await memberReads(a, bobDevice);
    assert.ok(oneToOne.length > 0 && oneToOne.every((d) => d.kind === 'senderKeyDistribution'), 'the only 1:1 documents are sender-key hand-offs: no 1:1 copy of the attachment');
    assert.equal(group.length, 1);
    const [doc] = group, file = doc.attachments[0], object = a.store.objects.get(file.attachmentId);
    assert.deepEqual([doc.kind, doc.groupId, doc.attachments.length, file.contentType, file.viewOnce], ['attachment', groupId, 1, 'image/jpeg', false]);
    assert.ok(Object.keys(doc).join() === [...Object.keys(doc)].sort().join(), 'sorted canonical keys');
    assert.ok(createHash('sha256').update(object).digest().equals(Buffer.from(file.digest, 'base64')), 'the digest names the uploaded ciphertext');
    const plain = peerOpen(Buffer.from(file.key, 'base64'), Buffer.from(file.nonce, 'base64'), object);
    assert.deepEqual(metadataIn(plain), [], 'the image was stripped of its hidden details before it was sealed');
    assert.ok(plain.equals(Buffer.from(a.mediaWorker.replies[0].bytes)), 'what Bob opens is what the media worker sanitized');
    // Every other active member device (Alice, the extra member, this account's phone) holds a copy addressed to it.
    for (const [aci, n] of [[alice, 1], [alice, 2], [extraMemberAcis(1)[0], 1]]) {
      assert.equal(accepted(a)[0].body.messages.some((m) => m.destinationAci === aci && m.destinationDeviceId === a.f.device(aci, n).deviceId), true, `${aci}.${n}`);
    }
    // No plaintext leaves this computer: not the file name, not the document, not the pixels.
    assert.equal(a.egress().includes(Buffer.from('photo.jpg')), false);
    assert.equal(a.egress().includes(Buffer.from('"kind":"attachment"')), false);
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 AC1 a failed upload sends nothing to the group; Send retries with a fresh upload and then ONE batch goes', async () => {
  const a = await fixture();
  try {
    const ref = await a.f.ref(GROUP);
    a.store.faults.put.push('refuse');
    const failed = await a.relay(ref, 'r.jpg', 'image/jpeg', jpegFixture());
    assert.deepEqual([failed.sent, failed.state], [false, 'failed']);
    assert.deepEqual([a.f.groupPuts(), a.f.puts(bob)], [[], []], 'no group batch and no hand-off for an attachment that never uploaded');
    const retried = await a.call('attachments.send', { ref: failed.staged, chatRef: ref, caption: '' });
    await a.settled('retried');
    assert.deepEqual([retried.sent, retried.state], [true, 'queued']);
    assert.deepEqual([posts(a), objectPuts(a), accepted(a).length], [2, 2, 1], 'the retry re-issued the upload; one accepted batch');
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 regression R1: a 1:1 attachment is unchanged: Alice\'s document has no groupId key and nothing goes to the group route', async () => {
  const a = await fixture();
  try {
    const sent = await a.relay(await a.f.ref(ALICE), 'p.jpg', 'image/jpeg', jpegFixture());
    await a.settled('1:1 sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.equal(Object.hasOwn(got.doc, 'groupId'), false);
    assert.deepEqual(a.f.groupPuts(), []);
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 regression R3/R4/R12: a chat that takes no attachment NOW is refused before any upload: Note to Self, a pending member\'s group, a blocked direct chat', async () => {
  const a = await fixture();
  try {
    const self = await a.f.ref('Note to Self'), group = await a.f.ref(GROUP), direct = await a.f.ref(ALICE);
    assert.deepEqual([a.f.messages.attachmentRefused(group), a.f.messages.attachmentRefused(direct), a.f.messages.attachmentRefused('f'.repeat(32))], [false, false, false],
      'a sendable group, a direct chat and an unknown ref are not refused here');
    assert.equal(a.f.messages.attachmentRefused(self), true);
    await a.h.phoneSends([events.blockSync(a.h.clock.now + 1, alice, true)]); await a.settled('Alice blocked');
    assert.equal(a.f.messages.attachmentRefused(direct), true);
    const applied = readApplied(a.h.store());
    await a.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
      groups: applied.groups.map((g) => (g.groupId === groupId ? { ...g, members: g.members.map((m) => (m.aci === a.h.ctx.aci ? { ...m, role: 'pending' } : m)) } : g)) });
    assert.equal(a.f.messages.attachmentRefused(group), true);
    for (const [name, ref] of [['Note to Self', self], ['the blocked direct chat', direct], ['the group this account is pending in', group]]) {
      const answer = await a.relay(ref, 'x.jpg', 'image/jpeg', jpegFixture());
      assert.deepEqual([answer.sent, answer.state], [false, 'unsupported'], name);
    }
    assert.deepEqual([posts(a), objectPuts(a), a.writes.length, a.f.groupPuts().length], [0, 0, 0, 0], 'nothing uploaded, written or sent');
    assert.equal(a.f.messages.refusals().unsupported, 0, 'the pre-upload refusal counts nothing: sendAttachment never ran');
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 regression R5: a voice recording to a group stays unsupported (the recorder is direct-only): nothing recorded, written or sent', async () => {
  const a = await fixture();
  try {
    const ref = await a.f.ref(GROUP);
    let recorded = 0;
    const answer = await a.f.messages.sendAttachment(ref, '', () => Buffer.from(marker), async () => { recorded++; }, { eligible: () => true });
    assert.deepEqual([answer.state, recorded], ['unsupported', 0]);
    assert.equal(a.f.messages.refusals().unsupported, 1);
    assert.deepEqual([a.writes.length, a.f.groupPuts().length, a.f.puts(bob).length], [0, 0, 0]);
  } finally { await a.cleanup(); }
});

test('MSGR-6.13 regression R9: the safety hold covers a group attachment: a verified member whose identity changed gets no batch and no hand-off while the change is unaccepted', async () => {
  const a = await attachmentsFixture({ safety: true });
  try {
    const ref = await a.f.ref(GROUP);
    const first = await a.relay(ref, 'first.jpg', 'image/jpeg', jpegFixture());
    await a.settled('first group attachment: Bob pinned and handed this device\'s sender key');
    assert.deepEqual([first.state, a.f.groupPuts().map((p) => p.status)], ['queued', [200]]);
    const pinned = a.h.store().get('inbox', `peer-identity/${bob}`)?.value;
    assert.ok(typeof pinned === 'string' && pinned !== '', 'Bob pinned by the hand-off');
    await a.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: a.h.clock.now, peerAci: bob, identityKey: pinned }]); await a.settled('Bob verified');
    // Bob re-registers under a new identity; his next 1:1 message is refused `identity`, which records the change.
    const fresh = peerDevice({ aci: bob, deviceId: 1, identity: Buffer.from(IdentityKeyPair.generate().serialize()), registrationId: 8101 });
    a.f.accounts.set(bob, [fresh]);
    await a.f.pairWith(fresh);
    await a.f.deliver([await a.f.frame(fresh, textDoc(a.h.clock.now, 'bob under a new key'))]);
    assert.equal(a.f.messages.refusals().identity, 1);
    const batches = a.f.groupPuts().length, handoffs = a.f.puts(bob).length;
    a.h.clock.now += 1000;
    const held = await a.relay(ref, 'held.jpg', 'image/jpeg', jpegFixture());
    await a.settled('held group attachment');
    assert.deepEqual([held.sent, held.state], [true, 'held'], 'taken (written, retained) but held');
    assert.deepEqual([a.f.groupPuts().length, a.f.puts(bob).length], [batches, handoffs], 'no group batch and no hand-off while the change is unaccepted');
    assert.equal((await a.transcript(GROUP)).some((r) => r.messageRef === held.messageRef), true, 'written, not lost');
  } finally { await a.cleanup(); }
});

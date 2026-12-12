// MSGR-6.20-DESKTOP AC3 / AC4 (send), through the production path: an ACCEPTED group text or attachment sent from this computer reaches this
// account's OTHER devices as the published msgr-ios MSGR-6.19-IOS group sentSync (messages.ts -> group-sent-sync.ts -> account-sync.ts emit
// -> ONE own-aci `sync` outbox entry), decrypted by real libsignal own devices (the phone and one more computer). Fakes only at the relay
// and clock edges (fixtures/messages/harness.mjs, fixtures/attachments/harness.mjs, fixtures/account-sync/group-sent-harness.mjs).
// Pre-fix red run: fixtures/account-sync/retained/msgr-6-20-prefix-red.log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { bob, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { iosGroupId, iosGroupVector, groupSentFixture, READING } from './fixtures/account-sync/group-sent-harness.mjs';

const GROUP = 'Book club', MARK = 'quartz-lantern-to-group';
const sync = (f, aci = f.h.ctx.aci) => f.puts(aci);
/** console.* and stdout / stderr writes, captured for the whole flow (as account-sync-exclusions.test.mjs does). */
function captureLogs() {
  const lines = [], calls = [], original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const out = process.stdout.write, err = process.stderr.write;
  for (const k of Object.keys(original)) console[k] = (...args) => { calls.push(k); lines.push(args.map(String).join(' ')); };
  process.stdout.write = function (chunk, ...rest) { lines.push(String(chunk)); return out.call(this, chunk, ...rest); };
  process.stderr.write = function (chunk, ...rest) { lines.push(String(chunk)); return err.call(this, chunk, ...rest); };
  return { lines, calls, restore() { Object.assign(console, original); process.stdout.write = out; process.stderr.write = err; } };
}

test('MSGR-6.20 AC3: an accepted group text sends ONE own-device sentSync batch naming the group, to every other own device and never this one', async () => {
  const f = await messagesFixture({ ownOthers: 1 });
  try {
    const T = f.h.clock.now, b = f.device(bob), earlier = sync(f).length; // earlier: the initial sync's snapshot request, also an own-aci entry
    const sent = await f.call('messages.send', { ref: await f.ref(GROUP), text: MARK, quoteRef: '' });
    await f.settled('group send');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    // Clause 3a: exactly ONE own-aci entry is accepted (a first attempt the relay corrected is a separate, parked one).
    const ownPuts = sync(f).slice(earlier), accepted = ownPuts.filter((p) => p.status === 200);
    assert.equal(accepted.length, 1, 'ONE accepted own-aci sync entry');
    assert.deepEqual(accepted[0].body.messages.map((m) => m.destinationDeviceId).sort(), f.h.live.map((d) => d.deviceId).sort(), 'every other own device');
    assert.ok(accepted[0].body.messages.every((m) => m.type === 'sync'));
    // Clause 3c: never the sending device, in any attempt (accepted or corrected), and no 1:1 copy to a member.
    assert.ok(ownPuts.every((p) => p.body.messages.every((m) => m.destinationDeviceId !== f.h.ctx.deviceId)));
    const { handoffs, texts } = await f.groupReads(b);
    assert.deepEqual([handoffs, texts.length], [['prekey'], 1], 'Bob got only the sender-key hand-off 1:1 and the group batch');
    // Clause 3b: the phone AND the other computer decrypt the batch once to the group sentSync: the exact group document Bob opens, no destinationAci.
    const expected = { v: 1, kind: 'sentSync', groupId, timestamp: T, content: JSON.parse(texts[0]) };
    // (The other computer also reads the earlier snapshot request first: its LAST document is the copy.)
    for (const reads of [await f.h.phoneReads(), await f.h.reads(f.h.live[1])]) {
      const copy = JSON.parse(reads.at(-1));
      assert.deepEqual(copy, expected);
      assert.equal('destinationAci' in copy, false);
      assert.equal(reads.filter((d) => d.includes('"groupId"')).length, 1, 'the copy was decrypted once');
    }
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 R4: a group send the lane refuses (left, pending or blocked) sends no sentSync', async () => {
  const f = await messagesFixture();
  try {
    const applied = readApplied(f.h.store());
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied, groups: applied.groups.map((g) => (g.groupId === groupId ? { ...g, members: [] } : g)) });
    const before = sync(f).length;
    const sent = await f.call('messages.send', { ref: await f.ref(GROUP), text: MARK, quoteRef: '' });
    await f.settled('refused group send');
    assert.equal(sent.state, 'unsupported');
    assert.deepEqual([sync(f).length, await f.h.phoneReads()], [before, []]);
  } finally { await f.cleanup(); }
});

test('MSGR-6.20 AC4: nothing on the group sentSync receive or send path logs text, names, ids or keys', async () => {
  const f = await groupSentFixture();
  const logs = captureLogs();
  try {
    const own = f.h.ctx.aci;
    await f.h.phoneSends([iosGroupVector.json]);
    await f.call('messages.send', { ref: await f.ref(GROUP), text: MARK, quoteRef: '' });
    await f.settled('both directions');
    assert.deepEqual(await rows(f, READING), ['see you at 7'], 'the flows really ran');
    assert.ok((await f.h.phoneReads()).some((d) => d.includes(MARK)), 'the copy really travelled (inside the ciphertext)');
    const secrets = ['see you at 7', MARK, GROUP, READING, groupId, iosGroupId, own];
    assert.deepEqual(logs.calls, [], 'console is never called');
    assert.deepEqual(logs.lines.filter((line) => secrets.some((s) => line.includes(s))), []);
  } finally { logs.restore(); await f.cleanup(); }
  for (const file of ['group-sent-sync.ts']) {
    const source = await readFile(new URL(`../src/main/${file}`, import.meta.url), 'utf8');
    assert.equal(/\bconsole\.|process\.(stdout|stderr)/.test(source), false, `${file} never logs`);
  }
});
async function rows(f, title) { return (await f.transcript(title)).map((r) => r.text); }

test('MSGR-6.20 task 2: an accepted group attachment sends one own-device copy; a received attachment copy records its key only', async () => {
  const a = await attachmentsFixture();
  const logs = captureLogs();
  try {
    const own = a.h.ctx.aci, ref = await a.f.ref(GROUP), path = a.userFile('photo.jpg');
    await writeFile(path, jpegFixture());
    a.dialogs.pickPath = path;
    const answer = await a.call('attachments.pick', { chatRef: ref, caption: '' });
    await a.settled('group attachment sent');
    assert.deepEqual([answer.sent, answer.state], [true, 'queued']);
    const [doc, ...more] = (await a.h.phoneReads()).map((d) => JSON.parse(d));
    assert.deepEqual(more, [], 'ONE copy');
    assert.deepEqual([doc.kind, doc.groupId, doc.content.kind, doc.content.groupId, 'destinationAci' in doc], ['sentSync', groupId, 'attachment', groupId, false]);
    const member = a.f.device(bob), handoff = (await a.f.reads(member)).map((d) => JSON.parse(d.text)).find((d) => d.kind === 'senderKeyDistribution');
    await member.processDistribution(a.f.me(), handoff.distributionMessage);
    const batch = a.f.groupPuts().find((p) => p.status === 200), mine = batch.body.messages.find((m) => m.destinationAci === member.aci);
    assert.deepEqual(doc.content, JSON.parse(await member.groupOpen(a.f.me(), mine.content)), 'the exact attachment document the group batch carries');
    assert.equal(sync(a.f, own).filter((p) => p.status === 200).length, 2, 'the snapshot request and this ONE copy');
    // R7: the same copy as another own device's, a new message: its key only. No row, no pointer, no download.
    const before = { rows: await rows(a.f, GROUP), blobs: a.writes.filter((w) => w.kind === 'blob').length, routes: a.routeCalls.length };
    const stamp = doc.timestamp + 1;
    await a.h.phoneSends([{ ...doc, timestamp: stamp }]);
    assert.deepEqual(await rows(a.f, GROUP), before.rows, 'no row');
    assert.deepEqual([a.writes.filter((w) => w.kind === 'blob').length, a.routeCalls.length], [before.blobs, before.routes], 'no pointer or download request');
    assert.deepEqual(a.h.store().get('profile', 'account-state').versions[`groupsent:${own}:${stamp}`], [stamp, groupId], 'the key is recorded');
    // AC4: neither the file key nor the digest nor a name reached a log.
    const file = doc.content.attachments[0], secrets = [file.key, file.digest, file.attachmentId, own, groupId, GROUP];
    assert.deepEqual(logs.calls, []);
    assert.deepEqual(logs.lines.filter((line) => secrets.some((s) => line.includes(s))), []);
  } finally { logs.restore(); await a.cleanup(); }
});

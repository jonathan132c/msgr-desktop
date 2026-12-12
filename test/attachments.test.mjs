// MSGR-14.10-DESKTOP AC1 + AC2 through the PRODUCTION path: the linked desktop (real encrypted store, outbox, delivery
// session, message path over real libsignal peers, the production attachment service, ports and dispatcher), with only the
// edges controlled (fixtures/attachments/harness.mjs: msgr-server's MSGR-5.1-SERVER routes, the object store behind the
// signed URLs with injectable faults, the OS dialogs, the clock). Every wait is a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chosenFileDeps, writeChosenFile } from '../dist/main/attachment-ports.js';
import { sealChunked, sealedLength } from '../dist/main/attachments-codec.js';
import { createAttachments, storedAttachmentId } from '../dist/main/attachments.js';
import { messageKey } from '../dist/main/account-sync-reducers.js';
import { messageRef } from '../dist/main/search.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, cara, groupId } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { attachmentsFixture, cap, marker, plaintextOf } from './fixtures/attachments/harness.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club', size = 2 * 1_048_576 + 512 * 1024;
const dataDir = (a) => a.h.linked.s.dir;
const onDisk = async (a) => (await scanForSecrets(dataDir(a), [marker])).map((x) => x.path);
const posts = (a) => a.routeCalls.filter((c) => c.method === 'POST').length;
const objectCalls = (a, method) => a.store.calls.filter((c) => c.method === method).length;

test('AC1 picker: the OS-picked file is sealed, uploaded as ciphertext only, and each of Alice\'s devices opens the exact bytes', async () => {
  const a = await attachmentsFixture();
  try {
    const plain = plaintextOf(size), path = a.userFile('field-report.pdf');
    await writeFile(path, plain);
    a.dialogs.pickPath = path;
    const sent = await a.call('attachments.pick', { chatRef: await a.f.ref(ALICE), caption: '' });
    await a.settled('picked + sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    // Exactly one upload slot for the SEALED size, one PUT carrying exactly its signed content-length and no credential.
    assert.deepEqual(a.routeCalls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body)), [{ contentLength: size + 16 * 3 }]);
    const put = a.store.calls.find((c) => c.method === 'PUT');
    assert.deepEqual(Object.keys(put.headers), ['content-length']);
    assert.equal(put.body.length, size + 48);
    for (const n of [1, 2]) {
      const [got] = await a.peerReceives(a.f.device(alice, n));
      assert.ok(got.plaintext.equals(plain), `Alice device ${n} opens the exact plaintext`);
      assert.deepEqual([got.doc.attachments[0].fileName, got.doc.attachments[0].contentType, got.doc.attachments[0].size, got.doc.attachments[0].viewOnce],
        ['field-report.pdf', 'application/pdf', size, false]);
    }
    const [row] = await a.transcript(ALICE);
    assert.deepEqual([row.kind, row.outgoing, row.fileLabel, row.sizeLabel, row.attachmentState, row.messageRef], ['attachment', true, 'field-report.pdf', '2.5 MB', 'sent', sent.messageRef]);
    assert.ok(!a.egress().includes(Buffer.from(marker)), 'no plaintext left this computer');
    assert.deepEqual(await onDisk(a), [], 'no plaintext in the data directory');
  } finally { await a.cleanup(); }
});

for (const [path, name, type] of [['drag and drop', 'scan.pdf', 'application/pdf'], ['paste', 'image.png', 'image/png']]) {
  test(`AC1 ${path}: the renderer-relayed bytes (begin + 3 MiB base64 appends) are sealed in the main process and open at Alice`, async () => {
    const a = await attachmentsFixture();
    try {
      const plain = plaintextOf(size + 7);
      const sent = await a.relay(await a.f.ref(ALICE), name, type, plain);
      await a.settled('relayed + sent');
      assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
      const [got] = await a.peerReceives(a.f.device(alice, 1));
      assert.ok(got.plaintext.equals(plain));
      assert.deepEqual([got.doc.attachments[0].fileName, got.doc.attachments[0].contentType], [name, type]);
      assert.ok(!a.egress().includes(Buffer.from(marker)));
      assert.deepEqual(await onDisk(a), []);
    } finally { await a.cleanup(); }
  });
}

test('AC1 receive: Alice\'s pointer is authorized before decryption, its ciphertext digest-verified and stored sealed; the row is ready, no plaintext lands', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), plain = plaintextOf(size);
    await a.f.pairWith(a1);
    const doc = a.peerUpload(plain, { timestamp: a.h.clock.now - 1000 });
    await a.f.deliver([await a.f.frame(a1, doc)]);
    const [row] = await a.transcript(ALICE);
    assert.deepEqual([row.kind, row.outgoing, row.fileLabel, row.attachmentState], ['attachment', false, 'notes.pdf', 'ready']);
    assert.deepEqual([a.routeCalls.filter((c) => c.method === 'GET').length, objectCalls(a, 'GET')], [1, 1]);
    // Only ciphertext reached the store: one blob under its attachment id; no plaintext anywhere under the data directory.
    assert.deepEqual(a.writes.filter((w) => w.kind === 'blob').map((w) => [w.id, w.size]), [[storedAttachmentId(doc.attachments[0].attachmentId), size + 48]]);
    assert.deepEqual(await onDisk(a), [], 'receiving never writes plaintext automatically');
    assert.deepEqual(await readdir(a.files), [], 'nothing was written outside the store either');
    assert.deepEqual(a.dialogs.saves, [], 'receiving never opens the Save dialog');
    // A redelivery under a new guid renders once and downloads nothing more.
    await a.f.deliver([await a.f.frame(a1, doc)]);
    assert.equal((await a.transcript(ALICE)).length, 1);
    assert.equal(objectCalls(a, 'GET'), 1);
  } finally { await a.cleanup(); }
});

test('AC2 explicit Save writes ONLY the user-chosen file, byte-identical; Cancel writes nothing anywhere', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), plain = plaintextOf(size);
    await a.f.pairWith(a1);
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(plain, { fileName: 'minutes.pdf' }))]);
    const [row] = await a.transcript(ALICE);
    a.dialogs.savePath = null;
    assert.deepEqual(await a.call('attachments.save', { messageRef: row.messageRef }), { schemaVersion: 1, saved: false });
    assert.deepEqual(await readdir(a.files), [], 'cancel wrote nothing');
    assert.deepEqual(await onDisk(a), []);
    a.dialogs.savePath = a.userFile('chosen.pdf');
    assert.deepEqual(await a.call('attachments.save', { messageRef: row.messageRef }), { schemaVersion: 1, saved: true });
    assert.deepEqual(a.dialogs.saves, ['minutes.pdf', 'minutes.pdf'], 'the dialog was prefilled with the file name');
    assert.deepEqual(await readdir(a.files), ['chosen.pdf']);
    assert.ok((await readFile(a.dialogs.savePath)).equals(plain));
    assert.deepEqual(await onDisk(a), [], 'the store still holds no plaintext');
  } finally { await a.cleanup(); }
});

// Saved plaintext is marked as downloaded content, so Gatekeeper / SmartScreen check a peer's x.exe or .app before it opens.
// The platform and the fs / xattr ports are injected, so each OS branch runs on any host; `calls` records every port call.
const savedAt = 1_700_000_000_000, quarantine = `0083;${Math.floor(savedAt / 1000).toString(16)};Messenger Desktop;`;
function chosenPorts(platform, fail = null) {
  const calls = [], files = new Map();
  const deps = { platform, now: () => savedAt,
    write: async (path, data, mode) => { calls.push(['write', path, mode]); if (fail === 'write' && path.endsWith(':Zone.Identifier')) throw new Error('fixture: no stream'); files.set(path, Buffer.from(data)); },
    remove: async (path) => { calls.push(['remove', path]); files.delete(path); },
    run: async (file, args) => { calls.push(['run', file, args]); if (fail === 'run') throw new Error('fixture: xattr failed'); } };
  return { calls, files, deps };
}
test('Save marks the file as downloaded content: win32 writes the Zone.Identifier stream (ZoneId=3) after the file', async () => {
  const p = chosenPorts('win32'), path = 'C:\\Users\\u\\Downloads\\x.exe';
  await writeChosenFile(path, Buffer.from('MZ'), p.deps);
  assert.deepEqual(p.calls, [['write', path, 0o600], ['write', `${path}:Zone.Identifier`, 0o600]]);
  assert.match(p.files.get(`${path}:Zone.Identifier`).toString(), /^\[ZoneTransfer\]\r\nZoneId=3\r\n/);
});
test('Save marks the file as downloaded content: darwin sets com.apple.quarantine on exactly the chosen path (no shell)', async () => {
  const p = chosenPorts('darwin'), path = '/Users/u/Downloads/x.app.zip';
  await writeChosenFile(path, Buffer.from('PK'), p.deps);
  assert.deepEqual(p.calls, [['write', path, 0o600], ['run', '/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantine, path]]]);
});
test('Save on linux writes the file only (no downloaded-content marker exists there: a named gap)', async () => {
  const p = chosenPorts('linux'), path = '/home/u/x.bin';
  await writeChosenFile(path, Buffer.from('ELF'), p.deps);
  assert.deepEqual(p.calls, [['write', path, 0o600]]);
});
test('a marker failure removes the just-written file and rejects (never an unmarked plaintext left behind)', async () => {
  for (const [platform, fail] of [['darwin', 'run'], ['win32', 'write']]) {
    const p = chosenPorts(platform, fail), path = '/chosen/x.exe';
    await assert.rejects(writeChosenFile(path, Buffer.from('MZ'), p.deps), platform);
    assert.deepEqual([p.calls.at(-1), [...p.files.keys()]], [['remove', path], []], platform);
  }
});
test('Save and Try again act only on a live message of a listed chat: a deleted one (pointer + ciphertext still stored) is refused, also when it goes while the Save dialog is open', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    const doc = a.peerUpload(plaintextOf(4096), { fileName: 'gone.pdf', timestamp: a.h.clock.now - 2 }), other = a.peerUpload(plaintextOf(4096), { fileName: 'kept.pdf', timestamp: a.h.clock.now - 1 });
    await a.f.deliver([await a.f.frame(a1, doc), await a.f.frame(a1, other)]);
    const conv = readApplied(a.h.store()).conversations.find((c) => c.kind === 'direct' && c.recipientAci === alice);
    const gone = messageRef(conv.id, messageKey(alice, doc.timestamp)), kept = messageRef(conv.id, messageKey(alice, other.timestamp));
    assert.equal(a.attachments.row(gone)?.state, 'ready', 'downloaded and stored before the delete');
    assert.equal(await a.h.search.deleteMessage(conv.id, messageKey(alice, doc.timestamp)), true);
    a.dialogs.savePath = a.userFile('gone.pdf');
    assert.deepEqual(await a.call('attachments.save', { messageRef: gone }), { schemaVersion: 1, saved: false });
    assert.deepEqual(await a.call('attachments.retry', { messageRef: gone }), { schemaVersion: 1, found: false, state: '' });
    assert.deepEqual([a.dialogs.saves, await readdir(a.files)], [[], []], 'no dialog, nothing written');
    // Deleted while its Save dialog is open: nothing is written once the dialog returns.
    a.dialogs.savePath = a.userFile('kept.pdf');
    a.dialogs.onSave = () => a.h.search.deleteMessage(conv.id, messageKey(alice, other.timestamp));
    assert.deepEqual(await a.call('attachments.save', { messageRef: kept }), { schemaVersion: 1, saved: false });
    assert.deepEqual([a.dialogs.saves, await readdir(a.files)], [['kept.pdf'], []]);
  } finally { await a.cleanup(); }
});
test('AC2 a Save whose quarantine marking fails is refused and leaves no file at the chosen path', async () => {
  const failing = (path, bytes) => writeChosenFile(path, bytes, { ...chosenFileDeps, platform: 'darwin', run: async () => { throw new Error('fixture: xattr failed'); } });
  const a = await attachmentsFixture({ writeChosen: failing });
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(plaintextOf(4096), { fileName: 'x.exe' }))]);
    const [row] = await a.transcript(ALICE);
    a.dialogs.savePath = a.userFile('x.exe');
    await assert.rejects(a.call('attachments.save', { messageRef: row.messageRef }));
    assert.deepEqual(await readdir(a.files), [], 'the unmarked file was removed');
  } finally { await a.cleanup(); }
});
test('AC2 a Save whose write fails part way leaves no partial plaintext at the chosen path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-save-')), path = join(dir, 'x.pdf');
  try {
    const partial = async (p, bytes) => { await writeFile(p, Buffer.from(bytes).subarray(0, 2)); throw new Error('fixture: ENOSPC'); };
    await assert.rejects(writeChosenFile(path, Buffer.from('plaintext'), { ...chosenFileDeps, platform: 'linux', write: partial }));
    assert.deepEqual(await readdir(dir), [], 'the truncated file was removed');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('AC2 a Save whose file cannot even be opened leaves an existing file at the chosen path alone', { skip: process.getuid?.() === 0 && 'root bypasses file modes' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-save-')), path = join(dir, 'x.pdf');
  try {
    await writeFile(path, 'the user\'s own file'); await chmod(path, 0o444);
    await assert.rejects(writeChosenFile(path, Buffer.from('plaintext'), { ...chosenFileDeps, platform: 'linux' }));
    assert.equal(await readFile(path, 'utf8'), 'the user\'s own file', 'a refused open removed nothing');
  } finally { await chmod(path, 0o644).catch(() => undefined); await rm(dir, { recursive: true, force: true }); }
});
test('the production marker really runs on this host: darwin reads back the quarantine xattr it wrote', { skip: process.platform !== 'darwin' && 'darwin only' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-quarantine-')), path = join(dir, 'x.bin');
  try {
    await writeChosenFile(path, Buffer.from('bytes'));
    assert.match(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path], { encoding: 'utf8' }), /^0083;[0-9a-f]+;Messenger Desktop;/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Save over an EXISTING file leaves it owner read/write only (0o600), whatever mode it had before', { skip: process.platform === 'win32' && 'POSIX modes' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-chosen-')), path = join(dir, 'kept.bin');
  try {
    await writeFile(path, 'older'); await chmod(path, 0o644);
    await writeChosenFile(path, Buffer.from('bytes'), { ...chosenFileDeps, platform: 'linux' });
    assert.deepEqual([(await stat(path)).mode & 0o777, await readFile(path, 'utf8')], [0o600, 'bytes']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('AC1 the 100 MiB cap is on the SEALED size: exactly the cap is sent; one byte more is refused before any write or request', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), exact = cap - 16 * 100, path = a.userFile('exact.bin');
    await writeFile(path, Buffer.alloc(0)); await truncate(path, exact + 1);
    a.dialogs.pickPath = path;
    const before = { requests: a.h.requests.length, writes: a.writes.length };
    assert.deepEqual(await a.call('attachments.pick', { chatRef: ref, caption: '' }), { schemaVersion: 1, sent: false, state: 'too-large', messageRef: '' });
    assert.deepEqual(await a.call('attachments.begin', { name: 'big.bin', type: 'application/octet-stream', size: exact + 1 }), { schemaVersion: 1, state: 'too-large', ref: '' });
    assert.deepEqual([a.h.requests.length, a.writes.length, a.store.calls.length], [before.requests, before.writes, 0], 'nothing requested, stored or uploaded');
    await truncate(path, exact);
    const sent = await a.call('attachments.pick', { chatRef: ref, caption: '' });
    await a.settled('cap-sized sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    assert.deepEqual(a.routeCalls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body).contentLength), [cap]);
    assert.equal(a.store.calls.find((c) => c.method === 'PUT').body.length, cap);
  } finally { await a.cleanup(); }
});

test('AC1 interrupted ingest and upload leave no plaintext on disk; a retry of the failed upload re-issues the slot request and the PUT', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), plain = plaintextOf(size);
    // Interrupted ingest: half the bytes, never sent; the app stops.
    const half = await a.call('attachments.begin', { name: 'half.pdf', type: 'application/pdf', size });
    await a.call('attachments.append', { ref: half.ref, bytes: plain.subarray(0, 1_048_576).toString('base64') });
    assert.deepEqual(await onDisk(a), [], 'a half-ingested file left nothing on disk');
    assert.deepEqual([a.writes.length, a.store.calls.length], [0, 0]);
    // Interrupted upload: the object store drops the PUT.
    a.store.faults.put.push('drop');
    const failed = await a.relay(ref, 'retry.pdf', 'application/pdf', plain);
    assert.deepEqual([failed.sent, failed.state], [false, 'failed']);
    assert.deepEqual([posts(a), objectCalls(a, 'PUT'), a.writes.length], [1, 1, 0]);
    assert.deepEqual(await onDisk(a), []);
    // The retry is a fresh transport round, never a local replay: a second slot and a second PUT.
    const retried = await a.call('attachments.send', { ref: failed.staged, chatRef: ref, caption: '' });
    await a.settled('upload retried');
    assert.deepEqual([retried.sent, retried.state, posts(a), objectCalls(a, 'PUT')], [true, 'queued', 2, 2]);
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.ok(got.plaintext.equals(plain));
  } finally { await a.cleanup(); }
});

test('a full staging area refuses a new file ("unavailable") and never evicts a failed upload the renderer still holds a retry ref for', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), one = plaintextOf(4096), two = plaintextOf(5000);
    a.store.faults.put.push('drop', 'drop');
    const first = await a.relay(ref, 'one.pdf', 'application/pdf', one), second = await a.relay(ref, 'two.pdf', 'application/pdf', two);
    assert.deepEqual([first.state, second.state], ['failed', 'failed']);
    const third = await a.relay(ref, 'three.pdf', 'application/pdf', plaintextOf(6000));
    assert.deepEqual(third, { schemaVersion: 1, state: 'unavailable', ref: '' }, 'refused while two failed uploads wait; nothing evicted');
    // Both retained refs still retry once the network works again: neither was dropped.
    const retried = [await a.call('attachments.send', { ref: first.staged, chatRef: ref, caption: '' }), await a.call('attachments.send', { ref: second.staged, chatRef: ref, caption: '' })];
    await a.settled('both retried');
    assert.deepEqual(retried.map((r) => [r.sent, r.state]), [[true, 'queued'], [true, 'queued']]);
    const got = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(got.map((g) => g.doc.attachments[0].fileName).sort(), ['one.pdf', 'two.pdf']);
    // With the slots freed, a new file is taken again.
    assert.equal((await a.call('attachments.begin', { name: 'four.pdf', type: 'application/pdf', size: 10 })).state, 'open');
  } finally { await a.cleanup(); }
});

test('a full staging area evicts an abandoned slot (never sent, or sent into `unavailable`), never the failed upload the renderer can still retry', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), begin = (name) => a.call('attachments.begin', { name, type: 'application/pdf', size: 4096 });
    // Two abandoned ingests (begun, a slice relayed, never sent) must not wedge the staging area.
    for (const name of ['gone-1.pdf', 'gone-2.pdf']) {
      const b = await begin(name);
      await a.call('attachments.append', { ref: b.ref, bytes: plaintextOf(1024).toString('base64') });
    }
    a.store.faults.put.push('drop');
    const failed = await a.relay(ref, 'kept.pdf', 'application/pdf', plaintextOf(4096));
    assert.equal(failed.state, 'failed', 'taken by evicting the oldest abandoned slot');
    // The next file evicts the other abandoned slot, never the failed upload; it is then held too.
    const next = await begin('next.pdf');
    assert.equal(next.state, 'open');
    const retried = await a.call('attachments.send', { ref: failed.staged, chatRef: ref, caption: '' });
    await a.settled('retried');
    assert.deepEqual([retried.sent, retried.state], [true, 'queued'], 'the failed upload survived both evictions');
    const got = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(got.map((g) => g.doc.attachments[0].fileName), ['kept.pdf']);
  } finally { await a.cleanup(); }
});

test('a failed picker send leaves no orphan staged: the renderer holds no ref for it, so it never occupies a slot', async () => {
  const a = await attachmentsFixture();
  try {
    const ref = await a.f.ref(ALICE), path = a.userFile('picked.pdf');
    await writeFile(path, plaintextOf(4096)); a.dialogs.pickPath = path;
    a.store.faults.put.push('drop', 'drop', 'drop');
    assert.equal((await a.call('attachments.pick', { chatRef: ref, caption: '' })).state, 'failed');
    // Two drop/paste uploads that fail must both stay staged (the picker's failed file is not holding a slot).
    const first = await a.relay(ref, 'one.pdf', 'application/pdf', plaintextOf(4096)), second = await a.relay(ref, 'two.pdf', 'application/pdf', plaintextOf(5000));
    assert.deepEqual([first.state, second.state], ['failed', 'failed'], 'both drops were taken and staged');
    for (const r of [first, second]) assert.equal((await a.call('attachments.send', { ref: r.staged, chatRef: ref, caption: '' })).state, 'queued');
    await a.settled('drops retried');
  } finally { await a.cleanup(); }
});

test('AC2 a failed download is "transport", stores nothing that opens, and Try again re-fetches the URL and the ciphertext (counted)', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1), plain = plaintextOf(size);
    await a.f.pairWith(a1);
    a.store.faults.get.push('truncate');
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(plain))]);
    let [row] = await a.transcript(ALICE);
    assert.equal(row.attachmentState, 'transport');
    assert.deepEqual(a.writes.filter((w) => w.kind === 'blob'), [], 'an interrupted download stores nothing');
    assert.deepEqual(await onDisk(a), [], 'and leaves no plaintext');
    a.dialogs.savePath = a.userFile('never.pdf');
    assert.deepEqual(await a.call('attachments.save', { messageRef: row.messageRef }), { schemaVersion: 1, saved: false }, 'nothing to save before it downloaded');
    const before = { urls: a.routeCalls.length, gets: objectCalls(a, 'GET') };
    assert.deepEqual(await a.call('attachments.retry', { messageRef: row.messageRef }), { schemaVersion: 1, found: true, state: 'ready' });
    assert.deepEqual([a.routeCalls.length - before.urls, objectCalls(a, 'GET') - before.gets], [1, 1], 'one fresh download-url + one fresh object GET');
    [row] = await a.transcript(ALICE);
    assert.equal(row.attachmentState, 'ready');
    assert.deepEqual(await a.call('attachments.retry', { messageRef: row.messageRef }), { schemaVersion: 1, found: true, state: 'ready' });
    assert.equal(objectCalls(a, 'GET') - before.gets, 1, 'a ready attachment is never fetched again');
  } finally { await a.cleanup(); }
});

test('AC2 a tampered object is "decrypt" (digest checked before decryption), distinct from transport; Try again goes back to the network', async () => {
  const a = await attachmentsFixture();
  try {
    const a1 = a.f.device(alice, 1);
    await a.f.pairWith(a1);
    a.store.faults.tamper = true;
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(plaintextOf(4096)))]);
    const [row] = await a.transcript(ALICE);
    assert.equal(row.attachmentState, 'decrypt');
    assert.deepEqual(a.writes.filter((w) => w.kind === 'blob'), []);
    const gets = objectCalls(a, 'GET');
    assert.deepEqual(await a.call('attachments.retry', { messageRef: row.messageRef }), { schemaVersion: 1, found: true, state: 'decrypt' });
    assert.equal(objectCalls(a, 'GET'), gets + 1, 'the retry fetched the ciphertext again (nothing local could open)');
    a.store.faults.tamper = false;
    assert.deepEqual(await a.call('attachments.retry', { messageRef: row.messageRef }), { schemaVersion: 1, found: true, state: 'ready' });
  } finally { await a.cleanup(); }
});

test('AC2 offline: a pointer sent while the socket is down is retained in the encrypted outbox and sealed transport goes out on reconnect', async () => {
  const a = await attachmentsFixture();
  try {
    const plain = plaintextOf(8192), puts = () => a.f.puts(alice).filter((p) => p.status === 200).length;
    a.h.disconnect();
    const sent = await a.relay(await a.f.ref(ALICE), 'offline.pdf', 'application/pdf', plain);
    await a.settled('sent offline');
    assert.deepEqual([sent.sent, puts()], [true, 0], 'taken, nothing delivered yet');
    await a.h.reconnect(); await a.settled('reconnected');
    assert.ok(puts() >= 1, 'delivered on reconnect');
    const [got] = await a.peerReceives(a.f.device(alice, 1));
    assert.ok(got.plaintext.equals(plain));
  } finally { await a.cleanup(); }
});

test('the at-rest guard can fail: a plaintext spool written the wrong way (a temp file in the data directory) is found by the same scan', async () => {
  const a = await attachmentsFixture();
  try {
    assert.deepEqual(await onDisk(a), []);
    // The wrong-variant writer the production path never is: a plaintext temp file next to the store.
    await writeFile(`${dataDir(a)}/device-store/attachments/spool.tmp`, plaintextOf(2048));
    assert.equal((await onDisk(a)).length, 1, 'the scan sees plaintext where the production path writes none');
  } finally { await a.cleanup(); }
});

// MSGR-6.13-DESKTOP: this test used to assert that EVERY group chat is unsupported (a named gap). An active member's group now
// takes attachments (test/group-attachments-send.test.mjs); what stays unsupported is a chat that takes none NOW.
test('MSGR-6.13 regression: Note to Self and a group this account is no longer an active member of stay unsupported, with nothing uploaded or written', async () => {
  const a = await attachmentsFixture();
  try {
    const self = await a.relay(await a.f.ref('Note to Self'), 'n.pdf', 'application/pdf', plaintextOf(100));
    assert.deepEqual([self.sent, self.state], [false, 'unsupported']);
    // The synced group no longer lists this account as an active member (a pending one reads the same way).
    const ref = await a.f.ref(GROUP), applied = readApplied(a.h.store());
    await a.h.store().put(syncNamespace, linkedStateRecordId, { ...applied,
      groups: applied.groups.map((g) => (g.groupId === groupId ? { ...g, members: g.members.map((m) => (m.aci === a.h.ctx.aci ? { ...m, role: 'pending' } : m)) } : g)) });
    assert.equal(a.f.messages.attachmentRefused(ref), true, 'the message path says the group takes no attachment now');
    const answer = await a.relay(ref, 'g.pdf', 'application/pdf', plaintextOf(100));
    assert.deepEqual([answer.sent, answer.state], [false, 'unsupported']);
    assert.deepEqual([posts(a), a.store.calls.length, a.writes.length], [0, 0, 0]);
  } finally { await a.cleanup(); }
});

// The receive path's bounds, over the production createAttachments with in-memory fakes at its ports: a Map store, a fixed
// auth, download-url = the attachment id, and the signed GET as each test scripts it. Every wait is settled() or a promise the
// fake resolves; the one network-shaped wait is bounded and named.
const bounded = (promise, name, ms = 5000) => { let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name}: not within ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer)); };
/** An in-memory device store; one passed to two `bare` instances plays a relaunch over the same data. */
function memStore() {
  const records = new Map(), blobs = new Map();
  return { get: (ns, id) => (records.has(`${ns}/${id}`) ? structuredClone(records.get(`${ns}/${id}`)) : undefined),
    put: async (ns, id, v) => { records.set(`${ns}/${id}`, structuredClone(v)); }, putAttachment: async (id, b) => { blobs.set(id, Buffer.from(b)); },
    getAttachment: async (id) => blobs.get(id) ?? null };
}
function bare(get, extra = {}, store = memStore()) {
  const unused = () => { throw new Error('fixture: unused port'); };
  return createAttachments({ store: () => store, auth: () => ({}), routes: { uploadTicket: unused, downloadUrl: async (_auth, id) => `https://objects.test/${id}` },
    transfer: { put: unused, get }, messages: () => null, chats: () => null, live: () => true, dialogs: { pick: unused, saveTo: unused }, readPicked: unused, writeChosen: unused, ...extra });
}
const pointer = (size, files = 1) => ({ kind: 'attachment', timestamp: 1, body: null, expireTimerSeconds: null, attachments: Array.from({ length: files }, () => ({
  attachmentId: randomUUID(), contentType: 'application/pdf', digest: randomBytes(32), key: randomBytes(32), nonce: randomBytes(12), size, viewOnce: false,
  fileName: 'f.pdf', width: null, height: null, duration: null })) });
const newRef = () => randomBytes(16).toString('hex');

test('receive: a pointer declaring more than the sealed 100 MiB cap is refused as "decrypt" before any GET (the read limit stays bounded)', async () => {
  const limits = [], attachments = bare(async (_url, limit) => { limits.push(limit); throw new Error('fixture: offline'); });
  const ref = newRef();
  await attachments.sink().received(ref, pointer(cap), true);
  await attachments.settled();
  assert.deepEqual([limits, attachments.row(ref).state], [[], 'decrypt']);
});

test('receive: incoming downloads run through a bounded queue (2 at once), never one per message all together', async () => {
  let active = 0, peak = 0, calls = 0;
  const attachments = bare(async () => { calls++; active++; peak = Math.max(peak, active); await new Promise((r) => setImmediate(r)); active--; throw new Error('fixture: dropped'); });
  const refs = Array.from({ length: 6 }, newRef);
  for (const ref of refs) await attachments.sink().received(ref, pointer(4096), true);
  await attachments.settled();
  assert.deepEqual([calls, peak], [6, 2], 'every message fetched, at most maxConcurrentDownloads at a time');
  assert.deepEqual(refs.map((r) => attachments.row(r).state), Array(6).fill('transport'));
});

test('receive: one message\'s AUTOMATIC download is bounded (autoDownloadBytes sealed); the rest waits for an explicit Try again', async () => {
  const files = [4096, 4096, 4096].map((n) => { const plain = plaintextOf(n), key = randomBytes(32), nonce = randomBytes(12), sealed = sealChunked(key, nonce, plain);
    return { sealed, file: { attachmentId: randomUUID(), contentType: 'application/pdf', digest: createHash('sha256').update(sealed).digest(), key, nonce, size: n, viewOnce: false,
      fileName: 'f.pdf', width: null, height: null, duration: null } }; });
  const byUrl = new Map(files.map((f) => [`https://objects.test/${f.file.attachmentId}`, f.sealed])), urls = [];
  const attachments = bare(async (url) => { urls.push(url); return Buffer.from(byUrl.get(url)); }, { autoDownloadBytes: 2 * sealedLength(4096) });
  const ref = newRef();
  await attachments.sink().received(ref, { kind: 'attachment', timestamp: 1, body: null, expireTimerSeconds: null, attachments: files.map((f) => f.file) }, true);
  await attachments.settled();
  assert.deepEqual([urls.length, attachments.row(ref).state], [2, 'transport'], 'two files fit the automatic budget; the third is not fetched unasked');
  assert.equal(await attachments.retry(ref), 'ready', 'an explicit Try again fetches the rest');
  assert.deepEqual(urls.slice(2), [`https://objects.test/${files[2].file.attachmentId}`], 'only the file not yet stored was fetched');
});

test('stop(): the in-flight GET is aborted and the message\'s other files are never fetched, so settled() does not wait on the network', async () => {
  const urls = []; let started;
  const first = new Promise((resolve) => { started = resolve; });
  const attachments = bare((url, _limit, signal) => { urls.push(url); started();
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('fixture: aborted')), { once: true })); });
  await attachments.sink().received(newRef(), pointer(4096, 3), true);
  await first;
  attachments.stop();
  await bounded(attachments.settled(), 'settled() after stop()');
  assert.equal(urls.length, 1, 'no further file of the message was requested after stop()');
});

test('receive: a message from a chat that is not accepted (auto = false) fetches NOTHING unasked; it is "transport" until an explicit Try again', async () => {
  const plain = plaintextOf(4096), key = randomBytes(32), nonce = randomBytes(12), sealed = sealChunked(key, nonce, plain);
  const file = { attachmentId: randomUUID(), contentType: 'application/pdf', digest: createHash('sha256').update(sealed).digest(), key, nonce, size: 4096, viewOnce: false,
    fileName: 'f.pdf', width: null, height: null, duration: null };
  const urls = [], attachments = bare(async (url) => { urls.push(url); return Buffer.from(sealed); }), ref = newRef();
  await attachments.sink().received(ref, { kind: 'attachment', timestamp: 1, body: null, expireTimerSeconds: null, attachments: [file] }, false);
  await attachments.settled();
  assert.deepEqual([urls, attachments.row(ref).state], [[], 'transport'], 'the row and its pointers landed; no download-url or object GET');
  assert.equal(await attachments.retry(ref), 'ready', 'the user\'s Try again fetches it');
  assert.equal(urls.length, 1);
});

test('receive: a download cut off by a quit is "transport" after relaunch (not "Downloading…" forever) and Try again fetches it', async () => {
  const plain = plaintextOf(4096), key = randomBytes(32), nonce = randomBytes(12), sealed = sealChunked(key, nonce, plain);
  const file = { attachmentId: randomUUID(), contentType: 'application/pdf', digest: createHash('sha256').update(sealed).digest(), key, nonce, size: 4096, viewOnce: false,
    fileName: 'f.pdf', width: null, height: null, duration: null };
  const store = memStore(), ref = newRef(); let started;
  const first = new Promise((resolve) => { started = resolve; });
  const before = bare((_url, _limit, signal) => { started(); return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('fixture: aborted')), { once: true })); }, {}, store);
  await before.sink().received(ref, { kind: 'attachment', timestamp: 1, body: null, expireTimerSeconds: null, attachments: [file] }, true);
  await first;
  assert.equal(before.row(ref).state, 'downloading', 'in flight in this process');
  before.stop(); await bounded(before.settled(), 'settled() after the quit');
  const urls = [], after = bare(async (url) => { urls.push(url); return Buffer.from(sealed); }, {}, store);
  assert.equal(after.row(ref).state, 'transport', 'no download of this process is behind the persisted state: Try again is offered');
  assert.equal(await after.retry(ref), 'ready');
  assert.deepEqual([urls.length, after.row(ref).state], [1, 'ready']);
});

test('receive: a download whose store write throws is "transport", never left "downloading"', async () => {
  const plain = plaintextOf(4096), key = randomBytes(32), nonce = randomBytes(12), sealed = sealChunked(key, nonce, plain);
  const file = { attachmentId: randomUUID(), contentType: 'application/pdf', digest: createHash('sha256').update(sealed).digest(), key, nonce, size: 4096, viewOnce: false,
    fileName: 'f.pdf', width: null, height: null, duration: null };
  const store = memStore(), ref = newRef();
  store.putAttachment = async () => { throw new Error('fixture: disk full'); };
  const attachments = bare(async () => Buffer.from(sealed), {}, store);
  await attachments.sink().received(ref, { kind: 'attachment', timestamp: 1, body: null, expireTimerSeconds: null, attachments: [file] }, true);
  const shownDownloading = attachments.revision([ref]);
  await attachments.settled();
  assert.equal(attachments.row(ref).state, 'transport');
  assert.ok(attachments.revision([ref]) > shownDownloading, 'the revision moved, so an open transcript repaints the row with Try again');
  assert.equal(await attachments.retry(ref), 'transport', 'the answer and the row agree');
  assert.equal(attachments.row(ref).state, 'transport');
});

test('receive: a pending message request\'s attachment is recorded but never downloaded automatically (no download-url, no GET, nothing stored)', async () => {
  const a = await attachmentsFixture();
  try {
    // The vector's Cara is a BLOCKED request; a newer phone snapshot (the production initial-sync path, as fixtures/requests
    // does) unblocks her, so she is an authorized but NOT accepted sender.
    const state = JSON.parse(vector.snapshot);
    for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = a.h.ctx.aci;
    for (const c of state.conversations) if (c.recipientAci === cara) c.blocked = false;
    await a.h.deliver(await a.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
    const c1 = peerDevice({ aci: cara });
    a.f.accounts.set(cara, [c1]);
    await a.f.pairWith(c1);
    const conv = readApplied(a.h.store()).conversations.find((c) => c.kind === 'direct' && c.recipientAci === cara);
    assert.deepEqual([conv.requestState, conv.blocked], ['pending', false], 'fixture: Cara is an unblocked message request');
    const doc = a.peerUpload(plaintextOf(4096), { timestamp: a.h.clock.now - 1000 });
    await a.f.deliver([await a.f.frame(c1, doc)]);
    const ref = messageRef(conv.id, messageKey(cara, doc.timestamp));
    assert.equal(a.attachments.row(ref)?.state, 'transport', 'the pointer landed, waiting for the user');
    assert.deepEqual([a.routeCalls.filter((c) => c.method === 'GET').length, objectCalls(a, 'GET'), a.writes.filter((w) => w.kind === 'blob').length], [0, 0, 0]);
    // Once accepted (the accept: key, applied locally first as chat-requests.ts emits it), a new file downloads unasked.
    await a.h.account.emit({ v: 1, kind: 'acceptSync', timestamp: a.h.clock.now, peerAci: cara });
    await a.settled('accepted');
    const next = a.peerUpload(plaintextOf(4096), { timestamp: a.h.clock.now - 500 });
    await a.f.deliver([await a.f.frame(c1, next)]);
    assert.equal(a.attachments.row(messageRef(conv.id, messageKey(cara, next.timestamp)))?.state, 'ready');
    assert.equal(a.attachments.row(ref)?.state, 'transport', 'the earlier request-time file still waits for Try again');
  } finally { await a.cleanup(); }
});

test('messages.open: an attachment written in ANOTHER chat leaves this chat\'s revision alone; its own attachment\'s change still moves it', async () => {
  const attachments = bare(async () => { throw new Error('fixture: offline'); }), chatRef = newRef(), mine = newRef();
  await attachments.sink().received(mine, pointer(10), true); await attachments.settled();
  const transcript = { revision: 7, focus: -1, messages: [{ messageRef: mine, text: '', at: 0, outgoing: false }] };
  const handlers = searchBoundary(() => ({ transcript: () => transcript }), () => ({ rows: () => [{ ref: chatRef, title: 'A' }] }), () => 0, () => null, () => attachments);
  const open = () => handlers['messages.open']({ chatRef, messageRef: '' }).revision, before = open();
  await attachments.sink().received(newRef(), pointer(10), true); await attachments.settled();
  assert.equal(open(), before, 'another chat\'s attachment write');
  assert.equal(await attachments.retry(mine), 'transport');
  assert.notEqual(open(), before, 'this chat\'s attachment state change');
});

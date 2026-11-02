// MSGR-14.10-DESKTOP AC1 + AC2 through the PRODUCTION path: the linked desktop (real encrypted store, outbox, delivery
// session, message path over real libsignal peers, the production attachment service, ports and dispatcher), with only the
// edges controlled (fixtures/attachments/harness.mjs: msgr-server's MSGR-5.1-SERVER routes, the object store behind the
// signed URLs with injectable faults, the OS dialogs, the clock). Every wait is a production settled() signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, truncate, writeFile } from 'node:fs/promises';
import { storedAttachmentId } from '../dist/main/attachments.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice } from './fixtures/messages/harness.mjs';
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

test('AC1 a group chat is unsupported for attachments: nothing is uploaded or written', async () => {
  const a = await attachmentsFixture();
  try {
    const answer = await a.relay(await a.f.ref(GROUP), 'g.pdf', 'application/pdf', plaintextOf(100));
    assert.deepEqual([answer.sent, answer.state], [false, 'unsupported']);
    assert.deepEqual([posts(a), a.store.calls.length, a.writes.length], [0, 0, 0]);
  } finally { await a.cleanup(); }
});

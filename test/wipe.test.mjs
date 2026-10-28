// MSGR-12.9-DESKTOP AC1/AC2/AC3: the local wipe over a REAL encrypted device store (production openDeviceStore over the
// controlled secret-store fake): the database key blob goes first, then every record and attachment, behind a
// persistent marker; a restart after an interrupted wipe completes it BEFORE the store can be opened; the pending
// remote-revocation record holds no plaintext. Byte scans use the shared fixtures/fake-secret-store.mjs scanner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceStore, storeDirName } from '../dist/main/device-store.js';
import { completeWipeAtStartup, nodeWipeFs, pendingRevocationFields, pendingRevocationFile, readPendingRevocation,
  recordUnlinkIntent, wipeDeviceState, wipeMarkerFields, wipeMarkerFile, wipeMarkerFormat } from '../dist/main/wipe.js';
import { fakeSecretStore, filesUnder, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';

const canaries = ['WIPE-CANARY-protocol-91d2', 'WIPE-CANARY-session-0b7e', 'WIPE-CANARY-profile-Ada', 'WIPE-CANARY-attachment-5f'];
async function seededStore() {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-wipe-'));
  const secret = fakeSecretStore();
  const opened = await openDeviceStore(dir, secret.store);
  if (!opened.ok) throw new Error(opened.reason);
  await opened.store.put('protocol', 'linked-device', { devicePassword: canaries[0] });
  await opened.store.put('session', 'peer.1', { record: canaries[1] });
  await opened.store.put('profile', 'self', { name: canaries[2] });
  await opened.store.putAttachment('a1', Buffer.from(canaries[3].repeat(16)));
  const key = secret.spy.wrappedKeys[0];
  return { dir, secret, store: opened.store, needles: [...canaries, key, key.toString('hex'), key.toString('base64')],
    cleanup: () => rm(dir, { recursive: true, force: true }) };
}
const relative = async (dir) => (await filesUnder(dir)).map((f) => f.path.slice(dir.length + 1).split('\\').join('/'));
/** A recording fs over the real one; `failAt` makes the nth rm throw (a crash mid-wipe). */
function recordingFs(failAt = -1) {
  const calls = [];
  return { calls, fs: {
    writeAtomic: async (path, text) => { calls.push(['write', path]); await nodeWipeFs.writeAtomic(path, text); },
    rm: async (path, options) => {
      calls.push(['rm', path]);
      if (calls.filter(([op]) => op === 'rm').length === failAt) throw new Error('interrupted');
      await nodeWipeFs.rm(path, options);
    } } };
}

test('AC1: the wipe writes the marker, removes the database key blob FIRST, then the whole store, then the marker', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    assert.ok((await relative(s.dir)).length >= 5, 'the fixture holds key, records and an attachment');
    const rec = recordingFs();
    await wipeDeviceState(s.dir, null, rec.fs);
    const store = join(s.dir, storeDirName);
    assert.deepEqual(rec.calls, [['write', join(s.dir, wipeMarkerFile)], ['rm', join(store, 'key.wrapped')], ['rm', store],
      ['rm', join(s.dir, wipeMarkerFile)]]);
    assert.deepEqual(await relative(s.dir), [], 'nothing of the store, and no marker, remains');
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
    assert.equal(await readPendingRevocation(s.dir), null, 'no remote work recorded when none is owed');
  } finally { await s.cleanup(); }
});
test('AC2: a wipe interrupted after the key blob leaves only unreadable ciphertext plus the marker', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    await assert.rejects(wipeDeviceState(s.dir, null, recordingFs(2).fs), /interrupted/);
    const left = await relative(s.dir);
    assert.ok(left.includes(wipeMarkerFile), 'the marker survives the crash');
    assert.ok(!left.includes(`${storeDirName}/key.wrapped`), 'the database key is already gone');
    assert.ok(left.some((p) => p.endsWith('.rec')), 'ciphertext records are still on disk');
    const reopened = await openDeviceStore(s.dir, s.secret.store);
    assert.deepEqual(reopened, { ok: false, reason: 'key-blob-missing', recoverable: true }, 'the leftover ciphertext can never be opened');
  } finally { await s.cleanup(); }
});
test('AC2: restart after a wipe interrupted BEFORE any deletion completes it before the store can reveal history', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    // A crash right after the marker landed: the whole store, key included, is still on disk.
    await assert.rejects(wipeDeviceState(s.dir, null, recordingFs(1).fs), /interrupted/);
    const before = await openDeviceStore(s.dir, s.secret.store);
    assert.equal(before.ok, true); assert.deepEqual(before.store.get('session', 'peer.1'), { record: canaries[1] }, 'history WOULD be readable');
    before.store.close();
    assert.equal(await completeWipeAtStartup(s.dir), true, 'the startup step found the marker');
    assert.deepEqual(await relative(s.dir), []);
    const after = await openDeviceStore(s.dir, s.secret.store);
    assert.equal(after.ok, true, 'a fresh, empty store opens under a NEW key');
    assert.equal(after.store.get('session', 'peer.1'), undefined); assert.equal(after.store.get('protocol', 'linked-device'), undefined);
    assert.equal(await after.store.getAttachment('a1'), undefined);
    after.store.close();
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
  } finally { await s.cleanup(); }
});
test('AC2: the startup step finishes a marker left with ciphertext residue and is a no-op without a marker', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const untouched = await snapshotTree(s.dir);
    assert.equal(await completeWipeAtStartup(s.dir), false);
    assert.deepEqual(await snapshotTree(s.dir), untouched, 'no marker: not one byte changes');
    await writeFile(join(s.dir, wipeMarkerFile), JSON.stringify({ format: wipeMarkerFormat }));
    await rm(join(s.dir, storeDirName, 'key.wrapped'));
    assert.equal(await completeWipeAtStartup(s.dir), true);
    assert.deepEqual(await relative(s.dir), []);
  } finally { await s.cleanup(); }
});
// Only the marker write fails (disk full, EACCES); `rmFailsOn` names the one rm that is interrupted, if any.
const markerRefused = (rmFailsOn) => ({ writeAtomic: async (path) => { if (path.endsWith(wipeMarkerFile)) throw new Error('disk full'); },
  rm: async (path, options) => { if (rmFailsOn && path.endsWith(rmFailsOn)) throw new Error('interrupted'); await nodeWipeFs.rm(path, options); } });
test('AC2: a marker that cannot be written still deletes key.wrapped and the store, and startup then has nothing to finish', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    await wipeDeviceState(s.dir, null, markerRefused());
    assert.deepEqual(await relative(s.dir), [], 'the store dir, key.wrapped included, is gone and no marker was ever written');
    assert.equal(await completeWipeAtStartup(s.dir), false, 'no marker: startup finds nothing to finish');
    const after = await openDeviceStore(s.dir, s.secret.store);
    assert.equal(after.ok, true, 'only a fresh, empty store under a NEW key can open');
    assert.equal(after.store.get('session', 'peer.1'), undefined); assert.equal(after.store.get('protocol', 'linked-device'), undefined);
    after.store.close();
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
  } finally { await s.cleanup(); }
});
test('AC2: with no marker, a wipe interrupted after key.wrapped rejects and leaves only unopenable ciphertext (not finished at startup)', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    await assert.rejects(wipeDeviceState(s.dir, null, markerRefused(storeDirName)), /interrupted/, 'the caller sees the failure');
    const left = await relative(s.dir);
    assert.ok(!left.includes(wipeMarkerFile) && !left.includes(`${storeDirName}/key.wrapped`), 'no marker, and the key is already gone');
    assert.ok(left.some((p) => p.endsWith('.rec')), 'ciphertext records are still on disk');
    assert.equal(await completeWipeAtStartup(s.dir), false, 'the marker covers an interruption only if it was written');
    assert.deepEqual(await openDeviceStore(s.dir, s.secret.store), { ok: false, reason: 'key-blob-missing', recoverable: true }, 'the leftover can never be opened');
  } finally { await s.cleanup(); }
});
test('a wipe that can neither write its marker nor delete key.wrapped rejects, so the caller reports it failed', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    await assert.rejects(wipeDeviceState(s.dir, null, markerRefused('key.wrapped')), /interrupted/);
    assert.equal(await completeWipeAtStartup(s.dir), false, 'the one uncovered case: no marker, key still present');
  } finally { await s.cleanup(); }
});
test('AC3: an owed remote revocation is recorded as exactly {format, deviceId}, with no plaintext', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    await wipeDeviceState(s.dir, 4);
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile], 'the record is the only file left');
    const record = JSON.parse(await readFile(join(s.dir, pendingRevocationFile), 'utf8'));
    assert.deepEqual(Object.keys(record), [...pendingRevocationFields]);
    assert.deepEqual(record, { format: 'msgr-pending-revocation/1', deviceId: 4 });
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 4 });
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
    for (const bad of [1, 0, 2.5, NaN]) await assert.rejects(wipeDeviceState(s.dir, bad), /wipe refused/);
  } finally { await s.cleanup(); }
});
test('AC2: a confirmed unlink\'s intent marker deletes nothing, and startup turns it into an owed revocation plus the full wipe', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const rec = recordingFs();
    await recordUnlinkIntent(s.dir, 4, rec.fs);
    assert.deepEqual(rec.calls, [['write', join(s.dir, wipeMarkerFile)]], 'the intent writes the marker only');
    const marker = JSON.parse(await readFile(join(s.dir, wipeMarkerFile), 'utf8'));
    assert.deepEqual(Object.keys(marker), [...wipeMarkerFields]); assert.deepEqual(marker, { format: wipeMarkerFormat, deviceId: 4 });
    for (const bad of [1, 0, 2.5, NaN, '4']) await assert.rejects(recordUnlinkIntent(s.dir, bad), /wipe refused/);
    assert.equal(await completeWipeAtStartup(s.dir), true);
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile], 'only the {format, deviceId} record survives');
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 4 });
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
  } finally { await s.cleanup(); }
});
test('AC3: a wipe interrupted between its marker and the pending record still records the owed revocation at startup', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const failing = { ...nodeWipeFs, writeAtomic: async (path, text) => {
      if (path.endsWith(pendingRevocationFile)) throw new Error('interrupted');
      await nodeWipeFs.writeAtomic(path, text);
    } };
    await assert.rejects(wipeDeviceState(s.dir, 5, failing), /interrupted/);
    assert.equal(await readPendingRevocation(s.dir), null, 'the crash landed before the record');
    assert.equal(await completeWipeAtStartup(s.dir), true);
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 5 });
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile]);
  } finally { await s.cleanup(); }
});
test('AC3: a revocation owed for an unknown device id (unlink over an unreadable store) is recorded as deviceId null, also after a crash', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const failing = { ...nodeWipeFs, writeAtomic: async (path, text) => {
      if (path.endsWith(pendingRevocationFile)) throw new Error('interrupted');
      await nodeWipeFs.writeAtomic(path, text);
    } };
    await assert.rejects(wipeDeviceState(s.dir, 'unknown', failing), /interrupted/);
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, wipeMarkerFile), 'utf8')), { format: wipeMarkerFormat, deviceId: null });
    assert.equal(await completeWipeAtStartup(s.dir), true);
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile]);
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, pendingRevocationFile), 'utf8')), { format: 'msgr-pending-revocation/1', deviceId: null });
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: null });
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
    await assert.rejects(wipeDeviceState(s.dir, 'other'), /wipe refused/);
  } finally { await s.cleanup(); }
});
test('AC2: an off-schema marker still completes the wipe but records nothing owed', async () => {
  for (const text of ['', '{', '{"format":"msgr-wipe/1","deviceId":1}', '{"deviceId":4,"format":"msgr-wipe/1"}',
    '{"format":"msgr-wipe/1","deviceId":4,"x":1}', '{"format":"other","deviceId":4}', '{"format":"msgr-wipe/1","deviceId":"4"}']) {
    const s = await seededStore();
    try {
      s.store.close();
      await writeFile(join(s.dir, wipeMarkerFile), text);
      assert.equal(await completeWipeAtStartup(s.dir), true, text);
      assert.deepEqual(await relative(s.dir), [], text);
    } finally { await s.cleanup(); }
  }
});
test('AC3: an off-schema pending-revocation file reads as nothing owed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-wipe-pending-'));
  try {
    for (const text of ['{', '[]', '{"format":"msgr-pending-revocation/1"}', '{"deviceId":3,"format":"msgr-pending-revocation/1"}',
      '{"format":"msgr-pending-revocation/1","deviceId":3,"password":"x"}', '{"format":"other","deviceId":3}', '{"format":"msgr-pending-revocation/1","deviceId":"3"}']) {
      await writeFile(join(dir, pendingRevocationFile), text);
      assert.equal(await readPendingRevocation(dir), null, text);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

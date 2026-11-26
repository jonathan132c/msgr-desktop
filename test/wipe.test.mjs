// MSGR-12.9-DESKTOP AC1/AC2/AC3: the local wipe over a REAL encrypted device store (production openDeviceStore over the
// controlled secret-store fake): the database key blob goes first, then every record and attachment, behind a
// persistent marker; a restart after an interrupted wipe completes it BEFORE the store can be opened; the pending
// remote-revocation record holds no plaintext. Byte scans use the shared fixtures/fake-secret-store.mjs scanner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openDeviceStore, storeDirName } from '../dist/main/device-store.js';
import { readStories, storiesEnabled, storiesFormat, storiesNamespace, storyRecordId, storiesSettingsId, storiesSettingsFormat } from '../dist/main/stories.js';
import { storedStory } from './fixtures/stories/stories-ui.mjs';
import { profileFormat, profileNamespace, profileRecordId } from '../dist/main/profile.js';
import { completeWipeAtStartup, nodeWipeFs, pendingRevocationFields, pendingRevocationFile, readPendingRevocation,
  recordUnlinkIntent, wipeDeviceState, wipeMarkerFields, wipeMarkerFile, wipeMarkerFormat, writeAtomic } from '../dist/main/wipe.js';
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
  // MSGR-15.18: profiles live in the per-record inbox namespace, including the key and decoded picture. The same wipe owns all.
  await opened.store.put(profileNamespace, profileRecordId('11111111-1111-4111-8111-111111111111'), { format: profileFormat,
    key: Buffer.alloc(32, 0x51).toString('base64'), updatedAt: 'v1', name: canaries[2], about: '', avatar: { width: 1, height: 1, rgba: 'AQID/w==' } });
  await opened.store.putAttachment('a1', Buffer.from(canaries[3].repeat(16)));
  const key = secret.spy.wrappedKeys[0];
  return { dir, secret, store: opened.store, needles: [...canaries, key, key.toString('hex'), key.toString('base64')],
    cleanup: () => rm(dir, { recursive: true, force: true }) };
}
const relative = async (dir) => (await filesUnder(dir)).map((f) => f.path.slice(dir.length + 1).split('\\').join('/'));

test('MSGR-23.4: the shared wipe removes sealed story and local switch records; reopening has neither', async () => {
  const s = await seededStore(), author = '00000000-0000-4000-8000-000000000001', timestamp = 1_800_000_000_000;
  try {
    await s.store.put(storiesNamespace, storyRecordId(author, timestamp), { format: storiesFormat, ...storedStory({ authorAci: author, timestamp }) });
    await s.store.put(storiesNamespace, storiesSettingsId, { format: storiesSettingsFormat, enabled: false });
    assert.equal(readStories(s.store).length, 1); assert.equal(storiesEnabled(s.store), false);
    assert.deepEqual(await scanForSecrets(s.dir, [author, 'quartz-story-canary', storiesSettingsFormat]), [], 'all story state is sealed at rest');
    s.store.close();
    await wipeDeviceState(s.dir, null);
    const fresh = await openDeviceStore(s.dir, s.secret.store);
    assert.equal(fresh.ok, true);
    try {
      assert.deepEqual(readStories(fresh.store), []);
      assert.equal(fresh.store.get(storiesNamespace, storiesSettingsId), undefined);
      assert.equal(storiesEnabled(fresh.store), true, 'a new link gets the default; the previous local preference is gone');
    } finally { fresh.store.close(); }
  } finally { s.store.close(); await s.cleanup(); }
});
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

// MSGR-11.115-DESKTOP: observe the low-level operations of the SAME writer nodeWipeFs uses, rather than replacing it
// with a fake atomic-write algorithm. These signals bound waits on actual effects; no fixed sleeps or microtask ticks.
// The directory sync is platform-conditional (skipped only on win32), so every non-win32 case pins its platform and the
// suite reads the same on any CI OS.
const posix = 'linux';
const atomicStages = ['temp.open', 'temp.write', 'temp.sync', 'temp.close', 'rename', 'directory.open', 'directory.sync', 'directory.close'];
const atomicEvents = atomicStages.flatMap((stage) => [stage, `${stage}.done`]);
const atomicDir = join('profile', 'nested');
const atomicPath = join(atomicDir, wipeMarkerFile);
function signal() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
async function within(promise, name) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`timed out waiting for ${name}`)), 5_000);
    })]);
  } finally { clearTimeout(timeout); }
}
function barrier() {
  const entered = signal(), released = signal();
  return { entered: entered.promise, release: released.resolve,
    wait: async () => { entered.resolve(); await released.promise; } };
}
function atomicFs({ failAt, code = 'EIO', barriers = {} } = {}) {
  const calls = [], completed = [], events = [], acquired = [], opens = [], writes = [], renames = [];
  const error = Object.assign(new Error('atomic write refused'), { code });
  const operation = async (stage) => {
    calls.push(stage); events.push(stage);
    if (barriers[stage]) await barriers[stage].wait();
    if (stage === failAt) throw error;
    completed.push(stage); events.push(`${stage}.done`);
  };
  return { calls, completed, events, acquired, opens, writes, renames, error, fs: {
    open: async (path, flags, mode) => {
      const kind = flags === 'w' ? 'temp' : 'directory';
      opens.push([path, flags, mode]);
      await operation(`${kind}.open`); acquired.push(kind);
      return {
        writeFile: async (text, encoding) => { writes.push([text, encoding]); await operation(`${kind}.write`); },
        sync: () => operation(`${kind}.sync`), close: () => operation(`${kind}.close`),
      };
    },
    rename: async (from, to) => { renames.push([from, to]); await operation('rename'); },
  } };
}
/** Release sync and close separately, then compare the final operation order (including consumer completion). */
async function driveDirectoryBarriers(start) {
  const syncing = barrier(), closing = barrier();
  const f = atomicFs({ barriers: { 'directory.sync': syncing, 'directory.close': closing } });
  const outcome = start(f).then(() => { f.events.push('complete'); return { ok: true }; }, (error) => ({ ok: false, error }));
  try {
    await within(syncing.entered, 'directory sync entry'); syncing.release();
    await within(closing.entered, 'directory close entry'); closing.release();
  } finally {
    syncing.release(); closing.release();
    const result = await within(outcome, 'atomic writer and consumer completion');
    if (!result.ok) throw result.error;
  }
  return f;
}
/** Real file write + rename, failing only the selected record's directory sync after the destination is visible. */
function directorySyncRefused(target, code = 'EIO') {
  const error = Object.assign(new Error('directory sync refused'), { code });
  const state = { failures: 0 };
  return { error, state, fs: { ...nodeWipeFs, writeAtomic: (path, text) => writeAtomic(path, text, {
    rename,
    open: async (file, flags, mode) => {
      const handle = await open(file, flags, mode);
      return flags === 'r' && path === target ? {
        writeFile: (value, encoding) => handle.writeFile(value, encoding),
        sync: async () => { state.failures++; throw error; }, close: () => handle.close(),
      } : handle;
    },
  }, posix) } };
}

test('MSGR-11.115 R1: production writeAtomic syncs the temporary file, renames, then syncs and closes the parent directory', async () => {
  assert.equal(nodeWipeFs.writeAtomic, writeAtomic, 'production uses the writer under test directly');
  const f = atomicFs(), text = JSON.stringify({ format: wipeMarkerFormat, deviceId: 4 });
  await writeAtomic(atomicPath, text, f.fs, posix);
  assert.deepEqual(f.events, atomicEvents, 'every operation completes before the next one starts');
  assert.deepEqual(f.opens, [[`${atomicPath}.tmp`, 'w', 0o600], [dirname(atomicPath), 'r', undefined]]);
  assert.deepEqual(f.writes, [[text, 'utf8']]);
  assert.deepEqual(f.renames, [[`${atomicPath}.tmp`, atomicPath]]);
});
test('MSGR-11.115 R2: atomic writer completion waits for directory sync and close independently', async () => {
  const f = await driveDirectoryBarriers((f) => writeAtomic(atomicPath, 'marker', f.fs, posix));
  assert.deepEqual(f.events, [...atomicEvents, 'complete']);
});
test('MSGR-11.115 R2: recordUnlinkIntent completes only after the production writer finishes directory sync and close', async () => {
  const f = await driveDirectoryBarriers((f) => recordUnlinkIntent(atomicDir, 4, {
    writeAtomic: (path, text) => writeAtomic(path, text, f.fs, posix),
    rm: async () => { assert.fail('an unlink intent deletes nothing'); },
  }));
  assert.deepEqual(f.events, [...atomicEvents, 'complete']);
  assert.deepEqual(f.writes, [[JSON.stringify({ format: wipeMarkerFormat, deviceId: 4 }), 'utf8']]);
});
test('MSGR-11.115 R2: wipe deletion starts only after the marker writer finishes directory sync and close', async () => {
  const f = await driveDirectoryBarriers((f) => wipeDeviceState(atomicDir, null, {
    writeAtomic: (path, text) => writeAtomic(path, text, f.fs, posix),
    rm: async (path, options) => { f.events.push(['rm', path, options]); },
  }));
  assert.deepEqual(f.events, [...atomicEvents,
    ['rm', join(atomicDir, storeDirName, 'key.wrapped'), { force: true }],
    ['rm', join(atomicDir, storeDirName), { recursive: true, force: true }],
    ['rm', atomicPath, { force: true }], 'complete']);
  assert.deepEqual(f.writes, [[JSON.stringify({ format: wipeMarkerFormat }), 'utf8']]);
});

const atomicFailures = [
  ['temp.open', ['temp.open']],
  ['temp.write', ['temp.open', 'temp.write', 'temp.close']],
  ['temp.sync', ['temp.open', 'temp.write', 'temp.sync', 'temp.close']],
  ['temp.close', atomicStages.slice(0, 4)],
  ['rename', atomicStages.slice(0, 5)],
  ['directory.open', atomicStages.slice(0, 6)],
  ['directory.sync', atomicStages],
  ['directory.close', atomicStages],
];
// MSGR-11.136-DESKTOP: a file system that cannot fsync a directory at all (EPERM, EINVAL, ENOTSUP on the directory step)
// is tolerated like the win32 skip, so it can never block the startup wipe on every launch; EIO there still rejects.
const directoryUnsupported = ['EPERM', 'EINVAL', 'ENOTSUP'];
for (const [failAt, expected] of atomicFailures) {
  test(`MSGR-11.115 R3: ${failAt} EIO rejects completion, attempts handle cleanup and stops later operations`, async () => {
    const f = atomicFs({ failAt, code: 'EIO' });
    await assert.rejects(writeAtomic(atomicPath, 'marker', f.fs, posix), (error) => error === f.error);
    assert.deepEqual(f.calls, expected);
    assert.deepEqual(f.completed, expected.filter((stage) => stage !== failAt));
    assert.deepEqual(f.calls.filter((stage) => stage.endsWith('.close')), f.acquired.map((kind) => `${kind}.close`),
      'closure is attempted for each acquired handle, including after write or sync failure');
  });
  if (!failAt.startsWith('directory.')) continue;
  for (const code of directoryUnsupported) {
    test(`MSGR-11.136 R3: ${failAt} ${code} resolves after the rename, still attempting handle cleanup`, async () => {
      const f = atomicFs({ failAt, code });
      await writeAtomic(atomicPath, 'marker', f.fs, posix);
      assert.deepEqual(f.calls, expected, 'the temp sequence and rename completed; nothing runs after the directory step');
      assert.deepEqual(f.completed, expected.filter((stage) => stage !== failAt));
      assert.deepEqual(f.calls.filter((stage) => stage.endsWith('.close')), f.acquired.map((kind) => `${kind}.close`),
        'closure is attempted for each acquired handle');
    });
  }
}
test('MSGR-11.115 R3: directory sync EIO after a real rename leaves the destination intact while rejecting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-wipe-durability-'));
  try {
    const path = join(dir, wipeMarkerFile), text = JSON.stringify({ format: wipeMarkerFormat, deviceId: 4 });
    await writeFile(path, 'old marker');
    const failure = directorySyncRefused(path, 'EIO');
    await assert.rejects(recordUnlinkIntent(dir, 4, failure.fs), (error) => error === failure.error);
    assert.equal(await readFile(path, 'utf8'), text, 'the failed durability step does not undo the rename');
    assert.deepEqual(await relative(dir), [wipeMarkerFile], 'no temporary file remains after rename');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
// win32: a directory handle cannot be fsynced there (libuv FlushFileBuffers on a read-only directory handle fails with
// EPERM), so the writer skips ONLY the directory step on win32. Modelled here by a directory open that refuses with EPERM.
test('MSGR-11.115 R5: on win32 writeAtomic syncs the temporary file and renames it, never opening the directory', async () => {
  const f = atomicFs({ failAt: 'directory.open', code: 'EPERM' }), text = JSON.stringify({ format: wipeMarkerFormat, deviceId: 4 });
  await writeAtomic(atomicPath, text, f.fs, 'win32');
  assert.deepEqual(f.events, atomicEvents.slice(0, atomicEvents.indexOf('rename.done') + 1));
  assert.deepEqual(f.opens, [[`${atomicPath}.tmp`, 'w', 0o600]], 'only the temporary file is opened');
  assert.deepEqual(f.renames, [[`${atomicPath}.tmp`, atomicPath]]);
});
/** The real writer over the real file system on win32, with a directory open that refuses with EPERM as Windows would. */
function win32Fs() {
  const state = { directoryOpens: 0 };
  const lowLevel = { rename, open: async (file, flags, mode) => {
    if (flags === 'r') { state.directoryOpens++; throw Object.assign(new Error('directory handle refused'), { code: 'EPERM' }); }
    return open(file, flags, mode);
  } };
  return { state, fs: { ...nodeWipeFs, writeAtomic: (path, text) => writeAtomic(path, text, lowLevel, 'win32') } };
}
test('MSGR-11.115 R5: on win32 the unlink intent, an owed wipe and the startup wipe all complete', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const w = win32Fs();
    await recordUnlinkIntent(s.dir, 4, w.fs);
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, wipeMarkerFile), 'utf8')), { format: wipeMarkerFormat, deviceId: 4 });
    assert.equal(await completeWipeAtStartup(s.dir, w.fs), true, 'startup records the owed revocation and deletes the store');
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile]);
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 4 });
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
    assert.equal(w.state.directoryOpens, 0, 'no directory handle was opened on win32');
  } finally { await s.cleanup(); }
  const t = await seededStore();
  try {
    t.store.close();
    const w = win32Fs();
    await wipeDeviceState(t.dir, 5, w.fs);
    assert.deepEqual(await relative(t.dir), [pendingRevocationFile], 'store and marker gone, the owed revocation recorded');
    assert.deepEqual(await readPendingRevocation(t.dir), { deviceId: 5 });
    assert.deepEqual(await scanForSecrets(t.dir, t.needles), []);
    assert.equal(w.state.directoryOpens, 0);
  } finally { await t.cleanup(); }
});
test('MSGR-11.115 R4: default nodeWipeFs creates and replaces the unlink marker with its exact schema', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-wipe-durability-'));
  try {
    for (const deviceId of [4, 5]) {
      await recordUnlinkIntent(dir, deviceId);
      const marker = JSON.parse(await readFile(join(dir, wipeMarkerFile), 'utf8'));
      assert.deepEqual(Object.keys(marker), [...wipeMarkerFields]);
      assert.deepEqual(marker, { format: wipeMarkerFormat, deviceId });
      assert.deepEqual(await relative(dir), [wipeMarkerFile]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('MSGR-11.115 R4: marker directory-sync failure still permits the existing key-first deletion', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const failure = directorySyncRefused(join(s.dir, wipeMarkerFile)), calls = [];
    await wipeDeviceState(s.dir, null, { ...failure.fs, rm: async (path, options) => {
      calls.push(path); await nodeWipeFs.rm(path, options);
    } });
    assert.equal(failure.state.failures, 1, 'the marker directory-sync failure was reached');
    assert.deepEqual(calls, [join(s.dir, storeDirName, 'key.wrapped'), join(s.dir, storeDirName), join(s.dir, wipeMarkerFile)]);
    assert.deepEqual(await relative(s.dir), []);
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
  } finally { await s.cleanup(); }
});
test('MSGR-11.115 R4: pending-record directory-sync failure retains the marker, rejects, and startup retries the owed revocation', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    const failure = directorySyncRefused(join(s.dir, pendingRevocationFile));
    await assert.rejects(wipeDeviceState(s.dir, 5, failure.fs), (error) => error === failure.error);
    assert.deepEqual(await relative(s.dir), [wipeMarkerFile, pendingRevocationFile].sort());
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, wipeMarkerFile), 'utf8')), { format: wipeMarkerFormat, deviceId: 5 });
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, pendingRevocationFile), 'utf8')),
      { format: 'msgr-pending-revocation/1', deviceId: 5 });
    assert.equal(await completeWipeAtStartup(s.dir), true);
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile]);
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 5 });
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
  } finally { await s.cleanup(); }
});
test('MSGR-11.115 R4: startup pending-record directory-sync failure prevents deletion until a durable retry succeeds', async () => {
  const s = await seededStore();
  try {
    s.store.close();
    await recordUnlinkIntent(s.dir, 4);
    const before = await snapshotTree(join(s.dir, storeDirName)), calls = [];
    const failure = directorySyncRefused(join(s.dir, pendingRevocationFile));
    await assert.rejects(completeWipeAtStartup(s.dir, { ...failure.fs, rm: async (path, options) => {
      calls.push(path); await nodeWipeFs.rm(path, options);
    } }), (error) => error === failure.error);
    assert.deepEqual(calls, [], 'startup stops before deleting the key or any store file');
    assert.deepEqual(await snapshotTree(join(s.dir, storeDirName)), before);
    assert.deepEqual(JSON.parse(await readFile(join(s.dir, wipeMarkerFile), 'utf8')), { format: wipeMarkerFormat, deviceId: 4 });
    assert.equal(await completeWipeAtStartup(s.dir), true);
    assert.deepEqual(await relative(s.dir), [pendingRevocationFile]);
    assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 4 });
    assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
  } finally { await s.cleanup(); }
});

for (const code of directoryUnsupported) {
  test(`MSGR-11.136 N1: ${code} on every directory fsync never blocks the startup wipe`, async () => {
    const s = await seededStore();
    try {
      s.store.close();
      await recordUnlinkIntent(s.dir, 4);
      const failure = directorySyncRefused(join(s.dir, pendingRevocationFile), code), calls = [];
      assert.equal(await completeWipeAtStartup(s.dir, { ...failure.fs, rm: async (path, options) => {
        calls.push(path); await nodeWipeFs.rm(path, options);
      } }), true, 'the interrupted wipe is finished at this launch');
      assert.equal(failure.state.failures, 1, 'the pending record\'s directory fsync was refused');
      assert.deepEqual(calls, [join(s.dir, storeDirName, 'key.wrapped'), join(s.dir, storeDirName), join(s.dir, wipeMarkerFile)]);
      assert.deepEqual(await relative(s.dir), [pendingRevocationFile]);
      const record = JSON.parse(await readFile(join(s.dir, pendingRevocationFile), 'utf8'));
      assert.deepEqual(Object.keys(record), [...pendingRevocationFields]);
      assert.deepEqual(record, { format: 'msgr-pending-revocation/1', deviceId: 4 });
      assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
    } finally { await s.cleanup(); }
  });
  test(`MSGR-11.136 N2: ${code} on the pending record's directory fsync still completes an owed wipe`, async () => {
    const s = await seededStore();
    try {
      s.store.close();
      const failure = directorySyncRefused(join(s.dir, pendingRevocationFile), code);
      await wipeDeviceState(s.dir, 5, failure.fs);
      assert.equal(failure.state.failures, 1);
      assert.deepEqual(await relative(s.dir), [pendingRevocationFile], 'store and marker gone, the owed revocation recorded');
      assert.deepEqual(await readPendingRevocation(s.dir), { deviceId: 5 });
      assert.deepEqual(await scanForSecrets(s.dir, s.needles), []);
    } finally { await s.cleanup(); }
  });
  test(`MSGR-11.136 N3: ${code} on the marker's directory fsync still records the unlink intent`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'msgr-wipe-durability-'));
    try {
      const path = join(dir, wipeMarkerFile);
      await writeFile(path, 'old marker');
      const failure = directorySyncRefused(path, code);
      await recordUnlinkIntent(dir, 4, failure.fs);
      assert.equal(failure.state.failures, 1);
      const marker = JSON.parse(await readFile(path, 'utf8'));
      assert.deepEqual(Object.keys(marker), [...wipeMarkerFields]);
      assert.deepEqual(marker, { format: wipeMarkerFormat, deviceId: 4 });
      assert.deepEqual(await relative(dir), [wipeMarkerFile], 'no temporary file remains after rename');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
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
    assert.equal(after.store.get(profileNamespace, profileRecordId('11111111-1111-4111-8111-111111111111')), undefined, 'MSGR-15.18: no profile or profile key survives');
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

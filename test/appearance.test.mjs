// MSGR-16.5-DESKTOP AC1 (main process): this computer's appearance record over a REAL encrypted device store (openDeviceStore
// with the controlled OS-secret-store fake), through the production appearance.ts service. A relaunch is a store close +
// reopen and a fresh service. Asserted: Match system by default (absent record, closed store, off-schema record), an explicit
// Light / Dark persists across a relaunch, the relayed mode is re-derived (anything else refused LOUDLY with nothing written),
// an off-schema record is never overwritten (the sealed files byte-identical), writes are serialized, nothing is plaintext.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appearanceFormat, appearanceModes, appearanceNamespace, appearanceRecordId, createAppearance, defaultAppearance, isAppearanceMode } from '../dist/main/appearance.js';
import { openDeviceStore } from '../dist/main/device-store.js';
import { fakeSecretStore, scanForSecrets, snapshotTree } from './fixtures/fake-secret-store.mjs';

const scratch = async (t) => { const dir = await mkdtemp(join(tmpdir(), 'msgr-appearance-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };

/** One launch: the store opened through the production path and a fresh appearance service over it. */
async function launch(dataDir, secretStore) {
  const opened = await openDeviceStore(dataDir, secretStore);
  assert.equal(opened.ok, true, 'the store opens');
  const box = { store: opened.store };
  const appearance = createAppearance({ store: () => box.store });
  return { store: opened.store, box, appearance, close: async () => { await appearance.settled(); opened.store.close(); } };
}

test('the closed set and the default: System, Light, Dark; Match system unless chosen', () => {
  assert.deepEqual([...appearanceModes], ['system', 'light', 'dark']);
  assert.equal(defaultAppearance, 'system');
  assert.deepEqual(['system', 'light', 'dark', 'Dark', 'blue', '', null, 1].map(isAppearanceMode), [true, true, true, false, false, false, false, false]);
});

test('AC1: a fresh install follows the OS (system); an explicit Dark persists across a relaunch, then Light, then Match system', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  assert.equal(first.appearance.restore(), 'system', 'nothing stored yet: Match system');
  assert.equal(first.store.get(appearanceNamespace, appearanceRecordId), undefined);
  assert.equal(await first.appearance.save('dark'), true);
  assert.deepEqual(first.store.get(appearanceNamespace, appearanceRecordId), { format: appearanceFormat, mode: 'dark' }, 'exactly {format, mode}');
  await first.close();
  const second = await launch(dataDir, secretStore);
  try {
    assert.equal(second.appearance.restore(), 'dark', 'the relaunch restores Dark');
    assert.equal(await second.appearance.save('light'), true);
  } finally { await second.close(); }
  const third = await launch(dataDir, secretStore);
  try {
    assert.equal(third.appearance.restore(), 'light');
    assert.equal(await third.appearance.save('system'), true);
    assert.equal(third.appearance.restore(), 'system', 'Match system is a stored choice too');
  } finally { await third.close(); }
  assert.deepEqual(await scanForSecrets(dataDir, [appearanceFormat]), [], 'at rest the record is ciphertext');
});

test('AC1 failure boundary: a mode outside the closed set is refused loudly and writes nothing', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const l = await launch(dataDir, secretStore);
  try {
    await l.appearance.save('dark');
    await l.appearance.settled();
    const before = await snapshotTree(dataDir);
    for (const mode of ['blue', 'Dark', '', ' dark', 'system ', 'auto', '__proto__']) await assert.rejects(l.appearance.save(mode), /appearance refused/, mode);
    await l.appearance.settled();
    assert.deepEqual(await snapshotTree(dataDir), before, 'no byte of the store moved');
    assert.equal(l.appearance.restore(), 'dark');
  } finally { await l.close(); }
});

test('AC1 failure boundary: a closed store restores Match system and saves nothing (saved: false), never throwing', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const l = await launch(dataDir, secretStore);
  try {
    await l.appearance.save('dark');
    l.box.store = null; // closed / wiping
    assert.equal(l.appearance.restore(), 'system');
    assert.equal(await l.appearance.save('light'), false);
    l.box.store = l.store;
    assert.equal(l.appearance.restore(), 'dark', 'the closed-store save wrote nothing');
  } finally { await l.close(); }
});

test('AC1 failure boundary: a store handle closed in place fails closed and leaves its sealed files unchanged', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const l = await launch(dataDir, secretStore);
  await l.appearance.save('dark');
  await l.close(); // the port still points at the now-closed handle, whose get() throws
  const before = await snapshotTree(dataDir);
  assert.equal(l.appearance.restore(), 'system');
  assert.equal(await l.appearance.save('light'), false);
  await l.appearance.settled();
  assert.deepEqual(await snapshotTree(dataDir), before);
});

test('AC1 failure boundary: an off-schema record fails closed to Match system and is never overwritten (sealed files byte-identical)', async (t) => {
  for (const planted of [{ format: appearanceFormat, mode: 'blue' }, { format: 'msgr-appearance/2', mode: 'dark' }, { mode: 'dark', format: appearanceFormat },
    { format: appearanceFormat, mode: 'dark', theme: 'dark' }, { format: appearanceFormat }, 'dark', ['dark']]) {
    const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
    const l = await launch(dataDir, secretStore);
    try {
      await l.store.put(appearanceNamespace, appearanceRecordId, planted);
      assert.equal(l.appearance.restore(), 'system', JSON.stringify(planted));
      const before = await snapshotTree(dataDir);
      assert.equal(await l.appearance.save('light'), false, `${JSON.stringify(planted)}: not overwritten`);
      await l.appearance.settled();
      assert.deepEqual(await snapshotTree(dataDir), before, `${JSON.stringify(planted)}: the sealed files are byte-identical`);
      assert.deepEqual(l.store.get(appearanceNamespace, appearanceRecordId), planted);
    } finally { await l.close(); }
  }
});

test('AC1: writes are serialized: back-to-back choices land in order, the last one wins across a relaunch', async (t) => {
  const dataDir = await scratch(t), { store: secretStore } = fakeSecretStore();
  const first = await launch(dataDir, secretStore);
  const answers = await Promise.all(['light', 'dark', 'light', 'dark'].map((m) => first.appearance.save(m)));
  assert.deepEqual(answers, [true, true, true, true]);
  await first.close();
  const second = await launch(dataDir, secretStore);
  try { assert.equal(second.appearance.restore(), 'dark'); } finally { await second.close(); }
});

test('AC2 never synced, by construction: appearance.ts takes a store port only and imports no sender, outbox, delivery or account-sync module', async () => {
  for (const file of ['src/main/appearance.ts', 'src/main/appearance-boundary.ts']) {
    const source = (await readFile(new URL(`../${file}`, import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const imports = [...source.matchAll(/^import [^\n]* from '([^']+)';$/gm)].map((m) => m[1]);
    assert.ok(imports.every((m) => ['./chats.js', './security.js', './appearance.js'].includes(m)), `${file} imports ${imports.join(', ')}`);
    assert.doesNotMatch(source, /account-sync|outbox|delivery|messages|emit\(|send\(|fetch|https|console\./, file);
  }
  const source = await readFile(new URL('../src/main/appearance.ts', import.meta.url), 'utf8');
  assert.match(source, /export interface AppearancePorts \{\n(?:\s*\/\*\*[^\n]*\*\/\n)?\s*store\(\): ChatsStore \| null;\n\}/, 'the only port is the store');
});

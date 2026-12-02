// MSGR-16.15-DESKTOP: the encrypted diagnostics store (ciphertext at rest, no plaintext fallback, atomic legacy migration),
// split out of test/diagnostics.test.mjs unchanged for the size gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as rawStore from '../dist/main/diagnostics-store.js';
import { cipher } from './fixtures/diagnostics/cipher.mjs';
import { openDiagnosticsCipher, diagnosticsKeyFile } from '../dist/main/diagnostics-crypto.js';
const store = { ...rawStore, loadConsent: (dir) => rawStore.loadConsent(dir, cipher) };
const tempDir = () => mkdtemp(join(tmpdir(), 'msgr-diagnostics-'));
/** Every file the store left in the profile, as relative path -> text. */
async function artifacts(dir) {
  const found = {};
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) { const path = join(e.parentPath ?? e.path, e.name); found[path.slice(dir.length + 1)] = await readFile(path, 'utf8'); }
  }
  return found;
}
const crashFile = join(store.crashDirName, store.crashFileName);
const records = (text) => text.trim().split('\n').map((line) => JSON.parse(line.startsWith('msgr-diagnostics-v1:') ? cipher.decrypt(line) : line));

test('encrypted diagnostics: ciphertext round-trips across restart, plaintext and tampering fail closed', async () => {
  const dir = await tempDir();
  const provider = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text) => Buffer.from(cipher.encrypt(text)),
    decryptStringAsync: async (bytes) => ({ result: cipher.decrypt(bytes.toString()) }),
  };
  try {
    const first = await openDiagnosticsCipher(dir, provider, 'darwin');
    rawStore.saveConsent(dir, { optIn: true }, first);
    rawStore.appendCrashRecord(dir, '{"event":"renderer.gone"}', first);
    const bytes = await readFile(join(dir, store.consentFileName), 'utf8');
    assert.ok(!bytes.includes('optIn') && !bytes.includes('true'), 'no plaintext preference');
    const crash = await readFile(join(dir, crashFile), 'utf8');
    assert.ok(!crash.includes('renderer.gone'), 'no plaintext crash record');
    const next = await openDiagnosticsCipher(dir, provider, 'darwin');
    assert.deepEqual(rawStore.loadConsent(dir, next), { optIn: true });
    assert.equal(next.decrypt(crash), '{"event":"renderer.gone"}');
    await writeFile(join(dir, store.consentFileName), '{"schemaVersion":1,"optIn":true}');
    assert.deepEqual(rawStore.loadConsent(dir, next), { optIn: false }, 'plaintext cannot opt in');
    const tampered = bytes.slice(0, -8) + 'AAAAAAAA';
    await writeFile(join(dir, store.consentFileName), tampered);
    assert.deepEqual(rawStore.loadConsent(dir, next), { optIn: false }, 'authentication required');
    assert.ok(!(await readFile(join(dir, diagnosticsKeyFile), 'utf8')).includes('optIn'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('encrypted diagnostics: absent OS store and Linux plaintext backends create no fallback', async () => {
  for (const backend of ['basic_text', 'unknown']) {
    const dir = await tempDir();
    try {
      const provider = { isAsyncEncryptionAvailable: async () => true,
        getSelectedStorageBackend: () => backend,
        encryptStringAsync: async () => { throw new Error('must not wrap'); },
        decryptStringAsync: async () => { throw new Error('must not unwrap'); } };
      await assert.rejects(openDiagnosticsCipher(dir, provider, 'linux'), /unavailable/);
      await assert.rejects(openDiagnosticsCipher(dir, { ...provider,
        isAsyncEncryptionAvailable: async () => false }, 'darwin'), /unavailable/);
      assert.deepEqual(await readdir(dir), []);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('legacy diagnostics migrate atomically; plaintext consent cannot opt in and plaintext appends refuse', async () => {
  const dir = await tempDir();
  try {
    await writeFile(join(dir, store.consentFileName), '{"schemaVersion":1,"optIn":true}');
    await mkdir(join(dir, store.crashDirName));
    const legacy = '{"event":"renderer.gone"}';
    await writeFile(join(dir, crashFile), legacy + '\n');
    assert.throws(() => rawStore.appendCrashRecord(dir, legacy, cipher), /unencrypted/);
    rawStore.migrateDiagnostics(dir, cipher);
    assert.deepEqual(store.loadConsent(dir), { optIn: false });
    const consentBytes = await readFile(join(dir, store.consentFileName), 'utf8');
    const crashBytes = await readFile(join(dir, crashFile), 'utf8');
    assert.ok(!consentBytes.includes('optIn') && !crashBytes.includes('renderer.gone'));
    assert.equal(cipher.decrypt(crashBytes), legacy);
    rawStore.appendCrashRecord(dir, legacy, cipher);
    assert.equal(records(await readFile(join(dir, crashFile), 'utf8')).length, 2);
    assert.deepEqual((await readdir(dir, { recursive: true })).filter((n) => n.endsWith('.tmp')), []);
    const malformed = Buffer.concat([Buffer.from('{\"event\":\"PRIVATE-LEGACY-MARKER'), Buffer.from([255, 254]), Buffer.from('\"}')]);
    await writeFile(join(dir, crashFile), malformed);
    assert.throws(() => rawStore.migrateDiagnostics(dir, cipher));
    assert.throws(() => rawStore.appendCrashRecord(dir, legacy, cipher));
    const quarantine = await readFile(join(dir, store.crashDirName, rawStore.quarantineFileName), 'utf8');
    assert.deepEqual(Buffer.from(cipher.decrypt(quarantine), 'base64'), malformed);
    assert.ok(!JSON.stringify(await artifacts(dir)).includes('PRIVATE-LEGACY-MARKER'));
    await assert.rejects(readFile(join(dir, crashFile)), { code: 'ENOENT' });
    assert.deepEqual(store.loadConsent(dir), { optIn: false });
    assert.throws(() => rawStore.migrateDiagnostics(dir, cipher), /recovery required/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

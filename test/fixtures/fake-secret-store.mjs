// Controlled OS-secret-store fixtures for MSGR-12.4-DESKTOP (plain node, no Electron, no OS keystore).
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A fake Electron safeStorage (the async API the adapter uses): real AES-GCM under an in-memory "OS" key, with
 * switchable failure modes. The adapter's backend check happens after isAsyncEncryptionAvailable(), as in Electron.
 */
export function fakeSafeStorage({ available = true, backend = 'gnome_libsecret', locked = false } = {}) {
  const osKey = randomBytes(32);
  const state = { locked, calls: { encrypt: 0, decrypt: 0 } };
  const encrypt = (text) => {
    state.calls.encrypt++; const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', osKey, iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]);
  };
  return { state, calls: state.calls, encrypt, isAsyncEncryptionAvailable: async () => available, getSelectedStorageBackend: () => backend,
    encryptStringAsync: async (text) => encrypt(text),
    async decryptStringAsync(blob) {
      state.calls.decrypt++; if (state.locked) throw new Error('keychain locked: user interaction required');
      const d = createDecipheriv('aes-256-gcm', osKey, blob.subarray(0, 12)); d.setAuthTag(blob.subarray(12, 28));
      return { shouldReEncrypt: false, result: Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8') };
    } };
}

/**
 * A fake SecretStore (the device store's seam) with a switchable availability, a locked unwrap, and spies that
 * capture the raw database key it was asked to wrap, so a test can scan the disk for that exact key material.
 */
export function fakeSecretStore(initial = 'available') {
  const safe = fakeSafeStorage();
  const spy = { availability: initial, lockedUnwrap: false, refuseWrap: false, wrapCalls: 0, unwrapCalls: 0, wrappedKeys: [] };
  const store = {
    availability: async () => spy.availability,
    async wrapKey(key) {
      spy.wrapCalls++; if (spy.availability !== 'available' || spy.refuseWrap) throw new Error('refused');
      spy.wrappedKeys.push(Buffer.from(key)); return safe.encryptStringAsync(key.toString('hex'));
    },
    async unwrapKey(blob) {
      spy.unwrapCalls++; if (spy.availability !== 'available' || spy.lockedUnwrap) throw new Error('refused');
      return Buffer.from((await safe.decryptStringAsync(blob)).result, 'hex');
    },
  };
  return { store, spy };
}

/** Every regular file under `dir` (recursive) as { path, bytes }; an absent dir is empty. */
export async function filesUnder(dir) {
  let entries;
  try { entries = await readdir(dir, { recursive: true, withFileTypes: true }); } catch (error) {
    if (error?.code === 'ENOENT') return []; throw error;
  }
  const files = entries.filter((e) => e.isFile()).map((e) => join(e.parentPath ?? e.path, e.name)).sort();
  return Promise.all(files.map(async (path) => ({ path, bytes: await readFile(path) })));
}

/** Names every needle (string or Buffer) found in any byte of any file under `dir`. */
export async function scanForSecrets(dir, needles) {
  const found = [];
  for (const { path, bytes } of await filesUnder(dir)) {
    for (const needle of needles) {
      const raw = Buffer.isBuffer(needle) ? needle : Buffer.from(needle, 'utf8');
      if (raw.length > 0 && bytes.includes(raw)) found.push({ path, needle: Buffer.isBuffer(needle) ? `<${raw.length} bytes>` : needle });
    }
  }
  return found;
}

/** A byte-exact snapshot of a directory tree: relative path -> hex content. */
export async function snapshotTree(dir) {
  return Object.fromEntries((await filesUnder(dir)).map(({ path, bytes }) => [path.slice(dir.length), bytes.toString('hex')]));
}

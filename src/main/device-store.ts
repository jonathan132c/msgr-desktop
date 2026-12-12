import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SecretStore } from './secret-store.js';
import type { RecordingBatch } from './recording-publication.js';

/**
 * The encrypted device store (MSGR-12.4-DESKTOP): the linked device's protocol, session and profile state plus
 * attachment blobs, encrypted at rest in the main process. Layout under `<dataDir>/device-store/`:
 *   key.wrapped              the random 256-bit database key, wrapped by the OS secret store (never a file key)
 *   <namespace>.rec          one AES-256-GCM record file per namespace, bound to its namespace by the AAD
 *   inbox/<hmac>.rec         the `inbox` namespace (append-heavy received history, MSGR-12.12-DESKTOP): one AES-256-GCM
 *                            file PER RECORD, so a put re-seals only that record, never the rest of the namespace; the
 *                            file name is an HMAC of the record id (bound by the AAD) and the id travels sealed inside
 *   attachments/<hmac>.att   one AES-256-GCM file per attachment; the file name is an HMAC, never the id
 * Every write is temp-file + fsync + rename, and only ciphertext ever reaches a temp file.
 *
 * Opening fails closed: a missing, locked or unavailable secret store, a lost key blob or unreadable ciphertext
 * returns a typed failure and touches nothing on disk (no plaintext store, no fallback key file), so the same open
 * can be retried once the OS store is usable. Nothing here logs; errors carry no content, names or keys.
 */
export const namespaces = Object.freeze(['protocol', 'session', 'profile', 'inbox'] as const);
export type Namespace = (typeof namespaces)[number];
/** Namespaces stored one sealed file per record (under `<dir>/<namespace>/`) instead of one file for the namespace. */
const perRecord: ReadonlySet<Namespace> = new Set<Namespace>(['inbox']);
export const storeDirName = 'device-store';

export interface DeviceStore {
  /** The stored value (a copy), or undefined. */
  get(namespace: Namespace, id: string): unknown;
  /** A copied, frozen snapshot of authenticated record IDs; no filesystem scan. */
  ids(namespace: Namespace): readonly string[];
  /** Main-process invalidation only: stable until this record commits; refuses after close. Never persisted or sent. */
  recordToken(namespace: Namespace, id: string): symbol;
  /** Persists a JSON-serializable value, encrypted, before resolving. */
  put(namespace: Namespace, id: string, value: unknown, batch?: RecordingBatch): Promise<void>;
  putAttachment(id: string, bytes: Uint8Array, batch?: RecordingBatch): Promise<void>;
  prepareRecording(): RecordingBatch;
  getAttachment(id: string): Promise<Buffer | undefined>;
  /** MSGR-33.14-DESKTOP: removes the attachment file (no-op when absent); idempotent, serialized with every write, refused after close. */
  deleteAttachment(id: string): Promise<void>;
  /** Zeroes the in-memory keys; every later call is refused. */
  close(): void;
}
export type DeviceStoreFailure = 'secret-store-missing' | 'secret-store-locked' | 'secret-store-unavailable'
  | 'key-blob-missing' | 'store-unreadable';
export type DeviceStoreOpenResult = { ok: true; store: DeviceStore }
  | { ok: false; reason: DeviceStoreFailure; recoverable: boolean };

const keyFile = 'key.wrapped', attachmentsDir = 'attachments', format = 1;
const refused = () => new Error('device store refused');
const fail = (reason: DeviceStoreFailure, recoverable = true): DeviceStoreOpenResult => ({ ok: false, reason, recoverable });
const isMissing = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ENOENT';
const readOrNull = (path: string) => readFile(path).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
const listOrEmpty = (path: string) => readdir(path).catch((error: unknown) => { if (isMissing(error)) return [] as string[]; throw error; });
const subkey = (key: Buffer, info: string) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `msgr-device-store/v1/${info}`, 32));
const recordName = (nameKey: Buffer, ns: Namespace, id: string) => createHmac('sha256', nameKey).update(`${ns}/${id}`, 'utf8').digest('hex');
/** One per-record file: {id, value} sealed under an AAD naming its namespace and file, refused unless the name is the id's HMAC. */
function unsealRecord(recordKey: Buffer, nameKey: Buffer, ns: Namespace, name: string, sealed: Buffer): [string, unknown] {
  const record: unknown = JSON.parse(unseal(recordKey, `record/${ns}/${name}`, sealed).toString('utf8'));
  if (typeof record !== 'object' || record === null || Object.keys(record).join() !== 'id,value') throw refused();
  const { id, value } = record as { id: unknown; value: unknown };
  if (typeof id !== 'string' || recordName(nameKey, ns, id) !== name) throw refused();
  return [id, value];
}

function seal(key: Buffer, aad: string, plain: Buffer): Buffer {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.of(format), iv, cipher.getAuthTag(), body]);
}
function unseal(key: Buffer, aad: string, sealed: Buffer): Buffer {
  if (sealed.length < 29 || sealed[0] !== format) throw refused();
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13));
  decipher.setAAD(Buffer.from(aad, 'utf8')); decipher.setAuthTag(sealed.subarray(13, 29));
  return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]);
}
async function writeAtomic(path: string, bytes: Buffer): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  await rename(temp, path);
}

export async function openDeviceStore(dataDir: string, secretStore: SecretStore): Promise<DeviceStoreOpenResult> {
  const dir = join(dataDir, storeDirName);
  // Every key buffer is zeroed on every failure path, including the catch-all below.
  const keys: Buffer[] = [];
  const failClosed = (reason: DeviceStoreFailure, recoverable = true) => { for (const key of keys) key.fill(0); return fail(reason, recoverable); };
  try {
    // Check the OS store before touching the disk: a refused open must leave nothing behind.
    const availability = await secretStore.availability();
    if (availability !== 'available') return fail(availability === 'locked' ? 'secret-store-locked'
      : availability === 'missing' ? 'secret-store-missing' : 'secret-store-unavailable');
    const blob = await readOrNull(join(dir, keyFile));
    let dbKey: Buffer;
    if (blob === null) {
      // Encrypted data without its key blob: never mint a replacement key over it.
      if ((await listOrEmpty(dir)).some((name) => !name.endsWith('.tmp'))) return fail('key-blob-missing');
      dbKey = randomBytes(32); keys.push(dbKey);
      let wrapped: Buffer;
      try { wrapped = await secretStore.wrapKey(dbKey); } catch { return failClosed('secret-store-locked'); }
      // The key blob lands before anything else, so a failed first open leaves at most .tmp residue and stays retryable.
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeAtomic(join(dir, keyFile), wrapped);
    } else {
      try { dbKey = await secretStore.unwrapKey(blob); } catch { return fail('secret-store-locked'); }
      keys.push(dbKey);
      if (dbKey.length !== 32) return failClosed('secret-store-locked');
    }
    const recordKey = subkey(dbKey, 'records'), nameKey = subkey(dbKey, 'names');
    keys.push(recordKey, nameKey);
    dbKey.fill(0);
    const records = new Map<Namespace, Map<string, unknown>>();
    for (const ns of namespaces) {
      let entries: [string, unknown][] = [];
      if (perRecord.has(ns)) {
        for (const file of (await listOrEmpty(join(dir, ns))).filter((name) => name.endsWith('.rec')).sort()) {
          const sealed = await readFile(join(dir, ns, file));
          try { entries.push(unsealRecord(recordKey, nameKey, ns, file.slice(0, -'.rec'.length), sealed)); } catch {
            return failClosed('store-unreadable', false);
          }
        }
      } else {
        const sealed = await readOrNull(join(dir, `${ns}.rec`));
        if (sealed !== null) {
          try { entries = Object.entries(JSON.parse(unseal(recordKey, `record/${ns}`, sealed).toString('utf8')) as object); } catch {
            return failClosed('store-unreadable', false);
          }
        }
      }
      records.set(ns, new Map(entries));
    }
    await mkdir(join(dir, attachmentsDir), { recursive: true, mode: 0o700 });
    for (const ns of perRecord) await mkdir(join(dir, ns), { recursive: true, mode: 0o700 });
    // A promoted recording may still own its encrypted temporary blob after a crash.
    const store = await deviceStore(dir, recordKey, nameKey, records);
    for (const sub of ['', attachmentsDir, ...perRecord]) {
      for (const name of await listOrEmpty(join(dir, sub))) if (name.endsWith('.tmp')) await rm(join(dir, sub, name), { force: true });
    }
    return { ok: true, store };
  } catch {
    return failClosed('store-unreadable');
  }
}

async function deviceStore(dir: string, recordKey: Buffer, nameKey: Buffer, records: Map<Namespace, Map<string, unknown>>): Promise<DeviceStore> {
  let open = true, queue: Promise<void> = Promise.resolve();
  const tokens = new Map<Namespace, Map<string, symbol>>();
  const table = (ns: unknown) => {
    const found = open && typeof ns === 'string' ? records.get(ns as Namespace) : undefined;
    if (!found) throw refused();
    return found;
  };
  const attachmentPath = (id: string) => {
    if (!open || typeof id !== 'string') throw refused();
    return join(dir, attachmentsDir, `${createHmac('sha256', nameKey).update(id, 'utf8').digest('hex')}.att`);
  };
  // Writes are serialized so a namespace file always holds the latest complete snapshot. A write still queued when
  // close() zeroes the keys is refused before it seals anything, so nothing is ever encrypted under a zeroed key.
  const serial = <T>(write: () => Promise<T>) => {
    const next = queue.then(() => { if (!open) throw refused(); return write(); });
    queue = next.then(() => undefined, () => undefined); return next;
  };
  const close = () => { open = false; recordKey.fill(0); nameKey.fill(0); records.clear(); tokens.clear(); };
  const writeRecord = async (ns: Namespace, id: string, copy: unknown) => {
    const entries = table(ns);
    if (perRecord.has(ns)) {
      const name = recordName(nameKey, ns, id);
      await writeAtomic(join(dir, ns, `${name}.rec`), seal(recordKey, `record/${ns}/${name}`, Buffer.from(JSON.stringify({ id, value: copy }))));
    } else {
      const next = new Map(entries).set(id, copy);
      await writeAtomic(join(dir, `${ns}.rec`), seal(recordKey, `record/${ns}`, Buffer.from(JSON.stringify(Object.fromEntries(next)))));
    }
    entries.set(id, copy);
    const watched = tokens.get(ns);
    if (watched?.has(id)) watched.set(id, Symbol());
  };
  type RecordWrite = { ns: Namespace; id: string; value: unknown };
  type Publication = { blob: string; temp: string; writes: RecordWrite[] };
  // One file pointer, conversation activity, outbox, history segment and history manifest.
  const maxRecordingWrites = 5;
  const journal = join(dir, 'voice-publication.rec'), aad = 'voice-publication/1';
  // All paths are fixed or derived from authenticated IDs. Replaying after any individual
  // rename/record write uses the original message and envelope IDs.
  const applyPublication = async ({ blob, temp, writes }: Publication) => {
    if (typeof blob !== 'string' || !/^[a-f0-9]{32}$/.test(temp) || !Array.isArray(writes) || writes.length !== maxRecordingWrites ||
        !writes.every(({ ns, id }) => (ns === 'session' || ns === 'inbox') && typeof id === 'string')) throw refused();
    const target = attachmentPath(blob);
    try { await rename(join(dir, attachmentsDir, temp + '.tmp'), target); }
    catch (error) { if (!isMissing(error) || await readOrNull(target) === null) throw error; }
    for (const { ns, id, value } of writes) await writeRecord(ns, id, value);
    await rm(journal);
  };
  const pending = await readOrNull(journal);
  if (pending !== null) {
    const plaintext = unseal(recordKey, aad, pending);
    let publication: Publication;
    try { publication = JSON.parse(plaintext.toString('utf8')) as Publication; }
    finally { plaintext.fill(0); }
    await applyPublication(publication);
  }

  function prepareRecording(): RecordingBatch {
    const temp = randomBytes(16).toString('hex'), stagedBlob = join(dir, attachmentsDir, temp + '.tmp');
    const writes: RecordWrite[] = [];
    let blob: string | null = null, retired = false, promoted = false;
    return {
      async put(ns, id, value) {
        if (retired || promoted || (ns !== 'session' && ns !== 'inbox') || writes.length >= maxRecordingWrites) throw refused();
        writes.push({ ns, id, value: structuredClone(value) });
      },
      async putAttachment(id, bytes) {
        if (retired || blob !== null) throw refused();
        blob = id;
        await serial(() => writeAtomic(stagedBlob, seal(recordKey, `attachment/${id}`, Buffer.from(bytes))));
      },
      promote: (eligible, published) => serial(async () => {
        if (retired || promoted || blob === null || writes.length !== maxRecordingWrites || !eligible()) return false;
        const publication: Publication = { blob, temp, writes };
        const prepared = journal + '.tmp';
        const plaintext = Buffer.from(JSON.stringify(publication));
        let encrypted: Buffer;
        try { encrypted = seal(recordKey, aad, plaintext); }
        finally { plaintext.fill(0); }
        await writeAtomic(prepared, encrypted);
        if (retired || !eligible()) { await rm(prepared); return false; }
        // The final eligibility check and rename share one event-loop turn. On restart the
        // store discards an abandoned preparation and completes a promoted handoff.
        renameSync(prepared, journal);
        promoted = true;
        published();
        try { await applyPublication(publication); }
        catch { close(); } // The durable journal owns delivery. Reopen must replay it before serving reads.
        return true;
      }),
      async discard() {
        if (promoted) return;
        retired = true;
        writes.length = 0;
        await rm(stagedBlob, { force: true });
      },
    };
  }
  return Object.freeze({
    recordToken(ns: Namespace, id: string): symbol {
      table(ns);
      if (typeof id !== 'string') throw refused();
      let perId = tokens.get(ns);
      if (!perId) { perId = new Map(); tokens.set(ns, perId); }
      let token = perId.get(id);
      if (token === undefined) { token = Symbol(); perId.set(id, token); }
      return token;
    },
    get(ns: Namespace, id: string): unknown {
      const value = table(ns).get(id);
      return value === undefined ? undefined : structuredClone(value);
    },
    ids(ns: Namespace): readonly string[] { return Object.freeze([...table(ns).keys()]); },
    async put(ns: Namespace, id: string, value: unknown, batch?: RecordingBatch): Promise<void> {
      table(ns);
      if (typeof id !== 'string') throw refused();
      if (batch) return batch.put(ns, id, value);
      const copy: unknown = JSON.parse(JSON.stringify(value) ?? 'null');
      await serial(() => writeRecord(ns, id, copy));
    },
    prepareRecording,
    async putAttachment(id: string, bytes: Uint8Array, batch?: RecordingBatch): Promise<void> {
      const path = attachmentPath(id);
      if (batch) return batch.putAttachment(id, bytes);
      await serial(() => writeAtomic(path, seal(recordKey, `attachment/${id}`, Buffer.from(bytes))));
    },
    async deleteAttachment(id: string): Promise<void> {
      const path = attachmentPath(id);
      await serial(() => rm(path, { force: true })); // force: an absent file (ENOENT) is not an error
    },
    async getAttachment(id: string): Promise<Buffer | undefined> {
      const sealed = await readOrNull(attachmentPath(id));
      if (sealed === null) return undefined;
      try { return unseal(recordKey, `attachment/${id}`, sealed); } catch { throw refused(); }
    },
    close,
  });
}

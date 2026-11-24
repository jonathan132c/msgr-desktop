import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { storeDirName } from './device-store.js';

/**
 * The local wipe (MSGR-12.9-DESKTOP): what "this computer is no longer linked" leaves on disk. One path serves both
 * triggers (the phone revoked this device while it runs, or the user confirmed Unlink this computer). A confirmed
 * unlink writes the marker (carrying this device id) through recordUnlinkIntent() BEFORE its DELETE leaves, so when that
 * write landed a quit, crash or power loss while the server is being told still finishes the wipe at the next start. Order:
 *   1. a persistent marker `<dataDir>/device-store.wipe` ({format}, or {format, deviceId} while the remote revocation
 *      may still be owed) is written BEFORE anything is deleted (a write that fails does not stop the deletion);
 *   2. when the server could not be told (network-unavailable unlink, or an unlink over an unreadable store, whose
 *      deviceId is then null), `<dataDir>/pending-revocation.json` records the remaining remote work as
 *      {format, deviceId} only: no account id, password, key, name or content;
 *   3. `device-store/key.wrapped` (the OS-wrapped database key) is deleted FIRST, so whatever ciphertext an interrupted
 *      wipe leaves behind can never be opened again;
 *   4. the rest of the store (every *.rec, attachments/*.att, temp residue) and its directory;
 *   5. the marker, last.
 * completeWipeAtStartup() re-runs 2-5 whenever the marker survived a crash or power loss (step 2 only when the marker
 * carries a device id), and main.ts awaits it before it opens the store or shows a window, so an interrupted wipe whose
 * marker landed reveals no history. A successful marker write syncs the file, renames it, then syncs its containing
 * directory (not on Windows, which cannot fsync a directory handle: there the rename is the last step; nor on a file
 * system whose directory fsync answers EPERM, EINVAL or ENOTSUP, MSGR-11.136-DESKTOP, where the marker's power-loss
 * persistence likewise rests on the rename). A failed write may leave no marker, or a visible renamed marker whose
 * power-loss persistence is unconfirmed.
 * The deletion still runs then, and because key.wrapped goes first, whatever store it leaves behind cannot be opened.
 * Only a wipe that could neither persist the marker nor delete key.wrapped leaves the store readable at the next start;
 * that wipe rejects, so it is reported failed. Nothing here logs.
 */
export const wipeMarkerFile = 'device-store.wipe';
export const wipeMarkerFormat = 'msgr-wipe/1';
export const pendingRevocationFile = 'pending-revocation.json';
export const pendingRevocationFormat = 'msgr-pending-revocation/1';
/** The pending-revocation record's exact fields, in order. */
export const pendingRevocationFields = Object.freeze(['format', 'deviceId'] as const);
/** The marker's fields, in order; deviceId is present only while the remote revocation may still be owed. */
export const wipeMarkerFields = Object.freeze(['format', 'deviceId'] as const);
const keyFile = 'key.wrapped';

/** The file-system calls the wipe makes (node:fs/promises in production; a failing fake proves interruption). */
export interface WipeFs {
  rm(path: string, options: { recursive?: boolean; force: true }): Promise<void>;
  writeAtomic(path: string, text: string): Promise<void>;
}
/**
 * The atomic writer's low-level seam; production uses the Node operations below with no directory-sync fallback, except
 * the documented win32 skip and unsupported-directory-fsync tolerance in writeAtomic().
 */
export interface AtomicWriteFs {
  open(path: string, flags: 'w' | 'r', mode?: number): Promise<{
    writeFile(text: string, encoding: 'utf8'): Promise<void>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }>;
  rename(from: string, to: string): Promise<void>;
}
const nodeAtomicWriteFs: AtomicWriteFs = { open, rename };
/** The directory-step codes of a file system that cannot fsync a directory at all (MSGR-11.136-DESKTOP). */
const directorySyncUnsupported: ReadonlySet<unknown> = new Set(['EPERM', 'EINVAL', 'ENOTSUP']);
/**
 * Resolves only after file and directory sync and handle closure; errors may leave an already-renamed file visible.
 * On win32 the directory step is skipped. Elsewhere a directory open/sync/close error that says the file system cannot
 * fsync a directory (EPERM, EINVAL, ENOTSUP) is tolerated the same way, durability resting on the rename, so such a
 * file system never blocks the startup wipe on every launch; any other error there (EIO, ENOSPC...) rejects.
 */
export async function writeAtomic(path: string, text: string, fs: AtomicWriteFs = nodeAtomicWriteFs,
  platform: NodeJS.Platform = process.platform): Promise<void> {
  const temp = `${path}.tmp`;
  const handle = await fs.open(temp, 'w', 0o600);
  try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
  await fs.rename(temp, path);
  // Windows cannot fsync a directory handle (FlushFileBuffers on a read-only directory handle fails with EPERM);
  // durability there comes from the rename. Documented reading of libuv/Win32, not verified on a Windows host.
  if (platform === 'win32') return;
  try {
    const directory = await fs.open(dirname(path), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (!directorySyncUnsupported.has((error as { code?: unknown } | null)?.code)) throw error;
  }
}
export const nodeWipeFs: WipeFs = Object.freeze({ rm: (path: string, options: { recursive?: boolean; force: true }) => rm(path, options), writeAtomic });

/**
 * The remote revocation a wipe still owes: this device's id, 'unknown' when it is owed but the id could not be read
 * (Unlink this computer over an unreadable store: nothing could be sent), or null when nothing is owed.
 */
export type PendingRevocation = number | 'unknown' | null;
const validDeviceId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 2;
/** The deviceId field a marker or pending record carries for an owed revocation (null = owed, id unknown). */
const owedId = (pending: number | 'unknown') => (pending === 'unknown' ? null : pending);
const markerText = (pending: PendingRevocation) =>
  JSON.stringify(pending === null ? { format: wipeMarkerFormat } : { format: wipeMarkerFormat, deviceId: owedId(pending) });
const pendingText = (pending: number | 'unknown') => JSON.stringify({ format: pendingRevocationFormat, deviceId: owedId(pending) });
/** The revocation an intact marker owes, else null (an unreadable or off-schema marker still wipes, owing nothing). */
function markerOwed(text: string): PendingRevocation {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value), record = value as Record<string, unknown>;
  if (keys.length !== wipeMarkerFields.length || !wipeMarkerFields.every((k, i) => keys[i] === k) || record.format !== wipeMarkerFormat) return null;
  return record.deviceId === null ? 'unknown' : validDeviceId(record.deviceId) ? record.deviceId : null;
}

async function deleteStore(dataDir: string, fs: WipeFs): Promise<void> {
  const dir = join(dataDir, storeDirName);
  await fs.rm(join(dir, keyFile), { force: true });
  await fs.rm(dir, { recursive: true, force: true });
}
const removeMarker = (dataDir: string, fs: WipeFs) => fs.rm(join(dataDir, wipeMarkerFile), { force: true });

/**
 * Wipes the encrypted device store. `pendingDeviceId` is this device's id when the server did NOT confirm the remote
 * revocation, 'unknown' when it is owed but no id could be read (recorded as deviceId null), else null: it is the only
 * thing kept. The caller closes the open store (zeroing its in-memory keys) first; nothing is ever written back into
 * the store.
 * A marker or pending record that cannot be written does not stop the deletion: without a marker, a wipe that gave up
 * here would leave the store (and history) readable at the next start. With no marker an interruption after this point
 * is NOT finished at the next start; key.wrapped is deleted first, so a store left with no marker is unopenable. A
 * deletion that fails rejects (also when no marker landed), so the caller reports the wipe failed. When the pending
 * record could not be written the marker (if it landed) is KEPT and the wipe rejects, so startup still records the owed
 * revocation.
 */
export async function wipeDeviceState(dataDir: string, pendingDeviceId: PendingRevocation, fs: WipeFs = nodeWipeFs): Promise<void> {
  if (pendingDeviceId !== null && pendingDeviceId !== 'unknown' && !validDeviceId(pendingDeviceId)) throw new Error('wipe refused');
  await fs.writeAtomic(join(dataDir, wipeMarkerFile), markerText(pendingDeviceId)).catch(() => undefined);
  let unrecorded: { error: unknown } | null = null;
  if (pendingDeviceId !== null) {
    try { await fs.writeAtomic(join(dataDir, pendingRevocationFile), pendingText(pendingDeviceId)); } catch (error) { unrecorded = { error }; }
  }
  await deleteStore(dataDir, fs);
  if (unrecorded) throw unrecorded.error;
  await removeMarker(dataDir, fs);
}

/**
 * Records a CONFIRMED unlink durably before its DELETE is sent: the marker, carrying this device id because the
 * server's answer is not known yet. Deletes nothing; wipeDeviceState() then rewrites the marker with the real outcome.
 * If the app stops in between, completeWipeAtStartup() records the revocation as owed and finishes the wipe.
 */
export async function recordUnlinkIntent(dataDir: string, deviceId: number, fs: WipeFs = nodeWipeFs): Promise<void> {
  if (!validDeviceId(deviceId)) throw new Error('wipe refused');
  await fs.writeAtomic(join(dataDir, wipeMarkerFile), markerText(deviceId));
}

/** Finishes an interrupted wipe; resolves true when one was found (and is now complete). */
export async function completeWipeAtStartup(dataDir: string, fs: WipeFs = nodeWipeFs): Promise<boolean> {
  let text: string;
  try { text = await readFile(join(dataDir, wipeMarkerFile), 'utf8'); } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return false;
    throw error;
  }
  const owed = markerOwed(text);
  if (owed !== null) await fs.writeAtomic(join(dataDir, pendingRevocationFile), pendingText(owed));
  await deleteStore(dataDir, fs);
  await removeMarker(dataDir, fs);
  return true;
}

/**
 * The recorded remote revocation still owed (deviceId null: owed, but this computer's id could not be read), or null;
 * an unreadable or off-schema file reads as null.
 */
export async function readPendingRevocation(dataDir: string): Promise<{ deviceId: number | null } | null> {
  let value: unknown;
  try { value = JSON.parse(await readFile(join(dataDir, pendingRevocationFile), 'utf8')); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value), record = value as Record<string, unknown>;
  if (keys.length !== pendingRevocationFields.length || !pendingRevocationFields.every((k, i) => keys[i] === k)) return null;
  return record.format === pendingRevocationFormat
    && (record.deviceId === null || (typeof record.deviceId === 'number' && Number.isInteger(record.deviceId)))
    ? { deviceId: record.deviceId as number | null } : null;
}

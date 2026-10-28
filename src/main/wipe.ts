import { open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { storeDirName } from './device-store.js';

/**
 * The local wipe (MSGR-12.9-DESKTOP): what "this computer is no longer linked" leaves on disk. One path serves both
 * triggers (the phone revoked this device while it runs, or the user confirmed Unlink this computer). A confirmed
 * unlink writes the marker (carrying this device id) through recordUnlinkIntent() BEFORE its DELETE leaves, so a quit,
 * crash or power loss while the server is being told still finishes the wipe at the next start. Order:
 *   1. a persistent marker `<dataDir>/device-store.wipe` ({format}, or {format, deviceId} while the remote revocation
 *      may still be owed) is written BEFORE anything is deleted;
 *   2. when the server could not be told (network-unavailable unlink), `<dataDir>/pending-revocation.json` records the
 *      remaining remote work as {format, deviceId} only: no account id, password, key, name or content;
 *   3. `device-store/key.wrapped` (the OS-wrapped database key) is deleted FIRST, so whatever ciphertext an interrupted
 *      wipe leaves behind can never be opened again;
 *   4. the rest of the store (every *.rec, attachments/*.att, temp residue) and its directory;
 *   5. the marker, last.
 * completeWipeAtStartup() re-runs 2-5 whenever the marker survived a crash or power loss (step 2 only when the marker
 * carries a device id), and main.ts awaits it before it opens the store or shows a window, so no history is ever
 * revealed after an interrupted wipe. Nothing here logs.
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
async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.tmp`;
  const handle = await open(temp, 'w', 0o600);
  try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
  await rename(temp, path);
}
export const nodeWipeFs: WipeFs = Object.freeze({ rm: (path: string, options: { recursive?: boolean; force: true }) => rm(path, options), writeAtomic });

const validDeviceId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 2;
const markerText = (deviceId: number | null) =>
  JSON.stringify(deviceId === null ? { format: wipeMarkerFormat } : { format: wipeMarkerFormat, deviceId });
const pendingText = (deviceId: number) => JSON.stringify({ format: pendingRevocationFormat, deviceId });
/** The device id an intact marker carries, else null (an unreadable or off-schema marker still wipes, owing nothing). */
function markerDeviceId(text: string): number | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value), record = value as Record<string, unknown>;
  return keys.length === wipeMarkerFields.length && wipeMarkerFields.every((k, i) => keys[i] === k)
    && record.format === wipeMarkerFormat && validDeviceId(record.deviceId) ? record.deviceId : null;
}

async function deleteStore(dataDir: string, fs: WipeFs): Promise<void> {
  const dir = join(dataDir, storeDirName);
  await fs.rm(join(dir, keyFile), { force: true });
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(join(dataDir, wipeMarkerFile), { force: true });
}

/**
 * Wipes the encrypted device store. `pendingDeviceId` is this device's id when the server did NOT confirm the remote
 * revocation (else null): it is the only thing kept. The caller closes the open store (zeroing its in-memory keys)
 * first; nothing is ever written back into the store.
 */
export async function wipeDeviceState(dataDir: string, pendingDeviceId: number | null, fs: WipeFs = nodeWipeFs): Promise<void> {
  if (pendingDeviceId !== null && !validDeviceId(pendingDeviceId)) throw new Error('wipe refused');
  await fs.writeAtomic(join(dataDir, wipeMarkerFile), markerText(pendingDeviceId));
  if (pendingDeviceId !== null) await fs.writeAtomic(join(dataDir, pendingRevocationFile), pendingText(pendingDeviceId));
  await deleteStore(dataDir, fs);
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
  const owed = markerDeviceId(text);
  if (owed !== null) await fs.writeAtomic(join(dataDir, pendingRevocationFile), pendingText(owed));
  await deleteStore(dataDir, fs);
  return true;
}

/** The recorded remote revocation still owed, or null; an unreadable or off-schema file reads as null. */
export async function readPendingRevocation(dataDir: string): Promise<{ deviceId: number } | null> {
  let value: unknown;
  try { value = JSON.parse(await readFile(join(dataDir, pendingRevocationFile), 'utf8')); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value), record = value as Record<string, unknown>;
  if (keys.length !== pendingRevocationFields.length || !pendingRevocationFields.every((k, i) => keys[i] === k)) return null;
  return record.format === pendingRevocationFormat && typeof record.deviceId === 'number' && Number.isInteger(record.deviceId)
    ? { deviceId: record.deviceId } : null;
}

// MSGR-16.3-DESKTOP retained native observation: the digest that names a set's <digest16>/ directory (test/evidence-dir.mjs). It covers the policy and
// composition sources the probe drives and the probe itself, so a change to any of them is a new directory. The set is UNREGISTERED in
// scripts/source-evidence.mjs (Screen Recording permission and an operator are needed, the voice-native / protection-native precedent).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const root = new URL('../../../', import.meta.url), retained = new URL('retained/', import.meta.url);
export const sources = Object.freeze(['src/main/window-protection.ts', 'src/main/screenshot-compose.ts', 'src/main/call-window-electron.ts',
  'test/probe/window-protection-native.mjs', 'test/fixtures/window-protection/evidence.mjs']);
export async function digest(paths = sources) {
  const hash = createHash('sha256');
  for (const path of paths) hash.update(path).update('\0').update((await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n')).update('\0');
  return hash.digest('hex');
}
export const nativeSchema = 'msgr-window-protection-native/1';
export const probeId = 'window-protection-native';

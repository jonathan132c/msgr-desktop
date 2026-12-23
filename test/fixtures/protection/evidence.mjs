// MSGR-12.2-DESKTOP retained evidence: the digest that names a set's <digest16>/ directory (test/evidence-dir.mjs). The digest covers the
// policy and adapter sources, the secret-store and window-flag modules the probe exercises, and the probe and report producers, so a
// change to any of them is a new directory. It deliberately does not cover the suites or the report itself (no circularity).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const root = new URL('../../../', import.meta.url), retained = new URL('retained/', import.meta.url);
export const sources = Object.freeze(['src/main/protection-capability.ts', 'src/main/reauth-native.ts', 'src/main/secret-store.ts', 'src/main/screenshot-protection.ts',
  'src/main/screenshot-window.ts', 'test/probe/protection-native.mjs', 'test/fixtures/protection/evidence.mjs', 'test/fixtures/protection/write-report.mjs']);
export async function digest(paths = sources) {
  const hash = createHash('sha256');
  for (const path of paths) hash.update(path).update('\0').update((await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n')).update('\0');
  return hash.digest('hex');
}
export const nativeSchema = 'msgr-protection-native/1';
export const probeId = 'protection-native';
/** The repo-relative path of one file of the set for `digest`, as a row's `evidence` names it. */
export const evidencePath = (digestHex, file) => `test/fixtures/protection/retained/${digestHex.slice(0, 16)}/${file}`;

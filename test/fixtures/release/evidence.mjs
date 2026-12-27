// MSGR-16.14-DESKTOP retained evidence: the digest that names the <digest16>/ directory of the release-gate set (test/evidence-dir.mjs). The digest covers the gate,
// evidence, readiness and installer sources, the command and workflow, the protection and performance policies the readiness manifest is derived from, and the
// producer and its fixtures, so a change to any of them is a new directory. It deliberately does not cover the suites or the retained files (no circularity).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const root = new URL('../../../', import.meta.url), retained = new URL('retained/', import.meta.url), retainedDir = retained;
export const casesFile = 'release-gate-cases.json', readinessFile = 'release-readiness.json';
export const casesSchema = 'msgr-release-gate-cases/1';
export const sources = Object.freeze(['src/main/release-readiness.ts', 'src/main/release-evidence.ts', 'src/main/release-gate.ts', 'src/main/protection-capability.ts',
  'src/main/performance-policy.ts', 'scripts/release-check.mjs', 'scripts/installer.mjs', '.github/workflows/release.yml', 'test/fixtures/release/evidence.mjs',
  'test/fixtures/release/write-retained.mjs', 'test/fixtures/release/make-evidence.mjs']);
export async function digest(paths = sources) {
  const hash = createHash('sha256');
  for (const path of paths) hash.update(path).update('\0').update((await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n')).update('\0');
  return hash.digest('hex');
}
/** The repo-relative path of one file of the set for `digest`. */
export const evidencePath = (digestHex, file) => `test/fixtures/release/retained/${digestHex.slice(0, 16)}/${file}`;

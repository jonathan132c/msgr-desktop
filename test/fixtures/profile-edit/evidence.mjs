// The profile editor's retained proof set (MSGR-15.1-DESKTOP), digest-keyed (MSGR-11.234-DESKTOP): `npm run profile:edit-evidence`
// writes service.tap, capability.tap, ui.tap and evidence.json under retained/<digest16>/ (test/evidence-dir.mjs), the first 16
// hex characters of digest() below. Two branches that both edit src/renderer/index.html (a source of this set) therefore each ADD
// a directory and merge cleanly; fixed paths made every such pair conflict. The two prefix-red / merge-proof logs and the
// earlier prefix-red logs are static inputs that stay directly under retained/.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const root = new URL('../../../', import.meta.url);
export const retained = new URL('./retained/', import.meta.url);
export const suites = Object.freeze({
  service: 'test/profile-edit.test.mjs',
  capability: 'test/profile-edit-capability.test.mjs',
  ui: 'test/profile-edit-ui.test.mjs',
});
export const files = Object.freeze(['service.tap', 'capability.tap', 'ui.tap', 'evidence.json']);

/** Every file the three suites exercise through the writer, plus the writer, this module and the test that pins them. */
export const sources = Object.freeze([...new Set(['src/main/profile-edit.ts', 'src/main/profile-edit-ports.ts', 'src/main/profile-edit-boundary.ts',
  'src/main/profile-codec.ts', 'src/renderer/profile-edit.js', 'src/renderer/profile-edit.css', 'src/renderer/index.html',
  'test/fixtures/profile-edit/harness.mjs', 'test/fixtures/profile-edit/relay.mjs', 'test/fixtures/profile-edit/ui.mjs',
  'test/fixtures/profile-edit/write-retained.mjs', 'test/fixtures/profile-edit/evidence.mjs', 'test/profile-edit-evidence.test.mjs',
  ...Object.values(suites)])].sort());

/** sha256 over each source path and its LF-normalised text, NUL-separated; `read` is injectable so a test can swap one file. */
export async function digest(read = (path) => readFile(new URL(path, root), 'utf8')) {
  const hash = createHash('sha256');
  for (const path of sources) hash.update(path).update('\0').update((await read(path)).replace(/\r\n/g, '\n')).update('\0');
  return hash.digest('hex');
}
